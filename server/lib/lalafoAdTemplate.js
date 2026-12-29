// Шаблон текста объявления для очереди Лалафо.
// Образец — сильные продавцы торгового оборудования на Лалафо:
//  1) первая строка — понятное название с ключевыми словами (Лалафо берёт её
//     в заголовок и показывает первые ~70 знаков);
//  2) дальше блоки «Характеристики», «Размеры», «О товаре», «Где подойдёт»;
//  3) в конце — коротко о производителе.
// Ни телефонов, ни ссылок: Лалафо такие объявления отклоняет.
// Тексты чужих объявлений сюда не копируем — только структуру.

const TITLE_MAX = 70;
const DESCRIPTION_MAX = 6000;

const clean = t => String(t || '')
  .replace(/https?:\/\/\S+|www\.\S+/gi, '')
  .replace(/\+?\d[\d\s()-]{8,}\d/g, '')
  .replace(/[ \t]+/g, ' ')
  .trim();

// Заголовок: название, без обрыва посередине слова и без висящих «-», «,».
function titleLine(name, extra = []) {
  let t = clean(name);
  for (const w of extra) {
    const add = clean(w);
    if (add && !t.toLowerCase().includes(add.toLowerCase()) && (t + ', ' + add).length <= TITLE_MAX) t += ', ' + add;
  }
  if (t.length > TITLE_MAX) t = t.slice(0, TITLE_MAX).replace(/\s+\S*$/, '');
  return t.replace(/[\s,;:–—-]+$/, '');
}

const bullets = rows => rows.filter(Boolean).map(r => `- ${r}`).join('\n');

// product — карточка сайта; opts.use — «Где подойдёт» (строки),
// opts.footer — абзац о компании из настроек очереди.
function lalafoAdText(product, { isPublicSpec = () => true, use = [], footer = '' } = {}) {
  const name = product.fullName || product.name || '';
  const specs = (product.specs || []).filter(isPublicSpec)
    .map(s => `${clean(s.key)}: ${clean(s.value)}`).filter(r => !/:\s*$/.test(r));
  const dims = clean(product.dimensions);
  const about = clean(product.description);
  const useRows = (use.length ? use : product.tags || []).map(clean).filter(Boolean);

  const blocks = [
    titleLine(name, [dims]),
    specs.length && `Характеристики:\n${bullets(specs)}`,
    dims && !specs.some(s => s.includes(dims)) && `Размеры: ${dims}`,
    about && about !== clean(name) && about,
    useRows.length && `Где подойдёт:\n${bullets(useRows)}`,
    clean(footer),
  ].filter(Boolean);

  return blocks.join('\n\n').slice(0, DESCRIPTION_MAX);
}

module.exports = { lalafoAdText, titleLine, TITLE_MAX };
