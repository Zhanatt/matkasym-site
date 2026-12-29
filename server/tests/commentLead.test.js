const { test } = require('node:test');
const assert = require('node:assert');
const { norm, buildIndex, conflicts, classify, parseEntity, dealOfChat, kindOfMid, fillReply, isNoise } = require('../lib/commentLead');
const { decide, newStage } = require('../lib/commentBot');

const lion = { _id: 'a1', codeWords: ['Lion 4'] };
const lionShort = { _id: 'a2', codeWords: ['Lion'] };
const taza = { _id: 'b1', codeWords: ['Таза Кийим', 'taza kiyim'] };
const index = buildIndex([lion, lionShort, taza]);

test('текст сводится к простому виду', () => {
  assert.equal(norm('  ТАЗА  кийим!!! 🔥'), 'таза кийим');
  assert.equal(norm('Үй ҢӨ ёлка'), 'уй но елка');
  assert.equal(norm('Тaзa'), 'таза');                  // латинские «a» внутри русского слова
  assert.equal(norm('Lion 4'), 'lion 4');
});

test('кодовое слово находится целиком, длинное важнее короткого', () => {
  assert.equal(classify('Lion 4 керек', index).product, lion);
  assert.equal(classify('мне lion', index).product, lionShort);
  assert.equal(classify('ТАЗА КИЙИМ😍', index).product, taza);
  assert.equal(classify('lionel', index).kind, 'none');  // кусок другого слова — не кодовое слово
});

test('плюс, мусор и пустое', () => {
  assert.equal(classify('+', index).kind, 'plus');
  assert.equal(classify(' +++ 🔥', index).kind, 'plus');
  assert.equal(classify('1+1', index).kind, 'none');
  assert.equal(classify('Жумуш барбы?', index).kind, 'noise');
  assert.equal(classify('звоните 0 501 111 726', index).kind, 'noise');
  assert.equal(isNoise('купить права'), true);
  assert.equal(classify('красиво', index).kind, 'none');
  assert.equal(classify('', index).kind, 'none');
});

test('одно слово у двух карточек видно', () => {
  assert.deepEqual(conflicts([lion, { _id: 'c', codeWords: ['LION 4 '] }, taza]), [{ word: 'lion 4', products: ['a1', 'c'] }]);
  assert.deepEqual(conflicts([lion, taza]), []);
});

test('чат линии: Instagram ID, сделка, комментарий или Direct', () => {
  assert.deepEqual(parseEntity('fbinstagramdirect|35|1693990171795324|123'), { connector: 'fbinstagramdirect', config: '35', igsid: '1693990171795324', user: '123' });
  assert.equal(parseEntity('chat5'), null);
  assert.equal(dealOfChat('Y|DEAL|4521|N|N|0'), '4521');
  assert.equal(dealOfChat('Y|DEAL|0|N'), '');
  assert.equal(dealOfChat(''), '');
  assert.equal(kindOfMid('18034567890123456'), 'comment');
  assert.equal(kindOfMid('aWdfZAG06...base64=='), 'direct');
  assert.equal(kindOfMid(''), '');
});

test('текст ответа', () => {
  assert.equal(fillReply('Сиз «{товар}» сурадыңыз. Баасы: {цена}', { name: 'Lion 4', price: '2 900 с' }), 'Сиз «Lion 4» сурадыңыз. Баасы: 2 900 с');
});

test('этап «Новое обращение» в любой воронке', () => {
  assert.equal(newStage('0'), 'NEW');
  assert.equal(newStage(15), 'C15:NEW');
});

const ent = 'fbinstagramdirect|35|1693990171795324|123';
test('комментарий с кодовым словом — ответ в Direct, без сделки сейчас', async () => {
  const l = await decide({ chatId: 7, entityId: ent, text: 'Lion 4', mid: '18034567890123456', index });
  assert.equal(l.source, 'comment'); assert.equal(l.action, 'reply'); assert.equal(l.kind, 'code'); assert.equal(l.needDeal, false);
  assert.equal(l.igsid, '1693990171795324');
});

test('комментарий без кодового слова закрывается', async () => {
  const l = await decide({ chatId: 7, entityId: ent, text: 'красиво', mid: '18034567890123456', index });
  assert.equal(l.action, 'finish');
});

test('Direct: оператору; кодовое слово или недавний комментарий — сделку отметить', async () => {
  const plain = await decide({ chatId: 8, entityId: ent, text: 'здравствуйте', mid: 'aWdfZAG06x', index });
  assert.equal(plain.action, 'operator'); assert.equal(plain.needDeal, false);
  const code = await decide({ chatId: 8, entityId: ent, text: 'таза кийим бар?', mid: 'aWdfZAG06x', index });
  assert.equal(code.needDeal, true); assert.equal(code.product, 'b1');
  const after = await decide({ chatId: 8, entityId: ent, text: 'канча турат?', mid: 'aWdfZAG06x', index, recentComment: { word: 'lion 4', product: 'a1' } });
  assert.equal(after.kind, 'fromComment'); assert.equal(after.needDeal, true); assert.equal(after.product, 'a1');
});

test('не поняли, откуда чат, — как Direct: оператору', async () => {
  const l = await decide({ chatId: 9, entityId: ent, text: 'Lion 4', mid: '', index });
  assert.equal(l.source, 'unknown'); assert.equal(l.action, 'operator');
});
