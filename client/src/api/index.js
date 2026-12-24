import axios from 'axios';

const api = axios.create({ baseURL: '/api', withCredentials: true });

// Attach token
api.interceptors.request.use(cfg => {
  const token = localStorage.getItem('token');
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
});

// Загрузка фото/файлов в R2 (замена виджета Cloudinary). files — FileList или массив File.
// Возвращает [{ url, kind: 'image'|'file', name }] в порядке выбора.
export const uploadMedia = async (files, folder = 'products', onProgress) => {
  const list = [...(files || [])];
  const out = [];
  // По 4 файла за запрос: фото с телефона по 5 МБ, сервер на Render — 512 МБ памяти
  for (let i = 0; i < list.length; i += 4) {
    const fd = new FormData();
    list.slice(i, i + 4).forEach(f => fd.append('files', f));
    fd.append('folder', folder);
    const { data } = await api.post('/admin/media', fd, { timeout: 180000 });
    out.push(...data.files);
    onProgress?.(out.length, list.length);
  }
  return out;
};

// Auth
export const register       = (data) => api.post('/auth/register', data);
export const login          = (data) => api.post('/auth/login', data);
export const forgotPassword = (data) => api.post('/auth/forgot-password', data);
export const resetPassword  = (token, data) => api.post(`/auth/reset-password/${token}`, data);
export const getMe        = ()     => api.get('/auth/me');
export const heartbeat    = ()     => api.post('/auth/heartbeat');
export const logoutApi    = ()     => api.post('/auth/logout');
export const updateMe = (data) => api.patch('/auth/me', data);
export const toggleFavorite = (id) => api.post(`/auth/favorites/${id}`);

// Brands
export const getBrands = ()      => api.get('/brands');
export const getBrand  = (key)   => api.get(`/brands/${key}`);

// Orders
export const createOrder = (data) => api.post('/orders', data);
export const getMyOrders = ()     => api.get('/orders/my');
export const getOrder    = (id)   => api.get(`/orders/${id}`);

