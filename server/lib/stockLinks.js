/**
 * «Связи с 1С»: какие карточки не связаны с товаром 1С и что с ними делать. Решает человек кнопками,
 * сам этот код ничего не связывает и не прячет.
 *
 * Список каждый раз считается заново из карточек и последней посылки (lib/stockDirectory.js), хранятся
 * только решения (StockLinkAction). Похожесть названий — lib/linkMatch.js.
 *
 * Главное правило: один код 1С — одна карточка. Два хозяина у кода задвоили бы остаток, поэтому
 * у дублей код переходит, а не копируется, а вторая карточка прячется (Product.mergedInto).
 * Цены здесь не меняются.
 */
const { BASES, BASE_KEYS, STOCK_SUM_BASES, isBaseKey, normName } = require('./stockBases');
const { buildIndex, compare, tokens, pieces } = require('./linkMatch');
const { withStockLock } = require('./stockLock');
const { withHidden } = require('./drafts');
const cardMerge = require('./cardMerge');
const stockReview = require('./stockReview');
const Product         = require('../models/Product');
const StockLog        = require('../models/StockLog');
const ChangeLog       = require('../models/ChangeLog');
const StockReview     = require('../models/StockReview');
const StockDirectory  = require('../models/StockDirectory');
const StockLinkAction = require('../models/StockLinkAction');
const ProductReview   = require('../models/ProductReview');
const Feedback        = require('../models/Feedback');
const Publication     = require('../models/Publication');

// Откуда у направления остаток и цены. Первая база — главная: без неё карточка в списке всегда,
// вторая — только если в ней нашёлся очень похожий товар
const HOMES = { 'matkasym-shaar': ['matkasym', 'makein'], 'matkasym-home': ['makein', 'matkasym'] };
const LINK_BASES = ['matkasym', 'makein'];
const NOT_YET  = new Set(['kit_part', 'test_sale', 'planned', 'in_development']);
const MIN = 0.6, MIN_SECOND = 0.75;      // порог похожести в главной базе и во второй
const HISTORY = 100;

const FIELDS = 'fullName name sku brand set category unit productStatus isKit isDraft images driveImages specs stock bufferStock mergedInto mergedAt offSite '
  + 'stockByBase codeByBase nameByBase nameAckByBase inBase bufferByBase';
const BY_BASE = ['stockByBase', 'codeByBase', 'nameByBase', 'nameAckByBase', 'inBase', 'bufferByBase'];

const cardName = p => p.fullName || p.name || '';
const codeAt   = (p, base) => String(p.codeByBase?.[base] || '').trim();
const rowKey   = r => (r.code ? r.code : `n:${normName(r.name)}`);
const pairKey  = (a, b) => [String(a), String(b)].sort().join('|');
const isId     = id => /^[a-f\d]{24}$/i.test(String(id || ''));
const isCopy   = p => /копия/i.test(cardName(p));
// Без кода карточку находят по названию: остаток у неё живой, хотя связь и не записана
const byNameAt = (p, base) => !codeAt(p, base) && !!p.inBase?.[base] && (p.stockByBase?.[base] || 0) > 0;
// В каких базах 1С товар есть. Казахстан тоже считается: такую карточку с сайта не снимаем
const inBases  = p => BASE_KEYS.filter(b => codeAt(p, b) || byNameAt(p, b));
const photos   = p => (p.images || []).length + (p.driveImages || []).length;

// ── Что лежит в 1С ──────────────────────────────────────────────────────────

const cache = new Map();   // база → { stamp, rows, index }: разбор тысячи названий на каждый запрос не нужен
async function directory(base) {
  let d = await StockDirectory.findOne({ base }).lean();
  if (!d) {
    // Посылки на новой версии ещё не было — хватит того, что осталось от прошлой загрузки
    const r = await StockReview.findOne({ base }).lean();
    d = { at: r?.at || null, partial: true, items: (r?.newItems || []).filter(i => !i.isGroup).map(i => ({ code: i.code || '', name: i.name, stock: i.stock, unit: '' })) };
  }
  const stamp = `${d.partial ? 'p' : ''}${d.at ? new Date(d.at).getTime() : 0}|${d.items.length}`;
  if (cache.get(base)?.stamp !== stamp) cache.set(base, { stamp, at: d.at, partial: !!d.partial, rows: d.items, index: buildIndex(d.items, r => r.name) });
  return cache.get(base);
}

// Похожие среди самих карточек. Названия меняются редко, а список считается после каждой кнопки
let cardIndex = { stamp: '', index: null };
function twinsOf(cards) {
  const list = cards.map(p => ({ id: String(p._id), name: cardName(p) }));
  const stamp = list.map(x => `${x.id}${x.name}`).join('|');
  if (cardIndex.stamp !== stamp) cardIndex = { stamp, index: buildIndex(list, x => x.name) };
  const byId = new Map(cards.map(p => [String(p._id), p]));
  return name => cardIndex.index.find(name, MIN).map(h => ({ ...h, item: byId.get(h.item.id) }));
}

const allCards = () => withHidden(async () => await Product.find({}, FIELDS).lean());

