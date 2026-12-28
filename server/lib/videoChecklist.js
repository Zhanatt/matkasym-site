/**
 * Видео (/admin/video): таблица «товар × день». Слева товары Маткасыма по сетам, справа дни месяца, галочка — в этот день сняли видео.
 * Ничего не считаем и не планируем: галочки смотрят сами. Отмечают все, кому открыта админка.
 *
 * Знак в ячейке — запись VideoDay (товар + день по Бишкеку, кто поставил): галочка «сняли» (kind 'shot') или кружок «план» (kind 'plan').
 * В ячейке один знак: галочка поверх кружка его заменяет. План можно и на будущие дни, галочку — нет. Убрать знак — удалить запись.
 * Product.hasVideo («видео есть») держим в ладу (кружки не в счёт): есть хоть одна галочка или прежняя отметка — true. Второго признака не заводить:
 * его переносит слияние дублей (lib/cardMerge.js). Прежние отметки (VideoMark до 28.12.2026 и выполненные VideoSchedule)
 * видны в своих днях как «старые»: их не снимают.
 * Цен и остатков числом здесь нет: список открыт всем ролям.
 */
const Product       = require('../models/Product');
const Brand         = require('../models/Brand');
const VideoDay      = require('../models/VideoDay');
const VideoMark     = require('../models/VideoMark');
const VideoSchedule = require('../models/VideoSchedule');
const { withHidden } = require('./drafts');

const TZ = 6 * 3600e3;   // дни — по Бишкеку
// Как в каталоге: без деталей комплектов, без ждущих приёмки и без того, что ещё не товар (lib/productLaunch.js).
// Черновики, скрытые и вторые карточки прячет сама модель (lib/drafts.js)
const LISTED = {
  productStatus:  { $nin: ['kit_part', 'test_sale', 'planned', 'in_development'] },
  category:       { $ne: 'kit-part' },
  pendingReceive: { $ne: true },
};
const FIELDS = 'fullName name sku brand set alsoIn category images stock inStock isKit kitType productStatus maker isSupplied';
const available = p => p.stock > 0 || !!p.inStock || (!!p.isKit && p.kitType === 'independent');
const isGone    = p => p.productStatus === 'discontinued' && !available(p);   // снят с производства, и на складе нет
// Только товары Маткасыма: «Кто сделал — Маткасым», а без этой пометки — только явно не привозной. IKEA и Китай не снимаем
const isOwn     = p => p.maker === 'matkasym' || (!p.maker && p.isSupplied === false);
const shown     = p => isOwn(p) && !isGone(p);
// Здесь порядок свой: на сайте первым стоит KYZMAT, и список открывался бы с десятков труб
const FIRST = ['matkasym-home', 'matkasym-shaar'];
const rank  = b => (FIRST.indexOf(b.key) + 1 || FIRST.length + 1);
const place = (brand, set) => `${brand}::${set}`;
const setsOf = p => [...new Set([[p.brand, p.set], ...(p.alsoIn || []).map(a => [a.brand || p.brand, a.set])].filter(x => x[1]).map(x => place(...x)))];
const dayOf = d => new Date(new Date(d).getTime() + TZ).toISOString().slice(0, 10);
const ID = /^[a-f\d]{24}$/i, DAY = /^\d{4}-\d{2}-\d{2}$/, MONTH = /^\d{4}-\d{2}$/;

const ownProducts = async (extra = {}, fields = FIELDS) => (await Product.find({ ...LISTED, ...extra }, fields).lean()).filter(shown);

/** Товары и сеты для таблицы */
async function list() {
  const [products, brands] = await Promise.all([
    ownProducts(),
    Brand.find({}, 'key label order sets.key sets.label sets.order').sort({ order: 1 }).lean(),
  ]);
  return {
    today: dayOf(Date.now()),
    brands: brands.sort((x, y) => rank(x) - rank(y)).map(b => ({ key: b.key, label: b.label, sets: [...(b.sets || [])].sort((x, y) => (x.order ?? 999) - (y.order ?? 999)).map(s => ({ key: place(b.key, s.key), label: s.label || s.key })) })),
    products: products.map(p => ({ id: String(p._id), name: p.fullName || p.name, sku: p.sku || '', brand: p.brand, image: p.images?.[0] || '', stock: available(p), sets: setsOf(p) })),
  };
}

// Спрятанный дубль → оставшаяся карточка: его галочки показываем у неё
async function twinsOf(ids) {
  const twins = await withHidden(async () => Product.find({ mergedInto: ids ? { $in: ids } : { $ne: null } }, 'mergedInto').lean());
  return new Map(twins.map(x => [String(x._id), String(x.mergedInto)]));
}

