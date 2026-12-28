// Старые цены: стояли на карточке, а в 1С их нет. Кто видит, когда появляются и уходят. Нужны пакеты (npm ci).
// Запуск: node --test server/tests/oldPrices.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
const xlsx   = require('xlsx');
const { makeStand, card } = require('./stockHarness');
const { runScript } = require('./fake1c');

const GP = '11. Склад ГП', RAW = '8. Склад сырья';
const T = { retail: 'Розничная KGS', wholesale: 'Оптовая KGS', dealer: 'Дилерская KGS' };
const TYPES = { [T.retail]: 'KGS', [T.wholesale]: 'KGS', [T.dealer]: 'KGS' };
const item = (code, name, r, o, d) => ({ code, name, path: ['Урны'], qty: { [GP]: 3 }, price: { ...(r ? { [T.retail]: r } : {}), ...(o ? { [T.wholesale]: o } : {}), ...(d ? { [T.dealer]: d } : {}) } });
const world = (items, prices = {}) => ({ items: [...items, item('R1', 'Прочее 1', 7, 6, 5), item('R2', 'Прочее 2', 7, 6, 5), { code: 'R', name: 'Сырьё', path: [], qty: { [RAW]: 1 }, price: {} }], prices: { types: TYPES, ...prices } });

const c = (id, brand, code, price, by = {}, extra = {}) => card(id, 'Товар ' + id, { brand, set: 's', productStatus: 'for_sale', price: 0, priceWholesale: 0, priceDealer: 0, ...price,
  codeByBase: { matkasym: code }, inBase: { matkasym: true, makein: true }, stockByBase: { matkasym: 3 }, pricesByBase: { matkasym: { retail: 0, wholesale: 0, dealer: 0, ...by.matkasym }, makein: { retail: 0, wholesale: 0, dealer: 0, ...by.makein } }, ...extra });

async function stand(db) {
  const s = makeStand(db, undefined, { withFeed: true });
  const key = await s.feed.newKey('matkasym');
  const f = s.f = s.state.feeds[0];
  f.priceBaseline = { retail: 2, wholesale: 2, dealer: 2 };
  s.exchange = async (w, how = 'send') => {
    let sent;
    runScript({ mode: how, world: w, settings: { 'Ключ сайта': key }, site: q => { sent = q; return { status: 200, headers: { 'X-Feed-Status': 'applied' } }; } });
    return s.quiet(() => s.feed.receive(f, Buffer.from(sent.body), { dryRun: /dryRun/.test(sent.url) }));
  };
  s.last = () => s.state.runs.at(-1);
  s.apply = keys => s.quiet(() => s.prices.applyPrices(s.last()._id, keys, { _id: 'u', name: 'Владелец' }));
  s.undo = id => s.quiet(() => s.prices.undoPrices(id, { name: 'Владелец' }));
  s.read = fn => s.quiet(() => s.old[fn]());
  return s;
}
const log = (id, type, toPrice, source, name, createdAt, base = 'makein') => ({ productId: id, priceType: type, toPrice, source, base, createdAt, changedBy: { name } });

const db = () => [
  c('urna', 'matkasym-shaar', '1', { price: 8000, priceDealer: 6500 }, { matkasym: { dealer: 6500 } }),       // розничная руками, дилерская из 1С
  c('home', 'matkasym-home', '2', { price: 900, priceDealer: 700 }, { makein: { retail: 900, dealer: 700 } }), // дилерская досталась от Make-in
];
const empty = () => world([item('1', 'Товар urna'), item('2', 'Товар home')]);

