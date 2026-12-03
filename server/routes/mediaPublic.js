// Публичные преобразования фото из R2 — то, что раньше делал Cloudinary на лету.
//
// GET /api/media/ig/post/<ключ R2>   — jpeg 1080 px с полями до пропорций 4:5 (лента Instagram)
// GET /api/media/ig/story/<ключ R2>  — то же до 9:16 (сторис)
// Meta качает картинку сама, по публичной ссылке, и принимает только baseline jpeg
// в пропорциях от 4:5 до 1.91:1 — иначе «Media aspect ratio not supported».
// Берём только файлы нашего бакета (ключ img/…/full.jpg), чтобы не быть открытым прокси.
const router = require('express').Router();
const storage = require('../lib/storage');

const cache = new Map();   // ключ → Buffer; публикаций мало, держим последние 30
const CACHE_MAX = 30;

router.get(/^\/ig\/(post|story)\/(img\/.+\/full\.jpg)$/, async (req, res) => {
  const [type, key] = [req.params[0], req.params[1]];
  const ck = `${type}:${key}`;
  try {
    let out = cache.get(ck);
    if (!out) {
      const r = await fetch(storage.publicUrl(key));
      if (!r.ok) return res.status(404).end();
      const sharp = require('sharp');
      const src = sharp(Buffer.from(await r.arrayBuffer()));
      const { width, height } = await src.metadata();
      const W = 1080, H = type === 'story' ? 1920 : 1350;
      const ratio = width / height;
      // Сторис — всегда 9:16. Пост — поля только если фото уже 4:5 (выше), шире 1.91:1 — тоже поля.
      let w = W, h = H;
      if (type === 'post' && ratio >= 0.8 && ratio <= 1.91) h = Math.round(W / ratio);
      else if (type === 'post' && ratio > 1.91) h = Math.round(W / 1.91);
      out = await src
        .resize({ width: w, height: h, fit: 'contain', background: '#ffffff' })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 88, progressive: false })
        .toBuffer();
      cache.set(ck, out);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    }
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' }).send(out);
  } catch (e) {
    console.error('[media/ig]', key, e.message);
    res.status(500).end();
  }
});

module.exports = router;
