// Отчёты по рекламе: разбор файла, расчёты и доступ. Все цифры и названия здесь выдуманы, настоящих в репозитории нет.
// Запуск: node --test server/tests/adReports.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs     = require('fs');
const path   = require('path');
process.env.JWT_SECRET = 'test';
const express = require('express');
const jwt     = require('jsonwebtoken');

let saved = [];
const q = list => { let v = list; const o = { sort: () => o, select: () => o, skip: n => { v = v.slice(n); return o; }, lean: async () => v }; return o; };
const AdReport = {
  findOne: f => { const o = { sort: () => o, lean: async () => saved.filter(r => r.brand === f.brand).at(-1) || null }; return o; },
  find: f => q(saved.filter(r => r.brand === f.brand).reverse()),
  create: async d => { saved.push(JSON.parse(JSON.stringify({ ...d, _id: 'r' + saved.length }))); },
  deleteMany: async f => { saved = saved.filter(r => !f._id.$in.includes(r._id)); },
};
// Автообновление проверяет adSync.test.js, здесь — только доступ и выбор между ним и файлом
const auto = { on: false, views: new Map(), rules: null, picked: [] };
const sync = { status: async owner => ({ on: auto.on, v: {}, ...(owner ? { setup: { keys: 'подробности' } } : {}) }), views: async () => auto.views, tick() {}, setRules: async r => { auto.rules = r; }, pick: async (...a) => { auto.picked.push(a); } };
const models = { '../lib/adSync': sync, '../models/User': { findById: id => ({ select: async () => (id === 'нет' ? null : { _id: id, role: id, name: id }) }) }, '../models/AdReport': AdReport };
const load = Module._load;
Module._load = (id, parent, main) => (id in models ? models[id] : load(id, parent, main));
const lib = require('../lib/adReports');
const routes = require('../routes/adReports');
Module._load = load;
const { ADMIN_ROLES, AD_REPORT_ROLES } = require('../middleware/auth');

const FILE = (over = {}) => ({
  report: 'shaar', asOf: '2020-03-03T18:00+06:00',
  days: 'date,ad,people,spent_usd,complete,reach,views3s,thruplay,wa_clicks\n2020-03-01,№1 Лейка,4,2.00,yes,100,50,10,8\n2020-03-02,№1 Лейка,1,3.00,yes,200,60,20,5\n2020-03-01,№2 Ведро,0,1.50,yes,40,20,5,1\n2020-03-03,№3 Грабли,2,"1,10",no,70,30,8,4\n',
  crm: 'ad,status,about,decision,advice\n№1 Лейка,active,"Идёт, весь город",Работает хорошо,"Сказали ""да"""\n№2 Ведро,off,,Выключили,\n№3 Грабли,active,,Ждём,\n',
  bitrix: 'date,stage,deals\n2020-03-01,Новое,9\n2020-03-03,Новое,2\n2020-03-03,В работе,3\n',
  bitrixads: 'date,kind,from,deals\n2020-03-01,реклама,№1 Лейка,2\n2020-03-02,реклама,№1 Лейка,1\n2020-03-03,"реклама, ролик не виден","№1 или №2, не видно какой",1\n2020-03-03,"реклама, ролик не виден","№1 или №3, не видно какой",1\n2020-03-03,другое,Звонки,7\n',
  result: 'from,deals,closed,open,sold,sold_som,sold_nosum\n№1 Лейка,3,1,1,1,1500,0\n"№1 или №2, не видно какой",1,1,0,0,,\n"№1 или №3, не видно какой",1,0,1,0,,\n',
  sales: 'date,from,sold,sold_som,sold_nosum\n2020-03-04,№1 Лейка,1,1500,0\n',
  losses: 'step,n,reason,proof\nЗакрыли без продажи,2,Не ответил,записано\nЧто сделать первым,,Позвонить,\n',
  notes: [{ date: '2020-03-01', doing: 'старое', ask: '' }, { date: '2020-03-03', doing: 'раз|два', ask: 'решить| ' }],
  ads: [{ ad: '№1 Лейка', title: 'Лейка садовая', url: 'https://www.instagram.com/x/reel/Ab_1-c/', cover: 'data:image/jpeg;base64,AAAA' }],
  ...over,
});
const view = over => lib.build(lib.read(JSON.stringify(FILE(over))).data);

