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

/** Загружает stockSync.js из libDir. db — массив карточек; file — { rows, text? }. */
function makeStand(db, libDir = path.join(__dirname, '../lib')) {
  const state = { db, backups: [], logs: [], sent: [], file: null };
  const doc = p => {
    const d = clone(p);
    for (const k of SUBDOCS) if (d[k]) Object.defineProperty(d[k], 'toObject', { value() { return { ...this }; } });
    return d;
  };
  const chain = v => { const q = { sort: () => q, skip: () => q, limit: () => q, lean: () => Promise.resolve(v), then: (a, b) => Promise.resolve(v).then(a, b) }; return q; };
  const Product = {
    find(f = {}) {
      let r = state.db;
      if (f.set) r = r.filter(p => p.set === f.set);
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
    async create(d) { const b = { ...clone(d), _id: 'b' + (state.backups.length + 1), save: async () => {} }; state.backups.push(b); return b; },
    findById: async id => state.backups.find(b => b._id === id),
    find: () => chain([]), deleteMany: async () => ({}), updateOne: async () => ({}),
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
    xlsx, '../models/Product': Product, '../models/StockLog': StockLog, '../models/StockBackup': StockBackup,
    '../models/User': { find: () => chain([]) },
    './media': { uploadRawBuffer: async () => 'url' }, './telegram': { sendBufferStockAlerts: async a => state.sent.push(a), sendTelegramMessage: async () => {} },
    './shopNotify': { notifyRestocked: async () => {} },
  };
  const load = Module._load;
  const wrap = fn => { Module._load = (id, parent, main) => (id in stubs ? stubs[id] : load(id, parent, main)); try { return fn(); } finally { Module._load = load; } };
  const file = path.join(libDir, 'stockSync.js');
  delete require.cache[require.resolve(file)];
  const sync = wrap(() => require(file));
  const log = console.log;
  const quiet = async fn => {
    console.log = () => {};
    Module._load = (id, parent, main) => (id in stubs ? stubs[id] : load(id, parent, main));
    try { return await fn(); } finally { console.log = log; Module._load = load; }
  };
  return {
    state, sync,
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
