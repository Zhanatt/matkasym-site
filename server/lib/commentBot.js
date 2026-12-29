/**
 * Бот Битрикса для открытых линий Instagram: кодовые слова из комментариев.
 *
 * Как работает (решения владельца 29.12):
 *  - Бот стоит приветственным ботом на линии. Комментарий приходит чатом, бот смотрит текст (lib/commentLead.js).
 *  - Кодовое слово или «+» → бот пишет человеку в Direct (replyText/plusText) и закрывает чат комментария без сделки.
 *    Человек ответит в Direct — Битрикс создаст сделку, а бот по Instagram ID узнает его и отметит:
 *    «из комментария», товар, этап «Новое обращение».
 *  - Написать не получилось, а кодовое слово было → сделка всё равно: «Новое обращение», из комментария, товар.
 *  - Без кодового слова → чат закрывается без сделки. Если Битрикс сделку уже создал — она уходит в «Другое».
 *  - Direct: бот сразу передаёт чат оператору. Есть кодовое слово или недавний комментарий с ним → отмечает сделку.
 *
 * Пока live выключен, бот только записывает решения (CommentLead.dry) и в Битриксе ничего не меняет и никому не пишет.
 *
 * Ключ: BITRIX_BOT_WEBHOOK — входящий вебхук с правами imbot, imopenlines, im, crm. Только в переменных Render.
 * События бот забирает сам (eventMode fetch) при каждом пинге /api/cron/tick: Render засыпает, а очередь Битрикс держит 24 часа.
 */
const axios = require('axios');
const crypto = require('crypto');
const { hookFrom } = require('./bitrixHook');
const Product = require('../models/Product');
const CommentLead = require('../models/CommentLead');
const CommentBotState = require('../models/CommentBotState');
const { buildIndex, classify, parseEntity, dealOfChat, kindOfMid, fillReply } = require('./commentLead');
const { signOf } = require('./stockBases');

const SITE_URL = process.env.SITE_URL || 'https://matkasym-site.onrender.com';
const BOT_CODE = 'matkasym_comment_words';
const FROM_COMMENT_DAYS = 14;           // Direct в течение двух недель после комментария с кодовым словом — лид из комментария
const PENDING_HOURS = 6;
const REPEAT_MIN = 30;                  // столько тишины — и сообщение в том же чате уже новое обращение                // сколько ждём, пока Битрикс создаст сделку для отметки
const NOISE_STAGE = { 0: 'UC_KG4PN1' }; // «Другое» по воронкам; в воронке без записи сделку не трогаем
const newStage = cat => (Number(cat) ? `C${cat}:NEW` : 'NEW');

/** Вызов Битрикса по ключу бота. Адрес с ключом в ошибки не попадает. */
function connect({ hook = hookFrom('BITRIX_BOT_WEBHOOK'), post = (url, body) => axios.post(url, body, { timeout: 60000 }) } = {}) {
  if (!hook) return null;
  return async function call(method, params = {}) {
    let data;
    try { ({ data } = await post(`${hook}${method}.json`, params)); }
    catch (e) {
      const b = e.response?.data;
      throw new Error(b?.error ? `${method}: ${b.error_description || b.error}` : `${method}: ${e.response?.status || 'нет ответа'}`);
    }
    if (data?.error) throw new Error(`${method}: ${data.error_description || data.error}`);
    return data?.result;
  };
}

const state = () => CommentBotState.findById('main').then(s => s || CommentBotState.create({ _id: 'main' }));
const priceOf = p => (p && p.price > 0 && !p.priceUndefined ? `${Number(p.price).toLocaleString('ru')} ${signOf(p)}` : 'менеджер айтып берет');
const nameOf = p => (p ? p.fullName || p.name : '');

