/**
 * Канбан R&D (Битрикс24, проект 31): кто перевёл задачу из «Завершённых техлистов»
 * дальше — тот и становится ответственным.
 *
 * Конструктор берёт подписанный техлист и тащит карточку в «3D моделирование»: задача
 * должна сразу стать его, без ручной смены ответственного. То же на каждом следующем
 * этапе (Чертёж, Норма расхода, Образец, Передали на производство).
 *
 * Как определяем «кто перевёл»: в истории задачи (tasks.task.history.list) есть запись
 * STAGE с пользователем. Меняем ответственного, только если последний перенос НОВЕЕ
 * последней смены ответственного: если после переноса кто-то сам назначил другого
 * человека, его решение не перебиваем. Наша же смена ответственного становится
 * самой свежей записью — повторно задача не трогается. Состояние хранить не нужно.
 *
 * Когда проверяем: Битрикс шлёт исходящий вебхук ONTASKUPDATE на /api/techlist-form/b24-event,
 * а мы пробегаем задачи проекта, изменённые с прошлой проверки. Тело события не читаем
 * (ему не нужно доверять — проверка всё берёт из самого Битрикса). На Render free сервер
 * засыпает, и событие, разбудившее его, может потеряться — поэтому при старте проверяем
 * задачи за двое суток, а пока сервер не спит — ещё и каждую минуту.
 */
const axios = require('axios');
const { STAGES, APPROVAL_STAGE_TITLE, BEFORE_APPROVAL_TITLES, reworkUrl, taskUrl, CONSTRUCTOR_STAGES, shortName } = require('./rndBitrix');
const { buildFromTasks } = require('./techlistMessage');

const GROUP_ID = process.env.TECHLIST_GROUP_ID || '31';
// Этапы после «Завершённых техлистов»: Техлисты с подписью, 3D, Чертёж, Норма расхода,
// Образец, Передали на производство.
const AUTO_STAGES = new Set((process.env.RND_AUTO_STAGES || '2285,2287,2289,2291,2293,2295').split(','));

let lastSweep = Date.now() - 48 * 3600 * 1000;
const status = { lastEventAt: null, lastSweepAt: null, lastChange: null };
let running = null;
let again = false;

function client() {
  const hook = process.env.B24_TASKS_WEBHOOK;
  if (!hook) return null;
  return axios.create({ baseURL: hook.replace(/\/?$/, '/'), timeout: 60000 });
}

async function call(c, method, params) {
  const { data } = await c.post(`${method}.json`, params);
  if (data.error) throw new Error(`${method}: ${data.error_description || data.error}`);
  return data;
}

// «Завершённые техлисты» = этап утверждения. Перенесли туда задачу — собираем сообщение
// «Техлист на утверждение» из данных задач заказа (описание + PDF техлиста) и пишем его
// в чат каждой задачи заказа. Чего-то не хватает — возвращаем в «Обработку техлиста»
// и пишем, чего именно. Изделия одного заказа (общая метка ТЛ-…) идут одним сообщением
// и переходят в «Завершённые» вместе.
const orderTag = t => Object.values(t.tags || {}).map(x => x.title).find(x => /^ТЛ-/.test(x)) || '';
const PRE_APPROVAL = new Set([STAGES.request, STAGES.processing, STAGES.approval]);

async function loadFull(c, id) {
  const { result } = await call(c, 'tasks.task.get', { taskId: id, select: ['ID', 'TITLE', 'DESCRIPTION', 'TAGS', 'STAGE_ID', 'GROUP_ID', 'CREATED_BY', 'RESPONSIBLE_ID', 'UF_TL_CATEGORY', 'UF_TL_CLIENT', 'UF_TL_MANAGER', 'UF_TL_PRODUCT', 'UF_TL_PARAMS', 'UF_TL_QTY', 'UF_TL_PRICE'] });
  const files = (await call(c, 'task.item.getfiles', { TASKID: id })).result || [];
  return { ...result.task, files };
}

// Техлист завершён (перенесли в «Завершённые техлисты») — PDF сразу уходит менеджеру
// В ЛИЧНЫЕ СООБЩЕНИЯ (решение пользователя 01.12.2026). Сообщение идёт от владельца вебхука.
// ЛС: im.dialog.get → папка чата im.disk.folder.get → PDF задачи скачиваем (disk.file.get) и
// загружаем в папку чата (disk.folder.uploadfile) → im.disk.file.commit с текстом.
// Нужны права вебхука «im» и «disk». Пока их нет (или что-то не вышло) — запасной вариант:
// комментарий в чате задачи с упоминанием менеджера и PDF во вложении.
// Менеджер = постановщик задачи (так ставим карточки R&D); если постановщик = ответственный —
// ищем по полю «Менеджер» в справочнике ниже.
const MANAGER_IDS = { 'Айчүрөк': '4431', 'Абдил': '88257', 'Саламат': '6539', 'Муктарали': '16799', 'Айзат': '80535' };

