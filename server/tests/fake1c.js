/**
 * Сервер 1С для проверки server/1c/ostatki.js: скрипт выполняется настоящий, а Windows
 * и 1С подменены. Ответы на запросы собираются из каталога items по тексту запроса,
 * поэтому опечатка в имени таблицы или поля проверку не пройдёт, но синтаксис самой 1С
 * здесь не проверяется — это делает только запуск на живой базе.
 *
 * prices: { reg, type, currencyIn: 'reg' | 'type' | '', types: { название: валюта }, noSlice, denied, more: [ещё регистры] };
 * цена товара — items[].price: { название типа: число | [разные] }
 *
 * elsewhere: [[склад, счёт, остаток, строк]] — остатки на счетах, которых нет в настройках; 'нет прав' — запрос не проходит
 * tubes: [как items] — что лежит на счёте 1622; 'текст' — запрос по нему не проходит. В самих items труб нет, как и в 1С
 * units: { fields: { реквизит: имя справочника | '' (строка) }, denied } — чем в карточке товара задана единица
 * items: [{ code, name, path: [папки сверху вниз], qty: { склад: число }, unit?, deleted? }]
 */
const vm = require('vm');
const { bundle } = require('../1c/build');

// Проверяем то, что уходит на сервер, а не исходник. Первую строку до «/*» JScript пропускает сам
const SCRIPT = bundle().replace(/^@if [^\n]*? @end /, '');
// Пробел, кириллица и & — папку на сервере выбираем не мы
const DIR = 'D:\\Обмен & сайт\\Остатки 1С\\';
const SETTINGS_FILE = DIR + 'nastroiki.txt';

const metaList = arr => ({ 'Количество': () => arr.length, 'Получить': i => arr[i] });
const ref = (name, catalog) => ({ name, 'Метаданные': () => ({ 'Имя': catalog }) });

// ── Метаданные цен ──────────────────────────────────────────────────────────
const CUR = { KGS: '417', USD: '840' };
const metaObj = (full, attrs = []) => ({ 'Имя': full.split('.')[1], 'ПолноеИмя': () => full, 'Реквизиты': metaList(attrs) });
const field = (name, ...refs) => ({ 'Имя': name, 'Тип': { 'Типы': () => metaList(refs.length ? refs : ['Число']) } });
const CURRENCY = metaObj('Справочник.Валюты');
const ITEMS = metaObj('Справочник.Номенклатура');
const unitFields = w => w.units?.fields || { ЕдиницаИзмерения: 'Справочник.КлассификаторЕдиницИзмерения' };
// photos: { field, catalog, reg?, old?, noVersion?, files: { название товара: { ext, size, ver?, bytes? } }, attached?: [[расширение, файлов, товаров]] } — картинки в карточке.
// old — как в УТ 10 и БП 2.0: в справочнике поле Хранилище, в нём Картинка
const filesMeta = w => metaObj(w.photos.catalog, w.photos.old ? [field('Объект'), field('ВидДанных'), field('Хранилище')] : [field('Расширение'), field('ТипХраненияФайла')]);
const blob = (f, store) => ({ 'Размер': () => f.size, bytes: f.bytes || 'картинка ' + f.size, 'Записать': path => { store[path] = 'картинка ' + f.size; } });
const itemsMeta = w => metaObj('Справочник.Номенклатура', Object.entries(unitFields(w)).map(([n, c]) => field(n, ...(c ? [metaObj(c)] : [])))
  .concat(w.photos ? [field(w.photos.field, filesMeta(w))] : []));
