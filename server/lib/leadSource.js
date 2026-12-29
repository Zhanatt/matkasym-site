/**
 * Источник лида из WhatsApp: находит в первых сообщениях чата код #H-ST-1234 и пишет в сделку,
 * откуда пришёл клиент и про какой товар он спрашивает — менеджеру не нужно переспрашивать.
 *
 * Читает чат ключом «Рекламы» (BITRIX_ADS_WEBHOOK, только чтение), пишет ключом сайта (BITRIX_WEBHOOK).
 * В сделке меняет только UTM-поля и «Описание источника» и добавляет комментарий с фото товара.
 * Поле «Источник» (линия Wazzup) не трогаем: по нему считает отчёт «Реклама».
 *
 * Сам по себе ничего не пишет, пока владелец не включит его в админке (LeadSourceState.live).
 */
const Product = require('../models/Product');
const { productByRef } = require('./leadNo');
const LeadDeal = require('../models/LeadDeal');
const LeadSourceState = require('../models/LeadSourceState');
const { connect, readChats, Busy } = require('./adSync/bitrix');
const { codeFromChat, dealFields, label, pageOf, CHANNELS, PAGE_NAME } = require('./leadCode');
const { signOf } = require('./stockBases');

const SITE_URL = process.env.SITE_URL || 'https://matkasym-site.onrender.com';
const WAIT_MIN = 30;                // сообщение доходит до Битрикса не сразу: раньше этого «кода нет» не считаем
const SWEEP_HOURS = 6;              // сколько назад смотрим при проходе
const PER_SWEEP = 25;

const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// В коде номер товара на сайте (#H-ST-152), в первых кодах был артикул: productByRef понимает оба
const productOf = ref => productByRef(ref, 'sku leadNo name fullName price priceUndefined currency images brand');

/** Текст комментария в сделку. Без телефонов и имён клиента: только то, что известно сайту. */
function commentText(found, product) {
  const lines = [`Клиент пришёл: ${label(found)} (${found.code})`];
  if (product) {
    lines.push(`Товар: ${product.fullName || product.name}`, `Номер на сайте: ${product.leadNo || '—'}`);
    if (product.sku) lines.push(`Артикул: ${product.sku}`);
    lines.push(`Цена на сайте: ${product.price > 0 && !product.priceUndefined ? `${Number(product.price).toLocaleString('ru')} ${signOf(product)}` : 'не указана'}`);
    lines.push(`Карточка: ${SITE_URL}/admin/products/${product._id}`);
  } else {
    lines.push(`Товар удалён с сайта или не найден (номер ${found.ref}) — уточните у клиента.`);
  }
  return lines.join('\n');
}

/**
 * Что сайт записал бы в сделку. Ничего не меняет.
 * @returns {{ dealId, status, found, product, fields, comment }}
 */
async function inspect(dealId, { b24 = connect() } = {}) {
  if (!b24) throw new Error('Нет ключа Битрикса для чтения чатов (BITRIX_ADS_WEBHOOK)');
  const id = String(dealId).replace(/\D/g, '');
  if (!id) throw new Error('Нужен номер сделки');
  const [deal] = await b24.one('crm.deal.list', { filter: { ID: id }, select: ['ID', 'DATE_CREATE', 'SOURCE_ID', 'UTM_SOURCE', 'SOURCE_DESCRIPTION'] }) || [];
  if (!deal) throw new Error(`Сделки ${id} нет или к ней нет доступа`);
  const chat = (await readChats(b24, [{ _id: id, created: new Date(deal.DATE_CREATE) }])).get(id);
  const found = codeFromChat(chat);
  // Что есть в сделке, если код не нашёлся: виды дел и число комментариев — видно, откуда читать
  const acts = await b24.one('crm.activity.list', { filter: { OWNER_ID: id, OWNER_TYPE_ID: 2 }, select: ['ID', 'PROVIDER_ID', 'PROVIDER_TYPE_ID'] }).catch(() => []) || [];
  const kinds = [...new Set(acts.map(x => `${x.PROVIDER_ID}/${x.PROVIDER_TYPE_ID}`))].join(', ');
  const base = { dealId: id, created: deal.DATE_CREATE, source: deal.SOURCE_ID || '', chatError: chat?.error || '', messages: (chat?.messages || []).length, comments: (chat?.comments || []).length, kinds };
  if (!found) return { ...base, status: 'nocode' };
  if (found.old) return { ...base, status: 'old', found };
  const product = await productOf(found.ref);
  // В новых кодах буквы страницы нет — страница по каталогу товара
  if (product && !found.page) found.page = pageOf(product.brand);
  return { ...base, status: product ? 'done' : 'nosku', found, product: product && { _id: product._id, sku: product.sku, leadNo: product.leadNo, name: product.fullName || product.name, image: product.images?.[0] || '' }, fields: dealFields(found, product && (product.fullName || product.name)), comment: commentText(found, product) };
}