test('цена, которой нет в 1С: с карточки уходит, в старых остаётся с типом, базой, датой и тем, кто ставил', async () => {
  const s = await stand(db());
  s.state.priceLogs.push(log('urna', 'retail', 8000, 'manual', 'Айбек', '2026-12-22T09:55:00Z'), log('urna', 'retail', 8000, 'manual', 'Раньше', '2026-06-08T09:55:00Z'));
  await s.exchange(empty());
  assert.equal(s.state.old.length, 0, 'пока список только показан, ничего не переносим');
  await s.apply(['urna:retail', 'urna:dealer', 'home:dealer']);
  assert.deepEqual([s.card('urna').price, s.card('urna').priceDealer, s.card('home').priceDealer, s.card('home').price], [0, 0, 0, 900]);
  const list = await s.read('list');
  assert.deepEqual(list.map(r => [r.id, r.type, r.price, r.base, r.code, r.from, r.manual, r.by]), [
    ['home', 'dealer', 700, 'matkasym', '2', 'Make-in', false, ''],
    ['urna', 'retail', 8000, 'matkasym', '1', '', true, 'Айбек'],
    ['urna', 'dealer', 6500, 'matkasym', '1', 'Matkasym', false, ''],
  ]);
  assert.ok(list.every(r => r.movedAt));
  assert.deepEqual(await s.read('brief'), { home: { dealer: 700 }, urna: { retail: 8000, dealer: 6500 } });
  // В самих карточках старых цен нет: их отдают всем ролям, магазину и PDF
  assert.ok(!/8000|6500/.test(JSON.stringify(s.state.db)));
});

test('цену внесли в 1С: встаёт сама в режиме «только показывать», старая уходит; остальное ждёт человека', async () => {
  const s = await stand([...db(), c('new', 'matkasym-shaar', '3', {})]);
  await s.exchange(empty()); await s.apply(['urna:retail', 'urna:dealer', 'home:dealer']);
  const r = await s.exchange(world([item('1', 'Товар urna', 8200), item('2', 'Товар home'), item('3', 'Товар new', 500)]));
  assert.equal(r.run.prices.filled, 1);
  assert.deepEqual([s.card('urna').price, s.card('new').price], [8200, 0]);
  assert.deepEqual(Object.keys((await s.read('brief')).urna), ['dealer']);
  assert.deepEqual(s.last().priceList.list.map(x => [x.id, x.type, x.kind]), [['new', 'retail', 'new']]);
  assert.match(r.text, /внесены в 1С вместо старых, уже на сайте: 1/);
  assert.ok(!/8200|8000/.test(r.text));
  assert.equal(s.f.priceMode ?? 'ask', 'ask');
});

test('сами не ставим: проба, похоже на опечатку, остановленные остатки, нет валюты, режим «Не брать»', async () => {
  const gone = async () => { const s = await stand(db()); await s.exchange(empty()); await s.apply(['urna:retail']); return s; };
  const back = n => world([item('1', 'Товар urna', n, 0, 6500), item('2', 'Товар home')]);
  const same = async (s, why) => { assert.equal(s.card('urna').price, 0, why); assert.equal(s.state.old.length, 1, why); };

  let s = await gone();
  await s.exchange(back(8000), 'try'); await same(s, 'проба');
  await s.exchange(back(80000)); await same(s, 'лишний ноль');
  assert.deepEqual((await s.quiet(() => s.prices.priceList(s.last()._id))).list.filter(x => x.type === 'retail').map(x => [x.kind, x.old, x.to]), [['jump', 8000, 80000]]);
  await s.apply(['urna:retail']);
  assert.equal(s.card('urna').price, 80000, 'человек подтвердил'); assert.equal(s.state.old.length, 0);

  s = await gone();
  await s.exchange({ ...back(8000), prices: { types: TYPES, currencyIn: '' } }); await same(s, 'нет валюты');
  s.f.mode = 'auto'; s.f.baseline = { stocked: 500, warehouses: [GP, RAW] };
  assert.equal((await s.exchange(back(8000))).status, 'blocked'); await same(s, 'остатки остановлены');
  s = await gone(); s.f.priceMode = 'off';
  await s.exchange(back(8000)); await same(s, 'не брать');
});

test('цена чужой базы старую не убирает: у HOME дилерская только из Matkasym', async () => {
  const s = await stand(db());
  await s.exchange(empty()); await s.apply(['home:dealer']);
  await s.exchange(world([item('1', 'Товар urna'), item('2', 'Товар home', 950)]));          // розничная Matkasym на карточку HOME не идёт
  assert.deepEqual([s.card('home').priceDealer, s.card('home').price], [0, 900]);
  assert.deepEqual((await s.read('brief')).home, { dealer: 700 });
});

