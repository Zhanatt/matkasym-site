// Файл для сервера 1С: node server/1c/build.js <папка>
//
// Один файл вместо двух: начало читает cmd, остальное — cscript. Всё латиницей (русские буквы
// как \uXXXX), поэтому ни кодировка, ни пересылка его не портят. Кладём ещё и копией .txt:
// при скачивании из чата .cmd и .js меняют расширение, а .txt остаётся собой.
const fs   = require('fs');
const path = require('path');

const read  = f => fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/\r\n/g, '\n');
const ascii = s => s.replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function bundle() {
  // Комментарии убираем: в \uXXXX их не прочесть. Только целые строки и шапку — внутрь кода не лезем
  const js = read('ostatki.js').replace(/^\/\*[\s\S]*?\*\/\n/, '')
    .split('\n').filter(l => !/^\s*(\/\/|\/\*\*.*\*\/\s*$)/.test(l)).join('\n')
    .replace(/[ \t]+\/\/ [^'"\n]*[^\x00-\x7f][^'"\n]*$/gm, '');
  return (read('ostatki.cmd') + ascii(js)).replace(/\n/g, '\r\n');
}
function build(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['ostatki.txt', 'ostatki.cmd']) fs.writeFileSync(path.join(dir, name), bundle(), 'latin1');
}
if (require.main === module) {
  if (!process.argv[2]) { console.error('Укажите папку'); process.exit(1); }
  build(process.argv[2]);
}
module.exports = { build, bundle };
