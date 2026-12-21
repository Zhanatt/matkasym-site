/**
 * 21.12.2026 (2) — фото для оставшихся карточек 0-TASTANDY без фото.
 *  - F2 ← рендеры «19 Урна двухсекционная (ДУ0188.2, Этап)/рендеры/Студия» (Google Диск).
 *  - BP 40 л (Синяя-жёлтая / Синяя / Серая-Красная) ← рендеры «28 Урна BP (ДУ0116)», перекраска по цвету.
 *  - BP 40 л A BANK (жёлтая/зелёная/красная) ← вариант из техлиста SHAAR + вид сбоку и сзади (корпус белый RAL 9010).
 * Готовые JPG — в папке --dir. Без --apply только печатает. Бэкап — scripts/backup-tashtandy-photos-2-<ts>.json
 */
const fs=require('fs'),path=require('path');require('dotenv').config({path:path.join(__dirname,'..','.env')});
const mongoose=require('mongoose');const uri=require('../lib/atlas');const {saveImage}=require('../lib/media');
const APPLY=process.argv.includes('--apply');const DIR=process.argv.find(a=>a.startsWith('--dir='))?.slice(6);
const F2DIR='/Users/zhanat/Library/CloudStorage/GoogleDrive-toktosunov.janat.pivu.1.19@gmail.com/Мой диск/MATKASYM 3D рендеры/19 Урна двухсекционная (ДУ0188.2, Этап)/рендеры/Студия';
const r=(v)=>['01','02','03','04'].map(n=>path.join(DIR,`${v}_${n}.jpg`));
const PLAN={
 '6b22343d6da522fe55adf3cf':['01_hero','02_front','03_side','04_back','05_top','06_open'].map(f=>path.join(F2DIR,f+'.jpg')),
 '6a599edd7ea85014c74f6ea7':r('orig'),
 '6aa9422485084758f3dd0b0e':r('blue'),
 '6a7ec10c65f3c690d0e5d4a2':r('grey_red'),
 '6af1781353924e6aa16a4757':[path.join(DIR,'abank_yellow.jpg'),path.join(DIR,'ab_yellow_03.jpg'),path.join(DIR,'ab_yellow_04.jpg')],
 '6af1781353924e6aa16a475b':[path.join(DIR,'abank_green.jpg'),path.join(DIR,'ab_green_03.jpg'),path.join(DIR,'ab_green_04.jpg')],
 '6af1781353924e6aa16a4759':[path.join(DIR,'abank_red.jpg'),path.join(DIR,'ab_red_03.jpg'),path.join(DIR,'ab_red_04.jpg')],
};
(async()=>{await mongoose.connect(uri);const P=mongoose.connection.db.collection('products');const {ObjectId}=mongoose.Types;
 const before=await P.find({_id:{$in:Object.keys(PLAN).map(i=>new ObjectId(i))}}).project({images:1,name:1}).toArray();
 for(const b of before){const fl=PLAN[b._id];if(b.images?.length){console.log('ПРОПУСК, есть фото:',b.name);delete PLAN[b._id];continue}
  for(const f of fl) if(!fs.existsSync(f)) throw new Error('нет файла '+f);console.log(b.name,'→',fl.length,'фото')}
 if(!APPLY) return process.exit();
 fs.writeFileSync(path.join(__dirname,`backup-tashtandy-photos-2-${Date.now()}.json`),JSON.stringify(before,null,1));
 for(const [id,fl] of Object.entries(PLAN)){const urls=[];for(const f of fl) urls.push(await saveImage(fs.readFileSync(f),{folder:'products'}));
  await P.updateOne({_id:new ObjectId(id)},{$set:{images:urls}});console.log('ok',id,urls[0]);}
 process.exit();})().catch(e=>{console.error(e);process.exit(1)});
