/**
 * Видео (/admin/video): на какие товары Маткасыма видео снято, когда его пора переснять и как идёт съёмка по неделям.
 * Отмечают все, кому открыта админка. План (раз в сколько дней переснимать, сколько роликов в неделю) меняет владелец.
 *
 * Снято ли вообще — Product.hasVideo, второго признака не заводить: его же переносит слияние дублей (lib/cardMerge.js).
 * Кто и когда — VideoMark, а у отметок до 28.12.2026 — выполненные записи прежних «Видео-съёмок» (VideoSchedule).
 * Каждая съёмка — отметка «снято» в истории. Видео старше плана — «пора переснять»: новая отметка — новая съёмка.
 * Снятие отметки отменяет последнюю съёмку; отменили единственную — товар снова «не снят».
 * Цен и остатков числом здесь нет: список открыт всем ролям.
 */
const Product       = require('../models/Product');
const Brand         = require('../models/Brand');
const VideoMark     = require('../models/VideoMark');
const VideoSchedule = require('../models/VideoSchedule');
const VideoPlan     = require('../models/VideoPlan');
const { withHidden } = require('./drafts');

const MAX_IDS  = 100;
const KEEP_LOG = 50;
const DAY  = 864e5;
const TZ   = 6 * 3600e3;   // недели и месяцы — по Бишкеку
const SOON = 14 * DAY;     // «скоро переснимать»
const WEEKS = 12;
const PLAN = { every: 90, weekly: 20 };
// Как в каталоге: без деталей комплектов, без ждущих приёмки и без того, что ещё не товар (lib/productLaunch.js).
// Черновики, скрытые и вторые карточки прячет сама модель (lib/drafts.js)
const LISTED = {
  productStatus:  { $nin: ['kit_part', 'test_sale', 'planned', 'in_development'] },
  category:       { $ne: 'kit-part' },
  pendingReceive: { $ne: true },
};
const FIELDS = 'fullName name sku brand set alsoIn category color dimensions images stock inStock isKit kitType productStatus hasVideo maker isSupplied';
const available = p => p.stock > 0 || !!p.inStock || (!!p.isKit && p.kitType === 'independent');
const isGone    = p => p.productStatus === 'discontinued' && !available(p);   // снят с производства, и на складе нет
// Только товары Маткасыма: «Кто сделал — Маткасым», а без этой пометки — только явно не привозной. IKEA и Китай не снимаем
const isOwn     = p => p.maker === 'matkasym' || (!p.maker && p.isSupplied === false);
const shown     = p => isOwn(p) && !isGone(p);
// Здесь порядок свой: на сайте первым стоит KYZMAT, и список открывался бы с десятков труб
const FIRST = ['matkasym-home', 'matkasym-shaar'];
const rank  = b => (FIRST.indexOf(b.key) + 1 || FIRST.length + 1);
const SLIP  = 10 * 60 * 1000;
const place = (brand, set) => `${brand}::${set}`;
const setsOf = p => [...new Set([[p.brand, p.set], ...(p.alsoIn || []).map(a => [a.brand || p.brand, a.set])].filter(x => x[1]).map(x => place(...x)))];
const t = d => (d ? new Date(d).getTime() : NaN);

async function planOf() {
  const p = await VideoPlan.findOne({ key: 'main' }).lean();
  return { every: p?.every || PLAN.every, weekly: p?.weekly ?? PLAN.weekly };
}

/** Владелец: раз в сколько дней переснимать и сколько роликов в неделю */
async function setPlan(body, user) {
  const every = Number(body?.every), weekly = Number(body?.weekly);
  if (!Number.isInteger(every) || every < 7 || every > 730) throw new Error('Срок — целое число дней, от 7 до 730');
  if (!Number.isInteger(weekly) || weekly < 0 || weekly > 1000) throw new Error('План в неделю — целое число от 0 до 1000');
  await VideoPlan.updateOne({ key: 'main' }, { $set: { every, weekly, by: user?.name || user?.email || '' } }, { upsert: true });
  return planOf();
}

