// Связь карточек с 1С по коду. Запуск: node --test server/tests/stockCode.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const { makeStand, card, clone, makein, matkasym, qtop, tubes } = require('./stockHarness');
const { parsePriceRows, normName, codeText, findCodeColumn, findSkuColumn } = require('../lib/stockBases');

const C = ['code'];

test('первая загрузка с кодом запоминает его, дальше переименование в 1С товар не теряет', async () => {
  const s = makeStand([card('a', 'Стол Асыл')]);
  let r = await s.upload(makein([['Стол Асыл', 5, '000000408']], C), 'makein');
  assert.equal(r.codeLearned, 1);
  assert.equal(s.card('a').codeByBase.makein, '000000408');
  r = await s.upload(makein([['Парта Нур 2026', 7, '000000408']], C), 'makein');
  assert.equal(s.card('a').stock, 7);
  assert.equal(r.matchedBy.code, 1);
  assert.equal(r.renamed.length, 1);
  assert.equal(r.newItems.length, 0);
  assert.equal(s.card('a').fullName, 'Стол Асыл');
});

test('переименовали на сайте, потом и в 1С — остаток на месте', async () => {
  const s = makeStand([card('a', 'Стол Асыл')]);
  await s.upload(makein([['Стол Асыл', 5, '01']], C), 'makein');
  s.card('a').fullName = s.card('a').name = 'Письменный комплект';
  await s.upload(makein([['Стол Асыл', 6, '01']], C), 'makein');
  assert.equal(s.card('a').stock, 6);
  await s.upload(makein([['Парта Нур', 9, '01']], C), 'makein');
  assert.equal(s.card('a').stock, 9);
});

test('два товара обменялись названиями в 1С — остатки не перепутались', async () => {
  const s = makeStand([card('a', 'Стол'), card('b', 'Стул')]);
  await s.upload(makein([['Стол', 5, '1'], ['Стул', 8, '2']], C), 'makein');
  await s.upload(makein([['Стул', 50, '1'], ['Стол', 80, '2']], C), 'makein');
  assert.equal(s.card('a').stock, 50);
  assert.equal(s.card('b').stock, 80);
});

test('000123 и 123 — разные коды; у кода-числа нули берутся из вида ячейки', async () => {
  const s = makeStand([card('a', 'Стол'), card('b', 'Стул')]);
  await s.upload(makein([['Стол', 5, '000123'], ['Стул', 8, '123']], C), 'makein');
  await s.upload(makein([['X', 6, '000123'], ['Y', 9, '123']], C), 'makein');
  assert.equal(s.card('a').stock, 6);
  assert.equal(s.card('b').stock, 9);
  assert.equal(codeText(408, '000000408'), '000000408');
  assert.equal(codeText(1474, '1,474'), '1474');
  assert.equal(codeText('  00-0001 ', ''), '00-0001');

  const n = makeStand([card('a', 'Стол')]);
  const f = makein([['Стол', 5, 408]], C);
  f.text = clone(f.rows).map(r => r.map(String)); f.text[2][1] = '000000408';
  await n.upload(f, 'makein');
  assert.equal(n.card('a').codeByBase.makein, '000000408');
});

test('код и артикул рядом: оба читаются, каждый в своё поле', async () => {
  const s = makeStand([card('a', 'Стол', { sku: 'MKS-1' })]);
  await s.upload(makein([['Стол по-другому', 5, '77', 'mks 1']], ['code', 'sku']), 'makein');
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.card('a').codeByBase.makein, '77');
  assert.equal(s.card('a').skuByBase.makein, 'mks 1');
  await s.upload(makein([['Совсем иначе', 6, '77', '']], ['code', 'sku']), 'makein');
  assert.equal(s.card('a').stock, 6);
});

test('коды, раньше записанные на место артикула, узнаются и переезжают', async () => {
  const s = makeStand([card('a', 'Стол', { skuByBase: { makein: '000000408' } })]);
  await s.upload(makein([['Парта', 5, '000000408', 'MKS-9']], ['code', 'sku']), 'makein');
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.card('a').codeByBase.makein, '000000408');
  assert.equal(s.card('a').skuByBase.makein, 'MKS-9');
});

