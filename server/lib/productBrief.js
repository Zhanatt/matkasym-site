// Краткий вид товара: то, что отдаёт список админки с brief=1 и на чём печатается PDF-каталог.
// Вынесено из routes/admin.js: то же самое нужно сборщику каталогов (scripts/build-generated-catalog.js).
const Product = require('../models/Product');

// Список сета рисует карточку: фото, название, цену, остаток и пару характеристик.
// Полный товар — описание, вся галерея, ТЗ, цены по базам — весит вчетверо больше
// и нужен только в самой карточке, а её открывают по клику и грузят отдельно.
// priceStrike — зачёркнутая старая цена: список сета рисует её над ценой, как страница товара (задача №43).
const BRIEF_FIELDS = [
  'name', 'fullName', 'sku', 'brand', 'set', 'setLevel', 'color', 'category', 'dimensions', 'unit',
  'price', 'priceWholesale', 'priceDealer', 'priceStrike', 'priceCost', 'costCurrency', 'priceUndefined', 'currency',
  'stock', 'stockByBase', 'inBase', 'inStock', 'stockStatus', 'bufferStock',
  'isOnOrder', 'inTransit', 'inTransitQty', 'pendingReceive', 'pendingReceiveQty',
  'productStatus', 'isKit', 'kitType', 'kitParts', 'isSupplied', 'supplier', 'maker', 'hideInPdf', 'separateCard','pdfGroup', 'pdfVariant', 'pdfSeries', 'pdfNote', 'pdfRange', 'pdfOrder', 'pdfPage', 'pdfRangeExtra', 'isNew', 'hasVideo',
  'images', 'specs', 'updatedAt', 'createdAt',
].join(' ');

// Комплект без своей цены — цену по уровню считаем суммой деталей, как
// «Итого за комплект» в карточке товара. Иначе в каталоге сета у него прочерк
// (ANTILOP, ALA-TOO парта+стул). Нет цены хоть у одной детали — уровень не трогаем.
const KIT_PRICE_TIERS = ['price', 'priceWholesale', 'priceDealer'];
async function attachKitPrices(products) {
  const kits = products.filter(p => p.isKit && p.kitParts?.length
    && KIT_PRICE_TIERS.some(t => !(p[t] > 0)));
  if (!kits.length) return;
  const ids = [...new Set(kits.flatMap(k => k.kitParts.map(part => String(part.product))))];
  const parts = await Product.find({ _id: { $in: ids } }).select(KIT_PRICE_TIERS.join(' ')).lean();
  const byId = new Map(parts.map(p => [String(p._id), p]));
  kits.forEach(kit => {
    KIT_PRICE_TIERS.forEach(tier => {
      if (kit[tier] > 0) return;
      let sum = 0;
      for (const part of kit.kitParts) {
        const price = byId.get(String(part.product))?.[tier];
        if (!(price > 0)) return;
        sum += price * (part.qty || 1);
      }
      kit[tier] = sum;
    });
  });
}

// Плашка размера на фото карточки (client/src/utils/cardSize.mjs) читает размер и
// объём из характеристик, а в кратком списке их только две первые — «Габариты»
// восьмой строкой до карточки не доходили, и плашки не было (ARCHA, 30.12.2026).
// Поэтому краткому товару добавляем sizeSpecs — только характеристики с размером
// и объёмом. Ключ тот же, что SIZE_SPEC_KEY в cardSize.mjs (тест cardSize.test.js сверяет).
const SIZE_SPEC_KEY = /габарит|размер|высот|глубин|объ[её]м|вместимост|отделени|секци/i;
async function attachSizeSpecs(products) {
  if (!products.length) return;
  const full = await Product.find({ _id: { $in: products.map(p => p._id) } }).select('specs').lean();
  const byId = new Map(full.map(d => [String(d._id), d.specs || []]));
  products.forEach(p => {
    const own = new Set((p.specs || []).map(s => s.key));
    const extra = (byId.get(String(p._id)) || [])
      .filter(s => SIZE_SPEC_KEY.test(s?.key || '') && String(s?.value ?? '').trim() && !own.has(s.key))
      .map(s => ({ key: s.key, value: s.value }));
    if (extra.length) p.sizeSpecs = extra;
  });
}

module.exports = { BRIEF_FIELDS, attachKitPrices, attachSizeSpecs, SIZE_SPEC_KEY };
