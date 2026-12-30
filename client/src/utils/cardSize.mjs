// Плашка в правом нижнем углу фото карточки: размер товара, у урн и баков — объём.
//
// Один источник для всех страниц с карточками (каталог сета, «Весь каталог»,
// «Нет в наличии») и для теста server/tests/cardSize.test.js. Без React, чтобы
// тест мог импортировать файл в Node.
//
// Почему плашка годами пропадала (30.12.2026, вешалка ARCHA и десяток похожих):
//   1. Список сета приходит кратким (brief) — в нём только две первые
//      характеристики. «Габариты» восьмой строкой до карточки не доходили.
//      Теперь сервер добавляет к краткому товару sizeSpecs — характеристики
//      с размером и объёмом (SIZE_SPEC_KEY ниже и в server/lib/productBrief.js).
//   2. Склеенная карточка сравнивала размеры вариантов, и вариант БЕЗ размера
//      считался «другим размером» — плашка пряталась у всей карточки. Теперь
//      пустые не считаются, а при разных размерах плашка показывает размер
//      варианта с фото на карточке, остальные видны строками снизу.
//   3. Размер искали только у HOME. Теперь у всех брендов, кроме труб и услуг:
//      у труб сечение в названии карточки, у услуг размера нет.

// Ключи характеристик, из которых берётся размер или объём. Сервер отдаёт такие
// характеристики в sizeSpecs. Меняете здесь — поменяйте в productBrief.js (тест сверяет).
export const SIZE_SPEC_KEY = /габарит|размер|высот|глубин|объ[её]м|вместимост|отделени|секци/i;

const SHELVING  = /стеллаж|adik/i;
const CABINET   = /шкаф|тумб|kiyimbox|постамат/i;
const NOT_WHOLE = /рама|ножк|каркас|кронштейн|электрощит/i;   // детали, а не изделие
const SIZE_IN_NAME = /(\d+(?:[.,]\d+)?)\s*[xх×*]\s*(\d+(?:[.,]\d+)?)(?:\s*[xх×*]\s*(\d+(?:[.,]\d+)?))?/i;
const AXIS = { h: 'h', w: 'w', d: 'd', в: 'h', ш: 'w', г: 'd' };
const NO_SIZE_CATEGORY = /^трубы|услуг/i;

// Все характеристики товара: свои (в кратком списке — первые две) и sizeSpecs с сервера.
export function specsOf(p) {
  const own = p?.specs || [];
  const extra = (p?.sizeSpecs || []).filter(s => !own.some(o => o?.key === s?.key));
  return [...own, ...extra];
}

// «H1850*W900*D400» → [900, 400, 1850]: ширина × глубина × высота, как у стеллажей.
// Буква оси должна стоять перед числом вплотную: «ШПК-310» — не ширина.
export function sizeParts(str) {
  const ax = {};
  for (const m of String(str).matchAll(/(?:^|[^a-zа-яё])([hwdвшг])\s*(\d{2,5})/gi)) ax[AXIS[m[1].toLowerCase()]] = +m[2];
  if (ax.h && ax.w) return [ax.w, ax.d, ax.h].filter(Boolean);
  const m = String(str).match(SIZE_IN_NAME);
  const parts = m ? [m[1], m[2], m[3]].filter(Boolean).map(v => +String(v).replace(',', '.')) : null;
  // «H1031×460×620» — буквой подписана одна высота, и она первая: переносим её в конец
  if (parts?.length === 3 && ax.h && parts[0] === ax.h) return [parts[1], parts[2], parts[0]];
  return parts;
}

// Стеллажи и шкафы: габариты карточки, а если их не завели — из названия.
// Шкафы заведены в миллиметрах, стеллажи — в сантиметрах; на плашке всё в см.
export function shelvingSize(product) {
  const name = product?.fullName || product?.name || '';
  const cat  = product?.category || '';
  const fits = (SHELVING.test(name) || /^adik/i.test(cat) || CABINET.test(name) || /шкаф|тумб/i.test(cat))
            && !NOT_WHOLE.test(name) && !/электрощит/i.test(cat);
  if (!fits) return '';
  const parts = sizeParts(product.dimensions || '') || sizeParts(name);
  if (!parts) return '';
  // Больше пяти метров — это склеенные цифры («1859х900500»), такое не показываем.
  const max = Math.max(...parts);
  if (max > 5000) return '';
  const cm = max >= 300 ? parts.map(v => Math.round(v / 10)) : parts;
  return cm.join('×');
}

const fmtNum = v => String(Math.round(v * 10) / 10).replace('.', ',');
function toCm(parts, text) {
  const max = Math.max(...parts);
  if (max > 5000) return '';
  const mm = /мм|mm/i.test(text) || max >= 300;
  return (mm ? parts.map(v => Math.round(v / 10)) : parts).map(fmtNum).join('×');
}

