/**
 * Загрузка остатков из выгрузки 1С — общий код для всех входов.
 *
 * Входов два и они должны вести себя одинаково: кнопка «Остатки» в админке
 * и файл, отправленный боту в Telegram. Логика тут нетривиальная (связь по
 * артикулу, комплекты, буферные алерты, «пропал из выгрузки»), второй копии
 * у неё быть не должно.
 */
const xlsx = require('xlsx');

const SITE_URL = process.env.SITE_URL || 'https://matkasym-site.onrender.com';

const Product  = require('../models/Product');
const StockLog = require('../models/StockLog');
const StockBackup = require('../models/StockBackup');
const { uploadRawBuffer } = require('./media');
const { sendBufferStockAlerts, sendTelegramMessage } = require('./telegram');
const { zoneOf } = require('./bufferZones');
const {
  BASES, BASE_KEYS, isBaseKey, parseStockRows, parseTurnoverRows, looksLikeGroup, detectColumns, findSkuColumn, findCodeColumn, alignNameColumn, codeText,
  STOCK_SUM_BASES, normName, normSku, normNameLoose, toInt, crossedBuffer, PRICE_TYPES, stripUnitTail,
} = require('./stockBases');
const { keyOfName } = require('./tubes');
const { matchProducts, codeOf } = require('./stockMatch');
const { withStockLock } = require('./stockLock');
const stockReview = require('./stockReview');
const { withDrafts, withHidden } = require('./drafts');

// ── Make-in: старый формат выгрузки ─────────────────────────────────────────
// Шапка ищется по строке, где в колонке A стоит «Товар»:
//   строка N   — склады:     "Товар" | "1 Основной склад" | "Коммерческий склад" | "Итого"
//   строка N+1 — показатели: "Остаток" | "Минимальный остаток" | "Сумма" | …
// Показатель относится к ближайшему складу слева. Склады кроме основного и
// коммерческого (Итого, Виртуальный, Вен агент) игнорируются.
// В старых выгрузках колонок минимума нет — тогда minOsn/minKomm остаются null.
// «Коммерческий склад» в 1С Make-in бывает записан с одной «м» — «Комерческий»
// (выгрузки с 28.09.2026). По точному слову колонка не находилась, остаток брался
// из пустой запасной колонки, и коммерческий склад целиком уходил в ноль.
const isKommCol = t => /ком+ерческ/i.test(String(t || ''));

function detectStockColumns(rows) {
  const fallback = { colOsn: 4, colKomm: 19, minOsn: null, minKomm: null, dataStart: 7, skuCol: -1, codeCol: -1 };

  let headRow = -1;
  for (let ri = 0; ri <= 12; ri++) {
    if (String((rows[ri] || [])[0] || '').trim().toLowerCase() === 'товар') { headRow = ri; break; }
  }
  if (headRow < 0) return fallback;

  const groups = [];
  (rows[headRow] || []).forEach((cell, c) => {
    const t = String(cell || '').trim().toLowerCase();
    if (!t || c === 0) return;
    groups.push({ col: c, key: t.includes('основной') ? 'Osn' : isKommCol(t) ? 'Komm' : null });
  });
  if (!groups.some(g => g.key)) return fallback;

  const out = {
    colOsn: null, colKomm: null, minOsn: null, minKomm: null, dataStart: headRow + 2,
    // Артикул: в Make-in его выводят в отчёт не всегда, поэтому колонка необязательна
    skuCol:  findSkuColumn([rows[headRow] || [], rows[headRow + 1] || []]),
    // Код есть у каждой позиции и переживает переименование — см. lib/stockMatch.js
    codeCol: findCodeColumn([rows[headRow] || [], rows[headRow + 1] || []]),
  };
  (rows[headRow + 1] || []).forEach((cell, c) => {
    const t = String(cell || '').trim().toLowerCase();
    if (!t.includes('остаток')) return;
    const g = groups.filter(x => x.col <= c).pop();
    if (!g || !g.key) return;
    const field = (t.includes('минимальн') ? 'min' : 'col') + g.key;
    if (out[field] === null) out[field] = c;
  });
  if (out.colOsn === null && out.colKomm === null) return fallback;
  if (out.colOsn === null)  out.colOsn  = fallback.colOsn;
  if (out.colKomm === null) out.colKomm = fallback.colKomm;
  return out;
}

// Есть ли в файле разметка склада Make-in. Отдельно от detectStockColumns:
// тот при неудаче возвращает fallback-колонки и никогда не говорит «не моё».
function looksLikeMakein(rows) {
  for (let ri = 0; ri <= 12; ri++) {
    const row = rows[ri] || [];
    if (String(row[0] || '').trim().toLowerCase() !== 'товар') continue;
    return row.some(isKommCol);
  }
  return false;
}

// Похоже ли на оборотную ведомость по ТМЗ (отчёт склада трубопроката):
// в шапке «Наименование» и группа «Сальдо на конец периода».
function looksLikeTurnover(rows) {
  for (let ri = 0; ri < Math.min(rows.length, 20); ri++) {
    const row = rows[ri] || [];
    if (String(row[0] || '').trim().toLowerCase() !== 'наименование') continue;
    return row.some(c => /сальдо\s+на\s+конец/i.test(String(c || '')));
  }
  return false;
}

/**
 * Какой базе принадлежит выгрузка. Нужно там, где базу не выбирают руками
 * (файл, присланный боту): у каждой базы своя шапка и свои склады.
 *
 * Подошла ровно одна — берём её. Ни одной или сразу несколько — возвращаем ''
 * и спрашиваем человека: загрузка не в ту базу обнуляет остатки всего каталога,
 * а угадывание тут стоит дороже лишнего вопроса.
 */
function detectBase(rows) {
  const hit = [];
  if (detectColumns(rows, BASES.matkasym)) hit.push('matkasym');
  if (looksLikeMakein(rows))               hit.push('makein');
  if (detectColumns(rows, BASES.qtop))     hit.push('qtop');
  if (looksLikeTurnover(rows))             hit.push('tubes');
  return hit.length === 1 ? hit[0] : '';
}

/**
 * Выгрузка точно от выбранной базы? Иначе — ошибка с подсказкой, какая база похожа.
 * Make-in разбирается старым парсером с запасными колонками: на чужом файле он не
 * падает, а молча читает пустые ячейки и обнуляет весь каталог. Поэтому для него
 * требуем узнаваемую шапку («Товар» + коммерческий склад).
 */