/** Записывает найденное в сделку: поля, затем комментарий с фото. Фото не скачалось — комментарий уходит без него. */
async function write(info, { b24write = require('../utils/bitrix24') } = {}) {
  await b24write.call('crm.deal.update', { id: info.dealId, fields: info.fields, params: { REGISTER_SONET_EVENT: 'N' } });
  const fields = { ENTITY_ID: info.dealId, ENTITY_TYPE: 'deal', COMMENT: info.comment };
  if (info.product?.image) {
    const photo = await b24write.downloadImageAsBase64(info.product.image, 800).catch(() => null);
    if (photo && photo.length < 2e6) fields.FILES = [[`${info.product.sku || `tovar-${info.product.leadNo || ''}`}.jpg`, photo]];
  }
  await b24write.call('crm.timeline.comment.add', { fields });
}

/** Одна сделка по кнопке в админке: проверить и записать, даже если автоматика выключена. */
async function applyOne(dealId) {
  const info = await inspect(dealId);
  if (info.status !== 'done' && info.status !== 'nosku') return info;
  await write(info);
  await LeadDeal.findByIdAndUpdate(info.dealId, { status: info.status, code: info.found.code, sku: info.found.ref, test: true, error: '', dealCreated: new Date(info.created) }, { upsert: true });
  return { ...info, written: true };
}

/** Свежие сделки WhatsApp и что нашлось в чате — без записи. Для проверки из админки. */
async function scan({ hours = 3, limit = 15, now = new Date() } = {}) {
  const b24 = connect();
  if (!b24) throw new Error('Нет ключа Битрикса для чтения чатов (BITRIX_ADS_WEBHOOK)');
  const since = new Date(now - hours * 3600e3);
  const deals = (await b24.list('crm.deal.list', { '>=DATE_CREATE': since.toISOString() }, ['ID', 'DATE_CREATE', 'SOURCE_ID']))
    .filter(d => /^WZ/i.test(d.SOURCE_ID || '')).slice(-limit).reverse();
  const out = [];
  for (const d of deals) {
    try { const i = await inspect(d.ID, { b24 }); out.push({ dealId: i.dealId, created: i.created, status: i.status, code: i.found?.code || '', product: i.product?.name || '' }); }
    catch (e) { if (e instanceof Busy) break; out.push({ dealId: String(d.ID), created: d.DATE_CREATE, status: 'error', error: e.message }); }
  }
  return out;
}

let running = false;
/** Проход по свежим сделкам WhatsApp. Работает только когда включено. */
async function sweep({ now = new Date() } = {}) {
  if (running) return { skipped: 'already running' };
  const state = await LeadSourceState.findById('main').lean();
  if (!state?.live) return { skipped: 'off' };
  const b24 = connect();
  if (!b24) return { skipped: 'no key' };
  running = true;
  const out = { checked: 0, written: 0, nocode: 0 };
  try {
    const since = new Date(Math.max(now - SWEEP_HOURS * 3600e3, +new Date(state.liveSince || now)));
    const deals = (await b24.list('crm.deal.list', { '>=DATE_CREATE': since.toISOString() }, ['ID', 'DATE_CREATE', 'SOURCE_ID']))
      .filter(d => /^WZ/i.test(d.SOURCE_ID || ''));
    const done = new Set((await LeadDeal.find({ _id: { $in: deals.map(d => String(d.ID)) } }, '_id').lean()).map(d => d._id));
    for (const d of deals.filter(x => !done.has(String(x.ID))).slice(0, PER_SWEEP)) {
      out.checked++;
      const created = new Date(d.DATE_CREATE);
      try {
        const info = await inspect(d.ID, { b24 });
        if (info.status === 'nocode' && now - created < WAIT_MIN * 60e3) continue;     // клиент мог ещё не написать
        if (info.status === 'done' || info.status === 'nosku') { await write(info); out.written++; } else out.nocode++;
        await LeadDeal.create({ _id: String(d.ID), status: info.status, code: info.found?.code || '', sku: info.found?.ref || '', dealCreated: created });
      } catch (e) {
        if (e instanceof Busy) break;
        await LeadDeal.create({ _id: String(d.ID), status: 'error', error: e.message.slice(0, 300), dealCreated: created }).catch(() => {});
      }
    }
    await LeadSourceState.updateOne({ _id: 'main' }, { lastSweep: new Date(), lastError: '' });
  } catch (e) {
    await LeadSourceState.updateOne({ _id: 'main' }, { lastSweep: new Date(), lastError: e.message.slice(0, 300) }).catch(() => {});
    out.error = e.message;
  } finally { running = false; }
  return out;
}

module.exports = { codeFromChat, commentText, inspect, scan, write, applyOne, sweep, CHANNELS, PAGE_NAME };
