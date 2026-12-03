// Перенос фото и файлов из Cloudinary в R2 (аккаунт Cloudinary отключён 24.11.2026 за неуплату).
// Этап 2 переезда (этап 1 — чертежи, migrate-drawings-r2.js).
//
// Источник файла по порядку:
//   1) локальный резерв ~/matkasym-photos-backup — по манифестам; июльский резерв переименован
//      по товарам, поэтому файл ищем по размеру в байтах (+ расширение);
//   2) сам Cloudinary — оригиналы пока частично отдаются из кэша.
// Чего нет ни там, ни там — не трогаем (такие картинки на сайте битые уже сейчас), они в отчёте.
//
// Картинки ложатся через lib/media.saveImage (full.jpg + превью), файлы — saveFile.
// Ссылки переписываются в живых полях (товары, публикации, новости, заявки, отзывы, запуски)
// и — по той же таблице, без новых загрузок — в журнале изменений (changelogs), чтобы
// история не ослепла, когда Cloudinary всё удалит.
//
//   node scripts/migrate-photos-r2.js            — посчитать, откуда что возьмётся (ничего не пишет)
//   node scripts/migrate-photos-r2.js --upload   — залить в R2 и пополнить таблицу соответствий (база не меняется)
//   node scripts/migrate-photos-r2.js --apply    — залить недостающее и переписать ссылки в базе
//                                                  (до записи — бэкап затронутых полей в ~/matkasym-photos-backup)
//   --only=products   — только одна коллекция
//
// Таблица старая→новая ссылка: ~/matkasym-photos-backup/_r2-map.json (перезапуск продолжает с места).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const MONGO_URI = require('../lib/atlas');
const storage = require('../lib/storage');
const media = require('../lib/media');

const APPLY = process.argv.includes('--apply');
const UPLOAD = APPLY || process.argv.includes('--upload');
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
const BK = path.join(process.env.HOME, 'matkasym-photos-backup');
const MAP_FILE = path.join(BK, '_r2-map.json');
const CONCURRENCY = 4;

// коллекция → поля со ссылками; kind: image — с нарезкой, file — как есть (name — поле с именем файла рядом)
const FIELDS = {
  products:        [{ p: 'images', folder: 'products' },
                    { p: 'techSheet.files.url', kind: 'file', folder: 'tz' },
                    { p: 'improvementTZ.files.url', kind: 'file', folder: 'tz' },
                    { p: 'developmentTZ.files.url', kind: 'file', folder: 'tz' }],
  publications:    [{ p: 'images', folder: 'publications' }],
  news:            [{ p: 'images', folder: 'news' }, { p: 'product.images', folder: 'products' }],
  productrequests: [{ p: 'photo', folder: 'product-requests' }, { p: 'photos', folder: 'product-requests' }],
  productreviews:  [{ p: 'productSnapshot.image', folder: 'products' }],
  shoprequests:    [{ p: 'snapshot.image', folder: 'products' }],
  productlaunches: [{ p: 'image', folder: 'product-launch' }, { p: 'content.photos', folder: 'product-launch' }],
  photologs:       [{ p: 'imageUrl', folder: 'products' }],
  sitechanges:     [{ p: 'messages.images', folder: 'site-changes' }, { p: 'pdfs.url', kind: 'file', folder: 'site-changes' }],
};
const ORDER = Object.keys(FIELDS);   // товары первыми: общий снимок попадёт в папку products

const isCld = u => typeof u === 'string' && /^https?:\/\/res\.cloudinary\.com\//.test(u);
const pid = u => { const a = String(u).split('/upload/')[1]; if (!a) return null; const p = a.split('/'); while (p.length > 1 && /[,=]/.test(p[0])) p.shift(); if (/^v\d+$/.test(p[0])) p.shift(); return decodeURIComponent(p.join('/')).replace(/\.[a-z0-9]+$/i, ''); };
const sha = f => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

