const router       = require('express').Router();
const path         = require('path');
const fs           = require('fs');
const Product      = require('../models/Product');
const Brand        = require('../models/Brand');
const User         = require('../models/User');
const ChangeLog    = require('../models/ChangeLog');
const StockLog     = require('../models/StockLog');
const PriceLog     = require('../models/PriceLog');
const ProductLog   = require('../models/ProductLog');
const CategorySpec = require('../models/CategorySpec');
const Frontman     = require('../models/Frontman');
const Supplier     = require('../models/Supplier');
const PhotoLog     = require('../models/PhotoLog');
const ReceiveAlert = require('../models/ReceiveAlert');
const Feedback     = require('../models/Feedback');
const TechRequest  = require('../models/TechRequest');
const { COMPANY_REQUIRED } = require('../models/TechRequest');
const VideoSchedule = require('../models/VideoSchedule');
const LoginLog     = require('../models/LoginLog');
const ProductRequest = require('../models/ProductRequest');
const ProductLaunch  = require('../models/ProductLaunch');
const SalesRecord  = require('../models/SalesRecord');
const SalesDoc     = require('../models/SalesDoc');
const SalesUpload  = require('../models/SalesUpload');
const { applyPartStatuses, recalcKit } = require('../lib/kits');
// Что показываем про деталь комплекта: свод по трём прайсам собирают и карточка,
// и редактор состава, поэтому дилерская цена нужна здесь наравне с оптовой.
const KIT_PART_FIELDS = 'name fullName price priceWholesale priceDealer stock images';
const cloudinary   = require('../lib/cloudinary');
const { publicIdFromUrl } = cloudinary;
const media        = require('../lib/media');
const { uploadRawBuffer } = media;
const { sendBufferStockAlerts, sendTelegramMessage, sendTelegramPhoto } = require('../lib/telegram');
const { ZONES, zoneOf, zoneFilter } = require('../lib/bufferZones');
const {
  PL_STAGES, isContentManager, isDesignerUser, isAdsManager, nextNumber, detectSupplier,
  isCatalogProduct, findCatalogMatch, notifyStage, notifyRework, notifyAssigned,
} = require('../lib/productLaunch');
const {
  BASES, BASE_KEYS, isBaseKey, parseStockRows, parsePriceRows, findCodeColumn, codeText, uniqueCodes, stripUnit, looksLikeGroup,
  STOCK_SUM_BASES, basesOfCountry, PRICE_TYPES, isPriceType, currencyOf, writesShowcasePrice,
  normSku, normNameLoose, normName, toInt, crossedBuffer, signOf,
} = require('../lib/stockBases');
const { applyStockUpload, restoreBackup, lastBackups } = require('../lib/stockSync');
const StockBackup = require('../models/StockBackup');
const { setMatch, viewForSet, SET_VIEW_FIELDS } = require('../lib/setView');
const { attachUrnVolume } = require('../lib/urnVolume');
const { BRIEF_FIELDS, attachKitPrices } = require('../lib/productBrief');
const { resolveFile } = require('../lib/catalogFiles');

// Товар считается неразобранным, если у него нет сета ИЛИ категория — свалка
// («Прочее», 'other', пусто). И то и другое прячет карточку от людей: без сета
// её нет в каталоге по сетам, а «Прочее» на витрине сета уезжает в самый низ
// общей кучей, где её никто не ищет. Разбирают их на одной странице, поэтому
// и правила живут в одном месте.
const MISC_CATEGORIES = ['other', 'Прочее', 'Другое', ''];
const NO_SET_FILTER = { set: { $in: ['', null] } };
const NO_CAT_FILTER = { category: { $in: [...MISC_CATEGORIES, null] } };
const UNSORTED_FILTER = { $or: [NO_SET_FILTER, NO_CAT_FILTER] };
const { protect, admin, editor, viewer, warehouse, canReceiveStock, canViewBufferStock, ADMIN_ROLES } = require('../middleware/auth');

// Себестоимость — цифра только для владельца: её не показывают в карточке товара,
// не отдают в журнале цен и не дают править никому другому.
const isOwner = u => u?.role === 'owner';

// Код 1С на карточку. Один код базы — одна карточка: два хозяина у кода означают,
// что остаток строки задвоится. Проверяем здесь, а не индексом в базе.
// → '' или текст ошибки; саму карточку сохраняет вызывающий.
async function assignCode(p, base, code) {
  const clean = String(code || '').trim();
  if (clean) {
    const other = await Product.findOne({ [`codeByBase.${base}`]: clean, _id: { $ne: p._id } }, 'fullName name').lean();
    if (other) return `Код ${clean} уже записан у карточки «${other.fullName || other.name}»`;
  }
  p.codeByBase = { makein: '', matkasym: '', tubes: '', qtop: '',
    ...(p.codeByBase ? (p.codeByBase.toObject?.() || p.codeByBase) : {}), [base]: clean };
  return '';
}

// Себестоимость видит только владелец. Интерфейс её и так прячет, но цифра
// уезжала в ответе API — то есть была видна любому редактору через инструменты
// разработчика. Поэтому вырезаем её из тела ответа, а не только из вёрстки.
function stripCost(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return node;
  if (Array.isArray(node)) { node.forEach(x => stripCost(x, depth + 1)); return node; }
  if ('priceCost' in node)    delete node.priceCost;
  if ('costCurrency' in node) delete node.costCurrency;
  if (node.pricesByBase && typeof node.pricesByBase === 'object') {
    Object.values(node.pricesByBase).forEach(v => { if (v && typeof v === 'object') delete v.cost; });
  }
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (v && typeof v === 'object') stripCost(v, depth + 1);
  }
  return node;
}

const FONTS_DIR = path.join(__dirname, '../fonts');

const PRICE_FIELDS = { retail: 'price', wholesale: 'priceWholesale', dealer: 'priceDealer', cost: 'priceCost' };
const PRICE_FIELD_TO_TYPE = Object.fromEntries(Object.entries(PRICE_FIELDS).map(([t, f]) => [f, t]));

const TRACKED_FIELDS = [
  'name','fullName','sku','nomenclature1C','price','priceWholesale','priceDealer','priceCost',
  'inStock','stock','stockStatus','productStatus','description','dimensions',
  'category','set','color','isNew','developmentStage',
  'developmentTZ','improvementTZ','pauseNote',
];

const FIELD_LABELS = {
  name: 'Название', fullName: 'Полное название', sku: 'SKU',
  nomenclature1C: 'Название для 1С',
  price: 'Розничная цена', priceWholesale: 'Оптовая цена',
  priceDealer: 'Дилерская цена', priceCost: 'Себестоимость',
  inStock: 'В наличии', stock: 'Количество', stockStatus: 'Статус склада',
  productStatus: 'Статус продукта', description: 'Описание',
  dimensions: 'Габариты', category: 'Категория', set: 'Сет',
  color: 'Цвет', isNew: 'Новинка', developmentStage: 'Стадия разработки',
  pauseNote: 'Причина паузы',
  specs: 'Характеристики',
};

// ── SYNC STOCK FROM 1C (PowerShell на wins1 отправляет сюда данные) ──────────
// Объявлен ДО router.use(protect, ...): у скрипта нет JWT, он авторизуется по x-api-key.
const SYNC_KEY = process.env.SYNC_API_KEY || 'matkasym-sync-2026';

