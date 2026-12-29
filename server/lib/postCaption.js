// Единый генератор текста поста для Telegram-канала (витрина для клиентов).
// Остатки и себестоимость НЕ включаются — только то, что видит покупатель.
//
// Генератор подписи поста (раньше — для удалённого раздела «Автопубликация»).
// Меняете здесь — меняйте и там.

// Валюта подписи берётся у товара (Product.currency): сом или тенге.
const { signOf } = require('./stockBases');
const { isCostSpec } = require('./purchasePrice');
// Язык поста: по умолчанию кыргызский, казахский — переключателем в /admin/publish.
const { phrases, normLang, translateSpecKey, translateSpecValue, detectLang, DEFAULT_LANG } = require('./postLang');
// Словарь названий товаров + название, вписанное руками в карточку.
const { translateName, manualName } = require('./postNames');
// Тематические хэштеги для Instagram и Facebook.
const { hashtagsFor, hashtagsForMany } = require('./postTags');

// Номера WhatsApp для приёма заказов, только цифры в международном формате.
// У SHAAR свой отдел продаж: заказ на его товар, ушедший на общий номер,
// до нужных людей не доходит. Остальные бренды (home, kyzmat) — общий номер.
const digitsOnly = v => String(v || '').replace(/\D/g, '');

const ORDER_WHATSAPP       = digitsOnly(process.env.WHATSAPP_ORDER_PHONE || '996500001652');
const ORDER_WHATSAPP_SHAAR = digitsOnly(process.env.WHATSAPP_ORDER_PHONE_SHAAR || '996501111726');
// Трафик HOME из Instagram ведут отдельно от остального: свой номер — это ещё
// и своя линия в Wazzup, по которой видно, сколько принесли истории и посты.
const ORDER_WHATSAPP_HOME_INST = digitsOnly(process.env.WHATSAPP_ORDER_PHONE_HOME_INST || '996502902905');
// KYZMAT (металл и услуги цеха) — свой номер, своя линия Wazzup. Номер дал Жанат 29.12.2026.
const ORDER_WHATSAPP_KYZMAT = digitsOnly(process.env.WHATSAPP_ORDER_PHONE_KYZMAT || '996505985969');

// Номер по бренду товара и площадке. Бренд может не прийти вовсе (пост «без
// товара», свободный текст) — тогда общий номер, как было до разделения.
function orderPhone(p, platform) {
  if (p?.brand === 'matkasym-shaar') return ORDER_WHATSAPP_SHAAR;
  if (p?.brand === 'matkasym-kyzmat') return ORDER_WHATSAPP_KYZMAT;
  if (platform === 'instagram' && p?.brand === 'matkasym-home') return ORDER_WHATSAPP_HOME_INST;
  return ORDER_WHATSAPP;
}

// Метка источника в первом сообщении клиента: по ней в WhatsApp видно,
// что лид пришёл с поста, а не откуда-то ещё, и с какой именно площадки.
const TRAFFIC_TAGS = {
  telegram:  '#tg_matrix',
  instagram: '#inst_matrix',
  facebook:  '#fb_matrix',
};
const TRAFFIC_TAG = TRAFFIC_TAGS.telegram;   // площадка по умолчанию — канал

const trafficTag = platform => TRAFFIC_TAGS[platform] || TRAFFIC_TAG;

// Короткий призыв к действию перед ссылкой на WhatsApp — одна строка,
// в ленте канала длинный текст дочитывают редко.
//
// Фраза выбирается по РЕАЛЬНОМУ состоянию товара, а не ставится наугад:
// «успейте, осталось мало» под товаром, которого на складе 500 штук, читатель
// раскусит с первого раза, и дальше он не поверит ни одному посту.
// «Осталось мало» без числа — намеренно: точный остаток это внутренняя цифра.
// Тексты фраз по языкам — в lib/postLang.js.

