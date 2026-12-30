/**
 * 3D-рендеры напольной вешалки NOVEL V-4 разборной (ДУ0097, чёрная) → пустая карточка MKS-TK-004 (30.12.2026).
 * node scripts/novel-tk004-render-photos-2026-12-30.js [--apply]
 */
const mongoose = require('mongoose'); const fs = require('fs'); const path = require('path'); const os = require('os');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const media = require('../lib/media'); const Product = require('../models/Product');
const DIR = process.env.NOVEL_DIR || path.join(os.homedir(), 'Library/CloudStorage/GoogleDrive-toktosunov.janat.pivu.1.19@gmail.com/Мой диск/MATKASYM 3D рендеры/17 Напольная вешалка V-4 (ДУ0097)/рендеры/чёрная');
const ID = '6a599ed47ea85014c74f6e5f';
(async () => {
  await mongoose.connect(require('../lib/atlas'));
  const files = fs.readdirSync(DIR).filter(f => /^\d\d_.*\.png$/.test(f)).sort().map(f => path.join(DIR, f));
  const p = await Product.findById(ID).lean();
  console.log(`${p.fullName} | ${p.sku} | фото ${(p.images || []).length} → ${files.length}`); files.forEach((f, i) => console.log('  ', i + 1, path.basename(f)));
  if (process.argv.includes('--apply')) {
    fs.writeFileSync(path.join(__dirname, `backup-novel-tk004-photos-${Date.now()}.json`), JSON.stringify({ _id: p._id, images: p.images || [], driveImages: p.driveImages || [] }, null, 1));
    const urls = []; for (const f of files) urls.push(await media.saveImage(fs.readFileSync(f), { folder: 'products' }));
    await Product.updateOne({ _id: p._id }, { $set: { images: urls } }); console.log('✓', urls.length, 'фото'); urls.forEach(u => console.log('  ', u));
  }
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
