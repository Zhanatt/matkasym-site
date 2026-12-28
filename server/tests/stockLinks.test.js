// «Связи с 1С»: пары, дубли, вопросы; остаток не задваивается, каждое решение отменяется.
// Запуск: node --test server/tests/stockLinks.test.js (нужен npm ci)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { makeStand, card, get, clone } = require('./stockHarness');
const { buildIndex, compare, tokens, pieces } = require('../lib/linkMatch');

// ── Названия ────────────────────────────────────────────────────────────────
const cmp = (a, b) => compare(tokens(a), tokens(b));

test('один товар, записанный по-разному, узнаём уверенно', () => {
  for (const [a, b] of [
    ['Щит (IP31) 40*40*15', 'Щит 40х40х15 (IP31)'], ['Вешалка PRIMER (Белая)', 'Вешалка PRMIER (белый)'], ['Кронштейн MAX 18 (Белый 1.8)', 'Кронштейн MAX 18 (Белый 1,8)'],
    ['Подставка PRIMEK', 'Подставка PRYIMEK'], ['Люк 600×600×60 мм', 'Люк 600х600х60'], ['Бак 240л с педалью', 'Бак 240 с педалью'], ['ЩМП IP54 1000х650х300', 'ЩМП (IP54) 100*65*30'],
    ['Стеллаж А5 белый', 'Стеллаж A5 (белый)'], ['Урна F1', 'Мусорная урна F1'], ['Полка синяя - копия', 'Полка синяя'],
  ]) assert.ok(cmp(a, b).sure, `${a} = ${b}`);
});

test('другой цвет, размер, модель или лишнее слово — не уверенно', () => {
  for (const [a, b] of [
    ['Полка белая', 'Полка чёрная'], ['Щит 40х40х15', 'Щит 40х40х20'], ['Доска SANI(A)', 'Доска SANI(E)'], ['Доска ECO', 'Доска ECO с удлинителем'],
    ['Щит 50х40', 'Щит 50х40 с панелью'], ['Полка X3', 'Полка X4'], ['Коврик 80*120', 'Коврик К 80*120'], ['Щит 40х30х15', 'Щит 30х40х15'], ['Урна', 'Мусорная урна'], ['Кронштейн 7-9', 'Кронштейн 9-12'],
  ]) assert.ok(!cmp(a, b).sure, `${a} ≠ ${b}`);
});

test('отличие подсвечено на своём месте, текст не теряется', () => {
  const c = cmp('Доска ECO (Белая)', 'Доска ECO с удлинителем (Белая)');
  const p = pieces('Доска ECO с удлинителем (Белая)', c.extraB);
  assert.equal(p.map(x => x.t).join(''), 'Доска ECO с удлинителем (Белая)');
  assert.deepEqual(p.filter(x => x.d).map(x => x.t), ['удлинителем']);
});

test('имя модели находит товар, хотя остальные слова другие', () => {
  const ix = buildIndex([{ n: 'Мусорная урна квадратная из дерева KORKEM' }, { n: 'Стол письменный' }, { n: 'Скамейка парковая' }], x => x.n);
  assert.equal(ix.find('KORKEM - Уличная урна в современном стиле')[0]?.item.n, 'Мусорная урна квадратная из дерева KORKEM');
});

// ── Раздел: база в памяти, загрузка остатков настоящая ──────────────────────
const id = n => String(n).padStart(24, '0');
const me = { _id: 'u', name: 'Дизайнер', email: 'd@x' };
const C = (n, name, extra = {}) => ({ ...card(id(n), name, extra), brand: 'matkasym-shaar', category: 'Щиты', productStatus: 'for_sale', images: [], driveImages: [], specs: [], unit: 'шт', mergedInto: null, mergedAt: null, ...extra,
  ...Object.fromEntries(['stockByBase', 'codeByBase', 'nameByBase', 'inBase'].map(k => [k, card('x', 'x', { [k]: extra[k] || {} })[k]])) });
const batch = (items, base = 'matkasym') => {
  const warehouses = base === 'makein' ? ['1 Основной склад', 'Коммерческий склад'] : ['9,Склад ГП', '8. Склад сырья'];
  const list = items.map(([code, name, qty, folder = 0]) => [code, name, folder, [qty, 0], 'шт']);
  return JSON.stringify({ v: 1, base, readAt: new Date().toISOString(), warehouses, folders: [['Готовая продукция'], ['3 Основные материалы /сырье']], items: list,
    check: { items: list.length, totals: [items.reduce((n, i) => n + i[2], 0), 0] } });
};

