/**
 * 09.12.2026: ES ALUU (СЗ0388) и GWR2 (СЗ0042 W2) — новые 3D-рендеры + техлисты (Дизайн техлистов V2).
 * Старые фото убираются из карточки и удаляются из R2, если больше нигде в базе не встречаются.
 * GWR2: кадры 09_open и 12_rim (вёдра внутри) не берём — правило 30.11.
 *
 * node scripts/renders-techsheets-es-aluu-gwr2-2026-12-09.js [--apply]
 */
const mongoose = require('mongoose'); const fs = require('fs'); const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const uri = require('../lib/atlas'); const Product = require('../models/Product');
const media = require('../lib/media');
const APPLY = process.argv.includes('--apply');
const S = '/private/tmp/claude-501/-Users-zhanat/fb4e52d6-6332-463a-8037-138b1bc4bc41/scratchpad';
const TL = path.join(require('os').homedir(), 'Desktop', 'Техлисты', '_в работе');

const JOBS = [
  { key: 'es-aluu', id: '6a05bddc7f2c7b50e4597c9d', dir: `${S}/esaluu_dl`,
    frames: ['01_hero.jpg', '02_front.jpg', '03_side.jpg', '04_back.jpg', '05_top.jpg', '06_wood.jpg', '07_canopy.jpg', '08_side.jpg', 'razmery.png'],
    pdf: `${TL}/Скамейка ES ALUU СЗ0388/Техлист — Скамейка ES ALUU с навесом и со спинкой СЗ0388 2022х1258х2118.pdf` },
  { key: 'gwr2', id: '69f2d85050420bce3b53b705', dir: `${S}/gwr2_dl`,
    frames: ['01_hero.jpg', '02_front.jpg', '03_side.jpg', '04_back.jpg', '05_top.jpg', '06_plates.jpg', '07_wood.jpg', '08_canopy.jpg', '10_badge.jpg', '11_handle.jpg', '13_razmery.png'],
    pdf: `${TL}/Урна GWR 2 с козырьком СЗ0042 W2/Техлист — Урна GWR 2 с козырьком СЗ0042 W2 733х399х1055.pdf` },
];

(async () => {
  await mongoose.connect(uri);
  const plan = [];
  for (const j of JOBS) {
    const p = await Product.findById(j.id).lean(); if (!p) throw new Error('нет карточки ' + j.id);
    j.frames.forEach(f => { if (!fs.existsSync(path.join(j.dir, f))) throw new Error('нет файла ' + f); });
    if (!fs.existsSync(j.pdf)) throw new Error('нет PDF ' + j.pdf);
    console.log(`\n## ${p.fullName} (${j.id}) | фото ${(p.images || []).length} → ${j.frames.length} | техлистов ${(p.techSheet?.files || []).length} → 1`);
    j.frames.forEach((f, i) => console.log(`  ${i + 1}. ${f}`)); console.log('  PDF:', path.basename(j.pdf));
    plan.push({ j, p });
  }
  if (!APPLY) { console.log('\nПредпросмотр. Для записи: --apply'); return mongoose.disconnect(); }

  const bk = path.join(__dirname, `backup-es-aluu-gwr2-2026-12-09-${Date.now()}.json`);
  fs.writeFileSync(bk, JSON.stringify(plan.map(({ p }) => ({ _id: p._id, images: p.images || [], techSheet: p.techSheet || { files: [] } })), null, 1));
  console.log('\nбэкап', bk);

  const oldUrls = [];
  for (const { j, p } of plan) {
    const urls = [];
    for (const f of j.frames) urls.push(await media.saveImage(fs.readFileSync(path.join(j.dir, f)), { folder: 'products' }));
    const pdfUrl = await media.saveFile(fs.readFileSync(j.pdf), path.basename(j.pdf), { folder: 'tz', contentType: 'application/pdf' });
    await Product.updateOne({ _id: p._id }, { $set: { images: urls, 'techSheet.files': [{ name: path.basename(j.pdf), url: pdfUrl }] } });
    console.log(`✓ ${p.fullName}: ${urls.length} фото, техлист ${pdfUrl}`);
    (p.images || []).filter(u => !urls.includes(u)).forEach(u => oldUrls.push(u));
  }

  // удаляем старые фото из R2, только если ссылка больше нигде в базе не встречается
  const db = mongoose.connection.db; const cols = await db.listCollections().toArray();
  const used = new Set();
  for (const c of cols) {
    const cur = db.collection(c.name).find({});
    for await (const d of cur) { const s = JSON.stringify(d); for (const u of oldUrls) { const h = u.split('/').slice(-2, -1)[0]; if (s.includes(h)) used.add(u); } }
  }
  for (const u of oldUrls) {
    if (used.has(u)) { console.log('  оставлено (используется ещё где-то):', u); continue; }
    if (!media.isR2Image(u)) { console.log('  не R2, пропуск:', u); continue; }
    const dir = path.join(require('os').homedir(), 'matkasym-photos-backup', '_удалено 2026-12-09'); fs.mkdirSync(dir, { recursive: true });
    const r = await fetch(u); if (!r.ok) { console.log('  не скачалось, не удаляю:', u); continue; }
    fs.writeFileSync(path.join(dir, u.split('/').slice(-2, -1)[0] + '.jpg'), Buffer.from(await r.arrayBuffer()));
    await media.removeMedia(u); console.log('  удалено (копия в _удалено 2026-12-09):', u);
  }
  await mongoose.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