function answerPhotos(world, text, params) {
  const p = world.photos;
  if (!p) return null;
  const list = new RegExp(`^ВЫБРАТЬ Тов\\.Наименование, Тов\\.${p.field} ИЗ Справочник\\.Номенклатура КАК Тов ГДЕ НЕ Тов\\.ЭтоГруппа И НЕ Тов\\.ПометкаУдаления И НЕ Тов\\.${p.field} = ЗНАЧЕНИЕ\\(${p.catalog.replace('.', '\\.')}\\.ПустаяСсылка\\)$`);
  if (list.test(text)) return world.items.filter(it => p.files[it.name] && !it.deleted).map(it => {
    const f = p.files[it.name], obj = { 'Хранилище': { 'Получить': () => ({ kind: 'Картинка', 'Формат': () => ({ name: f.ext.toUpperCase() }), 'ПолучитьДвоичныеДанные': () => blob(f, world.store) }) } };
    return [it.name, { file: it.name, ...(p.old === 'object' ? { 'ПолучитьОбъект': () => obj } : {}) }];
  });
  // Выгрузка: код, название, ссылка на файл и её версия (ver — без ВерсияДанных, как у старой платформы)
  const sync = new RegExp(`^ВЫБРАТЬ Тов\\.Код, Тов\\.Наименование, Тов\\.${p.field}(, Тов\\.${p.field}\\.ВерсияДанных)? ИЗ Справочник\\.Номенклатура КАК Тов ГДЕ НЕ Тов\\.ЭтоГруппа И НЕ Тов\\.ПометкаУдаления И НЕ Тов\\.${p.field} = ЗНАЧЕНИЕ\\(${p.catalog.replace('.', '\\.')}\\.ПустаяСсылка\\)$`).exec(text);
  if (sync) {
    if (sync[1] && p.noVersion) throw new Error('Поле не найдено ВерсияДанных');
    return world.items.filter(it => p.files[it.name] && !it.deleted).map(it => [it.code, it.name,
      { file: it.name, 'УникальныйИдентификатор': () => ({ name: 'uid-' + it.code }) }, ...(sync[1] ? [p.files[it.name].ver || 'v1'] : [])]);
  }
  const f = params['Файл'] && p.files[params['Файл'].file];
  if (text === `ВЫБРАТЬ Ф.Расширение, Ф.ТипХраненияФайла ИЗ ${p.catalog} КАК Ф ГДЕ Ф.Ссылка = &Файл`) return [[f.ext, { name: 'ВИнформационнойБазе' }]];
  if (p.reg && text === `ВЫБРАТЬ Р.ДвоичныеДанныеФайла ИЗ РегистрСведений.${p.reg} КАК Р ГДЕ Р.Файл = &Файл`) return [[{ 'Получить': () => ({ kind: 'Двоичные данные', ...blob(f, world.store) }) }]];
  if (p.old && text === `ВЫБРАТЬ Ф.ВидДанных ИЗ ${p.catalog} КАК Ф ГДЕ Ф.Ссылка = &Файл`) return [[{ name: 'Изображение' }]];
  // old: 'object' — запросом хранилище не открывается, только через объект (так бывает у 1С по COM)
  const pic = () => ({ kind: 'Картинка', 'Формат': () => ({ name: f.ext.toUpperCase() }), 'ПолучитьДвоичныеДанные': () => blob(f, world.store) });
  if (p.old && text === `ВЫБРАТЬ Ф.Хранилище ИЗ ${p.catalog} КАК Ф ГДЕ Ф.Ссылка = &Файл`)
    return [[p.old === 'object' ? { 'Получить': () => { throw new Error('Неверный тип значения'); } } : { 'Получить': pic }]];
  if (text === `ВЫБРАТЬ Ф.Расширение, КОЛИЧЕСТВО(*), КОЛИЧЕСТВО(РАЗЛИЧНЫЕ Ф.ВладелецФайла) ИЗ Справочник.НоменклатураПрисоединенныеФайлы КАК Ф ГДЕ НЕ Ф.ПометкаУдаления СГРУППИРОВАТЬ ПО Ф.Расширение`)
    return p.attached || [];
  return null;
}
// Справочник один: трубы лежат в нём вместе со всеми, отдельный у них только счёт
const catalog = w => w.items.concat(Array.isArray(w.tubes) ? w.tubes.filter(t => !w.items.some(i => i.code === t.code && i.name === t.name)) : []);
function answerUnits(world, text) {
  const m = /^ВЫБРАТЬ Тов\.Код, Тов\.Наименование, Тов\.([А-Яа-я]+)(\.Наименование)? ИЗ Справочник\.Номенклатура КАК Тов ГДЕ НЕ Тов\.ЭтоГруппа$/.exec(text);
  if (!m || m[1] === 'Родитель') return null;
  if (!(m[1] in unitFields(world)) || !!unitFields(world)[m[1]] !== !!m[2]) throw new Error('Поле не найдено ' + m[1]);
  if (world.units?.denied) throw new Error('Нарушение прав доступа');
  return catalog(world).map(it => [it.code, it.name, it.unit ?? null]);
}
function priceMeta(world) {
  const plain = { 'Имя': 'КурсыВалют', 'Измерения': metaList([field('Валюта', CURRENCY)]), 'Ресурсы': metaList([field('Курс')]), 'Реквизиты': metaList([]) };
  const all = world.prices ? [world.prices, ...(world.prices.more || [])] : [];
  const blobs = world.photos?.reg ? [{ 'Имя': world.photos.reg, 'Измерения': metaList([field('Файл', filesMeta(world))]), 'Ресурсы': metaList([field('ДвоичныеДанныеФайла')]), 'Реквизиты': metaList([]) }] : [];
  return metaList([plain, ...blobs, ...all.map(p => {
    const full = p.type || 'Справочник.ТипыЦенНоменклатуры';
    const types = metaObj(full, p.currencyIn === 'type' ? [field('ВалютаЦены', CURRENCY)] : []);
    return { 'Имя': p.reg || 'ЦеныНоменклатуры', 'Измерения': metaList([field('ТипЦен', types), field('Номенклатура', ITEMS)].slice(0, p.noItem ? 1 : 2)),
      'Ресурсы': metaList([field('Цена'), ...((p.currencyIn ?? 'reg') === 'reg' ? [field('Валюта', CURRENCY)] : [])]), 'Реквизиты': metaList([]) };
  })]);
}
function answerPrices(world, text, params) {
  const m = /РегистрСведений\.([А-Яа-я]+)(\.СрезПоследних\(ДАТАВРЕМЯ\(\d+(, \d+){5}\)\))? КАК Ц ГДЕ/.exec(text);
  if (!m) return null;
  const p = [world.prices, ...(world.prices?.more || [])].find(x => x && (x.reg || 'ЦеныНоменклатуры') === m[1]);
  if (!p) throw new Error('Таблица не найдена ' + m[1]);
  if (p.denied) throw new Error('Нарушение прав доступа');
  if (m[2] && p.noSlice) throw new Error('Таблица не найдена СрезПоследних');
  const cur = { reg: 'Ц.Валюта', type: 'Ц.ТипЦен.ВалютаЦены', '': '' }[p.currencyIn ?? 'reg'];
  if (cur && !text.includes(cur)) throw new Error('Не спросили валюту');
  const priced = t => world.items.map(it => [it, [].concat(it.price?.[t] ?? [])]).filter(([, v]) => v.length);
  if (/КОЛИЧЕСТВО\(РАЗЛИЧНЫЕ Ц\.Номенклатура\)/.test(text)) {
    return Object.entries(p.types).filter(([t]) => priced(t).length).map(([t, c]) => [ref(t), ...(p.type?.startsWith('Перечисление') ? [] : [t]),
      ...(cur ? [ref(c), CUR[c], c] : []), priced(t).length]);
  }
  if (!text.includes('ВЫРАЗИТЬ(Ц.Номенклатура КАК Справочник.Номенклатура).Код')) throw new Error('1С не поняла запрос: ' + text);
  if (cur && params['Валюта']?.name !== p.types[params['ТипЦены'].name]) return [];
  return priced(params['ТипЦены'].name).map(([it, v]) => [it.code, it.name, Math.min(...v), Math.max(...v)]);
}

