// Источник лида из WhatsApp (lib/leadSource.js, коды lib/leadCode.js).
//   GET  /clicks/:sku — нажатия ссылок товара по каналам (все роли админки)
//   остальное — только владелец: состояние, свежие сделки без записи (/scan), проверка сделки, запись одной сделки, включение автоматики
const express = require('express');
const { protect, admin, viewer } = require('../middleware/auth');
const LeadClick = require('../models/LeadClick');
const LeadDeal = require('../models/LeadDeal');
const LeadSourceState = require('../models/LeadSourceState');
const { inspect, applyOne, scan } = require('../lib/leadSource');

const router = express.Router();
router.use(protect);

router.get('/clicks/:sku', viewer, async (req, res) => {
  const sku = String(req.params.sku || '').trim();
  const rows = await LeadClick.find({ sku }).lean();
  res.json(rows.map(r => ({ code: `#${r._id}`, channel: r.channel, clicks: r.clicks, lastClickAt: r.lastClickAt, daily: r.daily })));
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