// ── Список ──────────────────────────────────────────────────────────────────

// Из каких баз сложился остаток: [{ base, label, n, old? }]. old — последняя загрузка базы товар не нашла
const partsOf = (byBase, inBase) => STOCK_SUM_BASES.filter(b => byBase?.[b] > 0)
  .map(b => ({ base: b, label: BASES[b].label, n: byBase[b], ...(inBase && !inBase[b] ? { old: true } : {}) }));

const cardView = (p, extra) => ({
  id: String(p._id), name: cardName(p), sku: p.sku || '', img: p.images?.[0] || '', photos: photos(p), brand: p.brand, stock: p.stock || 0, of: partsOf(p.stockByBase, p.inBase || {}), unit: p.unit || 'шт',
  draft: !!p.isDraft || !!p.offSite, ...(p.offSite ? { off: true } : {}), ...(extra ? { parts: pieces(cardName(p), extra) } : {}),
});
const rowView = (base, r, extra) => ({
  base, baseLabel: BASES[base].label, code: r.code, name: r.name, stock: r.stock, unit: r.unit || 'шт', ...(extra ? { parts: pieces(r.name, extra) } : {}),
});

// Сколько станет на карточке, если отдать ей этот товар 1С
const withAfter = (p, base, view) => {
  const next = { ...p.stockByBase, [base]: view.stock };
  return { ...view, after: sumKG(next), of: partsOf(next, { ...p.inBase, [base]: true }) };
};

// Вопрос словами — по тому, что именно разошлось
function askText(hits) {
  if (hits.length > 1) return 'Какой из них?';
  const { extraA, extraB } = hits[0], all = [...extraA, ...extraB];
  const both = f => extraA.some(f) && extraB.some(f);
  if (both(t => t.kind === 'size')) return 'Размеры разные. Это один товар?';
  if (all.some(t => t.kind === 'size')) return 'Размер указан только с одной стороны. Это один товар?';
  if (all.some(t => t.color)) return 'Цвет отличается. Это один товар?';
  return 'Названия отличаются. Это один товар?';
}

// Товары, которых в 1С искать незачем: у комплекта там только части, у услуги строки нет вовсе
const KINDS = { kit: 'Комплекты', part: 'Части комплектов', planned: 'Запланированы', in_development: 'В разработке', test_sale: 'Пробная продажа', discontinued: 'Сняты с производства' };
function kindOf(p) {
  if (p.isKit) return 'kit';
  if (p.category === 'kit-part' || p.productStatus === 'kit_part') return 'part';
  if (!HOMES[p.brand]) return `brand:${String(p.brand || '').replace(/^matkasym-/, '').toUpperCase()}`;
  if (NOT_YET.has(p.productStatus)) return p.productStatus;
  return p.productStatus === 'discontinued' && !p.stock ? 'discontinued' : '';
}
/** → [{ kind, label, names }] — видны на сайте, в 1С их нет и быть не должно. Решает по ним человек, раздел только показывает */
function asideOf(cards) {
  const by = new Map();
  for (const p of cards) {
    const kind = !p.isDraft && !inBases(p).length && kindOf(p);
    if (!kind) continue;
    if (!by.has(kind)) by.set(kind, []);
    by.get(kind).push(cardName(p));
  }
  return [...by].map(([kind, names]) => ({ kind, label: KINDS[kind] || kind.slice(6) || 'Без направления', names: names.sort() })).sort((a, b) => b.names.length - a.names.length);
}

const vague = t => (t.kind === 'word' ? !t.color && !t.latin : /^ip\d/.test(t.key));

/**
 * → { pairs, dups, asks, none, ... }: уверенные пары, две карточки одного товара, вопросы, нет в 1С; ещё
 * one — есть в другой базе, todo — внесут в 1С, off — сняты с сайта, aside — в 1С их не бывает.
 * decided — решения, которые помним: ключ → { id, by, at }.
 */
