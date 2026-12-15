// GWR2: картинку с размерами (сейчас последняя, a22bf83f16196edf) — на 2-е место (просьба пользователя 15.12.2026). node ... [--apply]
const mongoose = require('mongoose'); const path = require('path'); const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const Product = require('../models/Product');
const ID = '69f2d85050420bce3b53b705', DIMS = 'a22bf83f16196edf';
(async () => {
  await mongoose.connect(require('../lib/atlas'));
  const p = await Product.findById(ID).lean(); const im = p.images.slice();
  const k = im.findIndex(u => u.includes(DIMS)); if (k < 0) throw new Error('нет картинки размеров');
  const [d] = im.splice(k, 1); im.splice(1, 0, d);
  console.log(p.fullName, 'размеры было', k + 1, '→ 2'); im.forEach((u, i) => console.log(' ', i + 1, u));
  if (process.argv.includes('--apply')) {
    fs.writeFileSync(path.join(__dirname, `backup-gwr2-order-${Date.now()}.json`), JSON.stringify({ _id: p._id, images: p.images }, null, 1));
    await Product.updateOne({ _id: p._id }, { $set: { images: im } }); console.log('✓ записано');
  }
  await mongoose.disconnect();
})().catch(e => { console.error(e); process.exit(1); });
