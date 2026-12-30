/**
 * Справочник 1С целиком, с остатками и ценами: сырьё, крепёж, комплектующие и товары.
 * Сайт остальное отбрасывает (lib/stockDirectory.js, lib/feedPrices.js берут только своё), а отделу
 * разработки нужно и сырьё. Пока только база Matkasym. На карточки, остатки и цены сайта отсюда
 * ничего не пишется, ошибка здесь посылке не мешает.
 *
 *   stock       — сумма по всем складам посылки (9 ГП, ГП Шаар, склад сырья), минус считаем нулём
 *   byWarehouse — остаток по каждому складу, в порядке warehouses
 *   goods       — товар ли это для раздела «Связи с 1С» (не сырьё, не услуга, не деталь)
 *   retail, wholesale, dealer — цены 1С в сомах, 0 — цены этого типа нет
 *   other       — остальные типы цен того же регистра 1С (закупочная и др.), в порядке otherTypes; нет ни одной — поля нет
 *   photo       — в поиске: картинка из 1С (lib/stockPhotos.js), нет — поля нет
 */
const StockRaw = require('../models/StockRaw');
const { NOT_GOODS, PART_NAME } = require('./stockDirectory');
const { urls: photoUrls, keyOf } = require('./stockPhotos');

const RAW_BASES = ['matkasym'];
const KEYS = ['retail', 'wholesale', 'dealer'];        // порядок цен в строке посылки: [номер товара, розн., опт., дилер.]
const r2 = n => Math.round(n * 100) / 100;

/** Строки справочника. prices — { номер товара: [розн., опт., дилер.] } или null, если цены не взяли;
 *  other — { types, prices: { номер товара: [цены] } } или null: тогда остальные цены прошлые */
function toRows(batch, prices, old, other) {
  const was = new Map((old || []).map(i => [`${i.code}|${i.name}`, i]));
  return batch.items.map(([code, name, folder, qty, unit], i) => {
    const path = folder >= 0 ? batch.folders[folder] : [];
    const row = {
      code: code.trim(), name: name.trim(), folder: path.join(' / '), unit: String(unit || '').trim(),
      stock: r2(qty.reduce((n, q) => n + Math.max(0, q), 0)), byWarehouse: qty.map(r2),
      goods: !(PART_NAME.test(name) || path.some(f => NOT_GOODS.test(f))),
    };
    const p = prices ? prices[i] || [0, 0, 0] : KEYS.map(k => was.get(`${row.code}|${row.name}`)?.[k] || 0);
    KEYS.forEach((k, at) => { row[k] = p[at]; });
    const o = other ? other.prices[i] : was.get(`${row.code}|${row.name}`)?.other;
    if (o?.some(n => n > 0)) row.other = o;
    return row;
  });
}

/** Цены посылки по номеру строки. Испорчены или не все — null: оставим прошлые */
function pricesOf(raw, count) {
  if (!raw || raw.error || !Array.isArray(raw.rows) || !Array.isArray(raw.types)) return null;
  const ok = raw.rows.every(r => Array.isArray(r) && r.length === 4 && Number.isInteger(r[0]) && r[0] >= 0 && r[0] < count
    && r.slice(1).every(n => Number.isFinite(n) && n >= 0));
  if (!ok) return null;
  const out = {};
  for (const r of raw.rows) out[r[0]] = r.slice(1).map(r2);
  return out;
}

/** Остальные типы цен посылки. Испорчены или не пришли (старый скрипт) — null: оставим прошлые */
function otherOf(raw, count) {
  if (!raw || raw.error || !Array.isArray(raw.types) || !Array.isArray(raw.rows) || raw.types.length > 50) return null;
  const n = raw.types.length;
  const okTypes = raw.types.every(t => t && typeof t.name === 'string' && t.name.trim());
  const okRows = raw.rows.every(r => Array.isArray(r) && r.length === n + 1 && Number.isInteger(r[0]) && r[0] >= 0 && r[0] < count
    && r.slice(1).every(x => Number.isFinite(x) && x >= 0));
  if (!okTypes || !okRows) return null;
  const prices = {};
  for (const r of raw.rows) prices[r[0]] = r.slice(1).map(r2);
  const types = raw.types.map(t => ({ name: t.name.trim().slice(0, 100), currency: String(t.currency || '').trim().slice(0, 30),
    som: t.som !== 0 && t.som !== false, count: Number.isInteger(t.count) ? t.count : 0 }));
  return { types, prices };
}

/** batch — разобранная посылка, raw — её цены как прислал скрипт, rawOther — остальные типы цен */
async function save(batch, raw, rawOther) {
  if (!RAW_BASES.includes(batch.base)) return null;
  const prices = pricesOf(raw, batch.items.length);
  const other = otherOf(rawOther, batch.items.length);
  const old = prices && other ? null : await StockRaw.findOne({ base: batch.base }).lean();
  const now = new Date();
  const set = {
    at: now, readAt: batch.readAt || null, warehouses: batch.warehouses,
    items: toRows(batch, prices, old?.items, other),
    otherTypes: other ? other.types : old?.otherTypes || [],
    otherNote: other ? '' : rawOther?.error ? String(rawOther.error).slice(0, 300) : rawOther ? 'Другие цены в посылке испорчены.' : 'Скрипт 1С старый, другие типы цен не прислал.',
    pricesAt: prices ? now : old?.pricesAt || null,
    pricesNote: prices ? '' : raw?.error ? String(raw.error).slice(0, 300) : raw ? 'Цены в посылке испорчены.' : 'Скрипт 1С не прислал цены.',
  };
  await StockRaw.updateOne({ base: batch.base }, { $set: set }, { upsert: true });
  return set;
}

