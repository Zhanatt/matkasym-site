/**
 * Стенд для проверки загрузки остатков без базы, сети и установленных пакетов:
 * настоящий lib/stockSync.js, а модели, xlsx и Telegram подменены памятью.
 */
const Module = require('module');
const path   = require('path');

const clone = v => JSON.parse(JSON.stringify(v ?? null));
const get   = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
const put   = (o, p, v) => { const ks = p.split('.'); const l = ks.pop(); let x = o; for (const k of ks) x = x[k] ??= {}; x[l] = v; };
const SUBDOCS = ['stockByBase', 'skuByBase', 'codeByBase', 'nameByBase', 'nameAckByBase', 'inBase', 'bufferByBase'];

const base4 = v => ({ makein: v, matkasym: v, tubes: v, qtop: v });
const card = (id, fullName, extra = {}) => {
  const c = { _id: id, fullName, name: fullName, sku: '', set: '', category: '', stock: 0, bufferStock: 0, isKit: false, kitParts: [], ...extra };
  for (const k of SUBDOCS) c[k] = { ...base4(/stock|buffer/.test(k) ? 0 : k === 'inBase' ? false : ''), ...(extra[k] || {}) };
  c.stock = extra.stock ?? c.stockByBase.makein + c.stockByBase.matkasym + c.stockByBase.tubes;
  return c;
};

// Вторые карточки прячет настоящее правило (lib/drafts.js): withHidden их открывает
let draftsHook;
require('../lib/drafts').hideDrafts({ pre: (on, fn) => { if (Array.isArray(on)) draftsHook = fn; } });
const hidesMerged = f => { let extra = {}; draftsHook.call({ getFilter: () => f, where: x => { extra = x; } }); return 'mergedInto' in extra; };

/** Разбор после записи (lib/stockReview.js) в памяти: одна запись на базу. */
function reviewModel(state) {
  state.reviews = [];
  const q = v => ({ lean: () => Promise.resolve(clone(v)) });
  return {
    findOne: f => q(state.reviews.find(r => r.base === f.base) || null),
    find: () => q(state.reviews),
    async updateOne(f, u, o) {
      let r = state.reviews.find(x => x.base === f.base);
      if (!r && o?.upsert) state.reviews.push(r = { base: f.base });
      if (r) Object.assign(r, clone(u.$set));
    },
  };
}

/** Автообмен (lib/stockFeed.js) в памяти: настройка базы и журнал посылок. */
function feedModels(state) {
  state.feeds = []; state.runs = [];
  const last = v => { const q = { sort: () => q, select: () => q, limit: () => q, skip: () => last([]), lean: () => Promise.resolve(clone(v)), then: (a, b) => Promise.resolve(v).then(a, b) }; return q; };
  const apply = (o, u) => { for (const [k, v] of Object.entries(u.$set || {})) put(o, k, v); for (const k of Object.keys(u.$unset || {})) delete o[k]; };
  const hit = (r, f) => Object.entries(f).every(([k, v]) => { const x = get(r, k); return v?.$exists ? x !== undefined : v?.$in ? v.$in.includes(x) : v?.$gt !== undefined ? x > v.$gt : v?.$gte !== undefined ? x >= v.$gte : v?.$ne !== undefined ? x !== v.$ne : x === v; });
  const StockFeed = {
    findOne: f => last(state.feeds.find(x => x.base === f.base) || null),
    find: f => last(state.feeds.filter(x => (!f.mode || x.mode === f.mode) && (f.everyHours ? x.everyHours > 0 && !x.silentAt : true))),
    async updateOne(f, u) { let x = state.feeds.find(y => y.base === f.base); if (!x) state.feeds.push(x = { base: f.base, mode: 'preview', baseline: null }); if ('silentAt' in f && x.silentAt) return { modifiedCount: 0 }; apply(x, u); return { modifiedCount: 1 }; },
    async findOneAndUpdate(f, u) { await this.updateOne(f, u); return state.feeds.find(x => x.base === f.base); },
  };
  const StockFeedRun = {
    async create(d) { const r = { disputes: [], reasons: [], warehouses: [], ...d, _id: 'r' + (state.runs.length + 1), createdAt: new Date() }; state.runs.push(r); return r; },
    findOne: f => last([...state.runs].reverse().find(r => hit(r, f)) || null),
    findById: id => last(state.runs.find(r => r._id === id) || null),
    find: f => last([...state.runs].reverse().filter(r => hit(r, f))),
    async updateOne(f, u) { apply(state.runs.find(r => r._id === f._id), u); },
    async updateMany(f, u) { state.runs.filter(r => hit(r, f)).forEach(r => apply(r, u)); },
    deleteMany: async () => ({}),
    exists: async f => state.runs.some(r => hit(r, f)),
  };
  return { StockFeed, StockFeedRun };
}

