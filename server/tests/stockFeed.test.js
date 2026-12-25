// Автообмен остатками с 1С целиком: скрипт → посылка → сайт. Нужны пакеты сервера (npm ci).
// Запуск: node --test server/tests/stockFeed.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const { makeStand, card } = require('./stockHarness');
const { runScript, SETTINGS_FILE, DIR } = require('./fake1c');

const MAKEIN = { 'База на сайте': 'makein', 'Склады': 'основной; мерческий' };
const GP = '11. Склад  ГП Маткасым Шаар', RAW = '8. Склад сырья и комплектующих';
const it = (code, name, gp = 0, extra = {}) => ({ code, name, path: ['1 Готовая продукция/1640', '02 Вешалки'], qty: { [GP]: gp }, ...extra });
const paint = (code, name, raw) => ({ code, name, path: ['2 КРАСКИ И РАСТВОРИТЕЛИ'], qty: { [RAW]: raw } });
const world = (n = 20, f = i => i + 1) => ({ items: [
  ...Array.from({ length: n }, (_, i) => it(`0000${i}`, `Товар ${i}`, f(i))), paint('К1', 'Краска, белая', 7.9)] });
const cards = (n = 20, stock = () => 1) => Array.from({ length: n }, (_, i) => card(`c${i}`, `Товар ${i}`, { stockByBase: { matkasym: stock(i) } }))
  .concat(card('k', 'Краска, белая', { stockByBase: { matkasym: 3 } }));

async function stand(db, mode = 'preview', base = 'matkasym') {
  const s = makeStand(db, undefined, { withFeed: true });
  const key = await s.feed.newKey(base);
  s.state.feeds[0].mode = mode;
  s.key = key;
  // Скрипт 1С шлёт — сайт принимает: как в маршруте, но без сети
  s.exchange = async (w, how = 'send', opts = {}) => {
    let sent;
    const r = runScript({ mode: how, world: w, settings: { 'Ключ сайта': key, ...(base === 'makein' ? MAKEIN : {}) }, site: q => { sent = q; return { status: 200, headers: { 'X-Feed-Status': 'applied' }, body: '' }; }, ...opts });
    if (!sent) return { script: r };
    const feed = await s.feed.checkKey(base, sent.headers['x-feed-key']);
    return { script: r, sent, ...(await s.quiet(() => s.feed.receive(feed, Buffer.from(sent.body), { dryRun: /dryRun=1/.test(sent.url) }))) };
  };
  // Человек нажал «Применить» — тот же порядок, что в /upload-stock
  s.applyByHand = async () => {
    const run = await s.feed.pendingRun(s.state.runs.at(-1)._id);
    const r = await s.quiet(() => s.sync.applyStockUpload(run.file, base, { name: 'Владелец' }, {}));
    await s.feed.markApplied(run, { name: 'Владелец' }, r);
    return r;
  };
  return s;
}
const stock = (s, id) => s.card(id).stockByBase.matkasym;

test('первая посылка ждёт человека, после неё автозапись пишет сама и помнит коды', async () => {
  const s = await stand(cards());
  let r = await s.exchange(world());
  assert.equal(r.status, 'preview');
  assert.equal(stock(s, 'c5'), 1, 'до «Применить» ничего не записано');
  await assert.rejects(makeStand([], undefined, { withFeed: true }).feed.setMode('matkasym', 'auto'), /вручную/);

  await s.applyByHand();
  assert.equal(stock(s, 'c5'), 6);
  assert.equal(stock(s, 'k'), 7, 'краска — со склада сырья, дробное вниз');
  assert.equal(s.card('c5').codeByBase.matkasym, '00005');

  await s.feed.setMode('matkasym', 'auto', { name: 'Владелец' });
  const w = world(20, i => i + 2);
  w.items[5].name = 'Совсем другое имя';
  r = await s.exchange(w);
  assert.equal(r.status, 'applied', r.text);
  assert.equal(stock(s, 'c5'), 7, 'переименован в 1С — нашёлся по коду');
  assert.equal(s.state.backups.length, 2);
  assert.equal((await s.exchange(w)).status, 'unchanged');
  assert.equal(s.state.backups.length, 2, 'без изменений снимок не делаем');
});

test('проба ничего не меняет, даже когда автозапись включена', async () => {
  const s = await stand(cards());
  await s.exchange(world()); await s.applyByHand();
  await s.feed.setMode('matkasym', 'auto');
  const before = JSON.stringify(s.state.db);
  const r = await s.exchange(world(20, () => 50), 'try');
  assert.equal(r.status, 'try');
  assert.match(r.text, /Изменится карточек: 20/);
  assert.equal(JSON.stringify(s.state.db), before);
  assert.equal(s.state.backups.length, 1);
});

test('пустая, частичная и странная посылки останавливаются, остатки целы, владельцу одно сообщение', async () => {
  const s = await stand(cards());
  await s.exchange(world()); await s.applyByHand();
  await s.feed.setMode('matkasym', 'auto');
  const before = JSON.stringify(s.state.db);
  const bad = [
    [{ items: [paint('К1', 'Краска, белая', 7)] }, /Не хватает нужного склада/],
    [{ items: world().items.slice(0, 8).concat(paint('К1', 'Краска, белая', 7)) }, /Товаров с остатком стало/],
    [world(20, i => (i < 10 ? 0 : 5)), /Обнулится карточек/],
    [world(20, () => 900), /вырос/],
    [{ items: [...world().items, it('Z', 'Новое', 1, { qty: { '9,Склад ГП': 4 } })] }, /Появился новый склад/],
  ];
  for (const [w, why] of bad) {
    const r = await s.exchange(w);
    assert.match(r.status, /^(blocked|failed)$/, r.text);
    assert.match(r.text, why);
  }
  assert.equal(JSON.stringify(s.state.db), before);
  assert.equal(s.state.sent.filter(x => /остановлены/.test(x)).length, 1);
  assert.equal(s.state.runs.filter(r => r.hasFile).length, 1, 'применить можно только последнюю');
});

test('порченая посылка: обрезана, не сошлись суммы, чужая база, чужой ключ', async () => {
  const s = await stand(cards());
  const { sent } = await s.exchange(world(), 'try');
  const feed = s.state.feeds[0], before = JSON.stringify(s.state.db);
  const give = body => s.quiet(() => s.feed.receive(feed, Buffer.from(body)));
  assert.equal((await give(sent.body.slice(0, -40))).status, 'failed');
  const b = JSON.parse(sent.body);
  assert.match((await give(JSON.stringify({ ...b, items: b.items.slice(1) }))).text, /неполная/);
  assert.match((await give(JSON.stringify({ ...b, base: 'makein' }))).text, /от базы/);
  assert.match((await give(JSON.stringify({ ...b, items: [], check: { items: 0, totals: [0, 0] } }))).text, /ни одного товара/);
  assert.equal(await s.feed.checkKey('matkasym', 'не тот'), null);
  assert.equal(await s.feed.checkKey('makein', sent.headers['x-feed-key']), null);
  assert.equal(JSON.stringify(s.state.db), before);
});

test('переименован, а кода на карточке ещё нет — остаток прежний, пара в журнале', async () => {
  const s = await stand(cards().concat(card('d', 'Стол Асыл большой', { stockByBase: { matkasym: 4 } })));
  const w = world(); w.items.push(it('77', 'Стол Асыл большой дуб', 9));
  await s.exchange(w); await s.applyByHand();                        // человек пару не решил
  s.card('d').stockByBase.matkasym = 4; s.card('d').stock = 4;
  s.card('d').codeByBase.matkasym = '';
  await s.feed.setMode('matkasym', 'auto');
  const r = await s.exchange({ items: w.items.map(x => ({ ...x, qty: x.code === '00001' ? { [GP]: 30 } : x.qty })) });
  assert.equal(r.status, 'applied', r.text);
  assert.equal(stock(s, 'c1'), 30);
  assert.equal(stock(s, 'd'), 4);
  assert.match(r.run.disputes[0], /Стол Асыл большой → Стол Асыл большой дуб/);
});

