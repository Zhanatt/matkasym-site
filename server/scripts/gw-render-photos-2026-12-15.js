/**
 * 3D-рендеры GW2 / GW3 (= GWR2 / GWR3 без козырька) и GWR2 (дерево как у GWR3 — 15.12.2026) → карточки сайта, фото заменяются (бэкап JSON).
 * Порядок: 1 — общий вид, 2 — размеры (просьба пользователя), дальше кадры студии по номерам.
 * node scripts/gw-render-photos-2026-12-15.js --only=gw3|gw2|gwr2 [--apply]
 */
const mongoose = require('mongoose'); const fs = require('fs'); const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const media = require('../lib/media'); const Product = require('../models/Product');
const R = 'G:/Мой диск/MATKASYM 3D рендеры';
const JOBS = {
  gw3: { id: '69f2d85050420bce3b53b703', dir: '30 Эко урна GW3 (GWR3 без козырька)' },
  gw2: { id: '69f2d85050420bce3b53b702', dir: '31 Эко урна GW2 (GWR2 без козырька)' },
  gwr2: { id: '69f2d85050420bce3b53b705', dir: '23 Урна TazaLine 2 с козырьком (СЗ0042 W2)', skip: ['09', '12'] },   // открытую крышку и кромку не ставили и раньше
};
const only = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
(async () => {
  await mongoose.connect(require('../lib/atlas'));
  for (const [key, j] of Object.entries(JOBS)) {
    if (only.length && !only.includes(key)) continue;
    const root = path.join(R, j.dir, 'рендеры');
    const st = fs.readdirSync(path.join(root, 'Студия')).filter(f => /^\d\d_.*\.jpg$/.test(f) && !(j.skip || []).includes(f.slice(0, 2))).sort().map(f => path.join(root, 'Студия', f));
    const files = [st[0], path.join(root, 'Размеры', 'Размеры.png'), ...st.slice(1)];
    const p = await Product.findById(j.id).lean();
    console.log(`## ${key}: ${p.fullName} | фото ${(p.images || []).length} → ${files.length}`); files.forEach((f, i) => console.log('  ', i + 1, path.basename(f)));
    if (!process.argv.includes('--apply')) continue;
    fs.writeFileSync(path.join(__dirname, `backup-${key}-photos-${Date.now()}.json`), JSON.stringify({ _id: p._id, images: p.images || [], driveImages: p.driveImages || [] }, null, 1));
    const urls = []; for (const f of files) urls.push(await media.saveImage(fs.readFileSync(f), { folder: 'products' }));
    await Product.updateOne({ _id: p._id }, { $set: { images: urls } }); console.log('✓', key, urls.length, 'фото'); urls.forEach(u => console.log('  ', u));
  }
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
