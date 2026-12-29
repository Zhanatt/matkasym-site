const $ = id => document.getElementById(id);
const msg = t => { $('msg').textContent = t; };

async function show() {
  const { cfg = {}, log = [], wait, busy } = await chrome.storage.local.get(['cfg', 'log', 'wait', 'busy']);
  $('site').value = cfg.siteUrl || 'https://matkasym-site.onrender.com';
  $('token').value = cfg.token || '';
  $('on').checked = !!cfg.on;
  if (busy) msg(`Сейчас публикуется: ${busy.item.title}`);
  else if (wait) msg(`${wait.reason}${wait.nextAt ? `\nСледующее: ${new Date(wait.nextAt).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : ''}`);
  $('log').textContent = log.join('\n');
}

// Адрес сайта не из списка в manifest — просим доступ к нему
async function allow(siteUrl) {
  // request без предварительной проверки: окно разрешения Chrome показывает только
  // по нажатию кнопки, а уже выданный доступ он подтверждает молча
  return chrome.permissions.request({ origins: [new URL(siteUrl).origin + '/*'] });
}

$('save').onclick = async () => {
  const siteUrl = $('site').value.trim().replace(/\/+$/, '');
  const token = $('token').value.trim();
  try { new URL(siteUrl); } catch { msg('Адрес сайта написан неверно'); return; }
  if (!(await allow(siteUrl))) { msg('Без доступа к сайту расширение не сможет брать очередь'); return; }
  const { cfg = {} } = await chrome.storage.local.get('cfg');
  await chrome.storage.local.set({ cfg: { ...cfg, siteUrl, token } });
  const r = await chrome.runtime.sendMessage({ type: 'ping' });
  msg(r.error ? `Ошибка: ${r.error}` : `Связь есть. Очередь на сайте ${r.enabled ? 'включена' : 'на паузе'}, «Разместить» ${r.mode === 'auto' ? 'нажимает расширение' : 'нажимаете вы'}.`);
};

$('on').onchange = async e => {
  const { cfg = {} } = await chrome.storage.local.get('cfg');
  await chrome.storage.local.set({ cfg: { ...cfg, on: e.target.checked } });
  msg(e.target.checked ? 'Включено. Раз в минуту расширение спрашивает сайт, не пора ли публиковать.' : 'Выключено на этом компьютере.');
};

$('now').onclick = async () => {
  msg('Спрашиваю сайт…');
  await chrome.runtime.sendMessage({ type: 'tick' });
  setTimeout(show, 500);
};

show();