// Прежние отметки «снято», не отменённые потом: { товар: [{ day, by }] }
async function oldOf(ids) {
  const home = await twinsOf(ids);
  const where = ids ? { product: { $in: [...ids, ...home.keys()] } } : {};
  const [marks, shoots] = await Promise.all([
    VideoMark.find(where, 'product log').lean(),
    VideoSchedule.find({ ...where, isCompleted: true }, 'product frontman completedAt plannedDate').populate('frontman', 'name').lean(),
  ]);
  const logs = new Map();
  const add = (product, x) => { const k = home.get(String(product)) || String(product); if (!logs.has(k)) logs.set(k, []); logs.get(k).push(x); };
  shoots.forEach(s => add(s.product, { done: true, by: s.frontman?.name || '', at: s.completedAt || s.plannedDate }));
  marks.forEach(m => (m.log || []).forEach(x => add(m.product, x)));
  const out = new Map();
  logs.forEach((log, k) => {
    const st = [];
    log.sort((a, b) => new Date(a.at) - new Date(b.at)).forEach(x => (x.done ? (x.at && st.push({ day: dayOf(x.at), by: x.by || '' })) : st.pop()));
    if (st.length) out.set(k, st);
  });
  return out;
}

/** Знаки месяца: { товар: { 'ГГГГ-ММ-ДД': { by, mine, old, plan } } } */
async function days(month, user) {
  if (!MONTH.test(String(month))) throw new Error('Неверный месяц');
  const from = `${month}-01`, to = `${month}-31`;
  const [ticks, old, home, products] = await Promise.all([
    VideoDay.find({ day: { $gte: from, $lte: to } }, 'product day kind by byId').lean(),
    oldOf(),
    twinsOf(),
    ownProducts({}, '_id maker isSupplied productStatus stock inStock isKit kitType'),
  ]);
  const ok = new Set(products.map(p => String(p._id)));
  const out = {};
  const put = (id, day, x) => { if (!ok.has(id)) return; (out[id] = out[id] || {})[day] = out[id][day] || x; };
  ticks.forEach(t => put(home.get(String(t.product)) || String(t.product), t.day, { by: t.by || '', mine: !!t.byId && t.byId === String(user?._id), ...(t.kind === 'plan' ? { plan: true } : {}) }));
  old.forEach((list, id) => list.forEach(o => o.day >= from && o.day <= to && put(id, o.day, { by: o.by, old: true })));
  return out;
}

const SHOT = { $ne: 'plan' };   // у старых записей поля нет — это галочки
const view = (x, user) => (x ? { by: x.by || '', mine: x.byId === String(user._id), ...(x.kind === 'plan' ? { plan: true } : {}) } : null);

/**
 * Поставить или убрать знак: kind 'shot' — галочка, 'plan' — кружок. Ставит нужное значение, а не «наоборот»:
 * двое нажали разом — останется один знак, первого. Убрать — только знак этого вида.
 */
async function tick(body, user) {
  const { id, day, done } = body || {};
  const kind = body?.kind ?? 'shot';
  if (!ID.test(String(id)) || !DAY.test(String(day)) || typeof done !== 'boolean' || !['shot', 'plan'].includes(kind)) throw new Error('Неверная ячейка');
  if (Number.isNaN(Date.parse(day)) || dayOf(Date.parse(day)) !== day) throw new Error('Неверный день');
  if (kind === 'shot' && done && day > dayOf(Date.now())) throw new Error('Этот день ещё не наступил — сюда можно поставить только план');
  const [p] = await ownProducts({ _id: id }, '_id hasVideo maker isSupplied productStatus stock inStock isKit kitType');
  if (!p) throw new Error('Этого товара уже нет в списке. Обновите страницу.');
  const who = { by: user.name || user.email || '', byId: String(user._id) };
  if (done) {
    // В ячейке был другой знак — меняем его на этот
    const r = await VideoDay.updateOne({ product: p._id, day, kind: kind === 'plan' ? SHOT : 'plan' }, { $set: { kind, ...who } });
    if (!r?.modifiedCount) {
      try {
        await VideoDay.updateOne({ product: p._id, day }, { $setOnInsert: { kind, ...who } }, { upsert: true });
      } catch (e) { if (e.code !== 11000) throw e; }   // второй нажал одновременно — знак уже стоит
    }
  } else {
    await VideoDay.deleteOne({ product: p._id, day, kind: kind === 'plan' ? 'plan' : SHOT });
  }
  // timestamps: false — карточку не правили, «изменён» у неё не сдвигаем
  const shot = await VideoDay.countDocuments({ product: p._id, kind: SHOT }) || (await oldOf([p._id])).size;
  await Product.updateOne({ _id: p._id, hasVideo: shot ? { $ne: true } : true }, { $set: { hasVideo: !!shot } }, { timestamps: false });
  return { id: String(p._id), day, tick: view(await VideoDay.findOne({ product: p._id, day }, 'kind by byId').lean(), user) };
}

module.exports = { list, days, tick, isOwn, dayOf };
