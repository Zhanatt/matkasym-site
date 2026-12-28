/**
 * Цены, которые присылает сама 1С вместе с остатками (lib/stockFeed.js): розничные,
 * оптовые и дилерские. Кому какая цена и в какие поля — lib/prices.js, как у прайса Excel.
 *
 * Отдельно от остатков во всём: ошибка с ценами остаткам не мешает, и включаются они
 * отдельно. По умолчанию ('ask') цены только показываются списком «было → стало», пишет
 * их человек.
 *
 * Нет цены в своей базе — на карточке пусто (HOME и SHAAR, prices.emptiesWithout). Чтобы сбойная
 * посылка не очистила каталог: тип цены должен прийти, и не меньше 80% прошлого раза; сами
 * убираем только цены, пришедшие когда-то из 1С, и понемногу. Остальное ждёт человека.
 *
 * Убранная цена не пропадает: переходит в старые, их видит только владелец (lib/oldPrices.js). Внесли её в
 * 1С — цена 1С встаёт на пустое место сама, в любом режиме, кроме «Не брать» (fillOld).
 */
const { PRICE_TYPES, currencyOf, normName, uniqueCodes, writesByFallback } = require('./stockBases');
const { SALE_TYPES, FULL_SHARE, findPrice, showcaseField, priceUpdate, emptiesWithout, looksFull } = require('./prices');
const { kitPricesFromParts, partIdOf } = require('./kits');
const { withStockLock } = require('./stockLock');
const oldPrices = require('./oldPrices');
const { inShop } = require('./shopFilter');
const { StockFeed, StockFeedRun } = require('../models/StockFeed');
const Product  = require('../models/Product');
const PriceLog = require('../models/PriceLog');

const LIMITS = {
  jumpUp:    1.5,    // подорожало больше чем в полтора раза или…
  jumpDown:  0.65,   // …подешевело больше чем на треть — такую цену смотрит человек
  oddTimes:  5,      // во столько раз выбивается из остальных цен этого же товара — похоже на опечатку в 1С
  countDrop: FULL_SHARE, // цен одного типа пришло меньше 80% прошлого раза — не пишем ничего
  clearAuto: 10,     // больше цен за раз сами не убираем
  massShare: 0.3,    // меняется больше 30% цен сразу — тоже
  massMin:   30,
  hours:     24,     // список старше суток не применяем
  undoRuns:  5,      // у скольких последних записей цен хранится, что вернуть
};

const PRODUCT_FIELDS = '_id fullName name sku brand set stock pricesByBase inBase nameByBase codeByBase priceUndefined price priceWholesale priceDealer isKit kitType kitParts productStatus';
const plain   = v => (v && typeof v.toObject === 'function' ? v.toObject() : (v || {}));
const byBase  = (p, base, type) => Number(plain(plain(p.pricesByBase)[base])[type]) || 0;
/** Цена, которую сейчас видят на карточке: витрина, а у чужой базы — её прайс */
const visible = (p, base, type) => { const f = showcaseField(p, base, type); return f ? Number(p[f]) || 0 : byBase(p, base, type); };
const keyOf   = c => `${c.id}:${c.type}`;

