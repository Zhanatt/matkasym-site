/**
 * Остатки, которые присылает сама 1С (скрипт server/1c/ostatki.js на её сервере).
 *
 * Своих правил, какой товар какой и какой склад считать, здесь нет: посылка
 * превращается в такой же лист, какой 1С сохраняет в Excel («Код | Товар | Ед.изм |
 * склады», папки — вложенностью строк), и идёт через applyStockUpload. Поэтому
 * остаток получается тот же, что от загрузки руками, а «Откатить» и предпросмотр
 * с решениями работают без изменений.
 *
 * Здесь только то, чего у ручной загрузки нет: человек не смотрит на цифры, и
 * подозрительную посылку надо остановить самим (judge).
 */
const crypto = require('crypto');
const xlsx   = require('xlsx');
const { BASES, normNameLoose } = require('./stockBases');
const { applyStockUpload } = require('./stockSync');
const { withStockLock } = require('./stockLock');
const { keyOfName } = require('./tubes');
const { parsePrices, handlePrices, describePrices, dropOldUndo } = require('./feedPrices');
const { withDrafts } = require('./drafts');
const stockDirectory = require('./stockDirectory');
const stockRaw = require('./stockRaw');
const { StockFeed, StockFeedRun } = require('../models/StockFeed');
const Product     = require('../models/Product');
const StockBackup = require('../models/StockBackup');

const SITE_URL = process.env.SITE_URL || 'https://matkasym-site.onrender.com';

// Q-top — отдельная база в Казахстане, туда скрипт не ставили
const FEED_BASES = ['matkasym', 'makein', 'tubes'];

const LIMITS = {
  zeroCards:  100,    // столько же, сколько красное предупреждение в предпросмотре
  zeroShare:  0.2,    // …или пятая часть карточек с остатком
  stockedDrop: 0.8,   // товаров с остатком стало меньше 80% прошлого раза
  sumDrop:    0.5,    // общий остаток базы упал вдвое
  sumRise:    3,      // …или вырос втрое
  silentRuns: 2,      // пропущено подряд запусков по расписанию — сообщаем, что 1С молчит
  fileHours:  24,     // посылку старше суток руками не применяем: остатки уже другие
};
const KEEP_RUNS = 200;

const sha     = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const isFeedBase = b => FEED_BASES.includes(b);
// Трубы приходят из базы Matkasym тем же скриптом, поэтому и ключ у них её
const keyBase = b => BASES[b].feedKey || b;
const BOT     = { name: 'Автообмен с 1С', email: '' };

// ── Посылка ─────────────────────────────────────────────────────────────────

/**
 * Разбор и проверка целостности. Формат:
 *   { v: 1, base, readAt, warehouses: [имя], folders: [[папка, подпапка…]],
 *     items: [[код, название, номер папки | -1, [остаток по складам], единица]],   — единицу сайт сверяет только у труб, остальным она для посредника
 *     check: { items, totals: [сумма по складам] },
 *     every?, at?, awaitBy?: из запуска по расписанию — раз в сколько часов ждать посылку, в какое время её шлют и к какому сроку ждать следующую,
 *     prices?: { types: [{ key, name, currency }], rows: [[номер товара, розн., опт., дилер.]], counts } | { error },
 *     otherPrices?: { types: [{ name, currency, som, count }], rows: [[номер товара, цена1, ...]] } | { error } — только для справочника (lib/stockRaw.js) }
 * check скрипт считает отдельно при чтении: не сошлось — посылка неполная.
 */
