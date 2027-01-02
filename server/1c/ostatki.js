/*
 * Остатки и цены из 1С на сайт. Работает на сервере 1С под Windows (cscript), запускается через ostatki.cmd.
 *
 * В 1С ничего не пишет: только подключается и выполняет запросы на чтение.
 * Какой товар какой и какие склады считать, решает сайт (server/lib/stockFeed.js).
 * Всё своё держит в той папке, где лежит сам: nastroiki.txt (пароль 1С и ключ сайта, в этом
 * файле их нет), журнал log\ostatki.log, копию для сверки и файл расписания.
 *
 * У каждой базы 1С своя папка со скриптом: свои настройки, ключ, журнал и задание Планировщика.
 *
 *   ostatki.cmd         меню
 *   ostatki.cmd auto    отправить без человека: ждёт, пока поднимется сервер 1С (для Планировщика)
 *
 * Язык — JScript, старый диалект (ES3): без const, стрелок и JSON. Члены объектов 1С зовём
 * через ["…"], русские буквы — только в строках, регулярках и комментариях: build.js собирает
 * этот файл и ostatki.cmd в один и заменяет их на \uXXXX. На сервер идёт собранный.
 * Проверка: node --test server/tests/stockFeed.test.js
 */

var DIR      = String(WScript.ScriptFullName).replace(/[^\\]*$/, '');   // со «\» на конце
var SETTINGS = DIR + 'nastroiki.txt';
// Отдельной папкой: учётной записи расписания нужна запись только сюда, сам скрипт ей менять незачем
var LOG_DIR  = DIR + 'log';
var LOG      = LOG_DIR + '\\ostatki.log';
var COPY     = DIR + 'ostatki-iz-1c.json';
var COPY_TUBES = DIR + 'truby-iz-1c.json';
var DEPTH    = 8;               // сколько папок над товаром читать
// По этим кодам ostatki.cmd запускает нас ещё раз 32-битными: подключения к 1С нет вовсе
// или оно не сработало (тогда код помнит выбранный пункт меню)
var EXIT_NO_COM = 32;
var EXIT_RETRY  = { check: 41, 'try': 42, send: 43, auto: 44 };

var TASK_XML   = DIR + 'raspisanie.xml';
// Когда запускаться: по часам каждый день или, вместо этого, через равные промежутки.
// Обе строки необязательные, в старых файлах их нет
var AT         = 'Время запуска';
var AT_DEF     = '09:00; 11:00; 13:00; 15:00; 17:00; 18:30';   // последний — после закрытия: в нём вечерние продажи
var EVERY      = 'Раз в сколько часов';
var BASE       = 'База на сайте';
// Трубы для продажи лежат в базе Matkasym, но на своём счёте: отдельное чтение и отдельная посылка
var TUBE_STORE = 'Склад труб', TUBE_STORE_DEF = 'склад трубопроката';
var TUBE_ACC   = 'Счета труб', TUBE_ACC_DEF   = '1622';
var WAIT_TIMES = 5, WAIT_MINUTES = 3;     // после включения компьютера 1С поднимается не сразу

var fso = new ActiveXObject('Scripting.FileSystemObject');

function trim(s) { return String(s === null || s === undefined ? '' : s).replace(/^\s+|\s+$/g, ''); }
function each(list, fn) { for (var i = 0; i < list.length; i++) fn(list[i], i); }
function two(n) { return (n < 10 ? '0' : '') + n; }
function round2(n) { return Math.round(n * 100) / 100; }

function say(text) {
  WScript.Echo(text);
  try { writeLog(text); }
  catch (e) {
    if (!LOG_BROKEN) WScript.Echo('Журнал не записан: нет доступа к ' + LOG + '.');
    LOG_BROKEN = true;
  }
}
var LOG_BROKEN = false;
function writeLog(text) {
  var d = new Date();
  var stamp = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
  if (fso.FileExists(LOG) && fso.GetFile(LOG).Size > 5000000) fso.CopyFile(LOG, LOG + '.old', true), fso.DeleteFile(LOG);
  var f = fso.OpenTextFile(LOG, 8, true, -1);
  f.WriteLine(stamp + '  ' + String(text).replace(/\r?\n/g, '\r\n'));
  f.Close();
}

// ── Ошибки ──────────────────────────────────────────────────────────────────

var SECRETS = [];               // пароль и ключ: чужой текст ошибки может их содержать

function hide(text) {
  text = String(text).replace(/(pwd\s*=\s*)("(""|[^"])*"|[^;]*)/ig, '$1***');
  each(SECRETS, function (x) {
    if (!x) return;
    // Короткий пароль ищем только отдельным словом, иначе «1» вымарал бы все номера версий
    var p = x.replace(/[.*+?^${}()|\[\]\\]/g, '\\$&');
    text = x.length > 3 ? text.split(x).join('***')
      : text.replace(new RegExp('(^|[\\s"\'=:])' + p + '(?=$|[\\s"\';,.])', 'g'), '$1***');
  });
  return text;
}
function hex(e) {
  if (typeof e.number !== 'number') return '';
  return '0x' + ('0000000' + (e.number < 0 ? e.number + 4294967296 : e.number).toString(16).toUpperCase()).slice(-8);
}
/** Текст ошибки с номером: у ошибок COM текст бывает пустым, номер есть всегда */
function errText(e) {
  var text = trim(hide(e.description || e.message || '')), code = e.plain ? '' : hex(e);
  return (text || 'без объяснения') + (code ? ' [' + code + ']' : '');
}
/** Наша собственная ошибка: текст уже понятный, номер не нужен */
function fail(text) { var e = new Error(text); e.plain = true; return e; }

/** Чем подключаемся: разрядность, библиотека 1С и её версия, какие платформы стоят и какая у сервера 1С */
function describeConnector() {
  var sh = new ActiveXObject('WScript.Shell'), lines = [];
  var reg = function (key) { try { return trim(sh.RegRead(key)); } catch (e) { return ''; } };
  var bits = sh.ExpandEnvironmentStrings('%PROCESS_ARCHITECTURE%') === 'x86' ? 32 : 64;
  var dll = reg('HKCR\\CLSID\\' + reg('HKCR\\V83.COMConnector\\CLSID\\') + '\\InprocServer32\\').replace(/^"|"$/g, '');
  var own = '';
  if (dll) {
    dll = sh.ExpandEnvironmentStrings(dll);
    try { own = trim(fso.GetFileVersion(dll)); } catch (e2) {}
  }
  lines.push('  Программа: ' + bits + '-битная');
  lines.push('  Библиотека 1С: ' + (dll ? dll + (fso.FileExists(dll) ? '' : ' (файла нет)') : 'не указана, возможно, подключение идёт через COM+'));
  lines.push('  Её версия: ' + (own || 'не определилась'));

  var installed = [];
  each(['%ProgramW6432%', '%ProgramFiles%', '%ProgramFiles(x86)%'], function (root) {
    var dir = sh.ExpandEnvironmentStrings(root) + '\\1cv8';
    if (!fso.FolderExists(dir)) return;
    var names = [];
    for (var f = new Enumerator(fso.GetFolder(dir).SubFolders); !f.atEnd(); f.moveNext()) {
      if (/^8\.\d+\.\d+\.\d+$/.test(f.item().Name)) names.push(f.item().Name);
    }
    var line = '  Установлено в ' + dir + ': ' + (names.join(', ') || 'ничего');
    if (('\n' + installed.join('\n') + '\n').indexOf('\n' + line + '\n') < 0) installed.push(line);
  });
  lines = lines.concat(installed);

  // Служба сервера 1С, если он на этом же компьютере. Из её команды берём только версию
  var server = [];
  try {
    var found = GetObject('winmgmts:root\\cimv2').ExecQuery("SELECT PathName, State FROM Win32_Service WHERE PathName LIKE '%ragent%'");
    for (var q = new Enumerator(found); !q.atEnd(); q.moveNext()) {
      var m = /\\(8\.\d+\.\d+\.\d+)\\/.exec(String(q.item().PathName));
      if (m && String(q.item().State) === 'Running') server.push(m[1]);
    }
  } catch (e3) {}
  if (server.length) lines.push('  Сервер 1С на этом компьютере: ' + server.join(', '));
  return { lines: lines, dll: dll, own: own, server: server };
}

var LIB_NOT_REGISTERED = '0x8002801D';

/**
 * Почему 1С могла не пустить. info — describeConnector().
 * → { final: 32-битная попытка не поможет, wait: само может пройти, когда поднимется сервер 1С, text }
 */
