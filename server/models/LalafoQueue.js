const mongoose = require('mongoose');

// Очередь объявлений на Лалафо. Публикует расширение Chrome (lalafo-extension/):
// берёт следующее объявление, когда подошло время, и заполняет обычную форму
// lalafo.kg/ad/post в браузере владельца. Открытого API у Лалафо нет.
//
// Текст и фото снимаем в момент постановки в очередь (как LalafoItem для файла):
// объявление уходит таким, каким его поставили, даже если карточка товара менялась.
const lalafoQueueSchema = new mongoose.Schema({
  product:     { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
  sku:         String,
  title:       String,
  description: String,          // весь текст объявления, до 6000 знаков (лимит формы)
  photos:      [String],        // до 8 ссылок
  price:       Number,          // null — «Договорная»
  currency:    { type: String, enum: ['KGS', 'USD'], default: 'KGS' },
  // Категория так, как её показывает окно «Выбрать категорию» на Лалафо:
  // «Дом и сад › Хозтовары › Мусорные баки». Расширение ищет последнее слово
  // и берёт подсказку, в пути которой есть все остальные.
  category:    { type: String, default: '' },
  limitGroup:  { type: String, default: '' },  // к какому лимиту lalafoClub относится
  city:        String,          // пусто — город из настроек
  order:       { type: Number, default: 0 },
  status:      { type: String, enum: ['queued', 'sending', 'published', 'failed'], default: 'queued' },
  attempts:    { type: Number, default: 0 },
  sentAt:      Date,            // когда расширение взяло объявление
  publishedAt: Date,
  lalafoUrl:   String,
  error:       String,
}, { timestamps: true });

lalafoQueueSchema.index({ status: 1, order: 1 });
lalafoQueueSchema.index({ product: 1, status: 1 });

module.exports = mongoose.model('LalafoQueue', lalafoQueueSchema);
