/**
 * Фото из 1С: на карточках товаров (отдельный блок «Фото из 1С») и в «Справочнике 1С» у крепежа.
 * С фото сайта (Product.images) не смешиваются: каталог, PDF, магазин и посты их не видят.
 *
 * Обновляются раз в день, утром (решение Жаната 02.01.2027). Скрипт 1С запускается чаще, поэтому сначала
 * спрашивает. Пропустили утро (сервер был выключен) или не успели всё — дошлёт ближайший запуск.
 *   when  — { force } → пора ли. force — человек нажал «Отправить» сам
 *   plan  — { all: 1, have: [[код, название, версия], ...] } — у каких позиций в 1С сейчас есть фото.
 *           → номера строк have, которые надо прислать. Нужны только товары с карточкой на сайте и крепёж.
 *           Позиции, у которых фото больше нет, сайт забывает
 *   send  — { photos: [[код, название, версия, расширение, base64], ...] } — сами фото, кусками
 *   done  — { left, unread } — сколько не успели и сколько не прочиталось в 1С
 * Фото режем и кладём в R2 (lib/media.js saveImage, папка 1c), одинаковое ложится в одно место.
 *
 * Чьё фото: код 1С карточки (Product.codeByBase), без кода — точное название. Сомнительное не показываем.
 */
const StockPhoto = require('../models/StockPhoto');
const StockPhotoState = require('../models/StockPhotoState');
const { readable, formatOf } = require('./imageFormats');
const { BASES, normName } = require('./stockBases');
const { withDrafts } = require('./drafts');

// База, откуда фото → базы карточки, которые в ней живут: трубы лежат в той же 1С, что и Matkasym
const CARD_BASES = { matkasym: ['matkasym', 'tubes'], makein: ['makein'] };
const PHOTO_BASES = Object.keys(CARD_BASES);
const MAX_BYTES = 12 * 1024 * 1024;     // одно фото
const MAX_HAVE = 50000;
// Раньше этого часа по Бишкеку не берём. Запуск в 9:00 по часам сервера 1С, а они спешат на несколько минут
const FROM_MINUTES = 8 * 60 + 30;
// Больше половины фото пропало из 1С разом — похоже на сбой или права, а не на уборку: не забываем
const MASS_LOSS = { from: 20, share: 0.5 };
// Что сайт умеет читать. Поднять, когда научили новому формату: не прочитанные раньше картинки скрипт пришлёт ещё раз, по одному разу.
// 2 — BMP
const DECODER = 2;
const NOT_IMAGE = /не картинка|unsupported image|input buffer|пустая|больше \d+ МБ|строка испорчена/i;
const keyOf = (code, name) => `${String(code || '').trim()}|${String(name || '').trim()}`;
const str = (x, n) => String(x ?? '').trim().slice(0, n);
const count = x => Math.max(0, Math.floor(Number(x) || 0));