function explainRefusal(text, code, info) {
  // Объект создаётся, а описание библиотеки (type library) пропало: так бывает, когда рядом
  // ставили или удаляли другую версию платформы. Регистрировать надо версию сервера 1С
  if (code === LIB_NOT_REGISTERED) {
    var dll = info.dll || 'C:\\Program Files\\1cv8\\ВЕРСИЯ\\bin\\comcntr.dll';
    if (info.server.length === 1) dll = dll.replace(/\\8\.\d+\.\d+\.\d+\\/, '\\' + info.server[0] + '\\');
    return { final: true, text: 'Библиотека 1С зарегистрирована не полностью. Откройте командную строку от имени администратора и выполните:\n' +
      '    regsvr32 "' + dll + '"\n' +
      '  Версия в этом пути должна быть такой же, как у сервера 1С' + (info.server.length === 1 ? '.' : ', её подскажет тот, кто ведёт сервер.') };
  }
  if (/идентификац|неправильн.*(имя|парол)|парол|password|not authenticated/i.test(text)) {
    return { final: true, text: 'Похоже, неверны пользователь или пароль. Впишите их в ' + SETTINGS + ' так же, как при входе в 1С.' };
  }
  if (/внешне\S* соединени|external connection|недостаточно прав|нарушение прав/i.test(text)) {
    return { final: true, text: 'У этого пользователя 1С нет права «Внешнее соединение». Его даёт тот, кто ведёт 1С.' };
  }
  if (/(база|infobase).*(не обнаружен|не найден|not found)/i.test(text)) {
    return { final: true, text: 'Такой базы на этом сервере нет. Возьмите сервер и базу из окна запуска 1С.' };
  }
  if (/сервер.*(не обнаружен|не найден|недоступ)|server_addr/i.test(text)) {
    return { final: true, wait: true, text: 'Сервер 1С с таким именем не отвечает. Возьмите сервер и базу из окна запуска 1С.' };
  }
  var same = false;
  each(info.server, function (v) { if (v === info.own) same = true; });
  if (/верси|version/i.test(text) || (info.own && info.server.length && !same)) {
    return { final: false, text: 'Версия библиотеки 1С' + (info.own ? ' (' + info.own + ')' : '') + ' не совпадает с версией сервера 1С' + (info.server.length ? ' (' + info.server.join(', ') + ')' : '') + '. Тот, кто ведёт сервер, регистрирует библиотеку нужной версии: regsvr32 comcntr.dll из её папки bin.' };
  }
  return { final: false, wait: true, text: 'Причину 1С не назвала. Обычно это одно из четырёх:\n' +
    '    неверны пользователь или пароль;\n' +
    '    у пользователя нет права «Внешнее соединение»;\n' +
    '    версия библиотеки 1С не такая, как у сервера 1С;\n' +
    '    сервер или база названы не так, как в окне запуска 1С.' };
}

// ── Настройки ───────────────────────────────────────────────────────────────

var FIELDS = [
  ['Сервер 1С', ''], ['База 1С', ''], ['Пользователь 1С', ''], ['Пароль 1С', ''],
  ['Счета', '1611; 1620; 1640'],
  ['Склады', '9,склад гп; гп маткасым шаар; склад сырья'],   // просто «склад гп» взял бы и «Склад ГП БРАК»
  ['Адрес сайта', 'https://matkasym-site.onrender.com'],
  [BASE, 'matkasym'],
  ['Ключ сайта', ''],
  [TUBE_STORE, TUBE_STORE_DEF], [TUBE_ACC, TUBE_ACC_DEF],     // в старом файле этих строк нет, тогда действуют эти же значения
  [AT, AT_DEF]
];

/**
 * В файле пароль, а на сервер заходят по удалённому столу и другие. Доступ — вам, администраторам,
 * системе. Файл, перенесённый с другого диска, получает права новой папки, поэтому проверяем и
 * готовый. Права, выданные явно (служебной записи), остаются.
 */
function protect(file) {
  var sh = new ActiveXObject('WScript.Shell');
  sh.Run(sh.ExpandEnvironmentStrings('icacls "' + file + '" /inheritance:r /grant:r "%USERDOMAIN%\\%USERNAME%:F" *S-1-5-32-544:F *S-1-5-18:F'), 0, true);
}
function isOpenToOthers() {
  // (I) в ответе icacls — право пришло от папки, а не выдано на сам файл
  try { return /\(I\)/.test(new ActiveXObject('WScript.Shell').Exec('icacls "' + SETTINGS + '"').StdOut.ReadAll()); }
  catch (e) { return false; }
}

/** → объект настроек или null, если файла не было: тогда создаёт его и открывает в Блокноте */
function readSettings(needKey) {
  if (!fso.FileExists(SETTINGS)) {
    var f = fso.CreateTextFile(SETTINGS, true, true);
    f.WriteLine('Впишите значения после знака = и сохраните файл. Здесь пароль: не пересылайте этот файл.');
    f.WriteLine('Счета и склады берутся как в отчёте по остаткам, через точку с запятой. У склада хватит части названия.');
    f.WriteLine('Ключ сайта нужен только для отправки, для проверки 1С его можно не заполнять.');
    f.WriteLine('Для Make-in отдельная папка со скриптом. В ней: ' + BASE + ' = makein, Склады = основной; мерческий, ' + AT + ' = 09:15; 11:15; 13:15; 15:15; 17:15; 18:45, счета как в отчёте этой базы.');
    f.WriteLine('');
    each(FIELDS, function (x) { f.WriteLine(x[0] + ' = ' + x[1]); });
    f.Close();
    protect(SETTINGS);
    return null;
  }
  var out = parseSettings(readText(-1));
  if (!out['Сервер 1С'] && !out['Счета']) out = parseSettings(readText(0));   // Блокнот сохранил не в Юникоде
  var empty = [];
  each(FIELDS, function (x) {
    if (!out[x[0]] && x[0] !== 'Пароль 1С' && x[0] !== AT && x[0] !== TUBE_STORE && x[0] !== TUBE_ACC && (needKey || x[0] !== 'Ключ сайта')) empty.push(x[0]);
  });
  SECRETS = [out['Пароль 1С'], out['Ключ сайта']];
  if (empty.length) throw fail('В файле ' + SETTINGS + ' не заполнено: ' + empty.join(', ') + '.');
  return out;
}
/** Расписание: { at: ['09:00', '18:00'] } или { hours: 3 }; every — раз в сколько часов ждать посылку сайту */
function timing(s) {
  if (s[EVERY] && !s[AT]) {
    var n = Number(s[EVERY]);
    if (!(n >= 1 && n <= 24 && n === Math.floor(n))) throw fail('В файле ' + SETTINGS + ' «' + EVERY + '» должно быть целым числом от 1 до 24.');
    return { hours: n, every: n, text: 'раз в ' + n + ' ч' };
  }
  var at = [], bad = fail('В файле ' + SETTINGS + ' «' + AT + '» пишется так: 09:00 или 09:00; 18:00');
  each(list(s[AT] || AT_DEF), function (x) {
    var m = /^(\d{1,2})[:.](\d\d)$/.exec(x);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw bad;
    at.push(two(Number(m[1])) + ':' + m[2]);
  });
  if (!at.length) throw bad;
  at.sort();
  at = at.join(' ').replace(/(\d\d:\d\d)( \1)+/g, '$1').split(' ');
  return { at: at, every: Math.ceil(24 / at.length), text: 'каждый день в ' + at.join(', ').replace(/, ([^,]+)$/, ' и в $1') };
}
/** К какому времени сайту ждать посылку: ближайший запуск, а если их в день несколько — второй, один пропустить можно */
function awaitBy(at, now) {
  var left = at.length === 1 ? 1 : 2;
  for (var d = 0; ; d++) for (var i = 0; i < at.length; i++) {
    var t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, Number(at[i].substring(0, 2)), Number(at[i].substring(3)));
    if (t > now && !--left) return iso(t);
  }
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
  var q = function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; };
  try {
    return new ActiveXObject('V83.COMConnector')['Connect']('Srvr=' + q(s['Сервер 1С']) + ';Ref=' + q(s['База 1С']) + ';Usr=' + q(s['Пользователь 1С']) + ';Pwd=' + q(s['Пароль 1С']) + ';');
  } catch (e) {
    var info = describeConnector(), why = explainRefusal(hide(e.description || e.message || ''), hex(e), info);
    var err = fail('1С не пустила: ' + errText(e) + '\n' + info.lines.join('\n') + '\n  ' + why.text);
    err.retry = !why.final;
    err.wait  = !!why.wait;
    throw err;
  }
}

