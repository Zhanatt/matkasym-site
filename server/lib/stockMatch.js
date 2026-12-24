/**
 * Какая строка выгрузки 1С какой карточке принадлежит.
 *
 * Вынесено из stockSync.js, чтобы правило связи было в одном месте и проверялось
 * без базы: на входе разобранный файл и карточки, на выходе — пары.
 *
 * Порядок:
 *   1. связь, указанная человеком в предпросмотре (links);
 *   2. код 1С этой базы (Product.codeByBase) — если в файле есть колонка «Код»;
 *   3. прежний порядок: геометрия трубы → артикул → название карточки →
 *      имя из прошлой выгрузки → название без пробелов.
 *
 * Нет колонки «Код» и нет links — работает ровно прежний порядок.
 *
 * Код запоминаем сами только там, где ошибиться нельзя: совпадение точное, строка
 * одна, претендует на неё одна карточка, код в файле не повторяется. Всё остальное
 * уходит в issues: остаток карточка получает как раньше, а код ждёт решения человека.
 * Ошибочно записанный код хуже отсутствующего — он молча увёл бы остаток навсегда.
 */
const { normName, normNameLoose, normSku } = require('./stockBases');
const { keyOfName } = require('./tubes');

const cardName = p => p.fullName || p.name || '';
const codeOf   = (p, baseKey) => String(p.codeByBase?.[baseKey] || '').trim();

// Коды, различные только ведущими нулями: «0000006166» и «6166». 1С кладёт такой код
// в Excel числом, а нули держит формат ячейки; пересохранили файл — формат пропал.
// Но «000000118» и «0000000118» бывают и у двух разных позиций, поэтому одного этого
// мало: берём без вопросов, только когда совпало и название.
const bare      = c => c.replace(/^0+(?=\d)/, '');
const zerosOnly = (a, b) => a !== b && /^\d+$/.test(a) && /^\d+$/.test(b) && bare(a) === bare(b);

const push = (map, key, val) => { if (map.has(key)) map.get(key).push(val); else map.set(key, [val]); };
const rowInfo = r => ({ line: r.line, name: r.name || r.raw || '', code: r.code || '', stock: r.stock });

/**
 * Коды файла и их хозяева на сайте.
 * → { unique: Map<код, строка>, dup: Map<код, строки[]>, owners: Map<код, карточки[]> }
 */
function indexCodes(allRows, products, baseKey) {
  const all = new Map();
  for (const r of allRows) if (r.code) push(all, r.code, r);
  const unique = new Map(), dup = new Map();
  for (const [code, list] of all) (list.length === 1 ? unique.set(code, list[0]) : dup.set(code, list));
  const owners = new Map();
  for (const p of products) { const c = codeOf(p, baseKey); if (c) push(owners, c, p); }
  return { unique, dup, owners };
}

/** Связи из предпросмотра: [{ id, line, name }] → Map<id карточки, строка>. Ошибка — не применяем ничего. */
function resolveLinks(links, allRows, products, codes, hasCode) {
  const byId = new Map();
  if (!links?.length) return byId;
  const rowByLine = new Map(allRows.map(r => [r.line, r]));
  const cards     = new Map(products.map(p => [String(p._id), p]));
  const taken     = new Set();
  for (const l of links) {
    const p   = cards.get(String(l?.id || ''));
    const row = rowByLine.get(Number(l?.line));
    if (!p) throw new Error('Связь из предпросмотра: карточка не найдена. Загрузите файл заново.');
    // Имя сверяем, чтобы номер строки от другого файла не увёл остаток
    if (!row || normName(row.name) !== normName(l.name)) {
      throw new Error(`Связь из предпросмотра: в файле нет строки «${String(l?.name || '')}». Загрузите файл заново.`);
    }
    if (byId.has(String(p._id))) throw new Error(`Карточке «${cardName(p)}» выбрали две строки 1С — оставьте одну.`);
    if (taken.has(row)) throw new Error(`Строку 1С «${row.name}» выбрали двум карточкам — оставьте одну.`);
    if (hasCode && row.code) {
      const other = (codes.owners.get(row.code) || []).find(o => String(o._id) !== String(p._id));
      if (other && !codes.dup.has(row.code)) {
        throw new Error(`Код ${row.code} уже записан у карточки «${cardName(other)}». Сначала уберите его там.`);
      }
    }
    byId.set(String(p._id), row);
    taken.add(row);
  }
  return byId;
}