/** Регистрация бота в Битриксе. Вызывается только кнопкой владельца. */
async function register({ call = connect() } = {}) {
  if (!call) throw new Error('Нет ключа BITRIX_BOT_WEBHOOK');
  const s = await state();
  if (s.botId) return { botId: s.botId, already: true };
  const botToken = s.botToken || crypto.randomBytes(24).toString('hex');
  const r = await call('imbot.v2.Bot.register', { fields: {
    code: BOT_CODE, botToken, type: 'openline', eventMode: 'fetch', isHidden: true,
    properties: { name: 'Matkasym бот', workPosition: 'Кодовые слова из комментариев' },
  } });
  const botId = Number(r?.bot?.id ?? r?.id ?? r?.botId ?? r);
  if (!botId) throw new Error('Битрикс не вернул ID бота');
  await CommentBotState.updateOne({ _id: 'main' }, { botId, botToken });
  return { botId };
}

// Сообщение клиента, на которое отвечаем: то, что пришло в событии, или последнее от клиента.
// Чат линии у человека один на годы, поэтому берём свежие сообщения, а не первые.
// mid — ID сообщения в Instagram: по нему видно, комментарий это или Direct.
async function clientMessage(call, chatId, messageId) {
  const r = await call('im.dialog.messages.get', { DIALOG_ID: `chat${chatId}`, LIMIT: 20 });
  const bots = new Set((r?.users || []).filter(u => u.bot || u.type === 'bot').map(u => String(u.id)));
  const msgs = (r?.messages || []).filter(m => Number(m.author_id) > 0 && !bots.has(String(m.author_id))).sort((a, b) => Number(b.id) - Number(a.id));
  const m = (messageId && msgs.find(x => String(x.id) === String(messageId))) || msgs[0];
  if (!m) return null;
  const p = m.params || {};
  return { text: String(m.text || ''), mid: String(p.CONNECTOR_MID?.[0] ?? p.CONNECTOR_MID ?? '') };
}

/** Чат линии → сделка, если Битрикс её уже создал. */
async function dealOf(call, chatId, entityData1) {
  const fromEvent = dealOfChat(entityData1);
  if (fromEvent) return fromEvent;
  const d = await call('imopenlines.dialog.get', { CHAT_ID: chatId }).catch(() => null);
  return dealOfChat(d?.entity_data_1 || d?.entityData1);
}

function commentText(lead, product) {
  const lines = [lead.source === 'comment' ? 'Клиент пришёл: комментарий Instagram' : 'Клиент пришёл: комментарий Instagram → Direct'];
  if (lead.word) lines.push(`Кодовое слово: ${lead.word}`);
  if (lead.kind === 'plus') lines.push('Написал «+», товар уточнить у клиента.');
  if (lead.source === 'comment' && !lead.replied) lines.push('Бот не смог написать клиенту в Direct — напишите ему сами.');
  if (product) {
    lines.push(`Товар: ${nameOf(product)}`);
    if (product.sku) lines.push(`Артикул: ${product.sku}`);
    lines.push(`Цена на сайте: ${priceOf(product)}`, `Карточка: ${SITE_URL}/admin/products/${product._id}`);
  }
  return lines.join('\n');
}

/** Отметка сделки: «Новое обращение», источник «комментарий», товар. */
async function markDeal(call, dealId, lead, product, { image = require('../utils/bitrix24').downloadImageAsBase64 } = {}) {
  const [deal] = await call('crm.deal.list', { filter: { ID: dealId }, select: ['ID', 'CATEGORY_ID'] }) || [];
  if (!deal) throw new Error(`сделки ${dealId} нет`);
  const fields = {
    STAGE_ID: newStage(deal.CATEGORY_ID), UTM_SOURCE: 'instagram', UTM_MEDIUM: 'comment',
    SOURCE_DESCRIPTION: `Комментарий Instagram${lead.word ? `, кодовое слово «${lead.word}»` : ''}${product ? `: ${nameOf(product)}` : ''}`,
  };
  if (product?.leadNo) fields.UTM_CONTENT = String(product.leadNo);
  await call('crm.deal.update', { id: dealId, fields, params: { REGISTER_SONET_EVENT: 'N' } });
  const comment = { ENTITY_ID: dealId, ENTITY_TYPE: 'deal', COMMENT: commentText(lead, product) };
  if (product?.images?.[0]) {
    const photo = await image(product.images[0], 800).catch(() => null);
    if (photo && photo.length < 2e6) comment.FILES = [[`${product.sku || `tovar-${product.leadNo || ''}`}.jpg`, photo]];
  }
  await call('crm.timeline.comment.add', { fields: comment });
}

