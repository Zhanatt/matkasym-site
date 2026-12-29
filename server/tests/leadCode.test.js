const { test } = require('node:test');
const assert = require('node:assert');
const { codeOf, parseCode, codeFromChat, dealFields, channelOf } = require('../lib/leadCode');

test('код собирается из бренда, канала и артикула', () => {
  assert.equal(codeOf({ brand: 'matkasym-home', channel: 'st', sku: '1234' }), '#H-ST-1234');
  assert.equal(codeOf({ brand: 'matkasym-shaar', channel: 'AD', sku: 'MS-07' }), '#S-AD-MS-07');
  assert.equal(codeOf({ brand: 'matkasym-kyzmat', channel: 'po', sku: ' K 12 ' }), '#K-PO-K12');
  assert.equal(codeOf({ brand: 'matkasym-home', page: 'K', channel: 'bio', sku: '5' }), '#K-BIO-5');
  assert.equal(codeOf({ brand: 'chuzhoj', channel: 'tg', sku: '9' }), '#H-TG-9');
  assert.equal(codeOf({ brand: 'matkasym-shaar', channel: 'st', ref: 152 }), '#S-ST-152');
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
  assert.equal(parseCode('Саламатсызбы! #K-ST-152').ref, '152');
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
});
