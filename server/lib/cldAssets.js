// Картинки свёрстанных каталогов, которые жили в Cloudinary (аккаунт отключён, отдаёт 401 на всё).
// Скрипты сборки по-прежнему строят ссылки Cloudinary — с обрезкой, размером, вырезанным фоном, —
// а перед печатью fromCld() меняет каждую на готовый файл в R2 (catalog-assets/cld/…).
// Таблица — server/data/cld-catalog-assets.json: «ссылка Cloudinary как в вёрстке» → «файл в R2».
// Файлы 19.12.2026 вынуты из полных PDF от 30.11 (pdfimages; уже обрезанные и нужной ширины) и сопоставлены
// со ссылками по порядку картинок на страницах.
//
// Новых картинок в Cloudinary не заводить: кладите файл в R2 и пишите в вёрстку его ссылку.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'cld-catalog-assets.json');
let map;
const load = () => (map ??= fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {});

const CLD_RE = /https:\/\/res\.cloudinary\.com\/[^"'\s)<>]+/g;
// В HTML амперсанды бывают экранированы, а версия v123 в ссылке иногда есть, иногда нет — сверяем без неё
const norm = u => u.replace(/&amp;/g, '&').replace(/\/v\d+\//, '/');

function lookup(url) {
  const m = load();
  if (m[url]) return m[url];
  const n = norm(url);
  for (const [k, v] of Object.entries(m)) if (norm(k) === n) return v;
  return null;
}

// Заменить все известные ссылки; неизвестные перечислить — с ними каталог выйдет с дырами
function fromCld(html) {
  const missing = new Set();
  const out = html.replace(CLD_RE, u => lookup(u) || (missing.add(u), u));
  if (missing.size) {
    console.warn(`  ⚠ ${missing.size} картинок Cloudinary без замены в R2 (в каталоге будут пустые места):`);
    for (const u of missing) console.warn('    ' + u);
    if (process.env.CLD_STRICT) throw new Error(`нет замены для ${missing.size} картинок Cloudinary`);
  }
  return out;
}

module.exports = { fromCld, lookup, CLD_RE, FILE };
