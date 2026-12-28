// Автообновление «Рекламы»: Битрикс, Meta и база подменены памятью, пакеты не нужны. Все цифры, ролики, ссылки
// и переписка выдуманы, настоящих в репозитории нет. Запуск: node --test server/tests/adSync.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
process.env.JWT_SECRET = 'test';

/* База в памяти: ровно то, чем пользуется lib/adSync */
const get = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
const put = (o, p, v) => { const ks = p.split('.'), l = ks.pop(); let x = o; for (const k of ks) x = x[k] ??= {}; if (v === undefined) delete x[l]; else x[l] = v; };
const num = v => (v instanceof Date ? +v : v);
const OPS = { $gte: (x, v) => num(x) >= num(v), $lte: (x, v) => x != null && num(x) <= num(v), $lt: (x, v) => x != null && num(x) < num(v), $ne: (x, v) => (v === null ? x != null : x !== v), $in: (x, v) => v.includes(x), $nin: (x, v) => !v.includes(x ?? null), $exists: (x, v) => (x !== undefined) === v, $size: (x, v) => (x || []).length === v };
const fits = (d, f) => Object.entries(f).every(([k, v]) => { if (k === '$or') return v.some(y => fits(d, y)); const x = get(d, k); if (v instanceof RegExp) return v.test(x || ''); if (v === null) return x == null; if (v && typeof v === 'object' && !(v instanceof Date)) return Object.entries(v).every(([op, y]) => OPS[op](x, y)); return num(x) === num(v); });
function table(defaults = {}) {
  const rows = new Map(), copy = v => structuredClone(v);
  const q = list => { const o = { sort: s => { const [k, dir] = Object.entries(s)[0]; list.sort((a, b) => (num(get(a, k)) - num(get(b, k))) * dir); return o; }, limit: n => { list = list.slice(0, n); return o; }, lean: async () => copy(list) }; return o; };
  const t = {
    rows,
    find: (f = {}) => q([...rows.values()].filter(d => fits(d, f))),
    findById: id => ({ lean: async () => copy(rows.get(id) || null) }),
    async updateOne(f, u, o = {}) { let d = [...rows.values()].find(x => fits(x, f)); if (!d) { if (!o.upsert) return { modifiedCount: 0 }; rows.set(f._id, d = { ...copy(defaults), _id: f._id }); } for (const [k, v] of Object.entries(u.$set || {})) put(d, k, copy(v)); for (const k of Object.keys(u.$unset || {})) put(d, k, undefined); return { modifiedCount: 1 }; },
    async updateMany(f, u) { for (const d of [...rows.values()].filter(x => fits(x, f))) await t.updateOne({ _id: d._id }, u); },
    async bulkWrite(ops) { for (const o of ops) { if (o.updateOne) await t.updateOne(o.updateOne.filter, o.updateOne.update, o.updateOne); else await t.updateMany(o.updateMany.filter, o.updateMany.update); } },
    async deleteMany(f) { for (const d of [...rows.values()].filter(x => fits(x, f))) rows.delete(d._id); },
    countDocuments: async f => [...rows.values()].filter(d => fits(d, f)).length,
    distinct: async (k, f) => [...new Set([...rows.values()].filter(d => fits(d, f)).map(d => d[k]))],
  };
  return t;
}
const models = { AdDeal: table({ posts: [], adIds: [], card: [], texts: [] }), AdDay: table(), AdUnit: table(), AdState: table() };
let uploaded = null;
const AdReport = { findOne: () => ({ sort: () => ({ lean: async () => uploaded }) }) };

