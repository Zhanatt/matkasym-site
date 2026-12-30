// Цены из 1С в автообмене: поиск в 1С, список «было → стало», запись, откат. Нужны пакеты (npm ci).
// Запуск: node --test server/tests/feedPrices.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const { makeStand, card } = require('./stockHarness');
const { runScript, DIR } = require('./fake1c');
const { PRICE_TYPES, normName } = require('../lib/stockBases');
const { findPrice, priceUpdate, excelClears } = require('../lib/prices');
const { viewForSet } = require('../lib/setView');

const GP = '11. Склад ГП', RAW = '8. Склад сырья';
const T = { retail: 'Розничная KGS', wholesale: 'Оптовая KGS', dealer: 'Дилерская KGS' };
const TYPES = { [T.retail]: 'KGS', [T.wholesale]: 'KGS', [T.dealer]: 'KGS', 'Закупочная KGS': 'KGS', 'Оптовая цена с учетом НДС': 'KGS', 'Экспорт прайс лист': 'USD' };
const item = (code, name, r, o, d, extra = {}) => ({ code, name, path: ['Урны'], qty: { [GP]: 3 },
  price: { ...(r ? { [T.retail]: r } : {}), ...(o ? { [T.wholesale]: o } : {}), ...(d ? { [T.dealer]: d } : {}), 'Закупочная KGS': 11, 'Экспорт прайс лист': 5 }, ...extra });
const raw = { code: 'R', name: 'Сырьё', path: [], qty: { [RAW]: 1 }, price: { [T.retail]: 7 } };
const world = (items, prices = {}) => ({ items: [...items, raw], prices: { types: TYPES, ...prices } });
const check = (w, settings = {}) => runScript({ mode: 'check', world: w, settings });
const sentPrices = r => JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']).prices;
const sentBatch  = r => JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']);

const shaar = (id, name, code, price, last = {}, extra = {}) => card(id, name, { brand: 'matkasym-shaar', set: 'urny', price: 0, priceWholesale: 0, priceDealer: 0, ...price,
  codeByBase: { matkasym: code }, inBase: { matkasym: true }, stockByBase: { matkasym: 3 },
  pricesByBase: { matkasym: { retail: 0, wholesale: 0, dealer: 0, ...last }, makein: {} }, ...extra });

async function stand(db, base = 'matkasym') {
  const s = makeStand(db, undefined, { withFeed: true });
  const key = await s.feed.newKey(base);
  const f = s.state.feeds[0];
  s.f = f;
  s.exchange = async (w, how = 'send') => {
    let sent;
    runScript({ mode: how, world: w, settings: { 'Ключ сайта': key, ...(base === 'makein' ? { 'База на сайте': 'makein', 'Склады': 'основной; мерческий' } : {}) }, site: q => { sent = q; return { status: 200, headers: { 'X-Feed-Status': 'applied' } }; } });
    const r = await s.quiet(() => s.feed.receive(f, Buffer.from(sent.body), { dryRun: /dryRun/.test(sent.url) }));
    return { ...r, prices: r.run.prices };
  };
  s.list = async () => (await s.prices.priceList(s.state.runs.at(-1)._id)).list;
  s.apply = accept => s.quiet(() => s.prices.applyPrices(s.state.runs.at(-1)._id, accept, { _id: 'u', name: 'Владелец' }));
  return s;
}
const manual = (id, type, toPrice) => ({ productId: id, priceType: type, toPrice, source: 'manual', createdAt: '2026-12-22T09:55:00Z' });

// ── Скрипт ──────────────────────────────────────────────────────────────────

test('проверка говорит, есть ли в 1С картинки товаров и читаются ли; в посылку они не идут', () => {
  const photos = { field: 'ФайлКартинки', catalog: 'Справочник.НоменклатураПрисоединенныеФайлы', reg: 'ДвоичныеДанныеФайлов',
    files: { 'Урна F1': { ext: 'jpg', size: 204800 } }, attached: [['jpg', 5, 4], ['pdf', 2, 2]] };
  const w = { ...world([item('1', 'Урна F1', 15000), item('2', 'Урна F2', 25000)]), photos };
  const r = check(w);
  assert.match(r.out, /Картинки: поле «ФайлКартинки» \(Справочник\.НоменклатураПрисоединенныеФайлы\) заполнено у 1 товаров, например: Урна F1\. формат jpg, хранение ВИнформационнойБазе, лежит в регистре ДвоичныеДанныеФайлов, первая картинка читается, 200 КБ, сохранил её: .*foto-proba\.jpg/);
  assert.equal(r.files[DIR + 'foto-proba.jpg'], 'картинка 204800');
  assert.match(r.out, /Присоединённые файлы товаров: jpg — 5 у 4 товаров; pdf — 2 у 2 товаров/);
  assert.equal(sentBatch(r).photos, undefined);
  // УТ 10 и БП 2.0: ОсновноеИзображение → ХранилищеДополнительнойИнформации, в поле Хранилище — Картинка
  const old = check({ ...w, photos: { field: 'ОсновноеИзображение', catalog: 'Справочник.ХранилищеДополнительнойИнформации', old: true, files: { 'Урна F2': { ext: 'png', size: 51200 } } } });
  assert.match(old.out, /поле «ОсновноеИзображение» \(Справочник\.ХранилищеДополнительнойИнформации\) заполнено у 1 товаров, например: Урна F2\. вид Изображение, первая картинка читается, png, 50 КБ, сохранил её: .*foto-proba\.png/);
  assert.doesNotMatch(old.out, /Присоединённые файлы/);
  // Запросом не открылось — достаёт через объект и говорит, что пробовал
  const obj = check({ ...w, photos: { field: 'ОсновноеИзображение', catalog: 'Справочник.ХранилищеДополнительнойИнформации', old: 'object', files: { 'Урна F2': { ext: 'jpg', size: 10240 } } } });
  assert.match(obj.out, /первая картинка читается, jpg, 10 КБ, сохранил её: .*foto-proba\.jpg/);
  assert.equal(obj.files[DIR + 'foto-proba.jpg'], 'картинка 10240');
  // Без картинок в карточке — одна строка, остальное как было
  const none = check(world([item('1', 'Урна F1', 15000)]));
  assert.match(none.out, /Картинки: в карточке товара \(справочник Номенклатура\) нет поля с картинкой\./);
  assert.match(none.out, /розничная: «Розничная KGS»/);
});