function stand(cards) {
  const s = makeStand(cards, undefined, { withFeed: true });
  s.state.feeds.push({ base: 'matkasym', mode: 'auto', baseline: null }, { base: 'makein', mode: 'auto', baseline: null });
  const db = s.state.db, acts = [], changes = [];
  let n = 0;
  const hit = (p, f) => Object.entries(f).every(([k, v]) => { const x = get(p, k);
    return v && typeof v === 'object' ? ('$nin' in v ? !v.$nin.map(String).includes(String(x)) : '$in' in v ? v.$in.map(String).includes(String(x)) : false) : v === null ? x == null : String(x) === String(v); });
  const q = v => { const o = { sort: () => o, limit: k => q(v.slice(0, k)), lean: async () => clone(v) }; return o; };
  const set = (o, u) => Object.assign(o, clone(u.$set));
  const Product = { find: f => q(db.filter(p => hit(p, f))), findOne: f => q('isKit' in f ? null : db.find(p => hit(p, f)) || null), updateOne: async (f, u) => set(db.find(p => p._id === String(f._id)), u) };
  const Action = {
    create: async d => { const a = { undoneAt: null, keys: [], ...clone(d), _id: id(900 + ++n), createdAt: new Date(Date.now() + n) }; acts.push(a); return a; },
    find: f => q([...acts].reverse().filter(a => hit(a, f))), findById: i => q(acts.find(a => a._id === i) || null), updateOne: async (f, u) => set(acts.find(a => a._id === f._id), u),
  };
  const stubs = { '../models/Product': Product, '../models/StockLinkAction': Action, '../models/ChangeLog': { create: async d => changes.push(clone(d)) }, '../models/StockLog': { create: async d => s.state.logs.push(clone(d)) },
    '../models/ProductReview': { countDocuments: async () => 0 }, '../models/Feedback': { countDocuments: async f => (f.product === id(3) ? 2 : 0) }, '../models/Publication': { countDocuments: async () => { throw new Error('нет связи'); } },
    '../models/StockReview': { findOne: f => q(s.state.reviews.find(r => r.base === f.base) || null) }, '../models/StockDirectory': { findOne: f => q(s.state.directory[f.base] || null) }, './stockReview': s.review };
  const load = Module._load;
  Module._load = (i, parent, main) => (i in stubs ? stubs[i] : load(i, parent, main));
  delete require.cache[require.resolve('../lib/stockLinks')];
  const links = require('../lib/stockLinks');
  Module._load = load;
  const feed = async (items, base = 'matkasym') => {
    s.state.feeds.find(f => f.base === base).baseline ||= { at: new Date(), stocked: 1, warehouses: base === 'makein' ? ['1 Основной склад', 'Коммерческий склад'] : ['9,Склад ГП', '8. Склад сырья'] };
    const r = await s.quiet(() => s.feed.receive(s.state.feeds.find(f => f.base === base), batch(items, base)));
    assert.ok(['applied', 'unchanged'].includes(r.status), `${r.status}: ${r.text}`);
  };
  const total = () => db.reduce((sum, p) => sum + p.stock, 0);
  const visible = () => db.filter(p => !p.mergedInto).reduce((sum, p) => sum + p.stock, 0);
  return { ...s, links, acts, changes, feed, total, visible, at: i => db.find(p => p._id === id(i)) };
}
const ROWS = [['К1', 'Щит 40х40х15 (IP31)', 300], ['К2', 'Щит 50х40х20 (IP31)', 199], ['К3', 'Скамейка Primer 200х65х85', 10], ['К4', 'Полка новая', 5], ['К5', 'Проволока', 0, 1], ['К6', 'Люк 40х40', 0]];
const CARDS = () => [
  C(1, 'Щит (IP31) 40*40*15', { stockByBase: { makein: 22 }, images: ['a'] }),
  C(2, 'Щит (IP31) 50*40*20', { stockByBase: { makein: 16 }, codeByBase: { makein: 'М2' }, nameByBase: { makein: 'Щит (IP31) 50*40*20' }, inBase: { makein: true }, images: ['b'] }),
  C(3, 'Щит 50х40х20 (IP31)', { stockByBase: { matkasym: 199 }, codeByBase: { matkasym: 'К2' }, inBase: { matkasym: true }, specs: [{ key: 'Вес', value: '3' }] }),
  C(4, 'скамейка Primer (106х82х200)'), C(5, 'Ничего похожего'), C(6, 'Люк 40*40'),
];
const MK = [['М1', 'Щит (IP31) 40*40*15', 22], ['М2', 'Щит (IP31) 50*40*20', 16]];
const ready = async (cards = CARDS()) => { const s = stand(cards); await s.feed(ROWS); await s.feed(MK, 'makein'); s.state.logs.length = 0; return s; };
const LINKED = () => CARDS().slice(1, 3);
const brief = o => ({ pairs: o.pairs.map(x => [x.card.id, x.row.code]), dups: o.dups.map(x => [x.a.id, x.b.id]), asks: o.asks.map(x => [x.card.id, x.rows.map(r => r.code)]), none: o.none.map(x => x.card.id) });

