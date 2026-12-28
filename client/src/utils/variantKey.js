// Варианты одной модели в каталоге HOME: товары, которые отличаются только
// цветом или размером, а цвет/размер вписан прямо в название — «Стул MARIUS 45
// белый» и «…черный», «KORKEN 0,5л / 1л / 2л», «Сушилка 40*40 / 50*40».
// Ключ модели — название без цвета, размеров, объёма, штук и хвостов поставки
// (AP, JP, CN), слова по алфавиту: «RÅSKOG тележка» и «Тележка RÅSKOG» — одно.
// Коды моделей («бутылка 1902» и «бутылка 468») оставляем — это разные товары.

const COLOR_STEMS = [
  'бел', 'черн', 'чёрн', 'сер', 'зелен', 'зелён', 'красн', 'син', 'голуб', 'желт', 'жёлт',
  'бежев', 'розов', 'фиолет', 'коричн', 'оранж', 'бирюз', 'антрацит', 'серебрист',
  'кремов', 'прозрачн', 'натуральн', 'графит', 'золот', 'молочн', 'бордов', 'хаки', 'мятн',
];
const SHADE = '(?:светло|темно|тёмно|бледно)-?';
const STEM = `(?:${COLOR_STEMS.join('|')})[а-яё]*`;
const COLOR_RE = new RegExp(`(?<![а-яёa-z])(?:${SHADE})?${STEM}(?:-(?:${SHADE})?${STEM})*(?![а-яёa-z])`, 'gi');

const NUM = '\\d+(?:[.,]\\d+)?';
const DIM_RE   = new RegExp(`${NUM}\\s*[xх×*]\\s*${NUM}(?:\\s*[xх×*]\\s*${NUM})?\\s*(?:см|мм|m|cm)?`, 'gi');
const VOL_RE   = new RegExp(`${NUM}\\s*(?:мл|ml|л|l)(?![а-яёa-z])(?:\\s*/\\s*${NUM}\\s*(?:мл|ml|л|l)(?![а-яёa-z]))?`, 'gi');
const PCS_RE   = new RegExp(`${NUM}\\s*(?:шт|предм[а-яё]*|п)(?![а-яёa-z])\\.?`, 'gi');
const SUPPLY_RE = /(?<![а-яёa-z])(?:ap|jp|cn|ап|aп)(?![а-яёa-z])/gi;
// Вид проката у металлических листов: х/к и г/к — как цвет, отличие варианта
const STEEL_RE = /(?<![а-яёa-z])[хг]\/к(?![а-яёa-z])/gi;
// Диапазон толщины в услугах KYZMAT: «Гибка 1–2 мм», «Laser Art 0,5-3мм»
const RANGE_RE = new RegExp(`${NUM}\\s*[–-]\\s*${NUM}\\s*мм`, 'gi');

const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');

// То, чем вариант отличается от соседей: цвет и размер из названия
export function variantParts(name) {
  const s = String(name || '');
  const found = [];
  [DIM_RE, RANGE_RE, VOL_RE, PCS_RE, STEEL_RE, COLOR_RE].forEach(re => {
    (s.match(re) || []).forEach(m => found.push(m.trim()));
  });
  return found;
}