function build(cards, dirs, decided) {
  const all = cards.filter(p => !p.mergedInto), live = all.filter(p => !p.offSite), gone = all.filter(p => p.offSite);
  const pairs = [], dups = [], asks = [], none = [], one = [], todo = [];
  const seen = new Set();                                  // пара карточек показывается один раз
  const shown = live.filter(p => !p.isDraft && !kindOf(p));
  const twins = twinsOf(live.filter(p => !p.isKit && p.category !== 'kit-part'));

  const addDup = (a, b, kind, base, row, cmp) => {
    const key = pairKey(a._id, b._id);
    if (seen.has(key)) return true;
    if (decided.has(`apart|${key}`) || conflict(a, b)) return false;
    seen.add(key);
    const c = cmp || compare(tokens(cardName(a)), tokens(cardName(b)));
    // Советуем ту, что с фото: её видел покупатель. Фото у обеих — ту, где остаток
    const best = [a, b].sort((x, y) => !!(x.isDraft || x.offSite) - !!(y.isDraft || y.offSite) || !!photos(y) - !!photos(x) || (y.stock || 0) - (x.stock || 0) || !!codeAt(y, base) - !!codeAt(x, base))[0];
    dups.push({ key, kind, base, row: row ? { code: row.code, name: row.name } : null, best: String(best._id),
      a: cardView(a, c.extraA), b: cardView(b, c.extraB), ...sumOf(a, b, row && !codeAt(a, base) && !codeAt(b, base) ? { base, row } : null) });
    return true;
  };

  for (const base of LINK_BASES) {
    const { index } = dirs[base];
    const owners = new Map(all.filter(p => codeAt(p, base)).map(p => [codeAt(p, base), p]));
    const ownerOf = r => (r.code ? owners.get(r.code) : null);
    const claims = new Map();

    for (const p of shown) {
      if (codeAt(p, base) || !HOMES[p.brand].includes(base)) continue;
      // Её товар 1С уже нашёлся по названию, но в неполном списке его нет: предложили бы чужой
      if (dirs[base].partial && byNameAt(p, base)) continue;
      const main = HOMES[p.brand][0] === base, id = String(p._id);
      const ok = h => !h.otherColor && (main || !h.otherKind) && !decided.has(`no|${base}|${id}|${rowKey(h.item)}`) && (main || p.brand !== 'matkasym-shaar' || h.item.stock > 0);
      const hits = index.find(cardName(p), main ? MIN : MIN_SECOND, main).filter(ok);
      let sure = hits.filter(h => h.sure);
      // «50х40х20» и «500х400х200» — один щит, но в 1С они бывают двумя строками: берём записанный так же
      if (sure.length > 1 && sure.some(h => h.exact)) sure = sure.filter(h => h.exact);

      if (sure.length === 1) {
        const h = sure[0], owner = ownerOf(h.item);
        if (!owner) { const k = rowKey(h.item); if (!claims.has(k)) claims.set(k, []); claims.get(k).push({ p, h }); continue; }
        if (addDup(p, owner, isCopy(p) ? 'copy' : 'same', base, h.item)) continue;
      }
      // Старая копия рабочей карточки: остатка нет, а всё, что в её названии, есть и у другой.
      // Лишними у другой могут быть слова и «IP31», но не имя, число, размер, цвет, «+» или «без»: это уже другой товар
      if (main && (!p.stock || isCopy(p))) {
        const twin = twins(cardName(p)).find(h => String(h.item._id) !== id && !h.item.isDraft && (h.sure || (!h.extraA.length && h.score >= 0.75 && h.extraB.every(vague)))
          && !decided.has(`apart|${pairKey(id, h.item._id)}`) && (h.item.stock > 0 || photos(h.item) || codeAt(h.item, base)));
        if (twin && addDup(p, twin.item, 'copy', base, null)) continue;
      }
      const free = (sure.length > 1 ? sure : hits).filter(h => !ownerOf(h.item));
      if (free.length) {
        const near = free.filter(h => h.score >= free[0].score * 0.85).slice(0, 3);
        asks.push({ key: `${base}|${id}`, base, question: askText(near), card: cardView(p, near.length === 1 ? near[0].extraA : null),
          rows: near.map(h => withAfter(p, base, rowView(base, h.item, h.extraB))) });
        continue;
      }
      if (main && !decided.has(`ack|${base}|${id}`)) {
        const linked = inBases(p).map(b => BASES[b].label).join(', '), later = decided.get(`todo|${id}`);
        // Есть хотя бы в одной базе — товар из 1С, снимать его с сайта незачем
        (linked ? one : later ? todo : none).push({ key: `${base}|${id}`, base, baseLabel: BASES[base].label, card: cardView(p), linked, ...(linked ? {} : later) });
      }
    }

    // Снятый с сайта появился в 1С: сам не возвращается, спрашиваем
    for (const p of gone) {
      const id = String(p._id);
      if (HOMES[p.brand]?.[0] !== base || inBases(p).length) continue;
      const h = index.find(cardName(p), MIN, true).find(x => x.sure && !x.otherColor && !ownerOf(x.item) && !claims.has(rowKey(x.item)) && !decided.has(`no|${base}|${id}|${rowKey(x.item)}`));
      if (h) asks.push({ key: `${base}|${id}`, base, question: 'Товар скрыт с сайта, а в 1С появился. Это он? Тогда вернём на сайт.', card: cardView(p, h.extraA), rows: [withAfter(p, base, rowView(base, h.item, h.extraB))] });
    }

    for (const list of claims.values()) {
      if (list.length === 1) {
        const { p, h } = list[0];
        pairs.push({ key: `${base}|${p._id}`, base, card: cardView(p, h.extraA), row: withAfter(p, base, rowView(base, h.item, h.extraB)) });
        continue;
      }
      // Две карточки просят один товар 1С: сначала выбрать, какая остаётся
      const [one, two] = list;
      if (!addDup(one.p, two.p, 'same', base, one.h.item)) {
        list.forEach(({ p, h }) => asks.push({ key: `${base}|${p._id}`, base, question: 'Этот товар 1С подходит двум карточкам. К этой?', card: cardView(p, h.extraA), rows: [withAfter(p, base, rowView(base, h.item, h.extraB))] }));
      }
    }
  }
  // Сначала решить, какая из двух карточек остаётся, и только потом спрашивать про неё
  const twice = new Set(dups.flatMap(d => [d.a.id, d.b.id]));
  const ask = asks.filter(x => !twice.has(x.card.id));
  const big = x => x.row?.stock ?? 0;
  pairs.sort((x, y) => big(y) - big(x) || y.card.stock - x.card.stock);
  dups.sort((x, y) => y.sum - x.sum);
  ask.sort((x, y) => Math.max(...y.rows.map(r => r.stock)) - Math.max(...x.rows.map(r => r.stock)) || y.card.stock - x.card.stock);
  // Есть вопрос про ту же карточку — сначала он
  const open = new Set([...twice, ...[...pairs, ...ask].map(x => x.card.id)]);
  const rest = l => l.filter(x => !open.has(x.card.id)).sort((x, y) => y.card.stock - x.card.stock);
  const off = gone.map(p => ({ key: `off|${p._id}`, card: cardView(p), back: inBases(p).map(b => BASES[b].label).join(', '), ...decided.get(`hide|${p._id}`) }))
    .filter(x => !open.has(x.card.id)).sort((x, y) => !!y.back - !!x.back || new Date(y.at || 0) - new Date(x.at || 0));
  return { pairs, dups, asks: ask, none: rest(none), one: rest(one), todo: rest(todo), off, aside: asideOf(live) };
}