test('список: пары, дубли, вопросы и «нет в 1С»; нулевые товары есть, сырья нет', async () => {
  const s = await ready();
  const o = await s.links.overview();
  assert.deepEqual(brief(o), { pairs: [[id(1), 'К1'], [id(6), 'К6']], dups: [[id(2), id(3)]], asks: [[id(4), ['К3']]], none: [id(5)] });
  assert.deepEqual([o.left, o.partial, o.dups[0].sum, o.dups[0].best], [5, [], 215, id(2)]);
  assert.match(o.asks[0].question, /Размеры разные/);
  // Видно, из каких баз сложится остаток: свой склад Make-in плюс новый Matkasym
  assert.deepEqual([o.pairs[0].row.after, o.pairs[0].row.of.map(x => [x.label, x.n, !!x.old])], [322, [['Make-in', 22, false], ['Matkasym', 300, false]]]);
  assert.deepEqual(o.dups[0].of.map(x => [x.label, x.n]), [['Make-in', 16], ['Matkasym', 199]]);
  assert.ok(!s.state.directory.matkasym.items.some(i => i.code === 'К5'));
  assert.ok(!/price|цен/i.test(JSON.stringify(o)), 'цен в ответе нет');
});

test('просмотр и поиск ничего не пишут', async () => {
  const s = await ready(), was = clone(s.state.db);
  await s.links.overview(); await s.links.searchRows('щит 40'); await s.links.searchCards('щит'); await s.links.history();
  assert.deepEqual([s.state.db, s.acts.length], [was, 0]);
  assert.deepEqual((await s.links.searchRows('щит 40*40')).map(r => [r.code, r.owner]).slice(0, 1), [['К1', '']]);
  assert.equal((await s.links.searchRows('К2'))[0].owner, 'Щит 50х40х20 (IP31)');
  assert.equal((await s.links.searchCards('50*40', 'matkasym')).length, 2);
});

test('связали: остаток сразу, следующая посылка его не меняет, цены целы; отмена возвращает как было', async () => {
  const s = await ready();
  s.at(1).price = 500; const was = clone(s.at(1));
  const r = await s.links.link([{ base: 'matkasym', card: id(1), code: 'К1', name: ROWS[0][1] }], me);
  assert.deepEqual([s.at(1).stock, s.at(1).stockByBase.matkasym, s.at(1).codeByBase.matkasym, s.at(1).price, r.stock], [322, 300, 'К1', 500, 300]);
  const now = clone(s.at(1));
  await s.feed(ROWS);
  assert.deepEqual([s.at(1).stock, s.at(1).codeByBase], [322, now.codeByBase]);
  assert.ok(!(await s.links.overview()).pairs.some(p => p.card.id === id(1)));
  await s.links.undo(r.id, me);
  assert.deepEqual([s.at(1).stock, s.at(1).stockByBase, s.at(1).codeByBase, s.at(1).nameByBase], [was.stock, was.stockByBase, was.codeByBase, was.nameByBase]);
  assert.equal(s.state.logs.at(-1).notInFile, true, 'отмена — не продажа');
  await assert.rejects(s.links.undo(r.id, me), /уже отменили/);
});