function parseBatch(raw, base) {
  let b;
  try { b = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)); }
  catch { throw new Error('Посылка пришла не целиком или испорчена.'); }
  if (b?.v !== 1) throw new Error('Скрипт на сервере 1С другой версии. Обновите его.');
  if (b.base !== base) throw new Error(`Посылка от базы «${b.base}», а ключ от «${base}».`);
  const ok = Array.isArray(b.warehouses) && Array.isArray(b.folders) && Array.isArray(b.items) && b.check
    && b.items.every(i => Array.isArray(i) && typeof i[0] === 'string' && typeof i[1] === 'string' && i[1].trim()
      && Array.isArray(i[3]) && i[3].length === b.warehouses.length && i[3].every(Number.isFinite)
      && (i[2] === -1 || Array.isArray(b.folders[i[2]])));
  if (!ok) throw new Error('В посылке не хватает данных.');
  if (!b.items.length) throw new Error('1С не вернула ни одного товара.');

  const { warehouses, groupWarehouses = [], feedWarehouses } = BASES[base];
  const need = feedWarehouses || [...warehouses, ...groupWarehouses.flatMap(g => g.warehouses)];
  if (need.some(re => !b.warehouses.some(w => re.test(w)))) {
    throw new Error(`Не хватает нужного склада. Пришли: ${b.warehouses.join(', ') || 'ни одного'}.`);
  }
  // Парсер Make-in берёт первый подходящий склад, остальные молча пропускает; у труб склад один
  if (feedWarehouses && (b.warehouses.length !== need.length || need.some(re => b.warehouses.filter(w => re.test(w)).length !== 1))) {
    throw new Error(`${need.length === 1 ? 'Нужен ровно один склад, трубопроката' : 'Нужны ровно два склада, основной и коммерческий'}. Пришли: ${b.warehouses.join(', ')}. Уточните строку «${need.length === 1 ? 'Склад труб' : 'Склады'}» в настройках скрипта.`);
  }

  const totals = b.warehouses.map((_, w) => b.items.reduce((n, i) => n + i[3][w], 0));
  const same = b.check.items === b.items.length
    && totals.every((t, w) => Math.abs(t - Number(b.check.totals?.[w])) < 0.01);
  if (!same) throw new Error('Посылка неполная: суммы по складам не сходятся с 1С.');
  const every  = Number.isInteger(b.every) && b.every >= 1 && b.every <= 24 ? b.every : 0;
  const at = every && Array.isArray(b.at) && b.at.length <= 24 && b.at.every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) ? b.at : [];
  const by = new Date(at.length ? b.awaitBy : NaN), wait = by - Date.now();
  const readAt = new Date(b.readAt);
  return {
    ...b, rawPrices: b.prices, totals, every, at, awaitBy: wait > -3600e3 && wait < 3 * 86400e3 ? by : null, prices: parsePrices(b.prices, b.items, base), readAt: isNaN(readAt) ? null : readAt,
    stocked: b.items.filter(i => i[3].some(q => q > 0)).length,
  };
}

/**
 * Какие строки взять. 1С отдаёт весь справочник, а в отчёте нет позиций, по которым
 * давно ничего не было. Такая пустая тёзка перебила бы настоящий товар у карточки
 * без кода, поэтому нулевую позицию с занятым названием пропускаем — если только
 * её код не записан у карточки: тогда ноль и есть её настоящий остаток.
 */
function pickItems(items, ownedCodes) {
  const has  = i => i[3].some(q => q !== 0);
  const names = new Set(items.filter(has).map(i => normNameLoose(i[1])));
  return items.filter(i => has(i) || ownedCodes.has(i[0].trim()) || !names.has(normNameLoose(i[1])));
}

/**
 * Трубы: в 1С один размер бывает заведён несколько раз («ПФ Труба Ф16*0,5мм» и она же «пробный»),
 * а карточка на сайте одна и берёт одну строку. Складываем метры одинаковых размеров.
 * Код и название оставляем той позиции, чей код уже записан у карточки, иначе той, где метров больше.
 */
function mergeTubes(items, ownedCodes) {
  const out = [], byKey = new Map();
  for (const it of items) {
    const key = keyOfName(it[1]);
    if (!key || notMeters(it)) { out.push(it); continue; }
    if (!byKey.has(key)) { byKey.set(key, []); out.push(key); }
    byKey.get(key).push(it);
  }
  return out.map(x => {
    if (typeof x !== 'string') return x;
    const same = byKey.get(x);
    const main = same.find(i => ownedCodes.has(i[0].trim())) || same.reduce((a, b) => (b[3][0] > a[3][0] ? b : a));
    // Метры дробные: 0,1 + 0,2 не должно стать 0,30000000000000004
    return [main[0], main[1], main[2], main[3].map((_, w) => Math.round(same.reduce((n, i) => n + i[3][w], 0) * 1000) / 1000), main[4]];
  });
}

// Без единицы считаем метрами, как и раньше: остаток труб ведут в них
const isMeters  = u => /^(м|метр\S*|м\.?\s*п|пог\S*\s*м\S*)\.?$/i.test(String(u).trim());
const notMeters = it => !!String(it[4] || '').trim() && !isMeters(it[4]);

