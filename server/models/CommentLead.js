const mongoose = require('mongoose');

// Что бот решил по чату открытой линии (комментарий или Direct). По igsid Direct узнаёт, что человек пришёл из комментария.
const schema = new mongoose.Schema({
  _id:      { type: String },                                         // ID чата Битрикса
  source:   { type: String, enum: ['comment', 'direct', 'unknown'], default: 'unknown' },
  config:   { type: String, default: '' },                            // ID настройки открытой линии
  igsid:    { type: String, default: '' },                            // ID человека в Instagram для этой страницы
  text:     { type: String, default: '' },                            // начало первого сообщения, чтобы проверить решение
  kind:     { type: String, enum: ['code', 'plus', 'none', 'noise', 'fromComment'], default: 'none' },
  word:     { type: String, default: '' },
  product:  { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  action:   { type: String, default: '' },                            // reply | deal | finish | operator — что решено
  replied:  { type: Boolean, default: false },
  replyError: { type: String, default: '' },
  needDeal: { type: Boolean, default: false },                        // сделку надо отметить, а её ещё нет
  dealId:   { type: String, default: '' },
  dealDone: { type: Boolean, default: false },
  dry:      { type: Boolean, default: true },                         // записано при выключенном боте: в Битриксе ничего не менялось
  error:    { type: String, default: '' },
}, { timestamps: true });

schema.index({ igsid: 1, createdAt: -1 });
schema.index({ createdAt: -1 });
schema.index({ needDeal: 1, dealDone: 1 });

module.exports = mongoose.model('CommentLead', schema);
