const { test } = require('node:test');
const assert = require('node:assert');
const { codeOf, parseCode, codeFromChat, dealFields, channelOf } = require('../lib/leadCode');

test('код собирается из бренда, канала и артикула', () => {
  assert.equal(codeOf({ channel: 'st', ref: 152 }), '#ST-152');
  assert.equal(codeOf({ brand: 'matkasym-shaar', channel: 'AD', ref: '7' }), '#AD-7');
  assert.equal(codeOf({ channel: 'po', sku: ' K 12 ' }), '#PO-K12');
});

test('без канала или артикула кода нет', () => {
  assert.equal(codeOf({ brand: 'matkasym-home', channel: 'xx', sku: '1' }), '');
  assert.equal(codeOf({ brand: 'matkasym-home', channel: 'st', sku: '' }), '');
  assert.equal(channelOf('Bio'), 'BIO');
  assert.equal(channelOf(undefined), null);
});

test('код находится в тексте, как его ни пришлёт клиент', () => {
  const want = { code: '#H-ST-1234', page: 'H', channel: 'ST', ref: '1234' };
  for (const t of ['Хочу заказать: Полка Lion 4\n\n#H-ST-1234', '#h-st-1234.', 'вот (#H-ST-1234) ок', 'Баасы канча? #H-ST-1234!']) assert.deepEqual(parseCode(t), want);
  assert.equal(parseCode('#S-AD-MS-07: сколько?').ref, 'MS-07');   // старый код с артикулом
  assert.deepEqual(parseCode('Саламатсызбы! #ST-152'), { code: '#ST-152', page: '', channel: 'ST', ref: '152' });
  assert.equal(parseCode('Саламатсызбы! #K-ST-152').page, 'K');
});

test('старые метки узнаём, чужой текст — нет', () => {
  assert.deepEqual(parseCode('Хочу заказать: стол\n\n#inst_matrix'), { old: true, platform: 'instagram' });
  assert.equal(parseCode('Баасы канча?'), null);
  assert.equal(parseCode('#X-ST-1'), null);
  assert.equal(parseCode(''), null);
});

test('в чате берём код клиента: Wazzup шлёт его системным сообщением, ответы менеджера пропускаем', () => {
  const chat = { messages: [
    { id: 4, text: 'Исходящее сообщение, автор Айгерим: смотрите #H-AD-99', sys: true },
    { id: 2, text: 'Хочу заказать #inst_matrix', sys: true },
    { id: 5, text: 'Хочу заказать: Полка\n\n#S-ST-42', sys: true },
  ] };
  assert.equal(codeFromChat(chat).code, '#S-ST-42');
  assert.deepEqual(codeFromChat({ messages: [{ id: 1, text: '#tg_matrix', sys: false }] }), { old: true, platform: 'telegram' });
  assert.equal(codeFromChat({ messages: [], comments: [{ ID: 1, COMMENT: 'Клиент: #K-PO-KZ-PK' }] }).code, '#K-PO-KZ-PK');
  assert.equal(codeFromChat({ messages: [] }), null);
  assert.equal(codeFromChat(null), null);
});

test('поля сделки: UTM и описание источника, «Источник» не трогаем', () => {
  const f = dealFields(parseCode('#K-ST-RZ1'), 'Резка металла');
  assert.deepEqual(f, { UTM_SOURCE: 'instagram', UTM_MEDIUM: 'stories', UTM_CAMPAIGN: 'kyzmat', UTM_CONTENT: 'RZ1', SOURCE_DESCRIPTION: 'Сторис KYZMAT · Резка металла (#K-ST-RZ1)' });
  assert.ok(!('SOURCE_ID' in f));
  assert.equal(dealFields(parseCode('#H-TG-1')).SOURCE_DESCRIPTION, 'Telegram HOME (#H-TG-1)');
  // Новый код без буквы: страницу ставит leadSource по товару; без товара — только канал
  assert.equal(dealFields(parseCode('#ST-152')).SOURCE_DESCRIPTION, 'Сторис (#ST-152)');
  assert.equal(dealFields({ ...parseCode('#ST-152'), page: 'S' }, 'Парта').SOURCE_DESCRIPTION, 'Сторис SHAAR · Парта (#ST-152)');
});