test('итоги, дни и ролики считаются из строк', () => {
  const v = view();
  assert.deepEqual(v.total, { spent: 7.6, people: 7, cost: 1.09, reach: 410, clicks: 18, deals: 5, sold: 1, sales: { sold: 1, som: 1500, noSum: 0 } });
  assert.deepEqual([v.lastDay, v.today], [{ date: '2020-03-02', spent: 3, people: 1, cost: 3 }, { date: '2020-03-03', spent: 1.1, people: 2, cost: 0.55 }]);
  const a = v.ads[0];
  assert.deepEqual([a.title, a.people, a.spent, a.cost, a.deals, a.unseen, a.maybe, a.closed, a.open, a.sold, a.cheapDays, a.fullDays, a.advice], ['Лейка садовая', 5, 5, 1, 3, 2, 2, 1, 1, 1, 1, 2, 'Сказали "да"']);
  assert.deepEqual(a.days.map(d => d.deals), [2, 1]);
  assert.equal(v.ads[1].cost, null, 'никто не написал — цены нет, а не ноль');
  assert.deepEqual([v.ads[1].deals, v.ads[1].unseen, v.ads[1].days[0].deals], [null, null, null], 'о ролике ни одной сделки — «не видно», а не ноль');
  assert.deepEqual([v.since, v.until], ['2020-03-01', '2020-03-03']);
});

test('сумма продаж: ноль, часть без суммы и совсем без суммы — разные вещи', () => {
  const of = (rows, head = 'from,deals,closed,open,sold,sold_som,sold_nosum') => view({ result: `${head}\n${rows}\n` });
  const v = of('№1 Лейка,3,0,0,3,900.5,1\n№2 Ведро,2,0,0,2,,2\n№3 Грабли,1,1,0,0,0,0');
  assert.deepEqual(v.sales.map(s => [s.from, s.sold, s.som, s.noSum]), [['№1 Лейка', 3, 900.5, 1], ['№2 Ведро', 2, 0, 2], ['№3 Грабли', 0, 0, 0]]);
  assert.deepEqual(v.total.sales, { sold: 5, som: 900.5, noSum: 3 });
  assert.deepEqual(v.ads.map(a => a.sales.som), [900.5, 0, 0]);
  assert.deepEqual(of('№1 Лейка,1,0,0,1', 'from,deals,closed,open,sold').total.sales, { sold: 1, som: 0, noSum: 1 }, 'старый файл без сумм — «не заполнена»');
  assert.equal(view({ result: undefined }).total.sales, null);
  const w = over => lib.warnings(lib.read(JSON.stringify(FILE({ result: over }))).data).join('\n');
  assert.match(w('from,deals,closed,open,sold,sold_som,sold_nosum\n№1 Лейка,3,1,1,1,500,1'), /сумма продаж не сходится/);
});

