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
const world = (p = PHOTOS, more = {}) => ({ items: [item('1', 'Урна F1'), item('2', 'Урна F2'), item('3', 'Урна F3'), item('4', 'Вешалка NOVEL', ['Вешалки'])], prices: { types: {} }, photos: p, ...more });
const ok = (body, status = 'photos') => ({ status: 200, headers: { 'X-Feed-Status': status }, body });

function exchange(mode, { need = '0,1', go = 'go\n', p, more, when, send, settings } = {}) {
  const hits = [];
  const r = runScript({ mode, world: world(p, more), settings, site: q => {
    hits.push(q);
    if (/\/photos\/when$/.test(q.url)) return when ? when(q) : ok(go);
    if (/\/photos\/plan$/.test(q.url)) return ok(`${need}\nФото в 1С: 3, прислать: ${need.split(',').filter(Boolean).length}`);
    if (/\/photos\/done$/.test(q.url)) return ok('ok\nСледующее обновление фото завтра утром');
    if (/\/photos$/.test(q.url)) { const n = JSON.parse(q.body).photos.length; return send ? send(q, n) : ok(`${n}\nСохранено фото: ${n}`); }
    return ok('Остатки приняты', 'applied');
  } });
  const at = re => hits.filter(h => re.test(h.url)).map(h => JSON.parse(h.body));
  return { ...r, hits, asked: at(/\/photos\/when$/), plans: at(/\/photos\/plan$/), packs: at(/\/photos$/).map(x => x.photos), dones: at(/\/photos\/done$/) };
}

test('скрипт спрашивает, пора ли, шлёт список всех фото и сами фото, которые просит сайт', () => {
  const r = exchange('auto');
  assert.equal(r.code, 0);
  assert.deepEqual(r.asked, [{ force: 0 }]);
  assert.deepEqual(r.plans, [{ all: 1, have: [['1', 'Урна F1', 'uid-1:v1'], ['2', 'Урна F2', 'uid-2:v7'], ['4', 'Вешалка NOVEL', 'uid-4:v1']] }]);
  assert.equal(r.hits.at(-1).headers['x-feed-key'], 'k');
  const sent = r.packs.flat();
  assert.deepEqual(sent.map(x => x.slice(0, 4)), [['1', 'Урна F1', 'uid-1:v1', 'jpg'], ['2', 'Урна F2', 'uid-2:v7', 'png']]);
  assert.equal(Buffer.from(sent[1][4], 'base64').toString(), 'PNG-F2');
  assert.doesNotMatch(sent[0][4], /\s/);
  assert.deepEqual(r.dones, [{ left: 0, unread: 0 }]);
  assert.match(r.out, /Фото в 1С: 3, прислать: 2\. Отправлено фото: 2, сайт сохранил: 2\. Следующее обновление фото завтра утром\./);
});

test('сегодня уже были — 1С о фото не спрашиваем; человек нажал «Отправить» — шлём всё равно', () => {
  const r = exchange('auto', { go: 'skip\nФото сегодня уже обновлены' });
  assert.equal(r.code, 0);
  assert.equal(r.plans.length + r.packs.length + r.dones.length, 0);
  assert.ok(!r.queries.some(q => /ОсновноеИзображение/.test(q)));
  assert.match(r.out, /Фото сегодня уже обновлены/);
  assert.deepEqual(exchange('send').asked, [{ force: 1 }]);
});