test('после отката автозапись ждёт, пока её не включат заново', async () => {
  const s = await stand(cards());
  await s.exchange(world()); await s.applyByHand();
  await s.feed.setMode('matkasym', 'auto');
  assert.equal((await s.exchange(world(20, i => i + 3))).status, 'applied');
  await new Promise(r => setTimeout(r, 5));
  await s.restore(s.state.backups.at(-1)._id);
  assert.equal(stock(s, 'c5'), 6);
  const r = await s.exchange(world(20, i => i + 3));
  assert.equal(r.status, 'blocked');
  assert.match(r.text, /откатили/);
  await new Promise(r => setTimeout(r, 5));
  await s.feed.setMode('matkasym', 'auto');
  assert.equal((await s.exchange(world(20, i => i + 3))).status, 'applied');
});

test('пустая тёзка из справочника не перебивает товар с остатком', async () => {
  for (const flip of [false, true]) {
    const s = await stand(cards());
    const w = world(), twin = it('999', 'Товар 3', 0);
    if (flip) w.items.unshift(twin); else w.items.push(twin);
    await s.exchange(w); await s.applyByHand();
    assert.equal(stock(s, 'c3'), 4);
    assert.equal(s.card('c3').codeByBase.matkasym, '00003');
  }
});

test('запись одна за раз: пока идёт загрузка, посылка ждёт следующего запуска', async () => {
  const s = await stand(cards());
  const { sent } = await s.exchange(world(), 'try');
  const [a, b] = await s.quiet(() => Promise.all([0, 1].map(() => s.feed.receive(s.state.feeds[0], Buffer.from(sent.body)))));
  assert.deepEqual([a.status, b.status], ['preview', 'busy']);
});

test('остаток без товара в 1С обмену не мешает', async () => {
  const s = await stand(cards());
  const w = world(); w.items.push({ code: null, name: null, path: [], qty: { [GP]: 5 }, deleted: true });
  const r = await s.exchange(w);
  assert.equal(r.status, 'preview', r.text);
  assert.match(runScript({ mode: 'check', world: w }).out, /без товара на «11\. Склад {2}ГП Маткасым Шаар»: 5/);
});

// ── Скрипт на сервере 1С ────────────────────────────────────────────────────

test('скрипт: проверка читает 1С, ничего не шлёт, пишет копию; в тексте ни одного запроса на запись', () => {
  const r = runScript({ mode: 'check', world: world(), settings: { 'Ключ сайта': '' } });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.requests.length, 0);
  assert.match(r.out, /Склад «11\. Склад {2}ГП Маткасым Шаар»: 210/);
  assert.equal(JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']).items.length, 21);
  assert.ok(r.queries.every(q => q.startsWith('ВЫБРАТЬ ')));
  assert.match(r.connects[0], /Pwd="p""1"/);
  assert.ok(!Object.entries(r.files).some(([f, t]) => f !== SETTINGS_FILE && t.includes('p"1')), 'пароль не попадает ни в журнал, ни в копию');
});

test('скрипт: первый запуск создаёт настройки; пустые поля и отказ 1С объясняет', () => {
  const first = runScript({ mode: 'check', settings: null });
  assert.equal(first.code, 0);
  assert.match(first.files[SETTINGS_FILE], /Пароль 1С = /);
  assert.match(first.out, /icacls .*FIRMA\\ivan & co:F/);
  assert.match(runScript({ mode: 'send', settings: { 'Ключ сайта': '' } }).out, /не заполнено: Ключ сайта/);
  const no = runScript({ mode: 'send', world: { items: [], refuse: { text: 'Неправильное имя или пароль', number: -2147352567 } } });
  assert.equal(no.code, 1);
  assert.match(no.out, /1С не пустила: Неправильное имя/);
});

test('скрипт: не все строки, нет счетов, нет подключения к 1С, меню', () => {
  const cut = runScript({ mode: 'send', world: { ...world(), cut: 3 } });
  assert.equal(cut.code, 1); assert.equal(cut.requests.length, 0);
  assert.match(cut.out, /не все строки/);
  assert.match(runScript({ mode: 'check', world: { ...world(), accounts: ['1611'] } }).out, /Не нашёл в 1С остатки/);
  assert.equal(runScript({ mode: 'check', noCom: true }).code, 32);
  assert.match(runScript({ mode: 'check', noCom: true, last: true }).out, /COMConnector/);
  assert.equal(runScript({ input: '1', world: world() }).code, 0);
  assert.equal(runScript({ input: 'х' }).code, 1);
  assert.equal(runScript({ mode: 'plan', settings: null, files: {} }).code, 0);
});

test('скрипт: сайт отказал или ответил чужой страницей — код ошибки', () => {
  const go = site => runScript({ mode: 'send', world: world(), site });
  assert.equal(go(() => ({ status: 401, headers: { 'X-Feed-Status': 'denied' }, body: 'Сайт не принял ключ' })).code, 1);
  assert.match(go(() => ({ status: 200, body: '<html>' })).out, /ответил непонятно/);
  assert.equal(go(() => ({ status: 200, headers: { 'X-Feed-Status': 'applied' }, body: 'ГОТОВО' })).code, 0);
});

test('скрипт: отказ 1С без текста — номер, библиотека, версии, причины; затем попытка 32-битной', () => {
  const pc = { dll: 'C:\\PF\\1cv8\\8.3.20.1\\bin\\comcntr.dll', version: '8.3.20.1', installed: ['8.3.20.1', '8.3.24.5'], server: '8.3.24.5' };
  const silent = { items: [], refuse: { text: '', number: -2147467259 } };
  const r = runScript({ mode: 'check', world: silent, pc });
  assert.equal(r.code, 41);
  for (const part of ['0x80004005', '64-битная', pc.dll, 'Её версия: 8.3.20.1', '8.3.20.1, 8.3.24.5', 'на этом компьютере: 8.3.24.5', 'не совпадает с версией сервера']) {
    assert.ok(r.out.includes(part), part + '\n' + r.out);
  }
  const x86 = runScript({ mode: 'check', world: silent, pc: { bits: 32 }, last: true, retry: true });
  assert.equal(x86.code, 1, 'второй раз не повторяем');
  assert.match(x86.out, /32-битная[^]*не указана[^]*Обычно это одно из четырёх/);
  assert.match(runScript({ mode: 'check', noCom: true, last: true, retry: true }).out, /32-битного подключения/);
  assert.equal(runScript({ input: '2', world: silent, settings: {} }).code, 42, 'пункт меню помнит код');
});

test('скрипт: 0x8002801D — команда regsvr32 с версией сервера 1С, без 32-битной попытки', () => {
  const dll = v => `C:\\Program Files\\1cv8\\${v}\\bin\\comcntr.dll`;
  const go = server => runScript({ mode: 'check', world: { items: [], refuse: { text: '', number: -2147319779 } }, pc: { dll: dll('8.3.25.1394'), version: '8.3.25.1394', server } });
  const r = go('');
  assert.equal(r.code, 1);
  assert.match(r.out, /0x8002801D/);
  assert.ok(r.out.includes(`regsvr32 "${dll('8.3.25.1394')}"`), r.out);
  assert.match(r.out, /подскажет тот, кто ведёт сервер/);
  assert.ok(go('8.3.17.1549').out.includes(`regsvr32 "${dll('8.3.17.1549')}"`));
});

