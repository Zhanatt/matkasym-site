/** /api/admin/stock-links — «Связи с 1С»: владелец и дизайнер. Правила — lib/stockLinks.js */
const router = require('express').Router();
const { protect, stockFeed } = require('../middleware/auth');
const links = require('../lib/stockLinks');

router.use(protect, stockFeed);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};
router.get('/',        run(() => links.overview()));
router.get('/count',   run(async () => ({ count: await links.count() })));
router.get('/history', run(() => links.history()));
router.get('/rows',    run(req => links.searchRows(req.query.q, req.query.base)));
router.get('/cards',   run(req => links.searchCards(req.query.q, req.query.base)));
router.get('/plan',    run(req => links.mergePlan(req.query)));
router.post('/link',     run(req => links.link([req.body || {}], req.user)));
router.post('/link-all', run(req => links.link(req.body?.items, req.user, { onlySure: true })));
router.post('/merge', run(req => links.merge(req.body || {}, req.user)));
router.post('/no',    run(req => links.notPair(req.body || {}, req.user)));
router.post('/apart', run(req => links.apart(req.body || {}, req.user)));
router.post('/ack',   run(req => links.ack(req.body || {}, req.user)));
router.post('/hide',  run(req => links.hide(req.body || {}, req.user)));
router.post('/todo',  run(req => links.todo(req.body || {}, req.user)));
router.post('/undo',  run(req => links.undo(req.body?.id, req.user)));

module.exports = router;
