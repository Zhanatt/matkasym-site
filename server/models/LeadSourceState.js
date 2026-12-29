const mongoose = require('mongoose');

// Один документ: включено ли автоматическое заполнение сделок. По умолчанию выключено —
// включает владелец в админке после проверки на тестовой сделке.
const schema = new mongoose.Schema({
  _id:  { type: String, default: 'main' },
  live: { type: Boolean, default: false },
  liveSince: { type: Date, default: null },
  lastSweep: { type: Date, default: null },
  lastError: { type: String, default: '' },
}, { timestamps: true });

module.exports = mongoose.model('LeadSourceState', schema);