test('скрипт: причины из текста 1С; пароль не выходит ни на экран, ни в журнал', () => {
  const say = (text, pass = 'Tайна77') => runScript({ mode: 'send', world: { items: [], refuse: { text, number: -2147352567 } }, settings: { 'Пароль 1С': pass } });
  for (const [text, hint, code] of [
    ['Идентификация пользователя не выполнена', /неверны пользователь или пароль/, 1],
    ['Внешнее соединение не разрешено для указанного пользователя 1С:Предприятия', /права «Внешнее соединение»/, 1],
    ['Недостаточно прав: внешнее соединение', /права «Внешнее соединение»/, 1],
    ['Информационная база не обнаружена', /Такой базы/, 1],
    ['Сервер 1С:Предприятия не обнаружен', /не отвечает/, 1],
    ['Версии клиента и сервера различаются', /regsvr32/, 43],
  ]) { const r = say(text); assert.match(r.out, hint); assert.equal(r.code, code, text); }
  const leak = say('Ошибка Srvr="s";Usr="u";Pwd="Tайна77"; и ещё Tайна77');
  assert.ok(!(leak.out + leak.files[DIR + 'log\\ostatki.log']).includes('Tайна77'), leak.out);
  const short = say('Версия 8.3.1.12, Pwd="1"; пароль 1.', '1');
  assert.match(short.out, /8\.3\.1\.12, Pwd=\*\*\*; пароль \*\*\*\./);
});

test('файл для сервера: один, латиницей, и для cmd, и для cscript; прежние настройки читаются', () => {
  const b = require('../1c/build').bundle();
  assert.ok(!/[^\x00-\x7f]/.test(b));
  assert.ok(!/[^\r]\n/.test(b), 'cmd нужны CRLF');
  assert.match(b, /^@if \(@X\)==\(@Y\) @end \/\*/);
  assert.equal(b.indexOf('*/'), b.indexOf('*/', b.indexOf('exit /b')), 'часть cmd не закрывает комментарий раньше времени');
  const old = 'Впишите значения\r\n\r\nСервер 1С = s\r\nБаза 1С = b\r\nПользователь 1С = u\r\nПароль 1С = \r\nСчета = 1611; 1620; 1640\r\nСклады = склад гп; склад сырья\r\nАдрес сайта = https://x.test\r\nБаза на сайте = matkasym\r\nКлюч сайта = \r\n';
  assert.equal(runScript({ mode: 'check', world: world(), settings: null, files: { [SETTINGS_FILE]: old } }).code, 0);
});

test('1С замолчала: одно сообщение за остановку, днём; пришла посылка — отсчёт заново', async () => {
  const s = await stand(cards());
  const H = 3600e3, f = s.state.feeds[0];
  const quiet = () => s.state.sent.filter(x => /не присылает остатки/.test(x)).length;
  const noon = new Date('2026-12-24T06:00:00Z');                       // 12:00 в Бишкеке
  const at = (d, h) => { f.heardAt = new Date(d.getTime() - h * H); f.silentAt = f.silentAt || null; };
  const check = d => s.quiet(() => s.feed.checkSilence(d));

  await s.exchange(world(), 'send');                                   // отправили руками — расписания ещё нет
  at(noon, 100); assert.equal(await check(noon), 0);

  const hourly = { settings: { 'Ключ сайта': s.key, 'Раз в сколько часов': '3' } };
  await s.exchange(world(), 'auto', hourly);
  assert.equal(f.everyHours, 3);
  at(noon, 6); assert.equal(await check(noon), 0, 'один пропуск — ещё не остановка');
  const night = new Date('2026-12-24T18:00:00Z');
  at(night, 8); assert.equal(await check(night), 0, 'ночью не пишем');
  at(noon, 8);
  s.state.telegramDown = true;  assert.equal(await check(noon), 0);
  s.state.telegramDown = false; assert.equal(await check(noon), 1, 'не дошло — повторяем');
  assert.equal(await check(new Date(noon.getTime() + H)), 0);
  assert.equal(quiet(), 1);
  at(new Date(), 8); assert.equal((await s.feed.overview())[0].silent, true);

  await s.exchange(world(), 'try');
  assert.ok(f.silentAt, 'проба тишину не прерывает');
  await s.exchange(world(), 'auto', hourly);
  assert.equal(f.silentAt, null);
  at(noon, 8); await check(noon);
  assert.equal(quiet(), 2, 'новая остановка — новое сообщение');
  f.silentAt = null; f.mode = 'off';
  assert.equal(await check(noon), 0, 'обмен выключен — не ждём');
});

const bishkek = (d, h, m = 0) => new Date(Date.UTC(2026, 11, d, h - 6, m));
const once  = { 'Время запуска': '09:00' };
const twice = { 'Время запуска': '09:00; 18:00' };
const DAY   = ['09:00', '11:00', '13:00', '15:00', '17:00', '18:30'];

test('раз в день: не пришла к сроку — сообщение в тот же день, одно', async () => {
  const s = await stand(cards()), f = s.state.feeds[0];
  const check = d => s.quiet(() => s.feed.checkSilence(d));
  await s.exchange(world(), 'auto', { settings: { 'Ключ сайта': s.key, ...once } });
  assert.deepEqual([...f.runAt], ['09:00']);
  const wait = f.awaitBy - Date.now();
  assert.ok(wait > 0 && wait <= 86400e3, 'ждём ближайшее 09:00');
  assert.equal((await s.feed.overview())[0].rhythm, 'каждый день в 09:00');

  f.heardAt = bishkek(24, 9, 5); f.awaitBy = bishkek(25, 9);
  assert.equal(await check(bishkek(25, 9, 40)), 0, 'час на ожидание 1С');
  assert.equal(await check(bishkek(25, 10, 5)), 1);
  assert.equal(await check(bishkek(25, 12)), 0);
  assert.match(s.state.sent.at(-1), /Должны приходить каждый день в 09:00\./);
  // Прислали руками: снова ждём только завтрашнего запуска
  f.heardAt = bishkek(25, 12, 30); f.silentAt = null;
  assert.equal(await check(bishkek(25, 20)), 0);
  assert.equal(await check(bishkek(26, 11)), 1);
  f.silentAt = null; f.heardAt = bishkek(25, 9, 5); f.awaitBy = bishkek(26, 9); f.mode = 'off';
  assert.equal(await check(bishkek(27, 12)), 0, 'обмен выключен');
});

test('утром и вечером: ночь — не тишина, пропущены оба запуска — сообщение', async () => {
  const s = await stand(cards()), f = s.state.feeds[0];
  const check = d => s.quiet(() => s.feed.checkSilence(d));
  await s.exchange(world(), 'auto', { settings: { 'Ключ сайта': s.key, ...twice } });
  const wait = f.awaitBy - Date.now();
  assert.ok(wait > 9 * 3600e3 && wait <= 24 * 3600e3, 'ждём второй запуск');
  f.heardAt = bishkek(24, 18, 5); f.awaitBy = bishkek(25, 18);
  assert.equal(await check(bishkek(25, 9)), 0);
  assert.equal(await check(bishkek(25, 18)), 0, 'пропущен один');
  assert.equal(await check(bishkek(25, 20)), 1, 'пропущены оба');
  assert.match(s.state.sent.at(-1), /Должны приходить каждый день в 09:00 и в 18:00\./);

  await s.exchange(world(), 'auto', { settings: { 'Ключ сайта': s.key, 'Раз в сколько часов': '6' } });
  assert.equal(f.runAt.length, 0); assert.equal(f.awaitBy, null);
  assert.equal((await s.feed.overview())[0].rhythm, 'раз в 6 ч');
});