test('у каждой базы свой код: одинаковые коды двух баз не смешиваются', async () => {
  const s = makeStand([card('a', 'Стол'), card('b', 'Стул')]);
  await s.upload(makein([['Стол', 5, '1']], C), 'makein');
  await s.upload(matkasym([['Стул', 8, '1']], C), 'matkasym');
  assert.deepEqual([s.card('a').codeByBase.makein, s.card('a').codeByBase.matkasym], ['1', '']);
  assert.deepEqual([s.card('b').codeByBase.makein, s.card('b').codeByBase.matkasym], ['', '1']);
  await s.upload(qtop([['Стол', 3, '1']], C), 'qtop');
  assert.equal(s.card('a').codeByBase.qtop, '1');
  assert.equal(s.card('a').stock, 5, 'Казахстан в stock не входит');
});

test('товара нет в файле: ноль только в этой базе, код остаётся, вернулся — нашёлся', async () => {
  const s = makeStand([card('a', 'Стол', { stockByBase: { matkasym: 4 }, inBase: { matkasym: true } }), card('b', 'Стул')]);
  await s.upload(makein([['Стол', 5, '1'], ['Стул', 1, '2']], C), 'makein');
  assert.equal(s.card('a').stock, 9);
  await s.upload(makein([['Стул', 1, '2']], C), 'makein');
  assert.equal(s.card('a').stockByBase.makein, 0);
  assert.equal(s.card('a').stockByBase.matkasym, 4);
  assert.equal(s.card('a').codeByBase.makein, '1');
  await s.upload(makein([['Иное имя', 6, '1'], ['Стул', 1, '2']], C), 'makein');
  assert.equal(s.card('a').stock, 10);
});

test('пустой код — прежний порядок, ничего не записано', async () => {
  const s = makeStand([card('a', 'Стол')]);
  const r = await s.upload(makein([['Стол', 5, '']], C), 'makein');
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.card('a').codeByBase.makein, '');
  assert.equal(r.codeIssues.length, 0);
});

test('повторяющийся код не записывается; у связанной карточки остаток не обнуляется', async () => {
  const s = makeStand([card('a', 'Стол'), card('b', 'Полка', { codeByBase: { makein: '9' }, stockByBase: { makein: 3 }, inBase: { makein: true } })]);
  const r = await s.upload(makein([['Стол', 5, '1'], ['Стул', 8, '1'], ['Р1', 1, '9'], ['Р2', 2, '9']], C), 'makein');
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.card('a').codeByBase.makein, '');
  assert.equal(s.card('b').stock, 3);
  assert.equal(s.card('b').inBase.makein, true);
  assert.equal(r.kept, 1);
  assert.deepEqual(r.codeIssues.map(i => i.kind), ['dupCode', 'dupCode']);
});

test('одно название у двух позиций: код не угадываем, предлагаем выбрать', async () => {
  const s = makeStand([card('a', 'Стол')]);
  const f = makein([['Стол', 5, '1'], ['Стол', 8, '2']], C);
  const r = await s.upload(f, 'makein', { dryRun: true });
  assert.equal(r.codeIssues[0].kind, 'dupName');
  assert.deepEqual(r.codeIssues[0].rows.map(x => x.code), ['1', '2']);
  const row = r.codeIssues[0].rows[0];
  await s.upload(f, 'makein', { links: [{ id: 'a', line: row.line, name: row.name }] });
  assert.equal(s.card('a').codeByBase.makein, '1');
  assert.equal(s.card('a').stock, 5);
  const again = await s.upload(f, 'makein');
  assert.equal(again.codeIssues.length, 0);
  assert.deepEqual(again.newItems.map(i => i.code), ['2'], 'вторая позиция видна, а не спрятана');
});

