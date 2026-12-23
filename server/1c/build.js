// Файлы для сервера 1С: node server/1c/build.js <папка>
// cscript понимает русские буквы в скрипте только в UTF-16, в репозитории он лежит обычным UTF-8.
const fs   = require('fs');
const path = require('path');

const crlf = s => s.replace(/\r?\n/g, '\r\n');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
function build(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ostatki.js'), '\uFEFF' + crlf(read('ostatki.js')), 'utf16le');
  fs.writeFileSync(path.join(dir, 'ostatki.cmd'), crlf(read('ostatki.cmd')), 'latin1');
}
if (require.main === module) {
  if (!process.argv[2]) { console.error('Укажите папку'); process.exit(1); }
  build(process.argv[2]);
}
module.exports = { build };