test('каждые два часа в рабочее время: один пропуск и ночь — не тишина, два подряд — сообщение', async () => {
  const s = await stand(cards()), f = s.state.feeds[0];
  const check = d => s.quiet(() => s.feed.checkSilence(d));
  await s.exchange(world(), 'auto');                                   // без настройки
  assert.deepEqual([...f.runAt], DAY);
  assert.equal((await s.feed.overview())[0].rhythm, 'каждый день в 09:00, 11:00, 13:00, 15:00, 17:00 и в 18:30');
  // [последняя посылка, срок от скрипта, ещё молчим, уже пишем]
  for (const [heard, by, calm, alarm] of [
    [bishkek(24, 9, 3), bishkek(24, 13), bishkek(24, 13, 55), bishkek(24, 14, 5)],      // встала днём
    [bishkek(24, 17, 3), bishkek(25, 9), bishkek(25, 9, 55), bishkek(25, 10, 5)],
    [bishkek(24, 18, 33), bishkek(25, 11), bishkek(25, 11, 55), bishkek(25, 12, 5)],    // не проснулась утром
  ]) {
    Object.assign(f, { heardAt: heard, awaitBy: by, silentAt: null });
    assert.equal(await check(calm), 0); assert.equal(await check(alarm), 1); assert.equal(await check(alarm), 0);
  }
});

test('скрипт: срок ожидания — второй запуск вперёд, и через ночь тоже', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../1c/ostatki.js'), 'utf8');
  const awaitBy = new Function('iso', 'return ' + /function awaitBy[\s\S]*?\n}\n/.exec(src)[0])(t => [t.getDate(), t.getHours(), t.getMinutes()].join(' '));
  const at = (h, m) => awaitBy(DAY, new Date(2026, 11, 24, h, m));
  assert.deepEqual([at(9, 3), at(17, 3), at(18, 33), at(8, 0)], ['24 13 0', '25 9 0', '25 11 0', '24 11 0']);
});

test('скрипт: расписание по часам, без настройки — каждые два часа в рабочее время', () => {
  const plan = settings => { const r = runScript({ input: ['4', 'S\\o'], settings }); return { ...r, xml: r.files[DIR + 'raspisanie.xml'] || '' }; };
  const starts = r => [...r.xml.matchAll(/<CalendarTrigger><StartBoundary>\d{4}-\d\d-\d\dT(\d\d:\d\d):00<\/StartBoundary><Enabled>true<\/Enabled><ScheduleByDay><DaysInterval>1<\/DaysInterval><\/ScheduleByDay><\/CalendarTrigger>/g)].map(m => m[1]);
  const usual = plan({});
  assert.deepEqual(starts(usual), DAY);
  assert.deepEqual(starts(plan(once)), ['09:00']);
  assert.ok(!usual.xml.includes('<Repetition>') && usual.xml.includes('<BootTrigger>') && usual.xml.includes('<StartWhenAvailable>true<'));
  assert.match(usual.out, /каждый день в 09:00, 11:00, 13:00, 15:00, 17:00 и в 18:30 по часам этого компьютера, сейчас на них \d\d:\d\d/);
  assert.deepEqual(starts(plan(twice)), ['09:00', '18:00']);
  assert.deepEqual(starts(plan({ 'Время запуска': '19.30; 8:15;8:15', 'Раз в сколько часов': '3' })), ['08:15', '19:30'], 'время главнее часов');
  assert.equal(starts(plan({ 'Раз в сколько часов': '3' })).length, 0);
  for (const bad of ['утром', '25:00', '9', '09:60', ';']) { const r = plan({ 'Время запуска': bad }); assert.equal(r.code, 1, bad); assert.match(r.out, /пишется так: 09:00/); }
});

test('скрипт: без человека ждёт сервер 1С, но не при неверном пароле', () => {
  const refuse = (text, opt = {}) => runScript({ mode: 'auto', world: { items: [], refuse: { text, number: -2147352567 } }, ...opt });
  const down = refuse('Сервер 1С:Предприятия не обнаружен');
  assert.equal(down.connects.length, 5); assert.equal(down.code, 1);
  assert.equal(refuse('Идентификация пользователя не выполнена').connects.length, 1);
  assert.equal(refuse('', { last: true, retry: true }).connects.length, 1);
  assert.equal(refuse('').code, 44);
  assert.equal(runScript({ mode: 'send', world: { items: [], refuse: { text: 'Сервер 1С:Предприятия не обнаружен', number: 1 } } }).connects.length, 1, 'человека не держим');
});

test('скрипт: файл расписания — служебная запись, догоняет пропуск, без пароля; сам ничего не ставит', () => {
  const plan = (user, settings = {}) => runScript({ input: ['4', user], settings });
  const r = plan('SRV\\obmen & co', { 'Раз в сколько часов': '6' });
  assert.equal(r.code, 0, r.out);
  const xml = r.files[DIR + 'raspisanie.xml'];
  for (const part of ['<Interval>PT6H</Interval>', '<StartWhenAvailable>true<', '<BootTrigger>', '<Delay>PT10M<', 'IgnoreNew', 'LeastPrivilege', '<UserId>SRV\\obmen &amp; co<', '<Command>%windir%\\System32\\cmd.exe<', '<Arguments>/d /s /c ""D:\\Обмен &amp; сайт\\Остатки 1С\\ostatki.cmd" auto"<']) assert.ok(xml.includes(part), part);
  assert.ok(!xml.includes('p"1') && !xml.includes('ivan'), 'ни пароля, ни личной записи');
  assert.ok(r.out.includes('/RU "SRV\\obmen & co" /RP *'));
  assert.ok(!r.out.includes('RUN '), 'задание ставит администратор');
  assert.equal(r.connects.length + r.requests.length, 0);
  for (const bad of ['', 'obmen', 'NT AUTHORITY\\SYSTEM', 'a\\b" /X']) assert.equal(plan(bad).code, 1, bad);
  assert.match(plan('S\\o', { 'Раз в сколько часов': 'часто' }).out, /целым числом/);
});

test('скрипт: проверка называет права 1С по-настоящему найденным именам', () => {
  const r = runScript({ mode: 'check', world: world() });
  assert.match(r.out, /внешнее соединение; чтение регистра бухгалтерии Хозрасчетный; чтение плана счетов Хозрасчетный; чтение плана видов характеристик ВидыСубконтоХозрасчетные; чтение справочников Номенклатура и Склады/);
  assert.ok(r.files[DIR + 'log\\ostatki.log'].includes('Права отдельному'));
});

test('скрипт: всё держит в своей папке; нет прав на запись — говорит понятно', () => {
  const files = r => Object.keys(r.files);
  for (const o of [{ mode: 'check', world: world() }, { input: ['4', 'S\\o'] }, { mode: 'check', settings: null }]) {
    const r = runScript(o);
    assert.equal(r.code, 0, r.out);
    assert.ok(files(r).length && files(r).every(f => f.startsWith(DIR)), files(r).join());
    assert.ok(!/matkasym\\/i.test(r.out.replace(/SERVER\\matkasym-obmen/g, '')), r.out);
  }
  const ro = runScript({ mode: 'check', world: world(), readOnly: DIR });
  assert.equal(ro.code, 1); assert.match(ro.out, /нельзя записывать/);
  const noLog = runScript({ mode: 'send', world: world(), readOnly: DIR + 'log\\ostatki.log', site: () => ({ status: 200, headers: { 'X-Feed-Status': 'applied' }, body: 'ГОТОВО' }) });
  assert.equal(noLog.code, 0, 'из-за журнала обмен не встаёт');
  assert.equal(noLog.out.match(/Журнал не записан/g).length, 1);
});

