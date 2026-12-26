/** /api/admin/ad-reports — отчёты по рекламе. Смотрят владелец и дизайнер, загружает только владелец. */
const express = require('express');
const { protect, admin, adReports } = require('../middleware/auth');
const AdReport = require('../models/AdReport');
const reports = require('../lib/adReports');

const KEEP = 10;   // столько прошлых загрузок храним на случай ошибки
const router = express.Router();
router.use(protect, adReports, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

const latest = brand => AdReport.findOne({ brand }).sort({ createdAt: -1 }).lean();
const pack = r => ({ asOf: r.asOf, view: reports.build(r.data) });

router.get('/', async (req, res) => {
  try {
    res.json(await Promise.all(Object.entries(reports.BRANDS).map(async ([brand, label]) => {
      const r = await latest(brand);
      return { brand, label, ...(r ? pack(r) : { view: null }) };
    })));
  } catch (e) { console.error('[adReports]', e); res.status(500).json({ error: 'Не удалось загрузить отчёты' }); }
});

// Тип не JSON намеренно: общий express.json() режет тело больше 100 КБ раньше этого маршрута
router.post('/', admin, express.raw({ type: 'application/octet-stream', limit: '3mb' }), async (req, res) => {
  try {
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
    if (e instanceof reports.BadFile) return res.status(400).json({ error: e.message });
    console.error('[adReports]', e); res.status(500).json({ error: 'Не удалось сохранить отчёт' });
  }
});

module.exports = router;
