/**
 * Обновление остатков файлом, присланным боту в Telegram.
 *
 * Ежедневная рутина владельца: выгрузить остатки из 1С на удалённом сервере и
 * загрузить их на сайт. Второй шаг — этот модуль: файл, отправленный боту,
 * проезжает ровно тот же код, что и кнопка «Остатки» в админке (lib/stockSync.js),
 * а в ответ приходит тот же отчёт. Компьютер для этого не нужен — работает и с телефона.
 *
 * Правило доступа жёсткое: только owner и только в личном чате. Бот сидит в группах
 * и каналах ради автопубликаций, и чужая таблица, брошенная в канал, не должна
 * переписать остатки всего каталога.
 */
const StockLog = require('../models/StockLog');
const User     = require('../models/User');
const { sendTelegramMessage, downloadTelegramFile } = require('./telegram');
const crypto   = require('crypto');
const StockBackup = require('../models/StockBackup');
const { applyStockUpload, detectBaseFromBuffer, restoreBackup } = require('./stockSync');
const { BASES, BASE_KEYS, isBaseKey } = require('./stockBases');

const SITE_URL = process.env.SITE_URL || 'https://matkasym-site.onrender.com';

// Загрузка идёт минуты: за это время можно успеть прислать второй файл, и две
// bulkWrite по всему каталогу поедут внахлёст. Пока одна идёт — вторую не берём.
let busy = false;

const isExcel = name => /\.xlsx?$/i.test(String(name || ''));

// База из подписи к файлу: «matkasym», «make-in», «qtop». Пишут по-разному,
// поэтому сверяем и с ключом базы, и с её названием.
function baseFromCaption(caption = '') {
  const s = String(caption).toLowerCase().replace(/[-_\s]/g, '');
  if (!s) return '';
  return BASE_KEYS.find(k =>
    s.includes(k) || s.includes(BASES[k].label.toLowerCase().replace(/[-_\s]/g, ''))
  ) || '';
}

function formatReport(r) {
  const lines = [
    `✅ Остатки базы «${r.baseLabel}» обновлены`,
    '',
    `Совпало: <b>${r.matched}</b>` + (r.zeroed ? ` · обнулилось: <b>${r.zeroed}</b>` : ''),
  ];
  if (r.warehouses?.length) lines.push(`Склады: ${r.warehouses.join(' + ')}`);
  if (r.kitsUpdated)    lines.push(`Комплекты пересчитаны: ${r.kitsUpdated}`);
  if (r.buffersUpdated) lines.push(`Буферный запас обновлён: ${r.buffersUpdated}`);
  if (r.skuLearned)     lines.push(`Новых связей по артикулу: ${r.skuLearned}`);
  if (r.codeLearned)    lines.push(`Запомнил кодов 1С: ${r.codeLearned}`);
  if (r.codeIssues?.length) lines.push(`⚠️ Код не записан, нужно решение: <b>${r.codeIssues.length}</b> — загрузите этот же файл в админке, там видно по каждому`);

  // Переименование в 1С связь по артикулу переживает молча — о нём говорим отдельно,
  // иначе имя на сайте так и останется старым и разойдётся с базой.
  const esc = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (r.renamed?.length) {
    lines.push('', `✏️ Переименовано в 1С: <b>${r.renamed.length}</b>`);
    for (const x of r.renamed.slice(0, 5)) lines.push(`• ${esc(x.was)}\n   → ${esc(x.now)}`);
    if (r.renamed.length > 5) lines.push(`…и ещё ${r.renamed.length - 5}`);
  }
  if (r.renameSuspects?.length) {
    lines.push('', `🤔 Похоже на переименование — ${r.renameSuspects.every(x => x.kept) ? 'остаток пока прежний' : 'остаток обнулился'}: <b>${r.renameSuspects.length}</b>`);
    for (const x of r.renameSuspects.slice(0, 5)) {
      lines.push(`• ${esc(x.was)}\n   → ${esc(x.now)} (${x.stock} шт., совпадение ${x.score}%)`);
    }
    if (r.renameSuspects.length > 5) lines.push(`…и ещё ${r.renameSuspects.length - 5}`);
  }
  // Имя базы против имени карточки. У каждой базы 1С своя номенклатура, так что
  // расхождение — не обязательно ошибка: показываем счётчик и пару примеров.
  if (r.nameMismatch?.length) {
    lines.push('', `ℹ️ В этой базе названы иначе, чем на карточке: <b>${r.nameMismatch.length}</b>`);
    for (const x of r.nameMismatch.slice(0, 3)) lines.push(`• ${esc(x.card)}\n   в базе: ${esc(x.now)}`);
    if (r.nameMismatch.length > 3) lines.push(`…и ещё ${r.nameMismatch.length - 3}`);
  }

  // Новые позиции не заводим молча: в выгрузке кроме товаров лежат группы и сырьё
  const fresh = (r.newItems || []).filter(i => !i.isGroup);
  if (fresh.length) {
    lines.push('', `🆕 В 1С есть, в каталоге нет: <b>${fresh.length}</b>`);
    for (const i of fresh.slice(0, 5)) lines.push(`• ${i.name} — ${i.stock} шт.`);
    if (fresh.length > 5) lines.push(`…и ещё ${fresh.length - 5}`);
    lines.push(`<a href="${SITE_URL}/admin/stock-feed">Завести их в админке →</a>`);
  }
  return lines.join('\n');
}