test('проверка печатает типы цен, валюту, сколько товаров; закупочную и экспортную не берёт', () => {
  const w = world([item('1', 'Урна F1', 15000, 12000, 11000), item('2', 'Урна F2', 25000, 20000)]);
  for (const currencyIn of ['reg', 'type']) {
    const r = check({ ...w, prices: { types: TYPES, currencyIn } });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /регистр сведений ЦеныНоменклатуры/);
    assert.match(r.out, /розничная: «Розничная KGS», валюта KGS, товаров с ценой 3/);
    assert.match(r.out, /оптовая: «Оптовая KGS», валюта KGS, товаров с ценой 2/);
    assert.match(r.out, /дилерская: «Дилерская KGS», валюта KGS, товаров с ценой 1/);
    assert.match(r.out, /Другие типы цен, идут только в справочник 1С на сайте: Закупочная KGS \(KGS\); Экспорт прайс лист \(USD\)/);
    assert.match(r.out, /чтение регистра сведений ЦеныНоменклатуры; чтение Справочник\.ТипыЦенНоменклатуры; чтение Справочник\.Валюты/);
    const p = sentPrices(r);
    assert.deepEqual(p.rows[0].slice(1), [15000, 12000, 11000]);
    assert.ok(!JSON.stringify(p).includes('Закупочная'));
    const o = sentBatch(r).otherPrices;
    assert.deepEqual(o.types.map(t => [t.name, t.currency, t.som, t.count]), [['Закупочная KGS', 'KGS', 1, 2], ['Экспорт прайс лист', 'USD', 0, 2]]);
    assert.deepEqual(o.rows.map(x => x.slice(1)), [[11, 5], [11, 5]]);
    assert.ok(!/15000|12000/.test(r.out), 'самих цен в окне и журнале нет');
    assert.ok(r.out.includes(`RUN icacls "${DIR}ostatki-iz-1c.json"`), 'копия с ценами закрыта от других');
  }
});

test('названия типов скрипт узнаёт так же, как сайт', () => {
  const src = require('fs').readFileSync(require.resolve('../1c/ostatki.js'), 'utf8');
  const re = Object.fromEntries([...src.matchAll(/key: '(\w+)',.*?re: \/(.+?)\/i \}/g)].map(m => [m[1], new RegExp(m[2], 'i')]));
  assert.deepEqual(Object.keys(re), ['retail', 'wholesale', 'dealer']);
  for (const name of [...Object.keys(TYPES), 'Мелкооптовая', 'Дилерская', 'Розничная']) {
    for (const k of Object.keys(re)) assert.equal(re[k].test(name), PRICE_TYPES[k].c1Pattern.test(name), `${k}: ${name}`);
  }
});