function assertFileMatchesBase(rows, baseKey) {
  const detected = detectBase(rows);
  const label = k => BASES[k]?.label || k;
  if (detected && detected !== baseKey) {
    throw new Error(
      `Файл похож на выгрузку базы «${label(detected)}», а выбрана «${label(baseKey)}». ` +
      `Выберите базу «${label(detected)}» или проверьте, тот ли отчёт выгружен. Остатки не изменены.`);
  }
  if (BASES[baseKey].legacyParser && !looksLikeMakein(rows)) {
    throw new Error(
      `Не узнаю выгрузку Make-in: нет шапки «Товар» со складами «Основной» и «Коммерческий». ` +
      `Загрузка такого файла обнулила бы остатки Make-in у всего каталога. Остатки не изменены.`);
  }
}

// Уровень вложенности каждой строки листа. В !rows номера строк абсолютные, а
// sheet_to_json считает от начала диапазона (выгрузка 1С бывает с A2) — сдвигаем.
function rowLevels(ws, count) {
  const info = ws['!rows'];
  if (!info) return null;
  const from = ws['!ref'] ? xlsx.utils.decode_range(ws['!ref']).s.r : 0;
  return Array.from({ length: count }, (_, i) => info[i + from]?.level || 0);
}

// Буферный запас товара: 1С ведёт минимум по каждому складу отдельно —
// берём больший, меньший игнорируем. 0 означает "в 1С не задан".
const bufferFromMins = (a, b) => Math.max(toInt(a), toInt(b));

// ── Догадка «позицию переименовали» ─────────────────────────────────────────
// Сравниваем имена по словам, а не по буквам: в 1С обычно правят одно слово
// («Стол Асыл» → «Стол Асыл дуб»), и посимвольное расстояние на таком хвосте
// врёт. Односимвольные куски выбрасываем, кириллические двойники латиницы
// сводит normNameLoose — в номенклатуре они намешаны внутри одного слова.
const nameTokens = (s) => [...new Set(
  String(s || '').toLowerCase().split(/[^0-9a-zа-яё]+/i)
    .map(t => normNameLoose(t)).filter(t => t.length > 1)
)];

// Доля общих слов от более длинного имени. Порога два: обычно хватает 0.6,
// но у коротких имён («Труба 25») одно общее слово — это половина названия,
// и такому совпадению верить нельзя.
const SIMILAR_MIN = 0.6;
const SIMILAR_MIN_SHORT = 0.85;

function scoreTokens(a, b) {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  const common = a.filter(t => setB.has(t)).length;
  if (!common) return 0;
  const score = common / Math.max(a.length, b.length);
  const need = common >= 2 ? SIMILAR_MIN : SIMILAR_MIN_SHORT;
  return score >= need ? score : 0;
}

/**
 * Пары «товар пропал из выгрузки» ↔ «строка выгрузки никому не досталась».
 * Ничего не применяем автоматически: ошибка увела бы остаток на чужую карточку.
 * Возвращаем только догадки, человек решает сам.
 *
 * Перебор идёт не всех со всеми: строим индекс по словам и считаем схожесть
 * лишь с теми строками, где есть хотя бы одно общее слово.
 */
function guessRenames(missing, freeRows, baseKey) {
  if (!missing.length || !freeRows.length) return [];

  const rowTokens = freeRows.map(r => nameTokens(r.name || r.raw || ''));
  const byToken = new Map();
  rowTokens.forEach((tokens, i) => {
    for (const t of tokens) {
      if (!byToken.has(t)) byToken.set(t, []);
      byToken.get(t).push(i);
    }
  });

  const pairs = [];
  for (const p of missing) {
    const tokens = nameTokens(p.fullName || p.name || '');
    const candidates = new Set();
    for (const t of tokens) for (const i of byToken.get(t) || []) candidates.add(i);
    // Размер трубы стоит в названии: другой размер — другая труба, а не новое имя прежней
    const tube = BASES[baseKey].matchBy === 'tube' && keyOfName(p.fullName || p.name || '');
    for (const i of candidates) {
      if (tube && keyOfName(freeRows[i].name || freeRows[i].raw || '')) continue;
      const score = scoreTokens(tokens, rowTokens[i]);
      if (score) pairs.push({ score, p, i });
    }
  }

  // Лучшие пары первыми, и каждый товар и каждая строка участвуют один раз:
  // иначе одна новая строка «переименовалась» бы сразу из трёх карточек.
  // При равном счёте — по названиям: порядок строк в посылках 1С каждый раз другой,
  // и карточка без размера («Электрощит этажный») получала бы каждый раз новую пару.
  const rowName = i => String(freeRows[i].name || freeRows[i].raw || '').trim();
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  pairs.sort((a, b) => b.score - a.score || cmp(String(a.p._id), String(b.p._id))
    || cmp(rowName(a.i), rowName(b.i)) || cmp(String(freeRows[a.i].code || ''), String(freeRows[b.i].code || '')));
  const usedP = new Set(), usedI = new Set();
  const out = [];
  for (const { score, p, i } of pairs) {
    const pid = String(p._id);
    if (usedP.has(pid) || usedI.has(i)) continue;
    usedP.add(pid); usedI.add(i);
    const row = freeRows[i];
    // Сколько разных названий 1С похожи на карточку одинаково: больше одного — это не догадка, а жребий
    const alike = new Set(pairs.filter(x => x.p === p && x.score === score && (x.i === i || !usedI.has(x.i))).map(x => normName(rowName(x.i)))).size;
    out.push({
      id:    pid,
      card:  p.fullName || p.name || '',
      sku:   p.skuByBase?.[baseKey] || p.sku || '',
      was:   p.nameByBase?.[baseKey] || p.fullName || p.name || '',
      now:   String(row.name || row.raw || '').trim(),
      stock: row.stock,
      code:  row.code || '',
      line:  row.line,       // строка файла — по ней пару связывают прямо в предпросмотре
      score: Math.round(score * 100),
      alike,
    });
  }
  return out;
}

// Короткое сообщение владельцам: в 1С сменили название номенклатуры.
// Список режем — в отчёте загрузки видно всё, а в Telegram важен сам факт.
async function notifyRenames(baseKey, renamed, suspects) {
  const User = require('../models/User');
  const owners = await User.find({ role: 'owner', telegramChatId: { $nin: [null, ''] } }, 'telegramChatId').lean();
  if (!owners.length) return;

  const esc = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = [`<b>✏️ В базе «${BASES[baseKey].label}» переименовали номенклатуру</b>`];

  if (renamed.length) {
    lines.push('', `Точно (товар нашёлся по коду или артикулу): <b>${renamed.length}</b>`);
    for (const r of renamed.slice(0, 5)) lines.push(`• ${esc(r.was)}\n   → ${esc(r.now)}`);
    if (renamed.length > 5) lines.push(`…и ещё ${renamed.length - 5}`);
  }
  if (suspects.length) {
    const kept = suspects.filter(r => r.kept).length;
    lines.push('', `Похоже на переименование — ${kept === suspects.length ? 'остаток пока прежний' : 'остаток обнулился'}: <b>${suspects.length}</b>`);
    for (const r of suspects.slice(0, 5)) lines.push(`• ${esc(r.was)}\n   → ${esc(r.now)} (${r.stock} шт., совпадение ${r.score}%)`);
    if (suspects.length > 5) lines.push(`…и ещё ${suspects.length - 5}`);
  }
  lines.push('', `<a href="${SITE_URL}/admin/stock-feed">Разобрать в матрице →</a>`);

  for (const o of owners) await sendTelegramMessage(o.telegramChatId, lines.join('\n'), { disablePreview: true });
}

