const mongoose = require('mongoose');

// Нажатия на ссылку /w/n/<номер>?c=<канал>: одна запись на код (#H-ST-152).
// Сколько нажали — здесь, сколько написали — в Битриксе по тому же коду.
const leadClickSchema = new mongoose.Schema({
  _id:     { type: String },                 // код без решётки: H-ST-1234
  sku:     { type: String, default: '' },
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  page:    { type: String, default: '' },    // H / S / K
  channel: { type: String, default: '' },    // ST / AD / PO / TG / BIO
  clicks:  { type: Number, default: 0 },
  daily:   { type: Map, of: Number, default: {} },   // день по Бишкеку → нажатий
  lastClickAt: { type: Date, default: null },
}, { timestamps: true });

leadClickSchema.index({ sku: 1 });
leadClickSchema.index({ product: 1 });

module.exports = mongoose.model('LeadClick', leadClickSchema);