async function sendPdfDirect(c, userId, files, text) {
  const dlg = (await call(c, 'im.dialog.get', { DIALOG_ID: userId })).result;
  const chatId = dlg?.id || dlg?.chat_id;
  if (!chatId) throw new Error('im.dialog.get: нет id чата');
  const folder = (await call(c, 'im.disk.folder.get', { CHAT_ID: chatId })).result;
  const ids = [];
  for (const f of files) {
    const info = (await call(c, 'disk.file.get', { id: f.FILE_ID })).result;
    const { data } = await axios.get(info.DOWNLOAD_URL, { responseType: 'arraybuffer', timeout: 120000 });
    const up = (await call(c, 'disk.folder.uploadfile', {
      id: folder.ID, data: { NAME: f.NAME }, fileContent: [f.NAME, Buffer.from(data).toString('base64')], generateUniqueName: true,
    })).result;
    ids.push(up.ID);
  }
  if (ids.length) await call(c, 'im.disk.file.commit', { CHAT_ID: chatId, FILE_ID: ids, MESSAGE: text });
  else await call(c, 'im.message.add', { DIALOG_ID: userId, MESSAGE: text });
}

async function sendToManager(c, t) {
  const files = (t.files || []).filter(f => /\.pdf$/i.test(f.NAME || '') && /техлист|techlist/i.test(f.NAME || ''));
  const manager = String(t.ufTlManager || '').trim();
  let id = String(t.createdBy || '');
  if (!id || id === String(t.responsibleId || '')) {
    const key = Object.keys(MANAGER_IDS).find(k => manager.includes(k));
    id = key ? MANAGER_IDS[key] : '';
  }
  const first = (manager.split(/\s+/).pop() || '').trim();
  const dmText = `${first ? first + ', т' : 'Т'}ехлист готов — «${t.title}».\nКарточка: ${taskUrl(t.id)}`
    + (files.length ? '' : '\n⚠️ PDF техлиста к задаче не приложен.');
  if (id) {
    try {
      await sendPdfDirect(c, id, files, dmText);
      console.log(`[rnd-auto-assign] задача ${t.id}: техлист отправлен менеджеру в ЛС (${manager || id}, ${files.length} PDF)`);
      return 'dm';
    } catch (e) {
      console.error(`[rnd-auto-assign] задача ${t.id}: ЛС менеджеру не ушло (${e.message}) — пишу в чат задачи`);
    }
  }
  const who = id ? `[USER=${id}]${manager || 'Менеджер'}[/USER]` : (manager || 'Менеджер');
  const fields = { POST_MESSAGE: `${who}, техлист готов — «${t.title}».\n`
    + (files.length ? 'PDF техлиста — во вложении.' : '⚠️ PDF техлиста к задаче не приложен.') };
  if (files.length) fields.UF_FORUM_MESSAGE_DOC = files.map(f => `n${f.FILE_ID}`);
  await call(c, 'task.commentitem.add', { TASKID: t.id, fields });
  console.log(`[rnd-auto-assign] задача ${t.id}: техлист отправлен менеджеру в чат задачи ${manager || id || '—'} (${files.length} PDF)`);
  return 'comment';
}

