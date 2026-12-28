// Черновики: новый товар из 1С не виден нигде, пока нет сета, категории, фото и характеристик.
// Запуск: node --test server/tests/productDrafts.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { makeStand, card, get, clone, matkasym } = require('./stockHarness');

// ── Настоящая модель: что на самом деле уходит в базу ───────────────────────
const Product = require('../models/Product');
const { withDrafts, withHidden, openDrafts } = require('../lib/drafts');
const HIDDEN = { $ne: true };
const asked = async fn => {
  const seen = [];
  const cursor = { toArray: async () => [] };
  Object.assign(Product.collection, {
    find: f => (seen.push(f), cursor), findOne: async f => (seen.push(f), null),
    countDocuments: async f => (seen.push(f), 0), distinct: async (k, f) => (seen.push(f), []),
    aggregate: p => (seen.push(p[0].$match), cursor),
  });
  await fn();
  return seen;
};
const ID = '0'.repeat(24);

test('любой обычный запрос к товарам черновики не видит', async () => {
  const seen = await asked(async () => {
    await Product.find({ brand: 'x' }); await Product.find({ $or: [{ name: 'a' }] }).lean(); await Product.findById(ID);
    await Product.findOne({ sku: 'x' }); await Product.exists({ sku: 'x' }); await Product.countDocuments(); await Product.distinct('set');
    await Product.aggregate([{ $group: { _id: '$set' } }]);
  });
  assert.equal(seen.length, 8);
  for (const f of seen) assert.deepEqual([f.isDraft, f.mergedInto, f.offSite], [HIDDEN, null, null], JSON.stringify(f));
});

test('вторую карточку товара не видит и загрузка остатков, только withHidden', async () => {
  const [drafts, all, own] = await asked(async () => {
    await withDrafts(async () => { await Product.find({ a: 1 }); });
    await withHidden(async () => { await Product.countDocuments({ a: 1 }); });
    await Product.findOne({ mergedInto: ID });
  });
  assert.deepEqual([drafts.mergedInto, 'isDraft' in drafts, 'offSite' in drafts], [null, false, false]);
  assert.deepEqual(all, { a: 1 });
  assert.equal(String(own.mergedInto), ID);
});

test('кому черновики нужны, просит явно; соседний запрос в это же время их не видит', async () => {
  const seen = await asked(() => Promise.all([
    withDrafts(async () => { await Product.find({ a: 1 }); await Product.aggregate([{ $match: { a: 2 } }]); }),
    (async () => { await Product.find({ b: 1 }); })(),
    new Promise(r => openDrafts({}, {}, async () => { await Product.findOne({ c: 1 }); r(); })),
  ]));
  const by = k => seen.find(f => k in f);
  assert.deepEqual([by('b').isDraft, by('c').isDraft], [HIDDEN, undefined]);
  assert.ok(seen.filter(f => 'a' in f).every(f => !('isDraft' in f)));
});

test('в обход модели товары читает только PDF-каталог, и он черновики исключает', () => {
  const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
  for (const dir of ['lib', 'routes']) for (const f of fs.readdirSync(path.join(root, dir)).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(root, dir, f), 'utf8');
    for (const m of src.matchAll(/collection\('products'\)\.find\(\{(.*?)\}\)/g)) assert.match(m[1], /isDraft: \{ \$ne: true \}, mergedInto: null, offSite: null/, f);
  }
});

// ── Правила: база в памяти ──────────────────────────────────────────────────
const spec = n => Array.from({ length: n }, (_, i) => ({ key: ['Высота', 'Ширина', 'Материал', 'Вес', 'Цвет'][i], value: '1' }));
const ready = (id, category, n, extra = {}) => ({ ...card(id, 'Готовый ' + id), brand: 'home', set: 'but', category, images: ['u'], specs: spec(n), ...extra });

function stand(items = []) {
  const s = makeStand([ready('1', 'Полки', 5), ready('2', 'Полки', 4), ready('3', 'Крючки', 1), ...items]);
  let n = 100;
  const logs = [];
  const hit = (p, f) => Object.entries(f).every(([k, v]) => { const x = get(p, k); return v && typeof v === 'object' && '$ne' in v ? x !== v.$ne : v && typeof v === 'object' && '$in' in v ? v.$in.includes(x) : String(x) === String(v); });
  const q = v => { const o = { sort: () => o, lean: async () => clone(v) }; return o; };
  const db = s.state.db;
  const P = {
    find: (f = {}) => q(db.filter(p => hit(p, f))), findOne: f => q(db.find(p => hit(p, f)) || null), exists: async f => db.some(p => hit(p, f)),
    create: async d => { const p = { ...card(String(n++).padStart(24, '0'), d.fullName), images: [], specs: [], ...clone(d) }; for (const k of ['stockByBase', 'inBase', 'nameByBase', 'codeByBase']) p[k] = { ...card('x', 'x')[k], ...(d[k] || {}) }; db.push(p); return p; },
    updateOne: async (f, u) => { const p = db.find(x => hit(x, f)); if (p) Object.assign(p, clone(u.$set)); return { modifiedCount: p ? 1 : 0 }; },
    deleteOne: async f => { const i = db.findIndex(x => hit(x, f)); if (i >= 0) db.splice(i, 1); },
  };
  const stubs = { '../models/Product': P, '../models/Brand': { exists: async f => f.key === 'home' && f['sets.key'] === 'but' }, '../models/ProductLog': { create: async d => logs.push(d) },
    '../models/StockBackup': { updateOne: async (f, u) => { const b = s.state.backups.find(x => x._id === f._id); (b.createdIds ||= []).push(...u.$addToSet.createdIds.$each); } }, './stockReview': s.review };
  const load = Module._load;
  Module._load = (i, parent, main) => (i in stubs ? stubs[i] : load(i, parent, main));
  delete require.cache[require.resolve('../lib/productDrafts')];
  const drafts = require('../lib/productDrafts');
  Module._load = load;
  return { ...s, drafts, logs, quiet: fn => s.quiet(fn) };
}
const file = qty => matkasym([['Полка новая', qty, 'К1'], ['Крючок новый', 3, 'К2']], ['code']);
const me = { _id: 'u', name: 'Дизайнер' };
const sold = [];
const announce = async p => sold.push(p.fullName);
test.beforeEach(() => { sold.length = 0; });

