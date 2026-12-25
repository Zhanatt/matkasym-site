/**
 * Черновики: товар из 1С, которому ещё не хватает фото, характеристик, сета или категории.
 *
 * Прячем их от всех запросов к товарам разом, а не фильтром в каждом маршруте: каталог,
 * магазин в Telegram, PDF, выгрузки и поиск читают товары в десятках мест, и забытое
 * одно показало бы пустую карточку покупателю. Кому черновики нужны (загрузка остатков
 * и цен, страница «Сортировка»), просит об этом явно — withDrafts.
 */
const { AsyncLocalStorage } = require('node:async_hooks');
const scope = new AsyncLocalStorage();

/** Внутри fn запросы к товарам видят и черновики */
const withDrafts = fn => scope.run(true, fn);
/** То же для маршрута. Ставить после разбора файла: multer теряет контекст */
const openDrafts = (req, res, next) => withDrafts(next);

function hideDrafts(schema) {
  schema.pre(['find', 'findOne', 'countDocuments', 'distinct'], function () {
    if (scope.getStore() || 'isDraft' in this.getFilter()) return;
    this.where({ isDraft: { $ne: true } });
  });
  schema.pre('aggregate', function () {
    if (!scope.getStore()) this.pipeline().unshift({ $match: { isDraft: { $ne: true } } });
  });
}

module.exports = { withDrafts, openDrafts, hideDrafts };
