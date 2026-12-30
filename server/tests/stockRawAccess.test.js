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
    retail: 10, wholesale: 777001, dealer: 777002, other: [777003, 777004] },
    { code: '0002', name: 'Вешалка MURAS', folder: '1 Готовая продукция/1640 / ХОУМ', unit: 'шт', stock: 9, byWarehouse: [9, 0], goods: true, retail: 0, wholesale: 980, dealer: 900 },
    { code: '0003', name: 'Покраска вешалки', folder: '1 Готовая продукция/1640 / ХОУМ', unit: 'шт', stock: 1, byWarehouse: [1, 0], goods: false, retail: 0, wholesale: 0, dealer: 0 },
    { code: '0004', name: 'Рециркулятор', folder: '0 К удалению/ устаревшие', unit: 'шт', stock: 3, byWarehouse: [3, 0], goods: false, retail: 0, wholesale: 0, dealer: 0 },
    { code: '0005', name: 'Лист х/к 0,5', folder: 'металлы лист', unit: 'шт', stock: 40, byWarehouse: [0, 40], goods: true, retail: 0, wholesale: 0, dealer: 0 },
    { code: '0006', name: 'Картон 5-сл.', folder: 'Картон / гофра', unit: 'шт', stock: 7, byWarehouse: [0, 7], goods: true, retail: 0, wholesale: 0, dealer: 0 }],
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

test('конструктор и дизайнер видят все цены, как владелец', async () => {
  const full = (await ask('owner')).text;
  for (const role of ['konstruktor', 'designer']) {
    const r = await ask(role);
    assert.equal(r.status, 200, role);
    assert.equal(r.text, full, role);
    for (const s of ['777001', '777002', '777003', '777004', 'Закупочная', 'Себестоимость']) assert.ok(r.text.includes(s), role + s);
  }
});

test('без полной роли forRole отдаёт строки без цен', () => {
  const { forRole } = require('../lib/stockRaw');
  const d = forRole({ ...DOC, total: 1 }, { role: 'editor' });
  assert.doesNotMatch(JSON.stringify(d), /77700|Закупочная|секрет|retail|wholesale|dealer|other/);
  assert.equal(d.items[0].stock, 5);
});

test('остальные роли и гость — нет', async () => {
  for (const role of ['editor', 'viewer', 'navigator', 'warehouse', 'purchaser', 'user']) assert.equal((await ask(role)).status, 403, role);
  assert.equal((await ask(null)).status, 401);
});

test('урезанные строки без цен', () => {
  assert.deepEqual(SHARED_ROW.filter(k => /price|retail|wholesale|dealer|other|cost/i.test(k)), []);
});

test('списки ролей на сервере и клиенте совпадают', () => {
  const { STOCK_RAW_ROLES } = require('../middleware/auth');
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/constants/roles.js'), 'utf8');
  const m = src.match(/STOCK_RAW_ROLES = \[([^\]]*)\]/);
  const client = m[1].split(',').map(s => s.trim().replace(/['"]/g, '')).map(s => (s === 'KONSTRUKTOR' ? 'konstruktor' : s));
  assert.deepEqual(client, STOCK_RAW_ROLES);
  assert.deepEqual(STOCK_RAW_ROLES, ['owner', 'designer', 'konstruktor']);
  assert.ok(/'\/admin\/stock-raw'/.test(src.match(/KONSTRUKTOR_PATHS = \[[^\]]*\]/)[0]));
});

test('готовой продукции в справочнике нет, только сырьё и детали', async () => {
  const d = JSON.parse((await ask('owner')).text);
  assert.deepEqual(d.items.map(i => i.code), ['0001', '0004', '0005', '0006'], 'листы и картон на месте');
  assert.equal(d.total, 4);
  assert.deepEqual(d.folders.map(f => f.name), ['0 К удалению/ устаревшие', 'Картон / гофра', 'Крепеж', 'металлы лист']);
  const { isProduct } = require('../lib/stockRaw');
  assert.equal(isProduct({ goods: false, folder: '1 Готовая продукция/1640' }), true);
  assert.equal(isProduct({ goods: false, folder: '3 Основные материалы /сырье 1620 / 3 КРЕПЕЖИ' }), false);
});

test('выбор папки показывает только её и вложенные', async () => {
  const r = await fetch(url + '/?folder=' + encodeURIComponent('Картон'), { headers: { Authorization: `Bearer ${jwt.sign({ id: 'konstruktor' }, 'test')}` } });
  const d = await r.json();
  assert.deepEqual(d.items.map(i => i.code), ['0006']);
  assert.equal(d.folders.length, 4, 'список папок полный');
});
