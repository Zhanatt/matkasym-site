// Зачёркнутая цена в PDF-каталогах SHAAR: node --test server/tests/saleTag.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { saleTag, rowPrice, money, tag } = require('../lib/catalogLayout');

test('старая цена печатается, только если она больше нынешней', () => {
  assert.match(saleTag(7000, 9500), /<s class="sale-was">9.500 сом<\/s>.*7.000 сом/);
  assert.match(rowPrice(7000, 9500), /<s class="sale-was was-in">9.500 сом<\/s><span class="now-in">7.000 сом</);
  for (const [n, was] of [[7000, 0], [7000, undefined], [7000, 7000], [7000, 6000], [0, 9500], [undefined, 9500]]) {
    assert.equal(saleTag(n, was), tag(n));
    assert.equal(rowPrice(n, was), money(n));
  }
});

// BEKEM TOSMO не в списке: в нём все цены «индивидуальный»
test('каждый каталог сета с ценами читает priceStrike', () => {
  for (const s of ['0-tastandy', 'uzak-koldon', 'mazza-seyil', 'onoy-sakta', 'bilim-kelechek', 'bekem-fasad', 'kooz-koopsuzduk'])
    assert.match(fs.readFileSync(path.join(__dirname, `../scripts/build-${s}-catalog.js`), 'utf8'), /priceStrike/, s);
});
