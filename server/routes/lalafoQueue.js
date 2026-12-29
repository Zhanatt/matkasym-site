// Очередь публикаций на Лалафо.
//  · admin — страница «Лалафо» в админке: очередь, окно, интервал, лимиты, ключ расширения.
//  · ext   — расширение Chrome (lalafo-extension/) по ключу: берёт следующее объявление,
//            сообщает результат. Само расширение заполняет форму на lalafo.kg.
//
// Одинаковые объявления Лалафо считает дублями и отключает без восстановления
// (правила площадки, п. 5). Поэтому товар, который уже стоит в очереди или был
// размещён за последние 30 дней, второй раз не ставим.
const express = require('express');
const crypto  = require('crypto');

const { protect, canExportLalafo } = require('../middleware/auth');
const Product  = require('../models/Product');
const Queue    = require('../models/LalafoQueue');
const Settings = require('../models/LalafoQueueSettings');
const Brand    = require('../models/Brand');
const { buildItem, isPublicSpec } = require('../lib/publishers/lalafo');
const { lalafoAdText } = require('../lib/lalafoAdTemplate');
const S = require('../lib/lalafoSchedule');

const DESCRIPTION_MAX = 6000;     // лимит поля «Описание» на Лалафо
const REPEAT_DAYS     = 30;
const STUCK_MIN       = 30;       // «отправляется» дольше — считаем, что браузер закрыли

const hash = t => crypto.createHash('sha256').update(String(t)).digest('hex');

// Текст объявления: название, характеристики, описание. Без телефонов и ссылок —
// их Лалафо запрещает в тексте, контакты берутся из профиля.
function adText(item) {
  const parts = [item.title, item.specs, item.description !== item.title ? item.description : '']
    .map(t => String(t || '').trim()).filter(Boolean);
  return [...new Set(parts)].join('\n\n').slice(0, DESCRIPTION_MAX);
}

function publicSettings(s) {
  const o = s.toObject ? s.toObject() : s;
  delete o.tokenHash;
  return {
    ...o,
    hasToken: !!s.tokenHash,
    recommended: S.recommendedInterval(o),
    effective: S.effectiveInterval(o),
    fits: S.fitsPerDay(o),
  };
}

async function todayStats(now = new Date()) {
  const { dayStart } = S.bishkekClock(now);
  const sentToday = await Queue.countDocuments({ sentAt: { $gte: dayStart }, status: { $in: ['sending', 'published'] } });
  const last = await Queue.findOne({ sentAt: { $ne: null }, status: { $in: ['sending', 'published'] } }).sort({ sentAt: -1 }).lean();
  return { sentToday, lastSentAt: last?.sentAt || null };
}

// Зависшие «отправляется» возвращаем в ошибки: человек увидит и поставит заново.
const releaseStuck = () => Queue.updateMany(
  { status: 'sending', sentAt: { $lt: new Date(Date.now() - STUCK_MIN * 60e3) } },
  { $set: { status: 'failed', error: 'Расширение не сообщило результат — проверьте на Лалафо, ушло ли объявление' } },
);

// ─────────────────────────────── админка ───────────────────────────────
const admin = express.Router();
admin.use(protect, canExportLalafo);

