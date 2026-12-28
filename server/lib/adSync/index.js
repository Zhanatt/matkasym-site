/**
 * «Реклама» обновляется сама: сделки и чаты из Битрикса, расход из Meta, курс Нацбанка.
 *
 * Дочитываем только новое и изменившееся, прочитанное лежит в базе. Источник не ответил — на странице остаются
 * прошлые цифры и видно, с какого они времени. Бесплатный Render усыпляет сайт: пока он спит, обновления нет,
 * поэтому догоняем сразу, как только его разбудили (внешний пинг /api/cron/tick или открытая страница).
 */
const crypto = require('crypto');
const { AdDeal, AdDay, AdUnit, AdState } = require('../../models/AdSync');
const AdReport = require('../../models/AdReport');
const reports = require('../adReports');
const bx = require('./bitrix');
const meta = require('./meta');
const { bday, readDeal } = require('./attribute');
const { phrases, phrasesKey, FUNNELS, READ } = require('./rules');
const { tables } = require('./tables');
const { checkKeys } = require('./keys');

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const EVERY = { bitrix: 3 * MIN, full: HOUR, meta: 10 * MIN, metaFull: 12 * HOUR, rate: 6 * HOUR, names: DAY, keys: HOUR };
const RETRY = 2 * MIN;                            // после ошибки источник пробуем снова через две минуты
const LOCK = 6 * MIN, BUDGET = 100e3;             // один проход чтения чатов не дольше этого, остальное в следующий
const LOOK = [10 * MIN, HOUR, 4 * HOUR, 12 * HOUR, DAY, 71 * HOUR];   // ссылка на рекламу бывает не в первом сообщении

// Правила лежат строкой: в ключах постов есть точки, а Mongo их в именах полей не любит
const main = async () => { const s = await AdState.findById('main').lean(); return s && { ...s, rules: s.rules ? JSON.parse(s.rules) : null }; };
const save = set => AdState.updateOne({ _id: 'main' }, { $set: set }, { upsert: true });
const stale = (at, ms) => !at || Date.now() - +new Date(at) >= ms;
const start = rules => `${rules.since}T00:00:00+06:00`;

/** Отпечаток телефона: сравнить можно, прочитать нельзя. */
const print = phone => { const p = String(phone).replace(/\D/g, '').slice(-9); return p.length === 9 ? crypto.createHmac('sha256', process.env.JWT_SECRET || '').update(`ads:${p}`).digest('base64url').slice(0, 16) : null; };

/** Когда заглянуть в чат ещё раз. null — больше незачем. */
function nextLook(d, sign, now = Date.now()) {
  const age = now - +new Date(d.created), found = sign.posts.length || sign.adIds.length || sign.card.length;
  if (/WZ/.test(d.source) && !found) { const step = LOOK.find(s => s > age); if (step) return new Date(+new Date(d.created) + step); }
  const late = +new Date(d.moved) + DAY;          // причину отказа часто дописывают позже
  return d.sem === 'F' && !sign.why && late > now ? new Date(late) : null;
}

/** Сделки в базу. Новые и сменившие этап ставим в очередь на чтение чата. */
async function store(rows, rules) {
  const keep = rows.map(bx.dealOf).filter(d => +d.created >= +new Date(start(rules)) || (d.sem === 'S' && +d.moved >= +new Date(start(rules))));
  for (let i = 0; i < keep.length; i += 500) {
    const part = keep.slice(i, i + 500), had = new Map((await AdDeal.find({ _id: { $in: part.map(d => d._id) } }, 'stage readStage contact').lean()).map(d => [d._id, d]));
    await AdDeal.bulkWrite(part.map(({ _id, ...d }) => {
      const was = had.get(_id), set = { ...d }, read = READ.includes(d.cat) && +d.created >= +new Date(start(rules));
      if (read && !was) set.readAgain = new Date(); else if (read && was.stage !== d.stage) set.readAgain = new Date(Date.now() + 2 * MIN);
      return { updateOne: { filter: { _id }, update: { $set: set, ...(was && was.contact !== d.contact ? { $unset: { phones: 1 } } : {}) }, upsert: true } };
    }), { ordered: false });
  }
  return keep;
}

