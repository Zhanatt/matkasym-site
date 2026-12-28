/**
 * Черновики: товар из 1С, которому ещё не хватает фото, характеристик, сета или категории.
 *
 * Прячем их от всех запросов к товарам разом, а не фильтром в каждом маршруте: каталог,
 * магазин в Telegram, PDF, выгрузки и поиск читают товары в десятках мест, и забытое
 * одно показало бы пустую карточку покупателю. Кому черновики нужны (загрузка остатков
 * и цен, страница «Сортировка»), просит об этом явно — withDrafts.
 *
 * Так же спрятаны вторые карточки одного товара (mergedInto — id той, что осталась, lib/stockLinks.js).
 * Их не видит и загрузка остатков: код и остаток уже у оставшейся карточки, второй хозяин задвоил бы
 * остаток. Нужны они только самому разделу и уборке фото — withHidden.
 *
 * И карточки, снятые с сайта: в 1С такого товара нет (offSite, решает человек в «Связях с 1С»).
 * Загрузка остатков их видит, как черновики: появится товар в 1С — остаток ляжет на эту же карточку.
 */
const { AsyncLocalStorage } = require('node:async_hooks');
const scope = new AsyncLocalStorage();

/** Внутри fn запросы к товарам видят и черновики, и снятые с сайта */
const withDrafts = fn => scope.run('drafts', fn);
/** Внутри fn видно всё: черновики, снятые с сайта и вторые карточки */
const withHidden = fn => scope.run('all', fn);
/** То же для маршрута. Ставить после разбора файла: multer теряет контекст */
const openDrafts = (req, res, next) => withDrafts(next);

function hideDrafts(schema) {
  const extra = asked => ({
    ...(scope.getStore() || 'isDraft' in asked ? {} : { isDraft: { $ne: true } }),
    ...(scope.getStore() || 'offSite' in asked ? {} : { offSite: null }),
    ...(scope.getStore() === 'all' || 'mergedInto' in asked ? {} : { mergedInto: null }),
  });
  schema.pre(['find', 'findOne', 'countDocuments', 'distinct'], function () { this.where(extra(this.getFilter())); });
  schema.pre('aggregate', function () {
    const match = extra({});
    if (Object.keys(match).length) this.pipeline().unshift({ $match: match });
  });
}

module.exports = { withDrafts, withHidden, openDrafts, hideDrafts };
