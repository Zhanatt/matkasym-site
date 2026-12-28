const { test } = require('node:test');
const assert = require('node:assert');
const { cleanHook, hookFrom, isLeaked } = require('../lib/bitrixHook');

const base = 'https://primer.bitrix24.kz/rest/1/vydumannyjkod/';

test('адрес вебхука узнаём, как бы его ни скопировали', () => {
  for (const v of [base, base.slice(0, -1), ` ${base}\n`, `"${base}"`, `${base}profile.json`, `${base}crm.deal.list.json?start=0`]) assert.equal(cleanHook(v), base);
});

test('чужое и пустое не берём', () => {
  for (const v of ['', undefined, null, 'vydumannyjkod', 'http://primer.bitrix24.kz/rest/1/kod/', 'https://primer.example.com/rest/1/kod/', 'https://primer.bitrix24.kz/crm/']) assert.equal(cleanHook(v), '');
});

test('ключ не попадает в журнал, даже если переменная заполнена неверно', () => {
  const said = [], log = console.error;
  console.error = (...a) => said.push(a.join(' '));
  process.env.PROBA_WEBHOOK = 'sekretnyjkod';
  try { assert.equal(hookFrom('PROBA_WEBHOOK'), ''); } finally { console.error = log; delete process.env.PROBA_WEBHOOK; }
  assert.equal(said.length, 1);
  assert.ok(!said[0].includes('sekretnyjkod'));
});

test('без ключа — понятная ошибка, а не запрос в никуда; самого ключа в коде больше нет', async () => {
  const was = process.env.BITRIX_WEBHOOK; delete process.env.BITRIX_WEBHOOK; delete require.cache[require.resolve('../utils/bitrix24')];
  try { const b24 = require('../utils/bitrix24'); await assert.rejects(b24.call('crm.lead.list'), /не задана/); await assert.rejects(b24.count('crm.lead.list'), /не задана/); }
  finally { if (was) process.env.BITRIX_WEBHOOK = was; delete require.cache[require.resolve('../utils/bitrix24')]; }
  assert.ok(!/bitrix24\.\w+\/rest\//.test(require('node:fs').readFileSync(require.resolve('../utils/bitrix24'), 'utf8')));
  assert.equal(isLeaked(base), false); assert.equal(isLeaked(''), false);
});