/** Цены посылки: проверка и таблицы для поиска. → { error } или { types, tables, counts } */
function parsePrices(raw, items, base) {
  if (!raw) return null;                                  // скрипт старой версии: цен не шлёт
  if (raw.error) return { error: String(raw.error).slice(0, 500) };
  const ok = Array.isArray(raw.types) && Array.isArray(raw.rows) && raw.types.every(t => SALE_TYPES.includes(t?.key))
    && raw.rows.every(r => Array.isArray(r) && r.length === 4 && items[r[0]] && r.slice(1).every(n => Number.isFinite(n) && n >= 0));
  if (!ok) return { error: 'Цены в посылке испорчены.' };

  const types = [], tables = {}, counts = {};
  for (const t of raw.types) {
    const at = SALE_TYPES.indexOf(t.key) + 1;
    const rows = raw.rows.filter(r => r[at] > 0).map(r => ({ code: items[r[0]][0].trim(), name: items[r[0]][1], price: Math.round(r[at] * 100) / 100 }));
    if (rows.length !== raw.counts?.[t.key]) return { error: 'Цены пришли не полностью.' };
    const currency = String(t.currency || '');
    // Витрина считает в сомах. Чужую валюту скрипт не шлёт, но поле слишком важное, чтобы верить на слово
    if (currency && currencyOf(base, t.key) === 'KGS' && !/^(417|kgs|сом)/i.test(currency)) return { error: `Цена «${t.name}» не в сомах: ${currency}.` };
    // Одно название с разными ценами ничего не решает — такие найдутся только по коду
    const priceMap = uniqueCodes(rows.map(r => [normName(r.name), r.price]));
    tables[t.key] = { priceMap, priceByCode: uniqueCodes(rows.map(r => [r.code, r.price])) };
    counts[t.key] = rows.length;
    types.push({ key: t.key, name: String(t.name || ''), currency });
  }
  return { types, tables, counts, clash: Number(raw.clash) || 0, codes: new Set(items.map(i => i[0].trim()).filter(Boolean)), names: new Set(items.map(i => normName(i[1]))) };
}

/**
 * Что изменится. → { list, quiet }
 *   list  — видимые изменения: { id, name, set, type, from, to, kind, inShop? }
 *           kind: hand — на сайте цена не из этого прайса (правили руками), new — цены не было,
 *           jump — отличается резко, а у новой — не вяжется с другими ценами товара (odd), usual — остальные;
 *           clear — в 1С цены нет, станет пусто (to 0); lost — то же, но карточка с 1С не связана;
 *   quiet — цена на карточке та же, обновится только прайс базы;
 *   short — типы, которых пришло подозрительно мало: по ним ничего не убираем.
 * keep — отказы человека: «оставить цену сайта», пока в 1С не сменится цена.
 */
function planPrices(prices, products, base, keep = [], { baseline = null, hold = '' } = {}) {
  const kept = new Map(keep.map(k => [keyOf(k), k.price]));
  const cardNames = new Set(products.map(p => normName(p.fullName || p.name || '')));
  const list = [], quiet = [], priced = new Map();
  for (const p of products) {
    const code = String(p.codeByBase?.[base] || '').trim();
    // Код в 1С есть, а цены у него нет — не берём цену тёзки
    const all = prices.types.map(({ key: type }) => ({ type, to: code && prices.codes.has(code)
      ? prices.tables[type].priceByCode.get(code)
      : findPrice(p, base, { ...prices.tables[type], cardNames }) })).filter(c => c.to > 0);
    priced.set(String(p._id), new Set(all.map(c => c.type)));
    for (const { type, to } of all) {
      const id = String(p._id), last = byBase(p, base, type), from = visible(p, base, type);
      if (kept.get(`${id}:${type}`) === to) continue;
      const c = { id, type, from, to, last };
      if (from === to) { if (last !== to) quiet.push(c); continue; }
      // last — цена 1С, которую сайт записал в прошлый раз. На карточке стоит другая — её правили у нас
      // Когда сравнить не с чем, сверяем с остальными ценами товара
      const rest = from ? [] : all.filter(o => o.type !== type).map(o => o.to);
      const odd  = rest.length > 0 && (to > Math.max(...rest) * LIMITS.oddTimes || to < Math.min(...rest) / LIMITS.oddTimes);
      const kind = !from ? (odd ? 'jump' : 'new') : from !== last ? 'hand' : (to > from * LIMITS.jumpUp || to < from * LIMITS.jumpDown) ? 'jump' : 'usual';
      list.push({ ...c, kind, ...(odd ? { odd: true } : {}), name: p.fullName || p.name || '', set: p.set || '', stock: p.stock || 0 });
    }
  }
  const short = planClears(prices, products, base, { baseline, hold, priced, list, quiet });
  const order = ['hand', 'jump', 'clear', 'lost', 'new', 'usual'];
  list.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name, 'ru'));
  return { list, quiet, short };
}

