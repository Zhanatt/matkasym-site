/**
 * Старые цены (решение от 28.12.2026). Запись цен из 1С делает цену пустой, если в 1С её нет; прежнее
 * значение переходит сюда, чтобы владелец внёс его в 1С. Как только цена приходит из 1С, старая удаляется.
 *
 * Это не цена: расчёты, магазин, PDF, выгрузки и другие роли о ней не знают. Читают её только маршруты
 * routes/oldPrices.js под проверкой «владелец» и этот файл. В ответы с товарами её не добавляйте.
 */
const xlsx = require('xlsx');
const { BASES, STOCK_SUM_BASES, PRICE_TYPES, showcasePriceBase } = require('./stockBases');
const { kitPricesFromParts, partIdOf } = require('./kits');
const { withDrafts, withHidden } = require('./drafts');
const Product  = require('../models/Product');
const OldPrice = require('../models/OldPrice');
const PriceLog = require('../models/PriceLog');
const { StockFeedRun } = require('../models/StockFeed');

const TYPE_LABEL = { retail: 'Розничная', wholesale: 'Оптовая', dealer: 'Дилерская' };
const TYPES  = Object.keys(TYPE_LABEL);
const keyOf  = (id, type) => `${id}:${type}`;
const FIELDS = 'product type base price fromBase source setBy setAt movedAt';

/** Записать прежние цены. items: [{ id, type, base, price, last, pricesByBase, at? }]; last — цена 1С этой базы до записи */
async function keep(items, { onlyNew = false } = {}) {
  if (!items.length) return;
  const logs = await PriceLog.find({ productId: { $in: [...new Set(items.map(i => i.id))] } }, 'productId priceType toPrice source base createdAt changedBy').sort({ createdAt: -1 }).lean();
  await OldPrice.bulkWrite(items.map(i => {
    const at  = i.at ? new Date(i.at) : new Date();
    const log = logs.find(l => String(l.productId) === String(i.id) && l.priceType === i.type && l.toPrice === i.price && new Date(l.createdAt) <= at);
    const same = STOCK_SUM_BASES.find(b => b !== i.base && Number(i.pricesByBase?.[b]?.[i.type]) === i.price);
    const fromBase = i.last === i.price ? i.base : same || (log && log.source !== 'manual' ? log.base : '') || '';
    const rec = { base: i.base, price: i.price, fromBase, source: log?.source || '', setBy: log?.changedBy?.name || '', setAt: log?.createdAt || null, movedAt: at };
    return { updateOne: { filter: { product: i.id, type: i.type }, update: onlyNew ? { $setOnInsert: rec } : { $set: rec }, upsert: true } };
  }), { ordered: false });
}

/** Убрать: цена пришла из 1С или прежнюю вернули на карточку. keys: [{ id, type }] */
const drop = async keys => {
  if (keys.length) await OldPrice.bulkWrite(keys.map(k => ({ deleteOne: { filter: { product: k.id, type: k.type } } })), { ordered: false });
};

/** Записи этих карточек → Map «id:тип» → запись */
async function byKey(ids) {
  const rows = ids.length ? await OldPrice.find({ product: { $in: ids } }, FIELDS).lean() : [];
  return new Map(rows.map(r => [keyOf(r.product, r.type), r]));
}
/** Вернуть запись, какой она была (откат цен) */
const putBack = async recs => {
  if (recs.length) await OldPrice.bulkWrite(recs.map(({ _id, __v, product, type, ...rest }) => ({ updateOne: { filter: { product, type }, update: { $set: rest }, upsert: true } })), { ordered: false });
};

/** Действующие старые цены: те, на чьём месте на карточке пусто. → [{ p, rec }] */
async function current() {
  const recs = await OldPrice.find({}, FIELDS).lean();
  if (!recs.length) return [];
  return withDrafts(async () => {
    const read = ids => Product.find({ _id: { $in: ids } }, '_id fullName name sku brand stock codeByBase price priceWholesale priceDealer isKit kitType kitParts').lean();
    const cards = new Map((await read(recs.map(r => r.product))).map(p => [String(p._id), p]));
    // Карточку объединили с двойником: её старая цена нужна оставшейся, если своей у той нет
    const gone = [...new Set(recs.map(r => String(r.product)).filter(id => !cards.has(id)))];
    const heir = new Map(gone.length ? (await withHidden(async () => Product.find({ _id: { $in: gone } }, '_id mergedInto').lean())).filter(p => p.mergedInto).map(p => [String(p._id), String(p.mergedInto)]) : []);
    if (heir.size) (await read([...new Set(heir.values())])).forEach(p => cards.set(String(p._id), p));

    const kits  = [...cards.values()].filter(p => p.isKit && p.kitType !== 'independent' && p.kitParts?.length);
    const parts = new Map(kits.length ? (await read(kits.flatMap(k => k.kitParts.map(partIdOf)))).map(p => [String(p._id), p]) : []);
    const empty = (p, type) => {
      const f = PRICE_TYPES[type].legacyField;
      return !(p[f] > 0) && !(kits.includes(p) && kitPricesFromParts(p.kitParts, parts)?.[f] > 0);
    };
    const out = new Map();
    const add = (id, rec) => { const p = cards.get(id), k = keyOf(id, rec.type); if (p && !out.has(k) && empty(p, rec.type)) out.set(k, { p, rec }); };
    recs.forEach(r => add(String(r.product), r));
    recs.filter(r => heir.has(String(r.product))).forEach(r => add(heir.get(String(r.product)), r));
    return [...out.values()];
  });
}