async function readBitrix(b24, state, rules, log) {
  const was = state.bitrix || {}, begun = new Date(), out = { ...was, tried: begun };
  if (!was.scopes || stale(was.scopesAt, DAY)) { out.scopes = (await b24.scopes()).map(String); out.scopesAt = begun; }
  const missing = ['crm', 'imopenlines'].filter(s => !out.scopes.includes(s));
  if (missing.length) { delete out.scopes; await save({ 'bitrix.tried': begun }); throw new Error(`У ключа Битрикса не хватает прав: ${missing.map(s => (s === 'crm' ? 'CRM' : 'Открытые линии')).join(', ')}`); }

  if (!was.cursor || was.since !== rules.since || stale(was.full, EVERY.full)) {
    const rows = [...await b24.all('crm.deal.list', { '>=DATE_CREATE': start(rules) }, bx.FIELDS), ...await b24.all('crm.deal.list', { STAGE_SEMANTIC_ID: 'S', '>=MOVED_TIME': start(rules) }, bx.FIELDS)];
    const seen = new Set((await store(rows, rules)).map(d => d._id));
    // Пропавшие проверяем поштучно: удаляем только то, чего в Битриксе точно нет
    const lost = (await AdDeal.find({ $or: [{ created: { $gte: new Date(start(rules)) } }, { sem: 'S' }] }, '_id').lean()).map(d => d._id).filter(id => !seen.has(id)).slice(0, 500);
    if (lost.length) {
      const alive = await b24.list('crm.deal.list', { ID: lost }, bx.FIELDS), ids = new Set(alive.map(d => String(d.ID)));
      await store(alive, rules); await AdDeal.deleteMany({ _id: { $in: lost.filter(id => !ids.has(id)) } });
    }
    out.full = begun; out.since = rules.since;
  } else await store(await b24.list('crm.deal.list', { '>=DATE_MODIFY': new Date(+new Date(was.cursor) - 5 * MIN).toISOString() }, bx.FIELDS), rules);
  out.cursor = begun;

  // Этапы: названия раз в день, сколько сделок сейчас — каждый раз
  let names = state.names;
  const cats = Object.values(FUNNELS).flatMap(f => f.main);
  if (!names || stale(was.namesAt, EVERY.names)) {
    const r = await b24.batch(Object.fromEntries(cats.map(c => [`n${c}`, ['crm.status.list', { filter: { ENTITY_ID: c === '0' ? 'DEAL_STAGE' : `DEAL_STAGE_${c}` } }]])));
    names = Object.fromEntries(cats.flatMap(c => (r[`n${c}`].data || []).map(s => [s.STATUS_ID, String(s.NAME).trim()]))); out.namesAt = begun;
  }
  const ids = Object.keys(names), catOf = id => id.match(/^C(\d+):/)?.[1] || '0', stages = {};
  const n = await b24.batch(Object.fromEntries(ids.map(id => [id, ['crm.deal.list', { filter: { CATEGORY_ID: catOf(id), STAGE_ID: id, STAGE_SEMANTIC_ID: 'P' }, select: ['ID'], start: 0 }]])));
  for (const id of ids) if (n[id].total) (stages[catOf(id)] ??= {})[id] = n[id].total;
  await save({ bitrix: out, names, stages });

  // Чаты: сначала свежие обращения
  const words = phrases(rules), rv = phrasesKey(rules), till = Date.now() + BUDGET;
  await AdDeal.updateMany({ cat: { $in: READ }, readAt: { $ne: null }, rv: { $ne: rv }, posts: { $size: 0 }, adIds: { $size: 0 }, source: /WZ/ }, { $set: { readAgain: begun, rv } });
  const queue = { cat: { $in: READ }, created: { $gte: new Date(start(rules)) }, readAgain: { $lte: new Date() } };
  while (Date.now() < till) {
    const part = await AdDeal.find(queue).sort({ created: -1 }).limit(20).lean(); if (!part.length) break;
    const got = await bx.readChats(b24, part);
    await AdDeal.bulkWrite(part.map(d => {
      const x = got.get(d._id), sign = readDeal({ created: d.created, messages: x.messages, comments: x.comments, texts: words });
      if (x.error) log.push(x.error);
      // Чат не открылся, а раньше читался — прежние признаки не затираем
      const set = x.error && d.readAt ? { why: sign.why || d.why || '' } : sign;
      return { updateOne: { filter: { _id: d._id }, update: { $set: { ...set, readAt: new Date(), readAgain: nextLook(d, { ...d, ...set }), readStage: d.stage, rv } } } };
    }), { ordered: false });
    await save({ lock: new Date() });
  }
  const left = await AdDeal.countDocuments(queue);

  // Телефоны нужны, чтобы узнать покупателя в другой сделке: берём только отпечатки
  const who = await AdDeal.find({ contact: { $nin: ['', null] }, phones: null, $or: [{ sem: 'S' }, { 'posts.0': { $exists: true } }, { 'adIds.0': { $exists: true } }, { 'card.0': { $exists: true } }, { 'texts.0': { $exists: true } }] }, 'contact').limit(2000).lean();
  const contacts = [...new Set(who.map(d => d.contact))], cmds = {};
  for (let i = 0; i < contacts.length; i += 50) cmds[`p${i}`] = ['crm.contact.list', { filter: { ID: contacts.slice(i, i + 50) }, select: ['ID', 'PHONE'], start: -1 }];
  if (contacts.length) {
    const r = await b24.batch(cmds), phones = new Map(Object.values(r).flatMap(x => x.data || []).map(c => [String(c.ID), [...new Set((c.PHONE || []).map(p => print(p.VALUE)).filter(Boolean))]]));
    if (!Object.values(r).some(x => x.error)) await AdDeal.bulkWrite(contacts.map(c => ({ updateMany: { filter: { contact: c }, update: { $set: { phones: phones.get(c) || [] } } } })), { ordered: false });
  }
  return { ...out, at: new Date(), left, ready: was.ready || left === 0, error: '' };
}

