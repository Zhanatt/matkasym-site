/**
 * Базы 1С, из которых грузятся остатки.
 *
 * Один и тот же товар лежит в нескольких базах (33 позиции есть и в Matkasym, и в Q-top),
 * поэтому у каждой базы свой ключ в Product.stockByBase, а Product.stock — их сумма.
 *
 * Форматы выгрузок у баз разные, поэтому у каждой свой профиль:
 *   headerCell — что стоит в колонке A строки-шапки (по ней ищем шапку);
 *   trimUnit   — резать ли хвост «, шт» / «, кг» из названия товара;
 *   warehouses — какие склады входят в остаток для сайта. Всё остальное игнорируем:
 *                цеха — это незавершёнка, а «Виртуальный склад» всегда отрицательный
 *                (техническая отгрузка) и утягивает «Итого» в минус.
 */

// Закупочную (cost) сайт с 28.12.2026 не принимает и не показывает (lib/purchasePrice.js): ни у одной
// базы её нет в priceTypes. Сам тип остался — на нём записанные значения и старые строки журнала.
// Типы цен. Набор у баз разный: у Matkasym, например, нет закупочной цены в тенге —
// в Казахстан он отгружает по экспортному прайсу в долларах.
// legacyField — поле товара, куда цена Make-in пишется дополнительно: на неё завязан
// весь остальной сайт, и сотрудникам показывается именно она.
// c1Pattern — как тип цены называется в 1С («Типы цен номенклатуры»).
// К названию типа 1С дописывает валюту («Оптовая KGS», «Дилерская KGS»), поэтому
// матчим по началу. «Оптовая» — с оговоркой: рядом живёт «Оптовая цена с учётом НДС»,
// это другая цена, её отсекаем негативным lookahead.
const PRICE_TYPES = {
  retail:    { key: 'retail',    label: 'Розничные цены',  legacyField: 'price',          c1Pattern: /^розничная/i },
  wholesale: { key: 'wholesale', label: 'Оптовые цены',    legacyField: 'priceWholesale', c1Pattern: /^оптовая(?!.*ндс)/i },
  dealer:    { key: 'dealer',    label: 'Дилерские цены',  legacyField: 'priceDealer',    c1Pattern: /^дилерская/i },
  cost:      { key: 'cost',      label: 'Закупочные цены', legacyField: 'priceCost',      c1Pattern: /^закупочная/i },
  export:    { key: 'export',    label: 'Экспорт прайс лист', currency: 'USD',            c1Pattern: /экспорт/i },
};
const PRICE_TYPE_KEYS = Object.keys(PRICE_TYPES);
const isPriceType = t => Object.prototype.hasOwnProperty.call(PRICE_TYPES, t);

const BASES = {
  makein: {
    key:     'makein',
    label:   'Make-in',
    country: 'KG',
    currency: 'KGS',
    priceTypes: ['retail', 'wholesale', 'dealer'],
    // Разбирается старым detectStockColumns (lib/stockSync.js) — формат не трогаем
    legacyParser: true,
    // Для автообмена (lib/stockFeed.js): те же два склада, что detectStockColumns ищет в Excel
    feedWarehouses: [/основной/i, /ком+ерческ/i],
  },
  matkasym: {
    key:        'matkasym',
    label:      'Matkasym',
    country:    'KG',
    currency:   'KGS',
    // Дилерам и оптовикам — свои прайсы, розница — для продаж со склада,
    // а в KZ Matkasym отгружает по экспортному прайсу (USD)
    priceTypes: ['retail', 'dealer', 'wholesale', 'export'],
    headerCell: 'товар, ед.изм',
    trimUnit:   true,
    warehouses: [/склад\s+гп/i],   // «9,Склад ГП» + «11. Склад  ГП Маткасым Шаар»
    // Краски лежат не на складе готовой продукции, а в сырье — правило действует
    // только внутри своей группы 1С. Добавить склад сырья всем подряд нельзя:
    // «Кабель коаксиальный» получил бы 4556 метров комплектующих, «Щиток для
    // лица» — 7569 штук заготовок, и остаток сайта перестал бы значить товар.
    groupWarehouses: [
      { group: /краски\s+и\s+растворители/i, warehouses: [/склад\s+сырья/i] },
    ],
  },
  // Трубы лежат на своём складе трубопроката, и отчёт по ним другой —
  // «Оборотная ведомость по ТМЗ»: остаток берётся из сальдо на конец периода,
  // цена там же (средняя себестоимость метра), поэтому отдельных кнопок прайса
  // у базы нет — остаток и цена приходят одним файлом.
  //
  // Остаток труб ведётся в метрах, а не в штуках: 26 113 м — это 4352
  // шестиметровых хлыста, и на складе считают именно так.
  tubes: {
    key:        'tubes',
    label:      'Matkasym Трубы',
    country:    'KG',
    currency:   'KGS',
    priceTypes: [],
    report:     'turnover',
    unit:       'м',
    set:        'dayar-tutuk',   // база обслуживает только сет труб
    // Цену из ведомости не берём. «Цена» там — средняя себестоимость метра за
    // период, и загрузка остатков молча переписывала ею закупочную цену труб,
    // затирая проставленную руками (11.09.2026 цены обнулили — ближайшая
    // загрузка остатков вернула их обратно). Остатки обновляют остатки.
    matchBy:    'tube',          // связь по геометрии, а не по имени
    // Для автообмена (lib/stockFeed.js). Склад 10 лежит в базе Matkasym, только на своём счёте:
    // шлёт его тот же скрипт с тем же ключом, отдельной посылкой
    feedWarehouses: [/склад\s+трубопроката/i],
    feedKey:        'matkasym',
  },
  qtop: {
    key:        'qtop',
    label:      'Matkasym KZ',
    country:    'KZ',              // склад, остаток и учёт — в Казахстане
    currency:   'KZT',
    priceTypes: ['retail', 'wholesale'],
    headerCell: 'товар',
    trimUnit:   false,
    warehouses: [/^основной склад/i],
  },
};