test('цен нет, прав нет, регистров несколько, типов несколько, чужая валюта — остатки идут, о ценах понятная строка', () => {
  const it = [item('1', 'Урна', 100, 90, 80)];
  const bad = [
    [{ items: [...it, raw] }, {}, /не нашёлся регистр с ценами/],
    [world(it, { denied: true }), {}, /ЦеныНоменклатуры не прочитался: Нарушение прав доступа.*Проверьте права: чтение регистра сведений ЦеныНоменклатуры/],
    [world(it, { noItem: true }), {}, /Похожи по названию: ЦеныНоменклатуры/],
    [world(it, { more: [{ reg: 'ЦеныКомпании', types: TYPES }] }), {}, /в нескольких регистрах: ЦеныНоменклатуры, ЦеныКомпании.*«Регистр цен = »/],
  ];
  for (const [w, set, why] of bad) {
    const r = check(w, set);
    assert.equal(r.code, 0); assert.match(r.out, /Склад «11\. Склад ГП»: 3/); assert.match(r.out, why);
    assert.ok(sentPrices(r).error);
  }
  const two = check(world(it, { more: [{ reg: 'ЦеныКомпании', types: TYPES }] }), { 'Регистр цен': 'ЦеныКомпании' });
  assert.match(two.out, /регистр сведений ЦеныКомпании/);

  const amb = world([{ ...it[0], price: { 'Оптовая KGS': 90, 'Оптовая 2': 85, 'Розничная USD': 3 } }], { types: { 'Оптовая KGS': 'KGS', 'Оптовая 2': 'KGS', 'Розничная USD': 'USD', [T.retail]: 'KGS' } });
  amb.items.pop(); amb.items.push({ ...raw, price: {} });
  const a = check(amb);
  assert.match(a.out, /оптовая: подходит несколько типов.*«Тип оптовой цены = »/);
  assert.match(a.out, /розничная: есть только не в сомах, Розничная USD \(USD\)/);
  assert.match(a.out, /дилерская: такого типа с ценами нет/);
  assert.deepEqual(sentPrices(check(amb, { 'Тип оптовой цены': 'Оптовая 2' })).rows, [[0, 0, 85, 0]]);
});

test('разные цены одного товара пропускаем; регистр без истории и типы-перечисление читаются', () => {
  const w = world([item('1', 'Урна', [100, 120], 90, 80)], { noSlice: true, type: 'Перечисление.ТипыЦен', currencyIn: '' });
  const r = check(w);
  assert.match(r.out, /несколько разных цен одного типа: 1/);
  assert.match(r.out, /валюта в 1С не указана/);
  assert.deepEqual(sentPrices(r).rows, [[0, 0, 90, 80], [1, 7, 0, 0]]);
});

// ── Сайт ────────────────────────────────────────────────────────────────────

const db = () => [
  shaar('tegerek', 'TEGEREK 35 л', '1', { price: 1600 }),                                         // розничная поставлена руками 22.12
  shaar('bp', 'BP 40 л', '2', { price: 8000 }, {}),                                               // руками, в 1С та же
  shaar('f1', 'Урна F1', '3', { price: 15000, priceWholesale: 12000 }, { retail: 15000, wholesale: 12000 }),
  shaar('new', 'Новая урна', '4', {}, {}, { priceUndefined: true }),
  shaar('none', 'Нет цены в 1С', '5', { price: 500, priceDealer: 400 }, { retail: 500 }),
  card('home', 'Сушилка HOME', { brand: 'matkasym-home', price: 900, codeByBase: { matkasym: '6' }, inBase: { makein: true, matkasym: true }, pricesByBase: { matkasym: { retail: 700 }, makein: { retail: 900 } } }),
];
const w1 = () => world([item('1', 'TEGEREK 35 л', 1500), item('2', 'BP 40 л', 8000), item('3', 'Урна F1', 15500, 12000), item('4', 'Новая урна', 3000), item('5', 'Нет цены в 1С'), item('6', 'Сушилка HOME', 750)]);

test('список «было → стало»: ничего не пишет, ручные цены сверху с датой; цены в 1С нет — станет пусто', async () => {
  const s = await stand(db());
  s.state.priceLogs.push(manual('tegerek', 'retail', 1600));
  const before = JSON.stringify(s.state.db);
  const r = await s.exchange(w1());
  assert.equal(r.prices.status, 'preview');
  assert.equal(JSON.stringify(s.state.db), before);
  const list = await s.list();
  assert.deepEqual(list.map(c => [c.id, c.type, c.from, c.to, c.kind]), [
    ['tegerek', 'retail', 1600, 1500, 'hand'], ['none', 'retail', 500, 0, 'clear'], ['new', 'retail', 0, 3000, 'new'],
    ['home', 'retail', 700, 750, 'usual'], ['f1', 'retail', 15000, 15500, 'usual'],
  ]);
  assert.equal(list[0].manualAt, '2026-12-22T09:55:00Z');
  assert.match(r.text, /поставлены вручную, в 1С другие: 1/);
  assert.match(r.text, /в 1С цены нет, на карточке станет пусто: 1/);
  assert.ok(!/1500|15500/.test(r.text));
});