test('«Вернуть цены» возвращает прежние на карточку, даже если часть уже пришла из 1С; старые уходят', async () => {
  const s = await stand(db()), was = JSON.parse(JSON.stringify(s.state.db));
  await s.exchange(empty()); await s.apply(['urna:retail', 'urna:dealer', 'home:dealer']);
  const id = s.last()._id;
  await s.exchange(world([item('1', 'Товар urna', 8100), item('2', 'Товар home')]));
  assert.deepEqual(await s.undo(id), { restored: 2, skipped: 1 });
  assert.equal(s.card('urna').price, 8100, 'цена из 1С остаётся');
  assert.equal(s.card('urna').priceDealer, 6500);
  assert.deepEqual(s.card('home').pricesByBase, was[1].pricesByBase); assert.equal(s.card('home').priceDealer, 700);
  assert.deepEqual(await s.read('brief'), {}); assert.equal(s.state.old.length, 0);
});

test('откат записи, которая заменила старую цену ценой 1С, возвращает и старую', async () => {
  const s = await stand(db());
  await s.exchange(empty()); await s.apply(['urna:retail']);
  await s.exchange(world([item('1', 'Товар urna', 80000), item('2', 'Товар home')])); await s.apply(['urna:retail']);
  await s.undo(s.last()._id);
  assert.equal(s.card('urna').price, 0);
  assert.deepEqual((await s.read('brief')).urna, { retail: 8000 });
});

test('старая не сохранилась — цену с карточки не стираем', async () => {
  const s = await stand(db());
  await s.exchange(empty());
  s.state.failOld = true;
  await assert.rejects(s.apply(['urna:retail']), /база не ответила/);
  assert.equal(s.card('urna').price, 8000);
});

test('цены, убранные до этого раздела, переносятся один раз; карточки не меняются', async () => {
  const s = await stand(db());
  s.state.priceLogs.push(log('home', 'dealer', 700, 'excel', 'Асема', '2026-10-01T00:00:00Z'));
  await s.exchange(empty()); await s.apply(['urna:retail', 'urna:dealer', 'home:dealer']);
  s.state.old.length = 0;                                 // так было утром 28.12: раздела ещё нет
  s.card('urna').price = 7900;                            // а эту с тех пор поставили снова
  const cards = JSON.stringify(s.state.db);
  assert.equal(await s.quiet(() => s.old.backfill()), 2);
  assert.equal(await s.quiet(() => s.old.backfill()), 0);
  assert.equal(JSON.stringify(s.state.db), cards);
  assert.deepEqual((await s.read('list')).map(r => [r.id, r.type, r.price, r.from, r.by]), [['home', 'dealer', 700, 'Make-in', 'Асема'], ['urna', 'dealer', 6500, 'Matkasym', '']]);
});

test('поставили цену руками — старую не показываем; комплект в список для 1С не идёт; у двойника старую берёт оставшаяся', async () => {
  const s = await stand([...db(), c('kit', 'matkasym-shaar', '', {}, {}, { isKit: true, kitParts: [{ product: 'urna', qty: 1 }] }), c('twin', 'matkasym-shaar', '', {}, {}, { mergedInto: 'urna' })]);
  s.state.old.push({ product: 'kit', type: 'retail', base: 'matkasym', price: 10 }, { product: 'twin', type: 'wholesale', base: 'matkasym', price: 20 }, { product: 'home', type: 'retail', base: 'makein', price: 30 }, { product: 'нет', type: 'retail', base: 'makein', price: 40 });
  assert.deepEqual((await s.read('list')).map(r => [r.id, r.type, r.price]), [['urna', 'wholesale', 20]]);
  assert.deepEqual(await s.read('brief'), { urna: { wholesale: 20 } }, 'у детали цена есть, значит она есть и у комплекта');
  s.card('urna').price = 0;
  assert.deepEqual((await s.read('brief')).kit, { retail: 10 });
});

