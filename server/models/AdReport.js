const mongoose = require('mongoose');
const { Schema } = mongoose;

/** Отчёт по рекламе, каким его загрузил владелец. Каждая загрузка — новая запись, показываем последнюю. Правила — lib/adReports.js. */
const adReportSchema = new Schema({
  brand: { type: String, required: true },             // shaar | kyzmat | home
  asOf:  { type: Date, required: true },               // на какое время цифры
  data:  { type: Schema.Types.Mixed, required: true }, // строки таблиц как в файле, итоги не храним
  by:    { type: String, default: '' },
}, { timestamps: true });
adReportSchema.index({ brand: 1, createdAt: -1 });

module.exports = mongoose.model('AdReport', adReportSchema);