test('применили с отказом: записаны отмеченные, отказ помнится, пока в 1С цена та же; витрина чужой базы цела', async () => {
  const s = await stand(db());
  await s.exchange(w1());
  const r = await s.apply(['new:retail', 'f1:retail', 'home:retail', 'none:retail']);
  assert.deepEqual(r, { written: 4, cleared: 1, kept: 1, skipped: 0 });
  assert.equal(s.card('tegerek').price, 1600);
  assert.equal(s.card('new').price, 3000); assert.equal(s.card('new').priceUndefined, false);
  assert.equal(s.card('home').price, 900, 'HOME продаётся по прайсу Make-in');
  assert.equal(s.card('home').pricesByBase.matkasym.retail, 750);
  assert.equal(s.card('bp').pricesByBase.matkasym.retail, 8000, 'та же цена — обновился только прайс базы');
  assert.equal(s.card('none').price, 0); assert.equal(s.card('none').priceDealer, 400, 'дилерских в посылке не было вовсе');
  assert.equal(s.state.priceLogs.length, 4);
  assert.equal(s.state.priceLogs[0].source, 'sync_1c');
  await assert.rejects(s.apply(['f1:retail']), /сменил новый/);

  assert.equal((await s.exchange(w1())).prices.status, 'unchanged');
  const w = w1(); w.items[0].price[T.retail] = 1700;
  await s.exchange(w);
  assert.deepEqual((await s.list()).map(c => [c.id, c.from, c.to, c.kind]), [['tegerek', 1600, 1700, 'hand']]);
});

test('автозапись цен: сама только обычные; ручные, резкие и новые ждут; до первого списка не включается', async () => {
  const s = await stand(db());
  await assert.rejects(s.prices.setPriceMode('matkasym', 'auto'), /один раз примените/);
  await s.exchange(w1()); await s.apply(['new:retail', 'f1:retail', 'home:retail', 'none:retail']);
  await s.prices.setPriceMode('matkasym', 'auto');
  s.card('home').price = 950;
  s.card('new').price = 3100;                                        // поправили на сайте после 1С
  const w = w1();
  w.items[2].price[T.retail] = 16000;                                // +3%
  w.items[2].price[T.wholesale] = 1200;                              // потеряли ноль
  const r = await s.exchange(w, 'auto');
  assert.equal(r.prices.status, 'preview');
  assert.equal(r.prices.written, 1);
  assert.equal(s.card('f1').price, 16000);
  assert.equal(s.card('f1').priceWholesale, 12000);
  assert.equal(s.card('new').price, 3100);
  assert.deepEqual((await s.list()).map(c => [c.id, c.type, c.kind]), [['new', 'retail', 'hand'], ['f1', 'wholesale', 'jump']]);
  assert.equal(s.state.sent.filter(x => /Цены .* ждут вас/.test(x)).length, 1);
  assert.ok(!s.state.sent.some(x => /1200|16000/.test(x)), 'цифр в сообщении нет');
  await s.exchange(w, 'auto');
  assert.equal(s.state.sent.filter(x => /ждут вас/.test(x)).length, 1, 'не с каждой посылкой');
});

test('массовая смена, мало цен, нет валюты, остановленные остатки — сами не пишем', async () => {
  const many = Array.from({ length: 60 }, (_, i) => shaar('m' + i, 'Товар ' + i, 'm' + i, { price: 100 }, { retail: 100 }));
  const w = (price, n = 60) => world(Array.from({ length: n }, (_, i) => item('m' + i, 'Товар ' + i, price)));
  const s = await stand(many);
  Object.assign(s.f, { priceMode: 'auto', priceBaseline: { retail: 61 } });
  let r = await s.exchange(w(105));
  assert.match(r.prices.reasons.join(), /Меняется сразу 60 цен/);
  const few = w(100); few.items.slice(0, 30).forEach(i => { i.price = {}; }); few.items[40].price[T.retail] = 105;
  r = await s.exchange(few);
  assert.match(r.prices.reasons.join(), /пришло 31, в прошлый раз было 61/);
  const one = w(100); one.items[3].price[T.retail] = 105;
  r = await s.exchange({ ...one, prices: { types: TYPES, currencyIn: '' } });
  assert.match(r.prices.reasons.join(), /не указана валюта/);
  assert.ok(s.state.db.every(p => p.price === 100));
  s.f.mode = 'auto'; s.f.baseline = { stocked: 500, warehouses: [GP, RAW] };
  r = await s.exchange(one);
  assert.equal(r.status, 'blocked'); assert.match(r.prices.reasons.join(), /Остатки этой посылки остановлены/);
  assert.equal(s.card('m3').price, 100);
});

test('ошибка с ценами остаткам не мешает; старый скрипт без цен тоже принимается; прошлый список остаётся', async () => {
  const s = await stand(db());
  await s.exchange(w1());
  const id = s.state.runs.at(-1)._id;
  let r = await s.exchange({ ...w1(), prices: { types: TYPES, denied: true } });
  assert.equal(r.status, 'preview'); assert.equal(r.prices.status, 'failed');
  assert.match(r.text, /Цены не приняты, на сайте прежние/);
  assert.equal((await s.prices.priceList(id)).list.length, 5);
  const b = JSON.parse(JSON.stringify({ v: 1, base: 'matkasym', readAt: '', warehouses: [GP, RAW], folders: [], items: [['1', 'TEGEREK 35 л', -1, [1, 0]]], check: { items: 1, totals: [1, 0] } }));
  const give = x => s.quiet(() => s.feed.receive(s.f, Buffer.from(JSON.stringify({ ...b, ...x }))));
  assert.equal((await give({})).status, 'preview');
  const bad = (await give({ prices: { types: [{ key: 'cost', name: 'x' }], rows: [], counts: {} } })).run.prices;
  assert.match(bad.reasons[0], /испорчены/, 'закупочную сайт не примет, даже если её прислали');
  assert.match((await give({ prices: { types: [{ key: 'retail', name: 'x', currency: 'USD' }], rows: [[0, 5, 0, 0]], counts: { retail: 1 } } })).run.prices.reasons[0], /не в сомах/);
  assert.match((await give({ prices: { types: [{ key: 'retail', name: 'x', currency: 'KGS' }], rows: [[0, 5, 0, 0]], counts: { retail: 2 } } })).run.prices.reasons[0], /не полностью/);
});

