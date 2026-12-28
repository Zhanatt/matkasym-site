const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Решения в разделе «Связи с 1С»: и журнал (кто, что, когда), и память — «не тот товар» больше
 * не предлагаем, пока решение не отменят. Правила — lib/stockLinks.js.
 */
const stockLinkActionSchema = new Schema({
  // link — карточки связаны; merge — вторая карточка спрятана; no — не тот товар;
  // apart — две карточки про разное; ack — в 1С такого нет;
  // hide — карточка снята с сайта; todo — оставить, внесут в 1С
  type:     { type: String, required: true },
  title:    { type: String, default: '' },
  items:    { type: [Schema.Types.Mixed], default: [] },   // что было до решения — для отмены
  keys:     { type: [String], default: [] },               // что помнить: «база|карточка|товар 1С»
  by:       { type: String, default: '' },
  undoneAt: { type: Date, default: null },
  undoneBy: { type: String, default: '' },
}, { timestamps: true });
stockLinkActionSchema.index({ createdAt: -1 });

module.exports = mongoose.model('StockLinkAction', stockLinkActionSchema);
