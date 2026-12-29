const mongoose = require('mongoose');

// Бот «кодовые слова из комментариев» (lib/commentBot.js). Один документ.
// live выключен по умолчанию: пока выключен, бот только записывает, что бы сделал, и ничего не меняет.
const schema = new mongoose.Schema({
  _id:       { type: String, default: 'main' },
  live:      { type: Boolean, default: false },
  liveSince: { type: Date, default: null },
  botId:     { type: Number, default: 0 },          // ID бота в Битриксе после регистрации
  botToken:  { type: String, default: '' },         // токен бота для вызовов по вебхуку; создаётся при регистрации, в репозиторий не попадает
  offset:    { type: Number, default: 0 },          // nextOffset очереди событий imbot.v2.Event.get
  // Ответ клиенту в Direct. {товар} и {цена} подставляются из карточки
  replyText: { type: String, default: 'Саламатсызбы! Сиз «{товар}» боюнча жаздыңыз.\nБаасы: {цена}.\nЗаказ берүү же суроо үчүн ушул жерге жазыңыз, менеджер жооп берет.' },
  plusText:  { type: String, default: 'Саламатсызбы! Сизди кайсы товар кызыктырды? Ушул жерге жазыңыз, менеджер жооп берет.' },
  lastRun:   { type: Date, default: null },
  lastError: { type: String, default: '' },
}, { timestamps: true });

module.exports = mongoose.model('CommentBotState', schema);