test('откат цен возвращает прежние и выключает автозапись; исправленное после не трогает', async () => {
  const s = await stand(db());
  const before = JSON.parse(JSON.stringify(s.state.db));
  await s.exchange(w1());
  await s.apply(['tegerek:retail', 'new:retail', 'f1:retail', 'home:retail']);
  s.f.priceMode = 'auto';
  s.card('f1').price = 15700;
  const r = await s.quiet(() => s.prices.undoPrices(s.state.runs.at(-1)._id, { name: 'Владелец' }));
  assert.deepEqual(r, { restored: 3, skipped: 1 });
  assert.equal(s.card('f1').price, 15700);
  for (const id of ['tegerek', 'new', 'home', 'bp']) {
    const was = before.find(p => p._id === id), now = s.card(id);
    assert.equal(now.price, was.price, id); assert.deepEqual(now.pricesByBase.matkasym, was.pricesByBase.matkasym, id);
    assert.equal(now.priceUndefined, was.priceUndefined, id);
  }
  assert.equal(s.f.priceMode, 'ask');
});

test('у товара код есть, цены в 1С нет — цену тёзки не берём, станет пусто', async () => {
  const s = await stand([shaar('a', 'Урна', '1', { price: 100 }, { retail: 100 })]);
  await s.exchange(world([item('1', 'Урна'), item('2', 'Урна', 999)]));
  assert.deepEqual((await s.list()).map(c => [c.from, c.to, c.kind]), [[100, 0, 'clear']]);
});

test('проба цены только считает', async () => {
  const s = await stand(db());
  const r = await s.exchange(w1(), 'try');
  assert.equal(r.prices.status, 'try'); assert.equal(r.prices.changed, 5);
  await assert.rejects(s.apply([]), /сменил новый/);
  assert.equal(s.state.priceLogs.length, 0);
});

test('цена, которая не вяжется с остальными ценами товара, ждёт человека, даже если на сайте её не было', async () => {
  const bad = 700000000.5;
  const s = await stand([shaar('a', 'Кронштейн X', '1', { price: 0 }), shaar('b', 'Урна F1', '2', { price: 0 })]);
  await s.exchange(world([item('1', 'Кронштейн X', 3000.5, bad, 2000.25), item('2', 'Урна F1', 15000, 12000, 11000)]));
  const list = await s.list();
  assert.deepEqual(list.filter(c => c.kind === 'jump').map(c => [c.id, c.type, c.odd]), [['a', 'wholesale', true]]);
  assert.equal(list.filter(c => c.kind === 'new').length, 5);

  // И в автозаписи: на сайте уже стоит цена из 1С, а в 1С появилась такая ошибка
  await s.apply(list.filter(c => c.kind === 'new').map(c => `${c.id}:${c.type}`));
  await s.prices.setPriceMode('matkasym', 'auto');
  const r = await s.exchange(world([item('1', 'Кронштейн X', 3000.5, bad + 1, 2000.25), item('2', 'Урна F1', 15000, 12000, 11000)]));
  assert.equal(r.prices.jump, 1); assert.equal(s.card('a').priceWholesale, 0);
});

// ── Чья цена на карточке ────────────────────────────────────────────────────
// HOME: розничная и оптовая из Make-in, дилерская из Matkasym. SHAAR: всё из Matkasym.

const both = { inBase: { makein: true, matkasym: true }, codeByBase: { makein: '1', matkasym: '1' } };
const only = b => ({ inBase: { makein: b === 'makein', matkasym: b === 'matkasym' }, codeByBase: { [b]: '1' } });
const FROM = { price: 100, priceWholesale: 90, priceDealer: 80 };
const three = p => [p.price, p.priceWholesale, p.priceDealer];
const MAIN = '1Основной склад', SHOP = 'Комерческий склад';
const makeinWorld = items => world(items.map(i => ({ ...i, qty: { [MAIN]: 3, [SHOP]: 1 } })));

