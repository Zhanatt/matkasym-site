/**
 * Чеклист видео (/admin/video): на какие товары видео уже снято. Отмечают все, кому открыта админка.
 *
 * Снято ли — Product.hasVideo, второго признака не заводить: его же переносит слияние дублей (lib/cardMerge.js).
 * Кто и когда — VideoMark, а у отметок до 28.12.2026 — выполненные записи прежних «Видео-съёмок» (VideoSchedule).
 * Цен и остатков числом здесь нет: список открыт всем ролям.
 */
const Product       = require('../models/Product');
const Brand         = require('../models/Brand');
const VideoMark     = require('../models/VideoMark');
const VideoSchedule = require('../models/VideoSchedule');
const { withHidden } = require('./drafts');

const MAX_IDS  = 100;
const KEEP_LOG = 50;
// Как в каталоге: без деталей комплектов, без ждущих приёмки и без того, что ещё не товар (lib/productLaunch.js).
// Черновики, скрытые и вторые карточки прячет сама модель (lib/drafts.js)
const LISTED = {
  productStatus:  { $nin: ['kit_part', 'test_sale', 'planned', 'in_development'] },
  category:       { $ne: 'kit-part' },
  pendingReceive: { $ne: true },
};
const FIELDS = 'fullName name sku brand set alsoIn category color dimensions images stock inStock isKit kitType productStatus hasVideo';
const available = p => p.stock > 0 || !!p.inStock || (!!p.isKit && p.kitType === 'independent');
const isGone    = p => p.productStatus === 'discontinued' && !available(p);   // снят с производства, и на складе нет
// Здесь порядок свой: на сайте первым стоит KYZMAT, и список открывался бы с десятков труб
const FIRST = ['matkasym-home', 'matkasym-shaar'];
const rank  = b => (FIRST.indexOf(b.key) + 1 || FIRST.length + 1);
const SLIP  = 10 * 60 * 1000;
const place = (brand, set) => `${brand}::${set}`;

async function list(user) {
  const [products, brands] = await Promise.all([
    Product.find(LISTED, FIELDS).lean(),
    Brand.find({}, 'key label order sets.key sets.label sets.order').sort({ order: 1 }).lean(),
  ]);
  const shown = products.filter(p => !isGone(p));
  return {
    brands: brands.sort((x, y) => rank(x) - rank(y)).map(b => ({ key: b.key, label: b.label, sets: [...(b.sets || [])].sort((x, y) => (x.order ?? 999) - (y.order ?? 999)).map(s => ({ key: place(b.key, s.key), label: s.label || s.key })) })),
    products: shown.map(p => ({
      id: String(p._id), name: p.fullName || p.name, title: p.name, sku: p.sku || '', brand: p.brand, category: p.category || '',
      color: p.color || '', dimensions: p.dimensions || '', image: p.images?.[0] || '', stock: available(p),
      sets: [...new Set([[p.brand, p.set], ...(p.alsoIn || []).map(a => [a.brand || p.brand, a.set])].filter(x => x[1]).map(x => place(...x)))],
    })),
    marks: await marksOf(shown, user),
  };
}

// История товаров, старое первым: свои отметки, отметки спрятанных дублей и прежние «Видео-съёмки»
async function logsOf(ids) {
  const twins = await withHidden(async () => Product.find({ mergedInto: ids ? { $in: ids } : { $ne: null } }, 'mergedInto').lean());
  const home  = new Map(twins.map(t => [String(t._id), String(t.mergedInto)]));
  const where = ids ? { product: { $in: [...ids, ...home.keys()] } } : {};
  const [marks, shoots] = await Promise.all([
    VideoMark.find(where, 'product log').lean(),
    VideoSchedule.find({ ...where, isCompleted: true }, 'product frontman completedAt plannedDate').populate('frontman', 'name').lean(),
  ]);
  const out = new Map();
  const add = (product, x) => { const k = home.get(String(product)) || String(product); if (!out.has(k)) out.set(k, []); out.get(k).push(x); };
  shoots.forEach(s => add(s.product, { done: true, by: s.frontman?.name || '', byId: '', at: s.completedAt || s.plannedDate }));
  marks.forEach(m => (m.log || []).forEach(x => add(m.product, x)));
  out.forEach(log => log.sort((a, b) => new Date(a.at) - new Date(b.at)));
  return out;
}

/** → { id: { done, by, at, mine } }: снятые и те, с которых отметку убрали. Остальных нет */
async function marksOf(products, user, ids) {
  const logs = await logsOf(ids);
  const out = {};
  for (const p of products) {
    const id = String(p._id), done = !!p.hasVideo;
    const log = logs.get(id) || [], at = log.findLastIndex(l => l.done === done), x = log[at], was = log[at - 1];
    // Нажали не туда и сразу убрали: в истории это есть, а в списке такая строка лишняя
    const slip = !done && was?.byId && was.byId === x?.byId && new Date(x.at) - new Date(was.at) < SLIP;
    if (done || (x && !slip)) out[id] = { done, by: x?.by || '', at: x?.at || null, mine: !!x?.byId && x.byId === String(user?._id) };
  }
  return out;
}

const marks = async user => marksOf(await Product.find(LISTED, 'hasVideo').lean(), user);

/** Отметка с нужным значением, а не «наоборот»: двое нажали разом — останется отметка первого */
async function mark(body, user) {
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(String))];
  if (typeof body?.done !== 'boolean' || !ids.length || ids.length > MAX_IDS || ids.some(i => !/^[a-f\d]{24}$/i.test(i))) throw new Error('Неверный список товаров');
  const { done } = body;
  const find = () => Product.find({ ...LISTED, _id: { $in: ids } }, 'hasVideo').lean();
  const found = await find();
  if (!found.length) throw new Error('Этого товара уже нет в списке. Обновите страницу.');
  for (const { _id } of found) {
    // timestamps: false — карточку не правили, «изменён» у неё не сдвигаем
    const r = await Product.updateOne({ _id, hasVideo: done ? { $ne: true } : true }, { $set: { hasVideo: done } }, { timestamps: false });
    if (!r.modifiedCount) continue;
    try {
      const entry = { done, by: user.name || user.email || '', byId: String(user._id), at: new Date() };
      await VideoMark.updateOne({ product: _id }, { $push: { log: { $each: [entry], $slice: -KEEP_LOG } } }, { upsert: true });
    } catch (e) {
      // Отметка без имени хуже, чем просьба нажать ещё раз
      await Product.updateOne({ _id }, { $set: { hasVideo: !done } }, { timestamps: false });
      throw e;
    }
  }
  const now = await find(), state = await marksOf(now, user, now.map(p => p._id));
  return { marks: Object.fromEntries(now.map(p => [String(p._id), state[String(p._id)] || null])) };
}

/** Все отметки товара, свежие первыми */
async function history(id) {
  if (!/^[a-f\d]{24}$/i.test(String(id))) throw new Error('Неверный товар');
  const p = await Product.findOne({ ...LISTED, _id: id }, '_id').lean();
  if (!p) throw new Error('Этого товара уже нет в списке. Обновите страницу.');
  return ((await logsOf([p._id])).get(String(id)) || []).reverse().map(({ done, by, at }) => ({ done, by, at }));
}

module.exports = { list, marks, mark, history };
