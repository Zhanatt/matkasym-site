/** /api/admin/old-prices — старые цены, которых нет в 1С. Только владелец, дизайнеру тоже закрыто. Правила — lib/oldPrices.js */
const router = require('express').Router();
const { protect, admin } = require('../middleware/auth');
const old = require('../lib/oldPrices');

router.use(protect, admin);
const run = fn => async (req, res) => {
  try { await fn(req, res); } catch (e) { console.error('[oldPrices]', e); res.status(500).json({ error: 'Не удалось прочитать старые цены' }); }
};
router.get('/',      run(async (_req, res) => res.json(await old.list())));
router.get('/count', run(async (_req, res) => res.json({ count: (await old.list()).length })));
router.get('/brief', run(async (_req, res) => res.json(await old.brief())));
router.get('/file',  run(async (req, res) => res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(await old.file(req.query))));

module.exports = router;
