// Чеклист видео: права, состав списка, отметки и история. База подменена памятью.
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
  if (v && typeof v === 'object') return '$in' in v ? v.$in.map(String).includes(String(x)) : '$nin' in v ? !v.$nin.includes(x) : x !== v.$ne;
  return x === v;
});
let db, marks, shoots, breakLog, plan;
const reset = () => {
  marks = []; breakLog = false; plan = null;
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
    findOne: f => { const x = { ...extra(f), ...f }; return q(() => db.find(p => fits(p, x)) || null); },
    updateOne: async (f, u, o) => { assert.equal(o?.timestamps, false); const p = db.find(x => fits(x, f)); if (p) Object.assign(p, u.$set); return { modifiedCount: p ? 1 : 0 }; },
  },
  '../models/Brand': { find: () => q(() => [...['shaar', 'home'].map(k => ({ key: `matkasym-${k}`, sets: [] })), { key: 'home', label: 'HOME', sets: [{ key: 'but', label: 'BUT', order: 1 }] }, { key: 'shaar', label: 'SHAAR', sets: [{ key: 'onoi', label: 'ONOI' }] }, { key: 'matkasym-kyzmat', sets: [] }]) },
  '../models/VideoMark': {
    find: f => q(() => marks.filter(m => fits(m, f))),
    updateOne: async (f, u, o) => {
      if (breakLog) throw new Error('база не ответила');
      assert.ok(o.upsert);
      let m = marks.find(x => x.product === f.product);
      if (!m) marks.push(m = { product: f.product, log: [] });
      m.log = [...m.log, ...copy(u.$push.log.$each)].slice(u.$push.log.$slice);
    },
  },
  '../models/VideoSchedule': { find: f => q(() => shoots.filter(m => fits(m, f))) },
  '../models/VideoPlan': { findOne: () => q(() => plan), updateOne: async (f, u) => { plan = { ...plan, ...u.$set }; } },
};
const load = Module._load;
Module._load = (i, parent, main) => (i in models ? models[i] : load(i, parent, main));
const video = require('../lib/videoChecklist'), router = require('../routes/videoChecklist');
Module._load = load;
const { ADMIN_ROLES } = require('../middleware/auth');
const ann = { _id: 'u1', name: 'Анна' }, bek = { _id: 'u2', name: 'Бек' };
test.beforeEach(reset);

test('отмечают все роли админки, покупателям, закрытым входам и без входа закрыто', async () => {
  const app = express(); app.use(express.json()); app.use('/v', router);
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  const ask = (role, [m, p, body]) => fetch(`http://127.0.0.1:${server.address().port}/v${p}`, { method: m, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {}) } }).then(r => r.status);
  const all = [['GET', '/'], ['GET', '/marks'], ['GET', `/${id(1)}/history`], ['POST', '/mark', { ids: [id(1)], done: true }]];
  try {
    for (const c of all) {
      for (const r of ['user', 'banned', 'agent']) assert.equal(await ask(r, c), 403, r + c[1]);
      assert.equal(await ask(null, c), 401);
    }
    assert.equal(marks.length, 0, 'чужие ничего не отметили');
    for (const r of ADMIN_ROLES) for (const c of all) assert.equal(await ask(r, c), 200, r + c[1]);
    for (const body of [{}, { ids: [], done: true }, { ids: [id(1)] }, { ids: [id(1)], done: 'да' }, { ids: ['x'], done: true }, { ids: [{ $ne: 1 }], done: true }]) assert.equal(await ask('viewer', ['POST', '/mark', body]), 400, JSON.stringify(body));
  } finally { server.close(); }
});

test('в списке только действующие товары, без цен и остатков числом', async () => {
  const r = await video.list(ann);
  assert.deepEqual(r.products.map(p => p.id), [1, 2, 3, 4, 20, 25].map(id), 'IKEA, Китай и привозное не снимаем');
  assert.deepEqual(r.plan, { every: 90, weekly: 20 });
  assert.deepEqual(r.brands.map(b => b.key), ['matkasym-home', 'matkasym-shaar', 'home', 'shaar', 'matkasym-kyzmat']);
  assert.deepEqual(r.products.map(p => p.stock), [true, false, true, true, true, true]);
  assert.deepEqual(r.products[3].sets, ['home::but', 'shaar::onoi'], 'товар виден и в чужом сете');
  assert.deepEqual(Object.keys(r.products[0]).sort(), ['brand', 'category', 'color', 'dimensions', 'id', 'image', 'name', 'sets', 'sku', 'stock', 'title']);
  assert.doesNotMatch(JSON.stringify(r), /777|555|price|ByBase/i);
});

