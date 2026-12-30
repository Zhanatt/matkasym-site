// Отпечаток PDF-каталога сета: node --test server/tests/catalogFingerprint.test.js
const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const { fingerprint } = require('../lib/catalogFiles');

let rows, projection;
const cursor = { project(p) { projection = p; return this; }, sort() { return this; }, toArray: async () => rows };
Object.defineProperty(mongoose.connection, 'db', { value: { collection: () => ({ find: () => cursor }) } });
const fp = async extra => { rows = [{ _id: '1', name: 'Урна', price: 7000, ...extra }]; return fingerprint('set:0-tashtandy'); };

test('зачёркнутая цена меняет отпечаток — каталог пересоберётся', async () => {
  const plain = await fp({});
  const sale = await fp({ priceStrike: 9500 });
  assert.equal(projection.priceStrike, 1);
  assert.notEqual(sale, plain);
  assert.notEqual(await fp({ priceStrike: 9000 }), sale);
});

test('пустая зачёркнутая цена отпечаток не меняет', async () => {
  const plain = await fp({});
  assert.equal(await fp({ priceStrike: 0 }), plain);
  assert.equal(await fp({ priceStrike: null }), plain);
});
