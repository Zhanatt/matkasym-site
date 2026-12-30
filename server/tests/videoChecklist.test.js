// Таблица видео «товар × день»: права, состав списка, галочки и прежние отметки. База подменена памятью.
// Запуск: node --test server/tests/videoChecklist.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
process.env.JWT_SECRET = 'test';
const express = require('express');
const jwt     = require('jsonwebtoken');

const id = n => String(n).padStart(24, '0');
const copy = v => JSON.parse(JSON.stringify(v));
const drafts = require('../lib/drafts');
// Скрытые карточки прячет настоящее правило (lib/drafts.js)
let hook;
drafts.hideDrafts({ pre: (on, fn) => { if (Array.isArray(on)) hook = fn; } });
const extra = f => { let x = {}; hook.call({ getFilter: () => f, where: v => { x = v; } }); return x; };
const fits = (p, f) => Object.entries(f).every(([k, v]) => {
  const x = p[k] ?? null;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if ('$in' in v) return v.$in.map(String).includes(String(x));
    if ('$nin' in v) return !v.$nin.includes(x);
    if ('$gte' in v) return x >= v.$gte && x <= v.$lte;
    return x !== v.$ne;
  }
  return String(x) === String(v);
});
let db, days, marks, shoots;
const reset = () => {
  days = []; marks = [];
  const p = (n, x = {}) => ({ _id: id(n), name: `Товар ${n}`, fullName: `Товар ${n}`, sku: `A-${n}`, brand: 'home', set: 'but', category: 'Полки', productStatus: 'for_sale', isSupplied: false, stock: 5, inStock: true, price: 777, priceDealer: 555, stockByBase: { makein: 5 }, ...x });
  db = [
    p(1), p(2, { stock: 0, inStock: false }), p(3, { hasVideo: true }), p(4, { alsoIn: [{ brand: 'shaar', set: 'onoi' }] }),
    p(10, { isDraft: true }), p(11, { offSite: '2026-12-28' }), p(12, { mergedInto: id(3), hasVideo: true }), p(13, { productStatus: 'kit_part' }),
    p(14, { category: 'kit-part' }), p(15, { productStatus: 'test_sale' }), p(16, { productStatus: 'planned' }), p(17, { productStatus: 'in_development' }),
    p(18, { pendingReceive: true }), p(19, { productStatus: 'discontinued', stock: 0, inStock: false }), p(20, { productStatus: 'discontinued', stock: 2 }),
    p(21, { maker: 'ikea' }), p(22, { maker: 'china', isSupplied: false }), p(23, { isSupplied: true }), p(24, { isSupplied: undefined }), p(25, { maker: 'matkasym', isSupplied: true }),
  ];
  shoots = [{ product: id(3), frontman: { name: 'Прежний' }, isCompleted: true, completedAt: '2026-08-01T10:00:00Z' }];
};
const q = v => { const o = { sort: () => o, populate: () => o, lean: async () => copy(v()) }; return o; };
const models = {
  '../models/User': { findById: i => ({ select: async () => ({ _id: i, role: i, name: `Имя ${i}` }) }) },
  '../models/Product': {
    find: f => { const x = { ...extra(f), ...f }; return q(() => db.filter(p => fits(p, x))); },
    updateOne: async (f, u, o) => { assert.equal(o?.timestamps, false); const p = db.find(x => fits(x, f)); if (p) Object.assign(p, u.$set); return { modifiedCount: p ? 1 : 0 }; },
  },
  '../models/Brand': { find: () => q(() => [...['shaar', 'home'].map(k => ({ key: `matkasym-${k}`, sets: [] })), { key: 'home', label: 'HOME', sets: [{ key: 'but', label: 'BUT', order: 1 }] }, { key: 'shaar', label: 'SHAAR', sets: [{ key: 'onoi', label: 'ONOI' }] }, { key: 'matkasym-kyzmat', sets: [] }]) },
  '../models/VideoDay': {
    find: f => q(() => days.filter(d => fits(d, f))),
    findOne: f => q(() => days.find(d => fits(d, f)) || null),
    countDocuments: async f => days.filter(d => fits(d, f)).length,
    deleteOne: async f => { days = days.filter(d => !fits(d, f)); },
    updateOne: async (f, u, o) => {
      if (u.$set) { const d = days.find(x => fits(x, f)); if (d) Object.assign(d, u.$set); return { modifiedCount: d ? 1 : 0 }; }
      assert.ok(o.upsert);
      if (!days.some(d => fits(d, f))) days.push({ product: String(f.product), day: f.day, ...u.$setOnInsert });
      return { modifiedCount: 0 };
    },
  },
  '../models/VideoMark': { find: f => q(() => marks.filter(m => fits(m, f))) },
  '../models/VideoSchedule': { find: f => q(() => shoots.filter(m => fits(m, f))) },
};
const load = Module._load;
Module._load = (i, parent, main) => (i in models ? models[i] : load(i, parent, main));
const video = require('../lib/videoChecklist'), router = require('../routes/videoChecklist');
Module._load = load;
const { ADMIN_ROLES, VIDEO_ROLES } = require('../middleware/auth');
const ann = { _id: 'u1', name: 'Анна' }, bek = { _id: 'u2', name: 'Бек' };
const today = () => video.dayOf(Date.now());
test.beforeEach(reset);

