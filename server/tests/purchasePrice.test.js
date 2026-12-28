// Закупочная цена: не уходит ни одной роли, не принимается на запись и не стирается сохранением карточки.
// Первые проверки идут без пакетов, маршруты — с настоящими express и моделью товара (нужен npm ci), базы нет.
// Запуск: node --test server/tests/purchasePrice.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
const { hideCost, keepCost, isCostSpec } = require('../lib/purchasePrice');
const { BASES } = require('../lib/stockBases');

const ID = 'a'.repeat(24);
const price = n => ({ retail: n, wholesale: n + 1, dealer: n + 2, cost: 99900 + n, export: n + 3 });
// Закупочная в данных — только числа 999xx, по ответу сразу видно утечку
const CARD = {
  _id: ID, name: 'Шкаф', fullName: 'Шкаф', sku: 'MKS-1', brand: 'matkasym-shaar', set: 'uzak', category: 'Шкафы',
  price: 85, priceWholesale: 55, priceDealer: 50, priceCost: 99999, costCurrency: 'CNY', stock: 3, inStock: true,
  pricesByBase: { makein: price(11), matkasym: price(21), tubes: price(31), qtop: price(41) },
  specs: [{ key: 'Материал', value: 'Сталь' }, { key: 'Цена EXW', value: '99950 ¥' }, { key: 'Вес', value: '5 кг' }],
};
const LEAK = /999\d\d|priceCost|costCurrency|"cost"|EXW|Себестоимость/;
const out = v => JSON.stringify(v, hideCost);
const copy = v => JSON.parse(JSON.stringify(v));

test('ответ чистится на любой глубине, остальные цены и характеристики на месте', () => {
  const text = out({ products: [CARD], deep: { a: { b: { c: [{ d: CARD }] } } } });
  assert.doesNotMatch(text, LEAK);
  const p = JSON.parse(text).products[0];
  assert.deepEqual([p.price, p.priceWholesale, p.priceDealer], [85, 55, 50]);
  assert.deepEqual(p.pricesByBase.matkasym, { retail: 21, wholesale: 22, dealer: 23, export: 24 });
  assert.deepEqual(p.specs.map(s => s.key), ['Материал', 'Вес']);
  assert.equal(CARD.pricesByBase.makein.cost, 99911, 'сам объект не тронут: его ещё могут сохранять');
});

test('история и новости: строки закупочной цены убраны, остальное цело', () => {
  const log = { changes: [{ field: 'Себестоимость', from: 1, to: 99901 }, { field: 'Розничная цена', from: 1, to: 2 },
    { field: 'Характеристики', from: CARD.specs, to: [] }], message: 'Розничная цена: 1 → 2 сом\nСебестоимость: 1 → 99901 сом' };
  assert.doesNotMatch(out(log), LEAK);
  assert.deepEqual([JSON.parse(out(log)).changes.length, JSON.parse(out(log)).message], [2, 'Розничная цена: 1 → 2 сом']);
});

test('чужое не задето: отчёты по рекламе, цены услуг, обычные характеристики', () => {
  const ads = { total: { spent: 7.6, people: 7, cost: 1.09 }, ads: [{ cost: null }] };
  assert.deepEqual(JSON.parse(out(ads)), ads);
  for (const s of [{ key: 'Цена за рез', value: '15 сом' }, { key: 'Количество', value: '3' }, { key: 'Страна производства', value: 'Китай' }, { key: '' }, {}, null, 'фото.jpg']) assert.equal(isCostSpec(s), false, JSON.stringify(s));
  for (const s of [{ key: 'цена exw', value: '395' }, { key: 'Закупочная цена' }, { key: 'Себестоимость' }, { key: 'Цена поставщика', value: '5' }, { key: 'Цена', value: '395 ¥' }]) assert.equal(isCostSpec(s), true, JSON.stringify(s));
});

