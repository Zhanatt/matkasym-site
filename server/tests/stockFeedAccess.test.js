// Кто что может в «Обмене с 1С»: настоящие маршруты и проверка входа, база подменена.
// Запуск: node --test server/tests/stockFeedAccess.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
process.env.JWT_SECRET = 'test';
const express = require('express');
const jwt     = require('jsonwebtoken');

const calls = [];
const spy = (name, out) => async (...a) => { calls.push([name, ...a]); return typeof out === 'function' ? out(...a) : out; };
const RUN = {
  _id: 'r1', base: 'matkasym', status: 'applied', createdAt: new Date(), reasons: [], disputes: [], skipped: [], stocked: 5,
  summary: { changed: 2, toZero: 1 }, hasFile: false, appliedBy: 'Владелец', backupId: 'b1',
  prices: { status: 'preview', changed: 7, reasons: ['секрет цен'] }, priceList: { list: [{ to: 987654 }] },
};
const q = v => { const o = { sort: () => o, limit: () => o, select: () => o, lean: async () => v, then: (a, b) => Promise.resolve(v).then(a, b) }; return o; };
let runs = [RUN];
const models = {
  '../models/User': { findById: id => ({ select: async () => (id === 'нет' ? null : { _id: id, role: id, name: id }) }), find: () => q([]) },
  '../models/StockFeed': {
    StockFeed: { findOne: () => q({ base: 'matkasym', mode: 'preview', keyHash: 'ОТПЕЧАТОК', keyAt: new Date(), priceMode: 'ask', baseline: { stocked: 1 } }) },
    StockFeedRun: { find: () => q(JSON.parse(JSON.stringify(runs)).map(r => ({ ...r, createdAt: new Date(r.createdAt) }))), countDocuments: async f => (f['prices.status'] ? 3 : 1) },
  },
  '../models/StockBackup': { find: () => q([]), exists: async () => false },
  "../models/StockDirectory": {}, "../models/StockRaw": {},   '../models/Product': {}, '../models/StockLog': {}, '../models/PriceLog': {}, '../models/OldPrice': {}, '../models/StockReview': {},
  './media': {}, './telegram': {}, './shopNotify': {},
};
const load = Module._load;
Module._load = (id, parent, main) => (id in models ? models[id] : load(id, parent, main));
const feed = require('../lib/stockFeed'), prices = require('../lib/feedPrices'), review = require('../lib/stockReview');
Object.assign(feed, { setMode: spy('mode'), newKey: spy('key', 'НОВЫЙ-КЛЮЧ'), pendingRun: spy('file', { file: Buffer.from('лист') }) });
Object.assign(prices, { setPriceMode: spy('price-mode'), priceList: spy('prices', { list: [] }), applyPrices: spy('apply-prices', {}), undoPrices: spy('undo-prices', {}) });
Object.assign(review, { overview: spy('review', []), hide: spy('hide'), unhide: spy('unhide'), suspectDone: spy('not-same') });
const routes = require('../routes/stockFeed');
Module._load = load;