// GET /api/admin/shop-diag — чей токен лежит в TELEGRAM_BOT_TOKEN.
// Тоже до protect и по x-api-key: нужен ровно в ситуации, когда Telegram-магазин
// никого не пускает («подпись не сходится»), и главный вопрос — тот ли это бот,
// под которым заведено мини-приложение. Сам токен наружу не отдаём.
router.get('/shop-diag', async (req, res) => {
  if ((req.headers['x-api-key'] || req.query.key) !== SYNC_KEY) {
    return res.status(401).json({ error: 'Неверный API ключ' });
  }
  const raw   = process.env.TELEGRAM_BOT_TOKEN || '';
  const token = raw.trim();
  const out = {
    hasToken:      !!token,
    tokenTrimmed:  raw !== token,          // лишние пробелы/перевод строки в переменной
    tokenBotId:    token.split(':')[0] || '',
    usernameEnv:   process.env.TELEGRAM_BOT_USERNAME || '',
    shopApp:       process.env.TELEGRAM_SHOP_APP || 'shop',
    bitrix:        { category: process.env.BITRIX_SHOP_CATEGORY_ID || '49', stage: process.env.BITRIX_SHOP_STAGE_ID || 'C49:NEW' },
  };
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/getMe`);
    const d = await r.json();
    out.getMe = d.ok ? { id: d.result.id, username: d.result.username } : { error: d.description };
  } catch (e) {
    out.getMe = { error: e.message };
  }

  // ?chat=<id> — пробное сообщение. Главная причина «клиенту ничего не пришло» —
  // Telegram не даёт боту писать тому, кто не нажимал у него «Начать», и говорит
  // об этом только в ответе на sendMessage.
  if (req.query.chat) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: String(req.query.chat), text: 'Проверка связи от магазина MATKASYM 🛍' }),
      });
      const d = await r.json();
      out.probe = d.ok ? { ok: true } : { ok: false, error: d.description, code: d.error_code };
    } catch (e) {
      out.probe = { ok: false, error: e.message };
    }
  }
  res.json(out);
});


// Каталог страны: KZ — только товары, заведённые в казахстанской базе (Q-top).
// Для KG фильтра нет: там кроме 1С есть привозные товары и IKEA, их отсекать нельзя.
function countryFilter(country) {
  if (!country || country === 'KG') return {};
  const keys = basesOfCountry(country);
  if (!keys.length) return {};
  return keys.length === 1
    ? { [`inBase.${keys[0]}`]: true }
    : { $and: [{ $or: keys.map(k => ({ [`inBase.${k}`]: true })) }] };
}

// POST /api/admin/sync-stock
// Body: { apiKey?, stocks: [{name, osnovnoy, kommercheskiy}] }
// Header: x-api-key: <SYNC_KEY>
router.post('/sync-stock', async (req, res) => {
  const key = req.headers['x-api-key'] || req.body.apiKey;
  if (key !== SYNC_KEY) return res.status(401).json({ error: 'Неверный API ключ' });

  const { stocks } = req.body;
  if (!Array.isArray(stocks) || stocks.length === 0) {
    return res.status(400).json({ error: 'stocks должен быть непустым массивом' });
  }

  // Build map: norm(name) → stock
  const stockMap = new Map();
  for (const item of stocks) {
    const name = String(item.name || '').trim();
    if (!name) continue;
    const osnNum  = toInt(item.osnovnoy);
    const kommRaw = Number(item.kommercheskiy);
    const kommNum = (!isNaN(kommRaw) && Number.isInteger(kommRaw)) ? Math.max(0, kommRaw) : 0;
    stockMap.set(normName(name), osnNum + kommNum);
  }

  const products = await Product.find({});
  let matched = 0, zeroed = 0;
  const stockLogDocs = [];
  const bufferAlerts = [];

  for (const p of products) {
    const key2     = normName(p.fullName || p.name || '');
    const newStock = stockMap.has(key2) ? stockMap.get(key2) : 0;
    const inStock  = newStock > 0;
    const oldStock = p.stock || 0;
    await Product.updateOne({ _id: p._id }, {
      $set: { stock: newStock, inStock, stockStatus: inStock ? 'in_stock' : 'out_of_stock' }
    });
    if (stockMap.has(key2)) matched++; else zeroed++;
    if (newStock !== oldStock) {
      stockLogDocs.push({
        productId:   p._id,
        productName: p.fullName || p.name || '',
        sku:         p.sku || '',
        delta:       newStock - oldStock,
        fromStock:   oldStock,
        toStock:     newStock,
        source:      'sync_1c',
        notInFile:   !stockMap.has(key2),
        changedBy:   {},
      });
      // Алерт только если товар реально есть в выгрузке (обнуление "не найден" — не продажа)
      if (stockMap.has(key2) && crossedBuffer(oldStock, newStock, p.bufferStock)) {
        bufferAlerts.push({ name: p.fullName || p.name, sku: p.sku, stock: newStock, bufferStock: p.bufferStock, zone: zoneOf(p) });
      }
    }
  }
  if (stockLogDocs.length) await StockLog.insertMany(stockLogDocs, { ordered: false });
  if (bufferAlerts.length) sendBufferStockAlerts(bufferAlerts).catch(e => console.error('[BufferAlert]', e.message));

  console.log(`[sync-stock] ${new Date().toISOString()} matched=${matched} zeroed=${zeroed}`);
  res.json({ success: true, matched, zeroed, total: matched + zeroed, date: new Date().toISOString() });
});

// POST /api/admin/sync-sales — приём продаж по агентам из 1С (документы «Реализация ТМЗ и услуг»)
// Header: x-api-key: <SYNC_KEY>
// Body: {
//   periodFrom: 'YYYY-MM-DD', periodTo: 'YYYY-MM-DD',  // окно, которое заменяем целиком
//   sales: [{ docNumber, docDate, agent, counterparty, warehouse, productName, sku, quantity, price, sum }]
// }
// Идемпотентно: удаляем все записи с docDate в [periodFrom, periodTo] и вставляем присланные заново,
// поэтому правки/удаления/корректировки в 1С корректно переносятся при повторной синхронизации.
router.post('/sync-sales', async (req, res) => {
  const key = req.headers['x-api-key'] || req.body.apiKey;
  if (key !== SYNC_KEY) return res.status(401).json({ error: 'Неверный API ключ' });

  const { periodFrom, periodTo, sales } = req.body;
  if (!Array.isArray(sales)) {
    return res.status(400).json({ error: 'sales должен быть массивом' });
  }
  if (!periodFrom || !periodTo) {
    return res.status(400).json({ error: 'periodFrom и periodTo обязательны' });
  }

  try {
    // Карта соответствия имя-товара → товар сайта (для brand/set/productId)
    const products = await Product.find({}).select('_id name fullName sku brand set').lean();
    const prodByName = new Map();
    for (const p of products) {
      prodByName.set(normName(p.fullName || p.name || ''), p);
      if (p.name) prodByName.set(normName(p.name), p);
    }

    const docs = sales.map(s => {
      const name = String(s.productName || '').trim();
      const matched = prodByName.get(normName(name));
      const qty = Number(s.quantity) || 0;
      const sum = Number(s.sum) || 0;
      return {
        docNumber:    String(s.docNumber || ''),
        docDate:      s.docDate ? new Date(s.docDate) : new Date(),
        agent:        String(s.agent || '').trim(),
        counterparty: String(s.counterparty || '').trim(),
        warehouse:    String(s.warehouse || '').trim(),
        productName:  name,
        productId:    matched?._id || null,
        sku:          String(s.sku || matched?.sku || ''),
        brand:        matched?.brand || '',
        set:          matched?.set || '',
        quantity:     qty,
        price:        Number(s.price) || (qty ? sum / qty : 0),
        sum,
        source:       '1c',
      };
    });

    const from = new Date(periodFrom + 'T00:00:00+06:00');
    const to   = new Date(periodTo   + 'T23:59:59+06:00');
    const del  = await SalesRecord.deleteMany({ docDate: { $gte: from, $lte: to } });
    if (docs.length) await SalesRecord.insertMany(docs, { ordered: false });

    console.log(`[sync-sales] ${new Date().toISOString()} deleted=${del.deletedCount} inserted=${docs.length} [${periodFrom}..${periodTo}]`);
    res.json({ success: true, deleted: del.deletedCount, inserted: docs.length, matched: docs.filter(d => d.productId).length });
  } catch (e) {
    console.error('[sync-sales]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// All admin routes require valid JWT + at least warehouse role
router.use(protect, warehouse);

// ── Dashboard stats ──────────────────────────────
// Ответы админки чистим одним местом: обработчиков много, и забыть в одном
// из них про себестоимость проще, чем кажется.
router.use((req, res, next) => {
  if (isOwner(req.user)) return next();
  const send = res.json.bind(res);
  res.json = body => send(stripCost(body));
  next();
});

router.get('/stats', async (req, res) => {
  try {
    const onlineThreshold = new Date(Date.now() - 3 * 60 * 1000);
    // banned — бывшие сотрудники админки, их тоже считаем в общем списке пользователей
    const adminRoles = [...ADMIN_ROLES, 'banned'];

    const [products, outOfStock, brands, users, usersOnline, pending, discontinued, illiquid, frontmen, noSet, noCat, unsorted] = await Promise.all([
      Product.countDocuments(),
      Product.countDocuments({ inStock: false }),
      Brand.countDocuments(),
      User.countDocuments({ role: { $in: adminRoles } }),
      User.countDocuments({ role: { $in: adminRoles }, lastSeen: { $gte: onlineThreshold } }),
      User.countDocuments({ isPending: true }),
      Product.countDocuments({ productStatus: 'discontinued' }),
      Product.countDocuments({ category: 'Неликвид' }),
      Frontman.countDocuments(),
      // Товары без сета: в каталог по сетам они не попадают, поэтому их не видно
      // и о них забывают. Считаем, чтобы вывести предупреждение на дашборд.
      Product.countDocuments(NO_SET_FILTER),
      // Товары в «Прочем»: сет у них есть, но на витрине они падают в общую кучу
      // внизу страницы — потеря тише, чем без сета, но такая же. Разбирают их
      // там же, поэтому и считаем рядом.
      Product.countDocuments(NO_CAT_FILTER),
      Product.countDocuments(UNSORTED_FILTER),
    ]);
    res.json({ products, outOfStock, brands, users, usersOnline, pending, discontinued, illiquid, frontmen, noSet, noCat, unsorted });
  } catch (e) {
    res.status(500).json({ error: mongoErr(e) });
  }
});

// ── Products ─────────────────────────────────────

// Поиск строится регуляркой, а введённый текст — это ТЕКСТ, а не шаблон.
// Без экранирования «Полка "Bakcha 3" (черная)» превращается в группу захвата:
// шаблон ищет «3 черная» без скобок и не находит товар, у которого они есть.
// Скобки и точки есть у 35% названий каталога, так что мимо шли не единицы.
// Отдельно это ещё и падение: одна открывающая скобка — невалидная регулярка и 500.
function searchRe(s) {
  return new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

router.get('/products', async (req, res) => {
  try {
    const { page = 1, limit = 20, search = '', brand, set, category, inStock, productStatus, stockStatus, sort, pendingReceive, inTransit, includePending, country, brief, setView, unsorted } = req.query;
    const filter = { ...countryFilter(country) };
    // Витрина сета, а не список товаров: показываем и одолженные карточки, а
    // остаток с ценами берём у базы, которая за этот сет отвечает (lib/setView.js).
    // Списки админки этого не просят — им нужен товар как он есть в базе.
    const asSetView = setView === '1' && !!set && set !== '__none__';

    // Если запрашиваем товары для приёмки
    if (pendingReceive === 'true') {
      filter.$or = [{ pendingReceive: true }, { inTransit: true }];
    } else if (includePending !== 'true') {
      // По умолчанию скрываем товары, ожидающие приёмки (не показываем в каталоге)
      filter.pendingReceive = { $ne: true };
    }
    if (inTransit === 'true') filter.inTransit = true;
    if (search) {
      const re = searchRe(search);
      filter.$or = [{ name: re }, { fullName: re }, { sku: re }];
    }
    if (brand)         filter.brand         = brand;
    // '__none__' — товары без сета. Такие не попадают в каталог по сетам и
    // теряются; для их разбора есть отдельная страница.
    if (set === '__none__') Object.assign(filter, NO_SET_FILTER);
    else if (asSetView) (filter.$and ||= []).push(setMatch(set));
    else if (set)      filter.set           = set;
    if (set === 'zhashyl-omur') console.log('[DEBUG] zhashyl-omur query, filter:', filter);
    // '__none__' — товары в свалке («Прочее», 'other', пусто), парный случай к set=__none__.
    if (category === '__none__') Object.assign(filter, NO_CAT_FILTER);
    else if (category) filter.category      = category;
    // unsorted — то и другое разом: страница разбора работает с одним списком,
    // потому что товар обычно теряется по обеим причинам сразу.
    if (unsorted === '1') (filter.$and ||= []).push(UNSORTED_FILTER);
    if (inStock !== undefined) filter.inStock = inStock === 'true';
    if (productStatus) filter.productStatus = productStatus;
    if (stockStatus)   filter.stockStatus   = stockStatus;

    const sortMap = { stock_desc: { stock: -1, createdAt: -1 }, stock_asc: { stock: 1, createdAt: -1 }, newest: { createdAt: -1 } };
    const sortObj = sortMap[sort] || { stock: -1, createdAt: -1 };

    // В карточке списка видно одно фото и две характеристики — остальное только
    // утяжеляет ответ: на сете под сотню позиций это сотни лишних килобайт.
    let query = brief === '1'
      ? Product.find(filter).select(asSetView ? `${BRIEF_FIELDS} ${SET_VIEW_FIELDS}` : BRIEF_FIELDS)
          .slice('images', 1).slice('specs', 2).lean()
      : Product.find(filter).populate('kitParts.product', KIT_PART_FIELDS);
    // viewForSet копирует товар спредом, а mongoose-документ так не скопировать
    if (asSetView && brief !== '1') query = query.lean();

    const [products, total] = await Promise.all([
      query.sort(sortObj).skip((page - 1) * limit).limit(Number(limit)),
      Product.countDocuments(filter),
    ]);
    // Объём урн — для плашки на фото; в brief-выборке нет нужных характеристик
    if (brief === '1') await attachUrnVolume(products);
    if (brief === '1') {
      await attachKitPrices(products);
      // Состав нужен был только для суммы: без populate это голые id, а карточка
      // товара ждёт детали целиком и дотянет их сама
      products.forEach(p => { delete p.kitParts; });
    }
    res.json({
      products: asSetView ? products.map(p => viewForSet(p, set, country)) : products,
      total, page: Number(page), pages: Math.ceil(total / limit),
    });
  } catch (e) {
    res.status(500).json({ error: mongoErr(e) });
  }
});

// Счётчик «в наличии / нет в наличии» по бренду — те же правила, что в каталоге:
// позиция = модель (группировка по name), штуки = сумма остатка страны.
// KZ считает по складу Q-top, KG — по общему stock. Независимый комплект всегда доступен.
async function brandStockStats(brand, country) {
  const isKZ = country === 'KZ';
  const units     = isKZ ? { $ifNull: ['$stockByBase.qtop', 0] } : { $ifNull: ['$stock', 0] };
  const isIndKit  = { $and: [{ $eq: ['$isKit', true] }, { $eq: ['$kitType', 'independent'] }] };
  const available = isKZ
    ? { $or: [{ $gt: [{ $ifNull: ['$stockByBase.qtop', 0] }, 0] }, isIndKit] }
    : { $or: [{ $gt: [{ $ifNull: ['$stock', 0] }, 0] }, '$inStock', '$isOnOrder', '$inTransit', isIndKit] };

  const rows = await Product.aggregate([
    { $match: { ...countryFilter(country), brand, productStatus: { $nin: ['kit_part'] }, category: { $ne: 'kit-part' } } },
    { $addFields: { _avail: { $cond: [available, 1, 0] }, _units: units } },
    // Позиция = модель (name): доступна, если доступен хоть один вариант
    { $group: {
      _id: { $ifNull: ['$name', '$fullName'] },
      anyAvail:  { $max: '$_avail' },
      unitsIn:   { $sum: { $cond: [{ $eq: ['$_avail', 1] }, '$_units', 0] } },
      unitsOut:  { $sum: { $cond: [{ $eq: ['$_avail', 0] }, '$_units', 0] } },
    }},
    { $group: {
      _id: null,
      models:   { $sum: 1 },
      inMod:    { $sum: '$anyAvail' },
      inUnits:  { $sum: '$unitsIn' },
      outUnits: { $sum: '$unitsOut' },
    }},
  ]);
  const r = rows[0] || { models: 0, inMod: 0, inUnits: 0, outUnits: 0 };
  return { inMod: r.inMod, outMod: r.models - r.inMod, inUnits: r.inUnits, outUnits: r.outUnits };
}

// ── Порядок категорий в сете ──────────────────────────────────────────────────
// Настройка витрины, а не данные товара: какая категория идёт первой на странице
// сета. Раньше лежала в коде фронтенда и меняли её деплоем.
const SetLayout = require('../models/SetLayout');

router.get('/set-layout', async (req, res) => {
  try {
    const { brand, set } = req.query;
    if (!brand || !set) return res.status(400).json({ message: 'Нужны brand и set' });
    const layout = await SetLayout.findOne({ brand, set }).lean();
    // В базе пары, наружу — привычный объект «категория → порядок товаров».
    const products = {};
    (layout?.productOrder || []).forEach(r => { products[r.category] = r.names || []; });
    res.json({ categories: layout?.categories || [], products });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// GET /set-layouts?brand= — расстановка сразу по всем сетам бренда.
//
// Нужна каталогу целиком: PDF «весь каталог» раскладывает товары сет → категория
// → карточка ровно так, как они стоят на экране, а порядок этот хранится по
// одному документу на сет. Дёргать /set-layout по разу на каждый из пятнадцати
// сетов — пятнадцать запросов перед печатью.
router.get('/set-layouts', async (req, res) => {
  try {
    const { brand } = req.query;
    if (!brand) return res.status(400).json({ message: 'Нужен brand' });
    const rows = await SetLayout.find({ brand }).lean();
    const layouts = {};
    rows.forEach(l => {
      const products = {};
      (l.productOrder || []).forEach(r => { products[r.category] = r.names || []; });
      layouts[l.set] = { categories: l.categories || [], products };
    });
    res.json({ layouts });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// Свой товар MATKASYM — то же правило, что makerOf в AdminSets.jsx: не тестовая
// продажа, без поставщика и не помечен чужим производителем — либо явно помечен
// значком MATKASYM (он важнее поставщика). Сет, где таких нет ни одного, в списке
// помечается «CROSS».
const OWN_PRODUCT = { $and: [
  { $ne: ['$productStatus', 'test_sale'] },
  { $or: [
    { $eq: [{ $ifNull: ['$maker', ''] }, 'matkasym'] },
    { $and: [
      { $eq: [{ $trim: { input: { $ifNull: ['$supplier.company', ''] } } }, ''] },
      { $ne: [{ $ifNull: ['$isSupplied', false] }, true] },
      { $eq: [{ $ifNull: ['$maker', ''] }, ''] },
    ] },
  ] },
] };

// Категории каждого сета бренда — для списка под названием сета на странице
// направления. Берём из самих товаров (переименовали категорию — список
// поменялся), порядок — сохранённый через «Порядок»; клиент досортирует
// остальное тем же правилом, что и страница сета.
router.get('/set-categories', async (req, res) => {
  try {
    const { brand } = req.query;
    if (!brand) return res.status(400).json({ message: 'Нужен brand' });
    const b = await Brand.findOne({ key: brand }).lean();
    const slugs = (b?.sets || []).map(x => x.key).filter(Boolean);
    const layouts = await SetLayout.find({ brand, set: { $in: slugs } }).lean();
    const order = Object.fromEntries(layouts.map(l => [l.set, l.categories || []]));
    const sets = {}, own = {};
    await Promise.all(slugs.map(async slug => {
      const rows = await Product.aggregate([
        { $match: { $and: [setMatch(slug), { productStatus: { $ne: 'kit_part' } }, { category: { $ne: 'kit-part' } }] } },
        { $group: { _id: { $ifNull: ['$category', ''] }, count: { $sum: 1 }, own: { $sum: { $cond: [OWN_PRODUCT, 1, 0] } } } },
      ]);
      sets[slug] = rows.map(r => ({ category: r._id || 'Прочее', count: r.count }));
      own[slug] = rows.reduce((n, r) => n + r.own, 0);
    }));
    res.json({ sets, order, own });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

router.put('/set-layout', editor, async (req, res) => {
  try {
    const { brand, set, categories, products } = req.body;
    if (!brand || !set) return res.status(400).json({ message: 'Нужны brand и set' });
    if (!Array.isArray(categories)) return res.status(400).json({ message: 'categories должен быть массивом' });
    // Пустые строки и дубли в списке сделали бы порядок неоднозначным.
    const clean = [...new Set(categories.map(c => String(c || '').trim()).filter(Boolean))];
    const set$ = { categories: clean };
    if (products && typeof products === 'object') {
      const rows = [];
      for (const [category, names] of Object.entries(products)) {
        if (!Array.isArray(names)) continue;
        const list = [...new Set(names.map(n => String(n || '').trim()).filter(Boolean))];
        if (list.length) rows.push({ category, names: list });
      }
      set$.productOrder = rows;
    }
    const layout = await SetLayout.findOneAndUpdate(
      { brand, set }, { $set: set$ }, { new: true, upsert: true },
    );
    const saved = {};
    (layout.productOrder || []).forEach(r => { saved[r.category] = r.names || []; });
    res.json({ categories: layout.categories, products: saved });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

router.get('/products/facets', async (req, res) => {
  try {
    const { brand, set, category, search, country } = req.query;
    const base = { ...countryFilter(country) };
    if (brand)    base.brand    = brand;
    if (set)      base.set      = set;
    if (category) base.category = category;
    if (search) {
      const re = searchRe(search);
      base.$or = [{ name: re }, { fullName: re }, { sku: re }];
    }
    const filterForSets = { ...base }; delete filterForSets.set;
    const filterForCats = { ...base }; delete filterForCats.category;
    const [sets, categories, productCount, stockStats] = await Promise.all([
      Product.distinct('set', filterForSets),
      Product.distinct('category', filterForCats),
      brand ? Product.countDocuments({ ...countryFilter(country), brand, productStatus: { $nin: ['kit_part'] } }) : null,
      brand ? brandStockStats(brand, country) : null,
    ]);
    res.json({ sets: sets.filter(Boolean).sort(), categories: categories.filter(Boolean).sort(), productCount, stockStats });
  } catch (e) {
    res.status(500).json({ error: mongoErr(e) });
  }
});

// POST /admin/catalog-file — готовый PDF-каталог: файл, если данные не менялись; иначе запрос на сборку
router.post('/catalog-file', async (req, res) => {
  try {
    const out = await resolveFile(req.body?.key);
    if (!out) return res.status(400).json({ error: 'Неизвестный каталог' });
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: mongoErr(e) });
  }
});

// PDF-каталог печатает из brief-списка (1 фото, 2 характеристики). Линейкам,
// сериям и группам этого мало: общие характеристики, вес у каждого размера,
// рендер вместо чертежа. Догружаем им specs и галерею одним запросом.
router.post('/products/pdf-details', async (req, res) => {
  try {
    const ids = (req.body?.ids || []).filter(id => mongoose.Types.ObjectId.isValid(id)).slice(0, 2000);
    const products = await Product.find({ _id: { $in: ids } }).select('specs images').slice('images', 6).lean();
    res.json({ products });
  } catch (e) {
    res.status(500).json({ error: mongoErr(e) });
  }
});

router.get('/products/:id', async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Неверный идентификатор товара' });
  try {
    const product = await Product.findById(req.params.id)
      .populate('kitParts.product', KIT_PART_FIELDS);
    if (!product) return res.status(404).json({ error: 'Товар не найден' });
    res.json(product);
  } catch (e) {
    res.status(500).json({ error: mongoErr(e) });
  }
});

// PATCH /admin/products/:id/buffer-stock — установить буферный запас базы 1С
// Буфер ведётся по базам (как остаток): в теле — { base, bufferStock }.
// Без base значение уходит в Make-in: так вели буфер до разделения по базам.
// Общий bufferStock пересчитывается как сумма по базам Кыргызстана.
// Доступ: owner или пользователи с флагом canSetBufferStock
router.patch('/products/:id/buffer-stock', async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Неверный идентификатор товара' });
  if (req.user.role !== 'owner' && !req.user.canSetBufferStock) {
    return res.status(403).json({ error: 'Нет прав менять буферный запас' });
  }
  try {
    const base = String(req.body.base || 'makein');
    if (!isBaseKey(base)) return res.status(400).json({ error: `Неизвестная база 1С: ${base}` });
    const value = Math.max(0, Math.floor(Number(req.body.bufferStock) || 0));

    const old = await Product.findById(req.params.id);
    if (!old) return res.status(404).json({ error: 'Товар не найден' });

    const byBase = { makein: 0, matkasym: 0, qtop: 0,
      ...(old.bufferByBase ? (old.bufferByBase.toObject?.() || old.bufferByBase) : {}) };
    // Карточка ещё не разделена по базам — прежний общий буфер это буфер Make-in
    if (!byBase.makein && !byBase.matkasym && !byBase.qtop && (old.bufferStock || 0) > 0) {
      byBase.makein = old.bufferStock;
    }
    const oldValue = byBase[base] || 0;
    byBase[base] = value;
    const total = STOCK_SUM_BASES.reduce((n, k) => n + (byBase[k] || 0), 0);

    if (oldValue !== value) {
      await ChangeLog.create({
        productId:   old._id,
        productName: old.fullName || old.name,
        changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
        changes:     [{ field: `Буферный запас (${BASES[base].label || base})`, from: oldValue, to: value }],
      });
    }
    old.bufferByBase = byBase;
    old.bufferStock  = total;
    await old.save();
    res.json(old);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// POST /admin/nomenclature-name — решение по расхождению имени из отчёта загрузки остатков.
//
// Отчёт только показывал расхождения, а руками их правили через карточку — и не правили.
// Здесь два ответа на один вопрос «почему имя в 1С другое»:
//   rename — в 1С переименовали, берём имя оттуда на карточку;
//   keep   — в этой базе товар так и называется, больше не показывать.
//
// stock приходит только с rename и только для «похоже на переименование»: товар пропал
// из файла под старым именем, остаток обнулился, а строка с новым именем в той же
// выгрузке есть. Возвращаем остаток сразу — иначе до следующей загрузки товар числится
// отсутствующим, хотя лежит на складе.
router.post('/nomenclature-name', editor, async (req, res) => {
  try {
    const { id, base, name, action = 'rename', stock, code } = req.body || {};
    if (!isBaseKey(base)) return res.status(400).json({ error: `Неизвестная база 1С: ${base}` });

    const clean = String(name || '').trim();
    if (!clean) return res.status(400).json({ error: 'Не передано имя номенклатуры' });

    const p = await Product.findById(id);
    if (!p) return res.status(404).json({ error: 'Товар не найден' });

    const label = BASES[base].label || base;
    const ack = { makein: '', matkasym: '', tubes: '', qtop: '',
      ...(p.nameAckByBase ? (p.nameAckByBase.toObject?.() || p.nameAckByBase) : {}) };

    if (action === 'keep') {
      ack[base] = clean;
      p.nameAckByBase = ack;
      await p.save();
      return res.json({ ok: true, action, product: p });
    }

    const oldName = p.fullName || p.name || '';
    const changes = [{ field: `Название (имя номенклатуры, ${label})`, from: oldName, to: clean }];

    p.fullName = clean;
    const names = { makein: '', matkasym: '', tubes: '', qtop: '',
      ...(p.nameByBase ? (p.nameByBase.toObject?.() || p.nameByBase) : {}) };
    names[base] = clean;
    p.nameByBase = names;
    // Имя совпало с базой — принимать больше нечего.
    ack[base] = '';
    p.nameAckByBase = ack;
    // «Это он» у догадки — человек подтвердил пару, значит и код строки его
    if (code) {
      const err = await assignCode(p, base, code);
      if (err) return res.status(409).json({ error: err });
    }

    // Остаток возвращаем только если его прислали: у «названы иначе» товар из выгрузки
    // не пропадал, и трогать его остаток нельзя.
    const qty = Number(stock);
    if (Number.isFinite(qty) && qty >= 0) {
      const byBase = { makein: 0, matkasym: 0, tubes: 0, qtop: 0,
        ...(p.stockByBase ? (p.stockByBase.toObject?.() || p.stockByBase) : {}) };
      const fromStock = p.stock || 0;
      byBase[base] = Math.floor(qty);
      const total = STOCK_SUM_BASES.reduce((n, k) => n + (byBase[k] || 0), 0);

      p.stockByBase = byBase;
      p.stock       = total;
      p.inStock     = total > 0;
      p.stockStatus = total > 0 ? 'in_stock' : 'out_of_stock';
      p.inBase      = { ...(p.inBase ? (p.inBase.toObject?.() || p.inBase) : {}), [base]: true };

      if (total !== fromStock) {
        changes.push({ field: `Остаток (${label})`, from: fromStock, to: total });
        await StockLog.create({
          productId: p._id, productName: clean, sku: p.sku || '',
          delta: total - fromStock, fromStock, toStock: total,
          source: 'manual', base, note: 'возврат остатка после переименования в 1С',
          changedBy: { id: req.user._id, name: req.user.name, email: req.user.email },
        });
      }
    }

    await p.save();
    await ChangeLog.create({
      productId:   p._id,
      productName: clean,
      changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
      changes,
    });

    res.json({ ok: true, action, product: p });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// POST /admin/stock-code — код 1С карточки руками, только владелец: неверный код
// уводит остаток на чужую карточку. body: { id, base, code } — пустой code убирает связь.
router.post('/stock-code', editor, async (req, res) => {
  if (!isOwner(req.user)) return res.status(403).json({ error: 'Код 1С меняет только владелец' });
  try {
    const { id, base, code = '' } = req.body || {};
    if (!isBaseKey(base)) return res.status(400).json({ error: `Неизвестная база 1С: ${base}` });
    if (!isValidId(id))   return res.status(400).json({ error: 'Неверный идентификатор товара' });
    const p = await Product.findById(id);
    if (!p) return res.status(404).json({ error: 'Товар не найден' });
    const from = p.codeByBase?.[base] || '';
    const err  = await assignCode(p, base, code);
    if (err) return res.status(409).json({ error: err });
    const to = p.codeByBase[base];
    if (from !== to) {
      await p.save();
      await ChangeLog.create({
        productId: p._id, productName: p.fullName || p.name || '',
        changedBy: { id: req.user._id, name: req.user.name, email: req.user.email },
        changes: [{ field: `Код 1С (${BASES[base].label || base})`, from, to }],
      });
    }
    res.json({ ok: true, codeByBase: p.codeByBase });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// Editor+ required for mutations
router.post('/products', editor, async (req, res) => {
  try {
    delete req.body.codeByBase;   // код 1С — только загрузкой и POST /stock-code
    const p = await Product.create(req.body);
    // createdAt при создании не ставится: поле isNew в схеме ломает timestamps.
    // Без даты карточка уходит в хвост сортировки {stock:-1, createdAt:-1} — пишем
    // её в обход Mongoose (он выбрасывает createdAt из $set), временем из _id.
    await Product.collection.updateOne(
      { _id: p._id, createdAt: { $exists: false } },
      { $set: { createdAt: p._id.getTimestamp(), updatedAt: new Date() } },
    );

    // Материнскую карточку заводят сразу с деталями. Правку состава разбирает
    // PATCH, а создание до сих пор не разбирал никто: детали оставались в
    // каталоге, а у комплекта висели нули вместо остатка и цен.
    let created = p;
    if (p.isKit && p.kitParts?.length) {
      await applyPartStatuses(p._id, [], p.kitParts, p.isKit, p.kitType);
      // recalcKit пишет мимо документа (updateOne), поэтому в ответ отдаём
      // перечитанную карточку — иначе клиент увидит нули, которые уже неверны.
      if (await recalcKit(p)) created = await Product.findById(p._id);
    }

    await ProductLog.create({
      action: 'added',
      productId: p._id,
      productName: p.fullName || p.name,
      sku: p.sku || '',
      brand: p.brand || '',
      source: 'manual',
      changedBy: req.user ? { id: req.user._id, name: req.user.name, email: req.user.email } : {},
    });

    // Автопубликация новости о новом товаре
    autoPublishNews({
      type: 'new_product',
      product: p,
      changedBy: { id: req.user._id, name: req.user.name, email: req.user.email },
    });

    res.status(201).json(created);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// Снести из Cloudinary фото, которые убрали из товара. Вызывается ТОЛЬКО после
// успешного сохранения: пока товар не сохранён, файл трогать нельзя — иначе в базе
// останется ссылка на несуществующий ассет (битые фото на сайте, упавшие автопубликации).
// Ассет удаляем, лишь если на него больше никто не ссылается: варианты товара часто
// делят одни и те же снимки, а публикация в очереди отправит его при следующем тике.
async function dropUnusedImages(removed, productId) {
  const Publication = require('../models/Publication');
  for (const url of removed) {
    const isR2 = media.isR2Image(url) || require('../lib/storage').isOurUrl(url);
    if (!isR2 && !String(url).includes('cloudinary.com')) continue;
    const publicId = isR2 ? url : publicIdFromUrl(url);
    if (!publicId) continue;
    try {
      const usedElsewhere = await Product.countDocuments({ _id: { $ne: productId }, images: url });
      if (usedElsewhere) continue;
      const inQueue = await Publication.countDocuments({ images: url, status: { $ne: 'done' } });
      if (inQueue) continue;
      if (isR2) await media.removeMedia(url);
      else await cloudinary.uploader.destroy(publicId);
    } catch (e) {
      // Не роняем сохранение товара из-за уборки мусора — максимум останется лишний файл.
      console.error('[Cloudinary] не удалось удалить', publicId, e.message);
    }
  }
}

// Производитель — значок на фото в каталоге сета (IKEA / MATKASYM / Китай).
// Меняют только владелец и дизайнеры; ставится сразу всем вариантам карточки.
const canSetMaker = u => ['owner', 'designer'].includes(u?.role);
router.patch('/products/maker', async (req, res) => {
  if (!canSetMaker(req.user)) return res.status(403).json({ error: 'Производителя меняют владелец и дизайнеры' });
  const { ids, maker } = req.body || {};
  if (!['', 'ikea', 'matkasym', 'china'].includes(maker)) return res.status(400).json({ error: 'Неизвестный производитель' });
  const list = (Array.isArray(ids) ? ids : []).filter(isValidId);
  if (!list.length) return res.status(400).json({ error: 'Не выбраны товары' });
  try {
    const r = await Product.updateMany({ _id: { $in: list } }, { $set: { maker } });
    res.json({ updated: r.modifiedCount, maker });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/products/:id', editor, async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Неверный идентификатор товара' });
  try {
    const old = await Product.findById(req.params.id);
    if (!old) return res.status(404).json({ error: 'Не найден' });

    // Поле себестоимости скрыто у всех, кроме владельца, — значит и менять его
    // они не могут: молча оставляем прежнее значение, чтобы сохранение формы
    // с пустым (скрытым) полем не обнулило цифру.
    if (!isOwner(req.user)) delete req.body.priceCost;
    delete req.body.maker;
    // Код 1С форма не правит: устаревшая вкладка затёрла бы связь, записанную загрузкой
    delete req.body.codeByBase;
    // Пустая единица («») не входит в список и валила сохранение всей карточки —
    // так не сохранялась «Услуга порошковой покраски». Пусто = не трогаем поле.
    if (req.body.unit === '' || req.body.unit === null) delete req.body.unit;

    // Detect changed fields
    const changes = [];
    for (const field of TRACKED_FIELDS) {
      if (req.body[field] !== undefined && String(old[field]) !== String(req.body[field])) {
        changes.push({ field: FIELD_LABELS[field] || field, from: old[field], to: req.body[field] });
      }
    }
    if (req.body.specs !== undefined && JSON.stringify(old.specs) !== JSON.stringify(req.body.specs)) {
      changes.push({ field: FIELD_LABELS.specs, from: old.specs, to: req.body.specs });
    }
    if (req.body.images !== undefined && JSON.stringify(old.images) !== JSON.stringify(req.body.images)) {
      changes.push({ field: 'Фото', from: old.images || [], to: req.body.images || [] });
    }

    if (Array.isArray(req.body.kitParts)) {
      // деталь-двойник и комплект внутри самого себя ломают расчёт остатка
      const seen = new Set();
      req.body.kitParts = req.body.kitParts.filter(part => {
        const pid = String(part?.product || '');
        if (!pid || pid === String(req.params.id) || seen.has(pid)) return false;
        seen.add(pid);
        return true;
      });
    }

    const p = await Product.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });

    // Правка состава комплекта тянет за собой две вещи: детали прячутся из
    // каталога (или возвращаются в продажу, если их убрали), а у зависимого
    // комплекта пересчитывается остаток — по самой дефицитной детали.
    const kitTouched = req.body.kitParts !== undefined || req.body.isKit !== undefined || req.body.kitType !== undefined;
    if (kitTouched && (old.kitParts?.length || p.kitParts?.length || old.isKit !== p.isKit)) {
      await applyPartStatuses(p._id, old.kitParts, p.kitParts, p.isKit, p.kitType);
      await recalcKit(p);
    }

    // Товар сохранён — теперь можно убирать из Cloudinary фото, которых в нём не осталось.
    if (req.body.images !== undefined) {
      const kept    = new Set(req.body.images || []);
      const removed = (old.images || []).filter(u => !kept.has(u));
      if (removed.length) dropUnusedImages(removed, p._id).catch(e => console.error('[Cloudinary]', e.message));
    }

    if (changes.length > 0) {
      await ChangeLog.create({
        productId:   p._id,
        productName: p.fullName || p.name,
        changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
        changes,
      });

      const stockChange = changes.find(c => c.field === (FIELD_LABELS.stock || 'Количество'));
      if (stockChange) {
        const fromStock = Number(stockChange.from) || 0;
        const toStock   = Number(stockChange.to)   || 0;
        await StockLog.create({
          productId:   p._id,
          productName: p.fullName || p.name,
          sku:         p.sku || '',
          delta:       toStock - fromStock,
          fromStock,
          toStock,
          source:      'manual',
          changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
        });
        if (crossedBuffer(fromStock, toStock, p.bufferStock)) {
          sendBufferStockAlerts([{ name: p.fullName || p.name, sku: p.sku, stock: toStock, bufferStock: p.bufferStock, zone: zoneOf(p) }])
            .catch(e => console.error('[BufferAlert]', e.message));
        }
      }

      const priceChanges = changes.filter(c => {
        const field = Object.keys(FIELD_LABELS).find(k => FIELD_LABELS[k] === c.field);
        return field && PRICE_FIELD_TO_TYPE[field];
      });
      if (priceChanges.length > 0) {
        const priceLogs = priceChanges.map(c => {
          const field = Object.keys(FIELD_LABELS).find(k => FIELD_LABELS[k] === c.field);
          return {
            productId:   p._id,
            productName: p.fullName || p.name,
            sku:         p.sku || '',
            priceType:   PRICE_FIELD_TO_TYPE[field],
            fromPrice:   Number(c.from) || 0,
            toPrice:     Number(c.to)   || 0,
            source:      'manual',
            changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
          };
        });
        await PriceLog.insertMany(priceLogs);

        // Автопубликация новости об изменении цены (розничной или оптовой)
        const retailOrWholesale = priceChanges.find(c =>
          c.field === FIELD_LABELS.price || c.field === FIELD_LABELS.priceWholesale
        );
        if (retailOrWholesale) {
          // Валюта берётся у самого товара (Product.currency), а не зашивается:
          // раньше здесь всегда стояло «тг», хотя цены Make-in — в сомах.
          const sign = signOf(p);
          const priceMsg = priceChanges.map(c => `${c.field}: ${c.from} → ${c.to} ${sign}`).join('\n');
          autoPublishNews({
            type: 'price_change',
            product: p,
            changedBy: { id: req.user._id, name: req.user.name, email: req.user.email },
            message: priceMsg,
          });
        }
      }

      // Автопубликация при изменении productStatus
      const statusChange = changes.find(c => c.field === FIELD_LABELS.productStatus);
      if (statusChange && STATUS_TO_NEWS_TYPE[statusChange.to]) {
        autoPublishNews({
          type: STATUS_TO_NEWS_TYPE[statusChange.to],
          product: p,
          changedBy: { id: req.user._id, name: req.user.name, email: req.user.email },
        });
      }

      // Установка liquidatedAt при смене статуса на liquidation
      if (statusChange && statusChange.to === 'liquidation' && !old.liquidatedAt) {
        p.liquidatedAt = new Date();
        await p.save();
      }
    }

    res.json(p);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

router.delete('/products/:id', editor, async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Неверный идентификатор товара' });
  try {
    const p = await Product.findByIdAndDelete(req.params.id);
    if (p) {
      await ProductLog.create({
        action: 'deleted',
        productId: p._id,
        productName: p.fullName || p.name,
        sku: p.sku || '',
        brand: p.brand || '',
        source: 'manual',
        changedBy: req.user ? { id: req.user._id, name: req.user.name, email: req.user.email } : {},
      });
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Cloudinary ───────────────────────────────────
router.delete('/images', editor, async (req, res) => {
  try {
    const { url } = req.body;
    if (require('../lib/storage').isOurUrl(url)) return res.json({ ok: true, result: await media.removeMedia(url) });
    if (!url || !url.includes('cloudinary.com'))
      return res.status(400).json({ error: 'Не Cloudinary URL' });
    const match = url.match(/\/upload\/(?:v\d+\/)?(.+?)(\.[^.]+)?$/);
    if (!match) return res.status(400).json({ error: 'Не удалось извлечь public_id' });
    res.json({ ok: true, result: await cloudinary.uploader.destroy(match[1]) });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Brands ───────────────────────────────────────
router.get('/brands', async (req, res) => {
  try { res.json(await Brand.find().sort('order')); }
  catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

router.patch('/brands/:key', editor, async (req, res) => {
  try {
    const brand = await Brand.findOneAndUpdate({ key: req.params.key }, req.body, { new: true, runValidators: true });
    if (!brand) return res.status(404).json({ error: 'Не найден' });
    res.json(brand);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// Add a custom set to a brand (upserts the brand document if missing)
router.post('/brands/:key/sets', editor, async (req, res) => {
  try {
    const { slug, label } = req.body;
    if (!slug || !label) return res.status(400).json({ error: 'slug и label обязательны' });
    const defaultLabel = req.params.key.replace('matkasym-', '').toUpperCase();
    const brand = await Brand.findOneAndUpdate(
      { key: req.params.key },
      { $push: { sets: { key: slug, label } }, $setOnInsert: { label: defaultLabel } },
      { new: true, upsert: true }
    );
    res.json(brand);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// Remove a custom set from a brand
router.delete('/brands/:key/sets/:slug', editor, async (req, res) => {
  try {
    const brand = await Brand.findOneAndUpdate(
      { key: req.params.key },
      { $pull: { sets: { key: req.params.slug } } },
      { new: true }
    );
    if (!brand) return res.status(404).json({ error: 'Бренд не найден' });
    res.json(brand);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// Update a set's label in a brand (upsert - creates if not exists)
// Заморозка сета: не печатается в общем PDF-каталоге направления
router.patch('/brands/:key/sets/:slug/frozen', editor, async (req, res) => {
  try {
    const brand = await Brand.findOneAndUpdate(
      { key: req.params.key, 'sets.key': req.params.slug },
      { $set: { 'sets.$.frozen': !!req.body?.frozen } },
      { new: true }
    );
    if (!brand) return res.status(404).json({ error: 'Сет не найден' });
    res.json(brand);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// Отметка «сет MATKASYM» — значок с логотипом в списке сетов
router.patch('/brands/:key/sets/:slug/maker', editor, async (req, res) => {
  try {
    const maker = req.body?.maker === 'matkasym' ? 'matkasym' : '';
    const brand = await Brand.findOneAndUpdate(
      { key: req.params.key, 'sets.key': req.params.slug },
      { $set: { 'sets.$.maker': maker } },
      { new: true }
    );
    if (!brand) return res.status(404).json({ error: 'Сет не найден' });
    res.json(brand);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

router.put('/brands/:key/sets/:slug', editor, async (req, res) => {
  try {
    const { label, labelRu } = req.body;
    if (!label) return res.status(400).json({ error: 'label обязателен' });
    // Try to update existing
    let brand = await Brand.findOneAndUpdate(
      { key: req.params.key, 'sets.key': req.params.slug },
      { $set: { 'sets.$.label': label, 'sets.$.labelRu': labelRu || '' } },
      { new: true }
    );
    // If set doesn't exist, create it
    if (!brand) {
      const defaultLabel = req.params.key.replace('matkasym-', '').toUpperCase();
      brand = await Brand.findOneAndUpdate(
        { key: req.params.key },
        {
          $push: { sets: { key: req.params.slug, label, labelRu: labelRu || '' } },
          $setOnInsert: { label: defaultLabel }
        },
        { new: true, upsert: true }
      );
    }
    res.json(brand);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// Reorder sets in a brand (creates set entries for static sets if needed)
router.put('/brands/:key/sets-reorder', editor, async (req, res) => {
  try {
    const { orderedKeys } = req.body;
    if (!Array.isArray(orderedKeys)) return res.status(400).json({ error: 'orderedKeys должен быть массивом' });
    let brand = await Brand.findOne({ key: req.params.key });
    if (!brand) {
      const defaultLabel = req.params.key.replace('matkasym-', '').toUpperCase();
      brand = new Brand({ key: req.params.key, label: defaultLabel, sets: [] });
    }
    const setMap = new Map(brand.sets.map(s => [s.key, s]));
    const reordered = orderedKeys.map((k, i) => {
      if (setMap.has(k)) {
        const s = setMap.get(k);
        s.order = i;
        return s;
      }
      // Create new entry for static set
      const label = k.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      return { key: k, label, order: i };
    });
    brand.sets.forEach(s => { if (!orderedKeys.includes(s.key)) reordered.push(s); });
    brand.sets = reordered;
    await brand.save();
    // Порядок сетов SHAAR — это порядок общего каталога: сразу просим пересборку, не дожидаясь кнопки «PDF»
    if (brand.key === 'matkasym-shaar') resolveFile('brand:matkasym-shaar:price').catch(e => console.error('Пересборка каталога SHAAR:', e.message));
    res.json(brand);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// ── Changelog (admin only) ───────────────────────
router.get('/changelog', admin, async (req, res) => {
  try {
    const { productId, userId, limit = 100, page = 1 } = req.query;
    const filter = {};
    if (productId) filter.productId = productId;
    if (userId)    filter['changedBy.id'] = userId;
    const logs = await ChangeLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit));
    const total = await ChangeLog.countDocuments(filter);
    res.json({ logs, total });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Users (admin+ only) ──────────────────────────
router.get('/users', viewer, async (req, res) => {
  try {
    res.json(await User.find({}).select('-password -resetPasswordToken -resetPasswordExpires').sort({ createdAt: -1 }));
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

router.patch('/users/:id', admin, async (req, res) => {
  try {
    const target = await User.findById(req.params.id);
    if (!target) return res.status(404).json({ error: 'Не найден' });
    // Nobody can change owner's role
    if (target.role === 'owner')
      return res.status(403).json({ error: 'Нельзя изменить роль владельца' });
    // Only owner can assign owner role
    if (req.body.role === 'owner' && req.user.role !== 'owner')
      return res.status(403).json({ error: 'Только владелец может назначить другого владельца' });
    const { role, isPending } = req.body;
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { ...(role !== undefined && { role }), ...(isPending !== undefined && { isPending }) },
      { new: true }
    ).select('-password');
    res.json(user);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// PATCH /admin/users/:id/password — владелец задаёт пользователю новый пароль.
// Аккаунт и вся статистика сохраняются, почта не нужна.
router.patch('/users/:id/password', admin, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || password.length < 6)
      return res.status(400).json({ error: 'Пароль должен быть минимум 6 символов' });
    const target = await User.findById(req.params.id);
    if (!target) return res.status(404).json({ error: 'Не найден' });
    // pre('save') хук в модели сам захеширует пароль
    target.password = password;
    target.resetPasswordToken   = undefined;
    target.resetPasswordExpires = undefined;
    await target.save();
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

router.delete('/users/:id', admin, async (req, res) => {
  try {
    if (req.params.id === req.user._id.toString())
      return res.status(400).json({ error: 'Нельзя удалить себя' });
    const target = await User.findById(req.params.id);
    if (target?.role === 'owner')
      return res.status(403).json({ error: 'Нельзя удалить владельца' });
    await User.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /admin/users/:id/activity — статистика времени пользователя
router.get('/users/:id/activity', viewer, async (req, res) => {
  try {
    const userId = req.params.id;
    const now = new Date();
    const date7 = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const date30 = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const logs = await LoginLog.find({ userId }).sort({ date: -1 }).limit(90);
    const totalMinutes = logs.reduce((sum, l) => sum + (l.minutes || 0), 0);
    const last7DaysMin = logs.filter(l => l.date >= date7).reduce((sum, l) => sum + (l.minutes || 0), 0);
    const last30DaysMin = logs.filter(l => l.date >= date30).reduce((sum, l) => sum + (l.minutes || 0), 0);

    res.json({
      totalMinutes,
      last7DaysMin,
      last30DaysMin,
      days: logs.map(l => ({ date: l.date, minutes: l.minutes || 0 })),
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /admin/telegram-link — ссылка для привязки Telegram
router.get('/telegram-link', async (req, res) => {
  // Запасное имя — реального бота компании: со старым «MatkasymBot» ссылка вела в никуда,
  // если переменную окружения забыли задать.
  const botUsername = process.env.TELEGRAM_BOT_USERNAME || 'productmatrixmatkasym_bot';
  const link = `https://t.me/${botUsername}?start=${req.user._id}`;
  res.json({ link, connected: !!req.user.telegramChatId });
});