/** { sum, of } — остаток, который будет у оставшейся карточки, и из чего он. free — товар 1С, который она заодно получит */
function sumOf(keep, hide, free) {
  const next = mergedBases(keep, hide);
  if (free) { next.stockByBase[free.base] = free.row.stock; next.inBase[free.base] = true; }
  return { sum: sumKG(next.stockByBase), of: partsOf(next.stockByBase, next.inBase) };
}

async function decisions() {
  const list = await StockLinkAction.find({ undoneAt: null, type: { $in: ['no', 'apart', 'ack', 'hide', 'todo'] } }, 'keys by createdAt').lean();
  return new Map(list.flatMap(a => a.keys.map(k => [k, { id: String(a._id), by: a.by, at: a.createdAt }])));
}

async function lists() {
  const [cards, decided, ...found] = await Promise.all([allCards(), decisions(), ...LINK_BASES.map(directory)]);
  const dirs = Object.fromEntries(LINK_BASES.map((b, i) => [b, found[i]]));
  return { ...build(cards, dirs, decided), dirs };
}

const leftOf = l => l.pairs.length + l.dups.length + l.asks.length + l.none.length + l.off.filter(x => x.back).length;
async function overview() {
  const { dirs, ...l } = await lists();
  return { ...l, left: leftOf(l), partial: LINK_BASES.filter(b => dirs[b].partial).map(b => BASES[b].label), last: (await history(1))[0] || null };
}
const count = async () => leftOf(await lists());

// ── Поиск руками ────────────────────────────────────────────────────────────

const words = q => String(q || '').toLowerCase().replace(/ё/g, 'е').replace(/[×х*]/g, 'x').split(/\s+/).filter(Boolean);
const hasAll = (text, list) => { const t = words(text).join(' '); return list.every(w => t.includes(w)); };

/** Товары 1С по словам. Занятые другой карточкой тоже видны, с её названием */
async function searchRows(q, base) {
  const list = words(q);
  if (!list.length) return [];
  const cards = await allCards();
  const out = [];
  for (const b of LINK_BASES.filter(x => !base || x === base)) {
    const owners = new Map(cards.filter(p => !p.mergedInto && codeAt(p, b)).map(p => [codeAt(p, b), p]));
    for (const r of (await directory(b)).rows) {
      if (hasAll(`${r.name} ${r.code}`, list)) { const o = r.code && owners.get(r.code); out.push({ ...rowView(b, r), owner: o ? cardName(o) : '', ...(o ? { ownerCard: cardView(o) } : {}) }); }
    }
  }
  return out.sort((x, y) => !!x.owner - !!y.owner || y.stock - x.stock).slice(0, 30);
}

/** Карточки сайта по словам. base — отметить те, что в ней уже связаны */
async function searchCards(q, base) {
  const list = words(q);
  if (!list.length) return [];
  return (await allCards()).filter(p => !p.mergedInto && !p.isDraft && !p.isKit && hasAll(`${cardName(p)} ${p.sku}`, list))
    .map(p => ({ ...cardView(p), taken: isBaseKey(base) && !!codeAt(p, base) })).sort((x, y) => x.taken - y.taken || y.stock - x.stock).slice(0, 30);
}

// ── Запись ──────────────────────────────────────────────────────────────────

const who   = u => ({ id: u._id, name: u.name, email: u.email });
const plain = (v, zero) => ({ makein: zero, matkasym: zero, tubes: zero, qtop: zero, ...(v || {}) });
const ZERO  = { stockByBase: 0, codeByBase: '', nameByBase: '', nameAckByBase: '', inBase: false, bufferByBase: 0 };
const bases = p => Object.fromEntries(BY_BASE.map(f => [f, plain(p[f], ZERO[f])]));
const sumKG = byBase => STOCK_SUM_BASES.reduce((n, b) => n + (byBase[b] || 0), 0);

