/**
 * Короткий номер товара для кода источника: #H-ST-152 вместо артикула (он есть не у всех товаров).
 * Номер выдаётся один раз, при первой ссылке, и больше не меняется: коды уже могут стоять в сторис.
 * Он не зависит от порядка в каталоге и наличия, а после удаления товара не достаётся другому (счётчик только растёт).
 */
const Product = require('../models/Product');
const Counter = require('../models/Counter');

async function ensureLeadNo(product) {
  if (product?.leadNo) return product.leadNo;
  const no = await Counter.next('leadNo');
  // Два одновременных запроса: записывает первый, второй берёт уже записанный номер
  await Product.updateOne({ _id: product._id, leadNo: { $exists: false } }, { $set: { leadNo: no } });
  const fresh = await Product.findById(product._id, 'leadNo').lean();
  return fresh.leadNo;
}

const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Товар по ссылке из кода: число — номер на сайте, иначе (старые коды) — артикул. */
async function productByRef(ref, select) {
  const r = String(ref || '').trim();
  if (!r) return null;
  let p = null;
  if (/^\d+$/.test(r)) p = await Product.findOne({ leadNo: Number(r) }).select(`${select} mergedInto`).lean();
  if (!p) p = await Product.findOne({ sku: new RegExp(`^${esc(r)}$`, 'i') }).select(`${select} mergedInto`).lean();
  // Карточку слили с другой (вторая карточка того же товара) — код ведёт на ту, что осталась
  if (p?.mergedInto) p = (await Product.findById(p.mergedInto).select(select).lean()) || p;
  return p;
}

module.exports = { ensureLeadNo, productByRef };