// Admin
export const adminStats      = ()       => api.get('/admin/stats');
export const adminGetProducts= (params) => api.get('/admin/products', { params });
export const adminGetProduct = (id)     => api.get(`/admin/products/${id}`);
export const adminCreateProduct = (data)=> api.post('/admin/products', data);
export const adminUpdateProduct = (id, data) => api.patch(`/admin/products/${id}`, data);
// Техлист приходит файлом: забираем байтами, чтобы вписать подписантов на клиенте
export const adminGetTechSheetFile = (id, idx) => api.get(`/admin/products/${id}/techsheet/${idx}`, { responseType: 'arraybuffer' });
export const adminDeleteProduct = (id)  => api.delete(`/admin/products/${id}`);
export const adminGetBrands   = ()          => api.get('/admin/brands');
export const adminGetFacets   = (params)    => api.get('/admin/products/facets', { params });
export const adminUpdateBrand    = (key, data)        => api.patch(`/admin/brands/${key}`, data);
export const adminAddBrandSet    = (key, slug, label)  => api.post(`/admin/brands/${key}/sets`, { slug, label });
export const adminUpdateBrandSet = (key, slug, data)   => api.put(`/admin/brands/${key}/sets/${slug}`, data);
export const adminDeleteBrandSet = (key, slug)         => api.delete(`/admin/brands/${key}/sets/${slug}`);
export const adminReorderBrandSets = (key, orderedKeys) => api.put(`/admin/brands/${key}/sets-reorder`, { orderedKeys });
export const adminGetUsers    = ()       => api.get('/admin/users');
export const adminUpdateUser  = (id, data) => api.patch(`/admin/users/${id}`, data);
export const adminSetUserPassword = (id, password) => api.patch(`/admin/users/${id}/password`, { password });
export const adminDeleteUser  = (id)    => api.delete(`/admin/users/${id}`);
export const adminGetUserActivity = (id) => api.get(`/admin/users/${id}/activity`);
export const adminSetBufferStock = (id, bufferStock, base) => api.patch(`/admin/products/${id}/buffer-stock`, { bufferStock, base });
export const adminGetBufferStock = (zone) => api.get('/admin/buffer-stock', { params: zone ? { zone } : {} });
export const adminGetNomenclature = (set) => api.get('/admin/nomenclature', { params: set ? { set } : {} });
export const adminDeleteImage = (url)       => api.delete('/admin/images', { data: { url } });
export const adminGetCustomCategories  = ()          => api.get('/admin/custom-categories');
export const adminGetPdfDetails = (ids) => api.post('/admin/products/pdf-details', { ids });
export const adminCatalogFile = (key) => api.post('/admin/catalog-file', { key });
export const adminCreateCustomCategory = (data)      => api.post('/admin/custom-categories', data);
export const adminGetCategorySpecs    = (cat)       => api.get(`/admin/category-specs/${cat}`);
export const adminSaveCategorySpec    = (cat, data) => api.post(`/admin/category-specs/${cat}`, data);
export const adminDeleteCategorySpec  = (cat, key)  => api.delete(`/admin/category-specs/${cat}/${encodeURIComponent(key)}`);
export const adminGetChangelog  = (params) => api.get('/admin/changelog',  { params });
export const adminGetStockLog   = (params) => api.get('/admin/stock-log',  { params });
export const adminGetPriceLog   = (params) => api.get('/admin/price-log',  { params });
export const adminGetPhotoLog   = (params) => api.get('/admin/photo-log',  { params });
export const adminGetSalesChart      = (params) => api.get('/admin/sales-chart', { params });
export const adminGetSalesChartSet   = (set, params) => api.get('/admin/sales-chart', { params: { ...params, set, groupBy: 'product' } });
export const adminGetAgentSales      = (params) => api.get('/admin/agent-sales', { params });
export const adminGetAgentSalesDocs  = (params) => api.get('/admin/agent-sales/docs', { params });
export const adminGetAgentSalesTimeseries = (params) => api.get('/admin/agent-sales/timeseries', { params });
// Курс НБКР: сколько сомов в одном тенге (для показа отчёта Q-top в сомах)
export const adminGetFxRate          = () => api.get('/admin/fx-rate');
export const adminUploadSales        = (file, dateFrom, dateTo, timesFile, country = 'KG') => {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('dateFrom', dateFrom);
  fd.append('dateTo', dateTo);
  fd.append('country', country);
  if (timesFile) fd.append('timesFile', timesFile);
  return api.post('/admin/upload-sales', fd);
};
export const adminGetFrontmen    = (brand)      => api.get('/admin/frontmen', { params: brand ? { brand } : {} });
export const adminCreateFrontman = (data)       => api.post('/admin/frontmen', data);
export const adminUpdateFrontman = (id, data)   => api.patch(`/admin/frontmen/${id}`, data);
export const adminDeleteFrontman = (id)         => api.delete(`/admin/frontmen/${id}`);
export const adminGetTenders      = (params)     => api.get('/admin/tenders', { params });
export const adminAssignTender    = (id, userId) => api.patch(`/admin/tenders/${id}/assign`, { userId });
export const adminCompleteTender  = (id)         => api.patch(`/admin/tenders/${id}/complete`);
export const adminCatalogPdf    = (data)        => api.post('/admin/pdf/catalog', data, { responseType: 'blob' });
export const adminTZPdf         = (id, type)    => api.get(`/admin/pdf/tz/${id}/${type}`, { responseType: 'blob' });

// Tech Requests — заявки на техлист от навигаторов
export const adminGetTechRequests     = (params)   => api.get('/admin/tech-requests', { params });
export const adminGetTechRequestCount = ()         => api.get('/admin/tech-requests/count');
export const adminGetTechRequest      = (id)       => api.get(`/admin/tech-requests/${id}`);
export const adminCreateTechRequest   = (data)     => api.post('/admin/tech-requests', data);
export const adminUpdateTechRequest   = (id, data) => api.patch(`/admin/tech-requests/${id}`, data);
export const adminDeleteTechRequest   = (id)       => api.delete(`/admin/tech-requests/${id}`);

