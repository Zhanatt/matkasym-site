/**
 * 3D-рендеры 30.11.2026 → карточки сайта (R2, Cloudinary отключён).
 * F1, G3, G4, SW, SW2, Seyil, Skeit Park (фонарь СЗ0370) + новая карточка «Столб со светильником FAN» (СЗ0402).
 * Кадры с вынутым ведром / вёдрами внутри не берём (решение пользователя 30.11).
 * У Skeit Park варианты выреза косынки — в конце галереи.
 *
 * node scripts/render-photos-2026-11-30.js [--apply] [--only=f1,g3,...] [--root="<папка MATKASYM 3D рендеры>"]
 * Без --apply — только план. С --apply: бэкап JSON, загрузка PNG 1600 px в R2, images = рендеры (первый — главное).
 */
const mongoose = require('mongoose'); const sharp = require('sharp'); const fs = require('fs'); const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const storage = require('../lib/storage'); const uri = require('../lib/atlas'); const Product = require('../models/Product');

const arg = (k) => (process.argv.find(a => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=');
const ROOT = arg('root') || path.join(require('os').homedir(), 'Desktop', 'MATKASYM 3D рендеры');
const APPLY = process.argv.includes('--apply');
const ONLY = arg('only') ? arg('only').split(',') : null;

const FAN_NEW = {
  name: 'FAN', fullName: 'Столб со светильником FAN', sku: '',
  brand: 'matkasym-shaar', set: 'mazza-seyil', category: 'Остальное освещение', maker: 'matkasym',
  pdfPage: 'Освещение MAZZA SEYIL', productStatus: 'for_sale', kitType: 'dependent',
  price: 0, priceUndefined: true, currency: 'KGS', unit: 'шт',
  stockStatus: 'out_of_stock', isOnOrder: true, isNew: true,
  dimensions: 'Высота-3метр',
  specs: [
    { key: 'Высота', value: '3 м' },
    { key: 'Вынос консолей', value: '88 см' },
    { key: 'Профиль', value: '100×100×2 мм' },
    { key: 'Фланец', value: '250×250×6 мм' },
    { key: 'Светильники', value: '2 шт., FAN YZ-003' },
    { key: 'Подсветка', value: 'LED-лента в прорезях столба' },
    { key: 'Цвет', value: 'антрацит' },
  ],
  description: 'Парковый столб из квадратного профиля с двумя консолями: в каждой встроен LED-светильник, по граням столба идёт светодиодная подсветка. Крепление на фланце с косынками.',
};

const JOBS = [
  { key: 'f1', id: '6b08fb0f6bf73eeeb17e8f3b', dir: '04 Урна F1 (ДУ0188.2)', skip: ['05', '07'] },
  { key: 'g3', id: '69f2d85050420bce3b53b6ff', dir: '05 Эко урна G3 (ДУ0079)', skip: ['06', '07'] },
  { key: 'g4', id: '69f2d85050420bce3b53b700', dir: '06 Эко урна G4 (ДУ0080)', skip: ['06', '07'] },
  { key: 'sw', id: '69f2d85050420bce3b53b709', dir: '07 Эко урна SW (СЗ0049)', skip: ['09', '10'] },
  { key: 'sw2', id: '69f2d85050420bce3b53b70a', dir: '08 Эко урна SW2 (СЗ0049)', skip: ['09', '10'] },
  { key: 'fan', id: null, create: FAN_NEW, dir: '09 Столб со светильником (СЗ0402)', skip: [] },
  { key: 'skeit', id: '6ae5c8112600514b6a809ffa', dir: '10 Фонарь направленного освещения 8 м (СЗ0370)', skip: [] },
  { key: 'seyil', id: '6a23c2629c5e3c48479dacff', dir: '11 Скамейка Seyil (ДУ0211)', skip: [] },
].filter(j => !ONLY || ONLY.includes(j.key));

const framesOf = (j) => {
  const d = path.join(ROOT, j.dir, 'рендеры');
  return fs.readdirSync(d).filter(f => /^\d\d .*\.png$/.test(f) && !j.skip.includes(f.slice(0, 2))).sort().map(f => path.join(d, f));
};

(async () => {
  await mongoose.connect(uri);
  const plan = [];
  for (const j of JOBS) {
    const files = framesOf(j);
    let p = null;
    if (j.id) { p = await Product.findById(j.id).lean(); if (!p) throw new Error('нет карточки ' + j.id); }
    else { p = await Product.findOne({ fullName: j.create.fullName }).lean(); if (p) j.id = String(p._id); }
    console.log(`\n## ${j.key}: ${p ? p.fullName + ' (' + j.id + ')' : 'НОВАЯ карточка «' + j.create.fullName + '»'} | сейчас фото: ${p ? (p.images || []).length : 0} → ${files.length}`);
    files.forEach((f, i) => console.log(`  ${i + 1}. ${path.basename(f)}`));
    plan.push({ j, p, files });
  }
  if (!APPLY) { console.log('\nПредпросмотр. Для записи: --apply'); return mongoose.disconnect(); }

  const bk = path.join(__dirname, `backup-render-photos-2026-11-30-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(bk, JSON.stringify(plan.filter(x => x.p).map(({ p }) => ({ _id: p._id, images: p.images || [], driveImages: p.driveImages || [] })), null, 1));
  console.log('\nбэкап', bk);

  for (const { j, p, files } of plan) {
    const stamp = Date.now(); const urls = [];
    for (const [i, f] of files.entries()) {
      const buf = await sharp(f).resize(1600, 1600, { fit: 'inside' }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
      urls.push(await storage.put(`products/${j.key}-3d/${stamp}-${String(i + 1).padStart(2, '0')}.png`, buf, 'image/png'));
    }
    if (p) { await Product.updateOne({ _id: p._id }, { $set: { images: urls } }); console.log(`✓ ${j.key}: ${urls.length} фото`); }
    else {
      const n = await Product.create({ ...j.create, images: urls });
      // isNew в схеме ломает timestamps → createdAt ставим напрямую (см. CLAUDE.md, «Грабли»)
      const now = new Date(); await Product.collection.updateOne({ _id: n._id }, { $set: { createdAt: now, updatedAt: now } });
      console.log(`✓ ${j.key}: создана карточка ${n._id}, ${urls.length} фото`);
    }
  }
  await mongoose.disconnect();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