/** Посылка → Excel в виде отчёта 1С. */
function buildWorkbook(batch, items) {
  // Трубы сайт читает из оборотной ведомости: остаток — дебет сальдо на конец периода
  if (BASES[batch.base].report === 'turnover') {
    return toFile(xlsx.utils.aoa_to_sheet([['Наименование', 'Код', 'Не в метрах', 'Сальдо на конец периода'], ['', '', '', 'Дебет'], ['', '', '', 'Количество'],
      ...items.map(i => [i[1].trim(), i[0].trim(), notMeters(i) ? i[4] : '', i[3][0]])]));
  }
  // Make-in разбирается построчно: папка с суммой раздела стала бы там товаром, поэтому их не выводим
  const flat = !!BASES[batch.base].legacyParser;
  const root = { kids: new Map(), items: [] };
  for (const it of items) {
    let node = root;
    for (const name of (it[2] >= 0 && !flat ? batch.folders[it[2]] : [])) {
      if (!node.kids.has(name)) node.kids.set(name, { kids: new Map(), items: [] });
      node = node.kids.get(name);
    }
    node.items.push(it);
  }
  const blank = batch.warehouses.map(() => '');
  const unit = flat ? [] : ['Ед.изм'];
  const rows = [['Код', 'Товар', ...unit, ...batch.warehouses], ['', '', ...unit.map(() => ''), ...batch.warehouses.map(() => 'Остаток')]];
  const levels = [0, 0];
  const add = (row, level) => { rows.push(row); levels.push(Math.min(level, 7)); };
  // Единица у товара условная: сайт её отрезает, но по пустой узнаёт папку. Make-in пишет её в названии.
  const walk = (node, level) => {
    for (const [code, name, , qty] of node.items) add(flat ? [code.trim(), `${name.trim()}, шт`, ...qty] : [code.trim(), name.trim(), 'шт', ...qty], level);
    for (const [name, kid] of node.kids) { add(['', name, '', ...blank], level); walk(kid, level + 1); }
  };
  walk(root, 0);

  const ws = xlsx.utils.aoa_to_sheet(rows);
  ws['!rows'] = levels.map(level => (level ? { level } : {}));
  return toFile(ws);
}
function toFile(ws) {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, 'Остатки 1С');
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true });
}

// ── Проверки ────────────────────────────────────────────────────────────────

/** Можно ли записать без человека. before/after — остаток базы: Map<id, число>. → причины, если нельзя */
function judge({ batch, result, before, after, baseline }) {
  const out = [];
  if (baseline) {
    const gone  = baseline.warehouses.filter(w => !batch.warehouses.includes(w));
    const extra = batch.warehouses.filter(w => !baseline.warehouses.includes(w));
    if (gone.length)  out.push(`Пропал склад: ${gone.join(', ')}.`);
    if (extra.length) out.push(`Появился новый склад: ${extra.join(', ')}.`);
    if (batch.stocked < baseline.stocked * LIMITS.stockedDrop) out.push(`Товаров с остатком стало ${batch.stocked}, в прошлый раз было ${baseline.stocked}.`);
  } else out.push('Первая посылка: её нужно посмотреть и применить вручную.');

  if (batch.items.some(i => !i[0].trim() && i[3].some(q => q > 0))) out.push('У части товаров с остатком нет кода.');
  if (!result.matched) out.push('Ни один товар не совпал с карточками сайта.');

  const had   = [...before].filter(([, n]) => n > 0);
  const zeros = had.filter(([id]) => !(after.get(id) > 0)).length;
  if (zeros > LIMITS.zeroCards || (zeros >= 10 && zeros > had.length * LIMITS.zeroShare)) {
    out.push(`Обнулится карточек: ${zeros} из ${had.length} с остатком.`);
  }
  const sum = m => [...m.values()].reduce((n, x) => n + x, 0);
  const was = sum(before), now = sum(after);
  if (was >= 100 && now < was * LIMITS.sumDrop) out.push(`Общий остаток упал с ${was} до ${now}.`);
  if (was >= 100 && now > was * LIMITS.sumRise) out.push(`Общий остаток вырос с ${was} до ${now}.`);
  return out;
}

// ── Приём ───────────────────────────────────────────────────────────────────

async function checkKey(base, key) {
  const feed = isFeedBase(base) && key ? await StockFeed.findOne({ base: keyBase(base) }) : null;
  if (!feed?.keyHash || !crypto.timingSafeEqual(Buffer.from(sha(key)), Buffer.from(feed.keyHash))) return null;
  // Режим, журнал и сравнение с прошлой посылкой у труб свои
  return feed.base === base ? feed : StockFeed.findOneAndUpdate({ base }, { $set: { base } }, { new: true, upsert: true });
}