test('Make-in тоже шлёт фото; остатки и трубы уходят раньше фото', () => {
  const m = exchange('auto', { settings: { 'База на сайте': 'makein' } });
  assert.match(m.hits.find(h => /when$/.test(h.url)).url, /\/api\/stock-feed\/makein\/photos\/when$/);
  assert.equal(m.packs.flat().length, 2);
  const t = exchange('auto', { settings: { 'Склад труб': 'склад трубопроката' }, more: { tubes: [{ code: '9', name: 'Труба 20х20', path: [], qty: { '10.Склад трубопроката': 5 }, price: {} }] } });
  const order = t.hits.map(h => h.url.replace(/^.*stock-feed\//, ''));
  assert.deepEqual(order.slice(0, 3), ['matkasym', 'tubes', 'matkasym/photos/when']);
});

test('посылки по 20 фото; сбой на второй не теряет первую и день не закрывает', () => {
  const files = {}, items = [];
  for (let i = 0; i < 45; i++) { files['Товар ' + i] = { ext: 'jpg', size: 10 }; items.push(item('c' + i, 'Товар ' + i, ['Товары'])); }
  const many = { p: { ...PHOTOS, files }, more: { items }, need: items.map((_, i) => i).join(',') };
  assert.deepEqual(exchange('auto', many).packs.map(x => x.length), [20, 20, 5]);
  let n = 0;
  const r = exchange('auto', { ...many, send: (q, k) => (++n === 2 ? { status: 502, headers: {}, body: 'Bad gateway' } : ok(`${k}\nСохранено фото: ${k}`)) });
  assert.equal(r.code, 0);
  assert.equal(r.dones.length, 0);
  assert.match(r.out, /Фото отправлены не все \(20\), остальные придут следующим запуском, остаткам и ценам это не мешает/);
});

test('пробная отправка фото не шлёт; старый сайт, старая платформа и слишком большой файл не мешают', () => {
  const t = exchange('try');
  assert.equal(t.hits.filter(h => /photos/.test(h.url)).length, 0);
  assert.match(t.out, /Фото уходят только при отправке/);
  const old = exchange('send', { when: () => ({ status: 404, headers: {}, body: 'Not found' }) });
  assert.equal(old.code, 0);
  assert.match(old.out, /Фото не отправлены, остаткам и ценам это не мешает: сайт фото пока не принимает \(код 404\)/);
  // Без ВерсияДанных в запросе — версия по ссылке
  const nv = exchange('send', { p: { ...PHOTOS, noVersion: true } });
  assert.deepEqual(nv.plans[0].have.map(x => x[2]), ['uid-1', 'uid-2', 'uid-4']);
  const big = exchange('send', { p: { ...PHOTOS, files: { ...PHOTOS.files, 'Урна F1': { ext: 'jpg', size: 1, bytes: 'x'.repeat(11 * 1024 * 1024) } } } });
  assert.deepEqual(big.packs.flat().map(x => x[1]), ['Урна F2']);
  assert.match(big.out, /Не прочитались в 1С: 1 \(Урна F1 \(файл слишком большой\)\)/);
});

// ── Сайт ────────────────────────────────────────────────────────────────────

function fakeModel(seed = []) {
  const rows = [...seed];
  let id = 100;
  const match = (r, q) => Object.entries(q).every(([k, v]) => (v && typeof v === 'object' && '$ne' in v ? (r[k] ?? null) !== v.$ne : v && typeof v === 'object' && '$in' in v ? v.$in.includes(r[k]) : r[k] === v));
  return { rows,
    find: q => ({ lean: async () => rows.filter(r => match(r, q)).map(r => ({ ...r })) }),
    findOne: q => ({ lean: async () => { const r = rows.find(x => match(x, q)); return r ? { ...r } : null; } }),
    deleteMany: async q => { for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], q)) rows.splice(i, 1); },
    updateOne: async (q, { $set = {}, $inc = {} }, o) => {
      let r = rows.find(x => match(x, q));
      if (!r && o?.upsert) rows.push(r = { _id: ++id, ...q });
      if (r) { Object.assign(r, $set); for (const k in $inc) r[k] = (r[k] || 0) + $inc[k]; }
    },
  };
}
const b64 = t => Buffer.from(t).toString('base64');
const site = (cards = [], parts = []) => ({ Photo: fakeModel(), State: fakeModel(), cards: async () => cards, parts: async () => new Set(parts) });
const card = (fullName, codeByBase = {}, nameByBase = {}, more = {}) => ({ _id: fullName, fullName, codeByBase, nameByBase, ...more });

test('раз в день: до утра нет, утром да, после полной выгрузки до завтра нет; пропущенное утро догоняем', async () => {
  const x = site(), at = t => ({ ...x, now: new Date(t) });      // время UTC, Бишкек +6
  const go = async (t, body) => (await photos.when('matkasym', body, at(t))).go;
  assert.equal(await go('2027-01-03T01:10:00Z'), false);         // 7:10, сервер только включили
  assert.equal(await go('2027-01-03T02:57:00Z'), true);          // 8:57: часы сервера 1С спешат
  await photos.plan('matkasym', { all: 1, have: [] }, at('2027-01-03T02:58:00Z'));
  assert.equal((await photos.done('matkasym', { left: 5, unread: 0 }, at('2027-01-03T03:20:00Z'))).ok, false);
  assert.equal(await go('2027-01-03T05:00:00Z'), true);          // не успели всё — ближайший запуск дошлёт
  assert.equal((await photos.done('matkasym', { left: 0, unread: 1 }, at('2027-01-03T05:10:00Z'))).ok, true);
  assert.equal(await go('2027-01-03T07:00:00Z'), false);
  assert.equal(await go('2027-01-03T07:00:00Z', { force: 1 }), true);
  assert.equal(await go('2027-01-03T20:00:00Z'), false);         // 2:00 ночи следующего дня
  assert.equal(await go('2027-01-04T09:00:00Z'), true);          // утро пропустили, 15:00
  await assert.rejects(photos.when('qtop', {}, x), /только из Matkasym и Make-in/);
});