const hidden = fn => withStockLock(() => withHidden(fn));
async function cardById(id) {
  const p = isId(id) ? await Product.findOne({ _id: id }, FIELDS).lean() : null;
  if (!p) throw new Error('Такой карточки уже нет. Обновите страницу.');
  return p;
}
// Для слияния нужна вся карточка, а не поля списка
async function fullCard(id) {
  const p = isId(id) ? await Product.findOne({ _id: id }).lean() : null;
  if (!p) throw new Error('Такой карточки уже нет. Обновите страницу.');
  return p;
}
const mustLive = p => { if (p.mergedInto) throw new Error(`Карточка «${cardName(p)}» уже скрыта. Обновите страницу.`); return p; };

/** Записать поля карточки; общий остаток и наличие — следом за остатками баз */
async function writeCard(p, next, extra = {}) {
  const stock = sumKG(next.stockByBase);
  await Product.updateOne({ _id: p._id }, { $set: { ...next, ...extra, stock, inStock: stock > 0, stockStatus: stock > 0 ? 'in_stock' : 'out_of_stock' } });
  return stock;
}

/** Журналы остатков и правок. Уменьшение здесь не продажа — notInFile убирает его из графика продаж */
async function writeLogs(p, to, base, note, changes, user) {
  const from = p.stock || 0;
  if (to !== from) await StockLog.create({ productId: p._id, productName: cardName(p), sku: p.sku || '', delta: to - from, fromStock: from, toStock: to, source: 'manual', base, note, notInFile: to < from, changedBy: who(user) })
    .catch(e => console.error('[stockLinks] журнал остатков:', e.message));
  if (changes.length) await ChangeLog.create({ productId: p._id, productName: cardName(p) || '—', changedBy: who(user), changes })
    .catch(e => console.error('[stockLinks] журнал правок:', e.message));
}

const record = (type, user, data) => StockLinkAction.create({ type, by: user.name || user.email || '', ...data });
const reviewed = p => p.catch(e => console.error('[stockReview]', e.message));

async function rowIn(base, row) {
  if (!LINK_BASES.includes(base)) throw new Error('Неизвестная база 1С');
  const key = rowKey({ code: String(row?.code || '').trim(), name: String(row?.name || '') });
  const all = (await directory(base)).rows.filter(x => rowKey(x) === key);
  // У старых позиций 1С код изредка повторяется — тогда решает название
  const r = all.find(x => normName(x.name) === normName(row?.name || '')) || all[0];
  if (!r) throw new Error('Этого товара в 1С уже нет. Обновите страницу.');
  return r;
}

async function mustFree(base, code, except = []) {
  if (!code) return;
  const o = await Product.findOne({ [`codeByBase.${base}`]: code, _id: { $nin: except }, mergedInto: null }, 'fullName name').lean();
  if (o) throw new Error(`Этот товар 1С уже у карточки «${cardName(o)}». Обновите страницу.`);
}

const withRow = (next, base, r) => {
  next.stockByBase[base] = r.stock; next.codeByBase[base] = r.code; next.inBase[base] = true;
  // Разница названий принята человеком: в «Разных названиях» её больше не показываем
  next.nameByBase[base] = r.name; next.nameAckByBase[base] = r.name;
  return next;
};
const shownChange = shown => ({ field: 'На сайте', from: shown ? 'скрыта' : 'видна', to: shown ? 'видна' : 'скрыта, в 1С нет' });
const linkChange = (base, was, code, name) => [{ field: `Связь с 1С (${BASES[base].label})`, from: was, to: code || name }];

async function linkOne({ base, card, code, name }, user) {
  const r = await rowIn(base, { code, name });
  const p = mustLive(await cardById(card));
  if (p.isKit) throw new Error('Это комплект: в 1С лежат его части, связывать нужно их.');
  if (codeAt(p, base)) throw new Error(`Карточка «${cardName(p)}» уже связана. Обновите страницу.`);
  await mustFree(base, r.code, [p._id]);
  const before = bases(p), next = withRow(bases(p), base, r);
  const stock = await writeCard(p, next, p.offSite ? { offSite: null } : {});
  await writeLogs(p, stock, base, `связана с 1С: «${r.name}»`, [...linkChange(base, '', r.code, r.name), ...(p.offSite ? [shownChange(true)] : [])], user);
  await reviewed(stockReview.nameDone(base, p._id));
  await reviewed(stockReview.rowsDone(base, [r]));
  return { card: String(p._id), name: cardName(p), base, code: r.code, row: r.name, before: pickBase(before, base), ...(p.offSite ? { off: p.offSite } : {}), from: p.stock || 0, to: stock };
}
const pickBase = (o, base) => Object.fromEntries(BY_BASE.map(f => [f, o[f][base]]));

