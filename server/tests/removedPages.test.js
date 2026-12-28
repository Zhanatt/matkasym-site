/**
 * Убранные страницы: «Поступления товаров» и «Фронтмены и дизайнеры» (28.12.2026).
 * Без базы и пакетов: node --test server/tests/removedPages.test.js
 */
const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const path   = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const walk = dir => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(jsx?|mjs)$/.test(e.name) ? [`${dir}/${e.name}`] : []);
const live = [...walk('client/src'), ...['routes', 'lib', 'middleware'].flatMap(d => walk(`server/${d}`)), 'server/index.js'];

test('ни экран, ни сервер убранных страниц не зовут', () => {
  for (const f of live) {
    const s = read(f);
    assert.doesNotMatch(s, /product-launches|product-requests|pending-receive-count|\/admin\/feedback|get\('\/f(eedback|rontmen)/, f);
    if (f !== 'client/src/AdminRoutes.jsx') assert.doesNotMatch(s, /admin\/pending-receive/, f);
  }
});

test('старые адреса ведут на живые страницы', () => {
  const s = read('client/src/AdminRoutes.jsx');
  assert.match(s, /path="pending-receive" element=\{<SupplyHome \/>\}/);
  for (const p of ['sets/frontmen', 'frontmen']) assert.ok(s.includes(`path="${p}" element={<Navigate to="/admin/sets" replace />}`), p);
});

test('«Склад» открывает каждой роли вкладку, на которую у неё есть право', async () => {
  const src = read('client/src/constants/roles.js');
  const { ADMIN_ROLES, supplyHome } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
  const editors = read('server/middleware/auth.js').match(/exports\.editor = [\s\S]*?\[(.*?)\]/)[1].match(/\w+/g);
  for (const r of ADMIN_ROLES) assert.equal(supplyHome(r), editors.includes(r) ? '/admin/receive-alerts' : '/admin/out-of-stock', r);
});

test('права людей от записей о закреплении за сетами не зависят', () => {
  for (const f of live) assert.doesNotMatch(read(f), /models\/Frontman|\bFrontman\./, f);
});

test('покупатели по-прежнему не видят товары, ждущие приёмки', () => {
  assert.match(read('server/routes/admin.js'), /filter\.pendingReceive = \{ \$ne: true \}/);
  assert.match(read('server/lib/catalogFiles.js'), /pendingReceive: \{ \$ne: true \}/);
});