test('правило цен: чужая база на карточку не пишет, даже если в своей товара нет; через 1С и через Excel одинаково', async () => {
  const cases = [
    // бренд, где есть товар, что на карточке после Make-in, что после Matkasym
    ['matkasym-home',  both,             [200, 190, 80], [100, 90, 180]],
    ['matkasym-home',  only('makein'),   [200, 190, 80], null],
    ['matkasym-home',  only('matkasym'), null,           [100, 90, 180]],
    ['matkasym-shaar', both,             [100, 90, 80],  [200, 190, 180]],
    ['matkasym-shaar', only('makein'),   [100, 90, 80],  null],
    ['matkasym-shaar', only('matkasym'), null,           [200, 190, 180]],
    ['matkasym-kyzmat', both,            [200, 190, 180], [100, 90, 80]],
  ];
  for (const [brand, where, makein, matkasym] of cases) {
    for (const [base, want] of Object.entries({ makein, matkasym })) {
      if (!want) continue;
      const why = `${brand}, есть в ${Object.keys(where.codeByBase)}, прайс ${base}`;
      const c = () => card('a', 'Товар', { brand, ...FROM, ...where, pricesByBase: { makein: {}, matkasym: {} } });
      const it = [item('1', 'Товар', 200, 190, 180)];

      const s = await stand([c()], base);
      await s.exchange(base === 'makein' ? makeinWorld(it) : world(it));
      await s.apply((await s.list()).map(x => `${x.id}:${x.type}`));
      assert.deepEqual(three(s.card('a')), want, why);
      const { retail, wholesale, dealer } = s.card('a').pricesByBase[base];
      assert.deepEqual([retail, wholesale, dealer], [200, 190, 180], `прайс базы полный: ${why}`);

      const x = c();
      for (const [type, price] of Object.entries({ retail: 200, wholesale: 190, dealer: 180 })) {
        const v = findPrice(x, base, { priceMap: new Map([[normName('Товар'), price]]), priceByCode: new Map(), cardNames: new Set() });
        for (const [k, n] of Object.entries(priceUpdate(x, base, type, v))) if (!k.includes('.')) x[k] = n;
      }
      assert.deepEqual(three(x), want, `Excel: ${why}`);
    }
  }
});

test('у HOME нет дилерской в Matkasym, у SHAAR нет цен в Matkasym — на карточке пусто; чужие цены целы', async () => {
  const s = await stand([
    card('h', 'Полка', { brand: 'matkasym-home', ...FROM, ...both, pricesByBase: { makein: {}, matkasym: {} } }),
    card('s', 'Бак', { brand: 'matkasym-shaar', ...FROM, inBase: both.inBase, codeByBase: { matkasym: '2' }, pricesByBase: { makein: {}, matkasym: {} } }),
  ]);
  await s.exchange(world([item('1', 'Полка', 200, 190), item('2', 'Бак'), item('3', 'Прочее', 9, 8, 7)]));
  await s.apply((await s.list()).map(x => `${x.id}:${x.type}`));
  assert.deepEqual(three(s.card('h')), [100, 90, 0]);
  assert.deepEqual(three(s.card('s')), [0, 0, 0]);
});

test('автозапись держит то же правило', async () => {
  const last = { retail: 100, wholesale: 90, dealer: 80 };
  const db = () => [['h', 'matkasym-home'], ['s', 'matkasym-shaar']].map(([id, brand], i) => card(id, 'Товар ' + id, { brand, ...FROM, inBase: both.inBase,
    codeByBase: { makein: String(i + 1), matkasym: String(i + 1) }, pricesByBase: { makein: { ...last }, matkasym: { ...last } } }));
  const items = [item('1', 'Товар h', 105, 95, 85), item('2', 'Товар s', 105, 95, 85)];
  for (const [base, home, shaarCard] of [['makein', [105, 95, 80], [100, 90, 80]], ['matkasym', [100, 90, 85], [105, 95, 85]]]) {
    const s = await stand(db(), base);
    Object.assign(s.f, { priceMode: 'auto', priceBaseline: { retail: 2, wholesale: 2, dealer: 2 } });
    const r = await s.exchange(base === 'makein' ? makeinWorld(items) : world(items), 'auto');
    assert.equal(r.prices.status, 'applied', base);
    assert.deepEqual(three(s.card('h')), home, base); assert.deepEqual(three(s.card('s')), shaarCard, base);
  }
});

test('откат записи, сделанной до смены правила: дилерскую на карточке HOME не трогает', async () => {
  // Дилерская HOME легла тогда только в прайс Matkasym, а на карточке случайно стоит та же цифра
  const s = await stand([card('h', 'Стеллаж', { brand: 'matkasym-home', ...FROM, ...both, pricesByBase: { makein: {}, matkasym: { dealer: 0 } } })]);
  await s.exchange(world([item('1', 'Стеллаж', 0, 0, 80)]));
  const run = s.state.runs.at(-1);
  Object.assign(run, { prices: { ...run.prices, status: 'applied', written: 1 }, priceDone: [{ id: 'h', type: 'dealer', from: 0, to: 80, last: 0, undefinedWas: false }] });
  s.card('h').pricesByBase.matkasym.dealer = 80;
  await s.quiet(() => s.prices.undoPrices(run._id, {}));
  assert.equal(s.card('h').priceDealer, 80);
  assert.equal(s.card('h').pricesByBase.matkasym.dealer, 0);
});

