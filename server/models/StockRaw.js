const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Весь справочник базы 1С из последней посылки: и товары, и сырьё, и крепёж, с нулями тоже.
 * В каждой строке остаток по складам посылки и три цены 1С (розн., опт., дилер.). Сайт их только хранит:
 * на карточки отсюда ничего не пишется. Основа API сырья для отдела разработки. Правила — lib/stockRaw.js.
 */
const stockRawSchema = new Schema({
  base:       { type: String, required: true, unique: true },
  at:         { type: Date, default: null },     // когда легла посылка
  readAt:     { type: Date, default: null },     // когда скрипт прочитал 1С
  pricesAt:   { type: Date, default: null },     // посылка, из которой цены; цены не пришли — остаются прошлые
  pricesNote: { type: String, default: '' },     // почему цены этой посылки не взяли
  otherTypes: { type: [Schema.Types.Mixed], default: [] },  // остальные типы цен 1С: [{ name, currency, som, count }]
  otherNote:  { type: String, default: '' },     // почему остальные цены этой посылки не взяли
  warehouses: { type: [String], default: [] },
  items:      { type: [Schema.Types.Mixed], default: [] },
  // { code, name, folder, unit, stock, byWarehouse: [остаток по складам посылки], goods, retail, wholesale, dealer, other?: [цены по otherTypes] }
}, { timestamps: true });

module.exports = mongoose.model('StockRaw', stockRawSchema);