/**
 * Разбирает файл выгрузки и записывает остатки базы baseKey.
 * Один товар лежит в нескольких базах 1С, поэтому загрузка правит только свой ключ
 * stockByBase[base], а stock пересчитывается как сумма по базам. Базы друг друга не обнуляют.
 *
 * @param {Buffer} buffer  — xlsx как есть
 * @param {string} baseKey — makein | matkasym | qtop
 * @param {object} user    — кто загрузил (для журнала остатков)
 * @param {object} opts    — { notifyTelegram } слать ли владельцам письмо о переименованиях
 *   links   — [{ id, line, name }]: «эта карточка — вот эта строка файла», решено в предпросмотре
 *   keepIds — карточки, которым оставить прежний остаток базы, хотя в файле их нет
 *   auto    — прислала сама 1С (lib/stockFeed.js): снимки таких загрузок считаем отдельно
 *   locked  — замок на запись уже взял вызывающий
 * @returns отчёт: сколько совпало, обнулилось, какие позиции 1С не найдены в каталоге
 */
async function applyStockUpload(buffer, baseKey, user, opts = {}) {
  // Черновики остаток получают наравне с карточками: иначе строка 1С снова стала бы «новой»
  if (opts.dryRun || opts.locked) return withDrafts(() => runUpload(buffer, baseKey, user, opts));
  return withStockLock(() => withDrafts(() => runUpload(buffer, baseKey, user, opts)));
}

