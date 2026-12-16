/**
 * Возврат остатков на утро 16.12.2026 — до неудачных загрузок из 1С.
 *
 * Что случилось 16.12 (журнал остатков + файлы в R2):
 *   06:45  файл Matkasym (склады 11 ГП Шаар + 8 сырья, без «9,Склад ГП») → база Matkasym
 *   06:51  ТОТ ЖЕ файл → база Make-in. Шапку Make-in парсер не нашёл, взял запасные
 *          колонки, ни одно имя не совпало — у 551 товара обнулился остаток Make-in
 *   06:52, 06:56  тот же файл ещё дважды → Matkasym
 *   07:51, 07:57  второй файл Matkasym («9,Склад ГП» + «Склад Коммерческий») → Make-in;
 *          журнал пуст (обнулять было уже нечего), но из строк «…, шт» завели карточки
 *          с остатком Matkasym, записанным как Make-in. 71 из них дизайнерская правка №32
 *          уже удалила, 14 осталось.
 *
 * Что делает скрипт:
 *   1. Остаток каждой базы откатывается по журналу 16.12 (от новых записей к старым),
 *      записи журнала этих загрузок удаляются — как при кнопке отката.
 *   2. Make-in сверяется с повтором последней правильной выгрузки Make-in (12.12):
 *      между 12.12 и 16.12 Make-in никто не менял, значения должны совпасть.
 *   3. Комплекты пересчитываются по деталям.
 *   4. Карточки, заведённые из файла Matkasym как Make-in, сливаются со старыми
 *      (список MERGE ниже, решения приняты по названиям); у остальных остаток
 *      Make-in обнуляется — он был чужой.
 *
 * Перед записью текущее состояние сохраняется снимком StockBackup (его можно откатить
 * кнопкой в админке) и JSON-файлом в scripts/backups/.
 *
 *   node scripts/restore-stock-2026-12-16.js            — только показать
 *   node scripts/restore-stock-2026-12-16.js --apply    — записать
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const MONGO_URI = require('../lib/atlas');
const Product = require('../models/Product');
const StockLog = require('../models/StockLog');
const ProductLog = require('../models/ProductLog');
const StockBackup = require('../models/StockBackup');
const { STOCK_SUM_BASES, BASE_KEYS } = require('../lib/stockBases');
const { applyStockUpload } = require('../lib/stockSync');

const APPLY = process.argv.includes('--apply');
const FROM = new Date('2026-12-16T06:40:00Z');
const TO   = new Date('2026-12-16T08:00:00Z');
const MAKEIN_1212 = 'https://media.matkasym.com/files/stock-uploads/a1d4e9fa6ca79998/stock_1797066017689.xls';

// Карточки 16.12 (из файла Matkasym, залитого в Make-in) → старая карточка того же товара.
// Новая удаляется, старая остаётся со своими фото, ценой и описанием.
// Заполняется по выводу скрипта: ключ — название новой карточки.
const MERGE = {
  'Гардеробная вешалка KERBEN черная': { nameByBaseMakein: 'Гардеробная вешалка KERBEN черный' },
  'Гардеробная вешалка KERBEN белая':  { nameByBaseMakein: 'Гардеробная вешалка KERBEN белый' },
};

const plain = v => (v && typeof v.toObject === 'function' ? v.toObject() : (v || {}));

(async () => {
  await mongoose.connect(MONGO_URI);

  // ── 1. Откат по журналу ──────────────────────────────────────────────────
  const logs = await StockLog.find({
    createdAt: { $gte: FROM, $lt: TO }, base: { $in: ['makein', 'matkasym'] },
    source: { $in: ['excel', 'manual'] },
  }).sort({ createdAt: -1 }).lean();
  console.log(`Записей журнала 16.12: ${logs.length}`);

  const ids = [...new Set(logs.map(l => String(l.productId)))];
  const all = await Product.find({}, '_id fullName name set images price description isKit kitType kitParts stock stockByBase inBase nameByBase createdAt').lean();
  const byId = new Map(all.map(p => [String(p._id), p]));

  const target = new Map();   // id → { makein, matkasym, ... }
  const touchedBase = new Map(); // id → Set(base), где был NIF
  for (const id of ids) {
    const p = byId.get(id);
    if (!p || p.isKit) continue;
    target.set(id, { ...{ makein: 0, matkasym: 0, tubes: 0, qtop: 0 }, ...plain(p.stockByBase) });
  }
  for (const l of logs) {   // от новых к старым
    const t = target.get(String(l.productId));
    if (!t) continue;
    t[l.base] = Math.max(0, (t[l.base] || 0) - (l.delta || 0));
    if (l.notInFile) {
      if (!touchedBase.has(String(l.productId))) touchedBase.set(String(l.productId), new Set());
      touchedBase.get(String(l.productId)).add(l.base);
    }
  }

  // ── 2. Сверка Make-in с повтором выгрузки 12.12 ─────────────────────────
  const buf = Buffer.from(await (await fetch(MAKEIN_1212)).arrayBuffer());
  const replay = await applyStockUpload(buf, 'makein', null, { dryRun: true, returnStocks: true });
  let same = 0; const diff = [];
  for (const [id, t] of target) {
    const r = replay.stocksByBase[id];
    if (!r) continue;
    if ((r.makein || 0) === (t.makein || 0)) same++;
    else diff.push({ name: byId.get(id).fullName, log: t.makein, replay: r.makein, now: byId.get(id).stockByBase?.makein || 0 });
  }
  // Товары, у которых по повтору 12.12 должен быть Make-in, а журнал о них молчит
  const missed = [];
  for (const [id, r] of Object.entries(replay.stocksByBase)) {
    if (target.has(id)) continue;
    const p = byId.get(id);
    if (p && !p.isKit && (r.makein || 0) !== (p.stockByBase?.makein || 0)) missed.push({ id, name: p.fullName, now: p.stockByBase?.makein || 0, replay: r.makein, created: p.createdAt });
  }
  console.log(`\nMake-in: журнал и повтор 12.12 совпали у ${same}, разошлись у ${diff.length}`);
  diff.forEach(d => console.log(`  ≠ ${d.name}: журнал ${d.log}, файл 12.12 ${d.replay}, сейчас ${d.now}`));
  // Расходятся только трубы: журнал пишет дельту общего остатка, а у труб в makein
  // сидела копия склада трубопроката (миграция в index.js при каждом деплое).
  // Make-in их не ведёт — верим файлу 12.12.
  for (const [id, t] of target) {
    const r = replay.stocksByBase[id];
    if (r && (r.makein || 0) !== (t.makein || 0)) t.makein = r.makein || 0;
  }
  console.log(`Вне журнала, но с другим Make-in по файлу 12.12: ${missed.length}`);
  missed.forEach(d => console.log(`  ? ${d.name}: сейчас ${d.now}, файл 12.12 ${d.replay}`));

  // ── 4. Карточки из файла Matkasym, залитого в Make-in ───────────────────
  const created = await ProductLog.find({ action: 'added', source: 'sync_1c',
    createdAt: { $gte: new Date('2026-12-16T07:50:00Z'), $lt: new Date('2026-12-16T08:20:00Z') } }).lean();
  const wrongCards = created.map(c => byId.get(String(c.productId))).filter(Boolean);
  console.log(`\nКарточки из файла Matkasym, заведённые как Make-in: ${wrongCards.length}`);
  const mergeOps = [];
  for (const p of wrongCards) {
    const m = MERGE[p.fullName];
    let into = null;
    if (m) into = all.find(o => String(o._id) !== String(p._id) && o.nameByBase?.makein === m.nameByBaseMakein);
    const real = replay.stocksByBase[String(p._id)]?.makein || 0;
    console.log(`  ${m ? (into ? '⇢ слить в «' + (into.fullName) + '»' : '!! старая не найдена') : `· оставить, Make-in → ${real}${real ? ' (по файлу 12.12)' : ''}`}  ${p.fullName}  (Make-in ${p.stockByBase?.makein || 0}, фото ${(p.images || []).length}, цена ${p.price || 0})`);
    mergeOps.push({ p, into });
  }

  // ── Итог по сетам ────────────────────────────────────────────────────────
  const bySet = {};
  for (const [id, t] of target) {
    const p = byId.get(id);
    const now = STOCK_SUM_BASES.reduce((n, k) => n + (p.stockByBase?.[k] || 0), 0);
    const next = STOCK_SUM_BASES.reduce((n, k) => n + (t[k] || 0), 0);
    if (now !== next) {
      const s = p.set || '(без сета)';
      bySet[s] ||= { cards: 0, back: 0 };
      bySet[s].cards++; if (now === 0 && next > 0) bySet[s].back++;
    }
  }
  console.log('\nИзменится по сетам (карточек / вернётся в наличие):');
  Object.entries(bySet).sort((a, b) => b[1].cards - a[1].cards).forEach(([s, v]) => console.log(`  ${s}: ${v.cards} / ${v.back}`));
  const t = [...target.keys()].map(id => byId.get(id)).filter(p => p.set === 'taza-kiym');
  console.log('\nTAZA KIYIM:');
  t.forEach(p => console.log(`  ${p.fullName}: ${p.stock} → ${STOCK_SUM_BASES.reduce((n, k) => n + (target.get(String(p._id))[k] || 0), 0)}`));

  if (!APPLY) { console.log('\nПредпросмотр. Записать: --apply'); return mongoose.disconnect(); }

  // ── Запись ───────────────────────────────────────────────────────────────
  const snapIds = new Set([...target.keys(), ...mergeOps.flatMap(m => [String(m.p._id), m.into && String(m.into._id)]).filter(Boolean),
    ...all.filter(p => p.isKit).map(p => String(p._id))]);
  const snapProducts = await Product.find({ _id: { $in: [...snapIds] } });
  const dir = path.join(__dirname, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(dir, `restore-2026-12-16_${stamp}.json`), JSON.stringify({
    products: snapProducts.map(p => p.toObject()), logs, deletedCards: mergeOps.filter(m => m.into).map(m => m.p),
  }, null, 1));
  const snap = await StockBackup.create({
    base: 'makein', fileName: 'Восстановление на утро 16.12 (scripts/restore-stock-2026-12-16.js)',
    createdBy: { name: 'Скрипт восстановления' },
    items: snapProducts.map(p => ({
      p: p._id, name: p.fullName || p.name || '', sku: p.sku || '', set: p.set || '',
      stock: p.stock || 0, bufferStock: p.bufferStock || 0,
      stockByBase: plain(p.stockByBase), inBase: plain(p.inBase), bufferByBase: plain(p.bufferByBase),
      nameByBase: plain(p.nameByBase), skuByBase: plain(p.skuByBase),
    })),
    summary: { changed: target.size },
  });
  console.log(`Снимок до восстановления: StockBackup ${snap._id}, JSON в scripts/backups/`);

  const stockSet = byBase => {
    const total = STOCK_SUM_BASES.reduce((n, k) => n + (byBase[k] || 0), 0);
    return { stock: total, inStock: total > 0, stockStatus: total > 0 ? 'in_stock' : 'out_of_stock' };
  };
  const ops = [];
  for (const [id, tb] of target) {
    const p = byId.get(id);
    const inBase = { ...plain(p.inBase) };
    for (const b of touchedBase.get(id) || []) inBase[b] = true;
    if (p.nameByBase?.makein) inBase.makein = true;
    for (const b of ['makein', 'matkasym']) if (tb[b] > 0) inBase[b] = true;
    ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: {
      stockByBase: tb, inBase, ...stockSet(tb),
    } } } });
  }
  // Карточки из чужого файла: сливаем или обнуляем Make-in
  const toDelete = [];
  for (const { p, into } of mergeOps) {
    if (into) { toDelete.push(p._id); continue; }
    // Есть ли такой товар в настоящей выгрузке Make-in (12.12)? Тогда её остаток,
    // иначе Make-in пустой — число было из файла Matkasym.
    const real = replay.stocksByBase[String(p._id)]?.makein || 0;
    const tb = { makein: 0, matkasym: 0, tubes: 0, qtop: 0, ...plain(p.stockByBase), makein: real };
    ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: {
      stockByBase: tb, 'inBase.makein': real > 0, ...(real > 0 ? {} : { 'nameByBase.makein': '' }), ...stockSet(tb),
    } } } });
  }
  await Product.bulkWrite(ops, { ordered: false });
  if (toDelete.length) {
    await Product.deleteMany({ _id: { $in: toDelete } });
    await ProductLog.insertMany(mergeOps.filter(m => m.into).map(m => ({
      action: 'deleted', productId: m.p._id, productName: m.p.fullName, source: 'manual',
      changedBy: { name: 'Восстановление 16.12' },
    })), { ordered: false }).catch(() => {});
  }

  // ── 3. Комплекты ─────────────────────────────────────────────────────────
  const fresh = await Product.find({}, '_id stockByBase isKit kitType kitParts stock').lean();
  const fById = new Map(fresh.map(p => [String(p._id), p]));
  const kitOps = [];
  for (const kit of fresh.filter(k => k.isKit && k.kitType !== 'independent' && k.kitParts?.length)) {
    const parts = kit.kitParts.filter(x => x.product && fById.has(String(x.product)));
    if (parts.length !== kit.kitParts.length) continue;
    const byBase = {};
    for (const b of BASE_KEYS) byBase[b] = Math.min(...parts.map(x => Math.floor((fById.get(String(x.product)).stockByBase?.[b] || 0) / (x.qty || 1))));
    const s = stockSet(byBase);
    if (s.stock === (kit.stock || 0)) continue;
    kitOps.push({ updateOne: { filter: { _id: kit._id }, update: { $set: {
      ...s, ...Object.fromEntries(BASE_KEYS.map(b => [`stockByBase.${b}`, byBase[b]])),
    } } } });
  }
  if (kitOps.length) await Product.bulkWrite(kitOps, { ordered: false });

  // Журнал неудачных загрузок убираем, как при откате: иначе обнуление
  // попадёт в графики продаж как продажа
  const del = await StockLog.deleteMany({ _id: { $in: logs.map(l => l._id) } });
  console.log(`Записано: товаров ${ops.length}, комплектов ${kitOps.length}, удалено карточек ${toDelete.length}, записей журнала ${del.deletedCount}`);
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