admin.get('/', async (req, res) => {
  try {
    await releaseStuck();
    const s = await Settings.get();
    const items = await Queue.find({
      $or: [{ status: { $in: ['queued', 'sending', 'failed'] } },
            { publishedAt: { $gte: new Date(Date.now() - 14 * 864e5) } }],
    }).sort({ status: 1, order: 1, createdAt: 1 }).lean();
    const stats = await todayStats();
    res.json({ settings: publicSettings(s), items, stats, gate: S.canSendNow(s, stats) });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Поиск товаров для постановки: только то, что есть в наличии и с фото
admin.get('/products', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json([]);
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const brand = String(req.query.brand || '').trim(), set = String(req.query.set || '').trim();
    const list = await Product.find({ $and: [{ $or: [{ sku: re }, { fullName: re }, { name: re }] }, brandFilter(brand, set)] })
      .select('sku fullName name images category set stock inStock isOnOrder productStatus price')
      .limit(30).lean();
    res.json(list.map(p => ({
      _id: p._id, sku: p.sku, title: p.fullName || p.name, image: (p.images || [])[0] || '',
      category: p.category, set: p.set, price: p.price,
      photos: (p.images || []).length,
      available: !!(p.inStock || p.stock > 0 || p.isOnOrder),
    })));
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Товары направления (и сета): свои карточки и чужие, показанные в нём через alsoIn.
// Остаток берём тот, что виден в этом сете: у сета может быть своя база 1С.
function brandFilter(brand, set) {
  if (!brand) return {};
  const own = set ? { brand, set } : { brand };
  const also = set ? { brand, set } : { brand };
  return { $or: [own, { alsoIn: { $elemMatch: also } }] };
}
function stockIn(p, brand, set) {
  const own = p.brand === brand && (!set || p.set === set);
  const link = own ? null : (p.alsoIn || []).find(a => a.brand === brand && (!set || a.set === set));
  const base = own ? p.stockBase : link?.base;
  return base && p.stockByBase ? (p.stockByBase[base] || 0) : (p.stock || 0);
}

// Направления и их сеты — для выбора на странице
admin.get('/brands', async (req, res) => {
  try {
    const list = await Brand.find().sort({ order: 1 }).select('key label sets.key sets.label sets.order').lean();
    res.json(list.map(b => ({ key: b.key, label: b.label,
      sets: (b.sets || []).sort((x, y) => (x.order || 0) - (y.order || 0)).map(x => ({ key: x.key, label: x.label })) })));
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// «Рекомендуем выложить»: товары выбранного направления/сета с фото и остатком,
// больше остаток — выше. Не предлагаем: нулевой остаток, сырьё и заготовки,
// снятые с продажи и черновики, уже в очереди или размещённые за 30 дней,
// и те, чья категория Лалафо уже заполнена.
const NOT_GOODS_NAME = /^\s*(пф\s|гибка|лазер|сварка|упаковка\s|покраска|листог|трубог|этикет|сырь|заготовк)/i;
admin.get('/recommend', async (req, res) => {
  try {
    const s = await Settings.get();
    const brand = String(req.query.brand ?? s.brand ?? '').trim();
    const set = String(req.query.set || '').trim();
    const since = new Date(Date.now() - REPEAT_DAYS * 864e5);
    const busy = await Queue.distinct('product', {
      $or: [{ status: { $in: ['queued', 'sending'] } }, { status: 'published', publishedAt: { $gte: since } }],
    });
    const list = await Product.find({
      _id: { $nin: busy },
      'images.0': { $exists: true },
      productStatus: { $nin: ['discontinued', 'planned', 'in_development', 'on_pause', 'kit_part'] },
      isDraft: { $ne: true }, mergedInto: null, offSite: null,
      fullName: { $not: NOT_GOODS_NAME },
      ...brandFilter(brand, set),
    }).select('sku fullName name images category stock stockByBase stockBase brand set alsoIn').lean();

    const free = {};
    for (const l of s.limits || []) free[l.group] = Math.max(0, (l.limit || 0) - (l.active || 0));
    const ranked = list.map(p => ({ p, stock: stockIn(p, brand, set) }))
      .filter(x => x.stock > 0).sort((a, b) => b.stock - a.stock);
    const out = [];
    let full = 0;
    for (const { p, stock } of ranked) {
      const m = (s.categoryMap || []).find(x => x.siteCategory === p.category);
      const group = m ? (S.limitGroupFor(m.category, s.limits) || m.limitGroup || '') : '';
      if (group && free[group] === 0) { full++; continue; }
      out.push({
        _id: p._id, sku: p.sku, title: p.fullName || p.name, image: p.images[0],
        photos: p.images.length, stock, siteCategory: p.category,
        category: m?.category || '', limitGroup: group, free: group ? free[group] : null,
      });
      if (out.length >= +(req.query.limit || 20)) break;
    }
    res.json({ brand, set, items: out, skippedFull: full, total: ranked.length });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Поставить товары в очередь: { productIds, category? }
admin.post('/items', async (req, res) => {
  try {
    const s = await Settings.get();
    const ids = [...new Set(req.body.productIds || [])];
    const since = new Date(Date.now() - REPEAT_DAYS * 864e5);
    const last = await Queue.findOne().sort({ order: -1 }).lean();
    let order = (last?.order || 0) + 1;
    const added = [], skipped = [];

    for (const id of ids) {
      const p = await Product.findById(id).lean();
      if (!p) { skipped.push(`${id} — товар не найден`); continue; }
      const name = p.fullName || p.name;
      if (!(p.images || []).length) { skipped.push(`${name} — нет фото`); continue; }
      const dup = await Queue.findOne({
        product: p._id,
        $or: [{ status: { $in: ['queued', 'sending'] } }, { status: 'published', publishedAt: { $gte: since } }],
      }).lean();
      if (dup) {
        skipped.push(`${name} — ${dup.status === 'published' ? 'уже размещён за последние 30 дней (Лалафо отключит дубль)' : 'уже в очереди'}`);
        continue;
      }
      const built = buildItem(p);
      const mapped = (s.categoryMap || []).find(m => m.siteCategory === p.category);
      const category = String(req.body.category || mapped?.category || '').trim();
      added.push(await Queue.create({
        product: p._id, sku: built.sku, title: built.title,
        description: lalafoAdText(p, { isPublicSpec, footer: p.isSupplied ? '' : s.adFooter }), photos: built.photos, // привозной товар — без «собственного производства»
        price: s.showPrice && /^\d+$/.test(built.price) ? +built.price : null,
        category,
        limitGroup: S.limitGroupFor(category, s.limits) || mapped?.limitGroup || '',
        order: order++,
      }));
    }
    res.json({ added: added.length, skipped });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Правка объявления в очереди: категория, текст, цена, город, вернуть в очередь
admin.patch('/items/:id', async (req, res) => {
  try {
    const s = await Settings.get();
    const item = await Queue.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Нет такого объявления' });
    if (item.status === 'sending') return res.status(409).json({ message: 'Объявление сейчас публикуется' });
    const b = req.body;
    if (b.description != null) item.description = String(b.description).slice(0, DESCRIPTION_MAX);
    if (b.price !== undefined) item.price = b.price === '' || b.price == null ? null : Math.round(+b.price) || null;
    if (b.city !== undefined) item.city = String(b.city || '').trim();
    if (b.category != null) {
      item.category = String(b.category).trim();
      item.limitGroup = S.limitGroupFor(item.category, s.limits) || item.limitGroup;
      // Запоминаем: следующие товары этой категории сайта встанут сразу с ней
      const p = item.product && await Product.findById(item.product).select('category').lean();
      if (p?.category && item.category) {
        const m = s.categoryMap.find(x => x.siteCategory === p.category);
        if (m) { m.category = item.category; m.limitGroup = item.limitGroup; }
        else s.categoryMap.push({ siteCategory: p.category, category: item.category, limitGroup: item.limitGroup });
        await s.save();
      }
    }
    if (b.limitGroup != null) item.limitGroup = String(b.limitGroup);
    if (b.retry && item.status === 'failed') { item.status = 'queued'; item.error = ''; }
    await item.save();
    res.json(item);
  } catch (e) { res.status(500).json({ message: e.message }); }
});

admin.delete('/items/:id', async (req, res) => {
  try {
    const item = await Queue.findById(req.params.id);
    if (item?.status === 'sending') return res.status(409).json({ message: 'Объявление сейчас публикуется' });
    await Queue.deleteOne({ _id: req.params.id });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Порядок очереди: { ids } сверху вниз
admin.post('/reorder', async (req, res) => {
  try {
    const ids = req.body.ids || [];
    await Promise.all(ids.map((id, i) => Queue.updateOne({ _id: id }, { $set: { order: i + 1 } })));
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

admin.put('/settings', async (req, res) => {
  try {
    const s = await Settings.get();
    const b = req.body;
    for (const k of ['windowStart', 'windowEnd']) {
      if (b[k] != null) {
        if (S.toMin(b[k]) == null) return res.status(400).json({ message: 'Время пишите как 09:00' });
        s[k] = b[k];
      }
    }
    if (b.perDay != null) s.perDay = Math.max(1, Math.min(100, Math.round(+b.perDay) || 1));
    if (b.intervalMin !== undefined) s.intervalMin = b.intervalMin ? Math.max(1, Math.round(+b.intervalMin)) : null;
    if (b.mode) s.mode = b.mode === 'auto' ? 'auto' : 'confirm';
    if (b.city != null) s.city = String(b.city).trim() || 'Бишкек';
    if (b.enabled != null) s.enabled = !!b.enabled;
    if (b.brand != null) s.brand = String(b.brand).trim();
    if (b.showPrice != null) s.showPrice = !!b.showPrice;
    if (b.adFooter != null) s.adFooter = String(b.adFooter).replace(/https?:\/\/\S+/g, '').trim().slice(0, 500);
    if (Array.isArray(b.limits)) {
      s.limits = b.limits
        .filter(l => String(l.group || '').trim())
        .map(l => ({ group: String(l.group).trim(), limit: Math.max(0, +l.limit || 0), active: Math.max(0, +l.active || 0) }));
    }
    if (!S.windowLength(s)) return res.status(400).json({ message: 'Конец окна должен быть позже начала' });
    await s.save();
    res.json(publicSettings(s));
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Новый ключ для расширения. Показываем один раз, храним хэш; старый перестаёт работать.
admin.post('/token', async (req, res) => {
  try {
    const s = await Settings.get();
    const token = crypto.randomBytes(24).toString('base64url');
    s.tokenHash = hash(token);
    s.tokenAt = new Date();
    await s.save();
    res.json({ token });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// ─────────────────────────────── расширение ───────────────────────────────
const ext = express.Router();

ext.use(async (req, res, next) => {
  try {
    const token = req.get('x-lalafo-token');
    const s = await Settings.get();
    if (!token || !s.tokenHash || hash(token) !== s.tokenHash) {
      return res.status(401).json({ message: 'Неверный ключ. Возьмите новый в админке: Лалафо → Ключ расширения' });
    }
    s.lastSeenAt = new Date();
    await Settings.updateOne({ _id: s._id }, { $set: { lastSeenAt: s.lastSeenAt } });
    req.lalafo = s;
    next();
  } catch (e) { res.status(500).json({ message: e.message }); }
});

ext.get('/ping', (req, res) => res.json({ ok: true, enabled: req.lalafo.enabled, mode: req.lalafo.mode }));

// Следующее объявление, если подошло время. Иначе { wait, reason, nextAt }.
ext.post('/next', async (req, res) => {
  try {
    const s = req.lalafo;
    await releaseStuck();
    if (await Queue.exists({ status: 'sending' })) {
      return res.json({ wait: true, reason: 'Предыдущее ещё публикуется' });
    }
    const stats = await todayStats();
    const gate = S.canSendNow(s, stats);
    if (!gate.ok) return res.json({ wait: true, ...gate });

    // Полные категории пропускаем: объявление сверх лимита уходит в «Ожидают оплату»
    const full = (s.limits || []).filter(l => l.limit > 0 && l.active >= l.limit).map(l => l.group);
    const filter = { status: 'queued', category: { $ne: '' } };
    if (full.length) filter.limitGroup = { $nin: full };
    const item = await Queue.findOneAndUpdate(
      filter,
      { $set: { status: 'sending', sentAt: new Date(), error: '' }, $inc: { attempts: 1 } },
      { sort: { order: 1, createdAt: 1 }, new: true },
    ).lean();
    if (!item) {
      const waiting = await Queue.countDocuments({ status: 'queued' });
      return res.json({
        wait: true,
        reason: waiting ? 'В очереди только объявления без категории или из заполненных категорий' : 'Очередь пуста',
      });
    }
    res.json({ item: { ...item, city: item.city || s.city }, mode: s.mode });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Результат: { ok, url, error }
ext.post('/result/:id', async (req, res) => {
  try {
    const item = await Queue.findById(req.params.id);
    if (!item) return res.status(404).json({ message: 'Нет такого объявления' });
    if (item.status !== 'sending') return res.json({ ok: true, ignored: true });
    if (req.body.ok) {
      item.status = 'published';
      item.publishedAt = new Date();
      item.lalafoUrl = String(req.body.url || '').slice(0, 500);
      item.error = '';
      if (item.limitGroup) {
        await Settings.updateOne({ key: 'main', 'limits.group': item.limitGroup }, { $inc: { 'limits.$.active': 1 } });
      }
    } else {
      item.status = 'failed';
      // Время отправки сбрасываем: неудача не должна съедать дневную норму и интервал
      item.sentAt = null;
      item.error = String(req.body.error || 'Не удалось опубликовать').slice(0, 500);
    }
    await item.save();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

module.exports = { admin, ext, adText };
