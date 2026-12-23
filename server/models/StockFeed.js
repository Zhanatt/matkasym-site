const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Автообмен остатками с 1С: настройка одной базы и журнал посылок.
 * Правила — в lib/stockFeed.js.
 */
const stockFeedSchema = new Schema({
  base:     { type: String, required: true, unique: true },   // matkasym
  // preview — посылки только считаются, записывает человек; auto — записываются сами
  mode:     { type: String, enum: ['off', 'preview', 'auto'], default: 'preview' },
  modeAt:   { type: Date, default: null },
  modeBy:   { type: String, default: '' },
  keyHash:  { type: String, default: '' },                    // сам ключ показываем один раз и не храним
  keyAt:    { type: Date, default: null },
  // Последняя посылка, которая легла на сайт: с ней сравниваем следующую
  baseline: { type: new Schema({ at: Date, stocked: Number, warehouses: [String] }, { _id: false }), default: null },
  // Скрипт запускается по расписанию раз в everyHours (0 — только руками, ждать посылок незачем)
  everyHours: { type: Number, default: 0 },
  heardAt:   { type: Date, default: null },                   // последняя посылка, кроме пробных
  silentAt:  { type: Date, default: null },                   // когда сообщили, что посылок нет
}, { timestamps: true });

const stockFeedRunSchema = new Schema({
  base:      { type: String, required: true },
  // try — пробная отправка; preview — ждёт человека; blocked — остановлена проверкой;
  // applied — записана; unchanged — менять нечего; failed — не разобрали
  status:    { type: String, required: true },
  reasons:   [String],                 // почему остановлена
  readAt:    { type: Date, default: null },
  stocked:   { type: Number, default: 0 },
  warehouses: [{ _id: false, name: String, total: Number }],
  summary:   { type: Schema.Types.Mixed, default: null },
  disputes:  [String],                 // «название карточки → строка 1С»: остаток оставлен прежним
  file:      { type: Buffer, select: false },   // тот же лист, что грузят руками; только у последней посылки
  hasFile:   { type: Boolean, default: false },
  backupId:  { type: String, default: '' },
  appliedBy: { type: String, default: '' },
}, { timestamps: true });
stockFeedRunSchema.index({ base: 1, createdAt: -1 });

module.exports = {
  StockFeed:    mongoose.model('StockFeed', stockFeedSchema),
  StockFeedRun: mongoose.model('StockFeedRun', stockFeedRunSchema),
};