// «Осталось мало» — только у тестовой продажи. Пробную партию везут маленькой
// и специально распродают быстро, там срочность настоящая.
//
// У каталожного товара этой строки нет НИКОГДА, независимо от остатка. Раньше
// порогом брался буферный запас из 1С — но это внутренняя цифра снабжения
// («ниже неё дозаказываем у поставщика»), а не «покупателю пора спешить».
// У вешалки INFINITY буфер 50 при остатке 44 — клиенту сообщалось, что товар
// заканчивается, хотя его почти полсотни. Под это правило попадал любой ходовой
// товар: чем лучше продаётся, тем выше буфер, тем чаще ложная срочность.
function ctaLine(p, lang = DEFAULT_LANG) {
  const CTA = phrases(lang).cta;
  if (p.productStatus === 'test_sale') return CTA.low;

  if (p.oldPrice > 0 && p.price > 0 && p.oldPrice > p.price) return CTA.discount;
  if ((Number(p.stock) || 0) > 0) return CTA.inStock;

  if (p.isOnOrder || p.inTransit) return CTA.onOrder;
  return CTA.default;
}

// Тип товара для названий, где его нет вообще: «Ailana» ничего не говорит
// покупателю, а «Скамейка Ailana» — говорит. Список точечный, а не общий
// по категориям: у многих товаров тип уже есть в названии, а часть категорий
// («Прочее», «other», «Покраска») подставлять просто нечего.
const CATEGORY_PREFIX = {
  'Узоры (профиль 15x15)':    'Узор',
  'Узоры (квадрат 10мм)':     'Узор',
  'Балясины (профиль 15x15)': 'Балясина',
  'Балясины (квадрат 10мм)':  'Балясина',
  'Уголки (профиль 15x15)':   'Уголок',
  'скамейка':                 'Скамейка',
  'Ограждения':               'Ограждение',
  'фонарь':                   'Фонарь',
  'Кашпо':                    'Кашпо',
  'Перголы':                  'Пергола',
  'Трубы':                    'Труба',
  'Стойки':                   'Стойка',
  'Акустические экраны':      'Акустический экран',
  'Щиты монтажные (ЩМП)':     'Щит монтажный',
  'Щиты сантехнические':      'Щит сантехнический',
  'Щиты этажные':             'Щит этажный',
  'Шкафы пожарные':           'Пожарный шкаф',
  'ландшафтный-светильник':   'Ландшафтный светильник',
  'навес-для-скамьи':         'Навес для скамьи',
  'потолочный-люк':           'Потолочный люк',
  'качели':                   'Качели',
};

// Слаг сета → человекочитаемое название (как в AdminSets.jsx).
const SET_NAMES = {
  'onuguu-set':         'Onuguu Set',
  'dayar-tutuk':        'Dayar Tutuk',
  'achyk-asman':        'Achyk Asman',
  'den-sooluk':         'Den Sooluk',
  'zhashyl-omur':       'Zhashyl Omur',
  'zhashyl-omur-shaar': 'Zhashyl Omur (Shaar)',
  'jenil-ashkana':      'Jenil Ashkana',
  'konok-keldi':        'Konok Keldi',
  'korkom-aiym':        'Korkom Aiym',
  'kosh-keliniz':       'Kosh Keliniz',
  'onoi-sakta':         'Onoi Sakta',
  'baary-oorunda':      'Baary Oorunda',
  'sanarip-tv':         'Sanarip TV',
  'shirin-balalyk':     'Shirin Balalyk',
  'taza-kiym':          'Taza Kiym',
  'uydo-ishtoo':        'Uydo Ishtoo',
  'mazza-seyil':        'Mazza Seyil',
  'bekem-fasad':        'Bekem Fasad',
  'bekem-tosmo':        'Bekem Tosmo',
  'bilim-kelechek':     'Bilim Kelechek',
  'kooz-koopsuzduk':    'Kooz Koopsuzduk',
  'uzak-koldon':        'Uzak Koldon',
  '0-tashtandy':        '0-Tashtandy',
  '0-tashtandy-home':   '0-Tashtandy (Home)',
  'poly-fabrikat':      'Polufabrikat',
};

// Служебные сеты — в пост их не пишем, для покупателя это шум.
const HIDDEN_SETS = new Set(['misc', 'equipment', 'other', 'samples', 'small-batch', 'poly-fabrikat']);

const MAX_CAPTION = 1024;  // жёсткий лимит Telegram на подпись к фото
const MAX_SPECS   = 6;

// Telegram считает лимит подписи «после разбора entities»: HTML-теги и длинный
// href в 1024 символа НЕ входят, в счёт идёт только видимый текст.
function visibleLength(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;|&gt;/g, '<')
    .replace(/&amp;/g, '&')
    .length;
}