/** Загрузку откатили после включения — сама 1С её повторить не должна. */
const rolledBack = feed => StockBackup.exists({ base: feed.base, restoredAt: { $gt: feed.modeAt || new Date(0) } });

/**
 * Принять посылку. → { status, run, text } — text печатает скрипт на сервере 1С.
 * dryRun — пробная отправка: посчитать и ничего не менять, даже если включена автозапись.
 */
async function receive(feed, raw, { dryRun = false } = {}) {
  const base = feed.base;
  if (feed.mode === 'off' && !dryRun) return { status: 'off', text: 'Приём остатков выключен на сайте.' };
  try {
    return await withStockLock(() => withDrafts(() => handle(feed, raw, dryRun)));
  } catch (e) {
    if (e.code === 'STOCK_BUSY') return { status: 'busy', text: e.message };
    console.error('[stockFeed]', e.message);
    const prev = await lastRun(base);
    const run  = await saveRun(feed, { status: dryRun ? 'try' : 'failed', reasons: [e.message] }, null);
    if (!dryRun && !stopped(prev)) await alertOwners(feed, run);
    return { status: 'failed', run, text: `Остатки не изменены. ${e.message}` };
  }
}

// О первой остановке пишем владельцу, о каждой следующей подряд — нет: посылки идут по расписанию
const lastRun = base => StockFeedRun.findOne({ base, status: { $ne: 'try' } }).sort({ createdAt: -1 }).lean();
const stopped = run => ['blocked', 'failed'].includes(run?.status);