test('сайт просит фото товаров с карточкой и крепежа, остальное нет; хранилище не ответило — попросит снова', async () => {
  const x = site([card('Урна F1', { matkasym: '1' }), card('Вешалка NOVEL'), card('Труба 20х20', { tubes: '7' }), card('Полка', { makein: '9' })], ['5|Болт']);
  const have = [['1', 'Урна 1С', 'a'], ['2', 'Вешалка NOVEL', 'b'], ['3', 'Картон', 'c'], ['5', 'Болт', 'd'], ['7', 'Труба', 'e'], ['9', 'Чужой код', 'f']];
  assert.deepEqual((await photos.plan('matkasym', { all: 1, have }, x)).need, [0, 1, 3, 4]);

  const saveImage = async buf => { if (buf.toString() === 'DOWN') throw new Error('R2 не ответил'); return `https://m.test/img/1c/${buf}/full.jpg`; };
  const r = await photos.accept('matkasym', { photos: [['1', 'Урна 1С', 'a', 'jpg', b64('IMG')], ['5', 'Болт', 'd', 'jpg', b64('DOWN')]] }, { ...x, saveImage });
  assert.equal(r.saved, 1);
  assert.equal((await photos.done('matkasym', { left: 0 }, x)).ok, false);
  assert.deepEqual((await photos.plan('matkasym', { all: 1, have }, x)).need, [1, 3, 4]);
  assert.equal(x.Photo.rows[0].bytes, 3);
});

test('сайт просит новые и изменённые, забывает пропавшие; не картинку второй раз не просит', async () => {
  const x = site([card('A', { matkasym: '1' }), card('B', { matkasym: '2' }), card('C', { matkasym: '3' })]), saved = [];
  const saveImage = async (buf, o) => { if (buf.toString() === 'BAD') throw new Error('Input buffer contains unsupported image format'); saved.push([buf.toString(), o.folder]); return `https://media.test/img/1c/${saved.length}/full.jpg`; };
  let p = await photos.plan('matkasym', { all: 1, have: [['1', 'A', 'u1:v1'], ['2', 'B', 'u2:v1'], ['3', 'C', 'u3:v1']] }, x);
  assert.deepEqual(p.need, [0, 1, 2]);
  const r = await photos.accept('matkasym', { photos: [['1', 'A', 'u1:v1', 'jpg', b64('IMG-A')], ['2', 'B', 'u2:v1', 'jpg', b64('BAD')], ['3', 'C', 'u3:v1', 'png', b64('IMG-C')]] }, { ...x, saveImage });
  assert.equal(r.saved, 2);
  assert.match(r.failed[0], /^B: Input buffer/);
  assert.deepEqual(saved, [['IMG-A', '1c'], ['IMG-C', '1c']]);
  assert.deepEqual(await photos.urls('matkasym', x), { '1|A': 'https://media.test/img/1c/1/full.jpg', '3|C': 'https://media.test/img/1c/2/full.jpg' });

  // C заменили в 1С, B — та же (не картинка, не просим), A удалили из 1С
  p = await photos.plan('matkasym', { all: 1, have: [['2', 'B', 'u2:v1'], ['3', 'C', 'u3:v2']] }, x);
  assert.deepEqual(p.need, [1]);
  assert.equal(p.gone, 1);
  assert.deepEqual(Object.keys(await photos.urls('matkasym', x)), ['3|C']);
  await assert.rejects(photos.plan('matkasym', { all: 1, have: [['1']] }, x), /испорчен/);
});

test('фото разом пропали из 1С — на сайте остаются; короткий список прежнего скрипта товары не стирает', async () => {
  const x = site(), rows = Array.from({ length: 30 }, (_, i) => [String(i), 'T' + i, 'v']);
  x.Photo.rows.push(...rows.map(([code, name, ver], i) => ({ _id: i, base: 'matkasym', code, name, ver, url: 'u' })));
  const p = await photos.plan('matkasym', { all: 1, have: [] }, x);
  assert.deepEqual([p.gone, p.kept, x.Photo.rows.length], [0, 30, 30]);
  const old = await photos.plan('matkasym', { have: rows.slice(0, 25) }, x);
  assert.deepEqual([old.need, old.old, x.Photo.rows.length], [[], true, 30]);
  assert.equal((await photos.plan('matkasym', { all: 1, have: rows.slice(0, 28) }, x)).gone, 2);
});

