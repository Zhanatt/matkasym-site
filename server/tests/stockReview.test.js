// Разбор после записи остатков: списки живут на сервере, а не во вкладке того, кто нажал «Применить».
// Запуск: node --test server/tests/stockReview.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const { makeStand, card, makein } = require('./stockHarness');

const at = (s, base = 'makein') => s.quiet(() => s.review.overview()).then(l => l.find(r => r.base === base));
const names = l => l.map(i => i.name);
const db = () => [
  card('a', 'Стол письменный Асыл', { stockByBase: { makein: 5 }, inBase: { makein: true } }),
  card('b', 'Полка белая', { stockByBase: { makein: 2 } }),
];
const file = (table = 7) => makein([['Полка белая', 3, 'К1'], ['Стол письменный Асыл дуб', table, 'К2'], ['Зеркало круглое', 4, 'К3'], ['Доставка', 1, 'К4']], ['code']);

test('предпросмотр ничего не сохраняет, запись сохраняет', async () => {
  const s = makeStand(db());
  await s.upload(file(), 'makein', { dryRun: true });
  assert.equal(await at(s), undefined);
  await s.upload(file(), 'makein');
  const r = await at(s);
  assert.deepEqual(names(r.newItems).sort(), ['Доставка', 'Зеркало круглое', 'Стол письменный Асыл дуб']);
  assert.deepEqual(r.suspects.map(x => [x.id, x.stock]), [['a', 7]]);
  assert.equal(r.backupId, 'b1');
});

test('решённое уходит, остальное остаётся; чужая база не задета', async () => {
  const s = makeStand(db());
  await s.upload(file(), 'makein');
  await s.review.rowsDone('matkasym', [{ code: 'К3', name: 'Зеркало круглое' }]);
  assert.equal((await at(s)).newItems.length, 3);
  // Двое решают одновременно — ни одно решение не теряется
  await Promise.all([
    s.review.rowsDone('makein', [{ code: 'К3', name: 'Зеркало круглое' }]),
    s.review.nameDone('makein', 'a', { code: 'К2', name: 'Стол письменный Асыл дуб' }),
  ]);
  const r = await at(s);
  assert.deepEqual(names(r.newItems), ['Доставка']);
  assert.equal(r.suspects.length, 0);
});

test('«это другой товар» снимает пару, но строка 1С ждёт карточки', async () => {
  const s = makeStand(db());
  await s.upload(file(), 'makein');
  await s.review.suspectDone('makein', 'a');
  const r = await at(s);
  assert.equal(r.suspects.length, 0);
  assert.ok(names(r.newItems).includes('Стол письменный Асыл дуб'));
});

test('нерешённое переименование переживает следующую загрузку, с новым остатком', async () => {
  const s = makeStand(db());
  await s.upload(file(), 'makein');
  const again = await s.upload(file(9), 'makein');
  assert.equal(again.renameSuspects.length, 0, 'сама загрузка о нём уже молчит');
  assert.deepEqual((await at(s)).suspects.map(x => [x.id, x.stock]), [['a', 9]]);
});

test('«Не товар» помнится и после новой загрузки, возвращается одной кнопкой', async () => {
  const s = makeStand(db());
  await s.upload(file(), 'makein');
  await s.review.hide('makein', { code: 'К4', name: 'Доставка' });
  await s.upload(file(), 'makein');
  let r = await at(s);
  assert.ok(!names(r.newItems).includes('Доставка'));
  assert.deepEqual(names(r.hidden), ['Доставка']);
  await s.review.unhide('makein', { code: 'К4', name: 'Доставка' });
  r = await at(s);
  assert.ok(names(r.newItems).includes('Доставка'));
  await assert.rejects(s.review.hide('нет такой', { name: 'x' }), /база/);
});

test('код или имя поправили прямо в карточке — строка из разбора пропадает', async () => {
  const s = makeStand([...db(), card('z', 'Зеркало', {})]);
  await s.upload(makein([['Полка  Белая!', 3, 'К1'], ['Зеркало круглое', 4, 'К3']], ['code']), 'makein', { links: [] });
  s.card('z').codeByBase.makein = 'К3';
  assert.ok(!names((await at(s)).newItems).includes('Зеркало круглое'));
});

test('откат той же загрузки очищает списки, другой — нет', async () => {
  const s = makeStand(db());
  await s.upload(file(), 'makein');
  await s.review.rolledBack('makein', 'b9');
  assert.equal((await at(s)).newItems.length, 3);
  await s.restore('b1');
  const r = await at(s);
  assert.deepEqual([r.newItems.length, r.suspects.length, r.mismatch.length], [0, 0, 0]);
});

test('разбор не сохранился — остатки всё равно записаны', async () => {
  const s = makeStand(db());
  s.state.reviews.push = () => { throw new Error('база недоступна'); };
  const err = console.error; console.error = () => {};
  try { await s.upload(file(), 'makein'); } finally { console.error = err; }
  assert.equal(s.card('b').stock, 3);
});
