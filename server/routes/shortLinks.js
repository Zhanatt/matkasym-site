// Короткие ссылки со счётчиком переходов (био Instagram руководителя).
//   go    — публичный /go/:slug: засчитать переход и перенаправить
//   admin — /api/admin/links: список со счётчиками, добавить, изменить
//
// Удаления нет намеренно: счётчик — это статистика, терять её по ошибочному клику нельзя.

const express   = require('express');
const ShortLink = require('../models/ShortLink');
const { protect, editor } = require('../middleware/auth');

// Ссылки из био ubaimatkasymov — заводятся сами, пока коллекция пустая.
const DEFAULT_LINKS = [
  { slug: 'home',   title: 'Для дома — @matkasym_home.kg',         target: 'https://www.instagram.com/matkasym_home.kg/' },
  { slug: 'shaar',  title: 'Для города — @matkasym_shaar',         target: 'https://www.instagram.com/matkasym_shaar/' },
  { slug: 'kyzmat', title: 'Для производителей — @matkasym_kyzmat', target: 'https://www.instagram.com/matkasym_kyzmat/' },
];

const SLUG_RE = /^[a-z0-9-]{1,40}$/;
// Сборщики превью (Instagram/Facebook подгружают ссылку, чтобы нарисовать карточку) — не люди
const BOT_RE  = /bot|crawl|spider|facebookexternalhit|facebookcatalog|preview|slurp|curl|wget/i;

// Дата по Бишкеку (UTC+6): «сегодня» должно совпадать с днём у сотрудников
const dayKey = (d = new Date()) => new Date(d.getTime() + 6 * 3600 * 1000).toISOString().slice(0, 10);

const normTarget = (raw) => {
  let t = String(raw || '').trim();
  if (!t) return null;
  if (!/^https?:\/\//i.test(t)) t = 'https://' + t;   // «instagram.com/…» без https тоже принимаем
  try {
    const u = new URL(t);
    return ['http:', 'https:'].includes(u.protocol) ? u.toString() : null;
  } catch { return null; }
};

async function ensureDefaults() {
  if (await ShortLink.countDocuments() > 0) return;
  for (const l of DEFAULT_LINKS) {
    await ShortLink.updateOne({ slug: l.slug }, { $setOnInsert: l }, { upsert: true }).catch(() => {});
  }
}

const toJson = (l) => {
  const daily = l.daily instanceof Map ? Object.fromEntries(l.daily) : (l.daily || {});
  const today = dayKey();
  let week = 0;
  for (let i = 0; i < 7; i++) week += daily[dayKey(new Date(Date.now() - i * 86400000))] || 0;
  return {
    _id: l._id, slug: l.slug, title: l.title, target: l.target,
    clicks: l.clicks || 0, today: daily[today] || 0, week,
    lastClickAt: l.lastClickAt, createdAt: l.createdAt,
  };
};

// ── Публичный переход ─────────────────────────────────────────
const go = express.Router();

go.get('/:slug', async (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  try {
    if (!SLUG_RE.test(slug)) return res.redirect(302, '/');
    await ensureDefaults();
    const human = !BOT_RE.test(req.get('user-agent') || '');
    const link = human
      ? await ShortLink.findOneAndUpdate(
          { slug },
          { $inc: { clicks: 1, [`daily.${dayKey()}`]: 1 }, $set: { lastClickAt: new Date() } },
          { new: true },
        ).lean()
      : await ShortLink.findOne({ slug }).lean();
    if (!link) return res.redirect(302, '/');
    res.setHeader('Cache-Control', 'no-store');   // иначе браузер запомнит редирект и второй переход не засчитается
    return res.redirect(302, link.target);
  } catch (e) {
    console.error('[go]', e.message);
    return res.redirect(302, '/');
  }
});

// ── Админка ──────────────────────────────────────────────────
const admin = express.Router();
admin.use(protect, editor);

admin.get('/', async (req, res) => {
  try {
    await ensureDefaults();
    const links = await ShortLink.find().sort({ createdAt: 1 }).lean();
    res.json({ links: links.map(toJson) });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

admin.post('/', async (req, res) => {
  try {
    const slug   = String(req.body.slug || '').trim().toLowerCase();
    const target = normTarget(req.body.target);
    if (!SLUG_RE.test(slug)) return res.status(400).json({ message: 'Короткое имя — латиница, цифры и дефис, без пробелов' });
    if (!target) return res.status(400).json({ message: 'Укажите адрес, куда вести (https://…)' });
    if (await ShortLink.exists({ slug })) return res.status(400).json({ message: `Ссылка /go/${slug} уже есть` });
    const link = await ShortLink.create({ slug, target, title: String(req.body.title || '').trim() });
    res.json({ link: toJson(link.toObject()) });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

// Короткое имя после создания не меняем: оно уже стоит в био, и старая ссылка сломалась бы
admin.patch('/:id', async (req, res) => {
  try {
    const set = {};
    if (req.body.title !== undefined) set.title = String(req.body.title || '').trim();
    if (req.body.target !== undefined) {
      const target = normTarget(req.body.target);
      if (!target) return res.status(400).json({ message: 'Укажите адрес, куда вести (https://…)' });
      set.target = target;
    }
    const link = await ShortLink.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
    if (!link) return res.status(404).json({ message: 'Ссылка не найдена' });
    res.json({ link: toJson(link) });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

module.exports = { go, admin };
