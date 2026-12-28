/**
 * «Реклама»: чтение Битрикса по ключу BITRIX_ADS_WEBHOOK (права crm и imopenlines). Только чтение.
 *
 * Пределы Битрикса: 2 запроса в секунду и 420 секунд работы метода за 10 минут. Поэтому всё идёт пакетами по
 * очереди, а упёрлись в предел — останавливаемся: прочитанное уже в базе, продолжит следующий проход.
 */
const axios = require('axios');
const { hookFrom } = require('../bitrixHook');

const GAP = 600;
const sleep = ms => new Promise(r => setTimeout(r, ms));
class Busy extends Error {}                       // предел запросов: не ошибка, а «позже»

/** Вложенные параметры в строку запроса, как их ждёт Битрикс: filter[>ID]=5&select[0]=ID */
function query(params) {
  const out = [], walk = (v, key) => {
    if (v == null) return;
    if (typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, key ? `${key}[${k}]` : k);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  };
  walk(params, '');
  return out.join('&');
}

connect.gap = GAP;
function connect({ hook = hookFrom('BITRIX_ADS_WEBHOOK'), post = (url, body) => axios.post(url, body, { timeout: 60000, maxContentLength: 60e6 }), gap = connect.gap } = {}) {
  if (!hook) return null;
  let last = 0;
  async function send(method, body) {
    const wait = last + gap - Date.now(); if (wait > 0) await sleep(wait);
    last = Date.now();
    try { return (await post(`${hook}${method}.json`, body)).data; }
    catch (e) {
      const code = e.response?.data?.error || '', status = e.response?.status;
      if (status === 503 || status === 429 || /LIMIT/.test(code)) throw new Busy('Битрикс просит подождать');
      throw new Error(code ? `Битрикс: ${code}` : status ? `Битрикс: ответ ${status}` : 'Битрикс не ответил');   // адрес с ключом в сообщение не попадает
    }
  }
  /** cmds: { имя: [метод, параметры] } → { имя: { data, total, error } } */
  async function batch(cmds) {
    const names = Object.keys(cmds), out = {};
    for (let i = 0; i < names.length; i += 50) {
      const part = names.slice(i, i + 50);
      const r = (await send('batch', { halt: 0, cmd: Object.fromEntries(part.map(n => [n, `${cmds[n][0]}?${query(cmds[n][1])}`])) })).result || {};
      for (const n of part) {
        const error = r.result_error?.[n];
        if (error && /LIMIT/.test(error.error || '')) throw new Busy('Битрикс просит подождать');
        out[n] = { data: r.result?.[n] ?? null, total: Number(r.result_total?.[n] ?? 0), error: error ? String(error.error || 'ошибка') : '' };
      }
    }
    return out;
  }
  const one = async (method, params) => { const r = (await batch({ x: [method, params] })).x; if (r.error) throw new Error(`Битрикс: ${r.error}`); return r.data; };
  /** Все записи списка: по 50, следующая страница начинается с последнего ID. */
  async function list(method, filter, select) {
    const out = [];
    for (let id = 0; ;) {
      const page = await one(method, { filter: { ...filter, '>ID': id }, select, order: { ID: 'ASC' }, start: -1 }) || [];
      out.push(...page);
      if (page.length < 50) return out;
      id = page[page.length - 1].ID;
    }
  }
  /** То же для длинных списков: страницы одним пакетом. Если список по ходу изменился, запись может выпасть — удалять по нему нельзя. */
  async function all(method, filter, select) {
    const page = start => [method, { filter, select, order: { ID: 'ASC' }, start }], first = (await batch({ x: page(0) })).x;
    if (first.error) throw new Error(`Битрикс: ${first.error}`);
    const cmds = {}; for (let s = 50; s < first.total; s += 50) cmds[`p${s}`] = page(s);
    const rest = Object.values(await batch(cmds)), bad = rest.find(r => r.error);
    if (bad) throw new Error(`Битрикс: ${bad.error}`);
    return [first, ...rest].flatMap(r => r.data || []);
  }
  return { batch, one, list, all, scopes: async () => (await send('scope', {})).result || [], admin: async () => (await send('profile', {})).result?.ADMIN === true };
}