/** Дописать в список цены, которых в 1С нет. → типы, по которым убирать нельзя */
function planClears(prices, products, base, { baseline, hold, priced, list, quiet }) {
  const short = [];
  if (hold) return short;                                 // посылке не верим — ничего не убираем
  const kitOf = p => p.isKit && p.kitType !== 'independent' && p.kitParts?.length;
  for (const { key: type } of prices.types) {
    const field = PRICE_TYPES[type].legacyField;
    const rows = [], silent = [];
    const add = (p, kind, more = {}) => rows.push({ id: String(p._id), type, from: visible(p, base, type), to: 0, last: byBase(p, base, type), kind, ...more,
      name: p.fullName || p.name || '', set: p.set || '', stock: p.stock || 0 });
    for (const p of products) {
      if (priced.get(String(p._id)).has(type) || kitOf(p)) continue;
      const code = String(p.codeByBase?.[base] || '').trim();
      const linked = code ? prices.codes.has(code) : [p.fullName || p.name, p.nameByBase?.[base]].some(n => n && prices.names.has(normName(n)));
      if (emptiesWithout(p, base, type)) { if (visible(p, base, type) > 0) add(p, linked ? 'clear' : 'lost'); }
      // На карточке цена другой базы: обновится только прайс этой, чтобы не показать его в сете
      else if (linked && !showcaseField(p, base, type) && byBase(p, base, type) > 0) silent.push({ id: String(p._id), type, from: byBase(p, base, type), to: 0, last: byBase(p, base, type), silent: true });
    }
    // Комплекта в 1С нет, его цена — сумма деталей: осталась деталь без цены — нет и у комплекта
    const next = new Map([...list, ...rows].filter(c => c.type === type).map(c => [c.id, c.to]));
    const partById = new Map(products.map(p => [String(p._id), { [field]: showcaseField(p, base, type) && next.has(String(p._id)) ? next.get(String(p._id)) : Number(p[field]) || 0 }]));
    for (const p of products) {
      if (!kitOf(p) || priced.get(String(p._id)).has(type) || !emptiesWithout(p, base, type) || !(visible(p, base, type) > 0)) continue;
      if (p.kitParts.every(k => partById.has(partIdOf(k))) && !kitPricesFromParts(p.kitParts, partById)[field]) add(p, 'clear', { kit: true });
    }
    if (!rows.length && !silent.length) continue;
    const was = baseline?.[type] || products.filter(p => byBase(p, base, type) > 0).length;
    if (!looksFull(prices.counts[type], was)) { short.push(type); continue; }
    list.push(...rows); quiet.push(...silent);
  }
  return short;
}
/** Убрать сами: цена на карточке пришла из 1С, а теперь её там нет. Поставленную руками решает человек */
const clearsItself = c => c.kind === 'clear' && !c.kit && c.from === c.last;

/** Почему цены нельзя записать без человека */
function judgePrices(prices, plan, products, baseline) {
  const out = [];
  if (!baseline) out.push('Первые цены из 1С: список нужно посмотреть и применить вручную.');
  for (const t of prices.types) {
    if (!t.currency) out.push(`У цены «${t.name}» в 1С не указана валюта.`);
    const was = baseline?.[t.key] || 0;
    if (was && prices.counts[t.key] < was * LIMITS.countDrop) out.push(`${PRICE_TYPES[t.key].label}: пришло ${prices.counts[t.key]}, в прошлый раз было ${was}.`);
  }
  for (const type of plan.short || []) out.push(`${PRICE_TYPES[type].label}: пришло подозрительно мало, поэтому пустыми их не делаем.`);
  const gone = plan.list.filter(clearsItself).length;
  if (gone > LIMITS.clearAuto) out.push(`В 1С пропали сразу ${gone} цен.`);
  const usual = plan.list.filter(c => c.kind === 'usual' || c.kind === 'jump').length;
  const total = Object.values(prices.counts).reduce((n, x) => n + x, 0);
  if (usual >= LIMITS.massMin && usual > total * LIMITS.massShare) out.push(`Меняется сразу ${usual} цен из ${total}.`);
  return out;
}