async function checkApproval(c, task, list) {
  const moves = list.filter(h => h.field === 'STAGE').sort((a, b) => b.id - a.id);
  const move = moves.find(h => h.value?.to === APPROVAL_STAGE_TITLE) || moves[0];
  if (!move) return null;
  const at = new Date(move.createdDate).getTime();
  const TechlistApproval = require('../models/TechlistApproval');
  const done = await TechlistApproval.exists({
    taskId: String(task.id), kind: { $in: ['approval', 'restore'] },
    $or: [{ moveId: String(move.id) }, { createdAt: { $gte: new Date(at - 15 * 60 * 1000), $lte: new Date(at + 2 * 60 * 1000) } }],
  });
  if (done) return null;

  const moved = await loadFull(c, task.id);
  let order = [moved];
  const tag = orderTag(moved);
  if (tag) {
    const r = await call(c, 'tasks.task.list', { filter: { GROUP_ID, TAG: tag }, select: ['ID', 'STAGE_ID', 'TAGS'] });
    const ids = (r.result.tasks || []).filter(t => orderTag(t) === tag && PRE_APPROVAL.has(String(t.stageId))).map(t => String(t.id));
    order = [];
    for (const id of [...new Set([String(task.id), ...ids])].sort((a, b) => a - b)) {
      order.push(id === String(task.id) ? moved : await loadFull(c, id));
    }
  }

  const { problems, message } = buildFromTasks(order, moved);
  try { await sendToManager(c, moved); } catch (e) { console.error('[rnd-auto-assign] отправка менеджеру', task.id, e.message); }
  // Возврат незаполненных карточек временно выключен (просьба пользователя 30.11.2026):
  // задача остаётся в «Завершённых», сообщение на утверждение не отправляется.
  // Включить обратно — env TECHLIST_BOUNCE=1.
  if (problems.length && process.env.TECHLIST_BOUNCE !== '1') {
    await TechlistApproval.create({ taskId: String(task.id), kind: 'approval', moveId: String(move.id), message: `без проверки (возврат выключен): ${problems.join('; ')}` });
    status.lastChange = { at: new Date().toISOString(), task: task.id, skipped: problems };
    console.log(`[rnd-auto-assign] задача ${task.id}: данных не хватает (${problems.join('; ')}), возврат выключен — оставили в «${APPROVAL_STAGE_TITLE}»`);
    return 'skipped';
  }
  if (problems.length) {
    await TechlistApproval.create({ taskId: String(task.id), kind: 'bounce', moveId: String(move.id), message: problems.join('; ') });
    await call(c, 'tasks.task.update', { taskId: task.id, fields: { STAGE_ID: STAGES.processing } });
    await call(c, 'task.commentitem.add', { TASKID: task.id, fields: { POST_MESSAGE:
      `⚠️ Не отправлено на утверждение — задача возвращена в «Обработку техлиста». Не хватает:\n`
      + problems.map(p => `• ${p}`).join('\n')
      + `\n\nЗаполните поля в блоке «Пользовательские поля» карточки задачи (кнопка внизу карточки), приложите PDF и снова перенесите в «${APPROVAL_STAGE_TITLE}».` } });
    status.lastChange = { at: new Date().toISOString(), task: task.id, bounced: problems };
    console.log(`[rnd-auto-assign] задача ${task.id}: на утверждение не хватает — ${problems.join('; ')}`);
    return 'bounced';
  }

  for (const t of order) {
    const id = String(t.id);
    await TechlistApproval.create({ taskId: id, kind: 'approval', moveId: id === String(task.id) ? String(move.id) : '', message });
    await call(c, 'task.commentitem.add', { TASKID: id, fields: { POST_MESSAGE:
      `${message}\n\nКлиент просит изменения? [url=${reworkUrl(id)}]Вернуть на доработку[/url]` } });
    if (String(t.stageId) !== STAGES.approval) await call(c, 'tasks.task.update', { taskId: id, fields: { STAGE_ID: STAGES.approval } });
  }
  status.lastChange = { at: new Date().toISOString(), task: task.id, approval: order.map(t => t.id) };
  console.log(`[rnd-auto-assign] на утверждение: задачи ${order.map(t => t.id).join(', ')}`);
  return 'approval';
}

// Из «Завершённых техлистов» назад (в «Заявку» или «Обработку») — только через
// «Вернуть на доработку» с комментарием, что изменить. Утащили вручную — возвращаем
// в «Завершённые» (с записью restore, чтобы проверка утверждения её не выкинула).
async function checkRework(c, task, list) {
  const move = list.filter(h => h.field === 'STAGE').sort((a, b) => b.id - a.id)[0];
  if (!move || move.value?.from !== APPROVAL_STAGE_TITLE || !BEFORE_APPROVAL_TITLES.includes(move.value?.to)) return null;
  const at = new Date(move.createdDate).getTime();
  const TechlistApproval = require('../models/TechlistApproval');
  const ok = await TechlistApproval.exists({
    taskId: String(task.id), kind: { $in: ['rework', 'bounce'] },
    createdAt: { $gte: new Date(at - 15 * 60 * 1000), $lte: new Date(at + 2 * 60 * 1000) },
  });
  if (ok) return null;
  await TechlistApproval.create({ taskId: String(task.id), kind: 'restore' });
  await call(c, 'tasks.task.update', { taskId: task.id, fields: { STAGE_ID: STAGES.approval } });
  await call(c, 'task.commentitem.add', { TASKID: task.id, fields: { POST_MESSAGE:
    `⚠️ Задача возвращена в «${APPROVAL_STAGE_TITLE}». Если клиент просит изменения, верните её через `
    + `[url=${reworkUrl(task.id)}]Вернуть на доработку[/url] и напишите, что изменить.` } });
  status.lastChange = { at: new Date().toISOString(), task: task.id, restored: true };
  console.log(`[rnd-auto-assign] задача ${task.id} «${task.title}»: утащили из утверждения без комментария — вернули`);
  return 'restored';
}

