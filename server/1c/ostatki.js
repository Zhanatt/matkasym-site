/*
 * Остатки из 1С на сайт. Работает на сервере 1С под Windows (cscript), запускается через ostatki.cmd.
 *
 * В 1С ничего не пишет: только подключается и выполняет запросы на чтение.
 * Какой товар какой и какие склады считать, решает сайт (server/lib/stockFeed.js).
 * Пароль и ключ лежат в C:\matkasym\nastroiki.txt на самом сервере, не в этом файле.
 *
 *   ostatki.cmd         меню
 *   ostatki.cmd send    отправить (для Планировщика заданий)
 *
 * Язык — JScript, старый диалект (ES3): без const, стрелок и JSON. Члены объектов 1С зовём
 * через ["…"]. Windows читает этот файл только в UTF-16, поэтому на сервер идёт копия,
 * собранная server/1c/build.js. Проверка: node --test server/tests/stockFeed1c.test.js
 */

var DIR      = 'C:\\matkasym\\';
var SETTINGS = DIR + 'nastroiki.txt';
var LOG      = DIR + 'ostatki.log';
var COPY     = DIR + 'ostatki-iz-1c.json';
var DEPTH    = 8;               // сколько папок над товаром читать
var EXIT_NO_COM = 32;           // ostatki.cmd по этому коду пробует 32-битный cscript

var fso = new ActiveXObject('Scripting.FileSystemObject');

function trim(s) { return String(s === null || s === undefined ? '' : s).replace(/^\s+|\s+$/g, ''); }
function each(list, fn) { for (var i = 0; i < list.length; i++) fn(list[i], i); }
function two(n) { return (n < 10 ? '0' : '') + n; }
function round2(n) { return Math.round(n * 100) / 100; }

function say(text) {
  WScript.Echo(text);
  var d = new Date();
  var stamp = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
  if (fso.FileExists(LOG) && fso.GetFile(LOG).Size > 5000000) fso.CopyFile(LOG, LOG + '.old', true), fso.DeleteFile(LOG);
  var f = fso.OpenTextFile(LOG, 8, true, -1);
  f.WriteLine(stamp + '  ' + String(text).replace(/\r?\n/g, '\r\n'));
  f.Close();
}

// ── Настройки ───────────────────────────────────────────────────────────────

var FIELDS = [
  ['Сервер 1С', ''], ['База 1С', ''], ['Пользователь 1С', ''], ['Пароль 1С', ''],
  ['Счета', '1611; 1620; 1640'],
  ['Склады', 'склад гп; склад сырья'],
  ['Адрес сайта', 'https://matkasym-site.onrender.com'],
  ['База на сайте', 'matkasym'],
  ['Ключ сайта', '']
];

/** → объект настроек или null, если файла не было: тогда создаёт его и открывает в Блокноте */
function readSettings(needKey) {
  if (!fso.FileExists(SETTINGS)) {
    var f = fso.CreateTextFile(SETTINGS, true, true);
    f.WriteLine('Впишите значения после знака = и сохраните файл. Здесь пароль: не пересылайте этот файл.');
    f.WriteLine('Счета и склады берутся как в отчёте по остаткам, через точку с запятой. У склада хватит части названия.');
    f.WriteLine('Ключ сайта нужен только для отправки, для проверки 1С его можно не заполнять.');
    f.WriteLine('');
    each(FIELDS, function (x) { f.WriteLine(x[0] + ' = ' + x[1]); });
    f.Close();
    // В файле пароль: на сервер заходят по удалённому столу и другие. Доступ — вам, администраторам, системе
    var sh = new ActiveXObject('WScript.Shell');
    sh.Run(sh.ExpandEnvironmentStrings('icacls "' + SETTINGS + '" /inheritance:r /grant:r "%USERDOMAIN%\\%USERNAME%:F" *S-1-5-32-544:F *S-1-5-18:F'), 0, true);
    return null;
  }
  var out = parseSettings(readText(-1));
  if (!out['Сервер 1С'] && !out['Счета']) out = parseSettings(readText(0));   // Блокнот сохранил не в Юникоде
  var empty = [];
  each(FIELDS, function (x) {
    if (!out[x[0]] && x[0] !== 'Пароль 1С' && (needKey || x[0] !== 'Ключ сайта')) empty.push(x[0]);
  });
  if (empty.length) throw new Error('В файле ' + SETTINGS + ' не заполнено: ' + empty.join(', ') + '.');
  return out;
}
function readText(format) {
  var f = fso.OpenTextFile(SETTINGS, 1, false, format);
  var s = f.AtEndOfStream ? '' : f.ReadAll();
  f.Close();
  return s;
}
function parseSettings(text) {
  var out = {};
  each(text.split(/\r?\n/), function (line) {
    var p = line.indexOf('=');
    // Пробелы по краям — оформление, не часть пароля
    if (p > 0) out[trim(line.substring(0, p).replace(/^\uFEFF/, ''))] = trim(line.substring(p + 1));
  });
  return out;
}
function list(s) {
  var out = [];
  each(String(s).split(';'), function (x) { if (trim(x)) out.push(trim(x)); });
  return out;
}