/* Битрикс и Meta */
const at = (day, time = '12:00') => `${day}T${time}:00+06:00`, today = new Date(Date.now() + 6 * 36e5).toISOString().slice(0, 10);
const back = n => new Date(Date.now() + 6 * 36e5 - n * 864e5).toISOString().slice(0, 10);
const world = { deals: [], chats: {}, comments: {}, phones: {}, scopes: ['crm', 'imopenlines'], fail: null, calls: [], days: {}, ads: {}, metaFail: null };
const parse = q => { const o = {}; for (const [k, v] of new URLSearchParams(q)) { const ks = k.replace(/\]/g, '').split('['); put(o, ks.map(x => x.replace(/\./g, '·')).join('.'), v); } return o; };
const when = v => +new Date(v);
function deals(p) {
  const f = p.filter || {}, ok = d => Object.entries(f).every(([k, v]) => k === '>ID' ? d.ID > Number(v) : k === '>=DATE_CREATE' ? when(d.DATE_CREATE) >= when(v) : k === '>=DATE_MODIFY' ? when(d.DATE_MODIFY) >= when(v) : k === '>=MOVED_TIME' ? when(d.MOVED_TIME) >= when(v) : typeof v === 'object' ? Object.values(v).includes(String(d[k])) : String(d[k]) === v);
  const all = world.deals.filter(ok).sort((a, b) => a.ID - b.ID), from = Math.max(0, Number(p.start) || 0);
  return { data: all.slice(from, from + 50), total: Number(p.start) === -1 ? undefined : all.length };
}
const METHODS = {
  'crm.deal.list': deals,
  'crm.status.list': p => ({ data: { DEAL_STAGE: [['NEW', 'Новое обращение'], ['WORK', 'В работе']], DEAL_STAGE_43: [['C43:NEW', 'Новое обращение'], ['C43:WORK', 'В работе']] }[p.filter.ENTITY_ID]?.map(([STATUS_ID, NAME]) => ({ STATUS_ID, NAME })) || [] }),
  'crm.timeline.comment.list': p => ({ data: (world.comments[p.filter.ENTITY_ID] || []).map((COMMENT, i) => ({ ID: i + 1, COMMENT })) }),
  'crm.activity.list': p => ({ data: world.chats[p.filter.OWNER_ID] ? [{ ID: 1, PROVIDER_ID: 'IMOPENLINES_SESSION', ASSOCIATED_ENTITY_ID: p.filter.OWNER_ID }, { ID: 2, PROVIDER_ID: 'CRM_TODO', ASSOCIATED_ENTITY_ID: 9 }] : [] }),
  'imopenlines.session.history.get': p => {
    const all = world.chats[p.SESSION_ID].map(([date, text, sender = 5], i) => ({ id: i + 1, date, text, senderId: sender })), old = p.LAST_ID ? all.filter(m => m.id < Number(p.LAST_ID)) : all, page = old.slice(-Math.min(3, Number(p.LIMIT)));
    return { data: { message: Object.fromEntries(page.map(m => [m.id, m])), nextId: page[0]?.id, nextDate: 1, hasNextPage: old.length > page.length } };
  },
  'crm.contact.list': p => ({ data: Object.values(p.filter.ID).filter(id => world.phones[id]).map(id => ({ ID: id, PHONE: [{ VALUE: world.phones[id] }] })) }),
};
const axios = {
  async post(url, body) {
    const method = url.split('/').pop(); world.calls.push(method);
    if (world.fail) throw world.fail;
    if (method === 'scope.json') return { data: { result: world.scopes } };
    if (method === 'profile.json') return { data: { result: { ID: '1', ADMIN: !world.simple, NAME: 'Имя' } } };
    const result = {}, result_total = {}, result_error = {};
    assert.ok(Object.keys(body.cmd).length <= 50, 'в пакете не больше 50 команд');
    for (const [k, cmd] of Object.entries(body.cmd)) { const [m, q] = cmd.split('?'), p = parse(q); if (world.denied === m) { result_error[k] = { error: 'ACCESS_DENIED' }; continue; } const r = METHODS[m](p); result[k] = r.data; if (r.total !== undefined) result_total[k] = r.total; }
    return { data: { result: { result, result_total, result_error } } };
  },
  async get(url, o = {}) {
    if (url.includes('nbkr')) return { data: `<CurrencyRates Name="x" Date="02.03.2020"><Currency ISOCode="USD"><Nominal>1</Nominal><Value>70,5000</Value></Currency></CurrencyRates>` };
    assert.equal(o.headers.Authorization, 'Bearer sekret'); assert.ok(!url.includes('sekret') && !JSON.stringify(o.params).includes('sekret'), 'ключ не в адресе');
    if (world.metaFail) throw world.metaFail;
    if (url.endsWith('/me/permissions')) return { data: { data: [{ permission: 'ads_read', status: world.metaRight || 'granted' }] } };
    if (url.endsWith('/me/adaccounts')) return { data: { data: [{ account_id: '11' }] } };
    if (o.params.ids) return { data: Object.fromEntries(o.params.ids.split(',').map(id => [id, { id, ...world.ads[id] }])) };
    const acc = url.match(/act_(\d+)/)[1], { since, until } = JSON.parse(o.params.time_range);
    return { data: { data: (world.days[acc] || []).filter(d => d.date_start >= since && d.date_start <= until) } };
  },
};
const swap = { axios, '../../models/AdSync': models, '../../models/AdReport': AdReport };
const load = Module._load;
Module._load = (id, parent, main) => (id in swap ? swap[id] : load(id, parent, main));
const sync = require('../lib/adSync'), { readRules, sorter, clean } = require('../lib/adSync/rules'), attribute = require('../lib/adSync/attribute'), bitrix = require('../lib/adSync/bitrix'), meta = require('../lib/adSync/meta');
test.after(() => { Module._load = load; });