test('дубль, какую бы ни оставили: остаток один и тот же, посылки его не задваивают, отмена возвращает обе', async () => {
  for (const [keep, hide] of [[2, 3], [3, 2]]) {
    const s = await ready(), was = clone([s.at(2), s.at(3)]), before = s.total();
    const r = await s.links.merge({ keep: id(keep), hide: id(hide), base: 'matkasym', row: { code: 'К2', name: ROWS[1][1] } }, me);
    const k = s.at(keep), h = s.at(hide);
    assert.deepEqual([k.stock, h.stock, String(h.mergedInto)], [215, 0, id(keep)]);
    assert.deepEqual([k.codeByBase.matkasym, k.codeByBase.makein, h.codeByBase.matkasym, h.codeByBase.makein], ['К2', 'М2', '', '']);
    assert.deepEqual([k.images, k.specs.length], [['b'], 1], 'фото и характеристики не потеряны');
    assert.equal(s.total(), before);
    // Следующие посылки, остаток изменился
    await s.feed(ROWS.map(x => (x[0] === 'К2' ? ['К2', x[1], 190] : x))); await s.feed(MK, 'makein');
    assert.deepEqual([k.stock, h.stock], [206, 0]);
    assert.ok(!s.state.reviews.some(x => x.newItems.some(i => ['К2', 'М2'].includes(i.code))), 'товар не стал «новым»');
    assert.equal((await s.links.overview()).dups.length, 0);
    await s.links.undo(r.id, me);
    assert.deepEqual([s.at(2).stock, s.at(3).stock, s.at(3).stockByBase.matkasym, s.at(keep).mergedInto, s.at(hide).mergedInto], [16, 190, 190, null, null], 'остаток вернулся нынешний, а не старый');
    for (const [i, old] of [[2, was[0]], [3, was[1]]]) assert.deepEqual([s.at(i).codeByBase, s.at(i).images, s.at(i).specs], [old.codeByBase, old.images, old.specs]);
    await s.feed(ROWS); await s.feed(MK, 'makein');
    assert.equal(s.total(), before);
  }
});

test('данные второй карточки переходят: пустое заполняется, заполненное не меняется, отмена возвращает как было', async () => {
  const KEEP = { images: ['b', 'https://m/img/x/ff/full.jpg'], description: '', dimensions: '50x40', supplier: { company: '', sku: 'S' }, tags: ['щит'], price: 0, priceWholesale: 5, set: 'kooz', hasVideo: false, improvementHistory: [],
    specs: [{ key: 'Вес', value: '3 кг' }, { key: 'Цвет', value: '' }], techSheet: { files: [{ name: 'a', url: 'u1' }] } };
  const HIDE = { images: ['b', 'c', 'https://m/img/y/ff/full.jpg'], driveImages: ['d1'], description: 'Хороший щит', dimensions: '50х40х20', supplier: { company: 'Завод', sku: 'Z' }, isSupplied: true, tags: ['Щит', 'новый'], price: 900, priceWholesale: 7, set: 'taza', hasVideo: true,
    specs: [{ key: 'вес:', value: '4 кг' }, { key: 'Цвет', value: 'серый' }, { key: 'Замок', value: 'есть', options: ['есть', 'нет'] }], techSheet: { files: [{ name: 'a', url: 'u1' }, { name: 'b', url: 'u2' }] }, improvementHistory: [{ _id: 'h1', problem: 'п' }] };
  const make = () => { const c = CARDS(); Object.assign(c[1], clone(KEEP)); Object.assign(c[2], clone(HIDE)); return ready(c); };
  const s = await make(), was = clone(s.at(2)), other = clone(s.at(3));
  const p = await s.links.mergePlan({ keep: id(2), hide: id(3) });
  assert.deepEqual(s.at(2), was, 'просмотр ничего не пишет');
  assert.deepEqual(p.moves, ['описание', 'поставщик', 'отметка о видео', 'характеристики: Замок, Цвет', 'документы', 'история улучшений', 'теги']);
  assert.deepEqual(p.left, ['размеры: 50х40х20', 'артикул поставщика: Z', 'вес: 4 кг', 'показ в разделе SHAAR · taza', 'замечания (2)']);
  assert.deepEqual([p.photos, p.prices], [{ images: ['c'], drive: ['d1'] }, ['розничная']], 'одно и то же фото из другой папки не предлагаем');

  for (const photos of [false, true]) {
    const r = await s.links.merge({ keep: id(2), hide: id(3), photos }, me), k = s.at(2);
    assert.deepEqual([k.description, k.dimensions, k.supplier, k.isSupplied, k.hasVideo, k.tags], ['Хороший щит', '50x40', { company: 'Завод', sku: 'S' }, true, true, ['щит', 'новый']]);
    assert.deepEqual(k.specs, [{ key: 'Вес', value: '3 кг' }, { key: 'Цвет', value: 'серый' }, { key: 'Замок', value: 'есть', options: ['есть', 'нет'] }]);
    assert.deepEqual([k.techSheet.files.map(f => f.url), k.images, k.driveImages], [['u1', 'u2'], photos ? [...KEEP.images, 'c'] : KEEP.images, photos ? ['d1'] : []]);
    assert.deepEqual([k.price, k.priceWholesale, k.set], [0, 5, 'kooz'], 'цены и раздел прежние');
    assert.deepEqual([s.at(3).description, s.at(3).specs, s.at(3).images], [other.description, other.specs, other.images], 'на скрытой всё осталось');
    assert.ok(s.changes.some(c => c.changes.some(x => x.field === 'Перешло со второй карточки' && /описание/.test(x.to))));
    await s.links.undo(r.id, me);
    const back = clone(s.at(2)); if (!('isSupplied' in was)) delete back.isSupplied;
    for (const f of Object.keys(KEEP)) assert.deepEqual(back[f], was[f], f);
    assert.deepEqual([s.at(3).mergedInto, s.at(3).description, s.at(3).stock], [null, other.description, other.stock]);
  }
  // Правки после слияния отмена не стирает
  const r = await s.links.merge({ keep: id(2), hide: id(3), photos: true }, me), k = s.at(2);
  k.description = 'Моё описание'; k.images.push('своё'); k.specs.push({ key: 'Гарантия', value: '1 год' }); k.specs.find(x => x.key === 'Замок').value = 'два';
  await s.links.undo(r.id, me);
  assert.deepEqual([s.at(2).description, s.at(2).images, s.at(2).specs.map(x => `${x.key}=${x.value}`)], ['Моё описание', [...KEEP.images, 'своё'], ['Вес=3 кг', 'Цвет=', 'Замок=два', 'Гарантия=1 год']]);
});

