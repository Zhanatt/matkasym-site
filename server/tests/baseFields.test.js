// Остатки, цены, коды и буфер по базам 1С: кому админка их отдаёт. Настоящие маршруты и модель товара, базы нет.
// Запуск: node --test server/tests/baseFields.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
process.env.JWT_SECRET = 'test';
const express  = require('express');
const jwt      = require('jsonwebtoken');
const mongoose = require('mongoose');
const Product  = require('../models/Product');
const { hideCost } = require('../lib/purchasePrice');

const ID = 'a'.repeat(24);
const by = (makein, matkasym, tubes, qtop) => ({ makein, matkasym, tubes, qtop });
const price = n => ({ retail: n, wholesale: n, dealer: n, cost: n, export: n });
// Числа и коды нигде не повторяются: по ответу видно, что именно утекло
const CARD = {
  _id: ID, name: 'Плечики', fullName: 'Плечики', sku: 'MKS-1', brand: 'matkasym-home', set: 'taza', category: 'Плечики',
  price: 85, priceWholesale: 55, priceDealer: 50, priceCost: 31, stock: 288, inStock: true, bufferStock: 100,
  stockByBase: by(70001, 70002, 70003, 60001), pricesByBase: by(price(71001), price(71002), price(71003), price(61001)),
  codeByBase: by('КОД1', 'КОД2', 'КОД3', 'КОД4'), nameByBase: by('ИМЯ1', 'ИМЯ2', 'ИМЯ3', 'ИМЯ4'), nameAckByBase: by('ИМЯ5', 'ИМЯ6', 'ИМЯ7', 'ИМЯ8'),
  skuByBase: by('АРТ1', 'АРТ2', 'АРТ3', 'АРТ4'), inBase: by(true, true, true, true), bufferByBase: by(72001, 72002, 72003, 72004),
};
const SECRET = /7[01]00[1-3]|КОД|ИМЯ|АРТ/;   // остатки и цены баз Кыргызстана, коды, имена и артикулы 1С
const BUFFER = /7200[1-4]/;

const doc = () => Product.hydrate(JSON.parse(JSON.stringify(CARD)));
const chain = value => { const o = { then: (a, b) => Promise.resolve(value()).then(a, b) }; for (const k of ['populate', 'select', 'slice', 'sort', 'skip', 'limit', 'lean']) o[k] = (...a) => { if (k === 'lean') o.isLean = true; return o; }; return o; };
let written = null, saved = null;
Product.findById = () => chain(doc);
Product.find = () => { const o = chain(() => (o.isLean ? [JSON.parse(JSON.stringify(CARD))] : [doc()])); return o; };
Product.countDocuments = async () => 1;
Product.findByIdAndUpdate = async (_id, body) => { written = body; return doc(); };
Product.prototype.save = async function () { saved = this.toObject(); return this; };

// Всё, что этим маршрутам не нужно (Telegram, PDF, картинки, журналы), — пустышки
const dummy = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : k === Symbol.iterator ? undefined : dummy), apply: () => dummy, construct: () => dummy });
const users = { bufferer: { role: 'viewer', canSetBufferStock: true } };
const fakes = {
  '../models/User': { findById: id => ({ select: async () => ({ _id: id, name: id, role: id, ...users[id] }) }) },
  '../models/StockLog': { create: async () => {} }, '../models/ChangeLog': { create: async () => {} }, '../models/PriceLog': { insertMany: async () => {} },
};
const REAL = new Set(['express', 'mongoose', 'jsonwebtoken', 'path', 'fs', 'crypto', '../models/Product', '../middleware/auth', '../lib/baseFields', '../lib/purchasePrice',
  '../lib/stockBases', '../lib/setView', '../lib/productBrief', '../lib/urnVolume']);
const load = Module._load;
Module._load = function (id, parent, main) {
  if (id in fakes) return fakes[id];
  if (parent?.filename?.endsWith(path.join('routes', 'admin.js')) && !REAL.has(id)) return dummy;
  return load.call(this, id, parent, main);
};
const router = require('../routes/admin');
const { ADMIN_ROLES, BASE_BLOCK_ROLES } = require('../middleware/auth');
Module._load = load;

let url, server;
test.before(async () => {
  const app = express(); app.set('json replacer', hideCost); app.use(express.json()); app.use('/a', router);
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  url = `http://127.0.0.1:${server.address().port}/a`;
});
test.after(() => server.close());
const ask = async (who, method, p, body) => {
  const r = await fetch(url + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt.sign({ id: who }, 'test')}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, text, json: text.startsWith('<') ? null : JSON.parse(text) };
};
const others = ADMIN_ROLES.filter(r => !BASE_BLOCK_ROLES.includes(r));
const READS = [`/products/${ID}`, '/products', '/products?brief=1', '/products?brief=1&setView=1&set=taza', '/products?country=KZ'];

