const { Schema, model } = require('mongoose');

/**
 * Таблица «Видео» (/admin/video): в этот день видео товара сняли. Одна запись на товар и день, снять галочку — удалить запись.
 * day — 'ГГГГ-ММ-ДД' по Бишкеку. Правила — lib/videoChecklist.js.
 */
const VideoDaySchema = new Schema({
  product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  day:     { type: String, required: true },
  by:      { type: String, default: '' },
  byId:    { type: String, default: '' },
}, { timestamps: true });

VideoDaySchema.index({ product: 1, day: 1 }, { unique: true });
VideoDaySchema.index({ day: 1 });

module.exports = model('VideoDay', VideoDaySchema);
