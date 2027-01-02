const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Как прошла последняя выгрузка фото из одной базы 1С. Фото обновляются раз в день, утром: по этой записи
 * сайт отвечает скрипту, нужно ли сегодня ещё что-то слать. Правила — lib/stockPhotos.js.
 */
const stockPhotoStateSchema = new Schema({
  base:    { type: String, required: true, unique: true },
  day:     { type: String, default: '' },     // день по Бишкеку, за который всё дошло: '2027-01-03'
  planAt:  { type: Date, default: null },     // когда скрипт последний раз прислал список
  doneAt:  { type: Date, default: null },     // когда последний раз дошло всё
  total:   { type: Number, default: 0 },      // у скольких позиций базы есть фото
  need:    { type: Number, default: 0 },      // сколько попросили прислать
  left:    { type: Number, default: 0 },      // сколько не успели, придут следующими запусками
  unread:  { type: Number, default: 0 },      // не прочитались в самой 1С
  broken:  { type: Number, default: 0 },      // не легли в хранилище с начала последней выгрузки: попросим снова
}, { timestamps: true });

module.exports = mongoose.model('StockPhotoState', stockPhotoStateSchema);
