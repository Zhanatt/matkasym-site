// Короткая ссылка на заказ: /w/:sku → редирект в WhatsApp с готовым текстом.
//
// Зачем нужна отдельная ссылка вместо прямой wa.me: в стикер-ссылку истории
// Instagram длинный URL не влезает — «ссылка слишком длинная». Прямая wa.me
// с кыргызским текстом занимает ~270 символов, потому что каждая буква
// кириллицы кодируется в URL шестью символами (Б → %D0%91). Здесь тот же
// текст собирается уже ПОСЛЕ перехода, а наружу торчит ~45 символов.
//
// Метка источника подставляется по площадке (?s=inst|tg|fb), чтобы в WhatsApp
// было видно, откуда пришёл лид: из истории Instagram или из канала.
// ?c=st|ad|po|tg|bio — вместо метки код #H-ST-1234 (страница, канал, артикул), нажатия считаются.

const express = require('express');
const Product = require('../models/Product');
const Brand   = require('../models/Brand');
const { whatsappLink, setWhatsappLink, orderPhone } = require('../lib/postCaption');
const { normLang } = require('../lib/postLang');
const LeadClick = require('../models/LeadClick');
const { codeOf, channelOf, CHANNELS } = require('../lib/leadCode');
const { ensureLeadNo } = require('../lib/leadNo');

// Сборщики превью (Instagram подгружает ссылку, чтобы нарисовать стикер) — не люди, нажатием не считаем
const BOT_RE = /bot|crawl|spider|facebookexternalhit|facebookcatalog|preview|slurp|curl|wget/i;
const dayKey = (d = new Date()) => new Date(d.getTime() + 6 * 3600 * 1000).toISOString().slice(0, 10);

// Нажатие считаем, но редирект клиента от записи не зависит: ошибка базы не должна мешать написать
function countClick(req, code, product, channel) {
  if (BOT_RE.test(req.get('user-agent') || '')) return;
  const id = code.slice(1);
  LeadClick.updateOne({ _id: id }, {
    $inc: { clicks: 1, [`daily.${dayKey()}`]: 1 },
    $set: { lastClickAt: new Date(), sku: product.sku || '', product: product._id, page: id[0], channel },
  }, { upsert: true }).catch(e => console.error('[wa] нажатие не записано:', e.message));
}

const router = express.Router();

// ?s=inst → instagram. Короткие коды, потому что ссылка и так экономит символы.
const SOURCES = { tg: 'telegram', inst: 'instagram', fb: 'facebook' };

// /w/set/:slug — то же самое для поста про сет целиком: в WhatsApp уйдёт
// «Хотел узнать о сете Kosh Keliniz». Стоит выше /:sku — у артикулов слэша
// не бывает, но правило с двумя сегментами должно объявляться первым.
router.get('/set/:slug', async (req, res) => {
  const platform = SOURCES[String(req.query.s || '').toLowerCase()] || 'instagram';
  const lang = normLang(req.query.lang);
  const slug = String(req.params.slug || '').trim();

  try {
    const brand = await Brand.findOne({ 'sets.key': slug }, 'key sets').lean();
    const row = (brand?.sets || []).find(x => x.key === slug);

    // Сет не нашёлся — клиент всё равно хочет написать: отправляем в WhatsApp
    // без текста, а не показываем ему ошибку.
    if (!row) {
      console.warn(`[wa] сет не найден по слагу «${slug}» — редирект без текста`);
      return res.redirect(302, `https://wa.me/${orderPhone(null, platform)}`);
    }

    return res.redirect(302, setWhatsappLink(
      { slug, label: row.label || slug, brand: brand.key }, lang, platform));
  } catch (e) {
    console.error('[wa:set]', e.message);
    return res.redirect(302, `https://wa.me/${orderPhone(null, platform)}`);
  }
});

// Ссылка с кодом источника (?c=st): в код идёт короткий номер товара на сайте (#H-ST-152), не артикул —
// артикул есть не у всех товаров. Без c работает как раньше, с меткой площадки: такие ссылки стоят в старых постах.
async function sendToWhatsapp(req, res, product, platform, lang) {
  const channel = channelOf(req.query.c);
  if (channel) {
    const no = await ensureLeadNo(product);
    const code = codeOf({ brand: product.brand, page: String(req.query.p || '').toUpperCase(), channel, ref: no });
    if (code) {
      countClick(req, code, product, channel);
      return res.redirect(302, whatsappLink(product, lang, CHANNELS[channel].platform, code));
    }
  }
  return res.redirect(302, whatsappLink(product, lang, platform));
}

const PRODUCT_FIELDS = 'sku leadNo name fullName nameKy nameKk category brand';

// /w/n/152?c=st — по номеру товара: работает и для товаров без артикула. Стоит выше /:sku
router.get('/n/:no', async (req, res) => {
  const platform = SOURCES[String(req.query.s || '').toLowerCase()] || 'instagram';
  const lang = normLang(req.query.lang);
  try {
    const no = Number(req.params.no);
    const product = Number.isInteger(no) && no > 0 ? await Product.findOne({ leadNo: no }).select(PRODUCT_FIELDS) : null;
    if (!product) {
      console.warn(`[wa] товар не найден по номеру «${req.params.no}» — редирект без текста`);
      return res.redirect(302, `https://wa.me/${orderPhone(null, platform)}`);
    }
    return await sendToWhatsapp(req, res, product, platform, lang);
  } catch (e) {
    console.error('[wa:n]', e.message);
    return res.redirect(302, `https://wa.me/${orderPhone(null, platform)}`);
  }
});

router.get('/:sku', async (req, res) => {
  const platform = SOURCES[String(req.query.s || '').toLowerCase()] || 'instagram';
  const lang = normLang(req.query.lang);

  try {
    // Артикул в ссылке набирают и руками — регистр не должен ничего ломать.
    const sku = String(req.params.sku || '').trim();
    const product = await Product.findOne({ sku: new RegExp(`^${sku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })
      .select(PRODUCT_FIELDS);

    // Товар не нашёлся — это не повод показывать клиенту ошибку: он пришёл
    // из истории и хочет написать. Отправляем в WhatsApp без текста заказа.
    if (!product) {
      console.warn(`[wa] товар не найден по артикулу «${sku}» — редирект без текста`);
      return res.redirect(302, `https://wa.me/${orderPhone(null, platform)}`);
    }
    return await sendToWhatsapp(req, res, product, platform, lang);
  } catch (e) {
    console.error('[wa]', e.message);
    return res.redirect(302, `https://wa.me/${orderPhone(null, platform)}`);
  }
});

module.exports = router;