const RULES = over => readRules({ kind: 'ad-rules', since: back(9), live: true, accounts: ['11'], ads: { 700: 'S|№1 Лейка', 900: 'X' }, names: { 'Ведро': 'H|№2 Ведро' }, posts: { Leika_1: 'S|№1 Лейка', Vedro_2: 'H|№2 Ведро', Chuzhoj: 'X' }, texts: [{ id: 'a', re: 'Сколько стоит лейка', ad: 'S|№1 Лейка' }, { id: 'b', re: 'Хочу ведро', cat: '0', till: back(5), ad: 'H|№2 Ведро' }], ...over });
const deal = (ID, day, o = {}) => ({ ID, DATE_CREATE: at(day), DATE_MODIFY: at(day), MOVED_TIME: at(day), SOURCE_ID: '1|WZ_WHATSAPP', STAGE_ID: 'C43:NEW', STAGE_SEMANTIC_ID: 'P', CATEGORY_ID: 43, CONTACT_ID: 1000 + ID, OPPORTUNITY: '0', TITLE: 'Имя Клиента', ...o });
const ig = k => `Здравствуйте https://www.instagram.com/p/${k}/?x=1`;

test('признаки рекламы: ссылка, номер объявления, карточка; тексты и телефоны не остаются', () => {
  const day = back(3), r = attribute.readDeal({ created: at(day), messages: [
    { id: 3, date: at(day, '12:05'), text: 'Есть https://wa.me/wamo/status/preview/996700000000/12345' }, { id: 1, date: at(day, '11:55'), text: `${ig('Leika_1')} мой номер +996 700 111 222` }, { id: 2, date: at(day, '12:01'), text: '~~~ Исходящее сообщение, автор: Телефон ~~~ Салам' },
    { id: 0, date: at(back(9)), text: ig('Staryj') } ], comments: [{ ID: 1, COMMENT: 'https://fb.me/abc' }, { ID: 2, COMMENT: '[p]не отвечает на звонки[/p]' }] });
  assert.deepEqual(r, { posts: ['Leika_1'], adIds: ['12345'], card: ['fb.me/abc'], texts: [], unseen: false, why: 'noans', end: 'client' });
  assert.ok(!/996|111|Салам|Здравствуйте/.test(JSON.stringify(r)));
});

test('причину отказа узнаём по словам менеджера', () => {
  const of = (...c) => attribute.reasonOf(c.map((COMMENT, ID) => ({ ID, COMMENT })));
  assert.deepEqual([of('[p] думает [/p]'), of('жооп берген жок'), of('передумал'), of('Повтор'), of('каталог жибердим'), of('абракадабра'), of(), of('Телефон: 1'), of('думает', 'купил у других')], ['later', 'noans', 'refused', 'mistake', 'info', 'unclear', '', '', 'else']);
});