/**
 * Загружает stockSync.js из libDir. db — массив карточек; file — { rows, text? }.
 * withFeed — ещё и stockFeed.js, тогда xlsx настоящий (нужен npm ci).
 */
/** Старые цены (lib/oldPrices.js) в памяти */
function oldPriceModel(state) {
  state.old = [];
  const hit = f => r => (f.product?.$in ? f.product.$in.map(String).includes(String(r.product)) : true);
  return {
    find: (f = {}) => ({ lean: async () => clone(state.old.filter(hit(f))) }),
    async bulkWrite(ops) {
      if (state.failOld) throw new Error('база не ответила');
      for (const { updateOne: u, deleteOne: d } of ops) {
        const f = (u || d).filter, at = state.old.findIndex(r => String(r.product) === String(f.product) && r.type === f.type);
        if (d) { if (at >= 0) state.old.splice(at, 1); } else if (at < 0) state.old.push({ ...f, ...clone(u.update.$setOnInsert), ...clone(u.update.$set) });
        else Object.assign(state.old[at], clone(u.update.$set));
      }
    },
  };
}

function makeStand(db, libDir = path.join(__dirname, '../lib'), { withFeed = false } = {}) {
  const state = { db, backups: [], logs: [], sent: [], file: null };
  const doc = p => {
    const d = clone(p);
    for (const k of SUBDOCS) if (d[k]) Object.defineProperty(d[k], 'toObject', { value() { return { ...this }; } });
    return d;
  };
  const chain = v => { const q = { sort: () => q, skip: () => q, limit: () => q, lean: () => Promise.resolve(v), then: (a, b) => Promise.resolve(v).then(a, b) }; return q; };
  const Product = {
    find(f = {}) {
      let r = state.db.filter(p => hidesMerged(f) ? !p.mergedInto : true);
      if (f.set) r = r.filter(p => p.set === f.set);
      if (f.$or) r = r.filter(p => f.$or.some(c => Object.entries(c).every(([k, v]) => v.$in.includes(get(p, k)))));
      if (f._id?.$in) { const s = new Set(f._id.$in.map(String)); r = r.filter(p => s.has(String(p._id))); }
      const out = r.map(doc);
      return Object.assign(Promise.resolve(out), { lean: () => Promise.resolve(out) });
    },
    distinct: async k => [...new Set(state.db.map(p => p[k]))],
    async bulkWrite(ops) {
      for (const { updateOne: u } of ops) {
        const p = state.db.find(x => String(x._id) === String(u.filter._id));
        for (const [k, v] of Object.entries(u.update.$set)) put(p, k, clone(v));
      }
    },
    deleteMany: async () => ({}),
  };
  const StockBackup = {
    async create(d) { const b = { ...clone(d), _id: 'b' + (state.backups.length + 1), createdAt: new Date(), save: async () => {} }; state.backups.push(b); return b; },
    findById: async id => state.backups.find(b => b._id === id),
    find: () => chain([]), deleteMany: async () => ({}), updateOne: async () => ({}),
    exists: async f => state.backups.some(b => b.base === f.base && (f.createdAt ? b.createdAt >= f.createdAt.$gte : b.restoredAt > f.restoredAt.$gt)),
  };
  const StockLog = { insertMany: async d => state.logs.push(...clone(d)), deleteMany: async () => ({ deletedCount: 0 }) };
  const xlsx = {
    // levels — вложенность строк; лист начинается с A2, как у настоящей выгрузки 1С
    read: (_, o) => ({ SheetNames: ['A'], Sheets: { A: o.cellStyles && state.file.levels
      ? { '!ref': 'A2:N99', '!rows': [undefined, ...state.file.levels.map(level => ({ level }))] } : {} } }),
    write: () => 'xlsx',
    utils: {
      decode_range: () => ({ s: { r: 1, c: 0 } }),
      sheet_to_json: (_, o) => clone(o.raw === false ? (state.file.text || state.file.rows.map(r => r.map(String))) : state.file.rows),
      book_new: () => ({}), json_to_sheet: () => ({}), book_append_sheet() {},
    },
  };
  const stubs = {
    xlsx, '../models/Product': Product, '../models/StockLog': StockLog, '../models/StockBackup': StockBackup, '../models/StockReview': reviewModel(state),
    '../models/User': { find: () => chain([]) },
    './media': { uploadRawBuffer: async () => 'url' }, './telegram': { sendBufferStockAlerts: async a => state.sent.push(a), sendTelegramMessage: async () => {} },
    './shopNotify': { notifyRestocked: async () => {} },
  };
  if (withFeed) {
    delete stubs.xlsx;
    stubs['../models/StockFeed'] = feedModels(state);
    state.directory = {};
    stubs['../models/StockDirectory'] = { updateOne: async (f, u) => { state.directory[f.base] = clone(u.$set); }, findOne: f => ({ lean: async () => clone(state.directory[f.base]) }) };
    state.raw = {};
    stubs['../models/StockRaw'] = { updateOne: async (f, u) => { state.raw[f.base] = clone(u.$set); }, findOne: f => ({ lean: async () => clone(state.raw[f.base]) }) };
    state.priceLogs = [];
    stubs['../models/OldPrice'] = oldPriceModel(state);
    stubs['../models/PriceLog'] = {
      insertMany: async d => state.priceLogs.push(...clone(d)),
      find: f => chain(state.priceLogs.filter(l => (!f.source || l.source === f.source) && f.productId.$in.includes(l.productId))),
    };
    stubs['../models/User'] = { find: () => chain([{ telegramChatId: '1' }]) };
    stubs['./telegram'].sendTelegramMessage = async (_, t) => (state.telegramDown ? null : state.sent.push(t));
  }
  const load = Module._load;
  const wrap = fn => { Module._load = (id, parent, main) => (id in stubs ? stubs[id] : load(id, parent, main)); try { return fn(); } finally { Module._load = load; } };
  const file = path.join(libDir, 'stockSync.js');
  const reviewFile = path.join(libDir, 'stockReview.js');
  delete require.cache[require.resolve(file)];
  delete require.cache[require.resolve(reviewFile)];
  const sync = wrap(() => require(file));
  const feedFile = path.join(libDir, 'stockFeed.js');
  if (withFeed) delete require.cache[require.resolve(feedFile)];
  const pricesFile = path.join(libDir, 'feedPrices.js');
  if (withFeed) delete require.cache[require.resolve(pricesFile)];
  if (withFeed) delete require.cache[require.resolve(path.join(libDir, 'stockDirectory.js'))];
  if (withFeed) delete require.cache[require.resolve(path.join(libDir, 'stockRaw.js'))];
  if (withFeed) delete require.cache[require.resolve(path.join(libDir, 'oldPrices.js'))];
  const feed = withFeed ? wrap(() => require(feedFile)) : null;
  const prices = withFeed ? wrap(() => require(pricesFile)) : null;
  const old = withFeed ? wrap(() => require(path.join(libDir, 'oldPrices.js'))) : null;
  const review = wrap(() => require(reviewFile));
  const log = console.log;
  const quiet = async fn => {
    console.log = () => {};
    Module._load = (id, parent, main) => (id in stubs ? stubs[id] : load(id, parent, main));
    try { return await fn(); } finally { console.log = log; Module._load = load; }
  };
  return {
    state, sync, feed, prices, old, review, quiet,
    upload(file, base, opts) { state.file = file; return quiet(() => sync.applyStockUpload(Buffer.from(''), base, null, opts)); },
    restore: id => quiet(() => sync.restoreBackup(id, null)),
    card: id => state.db.find(p => p._id === id),
  };
}

