/** /api/admin/product-sort — «Сортировка»: владелец и дизайнер. Правила — lib/productSort.js */
const router = require('express').Router();
const { protect, productSort } = require('../middleware/auth');
const sort = require('../lib/productSort');

router.use(protect, productSort);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};
router.get('/', run(() => sort.list()));
router.post('/move', run(req => sort.move(req.body?.ids, req.body?.to, req.user)));
router.post('/undo', run(req => sort.undo(req.body?.id, req.user)));

module.exports = router;
