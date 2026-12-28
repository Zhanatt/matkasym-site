/**
 * Похожи ли название карточки и название из 1С — и чем отличаются. Чистый расчёт, без базы.
 *
 * Обмен (lib/stockMatch.js) связывает сам только точное совпадение. Здесь — подсказки человеку
 * в разделе «Связи с 1С»: само по этим оценкам ничего не записывается.
 *
 * Название разбираем на слова трёх видов:
 *   size — размер «40х30х15»: х, x, × и * равны, сантиметры равны миллиметрам;
 *   code — число или обозначение: 18, 7-9, G2, IP54, одиночная латинская буква в скобках, а ещё «+» и «без»:
 *          LION 4 и LION 4 + — разные полки, бак с крышкой и бак без крышки — разные баки;
 *   word — слово: без окончания, латиницей, с одной опечаткой.
 * sure — отличаться могут только слова из FILLER. Лишнее «с удлинителем» или другой цвет —
 * это уже вопрос человеку: ошибочная связь уводит остаток на чужую карточку.
 */
const TWINS = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' };
const LATIN = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', ө: 'o', ү: 'u', ң: 'n', ö: 'o', ü: 'u', ä: 'a', å: 'a' };
const ENDING = /(ыми|ими|ого|его|ому|ему|ами|ями|ая|яя|ое|ее|ый|ий|ой|ые|ие|ых|их|ов|ев|ом|ем|а|я|о|е|ы|и|у|ю|ь)$/;
const STOP   = new Set(['с', 'со', 'для', 'и', 'в', 'на', 'из', 'под', 'от', 'или', 'шт', 'мм', 'см', 'м', 'л', 'l', 'кг', 'г', 'х', 'x']);
const COLOR  = /^(bel|chern|ser|temnoser|svetloser|rozov|krasn|zhelt|zelen|zelenn|sin|golub|korichnev|bezh|oranzhev|zolot|serebr|serebrist|prozrachn|tik|fioletov|bordov)$/;

const translit = w => [...w].map(c => LATIN[c] ?? c).join('');
const twins    = w => [...w].map(c => TWINS[c] || c).join('');
// Слово, набранное вперемешку («ACРР»), — латинское с русскими двойниками
const wordKey  = w => {
  if (/[a-z]/.test(w)) return translit(twins(w));
  return translit(w.length >= 4 ? w.replace(ENDING, '') : w);
};
// Необязательные слова: есть они в одном названии и нет в другом — товар тот же
const FILLER = new Set(['эко', 'урна', 'мусорная', 'мусарная', 'уличная', 'металлический', 'graund', 'wood', 'asma', 'щит', 'копия'].map(wordKey));

const RE = /(?<size>[hwdшвдг]?\d+(?:[.,]\d+)?(?:\s*[xх×*]\s*[hwdшвдг]?\d+(?:[.,]\d+)?)+)|(?<range>\d+\s*-\s*\d+)|(?<num>\d+(?:[.,]\d+)?)|(?<one>(?<![a-zа-яёөүңöüäå])[a-zа-я]\s?\d+(?![\dxх×*.,]*\d))|(?<mix>[a-zа-яёөүңöüäå]+\d+[a-zа-яёөүңöüäå\d]*)|(?<word>[a-zа-яёөүңöüäå]+)|(?<plus>\+)/giu;

/** Название → [{ kind, key, dims?, from, to }] с местом в строке: по нему подсвечиваем отличия */
function tokens(name) {
  const text = String(name || ''), low = text.toLowerCase().replace(/ё/g, 'е'), out = [];
  for (const m of low.matchAll(RE)) {
    const g = m.groups, at = { from: m.index, to: m.index + m[0].length };
    if (g.size) {
      const dims = g.size.split(/[xх×*]/).map(d => Number(d.replace(/[^\d.,]/g, '').replace(',', '.')));
      out.push({ kind: 'size', key: dims.join('x'), dims, ...at });
    } else if (g.range) out.push({ kind: 'code', key: g.range.replace(/\s/g, ''), ...at });
    else if (g.num)  out.push({ kind: 'code', key: String(Number(g.num.replace(',', '.'))), ...at });
    else if (g.plus || g.word === 'плюс') out.push({ kind: 'code', key: '+', ...at });
    else if (g.word === 'без') out.push({ kind: 'code', key: 'без', ...at });
    else if (g.one || g.mix) out.push({ kind: 'code', key: twins(m[0].replace(/\s/g, '')), ...at });
    else {
      const w = g.word;
      // Одиночная буква в скобках или отдельно — обозначение: SANIRA(A) и SANIRA(E) — разные доски
      if (w.length === 1) { if (!STOP.has(w) || /[a-z]/.test(w) && w !== 'x' && w !== 'l') out.push({ kind: 'code', key: twins(w), ...at }); continue; }
      if (STOP.has(w)) continue;
      const key = wordKey(w);
      out.push({ kind: 'word', key, color: COLOR.test(key), latin: /[a-zöüäå]/.test(w), ...at });
    }
  }
  return out;
}

// Одна опечатка: буква лишняя, пропущена, другая или две соседние местами
function oneOff(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (a[i] === b[i]) i++;
  let j = 0; while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const [x, y] = [a.slice(i, a.length - j), b.slice(i, b.length - j)];
  return (x.length <= 1 && y.length <= 1) || (x.length === 2 && x === y[1] + y[0]);
}
const dimsAt   = (a, b, k) => a.length === b.length && a.every((d, i) => Math.abs(d * k - b[i]) < 0.001);
const sameDims = (a, b) => [1, 10, 0.1].some(k => dimsAt(a, b, k));
const same = (a, b) => a.kind === b.kind && (a.kind === 'size' ? sameDims(a.dims, b.dims) : a.kind === 'code' ? a.key === b.key : oneOff(a.key, b.key));

