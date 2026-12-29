/**
 * Код источника лида в первом сообщении WhatsApp: #H-ST-1234.
 *
 *   H / S / K     — страница: HOME, SHAAR, KYZMAT (по бренду товара)
 *   ST AD PO TG BIO — канал: сторис, таргет, пост, Telegram, шапка профиля
 *   152           — короткий номер товара на сайте (Product.leadNo, lib/leadNo.js); в первых кодах был артикул
 *
 * Клиент жмёт ссылку /w/n/<номер>?c=st, у него открывается WhatsApp с готовым текстом и этим кодом.
 * Битрикс получает текст в чат, сайт находит код и пишет в сделку источник и товар (lib/leadSource.js).
 * Без базы и сети — проверяется `node --test server/tests/leadCode.test.js`.
 */

const PAGE_BY_BRAND = { 'matkasym-home': 'H', 'matkasym-shaar': 'S', 'matkasym-kyzmat': 'K' };
const PAGE_NAME = { H: 'HOME', S: 'SHAAR', K: 'KYZMAT' };

// Порядок — порядок кнопок в карточке товара
const CHANNELS = {
  ST:  { label: 'Сторис',        source: 'instagram', medium: 'stories',  platform: 'instagram' },
  AD:  { label: 'Таргет',        source: 'instagram', medium: 'ads',      platform: 'instagram' },
  PO:  { label: 'Пост',          source: 'instagram', medium: 'post',     platform: 'instagram' },
  TG:  { label: 'Telegram',      source: 'telegram',  medium: 'post',     platform: 'telegram'  },
  BIO: { label: 'Шапка профиля', source: 'instagram', medium: 'bio',      platform: 'instagram' },
};

// Прежние метки ссылок /w/?s=… — товара в них нет, только площадка
const OLD_TAGS = { '#inst_matrix': 'instagram', '#tg_matrix': 'telegram', '#fb_matrix': 'facebook' };

const pageOf = brand => PAGE_BY_BRAND[brand] || 'H';
const channelOf = c => { const k = String(c || '').trim().toUpperCase(); return CHANNELS[k] ? k : null; };

/** Артикул в коде: без пробелов и решёток, иначе код не разобрать обратно */
const cleanSku = sku => String(sku || '').trim().replace(/[\s#]+/g, '');

/** ref — номер товара на сайте (или артикул в старых кодах) */
// Код без буквы страницы (#ST-152): страницу сайт берёт из карточки товара. brand/page не нужны, оставлены для старых вызовов
function codeOf({ channel, ref, sku }) {
  const ch = channelOf(channel), s = cleanSku(ref ?? sku);
  if (!ch || !s) return '';
  return `#${ch}-${s}`;
}

// Буква страницы необязательна: в первых кодах она была (#H-ST-MKS-…)
const CODE_RE = /#(?:([HSK])-)?(ST|AD|PO|TG|BIO)-([^\s#[\]()<>"'«»,;!?]+)/i;

/** Первый код в тексте чата. Точку в конце предложения в артикул не берём. */
function parseCode(text) {
  const m = String(text || '').match(CODE_RE);
  if (!m) {
    const old = Object.keys(OLD_TAGS).find(t => String(text || '').includes(t));
    return old ? { old: true, platform: OLD_TAGS[old] } : null;
  }
  const page = (m[1] || '').toUpperCase(), channel = m[2].toUpperCase(), ref = m[3].replace(/[.:]+$/, '');
  return { code: `#${page ? `${page}-` : ''}${channel}-${ref}`, page, channel, ref };
}

const FIRST = 12;                               // код ищем в первых сообщениях чата
const OUT = /Исходящее сообщение, автор/;      // так Wazzup помечает ответы менеджера

/**
 * Код из первых сообщений чата сделки и её комментариев.
 * Сообщения клиента через Wazzup приходят в Битрикс как системные (senderId 0), поэтому по sys не фильтруем:
 * пропускаем только ответы менеджера с пометкой Wazzup.
 */
function codeFromChat(chat) {
  const first = (chat?.messages || []).filter(m => m.text && !OUT.test(m.text)).sort((a, b) => a.id - b.id).slice(0, FIRST);
  const texts = [...first.map(m => m.text), ...(chat?.comments || []).map(c => c.COMMENT || '')];
  let old = null;
  for (const t of texts) {
    const f = parseCode(t);
    if (f && !f.old) return f;
    if (f && !old) old = f;
  }
  return old;
}

/** Что пишем в стандартные поля сделки. Поле «Источник» (линия Wazzup) не трогаем: по нему работает «Реклама». */
// found.page: из кода (старые коды) или из бренда товара — leadSource ставит его до записи
function dealFields(found, productName) {
  const ch = CHANNELS[found.channel], page = PAGE_NAME[found.page] || '';
  return {
    UTM_SOURCE:   ch.source,
    UTM_MEDIUM:   ch.medium,
    UTM_CAMPAIGN: page.toLowerCase(),
    UTM_CONTENT:  found.ref,
    SOURCE_DESCRIPTION: `${label(found)}${productName ? ` · ${productName}` : ''} (${found.code})`,
  };
}

function label(found) {
  const page = PAGE_NAME[found.page];
  return page ? `${CHANNELS[found.channel].label} ${page}` : CHANNELS[found.channel].label;
}

module.exports = { PAGE_BY_BRAND, PAGE_NAME, CHANNELS, OLD_TAGS, pageOf, channelOf, codeOf, parseCode, codeFromChat, dealFields, label, cleanSku };