function answer(world, text, params) {
  const units = answerUnits(world, text);
  if (units) return units;
  const prices = answerPrices(world, text, params);
  if (prices) return prices;
  const photos = answerPhotos(world, text, params);
  if (photos) return photos;
  const byTubes = /Сч\.Код В \("1622"\)/.test(text);
  if (byTubes && typeof world.tubes === 'string') throw new Error(world.tubes);
  const items = byTubes ? world.tubes || [] : world.items, { accounts = ['1611', '1620', '1640', ...(world.tubes ? ['1622'] : [])] } = world;
  const up = it => Array.from({ length: 8 }, (_, i) => [...it.path].reverse()[i] ?? null);
  const table = 'ИЗ РегистрБухгалтерии.Хозрасчетный.Остатки(';
  if (/^ВЫБРАТЬ Сч\.Код ИЗ ПланСчетов\.Хозрасчетный КАК Сч ГДЕ/.test(text)) return accounts.filter(a => text.includes(`"${a}"`)).map(a => [a]);
  if (/^ВЫБРАТЬ РАЗЛИЧНЫЕ Разрез\.ВидСубконто/.test(text)) return (world.kinds || ['Номенклатурные группы', 'Номенклатура', 'Склады']).map(k => [ref(k, 'ВидыСубконтоХозрасчетные'), k]);
  if (/^ВЫБРАТЬ ПЕРВЫЕ 1 /.test(text) && text.includes(table)) return items.length ? [[ref('', 'Номенклатура'), ref('', 'Склады')]] : [];
  if (/^ВЫБРАТЬ Ост\.Субконто2\.Наименование, СУММА/.test(text) && text.includes(table)) {
    const sum = {};
    for (const it of items) for (const [w, q] of Object.entries(it.qty)) sum[w] = (sum[w] || 0) + q;
    return Object.entries(sum);
  }
  if (/^ВЫБРАТЬ Ост\.Субконто2\.Наименование, Ост\.Счет\.Код, СУММА.*Остатки\(ДАТАВРЕМЯ\([^)]+\), , &Виды\) КАК Ост СГРУППИРОВАТЬ ПО Ост\.Субконто2\.Наименование, Ост\.Счет\.Код$/.test(text)) {
    if (typeof world.elsewhere === 'string') throw new Error(world.elsewhere);
    const all = {};
    for (const it of items) for (const [w, q] of Object.entries(it.qty)) (all[w] ??= [w, '1640', 0, 0])[2] += q, all[w][3]++;
    return [...Object.values(all), ...(world.elsewhere || [])];
  }
  if (/^ВЫБРАТЬ ВЫРАЗИТЬ\(Ост\.Субконто1 КАК Справочник\.Номенклатура\)\.Код/.test(text) && text.includes(table)) {
    return items.flatMap(it => Object.entries(it.qty).filter(([, q]) => q).map(([w, q]) => [it.code, it.name, w, q, ...up(it)]));
  }
  if (/^ВЫБРАТЬ Тов\.Код, Тов\.Наименование.* ИЗ Справочник\.Номенклатура КАК Тов ГДЕ НЕ Тов\.ЭтоГруппа И НЕ Тов\.ПометкаУдаления$/.test(text)) {
    return catalog(world).filter(it => !it.deleted).map(it => [it.code, it.name, ...up(it)]);
  }
  throw new Error('1С не поняла запрос: ' + text);
}

