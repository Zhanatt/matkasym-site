/**
 * Что переходит со второй карточки к оставшейся, когда у одного товара их две. Чистый расчёт, без базы.
 *
 * Пустое заполняем, характеристики, документы и теги дополняем. Заполненное у оставшейся не меняем:
 * расхождения показываем человеку до нажатия (left). Цены не переходят никогда: пустая цена бывает
 * нарочно, её ставит 1С. Остатками и связями занимается lib/stockLinks.js.
 *
 * Переход описан операциями (ops), по ним же он отменяется:
 *   { f, was, now }        — поле было пустым;
 *   { f, add: [...] }      — в список добавлены строки;
 *   { f: 'specs', add, fill: [{ key, now }] } — характеристики: новые и те, где не было значения.
 * Отмена убирает только то, что добавили: правки, сделанные после, остаются.
 */
const text  = v => String(v ?? '').trim();
const eq    = (a, b) => text(a).toLowerCase().replace(/\s+/g, ' ') === text(b).toLowerCase().replace(/\s+/g, ' ');
const get   = (o, path) => path.split('.').reduce((x, k) => x?.[k], o);
const list  = v => (Array.isArray(v) ? v.filter(Boolean) : []);
const place = x => `${x?.brand || ''}|${x?.set || ''}`;
const specName = s => text(s?.key).replace(/[\s:]+$/, '');
const specKey = s => text(s?.key).toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яөүң0-9]+/gi, ' ').trim();
// Одно фото, загруженное в разные папки, — всё равно одно
const photoKey = u => { const s = String(u).split('?')[0]; const m = s.match(/\/img\/.+\/([^/]+)\/full\.jpg$/); return m ? m[1] : s; };

// Поле → как назвать его человеку
const TEXTS = [
  ['description', 'описание'], ['dimensions', 'размеры'], ['color', 'цвет'], ['sku', 'артикул'], ['nomenclature1C', 'полное название'],
  ['nameKy', 'название на кыргызском'], ['nameKk', 'название на казахском'], ['maker', 'производитель'],
  ['supplier.company', 'поставщик'], ['supplier.contactName', 'контакт поставщика'], ['supplier.sku', 'артикул поставщика'],
  ['developmentTZ.description', 'техзадание'], ['improvementTZ.problem', 'что улучшить'], ['improvementTZ.solution', 'как улучшить'],
];
const FILES = f => text(f?.url);
const LISTS = [
  ['techSheet.files', 'документы', FILES], ['developmentTZ.files', 'файлы техзадания', FILES], ['improvementTZ.files', 'файлы к улучшению', FILES],
  ['improvementHistory', 'история улучшений', x => String(x?._id || `${x?.date}|${x?.problem}`)], ['tags', 'теги', x => text(x).toLowerCase()], ['codeWords', 'кодовые слова', x => text(x).toLowerCase()], ['alsoIn', 'показ в других разделах', place],
];
const keyOf = Object.fromEntries([...LISTS.map(([f, , k]) => [f, k]), ['images', photoKey], ['driveImages', String]]);
const PDF    = ['pdfGroup', 'pdfVariant', 'pdfSeries', 'pdfNote', 'pdfRange', 'pdfPage', 'pdfOrder'];
const PRICES = [['price', 'розничная'], ['priceWholesale', 'оптовая'], ['priceDealer', 'дилерская']];

