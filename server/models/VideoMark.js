const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Чеклист видео: кто и когда отметил товар снятым или убрал отметку. Одна запись на товар, свежее — в конце log.
 * Снято ли видео, решает Product.hasVideo, здесь только история. Правила — lib/videoChecklist.js.
 */
const videoMarkSchema = new Schema({
  product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, unique: true },
  log: [{
    _id:  false,
    done: { type: Boolean, required: true },
    by:   { type: String, default: '' },
    byId: { type: String, default: '' },
    at:   { type: Date, default: Date.now },
  }],
}, { timestamps: true });

module.exports = mongoose.model('VideoMark', videoMarkSchema);