test('код сменился при том же названии: остаток приходит, код ждёт решения', async () => {
  const s = makeStand([card('a', 'Стол', { codeByBase: { makein: '1' } })]);
  const f = makein([['Стол', 5, '2']], C);
  const r = await s.upload(f, 'makein');
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.card('a').codeByBase.makein, '1');
  assert.equal(r.codeIssues[0].kind, 'codeChanged');
  await s.upload(f, 'makein', { links: [{ id: 'a', line: r.codeIssues[0].rows[0].line, name: 'Стол' }] });
  assert.equal(s.card('a').codeByBase.makein, '2');
});

test('карточку перевели на другой код — прежняя строка видна как новая, а не пропала', async () => {
  const s = makeStand([card('a', 'Стол', { codeByBase: { makein: '1' } })]);
  const r = await s.upload(makein([['Стол', 5, '1'], ['Стол дуб', 8, '2']], C), 'makein', { links: [{ id: 'a', line: 3, name: 'Стол дуб' }] });
  assert.deepEqual([s.card('a').stock, s.card('a').codeByBase.makein], [8, '2']);
  assert.deepEqual(r.newItems.map(i => i.code), ['1']);
});

test('две карточки на одну строку: код никому, после решения остаток у одной', async () => {
  const s = makeStand([card('a', 'Стол'), card('b', 'Сто л')]);
  const f = makein([['Стол', 5, '1']], C);
  const r = await s.upload(f, 'makein');
  assert.deepEqual(r.codeIssues.map(i => i.kind), ['twoCards', 'twoCards']);
  assert.equal(s.card('a').codeByBase.makein, '');
  await s.upload(f, 'makein', { links: [{ id: 'a', line: 2, name: 'Стол' }] });
  assert.deepEqual([s.card('a').stock, s.card('b').stock], [5, 0]);
});

test('код уже у одной карточки: дубль с тем же названием чужую строку не берёт', async () => {
  const s = makeStand([card('a', 'Стол', { codeByBase: { makein: '1' } }), card('b', 'Стол', { stockByBase: { makein: 5 } })]);
  const r = await s.upload(makein([['Стол', 7, '1']], C), 'makein');
  assert.deepEqual([s.card('a').stock, s.card('b').stock], [7, 0]);
  assert.deepEqual([r.codeIssues[0].kind, r.codeIssues[0].other], ['taken', 'Стол']);
});

test('совпадение без пробелов: остаток даём, код — после подтверждения', async () => {
  const s = makeStand([card('a', 'Эко мангал R10')]);
  const r = await s.upload(makein([['Эко мангал R 10', 5, '1']], C), 'makein');
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.card('a').codeByBase.makein, '');
  assert.equal(r.codeIssues[0].kind, 'loose');
});

test('без кода: переименование видно до записи; связать, оставить или ничего', async () => {
  const mk = () => makeStand([card('a', 'Стол письменный Асыл', { stockByBase: { makein: 5 }, inBase: { makein: true } })]);
  const f = makein([['Стол письменный Асыл дуб', 7]]);

  let s = mk();
  const pre = await s.upload(f, 'makein', { dryRun: true });
  assert.equal(s.card('a').stock, 5, 'предпросмотр ничего не пишет');
  const sus = pre.renameSuspects[0];
  assert.deepEqual([sus.id, sus.stock, sus.cardStock], ['a', 7, 5]);

  const linked = await s.upload(f, 'makein', { links: [{ id: 'a', line: sus.line, name: sus.now }] });
  assert.equal(s.card('a').stock, 7);
  assert.equal(linked.newItems.length, 0);
  await s.upload(f, 'makein');
  assert.equal(s.card('a').stock, 7, 'следующая загрузка находит сама');

  s = mk();
  const kept = await s.upload(f, 'makein', { keepIds: ['a'] });
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.card('a').inBase.makein, true);
  assert.equal(kept.zeroed, 0);

  s = mk();
  await s.upload(f, 'makein');
  assert.equal(s.card('a').stock, 0, 'без решения — как раньше');
});

