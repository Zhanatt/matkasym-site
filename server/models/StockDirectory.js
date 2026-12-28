const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Товары базы 1С из последней посылки, вместе с нулевыми остатками. По ним раздел «Связи с 1С»
 * ищет пару карточке: в разборе загрузки (StockReview) лежат только строки с остатком.
 * Сырья, услуг и деталей здесь нет. Правила — lib/stockDirectory.js.
 */
const stockDirectorySchema = new Schema({
  base:  { type: String, required: true, unique: true },
  at:    { type: Date, default: null },
  items: { type: [Schema.Types.Mixed], default: [] },     // { code, name, stock, unit }
}, { timestamps: true });

module.exports = mongoose.model('StockDirectory', stockDirectorySchema);