// ── 1С ──────────────────────────────────────────────────────────────────────

function connect(s) {
  var connector = new ActiveXObject('V83.COMConnector');
  var q = function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; };
  try {
    return connector['Connect']('Srvr=' + q(s['Сервер 1С']) + ';Ref=' + q(s['База 1С']) + ';Usr=' + q(s['Пользователь 1С']) + ';Pwd=' + q(s['Пароль 1С']) + ';');
  } catch (e2) {
    throw new Error('1С не пустила: ' + (e2.description || e2.message));
  }
}

/** Выполняет запрос на чтение, fn(row) на каждую строку; row(i) — значение столбца. → сколько строк */
function query(ib, text, params, fn) {
  var q = ib['NewObject']('Запрос');
  q['Текст'] = text;
  for (var name in params) q['УстановитьПараметр'](name, params[name]);
  var rows = q['Выполнить']()['Выбрать']();
  var n = 0;
  while (rows['Следующий']()) {
    fn(function (i) { return rows['Получить'](i); });
    n++;
  }
  if (n !== rows['Количество']()) throw new Error('1С отдала не все строки. Повторите позже.');
  return n;
}

function quoted(values) {
  var out = [];
  each(values, function (v) { out.push('"' + v.replace(/"/g, '""') + '"'); });
  return out.join(', ');
}

/** Где в этой базе лежат остатки: регистр, план счетов, виды субконто товара и склада, их справочники. */
function findSource(ib, accounts) {
  var regs = ib['Метаданные']['РегистрыБухгалтерии'], seen = [], found = null;
  for (var i = 0; i < regs['Количество']() && !found; i++) {
    var reg = regs['Получить'](i), chart = reg['ПланСчетов']['Имя'];
    var where = 'ИЗ ПланСчетов.' + chart + ' КАК Сч ГДЕ Сч.Код В (' + quoted(accounts) + ')';
    var codes = [];
    query(ib, 'ВЫБРАТЬ Сч.Код ' + where, {}, function (r) { codes.push(trim(r(0))); });
    seen.push(reg['Имя'] + ': ' + (codes.join(', ') || 'нет таких счетов'));
    if (codes.length !== accounts.length) continue;

    var item = null, store = null, names = {};
    query(ib,
      'ВЫБРАТЬ РАЗЛИЧНЫЕ Разрез.ВидСубконто, Разрез.ВидСубконто.Наименование ИЗ ПланСчетов.' + chart + '.ВидыСубконто КАК Разрез ' +
      'ГДЕ Разрез.Ссылка В ИЕРАРХИИ (ВЫБРАТЬ Сч.Ссылка ' + where + ')', {},
      function (r) {
        var name = trim(r(1));
        names[name] = 1;
        if (/склад|мест.*хран/i.test(name)) store = r(0);
        // «Номенклатурные группы» и «Партии товаров» — другие разрезы
        else if (/номенклатур|тмц|тмз|товар|материал/i.test(name) && !/групп|парти/i.test(name)) item = r(0);
      });
    var all = [];
    for (var n in names) all.push(n);
    seen.push('  разрезы счетов: ' + all.join(', '));
    if (item && store) found = { reg: reg['Имя'], chart: chart, item: item, store: store };
  }
  if (!found) throw new Error('Не нашёл в 1С остатки по товарам и складам на счетах ' + accounts.join(', ') + '.\n' + seen.join('\n'));

  found.where = 'Счет В ИЕРАРХИИ (ВЫБРАТЬ Сч.Ссылка ИЗ ПланСчетов.' + found.chart + ' КАК Сч ГДЕ Сч.Код В (' + quoted(accounts) + '))';
  found.kinds = ib['NewObject']('Массив');
  found.kinds['Добавить'](found.item);
  found.kinds['Добавить'](found.store);
  query(ib,
    'ВЫБРАТЬ ПЕРВЫЕ 1 Ост.Субконто1, Ост.Субконто2 ИЗ РегистрБухгалтерии.' + found.reg + '.Остатки(, ' + found.where + ', &Виды) КАК Ост ' +
    'ГДЕ Ост.Субконто1.Наименование ЕСТЬ НЕ NULL И Ост.Субконто2.Наименование ЕСТЬ НЕ NULL',
    { 'Виды': found.kinds },
    function (r) {
      found.items  = r(0)['Метаданные']()['Имя'];
      found.stores = r(1)['Метаданные']()['Имя'];
    });
  if (!found.items) throw new Error('На счетах ' + accounts.join(', ') + ' в 1С нет остатков.');
  return found;
}

/** Папки над товаром, от верхней к нижней: поля запроса и их чтение */
function folderFields(alias) {
  var out = '', path = alias;
  for (var i = 0; i < DEPTH; i++) { path += '.Родитель'; out += ', ' + path + '.Наименование'; }
  return out;
}
function readFolders(r, from) {
  var out = [];
  for (var i = 0; i < DEPTH; i++) { var v = trim(r(from + i)); if (!v) break; out.unshift(v); }
  return out;
}

/** Остатки на конец сегодняшнего дня, как в отчёте 1С. → посылка для сайта */
function readStock(ib, s, now) {
  var accounts = list(s['Счета']), wanted = list(s['Склады']);
  var src = findSource(ib, accounts);

  var norm = function (x) { return trim(x).toLowerCase().replace(/\s+/g, ' '); };
  var isWanted = function (name) {
    var ok = false;
    each(wanted, function (w) { if (norm(name).indexOf(norm(w)) >= 0) ok = true; });
    return ok;
  };

  var stores = [], storeAt = {}, other = [], totals = [];
  var items = [], itemAt = {}, folders = [], folderAt = {};
  var put = function (code, name, path) {
    var key = code + '\u0001' + name;
    if (itemAt[key] === undefined) {
      var fk = path.join('\u0001'), f = -1;
      if (path.length) {
        if (folderAt[fk] === undefined) { folderAt[fk] = folders.length; folders.push(path); }
        f = folderAt[fk];
      }
      itemAt[key] = items.length;
      items.push([code, name, f, []]);
    }
    return items[itemAt[key]];
  };

  var next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  var day  = 'ДАТАВРЕМЯ(' + next.getFullYear() + ', ' + (next.getMonth() + 1) + ', ' + next.getDate() + ')';
  var item = 'ВЫРАЗИТЬ(Ост.Субконто1 КАК Справочник.' + src.items + ')';
  var table = 'РегистрБухгалтерии.' + src.reg + '.Остатки(' + day + ', ' + src.where + ', &Виды) КАК Ост';

  // Склады и их итоги — отдельным запросом: с ними сверяется прочитанное построчно
  query(ib, 'ВЫБРАТЬ Ост.Субконто2.Наименование, СУММА(Ост.КоличествоОстаток) ИЗ ' + table + ' СГРУППИРОВАТЬ ПО Ост.Субконто2.Наименование',
    { 'Виды': src.kinds },
    function (r) {
      var name = trim(r(0)), sum = Number(r(1)) || 0;
      if (!isWanted(name)) { other.push(name + ': ' + round2(sum)); return; }
      storeAt[name] = stores.length; stores.push(name); totals.push(sum);
    });

  query(ib,
    'ВЫБРАТЬ ' + item + '.Код, ' + item + '.Наименование, Ост.Субконто2.Наименование, СУММА(Ост.КоличествоОстаток)' + folderFields(item) +
    ' ИЗ ' + table + ' СГРУППИРОВАТЬ ПО ' + item + '.Код, ' + item + '.Наименование, Ост.Субконто2.Наименование' + folderFields(item),
    { 'Виды': src.kinds },
    function (r) {
      var w = storeAt[trim(r(2))], name = trim(r(1));
      if (w === undefined) return;
      var qty = Number(r(3)) || 0;
      // Остаток без товара ни на какую карточку не ляжет: вычитаем из итога и говорим о нём
      if (!name) { totals[w] -= qty; if (qty) other.push('без товара на «' + trim(r(2)) + '»: ' + round2(qty)); return; }
      var row = put(trim(r(0)), name, readFolders(r, 4));
      row[3][w] = (row[3][w] || 0) + qty;
    });
  var stocked = items.length;

  // Весь справочник: сайту нужны и товары с нулём, чтобы отличить «кончился» от «пропал»
  query(ib,
    'ВЫБРАТЬ Тов.Код, Тов.Наименование' + folderFields('Тов') + ' ИЗ Справочник.' + src.items + ' КАК Тов ГДЕ НЕ Тов.ЭтоГруппа И НЕ Тов.ПометкаУдаления', {},
    function (r) { if (trim(r(1))) put(trim(r(0)), trim(r(1)), readFolders(r, 2)); });

  each(items, function (it) { for (var w = 0; w < stores.length; w++) it[3][w] = it[3][w] || 0; });
  return {
    source: 'регистр ' + src.reg + ', справочник ' + src.items, other: other, stocked: stocked,
    batch: {
      v: 1, base: s['База на сайте'], readAt: iso(now), warehouses: stores, folders: folders, items: items,
      check: { items: items.length, totals: totals }
    }
  };
}

function iso(d) {
  return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + 'T' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + ':' + two(d.getUTCSeconds()) + 'Z';
}

/** JSON одними латинскими знаками: кодировка по дороге ничего не испортит */
function json(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return isFinite(v) ? String(v) : 'null';
  if (typeof v === 'string') {
    return '"' + v.replace(/[^ !#-\[\]-~]/g, function (c) { return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); }) + '"';
  }
  var out = [];
  if (v instanceof Array) { each(v, function (x) { out.push(json(x)); }); return '[' + out.join(',') + ']'; }
  for (var k in v) out.push(json(k) + ':' + json(v[k]));
  return '{' + out.join(',') + '}';
}

// ── Сайт ────────────────────────────────────────────────────────────────────

function http(method, url, headers, body, seconds) {
  var h = new ActiveXObject('WinHttp.WinHttpRequest.5.1');
  h.SetTimeouts(30000, 60000, 120000, seconds * 1000);
  h.Open(method, url, false);
  try { h.Option(9) = 0x800; } catch (e) {}      // TLS 1.2: старые Windows сами его не включают
  for (var k in headers) h.SetRequestHeader(k, headers[k]);
  h.Send(body);
  return h;
}

/** Сайт на бесплатном тарифе засыпает и просыпается около минуты: сначала будим его. */
function wake(site) {
  var why = '';
  for (var i = 0; i < 6; i++) {
    try { if (http('GET', site + '/api/health', {}, null, 90).Status === 200) return; why = 'сайт ещё не готов'; }
    catch (e) { why = e.description || e.message; }
    WScript.Sleep(20000);
  }
  throw new Error('Сайт не отвечает: ' + why);
}

/** Повторно не шлём: не дошёл ответ — следующий запуск всё равно пришлёт свежие остатки. */
function send(s, batch, dryRun) {
  var site = s['Адрес сайта'].replace(/\/+$/, '');
  if (!/^https:\/\//i.test(site)) throw new Error('Адрес сайта должен начинаться с https://');
  wake(site);
  var h = http('POST', site + '/api/stock-feed/' + s['База на сайте'] + (dryRun ? '?dryRun=1' : ''),
    { 'Content-Type': 'application/octet-stream', 'x-feed-key': s['Ключ сайта'] }, json(batch), 900);
  var status = '';
  try { status = h.GetResponseHeader('X-Feed-Status'); } catch (e) {}
  if (!status) throw new Error('Сайт ответил непонятно (код ' + h.Status + '). Возможно, приём остатков на сайте ещё не включён.');
  return { status: status, text: h.ResponseText };
}

// ── Запуск ──────────────────────────────────────────────────────────────────

/** mode: check — только прочитать 1С; try — пробная отправка; send — отправить. → код выхода */
function run(mode) {
  try {
    var s = readSettings(mode !== 'check');
    if (!s) {
      WScript.Echo('Создан файл ' + SETTINGS + '. Заполните его, сохраните и запустите снова.');
      new ActiveXObject('WScript.Shell').Run('notepad.exe "' + SETTINGS + '"', 1, false);
      return 0;
    }
    say('Читаю 1С, это может занять пару минут...');
    var got = readStock(connect(s), s, new Date());
    var b = got.batch, lines = ['Прочитано из 1С: ' + got.source];
    each(b.warehouses, function (w, i) { lines.push('  Склад «' + w + '»: ' + round2(b.check.totals[i])); });
    if (!b.warehouses.length) lines.push('  Нужных складов с остатками нет.');
    lines.push('  Товаров на этих складах: ' + got.stocked + ', всего в справочнике: ' + b.items.length);
    if (mode === 'check') {
      if (got.other.length) lines.push('  На сайт не идёт: ' + got.other.join('; '));
      var f = fso.CreateTextFile(COPY, true, false);
      f.Write(json(b));
      f.Close();
      lines.push('На сайт ничего не отправлено. Копия для сверки: ' + COPY);
      say(lines.join('\n'));
      return 0;
    }
    say(lines.join('\n') + '\nОтправляю на сайт...');
    var r = send(s, b, mode === 'try');
    say(r.text);
    return /^(try|preview|applied|unchanged)$/.test(r.status) ? 0 : 1;
  } catch (e) {
    say('ОШИБКА. Остатки не отправлены. ' + (e.description || e.message));
    return 1;
  }
}

function menu() {
  WScript.Echo('Остатки из 1С на сайт\n\n  1  Проверить 1С (на сайт ничего не уходит)\n  2  Пробная отправка (на сайте ничего не меняется)\n  3  Отправить\n\nВведите цифру и нажмите Enter:');
  return { '1': 'check', '2': 'try', '3': 'send' }[trim(WScript.StdIn.ReadLine())];
}

if (!fso.FolderExists(DIR)) fso.CreateFolder(DIR);

// До меню: ostatki.cmd перезапустит нас 32-битными, и спрашивать цифру дважды незачем
try { new ActiveXObject('V83.COMConnector'); }
catch (e) {
  if (!WScript.Arguments.Named.Exists('last')) WScript.Quit(EXIT_NO_COM);
  say('На этом сервере не включено подключение к 1С (V83.COMConnector). Его включает тот, кто ведёт сервер: regsvr32 comcntr.dll из папки bin платформы 1С.');
  WScript.Quit(1);
}

var args = WScript.Arguments.Unnamed;
var chosen = args.length ? String(args.Item(0)) : menu();
if (!/^(check|try|send)$/.test(chosen || '')) { WScript.Echo('Нужно 1, 2 или 3.'); WScript.Quit(1); }
WScript.Quit(run(chosen));