test('старое число той же базы новое заменяет, а не прибавляется к нему', async () => {
  const s = stand([C(1, 'Щит (IP31) 40*40*15', { stock: 22, stockByBase: { matkasym: 22 } })]);
  s.state.reviews.push({ base: 'matkasym', at: new Date(), newItems: [{ code: 'К1', name: 'Щит 40х40х15 (IP31)', stock: 300 }] });
  const { card: c, row } = (await s.links.overview()).pairs[0];
  assert.deepEqual([c.of[0].old, row.after, row.of.map(x => x.n)], [true, 300, [300]]);
  await s.links.link([{ base: 'matkasym', card: id(1), code: 'К1', name: row.name }], me);
  assert.equal(s.at(1).stock, 300);
});

test('две карточки просят один свободный товар: оставшаяся сразу получает связь', async () => {
  const s = await ready([C(1, 'Щит (IP31) 40*40*15', { images: ['a'] }), C(7, 'Щит (IP31) 400х400х150'), ...LINKED()]);
  const d = (await s.links.overview()).dups.find(x => x.row?.code === 'К1');
  assert.deepEqual([d.a.id, d.b.id, d.row.code, d.sum], [id(1), id(7), 'К1', 322]);
  const r = await s.links.merge({ keep: id(1), hide: id(7), base: d.base, row: d.row }, me);
  assert.deepEqual([s.at(1).codeByBase.matkasym, s.at(1).stock, s.at(7).stock], ['К1', 322, 0]);
  await s.links.undo(r.id, me);
  assert.deepEqual([s.at(1).codeByBase.matkasym, s.at(1).stock, s.at(7).mergedInto], ['', 22, null]);
});

test('«+», «без» и число — это другой товар: ни пары, ни дубля', async () => {
  for (const [a, b] of [['Полка LION 4 (Белый)', 'Полка LION 4 + (белая)'], ['Бак Tazalyk с крышкой', 'Бак Tazalyk без крышки'], ['GUL BAKCHA', 'GUL BAKCHA 2']])
    assert.equal(compare(tokens(a), tokens(b)).sure, false, a);
  const s = await ready([C(11, 'Бак Tazalyk с крышкой'), C(12, 'Бак Tazalyk без крышки', { images: ['a'] }), C(13, 'GUL BAKCHA'), C(14, 'GUL BAKCHA 2', { images: ['a'] }), C(15, 'Кронштейн MINI 7-9'), C(16, 'Кронштейн MINI 7-9 (Белый 1,8)', { images: ['a'] }), ...LINKED()]);
  assert.deepEqual(brief(await s.links.overview()).dups, [[id(2), id(3)]]);
});

