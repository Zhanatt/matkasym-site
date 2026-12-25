/**
 * Разбор после записи остатков (страница «Обмен с 1С»): товары 1С без карточки и названия.
 * Списки считает lib/stockSync.js, здесь они хранятся, пока человек не решит каждую строку.
 * Следующая запись той же базы заменяет их свежими.
 */
const { BASES, BASE_KEYS, isBaseKey, normName } = require('./stockBases');
const Product     = require('../models/Product');
const StockReview = require('../models/StockReview');

const nameOf  = x => String(x?.name || '').trim();
const codeOf  = x => String(x?.code || '').trim();
// Одна и та же позиция 1С. Код надёжнее имени, но есть он не у всех баз
const sameRow = (a, b) => (codeOf(a) && codeOf(b) ? codeOf(a) === codeOf(b) : normName(nameOf(a)) === normName(nameOf(b)));
const cut     = s => String(s || '').slice(0, 300);

// Разбирают двое сразу: решения по очереди, иначе второе вернёт строку, которую убрало первое
let queue = Promise.resolve();
const inTurn = fn => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

/** Списки одной записи остатков. Ошибка здесь остаткам не мешает: ловит вызывающий. */
const save = (base, lists) => inTurn(() => store(base, lists));
async function store(base, { newItems = [], renamed = [], suspects = [], mismatch = [], backupId = '' }) {
  const old = await StockReview.findOne({ base }).lean();
  const now = new Set(suspects.map(s => s.id));
  // Карточку без кода и остатка следующая загрузка уже не назовёт «похоже на переименование».
  // Пока её строка 1С ничья, пару держим сами, но с остатком из новой загрузки.
  const waiting = (old?.suspects || []).filter(s => !now.has(s.id)).flatMap(s => {
    const row = newItems.find(i => sameRow(i, { name: s.now, code: s.code }));
    return row ? [{ ...s, stock: row.stock, kept: false }] : [];
  });
  await StockReview.updateOne({ base }, { $set: {
    at: new Date(), backupId: String(backupId || ''), newItems, renamed, mismatch, suspects: [...suspects, ...waiting],
  } }, { upsert: true });
}

/** Строка 1С как она записана в разборе; null — её там нет */
async function rowOf(base, row) {
  const r = await StockReview.findOne({ base }).lean();
  return (r?.newItems || []).find(i => sameRow(i, row)) || null;
}

const LISTS = ['newItems', 'renamed', 'suspects', 'mismatch'];

/** Убрать решённое. change(список, имя) → новый список */
async function edit(base, change) {
  const r = await StockReview.findOne({ base }).lean();
  if (!r) return;
  const set = {};
  for (const k of LISTS) {
    const next = change(r[k] || [], k);
    if (next.length !== (r[k] || []).length) set[k] = next;
  }
  if (Object.keys(set).length) await StockReview.updateOne({ base }, { $set: set });
}

/** Название карточки решено. row — строка 1С, если вместе с именем карточка получила и её остаток */
const nameDone = (base, id, row) => inTurn(() => edit(base, (list, k) => list.filter(x =>
  (k === 'newItems' ? !(row && sameRow(x, row)) : x.id !== String(id) && !(k === 'suspects' && row && sameRow({ name: x.now, code: x.code }, row))))));

/** Строки 1С получили карточку: связали со старой или завели новую */
const rowsDone = (base, rows) => inTurn(() => edit(base, (list, k) => (k === 'newItems' || k === 'suspects'
  ? list.filter(x => !rows.some(r => sameRow(k === 'newItems' ? x : { name: x.now, code: x.code }, r))) : list)));

/** «Это другой товар»: пару снимаем до следующей загрузки, строка остаётся среди товаров без карточки */
const suspectDone = (base, id) => inTurn(() => edit(base, (list, k) => (k === 'suspects' ? list.filter(x => x.id !== String(id)) : list)));

const mustBase = base => { if (!isBaseKey(base)) throw new Error('Неизвестная база 1С'); };

/** «Не товар»: строку больше не предлагаем, пока её не вернут. Остатки и каталог не меняются */
async function hide(base, row) {
  mustBase(base);
  if (!nameOf(row)) throw new Error('Не передано название из 1С');
  await inTurn(async () => {
    const r = await StockReview.findOne({ base }).lean();
    if (!r || (r.hidden || []).some(h => sameRow(h, row))) return;
    await StockReview.updateOne({ base }, { $set: { hidden: [...(r.hidden || []), { code: cut(codeOf(row)), name: cut(nameOf(row)) }] } });
  });
}
async function unhide(base, row) {
  mustBase(base);
  await inTurn(async () => {
    const r = await StockReview.findOne({ base }).lean();
    if (r) await StockReview.updateOne({ base }, { $set: { hidden: (r.hidden || []).filter(h => !sameRow(h, row)) } });
  });
}

/** Загрузку откатили — её списки больше ни о чём не говорят. Скрытые строки помним */
const rolledBack = (base, backupId) => inTurn(async () => {
  const r = await StockReview.findOne({ base }).lean();
  if (r && r.backupId === String(backupId)) await StockReview.updateOne({ base }, { $set: { backupId: '', newItems: [], renamed: [], suspects: [], mismatch: [] } });
});

/** Списки всех баз для страницы. Решённое в карточке товара мимо этой страницы сюда не попадает */
async function overview() {
  const all = await StockReview.find({}).lean();
  return Promise.all(BASE_KEYS.map(b => all.find(r => r.base === b)).filter(Boolean).map(async r => {
    const names = ['renamed', 'suspects', 'mismatch'];
    const ids   = [...new Set(names.flatMap(k => (r[k] || []).map(x => x.id)))];
    const codes = [...new Set((r.newItems || []).map(codeOf).filter(Boolean))];
    const cards = ids.length || codes.length
      ? await Product.find({ $or: [{ _id: { $in: ids } }, { [`codeByBase.${r.base}`]: { $in: codes } }] }, 'fullName name codeByBase').lean() : [];
    const byId  = new Map(cards.map(p => [String(p._id), p]));
    const taken = new Set(cards.map(p => String(p.codeByBase?.[r.base] || '').trim()).filter(Boolean));
    const alive = x => { const p = byId.get(x.id); return !!p && normName(p.fullName || p.name || '') !== normName(x.now); };
    const isHidden = i => (r.hidden || []).some(h => sameRow(h, i));
    const free = (r.newItems || []).filter(i => !codeOf(i) || !taken.has(codeOf(i)));
    return {
      base: r.base, baseLabel: BASES[r.base].label, unit: BASES[r.base].unit || 'шт', at: r.at, backupId: r.backupId,
      newItems: free.filter(i => !isHidden(i)),
      hidden:   free.filter(isHidden),
      renamed:  (r.renamed  || []).filter(alive),
      suspects: (r.suspects || []).filter(x => byId.has(x.id) && !(x.code && taken.has(x.code))),
      mismatch: (r.mismatch || []).filter(alive),
    };
  }));
}

module.exports = { save, rowOf, nameDone, rowsDone, suspectDone, hide, unhide, rolledBack, overview };
