/**
 * Какие ключи приняты, а каких не хватает. Владелец видит это на странице «Реклама»: ключи он вписывает на Render
 * сам, а сами значения сервер никому не показывает.
 */
const { cleanHook, isLeaked } = require('../bitrixHook');
const bitrix = require('./bitrix');
const meta = require('./meta');

const RIGHTS = { crm: 'CRM', imopenlines: 'Открытые линии' };

async function hook(name, need) {
  if (!process.env[name]) return { ok: false, text: 'Ключ не добавлен' };
  const url = cleanHook(process.env[name]);
  if (!url) return { ok: false, text: 'Это не адрес вебхука. Он начинается с https:// и содержит /rest/' };
  if (isLeaked(url)) return { ok: false, text: 'Это прежний ключ, он был виден всем. Нужен новый вебхук' };
  try {
    const b24 = bitrix.connect({ hook: url }), has = (await b24.scopes()).map(String), missing = need.filter(s => !has.includes(s));
    if (missing.length) return { ok: false, text: `Ключ принят, но не хватает прав: ${missing.map(s => RIGHTS[s]).join(', ')}` };
    return await b24.admin() ? { ok: true, text: 'Ключ принят' } : { ok: false, text: 'Ключ принят, но создал его не администратор Битрикса: часть сделок ему не видна' };
  } catch (e) { return { ok: false, text: e instanceof bitrix.Busy ? 'Битрикс просит подождать, проверю позже' : `Битрикс ключ не принял. ${e.message}` }; }
}

async function ads(accounts) {
  const api = meta.connect(); if (!api) return { ok: false, text: 'Ключ не добавлен' };
  try {
    const { rights, accounts: seen } = await api.access();
    if (!rights.includes('ads_read')) return { ok: false, text: 'Ключ принят, но у него нет разрешения ads_read' };
    const lost = accounts.filter(a => !seen.includes(a));
    if (!seen.length) return { ok: false, text: 'Ключ принят, но системному пользователю не назначен ни один рекламный аккаунт' };
    return lost.length ? { ok: false, text: `Ключ принят, но не назначены аккаунты: ${lost.map(a => `…${a.slice(-4)}`).join(', ')}` } : { ok: true, text: `Ключ принят, рекламных аккаунтов: ${seen.length}` };
  } catch (e) { return { ok: false, text: `Meta ключ не приняла. ${e.message}` }; }
}

async function checkKeys(accounts = []) {
  const [site, deals, spend] = [await hook('BITRIX_WEBHOOK', ['crm']), await hook('BITRIX_ADS_WEBHOOK', ['crm', 'imopenlines']), await ads(accounts)];
  return { site, deals, spend, at: new Date() };
}

module.exports = { checkKeys };