/**
 * Файл из личного чата с ботом. Вызывается уже после ответа Telegram'у 200:
 * загрузка длится дольше таймаута вебхука, и Telegram прислал бы апдейт повторно.
 */
async function handleStockDocument(message) {
  const chatId = message.chat?.id;
  const doc    = message.document;
  if (!chatId || !doc) return;

  // Только личка: в группах и каналах бот живёт ради публикаций
  if (message.chat?.type !== 'private') return;
  if (!isExcel(doc.file_name)) {
    return sendTelegramMessage(chatId, '📄 Жду выгрузку остатков из 1С — файл <b>.xlsx</b>.');
  }

  const user = await User.findOne({ telegramChatId: String(chatId) });
  if (!user || user.role !== 'owner') {
    return sendTelegramMessage(chatId,
      '⛔️ Обновлять остатки может только владелец.\n\n' +
      'Если это вы — привяжите аккаунт: в админке «Пользователи» → кнопка Telegram.');
  }

  if (busy) {
    return sendTelegramMessage(chatId, '⏳ Предыдущая загрузка ещё идёт. Пришлите файл через минуту.');
  }

  busy = true;
  try {
    await sendTelegramMessage(chatId, `📥 Принял «${doc.file_name}», считаю предпросмотр…`);
    const buffer = await downloadTelegramFile(doc.file_id);

    // Базу берём из подписи, иначе определяем по шапке файла. Не угадываем:
    // загрузка не в ту базу обнулит остатки всего каталога.
    const asked = baseFromCaption(message.caption);
    const base  = asked || detectBaseFromBuffer(buffer);
    if (!base || !isBaseKey(base)) {
      return await sendTelegramMessage(chatId,
        '🤔 Не понял, из какой базы выгрузка — шапка не похожа ни на одну.\n\n' +
        'Пришлите файл ещё раз и напишите базу в подписи: ' +
        BASE_KEYS.map(k => `<code>${k}</code>`).join(' / '));
    }

    // Сначала предпросмотр: ничего не пишем, пока владелец не нажмёт «Применить».
    const preview = await applyStockUpload(buffer, base, user, { dryRun: true, fileName: doc.file_name });
    const token = crypto.randomBytes(6).toString('hex');
    prunePending();
    pending.set(token, { buffer, base, fileName: doc.file_name, userId: String(user._id), chatId, at: Date.now() });
    await sendTelegramMessage(chatId, formatPreview(preview), {
      disablePreview: true,
      reply_markup: { inline_keyboard: [[
        { text: '✅ Применить', callback_data: `st:ok:${token}` },
        { text: '✖️ Отмена',    callback_data: `st:no:${token}` },
      ]] },
    });
  } catch (e) {
    console.error('[stockBot]', e);
    await sendTelegramMessage(chatId, `❌ Не получилось: ${e.message}`);
  } finally {
    busy = false;
  }
}

