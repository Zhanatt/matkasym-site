/**
 * Собирает файл для кнопки «Обновить цифры» на /admin/ads из папки с таблицами отчёта.
 *   node server/scripts/ad-report-file.js shaar <папка> 2026-01-31T18:15+06:00 > shaar.json
 * В папке: *-po-dnyam.csv, *-crm.csv, *-bitrix.csv, *-bitrix-otkuda.csv, *-itog-sdelok.csv, *-prodazhi-po-dnyam.csv, *-vse-prodazhi.csv (и .txt с пояснением), *-lidy.csv (сделки с рекламы по дню обращения), *-mesyacy.csv (курс), *-shagi.csv (причина и действие на каждом шаге: wrote, bitrix, worked, sold), *-poteri.csv, *-zametki.json
 * и, если менялись ролики, *-roliki.json: [{ ad, title, url, cover }], cover — data:image/jpeg;base64,…
 * Сами таблицы и готовый файл в репозиторий не кладём: он открыт всем.
 */
const fs = require('fs'), path = require('path');
const { read, warnings } = require('../lib/adReports');
const NAMES = { days: 'po-dnyam.csv', crm: 'crm.csv', bitrix: 'bitrix.csv', bitrixads: 'bitrix-otkuda.csv', result: 'itog-sdelok.csv', sales: 'prodazhi-po-dnyam.csv', won: 'vse-prodazhi.csv', leads: 'lidy.csv', months: 'mesyacy.csv', steps: 'shagi.csv', wonNote: 'vse-prodazhi.txt', losses: 'poteri.csv', notes: 'zametki.json', ads: 'roliki.json' };

const [report, dir, asOf] = process.argv.slice(2);
if (!asOf) { console.error('Нужно: бренд, папка, время данных с часовым поясом'); process.exit(1); }
const out = { report, asOf };
for (const [key, name] of Object.entries(NAMES)) {
  const f = path.join(dir, `${report}-${name}`);
  if (fs.existsSync(f)) { const t = fs.readFileSync(f, 'utf8'); out[key] = name.endsWith('.json') ? JSON.parse(t) : t; }
}
const text = JSON.stringify(out);
for (const w of warnings(read(text).data)) console.error('Проверьте:', w);
process.stdout.write(text);