test('карточка в сете: у HOME дилерская из Matkasym, хотя сет ведёт Make-in; в сете SHAAR всё из Matkasym', () => {
  const p = { brand: 'matkasym-home', set: 'baary-oorunda', stockBase: 'makein', alsoIn: [{ brand: 'matkasym-shaar', set: 'onoi-sakta', base: 'matkasym' }],
    ...FROM, stockByBase: { makein: 5, matkasym: 7 }, pricesByBase: { makein: { retail: 1, wholesale: 2, dealer: 3 }, matkasym: { retail: 4, wholesale: 5, dealer: 6 } } };
  const home = viewForSet(p, 'baary-oorunda');
  assert.deepEqual(three(home), [1, 2, 6]); assert.equal(home.stock, 5);
  assert.deepEqual(three(viewForSet(p, 'onoi-sakta')), [4, 5, 6]);
  p.pricesByBase.matkasym = { retail: 0, wholesale: 0, dealer: 0 };
  assert.equal(viewForSet(p, 'baary-oorunda').priceDealer, 80, 'на карточке та же база — её цена, а не Make-in');
  assert.deepEqual(three(viewForSet(p, 'onoi-sakta')), [0, 0, 80], 'розничная карточки из Make-in, в сете SHAAR её не показываем');
});

// ── Цены в 1С нет ───────────────────────────────────────────────────────────

const many = (n, extra = () => ({})) => Array.from({ length: n }, (_, i) => shaar('m' + i, 'Товар ' + i, 'm' + i, { price: 100 }, { retail: 100 }, extra(i)));
const batch = (n, gone = 0) => world(Array.from({ length: n }, (_, i) => item('m' + i, 'Товар ' + i, i < gone ? 0 : 100)));

test('неполная или сбойная посылка цен не убирает', async () => {
  const s = await stand(many(40));
  Object.assign(s.f, { priceMode: 'auto', priceBaseline: { retail: 41, wholesale: 5 } });
  let r = await s.exchange(batch(40, 20), 'auto');                     // половины цен нет
  assert.equal(r.prices.clear, 0); assert.match(r.prices.reasons.join(), /подозрительно мало, поэтому пустыми их не делаем/);
  assert.equal(s.f.priceBaseline.retail, 41, 'обрезанная посылка меркой не становится');
  r = await s.exchange({ ...batch(40, 2), prices: { types: TYPES, denied: true } }, 'auto');
  assert.equal(r.prices.status, 'failed');
  // Без прошлого раза сверяем с тем, сколько цен этой базы знает сайт
  s.f.priceBaseline = null;
  assert.equal((await s.exchange(batch(40, 20))).prices.clear, 0);
  assert.equal((await s.exchange(batch(40, 3))).prices.clear, 3);
  // Остатки посылки остановлены — ценам тоже не верим
  s.f.mode = 'auto'; s.f.baseline = { stocked: 500, warehouses: [GP, RAW] }; s.f.priceBaseline = { retail: 41 };
  r = await s.exchange(batch(40, 3), 'auto');
  assert.equal(r.status, 'blocked'); assert.equal(r.prices.clear, 0);
  assert.ok(s.state.db.every(p => p.price === 100));
});

test('автозапись убирает сама только немного и только пришедшее из 1С; ручные и несвязанные ждут; откат возвращает', async () => {
  const s = await stand([...many(60), shaar('hand', 'Урна ручная', 'h', { price: 1600 }), shaar('lost', 'Щит', '', { price: 700 }, { retail: 700 }, { codeByBase: {}, inBase: { makein: true } })]);
  Object.assign(s.f, { priceMode: 'auto', priceBaseline: { retail: 61 } });
  s.state.priceLogs.push(manual('hand', 'retail', 1600));
  const w = gone => { const x = batch(60, gone); x.items.push(item('h', 'Урна ручная')); return x; };
  let r = await s.exchange(w(11), 'auto');
  assert.match(r.prices.reasons.join(), /пропали сразу 11 цен/); assert.equal(s.card('m0').price, 100);
  r = await s.exchange(w(2), 'auto');
  assert.deepEqual([r.prices.written, r.prices.clear, r.prices.lost], [2, 1, 1]);
  assert.deepEqual([s.card('m0').price, s.card('m2').price, s.card('hand').price, s.card('lost').price], [0, 100, 1600, 700]);
  const list = await s.list();
  assert.deepEqual(list.map(c => [c.id, c.kind, !!c.manualAt]), [['hand', 'clear', true], ['lost', 'lost', false]]);
  await s.apply(['hand:retail']);
  assert.equal(s.card('hand').price, 0); assert.equal(s.card('lost').price, 700);
  assert.equal((await s.exchange(w(2), 'auto')).prices.lost, 1, 'о пустой цене спрашиваем снова');
  await s.quiet(() => s.prices.undoPrices(s.state.runs.find(x => x.prices.written)._id, {}));
  assert.deepEqual([s.card('m0').price, s.card('m0').pricesByBase.matkasym.retail, s.card('hand').price], [100, 100, 1600]);
});

