const { Schema, model } = require('mongoose');

/**
 * План видео (/admin/video): через сколько дней видео пора переснимать и сколько роликов снимать в неделю.
 * Одна запись key: 'main'. Меняет владелец, читают все роли админки. Правила — lib/videoChecklist.js.
 */
const VideoPlanSchema = new Schema({
  key:    { type: String, default: 'main', unique: true },
  every:  { type: Number, default: 90 },   // дней: видео старше — «пора переснять»
  weekly: { type: Number, default: 20 },   // роликов в неделю — цель для отчёта
  by:     { type: String, default: '' },
}, { timestamps: true });

module.exports = model('VideoPlan', VideoPlanSchema);
