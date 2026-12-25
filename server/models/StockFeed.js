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
  // Цены (lib/feedPrices.js) включаются отдельно: ask — список ждёт человека; auto — обычные пишем сами
  priceMode:     { type: String, enum: ['off', 'ask', 'auto'], default: 'ask' },
  priceBaseline: { type: Schema.Types.Mixed, default: null },   // сколько цен каждого типа было в прошлый раз
  // «Оставить цену сайта»: молчим, пока в 1С не сменится эта цена
  priceKeep:     [{ _id: false, id: String, type: { type: String }, price: Number }],
  // Скрипт запускается по расписанию раз в everyHours (0 — только руками, ждать посылок незачем)
  everyHours: { type: Number, default: 0 },
  runAt:      { type: [String], default: [] },                // а если по часам — в какие: ['09:00', '18:00']
  awaitBy:    { type: Date, default: null },                  // и к какому времени скрипт обещал следующую посылку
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
  skipped:   [String],                 // трубы не в метрах: строку не взяли, остаток карточки прежний
  disputes:  [String],                 // «название карточки → строка 1С»: остаток оставлен прежним
  file:      { type: Buffer, select: false },   // тот же лист, что грузят руками; только у последней посылки
  hasFile:   { type: Boolean, default: false },
  backupId:  { type: String, default: '' },
  appliedBy: { type: String, default: '' },
  prices:    { type: Schema.Types.Mixed, default: null },          // сводка по ценам, без самих цифр
  priceList: { type: Schema.Types.Mixed, select: false },          // «было → стало», только у последней посылки
  priceDone: { type: Schema.Types.Mixed, select: false },          // что записали — для отката
}, { timestamps: true });
stockFeedRunSchema.index({ base: 1, createdAt: -1 });

module.exports = {
  StockFeed:    mongoose.model('StockFeed', stockFeedSchema),
  StockFeedRun: mongoose.model('StockFeedRun', stockFeedRunSchema),
};