test('любой период складывается из дней, всё время совпадает с общим итогом', async () => {
  const { readPeriod, writePeriod, countPeriod, daysOf } = await import('../../client/src/pages/admin/adReportPeriod.mjs');
  const v = view(), at = (text, today = '2020-03-03') => countPeriod(v, readPeriod(text, today));
  const all = at('all'), { sold, ...total } = v.total;
  assert.deepEqual(all.total, total); assert.deepEqual(all.sales, v.sales);
  for (const side of ['on', 'off']) { const { sales, ...s } = all.split[side]; assert.deepEqual(s, v.split[side]); }
  assert.deepEqual([all.split.unknown, all.split.from], [v.split.unknown, v.split.from]);
  assert.deepEqual(all.ads.map(x => [x.n.people, x.n.spent, x.n.cost, x.n.deals, x.n.sales]), v.ads.map(a => [a.people, a.spent, a.cost, a.deals, a.sales]));
  // Сумма дней равна общему, день продажи без рекламы не теряется
  assert.deepEqual(all.days.map(d => d.date), ['2020-03-04', '2020-03-03', '2020-03-02', '2020-03-01']);
  for (const k of ['spent', 'people', 'deals']) assert.equal(+all.days.reduce((s, d) => s + d[k], 0).toFixed(2), v.total[k]);
  assert.equal(all.days.reduce((s, d) => s + d.sales.som, 0), 1500);
  const one = at('2020-03-01');
  assert.deepEqual(one.total, { spent: 3.5, people: 4, cost: 0.88, deals: 2, sales: { sold: 0, som: 0, noSum: 0 }, reach: 140, clicks: 9 });
  assert.deepEqual([one.ads.map(x => x.a.ad), one.ads[1].n.deals], [['№1 Лейка', '№2 Ведро'], null], '«не видно» остаётся и за день');
  assert.deepEqual([at('today').total.people, at('yesterday').total.people, at('today').days[0].open], [2, 1, true]);
  assert.deepEqual(at('2020-03-04').ads.map(x => [x.n.people, x.n.cost, x.n.sales.som]), [[0, null, 1500]]);
  assert.equal(at('today', '2020-03-09').empty, true, 'сегодня — настоящее сегодня, а не последний день в файле');
  assert.deepEqual([readPeriod('2020-03-05_2020-03-01', ''), readPeriod('чушь', '').key, readPeriod('2020-13-45', '').key], [{ key: 'days', from: '2020-03-01', to: '2020-03-05' }, 'all', 'all']);
  assert.deepEqual([writePeriod('2020-03-05', '2020-03-01'), writePeriod('2020-03-05'), daysOf(v).length], ['2020-03-01_2020-03-05', '2020-03-05', 4]);
  // Продажи по дням не загружены: общая сумма есть, за день её не выдумываем
  const old = view({ sales: undefined }), day = countPeriod(old, readPeriod('2020-03-01', ''));
  assert.deepEqual([old.salesByDay, countPeriod(old, readPeriod('', '')).total.sales.som, day.total.sales, day.sales], [false, 1500, null, []]);
  assert.ok(countPeriod(old, readPeriod('', '')).days.every(d => d.sales === null), 'общую сумму в каждый день не пишем');
  assert.match(lib.warnings(lib.read(JSON.stringify(FILE({ sales: 'date,from,sold,sold_som\n2020-03-04,№1 Лейка,1,900\n' }))).data).join(), /№1 Лейка: продажи по дням не складываются/);
});

test('все продажи: любой период, автоповтор отдельно, после дня съёмки — не ноль', async () => {
  const { readPeriod, countWon, daysOf } = await import('../../client/src/pages/admin/adReportPeriod.mjs');
  const won = 'date,sold,sold_som,sold_nosum,repeat,repeat_som,note\n2020-03-01,2,700.5,1,1,500,Крупная\n2020-03-02,1,500,0,1,500\n2020-03-04,3,2000,0,,\n';
  const v = view({ won, wonNote: 'Пояснение' }), at = (t, vv = v) => countWon(vv, readPeriod(t, '2020-03-04'), '2020-03-04');
  assert.deepEqual([at('all').sold, at('all').som, at('all').noSum, at('all').repeat, at('all').repeatSom, at('all').note], [6, 3200.5, 1, 2, 1000, 'Пояснение Крупная']);
  assert.equal(at('today').note, 'Пояснение', 'пояснение к дню видно только с этим днём');
  assert.deepEqual([at('today').som, at('yesterday').sold, at('2020-03-01_2020-03-02').days.map(d => d.date)], [2000, 0, ['2020-03-02', '2020-03-01']]);
  assert.equal(at('2020-03-05'), null); assert.equal(at('all', view()), null, 'старый файл без всех продаж');
  assert.ok(daysOf(view({ won: 'date,sold,sold_som,sold_nosum\n2020-03-09,1,1,0\n' })).includes('2020-03-09'));
  const w = lib.warnings(lib.read(JSON.stringify(FILE({ won: 'date,sold,sold_som,sold_nosum\n2020-03-04,1,10,0\n' }))).data).join();
  assert.match(w, /2020-03-04: с рекламы продано больше, чем всего/);
});

