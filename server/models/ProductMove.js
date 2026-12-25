const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Один перенос товаров в другой сет или категорию (страница «Сортировка»): как было до него.
 * По последней записи работает «Вернуть». Правила — в lib/productSort.js.
 */
const productMoveSchema = new Schema({
  to:       { type: Schema.Types.Mixed, required: true },      // { brand?, set?, category? } — только то, что меняли
  items:    { type: [Schema.Types.Mixed], default: [] },       // { id, brand, set, category } до переноса
  by:       { type: String, default: '' },
  undoneAt: { type: Date, default: null },
}, { timestamps: true });
productMoveSchema.index({ createdAt: -1 });

module.exports = mongoose.model('ProductMove', productMoveSchema);