// Размер любого товара: габариты карточки, иначе характеристика «Габариты/Размер»,
// иначе размер из названия («Коврик 60*90»). Миллиметры («мм» или числа от 300) —
// в сантиметры. Короткий свободный текст («выс. 12 см, Ø 6,5 см») — как есть.
// { text, cm } или ''.
export function homeSize(product) {
  if (!product || NO_SIZE_CATEGORY.test(product.category || '')) return '';
  const specs = specsOf(product);
  const dims = String(product.dimensions || '').trim();
  const specVal = specs.find(s => /габарит|размер/i.test(s?.key || '') && !/упаков/i.test(s?.key || '') && String(s?.value ?? '').trim())?.value || '';
  for (const src of [dims, specVal]) {
    const parts = sizeParts(src);
    if (parts && parts.length >= 2) {
      const text = toCm(parts, src);
      if (text) return { text, cm: true };
    }
  }
  if (dims && dims.length <= 24) return { text: dims, cm: false };
  // Стремянки: габаритов нет, но в характеристиках есть «Высота» и «Глубина (разнос опор)»
  if (/стремянк/i.test(`${product.name || ''} ${product.category || ''}`)) {
    const num = re => {
      const v = specs.find(s => re.test(s?.key || ''))?.value;
      const m = String(v ?? '').match(/\d+(?:[.,]\d+)?/);
      return m ? +m[0].replace(',', '.') : null;
    };
    const h = num(/высот/i), d = num(/глубин/i);
    if (h && d) return { text: [d, h].map(fmtNum).join('×'), cm: true };
  }
  const nameParts = sizeParts(product.name || '');
  if (nameParts && nameParts.length >= 2) {
    const text = toCm(nameParts, product.name);
    if (text) return { text, cm: true };
  }
  const specText = String(specVal).trim();
  if (specText && specText.length <= 24) return { text: specText, cm: false };
  return '';
}

// ── Объём урн и баков (так же считает server/lib/urnVolume.js для PDF) ──────────
const URN_CATEGORY = /(?<![а-яё])(урн|бак|ведр)|waste-bin/i;
const URN_NAME     = /(?<![а-яё])(урн|бак(?![а-яё])|ведро)|tazalyk/i;
const NOT_URN      = /^\s*(крышк|накладк|пепельниц)/i;
const num = s => {
  const m = String(s ?? '').replace(',', '.').match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
};
const specOf = (specs, re) => (specs || []).find(s => re.test(s?.key || '') && String(s?.value ?? '').trim());
const fmtL = l => `${Math.round(l * 10) / 10} л`.replace('.', ',');

export function isUrn(p) {
  const name = p?.fullName || p?.name || '';
  return !NOT_URN.test(name) && (URN_CATEGORY.test(p?.category || '') || URN_NAME.test(name));
}

export function volumeOf(p) {
  const specs = specsOf(p);
  const perSection = num(specOf(specs, /вместимость (отделения|секции)|объ[её]м (отделения|секции)/i)?.value);
  const sections   = num(specOf(specs, /кол-во (отделений|секций)|количество (отделений|секций)/i)?.value);
  if (perSection && sections) return fmtL(perSection * sections);
  const total = num(specOf(specs, /^объ[её]м$/i)?.value);
  if (total) return fmtL(total);
  const m = (p?.fullName || p?.name || '').match(/(\d+(?:[.,]\d+)?)\s*(?:литр|лт|л|l)(?![а-яёa-z])/i);
  if (m) return fmtL(num(m[1]));
  if (perSection) return `${fmtL(perSection)} × секц.`;
  return '';
}

// ── Плашка ──────────────────────────────────────────────────────────────────
// { kind: 'volume' | 'size', text, unit } или null.
export function badgeOf(p) {
  if (!p) return null;
  if (isUrn(p)) {
    const v = p.volume || volumeOf(p);
    if (v) return { kind: 'volume', text: v, unit: '' };
  }
  const shelf = shelvingSize(p);
  if (shelf) return { kind: 'size', text: shelf, unit: 'см' };
  const home = homeSize(p);
  if (home && home.text) return { kind: 'size', text: home.text, unit: home.cm ? 'см' : '' };
  return null;
}

export const badgeText = b => (b ? (b.unit ? `${b.text} ${b.unit}` : b.text) : '');

// Размеры вариантов склеенной карточки: только у тех, у кого размер есть.
function distinctBadges(variants) {
  const seen = new Map();
  (variants || []).forEach(v => {
    const b = badgeOf(v);
    if (b) seen.set(badgeText(b), b);
  });
  return [...seen.values()];
}

// Плашка карточки. Размер одинаковый у всех, у кого он есть, — его и показываем.
// Разный — размер варианта с фото на карточке (cover), если у него нет — первого
// с размером; размеры остальных видны в строках вариантов (variantRowSize).
export function cardBadge(primary, variants = null, cover = null) {
  const list = variants && variants.length ? variants : [primary];
  const all = distinctBadges(list);
  if (!all.length) return null;
  if (all.length === 1) return all[0];
  return badgeOf(cover) || badgeOf(primary) || all[0];
}

// Размер варианта для строки под карточкой, если у вариантов размеры разные.
// Размер уже есть в подписи строки («60*90») — не дублируем.
const HAS_SIZE = /\d\s*[xх×*]\s*\d/i;
export function variantRowSize(product, variants, label) {
  if (!variants || variants.length < 2 || distinctBadges(variants).length < 2) return '';
  const b = badgeOf(product);
  if (!b) return '';
  if (b.kind === 'size' && HAS_SIZE.test(String(label || ''))) return '';
  return badgeText(b);
}