test('ролик сделки: ссылка важнее фразы, фраза действует в своей воронке и в свои дни', () => {
  const s = sorter({ rules: RULES(), days: [], units: [] }), ctx = { ...s, texts: RULES().texts, deals: { 5: 'H|№2 Ведро' } };
  const of = o => attribute.adOf({ _id: '1', created: at(back(7)), source: 'WZ', cat: '0', posts: [], adIds: [], card: [], texts: [], ...o }, ctx);
  assert.deepEqual(of({ posts: ['neizvestnyj', 'Leika_1'], texts: ['b'] }), { ad: 'S|№1 Лейка', how: 'ссылка' });
  assert.deepEqual([of({ texts: ['b'] }).ad, of({ texts: ['b'], cat: '43' }).ad, of({ texts: ['b'], created: at(back(1)) }).ad], ['H|№2 Ведро', null, null]);
  assert.deepEqual([of({ card: ['Vedro_2'] }).how, of({ _id: '5' }).ad, of({ posts: ['Chuzhoj'] }).ad], ['карточка', 'H|№2 Ведро', 'X']);
  assert.deepEqual([of({}).how, of({ unseen: true }).how, of({ posts: ['staryj'] }).how, of({ source: 'CALL' }).how, of({ source: 'FBINSTAGRAMDIRECT' }).how], ['whatsapp', 'unseen', 'post', 'call', 'instagram']);
});

test('один пост в двух кампаниях: берём ту, что шла в день обращения; чья новая реклама — по профилю или спрашиваем', () => {
  const d = (adId, date, name) => ({ adId, date, name, campaign: 'c', spent: 1, people: 1 }), u = (_id, who, post) => ({ _id, url: `https://www.instagram.com/${who}/reel/${post}/`, post });
  const rules = RULES({ ads: { 1: 'S|Весна', 3: 'X', 4: 'H|Ведро' } });
  const s = sorter({ rules, picks: { 7: 'K' }, days: [d('1', back(8), 'а'), d('2', back(2), 'Лето рилс 21.12'), d('3', back(2), 'чужое'), d('4', back(2), 'в'), d('5', back(1), 'Непонятно чьё'), d('7', back(1), 'Труба reel')], units: [u('1', 'sad', 'P'), u('2', 'sad', 'P'), u('3', 'obshij', 'Z'), u('4', 'obshij', 'V'), u('5', 'obshij', 'N')] });
  assert.deepEqual([s.find('P', back(8)), s.find('P', back(5)), s.find('P', back(2)), s.find('P', back(4))], ['S|Весна', 'S|Весна', 'S|Лето', null]);
  assert.deepEqual([s.ads.get('2'), s.ads.get('7'), s.ads.has('5'), s.fresh.map(x => x.name)], ['S|Лето', 'K|Труба', false, ['Непонятно чьё']]);
  assert.deepEqual(['№3 Лейка рилс 21.12', 'Ведро reel', 'Ведро — Копия', 'Лейка 02.12.2026', 'Reels X'].map(clean), ['№3 Лейка', 'Ведро', 'Ведро', 'Лейка', 'Reels X']);
});

test('правила с ошибкой не принимаем', () => {
  for (const over of [{ since: 'завтра' }, { accounts: [] }, { accounts: ['act_1'] }, { ads: { 1: 'Лейка' } }, { posts: { a: [{ till: 'x', ad: 'X' }] } }, { texts: [{ re: '(', ad: 'X' }] }, { kind: 'другое' }]) assert.throws(() => RULES(over));
});

