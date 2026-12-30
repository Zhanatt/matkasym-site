// Картинки справочника 1С: скрипт шлёт только новые и изменённые, сайт кладёт их в R2 и забывает пропавшие.
// Запуск: node --test server/tests/stockPhotos.test.js
const test   = require('node:test');
const assert = require('node:assert/strict');
const { runScript } = require('./fake1c');
const photos = require('../lib/stockPhotos');

const GP = '11. Склад ГП';
const item = (code, name, path = ['3 КРЕПЕЖИ и КЛЮЧИ']) => ({ code, name, path, qty: { [GP]: 3 }, price: {} });
const PHOTOS = { field: 'ОсновноеИзображение', catalog: 'Справочник.ХранилищеДополнительнойИнформации', old: true,
  files: { 'Урна F1': { ext: 'jpg', size: 100, bytes: 'JPEG-F1' }, 'Урна F2': { ext: 'png', size: 200, bytes: 'PNG-F2', ver: 'v7' }, 'Вешалка NOVEL': { ext: 'jpg', size: 300 } } };
const world = (p = PHOTOS) => ({ items: [item('1', 'Урна F1'), item('2', 'Урна F2'), item('3', 'Урна F3'), item('4', 'Вешалка NOVEL', ['Вешалки'])], prices: { types: {} }, photos: p });

function exchange(mode, { need = '0,1', p, photoSite, settings } = {}) {
  const hits = [];
  const r = runScript({ mode, world: world(p), settings, site: q => {
    hits.push(q);
    if (/\/photos\/plan$/.test(q.url)) return photoSite ? photoSite(q) : { status: 200, headers: { 'X-Feed-Status': 'photos' }, body: `${need}\nКартинок в 1С: 2, прислать: ${need.split(',').filter(Boolean).length}` };
    if (/\/photos$/.test(q.url)) { const n = JSON.parse(q.body).photos.length; return { status: 200, headers: { 'X-Feed-Status': 'photos' }, body: `${n}\nСохранено картинок: ${n}` }; }
    return { status: 200, headers: { 'X-Feed-Status': 'applied' }, body: 'Остатки приняты' };
  } });
  return { ...r, hits };
}

test('при отправке скрипт шлёт картинки только папок крепежа, список целиком, а сами — только те, что просит сайт, base64 без переносов', () => {
  const r = exchange('send');
  assert.equal(r.code, 0);
  const plan = r.hits.find(h => /\/photos\/plan$/.test(h.url));
  assert.equal(plan.headers['x-feed-key'], 'k');
  assert.deepEqual(JSON.parse(plan.body).have, [['1', 'Урна F1', 'uid-1:v1'], ['2', 'Урна F2', 'uid-2:v7']]);
  const sent = JSON.parse(r.hits.find(h => /\/photos$/.test(h.url)).body).photos;
  assert.deepEqual(sent.map(x => x.slice(0, 4)), [['1', 'Урна F1', 'uid-1:v1', 'jpg'], ['2', 'Урна F2', 'uid-2:v7', 'png']]);
  assert.equal(Buffer.from(sent[1][4], 'base64').toString(), 'PNG-F2');
  assert.doesNotMatch(sent[0][4], /\s/);
  assert.match(r.out, /Картинки \(папки: крепеж\): Картинок в 1С: 2, прислать: 2\. Отправлено картинок: 2, сайт сохранил: 2/);
  // Строка в настройках меняет папки
  const all = exchange('send', { settings: { 'Картинки из папок': 'крепеж; вешалки' } });
  assert.deepEqual(JSON.parse(all.hits.find(h => /\/photos\/plan$/.test(h.url)).body).have.map(x => x[1]), ['Урна F1', 'Урна F2', 'Вешалка NOVEL']);
  // Остатки ушли раньше картинок
  assert.match(r.hits[0].url, /\/api\/stock-feed\/matkasym$/);
});