/**
 * @param {object} file     — { stockMap, looseMap, skuMap, tubeMap, allRows, hasSku, hasCode }
 * @param {Array}  products — карточки без комплектов
 * @param {Array}  links    — решения человека из предпросмотра
 * @returns {{ byId: Map, usedRows: Set, counts: object, issues: Array, codes: object }}
 *   byId: id → { row, how, learn, hold }
 *     learn — код, который надо записать карточке ('' — не писать);
 *     hold  — строки нет, но и обнулять нельзя: код карточки в файле повторяется
 *             или отличается от кода строки только нулями.
 */
function matchProducts({ baseKey, products, file, links = [] }) {
  const { stockMap, looseMap, skuMap, tubeMap, hasSku, hasCode } = file;
  const allRows = file.allRows || [];
  const codes   = indexCodes(hasCode ? allRows : [], products, baseKey);
  const linked  = resolveLinks(links, allRows, products, codes, hasCode);
  const linkedRows = new Set(linked.values());

  const counts = { link: 0, code: 0, sku: 0, name: 0, looseName: 0, tube: 0, prevName: 0 };

  // Чужую строку не берём: её уже отдал человек или её код записан у другой карточки
  const ownerOther = (row, p) => (row.code && !codes.dup.has(row.code)
    ? (codes.owners.get(row.code) || []).find(o => o !== p) : undefined);
  const free = (row, p) => !!row && !linkedRows.has(row) && !ownerOther(row, p);

  // Раньше код из файла без колонки «Артикул» записывался в skuByBase, а сверялся
  // и с артикулом карточки. Узнаём такие коды, чтобы готовые связи не пропали.
  const legacyCode = p => {
    const own    = String(p.skuByBase?.[baseKey] || '').trim();
    const common = hasSku ? '' : String(p.sku || '').trim();
    return (own && codes.unique.get(own)) || (common && codes.unique.get(common)) || undefined;
  };

  const findRow = p => {
    const link = linked.get(String(p._id));
    if (link) return { row: link, how: 'link', exact: true };

    const code = codeOf(p, baseKey);
    if (hasCode && code) {
      const r = codes.unique.get(code);
      if (r && !linkedRows.has(r)) return { row: r, how: 'code', exact: true };
    }

    let blocked;    // строка подошла, но она чужая — об этом скажем отдельно
    const ok = row => { if (!row) return false; if (free(row, p)) return true; blocked = blocked || row; return false; };
    const nm = cardName(p);

    if (tubeMap?.size) {
      const key = keyOfName(nm);
      const r = key && tubeMap.get(key);
      if (ok(r)) return { row: r, how: 'tube', exact: true, key: 'tube' };
    }
    if (hasSku) {
      const own = normSku(p.skuByBase?.[baseKey]);
      if (own && ok(skuMap.get(own))) return { row: skuMap.get(own), how: 'sku', exact: true, key: 'sku' };
      const common = normSku(p.sku);
      if (common && ok(skuMap.get(common))) return { row: skuMap.get(common), how: 'sku', exact: true, key: 'sku' };
    }
    if (hasCode && !code && ok(legacyCode(p))) return { row: legacyCode(p), how: 'code', exact: true, legacy: true };

    const exact = stockMap.get(normName(nm));
    if (ok(exact)) return { row: exact, how: 'name', exact: true, key: 'name' };

    // Имя из прошлой выгрузки. Спасает обратный случай: карточку переименовали
    // у нас, а в 1С осталось прежнее название — по fullName она уже не находится.
    const prev = p.nameByBase?.[baseKey] || '';
    if (prev) {
      const r = stockMap.get(normName(prev));
      if (ok(r)) return { row: r, how: 'prevName', exact: true, key: 'name' };
      const l = looseMap.get(normNameLoose(prev));
      if (ok(l)) return { row: l, how: 'prevName', exact: false };
    }
    const loose = looseMap.get(normNameLoose(nm));
    if (ok(loose)) return { row: loose, how: 'looseName', exact: false };
    return { row: undefined, how: '', blocked };
  };

  const found = products.map(p => ({ p, ...findRow(p) }));
  const usedRows = new Set();
  const claims = new Map();
  for (const f of found) {
    if (!f.row) continue;
    counts[f.how]++;
    usedRows.add(f.row);
    push(claims, f.row, f.p);
  }

  // Строки файла, неотличимые друг от друга по тому признаку, по которому нашли карточку
  const same = { name: new Map(), sku: new Map(), tube: new Map() };
  if (hasCode) for (const r of allRows) {
    push(same.name, normName(r.name), r);
    if (r.sku) push(same.sku, normSku(r.sku), r);
    if (tubeMap?.size) { const k = keyOfName(r.name); if (k) push(same.tube, k, r); }
  }
  const keyVal = { name: r => normName(r.name), sku: r => normSku(r.sku), tube: r => keyOfName(r.name) };
  const twins  = f => (f.key
    ? (same[f.key].get(keyVal[f.key](f.row)) || [f.row]).filter(r => r === f.row || free(r, f.p))
    : [f.row]);

  // Строки без хозяина, чей код совпал с кодом карточки с точностью до нулей
  const byBare = new Map();
  if (hasCode) for (const [code, r] of codes.unique) if (/^\d+$/.test(code) && !usedRows.has(r)) push(byBare, bare(code), r);
  const pendingRows = new Set();   // ждут решения — «новым товаром» их не показываем

  const byId = new Map();
  const issues = [];
  for (const f of found) {
    const { p, row } = f;
    const res = { row, how: f.how, learn: '', hold: false };
    byId.set(String(p._id), res);
    if (!hasCode) continue;

    const code  = codeOf(p, baseKey);
    const issue = (kind, rows, extra = {}) => issues.push({
      kind, id: String(p._id), card: cardName(p), sku: p.sku || '', code, rows: rows.map(rowInfo), ...extra });

    if (!row) {
      const alikeRows = (/^\d+$/.test(code) && byBare.get(bare(code))) || [];
      if (code && codes.dup.has(code)) { res.hold = true; issue('dupCode', codes.dup.get(code)); }
      else if (alikeRows.length) {
        res.hold = true;
        alikeRows.forEach(r => pendingRows.add(r));
        issue('zeros', alikeRows);
      }
      else if (f.blocked && ((p.stockByBase?.[baseKey] || 0) > 0 || p.inBase?.[baseKey])) {
        const owner = ownerOther(f.blocked, p) || (claims.get(f.blocked) || [])[0];
        issue('taken', [], { other: owner ? cardName(owner) : '', otherId: owner ? String(owner._id) : '' });
      }
      continue;
    }
    if (f.how === 'code' && !f.legacy) {
      if (claims.get(row).length > 1) issue('twoCards', [], { other: claims.get(row).filter(x => x !== p).map(cardName).join('; ') });
      continue;
    }
    if (!row.code) continue;                                     // код в 1С не заполнен
    if (codes.dup.has(row.code)) { issue('dupCode', codes.dup.get(row.code)); continue; }
    if (f.how === 'link')        { if (!(zerosOnly(code, row.code) && code.length > row.code.length)) res.learn = row.code; continue; }
    // Нули пропали или вернулись, название то же: держим более полный код, не спрашиваем
    const zeros = !!code && zerosOnly(code, row.code) && f.exact && claims.get(row).length === 1 && twins(f).length === 1;
    if (zeros) { if (row.code.length > code.length) res.learn = row.code; continue; }
    if (code && code !== row.code) { issue('codeChanged', [row]); continue; }
    if (claims.get(row).length > 1) {
      issue('twoCards', [row], { other: claims.get(row).filter(x => x !== p).map(cardName).join('; ') });
      continue;
    }
    const alike = twins(f);
    if (alike.length > 1) { issue('dupName', alike); continue; }
    if (!f.exact)         { issue('loose', [row]);   continue; }
    if (!code) res.learn = row.code;
  }

  return { byId, usedRows, pendingRows, counts, issues, codes };
}

module.exports = { matchProducts, codeOf, cardName };