test('другой размер — не вопрос, кроме одного имени модели; «плюс» и «+» — одно', () => {
  const find = (name, ...rows) => buildIndex(rows, r => r).find(name).map(h => h.item);
  assert.deepEqual(find('Электрощит (IP31) 30*22*12', 'Электрощит 40х40х15 (IP31)', 'Электрощит 43*43*15 (IP31)'), []);
  assert.deepEqual(find('скамейка Seyil (106х82х200)', 'скамейка Seyil (2000х650х850)'), ['скамейка Seyil (2000х650х850)']);
  assert.equal(compare(tokens('Сушилка "Keremet" плюс (Черная)'), tokens('Сушилка "Keremet+" (Черная)')).sure, true);
});

test('карточку 1С находит по названию, а список неполный: чужой товар ей не предлагаем', async () => {
  const s = stand([C(1, 'Коврик 60*90', { stockByBase: { matkasym: 385 }, inBase: { matkasym: true } })]);
  s.state.reviews.push({ base: 'matkasym', at: new Date(), newItems: [{ code: 'К8', name: 'Коврик 60*90', stock: 8 }] });
  assert.deepEqual(brief(await s.links.overview()), { pairs: [], dups: [], asks: [], none: [] });
  s.state.directory.matkasym = { base: 'matkasym', at: new Date(), items: [{ code: 'К8', name: 'Коврик 60*90', stock: 8, unit: '' }, { code: 'К9', name: 'Коврик 60*90', stock: 385, unit: '' }] };
  assert.deepEqual(brief(await s.links.overview()).asks, [[id(1), ['К8', 'К9']]]);
});

test('пустая связь второй карточки живой остаток не обнуляет, а два разных остатка не сливаются', async () => {
  const pair = (stock, code) => [C(1, 'Щит А1', { stockByBase: { makein: 91 }, inBase: { makein: true }, nameByBase: { makein: 'Щит А1' } }), C(2, 'Щит А1', { stockByBase: { makein: stock }, codeByBase: { makein: code }, inBase: { makein: true } })];
  for (const [keep, hide] of [[1, 2], [2, 1]]) {
    const s = stand(pair(0, 'М9'));
    const r = await s.links.merge({ keep: id(keep), hide: id(hide) }, me);
    assert.deepEqual([s.at(keep).stock, s.at(hide).stock, s.visible()], [91, 0, 91]);
    await s.links.undo(r.id, me);
    assert.deepEqual([s.at(1).stock, s.at(2).stock, s.at(2).codeByBase.makein, s.at(1).codeByBase.makein], [91, 0, 'М9', '']);
  }
  const s = stand(pair(7, 'М9'));
  await assert.rejects(s.links.merge({ keep: id(1), hide: id(2) }, me), /два разных товара/);
  assert.deepEqual([s.at(1).stock, s.at(2).stock], [91, 7]);
});

test('все уверенные разом: только то, в чём сайт уверен сейчас; отмена пачкой', async () => {
  const s = await ready(), was = s.total();
  const list = (await s.links.overview()).pairs.map(p => ({ base: p.base, card: p.card.id, code: p.row.code, name: p.row.name }));
  const r = await s.links.link([...list, { base: 'matkasym', card: id(4), code: 'К3', name: ROWS[2][1] }, { base: 'matkasym', card: id(5), code: 'К2', name: ROWS[1][1] }], me, { onlySure: true });
  assert.deepEqual([r.done, r.stock, s.at(4).codeByBase.matkasym, s.at(5).codeByBase.matkasym], [2, 300, '', '']);
  assert.equal((await s.links.history())[0].count, 2);
  await s.links.undo(r.id, me);
  assert.equal(s.total(), was);
});

test('один товар 1С — одна карточка: занятый, лишний, скрытый и чужой отклоняем, ничего не записав', async () => {
  const s = await ready();
  const was = clone(s.state.db);
  const no = (p, re) => assert.rejects(p, re);
  await no(s.links.link([{ base: 'matkasym', card: id(5), code: 'К2', name: ROWS[1][1] }], me), /уже у карточки/);
  await no(s.links.link([{ base: 'matkasym', card: id(3), code: 'К1', name: ROWS[0][1] }], me), /уже связана/);
  await no(s.links.link([{ base: 'matkasym', card: id(5), code: 'нет', name: 'нет' }], me), /уже нет/);
  await no(s.links.link([{ base: 'qtop', card: id(5), code: 'К1', name: 'x' }], me), /база/);
  await no(s.links.link([{ base: 'matkasym', card: '1', code: 'К1', name: ROWS[0][1] }], me), /карточки уже нет/);
  await no(s.links.merge({ keep: id(2), hide: id(2) }, me), /одна и та же/);
  assert.deepEqual([s.state.db, s.acts.length], [was, 0]);
  s.at(1).codeByBase.matkasym = 'К1';
  await no(s.links.merge({ keep: id(1), hide: id(3) }, me), /два разных товара/);
  await s.links.merge({ keep: id(2), hide: id(3) }, me);
  await no(s.links.merge({ keep: id(3), hide: id(2) }, me), /уже скрыта/);
  await no(s.links.link([{ base: 'matkasym', card: id(3), code: 'К3', name: ROWS[2][1] }], me), /уже скрыта/);
});

