/** /api/admin/stock-raw — весь справочник 1С Matkasym с остатками и ценами, сырьё тоже. Только владелец. Правила — lib/stockRaw.js */
const router = require('express').Router();
const { protect, admin } = require('../middleware/auth');
const raw = require('../lib/stockRaw');

router.use(protect, admin);
router.get('/', async (req, res) => {
  try { res.json(await raw.search(req.query.q, { limit: req.query.limit })); }
  catch (e) { console.error('[stockRaw]', e); res.status(500).json({ error: 'Не удалось прочитать справочник 1С' }); }
});

module.exports = router;