async function readMeta(api, state, rules, log) {
  const was = state.meta || {}, begun = new Date(), full = was.since !== rules.since || stale(was.full, EVERY.metaFull), today = bday(begun);
  const since = full ? rules.since : bday(+begun - 2 * DAY), errors = [];
  for (const account of rules.accounts) try {
    const rows = await api.days(account, since, today);
    if (rows.length) await AdDay.bulkWrite(rows.map(({ _id, ...r }) => ({ updateOne: { filter: { _id }, update: { $set: r }, upsert: true } })), { ordered: false });
  } catch (e) { errors.push(`${e.message}, аккаунт …${account.slice(-4)}`); }
  if (errors.length === rules.accounts.length) throw new Error(errors[0]);
  log.push(...errors);
  const have = await AdUnit.find({}, '_id').lean(), known = new Set(have.map(u => u._id));
  const seen = await AdDay.distinct('adId', { date: { $gte: rules.since } }), recent = new Set(await AdDay.distinct('adId', { date: { $gte: bday(+begun - 3 * DAY) } }));
  const units = await api.ads(seen.filter(id => full || !known.has(id) || recent.has(id)));
  for (const { _id, thumb, ...u } of units) {
    const old = await AdUnit.findById(_id, 'cover').lean(), cover = old?.cover || (thumb ? await api.cover(thumb) : '');
    await AdUnit.updateOne({ _id }, { $set: { ...u, cover, at: begun } }, { upsert: true });
  }
  return { ...was, tried: begun, at: errors.length ? was.at || begun : new Date(), full: full && !errors.length ? begun : was.full, since: rules.since, ready: true, error: errors[0] || '' };
}

/** Собрать страницы трёх направлений из прочитанного. Не изменились — не перезаписываем. */
async function rebuild() {
  const s = await main(), rules = s?.rules; if (!rules || !s.meta?.ready || !s.bitrix?.at) return null;
  const [days, units, deals] = await Promise.all([AdDay.find({ date: { $gte: rules.since } }).lean(), AdUnit.find().lean(), AdDeal.find().lean()]);
  const files = {};
  for (const brand of Object.keys(FUNNELS)) files[brand] = (await AdReport.findOne({ brand }).sort({ createdAt: -1 }).lean())?.data;
  const { brands, fresh } = tables({ rules, picks: s.picks || {}, units, days, deals, stages: s.stages, names: s.names, rates: { ...rules.rates, ...s.rate?.months }, files });
  const asOf = new Date(Math.min(+new Date(s.bitrix.at), +new Date(s.meta.at)));
  for (const [brand, data] of Object.entries(brands)) {
    const view = reports.build(data), hash = crypto.createHash('sha1').update(JSON.stringify(view)).digest('hex').slice(0, 12);
    const old = await AdState.findById(`view:${brand}`, 'hash').lean();
    await AdState.updateOne({ _id: `view:${brand}` }, { $set: old?.hash === hash ? { at: asOf } : { view, hash, at: asOf } }, { upsert: true });
  }
  await save({ 'meta.fresh': fresh });
  return brands;
}

let running = null, checked = 0;                  // ключи проверяем при запуске сайта (их меняют выкладкой) и раз в час
/** Один проход: что пора прочитать — читаем. Второй запуск, пока идёт первый, ничего не делает. */
function tick() {
  if (process.env.IS_PULL_REQUEST === 'true') return Promise.resolve();   // предпросмотр правки живёт на боевой базе
  return (running ??= pass().catch(e => console.error('[adSync]', e.message)).finally(() => { running = null; }));
}