export function variantKey(name) {
  let s = norm(name);
  [DIM_RE, RANGE_RE, VOL_RE, PCS_RE, STEEL_RE, COLOR_RE, SUPPLY_RE].forEach(re => { s = s.replace(re, ' '); });
  const words = s.replace(/[(),/«»"'.:;]+/g, ' ').replace(/\s-\s|\s-|-\s/g, ' ')
    .split(/\s+/).filter(Boolean);
  return [...new Set(words)].sort().join(' ');
}

// Товары, которые отличаются только цветом: название без цвета и хвостов поставки, размеры на месте.
// «Стул MARIUS 45 белый» и «…черный» — одно, «Сушилка 40*40» и «50*40» — разное.
export function colorKey(name) {
  let s = norm(name);
  [COLOR_RE, SUPPLY_RE].forEach(re => { s = s.replace(re, ' '); });
  const words = s.replace(/[(),/«»"':;]+/g, ' ').replace(/\s-\s|\s-|-\s/g, ' ').split(/\s+/).filter(Boolean);
  return words.sort().join(' ');
}

// Ключ модели для SHAAR: склеиваем только размеры, цвет остаётся отличием карточки —
// «Электрощит К. IP44 50*40*18 (нержавейка)» и «…90*70*20…» — одна карточка,
// а «Урна BP 40 л (Синяя)» и «(Серая-Красная)» — разные. Нет размера в названии — null.
export function sizeModelKey(name) {
  let s = norm(name);
  if (!s.match(DIM_RE)) return null;
  s = s.replace(DIM_RE, ' ');
  const words = s.replace(/[(),/«»"'.:;]+/g, ' ').replace(/\s-\s|\s-|-\s/g, ' ').split(/\s+/).filter(Boolean);
  return [...new Set(words)].sort().join(' ');
}

// Заголовок общей карточки: название без цвета и размера —
// «Стул MARIUS 45 белый AP JP» → «Стул MARIUS 45»
export function variantTitle(name) {
  let s = String(name || '');
  [DIM_RE, RANGE_RE, VOL_RE, PCS_RE, STEEL_RE, COLOR_RE, SUPPLY_RE].forEach(re => { s = s.replace(re, ' '); });
  return s.replace(/\(\s*[/,]*\s*\)/g, ' ').replace(/,(\s*,)+/g, ',').replace(/\s+([,)])/g, '$1')
    .replace(/\s+/g, ' ').replace(/[\s,/\-–]+$/, '').replace(/^[\s,/\-–]+/, '').trim() || String(name || '');
}

// Чем вариант отличается от соседей по карточке: цвет и размер из названия,
// без того, что у всех общее («50x51x70» у трёх цветов). Нет в названии —
// поле цвета, габариты или артикул.
const COLOR_RU = {
  white: 'белый', black: 'чёрный', grey: 'серый', gray: 'серый', green: 'зелёный', red: 'красный',
  blue: 'синий', beige: 'бежевый', brown: 'коричневый', pink: 'розовый', yellow: 'жёлтый',
  silver: 'серебристый', gold: 'золотой',
};
// Цвет из поля «Цвет» по-русски: «grey» → «серый». Код вида #a1b2c3 словами
// не назовёшь — пусто.
export function colorName(color) {
  const c = String(color || '').trim();
  if (!c || /^#[0-9a-f]{3,8}$/i.test(c)) return '';
  return COLOR_RU[c.toLowerCase()] || c;
}

export function variantLabel(v, siblings) {
  const parts = variantParts(v.name);
  if (parts.length) {
    const own = parts.filter(x => !siblings.every(s => variantParts(s.name).includes(x)));
    if (own.length) return own.join(', ');
  }
  const color = String(v.color || '').trim();
  if (color && !/^#[0-9a-f]{3,8}$/i.test(color)) return COLOR_RU[color.toLowerCase()] || color;
  return v.dimensions || v.sku || v.name;
}

// Обложка карточки с вариантами — вариант с самым свежим фото: номер версии
// /v<секунды>/ в адресе Cloudinary растёт с каждой загрузкой. «Первый с фото»
// плавал — порядок вариантов зависит от остатков и догрузки, и вперёд вставал
// вариант со старым снимком (ENIGMA, INFINITY). Одно правило для экрана сета
// и для PDF, чтобы в каталоге печаталось то же фото, что стоит на сайте.
const photoTime = v => Number(String(v?.images?.[0] || '').match(/\/v(\d+)\//)?.[1] || 0);
export function coverOf(variants) {
  const withPhoto = (variants || []).filter(v => v?.images?.[0]);
  if (!withPhoto.length) return (variants || [])[0];
  return withPhoto.reduce((best, v) => (photoTime(v) > photoTime(best) ? v : best));
}
