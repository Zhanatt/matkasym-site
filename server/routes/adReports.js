/**
 * /api/admin/ad-reports — отчёты по рекламе. Смотрят владелец и дизайнер, загружает только владелец.
 * Цифры либо обновляются сами (lib/adSync), либо берутся из последнего загруженного файла.
 */
const express = require('express');
const { protect, admin, adReports } = require('../middleware/auth');
const AdReport = require('../models/AdReport');
const reports = require('../lib/adReports');
const sync = require('../lib/adSync');
const { readRules, BadRules, LETTER } = require('../lib/adSync/rules');

const KEEP = 10;   // столько прошлых загрузок храним на случай ошибки
const router = express.Router();
router.use(protect, adReports, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

const latest = brand => AdReport.findOne({ brand }).sort({ createdAt: -1 }).lean();
const pack = r => ({ asOf: r.asOf, view: reports.build(r.data) });

router.get('/', async (req, res) => {
  try {
    const auto = (await sync.status()).on ? await sync.views() : new Map();
    res.json(await Promise.all(Object.entries(reports.BRANDS).map(async ([brand, label]) => {
      const own = auto.get(brand); if (own) return { brand, label, asOf: own.at, view: reports.forPage(own.view), auto: true };
      const r = await latest(brand);
      return { brand, label, ...(r ? { asOf: r.asOf, view: reports.forPage(pack(r).view) } : { view: null }) };
    })));
  } catch (e) { console.error('[adReports]', e); res.status(500).json({ error: 'Не удалось загрузить отчёты' }); }
});

// Свежесть цифр. Страница спрашивает раз в минуту и целиком загружает отчёт, только когда он изменился.
// Открыли страницу, а сайт до этого спал — обновление догоняет сразу.
router.get('/live', async (req, res) => {
  try { sync.tick(); res.json(await sync.status(req.user.role === 'owner')); }
  catch (e) { console.error('[adReports]', e); res.status(500).json({ error: 'Не удалось узнать, свежие ли цифры' }); }
});

/** До включения: что насчитало обновление и что стоит на странице сейчас. */
router.get('/check', admin, async (req, res) => {
  try {
    const auto = await sync.views(), of = v => v?.months.map(({ path, ...m }) => ({ ...m, path: path.map(p => [p.key, p.n, p.gone]) })) || null;
    res.json(await Promise.all(Object.keys(reports.BRANDS).map(async brand => { const r = await latest(brand), v = auto.get(brand)?.view; return { brand, auto: of(v), autoAds: v?.ads.map(a => [a.ad, a.people, a.spent, a.deals, a.sold]), page: r && of(pack(r).view), pageAds: r && pack(r).view.ads.map(a => [a.ad, a.people, a.spent, a.deals, a.sold]) }; })));
  } catch (e) { console.error('[adReports]', e); res.status(500).json({ error: 'Не удалось сравнить' }); }
});

/** Новая реклама, про которую не понять, чья она: решает владелец. */
router.post('/pick', admin, async (req, res) => {
  const { id, to } = req.body || {};
  if (!/^\d{1,30}$/.test(String(id)) || (to !== 'X' && !Object.hasOwn(LETTER, String(to)))) return res.status(400).json({ error: 'Непонятно, что выбрано' });
  try { await sync.pick(String(id), to); res.json(await sync.status(true)); }
  catch (e) { console.error('[adReports]', e); res.status(500).json({ error: 'Не удалось сохранить' }); }
});

// Тип не JSON намеренно: общий express.json() режет тело больше 100 КБ раньше этого маршрута
router.post('/', admin, express.raw({ type: 'application/octet-stream', limit: '3mb' }), async (req, res) => {
  try {
    let raw; try { raw = JSON.parse(req.body); } catch { raw = null; }   // не JSON — скажет reports.read
    if (raw?.kind === 'ad-rules') {
      const rules = readRules(raw), answer = { rules: true, since: rules.since, live: rules.live, ads: Object.keys(rules.ads).length, posts: Object.keys(rules.posts).length, texts: rules.texts.length };
      if (req.query.dryRun !== '1') await sync.setRules(rules);
      return res.json(answer);
    }
    const file = reports.read(req.body);
    const was = await latest(file.brand);
    if (was && +file.asOf < +new Date(was.asOf)) throw new reports.BadFile('На сайте уже более свежие цифры');
    file.data.ads = reports.keepAds(file.data.ads, was?.data.ads);
    const brief = r => r && { asOf: r.asOf, ...reports.build(r.data).total };
    const answer = { brand: file.brand, label: reports.BRANDS[file.brand], now: brief(file), was: brief(was), warnings: reports.warnings(file.data) };
    if (req.query.dryRun === '1') return res.json(answer);
    await AdReport.create({ ...file, by: req.user.name || '' });
    const old = await AdReport.find({ brand: file.brand }).sort({ createdAt: -1 }).skip(KEEP).select('_id').lean();
    if (old.length) await AdReport.deleteMany({ _id: { $in: old.map(o => o._id) } });
    res.json(answer);
  } catch (e) {
    if (e instanceof reports.BadFile || e instanceof BadRules) return res.status(400).json({ error: e.message });
    console.error('[adReports]', e); res.status(500).json({ error: 'Не удалось сохранить отчёт' });
  }
});

module.exports = router;