// Валюта конкретной цены: экспортный прайс всегда в долларах,
// закупка Matkasym KZ — тоже (он покупает у Matkasym по экспортной цене).
function currencyOf(baseKey, priceType) {
  if (PRICE_TYPES[priceType]?.currency) return PRICE_TYPES[priceType].currency;
  if (baseKey === 'qtop' && priceType === 'cost') return 'USD';
  return BASES[baseKey]?.currency || 'KGS';
}
const CURRENCY_SIGN = { KGS: 'сом', KZT: '₸', USD: '$' };

// Валюта цен конкретного товара (Product.currency) — переключается в редакторе.
// Отсюда берётся подпись везде, где показываются price/priceWholesale/priceDealer/priceCost.
const signOf = product => CURRENCY_SIGN[product?.currency] || CURRENCY_SIGN.KGS;

// «12 500 сом». Пустую цену показываем прочерком — так же, как в админке.
const fmtMoney = (value, product) => {
  const n = Number(value || 0);
  return n > 0 ? `${n.toLocaleString('ru')} ${signOf(product)}` : '—';
};

const BASE_KEYS = Object.keys(BASES);

// Из какой базы цена идёт на витрину (price/priceWholesale/priceDealer) — по направлению
// и типу цены. Правило строгое: чужая база на карточку не пишет никогда, даже если в своей
// товара или цены нет. Тогда на карточке пусто, прежняя цена не остаётся (решение от 25.12.2026;
// когда именно убираем — planClears в lib/feedPrices.js и excelClears в lib/prices.js).
const SHOWCASE_PRICE_BASE = {
  'matkasym-shaar': { retail: 'matkasym', wholesale: 'matkasym', dealer: 'matkasym' },
  'matkasym-home':  { retail: 'makein',   wholesale: 'makein',   dealer: 'matkasym' },
};
// Закупочная и остальные направления (KYZMAT) — по-старому: своя база одна на товар, а
// которого в ней нет вовсе, берёт цену из той киргизской базы, где он есть.
const fallbackPriceBase = product => (product?.brand === 'matkasym-shaar' ? 'matkasym' : 'makein');
function writesByFallback(product, baseKey) {
  const own = fallbackPriceBase(product);
  return baseKey === own || !product?.inBase?.[own];
}

/** База, из которой у направления берётся цена этого типа; '' — строгого правила нет */
const showcasePriceBase = (brand, type) => SHOWCASE_PRICE_BASE[brand]?.[type] || '';
function writesShowcasePrice(product, baseKey, type) {
  if (BASES[baseKey]?.country !== 'KG') return false;   // Q-top в тенге — витрина считает в сомах
  const own = showcasePriceBase(product?.brand, type);
  return own ? baseKey === own : writesByFallback(product, baseKey);
}

// Страны учёта. Остатки разных стран не складываются: Q-top — это отдельный
// казахстанский склад, он живёт в своём каталоге (переключатель KZ в «Каталоге по сетам»).
const COUNTRIES = {
  KG: { key: 'KG', label: 'Кыргызстан', flag: '🇰🇬' },
  KZ: { key: 'KZ', label: 'Казахстан',  flag: '🇰🇿' },
};
const basesOfCountry = country => BASE_KEYS.filter(k => BASES[k].country === country);

// Product.stock — «сколько есть в Кыргызстане»: по нему работают наличие,
// корзина и буферные алерты. Казахстан в него не входит.
const STOCK_SUM_BASES = basesOfCountry('KG');
const isBaseKey = k => Object.prototype.hasOwnProperty.call(BASES, k);

