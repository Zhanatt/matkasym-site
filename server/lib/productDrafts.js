/**
 * Новые товары из 1С: строка выгрузки → черновик → карточка на сайте.
 * Опубликовать можно, когда есть сет, категория, фото и характеристики. Проверяем здесь,
 * на экране это только подсказка. Уже опубликованных карточек правило не касается.
 */
const Product     = require('../models/Product');
const Brand       = require('../models/Brand');
const ProductLog  = require('../models/ProductLog');
const StockBackup = require('../models/StockBackup');
const stockReview = require('./stockReview');
const { BASES, isBaseKey, normName, stripUnit } = require('./stockBases');

const MISC   = new Set(['', 'other', 'Прочее', 'Другое']);
const NEED   = 3;     // столько характеристик, если в категории обычно не меньше
const FIELDS = 'fullName name sku brand set category images driveImages specs stock stockByBase price unit productStatus isDraft createdAt';

const filled = specs => (specs || []).filter(s => String(s?.key || '').trim() && String(s?.value || '').trim());

/**
 * Сколько характеристик нужно категории и какие в ней обычно пишут — по готовым карточкам.
 * Три, а где обычно меньше, столько, сколько там принято. → category => { need, keys }
 */
function specRules(products) {
  const byCat = new Map();
  for (const p of products) {
    const f = p.isDraft ? [] : filled(p.specs);
    if (!f.length || MISC.has(p.category || '')) continue;
    if (!byCat.has(p.category)) byCat.set(p.category, []);
    byCat.get(p.category).push(f.map(s => s.key.trim()));
  }
  const cache = new Map();
  return category => {
    if (!cache.has(category)) {
      const cards = byCat.get(category) || [], n = new Map();
      cards.forEach(keys => new Set(keys).forEach(k => n.set(k, (n.get(k) || 0) + 1)));
      const sizes = cards.map(k => k.length).sort((a, b) => a - b);
      cache.set(category, {
        need: sizes.length ? Math.min(NEED, sizes[Math.floor((sizes.length - 1) / 2)]) : NEED,
        keys: [...n].filter(([, c]) => c * 2 >= cards.length).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k),
      });
    }
    return cache.get(category);
  };
}

/** Чего не хватает карточке: ['photo', 'specs', 'set', 'category'] */
function lacks(p, rule) {
  const out = [];
  if (!(p.images || []).length && !(p.driveImages || []).length) out.push('photo');
  if (filled(p.specs).length < rule(p.category).need) out.push('specs');
  if (!p.set) out.push('set');
  if (MISC.has(p.category || '')) out.push('category');
  return out;
}

const rulesNow = async () => specRules(await Product.find({ isDraft: { $ne: true } }, 'category specs').lean());

function view(p, rule) {
  const { need, keys } = rule(p.category);
  return { ...p, id: String(p._id), lacks: lacks(p, rule), need, keys };
}

async function list() {
  const rule = await rulesNow();
  return (await Product.find({ isDraft: true }, FIELDS).sort({ createdAt: -1 }).lean()).map(p => view(p, rule));
}

async function mustBrandSet(brand, set) {
  if (!await Brand.exists({ key: brand, 'sets.key': set })) throw new Error('Такого сета нет. Обновите страницу.');
}

/**
 * Завести черновики по строкам 1С. Остаток и код — из разбора, а не с экрана: пока человек
 * смотрел, могла пройти новая загрузка. Цена придёт со следующей посылкой: черновик она видит.
 * to — { brand, set, category }, можно пустое.
 */