async function handle(feed, raw, dryRun) {
  const base  = feed.base;
  const batch = parseBatch(raw, base);
  // Посылка дошла и читается: отсчёт тишины заново. Ручная отправка расписание не отменяет
  if (!dryRun) await StockFeed.updateOne({ base }, { $set: { heardAt: new Date(), silentAt: null, ...(batch.every ? { everyHours: batch.every, runAt: batch.at, awaitBy: batch.awaitBy } : {}) } });

  // Весь список товаров — разделу «Связи с 1С»: дальше строки с нулём отсеются. Остаткам его ошибка не мешает
  if (!dryRun && BASES[base].matchBy !== 'tube') await stockDirectory.save(batch).catch(e => console.error('[stockDirectory]', e.message));
  // Весь справочник с ценами, сырьё тоже — для отдела разработки (lib/stockRaw.js). На посылку не влияет
  if (!dryRun && BASES[base].matchBy !== 'tube') await stockRaw.save(batch, batch.rawPrices, batch.otherPrices).catch(e => console.error('[stockRaw]', e.message));

  const cards = await Product.find({ isKit: { $ne: true } }, '_id stockByBase codeByBase').lean();
  const owned = new Set(cards.map(p => String(p.codeByBase?.[base] || '').trim()).filter(Boolean));
  const tubes = BASES[base].matchBy === 'tube';
  const items = tubes ? mergeTubes(batch.items, owned) : pickItems(batch.items, owned);
  // Одна позиция в штуках не повод держать все трубы: её строку пропускаем, остаток карточки прежний
  const odd = tubes ? items.filter(notMeters) : [];
  batch.stocked -= odd.filter(i => i[3].some(q => q > 0)).length;
  const file  = buildWorkbook(batch, items);
  const fileName = `1С сама ${stamp(batch.readAt || new Date())}.xlsx`;

  // Два расчёта: первый находит переименования, второй — уже с прежним остатком у них.
  // Человека рядом нет, а обнулить товар из-за нового названия хуже, чем подождать решения.
  const first   = await applyStockUpload(file, base, BOT, { dryRun: true });
  const keepIds = first.renameSuspects.filter(r => r.cardStock > 0).map(r => r.id);
  const result  = await applyStockUpload(file, base, BOT, { dryRun: true, returnStocks: true, keepIds });

  const before = new Map(cards.map(p => [String(p._id), p.stockByBase?.[base] || 0]));
  const after  = new Map(Object.entries(result.stocksByBase).map(([id, s]) => [id, s[base] || 0]));
  const reasons = judge({ batch, result, before, after, baseline: feed.baseline });
  const same    = !result.preview.changed && !result.codeLearned && [...after].every(([id, n]) => n === before.get(id));

  let status = 'preview', backupId = '';
  if (dryRun) status = 'try';
  else if (feed.mode === 'auto') {
    if (await rolledBack(feed)) reasons.unshift('Прошлую загрузку откатили, автозапись ждёт. Включите её заново.');
    status = reasons.length ? 'blocked' : same ? 'unchanged' : 'applied';
  }
  const prev = await lastRun(base);
  const disputes = result.renameSuspects.filter(r => r.kept).map(r => (r.alike > 1 ? `${r.card}: похожих строк в 1С несколько, выберите сами` : `${r.card} → ${r.now}`));

  if (status === 'applied') {
    const fresh = result.renamed.length || disputes.join() !== (prev?.disputes || []).join();
    const r = await applyStockUpload(file, base, BOT, { locked: true, auto: true, keepIds, fileName, notifyTelegram: !!fresh });
    backupId = r.backupId || '';
  }
  if (status === 'applied' || status === 'unchanged') await setBaseline(base, batch.stocked, batch.warehouses);

  // Цены — после остатков: коды, которые запомнила эта посылка, уже на карточках
  let prices = {};
  try { prices = await handlePrices(feed, batch.prices, { dryRun, user: BOT, hold: status === 'blocked' ? 'Остатки этой посылки остановлены.' : '' }); }
  catch (e) {
    console.error('[feedPrices]', e);
    prices = { prices: { status: 'failed', reasons: [e.message] } };
  }

  const run = await saveRun(feed, {
    ...prices, status, reasons, readAt: batch.readAt, stocked: batch.stocked, disputes, backupId,
    skipped: odd.map(i => `${i[1].trim()}: ${i[3][0]} ${i[4]}`),
    warehouses: batch.warehouses.map((name, w) => ({ name, total: Math.round(batch.totals[w] * 100) / 100 })),
    summary: {
      matched: result.matched, byCode: result.matchedBy.code, codeIssues: result.codeIssues.length,
      codeLearned: result.codeLearned, ...result.preview, ...(tubes ? { mergedRows: batch.items.length - items.length } : {}),
    },
  }, status === 'preview' || status === 'blocked' ? file : null);
  if (status === 'blocked' && !stopped(prev)) await alertOwners(feed, run);
  // По расписанию человек окна не видит. Тоже один раз, а не с каждой посылкой; цифры в чат не пишем
  const now = prices.prices?.status;
  if (batch.every && ['preview', 'failed'].includes(now) && prev?.prices?.status !== now) {
    await tellOwners([now === 'failed' ? `⚠️ <b>Цены «${esc(BASES[base].label)}» из 1С не приняты</b>, на сайте прежние. Остатки идут отдельно.`
      : `💰 <b>Цены «${esc(BASES[base].label)}» из 1С ждут вас</b>. Изменится: ${prices.prices.changed}. Пока на сайте прежние.`,
    ...prices.prices.reasons.map(r => `• ${esc(r)}`), '', `<a href="${SITE_URL}/admin/stock-feed">Посмотреть в админке →</a>`].join('\n'));
  }
  return { status, run, text: describe(run) };
}

const setBaseline = (base, stocked, warehouses) =>
  StockFeed.updateOne({ base }, { $set: { baseline: { at: new Date(), stocked, warehouses } } });

async function saveRun(feed, data, file) {
  // Применить можно только свежую посылку, поэтому лист держим у неё одной.
  // Пробная и нечитаемая ничего не заменяют.
  if (!['try', 'failed'].includes(data.status)) {
    await StockFeedRun.updateMany({ base: feed.base, hasFile: true }, { $set: { hasFile: false }, $unset: { file: 1 } });
  }
  // Пришли новые цены — прошлый список устарел. Не прочитались — он ещё годится
  if (data.prices && data.status !== 'try' && !['failed', 'off'].includes(data.prices.status)) {
    await StockFeedRun.updateMany({ base: feed.base, 'prices.status': 'preview' }, { $set: { 'prices.status': 'replaced' }, $unset: { priceList: 1 } });
  }
  const run = await StockFeedRun.create({ base: feed.base, ...data, ...(file ? { file, hasFile: true } : {}) });
  const old = await StockFeedRun.find({ base: feed.base }, '_id').sort({ createdAt: -1 }).skip(KEEP_RUNS).lean();
  if (old.length) await StockFeedRun.deleteMany({ _id: { $in: old.map(o => o._id) } });
  if (data.priceDone) await dropOldUndo(feed.base);
  return run;
}

