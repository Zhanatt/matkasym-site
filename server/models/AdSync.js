const mongoose = require('mongoose');
const { Schema } = mongoose;
const { Mixed } = Schema.Types;

/**
 * «Реклама» сама берёт цифры из Битрикса и Meta (lib/adSync). Здесь то, что уже прочитано.
 * Имён, телефонов и переписки клиентов в этих коллекциях нет: только номера сделок, признаки рекламы и суммы.
 */
const dealSchema = new Schema({
  _id: String, created: Date, modified: Date, moved: Date,
  source: String, stage: String, sem: String, cat: String, contact: String, sum: Number,
  phones: { type: [String], default: undefined },        // отпечатки, по ним находим вторую сделку того же клиента
  posts: [String], adIds: [String], card: [String], texts: [String], unseen: Boolean,   // признаки рекламы
  why: String, end: String,                              // причина отказа кодом; кто написал последним
  readAt: Date, readAgain: Date, readStage: String, rv: String,
}, { versionKey: false, minimize: false });
dealSchema.index({ created: 1 });
dealSchema.index({ readAgain: 1 });

const daySchema = new Schema({ _id: String, adId: String, account: String, date: String, name: String, campaign: String, spent: Number, reach: Number, people: Number, clicks: Number, views: Number, thru: Number }, { versionKey: false });
daySchema.index({ date: 1 });

const adSchema = new Schema({ _id: String, name: String, campaign: String, status: String, url: String, post: String, cover: String, at: Date }, { versionKey: false });

/** Одна запись «main»: правила, состояние источников, курс. И по записи на направление с готовой страницей. */
const stateSchema = new Schema({ _id: String, rules: String, picks: Mixed, bitrix: Mixed, meta: Mixed, rate: Mixed, keys: Mixed, stages: Mixed, names: Mixed, ping: Date, lock: Date, view: Mixed, hash: String, at: Date }, { versionKey: false, minimize: false });

module.exports = {
  AdDeal: mongoose.model('AdDeal', dealSchema),
  AdDay: mongoose.model('AdDay', daySchema),
  AdUnit: mongoose.model('AdUnit', adSchema),
  AdState: mongoose.model('AdState', stateSchema),
};