test('негодные решения не применяются и ничего не пишут', async () => {
  const s = makeStand([card('a', 'Стол', { stockByBase: { makein: 5 } }), card('b', 'Стул', { codeByBase: { makein: '1' } })]);
  const f = makein([['Парта', 7, '1'], ['Полка', 2, '2']], C);
  const bad = links => assert.rejects(s.upload(f, 'makein', { links }));
  await bad([{ id: 'a', line: 2, name: 'Другое имя' }]);
  await bad([{ id: 'a', line: 99, name: 'Парта' }]);
  await bad([{ id: 'zzz', line: 2, name: 'Парта' }]);
  await bad([{ id: 'a', line: 2, name: 'Парта' }]);                                   // код уже у «Стул»
  await bad([{ id: 'a', line: 3, name: 'Полка' }, { id: 'b', line: 3, name: 'Полка' }]);
  assert.equal(s.card('a').stock, 5);
  assert.equal(s.state.backups.length, 0);
});

test('откат возвращает коды; старый снимок без кодов их не трогает', async () => {
  const s = makeStand([card('a', 'Стол')]);
  const r = await s.upload(makein([['Стол', 5, '1']], C), 'makein');
  await s.restore(r.backupId);
  assert.equal(s.card('a').codeByBase.makein, '');
  assert.equal(s.card('a').stock, 0);
  s.card('a').codeByBase.makein = '1';
  const r2 = await s.upload(makein([['Стол', 6, '1']], C), 'makein');
  s.state.backups[1].items.forEach(i => { delete i.codeByBase; delete i.nameAckByBase; });
  await s.restore(r2.backupId);
  assert.equal(s.card('a').codeByBase.makein, '1');
});

test('трубы: геометрия, потом код; комплект считается по деталям', async () => {
  const s = makeStand([
    card('t', 'Труба круглая 25×0,9', { set: 'dayar-tutuk' }), card('x', 'Стол', { stockByBase: { makein: 5 } })]);
  await s.upload(tubes([['ПФ Труба Ф25*0,9мм', 100, 'Т1']], C), 'tubes');
  assert.deepEqual([s.card('t').stock, s.card('t').codeByBase.tubes], [100, 'Т1']);
  await s.upload(tubes([['Полуфабрикат особый', 120, 'Т1']], C), 'tubes');
  assert.equal(s.card('t').stock, 120);
  assert.equal(s.card('x').stock, 5, 'остальной каталог не тронут');

  const k = makeStand([card('p', 'Парта'), card('c', 'Стул'),
    card('k', 'Набор', { isKit: true, kitType: 'dependent', kitParts: [{ product: 'p', qty: 1 }, { product: 'c', qty: 2 }] })]);
  await k.upload(makein([['Парта', 10, '1'], ['Стул', 8, '2']], C), 'makein');
  assert.equal(k.card('k').stock, 4);
  assert.equal(k.card('k').codeByBase.makein, '');
});

// Отчёт «Остатки товаров» Matkasym с добавленным кодом, раскладка с фото от 23.12.2026
const photo = items => ({ rows: [
  ['Параметры:', 'Период: 24.12.2026 0:00:00', '', '', '', '', '', '', '', '', ''],
  ['', 'Список счетов ТМЦ: 1611; 1620; 1640', '', '', '', '', '', '', '', '', ''],
  ['Отбор:', 'Склад В списке "11. Склад  ГП Маткасым Ша...; 8. Склад сырья и комплект..."', '', '', '', '', '', '', '', '', ''],
  ['Код', 'Товар', 'Ед.изм', '11. Склад  ГП Маткасым Шаар', '', '', '', '8. Склад сырья и комплектующих', '', '', ''],
  ['', '', '', 'Остаток', 'Сумма', 'Минимальный остаток', 'Заявка', 'Остаток', 'Сумма', 'Минимальный остаток', 'Заявка'],
  ...items.map(([code, name, unit = '', gp = '', raw = '', min = '']) => [code, name, unit, gp, 100, min, 1, raw, 5, '', '']),
  ['', 'Итого', '', 9999, '', '', '', 9999, '', '', ''],
] });

