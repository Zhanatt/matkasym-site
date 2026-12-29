// Маткасым → Лалафо: фоновая часть.
// Раз в минуту спрашивает сайт (POST /api/lalafo-ext/next), не пора ли публиковать.
// Сайт сам решает по окну, интервалу, дневной норме и лимитам категорий. Если пора —
// открываем lalafo.kg/ad/post и отдаём объявление content.js, он заполняет форму.
// Результат возвращаем на сайт (POST /api/lalafo-ext/result/:id).
//
// Service worker Chrome засыпает, поэтому всё состояние — в chrome.storage.local:
//   cfg:  { siteUrl, token, on }
//   busy: { item, mode, tabId, startedAt, filled }
//   log:  последние 30 строк для окна расширения

const POST_URL = 'https://lalafo.kg/ad/post';
const BUSY_MAX = 25 * 60e3;   // дольше — считаем, что объявление потеряли

const get = keys => chrome.storage.local.get(keys);
const set = obj => chrome.storage.local.set(obj);

async function log(text) {
  const { log = [] } = await get('log');
  const line = `${new Date().toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })} ${text}`;
  await set({ log: [line, ...log].slice(0, 30) });
}

async function api(path, body) {
  const { cfg = {} } = await get('cfg');
  if (!cfg.siteUrl || !cfg.token) throw new Error('Не настроено: адрес сайта и ключ');
  const res = await fetch(cfg.siteUrl.replace(/\/+$/, '') + '/api/lalafo-ext' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Lalafo-Token': cfg.token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Сайт ответил ${res.status}`);
  return data;
}

async function finish(result) {
  const { busy } = await get('busy');
  if (!busy) return;
  await set({ busy: null });
  try {
    await api(`/result/${busy.item._id}`, result);
  } catch (e) {
    await log('Не смог сообщить сайту результат: ' + e.message);
  }
  await log(result.ok ? `Размещено: ${busy.item.title}` : `Не вышло: ${busy.item.title} — ${result.error}`);
  if (!result.ok) notify('Объявление не опубликовано', `${busy.item.title}: ${result.error}`);
}

function notify(title, message) {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icon.png', title, message: String(message).slice(0, 250) }, () => void chrome.runtime.lastError);
}

async function tick() {
  const { cfg = {}, busy } = await get(['cfg', 'busy']);
  if (!cfg.on || !cfg.siteUrl || !cfg.token) return;
  if (busy) {
    if (Date.now() - busy.startedAt > BUSY_MAX) await finish({ ok: false, error: 'Не дождался результата за 25 минут' });
    return;
  }
  let next;
  try { next = await api('/next', {}); } catch (e) { await log('Сайт: ' + e.message); return; }
  if (!next.item) {
    await set({ wait: { reason: next.reason, nextAt: next.nextAt || null, at: Date.now() } });
    return;
  }
  await set({ wait: null });
  const tab = await chrome.tabs.create({ url: POST_URL, active: next.mode === 'confirm' });
  await set({ busy: { item: next.item, mode: next.mode, tabId: tab.id, startedAt: Date.now(), filled: false } });
  await log(`Открыл форму: ${next.item.title}`);
}

// Фото качаем здесь: у фоновой части есть доступ к хостам фото, у страницы Лалафо — нет.
async function loadPhotos(urls) {
  const out = [];
  for (const [i, url] of (urls || []).entries()) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Фото ${i + 1} не скачалось (${res.status})`);
    const blob = await res.blob();
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let j = 0; j < buf.length; j += 0x8000) bin += String.fromCharCode(...buf.subarray(j, j + 0x8000));
    const type = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
    out.push({ name: `photo${i + 1}.${type === 'image/png' ? 'png' : 'jpg'}`, type, b64: btoa(bin) });
  }
  return out;
}

async function fill(tabId) {
  const { busy } = await get('busy');
  if (!busy || busy.tabId !== tabId || busy.filled) return;
  await set({ busy: { ...busy, filled: true } });
  let photos;
  try { photos = await loadPhotos(busy.item.photos); }
  catch (e) { await finish({ ok: false, error: e.message }); return; }
  // content.js может ещё не успеть подняться — пробуем несколько раз
  for (let i = 0; i < 10; i++) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'fill', item: busy.item, mode: busy.mode, photos });
      return;
    } catch { await new Promise(r => setTimeout(r, 1500)); }
  }
  await finish({ ok: false, error: 'Страница Лалафо не ответила — возможно, вы не вошли в аккаунт' });
}

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  const { busy } = await get('busy');
  if (!busy || busy.tabId !== tabId) return;
  const url = info.url || tab.url || '';
  if (!busy.filled && info.status === 'complete') {
    if (url.startsWith(POST_URL)) fill(tabId);
    // Лалафо увёл со страницы подачи до заполнения — обычно на вход в аккаунт
    else if (/^https:\/\/lalafo\.kg\//.test(url)) finish({ ok: false, error: 'Лалафо не открыл форму подачи — войдите в аккаунт в этом Chrome' });
    return;
  }
  // Форму заполнили, и вкладка ушла со страницы подачи — Лалафо принял объявление
  if (busy.filled && info.url && /^https:\/\/lalafo\.kg\//.test(info.url) && !info.url.startsWith(POST_URL)) {
    finish({ ok: true, url: info.url });
  }
});

chrome.tabs.onRemoved.addListener(async tabId => {
  const { busy } = await get('busy');
  if (busy && busy.tabId === tabId) finish({ ok: false, error: 'Вкладку с формой закрыли до публикации' });
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'result') { finish(msg.result).then(() => reply({ ok: true })); return true; }
  if (msg.type === 'log') { log(msg.text); return false; }
  if (msg.type === 'tick') { tick().then(() => reply({ ok: true })); return true; }
  if (msg.type === 'ping') { api('/ping').then(d => reply(d), e => reply({ error: e.message })); return true; }
  if (msg.type === 'notify') { notify(msg.title, msg.message); return false; }
  return false;
});

chrome.alarms.create('tick', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'tick') tick(); });
