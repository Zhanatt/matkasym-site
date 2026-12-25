/**
 * Цена из 1С → карточка. Одно правило на оба входа: прайс Excel (POST /upload-prices)
 * и цены, которые присылает сама 1С (lib/feedPrices.js).
 */
const { PRICE_TYPES, normName, writesShowcasePrice, showcasePriceBase } = require('./stockBases');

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

/**
 * Нет цены в своей базе — на карточке пусто (решение от 25.12.2026). Действует там, где база
 * у цены одна, то есть у HOME и SHAAR; у KYZMAT и закупочной остаётся прежняя.
 */
const emptiesWithout = (p, baseKey, type) => showcasePriceBase(p.brand, type) === baseKey;

// Пропавшей считаем цену, только если прайс похож на полный: цен этого типа не меньше
// 80% прошлого раза. Иначе обрезанная выгрузка очистила бы весь каталог.
const FULL_SHARE = 0.8;
const looksFull = (count, was) => count > 0 && count >= was * FULL_SHARE;

/** Что записать карточке → $set. Ноль — «цены нет» */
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

/**
 * Прайс Excel одного типа: у каких карточек цена исчезнет. Списка «было → стало» у этой
 * кнопки нет, поэтому сами убираем только понемногу, остальное — через обмен с 1С.
 * found — id карточек, которым цена в прайсе нашлась. → { clear, why }
 */
const EXCEL_CLEAR_MAX = 30;
function excelClears(products, baseKey, type, found) {
  const last = p => Number(p.pricesByBase?.[baseKey]?.[type]) || 0;
  const gone = products.filter(p => !found.has(String(p._id)) && !p.isKit && emptiesWithout(p, baseKey, type)
    && (p.codeByBase?.[baseKey] || p.nameByBase?.[baseKey] || p.inBase?.[baseKey])
    && (Number(p[showcaseField(p, baseKey, type)]) || 0) > 0);
  if (!gone.length) return { clear: [], why: '' };
  if (!looksFull(found.size, products.filter(p => last(p) > 0).length)) return { clear: [], why: `прайс похож на неполный, у ${gone.length} товаров цены в нём нет, их цены остались` };
  if (gone.length > EXCEL_CLEAR_MAX) return { clear: [], why: `ещё у ${gone.length} товаров цены в прайсе нет, это слишком много, чтобы убрать без просмотра: их цены остались` };
  return { clear: gone, why: '' };
}

module.exports = { SALE_TYPES, FULL_SHARE, EXCEL_CLEAR_MAX, findPrice, showcaseField, priceUpdate, emptiesWithout, looksFull, excelClears };