test('сайт просит одну — шлёт одну; ничего не просит — ничего не шлёт', () => {
  const one = exchange('send', { need: '1' });
  assert.deepEqual(JSON.parse(one.hits.find(h => /\/photos$/.test(h.url)).body).photos.map(x => x[1]), ['Урна F2']);
  const none = exchange('send', { need: '' });
  assert.equal(none.hits.filter(h => /\/photos$/.test(h.url)).length, 0);
  assert.match(none.out, /Отправлено картинок: 0/);
});

test('пробная отправка картинки не шлёт; старая версия сайта и старая платформа остаткам не мешают', () => {
  const t = exchange('try');
  assert.equal(t.hits.filter(h => /photos/.test(h.url)).length, 0);
  assert.match(t.out, /Картинки уходят только при отправке/);
  const old = exchange('send', { photoSite: () => ({ status: 404, headers: {}, body: 'Not found' }) });
  assert.equal(old.code, 0);
  assert.match(old.out, /Картинки не отправлены, остаткам и ценам это не мешает: сайт картинки пока не принимает \(код 404\)/);
  // Без ВерсияДанных в запросе — версия по ссылке
  const nv = exchange('send', { p: { ...PHOTOS, noVersion: true } });
  assert.deepEqual(JSON.parse(nv.hits.find(h => /\/photos\/plan$/.test(h.url)).body).have.map(x => x[2]), ['uid-1', 'uid-2']);
});

// ── Сайт ────────────────────────────────────────────────────────────────────

function fakeModel() {
  const rows = [];
  let id = 0;
  const match = (r, q) => Object.entries(q).every(([k, v]) => (v && typeof v === 'object' && '$ne' in v ? r[k] !== v.$ne : v && typeof v === 'object' && '$in' in v ? v.$in.includes(r[k]) : r[k] === v));
  return { rows,
    find: q => ({ lean: async () => rows.filter(r => match(r, q)).map(r => ({ ...r })) }),
    deleteMany: async q => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], q)) rows.splice(i, 1); },
    updateOne: async (q, { $set }) => { const r = rows.find(x => match(x, q)); if (r) Object.assign(r, $set); else rows.push({ _id: ++id, ...q, ...$set }); },
  };
}

test('сайт просит новые и изменённые, забывает пропавшие, сохраняет картинки; не картинку второй раз не просит', async () => {
  const Photo = fakeModel();
  const saved = [];
  const saveImage = async (buf, o) => { if (buf.toString() === 'BAD') throw new Error('Input buffer contains unsupported image format'); saved.push([buf.toString(), o.folder]); return `https://media.test/img/1c/${saved.length}/full.jpg`; };
  const b64 = t => Buffer.from(t).toString('base64');

  let p = await photos.plan('matkasym', { have: [['1', 'A', 'u1:v1'], ['2', 'B', 'u2:v1'], ['3', 'C', 'u3:v1']] }, { Photo });
  assert.deepEqual(p.need, [0, 1, 2]);
  const r = await photos.accept('matkasym', { photos: [['1', 'A', 'u1:v1', 'jpg', b64('IMG-A')], ['2', 'B', 'u2:v1', 'jpg', b64('BAD')], ['3', 'C', 'u3:v1', 'png', b64('IMG-C')]] }, { Photo, saveImage });
  assert.equal(r.saved, 2);
  assert.match(r.failed[0], /^B: Input buffer/);
  assert.deepEqual(saved, [['IMG-A', '1c'], ['IMG-C', '1c']]);
  assert.deepEqual(await photos.urls('matkasym', { Photo }), { '1|A': 'https://media.test/img/1c/1/full.jpg', '3|C': 'https://media.test/img/1c/2/full.jpg' });

  // C заменили в 1С, B — та же (не картинка, не просим), A удалили из 1С
  p = await photos.plan('matkasym', { have: [['2', 'B', 'u2:v1'], ['3', 'C', 'u3:v2']] }, { Photo });
  assert.deepEqual(p.need, [1]);
  assert.equal(p.gone, 1);
  assert.deepEqual(Object.keys(await photos.urls('matkasym', { Photo })), ['3|C']);

  await assert.rejects(photos.plan('makein', { have: [] }, { Photo }), /только для Matkasym/);
  await assert.rejects(photos.plan('matkasym', { have: [['1']] }, { Photo }), /испорчен/);
});

