/**
 * Цена из 1С → карточка. Одно правило на оба входа: прайс Excel (POST /upload-prices)
 * и цены, которые присылает сама 1С (lib/feedPrices.js).
 */
const { PRICE_TYPES, normName, writesShowcasePrice } = require('./stockBases');

const SALE_TYPES = ['retail', 'wholesale', 'dealer'];

/**
 * Код 1С → название карточки → название этой базы из последней загрузки остатков.
 * Раньше сверяли только название карточки: переименовали на сайте — и цена
 * переставала обновляться, хотя остаток приходил.
 * cardNames — имена всех карточек: имя из 1С, которое носит другая карточка, — не
 * повод отдавать нам её цену.
 */
function findPrice(p, baseKey, { priceMap, priceByCode, cardNames }) {
  const prevKey = normName(p.nameByBase?.[baseKey] || '');
  return priceByCode.get(p.codeByBase?.[baseKey] || '')
    ?? priceMap.get(normName(p.fullName || p.name || ''))
    ?? (prevKey && !cardNames.has(prevKey) ? priceMap.get(prevKey) : undefined);
}

/** Поле витрины, куда эта цена пишется у этой карточки; '' — только в прайс базы */
const showcaseField = (p, baseKey, type) =>
  (PRICE_TYPES[type].legacyField && writesShowcasePrice(p, baseKey, type) ? PRICE_TYPES[type].legacyField : '');

/** Что записать карточке → $set */
function priceUpdate(p, baseKey, type, value) {
  const set   = { [`pricesByBase.${baseKey}.${type}`]: value };
  const field = showcaseField(p, baseKey, type);
  if (field) {
    set[field] = value;
    // Флаг ставили, пока цены не было (импорт привозных: «узнаем у поставщика») —
    // цена пришла, значит он устарел, иначе карточка так и пишет «не определена»
    if (SALE_TYPES.includes(type) && value > 0 && p.priceUndefined) set.priceUndefined = false;
  }
  return set;
}

module.exports = { SALE_TYPES, findPrice, showcaseField, priceUpdate };
