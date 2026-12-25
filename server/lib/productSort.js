/**
 * Сортировка товаров по сетам и категориям: весь каталог одним списком, перенос пачкой, отмена.
 * Списки /admin/products отдают не больше запрошенной страницы, и товар за её краем не найти,
 * поэтому здесь свой лёгкий список без границы.
 */
const Product     = require('../models/Product');
const Brand       = require('../models/Brand');
const ChangeLog   = require('../models/ChangeLog');
const ProductMove = require('../models/ProductMove');
const { specRules, lacks } = require('./productDrafts');

const KEEP_MOVES = 50;
const MAX_ITEMS  = 2000;
const isPart = p => p.category === 'kit-part';     // по этой категории деталь спрятана из каталога

async function list() {
  const products = await Product.find({}, 'fullName name sku brand set category stock unit images driveImages specs productStatus')
    .sort({ fullName: 1 }).lean();
  const rule = specRules(products);
  return {
    // Готовым карточкам нехватку только показываем: с сайта их это не убирает
    products: products.map(({ specs, driveImages, images, ...p }) => ({
      ...p, images: (images || []).slice(0, 1), lacks: isPart(p) ? [] : lacks({ ...p, specs, driveImages, images }, rule).filter(k => k === 'photo' || k === 'specs'),
    })),
    last: await lastMove(),
  };
}

async function lastMove() {
  const m = await ProductMove.findOne({}).sort({ createdAt: -1 }).lean();
  return m && !m.undoneAt ? { id: String(m._id), count: m.items.length, to: m.to, by: m.by, at: m.createdAt } : null;
}

// Запись и журнал правок. rows — [{ p: карточка, next: { brand?, set?, category? } }]
async function write(rows, user) {
  const changed = rows.map(({ p, next }) => ({ p, next: Object.fromEntries(Object.entries(next).filter(([k, v]) => (p[k] || '') !== v)) }))
    .filter(r => Object.keys(r.next).length);
  if (!changed.length) return [];
  await Product.bulkWrite(changed.map(({ p, next }) => ({ updateOne: { filter: { _id: p._id }, update: { $set: next } } })), { ordered: false });
  const LABEL = { brand: 'Бренд', set: 'Сет', category: 'Категория' };
  await ChangeLog.insertMany(changed.map(({ p, next }) => ({
    productId: p._id, productName: p.fullName || p.name || '—',
    changedBy: { id: user._id, name: user.name, email: user.email },
    changes: Object.entries(next).map(([k, v]) => ({ field: LABEL[k], from: p[k] || '', to: v })),
  })), { ordered: false }).catch(e => console.error('[productSort] журнал:', e.message));
  return changed;
}

/** ids — кого, to — { brand, set } и/или { category }. Меняем только то, что передали */
async function move(ids, to, user) {
  if (!Array.isArray(ids) || !ids.length) throw new Error('Не выбраны товары');
  if (ids.length > MAX_ITEMS || ids.some(i => !/^[a-f\d]{24}$/i.test(String(i)))) throw new Error('Неверный список товаров');
  const next = {};
  if (to?.set) {
    const [brand, set] = [String(to.brand || ''), String(to.set)];
    // Сет принадлежит бренду: товар в чужом сете выпал бы из каталога
    if (!await Brand.exists({ key: brand, 'sets.key': set })) throw new Error('Такого сета нет. Обновите страницу.');
    Object.assign(next, { brand, set });
  }
  const category = String(to?.category || '').trim();
  if (category.length > 100) throw new Error('Слишком длинное название категории');
  if (category === 'kit-part') throw new Error('Детали комплектов назначают в карточке комплекта');
  if (category) next.category = category;
  if (!Object.keys(next).length) throw new Error('Выберите сет или категорию');

  const products = await Product.find({ _id: { $in: ids } }, 'fullName name brand set category').lean();
  const changed  = await write(products.map(p => {
    const { category: c, ...place } = next;
    return { p, next: isPart(p) || !c ? place : next };
  }), user);
  if (changed.length) {
    await ProductMove.create({ to: next, by: user.name || user.email || '', items: changed.map(({ p }) => ({ id: String(p._id), brand: p.brand, set: p.set || '', category: p.category || 'other' })) });
    const old = await ProductMove.find({}, '_id').sort({ createdAt: -1 }).skip(KEEP_MOVES).lean();
    if (old.length) await ProductMove.deleteMany({ _id: { $in: old.map(o => o._id) } });
  }
  return { moved: changed.length, same: products.length - changed.length, missing: ids.length - products.length };
}

/** Вернуть последний перенос. Товары, которые с тех пор переложили ещё раз, не трогаем */
async function undo(id, user) {
  // Отметка сразу и условно: двое нажали разом — отменит один
  const last = await ProductMove.findOne({}).sort({ createdAt: -1 }).lean();
  if (!last || String(last._id) !== String(id) || last.undoneAt) throw new Error('После этого уже был другой перенос. Обновите страницу.');
  const claim = await ProductMove.updateOne({ _id: last._id, undoneAt: null }, { $set: { undoneAt: new Date() } });
  if (!claim.modifiedCount) throw new Error('Этот перенос уже вернули.');
  const cards = new Map((await Product.find({ _id: { $in: last.items.map(i => i.id) } }, 'fullName name brand set category').lean()).map(p => [String(p._id), p]));
  const keys = Object.keys(last.to);
  const rows = last.items.flatMap(i => {
    const p = cards.get(i.id);
    const same = p && keys.every(k => (p[k] || '') === last.to[k] || (k === 'category' && isPart(i)));
    return same ? [{ p, next: Object.fromEntries(keys.map(k => [k, i[k]])) }] : [];
  });
  await write(rows, user);
  return { restored: rows.length, skipped: last.items.length - rows.length };
}

module.exports = { list, move, undo };
