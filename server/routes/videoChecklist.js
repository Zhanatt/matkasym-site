/** /api/admin/video — таблица видео «товар × день». Открыт всем ролям админки, кроме конструктора (VIDEO_ROLES): снимают и бывшие фронтмены (viewer, navigator).
 * Правила — lib/videoChecklist.js */
const router = require('express').Router();
const { protect, video: videoRoles } = require('../middleware/auth');
const video = require('../lib/videoChecklist');

router.use(protect, videoRoles);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};
router.get('/',      run(() => video.list()));
router.get('/days',  run(req => video.days(String(req.query.month || ''), req.user)));
router.post('/tick', run(req => video.tick(req.body, req.user)));

module.exports = router;