/** Запись под замком вызывающего. Пишет только те, у кого цена ещё та, что была в списке. → { done, skipped } */
async function writePrices(base, changes, user) {
  const products = new Map((await Product.find({ _id: { $in: [...new Set(changes.map(c => c.id))] } }, PRODUCT_FIELDS)).map(p => [String(p._id), p]));
  const ops = [], logs = [], done = [], gone = [], come = [];
  const old = await oldPrices.byKey(changes.filter(c => c.to > 0 && !c.silent).map(c => c.id));
  let skipped = 0;
  for (const c of changes) {
    const p = products.get(c.id);
    if (!p || visible(p, base, c.type) !== c.from) { skipped++; continue; }
    const set = priceUpdate(p, base, c.type, c.to);
    const field = showcaseField(p, base, c.type), was = field && c.to > 0 ? old.get(keyOf(c)) : null;
    ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: set } } });
    done.push({ id: c.id, type: c.type, from: c.from, to: c.to, last: c.last, field, undefinedWas: 'priceUndefined' in set, ...(c.silent ? { silent: true } : {}), ...(was ? { old: was } : {}) });
    if (was) come.push(c);
    if (field && !c.to && c.from > 0) gone.push({ id: c.id, type: c.type, base, price: c.from, last: c.last, pricesByBase: plain(p.pricesByBase) });
    if (changesCard(c)) logs.push(logOf(p, base, c.type, c.from, c.to, user));
  }
  // Сначала сохраняем старые, потом стираем: оборвётся посередине — цена не потеряется
  await oldPrices.keep(gone);
  if (ops.length) await Product.bulkWrite(ops, { ordered: false });
  await oldPrices.drop(come);
  if (logs.length) await PriceLog.insertMany(logs, { ordered: false });
  return { done, skipped };
}
/** Меняется ли от этой записи карточка */
const changesCard = c => c.from !== c.to && !c.silent;
const logOf = (p, base, type, fromPrice, toPrice, user) => ({
  productId: p._id, productName: p.fullName || p.name || '', sku: p.sku || '', priceType: type, base,
  currency: currencyOf(base, type), fromPrice, toPrice, source: 'sync_1c',
  changedBy: user ? { id: user._id, name: user.name, email: user.email } : {},
});

// ── Вместе с посылкой ───────────────────────────────────────────────────────

/** Отметить карточки, где цену последним ставил человек, — с датой, чтобы её узнали */
async function markManual(list) {
  const hand = list.filter(c => c.kind === 'hand' || (!c.to && c.from !== c.last));
  if (!hand.length) return;
  const logs = await PriceLog.find({ productId: { $in: hand.map(c => c.id) }, source: 'manual' }, 'productId priceType toPrice createdAt').sort({ createdAt: -1 }).lean();
  for (const c of hand) {
    const l = logs.find(x => String(x.productId) === c.id && x.priceType === c.type && x.toPrice === c.from);
    if (l) c.manualAt = l.createdAt;
  }
}

/**
 * Старую цену внесли в 1С: на карточке пусто, а из 1С пришла цена этого типа — ставим её сразу, старая
 * уходит. Резко отличается от старой — похоже на опечатку, такую подтверждает человек. → сколько поставили
 */