async function brandsOf() {
  const brands = await Brand.find({}, 'key label order sets.key sets.label sets.order').sort({ order: 1 }).lean();
  return brands.sort((x, y) => rank(x) - rank(y)).map(b => ({ key: b.key, label: b.label, sets: [...(b.sets || [])].sort((x, y) => (x.order ?? 999) - (y.order ?? 999)).map(s => ({ key: place(b.key, s.key), label: s.label || s.key })) }));
}
const ownProducts = async (fields = FIELDS, extra = {}) => (await Product.find({ ...LISTED, ...extra }, fields).lean()).filter(shown);

async function list(user) {
  const [products, brands, plan] = await Promise.all([ownProducts(), brandsOf(), planOf()]);
  return {
    plan,
    brands,
    products: products.map(p => ({
      id: String(p._id), name: p.fullName || p.name, title: p.name, sku: p.sku || '', brand: p.brand, category: p.category || '',
      color: p.color || '', dimensions: p.dimensions || '', image: p.images?.[0] || '', stock: available(p), sets: setsOf(p),
    })),
    marks: await marksOf(products, user),
  };
}

// История товаров, старое первым: свои отметки, отметки спрятанных дублей и прежние «Видео-съёмки»
async function logsOf(ids) {
  const twins = await withHidden(async () => Product.find({ mergedInto: ids ? { $in: ids } : { $ne: null } }, 'mergedInto').lean());
  const home  = new Map(twins.map(x => [String(x._id), String(x.mergedInto)]));
  const where = ids ? { product: { $in: [...ids, ...home.keys()] } } : {};
  const [marks, shoots] = await Promise.all([
    VideoMark.find(where, 'product log').lean(),
    VideoSchedule.find({ ...where, isCompleted: true }, 'product frontman completedAt plannedDate').populate('frontman', 'name').lean(),
  ]);
  const out = new Map();
  const add = (product, x) => { const k = home.get(String(product)) || String(product); if (!out.has(k)) out.set(k, []); out.get(k).push(x); };
  shoots.forEach(s => add(s.product, { done: true, by: s.frontman?.name || '', byId: '', at: s.completedAt || s.plannedDate }));
  marks.forEach(m => (m.log || []).forEach(x => add(m.product, x)));
  out.forEach(log => log.sort((a, b) => t(a.at) - t(b.at)));
  return out;
}

/**
 * Съёмки товара, старые первыми. «Снято» добавляет съёмку, «убрано» отменяет последнюю.
 * Две отметки за 10 минут — одна съёмка (двое нажали разом). Снят, а дат нет — одна съёмка без даты.
 */
function shotsOf(log, has) {
  if (!has) return [];
  const st = [];
  for (const x of log) {
    if (!x.done) { st.pop(); continue; }
    const top = st[st.length - 1];
    if (top && t(x.at) - t(top.at) < SLIP) continue;
    st.push({ by: x.by || '', byId: x.byId || '', at: x.at || null });
  }
  return st.length ? st : [{ by: '', byId: '', at: null }];
}

/** → { id: { done, by, at, mine, times } }: снятые (at — последняя съёмка) и те, с которых отметку убрали. Остальных нет */
async function marksOf(products, user, ids) {
  const logs = await logsOf(ids);
  const out = {};
  for (const p of products) {
    const id = String(p._id), log = logs.get(id) || [];
    if (p.hasVideo) {
      const s = shotsOf(log, true), x = s[s.length - 1];
      out[id] = { done: true, by: x.by, at: x.at, mine: !!x.byId && x.byId === String(user?._id), times: s.length };
      continue;
    }
    const at = log.findLastIndex(l => !l.done), x = log[at], was = log[at - 1];
    // Нажали не туда и сразу убрали: в истории это есть, а в списке такая строка лишняя
    const slip = was?.byId && was.byId === x?.byId && t(x.at) - t(was.at) < SLIP;
    if (x && !slip) out[id] = { done: false, by: x.by || '', at: x.at || null, mine: !!x.byId && x.byId === String(user?._id), times: 0 };
  }
  return out;
}