test('отчёт с фото: «Код» первым, «Ед.изм» отдельно, у групп тоже есть код', async () => {
  const s = makeStand([card('d', 'Гладильная доска SAKURA'), card('m', 'Гладильная доска SANIRA (M)'), card('g', '02 Вешалки'),
    card('k', 'Локтевой дозатор 1,4'), card('p', 'Краска белая'), card('c', 'Кабель ВВГнг 3*1,5(медь)')]);
  const f = photo([
    ['Корпус0733', '0  К удалению/ устаревшие', '', '', 122],
    ['УУУУ675258', 'Кабель ВВГнг 3*1,5(медь)', 'м', '', 40],
    ['0000000005', '1 Готовая продукция/1640', '', 1876],
    ['0000008498', '02 Вешалки', '', 55],
    ['УУУУ675026', 'ХОУМ', '', 60],
    ['0000000048', '01 Гладильные доски', '', 20],
    ['000000118', '    Гладильная доска SAKURA', 'шт', 1, '', 3],
    ['000042613', 'Гладильная доска SANIRA (M)', 'шт', '1 200'],
    ['ууу042706', 'Локтевой дозатор 1,4', 'шт', 5],
    ['0000004157', 'Доска новая', 'шт', 2],
    ['0000000900', '2 КРАСКИ И РАСТВОРИТЕЛИ', '', 7, 7],
    ['0000006166', 'Краска белая', 'кг', '', 122],
  ]);
  const r = await s.upload(f, 'matkasym');
  const q = id => [s.card(id).stockByBase.matkasym, s.card(id).codeByBase.matkasym];
  assert.deepEqual(q('d'), [1, '000000118']);
  assert.deepEqual(q('m'), [1200, '000042613']);
  assert.deepEqual(q('k'), [5, 'ууу042706'], 'запятая в названии — не единица');
  assert.deepEqual(q('p'), [122, '0000006166'], 'краска — со склада сырья');
  assert.deepEqual(q('c'), [0, 'УУУУ675258'], 'сырьё остатком товара не считается');
  assert.deepEqual(q('g'), [0, ''], 'группа — не товар, хоть и с кодом');
  assert.equal(s.card('d').bufferByBase.matkasym, 3);
  assert.deepEqual(r.newItems.map(i => [i.name, i.code, i.isGroup]), [['Доска новая', '0000004157', false]]);
  assert.equal(s.sync.detectBaseFromBuffer(Buffer.from('')), 'matkasym');
  await assert.rejects(s.upload(f, 'makein'), /Matkasym/);

  // Переименовали в 1С — остаток на месте
  await s.upload(photo([['000000118', 'Доска гладильная Сакура', 'шт', 8]]), 'matkasym');
  assert.equal(s.card('d').stock, 8);
});

test('коды отличаются регистром, длиной или похожей латинской буквой — это разные коды', async () => {
  const codes = ['УУУУ675258', 'уууу675258', 'YYYY675258', '000000118', '0000000118', '118'];
  const s = makeStand(codes.map((c, i) => card('c' + i, 'Товар №' + i)));
  await s.upload(photo(codes.map((c, i) => [c, 'Товар №' + i, 'шт', i + 1])), 'matkasym');
  const r = await s.upload(photo(codes.map((c, i) => [c, 'Другое имя ' + 'абвгде'[i], 'шт', (i + 1) * 10])), 'matkasym');
  assert.deepEqual(codes.map((c, i) => s.card('c' + i).stock), [10, 20, 30, 40, 50, 60]);
  assert.equal(r.matchedBy.code, 6);
  assert.equal(r.codeIssues.length, 0);
});