const words = q => String(q || '').toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean);
const flat  = s => String(s || '').toLowerCase().replace(/ё/g, 'е');

/** Готовая продукция: в справочнике её не показываем, только сырьё и детали (решение Жаната 30.12.2026).
 *  Узнаём только по папке «… Готовая продукция …». Признак goods не годится: он считает товаром всё из папки
 *  без слов «сырьё», «материал» и т. п., и так из справочника пропадали металлические листы и картон */
const PRODUCT_FOLDER = /^\s*\d*\s*готов/i;
const isProduct = i => PRODUCT_FOLDER.test(i.folder || '');
/** Верхняя папка «0 К удалению / устаревшие» тоже не показывается (решение Жаната 30.12.2026) */
const OLD_FOLDER = /^\s*\d*\s*к\s+удалени/i;
const isOld = i => OLD_FOLDER.test(i.folder || '');

/**
 * Категории сырья для кнопок вверху экрана — из папок 1С. Папка-группа «… Основные материалы / сырьё …» сама
 * не категория: категория — следующая папка в ней («КРЕПЕЖИ и КЛЮЧИ», «КРАСКИ…»). Остальные — по верхней папке
 * («металлы лист», «0 К удалению…»). Следующий уровень — подкатегория. Ключи — пути папок, подписи — без номеров.
 */
const GROUP = /сырь|материал/i;
const segs = i => (i.folder ? i.folder.split(' / ') : []);
function catOf(i) {
  const s = segs(i);
  const n = GROUP.test(s[0] || '') && s.length > 1 ? 2 : 1;
  return { cat: s.slice(0, n).join(' / '), sub: s.length > n ? s.slice(0, n + 1).join(' / ') : '' };
}
/** «3 КРЕПЕЖИ и КЛЮЧИ» → «Крепежи и ключи» */
function labelOf(key) {
  const last = String(key || '').split(' / ').pop().replace(/^\s*\d+[.)]?\s*/, '').trim();
  if (!last) return 'Без папки';
  const up = (last.match(/[A-ZА-ЯЁ]/g) || []).length, low = (last.match(/[a-zа-яё]/g) || []).length;
  const t = up > low ? last.toLowerCase() : last;
  return t.charAt(0).toUpperCase() + t.slice(1);
}
const byKey = (a, b) => a.key.localeCompare(b.key, 'ru', { numeric: true });
/** → [{ key, label, count, subs: [{ key, label, count }] }] по порядку номеров папок 1С */
function categoriesOf(items) {
  const cats = new Map();
  for (const i of items) {
    const { cat, sub } = catOf(i);
    if (!cats.has(cat)) cats.set(cat, { key: cat, label: labelOf(cat), count: 0, subs: new Map() });
    const c = cats.get(cat);
    c.count += 1;
    if (sub) c.subs.set(sub, (c.subs.get(sub) || 0) + 1);
  }
  return [...cats.values()].sort(byKey).map(c => ({ ...c,
    subs: [...c.subs].map(([key, count]) => ({ key, label: labelOf(key), count })).sort(byKey) }));
}

/** Поиск по названию, коду или папке, без готовой продукции и папки «К удалению». cat, sub — ключи категории и подкатегории.
 *  Счёт в категориях — по найденному поиском, без учёта выбранной категории.
 *  → { at, pricesAt, pricesNote, warehouses, categories, total, items } */
async function search(q, { base = 'matkasym', limit = 50, cat = null, sub = null } = {}) {
  const d = await StockRaw.findOne({ base }).lean();
  if (!d) return { at: null, pricesAt: null, pricesNote: '', otherTypes: [], otherNote: '', warehouses: [], categories: [], total: 0, items: [] };
  const list = words(q);
  const matched = d.items.filter(i => !isProduct(i) && !isOld(i) && list.every(w => flat(`${i.name} ${i.code} ${i.folder}`).includes(w)));
  const found = matched.filter(i => {
    const c = catOf(i);
    return (cat == null || c.cat === String(cat)) && (!sub || c.sub === String(sub));   // cat '' — «Без папки»
  });
  const shown = found.slice(0, Math.min(Math.max(1, Number(limit) || 50), 500));
  const pics = await photoUrls(base).catch(() => ({}));
  const items = shown.map(i => (pics[keyOf(i.code, i.name)] ? { ...i, photo: pics[keyOf(i.code, i.name)] } : i));
  return { at: d.at, readAt: d.readAt, pricesAt: d.pricesAt, pricesNote: d.pricesNote, otherTypes: d.otherTypes || [], otherNote: d.otherNote || '', warehouses: d.warehouses,
    categories: categoriesOf(matched), total: found.length, photos: Object.keys(pics).length, items };
}

/**
 * Справочник целиком, со всеми ценами 1С, видят владелец, дизайнеры и конструкторы (STOCK_RAW_ROLES в middleware/auth.js,
 * решение Жаната 30.12.2026). Другим ролям маршрут закрыт; на случай, если откроют, им — только без цен.
 */
const SHARED_ROW = ['code', 'name', 'folder', 'unit', 'stock', 'byWarehouse', 'goods', 'photo'];
const SHARED_TOP = ['at', 'readAt', 'warehouses', 'categories', 'total', 'photos'];
const FULL_ROLES = ['owner', 'designer', 'konstruktor'];
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
function forRole(data, user) {
  if (FULL_ROLES.includes(user?.role)) return data;
  return { ...pick(data, SHARED_TOP), items: (data.items || []).map(i => pick(i, SHARED_ROW)) };
}

module.exports = { RAW_BASES, SHARED_ROW, isProduct, isOld, catOf, labelOf, categoriesOf, save, search, forRole, toRows, pricesOf, otherOf };
