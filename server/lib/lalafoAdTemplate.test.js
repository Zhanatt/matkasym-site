const assert = require('assert');
const { lalafoAdText, titleLine } = require('./lalafoAdTemplate');
const t = lalafoAdText({
  name: 'Пластиковый мусорный бак VASCHOK 2 от MATKASYM',
  dimensions: '240 л',
  specs: [{ key: 'Объём', value: '240 л' }, { key: 'Нагрузка', value: '96 кг' }, { key: 'Цвет', value: '' }],
  description: 'Звоните +996 555 123 456, сайт https://x.kg. Прочный корпус.',
  tags: ['Дворы', 'Офисы'],
}, { footer: 'Производитель MATKASYM, Бишкек.' });
const lines = t.split('\n');
assert.ok(lines[0].length <= 70, 'заголовок не длиннее 70');
assert.ok(!/\d{3}\s?\d{3}\s?\d{3}/.test(t), 'нет телефона');
assert.ok(!/https?:/.test(t), 'нет ссылок');
assert.ok(t.includes('Характеристики:\n- Объём: 240 л\n- Нагрузка: 96 кг'));
assert.ok(!t.includes('Цвет'), 'пустые характеристики убраны');
assert.ok(t.includes('Где подойдёт:\n- Дворы\n- Офисы'));
assert.ok(t.endsWith('Производитель MATKASYM, Бишкек.'));
assert.strictEqual(titleLine('Пластиковый мусорный бак VASCHOK 2 от MATKASYM - Объем: 240 литров -'), 'Пластиковый мусорный бак VASCHOK 2 от MATKASYM - Объем: 240 литров');
console.log('ok');
