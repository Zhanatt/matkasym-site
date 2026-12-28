// «Связи с 1С» видят и меняют только владелец и дизайнер: настоящие маршруты и проверка входа.
// Запуск: node --test server/tests/stockLinksAccess.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
process.env.JWT_SECRET = 'test';
const express = require('express');
const jwt     = require('jsonwebtoken');

const calls = [];
const links = new Proxy({}, { get: (_, name) => async (...a) => { calls.push([name, ...a]); return []; } });
const User  = { findById: id => ({ select: async () => (id === 'нет' ? null : { _id: id, role: id, name: id }) }) };
const load = Module._load;
Module._load = (id, parent, main) => (id === '../lib/stockLinks' ? links : id === '../models/User' ? User : load(id, parent, main));
const router = require('../routes/stockLinks');
const { ADMIN_ROLES, STOCK_FEED_ROLES } = require('../middleware/auth');
Module._load = load;

let url, server;
test.before(async () => { const app = express(); app.use(express.json()); app.use('/l', router); server = app.listen(0); await new Promise(r => server.once('listening', r)); url = `http://127.0.0.1:${server.address().port}/l`; });
test.after(() => server.close());
const ROUTES = router.stack.filter(l => l.route).flatMap(l => Object.keys(l.route.methods).map(m => [m.toUpperCase(), l.route.path]));
const ask = async (role, [method, p]) => (await fetch(url + p, { method, headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {}) }, ...(method === 'GET' ? {} : { body: '{}' }) })).status;

test('владельцу и дизайнеру открыто всё', async () => {
  assert.deepEqual(STOCK_FEED_ROLES, ['owner', 'designer']);
  assert.ok(ROUTES.length >= 12);
  for (const r of ROUTES) for (const role of STOCK_FEED_ROLES) assert.equal(await ask(role, r), 200, `${role} ${r.join(' ')}`);
});
test('остальным, бывшим сотрудникам и без входа закрыто всё, до правил запрос не доходит', async () => {
  calls.length = 0;
  for (const r of ROUTES) {
    for (const role of [...ADMIN_ROLES.filter(x => !STOCK_FEED_ROLES.includes(x)), 'user', 'agent', 'banned']) assert.equal(await ask(role, r), 403, `${role} ${r.join(' ')}`);
    assert.equal(await ask(null, r), 401); assert.equal(await ask('нет', r), 401);
  }
  assert.deepEqual(calls, []);
});
test('адрес стоит раньше общего /api/admin, иначе его правила прав сюда не дойдут', () => {
  const src = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
  assert.ok(src.indexOf("'/api/admin/stock-links'") > 0 && src.indexOf("'/api/admin/stock-links'") < src.indexOf("app.use('/api/admin',"));
});