/** Связать одну или несколько карточек. Не вышла одна — остальные всё равно связываем и говорим, какая */
async function link(list, user, { onlySure = false } = {}) {
  if (!Array.isArray(list) || !list.length || list.length > 300) throw new Error('Не выбраны товары');
  return hidden(async () => {
    if (onlySure) {
      // Список показали человеку минуту назад: берём только то, в чём сайт уверен и сейчас
      const now = new Set((await lists()).pairs.map(x => `${x.base}|${x.card.id}|${rowKey(x.row)}`));
      list = list.filter(x => now.has(`${x.base}|${x.card}|${rowKey({ code: x.code || '', name: x.name })}`));
      if (!list.length) throw new Error('Список изменился. Обновите страницу.');
    }
    const items = [], failed = [];
    for (const x of list) {
      try { items.push(await linkOne(x, user)); }
      catch (e) { if (list.length === 1) throw e; failed.push(e.message); }
    }
    if (!items.length) throw new Error(failed[0]);
    const a = await record('link', user, { items, title: items.length === 1 ? items[0].name : `Связано товаров: ${items.length}` });
    return { id: String(a._id), done: items.length, failed, stock: items.reduce((n, i) => n + i.to - i.from, 0) };
  });
}

/** База, где у двух карточек точно разные товары 1С: оставить одну — потерять остаток другой */
function conflict(a, b) {
  return BASE_KEYS.find(x => {
    const [ca, cb, sa, sb] = [codeAt(a, x), codeAt(b, x), a.stockByBase?.[x] || 0, b.stockByBase?.[x] || 0];
    if (ca && cb) return ca !== cb;
    return !!(ca || cb) && sa > 0 && sb > 0 && sa !== sb;
  });
}

/**
 * Связи и остатки оставшейся карточки. Свой код и остаток — её; чего у неё нет, переходит со второй.
 * Пустая связь живой остаток не вытесняет: код с нулём уступает карточке, которую 1С находит по названию.
 * → { ...поля по базам, moved: [базы, что перешли] }
 */
function mergedBases(keep, hide) {
  const k = bases(keep), h = bases(hide), moved = [];
  for (const b of BASE_KEYS) {
    const [mine, his] = [k.codeByBase[b], h.codeByBase[b]];
    const [has, hisHas] = [k.stockByBase[b] > 0, h.stockByBase[b] > 0];
    const takes = his ? !mine && (hisHas || !has) : !has && hisHas;
    if (!takes) continue;
    BY_BASE.forEach(f => { if (f !== 'bufferByBase' || h[f][b]) k[f][b] = h[f][b]; });
    k.nameAckByBase[b] = h.nameByBase[b];
    moved.push(b);
  }
  return { ...k, moved };
}

async function twoCards(keep, hide) {
  const k = mustLive(await fullCard(keep)), h = mustLive(await fullCard(hide));
  if (String(k._id) === String(h._id)) throw new Error('Это одна и та же карточка');
  if (k.isDraft && !h.isDraft) throw new Error(`«${cardName(k)}» ещё не на сайте. Оставьте другую карточку.`);
  if (k.offSite) throw new Error(`«${cardName(k)}» скрыта с сайта. Оставьте другую карточку или сначала верните эту.`);
  if (k.isKit || h.isKit) throw new Error('Комплект так скрыть нельзя.');
  if (await Product.findOne({ 'kitParts.product': h._id, isKit: true }, '_id').lean()) throw new Error(`«${cardName(h)}» входит в комплект. Оставьте её или сначала уберите из комплекта.`);
  const clash = conflict(k, h);
  if (clash) throw new Error(`В 1С (${BASES[clash].label}) это два разных товара, у каждого свой остаток. Нажмите «Это разные».`);
  return [k, h];
}

// Отзывы и публикации записаны на саму карточку, вместе с ней и прячутся
const TIED = [['отзывы', ProductReview], ['замечания', Feedback], ['публикации', Publication]];
async function tiedTo(id) {
  const n = await Promise.all(TIED.map(async ([, model]) => { try { return await model.countDocuments({ product: id }); } catch { return 0; } }));
  return TIED.flatMap(([label], i) => (n[i] ? [`${label} (${n[i]})`] : []));
}

/** До нажатия: что перейдёт к keep и что останется только на hide. Ничего не пишет */
async function mergePlan({ keep, hide }) {
  return withHidden(async () => {
    const [k, h] = await twoCards(keep, hide);
    const { moves, left, photos: more, prices } = cardMerge.plan(k, h);
    return { moves, left: [...left, ...await tiedTo(h._id)], photos: more, prices };
  });
}

/**
 * Две карточки одного товара: keep остаётся, hide прячется. row — товар 1С, если он пока ничей,
 * photos — добавить фото второй, если они есть у обеих. Что переходит — lib/cardMerge.js.
 */
