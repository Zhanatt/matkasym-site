/**
 * Дополнение к render-photos-2026-11-30.js: после рендеров вернуть в карточки старые НЕ студийные кадры
 * (фото на улице, инфографика с размерами), которые тот скрипт заменил.
 * Seyil — фото у здания и схема размеров; SW / SW2 — инфографика на кыргызском.
 * G3/G4 не трогаем: старые фото — прежний дизайн урн. Без --apply — план.
 */
const mongoose = require('mongoose'); const path = require('path'); const fs = require('fs');
const uri = require('../lib/atlas'); const Product = require('../models/Product');
const BK = fs.readdirSync(__dirname).filter(f => /^backup-render-photos-2026-11-30-.*\.json$/.test(f)).sort()[0];
const old = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(__dirname, BK), 'utf8')).map(x => [String(x._id), x.images]));
const KEEP = { '6a23c2629c5e3c48479dacff': [1, 2], '69f2d85050420bce3b53b709': [1, 2, 3], '69f2d85050420bce3b53b70a': [1, 2, 3, 4] };
const APPLY = process.argv.includes('--apply');
(async () => {
  await mongoose.connect(uri);
  for (const [id, idx] of Object.entries(KEEP)) {
    const p = await Product.findById(id, { fullName: 1, images: 1 }).lean();
    const add = idx.map(i => old[id][i]).filter(u => u && !p.images.includes(u));
    console.log(`${p.fullName}: ${p.images.length} + ${add.length}`, add);
    if (APPLY && add.length) await Product.updateOne({ _id: id }, { $set: { images: [...p.images, ...add] } });
  }
  console.log(APPLY ? '✓ записано' : 'Предпросмотр. Для записи: --apply');
  await mongoose.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
