/**
 * Seyil: убрать из карточки 2 старых фото прежнего дизайна скамейки (у здания и схему размеров),
 * которые вернул render-photos-2026-11-30-keep-old.js. Решение пользователя 30.11.2026. Без --apply — план.
 */
const mongoose = require('mongoose'); const fs = require('fs'); const path = require('path');
const uri = require('../lib/atlas'); const Product = require('../models/Product');
const ID = '6a23c2629c5e3c48479dacff';
const OLD = ['n2qeqhapwjntzupii9jb', 'x9synqotr6cvwnyorcqo'];
(async () => {
  await mongoose.connect(uri);
  const p = await Product.findById(ID, { fullName: 1, images: 1 }).lean();
  const keep = p.images.filter(u => !OLD.some(o => u.includes(o)));
  console.log(`${p.fullName}: ${p.images.length} → ${keep.length}`);
  if (process.argv.includes('--apply')) {
    fs.writeFileSync(path.join(__dirname, `backup-seyil-photos-${Date.now()}.json`), JSON.stringify(p, null, 1));
    await Product.updateOne({ _id: ID }, { $set: { images: keep } }); console.log('✓ записано');
  }
  await mongoose.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