async function merge({ keep, hide, base, row, photos: withPhotos }, user) {
  return hidden(async () => {
    const [k, h] = await twoCards(keep, hide);
    const { moved, ...next } = mergedBases(k, h);
    let linked = null;
    if (row && LINK_BASES.includes(base) && !next.codeByBase[base]) {
      const r = await rowIn(base, row);
      await mustFree(base, r.code, [k._id, h._id]);
      withRow(next, base, r);
      linked = { base, code: r.code, name: r.name };
    }
    const { ops, moves } = cardMerge.plan(k, h, { withPhotos: withPhotos === true });

    const empty = Object.fromEntries(BY_BASE.map(f => [f, plain({}, ZERO[f])]));
    // Сначала прячем вторую: оборвись запись посередине, код не окажется у двух карточек сразу
    await writeCard(h, empty, { mergedInto: k._id, mergedAt: new Date() });
    const stock = await writeCard(k, next, cardMerge.apply(k, ops));
    const at = moved[0] || linked?.base || base || '';
    await writeLogs(h, 0, at, `скрыта, осталась «${cardName(k)}»`, [{ field: 'Вторая карточка', from: 'видна', to: `скрыта, осталась «${cardName(k)}»` }], user);
    await writeLogs(k, stock, at, `остаток со второй карточки «${cardName(h)}»`, [...moved.filter(b => codeAt(h, b)).flatMap(b => linkChange(b, '', codeAt(h, b))), ...(linked ? linkChange(base, '', linked.code, linked.name) : []),
      ...(moves.length ? [{ field: 'Перешло со второй карточки', from: '', to: moves.join(', ') }] : [])], user);
    if (linked) await reviewed(stockReview.rowsDone(base, [linked]));

    const a = await record('merge', user, { title: cardName(k), items: [{
      keep: String(k._id), name: cardName(k), hide: String(h._id), hideName: cardName(h), moved, linked, ops, moves,
      keepBefore: bases(k), hideBefore: bases(h), from: k.stock || 0, to: stock,
    }] });
    return { id: String(a._id), stock, name: cardName(k) };
  });
}

/** «Не тот товар» — эту пару больше не предлагаем */
async function notPair({ base, card, rows }, user) {
  if (!LINK_BASES.includes(base) || !Array.isArray(rows) || !rows.length || rows.length > 10) throw new Error('Не выбран товар 1С');
  const p = await cardById(card);
  const a = await record('no', user, { title: cardName(p), items: rows.map(r => ({ name: cardName(p), base, row: String(r?.name || '').slice(0, 300) })),
    keys: rows.map(r => `no|${base}|${p._id}|${rowKey({ code: String(r?.code || '').trim(), name: String(r?.name || '') })}`) });
  return { id: String(a._id) };
}
/** «Это разные» — две карточки больше не показываем как один товар */
async function apart({ a, b }, user) {
  const [x, y] = [await cardById(a), await cardById(b)];
  const r = await record('apart', user, { title: cardName(x), items: [{ name: cardName(x), row: cardName(y) }], keys: [`apart|${pairKey(x._id, y._id)}`] });
  return { id: String(r._id) };
}
/** «Так и есть» — в 1С этого товара нет, из списка убираем. Появится похожий — карточка вернётся вопросом */
async function ack({ base, card }, user) {
  if (!LINK_BASES.includes(base)) throw new Error('Неизвестная база 1С');
  const p = await cardById(card);
  const r = await record('ack', user, { title: cardName(p), items: [{ name: cardName(p), base }], keys: [`ack|${base}|${p._id}`] });
  return { id: String(r._id) };
}

/** «Скрыть с сайта»: в 1С такого товара нет. Карточка и всё, что на ней, остаются, вернуть можно отменой */
async function hide({ card }, user) {
  return hidden(async () => {
    const p = mustLive(await cardById(card));
    if (p.offSite) throw new Error('Эта карточка уже скрыта. Обновите страницу.');
    if (inBases(p).length) throw new Error(`«${cardName(p)}» есть в 1С (${inBases(p).map(b => BASES[b].label).join(', ')}), скрывать её не нужно. Обновите страницу.`);
    if (p.isKit) throw new Error('Комплект так скрыть нельзя.');
    if (await Product.findOne({ 'kitParts.product': p._id, isKit: true }, '_id').lean()) throw new Error(`«${cardName(p)}» входит в комплект. Сначала уберите её из комплекта.`);
    await Product.updateOne({ _id: p._id }, { $set: { offSite: new Date() } });
    await writeLogs(p, p.stock || 0, '', '', [shownChange(false)], user);
    const r = await record('hide', user, { title: cardName(p), items: [{ card: String(p._id), name: cardName(p) }], keys: [`hide|${p._id}`] });
    return { id: String(r._id) };
  });
}
/** «Оставить, внесу в 1С»: карточка на сайте, а сама встаёт в список на внесение. Появится в 1С — уйдёт в пары */
async function todo({ card }, user) {
  const p = mustLive(await cardById(card));
  if (p.offSite) throw new Error('Эта карточка скрыта с сайта. Сначала верните её.');
  const r = await record('todo', user, { title: cardName(p), items: [{ card: String(p._id), name: cardName(p) }], keys: [`todo|${p._id}`] });
  return { id: String(r._id) };
}

async function unhide(i, user) {
  const p = await cardById(i.card);
  if (!p.offSite || p.mergedInto) throw new Error(LATER);
  await Product.updateOne({ _id: p._id }, { $set: { offSite: null } });
  await writeLogs(p, p.stock || 0, '', '', [shownChange(true)], user);
}

// ── Отмена и история ────────────────────────────────────────────────────────

const LATER = 'Эту карточку после этого уже меняли. Отмените сначала более новое действие.';