test('прежние отметки на месте: кто снял, берём из старых видео-съёмок', async () => {
  const { marks: m } = await video.list(ann);
  assert.deepEqual(m, { [id(3)]: { done: true, by: 'Прежний', at: '2026-08-01T10:00:00Z', mine: false, times: 1 } });
});

test('отметка пишет имя и время, снятие остаётся в истории', async () => {
  const a = (await video.mark({ ids: [id(1)], done: true }, ann)).marks[id(1)];
  assert.equal(a.done, true); assert.equal(a.by, 'Анна'); assert.equal(a.mine, true); assert.ok(a.at);
  assert.equal((await video.marks(bek))[id(1)].mine, false);
  const b = (await video.mark({ ids: [id(1)], done: false }, bek)).marks[id(1)];
  assert.deepEqual([b.done, b.by], [false, 'Бек']);
  assert.deepEqual((await video.history(id(1))).map(x => [x.done, x.by]), [[false, 'Бек'], [true, 'Анна']]);
  assert.equal(db[0].hasVideo, false);
});

test('нажали не туда и сразу убрали: строка чистая, в истории видно', async () => {
  await video.mark({ ids: [id(1)], done: true }, ann);
  assert.equal((await video.mark({ ids: [id(1)], done: false }, ann)).marks[id(1)], null);
  assert.equal((await video.history(id(1))).length, 2);
  marks[0].log[0].at = '2026-12-01T00:00:00Z';
  assert.equal((await video.marks(ann))[id(1)].by, 'Анна', 'старую отметку убрали — это уже видно');
});

test('двое отмечают сразу: остаётся отметка первого, вторая её не переписывает', async () => {
  await Promise.all([video.mark({ ids: [id(1), id(2)], done: true }, ann), video.mark({ ids: [id(1), id(4)], done: true }, bek)]);
  assert.equal(marks.find(m => m.product === id(1)).log.length, 1);
  const m = await video.marks(ann);
  assert.ok([1, 2, 4].every(n => m[id(n)].done));
  const again = (await video.mark({ ids: [id(2)], done: true }, bek)).marks[id(2)];
  assert.equal(again.by, 'Анна');
});

test('скрытые карточки не отмечаются, отметка спрятанного дубля переходит к оставшейся', async () => {
  await assert.rejects(video.mark({ ids: [id(10)], done: true }, ann), /уже нет в списке/);
  await assert.rejects(video.mark({ ids: [id(21)], done: true }, ann), /уже нет в списке/, 'чужое не отмечается');
  await assert.rejects(video.history(id(12)), /уже нет в списке/);
  assert.ok(!db.find(p => p._id === id(10)).hasVideo);
  shoots = []; marks = [{ product: id(12), log: [{ done: true, by: 'Анна', byId: 'u1', at: '2026-12-01T00:00:00Z' }] }];
  assert.equal((await video.marks(ann))[id(3)].by, 'Анна');
});

test('история не записалась — отметка не ставится', async () => {
  breakLog = true;
  await assert.rejects(video.mark({ ids: [id(1)], done: true }, ann), /не ответила/);
  assert.equal(db[0].hasVideo, false);
});

test('форма товара отметку не меняет, адрес стоит раньше общего /api/admin', () => {
  const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  assert.equal(read('routes/admin.js').match(/delete req\.body\.hasVideo/g).length, 2);
  const src = read('index.js');
  assert.ok(src.indexOf("'/api/admin/video'") > 0 && src.indexOf("'/api/admin/video'") < src.indexOf("app.use('/api/admin',"));
});

test('цвета одной модели узнаём по названию, размеры не смешиваем', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/utils/variantKey.js'), 'utf8');
  const { colorKey: k } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
  assert.equal(k('Стул MARIUS 45 белый AP JP'), k('Стул MARIUS 45 черный'));
  assert.equal(k('Урна BP 40 л (Синяя)'), k('Урна BP 40 л (Серая-Красная)'));
  assert.notEqual(k('Сушилка 40*40 белая'), k('Сушилка 50*40 белая'));
  assert.notEqual(k('Стеллаж ADIK 2,5'), k('Стеллаж ADIK 25'));
});

const ago = days => new Date(Date.now() - days * 864e5).toISOString();

