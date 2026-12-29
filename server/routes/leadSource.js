// Источник лида из WhatsApp (lib/leadSource.js, коды lib/leadCode.js).
//   GET  /clicks/:id, /links/:id — нажатия и ссылки товара по каналам (все роли админки), id карточки товара
//   остальное — только владелец: состояние, свежие сделки без записи (/scan), проверка сделки, запись одной сделки, включение автоматики
const express = require('express');
const { protect, admin, viewer } = require('../middleware/auth');
const LeadClick = require('../models/LeadClick');
const LeadDeal = require('../models/LeadDeal');
const LeadSourceState = require('../models/LeadSourceState');
const { inspect, applyOne, scan } = require('../lib/leadSource');
const Product = require('../models/Product');
const { orderPhone } = require('../lib/postCaption');
const { codeOf, channelOf, CHANNELS } = require('../lib/leadCode');
const { ensureLeadNo } = require('../lib/leadNo');

// Короткое приветствие: кириллица в wa.me раздувается вшестеро, а стикер Instagram длинную ссылку не берёт
const HELLO = { ky: 'Саламатсызбы', ru: 'Здравствуйте', kk: 'Сәлеметсіз бе' };

const router = express.Router();
router.use(protect);

// Товар по id карточки: у части товаров нет артикула, а номер для кода есть у всех
const isId = id => /^[a-f0-9]{24}$/i.test(String(id || ''));

router.get('/clicks/:id', viewer, async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ message: 'Нет товара' });
  const product = await Product.findById(req.params.id).select('sku').lean();
  if (!product) return res.status(404).json({ message: 'Товар не найден' });
  // Первые нажатия записывались по артикулу, без id товара
  const or = [{ product: product._id }];
  if (product.sku) or.push({ sku: product.sku });
  const rows = await LeadClick.find({ $or: or }).lean();
  res.json(rows.map(r => ({ code: `#${r._id}`, channel: r.channel, clicks: r.clicks, lastClickAt: r.lastClickAt, daily: r.daily })));
});

// Номер товара для кода и ссылки по каналам. Номер выдаётся здесь, при первом открытии, и больше не меняется.
// url — наша ссылка (считает нажатия), direct — прямая wa.me (в стикере видно «wa.me», нажатия не считаются)
router.get('/links/:id', viewer, async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ message: 'Нет товара' });
  const product = await Product.findById(req.params.id).select('sku leadNo brand').lean();
  if (!product) return res.status(404).json({ message: 'Товар не найден' });
  const no = await ensureLeadNo(product);
  const lang = HELLO[req.query.lang] ? req.query.lang : 'ky';
  const site = `${req.protocol}://${req.get('host')}`;
  res.json({
    no,
    links: Object.keys(CHANNELS).map(ch => {
      const code = codeOf({ brand: product.brand, channel: ch, ref: no });
      return {
        channel: ch,
        code,
        url: `${site}/w/n/${no}?c=${ch.toLowerCase()}${lang === 'ky' ? '' : `&lang=${lang}`}`,
        direct: `https://wa.me/${orderPhone(product, CHANNELS[ch].platform)}?text=${encodeURIComponent(`${HELLO[lang]}! ${code}`)}`,
      };
    }),
  });
});

router.use(admin);

router.get('/state', async (req, res) => {
  const state = await LeadSourceState.findById('main').lean() || { live: false };
  const recent = await LeadDeal.find().sort({ createdAt: -1 }).limit(30).lean();
  res.json({ live: !!state.live, liveSince: state.liveSince, lastSweep: state.lastSweep, lastError: state.lastError || '', recent });
});

router.post('/check', async (req, res) => {
  try { res.json(await inspect(req.body?.deal)); }
  catch (e) { res.status(400).json({ message: e.message }); }
});

router.post('/scan', async (req, res) => {
  try { res.json(await scan({ hours: Math.min(Number(req.body?.hours) || 3, 24) })); }
  catch (e) { res.status(400).json({ message: e.message }); }
});

router.post('/apply', async (req, res) => {
  try { res.json(await applyOne(req.body?.deal)); }
  catch (e) { res.status(400).json({ message: e.message }); }
});

router.post('/live', async (req, res) => {
  const live = req.body?.live === true;
  const set = live ? { live, liveSince: new Date() } : { live };
  const state = await LeadSourceState.findByIdAndUpdate('main', set, { upsert: true, new: true }).lean();
  console.log(`[leadSource] автоматика ${live ? 'включена' : 'выключена'} (${req.user?.email || req.user?._id})`);
  res.json({ live: state.live, liveSince: state.liveSince });
});

module.exports = router;