// Тестовая продажа нового товара: контент → дизайн → пост → заявки клиентов → заказ партии
export const adminGetProductLaunches    = (params)   => api.get('/admin/product-launches', { params });
export const adminGetProductLaunchCount = ()         => api.get('/admin/product-launches/count');
// Дешёвый «отпечаток» доски — по нему видно, что кто-то её изменил (см. ProductLaunchBoard)
export const adminGetProductLaunchRev   = ()         => api.get('/admin/product-launches/rev');
export const adminCreateProductLaunch   = (data)     => api.post('/admin/product-launches', data);
export const adminUpdateProductLaunch   = (id, data) => api.patch(`/admin/product-launches/${id}`, data);
export const adminDeleteProductLaunch   = (id)       => api.delete(`/admin/product-launches/${id}`);
export const adminCreateLaunchOrderRequest = (id, data) => api.post(`/admin/product-launches/${id}/order-request`, data);
export const adminCreateLaunchProduct      = (id)       => api.post(`/admin/product-launches/${id}/product`);
export const adminGetLaunchDesigners       = ()         => api.get('/admin/product-launches/designers');

// Product requests (фронтмен → заказ товара, инбокс закупщика)
export const adminCreateProductRequest = (data)     => api.post('/admin/product-requests', data);
export const adminGetMyProductRequests = ()         => api.get('/admin/product-requests/mine');
export const adminGetProductRequests   = (params)   => api.get('/admin/product-requests', { params });
export const adminGetProductRequestCount= ()        => api.get('/admin/product-requests/count');
export const adminUpdateProductRequest = (id, data) => api.patch(`/admin/product-requests/${id}`, data);
export const adminDeleteProductRequest = (id)       => api.delete(`/admin/product-requests/${id}`);
export const adminGetProductImprovements = (id)     => api.get(`/admin/products/${id}/improvements`);
export const adminUploadPrices  = (file, type, base, onProgress)  => {
  const fd = new FormData();
  fd.append('file', file);
  return api.post(`/admin/upload-prices?type=${type}&base=${base || 'makein'}`, fd, {
    onUploadProgress: e => onProgress && onProgress(Math.round((e.loaded * 100) / e.total)),
  });
};
export const adminConfirmStockItems = (base, items, backupId) => api.post('/admin/confirm-stock-items', { base, items, backupId });
// mode: 'preview' — только посчитать, 'confirm' — записать (после предпросмотра)
// decisions — решения из предпросмотра: { links: [{ id, line, name }], keepIds: [id] },
// feedRun — лист прислала сама 1С, это id её посылки
export const adminUploadStock   = (file, base, onProgress, mode = 'preview', decisions = null)  => {
  const fd = new FormData();
  fd.append('file', file);
  if (decisions) fd.append('decisions', JSON.stringify(decisions));
  const q = mode === 'confirm' ? 'confirm=1' : 'dryRun=1';
  return api.post(`/admin/upload-stock?base=${base || 'makein'}&${q}`, fd, {
    onUploadProgress: e => onProgress && onProgress(Math.round((e.loaded * 100) / e.total)),
  });
};
// Автообмен с 1С: посылки, которые сервер 1С шлёт сам
export const adminStockFeed     = () => api.get('/admin/stock-feed');
export const adminStockFeedMode = (base, mode) => api.post(`/admin/stock-feed/${base}/mode`, { mode });
export const adminStockFeedKey  = (base) => api.post(`/admin/stock-feed/${base}/key`);
export const adminStockFeedFile = (id) => api.get(`/admin/stock-feed/runs/${id}/file`, { responseType: 'blob' });
// Цены из той же посылки: список «было → стало», запись отмеченных, откат
export const adminFeedPriceMode   = (base, mode) => api.post(`/admin/stock-feed/${base}/price-mode`, { mode });
export const adminFeedPrices      = (id) => api.get(`/admin/stock-feed/runs/${id}/prices`);
export const adminApplyFeedPrices = (id, accept) => api.post(`/admin/stock-feed/runs/${id}/prices`, { accept });
export const adminUndoFeedPrices  = (id) => api.post(`/admin/stock-feed/runs/${id}/prices/undo`);
export const adminUndoStockUpload = (base) => api.post('/admin/undo-stock-upload', { base });
export const adminStockBackups    = (limit = 10) => api.get(`/admin/stock-backups?limit=${limit}`);
export const adminRestoreStockBackup = (id) => api.post(`/admin/stock-backups/${id}/restore`);
// Строка выгрузки = старая карточка под другим именем: имя 1С и остаток — на неё
export const adminLinkStockItem   = (payload) => api.post('/admin/link-stock-item', payload);
// Решение по расхождению имени номенклатуры из отчёта загрузки остатков:
// rename — взять имя из 1С на карточку (со stock — заодно вернуть обнулённый остаток),
// keep — «в этой базе товар так и называется», больше не показывать.
export const adminNomenclatureName = (payload) => api.post('/admin/nomenclature-name', payload);
// Код 1С карточки руками (только владелец): { id, base, code }, пустой code убирает связь
export const adminSetStockCode = (payload) => api.post('/admin/stock-code', payload);
export const adminUploadPhotos  = (files, onProgress, sourceFile = '')       => {
  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  if (sourceFile) fd.append('sourceFile', sourceFile);
  return api.post('/admin/upload-photos', fd, {
    onUploadProgress: e => onProgress && onProgress(Math.round((e.loaded * 100) / e.total)),
  });
};

