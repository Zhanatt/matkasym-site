/** Что видно в Telegram-магазине. Одно правило на витрину и на предупреждение «пропадёт из магазина» (lib/feedPrices.js). */
const STATUSES = ['for_sale', 'liquidation'];
const SHOP_FILTER = {
  stock:         { $gt: 0 },
  productStatus: { $in: STATUSES },
  price:         { $gt: 0 },
  priceUndefined: { $ne: true },
};
/** То же для уже прочитанной карточки */
const inShop = p => p.stock > 0 && STATUSES.includes(p.productStatus) && p.price > 0 && p.priceUndefined !== true;

module.exports = { SHOP_FILTER, inShop };