// Телефон для показа человеку: 996500001652 → +996 500 001 652.
function formatPhone(digits) {
  const d = String(digits || '').replace(/\D/g, '');
  if (!d) return '';
  return '+' + d.slice(0, 3) + ' ' + (d.slice(3).match(/.{1,3}/g) || []).join(' ');
}

// HTML → простой текст для площадок без разметки (Instagram).
// Ссылку на WhatsApp разворачиваем в читаемый номер: сырой wa.me с
// URL-кодированным ?text= в подписи Instagram выглядит мусором.
function htmlToPlain(html) {
  return String(html || '')
    .replace(/<a\s+href="https:\/\/wa\.me\/(\d+)[^"]*"\s*>(.*?)<\/a>/gis, (m, phone, label) => `${label}: ${formatPhone(phone)}`)
    .replace(/<a\s+href="([^"]*)"\s*>(.*?)<\/a>/gis, '$2: $1')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function fmtPrice(n) {
  return Number(n || 0).toLocaleString('ru-RU');
}

// Экранирование под parse_mode: 'HTML' — иначе «&» или «<» в названии
// роняют публикацию с ошибкой парсинга.
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function setLabel(slug) {
  if (!slug || HIDDEN_SETS.has(slug)) return '';
  return SET_NAMES[slug] || slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// Тех.параметры, зашитые в название номенклатуры 1С. В карточках они почти
// всегда пустые (IP есть в имени у 67 щитов и ни у одного — в specs), поэтому
// вытаскиваем их в отдельные строки, а заголовок оставляем коротким.
// Кириллица требует явных диапазонов: \w в JS — это только [A-Za-z0-9_],
// из-за чего «цепей» обрезалось до «цеп», а «ей» оставалось мусором в названии.
const NAME_PARAMS = [
  { key: 'Степень защиты', re: /\bIP\s?-?\d{2}\b/i, fmt: m => m[0].replace(/[\s-]/g, '').toUpperCase() },
  { key: 'Кол-во цепей',   re: /\b(\d+)\s*цеп[а-яё]*/i, fmt: m => m[1] },
  { key: 'Габариты',
    re: /\b\d{2,4}\s*[хx*]\s*\d{2,4}(?:\s*[хx*]\s*\d{2,4})?(?:\s*(?:мм|см|м|дюйм[а-яё]*))?/i,
    fmt: m => m[0].replace(/\s*[хx*]\s*/gi, '×').replace(/×(\D)/, ' $1').replace(/\s+/g, ' ').trim() },
];

// Разбор названия: короткий заголовок + вытащенные из него параметры.
// «Электрощит (коробка обратной цепи, металлопластик) 18 цепей К. IP40»
//   → «Электрощит» + Кол-во цепей: 18, Степень защиты: IP40
// «MATKASYM HOME — Bosogo 9SW (чёрный)» → «Bosogo 9SW»
// Цвет в скобках убираем намеренно: он есть отдельной строкой в характеристиках,
// а в названиях 1С часто не совпадает с фото товара.
function extractNameParams(raw) {
  let rest = String(raw || '').replace(/^MATKASYM\s+(HOME|SHAAR)\s*[—–-]\s*/i, '');
  const params = [];
  for (const { key, re, fmt } of NAME_PARAMS) {
    const m = rest.match(re);
    if (!m) continue;
    params.push({ key, value: fmt(m) });
    rest = rest.replace(re, ' ');
  }
  rest = rest
    .replace(/\([^()]*\)/g, ' ')            // скобки — целиком, где бы ни стояли
    .replace(/\s+[A-ZА-ЯЁ]\.(?=\s|$)/g, ' ')  // висячие «К.» из номенклатуры
    .replace(/\s*([,;])\s*(?=[,;])/g, '')    // осадок вида «140, , одинарный»
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;-]+|[\s,;-]+$/g, '')
    .trim();
  return { title: rest, params };
}