/** Без человека: сервер 1С мог ещё не подняться после включения компьютера — ждём и пробуем снова */
function connectPatiently(s) {
  for (var i = 1; ; i++) {
    try { return connect(s); }
    catch (e) {
      if (!e.wait || i >= WAIT_TIMES || LAST) throw e;
      say(errText(e) + '\nСледующая попытка через ' + WAIT_MINUTES + ' мин.');
      WScript.Sleep(WAIT_MINUTES * 60000);
    }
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
  if (n !== rows['Количество']()) throw fail('1С отдала не все строки. Повторите позже.');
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
  if (!found) throw fail('Не нашёл в 1С остатки по товарам и складам на счетах ' + accounts.join(', ') + '.\n' + seen.join('\n'));

  found.where = 'Счет В ИЕРАРХИИ (ВЫБРАТЬ Сч.Ссылка ИЗ ПланСчетов.' + found.chart + ' КАК Сч ГДЕ Сч.Код В (' + quoted(accounts) + '))';
  found.kinds = ib['NewObject']('Массив');
  found.kinds['Добавить'](found.item);
  found.kinds['Добавить'](found.store);
  found.kindsName = found.item['Метаданные']()['Имя'];
  query(ib,
    'ВЫБРАТЬ ПЕРВЫЕ 1 Ост.Субконто1, Ост.Субконто2 ИЗ РегистрБухгалтерии.' + found.reg + '.Остатки(, ' + found.where + ', &Виды) КАК Ост ' +
    'ГДЕ Ост.Субконто1.Наименование ЕСТЬ НЕ NULL И Ост.Субконто2.Наименование ЕСТЬ НЕ NULL',
    { 'Виды': found.kinds },
    function (r) {
      found.items  = r(0)['Метаданные']()['Имя'];
      found.stores = r(1)['Метаданные']()['Имя'];
    });
  if (!found.items) throw fail('На счетах ' + accounts.join(', ') + ' в 1С нет остатков.');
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

/** Остатки на конец сегодняшнего дня, как в отчёте 1С. onlyStocked — без пустых позиций справочника. → посылка для сайта */
function readStock(ib, s, now, onlyStocked) {
  var accounts = list(s['Счета']), wanted = list(s['Склады']);
  var src = findSource(ib, accounts);

  var norm = function (x) { return trim(x).toLowerCase().replace(/\s+/g, ' '); };
  var isWanted = function (name) {
    var ok = false;
    each(wanted, function (w) { if (norm(name).indexOf(norm(w)) >= 0) ok = true; });
    return ok;
  };

  var stores = [], storeAt = {}, other = [], totals = [], seenStores = {};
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
      items.push([code, name, f, [], '']);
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
      seenStores[name] = 1;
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
      if (onlyStocked && !qty) return;
      var row = put(trim(r(0)), name, readFolders(r, 4));
      row[3][w] = (row[3][w] || 0) + qty;
    });
  var stocked = items.length;

  // Весь справочник: сайту нужны и товары с нулём, чтобы отличить «кончился» от «пропал»
  if (!onlyStocked) query(ib,
    'ВЫБРАТЬ Тов.Код, Тов.Наименование' + folderFields('Тов') + ' ИЗ Справочник.' + src.items + ' КАК Тов ГДЕ НЕ Тов.ЭтоГруппа И НЕ Тов.ПометкаУдаления', {},
    function (r) { if (trim(r(1))) put(trim(r(0)), trim(r(1)), readFolders(r, 2)); });

  each(items, function (it) { for (var w = 0; w < stores.length; w++) it[3][w] = it[3][w] || 0; });
  return {
    src: src, indexOf: function (code, name) { return itemAt[code + '\u0001' + name]; },
    source: 'регистр ' + src.reg + ', справочник ' + src.items,
    rights: ['внешнее соединение', 'чтение регистра бухгалтерии ' + src.reg, 'чтение плана счетов ' + src.chart,
      'чтение плана видов характеристик ' + src.kindsName, 'чтение справочников ' + src.items + ' и ' + src.stores],
    other: other, stocked: stocked, otherAccounts: function (taken) { each(taken || [], function (n) { seenStores[n] = 1; }); return otherAccounts(ib, src, day, wanted, norm, seenStores); },
    batch: {
      v: 1, base: s[BASE], readAt: iso(now), warehouses: stores, folders: folders, items: items,
      check: { items: items.length, totals: totals }
    }
  };
}

/**
 * Склад труб: свой счёт, поэтому второе чтение. Просто добавить счёт к остальным нельзя: на нём же
 * числятся полуфабрикаты складов 8, 9 и 11. Ошибка здесь остальным остаткам не мешает.
 * → null, если трубы не нужны; { lines, batch?, stores }
 */
function readTubes(ib, s, got, now) {
  var store = s[TUBE_STORE] === undefined ? TUBE_STORE_DEF : s[TUBE_STORE];
  if (s[BASE] !== 'matkasym' || !store || /^нет$/i.test(store)) return null;
  try {
    var own = { 'Счета': s[TUBE_ACC] || TUBE_ACC_DEF, 'Склады': store };
    own[BASE] = 'tubes';
    var t = readStock(ib, own, now, true), b = t.batch, meters = 0, odd = [];
    if (!b.warehouses.length) throw fail('на счёте ' + own['Счета'] + ' нет остатков склада «' + store + '»');
    each(b.items, function (it) {
      var i = got.indexOf(it[0], it[1]);
      if (i !== undefined) it[4] = got.batch.items[i][4];      // единицы уже прочитаны вместе со справочником
      if (it[4] === 'м') meters++; else odd.push(it[1] + ', ' + round2(it[3][0]) + ' ' + (it[4] || 'без единицы'));
    });
    var lines = ['Трубы, отдельной посылкой: счёт ' + own['Счета']];
    each(b.warehouses, function (w, i) { lines.push('  Склад «' + w + '»: ' + round2(b.check.totals[i])); });
    lines.push('  Позиций с остатком: ' + b.items.length + ', из них в метрах: ' + meters);
    if (odd.length) lines.push('  Не в метрах: ' + odd.slice(0, 5).join('; ') + (odd.length > 5 ? ' и ещё ' + (odd.length - 5) : ''));
    each(t.other, function (x) { if (/^без товара/.test(x)) lines.push('  Не идёт, ' + x); });
    return { lines: lines, batch: b, stores: b.warehouses };
  } catch (e) {
    return { lines: ['Трубы не прочитаны, остальным остаткам это не мешает: ' + errText(e)], stores: [] };
  }
}