test('на запись закупочная не принимается, записанная строка характеристик остаётся на своём месте', () => {
  const body = keepCost({ price: 90, priceCost: 0, costCurrency: 'KGS', pricesByBase: { makein: { retail: 1 } }, 'pricesByBase.makein.cost': 0,
    specs: [{ key: 'Материал', value: 'Сталь' }, { key: 'Вес', value: '6 кг' }, { key: 'Цена EXW', value: '1 ¥' }] }, CARD);
  assert.deepEqual(Object.keys(body).sort(), ['price', 'specs']);
  assert.deepEqual(body.specs.map(s => s.value), ['Сталь', '99950 ¥', '6 кг']);
  assert.deepEqual(keepCost({ specs: [] }, CARD).specs.map(s => s.key), ['Цена EXW']);
  assert.deepEqual(keepCost({ price: 1 }, CARD), { price: 1 }, 'характеристик не присылали — не трогаем');
  assert.deepEqual(keepCost({ priceCost: 5, specs: [{ key: 'Цена EXW', value: '5' }] }), { specs: [] }, 'новая карточка');
});

test('прайс закупочных цен не принимает ни одна база; ответы чистит всё приложение; в админке слов о ней нет', () => {
  Object.values(BASES).forEach(b => assert.ok(!b.priceTypes.includes('cost'), b.label));
  assert.match(fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8'), /app\.set\('json replacer', require\('\.\/lib\/purchasePrice'\)\.hideCost\)/);
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(f => (f.isDirectory() ? walk(path.join(d, f.name)) : [path.join(d, f.name)]));
  for (const f of walk(path.join(__dirname, '../../client/src')).filter(f => /\.(jsx?|mjs)$/.test(f))) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /priceCost|costCurrency|label: '[^']*(Закупочн|Себестоим)|>\s*(Закупочн|Себестоим)/, f);
  }
});

