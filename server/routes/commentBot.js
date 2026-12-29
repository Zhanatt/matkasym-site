// Кодовые слова из комментариев Instagram (lib/commentLead.js, бот lib/commentBot.js).
//   GET/PUT /words/:id — кодовые слова товара или сета (смотрят все роли админки, меняют владелец и редакторы)
//   остальное — только владелец: состояние бота, регистрация в Битриксе, тексты ответа, включение
const express = require('express');
const { protect, admin, editor, viewer } = require('../middleware/auth');
const Product = require('../models/Product');
const CommentLead = require('../models/CommentLead');
const CommentBotState = require('../models/CommentBotState');
const { cleanWord, norm, conflicts } = require('../lib/commentLead');
const bot = require('../lib/commentBot');

const router = express.Router();
router.use(protect);
const isId = id => /^[a-f0-9]{24}$/i.test(String(id || ''));
const run = fn => (req, res) => Promise.resolve(fn(req)).then(x => res.json(x)).catch(e => res.status(400).json({ message: e.message }));

router.get('/words/:id', viewer, run(async req => {
  if (!isId(req.params.id)) throw new Error('Нет товара');
  const p = await Product.findById(req.params.id).select('codeWords').lean();
  if (!p) throw new Error('Товар не найден');
  return { words: p.codeWords || [] };
}));

// Слово, которое уже есть у другой карточки, не сохраняем: бот не поймёт, какой товар отправить
router.put('/words/:id', editor, run(async req => {
  if (!isId(req.params.id)) throw new Error('Нет товара');
  const words = [...new Map((req.body?.words || []).map(cleanWord).filter(Boolean).map(w => [norm(w), w])).values()].slice(0, 10);
  const bad = words.filter(w => norm(w).length < 2 || norm(w) === '+');
  if (bad.length) throw new Error(`Слишком коротко: ${bad.join(', ')}. «+» отдельно не нужен — бот понимает его сам`);
  const others = await Product.find({ _id: { $ne: req.params.id }, 'codeWords.0': { $exists: true } }).select('codeWords name fullName').lean();
  const taken = words.map(w => ({ w, p: others.find(o => (o.codeWords || []).some(x => norm(x) === norm(w))) })).filter(x => x.p);
  if (taken.length) throw new Error(taken.map(x => `«${x.w}» уже у «${x.p.fullName || x.p.name}»`).join('; '));
  const p = await Product.findByIdAndUpdate(req.params.id, { codeWords: words }, { new: true }).select('codeWords').lean();
  if (!p) throw new Error('Товар не найден');
  return { words: p.codeWords };
}));

router.get('/state', admin, run(async () => {
  const s = (await CommentBotState.findById('main').lean()) || {};
  const products = await Product.find({ 'codeWords.0': { $exists: true } }).select('codeWords name fullName').lean();
  const recent = await CommentLead.find().sort({ createdAt: -1 }).limit(50).populate('product', 'name fullName').lean();
  return {
    hasKey: !!bot.connect(), registered: !!s.botId, live: !!s.live, liveSince: s.liveSince || null,
    replyText: s.replyText ?? new CommentBotState().replyText, plusText: s.plusText ?? new CommentBotState().plusText,
    lastRun: s.lastRun || null, lastError: s.lastError || '',
    words: products.map(p => ({ _id: p._id, name: p.fullName || p.name, words: p.codeWords })), conflicts: conflicts(products),
    recent: recent.map(r => ({ chatId: r._id, at: r.createdAt, source: r.source, config: r.config, text: r.text, kind: r.kind, word: r.word, product: r.product && (r.product.fullName || r.product.name), action: r.action, replied: r.replied, replyError: r.replyError, dealId: r.dealId, dealDone: r.dealDone, dry: r.dry, error: r.error })),
  };
}));

router.post('/register', admin, run(() => bot.register()));
router.post('/sweep', admin, run(() => bot.sweep()));

router.post('/texts', admin, run(async req => {
  const set = {};
  for (const k of ['replyText', 'plusText']) if (typeof req.body?.[k] === 'string') {
    const t = req.body[k].trim();
    if (!t || t.length > 1000) throw new Error('Текст пустой или длиннее 1000 знаков');
    set[k] = t;
  }
  await CommentBotState.updateOne({ _id: 'main' }, { $set: set }, { upsert: true });
  return { ok: true };
}));

router.post('/live', admin, run(async req => {
  const live = req.body?.live === true;
  const s = await CommentBotState.findById('main').lean();
  if (live && !s?.botId) throw new Error('Сначала бот должен быть зарегистрирован в Битриксе');
  await CommentBotState.updateOne({ _id: 'main' }, { live, liveSince: live ? new Date() : null }, { upsert: true });
  return { live };
}));

module.exports = router;
