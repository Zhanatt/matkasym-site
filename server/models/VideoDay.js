const { Schema, model } = require('mongoose');

/**
 * Таблица «Видео» (/admin/video): в этот день видео товара сняли (kind 'shot', галочка) или собираются снять (kind 'plan', кружок).
 * Одна запись на товар и день, убрать знак — удалить запись.
 * day — 'ГГГГ-ММ-ДД' по Бишкеку. Правила — lib/videoChecklist.js.
 */
const VideoDaySchema = new Schema({
  product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  day:     { type: String, required: true },
  kind:    { type: String, enum: ['shot', 'plan'], default: 'shot' },   // без поля — 'shot'
  by:      { type: String, default: '' },
  byId:    { type: String, default: '' },
}, { timestamps: true });

VideoDaySchema.index({ product: 1, day: 1 }, { unique: true });
VideoDaySchema.index({ day: 1 });

module.exports = model('VideoDay', VideoDaySchema);