// ── Посылку применяет человек (тем же окном, что и Excel) ───────────────────

/** Свежая посылка с листом; иначе ошибка. */
async function pendingRun(id) {
  const run = await StockFeedRun.findById(id).select('+file');
  if (!run?.hasFile || !run.file) throw new Error('Эту посылку уже сменила новая. Обновите страницу.');
  if (Date.now() - run.createdAt > LIMITS.fileHours * 3600e3) throw new Error('Посылке больше суток, остатки в 1С уже другие. Отправьте новую.');
  return run;
}

async function markApplied(run, user, result) {
  await setBaseline(run.base, run.stocked, run.warehouses.map(w => w.name));
  await StockFeedRun.updateOne({ _id: run._id }, {
    $set: { status: 'applied', appliedBy: user?.name || user?.email || '', backupId: result.backupId || '', hasFile: false },
    $unset: { file: 1 },
  });
}

// ── Настройка ───────────────────────────────────────────────────────────────

async function setMode(base, mode, user) {
  if (!isFeedBase(base) || !['off', 'preview', 'auto'].includes(mode)) throw new Error('Неизвестная база или режим');
  const feed = await StockFeed.findOne({ base });
  if (mode === 'auto' && !feed?.baseline) throw new Error('Сначала примените одну посылку вручную: с ней сайт сравнивает следующие.');
  return StockFeed.findOneAndUpdate({ base }, { $set: { mode, modeAt: new Date(), modeBy: user?.name || '' } }, { new: true, upsert: true });
}

/** Новый ключ базы. Показывается один раз, прежний сразу перестаёт работать. */
async function newKey(base) {
  if (!isFeedBase(base)) throw new Error('Для этой базы автообмен ещё не сделан');
  if (keyBase(base) !== base) throw new Error(`Отдельный ключ не нужен: работает ключ «${BASES[keyBase(base)].label}».`);
  const key = crypto.randomBytes(24).toString('hex');
  await StockFeed.updateOne({ base }, { $set: { keyHash: sha(key), keyAt: new Date() } }, { upsert: true });
  return key;
}

// Посылка, которую ещё можно применить: с листом и не старше суток
const freshFrom = () => new Date(Date.now() - LIMITS.fileHours * 3600e3);
// status — что с посылкой решил приём, state — что с ней сейчас. Прошлая непримененная
// остаётся в статусе preview навсегда, и без этого так и просила бы решения.
function stateOf(run, undone) {
  if (run.status === 'applied' && run.backupId && undone.has(run.backupId)) return 'undone';
  if (!['preview', 'blocked'].includes(run.status)) return run.status;
  if (!run.hasFile) return 'replaced';
  return run.createdAt > freshFrom() ? run.status : 'expired';
}

/** Сколько решений ждут человека: посылки, а владельца ещё и цены */
async function waitingCount({ full }) {
  const [runs, prices] = await Promise.all([
    StockFeedRun.countDocuments({ hasFile: true, createdAt: { $gt: freshFrom() } }),
    full ? StockFeedRun.countDocuments({ 'prices.status': 'preview', status: { $ne: 'try' }, createdAt: { $gt: freshFrom() } }) : 0,
  ]);
  return runs + prices;
}

/**
 * Базы и журнал посылок. full — владельцу. Дизайнеру перечисляем поля поимённо: ни ключа,
 * ни цен, ни того, что допишут сюда позже, он получить не должен.
 */
async function overview({ full = false } = {}) {
  const all = await feeds();
  if (full) return all;
  const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
  return all.map(f => ({
    ...pick(f, ['base', 'label', 'mode', 'paused', 'silent', 'heardAt', 'rhythm']),
    runs: f.runs.map(r => pick(r, ['_id', 'createdAt', 'status', 'state', 'reasons', 'stocked', 'summary', 'disputes', 'skipped', 'hasFile', 'appliedBy'])),
  }));
}

