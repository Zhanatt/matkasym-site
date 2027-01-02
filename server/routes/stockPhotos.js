/** /api/admin/stock-photos — фото из 1С на карточке товара. Только смотреть, всем ролям админки (lib/stockPhotos.js) */
const router = require('express').Router();
const { protect, warehouse, stockFeed } = require('../middleware/auth');
const { withDrafts } = require('../lib/drafts');
const photos = require('../lib/stockPhotos');
const Product = require('../models/Product');

router.use(protect, warehouse);      // warehouse — любая роль админки

const answer = fn => async (req, res) => {
  try { await fn(req, res); } catch (e) { console.error('[stockPhotos]', e.message); res.status(500).json({ error: 'Не удалось прочитать фото из 1С' }); }
};
router.get('/', stockFeed, answer(async (req, res) => res.json(await photos.summary())));
router.get('/pairs', stockFeed, answer(async (req, res) => res.json(await photos.pairs())));
router.get('/:id', answer(async (req, res) => {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(404).json({ error: 'Товар не найден' });
  const p = await withDrafts(async () => await Product.findById(req.params.id, '_id fullName name isKit codeByBase nameByBase').lean());
  if (!p) return res.status(404).json({ error: 'Товар не найден' });
  res.json(await photos.forCard(p));
}));

module.exports = router;
