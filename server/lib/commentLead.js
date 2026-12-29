/**
 * Лиды из комментариев Instagram: чистые правила, без базы и без Битрикса.
 *
 * В роликах просим оставить кодовое слово (название сета, товара или «+»). Комментарий приходит в открытую
 * линию Битрикса чатом «Гость». Бот (lib/commentBot.js) смотрит текст: есть кодовое слово — это покупатель,
 * пишем ему в Direct и ставим сделку на «Новое обращение» с пометкой «из комментария» и товаром.
 * Нет кодового слова — это мусор, в рабочую воронку он не попадает.
 *
 * Кодовые слова лежат в карточке товара или сета (Product.codeWords).
 */

// Кыргызские буквы сводим к русским: клиенты пишут и так и так («Үй», «Уй»)
const KY = { 'ң': 'н', 'ө': 'о', 'ү': 'у', 'ё': 'е', 'һ': 'х' };
// Латиница, похожая на кириллицу: «Lion» не трогаем, а «Аlиса» с латинской «a» внутри кириллицы чиним
const LOOK = { a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', x: 'х', y: 'у', k: 'к', m: 'м', t: 'т' };

/** Текст для сравнения: строчные, без знаков и эмодзи, одинарные пробелы. */
function norm(s) {
  let t = String(s ?? '').toLowerCase().replace(/[ңөүёһ]/g, ch => KY[ch]);
  // Слово из кириллицы с вкраплением латиницы → вся кириллица
  t = t.replace(/[a-zа-я]+/g, w => (/[а-я]/.test(w) && /[a-z]/.test(w) ? w.replace(/[a-z]/g, ch => LOOK[ch] || ch) : w));
  return t.replace(/[^a-zа-я0-9+]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Кодовое слово, как его сохраняем в карточке: как ввели, без лишних пробелов. */
const cleanWord = w => String(w ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

/** Слова карточки → список для поиска. Короче двух букв и «+» сами по себе не годятся: «+» общий для всех. */
function wordsOf(product) {
  return [...new Set((product?.codeWords || []).map(norm).filter(w => w.length >= 2 && w !== '+'))];
}

/**
 * Индекс кодовых слов: [{ word, product }], длинные первыми — «lion 4» важнее «lion».
 * @param products [{ _id, codeWords, ... }]
 */
function buildIndex(products) {
  const out = [];
  for (const p of products || []) for (const word of wordsOf(p)) out.push({ word, product: p });
  return out.sort((a, b) => b.word.length - a.word.length);
}

/** Одно и то же слово в двух карточках — путаница. → [{ word, products: [id, id] }] */
function conflicts(products) {
  const by = new Map();
  for (const p of products || []) for (const w of wordsOf(p)) by.set(w, [...(by.get(w) || []), String(p._id)]);
  return [...by].filter(([, ids]) => new Set(ids).size > 1).map(([word, ids]) => ({ word, products: [...new Set(ids)] }));
}

/** Кодовое слово в тексте целиком (не кусок другого слова). */
function findWord(text, index) {
  const t = ` ${norm(text)} `;
  for (const x of index || []) if (t.includes(` ${x.word} `)) return x;
  return null;
}

/** «+», «++», «+++ 🔥» — кодовое слово без товара. */
const isPlus = text => /^\+{1,5}$/.test(norm(text).replace(/\s+/g, ''));

// Чужие и служебные комментарии: вакансии, реклама, наши же номера
const NOISE = [/жумуш/, /ваканси/, / права /, / водительск/, /реклам/, /0501111726/, /0505985969/, /996501111726/, /996505985969/];
const isNoise = text => { const t = ` ${norm(text).replace(/(\d)\s+(?=\d)/g, '$1')} `; return NOISE.some(r => r.test(t)); };

/**
 * Что это за комментарий.
 * @returns {{ kind: 'code'|'plus'|'noise'|'none', product?, word? }}
 *   code — кодовое слово товара; plus — «+», товар неизвестен; noise — точно не покупатель; none — без кодового слова
 */
function classify(text, index) {
  if (!norm(text)) return { kind: 'none' };
  if (isNoise(text)) return { kind: 'noise' };
  const hit = findWord(text, index);
  if (hit) return { kind: 'code', product: hit.product, word: hit.word };
  if (isPlus(text)) return { kind: 'plus' };
  return { kind: 'none' };
}

/**
 * Чат открытой линии: entityId вида «fbinstagramdirect|35|1693990171795324|123»
 * → { connector, config, igsid, user }. Чужой формат → null.
 */
function parseEntity(entityId) {
  const [connector, config, igsid, user] = String(entityId ?? '').split('|');
  if (!connector || !/^\d+$/.test(config || '')) return null;
  return { connector, config, igsid: igsid || '', user: user || '' };
}

/** Сделка, к которой привязан чат: в entityData1 «Y|DEAL|123|…». Нет сделки → ''. */
function dealOfChat(entityData1) {
  const parts = String(entityData1 ?? '').split('|');
  const i = parts.findIndex(x => x.toUpperCase() === 'DEAL');
  return i >= 0 && /^\d+$/.test(parts[i + 1] || '') && parts[i + 1] !== '0' ? parts[i + 1] : '';
}

/**
 * Комментарий или Direct. У комментария первое сообщение несёт ID комментария Instagram (число 15–19 цифр),
 * у Direct — длинный base64. Имя «Гость» не надёжно: бывает и у Direct.
 * @returns 'comment' | 'direct' | ''  (пусто — не поняли)
 */
function kindOfMid(mid) {
  const s = String(mid ?? '').trim();
  if (!s) return '';
  return /^\d{12,20}$/.test(s) ? 'comment' : 'direct';
}

/** Подставляет {товар} и {цена} в текст ответа. */
function fillReply(template, { name = '', price = '' } = {}) {
  return String(template || '').replace(/\{товар\}/g, name).replace(/\{цена\}/g, price).replace(/[ \t]+\n/g, '\n').trim();
}

module.exports = { norm, cleanWord, wordsOf, buildIndex, conflicts, findWord, isPlus, isNoise, classify, parseEntity, dealOfChat, kindOfMid, fillReply };