async function runUpload(buffer, baseKey, user, opts) {
  if (!isBaseKey(baseKey)) throw new Error(`Неизвестная база 1С: ${baseKey}`);
  // dryRun — предпросмотр: всё посчитать, ничего не записать и никому не написать
  const dryRun = !!opts.dryRun;

  // Уровни вложенности строк xlsx отдаёт только с cellStyles; нужны они одной Matkasym
  const wb   = xlsx.read(buffer, { type: 'buffer', ...(BASES[baseKey].trimUnit ? { cellStyles: true } : {}) });
  const ws   = wb.Sheets[wb.SheetNames[0]];
  const sheet = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });
  // «Код» в отчёте встаёт перед названием — возвращаем название в колонку A
  const align = alignNameColumn(sheet);
  const rows  = align(sheet);
  // Тот же лист текстом, как в Excel на экране: у кода, сохранённого числом, ведущие
  // нули есть только там. Нужен лишь файлам с колонкой «Код», поэтому лениво.
  const getText = () => align(xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false }));

  // Файл не той базы — отказ, а не «попробуем». 16.12.2026 выгрузку Matkasym
  // («Товар, Ед.изм», склады ГП) загрузили кнопкой Make-in: шапку Make-in парсер не
  // нашёл, взял запасные колонки, ни одно имя не совпало, и у 551 товара обнулился
  // остаток Make-in. Запасные колонки остались только для файлов, похожих на Make-in.
  assertFileMatchesBase(rows, baseKey);

  // Make-in разбираем прежним парсером — формат его выгрузки не менялся
  let stockMap, warehouses = [], looseMap = new Map(), skuMap = new Map(), hasSku = false;
  let allRows = [], hasCode = false;
  // Трубы связываются по геометрии («Круглая|25|0.9»), а не по имени: в 1С они
  // называются «ПФ Труба Ф25*0,9мм», в каталоге — «Труба круглая 25×0,9».
  const tubeMap = new Map();
  let skipped = [];      // строки ведомости не в метрах
  if (BASES[baseKey].report === 'turnover') {
    ({ stockMap, allRows, skipped, hasCode } = parseTurnoverRows(rows, normName, getText));
    warehouses = ['Склад трубопроката'];
    for (const row of stockMap.values()) {
      const key = keyOfName(row.name);
      if (key && !tubeMap.has(key)) tubeMap.set(key, row);
      if (!looseMap.has(normNameLoose(row.name))) looseMap.set(normNameLoose(row.name), row);
    }
  } else if (BASES[baseKey].legacyParser) {
    const { colOsn, colKomm, minOsn, minKomm, dataStart, skuCol, codeCol } = detectStockColumns(rows);
    const hasBufferCols = minOsn !== null || minKomm !== null;
    hasSku  = skuCol >= 0;
    hasCode = codeCol >= 0;
    const text = hasCode ? getText() : rows;
    stockMap = new Map();
    for (let i = dataStart; i < rows.length; i++) {
      const row  = rows[i];
      // Хвост «, шт» / «, кг» отрезаем: в выгрузках формата «Товар, Ед.изм» он стоит
      // у каждой позиции, и без этого ни один товар не находился по имени.
      const name = stripUnitTail(String(row[0] || '').trim());
      if (!name) continue;

      const osnNum  = toInt(row[colOsn]);
      const kommRaw = Number(row[colKomm]);
      const kommNum = (!isNaN(kommRaw) && Number.isInteger(kommRaw)) ? Math.max(0, kommRaw) : 0;
      const buffer  = hasBufferCols ? bufferFromMins(minOsn === null ? 0 : row[minOsn], minKomm === null ? 0 : row[minKomm]) : 0;
      const sku     = hasSku ? String(row[skuCol] || '').trim() : '';
      const code    = hasCode ? codeText(row[codeCol], (text[i] || [])[codeCol]) : '';
      const entry = { stock: osnNum + kommNum, buffer, name, raw: name, sku, code, line: i };
      allRows.push(entry);
      stockMap.set(normName(name), entry);
      if (!looseMap.has(normNameLoose(name))) looseMap.set(normNameLoose(name), entry);
      // Артикул в Make-in теперь тоже общий (MKS-ДУ0014-GRY по номеру чертежа):
      // по нему остаток попадает на ту же карточку, что и остатки Matkasym и Q-top,
      // как бы номенклатуру ни переименовали в самой базе.
      if (sku && !skuMap.has(normSku(sku))) skuMap.set(normSku(sku), entry);
    }
  } else {
    ({ stockMap, looseMap, skuMap, allRows, hasSku, hasCode, warehouses } = parseStockRows(rows, baseKey, normName, getText, rowLevels(ws, rows.length)));
  }

  // База труб обслуживает только свой сет: остальной каталог она не видит и,
  // главное, не обнуляет — иначе один файл на 20 строк прошёлся бы по всем 1442.
  const scope = BASES[baseKey].set ? { set: BASES[baseKey].set } : {};
  const products = await Product.find(scope, '_id fullName name sku set skuByBase codeByBase nameByBase nameAckByBase category price priceWholesale priceCost stock stockByBase inBase bufferStock bufferByBase brand supplier.company isKit kitType kitParts');

  // Кому какая строка: по коду 1С, артикулу, имени — правила в lib/stockMatch.js.
  // В разных базах одну позицию пишут по-разному («Эко мангал R10» / «Эко мангал R 10»),
  // и остаток уезжал на карточку-дубликат; имя остаётся запасным вариантом.
  const { byId: matches, usedRows, pendingRows, counts, issues: codeIssues, codes } = matchProducts({
    baseKey, products: products.filter(p => !p.isKit), links: opts.links || [],
    file: { stockMap, looseMap, skuMap, tubeMap, allRows, hasSku, hasCode },
  });
  const keepIds = new Set((opts.keepIds || []).map(String));
  const skipKeys = new Set(skipped.map(r => keyOfName(r.name)).filter(Boolean)), skipCodes = new Set(skipped.map(r => r.code).filter(Boolean));
  if (skipped.length) for (const p of products) {
    if (skipKeys.has(keyOfName(p.fullName || p.name || '')) || skipCodes.has(codeOf(p, baseKey))) keepIds.add(String(p._id));
  }
  let skuLearned = 0, codeLearned = 0, kept = 0;
  let matched = 0, zeroed = 0, buffersUpdated = 0, pricesUpdated = 0;
  // Номенклатуру в 1С переименовывают на ходу. Связь по артикулу это переживает,
  // но знать о расхождении нужно: имя на сайте остаётся прежним, и на витрине,
  // в подписях к постам и в выгрузках товар живёт под старым названием.
  const renamed = [];
  // Имя в базе не совпало с названием карточки. Сверяемся с каталогом на каждой
  // загрузке и с первого же файла — ждать второй выгрузки, чтобы сказать о
  // расхождении, незачем. Отдельно от renamed: у каждой из трёх баз 1С своя
  // номенклатура, один и тот же товар в них зовётся по-разному, и это норма.
  // Поэтому список только показываем, в Telegram не шлём и ничего не требуем.
  const nameMismatch = [];
  // Товары, пропавшие из выгрузки, — кандидаты на переименование без артикула.
  const missing = [];
  const notFoundRows = [];
  const stockLogDocs = [];
  const bufferAlerts = [];
  // Для предпросмотра: что изменится у каждого товара и расчётные остатки по базам
  const changes = [];
  const newByBaseById = new Map();
  const matchedIds = new Set();
  const changedBy = user ? { id: user._id, name: user.name, email: user.email } : {};

  // Комплекты собираются из деталей и собственной номенклатуры в 1С не имеют:
  // в общем проходе каждый выглядел бы как «пропал из выгрузки» и обнулялся.
  // Их остаток считается по деталям ниже, после записи остатков.
  const kitProducts = products.filter(p => p.isKit);
  const ops = products.filter(p => !p.isKit).map(p => {
    const { row, how, learn, hold } = matches.get(String(p._id));
    // Строки в файле нет, но прежний остаток базы велено не трогать
    const keep = !row && (hold || keepIds.has(String(p._id)));
    if (keep) kept++;
    // Имя берём очищенное парсером, а не raw: в raw у Matkasym висит единица
    // измерения («…, шт»), и она и сравнение ломает, и в ключи stockMap не входит —
    // по такому имени товар потом не нашёлся бы по прежнему названию.
    const rowName  = row ? String(row.name || row.raw || '').trim() : '';
    const prevName = p.nameByBase?.[baseKey] || '';

    // Имя из выгрузки помним всегда — по нему в следующий раз видно, что изменилось.
    // Первая выгрузка после обновления поля прежнего имени не знает: расхождение
    // с fullName карточки там ни о чём не говорит (в базах пишут по-своему),
    // поэтому за переименование считаем только смену имени МЕЖДУ выгрузками.
    const cardName = p.fullName || p.name || '';
    // Расхождение, которое уже посмотрели и оставили как есть, второй раз не
    // показываем — иначе каждый день висит один и тот же список, и его перестают читать.
    const ackName = p.nameAckByBase?.[baseKey] || '';
    const acked   = how === 'link' || (!!ackName && normName(ackName) === normName(rowName));
    if (row && !acked && prevName && normName(prevName) !== normName(rowName)) {
      renamed.push({
        id:   String(p._id),
        card: cardName,
        sku:  p.skuByBase?.[baseKey] || p.sku || '',
        was:  prevName,
        now:  rowName,
        how,
      });
    } else if (row && !acked && cardName && normName(cardName) !== normName(rowName)) {
      nameMismatch.push({
        id:   String(p._id),
        card: cardName,
        sku:  p.skuByBase?.[baseKey] || p.sku || '',
        was:  cardName,
        now:  rowName,
        how,
      });
    }

    // Артикул базы запоминаем при первом же совпадении — дальше связь держится
    // на нём, и переименование номенклатуры в 1С её больше не рвёт.
    const skuBase = { makein: '', matkasym: '', qtop: '', ...(p.skuByBase ? (p.skuByBase.toObject?.() || p.skuByBase) : {}) };
    // Код, когда-то записанный на место артикула, уступает место настоящему артикулу.
    const skuIsCode = hasCode && row?.sku && skuBase[baseKey] && skuBase[baseKey] === row.code;
    if (row?.sku && (!skuBase[baseKey] || skuIsCode)) { skuBase[baseKey] = row.sku; skuLearned++; }
    if (learn) codeLearned++;

    // Правим только остаток этой базы, остальные оставляем как есть
    const byBase = { makein: 0, matkasym: 0, qtop: 0, ...(p.stockByBase ? p.stockByBase.toObject() : {}) };
    const oldBaseStock = byBase[baseKey] || 0;
    byBase[baseKey] = row ? row.stock : keep ? oldBaseStock : 0;

    // stock — наличие в Кыргызстане (makein + matkasym). Q-top это Казахстан:
    // отдельная страна и отдельный учёт, складывать их в одно число нельзя.
    const newStock = STOCK_SUM_BASES.reduce((n, k) => n + (byBase[k] || 0), 0);
    const inStock  = newStock > 0;
    const oldStock = p.stock || 0;

    if (row) {
      matched++;
    } else {
      // Товар знали в этой базе, а в файле его нет — либо сняли с номенклатуры,
      // либо переименовали. Второе проверяем ниже по свободным строкам выгрузки.
      if (p.inBase?.[baseKey] || oldBaseStock > 0) missing.push(p);
      // «Пропал из выгрузки» — только если в этой базе остаток был.
      // Для Make-in сохраняем прежнее поведение: список всего, чего нет в файле.
      if (!keep && (baseKey === 'makein' || oldBaseStock > 0)) {
        zeroed++;
        notFoundRows.push({
          'Название':    p.fullName || p.name || '',
          'Артикул':     p.sku || '',
          'Категория':   p.category || '',
          'Цена розн.':  p.price || 0,
          'Цена опт.':   p.priceWholesale || 0,
        });
      }
    }

    // Буфер из 1С перезаписывает ручной, но только если задан.
    // У товаров IKEA в 1С минимума нет — там буфер ведут вручную, его не затираем.
    // Пишем в свою базу: у Make-in и Matkasym минимумы свои, раньше вторые отбрасывались.
    const bufByBase = { makein: 0, matkasym: 0, qtop: 0,
      ...(p.bufferByBase ? (p.bufferByBase.toObject?.() || p.bufferByBase) : {}) };
    const oldBaseBuffer = bufByBase[baseKey] || 0;
    if (row && row.buffer > 0) bufByBase[baseKey] = row.buffer;
    if (bufByBase[baseKey] !== oldBaseBuffer) buffersUpdated++;

    // Общий буфер — сумма по базам Кыргызстана, как и остаток. Пока по базам пусто
    // (старые карточки, ручной буфер до разделения) — прежнее значение не трогаем.
    const oldBuffer = p.bufferStock || 0;
    const sumBuffer = STOCK_SUM_BASES.reduce((n, k) => n + (bufByBase[k] || 0), 0);
    const newBuffer = sumBuffer > 0 ? sumBuffer : oldBuffer;

    if (newStock !== oldStock) {
      stockLogDocs.push({
        productId:   p._id,
        productName: p.fullName || p.name || '',
        sku:         p.sku || '',
        delta:       newStock - oldStock,
        fromStock:   oldStock,
        toStock:     newStock,
        source:      'excel',
        base:        baseKey,
        notInFile:   !row,
        changedBy,
      });
      // Алерт только если товар реально есть в выгрузке (обнуление "не найден" — не продажа)
      if (row && crossedBuffer(oldStock, newStock, newBuffer)) {
        bufferAlerts.push({ name: p.fullName || p.name, sku: p.sku, stock: newStock, bufferStock: newBuffer, zone: zoneOf(p) });
      }
    }
    // «Цена» оборотной ведомости — средняя себестоимость метра. Ноль не пишем:
    // в ведомости он значит «за период не двигалось», а не «стало бесплатно».
    const priceSet = {};
    const priceField = BASES[baseKey].priceField;
    if (row && priceField && row.price > 0) {
      priceSet[`pricesByBase.${baseKey}.${priceField}`] = row.price;
      const legacy = PRICE_TYPES[priceField]?.legacyField;
      if (legacy && BASES[baseKey].country === 'KG') priceSet[legacy] = row.price;
      pricesUpdated++;
    }
    // Единица учёта базы: остаток труб 1С ведёт в метрах, и «786 шт» на карточке
    // читалось бы как 786 труб вместо 131.
    if (row && BASES[baseKey].unit) priceSet.unit = BASES[baseKey].unit;
    // Имя пишем только когда товар в выгрузке есть: у пропавшего прежнее имя
    // как раз и пригодится, чтобы найти его в следующем файле.
    if (row) priceSet[`nameByBase.${baseKey}`] = rowName;
    // Человек сам связал карточку со строкой — о разнице названий больше не спрашиваем
    if (how === 'link') priceSet[`nameAckByBase.${baseKey}`] = rowName;
    if (learn) priceSet[`codeByBase.${baseKey}`] = learn;

    newByBaseById.set(String(p._id), byBase);
    if (row) matchedIds.add(String(p._id));
    if (newStock !== oldStock) {
      changes.push({ id: String(p._id), name: p.fullName || p.name || '', from: oldStock, to: newStock, notInFile: !row });
    }

    return { updateOne: { filter: { _id: p._id }, update: { $set: {
      ...priceSet,
      stock: newStock, inStock, stockStatus: inStock ? 'in_stock' : 'out_of_stock',
      bufferStock: newBuffer,
      [`bufferByBase.${baseKey}`]: bufByBase[baseKey],
      [`stockByBase.${baseKey}`]: byBase[baseKey],
      [`inBase.${baseKey}`]:      !!row || (keep && !!p.inBase?.[baseKey]),
      [`skuByBase.${baseKey}`]:   skuBase[baseKey],
    } } } };
  });
  // Файл в хранилище до записи: его ссылкой помечены и журнал, и снимок для отката
  let excelSourceUrl = '';
  let backupId = null;
  if (!dryRun) {
    try {
      excelSourceUrl = await uploadRawBuffer(buffer, 'matkasym/stock-uploads', `stock_${Date.now()}`);
    } catch (_) {}
    // Снимок до записи. Без него загрузку не применяем: откатить было бы нечем.
    backupId = await saveBackup(products, baseKey, user, excelSourceUrl, opts.fileName, !!opts.auto);
  }
  if (!dryRun && ops.length) await Product.bulkWrite(ops, { ordered: false });

  // Пропал из выгрузки — возможно, не пропал, а переименован. Строки, не доставшиеся
  // никому, сравниваем с пропавшими товарами по словам. Остаток такому товару уже
  // обнулён: связывать карточку с догадкой автоматически нельзя, поэтому просто
  // показываем пару «было → стало» — поправить имя или артикул человек решает сам.
  // Строки с нулём тоже берём: переименовать могут и товар, которого сейчас нет
  // на складе, а «ноль вместо ноля» такую пропажу ничем себя не выдаёт.
  // Повторяющийся код связанной карточки: его строки уже в codeIssues, не «новые товары»
  const ownedByCard = row => pendingRows.has(row) || (codes.dup.has(row.code) && codes.owners.has(row.code));
  const freeRows = (hasCode ? allRows : [...new Set([...stockMap.values(), ...looseMap.values()])])
    .filter(r => !usedRows.has(r) && !ownedByCard(r));
  // Карточка с кодом при переименовании не теряется: нет её кода в файле — значит,
  // позиции там действительно нет, и гадать по похожим словам незачем.
  const baseStockById = new Map(missing.map(p => [String(p._id), p.stockByBase?.[baseKey] || 0]));
  const renameSuspects = guessRenames(hasCode ? missing.filter(p => !codeOf(p, baseKey)) : missing, freeRows, baseKey)
    .map(r => ({ ...r, cardStock: baseStockById.get(r.id), kept: keepIds.has(r.id) }));

  // Зависимый комплект (парта + стул) существует ровно в том количестве, на какое
  // хватает самой дефицитной детали. Читаем детали после bulkWrite — уже с новыми остатками.
  // Независимые (SKÅDIS, BOAXEL) не трогаем: их детали самостоятельны, остаток комплекта не имеет смысла.
  const depKits = kitProducts.filter(k => k.kitType !== 'independent' && k.kitParts?.length);
  let kitsUpdated = 0;
  if (depKits.length) {
    const partIds = depKits.flatMap(k => k.kitParts.map(part => part.product).filter(Boolean));
    const parts   = await Product.find({ _id: { $in: partIds } }, '_id stockByBase').lean();
    // В предпросмотре в базу ничего не записано — остатки деталей берём расчётные
    const partById = new Map(parts.map(p => [String(p._id),
      dryRun && newByBaseById.has(String(p._id)) ? { ...p, stockByBase: newByBaseById.get(String(p._id)) } : p]));

    const kitOps = [];
    for (const kit of depKits) {
      const usable = kit.kitParts.filter(part => part.product && partById.has(String(part.product)));
      if (usable.length !== kit.kitParts.length) continue;  // деталь потеряна — остаток не выдумываем

      // По каждой базе отдельно: детали разных складов в один комплект не собрать,
      // поэтому берём минимум внутри базы, а страну — как у обычного товара, суммой KG-баз.
      const byBase = {};
      for (const b of BASE_KEYS) {
        byBase[b] = Math.min(...usable.map(part => {
          const src = partById.get(String(part.product)).stockByBase || {};
          return Math.floor((src[b] || 0) / (part.qty || 1));
        }));
      }
      const newStock = STOCK_SUM_BASES.reduce((n, k) => n + (byBase[k] || 0), 0);
      const oldStock = kit.stock || 0;
      if (newStock === oldStock) continue;

      stockLogDocs.push({
        productId:   kit._id,
        productName: kit.fullName || kit.name || '',
        sku:         kit.sku || '',
        delta:       newStock - oldStock,
        fromStock:   oldStock,
        toStock:     newStock,
        source:      'excel',
        base:        baseKey,
        notInFile:   false,
        changedBy,
      });
      changes.push({ id: String(kit._id), name: kit.fullName || kit.name || '', from: oldStock, to: newStock, notInFile: false, kit: true });
      kitOps.push({ updateOne: { filter: { _id: kit._id }, update: { $set: {
        stock: newStock, inStock: newStock > 0, stockStatus: newStock > 0 ? 'in_stock' : 'out_of_stock',
        ...Object.fromEntries(BASE_KEYS.map(b => [`stockByBase.${b}`, byBase[b]])),
      } } } });
    }
    if (!dryRun && kitOps.length) await Product.bulkWrite(kitOps, { ordered: false });
    kitsUpdated = kitOps.length;
  }

  if (!dryRun && bufferAlerts.length) sendBufferStockAlerts(bufferAlerts).catch(e => console.error('[BufferAlert]', e.message));

  // Клиенты Telegram-магазина, которые просили сообщить о поступлении: ищем в логах
  // переходы 0 → есть остаток. Делаем это здесь, а не в отдельном обходе базы,
  // потому что только тут известно, каким был остаток ДО выгрузки.
  if (!dryRun) require('./shopNotify').notifyRestocked(stockLogDocs)
    .catch(e => console.error('[shopNotify]', e.message));

  if (!dryRun && stockLogDocs.length) {
    const docsWithUrl = stockLogDocs.map(d => ({ ...d, sourceUrl: excelSourceUrl }));
    await StockLog.insertMany(docsWithUrl, { ordered: false });
  }

  let excelBase64 = null;
  if (notFoundRows.length > 0) {
    const wb2 = xlsx.utils.book_new();
    const ws2 = xlsx.utils.json_to_sheet(notFoundRows);
    xlsx.utils.book_append_sheet(wb2, ws2, 'Пропущенные');
    excelBase64 = xlsx.write(wb2, { type: 'base64', bookType: 'xlsx' });
  }

  // Товары, которые есть в выгрузке с остатком, но которых нет в каталоге.
  // Не создаём молча: в выгрузке кроме товаров лежат строки-группы и сырьё,
  // поэтому список идёт на подтверждение (POST /admin/confirm-stock-items).
  // Ключи те же, что в lib/stockMatch.js: иначе карточка, найденная по артикулу или по имени
  // без пробелов, попадёт в «новые» и её заведут вторым дублем.
  const known = new Set();
  const knownLoose = new Set();
  const knownSku = new Set();
  const knownTubes = new Set();
  for (const p of products) {
    if (tubeMap.size) {
      const k = keyOfName(p.fullName || p.name || '');
      if (k) knownTubes.add(k);
    }
    known.add(normName(p.fullName || p.name || ''));
    knownLoose.add(normNameLoose(p.fullName || p.name || ''));
    if (p.name) { known.add(normName(p.name)); knownLoose.add(normNameLoose(p.name)); }
    if (p.sku) knownSku.add(normSku(p.sku));
    const bs = normSku(p.skuByBase?.[baseKey]);
    if (bs) knownSku.add(bs);
  }
  // В Q-top разделы выгрузки названы ровно как сеты сайта («KOSH KELINIZ», «TAZA KIYM») —
  // сверяем с ними, иначе такая строка выглядит как обычный товар.
  const setSlugs = await Product.distinct('set');
  const knownGroups = new Set(setSlugs.filter(Boolean).map(s => normName(String(s).replace(/-/g, ' '))));

  // Строка, похожая на переименованную позицию, тоже выглядит как «новый товар».
  // Помечаем такие, иначе их заведут вторым дублем вместо правки имени.
  const suspectByName = new Map(renameSuspects.map(r => [normName(r.now), r]));

  // С кодами строка «известна», только если её забрала карточка или её код записан
  // у карточки. По одному имени судить нельзя: одноимённая позиция с другим кодом —
  // другой товар, и молча пропустить её значило бы потерять остаток.
  const kitNames = new Set(kitProducts.flatMap(k => [normName(k.fullName || ''), normName(k.name || '')]).filter(Boolean));

  const newItems = [];
  for (const row of hasCode ? allRows : stockMap.values()) {
    const key = normName(row.name || '');
    // Строку уже забрала карточка (хотя бы по имени из прошлой выгрузки) — не новая.
    // Раньше такие строки попадали в «новые», и их предлагали завести вторым дублем.
    if (!row.stock || usedRows.has(row)) continue;
    if (hasCode ? (ownedByCard(row) || kitNames.has(key)) : known.has(key)) continue;
    // Труба уже есть в каталоге под своим именем — «новой» её считать нельзя
    if (tubeMap.size && knownTubes.has(keyOfName(row.name || ''))) continue;
    if (!hasCode && knownLoose.has(normNameLoose(row.name || key))) continue;
    if (!hasCode && row.sku && knownSku.has(normSku(row.sku))) continue;
    const rawName = row.name || key;
    newItems.push({
      name:    rawName,
      stock:   row.stock,
      buffer:  row.buffer || 0,
      code:    row.code || '',
      // Папки уже отсеяны по вложенности — остались только товары, гадать по названию незачем
      isGroup: row.leaf ? false : looksLikeGroup(row.raw || rawName, baseKey, knownGroups),
      maybeRenamedFrom: suspectByName.get(normName(rawName))?.card || '',
    });
  }
  newItems.sort((a, b) => b.stock - a.stock);

  // К каждой «новой» строке — похожие карточки каталога. Новую карточку из выгрузки
  // сначала предлагаем связать со старой: 16.12.2026 так завели 85 дублей, у которых
  // не было ни фото, ни цен, а у оригиналов остаток пропал.
  const similarIndex = buildSimilarIndex(products.filter(p => !p.isKit));
  for (const it of newItems) {
    if (it.isGroup) { it.similar = []; continue; }
    it.similar = findSimilar(similarIndex, it.name, 3).map(s => ({
      ...s,
      // Карточка уже получила свою строку из этого файла — связь с ней перебьёт ту
      takenInFile: matchedIds.has(s.id),
    }));
  }

  // Загрузку из админки владелец видит на экране, но переименование — вещь, о которой
  // надо узнать, даже если файл залил редактор со своего компьютера.
  if (!dryRun && opts.notifyTelegram && (renamed.length || renameSuspects.length)) {
    notifyRenames(baseKey, renamed, renameSuspects)
      .catch(e => console.error('[stockSync] уведомление о переименовании:', e.message));
  }

  if (!dryRun && backupId) {
    await StockBackup.updateOne({ _id: backupId }, { $set: { summary: { matched, zeroed, changed: changes.length } } })
      .catch(e => console.error('[stockSync] итог в снимок:', e.message));
  }
  // Что осталось решить человеку — на страницу «Обмен с 1С»: разбирает не тот, кто записал, и не сразу
  if (!dryRun) {
    await stockReview.save(baseKey, { newItems, renamed, suspects: renameSuspects, mismatch: nameMismatch, backupId })
      .catch(e => console.error('[stockReview]', e.message));
  }

  console.log(`[upload-stock${dryRun ? ' preview' : ''}] ${new Date().toISOString()} base=${baseKey} rows=${stockMap.size} matched=${matched} (link=${counts.link} code=${counts.code} sku=${counts.sku} name=${counts.name} prev=${counts.prevName} loose=${counts.looseName} tube=${counts.tube}) renamed=${renamed.length} maybeRenamed=${renameSuspects.length} nameMismatch=${nameMismatch.length} prices=${pricesUpdated} skuLearned=${skuLearned} codeLearned=${codeLearned} codeIssues=${codeIssues.length} kept=${kept} zeroed=${zeroed} buffers=${buffersUpdated} kits=${kitsUpdated} new=${newItems.length} warehouses=${warehouses.join(' + ') || 'legacy'}`);

  return {
    success: true, base: baseKey, baseLabel: BASES[baseKey].label, warehouses,
    matched, zeroed, total: matched + zeroed, buffersUpdated, kitsUpdated, excelBase64,
    newItems,
    // Как именно сошлись товары — видно, работает ли связь по артикулу
    matchedBy: counts,
    // Переименования в 1С: точные (товар нашёлся, а имя в файле другое)
    // и догадки (товар пропал, но на него похожа ничья строка выгрузки).
    renamed, renameSuspects, nameMismatch,
    pricesUpdated, unit: BASES[baseKey].unit || 'шт',
    hasSkuColumn: hasSku, skuLearned,
    // Связь по коду 1С: сколько кодов запомнили, у скольких карточек код уже есть
    // и что решить человеку (код повторяется, сменился, две карточки на одну строку…)
    hasCodeColumn: hasCode, codeLearned, codeIssues, kept,
    codeLinked: products.filter(p => !p.isKit && (codeOf(p, baseKey) || matches.get(String(p._id))?.learn)).length,
    dryRun, backupId: backupId ? String(backupId) : null,
    // Для служебных скриптов: расчётный остаток каждой карточки по базам
    ...(opts.returnStocks ? { stocksByBase: Object.fromEntries(newByBaseById) } : {}),
    // Сводка для предпросмотра: сколько изменится, сколько обнулится, сколько вырастет
    preview: summarizeChanges(changes, newItems),
  };
}