async function withDraft() {
  const s = stand();
  const r = await s.upload(file(7), 'matkasym');
  const c = await s.quiet(() => s.drafts.create('matkasym', [{ name: 'Полка новая', code: 'К1', stock: 999 }], me, { backupId: r.backupId }));
  return { s, id: c.created[0].id };
}

test('строка 1С становится черновиком: остаток и код из разбора, а не с экрана; рассылки нет', async () => {
  const { s, id } = await withDraft();
  const p = s.card(id);
  assert.deepEqual([p.isDraft, p.stockByBase.matkasym, p.codeByBase.matkasym], [true, 7, 'К1']);
  assert.deepEqual((await s.drafts.list()).map(d => [d.id, d.lacks]), [[id, ['photo', 'specs', 'set', 'category']]]);
  assert.deepEqual((await s.quiet(() => s.review.overview()))[0].newItems.map(i => i.name), ['Крючок новый'], 'из «новых» ушла');
  assert.deepEqual([s.logs.length, sold.length], [0, 0]);
});

test('следующая загрузка обновляет остаток черновика и не предлагает его снова', async () => {
  const { s, id } = await withDraft();
  const r = await s.upload(file(20), 'matkasym');
  assert.equal(s.card(id).stockByBase.matkasym, 20);
  assert.deepEqual(r.newItems.map(i => i.name), ['Крючок новый']);
});

test('без фото, характеристик, сета или категории сервер не публикует', async () => {
  const { s, id } = await withDraft();
  const full = { brand: 'home', set: 'but', category: 'Полки', images: ['https://x/1.jpg'], specs: spec(3) };
  const no = async re => { await assert.rejects(s.drafts.publish(id, me, announce), re); assert.equal(s.card(id).isDraft, true); };
  await no(/фото, характеристики, сет, категория/);
  await s.drafts.save(id, { ...full, images: [] }); await no(/: фото\./);
  await s.drafts.save(id, { images: full.images, specs: spec(2) }); await no(/: характеристики\./);
  await s.drafts.save(id, { specs: [...spec(2), { key: 'Цвет', value: '  ' }] }); await no(/характеристики/);
  await s.drafts.save(id, { specs: spec(3), category: 'Прочее' }); await no(/: категория\./);
  assert.equal(sold.length, 0);

  await s.drafts.save(id, { category: 'Полки' });
  await s.drafts.publish(id, me, announce);
  assert.equal(s.card(id).isDraft, false);
  assert.deepEqual([sold, s.logs.map(l => l.action)], [['Полка новая'], ['added']]);
});

test('двое нажали «Опубликовать» — рассылка одна; дальше это уже не черновик', async () => {
  const { s, id } = await withDraft();
  await s.drafts.save(id, { brand: 'home', set: 'but', category: 'Крючки', images: ['https://x/1.jpg'], specs: spec(1) });
  const r = await Promise.allSettled([s.drafts.publish(id, me, announce), s.drafts.publish(id, me, announce)]);
  assert.deepEqual(r.map(x => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(sold.length, 1);
  await assert.rejects(s.drafts.save(id, { fullName: 'x' }), /уже нет/);
  await assert.rejects(s.drafts.remove(id), /уже нет/);
});

test('характеристик нужно три, а где обычно меньше, столько, сколько принято', async () => {
  const { drafts } = stand();
  const rule = drafts.specRules([ready('1', 'Полки', 5), ready('2', 'Крючки', 1), ready('3', 'Полки', 4, { isDraft: true, specs: [] })]);
  assert.deepEqual([rule('Полки').need, rule('Крючки').need, rule('Незнакомая').need], [3, 1, 3]);
  assert.deepEqual(rule('Крючки').keys, ['Высота']);
});

test('черновик не меняет чужие поля, чужой сет и имя без текста отклоняет', async () => {
  const { s, id } = await withDraft();
  await s.drafts.save(id, { stock: 5000, codeByBase: { matkasym: 'чужой' }, isDraft: false, price: 1, fullName: 'Полка Новая 2' });
  const p = s.card(id);
  assert.deepEqual([p.stock, p.codeByBase.matkasym, p.isDraft, p.price, p.fullName, p.name], [7, 'К1', true, 0, 'Полка Новая 2', 'Полка Новая 2']);
  await assert.rejects(s.drafts.save(id, { brand: 'shaar', set: 'but' }), /сета нет/);
  await assert.rejects(s.drafts.save(id, { fullName: ' ' }), /название/);
  await assert.rejects(s.drafts.save('1', { fullName: 'x' }), /уже нет/, 'готовую карточку этой дорогой не правим');
});