async function noiseDeal(call, dealId) {
  const [deal] = await call('crm.deal.list', { filter: { ID: dealId }, select: ['ID', 'CATEGORY_ID'] }) || [];
  const stage = deal && NOISE_STAGE[Number(deal.CATEGORY_ID)];
  if (stage) await call('crm.deal.update', { id: dealId, fields: { STAGE_ID: stage }, params: { REGISTER_SONET_EVENT: 'N' } });
}

/**
 * Решение по первому сообщению клиента в чате. Ничего не меняет.
 * @returns lead — то, что ляжет в CommentLead
 */
async function decide({ chatId, entityId, text, mid, index, recentComment }) {
  const ent = parseEntity(entityId) || {};
  const source = kindOfMid(mid) || 'unknown';
  const c = classify(text, index);
  const lead = { _id: String(chatId), replied: false, replyError: '', needDeal: false, dealId: '', dealDone: false, error: '', source, config: ent.config || '', igsid: ent.igsid || '', text: String(text).slice(0, 300), kind: c.kind, word: c.word || '', product: c.product?._id || null };
  if (source === 'comment') {
    lead.action = c.kind === 'code' || c.kind === 'plus' ? 'reply' : 'finish';
  } else {
    lead.action = 'operator';
    if (c.kind !== 'code' && recentComment) Object.assign(lead, { kind: 'fromComment', word: recentComment.word, product: recentComment.product });
    lead.needDeal = lead.kind === 'code' || lead.kind === 'fromComment';
  }
  return lead;
}

/** Одно событие из очереди бота. */
async function handle(ev, { call, s, index, live }) {
  if (ev.type !== 'ONIMBOTV2MESSAGEADD' && ev.type !== 'ONIMBOTV2JOINCHAT') return 'skip';
  const chat = ev.data?.chat || {};
  const chatId = String(chat.id || ev.data?.message?.chatId || '');
  if (!chatId || (chat.entityType && chat.entityType !== 'LINES')) return 'skip';
  if (ev.data?.user?.bot === true || ev.data?.user?.bot === '1') return 'skip';
  // Решаем раз на обращение: следующие сообщения того же разговора пропускаем, через полчаса тишины — новое обращение
  const prev = await CommentLead.findById(chatId).select('updatedAt').lean();
  if (prev && Date.now() - new Date(prev.updatedAt) < REPEAT_MIN * 60e3) return 'seen';

  const first = await clientMessage(call, chatId, ev.data?.message?.id).catch(() => null);
  const text = first?.text ?? ev.data?.message?.text ?? '';
  if (!text && ev.type === 'ONIMBOTV2JOINCHAT') return 'wait';          // сообщения ещё нет: решим по нему
  const ent = parseEntity(chat.entityId);
  const recent = ent?.igsid ? await CommentLead.findOne({ igsid: ent.igsid, source: 'comment', kind: 'code', createdAt: { $gte: new Date(Date.now() - FROM_COMMENT_DAYS * 864e5) } }).sort({ createdAt: -1 }).lean() : null;
  const lead = await decide({ chatId, entityId: chat.entityId, text, mid: first?.mid, index, recentComment: recent });
  lead.dry = !live;
  const product = lead.product ? await Product.findById(lead.product).select('sku leadNo name fullName price priceUndefined currency images').lean() : null;

  if (live) {
    try {
      if (lead.action === 'reply') {
        const message = lead.kind === 'plus' ? s.plusText : fillReply(s.replyText, { name: nameOf(product), price: priceOf(product) });
        try {
          await call('imbot.v2.Chat.Message.send', { botId: s.botId, botToken: s.botToken, dialogId: `chat${chatId}`, fields: { message } });
          lead.replied = true;
        } catch (e) { lead.replyError = e.message; }
        if (lead.replied) {
          await call('imopenlines.bot.session.finish', { CHAT_ID: chatId, CLIENT_ID: s.botToken });
          const deal = await dealOf(call, chatId, chat.entityData1);
          if (deal) { await noiseDeal(call, deal); lead.dealId = deal; }      // сделку по комментарию создаст ответ в Direct
        } else {
          lead.needDeal = true;                                               // не дописались — сделка нужна сейчас
          await call('imopenlines.bot.session.operator', { CHAT_ID: chatId, CLIENT_ID: s.botToken });
        }
      } else if (lead.action === 'finish') {
        await call('imopenlines.bot.session.finish', { CHAT_ID: chatId, CLIENT_ID: s.botToken });
        const deal = await dealOf(call, chatId, chat.entityData1);
        if (deal) { await noiseDeal(call, deal); lead.dealId = deal; }
      } else {
        await call('imopenlines.bot.session.operator', { CHAT_ID: chatId, CLIENT_ID: s.botToken });
      }
      if (lead.needDeal) {
        const deal = await dealOf(call, chatId, chat.entityData1);
        if (deal) { await markDeal(call, deal, lead, product); Object.assign(lead, { dealId: deal, dealDone: true }); }
      }
    } catch (e) {
      lead.error = e.message;
      // Что бы ни сломалось, клиент не должен остаться без оператора
      if (lead.action !== 'finish') await call('imopenlines.bot.session.operator', { CHAT_ID: chatId, CLIENT_ID: s.botToken }).catch(() => {});
    }
  }
  await CommentLead.updateOne({ _id: chatId }, { $set: lead }, { upsert: true });
  return lead.action;
}