// ── Предпросмотр и подтверждение ────────────────────────────────────────────
// Файл ждёт решения в памяти. Render может перезапуститься — тогда кнопка
// честно скажет, что файл надо прислать ещё раз.
const pending = new Map();           // token → { buffer, base, fileName, userId, chatId, at }
const PENDING_TTL = 60 * 60 * 1000;
function prunePending() {
  for (const [k, v] of pending) if (Date.now() - v.at > PENDING_TTL) pending.delete(k);
}

const escHtml = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function formatPreview(r) {
  const p = r.preview || {};
  const lines = [
    `👀 <b>Предпросмотр</b> — база «${escHtml(r.baseLabel)}». Ещё ничего не записано.`,
    '',
    `Совпало строк: <b>${r.matched}</b>`,
    `Изменится карточек: <b>${p.changed || 0}</b>` +
      ` (↑ ${p.increased || 0} · ↓ ${p.decreased || 0} · обнулится <b>${p.toZero || 0}</b>)`,
    `Новых строк (карточек нет): <b>${p.newRows || 0}</b> — сами не заводятся`,
  ];
  if (r.warehouses?.length) lines.push(`Склады: ${escHtml(r.warehouses.join(' + '))}`);
  const z = (p.zeroedSample || []).slice(0, 8);
  if (z.length) {
    lines.push('', '⚠️ Обнулятся (самые крупные):');
    for (const c of z) lines.push(`• ${escHtml(c.name)}: ${c.from} → 0`);
    if ((p.toZero || 0) > z.length) lines.push(`…и ещё ${p.toZero - z.length}`);
  }
  // Раньше о переименованиях бот сообщал только ПОСЛЕ записи — когда товар уже обнулён
  const sus = r.renameSuspects || [];
  if (sus.length) {
    lines.push('', `✏️ Похоже, переименовали в 1С: <b>${sus.length}</b>. Если применить здесь, их остаток станет 0:`);
    for (const x of sus.slice(0, 5)) lines.push(`• ${escHtml(x.was)}\n   → ${escHtml(x.now)} (${x.stock} шт.)`);
    if (sus.length > 5) lines.push(`…и ещё ${sus.length - 5}`);
    lines.push(`Чтобы не потерять их, нажмите «Отмена» и загрузите файл <a href="${SITE_URL}/admin">в админке</a>: там пары можно связать до записи.`);
  }
  if (r.codeIssues?.length) lines.push('', `⚠️ По коду 1С нужно решение: <b>${r.codeIssues.length}</b> — видно в предпросмотре в админке`);
  // Половина каталога в ноль — почти наверняка не тот файл или не та база
  if ((p.toZero || 0) > 100) lines.push('', '🛑 Обнуляется очень много — проверьте, та ли база и тот ли отчёт.');
  return lines.join('\n');
}

async function tgApi(method, body) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return r.json().catch(() => null);
}

