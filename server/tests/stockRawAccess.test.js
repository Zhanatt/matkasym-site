// Кто видит «Справочник 1С» и что именно: настоящий маршрут и проверка входа, база подменена.
// Запуск: node --test server/tests/stockRawAccess.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
process.env.JWT_SECRET = 'test';
const express = require('express');
const jwt     = require('jsonwebtoken');

const DOC = {
  base: 'matkasym', at: new Date(), readAt: new Date(), pricesAt: new Date(), pricesNote: 'секрет-цен', warehouses: ['9 ГП', 'Склад сырья'],
  otherTypes: [{ name: 'Закупочная', som: true, count: 1 }, { name: 'Себестоимость', som: true, count: 1 }], otherNote: 'секрет-других',
  items: [{ code: '0001', name: 'Болт М8', folder: 'Крепеж', unit: 'шт', stock: 5, byWarehouse: [5, 0], goods: false,
    retail: 10, wholesale: 777001, dealer: 777002, other: [777003, 777004] }],
};
const lean = v => ({ lean: async () => v });
const models = {
  '../models/User': { findById: id => ({ select: async () => (id === 'нет' ? null : { _id: id, role: id, name: id }) }) },
  '../models/StockRaw': { findOne: () => lean(JSON.parse(JSON.stringify(DOC))) },
  './stockPhotos': { urls: async () => ({}), keyOf: (c, n) => `${c}|${n}` },
  './stockDirectory': { NOT_GOODS: /сырь/i, PART_NAME: /деталь/i },
};
const load = Module._load;
Module._load = (id, parent, main) => (id in models ? models[id] : load(id, parent, main));
const routes = require('../routes/stockRaw');
const { SHARED_ROW } = require('../lib/stockRaw');
Module._load = load;

let url, server;
test.before(async () => {
  const app = express();
  app.use('/raw', routes);
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  url = `http://127.0.0.1:${server.address().port}/raw`;
});
test.after(() => server.close());
const ask = async role => {
  const r = await fetch(url + '/', { headers: role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {} });
  return { status: r.status, text: await r.text() };
};

test('владелец видит все цены', async () => {
  const r = await ask('owner');
  assert.equal(r.status, 200);
  for (const s of ['777001', '777002', '777003', 'Закупочная', 'секрет-цен']) assert.ok(r.text.includes(s), s);
});

test('конструктор видит остаток и розничную, без оптовой, дилерской и других цен', async () => {
  const r = await ask('konstruktor');
  assert.equal(r.status, 200);
  const d = JSON.parse(r.text);
  assert.equal(d.items[0].name, 'Болт М8');
  assert.equal(d.items[0].stock, 5);
  assert.equal(d.items[0].retail, 10);
  for (const s of ['777001', '777002', '777003', '777004', 'Закупочная', 'Себестоимость', 'секрет-цен', 'секрет-других', 'wholesale', 'dealer', 'other'])
    assert.ok(!r.text.includes(s), s);
});

test('остальные роли и гость — нет', async () => {
  for (const role of ['designer', 'editor', 'viewer', 'navigator', 'warehouse', 'purchaser', 'user']) assert.equal((await ask(role)).status, 403, role);
  assert.equal((await ask(null)).status, 401);
});

test('поля конструктора без цен, кроме розничной', () => {
  assert.deepEqual(SHARED_ROW.filter(k => /price|wholesale|dealer|other|cost/i.test(k)), []);
});

test('списки ролей на сервере и клиенте совпадают', () => {
  const { STOCK_RAW_ROLES } = require('../middleware/auth');
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/constants/roles.js'), 'utf8');
  const m = src.match(/STOCK_RAW_ROLES = \[([^\]]*)\]/);
  const client = m[1].split(',').map(s => s.trim().replace(/['"]/g, '')).map(s => (s === 'KONSTRUKTOR' ? 'konstruktor' : s));
  assert.deepEqual(client, STOCK_RAW_ROLES);
  assert.ok(/'\/admin\/stock-raw'/.test(src.match(/KONSTRUKTOR_PATHS = \[[^\]]*\]/)[0]));
});