test('владелец и дизайнер получают карточку с блоками баз, но без закупочной цены', async () => {
  for (const role of BASE_BLOCK_ROLES) {
    const { status, json: p } = await ask(role, 'GET', `/products/${ID}`);
    assert.equal(status, 200);
    assert.deepEqual([p.stockByBase, p.codeByBase, p.nameByBase, p.skuByBase, p.inBase, p.bufferByBase].map(x => x.makein), [70001, 'КОД1', 'ИМЯ1', 'АРТ1', true, 72001], role);
    assert.equal(p.pricesByBase.matkasym.dealer, 71002, role);
    assert.equal(p.pricesByBase.matkasym.cost, undefined, role);
  }
});

test('остальным ролям поля баз не приходят ни в карточке, ни в списках; три цены и общий остаток на месте', async () => {
  assert.deepEqual([...others].sort(), ['editor', 'konstruktor', 'navigator', 'purchaser', 'viewer', 'warehouse']);
  for (const role of others) for (const p of READS) {
    const r = await ask(role, 'GET', p);
    assert.equal(r.status, 200, `${role} ${p}`);
    assert.doesNotMatch(r.text, SECRET, `${role} ${p}`);
    assert.doesNotMatch(r.text, BUFFER, `${role} ${p}`);
    const card = r.json.products ? r.json.products[0] : r.json;
    assert.deepEqual([card.price, card.priceWholesale, card.priceDealer, card.stock], [85, 55, 50, 288], `${role} ${p}`);
    assert.equal(card.stockByBase.qtop, 60001, 'остаток Казахстана нужен казахстанскому каталогу');
  }
});

test('приёмка и «Добавить» у склада работают, в ответе полей баз нет, в базе они целы', async () => {
  for (const role of ['warehouse', 'editor']) {
    saved = null;
    const r = await ask(role, 'POST', `/products/${ID}/add-stock`, { qty: 2 });
    assert.deepEqual([r.status, r.json.product.stock], [200, 290], role);
    assert.doesNotMatch(r.text, SECRET, role);
    assert.deepEqual([saved.stockByBase.makein, saved.codeByBase.matkasym, saved.pricesByBase.makein.retail], [70001, 'КОД2', 71001], role);
  }
});

test('сохранение формы редактором не затирает остатки, цены и буфер баз', async () => {
  const form = (await ask('editor', 'GET', `/products/${ID}`)).json;
  const r = await ask('editor', 'PATCH', `/products/${ID}`, { ...form, description: 'новое', 'stockByBase.makein': 0 });
  assert.equal(r.status, 200, r.text);
  assert.doesNotMatch(r.text, SECRET);
  assert.equal(written.description, 'новое');
  assert.deepEqual(Object.keys(written).filter(k => /ByBase|inBase/.test(k)), []);
});

test('право менять буфер: приходит только буфер, и он сохраняется', async () => {
  const r = await ask('bufferer', 'GET', `/products/${ID}`);
  assert.doesNotMatch(r.text, SECRET);
  assert.deepEqual([r.json.bufferByBase.makein, r.json.inBase.matkasym, r.json.codeByBase], [72001, true, undefined]);
  const s = await ask('bufferer', 'PATCH', `/products/${ID}/buffer-stock`, { base: 'makein', bufferStock: 5 });
  assert.deepEqual([s.status, s.json.bufferByBase.makein], [200, 5]);
  assert.doesNotMatch(s.text, SECRET);
  assert.equal((await ask('viewer', 'PATCH', `/products/${ID}/buffer-stock`, { base: 'makein', bufferStock: 5 })).status, 403);
});

test('новое поле по базам в модели не забыли закрыть, списки ролей на сервере и в админке совпадают', () => {
  const { BASE_FIELDS } = require('../lib/baseFields');
  const inModel = [...new Set(Object.keys(Product.schema.paths).filter(p => /\.(makein|matkasym)(\.|$)/.test(p)).map(p => p.split('.')[0]))];
  assert.deepEqual(inModel.sort(), [...BASE_FIELDS].sort());
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/constants/roles.js'), 'utf8');
  assert.deepEqual(eval(src.match(/BASE_BLOCK_ROLES = (\[.*?\])/)[1]), BASE_BLOCK_ROLES);
});