test('месяц: шесть цифр в сомах, путь клиента сходится, без данных — не ноль', async () => {
  const { pickMonth } = await import('../../client/src/pages/admin/adReportPeriod.mjs');
  const leads = 'date,from,deals,fresh,closed,open,sold,sold_som,sold_nosum\n2020-03-01,№1 Лейка,2,0,1,0,1,1500,0\n2020-03-02,№1 Лейка,1,0,1,0,0,0,0\n2020-03-03,№3 Грабли,2,1,0,2,0,0,0\n';
  const months = 'month,rate,rate_date,note\n2020-03,"70,5",2020-03-03,С первого числа\n', steps = 'month,step,why,todo\n2020-03,worked,Не записано,Ответить\n';
  const v = view({ leads, months, steps }), m = v.months[0];
  assert.equal(v.months.length, 1);
  assert.deepEqual([m.month, m.from, m.usd, m.spent, m.leads, m.worked, m.sold, m.som, m.noSum, m.cost, m.rateDate], ['2020-03', '2020-03-01', 7.6, 536, 5, 4, 1, 1500, 0, 107, '2020-03-03']);
  assert.deepEqual(m.path.map(p => [p.key, p.n, p.gone]), [['clicks', 18, null], ['wrote', 7, 11], ['bitrix', 5, 2], ['worked', 4, 1], ['sold', 1, 2]]);
  assert.deepEqual([m.path[3].why, m.path[3].todo, m.path[2].why, m.path[4].open], ['Не записано', 'Ответить', '', 1]);
  assert.equal(m.path[3].n, m.path[4].n + m.path[4].gone + m.path[4].open, 'обработанные = купили, закрыты и в работе');
  // Нет таблиц — неизвестно, а не ноль
  const old = view().months[0];
  assert.deepEqual([old.spent, old.leads, old.worked, old.sold, old.som, old.cost, old.path.length], [null, null, null, null, null, null, 2]);
  const two = [{ month: '2020-02' }, { month: '2020-03' }];
  assert.deepEqual([pickMonth(two, null, '2020-03-09'), pickMonth(two, '2020-02', '2020-03-09'), pickMonth(two, null, '2020-04-01'), pickMonth([], null, '2020-04-01')], [two[1], two[0], two[1], null]);
  const w = over => lib.warnings(lib.read(JSON.stringify(FILE({ leads, months, steps, ...over }))).data).join('\n');
  assert.equal(w({}), '');
  assert.match(w({ months: undefined }), /2020-03: нет курса/);
  assert.match(w({ leads: leads.replace('№3 Грабли,2,1,0,2', '№3 Грабли,3,1,0,2') }), /не складываются[\s\S]*лидов в месяце 6, а сделок с рекламы 5/);
  assert.match(w({ steps: 'month,step,why\n2020-03,чушь,Текст\n' }), /шаг «чушь» не показывается/);
  assert.throws(() => view({ leads, months: 'month,rate,rate_date\n2020-13,70,2020-03-03\n' }), /не месяц/);
});

test('путь клиента, причины и заметки', () => {
  const v = view();
  assert.deepEqual(v.path.map(p => [p.n, p.gone]), [[18, null], [7, 11], [5, 2], [2, 2], [1, null]]);
  assert.deepEqual([v.losses.length, v.losses[0].n, v.todo], [1, 2, ['Позвонить']]);
  assert.deepEqual([v.note.doing, v.note.ask, v.history.length], [['раз', 'два'], ['решить'], 1]);
  assert.deepEqual([v.stages.date, v.stages.total, v.sources.all], ['2020-03-03', 5, 12]);
});