async function create(base, items, user, { to = {}, backupId = '' } = {}) {
  if (!isBaseKey(base)) throw new Error(`Неизвестная база 1С: ${base}`);
  if (!Array.isArray(items) || !items.length) throw new Error('Нет товаров для добавления');
  // Не создаём дубли: товар мог появиться между загрузкой и подтверждением
  const known = new Set((await Product.find({}, 'fullName name').lean()).flatMap(p => [normName(p.fullName || ''), normName(p.name || '')]));
  const sets  = new Map();
  const isKG  = BASES[base].country === 'KG';
  const created = [], skipped = [], done = [];
  for (const item of items) {
    const fresh   = await stockReview.rowOf(base, item);
    const rawName = String((fresh || item).name || '').trim();
    // В разборе название уже без единицы измерения: срезать ещё раз — «Краска, белая» станет «Краска»
    const name = !fresh && BASES[base].trimUnit ? stripUnit(rawName) : rawName;
    if (!name) continue;
    if (known.has(normName(name))) { skipped.push(name); continue; }
    const stock = Math.max(0, Math.floor(Number((fresh || item).stock) || 0));
    const code  = String((fresh || item).code || '').trim();
    const set   = String(item.set || to.set || ''), brand = String(item.set ? item.brand : to.brand || 'matkasym-home');
    try {
      if (code && await Product.exists({ [`codeByBase.${base}`]: code })) { skipped.push(`${name} (код ${code} уже у другой карточки)`); done.push(item); continue; }
      if (set && !sets.has(`${brand}::${set}`)) { await mustBrandSet(brand, set); sets.set(`${brand}::${set}`, true); }
      const p = await Product.create({
        name, fullName: name, isDraft: true,
        brand: set ? brand : 'matkasym-home', set,
        price: 0, category: String(to.category || '').trim() || 'other',
        // Остаток кладём в ту базу, откуда пришёл. stock — только Кыргызстан
        stock: isKG ? stock : 0, inStock: isKG && stock > 0, stockStatus: isKG && stock > 0 ? 'in_stock' : 'out_of_stock',
        stockByBase: { [base]: stock }, inBase: { [base]: true },
        // Связь с 1С — сразу: иначе карточку, переименованную на сайте, следующая загрузка не нашла бы
        nameByBase: { [base]: rawName }, ...(code ? { codeByBase: { [base]: code } } : {}),
        ...(BASES[base].unit ? { unit: BASES[base].unit } : {}),
        bufferStock: Math.max(0, Math.floor(Number((fresh || item).buffer) || 0)),
        productStatus: 'for_sale',
      });
      created.push({ id: String(p._id), name: p.fullName }); done.push(item);
      known.add(normName(name));
    } catch (e) { skipped.push(`${name} (${e.message})`); }
  }
  // Заведённое — к снимку этой загрузки: откат удалит черновики, пока они пустые
  if (backupId && created.length) await StockBackup.updateOne({ _id: backupId }, { $addToSet: { createdIds: { $each: created.map(c => c.id) } } }).catch(() => {});
  await stockReview.rowsDone(base, done).catch(e => console.error('[stockReview]', e.message));
  return { added: created.length, skipped: skipped.length, skippedNames: skipped, created };
}

const draftById = async id => {
  const p = /^[a-f\d]{24}$/i.test(String(id)) ? await Product.findOne({ _id: id, isDraft: true }, FIELDS).lean() : null;
  if (!p) throw new Error('Черновика уже нет: его опубликовали или удалили. Обновите страницу.');
  return p;
};
const text = (v, max) => String(v ?? '').trim().slice(0, max);

/** Сохранить поля черновика. Чего в patch нет, не трогаем; код и остаток отсюда не меняются */
async function save(id, patch = {}) {
  await draftById(id);
  const set = {};
  if ('fullName' in patch) {
    set.fullName = set.name = text(patch.fullName, 300);
    if (!set.fullName) throw new Error('Введите название');
  }
  if (patch.set) {
    await mustBrandSet(String(patch.brand || ''), String(patch.set));
    Object.assign(set, { brand: String(patch.brand), set: String(patch.set) });
  }
  if ('category' in patch) {
    set.category = text(patch.category, 100) || 'other';
    if (set.category === 'kit-part') throw new Error('Детали комплектов назначают в карточке комплекта');
  }
  if (Array.isArray(patch.images)) set.images = patch.images.map(u => text(u, 1000)).filter(u => /^https?:\/\//i.test(u)).slice(0, 30);
  if (Array.isArray(patch.specs))  set.specs  = filled(patch.specs).slice(0, 40).map(s => ({ key: text(s.key, 100), value: text(s.value, 300) }));
  if (Object.keys(set).length) await Product.updateOne({ _id: id, isDraft: true }, { $set: set });
  return view(await draftById(id), await rulesNow());
}

const WORDS = { photo: 'фото', specs: 'характеристики', set: 'сет', category: 'категория' };

/** Черновик → карточка. announce(товар, кто) — рассылка «Новый товар» */
async function publish(id, user, announce) {
  const p = await draftById(id);
  const miss = lacks(p, await rulesNow());
  if (miss.length) throw new Error(`Не хватает: ${miss.map(k => WORDS[k]).join(', ')}.`);
  const by = { id: user._id, name: user.name, email: user.email };
  // Условие в запросе: нажали двое разом — рассылка уйдёт одна
  const r = await Product.updateOne({ _id: id, isDraft: true }, { $set: { isDraft: false } });
  if (!r.modifiedCount) throw new Error('Этот товар уже опубликовали.');
  const card = { ...p, isDraft: false };
  await ProductLog.create({ action: 'added', productId: p._id, productName: p.fullName, sku: p.sku || '', brand: p.brand, source: 'sync_1c', changedBy: by })
    .catch(e => console.error('[drafts] журнал:', e.message));
  if (announce) await Promise.resolve(announce(card, by)).catch(e => console.error('[drafts] рассылка:', e.message));
  return { id: String(id), name: p.fullName };
}

/** Удалить черновик. Строка 1С вернётся в «Новые» со следующей записью остатков */
async function remove(id) {
  await draftById(id);
  await Product.deleteOne({ _id: id, isDraft: true });
  return { ok: true };
}

module.exports = { list, create, save, publish, remove, specRules, lacks };