// ── Файлы 1С. items: [название, остаток, код?, артикул?]; cols — какие столбцы вывести ──
const extraHead = cols => cols.map(c => ({ code: 'Код', sku: 'Артикул' }[c]));
const extraVals = (cols, [, , code = '', sku = '']) => cols.map(c => (c === 'code' ? code : sku));

const makein = (items, cols = []) => ({ rows: [
  ['Товар', ...extraHead(cols), '1 Основной склад', 'Коммерческий склад'],
  ['', ...cols.map(() => ''), 'Остаток', 'Остаток'],
  ...items.map(i => [i[0], ...extraVals(cols, i), i[1], 0]),
] });
const matkasym = (items, cols = []) => ({ rows: [
  ['Товар, Ед.изм', ...extraHead(cols), '9,Склад ГП', ''],
  ['', ...cols.map(() => ''), 'Остаток', 'Минимальный остаток'],
  ...items.map(i => [`${i[0]}, шт`, ...extraVals(cols, i), i[1], 0]),
] });
const qtop = (items, cols = []) => ({ rows: [
  ['Товар', ...extraHead(cols), 'Основной склад'],
  ['', ...cols.map(() => ''), 'Остаток'],
  ...items.map(i => [i[0], ...extraVals(cols, i), i[1]]),
] });
const tubes = (items, cols = []) => ({ rows: [
  ['Наименование', ...extraHead(cols), 'Сальдо на конец периода', ''],
  ['', ...cols.map(() => ''), 'Дебет', ''],
  ['', ...cols.map(() => ''), 'Количество', 'Цена'],
  ...items.map(i => [i[0], ...extraVals(cols, i), i[1], 10]),
] });

module.exports = { makeStand, card, clone, get, makein, matkasym, qtop, tubes };