const marks = async user => marksOf(await ownProducts('hasVideo maker isSupplied productStatus stock inStock isKit kitType'), user);

/**
 * Отметка с нужным значением, а не «наоборот»: двое нажали разом — останется отметка первого.
 * «Снято» на свежем видео ничего не делает, на старом — новая съёмка. «Убрать» отменяет последнюю съёмку.
 */
async function mark(body, user) {
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(String))];
  if (typeof body?.done !== 'boolean' || !ids.length || ids.length > MAX_IDS || ids.some(i => !/^[a-f\d]{24}$/i.test(i))) throw new Error('Неверный список товаров');
  const { done } = body;
  const find = () => ownProducts('hasVideo maker isSupplied productStatus stock inStock isKit kitType', { _id: { $in: ids } });
  const found = await find();
  if (!found.length) throw new Error('Этого товара уже нет в списке. Обновите страницу.');
  const { every } = await planOf();
  const entry = () => ({ done, by: user.name || user.email || '', byId: String(user._id), at: new Date() });
  const write = _id => VideoMark.updateOne({ product: _id }, { $push: { log: { $each: [entry()], $slice: -KEEP_LOG } } }, { upsert: true });
  const shotsNow = async _id => shotsOf((await logsOf([_id])).get(String(_id)) || [], true);
  const has = async _id => !!(await Product.findOne({ _id }, 'hasVideo').lean())?.hasVideo;
  // timestamps: false — карточку не правили, «изменён» у неё не сдвигаем
  const flip = _id => Product.updateOne({ _id, hasVideo: done ? { $ne: true } : true }, { $set: { hasVideo: done } }, { timestamps: false });
  for (const { _id } of found) {
    if (done) {
      if ((await flip(_id)).modifiedCount) {
        try { await write(_id); } catch (e) { await Product.updateOne({ _id }, { $set: { hasVideo: false } }, { timestamps: false }); throw e; }   // отметка без имени хуже, чем просьба нажать ещё раз
        continue;
      }
      // Уже снято: новая съёмка, только если видео старое. Свежее — значит, его только что отметил другой
      const shots = await shotsNow(_id), last = shots[shots.length - 1];
      if (last.at && Date.now() - t(last.at) < every * DAY) continue;
      if (await has(_id)) await write(_id);
      continue;
    }
    if (!(await has(_id))) continue;
    if ((await shotsNow(_id)).length > 1) { await write(_id); continue; }   // отменили пересъёмку — остаётся прежняя съёмка
    if (!(await flip(_id)).modifiedCount) continue;
    try { await write(_id); } catch (e) { await Product.updateOne({ _id }, { $set: { hasVideo: true } }, { timestamps: false }); throw e; }
  }
  const now = await find(), state = await marksOf(now, user, now.map(p => p._id));
  return { marks: Object.fromEntries(now.map(p => [String(p._id), state[String(p._id)] || null])) };
}

/** Все отметки товара, свежие первыми */
async function history(id) {
  if (!/^[a-f\d]{24}$/i.test(String(id))) throw new Error('Неверный товар');
  const [p] = await ownProducts('_id maker isSupplied productStatus stock inStock isKit kitType', { _id: id });
  if (!p) throw new Error('Этого товара уже нет в списке. Обновите страницу.');
  return ((await logsOf([p._id])).get(String(id)) || []).reverse().map(({ done, by, at }) => ({ done, by, at }));
}

// Понедельник 00:00 по Бишкеку
const weekOf  = ms => { const d = new Date(ms + TZ); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)) - TZ; };
const monthOf = ms => { const d = new Date(ms + TZ); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - TZ; };

/**
 * Отчёт: сейчас (свежее / пора переснять / не снято, по направлениям и сетам), съёмки по неделям против плана, кто сколько снял,
 * у чего видео скоро устареет. brand — направление, как чипы на странице. Считаются только действующие съёмки (отменённые — нет).
 */