const reset = async (over = {}) => {
  for (const t of Object.values(models)) t.rows.clear();
  Object.assign(world, { fail: null, denied: null, metaFail: null, scopes: ['crm', 'imopenlines'], calls: [], phones: { 1002: '+996 700 123 456', 1009: '0700123456' }, comments: { 3: ['нет ответа'] },
    deals: [deal(1, back(3)), deal(2, back(3), { STAGE_ID: 'C43:WORK' }), deal(3, back(2), { STAGE_ID: 'C43:LOSE', STAGE_SEMANTIC_ID: 'F' }), deal(4, back(2), { CATEGORY_ID: 0, STAGE_ID: 'NEW' }), deal(5, back(1), { CATEGORY_ID: 0, STAGE_ID: 'NEW' }), deal(6, back(1), { SOURCE_ID: 'CALL' }),
      deal(9, back(1), { CATEGORY_ID: 69, STAGE_ID: 'C69:WON', STAGE_SEMANTIC_ID: 'S', OPPORTUNITY: '1500.00' }), deal(10, back(400), { CATEGORY_ID: 0, STAGE_ID: 'LOSE', STAGE_SEMANTIC_ID: 'F' })],
    chats: { 1: [[at(back(3)), ig('Leika_1')], ...Array.from({ length: 9 }, (_, i) => [at(back(1), `10:0${i}`), 'ещё'])], 2: [[at(back(3)), ig('Leika_1')]], 3: [[at(back(2)), 'Сколько стоит лейка'], [at(back(2), '13:00'), '~~~ Исходящее сообщение, автор: Телефон ~~~ 5 сом']], 4: [[at(back(2)), ig('Leika_1')]], 5: [[at(back(1)), ig('Chuzhoj')]] },
    days: { 11: [['a1', '700', back(3), '2.00', 3], ['a1', '700', back(2), '1.00', 2], ['a1', '700', today, '0.50', 0], ['a9', '900', back(2), '9.00', 9]].map(([ad_id, campaign_id, date_start, spend, n]) => ({ ad_id, campaign_id, ad_name: 'Лейка', date_start, spend, reach: '100', actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: String(n) }, { action_type: 'link_click', value: '7' }], video_thruplay_watched_actions: [{ action_type: 'video_view', value: '4' }] })) },
    ads: { a1: { name: 'Лейка', effective_status: 'ACTIVE', campaign_id: '700', creative: { instagram_permalink_url: 'https://www.instagram.com/sad/reel/Leika_1/' } }, a9: { name: 'Чужое', effective_status: 'PAUSED' } } });
  process.env.BITRIX_ADS_WEBHOOK = 'https://primer.bitrix24.kz/rest/1/vydumannyj/'; process.env.META_ADS_TOKEN = 'sekret';
  uploaded = { data: { notes: [], ads: [{ ad: '№1 Лейка', title: 'Лейка садовая', url: '', cover: '' }], crm: [] } };
  models.AdState.rows.set('main', { _id: 'main', rules: JSON.stringify(RULES(over)) });
};
const late = async (name, ms = 20 * 60e3) => { const s = models.AdState.rows.get('main')[name]; for (const k of ['at', 'tried', 'busy']) if (s[k]) s[k] = new Date(+new Date(s[k]) - ms); };
const shaar = async () => (await sync.views()).get('shaar')?.view;

bitrix.connect.gap = 0;

test('первый проход собирает страницу: расход, лиды из любой воронки, продажа по телефону, причины', async () => {
  await reset(); await sync.tick();
  const s = await sync.status(true);
  assert.deepEqual([s.on, s.bitrix.ok, s.meta.ok, s.setup.bitrix.left, s.setup.fresh, s.setup.rate.rate], [true, true, true, 0, [], 70.5]);
  const v = await shaar(), m = v.months.reduce((a, x) => ({ usd: a.usd + x.usd, leads: a.leads + (x.leads || 0), worked: a.worked + (x.worked || 0), sold: a.sold + (x.sold || 0), som: a.som + (x.som || 0) }), { usd: 0, leads: 0, worked: 0, sold: 0, som: 0 });
  assert.deepEqual(m, { usd: 3.5, leads: 4, worked: 2, sold: 1, som: 1500 }, 'сделка 4 из чужой воронки — тоже лид, продажа 9 нашлась по телефону сделки 2');
  assert.deepEqual([v.total.people, v.total.clicks, v.ads.length, v.ads[0].title, v.ads[0].active, v.ads[0].thru], [5, 21, 1, 'Лейка садовая', true, 12]);
  assert.deepEqual(v.won.days.map(d => [d.sold, d.som]), [[1, 1500]]);
  assert.deepEqual(v.stages.list, [{ stage: 'Новое обращение', deals: 2 }, { stage: 'В работе', deals: 1 }]);
  assert.deepEqual(v.sources.other.map(x => x.from), ['Звонки и сделки, заведённые вручную']);
  assert.ok(v.losses.some(l => l.rows.some(r => r.reason === 'Клиент перестал отвечать.' && r.n === 1)));
  assert.match(v.months.map(x => x.path.find(p => p.key === 'worked')?.why).join(), /попали в чужую воронку/);
  const all = JSON.stringify([...Object.values(models)].map(t => [...t.rows.values()]));
  assert.ok(!/Имя Клиента|700123456|996|Сколько стоит лейка"|Здравствуйте|sekret|vydumannyj/.test(all.replace(/"rules":"(?:[^"\\]|\\.)*"/, '')), 'ни имён, ни телефонов, ни переписки, ни ключей в базе');
});