test('карточка: фото по коду, без кода по точному названию, сомнительное не показываем; причина, если фото нет', async () => {
  const x = site();
  const row = (base, code, name, url, more) => x.Photo.rows.push({ base, code, name, url, ...more });
  row('matkasym', '1', 'Урна', 'u1'); row('makein', '01', 'Урна F1', 'u2'); row('makein', '5', 'Стол', 'same'); row('matkasym', '6', 'Стол', 'same');
  row('matkasym', '7', 'Каракол G3', 'k1'); row('matkasym', '7', 'Удалённая', 'k2'); row('matkasym', '8', 'Болт', 'b1'); row('matkasym', '9', 'Болт', 'b2');
  row('matkasym', '10', 'Рисунок', '', { error: 'формат WMF' });
  const get = async c => { const r = await photos.forCard(c, x); return [r.photos.map(p => [p.bases.join('+'), p.url]), r.note]; };
  assert.deepEqual(await get(card('Урна F1', { matkasym: '1', makein: '01' })), [[['Matkasym', 'u1'], ['Make-in', 'u2']], '']);
  assert.deepEqual(await get(card('Стол')), [[['Matkasym+Make-in', 'same']], '']);
  assert.deepEqual(await get(card('Каракол', { matkasym: '7' }, { matkasym: 'Каракол G3' })), [[['Matkasym', 'k1']], '']);
  assert.match((await get(card('Каракол', { matkasym: '7' })))[1], /ещё не приходили/);
  assert.match((await get(card('Болт')))[1], /не связана/);
  // Код тот же, а позиция в 1С другая (у своей фото нет): чужое фото не ставим
  assert.deepEqual((await get(card('Стойка', { matkasym: '1' }, { matkasym: 'Стойка' })))[0], []);
  assert.deepEqual((await get(card('Стойка', { matkasym: '1' }, { matkasym: 'УРНА, шт' })))[0], [['Matkasym', 'u1']]);
  assert.match((await get(card('Рисунок', { matkasym: '10' })))[1], /не смог его открыть/);
  assert.match((await get(card('Набор', {}, {}, { isKit: true })))[1], /У комплекта/);
  x.State.rows.push({ base: 'matkasym', doneAt: new Date() });
  assert.match((await get(card('Пусто', { matkasym: '77' })))[1], /фото нет/);
  assert.match((await get(card('Пусто', { makein: '77' })))[1], /ещё не приходили/);

  const cards = [card('Урна F1', { matkasym: '1' }), card('Пусто', { matkasym: '77' }), card('Пусто2', { makein: '77' }), card('Никто'), card('Рисунок', { matkasym: '10' }), card('Набор', {}, {}, { isKit: true })];
  const s = await photos.summary({ ...x, Product: fakeModel(cards) });
  assert.deepEqual([s.cards, s.withPhoto, s.unreadable, s.noPhoto, s.waiting, s.notLinked, s.kits], [5, 1, 1, 1, 1, 1, 1]);
});

test('старые неудачи просим ещё раз, когда сайт научился новому формату', async () => {
  const x = site();
  x.Photo.rows.push({ _id: 1, base: 'matkasym', code: '9', name: 'Винт', ver: 'u9:v1', url: '', error: 'Input buffer contains unsupported image format' });   // до BMP, без dec
  x.Photo.rows.push({ _id: 2, base: 'matkasym', code: '8', name: 'Гайка', ver: 'u8:v1', url: '', error: 'формат WMF', dec: photos.DECODER });
  assert.deepEqual((await photos.plan('matkasym', { have: [['9', 'Винт', 'u9:v1'], ['8', 'Гайка', 'u8:v1']] }, x)).need, [0]);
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
  const Photo = fakeModel(), State = fakeModel();
  const saveImage = async () => { throw new Error('Input buffer contains unsupported image format'); };
  const r = await photos.accept('matkasym', { photos: [['1', 'A', 'v', 'emf', wmf.toString('base64')], ['2', 'B', 'v', 'jpg', Buffer.from('XYZ!').toString('base64')]] }, { Photo, State, saveImage });
  assert.match(r.failed[0], /^A: формат WMF/);
  assert.match(r.failed[1], /^B: Input buffer contains unsupported image format \(начало файла 58595a21\)/);
  assert.deepEqual(Photo.rows.map(x => x.dec), [photos.DECODER, photos.DECODER]);
});
