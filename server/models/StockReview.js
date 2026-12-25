const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Что осталось разобрать после записи остатков: строки 1С без карточки и расхождения в названиях.
 * Одна запись на базу, правила — в lib/stockReview.js. Раньше списки жили только в открытой
 * вкладке того, кто нажал «Применить»: закрыл её — и разбирать нечего, а второй человек их не видел.
 */
const stockReviewSchema = new Schema({
  base:      { type: String, required: true, unique: true },
  at:        { type: Date, default: null },            // когда записали остатки, из которых списки
  backupId:  { type: String, default: '' },            // снимок той же записи: откатили её — списки не нужны
  newItems:  { type: [Schema.Types.Mixed], default: [] },
  renamed:   { type: [Schema.Types.Mixed], default: [] },
  suspects:  { type: [Schema.Types.Mixed], default: [] },
  mismatch:  { type: [Schema.Types.Mixed], default: [] },
  hidden:    { type: [Schema.Types.Mixed], default: [] },   // «не товар»: { code, name }, больше не предлагаем
}, { timestamps: true });

module.exports = mongoose.model('StockReview', stockReviewSchema);