// Та же раскладка с уровнями вложенности; unit=false — столбца «Ед.изм» нет
const nested = (items, unit = true) => {
  const f = photo(items.map(([, ...row]) => row));
  f.levels = [0, 0, 0, 0, 0, ...items.map(i => i[0]), 0];
  if (!unit) f.rows = f.rows.map(r => r.filter((_, c) => c !== 2));
  return f;
};
const tree = u => [
  [0, '01', '1 Готовая продукция/1640', '', 90],
  [1, '02', '02 Вешалки', '', 34],
  [2, '03', 'Вешалка NOVEL', u && 'шт', 30],
  [2, '04', 'Вешалка, 4 крючка', '', 4],                 // единицу не заполнили
  [1, '05', 'Пустая папка', '', ''],
  [0, '06', '2 КРАСКИ И РАСТВОРИТЕЛИ', '', 0, 50],
  [1, '07', 'Порошковые', '', 0, 20],
  [2, '08', 'Краска белая', u && 'кг', 0, 20],
  [1, '09', 'Растворитель', u && 'л', 0, 30],
  [0, '10', 'Кабель', u && 'м', 0, 77],
];

test('папки узнаются по вложенности: со столбцом «Ед.изм» и без него одинаково', async () => {
  for (const u of ['yes', '']) {
    const s = makeStand(['Вешалка NOVEL', 'Вешалка, 4 крючка', 'Краска белая', 'Растворитель', 'Кабель', '02 Вешалки', 'Порошковые'].map(n => card(n, n)));
    const r = await s.upload(nested(tree(u), !!u), 'matkasym');
    const q = n => [s.card(n).stockByBase.matkasym, s.card(n).codeByBase.matkasym];
    assert.deepEqual(q('Вешалка NOVEL'), [30, '03']);
    assert.deepEqual(q('Вешалка, 4 крючка'), [4, '04'], 'товар без единицы — всё равно товар');
    assert.deepEqual(q('Краска белая'), [20, '08'], 'краска во вложенной папке — со склада сырья');
    assert.deepEqual(q('Растворитель'), [30, '09'], 'и после вложенной папки тоже');
    assert.deepEqual(q('Кабель'), [0, '10'], 'папка с красками уже закончилась');
    assert.deepEqual([q('02 Вешалки'), q('Порошковые')], [[0, ''], [0, '']]);
    assert.equal(r.newItems.length, 0, 'ни папок, ни «Итого» среди новых');
    assert.equal(s.sync.detectBaseFromBuffer(Buffer.from('')), 'matkasym');
  }
});

test('уровней нет: решает «Ед.изм»; нет и её — отказ, ничего не записано', async () => {
  const s = makeStand([card('a', 'Вешалка NOVEL', { stockByBase: { matkasym: 9 } }), card('f', '02 Вешалки')]);
  const flat = u => { const f = nested(tree(u), !!u); delete f.levels; return f; };
  await s.upload(flat('yes'), 'matkasym');
  assert.deepEqual([s.card('a').stock, s.card('f').stock], [30, 0]);
  await assert.rejects(s.upload(flat(''), 'matkasym'), /Не отличить папки от товаров/);
  const deep = nested(tree('').map(([l, ...r]) => [l + 5, ...r]), false);
  await assert.rejects(s.upload(deep, 'matkasym'), /Не отличить папки от товаров/, 'глубже 7 уровней Excel не хранит');
  assert.equal(s.card('a').stock, 30);
});

// Код-число: value — как лежит в ячейке, shown — как видно на экране
const withText = (f, shown) => { f.text = clone(f.rows).map(r => r.map(String)); f.text.forEach(r => { if (shown[r[0]]) r[0] = shown[r[0]]; }); return f; };

test('код числом с форматом и код текстом: 0000000118 и 000000118 — разные товары', async () => {
  const s = makeStand([card('d', 'Гладильная доска SAKURA'), card('m', 'Гайка М8')]);
  const f = (n1, n2, q) => withText(photo([[118, n1, 'шт', q], ['000000118', n2, 'шт', q + 1]]), { 118: '0000000118' });
  await s.upload(f('Гайка М8', 'Гладильная доска SAKURA', 1), 'matkasym');
  assert.deepEqual([s.card('m').codeByBase.matkasym, s.card('d').codeByBase.matkasym], ['0000000118', '000000118']);
  const r = await s.upload(f('Гайка новая', 'Доска Сакура', 10), 'matkasym');
  assert.deepEqual([s.card('m').stock, s.card('d').stock, r.codeIssues.length], [10, 11, 0]);
  // формат ячейки пропал: 118 и 000000118 всё равно не сливаются
  const g = await s.upload(photo([[118, 'Гайка новая', 'шт', 20], ['000000118', 'Доска Сакура', 'шт', 21]]), 'matkasym');
  assert.deepEqual([s.card('m').stock, s.card('d').stock, g.codeIssues.length], [20, 21, 0]);
});