/** Сделки, которых не было в момент решения: Битрикс создаёт их, когда чат уходит оператору. */
async function finishPending(call) {
  const since = new Date(Date.now() - PENDING_HOURS * 36e5);
  const rows = await CommentLead.find({ needDeal: true, dealDone: false, dry: false, createdAt: { $gte: since } }).limit(20).lean();
  for (const lead of rows) {
    try {
      const deal = await dealOf(call, lead._id);
      if (!deal) continue;
      const product = lead.product ? await Product.findById(lead.product).select('sku leadNo name fullName price priceUndefined currency images').lean() : null;
      await markDeal(call, deal, lead, product);
      await CommentLead.updateOne({ _id: lead._id }, { dealId: deal, dealDone: true, error: '' });
    } catch (e) { await CommentLead.updateOne({ _id: lead._id }, { error: e.message }); }
  }
}

let running = null;
/** Проход по очереди событий бота. Зовётся из /api/cron/tick и кнопкой. Без бота или ключа — тихо выходит. */
function sweep(opts = {}) {
  if (!running) running = run(opts).finally(() => { running = null; });
  return running;
}

async function run({ call = connect() } = {}) {
  const s = await state();
  if (!call || !s.botId) return { skipped: true };
  const index = buildIndex(await Product.find({ 'codeWords.0': { $exists: true } }).select('codeWords sku leadNo name fullName').lean());
  const out = {};
  let offset = s.offset;
  try {
    for (let i = 0; i < 10; i++) {
      const r = await call('imbot.v2.Event.get', { botId: s.botId, botToken: s.botToken, offset, limit: 50 });
      for (const ev of r?.events || []) {
        const res = await handle(ev, { call, s, index, live: s.live }).catch(e => `error: ${e.message}`);
        out[res] = (out[res] || 0) + 1;
      }
      offset = Number(r?.nextOffset ?? offset);
      await CommentBotState.updateOne({ _id: 'main' }, { offset });
      if (!r?.hasMore) break;
    }
    if (s.live) await finishPending(call);
    await CommentBotState.updateOne({ _id: 'main' }, { lastRun: new Date(), lastError: '' });
  } catch (e) {
    await CommentBotState.updateOne({ _id: 'main' }, { lastRun: new Date(), lastError: e.message });
    throw e;
  }
  return out;
}

module.exports = { connect, register, sweep, decide, handle, markDeal, commentText, newStage, BOT_CODE };
