const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Снимок остатков перед загрузкой выгрузки 1С — для кнопки «Откатить последнюю загрузку».
 *
 * Раньше откат собирался из StockLog по дельтам, а журнал пишет только общий остаток
 * товара: остаток отдельной базы, признак «есть в базе», имя и артикул из 1С из него
 * не восстановить. 16.12.2026 файл Matkasym залили в Make-in, и 551 товар остался без
 * остатка Make-in — вернуть его пришлось вручную. Теперь перед каждой загрузкой
 * сохраняется всё, что загрузка правит.
 *
 * Хранится последних KEEP снимков (lib/stockSync.js чистит старые).
 */
const itemSchema = new Schema({
  p:            { type: Schema.Types.ObjectId, ref: 'Product' },
  name:         String,
  sku:          String,
  set:          String,
  stock:        Number,
  bufferStock:  Number,
  stockByBase:  Schema.Types.Mixed,
  inBase:       Schema.Types.Mixed,
  bufferByBase: Schema.Types.Mixed,
  nameByBase:   Schema.Types.Mixed,
  skuByBase:    Schema.Types.Mixed,
  codeByBase:   Schema.Types.Mixed,
  nameAckByBase: Schema.Types.Mixed,
}, { _id: false });

const stockBackupSchema = new Schema({
  base:      { type: String, required: true },   // makein | matkasym | tubes | qtop
  fileName:  { type: String, default: '' },
  auto:      { type: Boolean, default: false },  // прислала сама 1С (lib/stockFeed.js), а не человек
  sourceUrl: { type: String, default: '' },      // файл выгрузки в R2 — им же помечены записи StockLog
  createdBy: {
    id:    { type: Schema.Types.ObjectId, ref: 'User' },
    name:  String,
    email: String,
  },
  // Что сделала загрузка: показываем рядом с кнопкой отката
  summary: {
    matched: Number,
    zeroed:  Number,
    changed: Number,
  },
  items:      [itemSchema],
  // Карточки, заведённые из «новых товаров» этой выгрузки: откат удаляет их,
  // если к ним ещё ничего не добавили (фото, цену, описание)
  createdIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
  restoredAt: { type: Date, default: null },
  restoredBy: { name: String, email: String },
}, { timestamps: true });

stockBackupSchema.index({ base: 1, createdAt: -1 });

module.exports = mongoose.model('StockBackup', stockBackupSchema);