test('«не тот», «это разные» и «так и есть» помнятся после новой посылки и отменяются', async () => {
  const s = await ready();
  const ids = [
    await s.links.notPair({ base: 'matkasym', card: id(1), rows: [{ code: 'К1', name: ROWS[0][1] }] }, me),
    await s.links.apart({ a: id(3), b: id(2) }, me), await s.links.ack({ base: 'matkasym', card: id(5) }, me),
    await s.links.notPair({ base: 'matkasym', card: id(4), rows: [{ code: 'К3', name: ROWS[2][1] }] }, me),
  ];
  await s.feed(ROWS);
  let b = brief(await s.links.overview());
  assert.deepEqual([b.pairs, b.dups], [[[id(6), 'К6']], []]);
  assert.ok(b.none.includes(id(4)) && !b.none.includes(id(5)));
  for (const a of ids) await s.links.undo(a.id, me);
  b = brief(await s.links.overview());
  assert.deepEqual(b, { pairs: [[id(1), 'К1'], [id(6), 'К6']], dups: [[id(2), id(3)]], asks: [[id(4), ['К3']]], none: [id(5)] });
});

test('после отменяемого действия карточку меняли — старое не отменяем поверх нового', async () => {
  const s = await ready();
  const a = await s.links.link([{ base: 'matkasym', card: id(1), code: 'К1', name: ROWS[0][1] }], me);
  s.at(1).codeByBase.matkasym = 'К9';
  await assert.rejects(s.links.undo(a.id, me), /уже меняли/);
  const m = await s.links.merge({ keep: id(2), hide: id(3) }, me);
  s.at(2).codeByBase.matkasym = '';
  await assert.rejects(s.links.undo(m.id, me), /уже меняли/);
  assert.equal(s.at(3).stock, 0);
});

test('посылки на новой версии ещё не было — работаем по прошлому разбору и говорим об этом', async () => {
  const s = await ready([C(1, 'Щит (IP31) 40*40*15'), LINKED()[0], C(3, 'Щит 50х40х20 (IP31)', { stockByBase: { matkasym: 5 }, codeByBase: { matkasym: 'К2' }, inBase: { matkasym: true } })]);
  s.state.directory = {};
  const o = await s.links.overview();
  assert.deepEqual([brief(o).pairs, o.partial], [[[id(1), 'К1']], ['Matkasym', 'Make-in']]);
});