function summarizeChanges(changes, newItems) {
  const zeroedList = changes.filter(c => c.to === 0 && c.from > 0);
  const up   = changes.filter(c => c.to > c.from);
  const down = changes.filter(c => c.to < c.from && c.to > 0);
  const byDrop = (a, b) => (b.from - b.to) - (a.from - a.to);
  return {
    changed:   changes.length,
    toZero:    zeroedList.length,
    increased: up.length,
    decreased: down.length,
    newRows:   newItems.filter(i => !i.isGroup).length,
    // Обнуление крупных остатков — первый признак не того файла: показываем их первыми
    zeroedSample: zeroedList.sort(byDrop).slice(0, 30),
    changesSample: [...changes].sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from)).slice(0, 30),
  };
}

// ── Похожие карточки для «новых» строк ──────────────────────────────────────
// Порог ниже, чем у догадок о переименовании: здесь мы ничего не применяем,
// а только подсказываем человеку, с какой карточкой связать строку.
const SIMILAR_SUGGEST_MIN = 0.5;

// Окончания режем: «Розовый» и «розовая» — одно и то же слово
const stemTokens = name => [...new Set(nameTokens(name).map(t => (t.length > 5 ? t.slice(0, 5) : t)))];

function buildSimilarIndex(products) {
  const items = products.map(p => ({ p, tokens: stemTokens(p.fullName || p.name || '') }));
  const byToken = new Map();
  items.forEach((it, i) => it.tokens.forEach(t => {
    if (!byToken.has(t)) byToken.set(t, []);
    byToken.get(t).push(i);
  }));
  return { items, byToken };
}