async function feeds() {
  return Promise.all(FEED_BASES.map(async base => {
    const feed = (await StockFeed.findOne({ base }).lean()) || { base, mode: 'preview' };
    const runs = await StockFeedRun.find({ base }).sort({ createdAt: -1 }).limit(10).lean();
    const saved = runs.map(r => r.backupId).filter(Boolean);
    const undone = new Set(saved.length ? (await StockBackup.find({ _id: { $in: saved }, restoredAt: { $ne: null } }, '_id').lean()).map(b => String(b._id)) : []);
    for (const r of runs) {
      r.state = stateOf(r, undone);
      r.pricesOpen = r.prices?.status === 'preview' && r.status !== 'try' && r.createdAt > freshFrom();
    }
    const owner = keyBase(base) === base ? feed : await StockFeed.findOne({ base: keyBase(base) }).lean();
    return {
      base, label: BASES[base].label, mode: feed.mode, modeAt: feed.modeAt || null,
      hasKey: !!owner?.keyHash, keyAt: owner?.keyAt || null, keyOf: keyBase(base) === base ? '' : BASES[keyBase(base)].label, canAuto: !!feed.baseline,
      hasPrices: BASES[base].priceTypes.length > 0,
      priceMode: feed.priceMode || 'ask', canAutoPrices: !!feed.priceBaseline,
      rhythm: rhythm(feed), heardAt: feed.heardAt || null, silent: isSilent(feed),
      paused: feed.mode === 'auto' && !!(await rolledBack(feed)), runs,
    };
  }));
}

// Посылки ждём до этого срока. Час сверху — на ожидание сервера 1С и саму отправку
const dueAt = feed => {
  if (!feed.everyHours || !feed.heardAt || feed.mode === 'off') return null;
  const heard = new Date(feed.heardAt).getTime();
  if (!feed.awaitBy) return new Date(heard + (feed.everyHours * LIMITS.silentRuns + 1) * 3600e3);
  let by = new Date(feed.awaitBy).getTime();
  while (by <= heard) by += 86400e3;                          // после этого срока прислали руками
  return new Date(by + 3600e3);
};
const isSilent = (feed, now = new Date()) => { const due = dueAt(feed); return !!due && now > due; };

// Как должны приходить посылки, словами
const rhythm = feed => (feed.runAt?.length ? `каждый день в ${feed.runAt.join(', ').replace(/, ([^,]+)$/, ' и в $1')}` : `раз в ${feed.everyHours} ч`);

const bishkekHour = now => (now.getUTCHours() + 6) % 24;

/**
 * 1С должна была прислать остатки по расписанию и молчит: сервер выключен, задание не
 * сработало, 1С не пускает. Пишем владельцам один раз на каждую остановку, днём.
 * Зовётся каждым тиком (index.js). Спит сайт — не сработает, пока его не разбудят:
 * внешним пингом /api/cron/tick или заходом любого посетителя.
 */
async function checkSilence(now = new Date()) {
  if (bishkekHour(now) < 9 || bishkekHour(now) >= 21) return 0;
  let told = 0;
  for (const feed of await StockFeed.find({ silentAt: null, everyHours: { $gt: 0 } }).lean()) {
    if (!isSilent(feed, now)) continue;
    // Трубы шлёт тот же скрипт. Замолчал он весь — хватит одного сообщения, о Matkasym
    const owner = keyBase(feed.base) === feed.base ? null : await StockFeed.findOne({ base: keyBase(feed.base) }).lean();
    if (owner && isSilent(owner, now)) continue;
    // Отметку ставим условно: тиков два, внутренний и внешний, а сообщение нужно одно
    const claim = await StockFeed.updateOne({ base: feed.base, silentAt: null }, { $set: { silentAt: now } });
    if (!claim.modifiedCount) continue;
    const sent = await tellOwners([
      `🔕 <b>1С не присылает остатки «${BASES[feed.base].label}»</b>. Последние пришли ${stamp(new Date(feed.heardAt)).replace(/-(\d+)$/, ':$1')}.`, '',
      `Должны приходить ${rhythm(feed)}. На сайте пока прежние остатки.`,
      'Проверьте, включены ли сервер 1С и компьютер со скриптом. Причина записана в папке скрипта, в файле log\\ostatki.log.'].join('\n'));
    // Не дошло ни до кого — попробуем со следующим тиком
    if (sent) told++; else await StockFeed.updateOne({ base: feed.base }, { $set: { silentAt: null } });
  }
  return told;
}

/**
 * Для ежедневного напоминания: какие базы сегодня не обновлялись, ни сами, ни файлом.
 * У каждой свой счёт: Matkasym пришла сама — это не повод молчать о забытом файле Make-in.
 * → null, если сама не пишется ни одна: тогда напоминание работает по-прежнему;
 *   иначе [{ label, auto }] — auto: должна была прийти сама. О тишине уже сказали — не повторяем.
 */