test('дальше читаем только новое: старые чаты не трогаем, новая сделка и смена этапа попадают на страницу', async () => {
  await reset(); await sync.tick(); await late('bitrix');
  const read = () => models.AdDeal.rows.get('1').readAt, was = read();
  world.deals.push(deal(20, today, { DATE_CREATE: new Date().toISOString(), DATE_MODIFY: new Date().toISOString() })); world.chats[20] = [[new Date().toISOString(), ig('Leika_1')]];
  Object.assign(world.deals[0], { STAGE_ID: 'C43:WORK', DATE_MODIFY: new Date().toISOString() });
  world.calls = []; await sync.tick();
  const v = await shaar();
  assert.deepEqual([v.total.deals, v.stages.list], [5, [{ stage: 'Новое обращение', deals: 2 }, { stage: 'В работе', deals: 2 }]]);
  assert.equal(+read(), +was); assert.ok(world.calls.length <= 7, `запросов ${world.calls.length}`);
  world.calls = []; await sync.tick(); assert.equal(world.calls.length, 0, 'рано — не спрашиваем');
});

test('удалённая в Битриксе сделка уходит, а страница не мигает из-за выпавшей', async () => {
  await reset(); await sync.tick();
  const list = METHODS['crm.deal.list'];
  METHODS['crm.deal.list'] = p => { const r = list(p); return p.filter.ID || Number(p.start) === -1 ? r : { ...r, data: r.data.filter(d => d.ID !== 1) }; };
  world.deals = world.deals.filter(d => d.ID !== 2);
  Object.assign(models.AdState.rows.get('main').bitrix, { full: new Date(0) }); await late('bitrix'); await sync.tick();
  METHODS['crm.deal.list'] = list;
  assert.deepEqual([models.AdDeal.rows.has('1'), models.AdDeal.rows.has('2')], [true, false]);
});

test('источник молчит — прошлые цифры на месте, видно с какого времени, ключ в ошибку не попал', async () => {
  await reset(); await sync.tick(); const was = JSON.stringify(await shaar());
  world.fail = Object.assign(new Error('connect https://primer.bitrix24.kz/rest/1/vydumannyj/batch'), { response: { status: 401, data: { error: 'INVALID_CREDENTIALS' } } });
  world.metaFail = Object.assign(new Error('x'), { response: { data: { error: { message: 'Bad token sekret', code: 190 } } } });
  await late('bitrix'); await late('meta'); const err = console.error; console.error = () => {}; await sync.tick(); console.error = err;
  const s = await sync.status(true);
  assert.equal(JSON.stringify(await shaar()), was);
  assert.deepEqual([s.on, s.bitrix.ok, s.bitrix.late, s.meta.late, s.setup.bitrix.error, s.setup.meta.error], [true, false, true, false, 'Битрикс: INVALID_CREDENTIALS', 'Meta: Bad token *** (код 190), аккаунт …11']);
  world.fail = null; world.metaFail = null; await late('bitrix'); await late('meta'); await sync.tick();
  assert.deepEqual([(await sync.status()).bitrix.ok, (await sync.status()).setup], [true, undefined], 'дизайнеру подробностей о ключах нет');
});

test('предел запросов — не ошибка: ждём и продолжаем с того же места', async () => {
  await reset(); world.fail = Object.assign(new Error('x'), { response: { status: 503, data: { error: 'QUERY_LIMIT_EXCEEDED' } } }); await sync.tick();
  assert.equal((await sync.status(true)).setup.bitrix.error, '');
  world.fail = null; world.calls = []; await sync.tick(); assert.equal(world.calls.length, 0, 'две минуты не спрашиваем');
  await late('bitrix'); await sync.tick(); assert.equal((await sync.status()).on, true);
});

test('не хватает прав или ключа — говорим, чего именно', async () => {
  await reset(); world.scopes = ['crm']; const err = console.error; console.error = () => {}; await sync.tick(); console.error = err;
  let s = await sync.status(true); assert.deepEqual([s.on, s.setup.bitrix.error], [false, 'У ключа Битрикса не хватает прав: Открытые линии']);
  await reset(); delete process.env.BITRIX_ADS_WEBHOOK; delete process.env.META_ADS_TOKEN; await sync.tick();
  s = await sync.status(true); assert.deepEqual([s.on, (await sync.views()).size], [false, 0]);
});