// «Гладильная доска SANIRA (M), шт» → «Гладильная доска SANIRA (M)»
const stripUnit = name => name.replace(/,\s*[^,]*$/, '').trim();

// Только известная единица измерения в хвосте: «Сушилка COMFORT(Серая), шт» →
// «Сушилка COMFORT(Серая)». В отличие от stripUnit, запятую внутри названия не
// трогает. Make-in с 16.12.2026 стал дописывать единицу к каждой позиции — имена
// перестали совпадать с каталогом, остатки обнулились, а строки ушли в «новые товары».
const UNIT_TAIL = /,\s*(шт|штук[аи]?|кг|г|гр|т|м|мм|см|м2|м²|кв\.?\s*м|м3|м³|л|п\.?\s*м|пог\.?\s*м|компл|комплект|к-т|упак|уп|пар[аы]?|рул|рулон|лист|набор)\.?\s*$/i;
const stripUnitTail = name => String(name || '').replace(UNIT_TAIL, '').trim();

// Есть ли единица измерения после последней запятой.
// В выгрузке Matkasym это надёжный признак товара: у строк-групп
// («01 TAZA KIYM,», «1 Готовая продукция/1640,») хвост пустой.
const hasUnit = raw => /,\s*[^\s,]+\s*$/.test(raw);

// Группы-разделы, которые в выгрузках встречаются как обычные строки:
// названия брендов и товарных категорий верхнего уровня.
const GENERIC_GROUPS = new Set([
  'товары', 'товары для дома', 'товары для перепродажи', 'готовая продукция',
  'маткасым хоум', 'маткасым шаар', 'мейкин',
  'вешалки', 'мангалы', 'антенны', 'сушилки', 'корзины', 'щиты', 'кронштейны',
  'обувные полки', 'гладильные доски', 'полки',
]);

/**
 * Похожа ли строка на группу номенклатуры, а не на товар.
 * Нужна там, где в файле нет уровней вложенности (.xls, пересохранённый файл) и для
 * баз, чьи отчёты разбираются без них: по уровням папку узнаёт readNesting, точно.
 * Решение всё равно за человеком: список идёт на подтверждение, это лишь галочка по умолчанию.
 *
 * knownGroups — нормализованные имена сетов/брендов из базы сайта: в выгрузке Q-top
 * разделы называются ровно как сеты («KOSH KELINIZ», «TAZA KIYM»).
 */
function looksLikeGroup(raw, baseKey, knownGroups) {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (/^итого$/i.test(s)) return true;
  if (/^\d+[\s.,]/.test(s)) return true;            // «01 TAZA KIYM», «13 Electro box»
  if (/\/\s*\d{3,4}\s*,?\s*$/.test(s)) return true; // «товары/1610», «1 Готовая продукция/1640»

  const norm = stripUnit(s).toLowerCase().replace(/\s+/g, ' ').trim();
  if (GENERIC_GROUPS.has(norm)) return true;
  if (knownGroups && knownGroups.has(norm)) return true;

  // Matkasym: товар всегда с единицей измерения, группа — без
  if (BASES[baseKey]?.trimUnit && !hasUnit(s)) return true;
  return false;
}

// Число из ячейки выгрузки. 1С печатает остаток строкой и разделяет тысячи
// запятой — «1,474». Number() на такой строке даёт NaN, и остаток молча
// становился нулём: страдали только позиции от тысячи, поэтому не бросалось
// в глаза. Дробную часть 1С пишет через точку («825.00»), так что запятая
// перед тремя цифрами — всегда разделитель разрядов, а не десятичная.
const toNum = v => {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return isNaN(v) ? 0 : v;
  let s = String(v).replace(/[\s\u00a0\u202f]/g, '');
  if (!s) return 0;
  if (s.includes('.') && s.includes(',')) s = s.replace(/,/g, '');
  else if (s.includes(',')) s = /,\d{3}(?!\d)/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  const n = Number(s);
  return isNaN(n) ? 0 : n;
};

// «шт» в хвосте названия — единица измерения, а не часть имени. 1С дописывает её
// по-разному: «…, шт», «… шт», «… шт.». 16.12.2026 из-за неё строки выгрузки не узнали
// свои карточки: старые обнулились, а строки ушли в «новые товары» и завелись дублями.
// «Плечики (4шт)» не трогаем: там перед «шт» цифра, это часть названия.
const stripPcsTail = (s = '') => String(s).replace(/(?:\s*,\s*|\s+)шт\.?\s*$/i, '');