// Дописываем тип товара в начало, если его там нет. Сравниваем по основам ВСЕХ
// слов префикса: у «Акустический экран» опорное слово второе, и проверка только
// по первому давала «Акустический экран EILIF настольный экран». Нормализация
// «ё»→«е» нужна, иначе «Ершик» не совпадёт с категорией «Ёршики».
function withTypePrefix(title, category) {
  const prefix = CATEGORY_PREFIX[category];
  if (!prefix || !title) return title;
  const norm = (s) => s.toLowerCase().replace(/ё/g, 'е');
  const haystack = norm(title);
  const stems = norm(prefix).split(/\s+/).filter(w => w.length > 3).map(w => w.slice(0, -1));
  if (stems.some(st => haystack.includes(st))) return title;
  return `${prefix} ${title}`;
}

// Заголовок поста. Порядок такой: вписанное руками название из карточки →
// словарь типов товара → русское название как есть. Вписанное руками всегда
// главнее: словарь знает частые типы, а не весь каталог.
function postTitle(p, lang = 'ru') {
  const manual = manualName(p, lang);
  if (manual) return manual;
  const { title } = extractNameParams(p.fullName || p.name || '');
  const ru = withTypePrefix(title || String(p.name || '').trim(), p.category);
  return translateName(ru, lang);
}

// Текст первого сообщения клиента в WhatsApp: что заказывает + метка площадки.
// code — код источника лида (#H-ST-1234, lib/leadCode.js). Он заменяет метку площадки:
// по нему Битрикс узнаёт и площадку, и страницу, и товар.
function orderMessage(p, lang = DEFAULT_LANG, platform, code) {
  return `${phrases(lang).orderText}: ${postTitle(p, lang)}\n\n${code || trafficTag(platform)}`;
}

// Ссылка «Заказать товар» — открывает WhatsApp с готовым текстом заказа.
function whatsappLink(p, lang = DEFAULT_LANG, platform, code) {
  return `https://wa.me/${orderPhone(p, platform)}?text=${encodeURIComponent(orderMessage(p, lang, platform, code))}`;
}

// Площадки, где заказ идёт только через личку: ссылки в посте нет.
// Ссылка в подписи Instagram не кликается вовсе, а Facebook под ссылкой рисует
// свою карточку-превью и режет охват — поэтому вместо неё идёт призыв написать.
const DIRECT_ONLY_PLATFORMS = new Set(['instagram', 'facebook']);

// Строка со ссылкой на WhatsApp — в готовом (в т.ч. отредактированном руками) тексте.
const ORDER_LINK_LINE = /^[^\n]*<a\s+href="https:\/\/wa\.me\/[^"]*"[^>]*>[^<]*<\/a>[^\n]*$/gim;
// Та же ссылка, вставленная в текст голым URL, без тега <a>.
const BARE_WA_LINE    = /^[^\n]*https:\/\/wa\.me\/\S*[^\n]*$/gim;
// Текст уже заканчивается хэштегами — своих не добавляем: либо это наши с
// прошлого прогона (функция вызывается дважды), либо человек написал свои.
const ENDS_WITH_TAGS = /(^|\n)\s*#[^\s#]+(\s+#[^\s#]+)*\s*$/;