async function report(query = {}, now = Date.now()) {
  const [products, brands, plan] = await Promise.all([ownProducts(), brandsOf(), planOf()]);
  const brand = brands.some(b => b.key === query.brand) ? query.brand : '';
  const mine = products.filter(p => !brand || p.brand === brand || setsOf(p).some(s => s.startsWith(`${brand}::`)));
  const logs = await logsOf();
  const life = plan.every * DAY;
  const thisWeek = weekOf(now), firstWeek = thisWeek - (WEEKS - 1) * 7 * DAY, thisMonth = monthOf(now);
  const weeks = Array.from({ length: WEEKS }, (_, i) => ({ start: new Date(firstWeek + i * 7 * DAY), n: 0 }));
  const people = new Map(), places = new Map();
  const setName = new Map(brands.flatMap(b => b.sets.map(s => [s.key, { label: s.label, brand: b.key }])));
  const total = { total: 0, fresh: 0, due: 0, todo: 0, soon: 0 };
  const soon = [], due = [];

  for (const p of mine) {
    const shots = shotsOf(logs.get(String(p._id)) || [], !!p.hasVideo), last = shots[shots.length - 1];
    const state = !last ? 'todo' : last.at && now - t(last.at) < life ? 'fresh' : 'due';
    const where = setsOf(p).find(s => !brand || s.startsWith(`${brand}::`)) || '';
    if (!places.has(where)) places.set(where, { key: where, label: setName.get(where)?.label || 'Без сета', brand: setName.get(where)?.brand || p.brand, total: 0, fresh: 0, due: 0, todo: 0 });
    const g = places.get(where);
    g.total++; g[state]++; total.total++; total[state]++;
    const row = { id: String(p._id), name: p.fullName || p.name, sku: p.sku || '', set: g.label, at: last?.at || null, by: last?.by || '' };
    if (state === 'fresh' && t(last.at) + life - now <= SOON) { total.soon++; soon.push({ ...row, dueAt: new Date(t(last.at) + life) }); }
    if (state === 'due') due.push(row);
    for (const s of shots) {
      const ms = t(s.at);
      if (!(ms >= firstWeek)) continue;
      const w = Math.floor((weekOf(ms) - firstWeek) / (7 * DAY));
      if (weeks[w]) weeks[w].n++;
      const name = s.by || 'Имя не записано';
      if (!people.has(name)) people.set(name, { name, week: 0, prev: 0, month: 0, all: 0 });
      const x = people.get(name);
      x.all++;
      if (ms >= thisWeek) x.week++;
      else if (ms >= thisWeek - 7 * DAY) x.prev++;
      if (ms >= thisMonth) x.month++;
    }
  }
  // Подряд выполненные недели, текущая не в счёт, пока не кончилась (но идёт в счёт, если план уже выполнен)
  let streak = 0;
  if (plan.weekly > 0) {
    if (weeks[WEEKS - 1].n >= plan.weekly) streak++;
    for (let i = WEEKS - 2; i >= 0 && weeks[i].n >= plan.weekly; i--) streak++;
  }
  const order = new Map(brands.flatMap((b, i) => b.sets.map((s, j) => [s.key, i * 1000 + j])));
  return {
    plan, brand, now: new Date(now), total, weeks, streak,
    people: [...people.values()].sort((a, b) => b.all - a.all || a.name.localeCompare(b.name, 'ru')),
    sets: [...places.values()].sort((a, b) => (order.get(a.key) ?? 1e6) - (order.get(b.key) ?? 1e6) || a.label.localeCompare(b.label, 'ru')),
    soon: soon.sort((a, b) => a.dueAt - b.dueAt),
    // Сначала то, что ни разу не переснимали дольше всех; без даты — самые старые
    due: due.sort((a, b) => (t(a.at) || 0) - (t(b.at) || 0)).slice(0, 100),
    dueCount: due.length,
  };
}

module.exports = { list, marks, mark, history, report, setPlan, isOwn };
