/**
 * 3D-рендеры урны GWR3 (СЗ0048 W3, 15.12.2026) → карточка «Эко урна GWR3» (R2 через lib/media.js: full.jpg + превью webp).
 * Порядок по просьбе пользователя: 1 — общий вид, 2 — размеры, дальше остальные кадры студии.
 * node scripts/gwr3-render-photos-2026-12-15.js [--apply]   (без --apply — только план; с --apply — бэкап JSON и запись)
 */
const mongoose = require('mongoose'); const fs = require('fs'); const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const media = require('../lib/media'); const uri = require('../lib/atlas'); const Product = require('../models/Product');
const ID = '69f2d85050420bce3b53b706';
const ROOT = 'G:/Мой диск/MATKASYM 3D рендеры/27 Урна трёхсекционная GWR3 (СЗ0048 W3)/рендеры';
const st = fs.readdirSync(path.join(ROOT, 'Студия')).filter(f => /^\d\d_.*\.jpg$/.test(f)).sort().map(f => path.join(ROOT, 'Студия', f));
const FILES = [st[0], path.join(ROOT, 'Размеры', 'Размеры.png'), ...st.slice(1)];
(async () => {
  await mongoose.connect(uri);
  const p = await Product.findById(ID).lean();
  console.log(p.fullName, '| сейчас фото', (p.images || []).length, '→', FILES.length);
  FILES.forEach((f, i) => console.log(' ', i + 1, path.basename(f)));
  if (!process.argv.includes('--apply')) { console.log('Предпросмотр. Для записи: --apply'); return mongoose.disconnect(); }
  const bk = path.join(__dirname, `backup-gwr3-photos-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(bk, JSON.stringify({ _id: p._id, images: p.images || [], driveImages: p.driveImages || [] }, null, 1)); console.log('бэкап', bk);
  const urls = [];
  for (const f of FILES) urls.push(await media.saveImage(fs.readFileSync(f), { folder: 'products' }));
  await Product.updateOne({ _id: p._id }, { $set: { images: urls } });
  console.log('✓', urls.length, 'фото'); urls.forEach(u => console.log(' ', u));
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