// DELETE /admin/telegram-unlink — отвязать Telegram
router.delete('/telegram-unlink', async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.user._id, { telegramChatId: '' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Custom categories (user-created) ─────────────────────────────────────

// GET /api/admin/custom-categories — list user-created categories
router.get('/custom-categories', async (req, res) => {
  try {
    const specs = await CategorySpec.find({ label: { $ne: '' } }, 'category label').lean();
    res.json(specs.map(s => ({ value: s.category, label: s.label })));
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// POST /api/admin/custom-categories — create a new category
router.post('/custom-categories', protect, editor, async (req, res) => {
  try {
    const { value, label } = req.body;
    if (!value || !label) return res.status(400).json({ error: 'value and label required' });
    await CategorySpec.findOneAndUpdate(
      { category: value },
      { $set: { label } },
      { upsert: true }
    );
    res.json({ value, label });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Переименование категории ───────────────────────────────────────────────
//
// Категория — свободная строка в каждом товаре, а не справочник: «Подушки и
// текстиль» существует ровно потому, что так записано у четырнадцати карточек.
// Поэтому переименование — это массовая правка товаров плюс два места, где имя
// категории хранится отдельно: порядок на витрине (SetLayout) и её
// характеристики (CategorySpec). Пропустить любое из них — потерять настройку.

// GET /categories/usage?name= — где категория используется. Нужен до правки:
// человек видит секцию одного сета, а имя может стоять у товаров половины
// каталога, и менять их все — решение, которое принимают с открытыми глазами.
router.get('/categories/usage', async (req, res) => {
  try {
    const name = String(req.query.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Нужно имя категории' });
    const rows = await Product.aggregate([
      { $match: { category: name } },
      { $group: { _id: { brand: '$brand', set: '$set' }, n: { $sum: 1 } } },
      { $sort: { n: -1 } },
    ]);
    res.json({
      total: rows.reduce((n, r) => n + r.n, 0),
      places: rows.map(r => ({ brand: r._id.brand || '', set: r._id.set || '', count: r.n })),
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

router.post('/categories/rename', editor, async (req, res) => {
  try {
    const from = String(req.body.from || '').trim();
    const to   = String(req.body.to   || '').trim();
    if (!from || !to) return res.status(400).json({ error: 'Нужны старое и новое имя категории' });
    if (from === to)  return res.json({ matched: 0, modified: 0, merged: false });

    // Имя уже занято — это не ошибка, а слияние: два написания одного и того
    // же («Коврики» и «коврики») чаще всего и переименовывают, чтобы свести.
    const merged = (await Product.countDocuments({ category: to })) > 0;

    const r = await Product.updateMany({ category: from }, { $set: { category: to } });

    // Порядок на витрине хранит имена категорий строкой. Правим в JS, а не
    // $set по позиции: при слиянии в списке появился бы дубль, а он делает
    // порядок неоднозначным.
    const layouts = await SetLayout.find({ $or: [{ categories: from }, { 'productOrder.category': from }] });
    for (const l of layouts) {
      l.categories = [...new Set((l.categories || []).map(c => (c === from ? to : c)))];
      const byCat = new Map();
      (l.productOrder || []).forEach(row => {
        const cat = row.category === from ? to : row.category;
        // При слиянии два списка товаров становятся одним: порядок целевой
        // категории идёт первым, за ним — то, чего в нём ещё не было.
        const names = byCat.get(cat) || [];
        byCat.set(cat, [...names, ...(row.names || []).filter(n => !names.includes(n))]);
      });
      l.productOrder = [...byCat].map(([category, names]) => ({ category, names }));
      await l.save();
    }

    // Характеристики категории: имя в CategorySpec уникально, поэтому при
    // слиянии старую запись убираем — набор полей берём у целевой.
    const target = await CategorySpec.findOne({ category: to });
    if (target) await CategorySpec.deleteOne({ category: from });
    else        await CategorySpec.updateOne({ category: from }, { $set: { category: to } });

    res.json({
      matched:  r.matchedCount  ?? r.n ?? 0,
      modified: r.modifiedCount ?? r.nModified ?? 0,
      layouts:  layouts.length,
      merged,
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Category custom specs ──────────────────────────────────────────────────

// GET /api/admin/category-specs/:category — get custom specs for a category
router.get('/category-specs/:category', protect, viewer, async (req, res) => {
  try {
    const doc = await CategorySpec.findOne({ category: req.params.category });
    res.json(doc?.customSpecs || []);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// POST /api/admin/category-specs/:category — add or update a custom spec
router.post('/category-specs/:category', protect, editor, async (req, res) => {
  try {
    const { key, type, options } = req.body;
    if (!key) return res.status(400).json({ error: 'key required' });

    const doc = await CategorySpec.findOneAndUpdate(
      { category: req.params.category },
      { $pull: { customSpecs: { key } } },
      { new: true, upsert: true }
    );
    doc.customSpecs.push({ key, type: type || 'text', options: options || [] });
    await doc.save();
    res.json(doc.customSpecs);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// DELETE /api/admin/category-specs/:category/:key — remove a custom spec
router.delete('/category-specs/:category/:key', protect, editor, async (req, res) => {
  try {
    const doc = await CategorySpec.findOneAndUpdate(
      { category: req.params.category },
      { $pull: { customSpecs: { key: req.params.key } } },
      { new: true }
    );
    res.json(doc?.customSpecs || []);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Frontmen ──────────────────────────────────────────────────────────────────

// GET /api/admin/frontmen?brand=xxx
router.get('/frontmen', protect, viewer, async (req, res) => {
  try {
    const q = req.query.brand ? { brand: req.query.brand } : {};
    const list = await Frontman.find(q).populate('userId', 'name email').sort({ order: 1, createdAt: 1 });
    res.json(list);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// POST /api/admin/frontmen
router.post('/frontmen', protect, editor, async (req, res) => {
  try {
    const fm = await Frontman.create(req.body);
    res.status(201).json(fm);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// PATCH /api/admin/frontmen/:id
router.patch('/frontmen/:id', protect, editor, async (req, res) => {
  try {
    const fm = await Frontman.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!fm) return res.status(404).json({ error: 'Не найден' });
    res.json(fm);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// DELETE /api/admin/frontmen/:id
router.delete('/frontmen/:id', protect, editor, async (req, res) => {
  try {
    await Frontman.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Suppliers (индивидуальные поставщики) ─────────────────────────────────────

router.get('/suppliers', protect, warehouse, async (req, res) => {
  try {
    const list = await Supplier.find().populate('products', 'name fullName images brand set').sort({ createdAt: -1 });
    res.json(list);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

router.post('/suppliers', protect, editor, async (req, res) => {
  try {
    const supplier = await Supplier.create(req.body);
    res.status(201).json(supplier);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

router.patch('/suppliers/:id', protect, editor, async (req, res) => {
  try {
    const supplier = await Supplier.findByIdAndUpdate(req.params.id, req.body, { new: true }).populate('products', 'name fullName images brand set');
    if (!supplier) return res.status(404).json({ error: 'Не найден' });
    res.json(supplier);
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

router.delete('/suppliers/:id', protect, editor, async (req, res) => {
  try {
    await Supplier.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Приём товара на склад (warehouse) ─────────────────────────────────────────
// POST /api/admin/products/:id/receive — принять товар "в пути" или "ожидает приёмки" на склад
router.post('/products/:id/receive', protect, canReceiveStock, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: 'Товар не найден' });

    const needsReceive = product.inTransit || product.pendingReceive;
    if (!needsReceive && product.inTransitQty === 0 && product.pendingReceiveQty === 0) {
      return res.status(400).json({ error: 'Товар не требует приёмки' });
    }

    const expectedQty = product.inTransitQty || product.pendingReceiveQty || 0;
    const { receivedQty, alertType, comment } = req.body;
    const actualQty = receivedQty ?? expectedQty;

    // Добавляем к остаткам, убираем статусы "в пути" и "ожидает приёмки"
    const fromStock = product.stock || 0;
    product.stock = (product.stock || 0) + actualQty;
    product.inStock = actualQty > 0;
    product.stockStatus = actualQty > 0 ? 'in_stock' : 'out_of_stock';
    product.inTransit = false;
    product.inTransitQty = 0;
    product.pendingReceive = false;
    product.pendingReceiveQty = 0;

    await product.save();

    // Логируем приём
    let note = `Принято на склад: ${actualQty} шт. (ожидалось ${expectedQty})`;
    if (alertType) note += ` — ${alertType}`;
    if (comment) note += `: ${comment}`;

    await StockLog.create({
      productId:   product._id,
      productName: product.fullName || product.name,
      sku:         product.sku || '',
      delta:       actualQty,
      fromStock,
      toStock:     product.stock,
      source:      'warehouse',
      note,
      changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
    });

    // Если есть проблема — создаём алерт для админа
    if (alertType && alertType !== 'ok') {
      await ReceiveAlert.create({
        product: product._id,
        productName: product.fullName || product.name,
        productSku: product.sku,
        expectedQty,
        receivedQty: actualQty,
        alertType,
        comment: comment || '',
        receivedBy: req.user._id,
        receivedByName: req.user.name,
      });
    }

    res.json({
      ok: true,
      message: `Принято ${actualQty} шт.`,
      product
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /api/admin/receive-alerts — уведомления о проблемах при приёме (для owner/editor)
router.get('/receive-alerts', protect, editor, async (req, res) => {
  try {
    const { status = 'pending' } = req.query;
    const filter = status === 'all' ? {} : { status };
    const alerts = await ReceiveAlert.find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json(alerts);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/receive-alerts/count — количество непросмотренных алертов
router.get('/receive-alerts/count', protect, editor, async (req, res) => {
  try {
    const count = await ReceiveAlert.countDocuments({ status: 'pending' });
    res.json({ count });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/admin/receive-alerts/:id — обновить статус алерта
router.put('/receive-alerts/:id', protect, editor, async (req, res) => {
  try {
    const { status, resolvedComment } = req.body;
    const alert = await ReceiveAlert.findByIdAndUpdate(
      req.params.id,
      {
        status,
        resolvedBy: req.user._id,
        resolvedAt: new Date(),
        resolvedComment: resolvedComment || '',
      },
      { new: true }
    );
    if (!alert) return res.status(404).json({ error: 'Не найдено' });
    res.json(alert);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/products/:id/add-stock — добавить остатки (для склада)
router.post('/products/:id/add-stock', protect, canReceiveStock, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: 'Товар не найден' });

    const { qty, comment } = req.body;
    if (!qty || qty <= 0) return res.status(400).json({ error: 'Укажите количество' });

    const oldStock = product.stock || 0;
    product.stock = oldStock + qty;
    product.inStock = true;
    product.stockStatus = 'in_stock';

    await product.save();

    // Логируем добавление
    await StockLog.create({
      productId:   product._id,
      productName: product.fullName || product.name,
      sku:         product.sku || '',
      delta:       qty,
      fromStock:   oldStock,
      toStock:     product.stock,
      source:      'warehouse',
      note:        comment || `Добавлено ${qty} шт. пользователем ${req.user.name}`,
      changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
    });

    res.json({
      ok: true,
      message: `Добавлено ${qty} шт.`,
      product
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /api/admin/products/in-transit — товары в пути (для склада)
router.get('/products/in-transit', protect, warehouse, async (req, res) => {
  try {
    const products = await Product.find({
      $or: [
        { inTransit: true },
        { inTransitQty: { $gt: 0 } }
      ]
    }).select('name fullName sku images inTransitQty supplier set brand').sort({ updatedAt: -1 });
    res.json(products);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /api/admin/products/pending-receive-count — количество товаров, ожидающих приёмки
router.get('/products/pending-receive-count', protect, async (req, res) => {
  try {
    const count = await Product.countDocuments({
      $or: [{ pendingReceive: true }, { inTransit: true }]
    });
    res.json({ count });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Catalog PDF (server-side, Cyrillic support) ───────────────────────────────
// POST /api/admin/pdf/catalog
router.post('/pdf/catalog', protect, viewer, async (req, res) => {
  try {
    const PDFDocument = require('pdfkit');
    const { products, priceMode, setTitle, brandLabel, accent } = req.body;

    const fontReg  = path.join(FONTS_DIR, 'Roboto-Regular.ttf');
    const fontBold = path.join(FONTS_DIR, 'Roboto-Bold.ttf');
    const fontMed  = path.join(FONTS_DIR, 'Roboto-Medium.ttf');

    const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `${brandLabel} · ${setTitle}` } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(brandLabel)}_${encodeURIComponent(setTitle)}.pdf"`);
    doc.pipe(res);

    // Parse accent hex → r,g,b
    const hex = (accent || '#333333').replace('#', '');
    const aR = parseInt(hex.substring(0,2),16), aG = parseInt(hex.substring(2,4),16), aB = parseInt(hex.substring(4,6),16);

    const PAGE_W = 595.28, PAGE_H = 841.89;
    const MARGIN = 30;
    const COL_W  = PAGE_W - MARGIN * 2;

    // ── Header bar ──
    doc.rect(0, 0, PAGE_W, 46).fill([aR, aG, aB]);
    doc.font(fontBold).fontSize(15).fillColor('white')
       .text(`${brandLabel} · ${setTitle}`, MARGIN, 16, { lineBreak: false });
    if (priceMode !== 'none') {
      const modeLabel = { retail:'Розничные цены', wholesale:'Оптовые цены', dealer:'Дилерские цены' }[priceMode] || '';
      doc.font(fontReg).fontSize(9).fillColor('rgba(255,255,255,0.85)')
         .text(modeLabel, 0, 18, { width: PAGE_W - MARGIN, align: 'right', lineBreak: false });
    }

    // ── Column headers ──
    const COL = buildCols(priceMode, COL_W);
    let y = 60;
    doc.rect(MARGIN, y, COL_W, 22).fill([aR, aG, aB]);
    doc.fillColor('white').font(fontMed).fontSize(8);
    drawRow(doc, MARGIN, y + 7, COL, ['#', 'Название', 'SKU', 'Характеристики', ...(priceMode !== 'none' ? ['Цена'] : []), 'Наличие']);
    y += 22;

    // ── Rows ──
    let rowIdx = 0;
    for (const p of products) {
      const price = getPrice(p, priceMode);
      const specs = (p.specs || []).slice(0, 4).map(s => `${s.key}: ${s.value}`).join('\n');
      const stock = p.inStock ? 'Есть' : 'Нет';
      const cells = [
        String(rowIdx + 1),
        p.fullName || p.name || '—',
        p.sku || '—',
        specs || '—',
        ...(priceMode !== 'none' ? [price > 0 ? `${price.toLocaleString('ru')} ${signOf(p)}` : '—'] : []),
        stock,
      ];

      // measure row height
      const rowH = measureRowHeight(doc, fontReg, COL, cells, 8, 5);

      if (y + rowH > PAGE_H - 30) {
        doc.addPage({ size: 'A4', margin: 0 });
        y = 30;
        // repeat header
        doc.rect(MARGIN, y, COL_W, 20).fill([aR, aG, aB]);
        doc.fillColor('white').font(fontMed).fontSize(8);
        drawRow(doc, MARGIN, y + 6, COL, ['#', 'Название', 'SKU', 'Характеристики', ...(priceMode !== 'none' ? ['Цена'] : []), 'Наличие']);
        y += 20;
      }

      const bg = rowIdx % 2 === 0 ? [255,255,255] : [248,249,252];
      doc.rect(MARGIN, y, COL_W, rowH).fill(bg);

      // subtle border
      doc.rect(MARGIN, y, COL_W, rowH).stroke([220,220,228]);

      doc.fillColor([30,30,30]).font(fontReg).fontSize(8);
      drawRow(doc, MARGIN, y + 5, COL, cells);

      y += rowH;
      rowIdx++;
    }

    // ── Footer ──
    doc.font(fontReg).fontSize(7).fillColor([180,180,180])
       .text(`MATKASYM · ${brandLabel} · ${setTitle}`, MARGIN, PAGE_H - 20, { width: COL_W, align: 'center' });

    doc.end();
  } catch (e) {
    console.error('PDF error:', e);
    if (!res.headersSent) res.status(500).json({ error: mongoErr(e) });
  }
});

// ── helpers ──────────────────────────────────────────────────────────────────
function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? require('https') : require('http');
    lib.get(url, (r) => {
      const chunks = [];
      r.on('data', c => chunks.push(c));
      r.on('end',  () => resolve(Buffer.concat(chunks)));
      r.on('error', reject);
    }).on('error', reject);
  });
}

// ── DOWNLOAD TECH SHEET FILE ─────────────────────────────────────────────────
// GET /api/admin/products/:id/techsheet/:fileIdx — проксирует скачивание файла техлиста
// Cloudinary блокирует прямой доступ к PDF (strict transformations), поэтому
// скачиваем через generate_archive API → ZIP → извлекаем PDF.
router.get('/products/:id/techsheet/:fileIdx', protect, viewer, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).select('techSheet name').lean();
    if (!product) return res.status(404).json({ error: 'Товар не найден' });
    const files = product.techSheet?.files || [];
    const idx = Number(req.params.fileIdx);
    if (idx < 0 || idx >= files.length) return res.status(404).json({ error: 'Файл не найден' });
    const file = files[idx];
    // Файл уже в R2 — открывается напрямую, никакого архива не нужно
    if (require('../lib/storage').isOurUrl(file.url)) return res.redirect(file.url);

    // Извлекаем public_id из Cloudinary URL
    const urlMatch = file.url.match(/\/upload\/(?:v\d+\/)?(.+)$/);
    const isRaw = file.url.includes('/raw/upload/');
    const publicId = urlMatch ? urlMatch[1].replace(/\.\w+$/, '') : null;

    if (!publicId) return res.status(400).json({ error: 'Невозможно определить файл' });

    // Скачиваем через generate_archive (ZIP), затем извлекаем PDF
    const archiveUrl = cloudinary.utils.download_archive_url({
      public_ids: [publicId],
      resource_type: isRaw ? 'raw' : 'image',
      flatten_folders: true,
    });

    const zipBuf = await new Promise((resolve, reject) => {
      require('https').get(archiveUrl, r => {
        if (r.statusCode !== 200) return reject(new Error(`Cloudinary archive: HTTP ${r.statusCode}`));
        const chunks = [];
        r.on('data', c => chunks.push(c));
        r.on('end', () => resolve(Buffer.concat(chunks)));
        r.on('error', reject);
      }).on('error', reject);
    });

    // Извлекаем первый файл из ZIP
    const AdmZip = require('adm-zip');
    const zip = new AdmZip(zipBuf);
    const entries = zip.getEntries();
    const pdfEntry = entries.find(e => !e.isDirectory);
    if (!pdfEntry) return res.status(404).json({ error: 'PDF не найден в архиве' });

    const pdfBuf = pdfEntry.getData();
    const filename = file.name || 'techsheet.pdf';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(pdfBuf);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── TZ PDF ───────────────────────────────────────────────────────────────────
// GET /api/admin/pdf/tz/:id/:type  (type = 'development' | 'improvement')
router.get('/pdf/tz/:id/:type', protect, viewer, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: 'Не найден' });

    const type = req.params.type;
    if (type !== 'development' && type !== 'improvement')
      return res.status(400).json({ error: 'Неверный тип ТЗ' });

    const PDFDocument = require('pdfkit');
    const QRCode     = require('qrcode');
    const fontReg  = path.join(FONTS_DIR, 'Roboto-Regular.ttf');
    const fontBold = path.join(FONTS_DIR, 'Roboto-Bold.ttf');
    const fontMed  = path.join(FONTS_DIR, 'Roboto-Medium.ttf');
    const logoPath = path.join(__dirname, '../../client/public/logos/logo-main.png');

    const isdev    = type === 'development';
    const tzData   = isdev ? (product.developmentTZ || {}) : (product.improvementTZ || {});
    const title    = isdev ? 'ТЕХНИЧЕСКОЕ ЗАДАНИЕ' : 'УЛУЧШЕНИЕ ПРОДУКТА';
    const accent   = isdev ? [124, 58, 237] : [196, 122, 0];
    const statusLb = isdev ? 'В разработке' : 'На улучшении';
    const filename = `${isdev ? 'ТЗ_разработка' : 'ТЗ_улучшение'}_${(product.name || product._id).replace(/[^a-zA-Zа-яА-Я0-9]/g, '_')}.pdf`;

    // Pre-fetch: product image + QR + attached image files (parallel)
    const productImgUrl = (product.images || [])[0];
    const qrText = `matkasym-site — ${product.fullName || product.name} — ${product._id}`;

    const isImageUrl = (url) => /\.(jpe?g|png|webp|gif|bmp|tiff?)(\?|$)/i.test(url) || url.includes('cloudinary.com');

    const attachedFiles = tzData.files || [];
    const attachedImgUrls = attachedFiles.filter(f => isImageUrl(f.url));
    const attachedOtherFiles = attachedFiles.filter(f => !isImageUrl(f.url));

    const [imgBuf, qrBuf, ...attachedImgBufs] = await Promise.all([
      productImgUrl ? fetchBuffer(productImgUrl).catch(() => null) : Promise.resolve(null),
      QRCode.toBuffer(qrText, { errorCorrectionLevel: 'M', margin: 1, width: 80,
        color: { dark: '#546e7a', light: '#ffffff' } }).catch(() => null),
      ...attachedImgUrls.map(f => fetchBuffer(f.url).catch(() => null)),
    ]);

    const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: filename.replace('.pdf', '') } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    doc.pipe(res);

    const PAGE_W = 595.28, PAGE_H = 841.89;
    const BX = 22, BY = 22;
    const BW = PAGE_W - BX * 2, BH = PAGE_H - BY * 2;
    const CX = BX + 20;
    const fullCW = BW - 40;
    const PHOTO_SIZE = 90;

    // Border
    doc.roundedRect(BX, BY, BW, BH, 14).strokeColor('#b0bec5').lineWidth(0.8).stroke();

    // Logo top-left
    if (fs.existsSync(logoPath)) {
      doc.image(logoPath, CX, BY + 14, { height: 26 });
    } else {
      doc.font(fontBold).fontSize(13).fillColor([225, 5, 35]).text('MATKASYM', CX, BY + 18);
    }

    // Header separator (full width — drawn BEFORE photo so photo is on top)
    doc.moveTo(BX + 1, BY + 52).lineTo(BX + BW - 1, BY + 52).strokeColor('#dde3ea').lineWidth(0.5).stroke();

    // Product photo top-right — drawn AFTER separator so it covers the line
    if (imgBuf) {
      const photoX = BX + BW - PHOTO_SIZE - 16;
      const photoY = BY + 8;
      try { doc.image(imgBuf, photoX, photoY, { fit: [PHOTO_SIZE, PHOTO_SIZE] }); } catch (_) {}
    }

    // Title block (text column narrowed to avoid photo)
    const CW = imgBuf ? fullCW - PHOTO_SIZE - 16 : fullCW;
    let y = BY + 68;
    doc.font(fontBold).fontSize(15).fillColor(accent).text(title, CX, y, { width: CW });
    y += 22;

    doc.font(fontBold).fontSize(12).fillColor('#111111')
      .text(product.fullName || product.name, CX, y, { width: CW });
    y += 18;

    const meta = [
      `Статус: ${statusLb}`,
      product.sku ? `SKU: ${product.sku}` : null,
      product.category ? `Категория: ${product.category}` : null,
      `Дата: ${new Date().toLocaleDateString('ru', { day: '2-digit', month: '2-digit', year: 'numeric' })}`,
    ].filter(Boolean).join('   ·   ');

    doc.font(fontReg).fontSize(8.5).fillColor('#607080').text(meta, CX, y, { width: CW });

    // Move y below the photo if it's taller than the text block
    const photoBottom = imgBuf ? (BY + 8 + PHOTO_SIZE + 10) : 0;
    y = Math.max(BY + 68 + 22 + 18 + 20, photoBottom);

    doc.moveTo(CX, y).lineTo(CX + fullCW, y).strokeColor('#dde3ea').lineWidth(0.5).stroke();
    y += 16;

    if (isdev && product.developmentStage) {
      doc.font(fontMed).fontSize(8.5).fillColor(accent)
        .text(`ЭТАП: ${product.developmentStage.toUpperCase()}`, CX, y, { width: fullCW });
      y += 18;
    }

    const drawSection = (label, text) => {
      doc.font(fontMed).fontSize(9).fillColor('#333333').text(label, CX, y, { width: fullCW });
      y += 14;
      const t = text || '—';
      doc.font(fontReg).fontSize(10).fillColor('#1a1a1a')
        .text(t, CX + 4, y, { width: fullCW - 4, lineGap: 2 });
      y += doc.heightOfString(t, { width: fullCW - 4, lineGap: 2 }) + 18;
    };

    if (isdev) {
      drawSection('ОПИСАНИЕ ТЕХНИЧЕСКОГО ЗАДАНИЯ:', tzData.description);
    } else {
      drawSection('В ЧЕМ ПРОБЛЕМА?', tzData.problem);
      drawSection('ВОЗМОЖНОЕ РЕШЕНИЕ:', tzData.solution);
    }

    // Attached files section
    if (attachedFiles.length > 0) {
      doc.moveTo(CX, y).lineTo(CX + fullCW, y).strokeColor('#dde3ea').lineWidth(0.5).stroke();
      y += 14;
      doc.font(fontMed).fontSize(9).fillColor('#333333').text('ПРИКРЕПЛЁННЫЕ ФАЙЛЫ:', CX, y);
      y += 16;

      // Non-image files — text list
      for (const f of attachedOtherFiles) {
        doc.font(fontReg).fontSize(9).fillColor('#3b5bdb')
          .text(`• ${f.name}`, CX + 8, y, { width: fullCW - 8, lineBreak: false, ellipsis: true });
        y += 13;
      }

      // Image files — rendered as thumbnails in a row
      if (attachedImgBufs.length > 0) {
        const THUMB = 110;
        const GAP   = 10;
        let imgX = CX + 8;
        let rowStartY = y + (attachedOtherFiles.length > 0 ? 8 : 0);

        for (let i = 0; i < attachedImgBufs.length; i++) {
          const buf = attachedImgBufs[i];
          if (!buf) continue;

          // New row if needed
          if (imgX + THUMB > CX + fullCW - 8) {
            imgX = CX + 8;
            rowStartY += THUMB + GAP + 14;
          }

          try {
            doc.image(buf, imgX, rowStartY, { fit: [THUMB, THUMB] });
            // filename caption
            doc.font(fontReg).fontSize(7).fillColor('#607080')
              .text(attachedImgUrls[i]?.name || '', imgX, rowStartY + THUMB + 2, { width: THUMB, align: 'center', lineBreak: false, ellipsis: true });
          } catch (_) {}

          imgX += THUMB + GAP;
        }
        y = rowStartY + THUMB + 20;
      }
    }

    // Footer: "20>27" + QR code bottom-right
    const QR_SIZE = 52;
    const footerY = PAGE_H - BY - QR_SIZE - 10;
    const footerX = PAGE_W - BX - QR_SIZE - 16;

    // QR code
    if (qrBuf) {
      try { doc.image(qrBuf, footerX, footerY + 6, { width: QR_SIZE, height: QR_SIZE }); } catch (_) {}
    }

    // "20>27" text above QR
    doc.font(fontBold).fontSize(16).fillColor('#90a4ae')
      .text('20', footerX, footerY - 22, { lineBreak: false });
    doc.fillColor([225, 5, 35]).text('›', footerX + 24, footerY - 23, { lineBreak: false });
    doc.fillColor('#1a1a1a').text('27', footerX + 34, footerY - 22, { lineBreak: false });

    doc.end();
  } catch (e) {
    console.error('TZ PDF error:', e);
    if (!res.headersSent) res.status(500).json({ error: mongoErr(e) });
  }
});

const mongoose = require('mongoose');
function isValidId(id) {
  return id && id !== 'undefined' && id !== 'null' && mongoose.Types.ObjectId.isValid(id);
}

function mongoErr(e) {
  const m = e.message || '';
  if (m.includes('Cast to ObjectId failed'))
    return 'Неверный идентификатор записи';
  if (m.includes('E11000') || m.includes('duplicate key'))
    return 'Запись с таким значением уже существует';
  if (/validation failed/i.test(m)) {
    const fields = Object.values(e.errors || {}).map(v => v.message).filter(Boolean);
    return fields.length ? `Ошибка заполнения: ${fields.join('; ')}` : 'Ошибка валидации данных';
  }
  if (m.includes('required'))
    return 'Не заполнено обязательное поле';
  if (m.includes('ENOENT') || m.includes('EACCES'))
    return 'Ошибка доступа к файлу на сервере';
  return 'Внутренняя ошибка сервера';
}

function buildCols(priceMode, totalW) {
  // [key, width, align]
  const base = [
    { w: 18,  align: 'center' },  // #
    { w: 130, align: 'left'   },  // Название
    { w: 65,  align: 'left'   },  // SKU
  ];
  if (priceMode !== 'none') {
    base.push({ w: totalW - 18 - 130 - 65 - 55 - 38, align: 'left'  }); // specs
    base.push({ w: 55, align: 'right'  }); // price
  } else {
    base.push({ w: totalW - 18 - 130 - 65 - 38, align: 'left' }); // specs
  }
  base.push({ w: 38, align: 'center' }); // наличие
  return base;
}

function drawRow(doc, startX, y, cols, cells) {
  let x = startX + 4;
  for (let i = 0; i < cols.length; i++) {
    const col  = cols[i];
    const text = String(cells[i] || '');
    doc.text(text, x, y, { width: col.w - 6, align: col.align, lineBreak: false, ellipsis: true });
    x += col.w;
  }
}

function measureRowHeight(doc, font, cols, cells, fontSize, padding) {
  doc.font(font).fontSize(fontSize);
  let maxH = 0;
  for (let i = 0; i < cols.length; i++) {
    const h = doc.heightOfString(String(cells[i] || ''), { width: cols[i].w - 6 });
    if (h > maxH) maxH = h;
  }
  return Math.max(maxH + padding * 2, 20);
}

function getPrice(p, mode) {
  if (mode === 'retail')    return p.price;
  if (mode === 'wholesale') return p.priceWholesale;
  if (mode === 'dealer')    return p.priceDealer;
  return null;
}

// ── UPLOAD STOCK EXCEL FROM ADMIN PANEL ─────────────────────────────────────
const multer = require('multer');
const xlsx   = require('xlsx');
const sharp  = require('sharp');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } }); // 50 MB per batch

// POST /api/admin/upload-image — загрузить одно изображение (для новостей и т.п.)
router.post('/upload-image', editor, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Файл не загружен' });
    res.json({ url: await media.saveImage(req.file.buffer, { folder: 'news' }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/media — загрузка фото и файлов в R2 (замена виджета Cloudinary).
// multipart: files[] (до 20), folder — products | reviews | requests | launches | tz | tech-requests …
// Ответ: { files: [{ url, kind: 'image'|'file', name }] }. Картинки нарезаются в 4 размера (lib/media.js).
router.post('/media', upload.array('files', 20), async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: 'Файлы не загружены' });
  try {
    const folder = String(req.body.folder || 'products');
    const files = [];
    for (const f of req.files) {   // по одному: на Render 512 МБ, sharp на нескольких фото с телефона сразу — риск
      const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
      const r = await media.saveUpload(f.buffer, name, f.mimetype, { folder });
      files.push({ ...r, name });
    }
    res.json({ files });
  } catch (e) {
    console.error('[media]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /api/admin/upload-stock?base=makein|matkasym|qtop[&dryRun=1|&confirm=1]  (multipart: field "file")
// Разбор и запись — в lib/stockSync.js: тот же код обслуживает файл, присланный боту.
//
// Сначала всегда предпросмотр (dryRun=1): сколько изменится, обнулится, вырастет,
// какие строки новые и с какими старыми карточками их связать. Записываем только
// с confirm=1 — после того как человек посмотрел на цифры. Перед записью
// сохраняется снимок (StockBackup) — по нему работает «Откатить последнюю загрузку».
router.post('/upload-stock', editor, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Файл не загружен' });

  const baseKey = String(req.query.base || 'makein');
  if (!isBaseKey(baseKey)) return res.status(400).json({ error: `Неизвестная база 1С: ${baseKey}` });

  const dryRun = req.query.dryRun === '1';
  if (!dryRun && req.query.confirm !== '1') {
    return res.status(400).json({ error: 'Сначала предпросмотр: загрузка применяется только после подтверждения' });
  }
  // Решения из предпросмотра: { links: [{ id, line, name }], keepIds: [id] }
  let decisions = {};
  if (req.body?.decisions) {
    try { decisions = JSON.parse(req.body.decisions) || {}; }
    catch { return res.status(400).json({ error: 'Не разобрал решения из предпросмотра — загрузите файл заново' }); }
  }
  try {
    res.json(await applyStockUpload(req.file.buffer, baseKey, req.user, {
      notifyTelegram: !dryRun, dryRun, fileName: req.file.originalname || '',
      links:   Array.isArray(decisions.links)   ? decisions.links   : [],
      keepIds: Array.isArray(decisions.keepIds) ? decisions.keepIds : [],
    }));
  } catch (e) {
    res.status(500).json({ error: 'Ошибка обработки файла: ' + e.message });
  }
});

// GET /api/admin/stock-backups — последние снимки перед загрузками остатков
router.get('/stock-backups', editor, async (req, res) => {
  try {
    const list = await lastBackups(Math.min(Number(req.query.limit) || 10, 30));
    res.json(list.map(b => ({ ...b, baseLabel: BASES[b.base]?.label || b.base })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/stock-backups/:id/restore — вернуть всё, как было до этой загрузки
router.post('/stock-backups/:id/restore', editor, async (req, res) => {
  try {
    // Откатываем только последнюю неоткаченную загрузку базы: после неё могли
    // прийти другие, и снимок постарше затёр бы их остатки.
    const b = await StockBackup.findById(req.params.id, 'base createdAt restoredAt').lean();
    if (!b) return res.status(404).json({ error: 'Снимок не найден' });
    const newer = await StockBackup.countDocuments({ base: b.base, restoredAt: null, createdAt: { $gt: b.createdAt } });
    if (newer) return res.status(409).json({ error: 'После этой загрузки были другие — сначала откатите их' });
    res.json(await restoreBackup(req.params.id, req.user));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// POST /api/admin/undo-stock-upload — откатить последнюю загрузку остатков базы по снимку
router.post('/undo-stock-upload', editor, async (req, res) => {
  const { base } = req.body;
  if (!base || !isBaseKey(base)) return res.status(400).json({ error: 'Укажите базу' });
  try {
    const b = await StockBackup.findOne({ base, restoredAt: null }, '_id').sort({ createdAt: -1 }).lean();
    if (!b) return res.status(404).json({ error: 'Нет снимка для отката: снимки делаются с 16.12.2026' });
    const r = await restoreBackup(b._id, req.user);
    res.json({ success: true, ...r });
  } catch (e) {
    console.error('[undo-stock] error:', e);
    res.status(500).json({ error: 'Ошибка отката: ' + e.message });
  }
});

// POST /api/admin/link-stock-item — строка выгрузки, которой нет в каталоге, это
// старая карточка под другим именем. Запоминаем имя 1С на карточке (по нему
// следующая загрузка её найдёт) и кладём остаток. Фото, цена и описание — старые.
// body: { base, productId, name, stock, buffer?, code? } — code запоминаем как связь
router.post('/link-stock-item', editor, async (req, res) => {
  try {
    const { base, productId, name, stock, code } = req.body || {};
    if (!isBaseKey(base)) return res.status(400).json({ error: `Неизвестная база 1С: ${base}` });
    const clean = String(name || '').trim();
    if (!clean) return res.status(400).json({ error: 'Не передано имя из 1С' });
    const p = await Product.findById(productId);
    if (!p) return res.status(404).json({ error: 'Карточка не найдена' });

    if (code) {
      const err = await assignCode(p, base, code);
      if (err) return res.status(409).json({ error: err });
    }
    const label = BASES[base].label || base;
    const obj = v => (v ? (v.toObject?.() || v) : {});
    p.nameByBase    = { makein: '', matkasym: '', tubes: '', qtop: '', ...obj(p.nameByBase), [base]: clean };
    // Имя базы и карточки расходятся сознательно — в «названы иначе» не показывать
    p.nameAckByBase = { makein: '', matkasym: '', tubes: '', qtop: '', ...obj(p.nameAckByBase), [base]: clean };
    p.inBase        = { ...obj(p.inBase), [base]: true };

    const qty = Math.max(0, Math.floor(Number(stock) || 0));
    const byBase = { makein: 0, matkasym: 0, tubes: 0, qtop: 0, ...obj(p.stockByBase), [base]: qty };
    const fromStock = p.stock || 0;
    const total = STOCK_SUM_BASES.reduce((n, k) => n + (byBase[k] || 0), 0);
    p.stockByBase = byBase;
    p.stock       = total;
    p.inStock     = total > 0;
    p.stockStatus = total > 0 ? 'in_stock' : 'out_of_stock';
    await p.save();

    if (total !== fromStock) {
      await StockLog.create({
        productId: p._id, productName: p.fullName || p.name || '', sku: p.sku || '',
        delta: total - fromStock, fromStock, toStock: total,
        source: 'manual', base, note: `связана со строкой 1С «${clean}»`,
        changedBy: { id: req.user._id, name: req.user.name, email: req.user.email },
      });
    }
    await ChangeLog.create({
      productId: p._id, productName: p.fullName || p.name || '',
      changes: [{ field: `Имя номенклатуры (${label})`, from: '', to: clean },
        ...(code ? [{ field: `Код 1С (${label})`, from: '', to: p.codeByBase[base] }] : [])],
      changedBy: { id: req.user._id, name: req.user.name, email: req.user.email },
    }).catch(() => {});
    res.json({ ok: true, id: String(p._id), name: p.fullName, stock: total });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/confirm-stock-items — создать товары, найденные в выгрузке остатков
// body: { base, items: [{ name, stock, buffer, code?, brand?, set? }] }
// Вызывается после upload-stock, когда пользователь отметил, что из newItems реально товар.
router.post('/confirm-stock-items', editor, async (req, res) => {
  const { base, items } = req.body;
  if (!isBaseKey(base)) return res.status(400).json({ error: `Неизвестная база 1С: ${base}` });
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Нет товаров для добавления' });
  // Сет обязателен. Без него карточка попадает в «Без сета» — раздел, куда никто
  // не заходит: так за месяцы накопилось полторы сотни товаров, у половины с
  // остатком на складе. Проверяем и здесь, а не только в форме: поля «сет» в ней
  // раньше вовсе не было, и товары создавались пустыми.
  if (items.some(i => !String(i.set || '').trim())) {
    return res.status(400).json({ error: 'У товара не указан сет — без него он потеряется в каталоге' });
  }

  try {
    // Не создаём дубли: товар мог появиться между загрузкой и подтверждением
    const existing = await Product.find({}, 'fullName name').lean();
    const known = new Set(existing.flatMap(p => [normName(p.fullName || ''), normName(p.name || '')]));

    const isKG   = BASES[base].country === 'KG';
    const created = [], logDocs = [], skipped = [];
    for (const item of items) {
      // Единицу измерения режем только там, где она есть (Matkasym): иначе
      // «Локтевой дозатор 1,4» превратится в «Локтевой дозатор 1».
      const rawName = String(item.name || '').trim();
      const name    = BASES[base].trimUnit ? stripUnit(rawName) : rawName;
      if (!name) continue;
      if (known.has(normName(name))) { skipped.push(name); continue; }

      const stock = Math.max(0, Math.floor(Number(item.stock) || 0));
      const code  = String(item.code || '').trim();
      try {
        if (code && await Product.exists({ [`codeByBase.${base}`]: code })) {
          skipped.push(`${name} (код ${code} уже у другой карточки)`); continue;
        }
        const p = await Product.create({
          name, fullName: name,
          brand:    String(item.brand || 'matkasym-home'),
          set:      String(item.set || ''),
          price: 0, category: 'other',
          // Остаток кладём в ту базу, откуда пришёл. stock — только Кыргызстан.
          stock:        isKG ? stock : 0,
          inStock:      isKG ? stock > 0 : false,
          stockStatus:  isKG && stock > 0 ? 'in_stock' : 'out_of_stock',
          stockByBase:  { [base]: stock },
          inBase:       { [base]: true },
          // Связь с 1С — сразу: иначе карточку, переименованную на сайте до
          // следующей загрузки, выгрузка уже не нашла бы
          nameByBase:   { [base]: rawName },
          ...(code ? { codeByBase: { [base]: code } } : {}),
          bufferStock:  Math.max(0, Math.floor(Number(item.buffer) || 0)),
          productStatus: 'for_sale',
        });
        created.push({ id: p._id, name: p.fullName });
        logDocs.push({
          action: 'added', productId: p._id, productName: p.fullName,
          sku: '', brand: p.brand, source: 'sync_1c',
          changedBy: req.user ? { id: req.user._id, name: req.user.name, email: req.user.email } : {},
        });
        known.add(normName(name));
      } catch (e) { skipped.push(`${name} (${e.message})`); }
    }
    if (logDocs.length) await ProductLog.insertMany(logDocs, { ordered: false });
    // Заведённые карточки — к снимку этой загрузки: откат удалит их, пока они пустые
    if (req.body.backupId && created.length) {
      await StockBackup.updateOne({ _id: req.body.backupId },
        { $addToSet: { createdIds: { $each: created.map(c => c.id) } } }).catch(() => {});
    }

    console.log(`[confirm-stock-items] base=${base} added=${created.length} skipped=${skipped.length}`);
    res.json({ added: created.length, skipped: skipped.length, created });
  } catch (e) { res.status(500).json({ error: 'Ошибка создания товаров: ' + e.message }); }
});

// ── PREVIEW NOMENCLATURE FROM 1С (no DB writes) ──────────────────────────────
// POST /api/admin/preview-nomenclature  (multipart: field "file")
router.post('/preview-nomenclature', editor, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Файл не загружен' });
  try {
    const wb   = xlsx.read(req.file.buffer, { type: 'buffer', cellStyles: true });
    const ws   = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });

    // Auto-detect columns
    let colOsn = 4, colKomm = 19, dataStart = 7;
    for (let ri = 5; ri <= 10; ri++) {
      const hr = rows[ri] || [];
      for (let c = 0; c < hr.length; c++) {
        const cell = String(hr[c] || '').toLowerCase();
        if (cell.includes('основной'))     colOsn  = c;
        if (/ком+ерческ/i.test(cell)) colKomm = c;   // в 1С бывает «Комерческий»
      }
    }
    for (let ri = 6; ri <= 12; ri++) {
      if (String((rows[ri] || [])[colOsn] || '').toLowerCase().includes('остаток')) {
        dataStart = ri + 1;
        break;
      }
    }

    function detectBrand(name) {
      const n = name.toLowerCase();
      if (n.includes('shaar') || n.includes('шаар')) return 'matkasym-shaar';
      if (n.includes('kyzmat') || n.includes('кызмат')) return 'matkasym-kyzmat';
      return 'matkasym-home';
    }

    // Check if row is a group by yellow background color (F8F2D8)
    // rows[i] corresponds to Excel A(i+2) because A1 is empty
    function isYellowRow(rowIndex) {
      const cellAddr = 'A' + (rowIndex + 2);
      const cell = ws[cellAddr];
      if (!cell || !cell.s) return false;
      const fgColor = cell.s.fgColor?.rgb || '';
      return fgColor === 'F8F2D8';
    }

    // Parse all non-empty rows (skip yellow rows = groups)
    const excelMap = new Map();
    for (let i = dataStart; i < rows.length; i++) {
      const row  = rows[i];
      const name = String(row[0] || '').trim();
      if (!name || isYellowRow(i)) continue;
      const osn     = toInt(row[colOsn]);
      const kommRaw = Number(row[colKomm]);
      const komm    = (!isNaN(kommRaw) && Number.isInteger(kommRaw)) ? Math.max(0, kommRaw) : 0;
      excelMap.set(normName(name), { name, stock: osn + komm, brand: detectBrand(name) });
    }

    // Find names not already in DB
    const existing    = await Product.find({}, 'fullName name').lean();
    const existingSet = new Set(existing.map(p => normName(p.fullName || p.name || '')));

    const items = [];
    for (const [normed, data] of excelMap) {
      if (!existingSet.has(normed)) items.push(data);
    }

    res.json({ items, total: excelMap.size });
  } catch (e) { res.status(500).json({ error: 'Ошибка обработки файла: ' + e.message }); }
});

// ── CONFIRM NOMENCLATURE (create selected items) ──────────────────────────────
// POST /api/admin/confirm-nomenclature  body: { items: [{name, stock, brand}] }
router.post('/confirm-nomenclature', editor, async (req, res) => {
  const { items } = req.body;
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Нет товаров для добавления' });
  try {
    const created  = [];
    const logDocs  = [];
    for (const item of items) {
      const name    = String(item.name  || '').trim();
      const stock   = Number(item.stock || 0);
      const brand   = String(item.brand || 'matkasym-home');
      if (!name) continue;
      const inStock = stock > 0;
      try {
        const p = await Product.create({
          name, fullName: name, brand,
          price: 0, category: 'other',
          stock, inStock,
          stockStatus:   inStock ? 'in_stock' : 'out_of_stock',
          productStatus: 'for_sale',
        });
        created.push(p);
        logDocs.push({
          action: 'added', productId: p._id, productName: p.fullName,
          sku: '', brand, source: 'sync_1c',
          changedBy: req.user ? { id: req.user._id, name: req.user.name, email: req.user.email } : {},
        });
      } catch (_) {}
    }
    if (logDocs.length) await ProductLog.insertMany(logDocs, { ordered: false });
    res.json({ added: created.length });
  } catch (e) { res.status(500).json({ error: 'Ошибка создания товаров: ' + e.message }); }
});

// ── UPLOAD PRICE LIST ────────────────────────────────────────────────────────
// POST /api/admin/upload-prices?base=makein|matkasym|qtop&type=retail|wholesale|dealer|cost|export
// У каждой базы свой прайс: пишем в pricesByBase[base][type]. Цена «своей» базы товара
// дополнительно дублируется в price/priceWholesale/... — на них завязан остальной сайт:
// карточки, каталог, PDF, посты и буферный запас читают старое поле, а не pricesByBase.
// Своя база — по бренду: SHAAR продаётся по прайсам Matkasym, HOME — по прайсам Make-in
// (writesShowcasePrice в lib/stockBases.js). Прайс Q-top старое поле не трогает
// никогда: он в тенге, а витрина читает его как сомы.
router.post('/upload-prices', editor, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Файл не загружен' });

  const type    = req.query.type || 'retail';
  const baseKey = String(req.query.base || 'makein');
  if (!isBaseKey(baseKey))  return res.status(400).json({ error: `Неизвестная база 1С: ${baseKey}` });
  if (!isPriceType(type))   return res.status(400).json({ error: 'Неверный тип цены' });
  if (!BASES[baseKey].priceTypes.includes(type)) {
    return res.status(400).json({ error: `У базы «${BASES[baseKey].label}» нет цены «${PRICE_TYPES[type].label}»` });
  }

  const path  = `pricesByBase.${baseKey}.${type}`;
  // Старое поле товара под этот тип цены (у экспортного прайса его нет)
  const field = PRICE_TYPES[type].legacyField || null;
  // Продажная цена — та, что показывается на витрине; закупочную флаг не касается
  const isSalePrice = ['retail', 'wholesale', 'dealer'].includes(type);

  try {
    const wb   = xlsx.read(req.file.buffer, { type: 'buffer' });
    const ws   = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });
    // Тот же лист текстом: ведущие нули кода, сохранённого числом, есть только там
    const getText = () => xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });

    let priceMap, priceByCode;
    if (BASES[baseKey].legacyParser) {
      // Make-in: формат его выгрузки известен — col 3 = name, col 32 = price, data from row 6
      priceMap = new Map();
      const codeCol = findCodeColumn(rows.slice(0, 6));
      const text    = codeCol >= 0 ? getText() : rows;
      const codePrices = [];
      for (let i = 6; i < rows.length; i++) {
        const row   = rows[i];
        const name  = String(row[3] || '').trim();
        const price = Number(row[32]);
        if (!name || isNaN(price) || price <= 0) continue;
        priceMap.set(normName(name), Math.round(price));
        if (codeCol >= 0) codePrices.push([codeText(row[codeCol], (text[i] || [])[codeCol]), Math.round(price)]);
      }
      priceByCode = uniqueCodes(codePrices);
    } else {
      ({ priceMap, priceByCode } = parsePriceRows(rows, type, normName, getText));
    }

    const products = await Product.find({}, `_id fullName name sku brand pricesByBase inBase nameByBase codeByBase priceUndefined ${field || ''}`);
    // Имя из 1С, которое носит другая карточка, — не повод отдавать нам её цену
    const cardNames = new Set(products.map(p => normName(p.fullName || p.name || '')));
    let matched = 0, skipped = 0;
    const ops = [];
    const priceLogDocs = [];
    for (const p of products) {
      const key      = normName(p.fullName || p.name || '');
      // Код 1С → название карточки → название этой базы из последней загрузки остатков.
      // Раньше сверяли только название карточки: переименовали на сайте — и цена
      // переставала обновляться, хотя остаток приходил.
      const prevKey  = normName(p.nameByBase?.[baseKey] || '');
      const newPrice = priceByCode.get(p.codeByBase?.[baseKey] || '')
        ?? priceMap.get(key)
        ?? (prevKey && !cardNames.has(prevKey) ? priceMap.get(prevKey) : undefined);
      if (newPrice === undefined) { skipped++; continue; }
      const oldPrice = Number(p.pricesByBase?.[baseKey]?.[type]) || 0;
      const set      = { [path]: newPrice };
      if (field && writesShowcasePrice(p, baseKey)) {
        set[field] = newPrice;
        // Флаг ставили, пока цены не было (импорт привозных: «узнаем у поставщика») —
        // цена пришла, значит он устарел, иначе карточка так и пишет «не определена»
        if (isSalePrice && newPrice > 0 && p.priceUndefined) set.priceUndefined = false;
      }
      ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: set } } });
      if (newPrice !== oldPrice) {
        priceLogDocs.push({
          productId:   p._id,
          productName: p.fullName || p.name || '',
          sku:         p.sku || '',
          priceType:   type,
          base:        baseKey,
          currency:    currencyOf(baseKey, type),
          fromPrice:   oldPrice,
          toPrice:     newPrice,
          source:      'excel',
          changedBy:   req.user ? { id: req.user._id, name: req.user.name, email: req.user.email } : {},
        });
      }
      matched++;
    }
    if (ops.length) await Product.bulkWrite(ops, { ordered: false });

    // Upload Excel to Cloudinary and attach URL to log entries
    let sourceUrl = '';
    try {
      sourceUrl = await uploadRawBuffer(req.file.buffer, 'matkasym/price-uploads', `price_${baseKey}_${type}_${Date.now()}`);
    } catch (_) {}
    if (priceLogDocs.length) {
      await PriceLog.insertMany(priceLogDocs.map(d => ({ ...d, sourceUrl })), { ordered: false });
    }

    console.log(`[upload-prices] base=${baseKey} type=${type} rows=${priceMap.size} matched=${matched} skipped=${skipped}`);
    res.json({
      success: true, base: baseKey, baseLabel: BASES[baseKey].label,
      type, typeLabel: PRICE_TYPES[type].label, currency: currencyOf(baseKey, type),
      matched, skipped,
    });
  } catch (e) {
    res.status(500).json({ error: 'Ошибка обработки файла: ' + e.message });
  }
});

// ── BULK PHOTO UPLOAD ────────────────────────────────────────────────────────
// POST /api/admin/upload-photos  (multipart: field "files", multiple images OR single Excel with embedded photos)

// Helper: extract images from Excel file with embedded photos
async function extractImagesFromExcel(buffer) {
  const AdmZip = require('adm-zip');
  const xml2js = require('xml2js');

  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();

  // Fix case sensitivity issue with SharedStrings.xml
  for (const entry of entries) {
    if (entry.entryName === 'xl/SharedStrings.xml') {
      entry.entryName = 'xl/sharedStrings.xml';
    }
  }

  // 1. Read product names from sheet (column 18 = S, starting row ~87)
  const sharedStringsEntry = entries.find(e => e.entryName.toLowerCase() === 'xl/sharedstrings.xml');
  const sheetEntry = entries.find(e => e.entryName === 'xl/worksheets/sheet1.xml');

  if (!sheetEntry) throw new Error('Не найден лист Excel');

  // Parse shared strings
  const sharedStrings = [];
  if (sharedStringsEntry) {
    const ssXml = sharedStringsEntry.getData().toString('utf8');
    const ssResult = await xml2js.parseStringPromise(ssXml);
    const si = ssResult?.sst?.si || [];
    for (const item of si) {
      if (item.t) sharedStrings.push(item.t[0] || '');
      else if (item.r) sharedStrings.push(item.r.map(r => r.t?.[0] || '').join(''));
      else sharedStrings.push('');
    }
  }

  // Parse sheet to find product names by row
  const sheetXml = sheetEntry.getData().toString('utf8');
  const sheetResult = await xml2js.parseStringPromise(sheetXml);
  const rows = sheetResult?.worksheet?.sheetData?.[0]?.row || [];

  const productsByRow = new Map(); // row number -> product name
  for (const row of rows) {
    const rowNum = parseInt(row.$.r);
    if (rowNum < 80) continue;

    const cells = row.c || [];
    // Look for cell in column S (19th column) or column C (3rd column for item number)
    let itemNum = null, prodName = null;

    for (const cell of cells) {
      const ref = cell.$.r || '';
      const col = ref.replace(/[0-9]/g, '');
      const val = cell.v?.[0];

      if (col === 'C' && val) {
        const n = parseInt(val);
        if (!isNaN(n) && n > 0 && n < 10000) itemNum = n;
      }
      if (col === 'S' && val !== undefined) {
        // Check if it's a shared string reference
        if (cell.$.t === 's' && sharedStrings[parseInt(val)]) {
          prodName = sharedStrings[parseInt(val)];
        } else {
          prodName = val;
        }
      }
    }

    if (itemNum && prodName && !prodName.startsWith('Цена:')) {
      productsByRow.set(rowNum, prodName.trim());
    }
  }

  // 2. Parse drawing relationships to get image files
  const drawingRelsEntry = entries.find(e => e.entryName === 'xl/drawings/_rels/drawing1.xml.rels');
  const drawingEntry = entries.find(e => e.entryName === 'xl/drawings/drawing1.xml');

  if (!drawingEntry || !drawingRelsEntry) throw new Error('Не найдены встроенные изображения в Excel');

  // Parse rels to map rId -> image filename
  const relsXml = drawingRelsEntry.getData().toString('utf8');
  const relsResult = await xml2js.parseStringPromise(relsXml);
  const relationships = relsResult?.Relationships?.Relationship || [];

  const ridToFile = new Map();
  for (const rel of relationships) {
    const rid = rel.$.Id;
    const target = rel.$.Target || '';
    if (target.includes('media/')) {
      ridToFile.set(rid, target.replace('../media/', ''));
    }
  }

  // 3. Parse drawing.xml to get image positions (which row each image is on)
  const drawingXml = drawingEntry.getData().toString('utf8');
  const drawingResult = await xml2js.parseStringPromise(drawingXml);

  const ns = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
  const anchors = drawingResult?.['wsDr']?.['xdr:twoCellAnchor'] ||
                  drawingResult?.['xdr:wsDr']?.['xdr:twoCellAnchor'] ||
                  drawingResult?.wsDr?.twoCellAnchor || [];

  const imagePositions = []; // { row, imageFile }
  for (const anchor of anchors) {
    const from = anchor['xdr:from']?.[0] || anchor.from?.[0];
    const pic = anchor['xdr:pic']?.[0] || anchor.pic?.[0];

    if (!from || !pic) continue;

    const row = parseInt(from['xdr:row']?.[0] || from.row?.[0] || '-1');
    if (row < 80) continue;

    const blipFill = pic['xdr:blipFill']?.[0] || pic.blipFill?.[0];
    const blip = blipFill?.['a:blip']?.[0];
    if (!blip) continue;

    const rid = blip.$?.['r:embed'];
    if (rid && ridToFile.has(rid)) {
      imagePositions.push({ row, imageFile: ridToFile.get(rid) });
    }
  }

  // 4. Match images to products (find nearest product within 10 rows)
  const result = []; // { name, buffer, ext }
  const usedProducts = new Set();

  for (const { row, imageFile } of imagePositions) {
    let bestName = null, bestDist = 100;

    for (const [prodRow, name] of productsByRow) {
      const dist = Math.abs(prodRow - row);
      if (dist < bestDist && dist <= 10 && !usedProducts.has(name)) {
        bestDist = dist;
        bestName = name;
      }
    }

    if (bestName) {
      const mediaEntry = entries.find(e => e.entryName === `xl/media/${imageFile}`);
      if (mediaEntry) {
        usedProducts.add(bestName);
        const ext = path.extname(imageFile) || '.png';
        result.push({ name: bestName, buffer: mediaEntry.getData(), ext });
      }
    }
  }

  return result;
}

router.post('/upload-photos', editor, upload.array('files', 100), async (req, res) => {
  if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'Файлы не загружены' });

  try {
    const products = await Product.find({}, '_id name fullName sku images');

    const bySkuMap  = new Map();
    const byNameMap = new Map();
    for (const p of products) {
      if (p.sku) bySkuMap.set(p.sku.trim().toLowerCase(), p);
      const key = normName(p.fullName || p.name || '');
      if (key) byNameMap.set(key, p);
    }

    // Compress image to max 800px width, JPEG 80% quality
    const compressImage = async (buf) => {
      try {
        return await sharp(buf)
          .resize(800, null, { withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
      } catch (e) {
        console.warn('[upload-photos] compression failed, using original:', e.message);
        return buf;
      }
    };

    let matched = 0;
    const notFoundRows = [];
    const ops = [];
    const photoLogs = [];

    // sourceFile comes from form data (set by client when extracting from Excel)
    const sourceFile = req.body.sourceFile || '';
    const source = sourceFile ? 'excel' : 'manual';
    const filesToProcess = req.files;

    // Process in batches of 5 to avoid Cloudinary rate limits
    const BATCH = 5;
    for (let i = 0; i < filesToProcess.length; i += BATCH) {
      const batch = filesToProcess.slice(i, i + BATCH);
      await Promise.all(batch.map(async file => {
        const baseName = path.basename(file.originalname, path.extname(file.originalname)).trim();
        const product  = bySkuMap.get(baseName.toLowerCase()) || byNameMap.get(normName(baseName));

        if (!product) {
          notFoundRows.push({ 'Файл': file.originalname, 'Причина': 'Товар не найден в БД' });
          return;
        }

        try {
          // Compress before upload
          const compressed = await compressImage(file.buffer);
          const result = { secure_url: await media.saveImage(compressed, { folder: 'products' }) };
          ops.push({ updateOne: { filter: { _id: product._id }, update: { $set: { images: [result.secure_url] } } } });

          // Log photo upload
          photoLogs.push({
            productId: product._id,
            productName: product.fullName || product.name,
            sku: product.sku || '',
            imageUrl: result.secure_url,
            source,
            sourceFile,
            changedBy: req.user ? { id: req.user._id, name: req.user.name, email: req.user.email } : {}
          });

          matched++;
        } catch (e) {
          notFoundRows.push({ 'Файл': file.originalname, 'Причина': 'Ошибка Cloudinary: ' + e.message });
        }
      }));
    }

    if (ops.length) await Product.bulkWrite(ops, { ordered: false });
    if (photoLogs.length) await PhotoLog.insertMany(photoLogs);

    let excelBase64 = null;
    if (notFoundRows.length > 0) {
      const wb2 = xlsx.utils.book_new();
      const ws2 = xlsx.utils.json_to_sheet(notFoundRows);
      xlsx.utils.book_append_sheet(wb2, ws2, 'Не найдены');
      excelBase64 = xlsx.write(wb2, { type: 'base64', bookType: 'xlsx' });
    }

    console.log(`[upload-photos] matched=${matched} notFound=${notFoundRows.length} total=${filesToProcess.length}`);
    res.json({ success: true, matched, notFound: notFoundRows.length, total: filesToProcess.length, excelBase64 });
  } catch (e) {
    res.status(500).json({ error: 'Ошибка: ' + e.message });
  }
});

// ── Номенклатура для 1С ──────────────────────────────────────────────────────
// GET /api/admin/nomenclature?set=uzak-koldon
// Товары сета с развёрнутым названием для заведения позиции в 1С.
// Правится через общий PATCH /admin/products/:id (поле nomenclature1C).
router.get('/nomenclature', viewer, async (req, res) => {
  try {
    const set = req.query.set || 'uzak-koldon';

    const products = await Product.find({ set })
      .select('_id name fullName sku nomenclature1C dimensions description category brand set images supplier.company supplier.sku')
      .lean();

    // Сначала по категории, внутри — по артикулу (как в 1С удобнее сверять)
    products.sort((a, b) =>
      (a.category || '').localeCompare(b.category || '', 'ru') ||
      (a.sku || '').localeCompare(b.sku || '', 'ru'));

    res.json({
      products,
      set,
      filled: products.filter(p => (p.nomenclature1C || '').trim()).length,
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Buffer Stock ─────────────────────────────────────────────────────────────
// GET /api/admin/buffer-stock?zone=ikea|home|shaar
// Товары, у которых остаток упал ниже буферного запаса.
// Видят все, у кого есть доступ: зоны разделяют только адресатов алертов, не обзор.
router.get('/buffer-stock', canViewBufferStock, async (req, res) => {
  try {
    const zone = ZONES[req.query.zone] ? req.query.zone : '';

    const belowBuffer = { bufferStock: { $gt: 0 }, $expr: { $lt: ['$stock', '$bufferStock'] } };
    const filter      = zone ? { ...belowBuffer, ...zoneFilter(zone) } : belowBuffer;

    const products = await Product.find(filter)
      .select('_id fullName name sku brand set category images driveImages stock bufferStock price priceWholesale priceDealer supplier.company')
      .lean();

    // Сначала самый большой дефицит
    products.forEach(p => { p.deficit = (p.bufferStock || 0) - (p.stock || 0); p.zone = zoneOf(p); });
    products.sort((a, b) => b.deficit - a.deficit);

    const [totalCount, ...entries] = await Promise.all([
      Product.countDocuments(belowBuffer),
      ...Object.keys(ZONES).map(async z =>
        [z, await Product.countDocuments({ ...belowBuffer, ...zoneFilter(z) })]
      ),
    ]);

    res.json({
      products,
      zone,
      totalCount,
      ownZone: req.user.bufferZone || '',
      counts: Object.fromEntries(entries),
      zones: Object.entries(ZONES).map(([key, z]) => ({ key, label: z.label })),
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Stock Log ────────────────────────────────────────────────────────────────
// GET /api/admin/stock-log?productId=&source=&page=1&limit=50&dateFrom=&dateTo=
router.get('/stock-log', canReceiveStock, async (req, res) => {
  try {
    const { productId, source, page = 1, limit = 50, dateFrom, dateTo, search } = req.query;
    const filter = {};
    if (productId) filter.productId = productId;
    if (source)    filter.source = source;
    if (dateFrom || dateTo) {
      filter.createdAt = {};
      if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
      if (dateTo)   filter.createdAt.$lte = new Date(new Date(dateTo).setHours(23, 59, 59, 999));
    }
    if (search) filter.productName = { $regex: search, $options: 'i' };

    const skip  = (Number(page) - 1) * Number(limit);
    const [logs, total] = await Promise.all([
      StockLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
      StockLog.countDocuments(filter),
    ]);
    res.json({ logs, total, pages: Math.ceil(total / Number(limit)) });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Price Log ────────────────────────────────────────────────────────────────
// GET /api/admin/price-log?priceType=&source=&page=1&limit=50&dateFrom=&dateTo=&search=
router.get('/price-log', editor, async (req, res) => {
  try {
    const { priceType, source, page = 1, limit = 50, dateFrom, dateTo, search } = req.query;
    const filter = {};
    if (priceType) filter.priceType = priceType;
    // Себестоимость видит только владелец — остальным её строки не отдаём вовсе,
    // иначе цифра утекает из журнала, даже если в карточке товара она спрятана.
    if (!isOwner(req.user)) filter.priceType = priceType === 'cost' ? '__none__' : { $ne: 'cost' };
    if (source)    filter.source    = source;
    if (search)    filter.productName = { $regex: search, $options: 'i' };
    if (dateFrom || dateTo) {
      filter.createdAt = {};
      if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
      if (dateTo)   filter.createdAt.$lte = new Date(new Date(dateTo).setHours(23, 59, 59, 999));
    }
    const skip = (Number(page) - 1) * Number(limit);
    const [logs, total] = await Promise.all([
      PriceLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
      PriceLog.countDocuments(filter),
    ]);
    res.json({ logs, total, pages: Math.ceil(total / Number(limit)) });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Photo Log ────────────────────────────────────────────────────────────────
// GET /api/admin/photo-log?source=&page=1&limit=50&dateFrom=&dateTo=&search=
router.get('/photo-log', editor, async (req, res) => {
  try {
    const { source, page = 1, limit = 50, dateFrom, dateTo, search } = req.query;
    const filter = {};
    if (source) filter.source = source;
    if (search) filter.productName = { $regex: search, $options: 'i' };
    if (dateFrom || dateTo) {
      filter.createdAt = {};
      if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
      if (dateTo)   filter.createdAt.$lte = new Date(new Date(dateTo).setHours(23, 59, 59, 999));
    }
    const skip = (Number(page) - 1) * Number(limit);
    const [logs, total] = await Promise.all([
      PhotoLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
      PhotoLog.countDocuments(filter),
    ]);
    res.json({ logs, total, pages: Math.ceil(total / Number(limit)) });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── Product Log ──────────────────────────────────────────────────────────────
// GET /api/admin/product-log?action=&source=&page=1&limit=50&dateFrom=&dateTo=&search=&brand=
router.get('/product-log', editor, async (req, res) => {
  try {
    const { action, source, page = 1, limit = 50, dateFrom, dateTo, search, brand } = req.query;
    const filter = {};
    if (action)  filter.action  = action;
    if (source)  filter.source  = source;
    if (brand)   filter.brand   = brand;
    if (search)  filter.productName = { $regex: search, $options: 'i' };
    if (dateFrom || dateTo) {
      filter.createdAt = {};
      if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
      if (dateTo)   filter.createdAt.$lte = new Date(new Date(dateTo).setHours(23, 59, 59, 999));
    }
    const skip = (Number(page) - 1) * Number(limit);
    const [logs, total] = await Promise.all([
      ProductLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
      ProductLog.countDocuments(filter),
    ]);
    res.json({ logs, total, pages: Math.ceil(total / Number(limit)) });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /api/admin/sales-chart?period=day|week|month&dateFrom=&dateTo=&brand=&set=&groupBy=set|product
router.get('/sales-chart', viewer, async (req, res) => {
  try {
    const { period = 'day', dateFrom, dateTo, brand, set, groupBy = 'set' } = req.query;

    // notInFile — обнуление товара, которого нет в выгрузке 1С; это не продажа
    const match = { delta: { $lt: 0 }, notInFile: { $ne: true } };
    if (dateFrom || dateTo) {
      match.createdAt = {};
      if (dateFrom) match.createdAt.$gte = new Date(dateFrom);
      if (dateTo)   match.createdAt.$lte = new Date(dateTo + 'T23:59:59Z');
    }

    const fmtMap = { day: '%Y-%m-%d', week: '%Y-%V', month: '%Y-%m' };
    const fmt    = fmtMap[period] || fmtMap.day;

    const pipeline = [
      { $match: match },
      { $lookup: { from: 'products', localField: 'productId', foreignField: '_id', as: 'prod' } },
      { $unwind: '$prod' },
    ];

    if (brand) pipeline.push({ $match: { 'prod.brand': brand } });
    if (set)   pipeline.push({ $match: { 'prod.set': set } });

    const groupKey = groupBy === 'product'
      ? { $ifNull: ['$prod.name', '__none__'] }
      : { $ifNull: ['$prod.set',  '__none__'] };

    pipeline.push(
      { $group: {
        _id: {
          period: { $dateToString: { format: fmt, date: '$createdAt', timezone: '+06:00' } },
          key:    groupKey,
        },
        sales:      { $sum: { $abs: '$delta' } },
        revenue:    { $sum: { $multiply: [{ $abs: '$delta' }, { $ifNull: ['$prod.price', 0] }] } },
        brand:      { $first: '$prod.brand' },
        images:     { $first: '$prod.images' },
        driveImages:{ $first: '$prod.driveImages' },
        productId:  { $first: '$prod._id' },
      }},
      { $sort: { '_id.period': 1 } },
    );

    const rows = await StockLog.aggregate(pipeline);

    const labelSet = [...new Set(rows.map(r => r._id.period))].sort();
    const keys     = [...new Set(rows.map(r => r._id.key))].filter(k => k !== '__none__').sort();

    const byKey = {};
    const revByKey = {};
    const brandByKey = {};
    const imagesByKey = {};
    const productIdByKey = {};
    let grandRevenue = 0;
    rows.forEach(r => {
      const k = r._id.key;
      if (k === '__none__') return;
      if (!byKey[k]) byKey[k] = {};
      byKey[k][r._id.period] = r.sales;
      revByKey[k] = (revByKey[k] || 0) + (r.revenue || 0);
      grandRevenue += r.revenue || 0;
      if (!brandByKey[k]) brandByKey[k] = r.brand || '';
      if (!imagesByKey[k]) imagesByKey[k] = { images: r.images || [], driveImages: r.driveImages || [] };
      if (!productIdByKey[k]) productIdByKey[k] = r.productId || null;
    });

    const datasets = keys.map(k => ({
      set:        k,
      data:       labelSet.map(l => byKey[k]?.[l] || 0),
      revenue:    Math.round(revByKey[k] || 0),
      brand:      brandByKey[k] || '',
      images:     imagesByKey[k]?.images || [],
      driveImages:imagesByKey[k]?.driveImages || [],
      productId:  productIdByKey[k] || null,
    }));

    res.json({ labels: labelSet, datasets, grandRevenue: Math.round(grandRevenue) });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// Привязка торговых агентов к брендам (по уникальному слову в ФИО).
// Фильтр по бренду сверху показывает продажи/возвраты только агентов этого бренда.
const AGENT_BRAND_TOKENS = {
  'matkasym-home':   ['Бадыров', 'Саламат', 'Шерик', 'Сагындык', 'Акбермет'],
  'matkasym-shaar':  ['Арген', 'Нургазы', 'Абай', 'Субконто'],
  'matkasym-kyzmat': [],
};
// Бренды, которым отдаём продажи без агента (пустой агент)
const BRAND_INCLUDES_NO_AGENT = { 'matkasym-home': true };
function agentBrandOf(name) {
  const n = String(name || '');
  if (n === '' || n === '(без агента)') {
    for (const [b, on] of Object.entries(BRAND_INCLUDES_NO_AGENT)) if (on) return b;
    return '';
  }
  for (const [b, tokens] of Object.entries(AGENT_BRAND_TOKENS)) {
    if (tokens.some(t => n.includes(t))) return b;
  }
  return '';
}

// Кусок $match для фильтра по бренду: бренд = агенты этого бренда, а не бренд товара
function agentBrandMatch(brand) {
  if (!brand) return {};
  const tokens = AGENT_BRAND_TOKENS[brand] || [];
  const or = [];
  if (tokens.length) or.push({ agent: { $regex: tokens.join('|') } });
  if (BRAND_INCLUDES_NO_AGENT[brand]) or.push({ agent: { $in: ['', null] } });
  return or.length ? { $or: or } : { agent: '___no_agents___' };
}

// Кусок $match по периоду (docDate), границы — по бишкекскому времени
function docDateMatch(dateFrom, dateTo) {
  if (!dateFrom && !dateTo) return {};
  const docDate = {};
  if (dateFrom) docDate.$gte = new Date(dateFrom + 'T00:00:00+06:00');
  if (dateTo)   docDate.$lte = new Date(dateTo   + 'T23:59:59+06:00');
  return { docDate };
}

// Фильтр по стране отчёта. KG — Make-in/Matkasym (в старых записях поля country нет,
// поэтому включаем и отсутствующее). KZ — только явно казахстанские (Q-top).
function countryMatch(country) {
  if (country === 'KZ') return { country: 'KZ' };
  return { country: { $ne: 'KZ' } };
}

// ── Курс тенге к сому ─────────────────────────────────────────────────────────
// Источник — официальные курсы Нацбанка КР (обновляются раз в сутки).
// Нужен, чтобы отчёт Q-top можно было посмотреть в сомах, не трогая сами данные.
const NBKR_URL = 'https://www.nbkr.kg/XML/daily.xml';
const FX_TTL_MS = 6 * 60 * 60 * 1000;
let fxCache = null; // { rate, date, fetchedAt }

async function fetchKztToKgs() {
  const { data } = await require('axios').get(NBKR_URL, {
    timeout: 10000,
    responseType: 'arraybuffer',        // XML в windows-1251, латиница тегов читается как ascii
  });
  const xml = Buffer.from(data).toString('latin1');
  const date = (xml.match(/Date="([^"]+)"/) || [])[1] || '';
  const block = xml.match(/<Currency\s+ISOCode="KZT">([\s\S]*?)<\/Currency>/);
  if (!block) throw new Error('KZT не найден в выгрузке НБКР');
  const nominal = parseFloat((block[1].match(/<Nominal>([\d.,]+)<\/Nominal>/) || [])[1]?.replace(',', '.') || '1');
  const value   = parseFloat((block[1].match(/<Value>([\d.,]+)<\/Value>/)     || [])[1]?.replace(',', '.') || '0');
  if (!value || !nominal) throw new Error('Не разобрал курс KZT');
  return { rate: value / nominal, date };
}

// GET /api/admin/fx-rate — сколько сомов в одном тенге
router.get('/fx-rate', viewer, async (req, res) => {
  try {
    if (fxCache && Date.now() - fxCache.fetchedAt < FX_TTL_MS) {
      return res.json({ ...fxCache, cached: true });
    }
    const fresh = await fetchKztToKgs();
    fxCache = { ...fresh, fetchedAt: Date.now(), source: 'НБКР' };
    res.json({ ...fxCache, cached: false });
  } catch (e) {
    // Курс протух, но старое значение лучше, чем ничего — отдаём его с пометкой
    if (fxCache) return res.json({ ...fxCache, stale: true });
    res.status(502).json({ error: 'Не удалось получить курс НБКР' });
  }
});

// Количество со знаком возврата. В выгрузке 1С часть строк-возвратов приходит
// с положительным количеством при отрицательной сумме — знак суммы надёжнее,
// поэтому по нему и определяем возврат, иначе штуки прибавляются вместо вычитания.
const NET_QTY = { $cond: [{ $lt: ['$sum', 0] }, { $multiply: [-1, { $abs: '$quantity' }] }, '$quantity'] };

// ── Продажи по агентам (точные данные из 1С) ─────────────────────────────────
// GET /api/admin/agent-sales?dateFrom=&dateTo=&brand=
// Свод: агент → товар → количество/сумма, с подытогами по агентам.
router.get('/agent-sales', viewer, async (req, res) => {
  try {
    const { dateFrom, dateTo, brand, country } = req.query;
    const match = { ...docDateMatch(dateFrom, dateTo), ...agentBrandMatch(brand), ...countryMatch(country) };

    const rows = await SalesRecord.aggregate([
      { $match: match },
      { $group: {
        _id: { agent: { $ifNull: ['$agent', ''] }, product: { $ifNull: ['$productName', ''] } },
        qty:  { $sum: NET_QTY },
        sum:  { $sum: '$sum' },
      }},
      { $sort: { '_id.agent': 1, sum: -1 } },
    ]);

    const agentMap = new Map();
    let grandQty = 0, grandSum = 0;
    for (const r of rows) {
      const a = r._id.agent || '(без агента)';
      if (!agentMap.has(a)) agentMap.set(a, { agent: a, totalQty: 0, totalSum: 0, products: [] });
      const g = agentMap.get(a);
      g.products.push({ productName: r._id.product || '(без названия)', qty: r.qty, sum: Math.round(r.sum) });
      g.totalQty += r.qty;
      g.totalSum += r.sum;
      grandQty += r.qty;
      grandSum += r.sum;
    }
    const agents = [...agentMap.values()]
      .map(a => ({ ...a, totalSum: Math.round(a.totalSum), brand: agentBrandOf(a.agent) }))
      .sort((a, b) => b.totalSum - a.totalSum);

    // Разбивка по сетам: сет → товары (кол-во/сумма). Плюс позиции (число товаров) в сете.
    const setProdRows = await SalesRecord.aggregate([
      { $match: match },
      { $group: {
        _id: { set: { $ifNull: ['$set', ''] }, brand: { $ifNull: ['$brand', ''] }, product: { $ifNull: ['$productName', ''] } },
        qty: { $sum: NET_QTY },
        sum: { $sum: '$sum' },
      }},
    ]);
    const setMap = new Map();
    for (const r of setProdRows) {
      const key = `${r._id.set || ''}|${r._id.brand || ''}`;
      if (!setMap.has(key)) setMap.set(key, { set: r._id.set || '', brand: r._id.brand || '', qty: 0, sum: 0, products: [] });
      const s = setMap.get(key);
      s.products.push({ productName: r._id.product || '(без названия)', qty: r.qty, sum: Math.round(r.sum) });
      s.qty += r.qty;
      s.sum += r.sum;
    }
    const sets = [...setMap.values()]
      .map(s => ({
        set: s.set, brand: s.brand, qty: s.qty, sum: Math.round(s.sum),
        positions: s.products.length,
        products: s.products.sort((a, b) => b.sum - a.sum),
      }))
      .sort((a, b) => b.qty - a.qty);

    // Кол-во позиций — сколько разных товаров продано за период
    const positions = new Set(rows.map(r => r._id.product).filter(Boolean)).size;

    // Диапазон дат имеющихся данных (в пределах страны) — чтобы UI подсказал, что загружено
    const bounds = await SalesRecord.aggregate([
      { $match: countryMatch(country) },
      { $group: { _id: null, min: { $min: '$docDate' }, max: { $max: '$docDate' } } },
    ]);

    // Загружали ли отчёт за выбранный период (страна). Нужно, чтобы отличить
    // «продаж не было (0)» от «отчёт ещё не загружали».
    let uploaded = false;
    if (dateFrom || dateTo) {
      const f = dateFrom ? new Date(dateFrom + 'T00:00:00+06:00') : new Date('2000-01-01');
      const t = dateTo   ? new Date(dateTo   + 'T23:59:59+06:00') : new Date('2999-01-01');
      uploaded = await SalesUpload.exists({ ...countryMatch(country), periodFrom: { $lte: t }, periodTo: { $gte: f } });
    }

    res.json({
      agents,
      sets,
      grandQty,
      grandSum: Math.round(grandSum),
      positions,
      uploaded: !!uploaded,
      dataRange: bounds[0] ? { min: bounds[0].min, max: bounds[0].max } : null,
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /api/admin/agent-sales/docs?agent=&dateFrom=&dateTo=&brand=
// Детализация по накладным одного агента: дата+время, покупатель, сумма.
// Источник — журнал «Реализации ТМЗ и услуг» (SalesDoc), у него реальные дата/время.
router.get('/agent-sales/docs', viewer, async (req, res) => {
  try {
    const { agent, dateFrom, dateTo, country } = req.query;
    const match = { ...countryMatch(country) };
    if (agent === '(без агента)') match.agent = { $in: ['', null] };
    else if (agent) match.agent = agent;
    if (dateFrom || dateTo) {
      match.docDate = {};
      if (dateFrom) match.docDate.$gte = new Date(dateFrom + 'T00:00:00+06:00');
      if (dateTo)   match.docDate.$lte = new Date(dateTo + 'T23:59:59+06:00');
    }

    const records = await SalesDoc.find(match)
      .select('docNumber docDate counterparty sum')
      .sort({ docDate: -1 })
      .lean();

    const docs = records.map(r => ({
      docNumber: r.docNumber,
      docDate: r.docDate,
      counterparty: r.counterparty,
      totalSum: Math.round(r.sum),
      lines: [],
    }));

    res.json({ docs, hasTimes: records.length > 0 });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// GET /api/admin/agent-sales/timeseries?dateFrom=&dateTo=&brand=&groupBy=day|week|month
// Динамика продаж по датам накладных — для графика на странице «Продажи по агентам».
// Точки только за те даты, где есть записи: пропуск = «за этот день не загружали», а не «ноль продаж».
router.get('/agent-sales/timeseries', viewer, async (req, res) => {
  try {
    const { dateFrom, dateTo, brand, groupBy = 'day', country } = req.query;
    const match = { ...docDateMatch(dateFrom, dateTo), ...agentBrandMatch(brand), ...countryMatch(country) };

    const fmtMap = { day: '%Y-%m-%d', week: '%Y-%V', month: '%Y-%m' };
    const fmt    = fmtMap[groupBy] || fmtMap.day;

    // Возвраты приходят из 1С отрицательными строками: sum/qty уже нетто, retSum/retQty — их часть
    const rows = await SalesRecord.aggregate([
      { $match: match },
      { $group: {
        _id:    { $dateToString: { format: fmt, date: '$docDate', timezone: '+06:00' } },
        sum:    { $sum: '$sum' },
        qty:    { $sum: NET_QTY },
        retSum: { $sum: { $cond: [{ $lt: ['$sum', 0] }, { $abs: '$sum' },      0] } },
        retQty: { $sum: { $cond: [{ $lt: ['$sum', 0] }, { $abs: '$quantity' }, 0] } },
      }},
      { $sort: { _id: 1 } },
    ]);

    const points = rows.map(r => ({
      period: r._id,
      sum:    Math.round(r.sum),
      qty:    r.qty,
      retSum: Math.round(r.retSum),
      retQty: r.retQty,
    }));

    res.json({
      points,
      groupBy,
      totalSum: points.reduce((n, p) => n + p.sum, 0),
      totalQty: points.reduce((n, p) => n + p.qty, 0),
    });
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// POST /api/admin/upload-sales  (multipart: field "file"; body: dateFrom, dateTo)
// Ручная загрузка Excel-выгрузки «Сводная продаж по агентам (по номенклатуре)» из 1С.
// Отчёт иерархический: строка-агент (итог, без цены) → строки-товары (кол-во, цена, сумма).
// У свода нет дат, поэтому все строки помечаем выбранным периодом; загрузка заменяет период целиком.
function parseSalesNum(v) {
  if (typeof v === 'number') return v;
  if (v === undefined || v === null) return 0;
  const s = String(v).replace(/ /g, '').replace(/\s/g, '').replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}
// Дата из журнала: Date-объект, Excel-serial или строка «дд.мм.гггг чч:мм:сс»
function parseJournalDate(v) {
  if (v instanceof Date && !isNaN(v)) return v;
  if (typeof v === 'number' && v > 0) return new Date(Math.round((v - 25569) * 86400 * 1000));
  const s = String(v).trim();
  const m = s.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\D+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const [, dd, mm, yyyy, hh = '00', mi = '00', ss = '00'] = m;
    const d = new Date(`${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${String(hh).padStart(2, '0')}:${mi}:${ss}+06:00`);
    return isNaN(d) ? null : d;
  }
  const d = new Date(s);
  return isNaN(d) ? null : d;
}
// Разбор журнала «Реализации ТМЗ и услуг» (плоская таблица: одна строка = накладная)
function parseSalesJournal(buffer) {
  const wb = xlsx.read(buffer, { type: 'buffer', cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });
  let hi = -1, dateCol = -1, agentCol = -1, cpCol = -1, sumCol = -1, numCol = -1, whCol = -1;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const r = rows[i].map(c => String(c).toLowerCase().trim());
    const di = r.findIndex(c => c === 'дата' || c.startsWith('дата'));
    const si = r.findIndex(c => c.includes('сумма'));
    if (di >= 0 && si >= 0) {
      hi = i; dateCol = di; sumCol = si;
      // «агент», но не «контрагент» (в «контрагент» тоже есть подстрока «агент»)
      agentCol = r.findIndex(c => c.includes('агент') && !c.includes('контрагент'));
      cpCol = r.findIndex(c => c.includes('контрагент'));
      numCol = r.findIndex(c => c.includes('номер'));
      whCol = r.findIndex(c => c.includes('склад'));
      break;
    }
  }
  if (hi < 0) return [];
  const out = [];
  for (let i = hi + 1; i < rows.length; i++) {
    const row = rows[i];
    const d = parseJournalDate(row[dateCol]);
    if (!d) continue;
    out.push({
      docNumber:    numCol   >= 0 ? String(row[numCol] || '').trim() : '',
      docDate:      d,
      agent:        agentCol >= 0 ? String(row[agentCol] || '').trim() : '',
      counterparty: cpCol    >= 0 ? String(row[cpCol] || '').trim() : '',
      warehouse:    whCol    >= 0 ? String(row[whCol] || '').trim() : '',
      sum:          parseSalesNum(row[sumCol]),
      source: '1c-journal',
    });
  }
  return out;
}
router.post('/upload-sales', editor, upload.fields([{ name: 'file', maxCount: 1 }, { name: 'timesFile', maxCount: 1 }]), async (req, res) => {
  const agentsFile = req.files?.file?.[0];
  const timesFile  = req.files?.timesFile?.[0];
  if (!agentsFile) return res.status(400).json({ error: 'Файл «по агентам» не загружен' });
  const { dateFrom, dateTo } = req.body;
  if (!dateFrom || !dateTo) return res.status(400).json({ error: 'Укажите период (с и по)' });
  // Страна отчёта: KG (Make-in/Matkasym) или KZ (Q-top). Отчёты не смешиваются.
  const country = req.body.country === 'KZ' ? 'KZ' : 'KG';

  try {
    const wb   = xlsx.read(agentsFile.buffer, { type: 'buffer' });
    const ws   = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' });

    // 1. Найти строку-заголовок таблицы (где есть «Количество» и «Сумма»)
    let headerIdx = -1, qtyCol = -1, priceCol = -1, sumCol = -1;
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const r = rows[i].map(c => String(c).toLowerCase().trim());
      const qi = r.findIndex(c => c.startsWith('колич') || c === 'кол-во');
      const si = r.findIndex(c => c.includes('сумма'));
      if (qi >= 0 && si >= 0) {
        headerIdx = i; qtyCol = qi; sumCol = si;
        priceCol = r.findIndex(c => c.includes('цена'));
        break;
      }
    }
    if (headerIdx < 0) {
      return res.status(400).json({ error: 'Не похоже на «Сводную продаж по агентам»: не найдены колонки «Количество»/«Сумма»' });
    }

    // 2. Колонка с названием — самая «текстовая» из колонок левее qtyCol
    const textCount = {};
    for (let i = headerIdx + 1; i < rows.length; i++) {
      for (let c = 0; c < qtyCol; c++) {
        if (String(rows[i][c] || '').trim().length > 2) textCount[c] = (textCount[c] || 0) + 1;
      }
    }
    const nameCol = Object.keys(textCount).sort((a, b) => textCount[b] - textCount[a])[0];
    const nameIdx = nameCol !== undefined ? Number(nameCol) : 0;

    // 3. Разобрать иерархию отчёта «Сводная продаж по агентам». Три типа строк:
    //    • АГЕНТ  — есть количество, но НЕТ цены (групповой итог по агенту). Пустое имя → «без агента».
    //    • ТОВАР  — есть цена (строка номенклатуры под агентом).
    //    • ПОДЗАГОЛОВОК — только название, без чисел (номенклатурная подгруппа) → пропускаем.
    //    Правило проверено: суммы товаров под каждым агентом точно сходятся с итогом агента в файле.
    const nonEmpty = v => String(v).trim() !== '';
    let currentAgent = '';
    const parsed = [];
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const row  = rows[i];
      const name = String(row[nameIdx] || '').trim();
      const low  = name.toLowerCase();
      if (['итого', 'номенклатура', 'торг агент', 'торговый агент', 'параметры'].includes(low)) continue;

      const qty  = parseSalesNum(row[qtyCol]);
      const sum  = parseSalesNum(row[sumCol]);
      const priceRaw = priceCol >= 0 ? String(row[priceCol] || '').trim() : '';
      const hasPrice = priceRaw !== '' && parseSalesNum(priceRaw) !== 0;

      if (hasPrice) {
        parsed.push({ agent: currentAgent, productName: name || '(без наименования)', quantity: qty, price: parseSalesNum(priceRaw), sum });
      } else if (nonEmpty(row[qtyCol])) {
        currentAgent = name;                               // строка-агент (итог по агенту)
      } else if (nonEmpty(row[sumCol])) {
        // строка с суммой, но без цены и количества — возврат/строка без номенклатуры;
        // 1С учитывает её в итоге агента, поэтому включаем (иначе итог агента разойдётся)
        parsed.push({ agent: currentAgent, productName: name || '(без наименования)', quantity: qty, price: 0, sum });
      }
      // иначе строка-подзаголовок без чисел (номенклатурная подгруппа) — пропускаем
    }

    // Пустой отчёт (0 строк) — это НЕ ошибка: в этот день могло не быть продаж.
    // Записываем отметку о загрузке (ниже), чтобы отличить «продаж 0» от «не загружали».

    // 4. Сопоставить с товарами сайта → brand/set/productId
    const products = await Product.find({}).select('_id name fullName sku brand set').lean();
    const prodByName = new Map();
    for (const p of products) {
      prodByName.set(normName(p.fullName || p.name || ''), p);
      if (p.name) prodByName.set(normName(p.name), p);
    }

    const docDate = new Date(dateTo + 'T12:00:00+06:00'); // у свода нет дат → метим концом периода
    const docs = parsed.map(s => {
      const m = prodByName.get(normName(s.productName));
      return {
        docNumber: '', docDate,
        agent: s.agent, counterparty: '', warehouse: '',
        productName: s.productName,
        productId: m?._id || null,
        sku: m?.sku || '',
        brand: m?.brand || '',
        set: m?.set || '',
        quantity: s.quantity,
        price: s.price,
        sum: s.sum,
        country,
        source: '1c-excel',
      };
    });

    // 5. Заменить период целиком — только в пределах этой страны
    const from = new Date(dateFrom + 'T00:00:00+06:00');
    const to   = new Date(dateTo   + 'T23:59:59+06:00');
    const del  = await SalesRecord.deleteMany({ country, docDate: { $gte: from, $lte: to } });
    if (docs.length) await SalesRecord.insertMany(docs, { ordered: false });

    // 5b. Отметка о загрузке (нужна, чтобы «0 продаж» отличалось от «не загружали»).
    // Перекрывающие отметки этой страны за период заменяем на одну новую.
    await SalesUpload.deleteMany({ country, periodFrom: { $lte: to }, periodTo: { $gte: from } });
    await SalesUpload.create({
      country, periodFrom: from, periodTo: to, rows: docs.length,
      uploadedBy: req.user ? { id: req.user._id, name: req.user.name || '' } : {},
    });

    // 6. Второй файл — журнал «Реализации ТМЗ и услуг» с датой/временем накладных (опционально)
    let docsInserted = 0;
    if (timesFile) {
      const docRecords = parseSalesJournal(timesFile.buffer).map(d => ({ ...d, country }));
      const delDocs = await SalesDoc.deleteMany({ country, docDate: { $gte: from, $lte: to } });
      if (docRecords.length) await SalesDoc.insertMany(docRecords, { ordered: false });
      docsInserted = docRecords.length;
      try { await uploadRawBuffer(timesFile.buffer, 'matkasym/sales-uploads', `sales_times_${Date.now()}`); } catch (_) {}
      console.log(`[upload-sales] журнал: накладных=${docsInserted}, удалено=${delDocs.deletedCount}`);
    }

    // Сохраняем исходный файл (для диагностики разбора)
    let sourceUrl = '';
    try { sourceUrl = await uploadRawBuffer(agentsFile.buffer, 'matkasym/sales-uploads', `sales_${Date.now()}`); } catch (_) {}

    const matched = docs.filter(d => d.productId).length;
    const agentsCount = [...new Set(docs.map(d => d.agent))].length;
    console.log(`[upload-sales] ${new Date().toISOString()} country=${country} rows=${docs.length} agents=${agentsCount} matched=${matched} deleted=${del.deletedCount} [${dateFrom}..${dateTo}] src=${sourceUrl}`);
    res.json({ success: true, country, inserted: docs.length, matched, unmatched: docs.length - matched, deleted: del.deletedCount, agents: agentsCount, docsInserted, sourceUrl });
  } catch (e) {
    res.status(500).json({ error: 'Ошибка обработки файла: ' + e.message });
  }
});

// ── Tenders ──────────────────────────────────────────────────────────────────
// GET /api/admin/tenders?status=&brand=&search=&completed=true
router.get('/tenders', editor, async (req, res) => {
  try {
    const { status, brand, search, completed } = req.query;
    let filter;
    if (completed === 'true') {
      filter = { tenderCompleted: true };
    } else {
      filter = { productStatus: { $in: ['improvement', 'in_development'] }, tenderCompleted: { $ne: true } };
      if (status && ['improvement', 'in_development'].includes(status)) filter.productStatus = status;
    }
    if (brand)  filter.brand = brand;
    if (search) filter.$or = [
      { name: { $regex: search, $options: 'i' } },
      { fullName: { $regex: search, $options: 'i' } },
    ];
    const products = await Product.find(filter)
      .select('name fullName sku brand set productStatus developmentStage developmentTZ improvementTZ tenderAssignee tenderCompleted tenderCompletedAt images driveImages')
      .sort(completed === 'true' ? { tenderCompletedAt: -1 } : { productStatus: 1, fullName: 1 })
      .lean();
    res.json(products);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// PATCH /api/admin/tenders/:id/complete
router.patch('/tenders/:id/complete', editor, async (req, res) => {
  try {
    const product = await Product.findByIdAndUpdate(
      req.params.id,
      { $set: { productStatus: 'for_sale', tenderCompleted: true, tenderCompletedAt: new Date() } },
      { new: true, select: 'productStatus tenderCompleted tenderCompletedAt' }
    );
    if (!product) return res.status(404).json({ error: 'Товар не найден' });
    res.json(product);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// PATCH /api/admin/tenders/:id/assign  { userId } or { userId: null } to unassign
router.patch('/tenders/:id/assign', editor, async (req, res) => {
  try {
    const { userId } = req.body;
    let assignee = { userId: null, userName: '', userEmail: '', assignedAt: null };
    if (userId) {
      const User = require('../models/User');
      const user = await User.findById(userId).lean();
      if (!user) return res.status(404).json({ error: 'Пользователь не найден' });
      assignee = { userId: user._id, userName: user.name, userEmail: user.email, assignedAt: new Date() };
    }
    const product = await Product.findByIdAndUpdate(
      req.params.id,
      { $set: { tenderAssignee: assignee } },
      { new: true, select: 'tenderAssignee' }
    );
    if (!product) return res.status(404).json({ error: 'Товар не найден' });
    res.json(product.tenderAssignee);
  } catch (e) { res.status(500).json({ error: mongoErr(e) }); }
});

// ── News Feed ─────────────────────────────────────────────────────────────────

const News = require('../models/News');
const { sendNewsNotification } = require('../lib/mailer');
const { sendNewsNotificationTelegram } = require('../lib/telegram');

// Маппинг productStatus → news type
const STATUS_TO_NEWS_TYPE = {
  planned:        'status_planned',
  in_development: 'status_in_development',
  improvement:    'status_improvement',
  for_sale:       'status_for_sale',
  discontinued:   'discontinued',
  nelikvid:       'nelikvid',
};

const NEWS_TYPE_TITLES = {
  new_product:           (name) => `Новый товар: ${name}`,
  status_planned:        (name) => `${name} — добавлен в планы`,
  status_in_development: (name) => `${name} — в разработке`,
  status_improvement:    (name) => `${name} — на улучшении`,
  status_for_sale:       (name) => `${name} — в продаже`,
  discontinued:          (name) => `${name} — снят с производства`,
  nelikvid:              (name) => `${name} — неликвид`,
  price_change:          (name) => `Изменение цены: ${name}`,
};

async function autoPublishNews({ type, product, changedBy, message = '' }) {
  try {
    const users = await User.find({
      role: { $in: ['owner', 'editor', 'viewer', 'designer'] },
      isPending: { $ne: true },
    }).lean();

    if (users.length === 0) return null;

    const productName = product.fullName || product.name;
    const title = NEWS_TYPE_TITLES[type]?.(productName) || productName;

    const recipients = users.map(u => ({
      userId: u._id,
      name:   u.name,
      email:  u.email,
      read:   u._id.toString() === changedBy.id?.toString(),
      readAt: u._id.toString() === changedBy.id?.toString() ? new Date() : null,
    }));

    const news = await News.create({
      type,
      title,
      message,
      product: {
        id:          product._id,
        name:        productName,
        brand:       product.brand || '',
        set:         product.set   || '',
        stock:       product.stock ?? 0,
        inTransit:   product.inTransit || false,
        images:      product.images      || [],
        driveImages: product.driveImages || [],
      },
      recipients,
      createdBy: changedBy,
    });

    // Отправляем уведомления (кроме автора)
    const notifyRecipients = users.filter(u => u._id.toString() !== changedBy.id?.toString());
    if (notifyRecipients.length > 0) {
      // Telegram (основной)
      sendNewsNotificationTelegram({ type, title, message, product }, notifyRecipients).catch(() => {});
      // Email (резерв)
      sendNewsNotification({ type, title, message, product }, notifyRecipients).catch(() => {});
    }

    return news;
  } catch (e) {
    console.error('Auto-publish news error:', e.message);
    return null;
  }
}

// GET /admin/news/unread-count — MUST be before /news/:id
router.get('/news/unread-count', async (req, res) => {
  try {
    const count = await News.countDocuments({
      $or: [
        { recipients: { $elemMatch: { userId: req.user._id, read: false } } },
        // созданные — всегда считаются прочитанными, не добавляем сюда
      ],
    });
    res.json({ count });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// POST /admin/news/read-all — MUST be before /news/:id
router.post('/news/read-all', async (req, res) => {
  try {
    await News.updateMany(
      { recipients: { $elemMatch: { userId: req.user._id, read: false } } },
      { $set: { 'recipients.$[r].read': true, 'recipients.$[r].readAt': new Date() } },
      { arrayFilters: [{ 'r.userId': req.user._id }] }
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// GET /admin/news — лента для текущего пользователя (viewer+)
router.get('/news', async (req, res) => {
  try {
    const uid = req.user._id.toString();
    const { page = 1, limit = 30 } = req.query;
    const skip = (Number(page) - 1) * Number(limit);

    const filter = { $or: [
      { 'recipients.userId': req.user._id },
      { 'createdBy.id': req.user._id },
    ]};

    const [news, total] = await Promise.all([
      News.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)).lean(),
      News.countDocuments(filter),
    ]);

    const result = news.map(n => {
      const rec  = n.recipients.find(r => r.userId.toString() === uid);
      const isCreator = n.createdBy?.id?.toString() === uid;
      return { ...n, read: rec ? rec.read : isCreator };
    });

    res.json({ news: result, total, pages: Math.ceil(total / Number(limit)) });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// POST /admin/news — создать новость (editor+)
router.post('/news', editor, async (req, res) => {
  try {
    const { type, title, message, images, productId, recipientIds } = req.body;
    if (!type || !title) return res.status(400).json({ message: 'Тип и заголовок обязательны' });

    const product = productId ? await Product.findById(productId).lean() : null;

    // Автоматически обновляем статус товара по типу новости
    if (product) {
      const statusMap = {
        discontinued: { productStatus: 'discontinued' },
        nelikvid:     { productStatus: 'nelikvid'     },
        out_of_stock: { stockStatus: 'out_of_stock', inStock: false },
        restocked:    { stockStatus: 'in_stock',     inStock: true  },
      };
      const updates = statusMap[type];
      if (updates) {
        await Product.findByIdAndUpdate(product._id, { $set: updates });
      }
    }

    let users;
    if (Array.isArray(recipientIds) && recipientIds.length > 0) {
      users = await User.find({ _id: { $in: recipientIds }, role: { $in: ['owner', 'editor', 'viewer', 'designer'] }, isPending: false }).lean();
    } else {
      users = await User.find({ role: { $in: ['owner', 'editor', 'viewer', 'designer'] }, isPending: false }).lean();
    }

    const recipients = users.map(u => ({ userId: u._id, name: u.name, email: u.email, read: false }));

    // Создатель всегда видит свою новость (помечается как прочитанная)
    const creatorInList = recipients.some(r => r.userId.toString() === req.user._id.toString());
    if (!creatorInList) {
      recipients.push({ userId: req.user._id, name: req.user.name, email: req.user.email, read: true });
    }

    const news = await News.create({
      type,
      title,
      message: message || '',
      images: images || [],
      product: product ? {
        id:          product._id,
        name:        product.fullName || product.name,
        brand:       product.brand,
        set:         product.set,
        stock:       product.stock,
        images:      product.images || [],
        driveImages: product.driveImages || [],
      } : undefined,
      recipients,
      createdBy: { id: req.user._id, name: req.user.name, email: req.user.email },
    });

    // Send notifications async — don't block response (исключаем автора)
    const notifyRecipients = users.filter(u => u._id.toString() !== req.user._id.toString());
    console.log(`[News] Created news "${title}", sending to ${notifyRecipients.length} recipients`);
    if (notifyRecipients.length > 0) {
      const newsData = {
        type,
        title,
        message: message || '',
        product: product ? {
          name:        product.fullName || product.name,
          stock:       product.stock,
          images:      product.images || [],
          driveImages: product.driveImages || [],
        } : null,
      };
      // Telegram (основной)
      sendNewsNotificationTelegram(newsData, notifyRecipients).catch(e => console.error('[News] Telegram send error:', e.message));
      // Email (резерв)
      sendNewsNotification(newsData, notifyRecipients).catch(e => console.error('[News] Email send error:', e.message));
    } else {
      console.log('[News] No recipients to notify (only author)');
    }

    res.status(201).json({ news });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// PATCH /admin/news/:id/read — отметить прочитанной
router.patch('/news/:id/read', async (req, res) => {
  try {
    await News.updateOne(
      { _id: req.params.id, 'recipients.userId': req.user._id },
      { $set: { 'recipients.$[r].read': true, 'recipients.$[r].readAt': new Date() } },
      { arrayFilters: [{ 'r.userId': req.user._id }] }
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// POST /admin/news/:id/sync — применить статус новости к товару (editor+)
const NEWS_STATUS_MAP = {
  discontinued: { productStatus: 'discontinued' },
  nelikvid:     { productStatus: 'nelikvid'     },
  out_of_stock: { stockStatus: 'out_of_stock', inStock: false },
  restocked:    { stockStatus: 'in_stock',     inStock: true  },
};

router.post('/news/:id/sync', editor, async (req, res) => {
  try {
    const news = await News.findById(req.params.id).lean();
    if (!news) return res.status(404).json({ message: 'Новость не найдена' });

    const updates = NEWS_STATUS_MAP[news.type];
    if (!updates) return res.status(400).json({ message: 'Этот тип новости не влияет на статус товара' });

    const productId = news.product?.id;
    if (!productId) return res.status(400).json({ message: 'К новости не привязан товар' });

    const updated = await Product.findByIdAndUpdate(
      productId,
      { $set: updates },
      { new: true, select: 'productStatus stockStatus inStock name' }
    );
    if (!updated) return res.status(404).json({ message: 'Товар не найден' });

    res.json({ ok: true, product: updated });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// DELETE /admin/news/:id — удалить (editor+)
router.delete('/news/:id', editor, async (req, res) => {
  try {
    await News.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// ── Product Review (Аудит ассортимента) ───────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

const ProductReview = require('../models/ProductReview');
const Audit = require('../models/Audit');
const { sendAuditNotification } = require('../lib/mailer');
const { sendAuditNotificationTelegram } = require('../lib/telegram');

// ── Audits Management ─────────────────────────────────────────────────────────

// GET /api/admin/audits — список всех аудитов
router.get('/audits', async (req, res) => {
  try {
    const audits = await Audit.find()
      .populate('createdBy', 'name email')
      .sort({ createdAt: -1 })
      .lean();
    res.json(audits);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/audits/active — активный аудит (или null)
router.get('/audits/active', async (req, res) => {
  try {
    const audit = await Audit.findOne({ status: 'active' })
      .populate('createdBy', 'name')
      .lean();
    res.json(audit);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/audits/:id — детали аудита
router.get('/audits/:id', async (req, res) => {
  try {
    const audit = await Audit.findById(req.params.id)
      .populate('createdBy', 'name email')
      .populate('frontmenProgress.frontman', 'name color sets brand')
      .lean();
    if (!audit) return res.status(404).json({ error: 'Аудит не найден' });
    res.json(audit);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/audits — создать новый аудит (editor+)
router.post('/audits', editor, async (req, res) => {
  try {
    const { name, deadline } = req.body;

    if (!name || !deadline) {
      return res.status(400).json({ error: 'Укажите название и дедлайн' });
    }

    // Проверить, нет ли уже активного аудита
    const existingActive = await Audit.findOne({ status: 'active' });
    if (existingActive) {
      return res.status(400).json({ error: 'Уже есть активный аудит. Завершите его перед созданием нового.' });
    }

    // Получить всех фронтменов с их товарами
    const frontmen = await Frontman.find({ userId: { $ne: null } }).populate('userId', 'email name telegramChatId');

    const frontmenProgress = await Promise.all(
      frontmen.map(async (fm) => {
        const totalProducts = await Product.countDocuments({ set: { $in: fm.sets }, brand: fm.brand });
        return {
          frontman: fm._id,
          totalProducts,
          reviewedProducts: 0,
          completedAt: null,
        };
      })
    );

    const audit = await Audit.create({
      name,
      deadline: new Date(deadline),
      createdBy: req.user._id,
      frontmenProgress,
      stats: {
        frontmenTotal: frontmen.length,
      },
    });

    // Отправить уведомления фронтменам
    const recipients = frontmen
      .filter(fm => fm.userId)
      .map(fm => ({
        email: fm.userId.email,
        name: fm.userId.name || fm.name,
        telegramChatId: fm.userId.telegramChatId,
      }));

    // Отправляем асинхронно, не ждём
    Promise.all([
      sendAuditNotification({ auditName: name, deadline }, recipients),
      sendAuditNotificationTelegram({ auditName: name, deadline }, recipients),
    ]).catch(e => console.error('[Audit] Notification error:', e));

    res.status(201).json(audit);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/audits/:id/complete — завершить аудит вручную (editor+)
router.post('/audits/:id/complete', editor, async (req, res) => {
  try {
    const audit = await Audit.findById(req.params.id);
    if (!audit) return res.status(404).json({ error: 'Аудит не найден' });
    if (audit.status !== 'active') return res.status(400).json({ error: 'Аудит уже завершён' });

    // Подсчитать статистику
    const reviews = await ProductReview.find({ audit: audit._id });
    const stats = {
      totalProducts: reviews.length,
      keep: reviews.filter(r => r.status === 'keep').length,
      improve: reviews.filter(r => r.status === 'improve').length,
      discontinue: reviews.filter(r => r.status === 'discontinue').length,
      frontmenTotal: audit.frontmenProgress.length,
      frontmenCompleted: audit.frontmenProgress.filter(fp => fp.completedAt).length,
    };

    audit.status = 'completed';
    audit.completedAt = new Date();
    audit.stats = stats;
    await audit.save();

    res.json(audit);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/admin/audits/:id — удалить аудит (editor+)
router.delete('/audits/:id', editor, async (req, res) => {
  try {
    await ProductReview.deleteMany({ audit: req.params.id });
    await Audit.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Frontman Review Interface ─────────────────────────────────────────────────

// GET /api/admin/review/my-sets — сеты текущего фронтмена для активного аудита
router.get('/review/my-sets', async (req, res) => {
  try {
    // Ищем ВСЕХ фронтменов с этим userId (может быть в нескольких брендах)
    const frontmen = await Frontman.find({ userId: req.user._id });
    if (!frontmen.length) return res.json({ sets: [], frontman: null, activeAudit: null, overdueAudits: [] });

    // Используем первого для имени/цвета, но собираем сеты со всех
    const primaryFrontman = frontmen[0];

    // Найти активный аудит
    const activeAudit = await Audit.findOne({ status: 'active' }).lean();

    // Найти просроченные незавершённые аудиты для всех фронтменов этого пользователя
    const frontmanIds = frontmen.map(f => f._id);
    const overdueAudits = await Audit.find({
      status: 'active',
      deadline: { $lt: new Date() },
      'frontmenProgress.frontman': { $in: frontmanIds },
      'frontmenProgress.completedAt': null,
    }).lean();

    // Фильтруем только те, где этот фронтмен не завершил
    const reallyOverdue = overdueAudits.filter(a => {
      return frontmanIds.some(fid => {
        const fp = a.frontmenProgress.find(p => p.frontman.toString() === fid.toString());
        return fp && !fp.completedAt;
      });
    });

    if (!activeAudit) {
      return res.json({
        sets: [],
        frontman: { _id: primaryFrontman._id, name: primaryFrontman.name, brand: primaryFrontman.brand, color: primaryFrontman.color },
        activeAudit: null,
        overdueAudits: reallyOverdue,
      });
    }

    // Собираем сеты со ВСЕХ фронтменов пользователя
    const allSetsData = [];
    for (const fm of frontmen) {
      for (const setSlug of fm.sets) {
        const [total, reviewed] = await Promise.all([
          Product.countDocuments({ set: setSlug, brand: fm.brand }),
          ProductReview.countDocuments({
            audit: activeAudit._id,
            frontman: fm._id,
            'productSnapshot.set': setSlug
          }),
        ]);
        allSetsData.push({ slug: setSlug, total, reviewed, brand: fm.brand, frontmanId: fm._id });
      }
    }

    res.json({
      sets: allSetsData,
      frontman: { _id: primaryFrontman._id, name: primaryFrontman.name, brand: primaryFrontman.brand, color: primaryFrontman.color },
      activeAudit: {
        _id: activeAudit._id,
        name: activeAudit.name,
        deadline: activeAudit.deadline,
      },
      overdueAudits: reallyOverdue,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/review/set/:setSlug/all — все товары сета с отзывами
router.get('/review/set/:setSlug/all', async (req, res) => {
  try {
    const { auditId } = req.query;
    const frontman = await Frontman.findOne({ userId: req.user._id });
    if (!frontman) return res.status(403).json({ error: 'Вы не являетесь фронтменом' });
    if (!frontman.sets.includes(req.params.setSlug)) {
      return res.status(403).json({ error: 'Этот сет не в вашем ведении' });
    }

    // Определить аудит
    let audit;
    if (auditId) {
      audit = await Audit.findById(auditId);
    } else {
      audit = await Audit.findOne({ status: 'active' });
    }

    if (!audit) {
      return res.status(400).json({ error: 'Нет активного аудита' });
    }

    // Получить все товары сета
    const products = await Product.find({
      set: req.params.setSlug,
      brand: frontman.brand,
    })
      .select('name fullName sku set brand price priceWholesale stock stockStatus productStatus images driveImages specs')
      .sort({ name: 1 })
      .lean();

    // Получить отзывы для этого аудита
    const productIds = products.map(p => p._id);
    const reviews = await ProductReview.find({
      audit: audit._id,
      frontman: frontman._id,
      product: { $in: productIds },
    }).lean();

    const reviewMap = {};
    reviews.forEach(r => { reviewMap[r.product.toString()] = r; });

    const productsWithReviews = products.map(p => ({
      ...p,
      review: reviewMap[p._id.toString()] || null,
    }));

    const isCompleted = products.length > 0 && reviews.length === products.length;

    res.json({
      products: productsWithReviews,
      frontmanId: frontman._id,
      isCompleted,
      total: products.length,
      reviewed: reviews.length,
      audit: { _id: audit._id, name: audit.name, deadline: audit.deadline, status: audit.status },
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/review — сохранить отзыв фронтмена
router.post('/review', async (req, res) => {
  try {
    const { productId, status, comment, suggestionPhotos, auditId } = req.body;

    if (!['keep', 'not_tried', 'improve', 'discontinue'].includes(status)) {
      return res.status(400).json({ error: 'Неверный статус' });
    }
    if ((status === 'not_tried' || status === 'improve' || status === 'discontinue') && !comment?.trim()) {
      return res.status(400).json({ error: 'Комментарий обязателен' });
    }

    const frontman = await Frontman.findOne({ userId: req.user._id });
    if (!frontman) return res.status(403).json({ error: 'Вы не являетесь фронтменом' });

    // Определить аудит
    let audit;
    if (auditId) {
      audit = await Audit.findById(auditId);
    } else {
      audit = await Audit.findOne({ status: 'active' });
    }

    if (!audit) {
      return res.status(400).json({ error: 'Нет активного аудита' });
    }

    // Нельзя редактировать завершённый аудит
    if (audit.status === 'completed') {
      return res.status(400).json({ error: 'Аудит уже завершён, редактирование недоступно' });
    }

    const product = await Product.findById(productId).lean();
    if (!product) return res.status(404).json({ error: 'Товар не найден' });

    if (!frontman.sets.includes(product.set)) {
      return res.status(403).json({ error: 'Этот товар не в вашем ведении' });
    }

    // Создать или обновить отзыв
    const review = await ProductReview.findOneAndUpdate(
      { audit: audit._id, product: productId, frontman: frontman._id },
      {
        audit: audit._id,
        product: productId,
        frontman: frontman._id,
        reviewer: req.user._id,
        status,
        comment: comment?.trim() || '',
        suggestionPhotos: suggestionPhotos || [],
        productSnapshot: {
          name: product.name,
          fullName: product.fullName,
          sku: product.sku,
          set: product.set,
          brand: product.brand,
          price: product.price,
          stock: product.stock,
          image: product.images?.[0] || '',
        },
      },
      { upsert: true, new: true }
    );

    // Обновить прогресс фронтмена в аудите
    const totalReviewed = await ProductReview.countDocuments({
      audit: audit._id,
      frontman: frontman._id,
    });
    const totalProducts = await Product.countDocuments({
      set: { $in: frontman.sets },
      brand: frontman.brand,
    });

    const isNowComplete = totalReviewed >= totalProducts;

    await Audit.updateOne(
      { _id: audit._id, 'frontmenProgress.frontman': frontman._id },
      {
        $set: {
          'frontmenProgress.$.reviewedProducts': totalReviewed,
          ...(isNowComplete && { 'frontmenProgress.$.completedAt': new Date() }),
        },
      }
    );

    res.json({ ok: true, review });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/review/results — результаты для админа (по сетам/статусам/аудитам)
router.get('/review/results', async (req, res) => {
  try {
    const { set, status, brand, auditId } = req.query;
    const match = {};

    // По умолчанию показываем активный аудит
    if (auditId) {
      match.audit = new (require('mongoose').Types.ObjectId)(auditId);
    } else {
      const activeAudit = await Audit.findOne({ status: 'active' });
      if (activeAudit) match.audit = activeAudit._id;
    }

    if (set)    match['productSnapshot.set']   = set;
    if (status) match.status = status;
    if (brand)  match['productSnapshot.brand'] = brand;

    const reviews = await ProductReview.find(match)
      .populate('audit', 'name deadline status')
      .populate('frontman', 'name color')
      .populate('reviewer', 'name email')
      .populate('product', 'images driveImages stock stockStatus productStatus')
      .sort({ updatedAt: -1 })
      .lean();

    res.json(reviews);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/review/stats — статистика по сетам для админа
router.get('/review/stats', async (req, res) => {
  try {
    const { auditId } = req.query;
    let auditMatch = {};

    if (auditId) {
      auditMatch.audit = new (require('mongoose').Types.ObjectId)(auditId);
    } else {
      const activeAudit = await Audit.findOne({ status: 'active' });
      if (activeAudit) auditMatch.audit = activeAudit._id;
    }

    const stats = await ProductReview.aggregate([
      { $match: auditMatch },
      {
        $group: {
          _id: { set: '$productSnapshot.set', status: '$status' },
          count: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: '$_id.set',
          statuses: { $push: { status: '$_id.status', count: '$count' } },
          total: { $sum: '$count' },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    res.json(stats);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/review/frontmen-progress — прогресс фронтменов по аудиту
router.get('/review/frontmen-progress', async (req, res) => {
  try {
    const { auditId } = req.query;
    const ObjectId = require('mongoose').Types.ObjectId;

    let audit;
    if (auditId) {
      audit = await Audit.findById(auditId);
    } else {
      audit = await Audit.findOne({ status: 'active' });
    }
    if (!audit) return res.json([]);

    const frontmen = await Frontman.find().lean();
    const result = [];

    for (const fm of frontmen) {
      if (!fm.sets || fm.sets.length === 0) continue;

      const totalProducts = await Product.countDocuments({ set: { $in: fm.sets } });
      const reviewedCount = await ProductReview.countDocuments({
        audit: audit._id,
        frontman: fm._id
      });

      result.push({
        _id: fm._id,
        name: fm.name,
        color: fm.color,
        brand: fm.brand || null,
        sets: fm.sets,
        total: totalProducts,
        reviewed: reviewedCount,
        progress: totalProducts > 0 ? Math.round((reviewedCount / totalProducts) * 100) : 0,
        completed: totalProducts > 0 && reviewedCount >= totalProducts
      });
    }

    // Сначала по направлению, внутри — кто ближе к концу аудита
    result.sort((a, b) => {
      if (a.brand !== b.brand) return (a.brand || 'zzz').localeCompare(b.brand || 'zzz');
      return b.progress - a.progress;
    });
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/review/grouped — товары со всеми голосами фронтменов (для модалки)
router.get('/review/grouped', async (req, res) => {
  try {
    const { auditId, set, status } = req.query;
    const ObjectId = require('mongoose').Types.ObjectId;

    let auditMatch = {};
    if (auditId) {
      auditMatch.audit = new ObjectId(auditId);
    } else {
      const activeAudit = await Audit.findOne({ status: 'active' });
      if (activeAudit) auditMatch.audit = activeAudit._id;
    }

    if (set) auditMatch['productSnapshot.set'] = set;
    if (status) auditMatch.status = status;

    const reviews = await ProductReview.find(auditMatch)
      .populate('frontman', 'name color')
      .populate('product', 'images driveImages')
      .sort({ 'productSnapshot.fullName': 1 })
      .lean();

    // Группируем по productId
    const grouped = {};
    reviews.forEach(r => {
      const pid = r.product?._id?.toString() || r.productSnapshot?.sku;
      if (!grouped[pid]) {
        grouped[pid] = {
          productId: pid,
          productSnapshot: r.productSnapshot,
          product: r.product,
          votes: []
        };
      }
      grouped[pid].votes.push({
        frontman: r.frontman,
        status: r.status,
        comment: r.comment,
        updatedAt: r.updatedAt
      });
    });

    // Сортируем голоса по дате
    Object.values(grouped).forEach(g => {
      g.votes.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    });

    res.json(Object.values(grouped));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/admin/review/:id — удалить отзыв (editor+)
router.delete('/review/:id', editor, async (req, res) => {
  try {
    await ProductReview.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// FEEDBACK — обратная связь от фронтменов
// ══════════════════════════════════════════════════════════════════════════════

// GET /api/admin/feedback — список всех заявок
router.get('/feedback', async (req, res) => {
  try {
    const { status, priority, frontman, product, limit = 50, skip = 0 } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (priority) filter.priority = priority;
    if (frontman) filter.frontman = frontman;
    if (product) filter.product = product;

    const [feedbacks, total, newCount] = await Promise.all([
      Feedback.find(filter)
        .populate('product', 'name fullName sku images')
        .populate('frontman', 'name phone channel')
        .populate('assignedTo', 'name email')
        .sort({ createdAt: -1 })
        .skip(Number(skip))
        .limit(Number(limit)),
      Feedback.countDocuments(filter),
      Feedback.countDocuments({ status: 'new' })
    ]);

    res.json({ feedbacks, total, newCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/feedback/count — счётчик новых заявок (для бейджа в меню)
router.get('/feedback/count', async (req, res) => {
  try {
    const newCount = await Feedback.countDocuments({ status: 'new' });
    const inProgressCount = await Feedback.countDocuments({ status: 'in_progress' });
    res.json({ newCount, inProgressCount, total: newCount + inProgressCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/feedback/:id — одна заявка
router.get('/feedback/:id', async (req, res) => {
  try {
    const feedback = await Feedback.findById(req.params.id)
      .populate('product', 'name fullName sku images productStatus improvementHistory')
      .populate('frontman', 'name phone channel sets brand')
      .populate('assignedTo', 'name email')
      .populate('comments.author', 'name email')
      .populate('resolution.resolvedBy', 'name email');

    if (!feedback) return res.status(404).json({ error: 'Заявка не найдена' });
    res.json(feedback);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/feedback — создать заявку (от фронтмена)
router.post('/feedback', async (req, res) => {
  try {
    const { productId, frontmanId, type, priority, problem, alternatives } = req.body;

    if (!productId || !frontmanId || !type || !problem?.description) {
      return res.status(400).json({ error: 'Не все обязательные поля заполнены' });
    }

    const feedback = await Feedback.create({
      product: productId,
      frontman: frontmanId,
      type,
      priority: priority || 'medium',
      problem: {
        description: problem.description,
        media: problem.media || []
      },
      alternatives: {
        description: alternatives?.description || '',
        media: alternatives?.media || []
      },
      statusHistory: [{ from: null, to: 'new', changedBy: req.user._id }]
    });

    const populated = await Feedback.findById(feedback._id)
      .populate('product', 'name fullName sku images')
      .populate('frontman', 'name phone channel');

    res.status(201).json(populated);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/feedback/:id — обновить заявку (статус, решение, комментарий)
router.patch('/feedback/:id', editor, async (req, res) => {
  try {
    const feedback = await Feedback.findById(req.params.id);
    if (!feedback) return res.status(404).json({ error: 'Заявка не найдена' });

    const { status, resolution, comment, assignedTo, deadline, startedAt, improvementSpec } = req.body;
    const oldStatus = feedback.status;

    // Обновляем assignedTo
    if (assignedTo !== undefined) {
      feedback.assignedTo = assignedTo || null;
    }

    // Обновляем deadline
    if (deadline !== undefined) {
      feedback.deadline = deadline || null;
    }

    // Обновляем startedAt
    if (startedAt !== undefined) {
      feedback.startedAt = startedAt || null;
    }

    // Обновляем техлист
    if (improvementSpec) {
      feedback.improvementSpec = {
        description: improvementSpec.description || '',
        media: improvementSpec.media || [],
        createdAt: new Date(),
        createdBy: req.user._id,
      };
    }

    // Добавляем комментарий
    if (comment) {
      feedback.comments.push({
        author: req.user._id,
        authorName: req.user.name,
        text: comment
      });
    }

    // Меняем статус
    if (status && status !== oldStatus) {
      feedback.status = status;
      feedback.statusHistory.push({
        from: oldStatus,
        to: status,
        changedBy: req.user._id
      });

      // Если статус "в работе" — записываем startedAt
      if (status === 'in_progress' && !feedback.startedAt) {
        feedback.startedAt = new Date();
      }

      // Если статус "на улучшении" — проверяем наличие техлиста
      if (status === 'improvement') {
        const hasSpec = feedback.improvementSpec?.description || improvementSpec?.description;
        if (!hasSpec) {
          return res.status(400).json({ error: 'Нельзя отправить на улучшение без техлиста' });
        }
        await Product.findByIdAndUpdate(feedback.product, {
          productStatus: 'improvement'
        });
      }

      // Если статус "решена" — сохраняем решение и добавляем в историю улучшений
      if (status === 'resolved' && resolution) {
        feedback.resolution = {
          description: resolution.description || '',
          media: resolution.media || [],
          resolvedAt: new Date(),
          resolvedBy: req.user._id
        };

        // Возвращаем продукту статус "for_sale" и добавляем в историю
        const product = await Product.findById(feedback.product);
        if (product) {
          product.productStatus = 'for_sale';
          product.improvementHistory = product.improvementHistory || [];
          product.improvementHistory.push({
            feedbackId: feedback._id,
            date: new Date(),
            resolvedBy: req.user._id,
            resolvedByName: req.user.name,
            problem: feedback.problem.description,
            solution: resolution.description || '',
            beforeMedia: feedback.problem.media || [],
            afterMedia: resolution.media || []
          });
          await product.save();
        }
      }
    }

    await feedback.save();

    const populated = await Feedback.findById(feedback._id)
      .populate('product', 'name fullName sku images productStatus')
      .populate('frontman', 'name phone channel')
      .populate('assignedTo', 'name email')
      .populate('comments.author', 'name email');

    res.json(populated);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/admin/feedback/:id — удалить заявку
router.delete('/feedback/:id', admin, async (req, res) => {
  try {
    await Feedback.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════════════════════════════════════════════════════════════════════════
// TECH REQUESTS — заявки на техлист от навигаторов
// ══════════════════════════════════════════════════════════════════════════════

const TR_POPULATE = [
  { path: 'createdBy',  select: 'name email role' },
  { path: 'assignedTo', select: 'name email' },
];

// GET /api/admin/tech-requests — список заявок
router.get('/tech-requests', async (req, res) => {
  try {
    const { status, priority, createdBy, limit = 100, skip = 0 } = req.query;
    const filter = {};
    if (status)    filter.status = status;
    if (priority)  filter.priority = priority;
    if (createdBy) filter.createdBy = createdBy;

    const [requests, total, newCount] = await Promise.all([
      TechRequest.find(filter)
        .populate(TR_POPULATE)
        .sort({ createdAt: -1 })
        .skip(Number(skip))
        .limit(Number(limit)),
      TechRequest.countDocuments(filter),
      TechRequest.countDocuments({ status: 'new' }),
    ]);

    res.json({ requests, total, newCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/tech-requests/count — бейдж в меню
router.get('/tech-requests/count', async (req, res) => {
  try {
    const [newCount, inProgressCount] = await Promise.all([
      TechRequest.countDocuments({ status: 'new' }),
      TechRequest.countDocuments({ status: 'in_progress' }),
    ]);
    res.json({ newCount, inProgressCount, total: newCount + inProgressCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/tech-requests/:id — одна заявка
router.get('/tech-requests/:id', async (req, res) => {
  try {
    const request = await TechRequest.findById(req.params.id)
      .populate(TR_POPULATE)
      .populate('comments.author', 'name email')
      .populate('result.doneBy', 'name email');

    if (!request) return res.status(404).json({ error: 'Заявка не найдена' });
    res.json(request);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/tech-requests — создать заявку (навигатор)
router.post('/tech-requests', async (req, res) => {
  try {
    const { client, item, symbols, spec, priority, deadline } = req.body;

    if (!client?.name?.trim())      return res.status(400).json({ error: 'Укажите имя клиента' });
    if (!client?.legalStatus)       return res.status(400).json({ error: 'Укажите юридический статус клиента' });
    if (!item?.dimensions?.trim())  return res.status(400).json({ error: 'Укажите размеры изделия' });
    if (!item?.color?.trim())       return res.status(400).json({ error: 'Укажите цвет изделия' });
    if (!spec?.description?.trim()) return res.status(400).json({ error: 'Заполните техническое задание' });

    if (COMPANY_REQUIRED.includes(client.legalStatus) && !client.companyName?.trim()) {
      return res.status(400).json({ error: 'Для юридического лица обязательно название компании' });
    }

    const last = await TechRequest.findOne().sort({ number: -1 }).select('number');

    const request = await TechRequest.create({
      number: (last?.number || 0) + 1,
      createdBy: req.user._id,
      client: {
        name:        client.name.trim(),
        legalStatus: client.legalStatus,
        companyName: client.companyName?.trim() || '',
        phone:       client.phone?.trim() || '',
      },
      item: {
        name:       item.name?.trim() || '',
        dimensions: item.dimensions.trim(),
        color:      item.color.trim(),
        quantity:   Number(item.quantity) || 1,
      },
      symbols: {
        has:         !!symbols?.has,
        types:       symbols?.types || [],
        description: symbols?.description || '',
        media:       symbols?.media || [],
      },
      spec: {
        description: spec.description.trim(),
        media:       spec.media || [],
      },
      priority: priority || 'medium',
      deadline: deadline || null,
      statusHistory: [{ from: null, to: 'new', changedBy: req.user._id }],
    });

    const populated = await TechRequest.findById(request._id).populate(TR_POPULATE);
    res.status(201).json(populated);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// PATCH /api/admin/tech-requests/:id — статус, ответственный, срок, результат, комментарий
router.patch('/tech-requests/:id', editor, async (req, res) => {
  try {
    const request = await TechRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Заявка не найдена' });

    const { status, assignedTo, deadline, priority, result, comment, rejectReason } = req.body;
    const oldStatus = request.status;

    if (assignedTo !== undefined) request.assignedTo = assignedTo || null;
    if (deadline   !== undefined) request.deadline   = deadline || null;
    if (priority)                 request.priority   = priority;
    if (rejectReason !== undefined) request.rejectReason = rejectReason;

    if (result) {
      request.result = {
        description: result.description || '',
        media:       result.media || [],
        doneAt:      new Date(),
        doneBy:      req.user._id,
      };
    }

    if (comment) {
      request.comments.push({ author: req.user._id, authorName: req.user.name, text: comment });
    }

    if (status && status !== oldStatus) {
      // Нельзя закрыть заявку без результата (готового техлиста)
      if (status === 'done' && !(request.result?.description || result?.description)) {
        return res.status(400).json({ error: 'Нельзя закрыть заявку без результата — опишите готовый техлист' });
      }
      request.status = status;
      request.statusHistory.push({ from: oldStatus, to: status, changedBy: req.user._id });
      if (status === 'in_progress' && !request.startedAt) request.startedAt = new Date();
    }

    await request.save();

    const populated = await TechRequest.findById(request._id)
      .populate(TR_POPULATE)
      .populate('comments.author', 'name email');

    res.json(populated);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// DELETE /api/admin/tech-requests/:id — удалить заявку
router.delete('/tech-requests/:id', admin, async (req, res) => {
  try {
    await TechRequest.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// =====================
// PRODUCT REQUESTS (фронтмен → заказ товара, инбокс закупщика)
// =====================

// Доступ к инбоксу заказов: владелец или пользователь с флагом canOrderProducts
const canOrders = (req, res, next) => {
  if (req.user?.role === 'owner' || req.user?.role === 'purchaser' || req.user?.canOrderProducts) return next();
  return res.status(403).json({ message: 'Нет доступа к заказам товаров' });
};

// Цену закупки и дату поставки ставит закупщик (и владелец)
const isPurchaser = user => user?.role === 'owner' || user?.role === 'purchaser' || user?.canOrderProducts;

const PR_TYPE_LABEL = { new: 'Новый товар', catalog: 'Заказ с каталога', test: 'Тестовый продукт', real: 'Заказ товара' };

// POST /api/admin/product-requests — создать заявку (любой фронтмен: protect+warehouse)
router.post('/product-requests', async (req, res) => {
  try {
    const { type, photo, photos, name, quantity, dimensions, color, note, product, sku } = req.body;

    if (!['new', 'catalog'].includes(type)) return res.status(400).json({ error: 'Выберите тип заявки' });
    if (!name?.trim())                      return res.status(400).json({ error: 'Укажите название товара' });

    const photoList = Array.isArray(photos) ? photos.filter(Boolean) : (photo ? [photo] : []);
    const qty = Number(quantity);
    const qtyVal = Number.isFinite(qty) && qty > 0 ? Math.floor(qty) : null;

    const last = await ProductRequest.findOne().sort({ number: -1 }).select('number');

    const request = await ProductRequest.create({
      number:        (last?.number || 0) + 1,
      createdBy:     req.user._id,
      createdByName: req.user.name || '',
      type,
      product:    (type === 'catalog' && isValidId(product)) ? product : undefined,
      sku:        (sku || '').trim(),
      photo:      photoList[0] || '',
      photos:     photoList,
      name:       name.trim(),
      quantity:   qtyVal,
      dimensions: (dimensions || '').trim(),
      color:      (color || '').trim(),
      note:       (note || '').trim(),
      status:     'new',
    });

    // Уведомить закупщиков в Telegram (если привязан бот)
    try {
      const recipients = await User.find({ $or: [{ canOrderProducts: true }, { role: 'purchaser' }] })
        .select('telegramChatId').lean();
      const caption = `🛒 Новая заявка №${request.number} · ${PR_TYPE_LABEL[type]}\n` +
        `Товар: ${request.name}\n` +
        (request.quantity ? `Количество: ${request.quantity} шт\n` : '') +
        (request.dimensions ? `Размеры: ${request.dimensions}\n` : '') +
        (request.color ? `Цвет: ${request.color}\n` : '') +
        (request.note ? `Примечание: ${request.note}\n` : '') +
        `От: ${request.createdByName || 'фронтмен'}`;
      for (const u of recipients) {
        if (!u.telegramChatId) continue;
        if (request.photo) await sendTelegramPhoto(u.telegramChatId, request.photo, caption);
        else               await sendTelegramMessage(u.telegramChatId, caption);
      }
    } catch (e) { console.error('[product-requests] telegram notify failed:', e.message); }

    res.status(201).json(request);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// GET /api/admin/product-requests/mine — свои заявки (для страницы фронтмена)
router.get('/product-requests/mine', async (req, res) => {
  try {
    const requests = await ProductRequest.find({ createdBy: req.user._id })
      .sort({ createdAt: -1 }).limit(50);
    res.json({ requests });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Этапы доски закупки (по порядку). active — всё, что не завершено.
const PR_STAGES = ['new', 'searching', 'supplier_select', 'done'];

function sanitizeSuppliers(list) {
  if (!Array.isArray(list)) return null;
  return list.map(s => {
    const price = Number(s.price);
    return {
      name:     String(s.name || '').trim(),
      price:    Number.isFinite(price) && price > 0 ? price : null,
      currency: ['сом', '₸', '$'].includes(s.currency) ? s.currency : 'сом',
      terms:    String(s.terms || '').trim(),
      note:     String(s.note || '').trim(),
      chosen:   !!s.chosen,
    };
  });
}

// GET /api/admin/product-requests/count — бейдж (не завершённые). Доступно всем в админке
router.get('/product-requests/count', async (req, res) => {
  try {
    const activeCount = await ProductRequest.countDocuments({ status: { $ne: 'done' }, movedToLaunch: null });
    res.json({ activeCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/product-requests — общий список заявок (виден всем в админке)
router.get('/product-requests', async (req, res) => {
  try {
    const { status, type } = req.query;
    const filter = { movedToLaunch: null };   // переехавшие в тестовую продажу здесь не нужны
    if (status) filter.status = status;
    if (type)   filter.type   = type;

    const [requests, activeCount] = await Promise.all([
      ProductRequest.find(filter)
        .populate('createdBy', 'name email')
        .populate('doneBy', 'name')
        .sort({ createdAt: -1 })
        .limit(500),
      ProductRequest.countDocuments({ status: { $ne: 'done' }, movedToLaunch: null }),
    ]);
    res.json({ requests, activeCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/product-requests/:id — правка заявки, перенос по этапам, поставщики.
// Права раздельные:
//   • содержимое заявки (название, кол-во, фото, характеристики) — автор или редактор,
//     закупщик его НЕ трогает;
//   • этап (status), поставщики, итоговая цена/срок — закупщик (и владелец).
router.patch('/product-requests/:id', async (req, res) => {
  try {
    const request = await ProductRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Заявка не найдена' });

    const { status, purchasePrice, deliveryDate, purchaseNote } = req.body;
    const isOwnerEditor = ['owner', 'editor'].includes(req.user.role);
    const isCreator     = String(request.createdBy) === String(req.user._id);
    const purch         = isPurchaser(req.user);

    // ── Содержимое заявки ── правит автор или редактор, но не закупщик
    const contentFields = ['name', 'sku', 'dimensions', 'color', 'note'];
    const touchesContent = contentFields.some(f => req.body[f] !== undefined)
      || req.body.quantity !== undefined || Array.isArray(req.body.photos);
    if (touchesContent) {
      if (!(isOwnerEditor || isCreator)) {
        return res.status(403).json({ error: 'Содержимое заявки меняет автор или редактор, не закупщик' });
      }
      for (const f of contentFields) {
        if (req.body[f] !== undefined) request[f] = String(req.body[f]).trim();
      }
      if (req.body.quantity !== undefined) {
        const q = Number(req.body.quantity);
        request.quantity = isNaN(q) || q <= 0 ? null : Math.floor(q);
      }
      if (Array.isArray(req.body.photos)) {
        request.photos = req.body.photos.filter(Boolean);
        request.photo  = request.photos[0] || '';
      }
    }

    // ── Поставщики ── ведёт закупщик
    if (req.body.suppliers !== undefined) {
      if (!purch) return res.status(403).json({ error: 'Поставщиков ведёт закупщик' });
      request.suppliers = sanitizeSuppliers(req.body.suppliers) || [];
    }

    // ── Итоговая цена/срок ── закупщик
    if (purchasePrice !== undefined || deliveryDate !== undefined || purchaseNote !== undefined) {
      if (!purch) return res.status(403).json({ error: 'Цену закупки и дату поставки ставит закупщик' });
      if (purchasePrice !== undefined) {
        const p = Number(purchasePrice);
        request.purchasePrice = isNaN(p) || p <= 0 ? null : p;
      }
      if (deliveryDate !== undefined) request.deliveryDate = deliveryDate ? new Date(deliveryDate) : null;
      if (purchaseNote !== undefined) request.purchaseNote = String(purchaseNote).trim();
    }

    // ── Этап доски ── двигает закупщик
    if (status !== undefined) {
      if (!PR_STAGES.includes(status)) return res.status(400).json({ error: 'Неверный этап' });
      if (!purch) return res.status(403).json({ error: 'Этап меняет закупщик' });
      request.status = status;
      if (status === 'done') {
        request.doneBy = req.user._id; request.doneByName = req.user.name || ''; request.doneAt = new Date();
      } else {
        request.doneBy = null; request.doneByName = ''; request.doneAt = null;
      }
    }

    await request.save();
    const populated = await ProductRequest.findById(request._id)
      .populate('createdBy', 'name email').populate('doneBy', 'name');
    res.json(populated);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// DELETE /api/admin/product-requests/:id — снять заявку (владелец, закупщик или её автор)
router.delete('/product-requests/:id', async (req, res) => {
  try {
    const request = await ProductRequest.findById(req.params.id);
    if (!request) return res.json({ ok: true });
    const isOwner   = req.user.role === 'owner' || req.user.canOrderProducts;
    const isCreator = String(request.createdBy) === String(req.user._id);
    if (!isOwner && !isCreator) return res.status(403).json({ error: 'Нет доступа' });
    await request.deleteOne();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// =====================
// PRODUCT LAUNCH — тестовая продажа нового товара, самый первый этап:
// контент (Зайнагуль) → дизайн → опубликовано → заявки клиентов → заявка на заказ партии
// =====================

// Кто двигает карточку: контент-менеджер всегда; дизайнер и таргетолог — только со своего этапа.
const canMoveLaunch = (user, fromStage, toStage) => {
  if (isContentManager(user)) return true;
  if (isDesignerUser(user)) return fromStage === 'design' && toStage === 'review';
  return isAdsManager(user) && fromStage === 'target' && toStage === 'feedback';
};

const sanitizeLinks = (list) => (Array.isArray(list) ? list : [])
  .map(l => ({ platform: String(l?.platform || '').trim(), url: String(l?.url || '').trim() }))
  .filter(l => l.platform || l.url);

// День замера: одна строка на дату, время отбрасываем. Без даты замер не принимаем —
// иначе цифры незаметно упадут на сегодня.
const dayStart = (v) => {
  if (!v) return null;
  const d = new Date(v);
  if (isNaN(d)) return null;
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
};
const sameDay = (a, b) => a && b && new Date(a).toISOString().slice(0, 10) === new Date(b).toISOString().slice(0, 10);

// Пустое значение метрики = «ещё не считали», а не ноль
const numOrNull = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

// GET /api/admin/product-launches/designers — кого можно назначить исполнителем
router.get('/product-launches/designers', async (req, res) => {
  try {
    const designers = await User.find({ role: 'designer' }).select('name email').sort({ name: 1 }).lean();
    res.json({ designers });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/product-launches/count — бейдж (незавершённые)
router.get('/product-launches/count', async (req, res) => {
  try {
    const activeCount = await ProductLaunch.countDocuments({ stage: { $ne: 'done' } });
    res.json({ activeCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/product-launches/rev — «отпечаток» состояния доски.
// Доску открывают несколько человек сразу, и этап двигают по очереди: чтобы чужие
// изменения появлялись сами, клиент часто дёргает этот роут и перезагружает доску
// целиком, только когда отпечаток изменился: два запроса по индексам вместо 300 карточек.
// В отпечаток входит и количество — иначе удаление карточки осталось бы незамеченным.
router.get('/product-launches/rev', async (req, res) => {
  try {
    const [[last], count] = await Promise.all([
      ProductLaunch.find().sort({ updatedAt: -1 }).limit(1).select('updatedAt').lean(),
      ProductLaunch.countDocuments(),
    ]);
    res.json({ rev: `${last?.updatedAt ? new Date(last.updatedAt).getTime() : 0}-${count}` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/product-launches — доска целиком (видна всем в админке)
router.get('/product-launches', async (req, res) => {
  try {
    const filter = {};
    if (req.query.stage) filter.stage = req.query.stage;

    const [launches, activeCount] = await Promise.all([
      ProductLaunch.find(filter)
        .populate('product', 'name fullName sku images stock price productStatus brand set isSupplied supplier')
        .populate('design.assignee', 'name')
        .populate('request', 'number status')
        // Количество менеджер пишет в заявке, из которой вырос тест: на доске и
        // в выгрузке нужно то самое число, а не проставленное позже.
        .populate('fromRequest', 'number quantity createdByName')
        .sort({ createdAt: -1 })
        .limit(300),
      ProductLaunch.countDocuments({ stage: { $ne: 'done' } }),
    ]);

    // Карточкам без каталожного товара ищем пару в каталоге: менеджеры предлагают то,
    // что у нас уже есть, и на доске это должно быть видно сразу — вместе с «привязать».
    // Карточка, заведённая под сам тест (test_sale), каталогом не считается.
    const orphans = launches.filter(l => !isCatalogProduct(l.product));
    let withMatch = launches;
    if (orphans.length) {
      const products = await Product.find({ productStatus: { $nin: ['test_sale', 'planned', 'in_development'] } })
        .select('name fullName sku images supplier stock productStatus').lean();
      const matches = new Map();
      for (const l of orphans) {
        const m = findCatalogMatch(l, products);
        if (m) matches.set(String(l._id), {
          _id:   m.product._id,
          name:  m.product.fullName || m.product.name,
          sku:   m.product.sku || '',
          image: m.product.images?.[0] || '',
          stock: m.product.stock,
          score: Number(m.score.toFixed(2)),
          exact: m.exact,
        });
      }
      withMatch = launches.map(l => {
        const hit = matches.get(String(l._id));
        return hit ? { ...l.toObject(), catalogMatch: hit } : l;
      });
    }

    res.json({ launches: withMatch, activeCount });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/product-launches — завести товар, найденный в интернете.
// Каталожной карточки у него ещё нет: только название и то, что собрала Зайнагуль.
//
// Два входа на доску:
//   контент-менеджер → сразу «Контент», он же ведёт товар дальше;
//   любой другой сотрудник → «Предложено менеджерами» — заявка на рассмотрение.
// Менеджер не может закинуть товар мимо рассмотрения, поэтому этап ему не выбирают.
router.post('/product-launches', async (req, res) => {
  try {
    const { name, photos, sourceUrl, description, supplier } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Укажите название товара' });

    // Тот, кто ведёт доску, может завести карточку сразу на нужном этапе (плюсик в колонке).
    // Менеджеру этап не выбирают — его товар всегда идёт на рассмотрение.
    const contentMgr = isContentManager(req.user);
    const asked = String(req.body.stage || '');
    const stage = contentMgr ? (PL_STAGES.includes(asked) ? asked : 'content') : 'proposed';

    const photoList = Array.isArray(photos) ? photos.filter(Boolean) : [];
    const launch = await ProductLaunch.create({
      number: await nextNumber(),
      name:   name.trim(),
      image:  photoList[0] || '',
      stage,
      // Кто заводит товар — знает, откуда он; если не указали, пробуем понять по названию и ссылке
      supplier: String(supplier || '').trim() || detectSupplier({ name, sourceUrl }),
      content: {
        photos:       photoList,
        sourceUrl:    String(sourceUrl || '').trim(),
        description:  String(description || '').trim(),
        filledBy:     photoList.length || sourceUrl || description ? req.user._id : undefined,
        filledByName: photoList.length || sourceUrl || description ? (req.user.name || '') : '',
        filledAt:     photoList.length || sourceUrl || description ? new Date() : undefined,
      },
      createdBy:     req.user._id,
      createdByName: req.user.name || '',
    });

    await notifyStage(launch, stage);
    res.status(201).json(launch);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// POST /api/admin/product-launches/:id/product — завести карточку товара в каталоге
// прямо с этапа дизайна: имя, фото и описание берутся из теста, карточка сразу привязывается.
router.post('/product-launches/:id/product', async (req, res) => {
  try {
    if (!isContentManager(req.user) && !isDesignerUser(req.user)) {
      return res.status(403).json({ error: 'Нет доступа' });
    }
    const launch = await ProductLaunch.findById(req.params.id);
    if (!launch) return res.status(404).json({ error: 'Карточка не найдена' });
    if (launch.product) return res.status(409).json({ error: 'Товар уже привязан к этому тесту' });

    const product = await Product.create({
      name:           launch.name,
      fullName:       launch.name,
      brand:          'matkasym-home',
      category:       'other',
      price:          0,
      priceUndefined: true,          // цену узнаем у поставщика на этапе заявки
      productStatus:  'test_sale',
      isSupplied:     true,          // товар не наш, найден у стороннего продавца
      supplier:       launch.supplier ? { company: launch.supplier } : undefined,
      description:    launch.content?.description || '',
      images:         launch.content?.photos?.length ? [...launch.content.photos] : [],
    });

    await ProductLog.create({
      action:      'added',
      productId:   product._id,
      productName: product.fullName || product.name,
      sku:         product.sku || '',
      brand:       product.brand || '',
      source:      'manual',
      changedBy:   { id: req.user._id, name: req.user.name, email: req.user.email },
    });

    launch.product     = product._id;
    launch.productName = product.fullName || product.name;
    launch.sku         = product.sku || '';
    if (!launch.image) launch.image = product.images?.[0] || '';
    await launch.save();

    const populated = await ProductLaunch.findById(launch._id)
      .populate('product', 'name fullName sku images stock price productStatus brand set isSupplied supplier')
      .populate('design.assignee', 'name')
      .populate('request', 'number status');
    res.status(201).json({ launch: populated, product });
  } catch (e) { res.status(400).json({ error: mongoErr(e) }); }
});

// POST /api/admin/product-launches/:id/order-request — спрос подтвердился:
// заводим заявку на заказ первой партии и закрываем тестовую продажу.
//
// Если карточка выросла из заявки менеджера (fromRequest), новую не плодим, а
// возвращаем исходную в инбокс закупки: у неё свой номер, автор и количество —
// закупщик ждёт именно её.
router.post('/product-launches/:id/order-request', async (req, res) => {
  try {
    if (!isContentManager(req.user)) return res.status(403).json({ error: 'Нет доступа' });

    const launch = await ProductLaunch.findById(req.params.id);
    if (!launch) return res.status(404).json({ error: 'Карточка не найдена' });
    if (launch.request) return res.status(409).json({ error: 'Заявка по этому товару уже создана' });

    const qty = Number(req.body?.quantity);
    const qtyVal = Number.isFinite(qty) && qty > 0 ? Math.floor(qty) : null;
    const sumBy = (key) => (launch.results || []).reduce((sum, r) => sum + (r[key] || 0), 0);
    const totalInquiries = sumBy('inquiries');
    const totalOrdered   = sumBy('ordered');
    const photoList = launch.content?.photos?.length ? launch.content.photos : (launch.image ? [launch.image] : []);
    const noteParts = [
      `Тестовая продажа №${launch.number}`,
      totalInquiries ? `переходов по ссылке: ${totalInquiries}` : '',
      totalOrdered ? `заказали: ${totalOrdered}` : '',
      launch.content?.sourceUrl ? `источник: ${launch.content.sourceUrl}` : '',
      String(req.body?.note || '').trim(),
    ].filter(Boolean);

    // «Заказ с каталога» — только если товар и правда каталожный: карточка под сам
    // тест (test_sale) заявку типом не меняет, это по-прежнему новинка.
    const linked = launch.product
      ? await Product.findById(launch.product).select('productStatus').lean()
      : null;
    const fromCatalog = isCatalogProduct(linked);

    const origin = launch.fromRequest ? await ProductRequest.findById(launch.fromRequest) : null;
    let request;

    if (origin) {
      origin.movedToLaunch = null;                       // снова видна в «Заявках на заказ»
      if (launch.product && !origin.product) origin.product = launch.product;
      if (launch.sku && !origin.sku)         origin.sku     = launch.sku;
      if (fromCatalog && origin.type === 'new') origin.type = 'catalog';
      if (qtyVal) origin.quantity = qtyVal;
      origin.note = [origin.note, noteParts.join(' · ')].filter(Boolean).join(' · ');
      await origin.save();
      request = origin;
    } else {
      const last = await ProductRequest.findOne().sort({ number: -1 }).select('number');
      request = await ProductRequest.create({
        number:        (last?.number || 0) + 1,
        createdBy:     req.user._id,
        createdByName: req.user.name || '',
        // товар уже в каталоге — это заказ с каталога, а не заявка на новинку
        type:          fromCatalog ? 'catalog' : 'new',
        product:       launch.product || undefined,
        sku:           launch.sku || '',
        photo:         photoList[0] || '',
        photos:        photoList,
        name:          launch.productName || launch.name,
        quantity:      qtyVal,
        note:          noteParts.join(' · '),
        status:        'new',
      });
    }

    launch.request = request._id;
    launch.outcome = 'ordered';
    launch.stage   = 'done';
    await launch.save();

    // Закупщикам — та же сводка, что и по обычной заявке фронтмена
    try {
      const recipients = await User.find({ $or: [{ canOrderProducts: true }, { role: 'purchaser' }] })
        .select('telegramChatId').lean();
      const caption = `🛒 Заявка №${request.number} · ${origin ? 'вернулась в закуп' : 'по итогам тестовой продажи'}\n` +
        `Товар: ${request.name}\n` +
        (totalInquiries ? `Переходов по ссылке: ${totalInquiries}\n` : '') +
        (totalOrdered ? `Заказали: ${totalOrdered}\n` : '') +
        (request.quantity ? `Количество: ${request.quantity} шт\n` : '') +
        `От: ${request.createdByName || ''}`;
      for (const u of recipients) {
        if (!u.telegramChatId) continue;
        if (request.photo) await sendTelegramPhoto(u.telegramChatId, request.photo, caption);
        else               await sendTelegramMessage(u.telegramChatId, caption);
      }
    } catch (e) { console.error('[product-launch] telegram notify failed:', e.message); }

    res.status(201).json({ launch, request });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// PATCH /api/admin/product-launches/:id — контент, дизайн, публикация, результат, этап.
// Права: контент/публикация/результат — контент-менеджер; блок дизайна — дизайнер тоже.
router.patch('/product-launches/:id', async (req, res) => {
  try {
    const launch = await ProductLaunch.findById(req.params.id);
    if (!launch) return res.status(404).json({ error: 'Карточка не найдена' });

    const {
      content, design, review, publish, target, result, dayResult, removeResultDate,
      stage, name, product, outcome, supplier,
    } = req.body;
    const contentMgr = isContentManager(req.user);
    const designer   = isDesignerUser(req.user);
    const ads        = isAdsManager(req.user);
    let assignedTo   = null;

    if (name !== undefined) {
      if (!contentMgr) return res.status(403).json({ error: 'Название меняет контент-менеджер' });
      if (!String(name).trim()) return res.status(400).json({ error: 'Название не может быть пустым' });
      launch.name = String(name).trim();
    }

    // Поставщик (IKEA, Temu…) — по нему на доске рисуют логотип источника
    if (supplier !== undefined) {
      if (!contentMgr && !designer) return res.status(403).json({ error: 'Нет доступа' });
      launch.supplier = String(supplier || '').trim();
    }

    // Дизайнеры завели карточку в каталоге — привязываем её к тестовой продаже
    if (product !== undefined) {
      if (!contentMgr && !designer) return res.status(403).json({ error: 'Нет доступа' });
      if (isValidId(product)) {
        const p = await Product.findById(product).select('name fullName sku images supplier');
        if (!p) return res.status(404).json({ error: 'Товар не найден' });
        launch.product     = p._id;
        launch.productName = p.fullName || p.name || '';
        launch.sku         = p.sku || '';
        if (!launch.image) launch.image = p.images?.[0] || '';
        // У карточки в каталоге поставщик уже выяснен — тест берёт его оттуда
        if (p.supplier?.company) launch.supplier = p.supplier.company;
      } else {
        launch.product = null;
        launch.productName = '';
        launch.sku = '';
      }
    }

    if (outcome !== undefined) {
      if (!contentMgr) return res.status(403).json({ error: 'Итог подводит контент-менеджер' });
      if (!['', 'ordered', 'rejected'].includes(outcome)) return res.status(400).json({ error: 'Неверный итог' });
      launch.outcome = outcome;
    }

    // ── Контент: три поля от Зайнагуль ──
    if (content !== undefined) {
      if (!contentMgr) return res.status(403).json({ error: 'Контент заполняет контент-менеджер' });
      if (Array.isArray(content.photos)) launch.content.photos = content.photos.filter(Boolean);
      if (content.sourceUrl   !== undefined) launch.content.sourceUrl   = String(content.sourceUrl).trim();
      if (content.description !== undefined) launch.content.description = String(content.description).trim();
      launch.content.filledBy     = req.user._id;
      launch.content.filledByName = req.user.name || '';
      launch.content.filledAt     = new Date();
    }

    // ── Дизайн ──
    if (design !== undefined) {
      if (!contentMgr && !designer) return res.status(403).json({ error: 'Блок дизайна ведут дизайнеры' });
      if (design.assignee !== undefined) {
        // 'me' — дизайнер берёт карточку на себя, и она сразу уезжает на этап «Дизайн»
        if (design.assignee === 'me') {
          if (!designer) return res.status(403).json({ error: 'Взять карточку в работу может только дизайнер' });
          launch.design.assignee     = req.user._id;
          launch.design.assigneeName = req.user.name || '';
          if (launch.stage === 'content') {
            // Дизайнеру нужны материалы; ссылку и описание Зайнагуль дописывает по ходу
            if (!launch.content?.photos?.length) {
              return res.status(400).json({ error: 'Нет фото — с чем работать дизайнеру?' });
            }
            launch.stage = 'design';
          }
        } else if (isValidId(design.assignee)) {
          if (!contentMgr) return res.status(403).json({ error: 'Назначает исполнителя контент-менеджер' });
          const u = await User.findById(design.assignee).select('name role');
          if (!u) return res.status(404).json({ error: 'Пользователь не найден' });
          if (u.role !== 'designer') return res.status(400).json({ error: 'Исполнителем может быть только дизайнер' });
          launch.design.assignee     = u._id;
          launch.design.assigneeName = u.name || '';
          assignedTo = u._id;
          // Есть материалы — карточка сразу уходит в работу к назначенному
          if (launch.stage === 'content' && launch.content?.photos?.length) {
            launch.stage = 'design';
          }
        } else {
          if (!contentMgr) return res.status(403).json({ error: 'Снять исполнителя может контент-менеджер' });
          launch.design.assignee = null;
          launch.design.assigneeName = '';
        }
      }
      if (Array.isArray(design.files)) launch.design.files = design.files.filter(Boolean);
      if (design.note !== undefined)   launch.design.note  = String(design.note).trim();
    }

    // ── Публикация ──
    if (publish !== undefined) {
      if (!contentMgr && !designer) return res.status(403).json({ error: 'Нет доступа' });
      if (publish.links !== undefined) launch.publish.links = sanitizeLinks(publish.links);
      if (publish.note  !== undefined) launch.publish.note  = String(publish.note).trim();
      if (publish.publishedAt !== undefined) {
        launch.publish.publishedAt = publish.publishedAt ? new Date(publish.publishedAt) : null;
      }
    }

    // ── Согласование дизайна ──
    if (review !== undefined) {
      if (!contentMgr) return res.status(403).json({ error: 'Дизайн согласует контент-менеджер' });
      if (review.note !== undefined) launch.review.note = String(review.note).trim();
    }

    // ── Таргет ──
    if (target !== undefined) {
      if (!contentMgr && !ads) return res.status(403).json({ error: 'Блок таргета ведёт таргетолог' });
      if (target.note !== undefined) launch.target.note = String(target.note).trim();
      if (target.startedAt !== undefined) {
        launch.target.startedAt = target.startedAt ? new Date(target.startedAt) : null;
      }
    }

    // ── Замер за день ── вносит тот, кто ведёт доску, или таргетолог
    if (dayResult !== undefined) {
      if (!contentMgr && !ads) return res.status(403).json({ error: 'Результат вносит контент-менеджер или таргетолог' });
      const date = dayStart(dayResult.date);
      if (!date) return res.status(400).json({ error: 'Укажите дату замера' });

      const row = launch.results.find(r => sameDay(r.date, date));
      const target = row || launch.results.create({ date });
      for (const key of ['inquiries', 'reactions', 'comments', 'bitrix', 'ordered', 'refused']) {
        if (dayResult[key] !== undefined) target[key] = numOrNull(dayResult[key]);
      }
      if (dayResult.note !== undefined) target.note = String(dayResult.note).trim();
      target.byName = req.user.name || '';
      if (!row) launch.results.push(target);
      launch.results.sort((a, b) => new Date(b.date) - new Date(a.date));
    }

    // ── Удалить замер за день ──
    if (removeResultDate !== undefined) {
      if (!contentMgr && !ads) return res.status(403).json({ error: 'Нет доступа' });
      const date = dayStart(removeResultDate);
      launch.results = launch.results.filter(r => !sameDay(r.date, date));
    }

    // ── Общий вывод по тесту ──
    if (result !== undefined) {
      if (!contentMgr && !ads) return res.status(403).json({ error: 'Результат вносит контент-менеджер или таргетолог' });
      if (result.note !== undefined) launch.result.note = String(result.note).trim();
      launch.result.updatedByName = req.user.name || '';
      launch.result.updatedAt = new Date();
    }

    // ── Этап ──
    let movedTo = null;
    let rework  = false;
    if (stage !== undefined && stage !== launch.stage) {
      if (!PL_STAGES.includes(stage)) return res.status(400).json({ error: 'Неверный этап' });
      if (!canMoveLaunch(req.user, launch.stage, stage)) {
        return res.status(403).json({ error: 'Этап двигает контент-менеджер' });
      }
      // Без фото дизайнеру работать не с чем; ссылка и описание могут дозаполниться позже
      const goingForward = PL_STAGES.indexOf(stage) > PL_STAGES.indexOf(launch.stage);
      if (stage === 'design' && goingForward && !launch.content?.photos?.length) {
        return res.status(400).json({ error: 'Для передачи в дизайн нужны хотя бы фото' });
      }
      if (stage === 'target' && goingForward) {
        launch.target.byName = req.user.name || '';
        if (!launch.target.startedAt) launch.target.startedAt = new Date();
      }
      if (stage === 'published' && goingForward) {
        launch.design.doneBy     = req.user._id;
        launch.design.doneByName = req.user.name || '';
        launch.design.doneAt     = new Date();
        launch.review.approvedByName = req.user.name || '';
        launch.review.approvedAt     = new Date();
        if (!launch.publish.publishedAt) launch.publish.publishedAt = new Date();
        launch.publish.byName = req.user.name || '';
      }
      // Возврат с согласования — макеты дорабатывают, отметка об утверждении снимается
      if (launch.stage === 'review' && stage === 'design') {
        launch.review.approvedByName = '';
        launch.review.approvedAt     = null;
        rework = true;
      }
      launch.stage = stage;
      movedTo = stage;
    }

    await launch.save();
    if (assignedTo)   await notifyAssigned(launch, assignedTo);
    if (rework)       await notifyRework(launch);
    else if (movedTo && !assignedTo) await notifyStage(launch, movedTo);

    const populated = await ProductLaunch.findById(launch._id)
      .populate('product', 'name fullName sku images stock price productStatus brand set isSupplied supplier')
      .populate('design.assignee', 'name')
      .populate('request', 'number status');
    res.json(populated);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// DELETE /api/admin/product-launches/:id — убрать карточку с доски
router.delete('/product-launches/:id', async (req, res) => {
  try {
    if (!isContentManager(req.user)) return res.status(403).json({ error: 'Нет доступа' });
    await ProductLaunch.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/products/:id/improvements — история улучшений продукта
router.get('/products/:id/improvements', async (req, res) => {
  try {
    const product = await Product.findById(req.params.id)
      .select('name fullName sku improvementHistory')
      .populate('improvementHistory.resolvedBy', 'name email');

    if (!product) return res.status(404).json({ error: 'Продукт не найден' });
    res.json(product.improvementHistory || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// =====================
// VIDEO SCHEDULE (фронтмен — планирование съёмок)
// =====================

// Все фронтмен-профили пользователя. Обычно один, но Кенжебек заведён в двух
// брендах (HOME + SHAAR), поэтому планирование должно объединять их сеты.
async function getUserFrontmen(userId) {
  return Frontman.find({ userId });
}
// Товары всех сетов пользователя: у каждого профиля свой бренд, поэтому $or по паре бренд+сеты.
const frontmenProductFilter = frontmen => ({
  $or: frontmen.map(f => ({ brand: f.brand, set: { $in: f.sets } })),
});

// GET /api/admin/video-schedule/my — получить данные текущего фронтмена
router.get('/video-schedule/my', protect, async (req, res) => {
  try {
    const frontmen = await getUserFrontmen(req.user._id);
    if (!frontmen.length) return res.status(403).json({ error: 'Вы не являетесь фронтменом' });
    const frontmanIds = frontmen.map(f => f._id);

    const products = await Product.find({
      ...frontmenProductFilter(frontmen),
      productStatus: { $in: ['for_sale', 'test_sale'] },
    }).select('name fullName sku set brand images driveImages hasVideo').lean();

    const schedules = await VideoSchedule.find({ frontman: { $in: frontmanIds } })
      .populate('product', 'name fullName sku set images driveImages hasVideo')
      .lean();

    const stats = {
      total: products.length,
      withVideo: products.filter(p => p.hasVideo).length,
      scheduled: schedules.length,
      completed: schedules.filter(s => s.isCompleted).length,
    };

    // Для шапки берём первый профиль, но отдаём и полный список брендов.
    res.json({ frontman: frontmen[0], frontmen, products, schedules, stats });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/admin/video-schedule — запланировать съёмку
router.post('/video-schedule', protect, async (req, res) => {
  try {
    const frontmen = await getUserFrontmen(req.user._id);
    if (!frontmen.length) return res.status(403).json({ error: 'Вы не являетесь фронтменом' });

    const { productId, plannedDate } = req.body;

    const product = await Product.findById(productId);
    if (!product) return res.status(404).json({ error: 'Товар не найден' });
    // Привязываем запись к профилю того бренда, которому принадлежит товар,
    // чтобы отчёты по HOME и SHAAR оставались раздельными.
    const frontman = frontmen.find(f => f.brand === product.brand && f.sets.includes(product.set));
    if (!frontman) {
      return res.status(403).json({ error: 'Этот товар не в вашем сете' });
    }

    // Товар повторяемый — можно снимать несколько раз.
    // Не допускаем лишь буквальный дубль: тот же товар, тот же день, ещё не снят.
    const planned = new Date(plannedDate);
    const dayStart = new Date(planned); dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(planned); dayEnd.setHours(23, 59, 59, 999);
    const existing = await VideoSchedule.findOne({
      frontman: frontman._id,
      product: productId,
      isCompleted: false,
      plannedDate: { $gte: dayStart, $lte: dayEnd },
    });
    if (existing) {
      const populated = await VideoSchedule.findById(existing._id)
        .populate('product', 'name fullName sku set images driveImages hasVideo');
      return res.json(populated);
    }

    const schedule = await VideoSchedule.create({
      frontman: frontman._id,
      product: productId,
      plannedDate: new Date(plannedDate),
    });

    const populated = await VideoSchedule.findById(schedule._id)
      .populate('product', 'name fullName sku set images driveImages hasVideo');
    res.json(populated);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/video-schedule/:id/complete — отметить съёмку выполненной
router.patch('/video-schedule/:id/complete', protect, async (req, res) => {
  try {
    const frontmen = await getUserFrontmen(req.user._id);
    if (!frontmen.length) return res.status(403).json({ error: 'Вы не являетесь фронтменом' });
    const frontmanIds = frontmen.map(f => f._id.toString());

    const schedule = await VideoSchedule.findById(req.params.id);
    if (!schedule) return res.status(404).json({ error: 'Запись не найдена' });
    if (!frontmanIds.includes(schedule.frontman.toString())) {
      return res.status(403).json({ error: 'Это не ваша запись' });
    }

    schedule.isCompleted = true;
    // Отметка прошлой съёмки: клиент может передать дату, когда реально снимали.
    // Будущие/битые даты игнорируем — ставим текущий момент.
    const requested = req.body?.completedAt ? new Date(req.body.completedAt) : null;
    schedule.completedAt = requested && !isNaN(requested) && requested <= new Date()
      ? requested
      : new Date();
    await schedule.save();

    await Product.findByIdAndUpdate(schedule.product, { hasVideo: true });

    const populated = await VideoSchedule.findById(schedule._id)
      .populate('product', 'name fullName sku set images driveImages hasVideo');
    res.json(populated);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PATCH /api/admin/video-schedule/:id/uncomplete — снять отметку о съёмке
router.patch('/video-schedule/:id/uncomplete', protect, async (req, res) => {
  try {
    const frontmen = await getUserFrontmen(req.user._id);
    if (!frontmen.length) return res.status(403).json({ error: 'Вы не являетесь фронтменом' });
    const frontmanIds = frontmen.map(f => f._id.toString());

    const schedule = await VideoSchedule.findById(req.params.id);
    if (!schedule) return res.status(404).json({ error: 'Запись не найдена' });
    if (!frontmanIds.includes(schedule.frontman.toString())) {
      return res.status(403).json({ error: 'Это не ваша запись' });
    }

    schedule.isCompleted = false;
    schedule.completedAt = null;
    await schedule.save();

    // hasVideo снимаем только если у товара не осталось других снятых съёмок
    const otherDone = await VideoSchedule.exists({
      product: schedule.product, isCompleted: true, _id: { $ne: schedule._id },
    });
    await Product.findByIdAndUpdate(schedule.product, { hasVideo: !!otherDone });

    const populated = await VideoSchedule.findById(schedule._id)
      .populate('product', 'name fullName sku set images driveImages hasVideo');
    res.json(populated);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/admin/video-schedule/:id — удалить запись из расписания
router.delete('/video-schedule/:id', protect, async (req, res) => {
  try {
    const frontmen = await getUserFrontmen(req.user._id);
    if (!frontmen.length) return res.status(403).json({ error: 'Вы не являетесь фронтменом' });
    const frontmanIds = frontmen.map(f => f._id.toString());

    const schedule = await VideoSchedule.findById(req.params.id);
    if (!schedule) return res.status(404).json({ error: 'Запись не найдена' });
    if (!frontmanIds.includes(schedule.frontman.toString())) {
      return res.status(403).json({ error: 'Это не ваша запись' });
    }

    // Если удаляем выполненную съёмку — снимаем флаг с товара,
    // иначе hasVideo останется висеть без записи в расписании
    if (schedule.isCompleted) {
      const otherDone = await VideoSchedule.exists({
        product: schedule.product, isCompleted: true, _id: { $ne: schedule._id },
      });
      await Product.findByIdAndUpdate(schedule.product, { hasVideo: !!otherDone });
    }

    await VideoSchedule.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/video-schedule/report — отчёт по всем фронтменам (для админа)
router.get('/video-schedule/report', protect, viewer, async (req, res) => {
  try {
    const frontmen = await Frontman.find().populate('userId', 'name email').lean();

    const report = await Promise.all(frontmen.map(async (fm) => {
      const products = await Product.countDocuments({
        brand: fm.brand,
        set: { $in: fm.sets },
        productStatus: { $in: ['for_sale', 'test_sale'] },
      });

      const scheduled = await VideoSchedule.countDocuments({ frontman: fm._id });
      const completed = await VideoSchedule.countDocuments({ frontman: fm._id, isCompleted: true });

      // «Снято» — только собственные выполненные съёмки фронтмена.
      // hasVideo на товаре глобальный и может быть проставлен другим фронтменом с тем же сетом.
      return {
        frontman: { _id: fm._id, name: fm.name, color: fm.color, brand: fm.brand },
        user: fm.userId,
        stats: { total: products, withVideo: completed, scheduled, completed, remaining: products - completed },
      };
    }));

    res.json(report.filter(r => r.stats.total > 0));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/admin/video-schedule/report/:frontmanId — детальный отчёт по одному фронтмену
router.get('/video-schedule/report/:frontmanId', protect, viewer, async (req, res) => {
  try {
    const fm = await Frontman.findById(req.params.frontmanId)
      .populate('userId', 'name email')
      .lean();
    if (!fm) return res.status(404).json({ error: 'Фронтмен не найден' });

    const products = await Product.find({
      brand: fm.brand,
      set: { $in: fm.sets },
      productStatus: { $in: ['for_sale', 'test_sale'] },
    }).select('name fullName sku set images driveImages hasVideo').lean();

    const schedules = await VideoSchedule.find({ frontman: fm._id })
      .populate('product', 'name fullName sku set images driveImages hasVideo')
      .sort({ plannedDate: 1 })
      .lean();

    // «Снято» — только собственные выполненные съёмки, а не глобальный hasVideo товара
    const completed = schedules.filter(s => s.isCompleted).length;
    const stats = {
      total: products.length,
      withVideo: completed,
      scheduled: schedules.length,
      completed,
    };

    res.json({ frontman: fm, user: fm.userId, products, schedules, stats });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── ЗАЯВКИ ИЗ TELEGRAM-МАГАЗИНА ──────────────────────────────────────────────
// Ведёт их менеджер в Битриксе — здесь копия: видно, что заявка вообще дошла,
// какая у неё сделка и ждёт ли клиент уведомления о поступлении.
router.get('/shop-requests', viewer, async (req, res) => {
  try {
    const ShopRequest = require('../models/ShopRequest');
    const query = {};
    if (req.query.status) query.status = String(req.query.status);

    const items = await ShopRequest.find(query)
      .sort({ createdAt: -1 })
      .limit(Math.min(300, Number(req.query.limit) || 100))
      .populate('product', 'name fullName sku stock price images driveImages')
      .lean();

    // Счётчики для вкладок статусов
    const counts = Object.fromEntries(
      (await ShopRequest.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]))
        .map(r => [r._id, r.n]),
    );
    res.json({ items, counts });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.patch('/shop-requests/:id', editor, async (req, res) => {
  try {
    const ShopRequest = require('../models/ShopRequest');
    const patch = {};
    if (req.body.status) patch.status = req.body.status;
    if (req.body.notifyOnRestock !== undefined) patch.notifyOnRestock = !!req.body.notifyOnRestock;

    const doc = await ShopRequest.findByIdAndUpdate(req.params.id, { $set: patch }, { new: true });
    if (!doc) return res.status(404).json({ error: 'Заявка не найдена' });
    res.json(doc);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