// ── Резерв: public_id → файл ──────────────────────────────────────────────
function indexBackup() {
  const bySize = new Map(), local = new Map();
  (function walk(d) {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (!f.name.startsWith('.') && !f.name.endsWith('.json')) {
        const k = fs.statSync(p).size + path.extname(f.name).toLowerCase();
        if (!bySize.has(k)) bySize.set(k, []);
        bySize.get(k).push(p);
      }
    }
  })(BK);
  let ambiguousSame = 0, ambiguousDiff = 0;
  (function walk(d) {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) { walk(p); continue; }
      if (f.name !== '_manifest.json') continue;
      for (const r of JSON.parse(fs.readFileSync(p))) {
        const k = (r.public_id || pid(r.url) || '').replace(/\.[a-z0-9]+$/i, '');
        if (!k) continue;
        const file = path.join(d, r.file);
        if (fs.existsSync(file)) { local.set(k, file); continue; }
        const c = r.bytes && bySize.get(r.bytes + path.extname(r.file).toLowerCase());
        if (!c) continue;
        if (c.length === 1) { local.set(k, c[0]); continue; }
        // Несколько файлов того же размера — обычно один снимок у нескольких товаров. Берём, если байты совпадают.
        const h = new Set(c.map(sha));
        if (h.size === 1) { local.set(k, c[0]); ambiguousSame++; } else ambiguousDiff++;
      }
    }
  })(BK);
  return { local, ambiguousSame, ambiguousDiff };
}

const get = (o, p) => p.split('.').reduce((a, k) => a == null ? a : Array.isArray(a) ? a.flatMap(x => x?.[k] ?? []) : a[k], o);

// Подменить ссылки по таблице в значении поля (строка / массив / массив объектов) — возвращает новое значение или undefined
function remap(v, map) {
  let changed = false;
  const walk = x => {
    if (typeof x === 'string') { if (map[x]) { changed = true; return map[x]; } return x; }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object' && !(x instanceof Date) && !x._bsontype) { const o = {}; for (const k in x) o[k] = walk(x[k]); return o; }
    return x;
  };
  const out = walk(v);
  return changed ? out : undefined;
}