test('старые неудачи просим ещё раз, когда сайт научился новому формату', async () => {
  const Photo = fakeModel();
  Photo.rows.push({ _id: 1, base: 'matkasym', code: '9', name: 'Винт', ver: 'u9:v1', url: '', error: 'Input buffer contains unsupported image format' });   // до BMP, без dec
  Photo.rows.push({ _id: 2, base: 'matkasym', code: '8', name: 'Гайка', ver: 'u8:v1', url: '', error: 'формат WMF', dec: photos.DECODER });
  const p = await photos.plan('matkasym', { have: [['9', 'Винт', 'u9:v1'], ['8', 'Гайка', 'u8:v1']] }, { Photo });
  assert.deepEqual(p.need, [0]);
});

// ── Форматы, которые sharp сам не читает ────────────────────────────────────

const { decodeBmp, formatOf, readable } = require('../lib/imageFormats');

function bmp24(w, h, px, { topDown = false } = {}) {   // px(x, y) → [r, g, b]
  const stride = Math.floor((w * 24 + 31) / 32) * 4, size = 54 + stride * h, b = Buffer.alloc(size);
  b.write('BM', 0, 'latin1'); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(topDown ? -h : h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, bl] = px(x, y), o = 54 + (topDown ? y : h - 1 - y) * stride + x * 3;
    b[o] = bl; b[o + 1] = g; b[o + 2] = r;
  }
  return b;
}
function bmp8(w, h, idx, pal) {
  const stride = Math.floor((w * 8 + 31) / 32) * 4, off = 54 + pal.length * 4, size = off + stride * h, b = Buffer.alloc(size);
  b.write('BM', 0, 'latin1'); b.writeUInt32LE(size, 2); b.writeUInt32LE(off, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(8, 28); b.writeUInt32LE(pal.length, 46);
  pal.forEach(([r, g, bl], i) => { b[54 + i * 4] = bl; b[55 + i * 4] = g; b[56 + i * 4] = r; });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b[off + (h - 1 - y) * stride + x] = idx(x, y);
  return b;
}

test('BMP читаем сами: 24 бит снизу вверх и сверху вниз, 8 бит с палитрой; sharp получает PNG', async () => {
  const px = (x, y) => [x * 50, y * 80, 7];
  for (const topDown of [false, true]) {
    const { data, width, height } = decodeBmp(bmp24(3, 2, px, { topDown }));
    assert.deepEqual([width, height], [3, 2]);
    assert.deepEqual([...data.slice((1 * 3 + 2) * 4, (1 * 3 + 2) * 4 + 4)], [100, 80, 7, 255]);   // x=2, y=1
  }
  const pal = decodeBmp(bmp8(2, 2, (x, y) => (x + y) % 2, [[255, 0, 0], [0, 0, 255]]));
  assert.deepEqual([...pal.data.slice(0, 8)], [255, 0, 0, 255, 0, 0, 255, 255]);

  const png = await readable(bmp24(5, 4, px));
  assert.equal(formatOf(png), 'PNG');
  const meta = await require('sharp')(png).metadata();
  assert.deepEqual([meta.width, meta.height], [5, 4]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(await readable(jpg), jpg);
});

test('WMF/EMF не читаем, но говорим, что это за формат; непонятное — с началом файла', async () => {
  const wmf = Buffer.alloc(40); wmf.writeUInt32LE(0x9ac6cdd7, 0);
  await assert.rejects(readable(wmf), /формат WMF/);
  const Photo = fakeModel();
  const saveImage = async () => { throw new Error('Input buffer contains unsupported image format'); };
  const r = await photos.accept('matkasym', { photos: [['1', 'A', 'v', 'emf', wmf.toString('base64')], ['2', 'B', 'v', 'jpg', Buffer.from('XYZ!').toString('base64')]] }, { Photo, saveImage });
  assert.match(r.failed[0], /^A: формат WMF/);
  assert.match(r.failed[1], /^B: Input buffer contains unsupported image format \(начало файла 58595a21\)/);
  assert.deepEqual(Photo.rows.map(x => x.dec), [photos.DECODER, photos.DECODER]);
});
