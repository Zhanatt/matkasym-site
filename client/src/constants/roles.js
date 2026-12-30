/**
 * Роли, которым открыт вход в Продакт матрицу.
 *
 * Список ДОЛЖЕН совпадать с server/middleware/auth.js → ADMIN_ROLES.
 * Раньше он был вписан прямо в форму входа, и про него забывали:
 * роль добавляли в модель и в меню, а войти ею было нельзя — так было
 * со «Складом», потом с «Закупщиком». Добавляешь роль — правь оба места.
 *
 * На клиенте единственный источник правды — этот файл. AdminLogin и
 * AdminLayout ходят сюда через canEnterAdmin(); свои копии списка
 * заводить нельзя (у AdminLayout была своя — из-за неё «Закупщик»
 * логинился, но тут же выкидывался обратно на форму входа).
 */
export const ADMIN_ROLES = ['owner', 'editor', 'viewer', 'navigator', 'warehouse', 'purchaser', 'designer', 'konstruktor'];

export const canEnterAdmin = role => ADMIN_ROLES.includes(role);

/**
 * Конструктор видит в Продакт матрице только «Каталог» (на чтение), «Справочник 1С» и «Чертежи». «Видео» ему закрыто.
 * Остальные страницы AdminLayout ему не открывает.
 */
export const KONSTRUKTOR = 'konstruktor';
export const KONSTRUKTOR_PATHS = [
  '/admin/drawings', '/admin/stock-raw', '/admin/sets', '/admin/all-catalog', '/admin/no-set', '/admin/nomenclature',
];
export const konstruktorCanOpen = path =>
  KONSTRUKTOR_PATHS.some(p => path === p || path.startsWith(p + '/')) ||
  /^\/admin\/products\/[^/]+\/?$/.test(path) && !path.startsWith('/admin/products/new');

/** «Видео» (чеклист съёмок): все роли админки, кроме конструктора (server: VIDEO_ROLES). */
export const VIDEO_ROLES = ADMIN_ROLES.filter(r => r !== KONSTRUKTOR);

/** Чертежи видят только конструкторы и владелец (server: DRAWING_ROLES). */
export const DRAWING_ROLES = ['owner', KONSTRUKTOR];

/**
 * «Справочник 1С» видят владелец и конструкторы (server: STOCK_RAW_ROLES). Конструктору сервер
 * не отдаёт оптовую, дилерскую и остальные цены 1С (закупочную, себестоимость и др.).
 */
export const STOCK_RAW_ROLES = ['owner', KONSTRUKTOR];
export const canOpenStockRaw = role => STOCK_RAW_ROLES.includes(role);

/**
 * «Обмен с 1С» видят только владелец и дизайнер (server: STOCK_FEED_ROLES).
 * Ключи, режимы и цены внутри страницы — только владелец, это проверяет сервер.
 */
export const STOCK_FEED_ROLES = ['owner', 'designer'];
export const canOpenStockFeed = role => STOCK_FEED_ROLES.includes(role);

/** «Сортировка» товаров по сетам и категориям (server: SORT_ROLES). */
export const SORT_ROLES = ['owner', 'designer'];

/** «Реклама»: смотрят владелец и дизайнер (server: AD_REPORT_ROLES). Загружает цифры только владелец. */
export const AD_REPORT_ROLES = ['owner', 'designer'];
export const canSendAdReport = role => role === 'owner';

/**
 * «Остатки и цены по базам» в карточке товара: владелец и дизайнер (server: BASE_BLOCK_ROLES).
 * Остальные видят три цены сайта и общий остаток, поля баз сервер им не отдаёт (lib/baseFields.js).
 */
export const BASE_BLOCK_ROLES = ['owner', 'designer'];
export const canSeeBases = role => BASE_BLOCK_ROLES.includes(role);

/**
 * Роли, которым можно править каталог: заводить и удалять товары, менять
 * порядок категорий и карточек в сете. Совпадает с middleware `editor`
 * на сервере (server/middleware/auth.js) — сервер всё равно проверит сам,
 * но кнопку, которая заведомо кончится ошибкой 403, показывать нельзя.
 *
 * Список держим здесь, а не копией в каждой странице: копии уже расходились
 * (см. историю с «Закупщиком» выше).
 */
export const EDITOR_ROLES = ['owner', 'editor', 'designer'];

export const canEditCatalog = role => EDITOR_ROLES.includes(role);

/**
 * С какой вкладки открывается «Склад». «Оповещения о приёмке» сервер отдаёт только
 * тем, кто правит каталог, — остальных ведём на «Нет в наличии», она открыта всем.
 */
export const supplyHome = role => (canEditCatalog(role) ? '/admin/receive-alerts' : '/admin/out-of-stock');

/**
 * Кто может выгружать сет на Лалафо. Файл уходит на внешнюю площадку от лица
 * компании, поэтому доступ точечный: владелец, дизайнеры и назначенные флагом
 * (canExportLalafo), а не вся роль editor — редакторов несколько.
 * Совпадает с middleware canExportLalafo на сервере.
 */
export const canExportLalafo = user =>
  ['owner', 'designer'].includes(user?.role) || !!user?.canExportLalafo;