// Текст под конкретную площадку: у Instagram и Facebook вырезаем ссылку на
// WhatsApp (вместо неё — призыв писать в Direct), а в конец дописываем
// тематические хэштеги. Цена идёт во все площадки и у любого товара.
// Функция идемпотентна — второй вызов (на повторе публикации) ничего не меняет.
function adaptCaption(html, platform, lang, product) {
  if (!DIRECT_ONLY_PLATFORMS.has(platform)) return String(html || '');
  const cta = phrases(lang || detectLang(html)).directCta;
  let out = String(html || '')
    .replace(ORDER_LINK_LINE, cta)
    .replace(BARE_WA_LINE, cta)
    // если ссылка встречалась дважды, двух одинаковых призывов подряд быть не должно
    .replace(new RegExp(`(?:^${escapeRe(cta)}\\n)+(?=${escapeRe(cta)}$)`, 'gm'), '');

  out = out
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (ENDS_WITH_TAGS.test(out)) return out;
  const tags = hashtagsFor(product, lang || detectLang(out));
  return tags ? `${out}\n\n${tags}` : out;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Черновик поста. Структура: заголовок → сет → описание → характеристики →
// цена → призыв к действию и кнопка заказа. Пустые блоки просто пропускаются,
// поэтому текст корректен и для товара без specs и без description.
// Какая цена уходит в пост. Оптовая — для постов на партнёров/дилеров,
// розничная — для витрины. Дефолт розничный: канал читают покупатели.
function priceLine(p, mode, lang = DEFAULT_LANG) {
  const t = phrases(lang);
  const wholesale = mode === 'wholesale';
  const value = wholesale ? p.priceWholesale : p.price;
  const label = wholesale ? t.priceWholesale : t.price;
  if (p.priceUndefined || !value) return `💰 ${t.priceOnRequest}`;
  return `💰 ${label}: <b>${fmtPrice(value)} ${signOf(p)}</b>`;
}

function buildCaption(p, opts = {}) {
  if (!p) return '';
  const withDescription = opts.withDescription !== false;
  const priceMode = opts.priceMode === 'wholesale' ? 'wholesale' : 'retail';
  const lang = normLang(opts.lang);
  const t = phrases(lang);

  // Параметры вытаскиваем из РУССКОГО названия (IP, цепи, габариты зашиты в
  // номенклатуру 1С), а в заголовок ставим переведённое название.
  const { params } = extractNameParams(p.fullName || p.name || '');
  const title = esc(postTitle(p, lang));
  const set   = setLabel(p.set);
  const desc  = withDescription ? String(p.description || '').trim() : '';

  const own  = (p.specs || []).filter(s => s && s.key && String(s.value).trim() && !isCostSpec(s));
  const have = new Set(own.map(s => String(s.key).trim().toLowerCase()));
  // Вытащенные из названия параметры идут первыми — они опознают товар лучше,
  // чем вес. Заполненную руками характеристику с тем же ключом не перебиваем.
  const specs = [...params.filter(x => !have.has(x.key.toLowerCase())), ...own].slice(0, MAX_SPECS);

  const build = (descLimit, specLimit) => {
    const lines = [];
    lines.push(`🆕 <b>${title}</b>`);
    if (set) lines.push(`📦 ${t.set}: <b>${esc(set)}</b>`);

    if (desc && descLimit > 0) {
      const short = desc.length > descLimit ? desc.slice(0, descLimit).replace(/\s+\S*$/, '') + '…' : desc;
      lines.push('', esc(short));
    }

    const shown = specs.slice(0, specLimit);
    if (shown.length) {
      lines.push('');
      // Ключи и типовые значения характеристик переводим; всё остальное
      // (числа, модели, размеры) уходит как есть — см. lib/postLang.js.
      shown.forEach(s => lines.push(
        `• ${esc(translateSpecKey(s.key, lang))}: ${esc(translateSpecValue(s.value, lang))}`
      ));
    }

    lines.push('', priceLine(p, priceMode, lang));

    lines.push('', ctaLine(p, lang), `📲 <a href="${whatsappLink(p, lang)}">${esc(t.orderLink)}</a>`);

    return lines.join('\n');
  };

  // Ужимаем текст под лимит Telegram: сначала описание, затем характеристики.
  let out = build(400, specs.length);
  for (const [d, s] of [[250, specs.length], [150, 4], [0, 4], [0, 2], [0, 0]]) {
    if (visibleLength(out) <= MAX_CAPTION) break;
    out = build(d, s);
  }
  return out;
}

// ── Свободный пост ───────────────────────────────────────────────────────────
// Пост без одного «главного» товара: фотографии свои (сняли подборку, витрину,
// новое поступление), а текст собирается по отмеченным товарам — строкой на
// каждый, с ценой. Характеристики и описания сюда не идут: в подборке из пяти
// позиций они превращают пост в простыню, которую никто не дочитывает.

// Призыв к действию для подборки: берём по самому «живому» состоянию среди
// товаров. Если хоть что-то лежит на складе — зовём покупать, а не «уточним
// сроки»; скидка важнее наличия, ради неё пост чаще всего и пишут.
function groupCtaLine(list, lang = DEFAULT_LANG) {
  const CTA = phrases(lang).cta;
  if (list.some(p => p.oldPrice > 0 && p.price > 0 && p.oldPrice > p.price)) return CTA.discount;
  if (list.some(p => (Number(p.stock) || 0) > 0)) return CTA.inStock;
  if (list.some(p => p.isOnOrder || p.inTransit)) return CTA.onOrder;
  return CTA.default;
}

// Номер WhatsApp — по товарам подборки. Пока все они одного бренда, работает
// прежнее правило (у SHAAR свой отдел продаж); в смешанной подборке шлём на
// общий номер: угадывать, о какой позиции напишет клиент, нельзя.
// Пост про сет целиком — по бренду сета.
function groupOrderPhone(list, platform, set) {
  const brands = [...new Set([...list.map(p => p.brand), set?.brand].filter(Boolean))];
  return brands.length === 1 ? orderPhone({ brand: brands[0] }, platform) : ORDER_WHATSAPP;
}

// Что клиент отправит первым сообщением.
//
// Про сет спрашивают о наборе, а не о позиции: «Хотел узнать о сете KOSH
// KELINIZ» — по такому сообщению продавцу сразу понятно, о чём речь, и не надо
// гадать, какая из пяти вешалок на фото имелась в виду. Перечисление товаров
// остаётся для подборок без сета: до трёх названий, дальше нечитаемо, да и
// ссылка wa.me на кириллице раздувается втрое.
function groupOrderMessage(list, lang, platform, set) {
  const t = phrases(lang);
  if (set?.label) return `${t.setQuestion(set.label)}\n\n${trafficTag(platform)}`;
  const names = list.slice(0, 3).map(p => postTitle(p, lang)).join(', ');
  const tail  = list.length > 3 ? '…' : '';
  return `${t.orderText}: ${names}${tail}\n\n${trafficTag(platform)}`;
}

// Ссылка «Заказать» для поста про сет целиком — её же отдаёт короткий редирект
// /w/set/:slug для стикера в истории Instagram.
function setWhatsappLink(set, lang = DEFAULT_LANG, platform) {
  const phone = groupOrderPhone([], platform, set);
  return `https://wa.me/${phone}?text=${encodeURIComponent(groupOrderMessage([], normLang(lang), platform, set))}`;
}

function customPriceOf(p, mode, lang) {
  const value = mode === 'wholesale' ? p.priceWholesale : p.price;
  if (p.priceUndefined || !value) return phrases(lang).priceOnRequest;
  return `${fmtPrice(value)} ${signOf(p)}`;
}

// Текст свободного поста. Хэштеги ставим сразу в черновик, а не в адаптер
// площадки: человек должен видеть их в поле и иметь возможность поправить.
// adaptCaption их не продублирует — он видит, что текст уже кончается тегами.
function buildCustomCaption(products, opts = {}) {
  const list = (products || []).filter(Boolean);
  const set  = opts.set?.label ? opts.set : null;
  // Пост держится либо на товарах, либо на сете. Нет ни того, ни другого —
  // собирать нечего: подпись без предмета разговора это просто призыв в пустоту.
  if (!list.length && !set) return '';

  const priceMode = opts.priceMode === 'wholesale' ? 'wholesale' : 'retail';
  const lang = normLang(opts.lang);
  const t = phrases(lang);

  const lines = [];
  if (set) lines.push(`📦 ${t.set}: <b>${esc(set.label)}</b>`);
  if (set && list.length) lines.push('');
  list.forEach(p => lines.push(
    `• <b>${esc(postTitle(p, lang))}</b> — ${esc(customPriceOf(p, priceMode, lang))}`));

  const phone = groupOrderPhone(list, opts.platform, set);
  const link  = `https://wa.me/${phone}?text=${encodeURIComponent(groupOrderMessage(list, lang, opts.platform, set))}`;

  lines.push('', groupCtaLine(list, lang),
    `📲 <a href="${link}">${esc(t.orderLink)}</a>`);

  // Тему поста без товаров берём у сета: словарь SET_THEMES для того и заведён.
  const tags = hashtagsForMany(list.length ? list : [{ set: set.slug, brand: set.brand }], lang);
  if (tags) lines.push('', tags);

  return lines.join('\n');
}

module.exports = { buildCaption, buildCustomCaption, setWhatsappLink, ctaLine, priceLine, extractNameParams, withTypePrefix, htmlToPlain, formatPhone, visibleLength, postTitle, setLabel, whatsappLink, adaptCaption, DIRECT_ONLY_PLATFORMS, esc, ORDER_WHATSAPP, ORDER_WHATSAPP_SHAAR, ORDER_WHATSAPP_HOME_INST, ORDER_WHATSAPP_KYZMAT, orderPhone, orderMessage, TRAFFIC_TAGS };
