const mongoose = require('mongoose');

// Сделки, которые сайт уже разобрал по коду источника (#H-ST-1234). Второй раз не трогаем.
const leadDealSchema = new mongoose.Schema({
  _id:    { type: String },                                  // ID сделки в Битриксе
  status: { type: String, enum: ['done', 'nocode', 'old', 'nosku', 'error'], default: 'done' },
  code:   { type: String, default: '' },
  sku:    { type: String, default: '' },
  test:   { type: Boolean, default: false },                 // записано вручную из админки, не роботом
  error:  { type: String, default: '' },
  dealCreated: { type: Date, default: null },
}, { timestamps: true });

leadDealSchema.index({ createdAt: -1 });

module.exports = mongoose.model('LeadDeal', leadDealSchema);