async function fillOld(feed, prices, plan, products, user) {
  const fresh = plan.list.filter(c => !c.from && c.to > 0);
  const old   = await oldPrices.byKey(fresh.map(c => c.id));
  if (!old.size) return 0;
  const cards = new Map(products.map(p => [String(p._id), p]));
  const known = new Set(prices.types.filter(t => t.currency).map(t => t.key));
  const take  = [];
  for (const c of fresh) {
    const was = showcaseField(cards.get(c.id), feed.base, c.type) && old.get(keyOf(c));
    if (!was) continue;
    c.old = was.price;
    if (c.to > c.old * LIMITS.jumpUp || c.to < c.old * LIMITS.jumpDown) c.kind = 'jump';
    else if (c.kind === 'new' && known.has(c.type)) take.push(c);
  }
  const { done } = await writePrices(feed.base, take, user);
  const set = new Set(done.map(keyOf));
  plan.list = plan.list.filter(c => !set.has(keyOf(c)));
  return done.length;
}

/**
 * Посчитать цены посылки, при включённой автозаписи — записать. Вызывается под замком.
 * hold — почему этой посылке сейчас нельзя верить: тогда цены только показываем.
 * → поля для StockFeedRun: { prices: сводка, priceList, priceDone }
 */
async function handlePrices(feed, prices, { dryRun, user, hold = '' }) {
  if (!prices) return {};
  const mode = feed.priceMode || 'ask';
  if (prices.error) return { prices: { status: 'failed', reasons: [prices.error] } };
  if (mode === 'off' && !dryRun) return { prices: { status: 'off', reasons: [] } };

  const products = await Product.find({}, PRODUCT_FIELDS).lean();
  const plan     = planPrices(prices, products, feed.base, feed.priceKeep || [], { baseline: feed.priceBaseline, hold });
  const reasons  = judgePrices(prices, plan, products, feed.priceBaseline);
  if (hold) reasons.unshift(hold);
  const filled = dryRun || hold ? 0 : await fillOld(feed, prices, plan, products, user);
  await markManual(plan.list);

  // Сами пишем только обычные и убираем пропавшие из 1С: правленное руками, резкое и цену там,
  // где её не было, решает человек
  let left = plan.list, done = [], status = 'preview';
  if (dryRun) status = 'try';
  else if (mode === 'auto' && !reasons.length) {
    const own = c => c.kind === 'usual' || clearsItself(c);
    const r = await writePrices(feed.base, [...plan.list.filter(own), ...plan.quiet], user);
    done = r.done;
    left = plan.list.filter(c => !own(c));
    status = left.length ? 'preview' : done.some(changesCard) ? 'applied' : 'unchanged';
    await setPriceBaseline(feed.base, prices.counts);
  } else if (!plan.list.length && !plan.quiet.length && !plan.short.length) {
    // Обрезанную посылку за «сколько обычно приходит» не принимаем: следующая такая же сошла бы за полную
    status = 'unchanged';
    if (!hold) await setPriceBaseline(feed.base, prices.counts);
  }

  const n = (arr, kind) => arr.filter(c => c.kind === kind).length;
  return {
    prices: {
      status, reasons: status === 'preview' || status === 'try' ? reasons : [],
      types: prices.types.map(t => ({ ...t, count: prices.counts[t.key] })), clash: prices.clash,
      changed: left.length, hand: n(left, 'hand'), jump: n(left, 'jump'), fresh: n(left, 'new'), clear: n(left, 'clear'), lost: n(left, 'lost'),
      written: done.filter(changesCard).length, filled, counts: prices.counts,
    },
    ...(status === 'preview' || status === 'try' ? { priceList: { list: left, quiet: mode === 'auto' && !reasons.length ? [] : plan.quiet } } : {}),
    ...(done.length ? { priceDone: done } : {}),
  };
}

const setPriceBaseline = (base, counts) => StockFeed.updateOne({ base }, { $set: { priceBaseline: counts } });

