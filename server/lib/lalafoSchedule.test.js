// node lib/lalafoSchedule.test.js
const assert = require('assert');
const S = require('./lalafoSchedule');

const base = { enabled: true, windowStart: '09:00', windowEnd: '19:00', perDay: 10, intervalMin: null };
assert.strictEqual(S.recommendedInterval(base), 66);              // 600 мин / 9
assert.strictEqual(S.fitsPerDay(base), 10);
assert.strictEqual(S.fitsPerDay({ ...base, intervalMin: 90 }), 7);
assert.strictEqual(S.recommendedInterval({ ...base, perDay: 1 }), 600);

// Бишкек = UTC+6: 10:00 по Бишкеку = 04:00 UTC
const at = (h, m = 0) => new Date(Date.UTC(2026, 11, 29, h - 6, m));
assert.strictEqual(S.canSendNow(base, { sentToday: 0 }, at(10)).ok, true);
assert.strictEqual(S.canSendNow(base, { sentToday: 0 }, at(8)).ok, false);
assert.strictEqual(+S.canSendNow(base, { sentToday: 0 }, at(8)).nextAt, +at(9));
assert.strictEqual(S.canSendNow(base, { sentToday: 0 }, at(19)).ok, false);
assert.strictEqual(S.canSendNow(base, { sentToday: 10 }, at(12)).ok, false);
assert.strictEqual(S.canSendNow({ ...base, enabled: false }, { sentToday: 0 }, at(12)).ok, false);
const r = S.canSendNow(base, { sentToday: 1, lastSentAt: at(10) }, at(10, 30));
assert.strictEqual(r.ok, false); assert.strictEqual(+r.nextAt, +at(11, 6));
assert.strictEqual(S.canSendNow(base, { sentToday: 1, lastSentAt: at(10) }, at(11, 7)).ok, true);
// интервал вылезает за окно — завтра
assert.strictEqual(+S.canSendNow(base, { sentToday: 9, lastSentAt: at(18, 30) }, at(18, 40)).nextAt, +at(33));

const limits = [{ group: 'Дом и сад' }, { group: 'Хозтовары' }];
assert.strictEqual(S.limitGroupFor('Дом и сад › Хозтовары › Вёдра', limits), 'Хозтовары');
assert.strictEqual(S.limitGroupFor('Дом и сад › Посуда', limits), 'Дом и сад');
assert.strictEqual(S.limitGroupFor('Транспорт', limits), '');
console.log('lalafoSchedule: ok');