/** Запустить скрипт. site(req) → { status, headers, body } — ответ сайта. → { code, out, files, requests, queries } */
function runScript({ mode, last = false, retry = false, pc = {}, input = '', world = { items: [] }, settings = {}, site, noCom = false, files = {}, readOnly = '', inherited = false }) {
  const out = [], requests = [], queries = [], connects = [];
  const store = { ...files }, made = new Set(readOnly === DIR + 'log\\ostatki.log' ? [DIR + 'log'] : []);
  if (settings) {
    const all = { 'Сервер 1С': 's', 'База 1С': 'b', 'Пользователь 1С': 'u', 'Пароль 1С': 'p"1', 'Счета': '1611; 1620; 1640',
      'Склады': 'склад гп; склад сырья', 'Адрес сайта': 'https://site.test/', 'База на сайте': 'matkasym', 'Ключ сайта': 'k', 'Склад труб': 'нет', ...settings };
    for (const k in all) if (all[k] === undefined) delete all[k];      // строки нет в файле, как у настроек прежней версии
    store[SETTINGS_FILE] = 'Подсказка\r\n' + Object.entries(all).map(([k, v]) => `${k} = ${v}`).join('\r\n');
  }
  world = { ...world, store };
  const deny = f => { if (readOnly && f.startsWith(readOnly)) throw new Error('Permission denied'); return f; };
  const stream = name => ({ WriteLine(t) { store[name] = (store[name] || '') + t + '\r\n'; }, Write(t) { store[name] = (store[name] || '') + t; },
    ReadAll: () => store[name], get AtEndOfStream() { return !store[name]; }, Close() {} });
  // pc — компьютер: { bits, dll, version, installed: [версии], server: 'версия службы' }
  const reg = { 'HKCR\\V83.COMConnector\\CLSID\\': '{1}', 'HKCR\\CLSID\\{1}\\InprocServer32\\': pc.dll };
  const env = { PROCESS_ARCHITECTURE: pc.bits === 32 ? 'x86' : 'AMD64', ProgramFiles: 'C:\\PF', ProgramW6432: 'C:\\PF', USERDOMAIN: 'FIRMA', USERNAME: 'ivan & co' };
  class Enumerator { constructor(a) { this.a = a; this.i = 0; } atEnd() { return this.i >= this.a.length; } moveNext() { this.i++; } item() { return this.a[this.i]; } }
  const GetObject = () => ({ ExecQuery: () => (pc.server ? [{ State: 'Running', PathName: `"C:\\PF\\1cv8\\${pc.server}\\bin\\ragent.exe" -srvc` }] : []) });
  const fso = {
    GetFileVersion: () => pc.version || '', GetFolder: () => ({ SubFolders: ['common', ...(pc.installed || [])].map(Name => ({ Name })) }),
    FileExists: f => f in store || (!!pc.dll && f === pc.dll), FolderExists: f => (/1cv8$/.test(f) ? f === 'C:\\PF\\1cv8' && !!pc.installed : made.has(f)), CreateFolder: f => made.add(deny(f)), GetFile: f => ({ Size: (store[f] || '').length }),
    CopyFile() {}, DeleteFile() {}, CreateTextFile: f => { store[f] = ''; return stream(f); }, OpenTextFile: (f, how) => stream(how === 8 ? deny(f) : f),
  };
  const connection = {
    'Метаданные': { 'РегистрыБухгалтерии': metaList([{ 'Имя': 'Хозрасчетный', 'ПланСчетов': { 'Имя': 'Хозрасчетный' } }]),
      'РегистрыСведений': priceMeta(world), 'НайтиПоПолномуИмени': n => (n === 'Справочник.Номенклатура' ? itemsMeta(world) : world.photos && n === world.photos.catalog ? filesMeta(world) : undefined), 'НайтиПоТипу': t => (t === 'Число' ? undefined : t) },
    'String': r => r.name,
    'ТипЗнч': v => ({ name: v.kind || 'Число' }),
    // С переносами строк, как у 1С
    'Base64Строка': dd => Buffer.from(dd.bytes).toString('base64').replace(/(.{8})/g, '$1\r\n'),
    NewObject(kind) {
      if (kind === 'Массив') return { 'Добавить'() {} };
      if (kind !== 'Запрос') throw new Error('Неизвестный объект ' + kind);
      const q = { params: {}, 'УстановитьПараметр'(k, v) { q.params[k] = v; }, 'Выполнить': () => ({ 'Выбрать'() {
        const text = q['Текст'];
        for (const m of text.matchAll(/&([А-Яа-я]+)/g)) if (!(m[1] in q.params)) throw new Error('Нет параметра ' + m[1]);
        queries.push(text);
        const rows = answer(world, text, q.params);
        let i = -1;
        const shown = world.cut && /Ост\.Субконто1 КАК/.test(text) ? rows.length - world.cut : rows.length;
        return { 'Количество': () => rows.length, 'Следующий': () => ++i < shown, 'Получить': n => rows[i][n] };
      } }) };
      return q;
    },
  };
  function ActiveXObject(id) {
    if (id === 'Scripting.FileSystemObject') return fso;
    if (id === 'WScript.Shell') return { Run(cmd) { out.push('RUN ' + cmd); }, Exec: () => ({ StdOut: { ReadAll: () => (inherited ? 'BUILTIN\\Users:(I)(RX)' : 'FIRMA\\ivan:(F)') } }), ExpandEnvironmentStrings: x => x.replace(/%(\w+)%/g, (m, k) => env[k] || m),
      RegRead(k) { if (!reg[k]) throw new Error('нет ключа'); return reg[k]; } };
    if (id === 'V83.COMConnector') { if (noCom) throw new Error("can't create object"); return { Connect(s) { connects.push(s); if (world.refuse) throw Object.assign(new Error(world.refuse.text), { number: world.refuse.number }); return connection; } }; }
    if (id === 'WinHttp.WinHttpRequest.5.1') {
      const h = { headers: {}, SetTimeouts() {}, Open(m, u) { h.method = m; h.url = u; }, SetRequestHeader(k, v) { h.headers[k] = v; }, Option() {},
        Send(body) { const r = /\/api\/health$/.test(h.url) ? { status: 200 } : site((requests.push({ url: h.url, headers: h.headers, body }), requests.at(-1)));
          h.Status = r.status; h.ResponseText = r.body || ''; h.GetResponseHeader = k => { if (!r.headers?.[k]) throw new Error('no header'); return r.headers[k]; }; } };
      return h;
    }
    throw new Error('Неизвестный объект ' + id);
  }
  class Quit extends Error {}
  let code = null;
  const WScript = {
    ScriptFullName: DIR + 'ostatki.cmd',
    Echo: t => out.push(String(t)), Sleep() {}, Quit(c) { code = c; throw new Quit(); },
    StdIn: { ReadLine: () => (Array.isArray(input) ? input.shift() ?? '' : input) },
    Arguments: { Unnamed: { length: mode ? 1 : 0, Item: () => mode }, Named: { Exists: n => (n === 'last' && last) || (n === 'retry' && retry) } },
  };
  // У cscript нет ни JSON, ни trim: случайно взятое из нового языка здесь должно упасть
  const sandbox = vm.createContext({ ActiveXObject, WScript, Enumerator, GetObject });
  vm.runInContext('delete this.JSON; delete String.prototype.trim; delete Array.prototype.map; delete Array.prototype.forEach; delete Array.prototype.filter; delete Array.prototype.indexOf; delete Object.keys; delete Date.prototype.toISOString;', sandbox);
  try { vm.runInContext(SCRIPT, sandbox, { filename: 'ostatki.js' }); }
  catch (e) { if (!(e instanceof Quit)) throw e; }
  return { code, out: out.join('\n'), files: store, requests, queries, connects };
}

module.exports = { runScript, SETTINGS_FILE, DIR };
