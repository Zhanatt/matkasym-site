/**
 * Картинки позиций справочника 1С (сырьё, крепёж, товары) — для «Справочника 1С» и API отдела разработки.
 * На карточки товаров сайта отсюда ничего не пишется.
 *
 * Скрипт 1С шлёт двумя шагами, по ключу обмена:
 *   plan  — { have: [[код, название, версия], ...] } — у каких позиций в 1С сейчас есть картинка.
 *           Позиции, у которых картинки больше нет, сайт забывает. → номера строк have, которые надо прислать
 *   send  — { photos: [[код, название, версия, расширение, base64], ...] } — сами картинки, кусками.
 * Картинку режем и кладём в R2 (lib/media.js saveImage, папка 1c), одинаковая ложится в одно место.
 */
const StockPhoto = require('../models/StockPhoto');
const { readable, formatOf } = require('./imageFormats');

const PHOTO_BASES = ['matkasym'];
const MAX_BYTES = 12 * 1024 * 1024;     // одна картинка
const MAX_HAVE = 50000;
// Что сайт умеет читать. Поднять, когда научили новому формату: не прочитанные раньше картинки скрипт пришлёт ещё раз, по одному разу.
// 2 — BMP
const DECODER = 2;
const NOT_IMAGE = /не картинка|unsupported image|input buffer|пустая|больше \d+ МБ|строка испорчена/i;
const keyOf = (code, name) => `${String(code || '').trim()}|${String(name || '').trim()}`;
const str = (x, n) => String(x ?? '').trim().slice(0, n);

/** have → номера строк, которые надо прислать (нет у нас или другая версия). Пропавшие из 1С — забываем */
async function plan(base, body, { Photo = StockPhoto } = {}) {
  if (!PHOTO_BASES.includes(base)) throw new Error('Картинки принимаем только для Matkasym.');
  const have = Array.isArray(body?.have) ? body.have : null;
  if (!have || have.length > MAX_HAVE || !have.every(r => Array.isArray(r) && r.length === 3 && str(r[1], 300)))
    throw new Error('Список картинок испорчен.');
  const known = new Map((await Photo.find({ base }, { code: 1, name: 1, ver: 1, url: 1, dec: 1 }).lean()).map(p => [keyOf(p.code, p.name), p]));
  const need = [], seen = new Set();
  have.forEach((r, i) => {
    const k = keyOf(r[0], r[1]);
    seen.add(k);
    const p = known.get(k);
    if (!p || p.ver !== str(r[2], 100) || (!p.url && (p.dec || 0) < DECODER)) need.push(i);
  });
  const gone = [...known.entries()].filter(([k]) => !seen.has(k)).map(([, p]) => p._id);
  if (gone.length) await Photo.deleteMany({ _id: { $in: gone } });
  return { need, gone: gone.length, total: have.length };
}

/** photos → сохранить. Ошибка одной картинки остальным не мешает. → { saved, failed: [название: причина] } */
async function accept(base, body, { Photo = StockPhoto, saveImage = require('./media').saveImage } = {}) {
  if (!PHOTO_BASES.includes(base)) throw new Error('Картинки принимаем только для Matkasym.');
  const list = Array.isArray(body?.photos) ? body.photos : null;
  if (!list || list.length > 500) throw new Error('Посылка картинок испорчена.');
  let saved = 0;
  const failed = [];
  for (const r of list) {
    const name = Array.isArray(r) ? str(r[1], 300) : '';
    try {
      if (!name || r.length !== 5 || typeof r[4] !== 'string') throw new Error('строка испорчена');
      const buf = Buffer.from(r[4].replace(/\s+/g, ''), 'base64');
      if (!buf.length) throw new Error('пустая');
      if (buf.length > MAX_BYTES) throw new Error(`больше ${MAX_BYTES / 1024 / 1024} МБ`);
      let url;
      try { url = await saveImage(await readable(buf), { folder: '1c' }); }
      catch (e) {
        if (!/unsupported image|input buffer|не картинка/i.test(e.message) || /формат /.test(e.message)) throw e;
        const f = formatOf(buf);
        throw new Error(`${e.message} (${f ? 'формат ' + f : 'начало файла ' + buf.slice(0, 8).toString('hex')})`);
      }
      await Photo.updateOne({ base, code: str(r[0], 100), name }, { $set: { ver: str(r[2], 100), url, error: '' } }, { upsert: true });
      saved++;
    } catch (e) {
      failed.push(`${name || '?'}: ${e.message}`);
      // Не картинка (формат, который не читаем) — запомнить версию, чтобы не слать её каждый раз. Сбой хранилища — пусть пришлёт снова
      if (name && Array.isArray(r) && NOT_IMAGE.test(e.message))
        await Photo.updateOne({ base, code: str(r[0], 100), name }, { $set: { ver: str(r[2], 100), url: '', error: e.message.slice(0, 200), dec: DECODER } }, { upsert: true }).catch(() => {});
    }
  }
  return { saved, failed };
}

/** { «код|название»: url } для поиска по справочнику */
async function urls(base, { Photo = StockPhoto } = {}) {
  const map = {};
  for (const p of await Photo.find({ base, url: { $ne: '' } }, { code: 1, name: 1, url: 1 }).lean()) map[keyOf(p.code, p.name)] = p.url;
  return map;
}

module.exports = { PHOTO_BASES, DECODER, plan, accept, urls, keyOf };