const extra  = (mine, his, key) => { const seen = new Set(list(mine).map(key)); return list(his).filter(x => { const k = key(x); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };
const many   = (label, n) => (n > 1 ? `${label} (${n})` : label);
const short  = v => { const s = text(v).replace(/\s+/g, ' '); return s.length > 60 ? `${s.slice(0, 57)}…` : s; };

/**
 * keep остаётся, hide прячется. withPhotos — добавить фото второй, когда фото есть у обеих.
 * → { ops, moves: [что перейдёт], left: [что останется только на скрытой], photos: { images, drive } — новые фото второй, если выбор за человеком, prices }
 */
function plan(keep, hide, { withPhotos = false } = {}) {
  const ops = [], moves = [], left = [];
  const set = (f, now) => ops.push({ f, was: now === true ? false : get(keep, f) ?? '', now });

  // Фото
  const [img, drive] = ['images', 'driveImages'].map(f => extra(keep[f], hide[f], keyOf[f]));
  const has = list(keep.images).length + list(keep.driveImages).length > 0, n = img.length + drive.length;
  const choose = has && n > 0;
  if (n && (!has || withPhotos)) {
    if (img.length) ops.push({ f: 'images', add: img });
    if (drive.length) ops.push({ f: 'driveImages', add: drive });
    moves.push(many('фото', n));
  }

  for (const [f, label] of TEXTS) {
    const [mine, his] = [get(keep, f), get(hide, f)].map(text);
    if (!his || eq(mine, his)) continue;
    if (!mine) { set(f, his); moves.push(label); } else left.push(`${label}: ${short(his)}`);
  }
  if (hide.isSupplied && !keep.isSupplied && ops.some(o => o.f === 'supplier.company')) set('isSupplied', true);
  if (hide.hasVideo && !keep.hasVideo) { set('hasVideo', true); moves.push('отметка о видео'); }

  // Характеристики — построчно
  const mine = new Map(list(keep.specs).map(s => [specKey(s), s])), add = [], fill = [];
  for (const s of list(hide.specs)) {
    const k = specKey(s), m = mine.get(k);
    if (!k || !text(s.value)) continue;
    const row = { key: s.key, value: s.value, ...(list(s.options).length ? { options: [...s.options] } : {}) };
    if (!m) { add.push(row); mine.set(k, row); }
    else if (!text(m.value)) { fill.push({ key: m.key, now: s.value }); mine.set(k, { ...m, value: s.value }); }
    else if (!eq(m.value, s.value)) left.push(`${specName(s)}: ${short(s.value)}`);
  }
  if (add.length || fill.length) {
    ops.push({ f: 'specs', add, fill });
    const names = [...add, ...fill].map(specName);
    moves.push(names.length > 6 ? `характеристики (${names.length})` : `характеристики: ${names.join(', ')}`);
  }

  for (const [f, label, key] of LISTS) {
    const more = extra(get(keep, f), get(hide, f), key).filter(x => f !== 'alsoIn' || (x.set && place(x) !== place(keep)));
    if (more.length) { ops.push({ f, add: more }); moves.push(many(label, more.length)); }
  }

  // Место в каталоге: пустое заполняем только внутри своего направления, у чужого свои разделы
  if (keep.brand === hide.brand) {
    if (!text(keep.set) && text(hide.set)) { set('set', hide.set); if (text(hide.setLevel) && !text(keep.setLevel)) set('setLevel', hide.setLevel); moves.push('раздел каталога'); }
    if (text(keep.category) === 'other' && text(hide.category) && hide.category !== 'other') { set('category', hide.category); moves.push('категория'); }
    const inPdf = p => PDF.some(f => text(p[f]));
    if (text(keep.set) === text(hide.set) && inPdf(hide) && !inPdf(keep)) { PDF.filter(f => text(hide[f])).forEach(f => ops.push({ f, was: keep[f] ?? (f === 'pdfOrder' ? null : ''), now: hide[f] })); moves.push('место в печатном каталоге'); }
  }
  if (text(hide.set) && text(keep.set) && place(keep) !== place(hide) && !list(keep.alsoIn).some(x => place(x) === place(hide))) left.push(`показ в разделе ${hide.brand === 'matkasym-shaar' ? 'SHAAR' : 'HOME'} · ${text(hide.set)}`);
  if (text(hide.unit) && text(keep.unit) && hide.unit !== keep.unit) left.push(`единица: ${hide.unit}`);

  return { ops, moves, left, photos: choose ? { images: img, drive } : { images: [], drive: [] },
    prices: PRICES.filter(([f]) => !(keep[f] > 0) && hide[f] > 0).map(([, label]) => label) };
}

// Вложенное поле пишем целиком: { supplier: {...} } вместо 'supplier.company'
function put(out, card, f, value) {
  const [top, sub] = f.split('.');
  out[top] = sub ? { ...(out[top] || card[top] || {}), [sub]: value } : value;
}
const now = (out, card, f) => { const top = f.split('.')[0]; return get(top in out ? out : card, f); };

/** Операции → поля для записи в оставшуюся карточку */
function apply(card, ops) {
  const out = {};
  for (const o of ops) {
    if (o.f === 'specs') {
      const fill = new Map(o.fill.map(x => [specKey(x), x.now]));
      out.specs = [...(card.specs || []).map(s => (fill.has(specKey(s)) ? { ...s, value: fill.get(specKey(s)) } : s)), ...o.add];
    } else put(out, card, o.f, o.add ? [...(now(out, card, o.f) || []), ...o.add] : o.now);
  }
  return out;
}

/** Обратно. То, что после слияния изменили руками, не трогаем */
function revert(card, ops) {
  const out = {};
  for (const o of ops) {
    if (o.f === 'specs') {
      const added = new Map(o.add.map(s => [specKey(s), s.value])), fill = new Map(o.fill.map(x => [specKey(x), x.now]));
      out.specs = (card.specs || []).filter(s => !(added.has(specKey(s)) && added.get(specKey(s)) === s.value))
        .map(s => (fill.has(specKey(s)) && fill.get(specKey(s)) === s.value ? { ...s, value: '' } : s));
    } else if (o.add) {
      const gone = new Set(o.add.map(keyOf[o.f]));
      put(out, card, o.f, (now(out, card, o.f) || []).filter(x => !gone.has(keyOf[o.f](x))));
    } else if (now(out, card, o.f) === o.now) put(out, card, o.f, o.was);
  }
  return out;
}

module.exports = { plan, apply, revert };