test('сделка без ролика попадает в группу, только если все возможные ролики в одной', () => {
  const s = view().split;
  assert.deepEqual([s.on.deals, s.off.deals, s.unknown, s.from], [4, 0, 1, ['№1 или №2, не видно какой']]);
});

test('без кнопки WhatsApp и без Битрикса отчёт остаётся целым', () => {
  const v = view({ days: 'date,ad,people,spent_usd,complete\n2020-03-01,№1 Лейка,4,2,yes', bitrix: undefined, bitrixads: undefined, result: undefined, losses: undefined, notes: undefined, ads: undefined });
  assert.deepEqual([v.total.reach, v.total.clicks, v.total.deals, v.path.length, v.note, v.ads[0].deals], [null, null, null, 1, null, null]);
});

test('плохой файл не проходит и говорит почему', () => {
  const no = (over, re) => assert.throws(() => lib.read(JSON.stringify(FILE(over))), re);
  assert.throws(() => lib.read('привет'), /не файл отчёта/);
  no({ report: 'constructor' }, /SHAAR, KYZMAT или HOME/);
  no({ asOf: '2020-03-03' }, /на какое время/);
  no({ asOf: '2999-01-01T10:00Z' }, /в будущем/);
  no({ days: '' }, /цифры по дням/);
  no({ days: 'date,ad,people,spent_usd,complete\n2020-02-31,а,1,1,yes' }, /не дата/);
  no({ days: 'date,ad,people,spent_usd,complete\n2020-02-01,а,-1,1,yes' }, /не число/);
  no({ days: 'date,ad,people,spent_usd,complete\n2020-02-01,а,1,1,yes\n2020-02-01,а,1,1,yes' }, /дважды/);
  no({ ads: [{ ad: 'а', url: 'javascript:alert(1)' }] }, /не в Instagram/);
  no({ ads: [{ ad: 'а', cover: 'https://x/y.jpg' }] }, /обложка/);
});

test('несходство внутри файла видно до записи', () => {
  assert.deepEqual(lib.warnings(lib.read(JSON.stringify(FILE())).data), []);
  const w = lib.warnings(lib.read(JSON.stringify(FILE({ result: 'from,deals,closed,open,sold\n№1 Лейка,4,1,1,1\n' }))).data).join('\n');
  assert.match(w, /сделок по дням 3, а в итоге 4/); assert.match(w, /не складываются в 4/);
});

