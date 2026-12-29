/**
 * Правила «Рекламы»: какие рекламные аккаунты читать и какой пост, объявление или фраза к какому ролику относятся.
 * Названия роликов и ссылки в открытый репозиторий не кладём: правила загружает владелец файлом, живут в базе.
 *
 *   { kind: 'ad-rules', since: '2020-03-01', live: true, accounts: ['1'],
 *     ads: { '<объявление или кампания>': 'S|№1 Лейка' },            X — другое направление, на страницу не идёт
 *     names: { '№1 Лейка': 'S|№1 Лейка' },                           то же по названию объявления
 *     posts: { '<ключ поста>': 'S|№1 Лейка' | [{ till: '2020-03-15', ad: '…' }, { ad: '…' }] },
 *     texts: [{ id, re, cat, from, till, ad }], deals: { '<сделка>': 'S|…' },
 *     about: { 'S|№1 Лейка': 'текст' }, monthNotes: { shaar: { '2020-03': '…' } }, rates: { '2020-02': { rate, date } } }
 */
const { bday } = require('./attribute');

const LETTER = { S: 'shaar', H: 'home', K: 'kyzmat' };
// Воронки Битрикса: main — воронка «лиды навигаторов» направления, только по ней считаем лиды с рекламы и остальные; won — где отмечают продажи, read — где читаем чаты
const FUNNELS = {
  shaar:  { main: ['43'], won: ['43', '69'] },
  home:   { main: ['0'], won: ['0', '49', '41', '77', '81'] },
  kyzmat: { main: ['51'], won: ['51', '73'] },
};
const READ = ['0', '43', '51'];   // чаты читаем только в воронках навигаторов

class BadRules extends Error {}
const low = s => String(s).trim().toLowerCase();
const okAd = a => a === 'X' || /^[SHK]\|.{1,120}$/.test(a);

function readRules(raw) {
  const bad = m => { throw new BadRules(m); }, day = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (raw?.kind !== 'ad-rules') bad('Это не файл правил');
  if (!day(raw.since)) bad('Правила: не указано, с какого дня считать');
  const accounts = (raw.accounts || []).map(String); if (!accounts.length || !accounts.every(a => /^\d+$/.test(a))) bad('Правила: номера рекламных аккаунтов не читаются');
  const ads = raw.ads || {}, deals = raw.deals || {}, posts = {}, names = Object.fromEntries(Object.entries(raw.names || {}).map(([k, v]) => [low(k), v]));
  for (const a of [...Object.values(ads), ...Object.values(deals), ...Object.values(names)]) if (!okAd(a)) bad(`Правила: непонятно «${a}»`);
  for (const [k, v] of Object.entries(raw.posts || {})) {
    posts[k] = (Array.isArray(v) ? v : [{ ad: v }]).map(({ from, till, ad }) => { if (!okAd(ad) || (from && !day(from)) || (till && !day(till))) bad(`Правила: непонятно, чей пост ${k}`); return { from, till, ad }; });
  }
  const texts = (raw.texts || []).map((t, i) => {
    if (!okAd(t.ad)) bad(`Правила: непонятно «${t.ad}»`);
    try { new RegExp(t.re, 'i'); } catch { bad(`Правила: не читается фраза ${i + 1}`); }
    return { id: String(t.id || i + 1), re: t.re, cat: t.cat ?? null, from: t.from, till: t.till, ad: t.ad };
  });
  return { since: raw.since, live: raw.live === true, accounts, ads, names, posts, texts, deals, about: raw.about || {}, monthNotes: raw.monthNotes || {}, rates: raw.rates || {} };
}

const phrases = rules => (rules.texts || []).map(t => ({ ...t, re: new RegExp(t.re, 'i') }));
/** Отпечаток фраз: сменились — сделки без ссылки читаем заново. */
const phrasesKey = rules => require('crypto').createHash('sha1').update(JSON.stringify((rules.texts || []).map(t => [t.id, t.re]))).digest('hex').slice(0, 10);

/** Реклама точно наша, а ролик не определить. Слова «не видно» узнаёт lib/adReports.js. */
const UNKNOWN = letter => `Реклама ${LETTER[letter].toUpperCase()}, не видно какой ролик`;

const clean = name => String(name).replace(/\s+(рилс|reels?)(?=\s|$).*$/i, '').replace(/\s*[—-]\s*Копия.*$/i, '').replace(/\s+\d{1,2}\.\d{1,2}(\.\d{2,4})?$/, '').trim() || String(name);
const owner = url => String(url || '').match(/instagram\.com\/([\w.]+)\/(?:p|reel)\//)?.[1]?.toLowerCase() || '';

/**
 * Чья это реклама. Известные объявления — из правил и из выбора владельца. Новое относим сами, только если пост
 * вышел в профиле, где до сих пор была реклама одного направления; иначе ждём, пока владелец покажет, чьё оно.
 */
function sorter({ rules, picks = {}, units = [], days = [] }) {
  const unit = new Map(units.map(u => [u._id, u])), info = new Map();
  for (const d of days) { const x = info.get(d.adId) || { id: d.adId, name: d.name, campaign: d.campaign, first: d.date, last: d.date, spent: 0, people: 0 }; if (d.date < x.first) x.first = d.date; if (d.date >= x.last) { x.last = d.date; x.name = d.name || x.name; } x.spent += d.spent; x.people += d.people; info.set(d.adId, x); }
  const known = x => rules.ads[x.id] || rules.ads[x.campaign] || rules.names?.[low(clean(x.name))] || null;
  const profiles = new Map();
  for (const x of info.values()) { const k = known(x) || picks[x.id], o = owner(unit.get(x.id)?.url); if (k && o) profiles.set(o, (profiles.get(o) || new Set()).add(k[0])); }
  const ads = new Map(), fresh = [];
  for (const x of info.values()) {
    const u = unit.get(x.id), own = profiles.get(owner(u?.url)), pick = picks[x.id], letter = pick?.[0] || (own?.size === 1 && !own.has('X') ? [...own][0] : null);
    const ad = known(x) || (pick === 'X' ? 'X' : letter ? `${letter}|${clean(x.name)}` : null);
    if (ad) ads.set(x.id, ad); else fresh.push({ id: x.id, name: clean(x.name), spent: x.spent, people: x.people, first: x.first });
  }
  const byPost = new Map();
  for (const x of info.values()) { const p = unit.get(x.id)?.post; if (p && ads.has(x.id)) byPost.set(p, [...(byPost.get(p) || []), { ...x, ad: ads.get(x.id) }]); }
  /** Один пост могли крутить дважды: берём то объявление, что шло в день обращения или закончилось не раньше чем за три дня. */
  function find(key, day) {
    const soon = new Date(+new Date(day) - 3 * 864e5).toISOString().slice(0, 10);
    const own = [...new Set((byPost.get(key) || []).filter(x => x.first <= day && x.last >= soon).map(x => x.ad))];
    if (own.length === 1) return own[0];
    if (own.length > 1 && own.every(a => a !== 'X' && a[0] === own[0][0])) return `${own[0][0]}|${UNKNOWN(own[0][0])}`;
    return (rules.posts[key] || []).find(p => (!p.from || day >= p.from) && (!p.till || day <= p.till))?.ad || null;
  }
  const byId = id => ads.get(id) || rules.ads[id] || null;
  return { ads, fresh, find, byId, unit };
}

module.exports = { readRules, BadRules, sorter, phrases, phrasesKey, clean, UNKNOWN, LETTER, FUNNELS, READ, bday };