async function staleToday(dayStart) {
  const feeds = await StockFeed.find({ mode: 'auto' }, 'base silentAt').lean();
  if (!feeds.length) return null;
  const out = [], today = { createdAt: { $gte: dayStart } };
  for (const base of FEED_BASES) {
    const feed = feeds.find(f => f.base === base);
    if (feed?.silentAt) continue;
    // Файл труб каждый день и раньше не просили
    if (!feed && keyBase(base) !== base) continue;
    // Снимок делает любая записанная загрузка, даже если ни одно число не сдвинулось
    const done = await StockBackup.exists({ base, ...today })
      || await StockFeedRun.exists({ base, status: { $in: ['applied', 'unchanged'] }, ...today });
    if (!done) out.push({ label: BASES[base].label, auto: !!feed });
  }
  return out;
}

// ── Тексты ──────────────────────────────────────────────────────────────────
const stamp = d => new Date(d.getTime() + 6 * 3600e3).toISOString().slice(0, 16).replace(/(\d+)-(\d+)-(\d+)T(\d+):(\d+)/, '$3.$2.$1 $4-$5');

const HEAD = {
  try:       'ПРОБА. На сайте ничего не изменилось. Вот что было бы:',
  preview:   'Принято. Остатки пока не изменены: посмотрите посылку в админке и нажмите «Применить».',
  blocked:   'ОСТАНОВЛЕНО. Остатки не изменены.',
  applied:   'ГОТОВО. Остатки на сайте обновлены.',
  unchanged: 'Остатки на сайте уже такие же, менять нечего.',
};

function describe(run) {
  const s = run.summary || {};
  const lines = [HEAD[run.status] || ''];
  const unit = BASES[run.base]?.unit;
  for (const w of run.warehouses) lines.push(`  Склад «${w.name}»: ${w.total}${unit ? ` ${unit}` : ''}`);
  if (s.mergedRows) lines.push(`  Сложено позиций одного размера: ${s.mergedRows}`);
  lines.push(
    `  Товаров с остатком в 1С: ${run.stocked}`,
    `  Карточек нашлось: ${s.matched || 0}, из них по коду: ${s.byCode || 0}`,
    `  Изменится карточек: ${s.changed || 0} (больше ${s.increased || 0}, меньше ${s.decreased || 0}, в ноль ${s.toZero || 0})`,
    `  Нет карточки на сайте: ${s.newRows || 0}`,
  );
  for (const z of (s.zeroedSample || []).slice(0, 10)) lines.push(`    в ноль: ${z.name} (было ${z.from})`);
  if (run.disputes.length) {
    lines.push(`  Похоже на переименование, остаток оставлен прежним: ${run.disputes.length}`);
    for (const d of run.disputes.slice(0, 10)) lines.push(`    ${d}`);
  }
  if (run.skipped?.length) {
    lines.push(`  Не в метрах, не взяты, остаток на сайте прежний: ${run.skipped.length}`);
    for (const x of run.skipped.slice(0, 10)) lines.push(`    ${x}`);
  }
  for (const r of run.reasons) lines.push(`  ! ${r}`);
  lines.push(...describePrices(run.prices));
  return lines.join('\n');
}

const esc = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function alertOwners(feed, run) {
  await tellOwners([`🛑 <b>Остатки «${esc(BASES[feed.base].label)}» из 1С остановлены</b>, на сайте ничего не изменилось.`, '',
    ...run.reasons.map(r => `• ${esc(r)}`), '', `<a href="${SITE_URL}/admin/stock-feed">Посмотреть в админке →</a>`].join('\n'));
}

/** Владельцам в Telegram. → до скольких дошло */
async function tellOwners(text) {
  let sent = 0;
  try {
    const User = require('../models/User');
    const { sendTelegramMessage } = require('./telegram');
    const owners = await User.find({ role: 'owner', telegramChatId: { $nin: [null, ''] } }, 'telegramChatId').lean();
    for (const o of owners) if (await sendTelegramMessage(o.telegramChatId, text, { disablePreview: true })) sent++;
  } catch (e) { console.error('[stockFeed] уведомление:', e.message); }
  return sent;
}

module.exports = {
  FEED_BASES, LIMITS, isFeedBase, parseBatch, pickItems, mergeTubes, buildWorkbook, judge, describe,
  checkKey, receive, pendingRun, markApplied, setMode, newKey, overview, waitingCount, staleToday, checkSilence,
};
