// Сортировка товаров: права, перенос пачкой, отмена. База подменена памятью.
// Запуск: node --test server/tests/productSort.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
process.env.JWT_SECRET = 'test';
const express = require('express');
const jwt     = require('jsonwebtoken');

const id = n => String(n).padStart(24, '0');
let db, moves, logs, tick = 0;
const reset = () => {
  moves = []; logs = [];
  db = [
    { _id: id(1), fullName: 'Полка', brand: 'home', set: '', category: 'other', stock: 0 },
    { _id: id(2), fullName: 'Урна', brand: 'home', set: 'but', category: 'Полки', stock: 5 },
    { _id: id(3), fullName: 'Ножка', brand: 'home', set: 'but', category: 'kit-part', productStatus: 'kit_part' },
  ];
};
const copy = v => JSON.parse(JSON.stringify(v));
const q = v => { const o = { sort: () => o, slice: () => o, skip: () => q([]), lean: async () => copy(v) }; return o; };
const newest = () => [...moves].sort((a, b) => b.n - a.n);
const models = {
  '../models/User': { findById: i => ({ select: async () => ({ _id: i, role: i, name: i }) }) },
  '../models/Product': {
    find: f => q(f._id ? db.filter(p => f._id.$in.includes(p._id)) : db),
    bulkWrite: async ops => ops.forEach(({ updateOne: u }) => Object.assign(db.find(p => p._id === u.filter._id), u.update.$set)),
  },
  '../models/Brand': { exists: async f => f.key === 'home' && ['but', 'kiyim'].includes(f['sets.key']) },
  '../models/ChangeLog': { insertMany: async d => logs.push(...d) },
  '../models/ProductMove': {
    create: async d => moves.push({ ...copy(d), _id: 'm' + (moves.length + 1), n: ++tick, createdAt: new Date(), undoneAt: null }),
    findOne: () => q(newest()[0] || null), find: () => q(newest()), deleteMany: async () => {},
    updateOne: async (f, u) => { const m = moves.find(x => x._id === f._id && !x.undoneAt); if (m) Object.assign(m, u.$set); return { modifiedCount: m ? 1 : 0 }; },
  },
};
const load = Module._load;
Module._load = (i, parent, main) => (i in models ? models[i] : load(i, parent, main));
const sort = require('../lib/productSort'), router = require('../routes/productSort');
Module._load = load;
const { ADMIN_ROLES, SORT_ROLES } = require('../middleware/auth');
const me = { _id: 'u', name: 'Дизайнер' };
test.beforeEach(reset);

test('владельцу и дизайнеру открыто, остальным ролям и без входа закрыто', async () => {
  const app = express(); app.use(express.json()); app.use('/s', router);
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  const ask = (role, m, p, body) => fetch(`http://127.0.0.1:${server.address().port}/s${p}`, { method: m, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {}) } }).then(r => r.status);
  try {
    const all = [['GET', '/'], ['POST', '/move', { ids: [id(1)], to: { category: 'Полки' } }], ['POST', '/undo', { id: 'm1' }]];
    const closed = [...all, ['GET', '/drafts'], ['POST', '/drafts', { base: 'makein', items: [{ name: 'x' }] }], ['PATCH', `/drafts/${id(1)}`, {}], ['POST', `/drafts/${id(1)}/publish`], ['DELETE', `/drafts/${id(1)}`]];
    for (const r of [...ADMIN_ROLES.filter(x => !SORT_ROLES.includes(x)), 'user', 'banned']) for (const c of closed) assert.equal(await ask(r, ...c), 403, r + c[1]);
    for (const c of closed) assert.equal(await ask(null, ...c), 401);
    assert.equal(db[0].category, 'other', 'чужие ничего не изменили');
    for (const r of SORT_ROLES) for (const c of [['GET', '/'], ['POST', '/move', { ids: [id(1)], to: { category: r } }]]) assert.equal(await ask(r, ...c), 200, r + c[1]);
    assert.equal(await ask('owner', 'POST', '/move', { ids: [], to: {} }), 400);
  } finally { server.close(); }
});

test('список отдаёт все товары, без границы страницы', async () => {
  for (let i = 10; i < 1510; i++) db.push({ _id: id(i), fullName: 'Т' + i, brand: 'home', set: 'but', category: 'Полки' });
  assert.equal((await sort.list()).products.length, 1503);
});

test('перенос меняет только выбранное, пишет журнал; тех, кто уже там, не считает', async () => {
  let r = await sort.move([id(1), id(2)], { brand: 'home', set: 'but' }, me);
  assert.deepEqual(r, { moved: 1, same: 1, missing: 0 });
  assert.deepEqual([db[0].set, db[0].category], ['but', 'other']);
  assert.deepEqual(logs[0].changes, [{ field: 'Сет', from: '', to: 'but' }]);
  r = await sort.move([id(1), id(99)], { category: ' Настенные ' }, me);
  assert.deepEqual([r.moved, r.missing, db[0].category, db[0].set], [1, 1, 'Настенные', 'but']);
});

test('неверный сет, пустой выбор и чужие id отклоняются, ничего не меняя', async () => {
  const was = copy(db);
  await assert.rejects(sort.move([id(1)], { brand: 'shaar', set: 'but' }, me), /сета нет/);
  await assert.rejects(sort.move([id(1)], {}, me), /Выберите/);
  await assert.rejects(sort.move([{ $gt: '' }], { category: 'x' }, me), /список/);
  await assert.rejects(sort.move([id(1)], { category: 'kit-part' }, me), /комплект/);
  assert.deepEqual(db, was); assert.equal(moves.length, 0);
});

test('деталь комплекта переезжает в сет, но остаётся спрятанной', async () => {
  await sort.move([id(3)], { brand: 'home', set: 'kiyim', category: 'Полки' }, me);
  assert.deepEqual([db[2].set, db[2].category], ['kiyim', 'kit-part']);
  await sort.undo('m1', me);
  assert.equal(db[2].set, 'but');
});

test('отмена возвращает как было, один раз; переложенных с тех пор не трогает', async () => {
  const was = copy(db);
  await sort.move([id(1), id(2)], { brand: 'home', set: 'kiyim', category: 'Новая' }, me);
  assert.equal((await sort.list()).last.count, 2);
  db[1].category = 'Урны';
  const [a, b] = await Promise.allSettled([sort.undo('m1', me), sort.undo('m1', me)]);
  assert.deepEqual([a.status, b.status].sort(), ['fulfilled', 'rejected']);
  assert.deepEqual((a.value || b.value), { restored: 1, skipped: 1 });
  assert.deepEqual(db[0], was[0]); assert.equal(db[1].category, 'Урны');
  assert.equal((await sort.list()).last, null);
});

test('отменяется только последний перенос', async () => {
  await sort.move([id(1)], { category: 'А' }, me);
  await sort.move([id(2)], { category: 'Б' }, me);
  await assert.rejects(sort.undo('m1', me), /другой перенос/);
});

test('списки ролей на сервере и в админке совпадают', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/constants/roles.js'), 'utf8');
  assert.deepEqual(eval(src.match(/SORT_ROLES = (\[.*?\])/)[1]), SORT_ROLES);
});