/** Строки для окна скрипта и журнала на сервере 1С. Оптовые и дилерские цифры туда не пишем */
function describePrices(p) {
  if (!p) return [];
  if (p.status === 'failed') return [`  Цены не приняты, на сайте прежние: ${p.reasons.join(' ')}`];
  if (p.status === 'off') return ['  Приём цен на сайте выключен.'];
  const head = { try: 'Цен изменилось бы', preview: 'Цены ждут вас в админке, изменится', applied: 'Цены записаны', unchanged: 'Цены на сайте уже такие же' }[p.status];
  const out = [`  ${head}${p.status === 'unchanged' ? '' : `: ${p.status === 'applied' ? p.written : p.changed}`}`];
  if (p.written && p.status === 'preview') out.push(`    уже записано: ${p.written}`);
  if (p.filled) out.push(`    внесены в 1С вместо старых, уже на сайте: ${p.filled}`);
  if (p.hand)  out.push(`    на сайте поставлены вручную, в 1С другие: ${p.hand}`);
  if (p.jump)  out.push(`    похоже на ошибку в 1С: ${p.jump}`);
  if (p.fresh) out.push(`    на сайте цены не было: ${p.fresh}`);
  if (p.clear) out.push(`    в 1С цены нет, на карточке станет пусто: ${p.clear}`);
  if (p.lost)  out.push(`    то же, но карточка с 1С не связана: ${p.lost}`);
  return out;
}

// ── Решает человек ──────────────────────────────────────────────────────────

/** Список «было → стало» посылки */
async function priceList(runId) {
  const run = await StockFeedRun.findById(runId).select('+priceList');
  if (!run?.priceList) throw new Error('Этот список уже сменил новый. Обновите страницу.');
  // Кого не станет в Telegram-магазине: без розничной цены товар туда не попадает
  const retail = run.priceList.list.filter(c => c.type === 'retail' && !c.to).map(c => c.id);
  const shop = new Set((retail.length ? await Product.find({ _id: { $in: retail } }, PRODUCT_FIELDS).lean() : []).filter(inShop).map(p => String(p._id)));
  return { id: String(run._id), base: run.base, status: run.prices.status, reasons: run.prices.reasons, types: run.prices.types,
    list: run.priceList.list.map(c => (c.type === 'retail' && !c.to && shop.has(c.id) ? { ...c, inShop: true } : c)) };
}

/**
 * accept — ключи «id:тип», которые записать; остальным из списка остаётся цена сайта, и
 * спрашивать о них снова не будем, пока в 1С цена не сменится. О пустых спросим и в
 * следующий раз: по правилу прежняя цена оставаться не должна.
 */
async function applyPrices(runId, accept, user) {
  return withStockLock(async () => {
    const run = await StockFeedRun.findById(runId).select('+priceList +priceDone');
    if (!run?.priceList || run.prices.status !== 'preview') throw new Error('Этот список уже сменил новый. Обновите страницу.');
    if (Date.now() - run.createdAt > LIMITS.hours * 3600e3) throw new Error('Списку больше суток, цены в 1С могли смениться. Отправьте новую посылку.');
    const yes = new Set(accept), { list, quiet } = run.priceList;
    const take = list.filter(c => yes.has(keyOf(c))), leave = list.filter(c => !yes.has(keyOf(c)));
    const { done, skipped } = await writePrices(run.base, [...take, ...quiet], user);

    const feed = await StockFeed.findOne({ base: run.base }).lean();
    const seen = new Set(list.map(keyOf));
    const keep = [...(feed.priceKeep || []).filter(k => !seen.has(keyOf(k))), ...leave.filter(c => c.to > 0).map(c => ({ id: c.id, type: c.type, price: c.to }))];
    await StockFeed.updateOne({ base: run.base }, { $set: { priceKeep: keep, priceBaseline: run.prices.counts } });

    const written = done.filter(changesCard).length, cleared = done.filter(c => !c.to && changesCard(c)).length;
    await StockFeedRun.updateOne({ _id: run._id }, {
      $set: {
        prices: { ...plain(run.prices), status: 'applied', reasons: [], changed: 0, hand: 0, jump: 0, fresh: 0, clear: 0, lost: 0, cleared, written: (run.prices.written || 0) + written, kept: leave.length, by: user?.name || user?.email || '' },
        priceDone: [...(run.priceDone || []), ...done],
      },
      $unset: { priceList: 1 },
    });
    await dropOldUndo(run.base);
    return { written, cleared, kept: leave.length, skipped };
  });
}