/** Для проверки: склады, у которых на наших счетах пусто, а на других остаток есть, и строки настроек без склада */
function otherAccounts(ib, src, day, wanted, norm, seen) {
  var lines = [], found = {}, names = [];
  query(ib, 'ВЫБРАТЬ Ост.Субконто2.Наименование, Ост.Счет.Код, СУММА(Ост.КоличествоОстаток), КОЛИЧЕСТВО(*) ИЗ РегистрБухгалтерии.' + src.reg +
    '.Остатки(' + day + ', , &Виды) КАК Ост СГРУППИРОВАТЬ ПО Ост.Субконто2.Наименование, Ост.Счет.Код', { 'Виды': src.kinds },
    function (r) {
      var name = trim(r(0)), qty = Number(r(2)) || 0;
      if (!name || seen[name] || !qty) return;
      if (!found[name]) { found[name] = []; names.push(name); }
      found[name].push('счёт ' + trim(r(1)) + ': ' + round2(qty) + ' (строк ' + r(3) + ')');
    });
  each(names, function (name) { lines.push('  Склад «' + name + '» пуст на счетах из настроек, но есть ' + found[name].join(', ')); });
  each(wanted, function (w) {
    var ok = false, all = names.slice(0);
    for (var name in seen) all.push(name);
    each(all, function (n) { if (norm(n).indexOf(norm(w)) >= 0) ok = true; });
    if (!ok) lines.push('  В настройках указан склад «' + w + '», но склада с таким названием и остатком в 1С нет');
  });
  return lines;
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

// ── Единицы измерения ───────────────────────────────────────────────────────

var UNIT_FIELD = 'Реквизит единицы';     // строка в nastroiki.txt, если нужный реквизит называется необычно

/**
 * Единицы товаров, пятым полем: 'кг' как в 1С, '' — нет. Остатки в бухгалтерии считаются в базовой
 * единице, поэтому она первая, а «для отчётов» или «мест» не берём. Ошибка здесь ничему не мешает.
 */
function readUnits(ib, s, src, items, stocked, indexOf) {
  var out = { line: '', rights: [] };
  try {
    var attrs = ib['Метаданные']['НайтиПоПолномуИмени']('Справочник.' + src.items)['Реквизиты'], best = null, rank = 9, near = [];
    eachMeta(attrs, function (f) {
      var name = String(f['Имя']);
      if (/единиц/i.test(name)) near.push(name);
      var n = s[UNIT_FIELD] ? (name.toLowerCase() === s[UNIT_FIELD].toLowerCase() ? 1 : 9)
        : /^базов[а-яё]*единиц[а-яё]*$/i.test(name) ? 1 : /^единиц[а-яё]*измерения$/i.test(name) ? 2 : 9;
      if (n < rank) { rank = n; best = f; }
    });
    if (!best) throw fail('в карточке товара нет ' + (s[UNIT_FIELD] ? 'реквизита «' + s[UNIT_FIELD] + '»' : 'такого реквизита') + (near.length ? ', похожие: ' + near.join(', ') : ''));
    var refs = fieldRefs(ib, best), field = String(best['Имя']);
    each(refs, function (r) { out.rights.push('чтение ' + r.name); });

    var seen = {};
    query(ib, 'ВЫБРАТЬ Тов.Код, Тов.Наименование, Тов.' + field + (refs.length ? '.Наименование' : '') + ' ИЗ Справочник.' + src.items + ' КАК Тов ГДЕ НЕ Тов.ЭтоГруппа', {},
      function (r) {
        var i = indexOf(trim(r(0)), trim(r(1))), unit = trim(r(2));
        if (i === undefined) return;
        // Полные тёзки с разными единицами: какая верна, не знаем
        items[i][4] = seen[i] === undefined || seen[i] === unit ? unit : '';
        if (seen[i] === undefined) seen[i] = unit; else if (seen[i] !== unit) seen[i] = null;
      });
    var all = 0, here = 0;
    each(items, function (it, i) { if (it[4]) { all++; if (i < stocked) here++; } });
    out.line = 'Единицы измерения: есть у ' + all + ' товаров из ' + items.length + ', на наших складах у ' + here + ' из ' + stocked + ' (реквизит ' + field + ')';
  } catch (e) {
    each(items, function (it) { it[4] = ''; });
    out.line = 'Единицы измерения не прочитались, остаткам и ценам это не мешает: ' + errText(e) + (out.rights.length ? '. Проверьте права: ' + out.rights.join('; ') : '');
  }
  return out;
}

// ── Цены ────────────────────────────────────────────────────────────────────

/**
 * Какие цены берём. own — строка в nastroiki.txt с точным названием типа цен из 1С, если по
 * названию не узнали или подошло несколько. Мелкооптовая и «Оптовая с НДС» — другие цены.
 */
var PRICE_KEYS = [
  { key: 'retail',    label: 'розничная', own: 'Тип розничной цены', re: /^(цена\s+)?розничн/i },
  { key: 'wholesale', label: 'оптовая',   own: 'Тип оптовой цены',   re: /^(цена\s+)?оптов(?!.*ндс)/i },
  { key: 'dealer',    label: 'дилерская', own: 'Тип дилерской цены', re: /^(цена\s+)?дилерск/i }
];
var PRICE_REG = 'Регистр цен';           // то же, если регистров с ценами несколько

function eachMeta(coll, fn) { for (var i = 0, n = coll['Количество'](); i < n; i++) fn(coll['Получить'](i)); }

/** Куда ссылается поле регистра: [{ name: 'Справочник.Валюты', meta }]; у чисел и строк пусто */
function fieldRefs(ib, field) {
  var out = [];
  eachMeta(field['Тип']['Типы'](), function (t) {
    var meta = ib['Метаданные']['НайтиПоТипу'](t);
    if (meta) out.push({ name: String(meta['ПолноеИмя']()), meta: meta });
  });
  return out;
}
function currencyField(ib, coll) {
  var found = '';
  eachMeta(coll, function (f) { if (!found && /валют/i.test(f['Имя'])) each(fieldRefs(ib, f), function (r) { if (r.name === 'Справочник.Валюты') found = String(f['Имя']); }); });
  return found;
}

/** Регистры сведений «товар × тип цены → цена». near — похожие по названию, но не такие: для подсказки */
function priceRegisters(ib, itemsCatalog) {
  var found = [], near = [];
  eachMeta(ib['Метаданные']['РегистрыСведений'], function (reg) {
    var name = String(reg['Имя']), prices = [];
    eachMeta(reg['Ресурсы'], function (f) { if (/цен/i.test(f['Имя']) && !fieldRefs(ib, f).length) prices.push(String(f['Имя'])); });
    if (!prices.length) { if (/цен[ыа]/i.test(name)) near.push(name); return; }
    var r = { reg: name, price: '', item: '', type: '', typeRef: null };
    each(prices, function (p) { if (/^цена$/i.test(p) || prices.length === 1) r.price = p; });
    eachMeta(reg['Измерения'], function (f) {
      each(fieldRefs(ib, f), function (ref) {
        if (ref.name === 'Справочник.' + itemsCatalog) r.item = String(f['Имя']);
        else if (/^(Справочник|Перечисление)\..*(тип|вид|категори)[а-яё]*цен/i.test(ref.name)) { r.type = String(f['Имя']); r.typeRef = ref; }
      });
    });
    if (!r.price || !r.item || !r.type) { near.push(name); return; }
    r.isCatalog = r.typeRef.name.indexOf('Справочник.') === 0;
    r.currency  = currencyField(ib, reg['Ресурсы']) || currencyField(ib, reg['Реквизиты']) || currencyField(ib, reg['Измерения']);
    if (r.currency) r.cur = 'Ц.' + r.currency;
    else if (r.isCatalog) { var c = currencyField(ib, r.typeRef.meta['Реквизиты']); if (c) r.cur = 'Ц.' + r.type + '.' + c; }
    found.push(r);
  });
  return { found: found, near: near };
}

/** Какие типы цен заполнены: [{ ref, name, curRef, currency, som, count }] */
function priceTypes(ib, r, moment) {
  var cols = ['Ц.' + r.type];
  if (r.isCatalog) cols.push('Ц.' + r.type + '.Наименование');
  if (r.cur) cols.push(r.cur, r.cur + '.Код', r.cur + '.Наименование');
  var ask = function () {
    var out = [];
    query(ib, 'ВЫБРАТЬ ' + cols.join(', ') + ', КОЛИЧЕСТВО(РАЗЛИЧНЫЕ Ц.' + r.item + ') ИЗ ' + r.table + ' КАК Ц ГДЕ Ц.' + r.price + ' > 0 СГРУППИРОВАТЬ ПО ' + cols.join(', '), {},
      function (v) {
        var i = r.isCatalog ? 2 : 1, t = { ref: v(0), name: trim(r.isCatalog ? v(1) : ib['String'](v(0))), curRef: null, currency: '', som: true };
        if (r.cur) {
          var code = trim(v(i + 1)), name = trim(v(i + 2));
          t.curRef = v(i); t.currency = name || code;
          t.som = code === '417' || /^(kgs|сом)/i.test(name) || (!code && !name);
          i += 3;
        }
        t.count = Number(v(i)) || 0;
        out.push(t);
      });
    return out;
  };
  // Действующие на сейчас. У непериодического регистра среза нет — там и так одна цена
  r.table = 'РегистрСведений.' + r.reg + '.СрезПоследних(' + moment + ')';
  try { return ask(); }
  catch (e) { r.table = 'РегистрСведений.' + r.reg; return ask(); }
}

/** Каждой нашей цене — один тип из 1С. → { chosen: [{ key, label, t }], notes: [почему нет] } */
function pickTypes(types, s) {
  var chosen = [], notes = [];
  each(PRICE_KEYS, function (k) {
    var fit = [], foreign = [];
    each(types, function (t) {
      if (s[k.own] ? t.name.toLowerCase() !== s[k.own].toLowerCase() : !k.re.test(t.name)) return;
      if (t.som) fit.push(t); else foreign.push(t.name + ' (' + t.currency + ')');
    });
    var names = [];
    each(fit, function (t) { names.push('«' + t.name + '»'); });
    if (fit.length === 1) chosen.push({ key: k.key, label: k.label, t: fit[0] });
    else if (fit.length) notes.push(k.label + ': подходит несколько типов, ' + names.join(', ') + '. Впишите в настройки строку «' + k.own + ' = » с нужным названием');
    else if (foreign.length) notes.push(k.label + ': есть только не в сомах, ' + foreign.join(', '));
    else notes.push(k.label + ': такого типа с ценами нет' + (s[k.own] ? ' («' + s[k.own] + '»)' : ''));
  });
  return { chosen: chosen, notes: notes };
}

/**
 * Остальные типы цен того же регистра (закупочная и любые другие) — только для справочника 1С на сайте.
 * Карточки и цены сайта их не видят. → { types: [{ name, currency, som, count }], rows: [[номер товара, цена1, цена2, ...]], clash }; som — 1 или 0, json() скрипта булевы не пишет
 */
function otherPrices(ib, r, src, indexOf, rest) {
  var out = { types: [], rows: [], clash: 0 }, rows = {};
  var item = 'ВЫРАЗИТЬ(Ц.' + r.item + ' КАК Справочник.' + src.items + ')';
  each(rest, function (t, n) {
    var params = { 'ТипЦены': t.ref }, count = 0;
    if (t.curRef) params['Валюта'] = t.curRef;
    query(ib, 'ВЫБРАТЬ ' + item + '.Код, ' + item + '.Наименование, МИНИМУМ(Ц.' + r.price + '), МАКСИМУМ(Ц.' + r.price + ') ИЗ ' + r.table + ' КАК Ц ' +
      'ГДЕ Ц.' + r.type + ' = &ТипЦены И Ц.' + r.price + ' > 0' + (t.curRef ? ' И ' + r.cur + ' = &Валюта' : '') +
      ' СГРУППИРОВАТЬ ПО ' + item + '.Код, ' + item + '.Наименование', params,
      function (v) {
        var i = indexOf(trim(v(0)), trim(v(1)));
        if (i === undefined) return;
        if (Number(v(2)) !== Number(v(3))) { out.clash++; return; }
        if (!rows[i]) { rows[i] = [i]; for (var k = 0; k < rest.length; k++) rows[i].push(0); }
        rows[i][n + 1] = round2(Number(v(2)));
        count++;
      });
    out.types.push({ name: t.name, currency: t.currency, som: t.som ? 1 : 0, count: count });
  });
  for (var k in rows) out.rows.push(rows[k]);
  return out;
}

/** Цены для посылки. Ошибка здесь остаткам не мешает: → { error } вместо цен */
function readPrices(ib, s, src, indexOf, now) {
  var out = { lines: [], rights: [], data: null };
  try {
    var moment = 'ДАТАВРЕМЯ(' + [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()].join(', ') + ')';
    var regs = priceRegisters(ib, src.items), best = [], failed = [];
    each(regs.found, function (r) {
      if (s[PRICE_REG] && r.reg.toLowerCase() !== s[PRICE_REG].toLowerCase()) return;
      try { r.types = priceTypes(ib, r, moment); r.pick = pickTypes(r.types, s); }
      catch (e) { failed.push(r); r.why = errText(e); return; }
      if (!best.length || r.pick.chosen.length > best[0].pick.chosen.length) best = [r];
      else if (r.pick.chosen.length === best[0].pick.chosen.length) best.push(r);
    });
    var rightsOf = function (r) { return ['чтение регистра сведений ' + r.reg, 'чтение ' + r.typeRef.name].concat(r.cur ? ['чтение Справочник.Валюты'] : []); };
    if (!best.length && failed.length) {
      out.rights = rightsOf(failed[0]);
      throw fail('регистр ' + failed[0].reg + ' не прочитался: ' + failed[0].why + '. Проверьте права: ' + out.rights.join('; '));
    }
    if (!best.length) throw fail('в 1С не нашёлся регистр с ценами товаров.' + (regs.near.length ? ' Похожи по названию: ' + regs.near.join(', ') + '.' : ''));
    if (best.length > 1 && best[0].pick.chosen.length) {
      var many = [];
      each(best, function (r) { many.push(r.reg); });
      throw fail('цены есть в нескольких регистрах: ' + many.join(', ') + '. Впишите в настройки строку «' + PRICE_REG + ' = » с нужным.');
    }
    var r = best[0], used = {}, others = [];
    out.rights = rightsOf(r);
    out.lines.push('Цены: регистр сведений ' + r.reg + ', действующие сейчас');

    var rows = {}, counts = {}, types = [], clash = 0, lost = 0;
    each(r.pick.chosen, function (c, n) {
      used[c.t.name + '|' + c.t.currency] = 1;
      counts[c.key] = 0;
      types.push({ key: c.key, name: c.t.name, currency: c.t.currency });
      var item = 'ВЫРАЗИТЬ(Ц.' + r.item + ' КАК Справочник.' + src.items + ')', params = { 'ТипЦены': c.t.ref };
      if (c.t.curRef) params['Валюта'] = c.t.curRef;
      query(ib, 'ВЫБРАТЬ ' + item + '.Код, ' + item + '.Наименование, МИНИМУМ(Ц.' + r.price + '), МАКСИМУМ(Ц.' + r.price + ') ИЗ ' + r.table + ' КАК Ц ' +
        'ГДЕ Ц.' + r.type + ' = &ТипЦены И Ц.' + r.price + ' > 0' + (c.t.curRef ? ' И ' + r.cur + ' = &Валюта' : '') +
        ' СГРУППИРОВАТЬ ПО ' + item + '.Код, ' + item + '.Наименование', params,
        function (v) {
          var i = indexOf(trim(v(0)), trim(v(1)));
          if (i === undefined) { lost++; return; }                 // помечен на удаление и без остатка
          if (Number(v(2)) !== Number(v(3))) { clash++; return; }  // у характеристик или складов разные цены
          if (!rows[i]) rows[i] = [i, 0, 0, 0];
          each(PRICE_KEYS, function (k, at) { if (k.key === c.key) rows[i][at + 1] = round2(Number(v(2))); });
          counts[c.key]++;
        });
      out.lines.push('  ' + c.label + ': «' + c.t.name + '», валюта ' + (c.t.currency || 'в 1С не указана') + ', товаров с ценой ' + counts[c.key]);
    });
    each(r.pick.notes, function (x) { out.lines.push('  ' + x); });
    var rest = [];
    each(r.types, function (t) { if (!used[t.name + '|' + t.currency]) { rest.push(t); others.push(t.name + (t.currency ? ' (' + t.currency + ')' : '')); } });
    if (others.length) out.lines.push('  Другие типы цен, идут только в справочник 1С на сайте: ' + others.join('; '));
    try { out.extra = otherPrices(ib, r, src, indexOf, rest); }
    catch (e) { out.extra = { error: errText(e) }; out.lines.push('  Другие типы цен не прочитаны: ' + out.extra.error); }
    if (clash) out.lines.push('  Пропущено, у товара несколько разных цен одного типа: ' + clash);
    if (types.length) {
      out.data = { types: types, rows: [], counts: counts, clash: clash };
      for (var k in rows) out.data.rows.push(rows[k]);
    } else out.data = { error: 'в регистре ' + r.reg + ' нет ни розничных, ни оптовых, ни дилерских цен в сомах' };
  } catch (e) {
    out.data = { error: errText(e) };
    out.lines.push('Цены не прочитаны, на остатки это не влияет: ' + out.data.error);
  }
  return out;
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
    catch (e) { why = errText(e); }
    WScript.Sleep(20000);
  }
  throw fail('Сайт не отвечает: ' + why);
}