(async () => {
  if (UPLOAD && !storage.isConfigured()) { console.error('Нет R2_* в server/.env'); process.exit(1); }
  const map = fs.existsSync(MAP_FILE) ? JSON.parse(fs.readFileSync(MAP_FILE)) : {};
  const saveMap = () => fs.writeFileSync(MAP_FILE, JSON.stringify(map, null, 1));
  console.log(`таблица соответствий: ${Object.keys(map).length} ссылок уже перенесено`);

  const { local, ambiguousSame, ambiguousDiff } = indexBackup();
  console.log(`резерв: ${local.size} файлов опознано (одинаковых дублей ${ambiguousSame}, неразличимых ${ambiguousDiff})`);

  await mongoose.connect(MONGO_URI);
  const db = mongoose.connection.db;

  // 1. Собрать ссылки
  const todo = new Map();   // url → { kind, folder, name }
  for (const col of ORDER) {
    if (ONLY && col !== ONLY) continue;
    const proj = {};
    for (const f of FIELDS[col]) proj[f.p.split('.')[0]] = 1;
    for await (const d of db.collection(col).find({}, { projection: proj })) {
      for (const f of FIELDS[col]) {
        if (f.kind === 'file') {
          // у файлов рядом лежит имя: …files[].{name,url}
          const parentPath = f.p.replace(/\.url$/, '');
          for (const o of [].concat(get(d, parentPath) || [])) {
            if (isCld(o?.url) && !map[o.url] && !todo.has(o.url)) todo.set(o.url, { kind: 'file', folder: f.folder, name: o.name });
          }
        } else {
          for (const u of [].concat(get(d, f.p) || []).flat()) {
            if (isCld(u) && !map[u] && !todo.has(u)) todo.set(u, { kind: 'image', folder: f.folder });
          }
        }
      }
    }
  }
  console.log(`к переносу: ${todo.size} ссылок`);

  // 2. Залить
  const stat = { backup: 0, cloudinary: 0, missing: 0, failed: 0 };
  const missing = [];
  const entries = [...todo];
  let done = 0, sinceSave = 0;
  async function source(url) {
    const f = local.get(pid(url));
    if (f) return { buf: fs.readFileSync(f), from: 'backup', file: f };
    if (!UPLOAD) {   // в режиме подсчёта не качаем — только спрашиваем, отдаётся ли
      const r = await fetch(url, { method: 'HEAD' }).catch(() => null);
      return r?.ok ? { from: 'cloudinary' } : null;
    }
    const r = await fetch(url).catch(() => null);
    if (!r?.ok) return null;
    return { buf: Buffer.from(await r.arrayBuffer()), from: 'cloudinary' };
  }
  async function worker() {
    while (entries.length) {
      const [url, it] = entries.shift();
      try {
        const src = await source(url);
        if (!src) { stat.missing++; missing.push(url); continue; }
        stat[src.from]++;
        if (UPLOAD) {
          const name = it.name || path.basename(src.file || pid(url) || 'file') + (path.extname(url.split('?')[0]) || '');
          map[url] = it.kind === 'file'
            ? await media.saveFile(src.buf, name, { folder: it.folder })
            : await media.saveImage(src.buf, { folder: it.folder })
                .catch(() => media.saveFile(src.buf, name, { folder: it.folder })); // видео/PDF под видом фото
          if (++sinceSave >= 50) { saveMap(); sinceSave = 0; }
        }
      } catch (e) {
        stat.failed++;
        console.error(`  ✗ ${url}: ${e.message}`);
      }
      if (++done % 200 === 0) console.log(`  … ${done}/${todo.size}`, JSON.stringify(stat));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (UPLOAD) saveMap();
  console.log('источники:', stat);
  if (missing.length) {
    const mf = path.join(BK, `_r2-missing-${new Date().toISOString().slice(0, 10)}.json`);
    fs.writeFileSync(mf, JSON.stringify(missing, null, 1));
    console.log(`не найдено нигде: ${missing.length} → ${mf}`);
  }
  if (!APPLY) { console.log(UPLOAD ? '\nЗалито. Ссылки в базе не тронуты — запустите с --apply.' : '\nПредпросмотр. Для переноса — --upload или --apply.'); process.exit(0); }

  // 3. Переписать ссылки — живые поля + журнал изменений
  const targets = { ...Object.fromEntries(ORDER.filter(c => !ONLY || c === ONLY).map(c => [c, [...new Set(FIELDS[c].map(f => f.p.split('.')[0]))]])) };
  if (!ONLY) targets.changelogs = ['changes'];
  const backupFile = path.join(BK, `_db-before-r2-${Date.now()}.jsonl`);
  const out = fs.createWriteStream(backupFile);
  let docs = 0;
  for (const [col, tops] of Object.entries(targets)) {
    const proj = Object.fromEntries(tops.map(t => [t, 1]));
    const ops = [];
    for await (const d of db.collection(col).find({}, { projection: proj })) {
      const set = {};
      for (const t of tops) { const nv = remap(d[t], map); if (nv !== undefined) set[t] = nv; }
      if (!Object.keys(set).length) continue;
      out.write(JSON.stringify({ col, _id: d._id, before: Object.fromEntries(Object.keys(set).map(k => [k, d[k]])) }) + '\n');
      ops.push({ updateOne: { filter: { _id: d._id }, update: { $set: set } } });
    }
    for (let i = 0; i < ops.length; i += 500) await db.collection(col).bulkWrite(ops.slice(i, i + 500), { ordered: false });
    console.log(`  ${col}: обновлено ${ops.length}`);
    docs += ops.length;
  }
  await new Promise(r => out.end(r));
  console.log(`\nГотово: ${docs} документов. Бэкап прежних значений: ${backupFile}`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