/** Вернуть цены, записанные этой посылкой. Карточки, которые с тех пор правили, не трогаем */
async function undoPrices(runId, user) {
  return withStockLock(async () => {
    const run = await StockFeedRun.findById(runId).select('+priceDone');
    if (!run?.priceDone?.length) throw new Error('Для этой записи цен отката нет');
    const newer = await StockFeedRun.exists({ base: run.base, createdAt: { $gt: run.createdAt }, 'prices.written': { $gt: 0 } });
    if (newer) throw new Error('После этой записи цен были другие. Сначала откатите их.');
    const products = new Map((await Product.find({ _id: { $in: run.priceDone.map(c => c.id) } }, PRODUCT_FIELDS)).map(p => [String(p._id), p]));
    const ops = [], logs = [], back = [], again = [];
    let skipped = 0;
    for (const c of run.priceDone) {
      const p = products.get(c.id);
      // Возвращаем туда, куда писали: правило «чья цена на карточке» с тех пор могло смениться.
      // У записей до 25.12.2026 поля нет, тогда для всех типов действовало прежнее правило
      const field = !p ? '' : c.field ?? (writesByFallback(p, run.base) ? PRICE_TYPES[c.type].legacyField : '');
      if (!p || (field ? Number(p[field]) || 0 : byBase(p, run.base, c.type)) !== c.to) { skipped++; continue; }
      ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: {
        [`pricesByBase.${run.base}.${c.type}`]: c.last, ...(field ? { [field]: c.from } : {}), ...(c.undefinedWas ? { priceUndefined: true } : {}),
      } } } });
      if (changesCard(c)) logs.push(logOf(p, run.base, c.type, c.to, c.from, user));
      if (c.old) again.push(c.old); else if (field && c.from > 0) back.push(c);
    }
    await oldPrices.putBack(again);
    if (ops.length) await Product.bulkWrite(ops, { ordered: false });
    await oldPrices.drop(back);
    if (logs.length) await PriceLog.insertMany(logs, { ordered: false });
    // Иначе следующая же посылка записала бы то, что откатили
    await StockFeed.updateOne({ base: run.base }, { $set: { priceMode: 'ask' } });
    await StockFeedRun.updateOne({ _id: run._id }, { $set: { prices: { ...plain(run.prices), status: 'undone', written: 0 } }, $unset: { priceDone: 1 } });
    return { restored: logs.length, skipped };
  });
}

async function dropOldUndo(base) {
  const old = await StockFeedRun.find({ base, 'prices.written': { $gt: 0 } }, '_id').sort({ createdAt: -1 }).skip(LIMITS.undoRuns).lean();
  if (old.length) await StockFeedRun.updateMany({ _id: { $in: old.map(o => o._id) } }, { $unset: { priceDone: 1 } });
}

async function setPriceMode(base, mode) {
  if (!['off', 'ask', 'auto'].includes(mode)) throw new Error('Неизвестный режим цен');
  const feed = await StockFeed.findOne({ base });
  if (!feed) throw new Error('Сначала создайте ключ автообмена');
  if (mode === 'auto' && !feed.priceBaseline) throw new Error('Сначала один раз примените список цен вручную.');
  await StockFeed.updateOne({ base }, { $set: { priceMode: mode } });
}

module.exports = { LIMITS, parsePrices, planPrices, judgePrices, handlePrices, describePrices, priceList, applyPrices, undoPrices, setPriceMode, dropOldUndo };
