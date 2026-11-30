const mongoose = require('mongoose');

// Короткая ссылка со счётчиком переходов: /go/<slug> → target.
// Нужна для био Instagram руководителя: там ссылки на аккаунты компании,
// и надо видеть, сколько людей по каждой перешло.
const shortLinkSchema = new mongoose.Schema({
  slug:   { type: String, required: true, unique: true, trim: true, lowercase: true }, // часть адреса после /go/
  title:  { type: String, default: '', trim: true },   // подпись в админке
  target: { type: String, required: true, trim: true }, // куда ведёт
  clicks: { type: Number, default: 0 },                 // переходов всего
  // Переходы по дням (ключ — дата по Бишкеку, 2026-11-30): для «сегодня» и «за 7 дней»
  daily:  { type: Map, of: Number, default: {} },
  lastClickAt: { type: Date, default: null },
}, { timestamps: true });

module.exports = mongoose.model('ShortLink', shortLinkSchema);