const FIELDS = ['ID', 'DATE_CREATE', 'DATE_MODIFY', 'SOURCE_ID', 'STAGE_ID', 'STAGE_SEMANTIC_ID', 'CATEGORY_ID', 'CONTACT_ID', 'OPPORTUNITY', 'MOVED_TIME'];
/** Сделка Битрикса → запись AdDeal. Имён, телефонов и названий сделок здесь нет намеренно. */
const dealOf = d => ({ _id: String(d.ID), created: new Date(d.DATE_CREATE), modified: new Date(d.DATE_MODIFY), source: d.SOURCE_ID || '', stage: d.STAGE_ID, sem: d.STAGE_SEMANTIC_ID, cat: String(d.CATEGORY_ID), contact: Number(d.CONTACT_ID) ? String(d.CONTACT_ID) : '', sum: Number(d.OPPORTUNITY) || 0, moved: new Date(d.MOVED_TIME) });

const PAGES = 6, SESSIONS = 3;
/**
 * Чаты и комментарии сделок. Читаем с конца к началу, пока не дойдём до первого сообщения клиента.
 * @returns {Map<string, { messages, comments, error }>}
 */
async function readChats(b24, deals) {
  const got = new Map(deals.map(d => [d._id, { messages: [], comments: [], error: '' }])), cmds = {};
  for (const d of deals) {
    cmds[`c${d._id}`] = ['crm.timeline.comment.list', { filter: { ENTITY_ID: d._id, ENTITY_TYPE: 'deal' }, select: ['ID', 'COMMENT'], order: { ID: 'ASC' } }];
    cmds[`a${d._id}`] = ['crm.activity.list', { filter: { OWNER_ID: d._id, OWNER_TYPE_ID: 2 }, select: ['ID', 'PROVIDER_ID', 'ASSOCIATED_ENTITY_ID'], order: { ID: 'ASC' } }];
  }
  const head = await b24.batch(cmds);
  let queue = [];
  for (const d of deals) {
    const x = got.get(d._id), c = head[`c${d._id}`], a = head[`a${d._id}`];
    x.comments = c.data || []; x.error = c.error || a.error;
    const ids = (a.data || []).filter(s => s.PROVIDER_ID === 'IMOPENLINES_SESSION').map(s => s.ASSOCIATED_ENTITY_ID);
    for (const id of new Set([...ids.slice(0, SESSIONS), ...ids.slice(-1)])) queue.push({ d, id, page: 0 });
  }
  while (queue.length) {
    const next = [];
    for (let i = 0; i < queue.length; i += 10) {
      const part = queue.slice(i, i + 10);
      const r = await b24.batch(Object.fromEntries(part.map((q, n) => [`s${n}`, ['imopenlines.session.history.get', { SESSION_ID: q.id, LIMIT: 200, LAST_ID: q.last, LAST_DATE: q.lastDate }]])));
      part.forEach((q, n) => {
        const x = got.get(q.d._id), { data, error } = r[`s${n}`];
        if (error || !data) { x.error = x.error || error || 'пустой ответ'; return; }
        const ms = Object.values(data.message || {}).map(m => ({ id: Number(m.id), date: m.date, text: m.text || m.textOriginal || '', sys: Number(m.senderId ?? m.senderid ?? 0) === 0 }));
        x.messages.push(...ms);
        const oldest = Math.min(...ms.map(m => +new Date(m.date)));
        if (data.hasNextPage && ms.length && q.page + 1 < PAGES && oldest > +q.d.created - 12 * 60e3) next.push({ ...q, page: q.page + 1, last: data.nextId, lastDate: data.nextDate });
      });
    }
    queue = next;
  }
  return got;
}

module.exports = { connect, query, readChats, dealOf, FIELDS, Busy };