test('видео старше плана — пора переснять: новая отметка добавляет съёмку, свежее второй раз не пишется', async () => {
  shoots = [{ product: id(3), frontman: { name: 'Прежний' }, isCompleted: true, completedAt: ago(100) }];
  const a = (await video.mark({ ids: [id(3)], done: true }, ann)).marks[id(3)];
  assert.deepEqual([a.done, a.by, a.times, a.mine], [true, 'Анна', 2, true]);
  await video.mark({ ids: [id(3)], done: true }, bek);
  assert.equal(marks[0].log.length, 1, 'свежее видео не переписывается');
  // Отмена пересъёмки: остаётся прежняя, товар снят, но снова «пора переснять»
  const b = (await video.mark({ ids: [id(3)], done: false }, ann)).marks[id(3)];
  assert.deepEqual([b.done, b.by, b.times], [true, 'Прежний', 1]);
  assert.equal(db.find(p => p._id === id(3)).hasVideo, true);
  // Отменили единственную — не снято
  const c = (await video.mark({ ids: [id(3)], done: false }, ann)).marks[id(3)];
  assert.ok(!c?.done);
  assert.equal(db.find(p => p._id === id(3)).hasVideo, false);
});

test('срок пересъёмки берётся из плана, план меняет только владелец', async () => {
  shoots = [{ product: id(3), frontman: { name: 'Прежний' }, isCompleted: true, completedAt: ago(40) }];
  await video.mark({ ids: [id(3)], done: true }, ann);
  assert.equal(marks.length, 0, '40 дней при плане 90 — ещё свежее');
  await assert.rejects(video.setPlan({ every: 3, weekly: 5 }, ann), /от 7/);
  await assert.rejects(video.setPlan({ every: 30, weekly: -1 }, ann), /План в неделю/);
  assert.deepEqual(await video.setPlan({ every: 30, weekly: 5 }, ann), { every: 30, weekly: 5 });
  assert.equal((await video.mark({ ids: [id(3)], done: true }, ann)).marks[id(3)].times, 2);
  const app = express(); app.use(express.json()); app.use('/v', router);
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  const put = role => fetch(`http://127.0.0.1:${server.address().port}/v/plan`, { method: 'PUT', body: JSON.stringify({ every: 60, weekly: 10 }), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } }).then(r => r.status);
  try {
    for (const r of ['viewer', 'editor', 'designer', 'navigator']) assert.equal(await put(r), 403, r);
    assert.equal(await put('owner'), 200);
    assert.equal(plan.every, 60);
  } finally { server.close(); }
});

test('отчёт: свежее, пора переснять, не снято, по сетам, по неделям и по людям', async () => {
  const now = Date.parse('2026-12-30T06:00:00Z');   // среда
  const at = days => new Date(now - days * 864e5).toISOString();
  shoots = [{ product: id(3), frontman: { name: 'Прежний' }, isCompleted: true, completedAt: at(200) }];
  db.find(p => p._id === id(1)).hasVideo = true;
  db.find(p => p._id === id(4)).hasVideo = true;
  marks = [
    { product: id(1), log: [{ done: true, by: 'Анна', byId: 'u1', at: at(1) }] },
    { product: id(4), log: [{ done: true, by: 'Бек', byId: 'u2', at: at(80) }, { done: true, by: 'Анна', byId: 'u1', at: at(9) }, { done: false, by: 'Анна', byId: 'u1', at: at(9) }] },
  ];
  const r = await video.report({}, now);
  assert.deepEqual(r.total, { total: 6, fresh: 2, due: 1, todo: 3, soon: 1 });
  assert.equal(r.dueCount, 1); assert.equal(r.due[0].id, id(3));
  assert.deepEqual(r.soon.map(x => x.id), [id(4)], 'снято 80 дней назад — устареет через 10');
  assert.equal(r.weeks.length, 12);
  assert.equal(r.weeks[11].n, 1, 'на этой неделе одна съёмка, отменённая не считается');
  assert.equal(new Date(r.weeks[11].start).toISOString(), '2026-12-27T18:00:00.000Z', 'неделя с понедельника по Бишкеку');
  assert.deepEqual(r.people.map(p => [p.name, p.week, p.all]), [['Анна', 1, 1]]);
  assert.deepEqual(r.sets.map(s => [s.label, s.total, s.fresh]), [['BUT', 6, 2]]);
  const shaar = await video.report({ brand: 'shaar' }, now);
  assert.deepEqual([shaar.total.total, shaar.sets[0].label], [1, 'ONOI'], 'товар из чужого сета считается в его сете');
  assert.doesNotMatch(JSON.stringify(r), /777|555|price|ByBase/i);
});
