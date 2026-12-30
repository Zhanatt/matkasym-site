/** /api/admin/stock-raw — весь справочник 1С Matkasym с остатками и ценами, сырьё тоже. Владелец и конструктор
 *  (STOCK_RAW_ROLES). Конструктору — без оптовой, дилерской и остальных цен 1С (lib/stockRaw.js → forRole) */
const router = require('express').Router();
const { protect, stockRaw } = require('../middleware/auth');
const raw = require('../lib/stockRaw');

router.use(protect, stockRaw);
router.get('/', async (req, res) => {
  try { res.json(raw.forRole(await raw.search(req.query.q, { limit: req.query.limit }), req.user)); }
  catch (e) { console.error('[stockRaw]', e); res.status(500).json({ error: 'Не удалось прочитать справочник 1С' }); }
});

module.exports = router;