const checkBase = base => { if (!PHOTO_BASES.includes(base)) throw new Error('Фото принимаем только из Matkasym и Make-in.'); };
/** → { day: '2027-01-03', minutes } по Бишкеку (UTC+6) */
function bishkek(now) {
  const d = new Date(now.getTime() + 6 * 3600e3);
  return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/** Пора ли слать фото → { go, text } */
async function when(base, body, { State = StockPhotoState, now = new Date() } = {}) {
  checkBase(base);
  if (body?.force) return { go: true, text: '' };
  const { day, minutes } = bishkek(now);
  if (minutes < FROM_MINUTES) return { go: false, text: 'Фото обновляются раз в день, утром в 9.' };
  const s = await State.findOne({ base }).lean();
  return s?.day === day ? { go: false, text: 'Фото сегодня уже обновлены, следующий раз завтра утром.' } : { go: true, text: '' };
}

// ── Чьё фото ────────────────────────────────────────────────────────────────

const CARD_FIELDS = '_id fullName name isKit codeByBase nameByBase';
const allCards = ({ Product = require('../models/Product') } = {}) =>
  withDrafts(async () => await Product.find({ isKit: { $ne: true } }, CARD_FIELDS).lean());

function indexOf(rows) {
  const byCode = new Map(), byName = new Map();
  const push = (map, k, r) => { if (k) map.has(k) ? map.get(k).push(r) : map.set(k, [r]); };
  for (const r of rows) { push(byCode, str(r.code, 100), r); push(byName, normName(r.name), r); }
  return { byCode, byName };
}
const codeAt = (p, b) => str(p.codeByBase?.[b], 100);
/**
 * Строка 1С этой карточки среди строк с фото. Под одним кодом или названием две разные — не угадываем.
 * Код в 1С бывает и у двух позиций, а фото есть только у одной, поэтому сверяем и название: nameByBase каждая
 * посылка остатков обновляет сама. odd — сюда складываем строки, где код тот, а название другое
 */
function rowOf(p, base, { byCode, byName }, odd) {
  for (const b of CARD_BASES[base]) {
    const code = codeAt(p, b), was = normName(p.nameByBase?.[b] || '');
    if (code) {
      const list = byCode.get(code) || [];
      const hit = was ? list.find(r => normName(r.name) === was) : list.length === 1 ? list[0] : null;
      if (hit) return hit;
      odd?.push(...list);
      continue;
    }
    for (const n of [normName(p.fullName || p.name || ''), was]) {
      const list = (n && byName.get(n)) || [];
      if (list.length === 1) return list[0];
    }
  }
  return null;
}
/** С какими базами 1С карточка связана */
const linkedTo = p => PHOTO_BASES.filter(base => CARD_BASES[base].some(b => codeAt(p, b) || p.nameByBase?.[b]));

/** Ключи крепежа: его фото нужны «Справочнику 1С», хотя карточек у него нет */
async function fasteners(base, { Raw = require('../models/StockRaw') } = {}) {
  const d = await Raw.findOne({ base }, { 'items.code': 1, 'items.name': 1, 'items.folder': 1 }).lean();
  return new Set((d?.items || []).filter(i => /креп[её]ж/i.test(i.folder || '')).map(i => keyOf(i.code, i.name)));
}

// ── Приём ───────────────────────────────────────────────────────────────────

/** have → номера строк, которые надо прислать (нет у нас или другая версия). Пропавшие из 1С — забываем */
async function plan(base, body, { Photo = StockPhoto, State = StockPhotoState, cards = allCards, parts = fasteners, now = new Date() } = {}) {
  checkBase(base);
  const have = Array.isArray(body?.have) ? body.have : null;
  if (!have || have.length > MAX_HAVE || !have.every(r => Array.isArray(r) && r.length === 3 && str(r[1], 300)))
    throw new Error('Список фото испорчен.');
  const all = !!body.all;
  // Прежний скрипт знает только про крепёж: после нового его короткий список стёр бы фото товаров
  if (!all && (await State.findOne({ base }).lean())?.planAt) return { need: [], gone: 0, total: have.length, old: true };

  const known = new Map((await Photo.find({ base }, { code: 1, name: 1, ver: 1, url: 1, dec: 1 }).lean()).map(p => [keyOf(p.code, p.name), p]));
  let wanted = null;
  if (all) {
    wanted = await parts(base);
    const index = indexOf(have.map(r => ({ code: r[0], name: r[1] })));
    for (const p of await cards()) { const r = rowOf(p, base, index); if (r) wanted.add(keyOf(r.code, r.name)); }
  }
  const need = [], seen = new Set();
  have.forEach((r, i) => {
    const k = keyOf(r[0], r[1]), p = known.get(k);
    seen.add(k);
    if (!p && wanted && !wanted.has(k)) return;
    if (!p || p.ver !== str(r[2], 100) || (!p.url && (p.dec || 0) < DECODER)) need.push(i);
  });
  const gone = [...known.entries()].filter(([k]) => !seen.has(k)).map(([, p]) => p._id);
  const mass = known.size >= MASS_LOSS.from && gone.length > known.size * MASS_LOSS.share;
  if (gone.length && !mass) await Photo.deleteMany({ _id: { $in: gone } });
  if (all) await State.updateOne({ base }, { $set: { planAt: now, total: have.length, need: need.length, left: need.length, unread: 0, broken: 0 } }, { upsert: true });
  return { need, gone: mass ? 0 : gone.length, kept: mass ? gone.length : 0, total: have.length };
}

// Фото обрабатываем по одному на весь сайт: базы шлют почти одновременно, а памяти на Render мало
let turn = Promise.resolve();
const oneByOne = fn => { const run = turn.then(fn); turn = run.catch(() => {}); return run; };

/** photos → сохранить. Ошибка одного фото остальным не мешает. → { saved, failed: [название: причина] } */
async function accept(base, body, { Photo = StockPhoto, State = StockPhotoState, saveImage = require('./media').saveImage } = {}) {
  checkBase(base);
  const list = Array.isArray(body?.photos) ? body.photos : null;
  if (!list || list.length > 500) throw new Error('Посылка с фото испорчена.');
  let saved = 0, broken = 0;
  const failed = [];
  for (const r of list) {
    const name = Array.isArray(r) ? str(r[1], 300) : '';
    try {
      if (!name || r.length !== 5 || typeof r[4] !== 'string') throw new Error('строка испорчена');
      const buf = Buffer.from(r[4].replace(/\s+/g, ''), 'base64');
      if (!buf.length) throw new Error('пустая');
      if (buf.length > MAX_BYTES) throw new Error(`больше ${MAX_BYTES / 1024 / 1024} МБ`);
      let url;
      try { url = await oneByOne(async () => saveImage(await readable(buf), { folder: '1c' })); }
      catch (e) {
        if (!/unsupported image|input buffer|не картинка/i.test(e.message) || /формат /.test(e.message)) throw e;
        const f = formatOf(buf);
        throw new Error(`${e.message} (${f ? 'формат ' + f : 'начало файла ' + buf.slice(0, 8).toString('hex')})`);
      }
      await Photo.updateOne({ base, code: str(r[0], 100), name }, { $set: { ver: str(r[2], 100), url, bytes: buf.length, error: '' } }, { upsert: true });
      saved++;
    } catch (e) {
      failed.push(`${name || '?'}: ${e.message}`);
      // Не картинка (формат, который не читаем) — запомнить версию, чтобы не слать её каждый раз. Сбой хранилища — пусть пришлёт снова
      if (!NOT_IMAGE.test(e.message)) broken++;
      else if (name && Array.isArray(r))
        await Photo.updateOne({ base, code: str(r[0], 100), name }, { $set: { ver: str(r[2], 100), url: '', error: e.message.slice(0, 200), dec: DECODER } }, { upsert: true }).catch(() => {});
    }
  }
  if (broken) await State.updateOne({ base }, { $inc: { broken } }).catch(() => {});
  return { saved, failed };
}

/** Скрипт закончил. Дошло всё — до завтра; не успели или не легло — следующий запуск пришлёт остальное */
async function done(base, body, { State = StockPhotoState, now = new Date() } = {}) {
  checkBase(base);
  const s = await State.findOne({ base }).lean();
  const left = count(body?.left), unread = count(body?.unread), ok = !left && !s?.broken;
  await State.updateOne({ base }, { $set: { left, unread, ...(ok ? { day: bishkek(now).day, doneAt: now } : {}) } }, { upsert: true });
  return { ok };
}

// ── Показ ───────────────────────────────────────────────────────────────────

/** { «код|название»: url } для поиска по справочнику */
async function urls(base, { Photo = StockPhoto } = {}) {
  const map = {};
  for (const p of await Photo.find({ base, url: { $ne: '' } }, { code: 1, name: 1, url: 1 }).lean()) map[keyOf(p.code, p.name)] = p.url;
  return map;
}

/** Фото 1С одной карточки → { photos: [{ bases: [подпись], url, at }], note } — note говорит, почему фото нет */
async function forCard(p, { Photo = StockPhoto, State = StockPhotoState } = {}) {
  const photos = [];
  let unreadable = false;
  for (const base of p.isKit ? [] : PHOTO_BASES) {
    const codes = CARD_BASES[base].map(b => codeAt(p, b)).filter(Boolean);
    const rows = await Photo.find(codes.length ? { base, code: { $in: codes } } : { base }, { code: 1, name: 1, url: 1, updatedAt: 1 }).lean();
    const r = rowOf(p, base, indexOf(rows));
    if (!r) continue;
    if (!r.url) { unreadable = true; continue; }
    const same = photos.find(x => x.url === r.url);      // одно и то же фото в двух базах показываем один раз
    if (same) same.bases.push(BASES[base].label);
    else photos.push({ bases: [BASES[base].label], url: r.url, at: r.updatedAt || null });
  }
  const linked = linkedTo(p), ready = new Set((await State.find({ doneAt: { $ne: null } }).lean()).map(s => s.base));
  const note = photos.length ? ''
    : p.isKit ? 'У комплекта своего фото в 1С нет, смотрите карточки деталей.'
    : unreadable ? 'Фото в 1С есть, но сайт не смог его открыть. Сохраните его в 1С как JPG.'
    : !linked.length ? 'Карточка не связана с товаром в 1С.'
    : linked.some(b => !ready.has(b)) ? 'Фото товаров из 1С ещё не приходили.'
    : 'В 1С у этого товара фото нет.';
  return { photos, note };
}

/** Сколько карточек с фото из 1С, а сколько без и почему. Черновики и снятые с сайта не считаем */
async function summary({ Photo = StockPhoto, State = StockPhotoState, Product = require('../models/Product') } = {}) {
  const cards = await Product.find({}, CARD_FIELDS).lean();
  const states = await State.find({}).lean(), index = {};
  const ready = new Set(states.filter(s => s.doneAt).map(s => s.base));
  for (const base of PHOTO_BASES) index[base] = indexOf(await Photo.find({ base }, { code: 1, name: 1, url: 1 }).lean());
  const out = { cards: 0, withPhoto: 0, unreadable: 0, noPhoto: 0, waiting: 0, notLinked: 0, kits: 0 };
  for (const p of cards) {
    if (p.isKit) { out.kits++; continue; }
    out.cards++;
    const rows = PHOTO_BASES.map(b => rowOf(p, b, index[b])).filter(Boolean);
    if (rows.some(r => r.url)) out.withPhoto++;
    else if (rows.length) out.unreadable++;
    else {
      const linked = linkedTo(p);
      if (!linked.length) out.notLinked++;
      else if (linked.some(b => !ready.has(b))) out.waiting++;
      else out.noPhoto++;
    }
  }
  out.bases = PHOTO_BASES.map(base => {
    const s = states.find(x => x.base === base) || {};
    return { base, label: BASES[base].label, planAt: s.planAt || null, doneAt: s.doneAt || null, total: s.total || 0, left: s.left || 0, unread: s.unread || 0 };
  });
  return out;
}

/** Все пары «карточка → позиция 1С с фото» и отклонённые, где код совпал, а название другое: для проверки глазами */
async function pairs({ Photo = StockPhoto, Product = require('../models/Product') } = {}) {
  const cards = await Product.find({ isKit: { $ne: true } }, CARD_FIELDS).lean(), out = { pairs: [], odd: [] };
  for (const base of PHOTO_BASES) {
    const index = indexOf(await Photo.find({ base }, { code: 1, name: 1, url: 1 }).lean());
    for (const p of cards) {
      const odd = [], r = rowOf(p, base, index, odd), line = x => ({ id: String(p._id), card: p.fullName || p.name, base, code: x.code, row: x.name, url: x.url });
      if (r) out.pairs.push(line(r)); else odd.forEach(x => out.odd.push({ ...line(x), was: p.nameByBase?.[base] || '' }));
    }
  }
  return out;
}

module.exports = { PHOTO_BASES, DECODER, when, plan, accept, done, urls, keyOf, forCard, summary, pairs };
