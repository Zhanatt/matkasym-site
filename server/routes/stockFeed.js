/**
 * Автообмен остатками с 1С. Правила — lib/stockFeed.js, скрипт для сервера 1С — server/1c/ostatki.js.
 *   hook  — POST /api/stock-feed/:base[?dryRun=1], сюда шлёт скрипт (заголовок x-feed-key)
 *   admin — /api/admin/stock-feed: журнал и разбор — владелец и дизайнер; ключи, режимы и цены — только владелец
 */
const express = require('express');
const { protect, admin, stockFeed } = require('../middleware/auth');
const feed = require('../lib/stockFeed');
const prices = require('../lib/feedPrices');
const review = require('../lib/stockReview');
const { openDrafts } = require('../lib/drafts');

const hook = express.Router();

// Тип не JSON намеренно: общий express.json() режет тело больше 100 КБ раньше этого маршрута.
// Ответ — готовый текст, скрипт печатает его в окно и журнал. Ключ проверяем до чтения тела.
const text = (res, code, status, body) => res.status(code).set('X-Feed-Status', status).type('text/plain; charset=utf-8').send(body);

const photos = require('../lib/stockPhotos');

// Ключ — до чтения тела, как у остатков
const byKey = async (req, res, next) => {
  try {
    req.feed = await feed.checkKey(req.params.base, req.get('x-feed-key'));
    if (!req.feed) return text(res, 401, 'denied', 'Сайт не принял ключ. Создайте новый в админке и впишите его в настройки скрипта.');
    next();
  } catch (e) { console.error('[stockFeed] key:', e.message); text(res, 500, 'error', 'Сайт не смог проверить ключ.'); }
};
const parsed = buf => { try { return JSON.parse(buf.toString('utf8')); } catch { return null; } };

// Фото из 1С (lib/stockPhotos.js). Первая строка ответа — для скрипта, вторая — человеку
const photoStep = (path, fn) => hook.post(`/:base/photos${path}`, byKey, express.raw({ type: 'application/octet-stream', limit: '15mb' }), async (req, res) => {
  try { const [head, line] = await fn(req.params.base, parsed(req.body)); text(res, 200, 'photos', `${head}\n${line}`); }
  catch (e) { console.error(`[stockPhotos] ${path || '/send'}:`, e.message); text(res, 400, 'error', `\nФото не приняты: ${e.message}`); }
});
photoStep('/when', async (base, body) => { const r = await photos.when(base, body); return [r.go ? 'go' : 'skip', r.text]; });
photoStep('/plan', async (base, body) => {
  const r = await photos.plan(base, body);
  if (r.old) return ['', 'Фото теперь берёт новый скрипт, замените ostatki.cmd'];
  return [r.need.join(','), `Фото в 1С: ${r.total}, прислать: ${r.need.length}` + (r.gone ? `, убрал пропавших из 1С: ${r.gone}` : '')
    + (r.kept ? `. Из 1С разом пропало ${r.kept} фото, на сайте они пока оставлены` : '')];
});
photoStep('', async (base, body) => {
  const r = await photos.accept(base, body);
  return [r.saved, `Сохранено фото: ${r.saved}` + (r.failed.length ? `, не вышло: ${r.failed.length} (${r.failed.slice(0, 3).join('; ')})` : '')];
});
photoStep('/done', async (base, body) => { const r = await photos.done(base, body); return [r.ok ? 'ok' : 'more', r.ok ? 'Следующее обновление фото завтра утром' : 'Остальное придёт следующими запусками']; });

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
router.use(protect, stockFeed, openDrafts);
const isOwner = req => req.user.role === 'owner';
const run = fn => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};

router.get('/', run(req => feed.overview({ full: isOwner(req) })));
router.get('/waiting', run(async req => ({ count: await feed.waitingCount({ full: isOwner(req) }) })));

// Разбор после записи остатков. Сами решения по товарам — в routes/admin.js (nomenclature-name,
// link-stock-item, confirm-stock-items), они же убирают строку отсюда
router.get('/review', run(() => review.overview()));
router.post('/review/:base/hide',    run(async req => { await review.hide(req.params.base, req.body); return { ok: true }; }));
router.post('/review/:base/unhide',  run(async req => { await review.unhide(req.params.base, req.body); return { ok: true }; }));
router.post('/review/:base/not-same', run(async req => { await review.suspectDone(req.params.base, req.body?.id); return { ok: true }; }));

router.post('/:base/mode', admin, run(async req => { await feed.setMode(req.params.base, req.body?.mode, req.user); return { ok: true }; }));
router.post('/:base/key',  admin, run(async req => ({ key: await feed.newKey(req.params.base) })));
// Цены: в списке оптовые и дилерские, пишет их только владелец
router.post('/:base/price-mode', admin, run(async req => { await prices.setPriceMode(req.params.base, req.body?.mode); return { ok: true }; }));
router.get('/runs/:id/prices', admin, run(req => prices.priceList(req.params.id)));
router.post('/runs/:id/prices', admin, run(req => {
  if (!Array.isArray(req.body?.accept)) throw new Error('Нет списка цен');
  return prices.applyPrices(req.params.id, req.body.accept.map(String), req.user);
}));
router.post('/runs/:id/prices/undo', admin, run(req => prices.undoPrices(req.params.id, req.user)));
// Лист посылки — дальше он идёт обычной загрузкой Excel с предпросмотром и решениями
router.get('/runs/:id/file', async (req, res) => {
  try {
    const r = await feed.pendingRun(req.params.id);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(r.file);
  } catch (e) { res.status(409).json({ error: e.message }); }
});

module.exports = { hook, admin: router };