test('нули у кода пропали и вернулись: тот же товар, полный код сохраняется', async () => {
  const s = makeStand([card('a', 'Стол')]);
  await s.upload(photo([[6166, 'Стол', 'шт', 5]]), 'matkasym');                                    // без формата
  assert.equal(s.card('a').codeByBase.matkasym, '6166');
  let r = await s.upload(withText(photo([[6166, 'Стол', 'шт', 6]]), { 6166: '0000006166' }), 'matkasym');
  assert.deepEqual([s.card('a').stock, s.card('a').codeByBase.matkasym, r.codeIssues.length], [6, '0000006166', 0]);
  r = await s.upload(photo([[6166, 'Стол', 'шт', 7]]), 'matkasym');
  assert.deepEqual([s.card('a').stock, s.card('a').codeByBase.matkasym, r.codeIssues.length], [7, '0000006166', 0]);
});

test('код совпал только без нулей, а название другое: не обнуляем и не связываем сами', async () => {
  const s = makeStand([card('d', 'Гладильная доска', { codeByBase: { matkasym: '000000118' }, stockByBase: { matkasym: 4 }, inBase: { matkasym: true } })]);
  const f = photo([[118, 'Гайка М8', 'шт', 900]]);
  const r = await s.upload(f, 'matkasym');
  assert.deepEqual([s.card('d').stock, s.card('d').codeByBase.matkasym], [4, '000000118']);
  assert.deepEqual(r.codeIssues.map(i => [i.kind, i.rows[0].code]), [['zeros', '118']]);
  assert.equal(r.newItems.length, 0);
  await s.upload(f, 'matkasym', { links: [{ id: 'd', line: r.codeIssues[0].rows[0].line, name: 'Гайка М8' }] });
  assert.deepEqual([s.card('d').stock, s.card('d').codeByBase.matkasym], [900, '000000118']);
});

test('«Код» первым столбцом в остальных базах', async () => {
  for (const [make, base] of [[makein, 'makein'], [qtop, 'qtop'], [tubes, 'tubes']]) {
    const nm = base === 'tubes' ? 'ПФ Труба Ф25*0,9мм' : 'Стол, большой';
    const s = makeStand([card('a', nm, { set: 'dayar-tutuk' })]);
    const swap = f => ({ rows: f.rows.map(([n, c, ...rest]) => [c, n, ...rest]) });
    await s.upload(swap(make([[nm, 5, '0007']], C)), base);
    assert.deepEqual([s.card('a').stockByBase[base], s.card('a').codeByBase[base]], [5, '0007'], base);
  }
});

test('прайс: цена находится по коду, повтор кода не решает', () => {
  const rows = [['Номенклатура', 'Код', 'Розничная KGS'], ['Парта, шт', '1', 100], ['А, шт', '2', 5], ['Б, шт', '2', 6]];
  const r = parsePriceRows(rows, 'retail', normName);
  assert.equal(r.priceByCode.get('1'), 100);
  assert.equal(r.priceByCode.has('2'), false);
  assert.equal(r.priceMap.get('парта'), 100);
});

test('шапка: «Код» и «Артикул» не путаются, «Код ТН ВЭД» — не код', () => {
  assert.equal(findCodeColumn([['Товар', 'Код ТН ВЭД', 'Номенклатура.Код']]), 2);
  assert.equal(findCodeColumn([['Товар', 'Артикул'], ['', 'Код']]), 1);
  assert.equal(findSkuColumn([['Товар', 'Код', 'Артикул']]), 2);
  assert.equal(findSkuColumn([['Товар', 'Код']]), -1);
});