test('окно «было и станет»: отмечены товары, которые пропадут из Telegram-магазина', async () => {
  const s = await stand([c('a', 'matkasym-shaar', '1', { price: 100 }), c('b', 'matkasym-shaar', '2', { price: 100 }, {}, { productStatus: 'planned' }), c('d', 'matkasym-shaar', '3', { priceDealer: 90 })]);
  await s.exchange(world([item('1', 'Товар a'), item('2', 'Товар b'), item('3', 'Товар d')]));
  const { list } = await s.quiet(() => s.prices.priceList(s.last()._id));
  assert.deepEqual(list.map(x => [x.id, x.type, !!x.inShop]).sort(), [['a', 'retail', true], ['b', 'retail', false], ['d', 'dealer', false]]);
});

test('Excel для 1С: код с нулями строкой, фильтры те же, что на странице', async () => {
  const s = await stand([c('urna', 'matkasym-shaar', '0000000438', {}), c('home', 'matkasym-home', '', {})]);
  s.state.old.push({ product: 'urna', type: 'retail', base: 'matkasym', price: 8000, source: 'manual', setBy: 'Айбек', setAt: '2026-12-22T20:00:00Z' }, { product: 'home', type: 'wholesale', base: 'makein', price: 50, fromBase: 'makein' });
  const rows = async f => { const wb = xlsx.read(await s.quiet(() => s.old.file(f))); return xlsx.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }); };
  assert.deepEqual(await rows({}), [['Товар', 'Код в 1С', 'База 1С', 'Тип цены', 'Старая цена, сом', 'Откуда цена'],
    ['Товар home', 'не связан с 1С', 'Make-in', 'Оптовая', 50, 'из прайса Make-in'], ['Товар urna', '0000000438', 'Matkasym', 'Розничная', 8000, 'поставлена вручную, Айбек, 23.12.2026']]);
  assert.equal((await rows({ base: 'matkasym' })).length, 2); assert.equal((await rows({ type: 'dealer' })).length, 1); assert.equal((await rows({ q: '438 ТОВАР' }))[1][0], 'Товар urna');
});

// ── Кто видит ───────────────────────────────────────────────────────────────