export const adminPreviewNomenclature = (file, onProgress) => {
  const fd = new FormData();
  fd.append('file', file);
  return api.post('/admin/preview-nomenclature', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: e => onProgress && onProgress(Math.round((e.loaded * 100) / e.total)),
  });
};

export const adminConfirmNomenclature = (items) =>
  api.post('/admin/confirm-nomenclature', { items });

export const adminGetProductLog = (params) => api.get('/admin/product-log', { params });

// Upload single image (for news etc.)
export const adminUploadImage = (formData) =>
  api.post('/admin/upload-image', formData, { headers: { 'Content-Type': 'multipart/form-data' } });

// News feed
export const adminGetNews          = (params)     => api.get('/admin/news', { params });
export const adminGetNewsUnread    = ()            => api.get('/admin/news/unread-count');
export const adminCreateNews       = (data)        => api.post('/admin/news', data);
export const adminMarkNewsRead     = (id)          => api.patch(`/admin/news/${id}/read`);
export const adminMarkAllNewsRead  = ()            => api.post('/admin/news/read-all');
export const adminDeleteNews       = (id)          => api.delete(`/admin/news/${id}`);
export const adminSyncNewsProduct  = (id)          => api.post(`/admin/news/${id}/sync`);

// Telegram
export const adminGetTelegramLink  = ()            => api.get('/admin/telegram-link');
export const adminUnlinkTelegram   = ()            => api.delete('/admin/telegram-unlink');

// Suppliers
export const adminGetSuppliers     = ()            => api.get('/admin/suppliers');
export const adminCreateSupplier   = (data)        => api.post('/admin/suppliers', data);
export const adminUpdateSupplier   = (id, data)    => api.patch(`/admin/suppliers/${id}`, data);
export const adminDeleteSupplier   = (id)          => api.delete(`/admin/suppliers/${id}`);

// Warehouse (склад) — приём товара
export const adminGetInTransit     = ()            => api.get('/admin/products/in-transit');
export const adminReceiveProduct   = (id, data)    => api.post(`/admin/products/${id}/receive`, data);
export const adminAddStock         = (id, data)    => api.post(`/admin/products/${id}/add-stock`, data);
export const adminGetPendingReceiveCount = ()      => api.get('/admin/products/pending-receive-count');

// Receive Alerts (уведомления о приёме)
export const adminGetReceiveAlerts      = (status) => api.get('/admin/receive-alerts', { params: { status } });
export const adminGetReceiveAlertsCount = ()       => api.get('/admin/receive-alerts/count');
export const adminUpdateReceiveAlert    = (id, data) => api.put(`/admin/receive-alerts/${id}`, data);

// Audits Management
export const adminGetAudits           = ()               => api.get('/admin/audits');
export const adminGetActiveAudit      = ()               => api.get('/admin/audits/active');
export const adminGetAudit            = (id)             => api.get(`/admin/audits/${id}`);
export const adminCreateAudit         = (data)           => api.post('/admin/audits', data);
export const adminCompleteAudit       = (id)             => api.post(`/admin/audits/${id}/complete`);
export const adminDeleteAudit         = (id)             => api.delete(`/admin/audits/${id}`);

