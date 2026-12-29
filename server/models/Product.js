const mongoose = require('mongoose');

const productSchema = new mongoose.Schema({
  // Identity
  name:     { type: String, required: true },
  fullName: { type: String, required: true },
  sku:      { type: String, default: '' },
  // Короткий номер для кода источника в WhatsApp (#H-ST-152): у всех товаров, даже без артикула. Выдаётся при первой ссылке (lib/leadNo.js)
  leadNo:   { type: Number, default: undefined },
  // Кодовые слова для комментариев Instagram («Lion 4», «Тaza Kiyim»): по ним бот пишет клиенту в Direct (lib/commentLead.js)
  codeWords: [{ type: String, trim: true }],
  // Товар из 1С, которому ещё не хватает фото или характеристик: на сайте его нет (lib/drafts.js)
  isDraft:  { type: Boolean, default: false },
  // Вторая карточка того же товара: спрятана, а код 1С и остаток перешли к карточке с этим id (lib/stockLinks.js)
  mergedInto: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  mergedAt:   { type: Date, default: null },
  // Снята с сайта: в 1С такого товара нет. Не удалена, вернуть можно там же (lib/stockLinks.js)
  offSite:    { type: Date, default: null },
  // Развёрнутое название для номенклатуры 1С — описывает конструкцию товара,
  // а не серию: «Шкаф двухстворчатый с прозрачными стеклянными дверцами W052 H1850*W850*D400».
  // На сайте не показывается, нужно только для заведения позиции в 1С.
  nomenclature1C: { type: String, default: '' },

  // Brand & Set
  brand:    { type: String, required: true, default: 'matkasym-home' },
  set:      { type: String, default: '' },   // e.g. 'taza-kiym', 'kosh-kelniz'
  // Одна карточка в нескольких сетах. Товар живёт в своём set, а здесь перечислены
  // чужие сеты, где его тоже показывают: стеллажи ADIK HOME стоят и в Baary Oorunda
  // (Matkasym Home), и в Onoy Sakta (Matkasym Shaar). Копии карточки нет — фото,
  // характеристики и остатки общие, правится она в одном месте.
  alsoIn: [{
    brand: { type: String, default: '' },
    set:   { type: String, default: '' },
    // База 1С, чьи остаток и цены показывать в ЭТОМ сете (см. stockBase).
    base:  { type: String, default: '' },
  }],
  // База 1С, которая отвечает за товар в его собственном сете. Пусто — как раньше:
  // остаток суммой по Кыргызстану и общие цены. Заполнено — на витрине сета стоят
  // цифры этой базы: в Baary Oorunda стеллажами ADIK торгует Make-in, а тем же
  // товаром в Onoy Sakta — Matkasym, и остатки у них разные.
  stockBase: { type: String, default: '' },
  setLevel: { type: String, default: '' },   // 'standard' | 'vip' | 'premium'
  color:    { type: String, default: '' },   // 'white' | 'black' | 'grey'

  // Category (product type) — open string, managed from admin
  category: { type: String, required: true, default: 'other' },

  // Supplier — привозной товар от стороннего производителя
  isSupplied: { type: Boolean, default: false },
  supplier: {
    company:     { type: String, default: '' },  // название компании-поставщика
    contactName: { type: String, default: '' },  // кто делал поставку (контактное лицо)
    sku:         { type: String, default: '' },  // артикул у поставщика
  },

  // Pricing
  // Цены базы Make-in — их видят сотрудники, на них завязан остальной сайт.
  // Дублируются из pricesByBase.makein при загрузке прайса Make-in.
  priceCost:         { type: Number, default: 0 },   // Себестоимость
  priceWholesale:    { type: Number, default: 0 },   // Оптовая цена
  priceDealer:       { type: Number, default: 0 },   // Дилерская цена
  price:             { type: Number, required: true, min: 0 }, // Розничная цена (на сайте)
  priceUndefined:    { type: Boolean, default: false }, // Цена ещё не определена
  // Зачёркнутая цена «было» для акции (задача №43, 29.12.2026): в карточке и PDF над розничной мелко зачёркнутая,
  // а сама розничная — на красной плашке. Видна, только если больше розничной. Не путать с OldPrice
  // (lib/oldPrices.js — цена, снятая обменом с 1С, видна только владельцу). Обмен с 1С это поле не трогает.
  priceStrike:       { type: Number, default: 0 },

  // Валюта цен выше. Переключается в редакторе товара и определяет подпись
  // ВЕЗДЕ, где эти цены показываются: карточки, посты в Telegram, уведомления.
  // Товары Кыргызстана — сомы, товары казахстанского каталога — тенге.
  currency:          { type: String, enum: ['KGS', 'KZT'], default: 'KGS' },
  // Себестоимость живёт в своей валюте: у привозного товара это закупочная цена
  // поставщика (Оудэбао считает в юанях), у своего производства — сомы.
  costCurrency:      { type: String, enum: ['KGS', 'KZT', 'CNY', 'USD'], default: 'KGS' },

  // Прайс каждой базы 1С отдельно. Набор цен у баз разный (см. server/lib/stockBases.js):
  // у Matkasym есть экспортный прайс в USD — по нему у него закупается
  // Matkasym KZ. Валюта зависит от базы и типа цены (currencyOf).
  pricesByBase: {
    makein:   { retail: { type: Number, default: 0 }, wholesale: { type: Number, default: 0 }, dealer: { type: Number, default: 0 }, cost: { type: Number, default: 0 }, export: { type: Number, default: 0 } },
    matkasym: { retail: { type: Number, default: 0 }, wholesale: { type: Number, default: 0 }, dealer: { type: Number, default: 0 }, cost: { type: Number, default: 0 }, export: { type: Number, default: 0 } },
    tubes:    { retail: { type: Number, default: 0 }, wholesale: { type: Number, default: 0 }, dealer: { type: Number, default: 0 }, cost: { type: Number, default: 0 }, export: { type: Number, default: 0 } },
    qtop:     { retail: { type: Number, default: 0 }, wholesale: { type: Number, default: 0 }, dealer: { type: Number, default: 0 }, cost: { type: Number, default: 0 }, export: { type: Number, default: 0 } },
  },

  // Единица учёта. У большинства товаров штуки, но краску меряют килограммами,
  // растворитель литрами: «650 шт.» на карточке краски читается как ошибка.
  // Совпадает с единицей в номенклатуре 1С — там она стоит в конце названия
  // («Краска RAL3000 (красная), кг») и при загрузке остатков отрезается.
  unit: { type: String, enum: ['шт', 'кг', 'л', 'м', 'м²'], default: 'шт' },

  // Dimensions
  dimensions: { type: String, default: '' },  // e.g. "134x55x108 см"

  // Specs — dynamic key-value per category
  specs: [
    {
      key:     { type: String },          // e.g. "Макс. нагрузка"
      value:   { type: String },          // e.g. "10 кг"
      options: [{ type: String }],        // if set → renders as dropdown in admin
    }
  ],

  // Content
  description: { type: String, default: '' },
  tags:        [{ type: String }],

  // Название для постов на кыргызском и казахском. Пусто — генератор переводит
  // русское название словарём (lib/postNames.js); вписанное здесь всегда важнее.
  // Заполняется прямо в форме публикации: поправил один раз — осталось в карточке.
  nameKy: { type: String, default: '' },
  nameKk: { type: String, default: '' },

  // Media — Google Drive file IDs only (URLs built in frontend)
  driveImages: [{ type: String }],  // Google Drive file IDs
  images:      [{ type: String }],  // fallback static URLs

  // Status
  isNew:         { type: Boolean, default: false },
  inStock:       { type: Boolean, default: true },
  stock:         { type: Number, default: 50 },  // остаток в Кыргызстане: makein + matkasym (Казахстан сюда не входит)
  // Остатки по базам 1С. Один товар лежит сразу в нескольких базах, у каждой свой склад,
  // поэтому загрузка одной базы трогает только её ключ.
  stockByBase: {
    makein:   { type: Number, default: 0 },
    matkasym: { type: Number, default: 0 },
    tubes:    { type: Number, default: 0 },  // склад трубопроката, остаток в метрах
    qtop:     { type: Number, default: 0 },  // Казахстан — отдельный каталог, в stock не суммируется
  },
  // Артикул товара в каждой базе 1С. Названия в базах расходятся («Эко мангал R10»
  // против «Эко мангал R 10»), поэтому связь держим на артикуле: он не меняется,
  // когда номенклатуру переименовывают. Заполняется сам при загрузке остатков,
  // если в выгрузке есть колонка «Артикул».
  skuByBase: {
    makein:   { type: String, default: '' },
    matkasym: { type: String, default: '' },
    tubes:    { type: String, default: '' },
    qtop:     { type: String, default: '' },
  },
  // Код позиции в каждой базе 1С («000000408») — главная связь карточки со строкой
  // выгрузки (lib/stockMatch.js): при переименовании в 1С или на сайте он не меняется.
  // Строка, а не число: ведущие нули значимы. У каждой базы код свой, поэтому один и
  // тот же код в двух базах — разные товары. Заполняется сам при загрузке остатков,
  // если в выгрузке есть колонка «Код»; руками правит только владелец.
  codeByBase: {
    makein:   { type: String, default: '' },
    matkasym: { type: String, default: '' },
    tubes:    { type: String, default: '' },
    qtop:     { type: String, default: '' },
  },
  // Имя номенклатуры, каким оно пришло в последней выгрузке каждой базы.
  // Нужно для двух вещей. Первая: заметить, что в 1С позицию переименовали —
  // связь по артикулу такое переживает молча, и расхождение с карточкой копилось
  // незамеченным. Вторая: найти товар по прежнему имени, если карточку
  // переименовали у нас, а в 1С осталось старое название.
  nameByBase: {
    makein:   { type: String, default: '' },
    matkasym: { type: String, default: '' },
    tubes:    { type: String, default: '' },
    qtop:     { type: String, default: '' },
  },
  // Расхождение имени, которое человек посмотрел и принял: «в этой базе товар
  // так и называется». Хранится само имя базы, а не «да»: если номенклатуру
  // переименуют снова, отчёт обязан сказать об этом заново.
  nameAckByBase: {
    makein:   { type: String, default: '' },
    matkasym: { type: String, default: '' },
    tubes:    { type: String, default: '' },
    qtop:     { type: String, default: '' },
  },
  // Заведён ли товар в номенклатуре базы (был в последней выгрузке).
  // Нужно, чтобы отличить «есть в базе, но остаток 0» от «этой базе товар неизвестен».
  inBase: {
    makein:   { type: Boolean, default: false },
    matkasym: { type: Boolean, default: false },
    tubes:    { type: Boolean, default: false },
    qtop:     { type: Boolean, default: false },
  },
  bufferStock:   { type: Number, default: 0 },  // минимальный (буферный) запас — сумма по базам Кыргызстана
  // Буфер, как и остаток, ведётся по каждой базе 1С отдельно: у Make-in и Matkasym
  // свои минимальные остатки. bufferStock — их сумма; Q-top это Казахстан и в неё не входит.
  bufferByBase: {
    makein:   { type: Number, default: 0 },
    matkasym: { type: Number, default: 0 },
    tubes:    { type: Number, default: 0 },
    qtop:     { type: Number, default: 0 },
  },
  stockStatus:      { type: String, enum: ['in_stock', 'out_of_stock', 'expected'], default: 'in_stock' },
  inTransit:        { type: Boolean, default: false },  // товар в пути, ещё не на складе
  inTransitQty:     { type: Number, default: 0 },       // количество товара в пути
  pendingReceive:   { type: Boolean, default: false },  // товар на складе, ожидает приёмки (подсчёта)
  pendingReceiveQty:{ type: Number, default: 0 },       // ожидаемое количество для приёмки
  isOnOrder:        { type: Boolean, default: false },  // товар под заказ (производим/закупаем по запросу)

  // Кто сделал товар — значок на фото в каталоге сета. Ставят и видят только
  // владелец и дизайнеры (PATCH /admin/products/maker), остальным поле не отдаём.
  maker:            { type: String, enum: ['', 'ikea', 'matkasym', 'china'], default: '' },

  // Не печатать в PDF-каталоге (catalogPrint.js → fitsCatalog). В каталоге сета
  // товар виден как обычно — скрывается только из выгрузки.
  hideInPdf:        { type: Boolean, default: false },
  // Отдельная карточка в сете HOME: товар не склеивается с другими размерами
  // своей модели — в карточку попадают только товары с тем же name (цвета).
  // Так VESKEN 37x23x101 и 54x18x71 — разные карточки (AdminSets.jsx → cardKeyOf).
  separateCard:     { type: Boolean, default: false },
  // Одна карточка в PDF на несколько товаров: у кого значение совпадает, те
  // печатаются одной карточкой с этим названием, а их цвета (из скобок в
  // названии) — строкой «цвет». Например, баки Tazalyk разных цветов.
  pdfGroup:         { type: String, default: '' },
  // Подпись варианта внутри pdfGroup («MINI 7-9»): если задана, карточка
  // печатает варианты строками «подпись — цена» вместо общей цены.
  pdfVariant:       { type: String, default: '' },
  // Серия в PDF: товары с одинаковым pdfSeries печатаются одним блоком на всю
  // ширину полосы — большое фото серии и лента моделей (подпись — pdfVariant).
  pdfSeries:        { type: String, default: '' },
  // Подпись под моделью в ленте серии («2 секции»). Пусто — берётся из
  // характеристик: двери, ящики или отделка.
  pdfNote:          { type: String, default: '' },
  // Линейка размеров в PDF: товары с одинаковым pdfRange печатаются одной
  // полосой — рендер и общие характеристики сверху, снизу все размеры
  // схематичными коробами в одном масштабе с габаритами, весом и ценой.
  pdfRange:         { type: String, default: '' },
  // Свой порядок товара в PDF внутри сета (поверх категорий и «Порядка» на
  // экране). Если он задан хоть у одного товара сета, сет печатается по нему;
  // товары без номера — в конце, в прежнем порядке.
  pdfOrder:         { type: Number, default: null },
  // Один лист в PDF: товары с одинаковым pdfPage печатаются вместе на одной
  // полосе, по две в ряд; не влезают в два ряда — карточки мельче.
  pdfPage:          { type: String, default: '' },
  // Соседний товар на листе линейки (pdfRange): не короб среди размеров, а
  // карточка внизу листа — газовый щит под щитами IP31.
  pdfRangeExtra:    { type: Boolean, default: false },

  // Video
  hasVideo:         { type: Boolean, default: false },  // видео снято: ставит чеклист /admin/video (lib/videoChecklist.js)

  productStatus:    { type: String, enum: ['planned', 'improvement', 'discontinued', 'for_sale', 'in_development', 'liquidation', 'on_pause', 'test_sale', 'kit_part'], default: 'for_sale' },
  liquidatedAt:     { type: Date },  // дата когда товар был переведён в статус liquidation
  pauseNote:        { type: String, default: '' },
  developmentStage: { type: String, default: '' },  // e.g. 'производство', 'моделирование', 'чертеж'

  // TZ data for in_development
  developmentTZ: {
    description: { type: String, default: '' },
    files: [{ name: { type: String }, url: { type: String } }],
  },

  // TZ data for improvement
  improvementTZ: {
    problem:  { type: String, default: '' },
    solution: { type: String, default: '' },
    files: [{ name: { type: String }, url: { type: String } }],
  },

  // История улучшений продукта
  improvementHistory: [{
    feedbackId: { type: mongoose.Schema.Types.ObjectId, ref: 'Feedback' },
    date:       { type: Date, default: Date.now },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    resolvedByName: { type: String },
    problem:    { type: String },
    solution:   { type: String },
    beforeMedia: [{ type: String }],
    afterMedia:  [{ type: String }],
  }],

  // Tech sheets for SHAAR products
  techSheet: {
    files: [{ name: { type: String }, url: { type: String } }],
  },

  // Tender
  tenderCompleted:   { type: Boolean, default: false },
  tenderCompletedAt: { type: Date,    default: null  },
  tenderAssignee: {
    userId:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    userName:   { type: String, default: '' },
    userEmail:  { type: String, default: '' },
    assignedAt: { type: Date, default: null },
  },

  // Stats
  rating:      { type: Number, default: 0, min: 0, max: 5 },
  reviewCount: { type: Number, default: 0 },

  // Kit / Bundle — комплект из нескольких товаров
  isKit: { type: Boolean, default: false },
  kitType: { type: String, enum: ['dependent', 'independent'], default: 'dependent' },
  // dependent = зависимый (стол, стул) — считать по минимуму деталей
  // independent = независимый (SKÅDIS, BOAXEL) — детали самостоятельные, показывать "Комплект"
  kitParts: [{
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    qty:     { type: Number, default: 1 },
  }],
}, { timestamps: true });

productSchema.virtual('discount').get(function () {
  if (!this.oldPrice) return 0;
  return Math.round(((this.oldPrice - this.price) / this.oldPrice) * 100);
});

productSchema.set('toJSON', { virtuals: true });

// Черновики не видит никто, кто не попросил о них явно
require('../lib/drafts').hideDrafts(productSchema);

productSchema.index({ leadNo: 1 }, { unique: true, sparse: true });
productSchema.index({ codeWords: 1 }, { sparse: true });

module.exports = mongoose.model('Product', productSchema);