function findSimilar({ items, byToken }, name, limit) {
  const tokens = stemTokens(name);
  if (!tokens.length) return [];
  const cand = new Set();
  for (const t of tokens) for (const i of byToken.get(t) || []) cand.add(i);
  const out = [];
  for (const i of cand) {
    const other = items[i].tokens;
    const common = tokens.filter(t => other.includes(t)).length;
    const score = common / Math.max(tokens.length, other.length);
    if (score >= SIMILAR_SUGGEST_MIN && common >= 2) out.push({ i, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit).map(({ i, score }) => {
    const p = items[i].p;
    return {
      id: String(p._id), name: p.fullName || p.name || '', sku: p.sku || '',
      set: p.set || '', stock: p.stock || 0, score: Math.round(score * 100),
    };
  });
}

// ── Снимок перед загрузкой ──────────────────────────────────────────────────
const BACKUP_KEEP = 30;
// Автообмен пишет по нескольку раз в день: вместе с ручными он вытеснил бы их за пару дней
const BACKUP_KEEP_AUTO = 20;
const plain = v => (v && typeof v.toObject === 'function' ? v.toObject() : (v || {}));

async function saveBackup(products, baseKey, user, sourceUrl, fileName, auto = false) {
  const doc = await StockBackup.create({
    base: baseKey, sourceUrl, fileName: fileName || '', auto,
    createdBy: user ? { id: user._id, name: user.name, email: user.email } : {},
    items: products.map(p => ({
      p: p._id, name: p.fullName || p.name || '', sku: p.sku || '', set: p.set || '',
      stock: p.stock || 0, bufferStock: p.bufferStock || 0,
      stockByBase: plain(p.stockByBase), inBase: plain(p.inBase), bufferByBase: plain(p.bufferByBase),
      nameByBase: plain(p.nameByBase), skuByBase: plain(p.skuByBase),
      codeByBase: plain(p.codeByBase), nameAckByBase: plain(p.nameAckByBase),
    })),
  });
  // Старые снимки чистим: каждый — весь каталог, а база на бесплатном тарифе
  const old = await StockBackup.find({ auto: auto || { $ne: true } }, '_id')
    .sort({ createdAt: -1 }).skip(auto ? BACKUP_KEEP_AUTO : BACKUP_KEEP).lean();
  if (old.length) await StockBackup.deleteMany({ _id: { $in: old.map(o => o._id) } });
  return doc._id;
}

/**
 * Откат загрузки по снимку: возвращает остатки, признаки баз, имена, артикулы и коды 1С,
 * удаляет записи журнала этой загрузки и карточки, заведённые из неё, если их ещё
 * не наполнили (нет фото и цены). Комплекты возвращаются вместе со всеми: они в снимке.
 */
async function restoreBackup(backupId, user) {
  return withStockLock(() => withDrafts(() => runRestore(backupId, user)));
}

async function runRestore(backupId, user) {
  const b = await StockBackup.findById(backupId);
  if (!b) throw new Error('Снимок не найден');
  if (b.restoredAt) throw new Error('Эту загрузку уже откатили');

  const ops = b.items.map(it => ({ updateOne: { filter: { _id: it.p }, update: { $set: {
    stock: it.stock || 0, inStock: (it.stock || 0) > 0,
    stockStatus: (it.stock || 0) > 0 ? 'in_stock' : 'out_of_stock',
    bufferStock: it.bufferStock || 0,
    stockByBase: it.stockByBase || {}, inBase: it.inBase || {}, bufferByBase: it.bufferByBase || {},
    nameByBase: it.nameByBase || {}, skuByBase: it.skuByBase || {},
    // В снимках до связи по коду этих полей нет — тогда их не трогаем
    ...(it.codeByBase    ? { codeByBase: it.codeByBase }       : {}),
    ...(it.nameAckByBase ? { nameAckByBase: it.nameAckByBase } : {}),
  } } } }));
  if (ops.length) await Product.bulkWrite(ops, { ordered: false });
  // Карточку спрятали как вторую уже после снимка (lib/stockLinks.js): код и остаток к ней вернулись,
  // значит, и сама она снова видна, иначе её остаток никто бы не увидел
  const again = await withHidden(async () => await Product.find({ _id: { $in: b.items.map(it => it.p) }, mergedAt: { $gt: b.createdAt } }, '_id').lean());
  if (again.length) await Product.bulkWrite(again.map(p => ({ updateOne: { filter: { _id: p._id }, update: { $set: { mergedInto: null, mergedAt: null } } } })), { ordered: false });

  let logsRemoved = 0;
  if (b.sourceUrl) {
    const r = await StockLog.deleteMany({ sourceUrl: b.sourceUrl, base: b.base, source: 'excel' });
    logsRemoved = r.deletedCount || 0;
  }

  // Заведённые из этой выгрузки карточки: пустые удаляем, наполненные оставляем
  const removed = [], kept = [];
  if (b.createdIds?.length) {
    const created = await Product.find({ _id: { $in: b.createdIds } }, '_id fullName images price description specs isDraft').lean();
    for (const p of created) {
      // Цену черновику ставит сама 1С — это не работа человека
      const touched = (p.images || []).length || (p.specs || []).length || (p.description || '').trim() || (!p.isDraft && p.price > 0);
      (touched ? kept : removed).push(p);
    }
    if (removed.length) await Product.deleteMany({ _id: { $in: removed.map(p => p._id) } });
  }

  b.restoredAt = new Date();
  b.restoredBy = user ? { name: user.name, email: user.email } : {};
  await b.save();
  await stockReview.rolledBack(b.base, b._id).catch(e => console.error('[stockReview]', e.message));
  console.log(`[stock-restore] base=${b.base} backup=${b._id} restored=${ops.length} logs=${logsRemoved} removedCards=${removed.length} keptCards=${kept.length}`);
  return {
    base: b.base, baseLabel: BASES[b.base]?.label || b.base, restored: ops.length, logsRemoved,
    removedCards: removed.map(p => p.fullName), keptCards: kept.map(p => p.fullName),
  };
}

// Последний неоткаченный снимок базы (или всех баз) — для кнопки «Откатить последнюю загрузку»
async function lastBackups(limit = 5) {
  return StockBackup.find({}, '-items').sort({ createdAt: -1 }).limit(limit).lean();
}

// То же по файлу целиком — для входов, где базу никто не выбирал руками
function detectBaseFromBuffer(buffer) {
  const wb   = xlsx.read(buffer, { type: 'buffer' });
  const ws   = wb.Sheets[wb.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });
  return detectBase(alignNameColumn(rows)(rows));
}

module.exports = {
  applyStockUpload, detectBase, detectBaseFromBuffer, detectStockColumns, guessRenames,
  restoreBackup, lastBackups, assertFileMatchesBase,
};