test('скрипт: файл с паролем после переноса снова закрывает от других, расписание прав не трогает', () => {
  const go = (mode, inherited) => runScript({ mode, world: world(), inherited, site: () => ({ status: 200, headers: { 'X-Feed-Status': 'applied' }, body: '' }) }).out;
  assert.match(go('check', true), /RUN icacls "D:\\Обмен & сайт\\Остатки 1С\\nastroiki\.txt" \/inheritance:r/);
  assert.ok(!go('check', false).includes('nastroiki.txt"'), 'закрытый не трогаем');
  assert.ok(!go('auto', true).includes('RUN '));
});

// ── Единицы измерения ───────────────────────────────────────────────────────

test('единица идёт пятым полем как в 1С; без неё или без прав остатки проходят', () => {
  const w = world(4);
  ['лист', ' пог. м ', undefined, 'кг'].forEach((u, i) => { w.items[i].unit = u; });
  const go = (units, settings) => {
    const r = runScript({ mode: 'check', world: { ...w, units }, settings });
    assert.equal(r.code, 0, r.out);
    return { out: r.out, units: JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']).items.map(i => i[4]) };
  };
  const n = w.items.length, first = r => r.units.slice(0, 4);
  const usual = go();
  assert.deepEqual(first(usual), ['лист', 'пог. м', '', 'кг']);
  assert.equal(usual.units.length, n);
  assert.ok(usual.units.every(u => typeof u === 'string'));
  assert.match(usual.out, new RegExp(`Единицы измерения: есть у 3 товаров из ${n}, на наших складах у 3 из \\d+ \\(реквизит ЕдиницаИзмерения\\)`));
  assert.match(usual.out, /чтение Справочник\.КлассификаторЕдиницИзмерения/);

  assert.match(go({ fields: { ЕдиницаДляОтчетов: 'Справочник.ЕдиницыИзмерения', ЕдиницаИзмерения: '', БазоваяЕдиницаИзмерения: 'Справочник.КлассификаторЕдиницИзмерения' } }).out, /реквизит БазоваяЕдиницаИзмерения/);
  assert.deepEqual(first(go({ fields: { ЕдиницаИзмерения: '' } })), ['лист', 'пог. м', '', 'кг'], 'единица строкой');
  assert.match(go({ fields: { ЕдиницаХранения: '' } }, { 'Реквизит единицы': 'единицахранения' }).out, /реквизит ЕдиницаХранения/);

  const none = go({ fields: { ЕдиницаДляОтчетов: '' } }), denied = go({ denied: true });
  assert.match(none.out, /не прочитались.*похожие: ЕдиницаДляОтчетов/);
  assert.match(denied.out, /не прочитались.*Нарушение прав.*Проверьте права: чтение Справочник\.КлассификаторЕдиницИзмерения/);
  for (const r of [none, denied]) { assert.ok(r.units.every(u => u === '')); assert.match(r.out, /Копия для сверки/); }
});

test('у полных тёзок с разными единицами единица пустая', () => {
  const w = world(3);
  Object.assign(w.items[0], { unit: 'кг' });
  w.items.push({ ...w.items[0], unit: 'шт' }, { ...w.items[0], unit: 'кг' });
  const r = runScript({ mode: 'check', world: w });
  assert.equal(JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']).items[0][4], '');
});

test('сайту единица безразлична: без неё, с любой и с испорченной итог один', async () => {
  const results = [];
  for (const unit of [undefined, '', 'лист', 'x'.repeat(5000), 5, null, { a: 1 }]) {
    const s = await stand(cards());
    const { sent } = await s.exchange(world(), 'try');
    const b = JSON.parse(sent.body);
    b.items = b.items.map(i => (unit === undefined ? i.slice(0, 4) : [...i.slice(0, 4), unit]));
    const r = await s.quiet(() => s.feed.receive(s.state.feeds[0], Buffer.from(JSON.stringify(b))));
    await s.applyByHand();
    results.push(r.status + JSON.stringify(s.state.db.map(c => [c._id, c.stockByBase, c.codeByBase])));
  }
  assert.match(results[0], /^preview/);
  assert.equal(new Set(results).size, 1);
});

test('проверка подсказывает счёт склада, который на счетах из настроек пуст', () => {
  const go = (elsewhere, settings, mode = 'check') => runScript({ mode, world: { ...world(), elsewhere }, settings, site: () => ({ status: 200, headers: { 'X-Feed-Status': 'applied' }, body: '' }) });
  const TEN = '10.Склад трубопроката для продажи';
  const r = go([[TEN, '1622', 26113.5, 40], [TEN, '1641', 12, 2], ['Общежитие', '1750', 0, 3], [GP, '1622', 5, 1]]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Склад «10\.Склад трубопроката для продажи» пуст на счетах из настроек, но есть счёт 1622: 26113\.5 \(строк 40\), счёт 1641: 12 \(строк 2\)/);
  assert.ok(!r.out.includes('Общежитие') && !new RegExp(`«${GP}» пуст`).test(r.out));
  assert.ok(!r.out.includes('В настройках указан'));
  assert.deepEqual(JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']).warehouses, [GP, RAW], 'в посылку чужой счёт не попадает');

  assert.match(go([], { 'Склады': 'склад гп; склад сырья; трубопроката' }).out, /указан склад «трубопроката», но склада с таким названием/);
  const denied = go('Нарушение прав доступа');
  assert.equal(denied.code, 0); assert.match(denied.out, /на других счетах не прочитались.*Нарушение прав/);
  assert.ok(!go([[TEN, '1622', 1, 1]], {}, 'send').queries.some(q => q.includes(', , &Виды')), 'при отправке лишнего не спрашиваем');
});

test('склады по умолчанию: оба склада готовой продукции и сырьё, но не брак', () => {
  const file = runScript({ mode: 'check', settings: null }).files[SETTINGS_FILE];
  const line = /^Склады = (.+)/m.exec(file)[1].trim();
  const names = ['9,Склад ГП', '11. Склад  ГП Маткасым Шаар', '8. Склад сырья и комплектующих', 'Склад ГП БРАК', '10.Склад трубопроката для продажи'];
  const r = runScript({ mode: 'check', settings: { 'Склады': line }, world: { items: names.map((n, i) => ({ code: 'n' + i, name: 'Т' + i, path: ['А'], qty: { [n]: 1 } })) } });
  assert.deepEqual(JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']).warehouses, names.slice(0, 3));
});

// ── Make-in: вторая база со своей папкой, ключом и расписанием ──────────────

const OSN = '1 Основной склад', KOMM = 'Комерческий склад';     // с одной «м», как в самой 1С
const mk = (code, name, osn, komm = 0, extra = {}) => ({ code, name, path: ['Товары для дома', 'ЭКО МАНГАЛ'], qty: { [OSN]: osn, [KOMM]: komm }, ...extra });
const makeinWorld = (f = i => i + 1) => ({ items: Array.from({ length: 20 }, (_, i) => mk(`M${i}`, `Товар ${i}`, f(i), 2)) });
const makeinCards = () => Array.from({ length: 20 }, (_, i) => card(`c${i}`, `Товар ${i}`, { stockByBase: { makein: 1, matkasym: 100 + i } }));

test('Make-in: складываются два её склада, часть Matkasym цела, общий остаток — сумма', async () => {
  // Карточка с именем папки 1С: сумма раздела не должна на неё лечь
  const s = await stand([...makeinCards(), card('g', 'Эко мангал', { stockByBase: { makein: 0 } })], 'preview', 'makein');
  let r = await s.exchange(makeinWorld());
  assert.equal(r.status, 'preview', r.text);
  await s.applyByHand();
  const c = s.card('c5');
  assert.equal(c.stockByBase.makein, 8, '6 на основном + 2 на коммерческом');
  assert.equal(c.stockByBase.matkasym, 105);
  assert.equal(c.stock, 113);
  assert.equal(c.codeByBase.makein, 'M5'); assert.equal(c.codeByBase.matkasym, '');
  assert.equal(s.card('g').stock, 0, 'папка не стала товаром');

  await s.feed.setMode('makein', 'auto');
  const w = makeinWorld(i => i + 3); w.items[5].name = 'Переименован';
  r = await s.exchange(w);
  assert.equal(r.status, 'applied', r.text);
  assert.equal(s.card('c5').stockByBase.makein, 10, 'нашёлся по коду');
  assert.equal(s.card('c5').stockByBase.matkasym, 105);
});

test('Make-in: посылка даёт тот же итог, что её файл Excel', async () => {
  const xlsx = require('xlsx');
  const names = ['Плечики (4шт)', 'Стол, раскладной', 'Коврик «Эва» 50*80', 'Полка 3 шт', 'Сетка, м2'];
  const w = { items: names.map((n, i) => mk(`M${i}`, n, i * 700 + 0.9, i === 2 ? -4 : i)) };
  const db = () => names.map((n, i) => card(`c${i}`, n, { stockByBase: { makein: 9, matkasym: i } }));
  const s = await stand(db(), 'preview', 'makein');
  await s.exchange(w); await s.applyByHand();

  const byFile = makeStand(db(), undefined, { withFeed: true });
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([
    ['Товар', 'Код', OSN, KOMM, 'Итого'], ['', '', 'Остаток', 'Остаток', 'Остаток'],
    ...w.items.map(i => [`${i.name}, шт`, i.code, i.qty[OSN], i.qty[KOMM], 0])]), 'A');
  await byFile.quiet(() => byFile.sync.applyStockUpload(xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'makein', null, {}));
  const total = x => x.state.db.map(p => [p.fullName, p.stock, p.stockByBase, p.codeByBase.makein]);
  assert.deepEqual(total(s), total(byFile));
  assert.deepEqual(s.state.db.map(p => p.stockByBase.makein), [0, 701, 1400, 2103, 2804]);
});

test('Make-in: нет склада или лишний — остатки целы', async () => {
  const s = await stand(makeinCards(), 'preview', 'makein');
  const before = JSON.stringify(s.state.db);
  let r = await s.exchange({ items: [mk('M1', 'Товар 1', 5)].map(i => ({ ...i, qty: { [OSN]: 5 } })) });
  assert.equal(r.status, 'failed'); assert.match(r.text, /Не хватает нужного склада/);
  r = await s.exchange({ items: [...makeinWorld().items, { ...mk('M9', 'Сырьё', 0), qty: { '2 Основной склад сырья': 9 } }] });
  assert.equal(r.status, 'failed'); assert.match(r.text, /ровно два склада/);
  assert.equal(JSON.stringify(s.state.db), before);
});

test('две базы: ключ, режим и тишина у каждой свои', async () => {
  const s = await stand(cards());
  const other = await s.feed.newKey('makein');
  assert.ok(await s.feed.checkKey('makein', other));
  assert.equal(await s.feed.checkKey('makein', s.key), null);
  assert.equal(await s.feed.checkKey('matkasym', other), null);
  await s.exchange(world()); await s.applyByHand();
  await s.feed.setMode('matkasym', 'auto');
  await assert.rejects(s.feed.setMode('makein', 'auto'), /вручную/, 'посылка Matkasym доверия к Make-in не даёт');
  assert.deepEqual((await s.feed.overview()).map(f => [f.label, f.mode]), [['Matkasym', 'auto'], ['Make-in', 'preview'], ['Matkasym Трубы', 'preview']]);

  for (const f of s.state.feeds) Object.assign(f, { everyHours: 24, runAt: ['09:00'], heardAt: bishkek(24, 9, 5), awaitBy: bishkek(25, 9), silentAt: null });
  s.state.feeds.find(f => f.base === 'matkasym').awaitBy = bishkek(26, 9);
  assert.equal(await s.quiet(() => s.feed.checkSilence(bishkek(25, 11))), 1);
  assert.match(s.state.sent.at(-1), /остатки «Make-in»/);
});

test('ежедневное напоминание: Matkasym пришла сама, а забытый Make-in всё равно назван', async () => {
  const { remindText } = require('../lib/stockBot');
  const s = await stand(cards());
  const day = new Date(Date.now() - 3600e3);
  const stale = () => s.quiet(() => s.feed.staleToday(day));
  await s.exchange(world()); await s.applyByHand();
  assert.equal(await stale(), null, 'сама ничего не пишет — напоминаем по-старому');
  await s.feed.setMode('matkasym', 'auto');
  assert.deepEqual(await stale(), [{ label: 'Make-in', auto: false }]);
  assert.match(remindText(await stale()), /Make-in: пришлите выгрузку/);
  assert.ok(!/Matkasym/.test(remindText(await stale())));

  // Файл Make-in загрузили, а числа не изменились: в журнале остатков пусто, но загрузка была
  s.state.backups.push({ base: 'makein', createdAt: new Date() });
  assert.deepEqual(await stale(), []);

  s.state.backups.length = 0; s.state.runs.length = 0;
  assert.deepEqual(await stale(), [{ label: 'Matkasym', auto: true }, { label: 'Make-in', auto: false }]);
  s.state.feeds[0].silentAt = new Date();
  assert.deepEqual((await stale()).map(b => b.label), ['Make-in'], 'о тишине уже написали отдельно');
  assert.match(remindText(null), /Пришлите выгрузку из 1С/);
});

test('скрипт: у каждой базы своё задание Планировщика', () => {
  const plan = settings => runScript({ input: ['4', 'S\\o'], settings });
  assert.match(plan({}).out, /\/TN "Ostatki na sait" \/XML/);
  const r = plan({ ...MAKEIN, 'Время запуска': '09:15' });
  assert.match(r.out, /\/TN "Ostatki na sait makein" \/XML/);
  assert.match(r.files[DIR + 'raspisanie.xml'], /база makein\./);
  assert.match(r.files[DIR + 'raspisanie.xml'], /T09:15:00/);
  assert.equal(plan({ 'База на сайте': 'make-in" /X' }).code, 1);
});

test('скрипт: сайт занят соседней базой — без человека повторяет, человеку говорит сразу', () => {
  const go = (mode, busy) => { let n = 0; return runScript({ mode, world: world(), site: () => ({ status: 200, headers: { 'X-Feed-Status': n++ < busy ? 'busy' : 'applied' }, body: 'ответ' }) }); };
  const r = go('auto', 2);
  assert.equal(r.requests.length, 3); assert.equal(r.code, 0);
  const stuck = go('auto', 99);
  assert.equal(stuck.requests.length, 5); assert.equal(stuck.code, 1);
  assert.equal(go('send', 1).requests.length, 1);
});

// ── Трубы: склад 10 той же базы, свой счёт, своя посылка, ключ общий ────────

const TEN = '10.Склад трубопроката для продажи';
const tube = (code, name, m, extra = {}) => ({ code, name, unit: 'м', path: ['Полуфабрикаты/1622', 'Трубы собственного производства'], qty: { [TEN]: m }, ...extra });
const TUBES = [tube('0001', 'ПФ Труба Ф25*0,9мм', 26113.55), tube('0002', 'ПФ Труба Ф16*0,5мм', 100.4), tube('уу03', 'ПФ Труба Ф16*0,5мм пробный', 20.7),
  tube('0004', 'ПФ Профиль 31x15*0,9мм (полуовальный)', 60), tube('0005', 'ПФ Труба Ф12*1мм', 12), tube('00', 'ПФ Труба Ф8*1мм', 0)];
// На том же счёте числится и чужое: полуфабрикаты других складов в посылку попасть не должны
const HALF = { code: 'п1', name: 'ПФ Урна', path: ['Полуфабрикаты/1622'], qty: { [GP]: 40, [RAW]: 9 } };
const tubeWorld = (tubes = TUBES) => ({ ...world(), tubes: tubes.concat(HALF) });
const tubeCard = (id, name, m, extra = {}) => card(id, name, { set: 'dayar-tutuk', brand: 'matkasym-kyzmat', stockByBase: { tubes: m }, ...extra });
const tubeCards = () => [tubeCard('t25', 'ПФ Труба Ф25*0,9мм', 1), tubeCard('t16', 'Труба круглая 16×0,5', 500), tubeCard('o31', 'Труба овальная 31x15x0,9', 7),
  tubeCard('t19', 'Труба круглая 19×0,7', 90), tubeCard('u', 'Лазерная резка', 0)];

/** Скрипт шлёт две посылки — сайт принимает обе, каждую по своему адресу */
async function tubeStand(db = [...cards(), ...tubeCards()]) {
  const s = await stand(db);
  s.both = async (w, how = 'send') => {
    const got = [];
    const script = runScript({ mode: how, world: w, settings: { 'Ключ сайта': s.key, 'Склад труб': undefined }, site: q => { got.push(q); return { status: 200, headers: { 'X-Feed-Status': 'applied' }, body: '' }; } });
    const out = { script };
    for (const q of got) {
      const base = /stock-feed\/(\w+)/.exec(q.url)[1];
      const feed = await s.feed.checkKey(base, q.headers['x-feed-key']);
      out[base] = { ...await s.quiet(() => s.feed.receive(feed, Buffer.from(q.body), { dryRun: how === 'try' })), body: JSON.parse(q.body) };
    }
    return out;
  };
  s.applyTubes = async () => {
    const run = await s.feed.pendingRun(s.state.runs.filter(r => r.base === 'tubes').at(-1)._id);
    const r = await s.quiet(() => s.sync.applyStockUpload(run.file, 'tubes', { name: 'Владелец' }, {}));
    await s.feed.markApplied(run, { name: 'Владелец' }, r);
  };
  return s;
}
const meters = s => Object.fromEntries(['t25', 't16', 'o31', 't19'].map(id => [id, s.card(id).stockByBase.tubes]));

test('трубы: метры по размеру, одинаковые размеры сложены, кончившаяся в ноль, чужое не попало', async () => {
  const s = await tubeStand();
  const r = await s.both(tubeWorld());
  assert.deepEqual(r.tubes.body.warehouses, [TEN]);
  assert.deepEqual(r.tubes.body.items.map(i => i[1]), TUBES.slice(0, 5).map(t => t.name), 'только склад 10 и только с остатком');
  assert.ok(!('prices' in r.tubes.body), 'цены труб не идут');
  assert.equal(r.tubes.status, 'preview');
  assert.match(r.tubes.text, /трубопроката для продажи»: 26306\.65 м/);
  assert.match(r.tubes.text, /одного размера: 1/);
  assert.match(r.tubes.text, /Нет карточки на сайте: 1/, 'труба 12×1');
  await s.applyTubes();
  assert.deepEqual(meters(s), { t25: 26113, t16: 121, o31: 60, t19: 0 });
  assert.equal(s.card('t25').stock, 26113);
  assert.equal(s.card('t16').codeByBase.tubes, '0002', 'код той позиции, где метров больше');
  assert.equal(s.card('t16').codeByBase.matkasym, '');
  assert.equal(s.state.priceLogs.length, 0);

  // Теперь больше метров у второй позиции, но код карточки прежний и остаток тот же
  await s.feed.setMode('tubes', 'auto');
  const swapped = TUBES.map(t => ({ ...t, qty: { [TEN]: { '0002': 5, 'уу03': 200 }[t.code] ?? t.qty[TEN] } }));
  const next = await s.both(tubeWorld(swapped));
  assert.equal(next.tubes.status, 'applied', next.tubes.text);
  assert.equal(s.card('t16').stockByBase.tubes, 205);
  assert.equal(s.card('t16').codeByBase.tubes, '0002');
});

test('трубы не меняют посылку Matkasym: ни складов 8, 9 и 11, ни цен, ни карточек', async () => {
  const w = tubeWorld();
  w.items.push(it('900', 'Сушилка', 0, { qty: { '9,Склад ГП': 7.49, [GP]: 2 }, price: { Розничная: 900 } }));
  w.prices = { types: { Розничная: 'KGS' } };
  const body = settings => {
    const r = runScript({ mode: 'send', world: w, settings, site: () => ({ status: 200, headers: { 'X-Feed-Status': 'applied' }, body: '' }) });
    return { n: r.requests.length, first: { ...JSON.parse(r.requests[0].body), readAt: 0 } };
  };
  const off = body({ 'Склад труб': 'нет' }), on = body({ 'Склад труб': undefined });
  assert.deepEqual([off.n, on.n], [1, 2]);
  assert.deepEqual(on.first, off.first);
  assert.deepEqual(on.first.check.totals.length, 3);

  const s = await tubeStand(), before = tubeCards().map(c => c._id);
  await s.both(tubeWorld()); await s.applyTubes();
  assert.ok(s.state.db.filter(p => !before.includes(p._id)).every(p => p.stockByBase.tubes === 0 && p.stock === (p._id === 'k' ? 3 : 1)), 'посылка труб чужих карточек не касается');
});

test('трубы: ноль — это ноль, похожая по размеру новая труба прежний остаток не держит', async () => {
  const s = await tubeStand();
  // 25×0,9 кончилась, зато пришла 25×1,1, которой на сайте нет. Кода у карточки ещё нет, похоже только название
  s.state.feeds.push({ base: 'tubes', mode: 'auto', baseline: { at: new Date(), stocked: 5, warehouses: [TEN] } });
  const list = TUBES.map((t, i) => (i ? t : tube('уу06', 'ПФ Труба Ф25*1,1мм', 60)));
  s.card('t16').stockByBase.tubes = 120;
  const r = await s.both(tubeWorld(list));
  assert.equal(r.tubes.status, 'applied', r.tubes.text);
  assert.equal(s.card('t25').stockByBase.tubes, 0);
  assert.deepEqual(r.tubes.run.disputes, []);
});

test('трубы: одна позиция не в метрах — остальные проходят, её карточка прежняя, руками тоже', async () => {
  const s = await tubeStand();
  await s.both(tubeWorld()); await s.applyTubes();
  await s.feed.setMode('tubes', 'auto');
  const odd = TUBES.map((t, i) => (i === 3 ? { ...t, unit: 'шт', qty: { [TEN]: 11 } } : i === 0 ? { ...t, qty: { [TEN]: 26000 } } : t))
    .concat(tube('пр', 'Профтруба 40*40*0,9, L=530 мм (левая труба)', 40, { unit: 'шт' }));
  let r = await s.both(tubeWorld(odd));
  assert.equal(r.tubes.status, 'applied', r.tubes.text);
  assert.deepEqual(meters(s), { t25: 26000, t16: 121, o31: 60, t19: 0 }, 'овальная в штуках не стала ни 11, ни нулём');
  assert.match(r.tubes.text, /Не в метрах, не взяты, остаток на сайте прежний: 2\n {4}ПФ Профиль 31x15\*0,9мм \(полуовальный\): 11 шт/);
  assert.match(r.tubes.text, /Товаров с остатком в 1С: 4\n/);
  assert.match(r.script.out, /Не в метрах: ПФ Профиль 31x15\*0,9мм \(полуовальный\), 11 шт; Профтруба/);
  await s.feed.setMode('tubes', 'preview');
  s.card('o31').stockByBase.tubes = 55;
  await s.both(tubeWorld(odd)); await s.applyTubes();
  assert.equal(s.card('o31').stockByBase.tubes, 55, 'и при «Применить» прежний');
  // Тот же размер есть и в метрах: берём метры, штуки к ним не прибавляем
  await s.both(tubeWorld([...odd, tube('0009', 'ПФ Профиль 31x15*0,9мм полуовальный', 70)])); await s.applyTubes();
  assert.equal(s.card('o31').stockByBase.tubes, 70);
});

test('трубы: остаток без товара назван в проверке и в посылку не входит', () => {
  const w = tubeWorld([...TUBES, { code: null, name: null, path: [], qty: { [TEN]: 5070 } }]);
  const r = runScript({ mode: 'check', world: w, settings: { 'Склад труб': undefined } });
  assert.match(r.out, /продажи»: 26306\.65\n/);
  assert.match(r.out, /Не идёт, без товара на «10\.Склад трубопроката для продажи»: 5070/);
});

test('трубы: два склада или нет склада — остаются прежние, остальное проходит', async () => {
  const s = await tubeStand();
  await s.both(tubeWorld()); await s.applyTubes();
  await s.feed.setMode('tubes', 'auto');
  const kept = meters(s);
  let r;
  r = await s.both(tubeWorld([...TUBES, { ...TUBES[1], qty: { '12.Склад трубопроката брак': 5 } }]));
  assert.equal(r.tubes.status, 'failed'); assert.match(r.tubes.text, /ровно один склад.*«Склад труб»/);
  for (const w of [world(), { ...world(), tubes: 'Нарушение прав доступа' }, tubeWorld([])]) {
    r = await s.both(w);
    assert.equal(r.tubes, undefined);
    assert.equal(r.matkasym.status, 'preview');
    assert.match(r.script.out, /Трубы не прочитаны, остальным остаткам это не мешает/);
  }
  assert.deepEqual(meters(s), kept);
});

test('трубы: проверка показывает склад и кладёт отдельный файл, подсказка про счёт 1622 уходит', () => {
  const r = runScript({ mode: 'check', world: { ...tubeWorld(), elsewhere: [[TEN, '1622', 26306.65, 5], ['Цех', '1750', 3052, 1]] }, settings: { 'Склад труб': undefined } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Трубы, отдельной посылкой: счёт 1622\n {2}Склад «10\.Склад трубопроката для продажи»: 26306\.65\n {2}Позиций с остатком: 5, из них в метрах: 5/);
  assert.ok(!/«10[^»]*» пуст/.test(r.out)); assert.match(r.out, /«Цех» пуст/);
  assert.equal(JSON.parse(r.files[DIR + 'truby-iz-1c.json']).base, 'tubes');
  assert.ok(!JSON.parse(r.files[DIR + 'ostatki-iz-1c.json']).warehouses.includes(TEN));
  assert.equal(r.requests.length, 0);
  const makein = runScript({ mode: 'check', world: makeinWorld(), settings: { ...MAKEIN, 'Склад труб': undefined } });
  assert.ok(!/Трубы/.test(makein.out), 'у Make-in труб нет');
});

test('трубы: ключ общий, прежний сайт отвечает отказом — это не ошибка', async () => {
  const s = await tubeStand();
  assert.equal((await s.feed.checkKey('tubes', s.key)).base, 'tubes');
  assert.equal(await s.feed.checkKey('tubes', 'не тот'), null);
  await assert.rejects(s.feed.newKey('tubes'), /ключ «Matkasym»/);
  const o = (await s.feed.overview({ full: true })).find(f => f.base === 'tubes');
  assert.deepEqual([o.hasKey, o.keyOf, o.hasPrices], [true, 'Matkasym', false]);

  const site = tubes => q => ({ status: 200, headers: { 'X-Feed-Status': /tubes/.test(q.url) ? tubes : 'applied' }, body: 'ответ' });
  const go = tubes => runScript({ mode: 'send', world: tubeWorld(), settings: { 'Склад труб': undefined }, site: site(tubes) });
  assert.equal(go('denied').code, 0); assert.match(go('denied').out, /Трубы сайт пока не принимает/);
  assert.equal(go('failed').code, 1);
});

test('трубы: сервер замолчал — одно сообщение; молчат только трубы — о них; каждый день файл не просим', async () => {
  const s = await tubeStand();
  await s.both(tubeWorld());
  const all = () => s.state.feeds.forEach(f => Object.assign(f, { everyHours: 24, runAt: ['09:00'], heardAt: bishkek(24, 9, 5), awaitBy: bishkek(25, 9), silentAt: null }));
  all();
  assert.equal(await s.quiet(() => s.feed.checkSilence(bishkek(25, 11))), 1);
  assert.match(s.state.sent.at(-1), /остатки «Matkasym»/);
  all();
  Object.assign(s.state.feeds.find(f => f.base === 'matkasym'), { heardAt: bishkek(25, 9, 5), awaitBy: bishkek(26, 9) });
  assert.equal(await s.quiet(() => s.feed.checkSilence(bishkek(25, 11))), 1);
  assert.match(s.state.sent.at(-1), /остатки «Matkasym Трубы»/);

  s.state.feeds.forEach(f => { f.silentAt = null; f.mode = f.base === 'matkasym' ? 'auto' : 'preview'; });
  s.state.runs.length = 0;
  const labels = async () => (await s.quiet(() => s.feed.staleToday(new Date(Date.now() - 3600e3)))).map(b => b.label);
  assert.deepEqual(await labels(), ['Matkasym', 'Make-in']);
  s.state.feeds.find(f => f.base === 'tubes').mode = 'auto';
  assert.deepEqual(await labels(), ['Matkasym', 'Make-in', 'Matkasym Трубы']);
});

test('похожих строк несколько: спор не меняется от порядка строк в 1С, остаток прежний, пишем один раз', async () => {
  const s = await stand([...cards(), card('щ', 'Электрощит этажный', { stockByBase: { matkasym: 1 }, inBase: { matkasym: true } })]);
  const sizes = ['950х820х150 (4)', '900х900х150 (4)', '800х870х150 (4)'].map((n, i) => it(`Щ${i}`, `Электрощит этажный ${n}`, 0));
  const w = list => { const x = world(); return { ...x, items: [...x.items, ...list] }; };
  await s.exchange(w(sizes));
  await s.applyByHand();
  s.card('щ').stockByBase.matkasym = 1; s.card('щ').inBase.matkasym = true;
  await s.feed.setMode('matkasym', 'auto', { name: 'Владелец' });
  const a = await s.exchange(w(sizes)), b = await s.exchange(w([...sizes].reverse()));
  assert.equal(stock(s, 'щ'), 1);
  assert.deepEqual(b.run.disputes, a.run.disputes);
  assert.match(b.run.disputes[0], /похожих строк в 1С несколько/);
});
