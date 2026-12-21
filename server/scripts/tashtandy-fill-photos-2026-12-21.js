/**
 * 21.12.2026 — фото для карточек 0-TASTANDY, заведённых из 1С без фото.
 *  - «Мусорная урна F1» ← фото карточки «Урна F1» (3D-рендеры).
 *  - «Мусарная урна 60 л "Plaza"» ← фото «Эко урна Plaza».
 *  - «TEGEREK 35 л» синяя/чёрная — та же урна ДУ0095 (Ø236×575), что «Эко урна G Tegerek»;
 *    студийный кадр перекрашен под RAL 5005 / 9005 (папка с JPG — аргумент).
 * Без --apply только печатает. Бэкап — scripts/backup-tashtandy-photos-<ts>.json
 */
const fs=require('fs'),path=require('path');require('dotenv').config({path:path.join(__dirname,'..','.env')});
const mongoose=require('mongoose');const uri=require('../lib/atlas');const {saveImage}=require('../lib/media');
const APPLY=process.argv.includes('--apply');const DIR=process.argv.find(a=>a.startsWith('--dir='))?.slice(6);
const {ObjectId}=mongoose.Types;
const COPY={'6b22343d6da522fe55adf3cd':'6b08fb0f6bf73eeeb17e8f3b','6b22343c6da522fe55adf3c5':'69f2d85050420bce3b53b70e'};
const FILES={'6a7ec10d65f3c690d0e5d4a8':'teg_9e66d108226c5314_blue.jpg','6a7ec10d65f3c690d0e5d4a4':'teg_9e66d108226c5314_black.jpg'};
(async()=>{await mongoose.connect(uri);const P=mongoose.connection.db.collection('products');
 const ids=[...Object.keys(COPY),...Object.keys(FILES)].map(i=>new ObjectId(i));
 const before=await P.find({_id:{$in:ids}}).project({images:1,name:1}).toArray();
 const plan={};
 for(const [to,from] of Object.entries(COPY)){const s=await P.findOne({_id:new ObjectId(from)});plan[to]=s.images;}
 for(const [to,f] of Object.entries(FILES)) plan[to]=APPLY?[await saveImage(fs.readFileSync(path.join(DIR,f)),{folder:'products'})]:['(загрузка '+f+')'];
 for(const b of before){if(b.images?.length){console.log('ПРОПУСК, уже есть фото:',b.name);delete plan[b._id]}}
 for(const b of before) if(plan[b._id]) console.log(b.name,'→',plan[b._id].length,'фото');
 if(!APPLY) return process.exit();
 fs.writeFileSync(path.join(__dirname,`backup-tashtandy-photos-${Date.now()}.json`),JSON.stringify(before,null,1));
 for(const [id,imgs] of Object.entries(plan)) await P.updateOne({_id:new ObjectId(id)},{$set:{images:imgs}});
 console.log('записано');process.exit();})().catch(e=>{console.error(e);process.exit(1)});
