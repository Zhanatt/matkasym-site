// Фото и файлы сайта в Cloudflare R2 — замена Cloudinary (аккаунт отключён за неуплату 24.11.2026).
//
// У R2 нет ресайза на лету, поэтому размеры готовим при загрузке:
//   img/<папка>/<хэш>/full.jpg   — основная ссылка, её и храним в базе (до 1600 px по ширине, baseline jpeg —
//                                  годится и для Instagram/Telegram/Битрикс, и для «скачать фото»)
//   img/<папка>/<хэш>/w200.webp, w400.webp, w800.webp — превью; их подставляет cloudinaryOpt на клиенте
// Хэш — от содержимого исходника: один и тот же снимок, загруженный дважды, ложится в одно место,
// а перенос из Cloudinary можно перезапускать без дублей.
//
// Не-картинки (PDF, видео, Excel) кладём как есть: files/<папка>/<хэш>/<имя файла>.
const crypto = require('crypto');
const path = require('path');
const storage = require('./storage');

const WIDTHS = [200, 400, 800];
const FULL_W = 1600;

const hashOf = buf => crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
const cleanFolder = f => String(f || 'misc').replace(/^matkasym\/?/, '').replace(/[^a-z0-9/_-]+/gi, '-').replace(/^\/+|\/+$/g, '') || 'misc';

const IMG_RE = /\/img\/.+\/full\.jpg$/;
const isR2Image = url => storage.isOurUrl(url) && IMG_RE.test(String(url).split('?')[0]);

async function saveImage(buffer, { folder = 'products' } = {}) {
  const sharp = require('sharp');
  const base = `img/${cleanFolder(folder)}/${hashOf(buffer)}`;
  const fullKey = `${base}/full.jpg`;
  if (await storage.exists(fullKey)) return storage.publicUrl(fullKey);   // уже загружали этот снимок

  const src = sharp(buffer, { failOn: 'none', animated: false }).rotate();   // rotate() — поворот по EXIF с телефона
  const meta = await src.metadata();
  if (!meta.width) throw new Error('не картинка');

  // Превью — webp с прозрачностью (карточки товаров на PNG без фона)
  for (const w of WIDTHS) {
    const out = await src.clone().resize({ width: w, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
    await storage.put(`${base}/w${w}.webp`, out, 'image/webp');
  }
  // full — последним: по нему проверяем «уже загружено», значит превью к этому моменту на месте
  const full = await src.clone()
    .resize({ width: FULL_W, height: FULL_W * 2, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85, progressive: false, mozjpeg: false })
    .toBuffer();
  return storage.put(fullKey, full, 'image/jpeg');
}

const MIME = { '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xls': 'application/vnd.ms-excel', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.dwg': 'application/acad', '.dxf': 'application/dxf', '.zip': 'application/zip' };

async function saveFile(buffer, fileName, { folder = 'files', contentType } = {}) {
  const ext = path.extname(fileName || '').toLowerCase();
  const safe = String(fileName || `file${ext}`).replace(/[\\/:*?"<>|#%]+/g, '_').slice(-120);
  const key = `files/${cleanFolder(folder)}/${hashOf(buffer)}/${safe}`;
  if (await storage.exists(key)) return storage.publicUrl(key);
  return storage.put(key, buffer, contentType || MIME[ext] || 'application/octet-stream', { fileName: safe });
}

// Картинку — с нарезкой, остальное — как есть. Если sharp не смог прочитать «картинку» (HEIC и т.п.) — тоже как есть.
async function saveUpload(buffer, fileName, mimetype, { folder } = {}) {
  const ext = path.extname(fileName || '').toLowerCase();
  const looksImage = /^image\//.test(mimetype || '') || /^\.(jpe?g|png|webp|gif|bmp|tiff?|avif)$/.test(ext);
  if (looksImage && !/svg/.test(mimetype || '')) {
    try { return { url: await saveImage(buffer, { folder }), kind: 'image' }; }
    catch (e) { console.warn('[media] не удалось обработать как картинку:', fileName, e.message); }
  }
  return { url: await saveFile(buffer, fileName, { folder: folder || 'files', contentType: mimetype }), kind: 'file' };
}

// Удалить из R2: у картинки — все размеры, у файла — сам файл. Чужие ссылки (Cloudinary и пр.) не трогаем.
async function removeMedia(url) {
  const key = storage.keyFromUrl(url);
  if (!key) return false;
  if (IMG_RE.test('/' + key)) {
    const base = key.replace(/\/full\.jpg$/, '');
    await Promise.all([`${base}/full.jpg`, ...WIDTHS.map(w => `${base}/w${w}.webp`)].map(k => storage.remove(k).catch(() => {})));
  } else await storage.remove(key);
  return true;
}

// Ссылка на размер для серверных потребителей (PDF-каталог, Битрикс и т.п.)
function sized(url, width) {
  if (!isR2Image(url) || !width) return url;
  const w = WIDTHS.find(x => x >= width);
  return w ? String(url).replace(/\/full\.jpg$/, `/w${w}.webp`) : url;
}

// Исходник загрузки остатков/цен/продаж (Excel) — для ссылки из журнала. Та же подпись, что была у Cloudinary.
function uploadRawBuffer(buffer, folder, filename) {
  const ext = buffer[0] === 0x50 && buffer[1] === 0x4b ? '.xlsx' : buffer[0] === 0xd0 && buffer[1] === 0xcf ? '.xls' : '';
  return saveFile(buffer, `${filename}${ext}`, { folder });
}

module.exports = { uploadRawBuffer, saveImage, saveFile, saveUpload, removeMedia, isR2Image, sized, WIDTHS };