/** weight(token) — чем реже слово, тем больше оно значит */
function compare(a, b, weight = () => 1) {
  const freeB = [...b], onlyA = [];
  for (const t of a) {
    const i = freeB.findIndex(x => same(t, x));
    if (i >= 0) freeB.splice(i, 1); else onlyA.push(t);
  }
  // Повтор слова в одном названии — не отличие, повтор числа («3 BURCH 3») — отличие
  const extraA = onlyA.filter(t => t.kind !== 'word' || !b.some(x => same(t, x))), extraB = freeB.filter(t => t.kind !== 'word' || !a.some(x => same(t, x)));
  const sum = l => l.reduce((n, t) => n + weight(t), 0);
  const all = sum(a) + sum(b), diff = sum(extraA) + sum(extraB);
  const real = [...extraA, ...extraB].filter(t => t.kind !== 'word' || !FILLER.has(t.key));
  const common = a.filter(t => !extraA.includes(t));
  const clash = f => extraA.some(f) && extraB.some(f);
  // Слова-общие места («урна», «щит») сами по себе товар не называют
  const names = common.some(t => t.kind !== 'word' || !FILLER.has(t.key));
  return {
    score: all ? (all - diff) / all : 0, sure: !real.length && names, extraA, extraB, common,
    // Белый и чёрный — точно не один товар; разные размеры и обозначения — скорее всего
    otherColor: clash(t => t.color), otherKind: clash(t => t.kind !== 'word'),
    // Размер совпал как записан, а не через пересчёт сантиметров в миллиметры
    exact: common.every(t => t.kind !== 'size' || b.some(x => x.kind === 'size' && dimsAt(t.dims, x.dims, 1))),
  };
}

/** Название кусками для подсветки: [{ t: текст, d: отличается }] */
function pieces(name, extra) {
  const out = []; let at = 0;
  for (const t of [...extra].sort((x, y) => x.from - y.from)) {
    if (t.from > at) out.push({ t: name.slice(at, t.from) });
    out.push({ t: name.slice(t.from, t.to), d: true }); at = t.to;
  }
  if (at < name.length) out.push({ t: name.slice(at) });
  return out;
}

/** Список названий → поиск похожих. items — что угодно, nameOf(item) — название */
function buildIndex(items, nameOf) {
  const rows = items.map(item => ({ item, tokens: tokens(nameOf(item)) }));
  const by = new Map();
  // Опечатка меняет слово, поэтому слово ищем ещё и по началу и по концу
  const keysOf = t => (t.kind === 'size' ? [`s${t.dims.map(d => d / Math.max(...t.dims)).map(d => d.toFixed(3)).join('x')}`]
    : t.kind === 'code' ? [`c${t.key}`] : t.key.length < 5 ? [`w${t.key}`] : [`w${t.key.slice(0, 3)}`, `e${t.key.slice(-3)}`]);
  const df = new Map();
  rows.forEach((r, i) => {
    new Set(r.tokens.flatMap(keysOf)).forEach(k => { if (!by.has(k)) by.set(k, []); by.get(k).push(i); });
    new Set(r.tokens.map(t => t.kind + t.key)).forEach(k => df.set(k, (df.get(k) || 0) + 1));
  });
  const weight = t => {
    const w = Math.log(1 + rows.length / (1 + (df.get(t.kind + t.key) || 0)));
    return t.kind === 'word' && FILLER.has(t.key) ? w * 0.3 : t.kind === 'size' ? w * 1.2 : w;
  };
  const freq = t => (t.kind === 'size' ? 0 : df.get(t.kind + t.key) || 0);
  // Имя модели (KÖRK, GW2) узнаёт товар, даже когда остальные слова другие. IP31 — защита, а не имя
  const model = t => (t.kind === 'word' ? t.latin && t.key.length > 3 : /^(?!ip\d)[a-z]{2,}\d/.test(t.key)) && freq(t) > 0 && freq(t) <= 6;
  // Щит 30х22х12 и щит 40х40х15 — просто разные щиты, спрашивать не о чем. Спросить стоит,
  // только если имя модели одно: скамейка Seyil бывает записана с разными размерами
  const otherSize = r => { const both = f => r.extraA.some(f) && r.extraB.some(f);
    return both(t => t.kind === 'size') && (!r.common.some(model) || both(t => t.latin)); };
  const found = new Map();    // раздел спрашивает те же названия после каждой кнопки
  return {
    /** → [{ item, score, sure, extraA, extraB }] от лучшего; min — порог похожести, byModel — хватит и имени модели */
    find(name, min = 0.6, byModel = true) {
      const memo = `${min}|${byModel}|${name}`;
      if (!found.has(memo)) found.set(memo, this.search(name, min, byModel));
      return found.get(memo);
    },
    search(name, min, byModel) {
      const mine = tokens(name);
      const hits = new Set(mine.flatMap(keysOf).flatMap(k => { const l = by.get(k) || []; return l.length > rows.length / 3 && rows.length > 60 ? [] : l; }));
      return [...hits].map(i => ({ item: rows[i].item, ...compare(mine, rows[i].tokens, weight) }))
        .filter(r => !otherSize(r) && (r.sure || r.score >= min || (byModel && r.score >= min / 2 && r.common.some(model))))
        .sort((a, b) => b.sure - a.sure || b.score - a.score);
    },
  };
}

module.exports = { tokens, compare, pieces, buildIndex, FILLER };
