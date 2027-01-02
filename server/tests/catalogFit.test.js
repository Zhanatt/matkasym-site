// Отбор товаров в PDF-каталог: client/src/utils/catalogFit.mjs.
// С 02.01.2027 каталог HOME собирается без оглядки на склад: всё с фото, кроме
// «Не в PDF». Остальные бренды — по остатку и галочке «Под заказ», как раньше.
// Запуск: node --test server/tests/catalogFit.test.js (пакеты не нужны)
const test   = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../../client/src/utils/catalogFit.mjs');
const PHOTO = ['https://media.matkasym.com/img/products/x/full.jpg'];

test('HOME: товар без остатка с фото идёт в каталог', async () => {
  const { fitsCatalog } = await load();
  assert.equal(fitsCatalog({ brand: 'matkasym-home', images: PHOTO, stock: 0, inStock: false }), true);
});

test('HOME: «Не в PDF» убирает товар, есть он на складе или нет', async () => {
  const { fitsCatalog } = await load();
  assert.equal(fitsCatalog({ brand: 'matkasym-home', images: PHOTO, stock: 0, hideInPdf: true }), false);
  assert.equal(fitsCatalog({ brand: 'matkasym-home', images: PHOTO, stock: 40, hideInPdf: true }), false);
});

test('HOME: без фото, деталь комплекта и тестовая продажа не печатаются', async () => {
  const { fitsCatalog } = await load();
  assert.equal(fitsCatalog({ brand: 'matkasym-home', images: [], stock: 5 }), false);
  assert.equal(fitsCatalog({ brand: 'matkasym-home', images: PHOTO, stock: 5, productStatus: 'kit_part' }), false);
  assert.equal(fitsCatalog({ brand: 'matkasym-home', images: PHOTO, stock: 5, productStatus: 'test_sale' }), false);
});

test('SHAAR и другие бренды: по-прежнему нужен остаток или «Под заказ»', async () => {
  const { fitsCatalog } = await load();
  assert.equal(fitsCatalog({ brand: 'matkasym-shaar', images: PHOTO, stock: 0 }), false);
  assert.equal(fitsCatalog({ brand: 'matkasym-shaar', images: PHOTO, stock: 3 }), true);
  assert.equal(fitsCatalog({ brand: 'matkasym-shaar', images: PHOTO, stock: 0, isOnOrder: true }), true);
});

test('catalogPrint.js берёт фильтр отсюда, а не держит свою копию', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../client/src/pages/admin/catalogPrint.js'), 'utf8');
  assert.match(src, /export \{ fitsCatalog \} from '\.\.\/\.\.\/utils\/catalogFit\.mjs'/);
  assert.doesNotMatch(src, /const fitsCatalog\s*=/);
});
