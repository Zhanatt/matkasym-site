const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Основное фото позиции справочника 1С (поле ОсновноеИзображение), как его прислал скрипт. Базы Matkasym и Make-in.
 * Отдельно от StockRaw: справочник каждая посылка пишет заново, а картинки идут своими посылками,
 * только новые и изменённые. ver — версия картинки в 1С: по ней скрипт понимает, что слать снова.
 * Правила — lib/stockPhotos.js.
 */
const stockPhotoSchema = new Schema({
  base: { type: String, required: true },
  code: { type: String, default: '' },
  name: { type: String, required: true },
  ver:  { type: String, default: '' },
  url:  { type: String, default: '' },        // R2: .../full.jpg, превью рядом (lib/media.js). Пусто — это не картинка
  bytes: { type: Number, default: 0 },        // сколько весил файл из 1С
  error: { type: String, default: '' },       // почему не сохранили: тогда эту версию снова не просим
  dec:  { type: Number, default: 0 },         // stockPhotos.DECODER на момент неудачи: научили новому формату — попросим ещё раз
}, { timestamps: true });
stockPhotoSchema.index({ base: 1, code: 1, name: 1 }, { unique: true });

module.exports = mongoose.model('StockPhoto', stockPhotoSchema);