/** Повторно не шлём: не дошёл ответ — следующий запуск всё равно пришлёт свежие остатки. */
function send(s, batch, dryRun) {
  var site = s['Адрес сайта'].replace(/\/+$/, '');
  if (!/^https:\/\//i.test(site)) throw fail('Адрес сайта должен начинаться с https://');
  wake(site);
  var h = http('POST', site + '/api/stock-feed/' + batch.base + (dryRun ? '?dryRun=1' : ''),
    { 'Content-Type': 'application/octet-stream', 'x-feed-key': s['Ключ сайта'] }, json(batch), 900);
  var status = '';
  try { status = h.GetResponseHeader('X-Feed-Status'); } catch (e) {}
  if (!status) throw fail('Сайт ответил непонятно (код ' + h.Status + '). Возможно, приём остатков на сайте ещё не включён.');
  return { status: status, text: h.ResponseText };
}

// ── Расписание ──────────────────────────────────────────────────────────────

/**
 * Задание для Планировщика Windows. Сами его не ставим: нужны права администратора.
 *   StartWhenAvailable — пропущенный запуск выполнится, как только компьютер включится;
 *   BootTrigger        — и ещё один через 10 минут после включения;
 *   IgnoreNew          — пока один запуск идёт, второй не начнётся;
 *   LeastPrivilege и отдельная служебная запись: личную удалят вместе с уволившимся, а от
 *   SYSTEM нельзя — папку может менять не только администратор.
 */
function schedule(s, now) {
  var when = timing(s), sh = new ActiveXObject('WScript.Shell');
  WScript.Echo('Служебная учётная запись Windows для обмена, как СЕРВЕР\\имя или ДОМЕН\\имя:');
  var user = trim(WScript.StdIn.ReadLine());
  if (!/^[^\\\/"%]+\\[^\\\/"%]+$/.test(user)) throw fail('Учётную запись нужно написать полностью, например SERVER\\matkasym-obmen.');
  if (/\\(system|система)$/i.test(user)) throw fail('От имени SYSTEM запускать нельзя: файл в этой папке может изменить не только администратор.');
  // Имя своё у каждой базы: с одним на двоих /F молча заменил бы задание соседней папки
  if (!/^[a-z]+$/.test(s[BASE])) throw fail('В файле ' + SETTINGS + ' «' + BASE + '» пишется как matkasym или makein.');
  var task = 'Ostatki na sait' + (s[BASE] === 'matkasym' ? '' : ' ' + s[BASE]);
  var esc  = function (x) { return x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var day  = now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate());
  var start = function (time) { return '<StartBoundary>' + day + 'T' + time + ':00</StartBoundary><Enabled>true</Enabled>'; };
  var triggers = [];
  if (when.hours) triggers.push('    <TimeTrigger><Repetition><Interval>PT' + when.hours + 'H</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>' + start('08:00') + '</TimeTrigger>');
  else each(when.at, function (x) { triggers.push('    <CalendarTrigger>' + start(x) + '<ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger>'); });
  var xml = [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo><Description>Остатки и цены из 1С на сайт, база ' + esc(s[BASE]) + '. Только читает 1С.</Description></RegistrationInfo>',
    '  <Triggers>',
    triggers.join('\r\n'),
    '    <BootTrigger><Enabled>true</Enabled><Delay>PT10M</Delay></BootTrigger>',
    '  </Triggers>',
    '  <Principals><Principal id="Author"><UserId>' + esc(user) + '</UserId><LogonType>Password</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <Enabled>true</Enabled>',
    '    <ExecutionTimeLimit>PT1H</ExecutionTimeLimit>',
    '  </Settings>',
    // Через cmd /s /c в двойных кавычках: так запускается и путь с пробелами
    '  <Actions Context="Author"><Exec><Command>%windir%\\System32\\cmd.exe</Command><Arguments>' +
      esc('/d /s /c ""' + WScript.ScriptFullName + '" auto"') + '</Arguments></Exec></Actions>',
    '</Task>'
  ];
  var f = fso.CreateTextFile(TASK_XML, true, true);
  f.Write(xml.join('\r\n'));
  f.Close();
  say('Готов файл расписания: ' + TASK_XML + '\n' +
    'Запуск ' + when.text + ' по часам этого компьютера, сейчас на них ' + two(now.getHours()) + ':' + two(now.getMinutes()) + '. И ещё через 10 минут после включения сервера. Само расписание ещё не включено.\n' +
    'Администратор сервера включает его одной командой (командная строка от имени администратора):\n\n' +
    'schtasks /Create /TN "' + task + '" /XML "' + TASK_XML + '" /RU "' + user + '" /RP * /F\n\n' +
    'Программа спросит пароль от «' + user + '».');
  return 0;
}

// ── Фото товаров: проверка (пункт 1) и выгрузка на сайт раз в день ─────────

/** Значение из 1С строкой: числа и строки как есть, остальное (перечисления) — через Строка() самой 1С */
function txt(ib, v) { return typeof v === 'number' || typeof v === 'string' ? String(v) : trim(ib['String'](v)); }

var PHOTO_SAMPLE = DIR + 'foto-proba';    // + расширение: первая картинка, чтобы увидеть её глазами

/** Вызвать метод COM-объекта; не вышло — null и строка в log. Свойство без вызова у 1С проверять нельзя: падает */
function tryCall(log, what, fn) {
  try { var v = fn(); if (v === null || v === undefined) log.push(what + ': пусто'); return v === undefined ? null : v; }
  catch (e) { log.push(what + ': ' + (trim(e.description || e.message) || 'ошибка').slice(0, 80)); return null; }
}

/** Байты в файл через Base64: последний способ, если Записать() у 1С не сработал */
function saveBase64(text, path) {
  var el = new ActiveXObject('Msxml2.DOMDocument.6.0')['createElement']('b');
  el.dataType = 'bin.base64';
  el.text = text;
  var st = new ActiveXObject('ADODB.Stream');
  st.Type = 1; st.Open(); st.Write(el.nodeTypedValue); st.SaveToFile(path, 2); st.Close();
}

/**
 * Что лежит в хранилище и как достать байты. Перебирает все способы за один прогон: в старых
 * конфигурациях (УТ 10, БП 2.0) в ХранилищеЗначения лежит Картинка, в новых — ДвоичныеДанные.
 * → { size, ext, saved, log }; size null — не достали, в log — что пробовали
 */
function blobInfo(ib, v, path) {
  var log = [], out = { size: null, ext: '', saved: '', log: log };
  if (v === null || v === undefined) { log.push('пусто'); return out; }
  var got = tryCall(log, 'Получить()', function () { return v['Получить'](); });
  var cands = got !== null ? [got, v] : [v];
  for (var i = 0; i < cands.length && out.size === null; i++) {
    var c = cands[i], dd = null, pic = null;
    var kind = tryCall(log, 'ТипЗнч', function () { return trim(ib['String'](ib['ТипЗнч'](c))); });
    if (kind) log.push('тип ' + kind);
    // Картинка → ДвоичныеДанные
    var bin = tryCall(log, 'ПолучитьДвоичныеДанные()', function () { return c['ПолучитьДвоичныеДанные'](); });
    if (bin !== null) { pic = c; dd = bin; }
    else if (tryCall(log, 'Размер()', function () { return c['Размер'](); }) !== null) dd = c;
    if (!dd) continue;
    out.dd = dd;
    out.size = Number(tryCall(log, 'Размер байтов', function () { return dd['Размер'](); })) || null;
    if (pic) {
      var f = tryCall(log, 'Формат()', function () { return trim(ib['String'](pic['Формат']())); }) || '';
      out.ext = /png/i.test(f) ? 'png' : /gif/i.test(f) ? 'gif' : /bmp/i.test(f) ? 'bmp' : /jpe?g/i.test(f) ? 'jpg' : /tif/i.test(f) ? 'tif' : /emf|wmf/i.test(f) ? 'emf' : '';
    }
    if (!path) break;
    var file = path + '.' + (out.ext || 'jpg');
    if (tryCall(log, 'Записать()', function () { dd['Записать'](file); return 1; })) out.saved = file;
    else if (pic && tryCall(log, 'Картинка.Записать()', function () { pic['Записать'](file); return 1; })) out.saved = file;
    else {
      var b64 = tryCall(log, 'Base64Строка()', function () { return String(ib['Base64Строка'](dd)); });
      if (b64 && tryCall(log, 'запись Base64', function () { saveBase64(b64, file); return 1; })) out.saved = file;
    }
  }
  return out;
}

/** Поля справочника файлов, где может лежать картинка. Один раз на справочник */
function storesOf(ib, ref) {
  if (ref.stores) return ref.stores;
  var attrs = {}, stores = [], all = [];
  eachMeta(ref.meta['Реквизиты'], function (f) {
    var n = String(f['Имя']); attrs[n] = 1; all.push(n);
    if (/хранилищ|изображ|картин|двоичн/i.test(n) && !fieldRefs(ib, f).length) stores.push(n);
  });
  ref.attrs = attrs; ref.all = all; ref.stores = stores;
  return stores;
}

/**
 * Байты одной картинки. ref — справочник файлов { name, meta }, value — ссылка на файл, path — куда сохранить
 * копию (или null). Способ, который сработал, запоминаем в ref.way: следующие картинки — сразу им.
 * → { got: { size, ext, saved, dd, log } или null, tried: [что пробовали], where }
 */
function findBlob(ib, ref, value, path) {
  var got = null, inside = [], where = '';
  // УТ 10, БП 2.0: байты прямо в справочнике. Читаем тремя путями: запросом, через ссылку, через объект
  each(storesOf(ib, ref), function (n) {
    if (got) return;
    var tries = [], viaRef = [];
    if (!ref.way || ref.way === 'запрос')
      query(ib, 'ВЫБРАТЬ Ф.' + n + ' ИЗ ' + ref.name + ' КАК Ф ГДЕ Ф.Ссылка = &Файл', { 'Файл': value }, function (r) { tries.push(['запрос', r(0)]); });
    if (!ref.way || ref.way === 'ссылка') {
      var a = tryCall(viaRef, 'ссылка.' + n, function () { return value[n]; });
      if (a !== null) tries.push(['ссылка', a]);
    }
    if (!ref.way || ref.way === 'объект') {
      var obj = tryCall(viaRef, 'ПолучитьОбъект()', function () { return value['ПолучитьОбъект'](); });
      var o = obj !== null ? tryCall(viaRef, 'объект.' + n, function () { return obj[n]; }) : null;
      if (o !== null) tries.push(['объект', o]);
    }
    if (viaRef.length) inside.push(viaRef.join('; '));
    each(tries, function (t) {
      if (got) return;
      var r = blobInfo(ib, t[1], path);
      inside.push(n + ' (' + t[0] + '): ' + r.log.join('; '));
      if (r.size) { got = r; ref.way = t[0]; }
    });
  });
  // БП 3.0: байты в регистре сведений «файл → двоичные данные»
  if (!got && (!ref.way || ref.way === 'регистр')) eachMeta(ib['Метаданные']['РегистрыСведений'], function (reg) {
    if (got) return;
    var dim = '', res = '';
    eachMeta(reg['Измерения'], function (f) { each(fieldRefs(ib, f), function (x) { if (x.name === ref.name) dim = String(f['Имя']); }); });
    if (!dim) return;
    eachMeta(reg['Ресурсы'], function (f) { if (!res && /двоичн|хранилищ/i.test(f['Имя'])) res = String(f['Имя']); });
    if (!res) return;
    query(ib, 'ВЫБРАТЬ Р.' + res + ' ИЗ РегистрСведений.' + reg['Имя'] + ' КАК Р ГДЕ Р.' + dim + ' = &Файл', { 'Файл': value }, function (r) {
      var b = blobInfo(ib, r(0), path);
      if (b.size) { got = b; ref.way = 'регистр'; where = 'лежит в регистре ' + reg['Имя']; }
    });
  });
  return { got: got, tried: inside, where: where };
}

/** Где лежат байты одной картинки и читаются ли — строка для пункта 1 */
function photoProbe(ib, ref, value) {
  var info = [], cols = [], sel = [];
  storesOf(ib, ref);
  each(['Расширение', 'ТипХраненияФайла', 'ВидДанных'], function (n) { if (ref.attrs[n]) { cols.push(n); sel.push('Ф.' + n); } });
  if (cols.length) query(ib, 'ВЫБРАТЬ ' + sel.join(', ') + ' ИЗ ' + ref.name + ' КАК Ф ГДЕ Ф.Ссылка = &Файл', { 'Файл': value },
    function (r) { each(cols, function (n, i) { info.push((n === 'Расширение' ? 'формат ' : n === 'ВидДанных' ? 'вид ' : 'хранение ') + txt(ib, r(i))); }); });
  var f = findBlob(ib, ref, value, PHOTO_SAMPLE), got = f.got;
  if (f.where) info.push(f.where);
  if (!got) {
    info.push('байты первой картинки не нашёл. ' + (f.tried.length ? 'Пробовал: ' + f.tried.join(' | ') : 'Поля справочника: ' + ref.all.join(', ')));
    return info.join(', ');
  }
  info.push('первая картинка читается, ' + (got.ext ? got.ext + ', ' : '') + Math.round(got.size / 1024) + ' КБ' +
    (got.saved ? ', сохранил её: ' + got.saved : ' (сохранить для просмотра не вышло: ' + got.log.join('; ') + ')'));
  return info.join(', ');
}

/** Поля карточки товара со ссылкой на картинку → [{ field, ref: { name, meta } }] */
function photoFields(ib, src) {
  var cat = ib['Метаданные']['НайтиПоПолномуИмени']('Справочник.' + src.items), fields = [], taken = {};
  eachMeta(cat['Реквизиты'], function (f) {
    var name = String(f['Имя']);
    each(fieldRefs(ib, f), function (r) {
      if (taken[name]) return;
      if (/картин|изображ|фото/i.test(name) || /присоединенн[а-яё]*файл|хранилищедополнительн/i.test(r.name)) { taken[name] = 1; fields.push({ field: name, ref: r }); }
    });
  });
  return fields;
}

/** Есть ли в 1С картинки у товаров и читаются ли → строки для пункта 1. Ошибка здесь ничему не мешает */
function readPhotos(ib, src) {
  var lines = [];
  try {
    var fields = photoFields(ib, src);
    if (!fields.length) lines.push('Картинки: в карточке товара (справочник ' + src.items + ') нет поля с картинкой.');
    each(fields, function (f) {
      var n = 0, first = null, names = [];
      query(ib, 'ВЫБРАТЬ Тов.Наименование, Тов.' + f.field + ' ИЗ Справочник.' + src.items + ' КАК Тов ГДЕ НЕ Тов.ЭтоГруппа И НЕ Тов.ПометкаУдаления И НЕ Тов.' +
        f.field + ' = ЗНАЧЕНИЕ(' + f.ref.name + '.ПустаяСсылка)', {},
        function (r) { n++; if (names.length < 5) names.push(trim(r(0))); if (!first) first = r(1); });
      var line = 'Картинки: поле «' + f.field + '» (' + f.ref.name + ') заполнено у ' + n + ' товаров' + (names.length ? ', например: ' + names.join('; ') : '');
      if (first) { try { line += '. ' + photoProbe(ib, f.ref, first); } catch (e) { line += '. Саму картинку прочитать не вышло: ' + errText(e); } }
      lines.push(line);
    });
    // Присоединённые к карточкам файлы: картинка может лежать там, не будучи основной
    var files = 'Справочник.' + src.items + 'ПрисоединенныеФайлы';
    if (ib['Метаданные']['НайтиПоПолномуИмени'](files)) {
      var by = [];
      query(ib, 'ВЫБРАТЬ Ф.Расширение, КОЛИЧЕСТВО(*), КОЛИЧЕСТВО(РАЗЛИЧНЫЕ Ф.ВладелецФайла) ИЗ ' + files + ' КАК Ф ГДЕ НЕ Ф.ПометкаУдаления СГРУППИРОВАТЬ ПО Ф.Расширение', {},
        function (r) { by.push((trim(r(0)) || 'без расширения') + ' — ' + r(1) + ' у ' + r(2) + ' товаров'); });
      lines.push('Присоединённые файлы товаров: ' + (by.join('; ') || 'нет'));
    }
  } catch (e) { lines.push('Картинки не прочитались, остальному это не мешает: ' + errText(e)); }
  return lines;
}

var PHOTO_RUN_MINUTES = 25;              // дольше за один запуск не шлём: остальное — в следующие, остатки ждать не должны
var PHOTO_PACK  = 3 * 1024 * 1024;       // base64 в одной посылке
var PHOTO_MAX   = 14 * 1024 * 1024;      // base64 одного фото: больше сайт не примет (посылка до 15 МБ)
var PHOTO_COUNT = 20;                    // и фото в ней: каждое сайт режет на размеры, это не мгновенно

/** ДвоичныеДанные → base64 без переносов. Base64Строка() есть не везде: тогда через файл */
function base64Of(ib, dd) {
  var t = '';
  try { t = String(ib['Base64Строка'](dd)); } catch (e) {}
  if (!t) {
    var tmp = DIR + 'foto-tmp.bin';
    dd['Записать'](tmp);
    var st = new ActiveXObject('ADODB.Stream');
    st.Type = 1; st.Open(); st.LoadFromFile(tmp);
    var el = new ActiveXObject('Msxml2.DOMDocument.6.0')['createElement']('b');
    el.dataType = 'bin.base64'; el.nodeTypedValue = st.Read(); st.Close();
    try { fso.DeleteFile(tmp); } catch (e) {}
    t = String(el.text);
  }
  return t.replace(/\s+/g, '');
}

function photoPost(s, site, base, path, body) {
  var h = http('POST', site + '/api/stock-feed/' + base + path, { 'Content-Type': 'application/octet-stream', 'x-feed-key': s['Ключ сайта'] }, json(body), 900);
  var status = '';
  try { status = h.GetResponseHeader('X-Feed-Status'); } catch (e) {}
  var text = String(h.ResponseText || ''), at = text.indexOf('\n');
  if (status !== 'photos') throw fail(at >= 0 ? trim(text.slice(at + 1)) || 'сайт ответил непонятно' : status === 'denied' ? text : 'сайт фото пока не принимает (код ' + h.Status + ')');
  return { head: at >= 0 ? text.slice(0, at) : text, text: trim(at >= 0 ? text.slice(at + 1) : '') };
}

/**
 * Фото товаров — на сайт, раз в день и только новые и изменённые. Сначала спрашиваем сайт, пора ли: запусков
 * в день много, фото нужны в одном, утреннем. Пропустили его (сервер был выключен) — возьмёт ближайший.
 * Потом список «у кого есть фото и какой версии», сайт отвечает, какие прислать. Нажали «Отправить» сами
 * (пункт 3) — шлём, не спрашивая. Только читает 1С. Ошибка здесь остаткам и ценам не мешает.
 * → строка для окна и журнала
 */
function syncPhotos(ib, s, src, mode) {
  var site = s['Адрес сайта'].replace(/\/+$/, ''), base = s[BASE];
  var until = new Date().getTime() + PHOTO_RUN_MINUTES * 60000;
  var lines = [], sent = 0, saved = 0, unread = [], at = 0;
  try {
    var fields = photoFields(ib, src), have = [], refs = [], taken = {};
    if (!fields.length) return 'Фото: в карточке товара (справочник ' + src.items + ') нет поля с картинкой.';
    var go = photoPost(s, site, base, '/photos/when', { force: mode === 'send' ? 1 : 0 });
    if (go.head !== 'go') return go.text;

    each(fields, function (f) {
      var from = ' ИЗ Справочник.' + src.items + ' КАК Тов ГДЕ НЕ Тов.ЭтоГруппа И НЕ Тов.ПометкаУдаления И НЕ Тов.' + f.field + ' = ЗНАЧЕНИЕ(' + f.ref.name + '.ПустаяСсылка)';
      var found = [];
      var add = function (r, ver) {
        var code = trim(r(0)), name = trim(r(1));
        if (!name || taken[code + '\u0001' + name]) return;
        var id = tryCall([], 'УИД', function () { return trim(ib['String'](r(2)['УникальныйИдентификатор']())); }) || '';
        found.push({ row: [code, name, id + (ver ? ':' + ver : '')], ref: f.ref, file: r(2) });
      };
      // ВерсияДанных меняется, когда картинку в 1С заменили. Старые версии платформы её в запросе не дают — тогда по самой ссылке
      try { query(ib, 'ВЫБРАТЬ Тов.Код, Тов.Наименование, Тов.' + f.field + ', Тов.' + f.field + '.ВерсияДанных' + from, {}, function (r) { add(r, trim(r(3))); }); }
      catch (e) { found = []; query(ib, 'ВЫБРАТЬ Тов.Код, Тов.Наименование, Тов.' + f.field + from, {}, function (r) { add(r, ''); }); }
      each(found, function (x) { taken[x.row[0] + '\u0001' + x.row[1]] = 1; have.push(x.row); refs.push(x); });
    });

    var plan = photoPost(s, site, base, '/photos/plan', { all: 1, have: have });
    var need = plan.head ? plan.head.split(',') : [], pack = [], size = 0;
    lines.push(plan.text);
    var flush = function () {
      if (!pack.length) return;
      var r = photoPost(s, site, base, '/photos', { photos: pack });
      saved += Number(r.head) || 0;
      if (/не вышло/.test(r.text)) lines.push(r.text);
      sent += pack.length; pack = []; size = 0;
      WScript.Echo('Фото: ' + at + ' из ' + need.length);
    };
    while (at < need.length && new Date().getTime() < until) {
      var k = Number(need[at++]), x = refs[k];
      if (!x) continue;
      var b = null, b64 = '';
      try { b = findBlob(ib, x.ref, x.file, null).got; } catch (e1) {}
      if (b && b.dd) b64 = tryCall([], 'base64', function () { return base64Of(ib, b.dd); }) || '';
      if (!b64 || b64.length > PHOTO_MAX) { unread.push(x.row[1] + (b64 ? ' (файл слишком большой)' : '')); continue; }
      if (size && size + b64.length > PHOTO_PACK) flush();
      pack.push([x.row[0], x.row[1], x.row[2], b.ext || '', b64]);
      size += b64.length;
      if (pack.length >= PHOTO_COUNT) flush();
    }
    flush();
    var left = need.length - at;
    lines.push('Отправлено фото: ' + sent + ', сайт сохранил: ' + saved + (left > 0 ? ', осталось: ' + left : ''));
    if (unread.length) lines.push('Не прочитались в 1С: ' + unread.length + ' (' + unread.slice(0, 5).join('; ') + ')');
    lines.push(photoPost(s, site, base, '/photos/done', { left: left, unread: unread.length }).text);
    return lines.join('. ') + '.';
  } catch (e) {
    return (sent ? 'Фото отправлены не все (' + sent + '), остальные придут следующим запуском' : 'Фото не отправлены') + ', остаткам и ценам это не мешает: ' + errText(e);
  }
}

// ── Запуск ──────────────────────────────────────────────────────────────────

/** mode: check — только прочитать 1С; try — пробная отправка; send — отправить; auto — то же без человека; plan — файл расписания. → код выхода */
function run(mode) {
  try {
    var s = readSettings(mode !== 'check' && mode !== 'plan');
    if (!s) {
      WScript.Echo('Создан файл ' + SETTINGS + '. Заполните его, сохраните и запустите снова.');
      new ActiveXObject('WScript.Shell').Run('notepad.exe "' + SETTINGS + '"', 1, false);
      return 0;
    }
    if (mode === 'plan') return schedule(s, new Date());
    if (mode !== 'auto' && isOpenToOthers()) protect(SETTINGS);
    say('Читаю 1С, это может занять пару минут...');
    var ib  = mode === 'auto' ? connectPatiently(s) : connect(s);
    var got = readStock(ib, s, new Date());
    var prices = readPrices(ib, s, got.src, got.indexOf, new Date());
    got.batch.prices = prices.data;
    if (prices.extra) got.batch.otherPrices = prices.extra;
    var units = readUnits(ib, s, got.src, got.batch.items, got.stocked, got.indexOf);
    // По этому сайт знает, что посылки идут по расписанию и когда их хватиться
    var tubes = readTubes(ib, s, got, new Date());
    if (mode === 'auto') {
      var when = timing(s), by = when.at && awaitBy(when.at, new Date());
      each(tubes && tubes.batch ? [got.batch, tubes.batch] : [got.batch], function (x) { x.every = when.every; if (when.at) { x.at = when.at; x.awaitBy = by; } });
    }
    var b = got.batch, lines = ['Прочитано из 1С: ' + got.source];
    each(b.warehouses, function (w, i) { lines.push('  Склад «' + w + '»: ' + round2(b.check.totals[i])); });
    if (!b.warehouses.length) lines.push('  Нужных складов с остатками нет.');
    lines.push('  Товаров на этих складах: ' + got.stocked + ', всего в справочнике: ' + b.items.length);
    lines.push('  ' + units.line);
    if (mode === 'check') {
      if (got.other.length) lines.push('  На сайт не идёт: ' + got.other.join('; '));
      try { lines = lines.concat(got.otherAccounts(tubes && tubes.stores)); }
      catch (e) { lines.push('  Остатки на других счетах не прочитались, проверке это не мешает: ' + errText(e)); }
      var f = fso.CreateTextFile(COPY, true, false);
      f.Write(json(b));
      f.Close();
      protect(COPY);      // в копии оптовые и дилерские цены
      if (tubes) {
        lines = lines.concat(tubes.lines);
        if (tubes.batch) {
          f = fso.CreateTextFile(COPY_TUBES, true, false);
          f.Write(json(tubes.batch));
          f.Close();
          lines.push('  Копия для сверки: ' + COPY_TUBES);
        }
      }
      lines = lines.concat(prices.lines);
      each(readPhotos(ib, got.src), function (l) { lines.push('  ' + l); });
      lines.push('Права отдельному пользователю 1С, только эти: ' + got.rights.concat(units.rights, prices.rights).join('; '));
      lines.push('На сайт ничего не отправлено. Копия для сверки: ' + COPY);
      say(lines.join('\n'));
      return 0;
    }
    say(lines.concat(prices.lines).join('\n') + '\nОтправляю на сайт...');
    var main = deliver(s, b, mode).ok, ok = main;
    if (tubes) {
      say(tubes.lines.join('\n'));
      if (!tubes.batch) ok = false;
      else {
        try { if (!deliver(s, tubes.batch, mode, 'Трубы сайт пока не принимает: нужна его новая версия. Остальных остатков это не касается.').ok) ok = false; }
        catch (e) { say('Трубы не отправлены, остальных остатков это не касается. ' + errText(e)); ok = false; }
      }
    }
    // Последними: остатки и трубы фото не ждут
    if (mode === 'try') say('Фото уходят только при отправке (пункт 3) и по расписанию, раз в день утром.');
    else if (main) { var pl = syncPhotos(ib, s, got.src, mode); if (pl) say(pl); }
    return ok ? 0 : 1;
  } catch (e) {
    say('ОШИБКА. ' + (mode === 'plan' ? 'Расписание не подготовлено. ' : 'Остатки не отправлены. ') + errText(e));
    if (e.retry && !LAST) { say('Пробую ещё раз 32-битной программой...'); return EXIT_RETRY[mode]; }
    return 1;
  }
}

/** Отправить посылку и напечатать ответ. denied — что сказать, если ключ для неё не подошёл: тогда это не ошибка */
function deliver(s, b, mode, denied) {
  var r = send(s, b, mode === 'try');
  // Сайт занят другой загрузкой, например соседней базой. Следующий запуск может быть только завтра
  for (var i = 1; mode === 'auto' && r.status === 'busy' && i < WAIT_TIMES; i++) {
    say(r.text + '\nСледующая попытка через ' + WAIT_MINUTES + ' мин.');
    WScript.Sleep(WAIT_MINUTES * 60000);
    r = send(s, b, false);
  }
  if (denied && r.status === 'denied') { say(denied); return { ok: true }; }
  say(r.text);
  return { ok: /^(try|preview|applied|unchanged)$/.test(r.status) };
}

function menu() {
  WScript.Echo('Остатки и цены из 1С на сайт\n\n  1  Проверить 1С (на сайт ничего не уходит)\n  2  Пробная отправка (на сайте ничего не меняется)\n  3  Отправить\n  4  Подготовить расписание (включает администратор)\n\nВведите цифру и нажмите Enter:');
  return { '1': 'check', '2': 'try', '3': 'send', '4': 'plan' }[trim(WScript.StdIn.ReadLine())];
}

// Первым делом: без права записи не создать ни настройки, ни журнал
try { if (!fso.FolderExists(LOG_DIR)) fso.CreateFolder(LOG_DIR); }
catch (e) {
  WScript.Echo('В папку ' + DIR + ' нельзя записывать. Перенесите скрипт в папку, где у вас есть права на запись.');
  WScript.Quit(1);
}

var LAST = WScript.Arguments.Named.Exists('last');

// До меню: ostatki.cmd перезапустит нас 32-битными, и спрашивать цифру дважды незачем
try { new ActiveXObject('V83.COMConnector'); }
catch (e) {
  if (!LAST) WScript.Quit(EXIT_NO_COM);
  if (WScript.Arguments.Named.Exists('retry')) { say('32-битного подключения к 1С на этом сервере нет. Причина указана выше.'); WScript.Quit(1); }
  say('На этом сервере не включено подключение к 1С (V83.COMConnector). Его включает тот, кто ведёт сервер: regsvr32 comcntr.dll из папки bin платформы 1С.');
  WScript.Quit(1);
}

var args = WScript.Arguments.Unnamed;
var chosen = args.length ? String(args.Item(0)) : menu();
if (!/^(check|try|send|auto|plan)$/.test(chosen || '')) { WScript.Echo('Нужна цифра от 1 до 4.'); WScript.Quit(1); }
WScript.Quit(run(chosen));