/** Кнопки под предпросмотром и отчётом. true — колбэк наш (st:…). */
async function handleStockCallback(cb) {
  const data = String(cb.data || '');
  if (!data.startsWith('st:')) return false;
  const [, action, arg] = data.split(':');
  const chatId = cb.message?.chat?.id;
  const answer = (text, alert = false) => tgApi('answerCallbackQuery', { callback_query_id: cb.id, text, show_alert: alert });
  const dropButtons = () => tgApi('editMessageReplyMarkup', {
    chat_id: chatId, message_id: cb.message?.message_id, reply_markup: { inline_keyboard: [] } });

  const user = await User.findOne({ telegramChatId: String(cb.from?.id) });
  if (!user || user.role !== 'owner') { await answer('Решает только владелец', true); return true; }

  if (action === 'no') {
    pending.delete(arg);
    await dropButtons();
    await answer('Отменено');
    await sendTelegramMessage(chatId, '✖️ Загрузка отменена, остатки не тронуты.');
    return true;
  }

  if (action === 'ok') {
    const job = pending.get(arg);
    if (!job) { await dropButtons(); await answer('Файл устарел — пришлите его ещё раз', true); return true; }
    if (busy) { await answer('Идёт другая загрузка, подождите минуту', true); return true; }
    pending.delete(arg);
    busy = true;
    await dropButtons();
    await answer('Применяю…');
    // Запись идёт минуты, а вебхук ждёт ответа секунды — иначе Telegram пришлёт
    // колбэк повторно. Поэтому применяем в фоне.
    (async () => { try {
      const report = await applyStockUpload(job.buffer, job.base, user, { fileName: job.fileName });
      await sendTelegramMessage(chatId, formatReport(report), {
        disablePreview: true,
        ...(report.backupId ? { reply_markup: { inline_keyboard: [[
          { text: '↩️ Откатить эту загрузку', callback_data: `st:undo:${report.backupId}` },
        ]] } } : {}),
      });
    } catch (e) {
      console.error('[stockBot]', e);
      await sendTelegramMessage(chatId, `❌ Не получилось: ${escHtml(e.message)}`);
    } finally { busy = false; } })();
    return true;
  }

  if (action === 'undo') {
    const b = await StockBackup.findById(arg, 'base createdAt restoredAt').lean();
    if (!b) { await answer('Снимок не найден', true); return true; }
    const newer = await StockBackup.countDocuments({ base: b.base, restoredAt: null, createdAt: { $gt: b.createdAt } });
    if (newer) { await answer('После неё были другие загрузки — откатите их в админке', true); return true; }
    try {
      const r = await restoreBackup(arg, user);
      await dropButtons();
      await answer('Откатил');
      await sendTelegramMessage(chatId, `↩️ Загрузка базы «${escHtml(r.baseLabel)}» откачена: возвращено ${r.restored} карточек.`);
    } catch (e) { await answer(e.message, true); }
    return true;
  }
  return true;
}

// ── Напоминание, если выгрузки за день не было ──────────────────────────────
// Дёргается внешним cron'ом вместе с автопубликациями: на бесплатном Render
// сервис засыпает и собственный таймер не идёт.

const BISHKEK_OFFSET_H = 6;          // UTC+6, без переходов на летнее время
const REMIND_FROM_HOUR = 11;         // раньше выгрузку обычно ещё не делали
const REMIND_TO_HOUR   = 14;         // после — напоминать поздно, день прошёл

let remindedOn = '';                 // «2026-08-14», чтобы не повторяться за тик

const bishkekNow = () => new Date(Date.now() + BISHKEK_OFFSET_H * 3600 * 1000);

/** stale — из staleToday; null — автообмена нет */
function remindText(stale) {
  if (!stale) return '⏰ Остатки сегодня ещё не обновлялись.\n\nПришлите выгрузку из 1С сюда файлом — обновлю сам.';
  return ['⏰ Остатки сегодня ещё не обновлялись:', ...stale.map(b => (b.auto
    ? `• ${b.label}: 1С должна была прислать их сама. Проверьте журнал обмена в админке и сервер 1С. Пока можно прислать выгрузку сюда файлом.`
    : `• ${b.label}: пришлите выгрузку сюда файлом — обновлю сам.`))].join('\n');
}

async function remindIfNoStockToday() {
  const now  = bishkekNow();
  const hour = now.getUTCHours();
  if (hour < REMIND_FROM_HOUR || hour >= REMIND_TO_HOUR) return null;

  const day = now.toISOString().slice(0, 10);
  if (remindedOn === day) return null;

  // Начало суток по Бишкеку в UTC
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - BISHKEK_OFFSET_H * 3600 * 1000);
  // Включён автообмен — каждая база отвечает за себя (staleToday). Нет — хватает любой загрузки за день
  const stale = await require('./stockFeed').staleToday(dayStart);
  const uploaded = stale ? !stale.length : await StockLog.exists({ source: 'excel', createdAt: { $gte: dayStart } });
  if (uploaded) { remindedOn = day; return null; }

  const owners = await User.find({ role: 'owner', telegramChatId: { $nin: [null, ''] } }, 'telegramChatId').lean();
  for (const o of owners) {
    await sendTelegramMessage(o.telegramChatId, remindText(stale));
  }
  remindedOn = day;
  return owners.length;
}

module.exports = { handleStockDocument, handleStockCallback, remindIfNoStockToday, remindText, formatReport, baseFromCaption };
