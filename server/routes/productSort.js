/** /api/admin/product-sort — «Сортировка»: владелец и дизайнер. Правила — lib/productSort.js */
const router = require('express').Router();
const { protect, productSort } = require('../middleware/auth');
const sort = require('../lib/productSort');
const drafts = require('../lib/productDrafts');
const { openDrafts } = require('../lib/drafts');

router.use(protect, productSort);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};
router.get('/', run(() => sort.list()));
router.post('/move', run(req => sort.move(req.body?.ids, req.body?.to, req.user)));
router.post('/undo', run(req => sort.undo(req.body?.id, req.user)));

// Новые товары из 1С: черновик → фото, характеристики, сет, категория → публикация
router.use('/drafts', openDrafts);
router.get('/drafts', run(() => drafts.list()));
router.post('/drafts', run(req => drafts.create(req.body?.base, req.body?.items, req.user, { to: req.body?.to, backupId: req.body?.backupId })));
router.patch('/drafts/:id', run(req => drafts.save(req.params.id, req.body)));
router.post('/drafts/:id/publish', run(req => drafts.publish(req.params.id, req.user, (product, changedBy) =>
  require('./admin').autoPublishNews({ type: 'new_product', product, changedBy }))));
router.delete('/drafts/:id', run(req => drafts.remove(req.params.id)));

module.exports = router;
