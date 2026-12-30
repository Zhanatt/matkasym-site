/**
 * 3D-рендеры NOVEL V-4 (ДУ0097) → обычные карточки NOVEL: белый MKS-KK-009, чёрный MKS-KK-011 (30.12.2026). Фото заменяются, бэкап JSON.
 * node scripts/novel-kk009-011-render-photos-2026-12-30.js [--apply]
 */
const mongoose = require('mongoose'); const fs = require('fs'); const path = require('path'); const os = require('os');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const media = require('../lib/media'); const Product = require('../models/Product');
const R = process.env.NOVEL_DIR || path.join(os.homedir(), 'Library/CloudStorage/GoogleDrive-toktosunov.janat.pivu.1.19@gmail.com/Мой диск/MATKASYM 3D рендеры/17 Напольная вешалка V-4 (ДУ0097)/рендеры');
const JOBS = [{ id: '69f496d9028b571f055a1efb', dir: 'белая' }, { id: '69f496d9028b571f055a1f01', dir: 'чёрная' }];
(async () => {
  await mongoose.connect(require('../lib/atlas'));
  for (const j of JOBS) {
    const D = path.join(R, j.dir);
    const files = fs.readdirSync(D).filter(f => /^\d\d_.*\.png$/.test(f)).sort().map(f => path.join(D, f));
    const p = await Product.findById(j.id).lean();
    console.log(`## ${p.fullName} | ${p.sku} | фото ${(p.images || []).length} → ${files.length} (${j.dir})`);
    if (!process.argv.includes('--apply')) continue;
    fs.writeFileSync(path.join(__dirname, `backup-novel-${p.sku}-photos-${Date.now()}.json`), JSON.stringify({ _id: p._id, images: p.images || [], driveImages: p.driveImages || [] }, null, 1));
    const urls = []; for (const f of files) urls.push(await media.saveImage(fs.readFileSync(f), { folder: 'products' }));
    await Product.updateOne({ _id: p._id }, { $set: { images: urls } }); console.log('✓', urls.length, 'фото, первое', urls[0]);
  }
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