/** Для карточек и списков: { id: { retail: 8000 } } */
async function brief() {
  const out = {};
  for (const { p, rec } of await current()) (out[p._id] ||= {})[rec.type] = rec.price;
  return out;
}

/** Список «внести в 1С». Комплектов в нём нет: в 1С их не заводят, цена складывается из деталей */
async function list() {
  return (await current()).filter(({ p }) => !p.isKit).map(({ p, rec }) => {
    const base = showcasePriceBase(p.brand, rec.type) || rec.base;
    return {
      id: String(p._id), name: p.fullName || p.name || '', sku: p.sku || '', stock: p.stock || 0,
      type: rec.type, typeLabel: TYPE_LABEL[rec.type], base, baseLabel: BASES[base]?.label || base, code: String(p.codeByBase?.[base] || '').trim(), price: rec.price,
      from: rec.fromBase ? BASES[rec.fromBase]?.label || '' : '', manual: rec.source === 'manual', by: rec.setBy, setAt: rec.setAt, movedAt: rec.movedAt,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ru') || TYPES.indexOf(a.type) - TYPES.indexOf(b.type));
}

const day = d => (d ? new Date(d).toLocaleDateString('ru', { timeZone: 'Asia/Bishkek' }) : '');
/** Откуда цена — одной фразой */
const originOf = r => [r.from && `из прайса ${r.from}`, r.manual && `поставлена вручную${r.by ? `, ${r.by}` : ''}${r.setAt ? `, ${day(r.setAt)}` : ''}`].filter(Boolean).join('; ');

async function file({ base = '', type = '', q = '' } = {}) {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (await list()).filter(r => (!base || r.base === base) && (!type || r.type === type)
    && words.every(w => `${r.name} ${r.code} ${r.sku}`.toLowerCase().includes(w)));
  const ws = xlsx.utils.aoa_to_sheet([['Товар', 'Код в 1С', 'База 1С', 'Тип цены', 'Старая цена, сом', 'Откуда цена'],
    ...rows.map(r => [r.name, r.code || 'не связан с 1С', r.baseLabel, r.typeLabel, r.price, originOf(r)])]);
  ws['!cols'] = [{ wch: 60 }, { wch: 16 }, { wch: 12 }, { wch: 12 }, { wch: 17 }, { wch: 44 }];
  ws['!autofilter'] = { ref: `A1:F${rows.length + 1}` };
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, 'Внести в 1С');
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/**
 * Журнал цен для остальных ролей: по нему старую цену не узнать. Убираем строки «стало пусто» из 1С
 * и все строки по ценам, которые сейчас старые. → условие для PriceLog.find
 */
async function hideFromLog() {
  const recs = await OldPrice.find({}, 'product type').lean();
  return { $nor: [{ toPrice: 0, source: { $ne: 'manual' } }, ...TYPES.map(t => ({ priceType: t, productId: { $in: recs.filter(r => r.type === t).map(r => r.product) } }))] };
}

/**
 * Цены, которые убрали до появления этого раздела: берём из того же, чем работает «Вернуть цены».
 * При каждом запуске сайта; записанное не меняет, карточки не трогает.
 */
async function backfill() {
  const runs = await StockFeedRun.find({ 'prices.status': { $ne: 'undone' }, 'priceDone.0': { $exists: true } }, 'base createdAt updatedAt').select('+priceDone').sort({ createdAt: -1 }).lean();
  const seen = new Set(), items = [];
  for (const run of runs) for (const c of run.priceDone || []) {
    const k = keyOf(c.id, c.type);
    if (seen.has(k) || c.silent || !c.field) continue;
    seen.add(k);                                            // позже этой записи цену меняла более новая
    if (!c.to && c.from > 0) items.push({ id: c.id, type: c.type, base: run.base, price: c.from, last: c.last, at: run.updatedAt || run.createdAt });
  }
  if (!items.length) return 0;
  const cards = new Map((await withDrafts(async () => Product.find({ _id: { $in: items.map(i => i.id) } }, '_id price priceWholesale priceDealer pricesByBase').lean())).map(p => [String(p._id), p]));
  const have  = await byKey(items.map(i => i.id));
  const fresh = items.filter(i => { const p = cards.get(String(i.id)); return p && !have.has(keyOf(i.id, i.type)) && !(p[PRICE_TYPES[i.type].legacyField] > 0); })
    .map(i => ({ ...i, pricesByBase: cards.get(String(i.id)).pricesByBase }));
  await keep(fresh, { onlyNew: true });
  return fresh.length;
}

module.exports = { keep, drop, byKey, putBack, brief, list, file, hideFromLog, backfill, keyOf };
