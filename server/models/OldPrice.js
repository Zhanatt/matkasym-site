const { Schema, model } = require('mongoose');

/**
 * Старая цена: стояла на карточке, а в 1С её нет (lib/oldPrices.js). Временно, пока цену не внесут в 1С.
 * Отдельная коллекция, а не поле товара: карточку читают магазин, PDF, выгрузки, бот и все роли, и из
 * неё цена рано или поздно ушла бы туда, куда ей нельзя. Видит её только владелец.
 */
const OldPriceSchema = new Schema({
  product:  { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  type:     { type: String, enum: ['retail', 'wholesale', 'dealer'], required: true },
  base:     { type: String, required: true },      // в какую базу 1С её вносить
  price:    { type: Number, required: true },
  fromBase: { type: String, default: '' },         // из прайса какой базы она была; '' — не из 1С или неизвестно
  source:   { type: String, default: '' },         // manual | excel | sync_1c — кто поставил последним
  setBy:    { type: String, default: '' },
  setAt:    { type: Date, default: null },
  movedAt:  { type: Date, default: Date.now },     // когда на карточке стало пусто
});
OldPriceSchema.index({ product: 1, type: 1 }, { unique: true });

module.exports = model('OldPrice', OldPriceSchema);
