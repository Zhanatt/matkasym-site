/**
 * Картинки, которые sharp сам не читает, — то, что бывает в старых базах 1С.
 * BMP (Windows-растр) перекладываем в PNG сами; про остальное хотя бы называем формат в ошибке.
 * Используется в lib/stockPhotos.js перед media.saveImage.
 */

/** Имя формата по первым байтам — для понятной ошибки */
function formatOf(buf) {
  if (!buf || buf.length < 4) return '';
  const b = buf, s = buf.slice(0, 12).toString('latin1');
  if (b[0] === 0xff && b[1] === 0xd8) return 'JPEG';
  if (s.startsWith('\x89PNG')) return 'PNG';
  if (s.startsWith('GIF8')) return 'GIF';
  if (s.startsWith('BM')) return 'BMP';
  if (s.startsWith('II*\0') || s.startsWith('MM\0*')) return 'TIFF';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'WEBP';
  if (b.readUInt32LE(0) === 0x9ac6cdd7) return 'WMF';
  if (b.length >= 44 && b.readUInt32LE(0) === 1 && b.slice(40, 44).toString('latin1') === ' EMF') return 'EMF';
  if (b.readUInt32LE(0) === 0x00010000) return 'ICO';
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return 'OLE';   // упакованный объект Windows
  if (s.includes('ftypheic') || s.includes('ftypmif1')) return 'HEIC';
  return '';
}

/**
 * BMP → { data: RGBA, width, height }. Без сжатия (BI_RGB) и с масками (BI_BITFIELDS),
 * 1/4/8 бит с палитрой, 16/24/32 бит, снизу вверх и сверху вниз. RLE и встроенный JPEG/PNG — ошибка.
 */
function decodeBmp(buf) {
  if (buf.length < 26 || buf.toString('latin1', 0, 2) !== 'BM') throw new Error('не BMP');
  const off = buf.readUInt32LE(10), hs = buf.readUInt32LE(14);
  let w, h, bpp, comp = 0, colors = 0;
  if (hs === 12) { w = buf.readUInt16LE(18); h = buf.readInt16LE(20); bpp = buf.readUInt16LE(24); }
  else {
    if (hs < 40 || buf.length < 14 + 40) throw new Error('BMP испорчен');
    w = buf.readInt32LE(18); h = buf.readInt32LE(22); bpp = buf.readUInt16LE(28);
    comp = buf.readUInt32LE(30); colors = buf.readUInt32LE(46);
  }
  const topDown = h < 0; h = Math.abs(h);
  if (!(w > 0 && h > 0) || w * h > 40e6) throw new Error('BMP: странный размер');
  if (comp !== 0 && comp !== 3 && comp !== 6) throw new Error(`BMP со сжатием ${comp} не читаем`);

  let masks = null;
  if (comp === 3 || comp === 6) {
    const at = hs >= 52 ? 14 + 40 : 14 + hs;                    // маски — в заголовке (v4/v5) или сразу за ним
    masks = [buf.readUInt32LE(at), buf.readUInt32LE(at + 4), buf.readUInt32LE(at + 8), hs >= 56 || comp === 6 ? buf.readUInt32LE(at + 12) : 0];
  } else if (bpp === 16) masks = [0x7c00, 0x03e0, 0x001f, 0];
  else if (bpp === 32) masks = [0xff0000, 0xff00, 0xff, 0];

  let pal = null;
  if (bpp <= 8) {
    const n = colors || (1 << bpp), step = hs === 12 ? 3 : 4, at = 14 + hs;
    pal = [];
    for (let i = 0; i < n && at + i * step + 2 < buf.length; i++) pal.push([buf[at + i * step + 2], buf[at + i * step + 1], buf[at + i * step]]);
  }
  const ch = m => { if (!m) return null; let sh = 0; while (!((m >> sh) & 1)) sh++; const max = m >>> sh; return v => Math.round(((v & m) >>> sh) * 255 / max); };
  const [cr, cg, cb, ca] = masks ? masks.map(ch) : [];

  const stride = Math.floor((w * bpp + 31) / 32) * 4;
  if (off + stride * h > buf.length) throw new Error('BMP обрезан');
  const out = Buffer.alloc(w * h * 4);
  let anyAlpha = false;
  for (let y = 0; y < h; y++) {
    const row = off + (topDown ? y : h - 1 - y) * stride;
    for (let x = 0; x < w; x++) {
      let r, g, b, a = 255;
      if (bpp === 24) { b = buf[row + x * 3]; g = buf[row + x * 3 + 1]; r = buf[row + x * 3 + 2]; }
      else if (bpp === 32 || bpp === 16) {
        const v = bpp === 32 ? buf.readUInt32LE(row + x * 4) : buf.readUInt16LE(row + x * 2);
        r = cr(v); g = cg(v); b = cb(v); if (ca) { a = ca(v); if (a) anyAlpha = true; }
      } else if (bpp === 8 || bpp === 4 || bpp === 1) {
        const bit = x * bpp, byte = buf[row + (bit >> 3)], i = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        [r, g, b] = pal[i] || [0, 0, 0];
      } else throw new Error(`BMP ${bpp} бит не читаем`);
      const o = (y * w + x) * 4; out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
    }
  }
  if (ca && !anyAlpha) for (let i = 3; i < out.length; i += 4) out[i] = 255;   // маска альфы есть, но вся нулевая — значит непрозрачная
  return { data: out, width: w, height: h };
}

/** То, что sharp не прочтёт, переложить в PNG; остальное вернуть как есть. Неподдержанное — ошибка с именем формата */
async function readable(buf, { sharp = require('sharp') } = {}) {
  const f = formatOf(buf);
  if (f === 'BMP') {
    const { data, width, height } = decodeBmp(buf);
    return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  }
  if (f === 'WMF' || f === 'EMF' || f === 'OLE') throw new Error(`формат ${f} не картинка, а рисунок Windows — сохраните её в 1С как JPG или PNG`);
  return buf;
}

module.exports = { formatOf, decodeBmp, readable };