test('комплекта в 1С нет: его цена остаётся, пока цены есть у всех деталей', async () => {
  const kit = parts => ({ codeByBase: {}, isKit: true, kitParts: parts.map(product => ({ product, qty: 1 })) });
  const s = await stand([...many(10), shaar('k1', 'Парта и стул', '', { price: 200 }, {}, kit(['m0', 'm1'])), shaar('k2', 'Парта и лавка', '', { price: 200 }, {}, kit(['m1', 'm2']))]);
  await s.exchange(batch(10, 1));
  assert.deepEqual((await s.list()).map(c => [c.id, c.to, !!c.kit]).sort(), [['k1', 0, true], ['m0', 0, false]]);
});

test('цена другой базы карточку не чистит: у SHAAR Make-in, у KYZMAT никто', async () => {
  const c = (id, brand) => card(id, 'Товар ' + id, { brand, ...FROM, ...both, codeByBase: { makein: id, matkasym: id }, pricesByBase: { makein: { ...{ retail: 100, wholesale: 90, dealer: 80 } }, matkasym: {} } });
  const s = await stand([c('s', 'matkasym-shaar'), c('k', 'matkasym-kyzmat'), c('h', 'matkasym-home')], 'makein');
  Object.assign(s.f, { priceBaseline: { retail: 2, wholesale: 2, dealer: 2 } });
  const full = ['x', 'y'].map(i => item(i, 'Прочее ' + i, 9, 8, 7));
  await s.exchange(makeinWorld([item('s', 'Товар s'), item('k', 'Товар k'), item('h', 'Товар h'), ...full]));
  await s.apply((await s.list()).map(x => `${x.id}:${x.type}`));
  assert.deepEqual(three(s.card('s')), [100, 90, 80]); assert.deepEqual(three(s.card('k')), [100, 90, 80]);
  assert.deepEqual(three(s.card('h')), [0, 0, 80], 'дилерская у HOME из Matkasym');
  assert.equal(s.card('s').pricesByBase.makein.retail, 0, 'прайс самой базы обновлён');
});

test('прайс Excel: немного пропавших убираем, неполный прайс и массовую пропажу — нет', () => {
  const run = (n, gone) => { const db = many(n); return excelClears(db, 'matkasym', 'retail', new Set(db.slice(gone).map(p => String(p._id)))); };
  assert.equal(run(50, 3).clear.length, 3); assert.equal(run(50, 3).why, '');
  assert.equal(run(50, 0).clear.length, 0); assert.equal(run(50, 0).why, '');
  assert.equal(run(50, 20).clear.length, 0); assert.match(run(50, 20).why, /неполный/);
  assert.equal(run(400, 40).clear.length, 0); assert.match(run(400, 40).why, /слишком много/);
  const db = many(50);
  assert.equal(excelClears(db, 'makein', 'retail', new Set()).clear.length, 0, 'у SHAAR чужой прайс ничего не чистит');
});

test('справочник 1С: сырьё без карточки хранится с остатком и тремя ценами, карточки не трогает; цены не пришли — остаются прошлые', async () => {
  const s = await stand(db());
  const w = w1();
  w.items.push({ code: 'Ш1', name: 'Шпингалет 80 мм', path: ['3 СЫРЬЕ И МАТЕРИАЛЫ', 'Фурнитура'], qty: { [RAW]: 120 }, price: { [T.retail]: 50, [T.wholesale]: 40, [T.dealer]: 35 } });
  const before = JSON.stringify(s.state.db);
  await s.exchange(w);
  assert.equal(JSON.stringify(s.state.db), before, 'карточки сайта целы');
  const one = name => s.state.raw.matkasym.items.find(i => i.name === name);
  assert.deepEqual([one('Шпингалет 80 мм').stock, one('Шпингалет 80 мм').retail, one('Шпингалет 80 мм').wholesale, one('Шпингалет 80 мм').dealer, one('Шпингалет 80 мм').goods], [120, 50, 40, 35, false]);
  assert.equal(one('Сырьё').retail, 7);
  assert.equal(one('Урна F1').wholesale, 12000);
  assert.deepEqual(s.state.raw.matkasym.otherTypes.map(t => t.name), ['Закупочная KGS', 'Экспорт прайс лист']);
  assert.deepEqual(one('Шпингалет 80 мм').other, undefined, 'у шпингалета других цен нет — поля нет');
  assert.deepEqual(one('Урна F1').other, [11, 5]);

  const bad = w1();
  bad.items.push({ ...w.items.at(-1), qty: { [RAW]: 100 } });
  bad.prices = { ...bad.prices, denied: true };
  await s.exchange(bad);
  assert.equal(one('Шпингалет 80 мм').stock, 100, 'остаток новый');
  assert.equal(one('Шпингалет 80 мм').retail, 50, 'цена прошлая');
  assert.deepEqual(one('Урна F1').other, [11, 5], 'другие цены прошлые');
  assert.ok(s.state.raw.matkasym.pricesNote);
});
