/** /api/admin/video — чеклист видео. Открыт всем ролям админки: снимают и бывшие фронтмены (viewer, navigator). Правила — lib/videoChecklist.js */
const router = require('express').Router();
const { protect, warehouse } = require('../middleware/auth');
const video = require('../lib/videoChecklist');

router.use(protect, warehouse);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};
router.get('/',            run(req => video.list(req.user)));
router.get('/marks',       run(req => video.marks(req.user)));
router.get('/:id/history', run(req => video.history(req.params.id)));
router.post('/mark',       run(req => video.mark(req.body, req.user)));

module.exports = router;
