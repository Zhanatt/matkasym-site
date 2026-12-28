/**
 * Остатки, цены, коды 1С и буфер по базам видят только владелец и дизайнер (решение от 28.12.2026).
 * Остальным в карточке хватает общего остатка и трёх цен сайта, поэтому поля баз вырезаем из
 * ответа админки, а не только из вёрстки: иначе цифры видны через инструменты разработчика.
 *
 * Что остаётся и почему:
 *   · Казахстан (qtop): остаток, цены и «есть в базе». На остатке стоит казахстанский каталог,
 *     а цены сайта в нём не показываются — без цен базы карточка осталась бы вовсе без цен;
 *   · тем, кому дано право менять буфер (canSetBufferStock), — буфер по базам и «есть в базе».
 */
const { BASE_BLOCK_ROLES } = require('../middleware/auth');

const BASE_FIELDS = ['stockByBase', 'pricesByBase', 'codeByBase', 'nameByBase', 'nameAckByBase', 'skuByBase', 'inBase', 'bufferByBase'];
const KZ_FIELDS     = ['stockByBase', 'pricesByBase', 'inBase'];
const BUFFER_FIELDS = ['bufferByBase', 'inBase'];

const canSeeBases = user => BASE_BLOCK_ROLES.includes(user?.role);

// Чистим тело ответа на месте, как stripCost рядом. У mongoose-документа данные лежат в _doc:
// удалять свойства самого документа бесполезно, это геттеры прототипа.
function hideBases(node, user, depth = 0) {
  if (!node || typeof node !== 'object' || node._bsontype || node instanceof Date || depth > 8) return node;
  if (Array.isArray(node)) { node.forEach(x => hideBases(x, user, depth + 1)); return node; }
  if (node.$__ && node._doc) { hideBases(node._doc, user, depth + 1); return node; }
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (!v || typeof v !== 'object') continue;
    if (!BASE_FIELDS.includes(key)) { hideBases(v, user, depth + 1); continue; }
    if (user?.canSetBufferStock && BUFFER_FIELDS.includes(key)) continue;
    if (!KZ_FIELDS.includes(key)) { delete node[key]; continue; }
    Object.keys(v).forEach(base => { if (base !== 'qtop') delete v[base]; });
  }
  return node;
}

// Форма товара шлёт карточку обратно целиком. Кому поля баз не отдавали, тот вернёт их урезанными,
// и запись затёрла бы остатки и цены баз, — поэтому от него их не принимаем.
function dropBases(body, user) {
  if (canSeeBases(user) || !body) return body;
  Object.keys(body).forEach(k => { if (BASE_FIELDS.includes(k.split('.')[0])) delete body[k]; });
  return body;
}

module.exports = { BASE_FIELDS, canSeeBases, hideBases, dropBases };