// Product Review (Аудит ассортимента)
export const adminGetMySets           = ()               => api.get('/admin/review/my-sets');
export const adminGetAllSetProducts   = (setSlug, auditId) => api.get(`/admin/review/set/${setSlug}/all`, { params: { auditId } });
export const adminSubmitReview        = (data)           => api.post('/admin/review', data);
export const adminGetReviewResults    = (params)         => api.get('/admin/review/results', { params });
export const adminGetReviewStats      = (auditId)        => api.get('/admin/review/stats', { params: { auditId } });
export const adminGetReviewGrouped    = (params)         => api.get('/admin/review/grouped', { params });
export const adminGetFrontmenProgress = (auditId)        => api.get('/admin/review/frontmen-progress', { params: { auditId } });
export const adminDeleteReview        = (id)             => api.delete(`/admin/review/${id}`);

// Video Schedule (планирование съёмок)
export const adminGetVideoScheduleMy     = ()             => api.get('/admin/video-schedule/my');
export const adminCreateVideoSchedule    = (data)         => api.post('/admin/video-schedule', data);
export const adminCompleteVideoSchedule  = (id, data)     => api.patch(`/admin/video-schedule/${id}/complete`, data);
export const adminUncompleteVideoSchedule= (id)           => api.patch(`/admin/video-schedule/${id}/uncomplete`);
export const adminDeleteVideoSchedule    = (id)           => api.delete(`/admin/video-schedule/${id}`);
export const adminGetVideoScheduleReport = ()             => api.get('/admin/video-schedule/report');
export const adminGetVideoScheduleFrontmanReport = (id)   => api.get(`/admin/video-schedule/report/${id}`);

// Автопубликации (Telegram-группы, Instagram, лента Битрикс24)
export const socialGetAccounts     = ()          => api.get('/admin/social/accounts');
export const socialCreateAccount   = (data)      => api.post('/admin/social/accounts', data);
export const socialUpdateAccount   = (id, data)  => api.patch(`/admin/social/accounts/${id}`, data);
export const socialDeleteAccount   = (id)        => api.delete(`/admin/social/accounts/${id}`);
export const socialCheckAccount    = (id)        => api.post(`/admin/social/accounts/${id}/check`);
export const socialGetTelegramChats= ()          => api.get('/admin/social/telegram/chats');

export const socialGetFlows        = ()          => api.get('/admin/social/flows');
export const socialCreateFlow      = (data)      => api.post('/admin/social/flows', data);
export const socialUpdateFlow      = (id, data)  => api.patch(`/admin/social/flows/${id}`, data);
export const socialDeleteFlow      = (id)        => api.delete(`/admin/social/flows/${id}`);
export const socialGetFlowTargets  = (id)        => api.get(`/admin/social/flows/${id}/targets`);

// lang: 'ky' (по умолчанию) | 'kk' — язык черновика поста
export const socialGetDraft        = (productId, priceMode, lang) => api.get(`/admin/social/draft/${productId}`, {
  params: { ...(priceMode ? { price: priceMode } : {}), ...(lang ? { lang } : {}) },
});
// Сколько раз и куда товар уже публиковали — показывается в поиске товара
// Порядок категорий в сете — настройка витрины, правится из панели сета
// Выгрузка сета на Лалафо — xlsx приходит файлом, поэтому responseType blob
export const socialExportLalafoSet = (brand, set) =>
  api.get('/admin/social/lalafo/export-set', { params: { brand, set }, responseType: 'blob' });

export const adminGetSetLayout  = (brand, set) => api.get('/admin/set-layout', { params: { brand, set } });
export const adminSaveSetLayout = (brand, set, categories, products) => api.put('/admin/set-layout', { brand, set, categories, products });
// Расстановка по всем сетам бренда сразу — для PDF «весь каталог».
export const adminGetSetLayouts = (brand) => api.get('/admin/set-layouts', { params: { brand } });
export const adminGetSetCategories = (brand) => api.get('/admin/set-categories', { params: { brand } });

// Переименование категории: сначала смотрим, где она используется, потом меняем
// её во всех товарах разом — категория живёт строкой в каждой карточке.
export const adminCategoryUsage  = (name)      => api.get('/admin/categories/usage', { params: { name } });
export const adminRenameCategory = (from, to)  => api.post('/admin/categories/rename', { from, to });