test('отмечают все роли админки, кроме конструктора; покупателям, закрытым входам и без входа закрыто', async () => {
  const app = express(); app.use(express.json()); app.use('/v', router);
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  const ask = (role, [m, p, body]) => fetch(`http://127.0.0.1:${server.address().port}/v${p}`, { method: m, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {}) } }).then(r => r.status);
  const all = [['GET', '/'], ['GET', '/days?month=2026-12'], ['POST', '/tick', { id: id(1), day: '2026-12-01', done: true }]];
  try {
    for (const c of all) {
      for (const r of ['user', 'banned', 'agent', 'konstruktor']) assert.equal(await ask(r, c), 403, r + c[1]);
      assert.equal(await ask(null, c), 401);
    }
    assert.equal(days.length, 0, 'чужие ничего не отметили');
    assert.deepEqual(VIDEO_ROLES, ADMIN_ROLES.filter(r => r !== 'konstruktor'));
    for (const r of VIDEO_ROLES) for (const c of all) assert.equal(await ask(r, c), 200, r + c[1]);
    for (const body of [{}, { id: id(1), day: '2026-12-01' }, { id: id(1), day: '1.12.2026', done: true }, { id: id(1), day: '2026-02-30', done: true }, { id: 'x', day: '2026-12-01', done: true }, { id: { $ne: 1 }, day: '2026-12-01', done: true }]) {
      assert.equal(await ask('viewer', ['POST', '/tick', body]), 400, JSON.stringify(body));
    }
    assert.equal(await ask('viewer', ['GET', '/days?month=декабрь']), 400);
  } finally { server.close(); }
});

