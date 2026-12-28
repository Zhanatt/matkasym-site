/**
 * «Реклама»: по чату и карточке сделки понять, с какого ролика пришёл клиент и почему не купил.
 *
 * Из переписки наружу выходят только признаки: ключ поста, номер объявления, код причины. Тексты, имена и
 * телефоны не сохраняем. Какой пост к какому ролику относится, лежит в базе (правила, lib/adSync/rules.js).
 */
const HOUR = 36e5, FROM = -0.2, TILL = 72;       // первое сообщение приходит чуть раньше сделки; через трое суток ссылка уже не про неё
const bday = t => new Date(+new Date(t) + 6 * HOUR).toISOString().slice(0, 10);   // день по Бишкеку

const URLS = /https?:\/\/[^\s\]["\\]+/g;
const keyOf = url => url.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reel)\/([\w-]+)/)?.[1] || url.match(/fb\.me\/\w+/)?.[0] || null;
const keysIn = text => (String(text).match(URLS) || []).map(keyOf).filter(Boolean);
/** WhatsApp кладёт в чат ссылку на объявление, последнее число в ней — его номер в Meta. */
const adIdsIn = text => [...String(text).matchAll(/wa\.me\/wamo\/status\/preview\/\d+\/(\d+)/g)].map(m => m[1]);

const plain = s => String(s).replace(/https?:\/\/[^\s\][]+/g, '').replace(/\[\/?(?:img|url|b|br|i|p)[^\]]*\]/gi, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const OUT = /Исходящее сообщение, автор/;         // так Wazzup помечает наши ответы
const UNSEEN = /SYSTEM WZ ~~~ Check/;             // первое сообщение до Битрикса не дошло

/**
 * Признаки из чата и комментариев.
 * messages: [{ id, date, text, sys }], comments: [{ ID, COMMENT }], texts: правила по словам [{ id, re }]
 */
function readDeal({ created, messages = [], comments = [], texts = [] }) {
  const at = m => (+new Date(m.date) - +new Date(created)) / HOUR;
  const all = messages.filter(m => m.text).sort((a, b) => a.id - b.id), near = all.filter(m => at(m) > FROM && at(m) < TILL);
  const early = [...near.slice(0, 12).map(m => plain(m.text).slice(0, 160)), ...comments.map(c => plain(c.COMMENT).slice(0, 200))].join(' ');
  const talk = all.filter(m => !m.sys && at(m) > FROM), end = talk[talk.length - 1];
  return {
    posts: [...new Set(near.flatMap(m => keysIn(m.text)))],
    adIds: [...new Set(near.flatMap(m => adIdsIn(m.text)))],
    card: [...new Set(comments.flatMap(c => keysIn(c.COMMENT)))],
    texts: texts.filter(t => t.re.test(early)).map(t => t.id),
    unseen: UNSEEN.test(early),
    why: reasonOf(comments),
    end: end ? (OUT.test(end.text) ? 'we' : 'client') : '',
  };
}

// Менеджеры пишут причину словами, по-русски и по-кыргызски. Порядок важен: первое совпадение решает.
const REASONS = [
  ['far', /алыс/],
  ['else', /эмес товарды алган|алып алдым|на рынке/],
  ['noans', /жду ответ|жооп болгон жок|байланышка чыкпай/],
  ['refused', /спросил цену|интересовал|хотел просто|не заинтересован|не будет (брать|взять)|небудет|кереги жок|албайм|сам поискать|салыштыр/],
  ['other', /не того ищет|не тот товар|у нас нету|50 на 50/],
  ['else', /купил у друг|другого произв|башкадан ал|уже купил|алып койду|сатып алган/],
  ['mistake', /ошибк|случ(ай|\b)|не целев|уже обработ|(^|\/ )повтор|по другим делам/, /ответ|жооп/],
  ['noans', /не ?отве|нет ?ответ|неответ|игнор|жд[её]м ответ|жооп (жок|берген|берб|ала алб)|жоо[пбк] ?(жок|берген|берб)|жоопберген|жообун кут|трубк|не бер[её]т|алган жок|алб(ай|ады)|не ?подн|суйлошо алба|не дозв|взяла|ответа на/],
  ['refused', /передумал|не ?актуал|не ?интерес|ба[шщ] ?тарт|отказ|просто спрос|кымбат|дорог|не планир|не думает приобр|керек эмес|нет деп/],
  ['other', /не подход|не наш[оё]л подход|башка товар|жок экен|чон размер|другая услуга|бизде жок|туру к/],
  ['later', /дума|потом|кийин|пока|позже|позднее|торопится|кетет|келет|келем|азыр|карап жат|бошо|посоветуется|решил/],
  ['info', /маалымат|проинформ|каталог|дарек|жооп алды|айт|информац/],
  ['later', /ойлонуп|айлык|еще смотр|деньги|кассу|зп|январ|свяж|байланыш|сама? прид|сам придет|понрав|отложе|отложка|перезвон|жуманын ичинде|жа[нң]ы жыл|коруп алам|сам хочит забрать/],
];
const SERVICE = /Отлично .* благодаря|Сделка по обращ|Телефон:|disk file/i;   // пишет сам Битрикс, а не менеджер

function reasonOf(comments) {
  const said = comments.filter(c => !SERVICE.test(c.COMMENT)).sort((a, b) => a.ID - b.ID).map(c => plain(c.COMMENT)).filter(Boolean).slice(-2).join(' / ').toLowerCase();
  if (!said) return '';
  return REASONS.find(([, re, not]) => re.test(said) && !not?.test(said))?.[0] || 'unclear';
}

/**
 * Ролик сделки. d — запись AdDeal, find(ключ, день) и byId(номер) отдают «S|название», «X» или ничего.
 * @returns {{ ad: string|null, how: string }} X — реклама другого направления, null — не с рекламы
 */
function adOf(d, { find, byId, texts = [], deals = {} }) {
  const day = bday(d.created), first = (list, get) => { for (const k of list || []) { const a = get(k); if (a) return a; } return null; };
  if (deals[d._id]) return { ad: deals[d._id], how: 'вручную' };
  const link = first(d.posts, k => find(k, day)); if (link) return { ad: link, how: 'ссылка' };
  const status = first(d.adIds, byId); if (status) return { ad: status, how: 'статус' };
  const card = first(d.card, k => find(k, day)); if (card) return { ad: card, how: 'карточка' };
  const src = String(d.source || '');
  if (!/WZ/.test(src)) return { ad: null, how: /INSTAGRAM/.test(src) ? 'instagram' : src === 'CALL' ? 'call' : 'manual' };
  const said = texts.find(t => d.texts?.includes(t.id) && (t.cat == null || String(t.cat) === String(d.cat)) && (!t.from || day >= t.from) && (!t.till || day <= t.till));
  if (said) return { ad: said.ad, how: 'текст' };
  return { ad: null, how: d.unseen ? 'unseen' : d.posts?.length ? 'post' : 'whatsapp' };
}

module.exports = { bday, readDeal, reasonOf, adOf, keyOf, HOUR, FROM, TILL };