async function unlink(i, user) {
  const p = await cardById(i.card);
  if (p.mergedInto || (i.code ? codeAt(p, i.base) !== i.code : normName(p.nameByBase?.[i.base] || '') !== normName(i.row))) throw new Error(LATER);
  const next = bases(p);
  BY_BASE.forEach(f => { next[f][i.base] = i.before[f]; });
  const stock = await writeCard(p, next, i.off ? { offSite: i.off } : {});
  await writeLogs(p, stock, i.base, 'связь с 1С отменена', [...linkChange(i.base, i.code || i.row, ''), ...(i.off ? [shownChange(false)] : [])], user);
}

async function unmerge(i, user) {
  const h = await fullCard(i.hide);
  if (String(h.mergedInto || '') !== i.keep) throw new Error(LATER);
  const k = await Product.findOne({ _id: i.keep }).lean();
  if (!k) {
    // Оставшуюся карточку с тех пор удалили: возвращаем вторую со всем, что у неё было
    for (const b of BASE_KEYS) await mustFree(b, i.hideBefore.codeByBase[b], [h._id]);
    const stock = await writeCard(h, i.hideBefore, { mergedInto: null, mergedAt: null });
    return writeLogs(h, stock, i.moved[0] || '', 'карточка возвращена', [{ field: 'Вторая карточка', from: 'скрыта', to: 'видна' }], user);
  }
  if (k.mergedInto) throw new Error(LATER);
  // Коды, которые перешли, должны быть ещё здесь: иначе их вернут поверх более нового решения
  const all = [...i.moved.map(b => ({ b, code: i.hideBefore.codeByBase[b] })), ...(i.linked ? [{ b: i.linked.base, code: i.linked.code }] : [])];
  if (all.some(({ b, code }) => code && codeAt(k, b) !== code)) throw new Error(LATER);
  for (const b of BASE_KEYS) await mustFree(b, i.hideBefore.codeByBase[b], [k._id, h._id]);
  const kNext = bases(k), hNext = i.hideBefore;
  for (const { b } of all) {
    // Остаток мог обновиться следующей посылкой: второй карточке возвращаем нынешний, а не старый
    if (i.moved.includes(b)) hNext.stockByBase[b] = kNext.stockByBase[b];
    BY_BASE.forEach(f => { kNext[f][b] = i.keepBefore[f][b]; });
  }
  const back = cardMerge.revert(k, i.ops || []);
  // Решения первых минут раздела: тогда переходили только фото и характеристики, целиком
  if (i.filled?.includes('images') && same(k.images, h.images) && same(k.driveImages, h.driveImages)) Object.assign(back, { images: [], driveImages: [] });
  if (i.filled?.includes('specs') && same(k.specs, h.specs)) back.specs = [];
  const kStock = await writeCard(k, kNext, back);
  const hStock = await writeCard(h, hNext, { mergedInto: null, mergedAt: null });
  const at = all[0]?.b || '';
  await writeLogs(k, kStock, at, `вторая карточка «${i.hideName}» возвращена`, [{ field: 'Вторая карточка', from: `скрыта «${i.hideName}»`, to: 'возвращена' }, ...(i.moves?.length ? [{ field: 'Перешло со второй карточки', from: i.moves.join(', '), to: 'убрано' }] : [])], user);
  await writeLogs(h, hStock, at, 'карточка возвращена', [{ field: 'Вторая карточка', from: 'скрыта', to: 'видна' }], user);
}
const same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

/** Отменить решение. Пачку отменяем целиком; карточки, которые с тех пор изменили, не трогаем и считаем */
async function undo(id, user) {
  if (!isId(id)) throw new Error('Действие не найдено');
  return hidden(async () => {
    const a = await StockLinkAction.findById(id).lean();
    if (!a || a.undoneAt) throw new Error('Это действие уже отменили. Обновите страницу.');
    let skipped = 0;
    if (a.type === 'merge') await unmerge(a.items[0], user);
    if (a.type === 'hide') await unhide(a.items[0], user);
    if (a.type === 'link') {
      for (const i of a.items) {
        try { await unlink(i, user); } catch (e) { if (a.items.length === 1) throw e; skipped++; }
      }
      if (skipped === a.items.length) throw new Error(LATER);
    }
    await StockLinkAction.updateOne({ _id: a._id }, { $set: { undoneAt: new Date(), undoneBy: user.name || user.email || '' } });
    return { ok: true, skipped };
  });
}

async function history(limit = HISTORY) {
  const list = await StockLinkAction.find({}).sort({ createdAt: -1 }).limit(limit).lean();
  return list.map(a => ({
    id: String(a._id), type: a.type, title: a.title, by: a.by, at: a.createdAt, undoneAt: a.undoneAt, undoneBy: a.undoneBy, count: a.items.length,
    lines: a.items.slice(0, 50).map(i => (a.type === 'merge' ? `скрыта: ${i.hideName}` : a.type === 'link' && a.items.length > 1 ? `${i.name} → ${i.row}` : i.row || '')).filter(Boolean),
  }));
}

module.exports = { overview, count, searchRows, searchCards, link, mergePlan, merge, notPair, apart, ack, hide, todo, undo, history, build, mergedBases };