test('откат посылки, сделанной до слияния, возвращает и вторую карточку', async () => {
  const s = await ready();
  const snap = s.state.backups.at(-1); snap.createdAt = new Date(Date.now() - 1000);
  await s.links.merge({ keep: id(2), hide: id(3) }, me);
  // Стенд прячет вторую карточку, как настоящая модель; откат обязан спросить её явно
  const src = require('fs').readFileSync(require('path').join(__dirname, '../lib/stockSync.js'), 'utf8');
  const part = src.slice(src.indexOf('async function runRestore'), src.indexOf('async function lastBackups'));
  assert.match(part, /withHidden\([\s\S]*mergedAt: \{ \$gt: b\.createdAt \}[\s\S]*mergedInto: null/);
});

// ── «Нет в 1С»: скрыть с сайта или внести ───────────────────────────────────
test('«Скрыть с сайта»: карточка цела, остаётся в списке скрытых и возвращается отменой', async () => {
  const s = await ready(), was = clone(s.at(5));
  const h = await s.links.hide({ card: id(5) }, me);
  let o = await s.links.overview();
  assert.deepEqual([brief(o).none, o.off.map(x => [x.card.id, x.id, x.by, x.back]), o.left], [[], [[id(5), h.id, 'Дизайнер', '']], 4]);
  assert.deepEqual({ ...s.at(5), offSite: null }, { ...was, offSite: null }, 'кроме отметки ничего не изменилось');
  assert.equal(s.state.logs.length, 0);
  await assert.rejects(s.links.hide({ card: id(5) }, me), /уже скрыта/);
  await assert.rejects(s.links.todo({ card: id(5) }, me), /скрыта с сайта/);
  await s.links.undo(h.id, me);
  o = await s.links.overview();
  assert.deepEqual([s.at(5).offSite, brief(o).none, o.off], [null, [id(5)], []]);
  assert.deepEqual(s.changes.map(c => c.changes[0].to), ['скрыта, в 1С нет', 'видна']);
});

test('товар, который есть хоть в одной базе 1С, скрыть нельзя', async () => {
  const s = await ready([...CARDS(), C(11, 'Полка особая', { codeByBase: { makein: 'М9' }, stockByBase: { makein: 3 }, inBase: { makein: true } }), C(12, 'Лавка редкая', { codeByBase: { qtop: 'Q1' }, inBase: { qtop: true } })]);
  for (const n of [11, 12]) await assert.rejects(s.links.hide({ card: id(n) }, me), /есть в 1С/);
  const o = await s.links.overview();
  assert.deepEqual([o.one.map(x => x.card.id).filter(x => [id(11), id(12)].includes(x)).sort(), brief(o).none], [[id(11), id(12)], [id(5)]]);
});

test('скрытый товар появился в 1С: сам не возвращается, вопрос; связали — снова на сайте, отменили — снова скрыт', async () => {
  const s = await ready();
  await s.links.hide({ card: id(5) }, me);
  await s.feed([...ROWS, ['К9', 'Ничего (похожего)', 7]]);
  let o = await s.links.overview();
  const q = o.asks.find(x => x.card.id === id(5));
  assert.match(q.question, /скрыт с сайта/); assert.ok(q.card.off); assert.deepEqual(o.off, []);
  const l = await s.links.link([{ base: 'matkasym', card: id(5), code: 'К9', name: 'Ничего (похожего)' }], me);
  assert.deepEqual([s.at(5).offSite, s.at(5).stock], [null, 7]);
  await s.links.undo(l.id, me);
  assert.ok(s.at(5).offSite); assert.equal(s.at(5).stock, 0);
});

test('посылка сама узнала скрытую карточку по названию: остаток на ней, а в списке видно, что товар появился', async () => {
  const s = await ready();
  const h = await s.links.hide({ card: id(5) }, me);
  await s.feed([...ROWS, ['К9', 'Ничего похожего', 7]]);
  const o = await s.links.overview();
  if (s.at(5).stock) { assert.deepEqual(o.off.map(x => x.back), ['Matkasym']); assert.equal(o.left, 5); }
  else assert.ok(o.asks.some(x => x.card.id === id(5)));
  await s.links.undo(h.id, me).catch(() => {});
});

test('«Оставить, внесу в 1С»: короткий список, из него товар уходит сам, как появится в 1С', async () => {
  const s = await ready();
  const t = await s.links.todo({ card: id(5) }, me);
  let o = await s.links.overview();
  assert.deepEqual([brief(o).none, o.todo.map(x => [x.card.id, x.id])], [[], [[id(5), t.id]]]);
  await s.feed([...ROWS, ['К9', 'Ничего (похожего)', 7]]);
  o = await s.links.overview();
  assert.deepEqual(o.todo, []); assert.ok(o.pairs.some(x => x.card.id === id(5)));
  await s.feed(ROWS); await s.links.undo(t.id, me);
  assert.deepEqual(brief(await s.links.overview()).none, [id(5)]);
});

test('комплекты, услуги и «в разработке» посчитаны отдельно и в «Нет в 1С» не попадают', async () => {
  const s = await ready([...CARDS(), C(11, 'Набор', { isKit: true }), C(12, 'Ножка', { productStatus: 'kit_part' }), C(13, 'Покраска', { brand: 'matkasym-kyzmat' }), C(14, 'Будущий', { productStatus: 'in_development' }), C(16, 'Черновик', { isDraft: true, isKit: true })]);
  const o = await s.links.overview();
  assert.deepEqual([brief(o).none, Object.fromEntries(o.aside.map(a => [a.label, a.names]))], [[id(5)], { 'Комплекты': ['Набор'], 'Части комплектов': ['Ножка'], KYZMAT: ['Покраска'], 'В разработке': ['Будущий'] }]);
});