// Задачи разработчиков без техлиста (сами создали себе карточку: постановщик = ответственный, нет тегов
// «Техлист: …» / «ТЛ-…») — постановщиком по умолчанию ставим руководителя, Каныметова Адилета
// (решение пользователя 30.11.2026). Если постановщик уже другой человек — не трогаем.
const DEV_DEFAULT_CREATOR = process.env.RND_DEFAULT_CREATOR || '88337';
async function checkDevTask(c, task) {
  const tags = Object.values(task.tags || {}).map(x => x.title || x);
  if (tags.some(x => /^Техлист: |^ТЛ-/.test(x))) return null;
  const creator = String(task.createdBy || ''), resp = String(task.responsibleId || '');
  if (!creator || creator !== resp || creator === DEV_DEFAULT_CREATOR) return null;
  await call(c, 'tasks.task.update', { taskId: task.id, fields: { CREATED_BY: DEV_DEFAULT_CREATOR } });
  console.log(`[rnd-auto-assign] задача ${task.id} «${task.title}»: без техлиста — постановщик Каныметов Адилет`);
  return 'creator';
}

async function checkTask(c, task) {
  try { await checkDevTask(c, task); } catch (e) { console.error('[rnd-auto-assign] постановщик', task.id, e.message); }
  const stage = String(task.stageId);
  const isApproval = stage === STAGES.approval;
  const isEarly = stage === STAGES.request || stage === STAGES.processing;
  if (!isApproval && !isEarly && !AUTO_STAGES.has(stage)) return null;
  const { result } = await call(c, 'tasks.task.history.list', { taskId: task.id });
  const list = result.list || [];
  if (isApproval) return checkApproval(c, task, list);
  if (isEarly) return checkRework(c, task, list);
  const lastOf = field => list.filter(h => h.field === field).sort((a, b) => b.id - a.id)[0];
  const move = lastOf('STAGE');
  if (!move) return null;
  const reassign = lastOf('RESPONSIBLE_ID');
  if (reassign && reassign.id > move.id) return null; // после переноса ответственного уже меняли
  const mover = String(move.user?.id || '');
  if (!mover || mover === String(task.responsibleId)) return null;
  const fields = { RESPONSIBLE_ID: mover };
  if (CONSTRUCTOR_STAGES.has(String(task.stageId))) {
    // Конструктор взял карточку — дописываем тег «Конструктор: Имя» (прежние теги не теряем:
    // TAGS в Битриксе заменяется целиком). Несколько конструкторов на разных этапах — все остаются в тегах.
    const { result } = await call(c, 'tasks.task.get', { taskId: task.id, select: ['ID', 'TAGS'] });
    const tags = Object.values(result.task?.tags || {}).map(x => x.title || x);
    const tag = `Конструктор: ${shortName(move.user?.name || '') || mover}`;
    if (!tags.includes(tag)) fields.TAGS = [...tags, tag];
  }
  await call(c, 'tasks.task.update', { taskId: task.id, fields });
  status.lastChange = { at: new Date().toISOString(), task: task.id, to: mover };
  console.log(`[rnd-auto-assign] задача ${task.id} «${task.title}»: ${move.value?.to} → ответственный ${move.user.name} ${move.user.lastName || ''}`);
  return mover;
}

async function sweepOnce() {
  const c = client();
  if (!c) return;
  const since = new Date(lastSweep - 60 * 1000); // минута запаса на расхождение часов
  const startedAt = Date.now();
  let start = 0;
  for (;;) {
    const data = await call(c, 'tasks.task.list', {
      filter: { GROUP_ID, '>=CHANGED_DATE': since.toISOString() },
      select: ['ID', 'TITLE', 'STAGE_ID', 'RESPONSIBLE_ID', 'CREATED_BY', 'TAGS'],
      start,
    });
    for (const t of data.result.tasks || []) {
      try { await checkTask(c, t); } catch (e) { console.error('[rnd-auto-assign]', t.id, e.message); }
    }
    if (data.next === undefined) break;
    start = data.next;
  }
  lastSweep = startedAt;
  status.lastSweepAt = new Date(startedAt).toISOString();
}

// События приходят пачками (перенос карточки = несколько обновлений) — проверки не
// запускаем параллельно: если во время проверки пришло ещё событие, пройдём ещё раз.
function sweep() {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do { again = false; await sweepOnce(); } while (again);
    } catch (e) {
      console.error('[rnd-auto-assign] проверка не удалась:', e.message);
    } finally {
      running = null;
    }
  })();
  return running;
}

function start() {
  if (!process.env.B24_TASKS_WEBHOOK) return;
  setTimeout(sweep, 15 * 1000);
  setInterval(sweep, 60 * 1000).unref();
}

module.exports = { sweep, start, checkTask, status, sendToManager, loadFull, client };
