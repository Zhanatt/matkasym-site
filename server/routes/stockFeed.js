/**
 * Автообмен остатками с 1С. Правила — lib/stockFeed.js, скрипт для сервера 1С — server/1c/ostatki.js.
 *   hook  — POST /api/stock-feed/:base[?dryRun=1], сюда шлёт скрипт (заголовок x-feed-key)
 *   admin — /api/admin/stock-feed, настройка и журнал; только владелец
 */
const express = require('express');
const { protect, admin } = require('../middleware/auth');
const feed = require('../lib/stockFeed');
const prices = require('../lib/feedPrices');

const hook = express.Router();

// Тип не JSON намеренно: общий express.json() режет тело больше 100 КБ раньше этого маршрута.
// Ответ — готовый текст, скрипт печатает его в окно и журнал. Ключ проверяем до чтения тела.
const text = (res, code, status, body) => res.status(code).set('X-Feed-Status', status).type('text/plain; charset=utf-8').send(body);

hook.post('/:base', async (req, res, next) => {
  try {
    req.feed = await feed.checkKey(req.params.base, req.get('x-feed-key'));
    if (!req.feed) return text(res, 401, 'denied', 'Сайт не принял ключ. Создайте новый в админке и впишите его в настройки скрипта.');
    next();
  } catch (e) { console.error('[stockFeed] key:', e.message); text(res, 500, 'error', 'Сайт не смог проверить ключ. Остатки не изменены.'); }
}, express.raw({ type: 'application/octet-stream', limit: '15mb' }), async (req, res) => {
  try {
    const r = await feed.receive(req.feed, req.body, { dryRun: req.query.dryRun === '1' });
    text(res, 200, r.status, r.text);
  } catch (e) {
    console.error('[stockFeed]', e);
    text(res, 500, 'error', 'На сайте ошибка. Проверьте журнал обмена в админке.');
  }
});

const router = express.Router();
router.use(protect, admin);
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};

router.get('/', run(() => feed.overview()));
router.post('/:base/mode', run(async req => { await feed.setMode(req.params.base, req.body?.mode, req.user); return { ok: true }; }));
router.post('/:base/key',  run(async req => ({ key: await feed.newKey(req.params.base) })));
// Цены: в списке оптовые и дилерские, поэтому, как и весь раздел, только владелец
router.post('/:base/price-mode', run(async req => { await prices.setPriceMode(req.params.base, req.body?.mode); return { ok: true }; }));
router.get('/runs/:id/prices', run(req => prices.priceList(req.params.id)));
router.post('/runs/:id/prices', run(req => {
  if (!Array.isArray(req.body?.accept)) throw new Error('Нет списка цен');
  return prices.applyPrices(req.params.id, req.body.accept.map(String), req.user);
}));
router.post('/runs/:id/prices/undo', run(req => prices.undoPrices(req.params.id, req.user)));
// Лист посылки — дальше он идёт обычной загрузкой Excel с предпросмотром и решениями
router.get('/runs/:id/file', async (req, res) => {
  try {
    const r = await feed.pendingRun(req.params.id);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(r.file);
  } catch (e) { res.status(409).json({ error: e.message }); }
});

module.exports = { hook, admin: router };