async function pass() {
  const s = await main();
  if (Date.now() - checked >= (Object.values(s?.keys || {}).every(k => k.ok !== false) ? EVERY.keys : 5 * MIN)) { checked = Date.now(); await save({ keys: await checkKeys(s?.rules?.accounts) }); }
  if (!s?.rules) return;
  const b24 = bx.connect(), api = meta.connect(), due = (x, every) => (x?.busy && !stale(x.busy, RETRY) ? false : x?.error ? stale(x.tried, RETRY) : stale(x?.at, every));
  const jobs = { bitrix: b24 && due(s.bitrix, s.bitrix?.left > 0 ? 0 : EVERY.bitrix), meta: api && due(s.meta, EVERY.meta), rate: due(s.rate, EVERY.rate) };
  if (!Object.values(jobs).some(Boolean)) return;
  const got = await AdState.updateOne({ _id: 'main', $or: [{ lock: null }, { lock: { $lt: new Date(Date.now() - LOCK) } }] }, { $set: { lock: new Date() } });
  if (!got.modifiedCount) return;                 // при выкладке минуту работают две копии сайта
  try {
    const read = async (name, job) => {
      if (!jobs[name]) return; const log = [];
      try { const x = await job(log); await save({ [name]: { ...x, notes: [...new Set(log)].slice(0, 5) } }); }
      catch (e) {
        if (e instanceof bx.Busy) await save({ [`${name}.tried`]: new Date(), [`${name}.busy`]: new Date() });
        else { console.error(`[adSync] ${name}:`, e.message); await save({ [`${name}.tried`]: new Date(), [`${name}.error`]: e.message.slice(0, 300) }); }
      }
    };
    await read('rate', async () => { const r = await meta.usdRate(); return { ...r, months: { ...s.rate?.months, [bday(Date.now()).slice(0, 7)]: r }, tried: new Date(), at: new Date(), error: '' }; });
    await read('meta', log => readMeta(api, s, s.rules, log));
    if (jobs.meta) await rebuild();
    await read('bitrix', log => readBitrix(b24, s, s.rules, log));
    await rebuild();
  } finally { await save({ lock: null }); }
}

/** Что показать странице о свежести. Подробности о ключах — только владельцу. */
async function status(owner) {
  const [s, views] = [await main(), await AdState.find({ _id: /^view:/ }, 'hash at').lean()];
  const src = (x, key, every) => ({ at: x?.at || null, late: !!x?.at && stale(x.at, Math.max(every * 3, 15 * MIN)), ok: !!key && !!x?.at && !x?.error });
  const on = !!(s?.rules?.live && s.bitrix?.ready && s.meta?.ready && views.length);
  const out = { on, v: Object.fromEntries(views.map(v => [v._id.slice(5), v.hash])), bitrix: src(s?.bitrix, process.env.BITRIX_ADS_WEBHOOK, EVERY.bitrix), meta: src(s?.meta, process.env.META_ADS_TOKEN, EVERY.meta) };
  if (owner) out.setup = {
    keys: s?.keys || null, rules: !!s?.rules, live: !!s?.rules?.live,
    bitrix: { error: s?.bitrix?.error || '', left: s?.bitrix?.left ?? null, notes: s?.bitrix?.notes || [], busy: s?.bitrix?.busy || null }, meta: { error: s?.meta?.error || '', notes: s?.meta?.notes || [] },
    rate: s?.rate ? { rate: s.rate.rate, date: s.rate.date, error: s.rate.error || '' } : null, ping: s?.ping || null, fresh: s?.meta?.fresh || [],
  };
  return out;
}

const views = async () => new Map((await AdState.find({ _id: /^view:/ }).lean()).map(v => [v._id.slice(5), v]));
async function setRules(rules) { await save({ rules: JSON.stringify(rules) }); tick().then(rebuild).catch(e => console.error('[adSync]', e.message)); }
async function pick(id, to) { await save({ [`picks.${id}`]: to }); await rebuild(); }

/** Внешний пинг: разбудил сайт — заодно догоняем. */
async function ping() { await save({ ping: new Date() }); tick(); }

function run() { setTimeout(tick, 10e3); setInterval(tick, 30e3).unref(); }

module.exports = { recheck: () => { checked = 0; }, run, tick, ping, status, views, setRules, pick, rebuild, nextLook, print };