test('владелец видит, какой ключ принят, ещё до правил; самих ключей в ответе нет', async () => {
  const of = async () => { sync.recheck(); await sync.tick(); const { keys } = (await sync.status(true)).setup; return [keys.site, keys.deals, keys.spend].map(k => `${k.ok} ${k.text}`); };
  await reset(); models.AdState.rows.clear(); delete process.env.BITRIX_WEBHOOK; delete process.env.META_ADS_TOKEN; process.env.BITRIX_ADS_WEBHOOK = 'vydumannyj';
  assert.deepEqual(await of(), ['false Ключ не добавлен', 'false Это не адрес вебхука. Он начинается с https:// и содержит /rest/', 'false Ключ не добавлен']);
  process.env.BITRIX_WEBHOOK = process.env.BITRIX_ADS_WEBHOOK = 'https://primer.bitrix24.kz/rest/1/vydumannyj/'; process.env.META_ADS_TOKEN = 'sekret'; world.scopes = ['crm'];
  assert.deepEqual(await of(), ['true Ключ принят', 'false Ключ принят, но не хватает прав: Открытые линии', 'true Ключ принят, рекламных аккаунтов: 1']);
  world.scopes.push('imopenlines'); world.metaRight = 'declined';
  assert.deepEqual((await of()).slice(1), ['true Ключ принят', 'false Ключ принят, но у него нет разрешения ads_read']);
  world.simple = true; assert.match((await of())[1], /^false Ключ принят, но создал его не администратор/); world.simple = false;
  world.metaRight = null; world.fail = Object.assign(new Error('x'), { response: { status: 401, data: { error: 'INVALID_CREDENTIALS' } } });
  assert.match((await of())[0], /не принял.*INVALID_CREDENTIALS/); assert.ok(!/sekret|vydumannyj/.test(JSON.stringify(await sync.status(true))));
  delete process.env.BITRIX_WEBHOOK; world.fail = null;
});

test('до включения страница живёт на файле, хотя обновление уже считает; новую рекламу относит владелец', async () => {
  await reset({ live: false, ads: { 900: 'X' } }); await sync.tick();
  let s = await sync.status(true); assert.deepEqual([s.on, s.setup.fresh.map(x => [x.id, x.name, x.people]), await shaar()], [false, [['a1', 'Лейка', 5]], undefined]);
  await sync.pick('a1', 'S'); assert.equal((await shaar()).total.people, 5);
  s = await sync.status(true); assert.deepEqual(s.setup.fresh, []);
});

test('когда заглянуть в чат ещё раз', () => {
  const now = Date.now(), d = (h, o = {}) => ({ created: new Date(now - h * 36e5), moved: new Date(now - h * 36e5), source: 'WZ', sem: 'P', ...o }), none = { posts: [], adIds: [], card: [], why: '' }, h = x => x && Math.round((+x - now) / 36e4) / 10;
  assert.deepEqual([h(sync.nextLook(d(0.5), none, now)), h(sync.nextLook(d(5), none, now)), sync.nextLook(d(80), none, now), sync.nextLook(d(1), { ...none, posts: ['a'] }, now)], [0.5, 7, null, null]);
  assert.equal(h(sync.nextLook(d(80, { sem: 'F', moved: new Date(now - 2 * 36e5) }), none, now)), 22); assert.equal(sync.nextLook(d(80, { sem: 'F', moved: new Date(now) }), { ...none, why: 'noans' }, now), null);
});

test('адрес запроса как у Битрикса, строка Meta и курс читаются', async () => {
  assert.equal(decodeURIComponent(bitrix.query({ filter: { '>ID': 5, A: [1, 2] }, select: ['ID'], x: undefined })), 'filter[>ID]=5&filter[A][0]=1&filter[A][1]=2&select[0]=ID');
  assert.deepEqual(meta.rowOf({ ad_id: '1', date_start: '2020-03-01', spend: '1.5' }, '9'), { _id: '1:2020-03-01', adId: '1', account: '9', date: '2020-03-01', name: '', campaign: '', spent: 1.5, reach: 0, people: 0, clicks: 0, views: 0, thru: 0 });
  assert.deepEqual(await meta.usdRate(), { rate: 70.5, date: '2020-03-02' });
});