test('маршруты: только владелец; дизайнеру, остальным ролям и без входа закрыто', async t => {
  process.env.JWT_SECRET = 'test';
  const express = require('express'), jwt = require('jsonwebtoken');
  let reads = 0;
  const rows = [{ price: 987654 }], lib = { list: async () => { reads++; return rows; }, brief: async () => { reads++; return { a: { retail: 987654 } }; }, file: async () => { reads++; return Buffer.from('987654'); } };
  const fakes = { '../lib/oldPrices': lib, '../models/User': { findById: id => ({ select: async () => ({ _id: id, role: id }) }) } };
  const load = Module._load;
  delete require.cache[require.resolve('../middleware/auth')];
  Module._load = (id, p, m) => (id in fakes ? fakes[id] : load(id, p, m));
  const routes = require('../routes/oldPrices'), { ADMIN_ROLES } = require('../middleware/auth');
  Module._load = load;
  const app = express(); app.use('/o', routes);
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  t.after(() => server.close());
  const ask = async (role, p) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/o${p}`, { headers: role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {} }); return [r.status, await r.text()]; };
  for (const p of ['', '/count', '/brief', '/file']) {
    for (const role of [...ADMIN_ROLES.filter(r => r !== 'owner'), 'user', 'agent', null]) {
      const [status, text] = await ask(role, p);
      assert.equal(status, role === 'user' || role ? 403 : 401, `${role} ${p}`); assert.doesNotMatch(text, /987654/);
    }
    assert.equal(reads, 0);
  }
  for (const p of ['', '/count', '/brief', '/file']) assert.equal((await ask('owner', p))[0], 200, p);
});

test('журнал цен: владелец видит всё, остальным строк со старой ценой нет', async t => {
  const express = require('express'), jwt = require('jsonwebtoken');
  let asked = null;
  const hide = { $nor: [{ toPrice: 0 }] };
  const dummy = new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' || k === Symbol.iterator ? undefined : dummy), apply: () => dummy, construct: () => dummy });
  const q = { sort: () => q, skip: () => q, limit: () => q, lean: async () => [] };
  const fakes = { '../models/PriceLog': { find: f => { asked = f; return q; }, countDocuments: async () => 0 }, '../lib/oldPrices': { hideFromLog: async () => hide } };
  const REAL = new Set(['express', 'mongoose', 'path', 'fs', 'crypto', '../middleware/auth', '../lib/stockBases']);
  const load = Module._load;
  Module._load = (id, p, m) => (p?.filename?.endsWith(path.join('routes', 'admin.js')) ? fakes[id] || (REAL.has(id) ? load(id, p, m) : dummy) : load(id, p, m));
  const admin = require('../routes/admin');
  Module._load = load;
  const app = express(); app.use('/a', admin);
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  t.after(() => server.close());
  const ask = role => fetch(`http://127.0.0.1:${server.address().port}/a/price-log`, { headers: { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } }).then(r => r.status);
  for (const role of ['designer', 'editor']) { asked = null; assert.equal(await ask(role), 200); assert.deepEqual(asked.$nor, hide.$nor, role); }
  assert.equal(await ask('owner'), 200); assert.equal(asked.$nor, undefined);

  const s = await stand(db());
  s.state.old.push({ product: 'urna', type: 'retail', price: 1 });
  const nor = (await s.read('hideFromLog')).$nor;
  assert.deepEqual(nor[0], { toPrice: 0, source: { $ne: 'manual' } });
  assert.deepEqual(nor[1], { priceType: 'retail', productId: { $in: ['urna'] } });
});

test('старых цен не знает никто лишний: ни товар, ни магазин, ни PDF, ни выгрузки', () => {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(f => (f.name === 'node_modules' || f.name === 'tests' ? [] : f.isDirectory() ? walk(path.join(d, f.name)) : [path.join(d, f.name)]));
  const root = path.join(__dirname, '../..');
  const uses = (dir, re) => walk(path.join(root, dir)).filter(f => /\.(js|jsx|mjs)$/.test(f) && re.test(fs.readFileSync(f, 'utf8'))).map(f => path.basename(f)).sort();
  assert.deepEqual(uses('server', /models\/OldPrice/), ['oldPrices.js']);
  assert.deepEqual(uses('server', /require\('[^']*oldPrices'\)/), ['admin.js', 'feedPrices.js', 'index.js', 'oldPrices.js']);
  assert.deepEqual(uses('client/src', /OldPrice|adminOldPrices/), ['AdminOldPrices.jsx', 'AdminProductCard.jsx', 'AdminProductModal.jsx', 'AdminProductView.jsx', 'AdminRoutes.jsx', 'AdminSets.jsx', 'AdminStockFeed.jsx', 'FeedPriceList.jsx', 'OldPrice.jsx', 'index.js']);
});

test('настоящая модель принимает то, что пишем', async () => {
  const OldPrice = require('../models/OldPrice');
  let ops = null;
  OldPrice.collection.bulkWrite = async o => { ops = o; return { ok: 1 }; };
  const id = 'a'.repeat(24);
  await OldPrice.bulkWrite([{ updateOne: { filter: { product: id, type: 'retail' }, update: { $setOnInsert: { base: 'matkasym', price: 8000, movedAt: new Date(0) } }, upsert: true } }, { deleteOne: { filter: { product: id, type: 'dealer' } } }], { ordered: false });
  assert.equal(ops[0].updateOne.filter.product.constructor.name, 'ObjectId');
  assert.equal(ops[1].deleteOne.filter.product.constructor.name, 'ObjectId');
  const set = ops[0].updateOne.update.$setOnInsert;
  assert.deepEqual([set.price, set.base, +set.movedAt], [8000, 'matkasym', 0]);
});
