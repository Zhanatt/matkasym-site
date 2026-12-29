const mongoose = require('mongoose');

// Настройки очереди Лалафо — одна запись на весь сайт.
const lalafoQueueSettingsSchema = new mongoose.Schema({
  key:         { type: String, default: 'main', unique: true },
  enabled:     { type: Boolean, default: false },     // пока выключено, расширение ничего не берёт
  windowStart: { type: String, default: '09:00' },    // время Бишкека
  windowEnd:   { type: String, default: '19:00' },
  perDay:      { type: Number, default: 10, min: 1, max: 100 },
  intervalMin: { type: Number, default: null },        // null — рекомендуемый
  // confirm — расширение заполняет форму и ждёт, пока человек сам нажмёт «Разместить»;
  // auto — нажимает само.
  mode:        { type: String, enum: ['confirm', 'auto'], default: 'confirm' },
  city:        { type: String, default: 'Бишкек' },
  // false — во всех новых объявлениях цена «Договорная» (так решил владелец 29.12);
  // true — розничная цена из карточки товара.
  showPrice:   { type: Boolean, default: false },
  // Направление, чей это аккаунт Лалафо: рекомендации и поиск — только его товары.
  brand:       { type: String, default: 'matkasym-shaar' },
  // Абзац в конце каждого объявления: коротко о компании. Без телефонов и ссылок.
  adFooter:    { type: String, default: 'Производитель MATKASYM, Бишкек. Собственное производство.' },
  // Лимиты lalafoClub: сколько активных объявлений можно держать в категории.
  // active ведёт владелец (сверяет с кабинетом Лалафо), сайт прибавляет 1 за каждое размещённое.
  limits: [{
    group:  String,
    limit:  Number,
    active: { type: Number, default: 0 },
  }],
  // Какой категории Лалафо соответствует категория сайта — подставляется при постановке.
  categoryMap: [{
    siteCategory: String,
    category:     String,
    limitGroup:   String,
  }],
  tokenHash:   String,    // ключ расширения, храним только хэш
  tokenAt:     Date,
  lastSeenAt:  Date,      // когда расширение последний раз спрашивало
}, { timestamps: true });

lalafoQueueSettingsSchema.statics.get = async function () {
  return (await this.findOne({ key: 'main' })) || this.create({ key: 'main' });
};

module.exports = mongoose.model('LalafoQueueSettings', lalafoQueueSettingsSchema);