let url, server;
test.before(async () => {
  const app = express(); app.use(express.json()); app.use('/r', routes); app.use((err, req, res, next) => res.status(err.status || 500).json({}));
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  url = `http://127.0.0.1:${server.address().port}/r`;
});
test.after(() => server.close());
const ask = async (role, method, p = '', body) => {
  const r = await fetch(url + p, { method, headers: { 'Content-Type': 'application/octet-stream', ...(role ? { Authorization: `Bearer ${jwt.sign({ id: role }, 'test')}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, cache: r.headers.get('cache-control'), json: await r.json() };
};

test('отчёты смотрят владелец и дизайнер, загружает только владелец', async () => {
  saved = []; await ask('owner', 'POST', '', FILE());
  const others = [...ADMIN_ROLES.filter(r => !['owner', 'designer'].includes(r)), 'user', 'agent', 'banned'];
  assert.ok(others.length >= 8);
  for (const role of others) {
    for (const [m, p, b] of [['GET', ''], ['POST', '', FILE()], ['POST', '?dryRun=1', FILE()]]) {
      const r = await ask(role, m, p, b);
      assert.equal(r.status, 403, `${role} ${m}${p}`); assert.ok(!JSON.stringify(r.json).includes('Лейка'));
    }
  }
  for (const p of ['', '?dryRun=1']) assert.equal((await ask('designer', 'POST', p, FILE())).status, 403, `дизайнер не загружает ${p}`);
  assert.deepEqual((await ask('designer', 'GET')).json, (await ask('owner', 'GET')).json, 'дизайнер видит то же, что владелец');
  assert.equal((await ask(null, 'GET')).status, 401); assert.equal((await ask('нет', 'GET')).status, 401);
  assert.equal(saved.length, 1);
  const ok = await ask('owner', 'GET');
  assert.deepEqual([ok.status, ok.cache, ok.json.map(r => [r.label, !!r.view])], [200, 'private, no-store', [['SHAAR', true], ['KYZMAT', false], ['HOME', false]]]);
});

test('автообновление: дизайнер видит свежесть без подробностей о ключах, решает и сравнивает только владелец', async () => {
  saved = []; await ask('owner', 'POST', '', FILE());
  assert.deepEqual([(await ask('designer', 'GET', '/live')).json.setup, (await ask('owner', 'GET', '/live')).json.setup.keys], [undefined, 'подробности']);
  for (const role of ['editor', 'warehouse', 'user']) assert.equal((await ask(role, 'GET', '/live')).status, 403);
  assert.deepEqual([(await ask('designer', 'GET', '/check')).status, (await ask('owner', 'GET', '/check')).status], [403, 200]);
  const RULES = { kind: 'ad-rules', since: '2020-03-01', accounts: ['1'], ads: { 5: 'S|№1 Лейка' } };
  assert.equal((await ask('designer', 'POST', '', RULES)).status, 403);
  assert.deepEqual([(await ask('owner', 'POST', '?dryRun=1', RULES)).json.ads, auto.rules], [1, null]);
  assert.equal((await ask('owner', 'POST', '', { ...RULES, since: 'x' })).status, 400); await ask('owner', 'POST', '', RULES);
  assert.deepEqual([auto.rules.since, saved.length], ['2020-03-01', 1], 'правила — не отчёт, цифры на месте');
  auto.on = true; auto.views = new Map([['shaar', { at: '2020-03-09T00:00:00Z', view: { auto: 1 } }]]);
  const r = (await ask('designer', 'GET')).json[0]; assert.deepEqual([r.auto, r.asOf, r.view], [true, '2020-03-09T00:00:00Z', { auto: 1 }]);
  auto.on = false; assert.equal((await ask('designer', 'GET')).json[0].auto, undefined);
});

test('проверка ничего не пишет; запись хранит прошлые обложки и не даёт откатиться назад', async () => {
  saved = [];
  const dry = await ask('owner', 'POST', '?dryRun=1', FILE());
  assert.deepEqual([dry.status, dry.json.was, dry.json.now.people, saved.length], [200, null, 7, 0]);
  await ask('owner', 'POST', '', FILE());
  const next = await ask('owner', 'POST', '', FILE({ asOf: '2020-03-04T10:00+06:00', ads: undefined }));
  assert.deepEqual([next.status, next.json.was.people], [200, 7]);
  assert.equal((await ask('owner', 'GET')).json[0].view.ads[0].cover, 'data:image/jpeg;base64,AAAA');
  const old = await ask('owner', 'POST', '', FILE());
  assert.deepEqual([old.status, old.json.error], [400, 'На сайте уже более свежие цифры']);
  assert.equal((await ask('owner', 'POST', '', { report: 'shaar' })).status, 400);
  for (let i = 10; i < 25; i++) await ask('owner', 'POST', '', FILE({ asOf: `2020-04-${i}T10:00Z` }));
  assert.equal(saved.length, 10);
  assert.equal((await ask('owner', 'POST', '', FILE({ asOf: '2020-05-01T10:00Z', pad: 'x'.repeat(150e3) }))).status, 200, 'больше 100 КБ проходит');
});

test('роли в админке те же, маршрут стоит до общего /api/admin', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
  assert.deepEqual(eval(read('client/src/constants/roles.js').match(/AD_REPORT_ROLES = (\[.*?\])/)[1]), AD_REPORT_ROLES);
  assert.deepEqual(AD_REPORT_ROLES, ['owner', 'designer']);
  const s = read('server/index.js');
  assert.ok(s.indexOf("'/api/admin/ad-reports'") > 0 && s.indexOf("'/api/admin/ad-reports'") < s.indexOf("app.use('/api/admin',"));
});