export const socialGetPublishStats = ()          => api.get('/admin/social/publish-stats');
export const socialGetLalafo       = ()          => api.get('/admin/social/lalafo');
export const socialGetLeads        = (days)      => api.get('/admin/social/leads', { params: { days } });
export const socialGetReport       = (days)      => api.get('/admin/social/report', { params: { days } });
export const socialGetPersonPosts  = (userId, days) => api.get(`/admin/social/report/person/${userId}`, { params: { days } });
// Название товара на кыргызском/казахском — сохраняется в карточку товара
export const socialSaveProductName = (productId, lang, value) => api.put(`/admin/social/product-name/${productId}`, { lang, value });
export const socialCustomDraft     = (productIds, priceMode, lang, set) =>
  api.post('/admin/social/custom-draft', { productIds, price: priceMode, lang, set });
export const socialPreview         = (data)      => api.post('/admin/social/preview', data);
export const socialPublish         = (data)      => api.post('/admin/social/publications', data);
export const socialGetPublications = (limit)     => api.get('/admin/social/publications', { params: { limit } });
export const socialRetryPublication= (id)        => api.post(`/admin/social/publications/${id}/retry`);
export const socialUnpublish       = (id)        => api.post(`/admin/social/publications/${id}/unpublish`);
export const socialDeletePublication=(id)        => api.delete(`/admin/social/publications/${id}`);
export const socialRefreshStats    = (id)        => api.post(`/admin/social/publications/${id}/stats`);
export const socialRefreshAllStats = (limit)     => api.post('/admin/social/publications/stats', { limit });

// Заявки «Уточнить наличие» из Telegram-магазина. Ведёт их менеджер в Битриксе,
// здесь — контроль: дошла ли заявка и создалась ли сделка.
export const adminGetShopRequests   = (params)     => api.get('/admin/shop-requests', { params });
export const adminUpdateShopRequest = (id, data)   => api.patch(`/admin/shop-requests/${id}`, data);

export default api;
export const adminSetProductMaker = (ids, maker) => api.patch('/admin/products/maker', { ids, maker });
export const adminSetBrandSetFrozen = (key, slug, frozen) => api.patch(`/admin/brands/${key}/sets/${slug}/frozen`, { frozen });
export const adminSetBrandSetMaker  = (key, slug, maker)  => api.patch(`/admin/brands/${key}/sets/${slug}/maker`, { maker });

// Чертежи PDF (вкладка «Чертежи»; те же записи, что загружает бот)
export const getDrawings       = (params)    => api.get('/admin/drawings', { params });
export const getDrawingAuthors = ()          => api.get('/admin/drawings/authors');
export const uploadDrawing     = (form, onUploadProgress) => api.post('/admin/drawings', form, { onUploadProgress });
export const updateDrawing     = (id, data)  => api.patch(`/admin/drawings/${id}`, data);
export const replaceDrawing    = (id, form, onUploadProgress) => api.post(`/admin/drawings/${id}/replace`, form, { onUploadProgress });
export const deleteDrawingApi  = (id)        => api.delete(`/admin/drawings/${id}`);

// «Правки сайта» — дизайнеры просят правку, Claude делает, владелец принимает
export const getSiteChanges     = ()           => api.get('/admin/site-changes');
export const getSiteChange      = (id)         => api.get(`/admin/site-changes/${id}`);
export const createSiteChange   = (form)       => api.post('/admin/site-changes', form);
export const commentSiteChange  = (id, form)   => api.post(`/admin/site-changes/${id}/messages`, form);
// Большие вложения: подписанная ссылка → PUT прямо в R2 (сервер файл не трогает)
export const siteChangeUploadUrl = (f)          => api.post('/admin/site-changes/upload-url', { name: f.name, type: f.type, size: f.size });
export const putToStorage = (uploadUrl, file, type, onProgress) =>
  axios.put(uploadUrl, file, { headers: { 'Content-Type': type }, onUploadProgress: e => onProgress?.(e.loaded) });
export const retrySiteChange    = (id)         => api.post(`/admin/site-changes/${id}/retry`);
export const approveSiteChange  = (id)         => api.post(`/admin/site-changes/${id}/approve`);
export const rejectSiteChange   = (id, reason) => api.post(`/admin/site-changes/${id}/reject`, { reason });
export const getMyClaude        = ()           => api.get('/admin/site-changes/me/claude');
export const saveMyClaude       = (token, account) => api.put('/admin/site-changes/me/claude', { token, account });
export const removeMyClaude     = ()           => api.delete('/admin/site-changes/me/claude');
export const getSiteChangeHistory = ()           => api.get('/admin/site-changes/history');
