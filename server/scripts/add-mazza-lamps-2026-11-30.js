/**
 * 4 новых фонаря в сет MAZZA SEYIL (30.11.2026, по картинкам пользователя): Kanat, Kosh Kol, Butak, Chagylgan.
 * Цена — «индивидуальный» (0, priceUndefined), высота — до 4 м (сказал пользователь). Названия придуманы по просьбе пользователя.
 * Фото → R2 products/mazza-lamps/ (Cloudinary отключён): первое — на белом фоне, второе — на объекте.
 * Без --apply только печатает. С --apply создаёт карточки (createdAt проставляется через collection — см. CLAUDE.md).
 */
const mongoose=require('mongoose'); const path=require('path'); const sharp=require('sharp');
require('dotenv').config({path:path.join(__dirname,'..','.env')});
const uri=require('../lib/atlas'); const Product=require('../models/Product'); const ProductLog=require('../models/ProductLog'); const storage=require('../lib/storage');
const DL='/Users/zhanat/Downloads';
const LAMPS=[
 { key:'kanat', name:'Kanat', full:'Фонарь Kanat', desc:'Г-образный парковый фонарь из квадратного профиля: верхняя консоль и вторая — ниже, под углом в другую сторону. В каждой консоли по два LED-модуля.',
   lights:'2 консоли, по 2 LED-модуля', files:['Современный уличный фонарь с тёплой подсветкой.png','Современная аллея в сумерках.png'] },
 { key:'koshKol', name:'Kosh Kol', full:'Фонарь Kosh Kol', desc:'Двухрожковый фонарь: две прямые консоли в разные стороны на разной высоте, светильник с LED-матрицей на конце каждой.',
   lights:'2 консоли, LED-матрица', files:['Современный двухрожковый уличный фонарь.png','Современный фонарь у урбанистического фасада.png'] },
 { key:'butak', name:'Butak', full:'Фонарь Butak', desc:'Y-образный фонарь: верх столба загибается под углом и заканчивается LED-светильником, ниже — короткая боковая ветка.',
   lights:'1 LED-светильник в наклонной консоли', files:['Современный уличный светильник на опоре.png','Современный уличный светильник с LED-модулем.png'] },
 { key:'chagylgan', name:'Chagylgan', full:'Фонарь Chagylgan', desc:'Фонарь-зигзаг: столб изгибается «>», в изломе — LED-модуль из четырёх светодиодов.',
   lights:'LED-модуль, 4 светодиода', files:['Современный уличный светильник Z-образной формы.png','Урбанистическая площадь под ясным небом.png'] },
];
const APPLY=process.argv.includes('--apply');
(async()=>{
 await mongoose.connect(uri);
 const fan=await Product.findById('6b0c80b74e1786195ef19f4a').lean();
 for(const L of LAMPS){
  const ex=await Product.findOne({set:'mazza-seyil',name:L.name}).lean();
  console.log(`${ex?'УЖЕ ЕСТЬ':'новый'}: ${L.full} | ${L.files.join(' + ')}`);
  if(!APPLY||ex) continue;
  const urls=[]; const stamp=Date.now();
  for(const [i,f] of L.files.entries()){
   const buf=await sharp(path.join(DL,f)).resize(1600,1600,{fit:'inside',withoutEnlargement:true}).jpeg({quality:92,chromaSubsampling:'4:4:4'}).toBuffer();
   urls.push(await storage.put(`products/mazza-lamps/${L.key}-${stamp}-${i+1}.jpg`,buf,'image/jpeg'));
  }
  const doc=await Product.create({ name:L.name, fullName:L.full, sku:'', brand:'matkasym-shaar', set:'mazza-seyil', category:fan.category,
    productStatus:fan.productStatus, unit:'шт', price:0, priceUndefined:true, stock:0, images:urls, dimensions:'Высота до 4 м', description:L.desc,
    specs:[{key:'Тип',value:'Парковый фонарь'},{key:'Высота',value:'до 4 м'},{key:'Профиль',value:'квадратная труба'},{key:'Светильники',value:L.lights},{key:'Цвет',value:'чёрный'}] });
  await Product.collection.updateOne({_id:doc._id},{$set:{createdAt:new Date(),updatedAt:new Date()}});
  await ProductLog.create({action:'added',productId:doc._id,productName:L.full,sku:'',brand:'matkasym-shaar',source:'manual',changedBy:{name:'Claude (по просьбе Жаната)'}});
  console.log('  ✓ создан',String(doc._id),urls[0]);
 }
 if(!APPLY) console.log('\nПредпросмотр. Для записи: --apply');
 await mongoose.disconnect();
})().catch(e=>{console.error('ERR',e.message);process.exit(1)});