let url, server;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/feed', routes.admin);
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  url = `http://127.0.0.1:${server.address().port}/feed`;
});
test.after(() => server.close());
const ask = async (role, method, p, body) => {
  const r = await fetch(url + p, { method, headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, text: await r.text() };
};

const SHARED = [
  ['GET', '/'], ['GET', '/waiting'], ['GET', '/review'], ['GET', '/runs/r1/file'],
  ['POST', '/review/makein/hide', { name: 'x' }], ['POST', '/review/makein/unhide', { name: 'x' }], ['POST', '/review/makein/not-same', { id: 'a' }],
];
const OWNER = [
  ['POST', '/matkasym/mode', { mode: 'auto' }], ['POST', '/matkasym/key'], ['POST', '/matkasym/price-mode', { mode: 'auto' }],
  ['GET', '/runs/r1/prices'], ['POST', '/runs/r1/prices', { accept: [] }], ['POST', '/runs/r1/prices/undo'],
];
const { ADMIN_ROLES, STOCK_FEED_ROLES } = require('../middleware/auth');

test('владельцу открыто всё', async () => {
  for (const c of [...SHARED, ...OWNER]) assert.equal((await ask('owner', ...c)).status, 200, c.join(' '));
});

test('дизайнеру — посылки и разбор; ключ, режимы и цены закрыты и до правил не доходят', async () => {
  for (const c of SHARED) assert.equal((await ask('designer', ...c)).status, 200, c.join(' '));
  calls.length = 0;
  for (const c of OWNER) assert.equal((await ask('designer', ...c)).status, 403, c.join(' '));
  assert.deepEqual(calls, []);
});

test('остальным ролям, бывшим сотрудникам и без входа закрыто всё', async () => {
  const others = [...ADMIN_ROLES.filter(r => !STOCK_FEED_ROLES.includes(r)), 'user', 'agent', 'banned'];
  assert.ok(others.includes('editor') && others.length >= 9);
  calls.length = 0;
  for (const c of [...SHARED, ...OWNER]) {
    for (const role of others) assert.equal((await ask(role, ...c)).status, 403, `${role} ${c.join(' ')}`);
    assert.equal((await ask(null, ...c)).status, 401, `без входа ${c.join(' ')}`);
    assert.equal((await ask('нет', ...c)).status, 401, `удалённый ${c.join(' ')}`);
  }
  assert.deepEqual(calls, []);
});

test('в ответе дизайнеру нет ни цен, ни сведений о ключе; владельцу отпечаток ключа тоже не уходит', async () => {
  const d = await ask('designer', 'GET', '/');
  assert.ok(!/prices|price|hasKey|keyAt|keyOf|ключ|цен|canAuto|backupId|ОТПЕЧАТОК|987654/i.test(d.text), d.text);
  assert.match(d.text, /"changed":2/);
  const o = await ask('owner', 'GET', '/');
  assert.match(o.text, /"hasKey":true/);
  assert.ok(!/ОТПЕЧАТОК/.test(o.text));
  assert.deepEqual([JSON.parse((await ask('designer', 'GET', '/waiting')).text).count, JSON.parse((await ask('owner', 'GET', '/waiting')).text).count], [1, 4], 'цены дизайнеру не считаем');
});

test('состояние посылки: ждёт только последняя и свежая', async () => {
  const day = 25 * 3600e3;
  runs = [
    { ...RUN, _id: '1', status: 'preview', hasFile: true }, { ...RUN, _id: '2', status: 'preview' }, { ...RUN, _id: '3', status: 'blocked' },
    { ...RUN, _id: '4', status: 'preview', hasFile: true, createdAt: new Date(Date.now() - day) }, { ...RUN, _id: '5' }, { ...RUN, _id: '6', status: 'try' },
    { ...RUN, _id: '7', status: 'blocked', hasFile: true },
  ];
  const [m] = JSON.parse((await ask('designer', 'GET', '/')).text);
  assert.deepEqual(m.runs.map(r => r.state), ['preview', 'replaced', 'replaced', 'expired', 'applied', 'try', 'blocked']);
  models['../models/StockBackup'].find = () => q([{ _id: 'b1' }]);
  assert.equal(JSON.parse((await ask('owner', 'GET', '/')).text)[0].runs[4].state, 'undone');
});

test('посылку через загрузку Excel редактор не применит', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../routes/admin.js'), 'utf8');
  const route = src.slice(src.indexOf("router.post('/upload-stock'"), src.indexOf("router.get('/stock-backups'"));
  assert.ok(route.indexOf('STOCK_FEED_ROLES.includes(req.user.role)') > 0);
  assert.ok(route.indexOf('STOCK_FEED_ROLES.includes(req.user.role)') < route.indexOf('pendingRun'), 'проверка до чтения посылки');
});

test('списки ролей на сервере и в админке совпадают', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/constants/roles.js'), 'utf8');
  assert.deepEqual(eval(src.match(/STOCK_FEED_ROLES = (\[.*?\])/)[1]), STOCK_FEED_ROLES);
});