test('в таблице только действующие товары Маткасыма, без цен и остатков числом', async () => {
  const r = await video.list();
  assert.deepEqual(r.products.map(p => p.id), [1, 2, 3, 4, 20, 25].map(id), 'IKEA, Китай и привозное не снимаем');
  assert.deepEqual(r.brands.map(b => b.key), ['matkasym-home', 'matkasym-shaar', 'home', 'shaar', 'matkasym-kyzmat']);
  assert.deepEqual(r.products[3].sets, ['home::but', 'shaar::onoi'], 'товар виден и в чужом сете');
  assert.deepEqual(Object.keys(r.products[0]).sort(), ['brand', 'id', 'image', 'name', 'sets', 'sku', 'stock']);
  assert.match(r.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotMatch(JSON.stringify(r), /777|555|price|ByBase/i);
});

test('галочка в ячейке: ставится с именем, видна в своём месяце, снимается, второй раз не дублируется', async () => {
  const d = today(), month = d.slice(0, 7);
  const a = await video.tick({ id: id(1), day: d, done: true }, ann);
  assert.deepEqual(a, { id: id(1), day: d, tick: { by: 'Анна', mine: true } });
  await video.tick({ id: id(1), day: d, done: true }, bek);
  assert.equal(days.length, 1, 'двое нажали — одна галочка, первого');
  assert.equal(db[0].hasVideo, true);
  assert.deepEqual((await video.days(month, bek))[id(1)][d], { by: 'Анна', mine: false });
  assert.deepEqual(await video.days('2020-01', ann), {});
  assert.equal((await video.tick({ id: id(1), day: d, done: false }, bek)).tick, null);
  assert.equal(days.length, 0);
  assert.equal(db[0].hasVideo, false, 'галочек не осталось — видео нет');
});

test('будущий день и чужой товар не отмечаются', async () => {
  await assert.rejects(video.tick({ id: id(1), day: '2999-01-01', done: true }, ann), /не наступил/);
  await assert.rejects(video.tick({ id: id(1), day: '2026-12-01', kind: 'идея', done: true }, ann), /Неверная ячейка/);
  for (const n of [10, 13, 21, 23, 24]) await assert.rejects(video.tick({ id: id(n), day: '2026-12-01', done: true }, ann), /уже нет в списке/, String(n));
  assert.equal(days.length, 0);
});

test('прежние отметки видны в своих днях, отменённые — нет; снятие новой галочки их не трогает', async () => {
  marks = [
    { product: id(3), log: [{ done: true, by: 'Анна', at: '2026-12-10T05:00:00Z' }] },
    { product: id(1), log: [{ done: true, by: 'Бек', at: '2026-12-11T05:00:00Z' }, { done: false, by: 'Бек', at: '2026-12-11T05:01:00Z' }] },
  ];
  assert.deepEqual(await video.days('2026-08', ann), { [id(3)]: { '2026-08-01': { by: 'Прежний', old: true } } });
  const dec = await video.days('2026-12', ann);
  assert.deepEqual(dec, { [id(3)]: { '2026-12-10': { by: 'Анна', old: true } } });
  await video.tick({ id: id(3), day: '2026-12-12', done: true }, ann);
  await video.tick({ id: id(3), day: '2026-12-12', done: false }, ann);
  assert.equal(db[2].hasVideo, true, 'прежняя отметка осталась — видео есть');
});

test('галочки спрятанного дубля видны у оставшейся карточки', async () => {
  shoots = []; days = [{ product: id(12), day: '2026-12-05', by: 'Бек', byId: 'u2' }];
  assert.deepEqual(await video.days('2026-12', ann), { [id(3)]: { '2026-12-05': { by: 'Бек', mine: false } } });
});

test('день считается по Бишкеку', () => {
  assert.equal(video.dayOf('2026-12-27T18:30:00Z'), '2026-12-28');
  assert.equal(video.dayOf('2026-12-28T17:59:00Z'), '2026-12-28');
});

test('форма товара отметку не меняет, адрес стоит раньше общего /api/admin', () => {
  const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  assert.equal(read('routes/admin.js').match(/delete req\.body\.hasVideo/g).length, 2);
  const src = read('index.js');
  assert.ok(src.indexOf("'/api/admin/video'") > 0 && src.indexOf("'/api/admin/video'") < src.indexOf("app.use('/api/admin',"));
});

test('кружок «план»: и на будущие дни, видео им не считается, галочка его заменяет', async () => {
  shoots = [];
  const d = today(), later = '2999-01-05';
  assert.deepEqual((await video.tick({ id: id(1), day: later, kind: 'plan', done: true }, ann)).tick, { by: 'Анна', mine: true, plan: true });
  await video.tick({ id: id(1), day: d, kind: 'plan', done: true }, ann);
  assert.equal(db[0].hasVideo, undefined, 'план — не видео');
  assert.deepEqual((await video.days(d.slice(0, 7), bek))[id(1)][d], { by: 'Анна', mine: false, plan: true });
  // Сняли в запланированный день: галочка встаёт на место кружка
  assert.deepEqual((await video.tick({ id: id(1), day: d, kind: 'shot', done: true }, bek)).tick, { by: 'Бек', mine: true });
  assert.equal(days.filter(x => x.day === d).length, 1);
  assert.equal(db[0].hasVideo, true);
  // «Убрать план» галочку не трогает
  await video.tick({ id: id(1), day: d, kind: 'plan', done: false }, ann);
  assert.equal(days.filter(x => x.day === d).length, 1);
  // Кружок поверх галочки — видео больше нет
  await video.tick({ id: id(1), day: d, kind: 'plan', done: true }, ann);
  assert.equal(db[0].hasVideo, false);
  await video.tick({ id: id(1), day: later, kind: 'plan', done: false }, ann);
  assert.ok(!days.some(x => x.day === later));
  assert.ok((await video.days('2999-01', ann))[id(1)] === undefined);
});