// Имя для сравнения: 1С и сайт по-разному ставят кавычки и пробелы.
const normName = (s = '') =>
  stripPcsTail(String(s).toLowerCase().replace(/[«»"""''`]/g, '').replace(/\s+/g, ' ').trim()).trim();

// Остаток из ячейки выгрузки: на складе не может лежать минус или полтора.
const toInt = v => {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  return isNaN(n) ? 0 : Math.max(0, Math.floor(n));
};

// Остаток пересёк буферный запас сверху вниз → нужен алерт
const crossedBuffer = (oldStock, newStock, bufferStock) =>
  bufferStock > 0 && newStock < bufferStock && oldStock >= bufferStock;

// Артикул для сравнения: регистр и разделители в базах пишут по-разному
// («BBQ-R10», «bbq r10»), значимы только буквы и цифры.
const normSku = s => String(s || '').toLowerCase().replace(/[^a-zа-я0-9]/gi, '');

// Кириллические двойники латинских букв. В номенклатуре 1С латиница и кириллица
// набраны вперемешку внутри одного слова: «Краска 9005 MAT (черная) ACРР/RALL» —
// здесь MAT латинское, а РР в ACРР кириллическое. Глазом не отличить, строки
// разные, и товар не находится. Сводим к латинице обе стороны сравнения.
const CYR_TWINS = { 'а':'a','в':'b','е':'e','к':'k','м':'m','н':'h','о':'o','р':'p','с':'c','т':'t','у':'y','х':'x' };

// Запасное сравнение имён, когда артикула в выгрузке нет: пробелы не значимы,
// иначе «Эко мангал R10» и «Эко мангал R 10» считаются разными товарами
// и остаток уезжает на дубликат.
const normNameLoose = s => stripPcsTail(String(s || '').trim())
  .toLowerCase()
  .replace(/[«»"""''`]/g, '')
  .replace(/\s+/g, '')
  .replace(/[авекмнорстух]/g, c => CYR_TWINS[c])
  .trim();

/**
 * Колонки «Артикул» и «Код» в шапке отчёта, если их туда вывели. Ищем в обеих
 * строках шапки: 1С кладёт реквизиты номенклатуры то в верхнюю, то в нижнюю.
 * Перед словом 1С может дописать, чьё это поле: «Номенклатура.Код».
 *
 * Это разные вещи, и раньше они путались: «Код» брали вместо артикула, только если
 * артикула в файле не было, а рядом с ним — молча игнорировали.
 *   Артикул — общий для баз (MKS-ДУ0014-GRY по номеру чертежа), но заполняют его
 *             руками и не везде (Product.skuByBase).
 *   Код     — есть у каждой позиции и не меняется при переименовании, но у каждой
 *             базы 1С он свой: у одной сушилки COMFORT он 000000408 в Make-in и
 *             другой в Q-top. Поэтому хранится по базам (Product.codeByBase).
 *
 * Хвост после слова отсекаем не через \b: в JS граница слова считается по латинице,
 * и «Артикул» ей не заканчивается. У «Кода» хвост жёсткий: «Код ТН ВЭД» — не он.
 * → -1, если колонки нет.
 */
const RE_SKU_HEAD  = /^(?:[а-яё ]+\.\s*)?артикул(\s|$|[.,:])/i;
const RE_CODE_HEAD = /^(?:[а-яё ]+\.\s*)?код(\s+(товара|номенклатуры|позиции|1[сc]))?\s*[.,:]?$/i;
function findHeadColumn(headerRows, re) {
  for (const row of headerRows) {
    for (let c = 1; c < (row || []).length; c++) if (re.test(String(row[c] || '').trim())) return c;
  }
  return -1;
}
const findSkuColumn  = headerRows => findHeadColumn(headerRows, RE_SKU_HEAD);
const findCodeColumn = headerRows => findHeadColumn(headerRows, RE_CODE_HEAD);

/**
 * Код из ячейки — строкой, ведущие нули значимы: «000123» и «123» — разные позиции.
 * Если Excel держит код числом, нули остались только в отображаемом тексте ячейки
 * (формат 000000000), поэтому берём text. Но «1 474» с разделителем разрядов — это
 * уже оформление, а не код: тогда само число.
 */
function codeText(value, text) {
  if (typeof value === 'number') {
    const t = String(text ?? '').trim();
    return /^\d+$/.test(t) ? t : String(value);
  }
  return String(value ?? '').trim();
}

/**
 * Название — в колонку A, где его ждут все парсеры остатков.
 *
 * Когда в отчёт 1С добавляют «Код», он встаёт первым, а «Товар, Ед.изм» распадается
 * на два столбца: «Код» | «Товар» | «Ед.изм» | склады… (Matkasym, 23.12.2026). Чтобы
 * правила разбора не раздваивались, такой лист приводим к прежнему виду:
 *   Matkasym — «Товар, Ед.изм» | «Код» | … ; единицу приклеиваем обратно: по ней
 *              отличаются товары от групп («02 Вешалки» — без единицы). Столбца
 *              «Ед.изм» нет вовсе — остаётся «Название, », а группы parseStockRows
 *              узнаёт по вложенности строк;
 *   остальные — просто название первым.
 * Номера строк не меняются. Прежний формат возвращается нетронутым.
 * → функция для листа: ею же выравнивают текстовую копию (коды с нулями).
 */
const RE_NAME_HEAD = /^(товар|товар, ед\.изм|наименование)$/i;
const RE_UNIT_HEAD = /^ед\.?\s*изм\.?$/i;
function alignNameColumn(rows) {
  const same = rs => rs;
  const cell = v => String(v ?? '').trim();
  let head = -1, col = -1;
  for (let ri = 0; ri <= 12 && head < 0; ri++) {
    col = (rows[ri] || []).findIndex(v => RE_NAME_HEAD.test(cell(v)));
    if (col >= 0) head = ri;
  }
  if (head < 0) return same;

  const unit = rows[head].findIndex(v => RE_UNIT_HEAD.test(cell(v)));
  // Коммерческий склад без «Ед.изм» — это Make-in, его разбирает свой парсер
  const glue = /^товар$/i.test(cell(rows[head][col]))
    && rows[head].some(v => BASES.matkasym.warehouses.some(re => re.test(cell(v))))
    && (unit >= 0 || !rows[head].some(v => /ком+ерческ/i.test(cell(v))));
  if (col === 0 && !glue) return same;

  return rs => rs.map((r, i) => {
    const row  = r || [];
    let   name = row[col] ?? '';
    if (glue && cell(name) && i >= head) name = `${cell(name)}, ${unit >= 0 ? cell(row[unit]) : (i === head ? 'Ед.изм' : '')}`;
    return [name, ...row.filter((_, c) => c !== col)];
  });
}

/**
 * Папки номенклатуры по вложенности строк. 1С сохраняет в Excel уровни группировки
 * (плюсики слева от строк): под папкой всегда строка глубже, под товаром — нет.
 * Цвет не годится: в выгрузке 23.12.2026 красным помечены 80 товаров и 2 папки.
 *
 * levels — уровень каждой строки листа (stockSync.js). → null, если уровней в файле
 * нет: старый .xls, пересохранённый файл. Иначе { hasChildren(i), parents(i) }.
 */
const MAX_LEVEL = 7;   // глубже Excel не хранит: 8-й уровень записался бы как 7-й
function readNesting(rows, levels, start) {
  const filled = [];
  for (let i = start; i < rows.length; i++) if (String((rows[i] || [])[0] ?? '').trim()) filled.push(i);
  const level = i => (levels || [])[i] || 0;
  if (!filled.some(level)) return null;

  const children = new Set(), parents = new Map(), stack = [];
  filled.forEach((i, k) => {
    while (stack.length && level(stack[stack.length - 1]) >= level(i)) stack.pop();
    parents.set(i, [...stack]);
    if (k + 1 < filled.length && level(filled[k + 1]) > level(i)) { children.add(i); stack.push(i); }
  });
  return {
    hasChildren: i => children.has(i), parents: i => parents.get(i) || [],
    tooDeep: filled.some(i => level(i) >= MAX_LEVEL),
  };
}

/**
 * Колонки складов выгрузки: шапка (headerCell) задаёт группы, следующая строка — их поля.
 * Возвращает { dataStart, stockCols, minCols } — только для складов из base.warehouses.
 */
function detectColumns(rows, base) {
  let headRow = -1;
  for (let ri = 0; ri <= 12; ri++) {
    if (String((rows[ri] || [])[0] || '').trim().toLowerCase() === base.headerCell) { headRow = ri; break; }
  }
  if (headRow < 0) return null;

  const groups = [];
  (rows[headRow] || []).forEach((cell, col) => {
    const name = String(cell || '').trim();
    if (name && col !== 0) groups.push({ col, name });
  });

  const sub = rows[headRow + 1] || [];

  // Колонки «Остаток» и «Минимальный остаток» тех складов, что подошли под набор
  // регулярок. Границей склада служит колонка следующего склада в шапке.
  const pick = (patterns) => {
    const wanted = groups.filter(g => patterns.some(re => re.test(g.name)));
    const stockCols = [], minCols = [];
    for (const g of wanted) {
      const next = groups.find(x => x.col > g.col);
      const end  = next ? next.col : sub.length;
      for (let c = g.col; c < end; c++) {
        const t = String(sub[c] || '').trim().toLowerCase();
        if (t === 'остаток')                  stockCols.push(c);
        else if (t === 'минимальный остаток') minCols.push(c);
      }
    }
    return { stockCols, minCols, warehouses: wanted.map(g => g.name) };
  };

  const main = pick(base.warehouses);
  if (!main.stockCols.length) return null;

  // Склады, которые читаются только внутри своей группы 1С (см. groupWarehouses).
  const groupCols = (base.groupWarehouses || [])
    .map(rule => ({ group: rule.group, ...pick(rule.warehouses) }))
    .filter(r => r.stockCols.length);

  const skuCol  = findSkuColumn([rows[headRow] || [], sub]);
  const codeCol = findCodeColumn([rows[headRow] || [], sub]);

  return {
    headRow, dataStart: headRow + 2, skuCol, codeCol,
    stockCols: main.stockCols, minCols: main.minCols,
    groupCols,
    warehouses: main.warehouses.concat(groupCols.flatMap(g => g.warehouses)),
  };
}

/**
 * Разбирает выгрузку остатков базы matkasym / qtop.
 * getText() — тот же лист, но ячейки текстом, как их видно в Excel (для кодов с нулями).
 * levels — уровни строк листа: по ним папка отличается от товара (readNesting).
 * → { stockMap: Map<normName, {stock, buffer}>, allRows, hasSku, hasCode, warehouses, rowsRead }
 * allRows — все строки файла: в stockMap из одноимённых остаётся одна, а коды у них разные.
 * Отрицательные остатки режем в 0: на складе не может лежать минус.
 */
function parseStockRows(rows, baseKey, normName, getText = () => rows, levels = null) {
  const base = BASES[baseKey];
  if (!base || base.legacyParser) throw new Error(`Базу «${baseKey}» разбирает legacy-парсер`);

  const cols = detectColumns(rows, base);
  if (!cols) {
    throw new Error(
      `Не найдены склады базы «${base.label}» — проверь, что выгружен нужный отчёт ` +
      `(ждём шапку «${base.headerCell}» и склад ${base.warehouses.map(String).join(', ')})`
    );
  }

  const stockMap = new Map();   // по точному имени (как раньше)
  const looseMap = new Map();   // по имени без пробелов — запасной вариант
  const skuMap   = new Map();   // по артикулу из 1С — основной, если колонка есть
  const allRows  = [];
  const hasCode  = cols.codeCol >= 0;
  const text     = hasCode ? getText() : rows;
  let rowsRead = 0;
  let group = '';

  // Папка — это строка без единицы, под которой есть вложенные. Без единицы и без
  // вложенных — товар, которому её не заполнили. Уровней в файле нет — папка просто
  // всё, что без единицы. Нет ни того ни другого — не гадаем: папка, принятая за
  // товар, принесла бы на карточку сумму всего раздела.
  const nesting = base.trimUnit ? readNesting(rows, levels, cols.dataStart) : null;
  const noUnit  = raw => /,\s*$/.test(raw);
  const isTotal = raw => /^итого\s*,?$/i.test(raw);
  if (base.trimUnit) {
    const names = rows.slice(cols.dataStart).map(r => String((r || [])[0] ?? '').trim()).filter(r => r && !isTotal(r));
    if (names.length && names.every(noUnit) && (!nesting || nesting.tooDeep)) {
      throw new Error(
        'Не отличить папки от товаров: в файле нет ни столбца «Ед.изм», ни вложенности строк. ' +
        'Выведите в отчёт «Ед.изм» или сохраните его из 1С сразу в .xlsx. Остатки не изменены.');
    }
  }
  const folderName = i => String(rows[i][0]).trim().replace(/,\s*$/, '').trim();

  for (let i = cols.dataStart; i < rows.length; i++) {
    const row = rows[i] || [];
    const raw = String(row[0] || '').trim();
    if (!raw) continue;

    // Строка группы 1С кончается запятой («2 КРАСКИ И РАСТВОРИТЕЛИ, »), у товара
    // на этом месте единица измерения («, кг»). Запоминаем группу: от неё зависит,
    // с какого склада берётся остаток.
    if (nesting) {
      if (isTotal(raw)) continue;
      if (noUnit(raw) && nesting.hasChildren(i)) continue;
      // На предельной глубине вложенных строк уже не видно — там решает единица
      if (noUnit(raw) && nesting.tooDeep && levels[i] >= MAX_LEVEL) continue;
    } else if (noUnit(raw)) { group = folderName(i); continue; }

    const name = base.trimUnit ? stripUnit(raw) : raw;
    if (!name) continue;

    // С вложенностью видны все папки над строкой, без неё — только последняя встреченная
    const inGroups = nesting ? nesting.parents(i).map(folderName) : [group];
    const rule = cols.groupCols.find(g => inGroups.some(n => g.group.test(n)));
    const stockCols = rule ? rule.stockCols : cols.stockCols;
    const minCols   = rule ? rule.minCols   : cols.minCols;

    const stock  = Math.max(0, Math.floor(stockCols.reduce((n, c) => n + toNum(row[c]), 0)));
    // Буфер 1С ведёт по каждому складу отдельно — берём больший, 0 = не задан
    const buffer = minCols.reduce((n, c) => Math.max(n, Math.floor(toNum(row[c]))), 0);
    const sku    = cols.skuCol >= 0 ? String(row[cols.skuCol] || '').trim() : '';

    // raw нужен как есть: признак «товар/группа» у Matkasym читается по единице
    // измерения, а в name она уже отрезана
    const code  = hasCode ? codeText(row[cols.codeCol], (text[i] || [])[cols.codeCol]) : '';
    const entry = { stock, buffer, name, raw, sku, code, line: i, ...(nesting ? { leaf: true } : {}) };
    allRows.push(entry);
    stockMap.set(normName(name), entry);
    // Первая строка выигрывает: в иерархии выгрузки ниже могут идти подытоги
    if (!looseMap.has(normNameLoose(name))) looseMap.set(normNameLoose(name), entry);
    if (sku && !skuMap.has(normSku(sku)))   skuMap.set(normSku(sku), entry);
    rowsRead++;
  }

  return { stockMap, looseMap, skuMap, allRows, hasSku: cols.skuCol >= 0, hasCode, warehouses: cols.warehouses, rowsRead };
}

/**
 * Разбирает «Оборотную ведомость по ТМЗ» — отчёт по складу трубопроката.
 *
 * Шапка трёхэтажная и колонки в ней не на фиксированных местах:
 *   строка N   — периоды:    «Наименование» | «ЕИ» | «Сальдо на начало периода» | «Сальдо на конец периода»
 *   строка N+1 — стороны:    «Дебет» | «Кредит»
 *   строка N+2 — показатели: «Количество» | «Цена» | «Сумма»
 * Нужен дебет сальдо НА КОНЕЦ периода: это остаток на складе сегодня.
 * Количество — метры, цена — средняя себестоимость метра.
 *
 * → { stockMap, allRows, hasCode, rowsRead } — записи { stock, price, name, code }
 */
function parseTurnoverRows(rows, normName, getText = () => rows) {
  const lower = v => String(v ?? '').trim().toLowerCase();

  let headRow = -1;
  for (let ri = 0; ri < Math.min(rows.length, 20); ri++) {
    if (lower((rows[ri] || [])[0]) === 'наименование') { headRow = ri; break; }
  }
  if (headRow < 0) {
    throw new Error('Не похоже на оборотную ведомость: не найдена строка шапки со словом «Наименование»');
  }

  // Границы группы «Сальдо на конец периода» — до следующей группы шапки
  const head = rows[headRow] || [];
  const groupCols = head.map((c, i) => (i > 0 && lower(c) ? i : -1)).filter(i => i > 0);
  const gStart = groupCols.find(i => /сальдо\s+на\s+конец/.test(lower(head[i])));
  if (gStart === undefined) throw new Error('В ведомости нет колонок «Сальдо на конец периода»');
  const gEnd = groupCols.find(i => i > gStart) ?? head.length;

  // Внутри неё — дебет (остаток), кредит игнорируем
  const sides = rows[headRow + 1] || [];
  let dStart = -1;
  for (let c = gStart; c < gEnd; c++) if (lower(sides[c]) === 'дебет') { dStart = c; break; }
  if (dStart < 0) throw new Error('В «Сальдо на конец периода» не найден «Дебет»');
  let dEnd = gEnd;
  for (let c = dStart + 1; c < gEnd; c++) if (lower(sides[c])) { dEnd = c; break; }

  const metrics = rows[headRow + 2] || [];
  let qtyCol = -1, priceCol = -1;
  for (let c = dStart; c < dEnd; c++) {
    if (qtyCol < 0   && lower(metrics[c]) === 'количество') qtyCol = c;
    if (priceCol < 0 && lower(metrics[c]) === 'цена')       priceCol = c;
  }
  if (qtyCol < 0) throw new Error('В «Сальдо на конец периода» не найдена колонка «Количество»');

  // «Код» в ведомости может стоять в любой из трёх строк шапки
  const codeCol = findCodeColumn([head, sides, metrics]);
  const hasCode = codeCol >= 0;
  const text    = hasCode ? getText() : rows;

  // Такая колонка есть только в листе автообмена (lib/stockFeed.js): строку не в метрах
  // не берём, но и трубу этого размера не обнуляем — сколько её, просто неизвестно
  const skipCol = head.findIndex(c => lower(c) === 'не в метрах');

  const stockMap = new Map();
  const allRows  = [];
  const skipped  = [];
  let rowsRead = 0;
  for (let i = headRow + 3; i < rows.length; i++) {
    const row = rows[i] || [];
    const name = String(row[0] ?? '').trim();
    if (!name || /^итого/i.test(name)) continue;

    // Метры округляем вниз: половину метра на складе не отпускают
    const stock = Math.max(0, Math.floor(toNum(row[qtyCol])));
    const price = priceCol >= 0 ? Math.round(toNum(row[priceCol]) * 100) / 100 : 0;
    const code  = hasCode ? codeText(row[codeCol], (text[i] || [])[codeCol]) : '';
    const entry = { stock, price, buffer: 0, name, raw: name, sku: '', code, line: i };
    if (skipCol >= 0 && String(row[skipCol] ?? '').trim()) { skipped.push(entry); continue; }
    stockMap.set(normName(name), entry);
    allRows.push(entry);
    rowsRead++;
  }
  return { stockMap, allRows, skipped, hasCode, rowsRead, qtyCol, priceCol, headRow };
}

/**
 * Разбирает выгрузку прайса: ищет шапку (колонка с номенклатурой) и колонку нужного
 * типа цены по её названию из 1С. Формат прайсов у баз отличается, поэтому колонки
 * не зашиты, а ищутся — как и у остатков.
 * Есть колонка «Код» — вернёт и цены по коду: priceByCode (повторяющиеся коды выброшены).
 * → { priceMap: Map<normName, number>, priceByCode: Map<код, number>, nameCol, priceCol, headRow }
 */
function parsePriceRows(rows, priceType, normName, getText = () => rows) {
  const type = PRICE_TYPES[priceType];
  if (!type) throw new Error(`Неизвестный тип цены: ${priceType}`);

  let headRow = -1, nameCol = -1, priceCol = -1;
  for (let ri = 0; ri < Math.min(rows.length, 15); ri++) {
    const row = rows[ri] || [];
    let nc = -1, pc = -1;
    row.forEach((cell, c) => {
      const t = String(cell || '').trim();
      if (!t) return;
      if (nc < 0 && /^(номенклатура|товар|наименование)/i.test(t)) nc = c;
      if (pc < 0 && type.c1Pattern.test(t)) pc = c;
    });
    if (nc >= 0 && pc >= 0) { headRow = ri; nameCol = nc; priceCol = pc; break; }
  }
  if (headRow < 0) {
    throw new Error(
      `В файле не найдена колонка «${type.label}». Нужна выгрузка, где есть столбец ` +
      `с номенклатурой и столбец этого типа цены.`
    );
  }

  // Единица стоит отдельным столбцом — в названии её нет, и запятая там своя:
  // stripUnit оставил бы от «Труба Ф25*0,9мм» только «Труба Ф25*0»
  const unitApart = (rows[headRow] || []).some(v => RE_UNIT_HEAD.test(String(v || '').trim()));
  const codeCol = findPriceCodeColumn(rows, headRow);
  const text    = codeCol >= 0 ? getText() : rows;

  const priceMap = new Map();
  const codePrices = [];
  for (let i = headRow + 1; i < rows.length; i++) {
    const row  = rows[i] || [];
    const name = String(row[nameCol] || '').trim();
    if (!name) continue;
    const price = Number(String(row[priceCol] ?? '').toString().replace(/\s/g, '').replace(',', '.'));
    if (!price || isNaN(price) || price <= 0) continue;
    const value = Math.round(price * 100) / 100;
    priceMap.set(normName(unitApart ? name : stripUnit(name)), value);
    if (codeCol >= 0) codePrices.push([codeText(row[codeCol], (text[i] || [])[codeCol]), value]);
  }
  return { priceMap, priceByCode: uniqueCodes(codePrices), nameCol, priceCol, headRow };
}

// Шапка прайса бывает в две строки, и «Код» может стоять строкой выше или ниже.
// Здесь смотрим и колонку A: в прайсах номенклатура не обязана быть первой.
function findPriceCodeColumn(rows, headRow) {
  for (const row of [rows[headRow], rows[headRow - 1], rows[headRow + 1]]) {
    const c = (row || []).findIndex(v => RE_CODE_HEAD.test(String(v || '').trim()));
    if (c >= 0) return c;
  }
  return -1;
}

// [[код, цена]] → Map. Код, у которого в файле несколько строк, не решает ничего —
// такие позиции пойдут по названию, как раньше.
function uniqueCodes(pairs) {
  const out = new Map(), dup = new Set();
  for (const [code, value] of pairs) {
    if (!code) continue;
    if (out.has(code)) dup.add(code);
    out.set(code, value);
  }
  for (const code of dup) out.delete(code);
  return out;
}

module.exports = {
  BASES, BASE_KEYS, isBaseKey, parseStockRows, parsePriceRows, parseTurnoverRows, stripUnit, stripUnitTail, stripPcsTail, looksLikeGroup,
  normSku, normNameLoose, normName, toInt, crossedBuffer, detectColumns, findSkuColumn, findCodeColumn, alignNameColumn, codeText, uniqueCodes,
  COUNTRIES, basesOfCountry, STOCK_SUM_BASES, showcasePriceBase, writesShowcasePrice, writesByFallback,
  PRICE_TYPES, PRICE_TYPE_KEYS, isPriceType, currencyOf, CURRENCY_SIGN, signOf, fmtMoney,
};