// ── Настоящие маршруты ──
let have = true;
try { require.resolve('express'); require.resolve('mongoose'); } catch { have = false; }
test('маршруты админки и бота', { skip: have ? false : 'нет пакетов: npm ci' }, async t => {
  process.env.JWT_SECRET = 'test'; process.env.CATALOG_API_KEY = 'k';
  const express = require('express'), jwt = require('jsonwebtoken'), Product = require('../models/Product');
  const doc = () => Product.hydrate(copy(CARD));
  const chain = value => { const o = { then: (a, b) => Promise.resolve(value(o)).then(a, b) }; for (const k of ['populate', 'select', 'slice', 'sort', 'skip', 'limit', 'lean']) o[k] = () => { if (k === 'lean') o.isLean = true; return o; }; return o; };
  let written = null, created = null, logged = [], asked = null, askedLog = null;
  Product.findById = () => chain(o => (o.isLean ? copy(CARD) : doc()));
  Product.findOne  = () => chain(o => (o.isLean ? copy(CARD) : doc()));
  Product.find     = () => chain(o => [o.isLean ? copy(CARD) : doc()]);
  Product.countDocuments = async () => 1;
  Product.findByIdAndUpdate = async (_id, body) => { written = body; return doc(); };
  Product.create = async body => { created = body; return Product.hydrate({ ...copy(CARD), ...body, _id: ID }); };
  Product.collection.updateOne = async () => {};
  const dummy = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : k === Symbol.iterator ? undefined : dummy), apply: () => dummy, construct: () => dummy });
  const fakes = {
    '../models/User': { findById: id => ({ select: async () => ({ _id: id, name: id, role: id }) }) },
    '../models/StockLog': { create: async () => {} }, '../models/ProductLog': { create: async () => {} },
    '../models/ChangeLog': { create: async d => { logged.push(d); }, countDocuments: async () => 1,
      find: f => { asked = f; return chain(() => [{ changes: [{ field: 'Себестоимость', to: 99901 }, { field: 'Цвет', to: 'белый' }] }]); } },
    '../models/PriceLog': { insertMany: async () => {}, countDocuments: async () => 0, find: f => { askedLog = f; return chain(() => []); } },
  };
  const REAL = new Set(['express', 'mongoose', 'jsonwebtoken', 'path', 'fs', 'crypto', '../models/Product', '../middleware/auth', '../lib/baseFields', '../lib/purchasePrice',
    '../lib/stockBases', '../lib/setView', '../lib/productBrief', '../lib/urnVolume']);
  const load = Module._load;
  Module._load = function (id, parent, main) {
    if (parent?.filename?.includes(`${path.sep}routes${path.sep}`)) { if (id in fakes) return fakes[id]; if (!REAL.has(id)) return dummy; }
    if (id === '../models/User') return fakes[id];
    return load.call(this, id, parent, main);
  };
  const admin = require('../routes/admin'), catalog = require('../routes/catalog');
  const { ADMIN_ROLES } = require('../middleware/auth');
  Module._load = load;
  const app = express(); app.set('json replacer', hideCost); app.use(express.json()); app.use('/a', admin); app.use('/c', catalog);
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  t.after(() => server.close());
  const ask = async (who, method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { method, headers: { 'Content-Type': 'application/json', 'x-api-key': 'k', Authorization: `Bearer ${jwt.sign({ id: who }, 'test')}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text) };
  };

  await t.test('карточка, списки, данные для PDF: закупочной нет ни у одной из ролей', async () => {
    assert.equal(ADMIN_ROLES.length, 8);
    for (const role of ADMIN_ROLES) {
      for (const p of [`/a/products/${ID}`, '/a/products', '/a/products?brief=1', '/a/products?brief=1&setView=1&set=uzak', '/a/products?country=KZ']) {
        const r = await ask(role, 'GET', p);
        assert.equal(r.status, 200, `${role} ${p}`);
        assert.doesNotMatch(r.text, LEAK, `${role} ${p}`);
        assert.equal((r.json.products?.[0] || r.json).price, 85);
      }
      const pdf = await ask(role, 'POST', '/a/products/pdf-details', { ids: [ID] });
      assert.equal(pdf.status, 200); assert.doesNotMatch(pdf.text, LEAK, role);
    }
  });
  await t.test('форму открыли и сохранили: записанная закупочная не стёрта и в ответе не видна', async () => {
    for (const role of ['owner', 'designer', 'editor']) {
      const form = (await ask(role, 'GET', `/a/products/${ID}`)).json;
      const r = await ask(role, 'PATCH', `/a/products/${ID}`, { ...form, description: 'новое', priceCost: 0 });
      assert.equal(r.status, 200, r.text);
      assert.doesNotMatch(r.text, LEAK, role);
      assert.deepEqual(Object.keys(written).filter(k => /priceCost|costCurrency|pricesByBase/.test(k)), [], role);
      assert.deepEqual(written.specs.map(s => s.key), ['Материал', 'Цена EXW', 'Вес'], role);
      assert.deepEqual([written.description, written.price], ['новое', 85]);
    }
    const s = await ask('owner', 'POST', '/a/products', { name: 'Новый', price: 5, priceCost: 7 });
    assert.deepEqual([s.status, created.priceCost, created.price], [201, undefined, 5]);
    assert.doesNotMatch(s.text, LEAK);
  });
  await t.test('история: ни в изменениях, ни в журнале цен, даже владельцу и по прямому запросу', async () => {
    const r = await ask('owner', 'GET', '/a/changelog');
    assert.doesNotMatch(r.text, LEAK); assert.match(r.text, /Цвет/);
    assert.deepEqual(asked.changes, { $elemMatch: { field: { $ne: 'Себестоимость' } } });
    await ask('owner', 'GET', '/a/price-log'); assert.deepEqual(askedLog.priceType, { $ne: 'cost' });
    await ask('owner', 'GET', '/a/price-log?priceType=cost'); assert.equal(askedLog.priceType, '__none__');
    await ask('owner', 'GET', '/a/price-log?priceType=dealer'); assert.equal(askedLog.priceType, 'dealer');
  });
  await t.test('бот с каталогом по ключу', async () => {
    const r = await ask('', 'GET', `/c/${ID}`);
    assert.equal(r.status, 200); assert.doesNotMatch(r.text, LEAK); assert.match(r.text, /Материал/);
  });
});
