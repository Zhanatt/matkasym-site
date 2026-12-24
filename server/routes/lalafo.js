// Выгрузка сета на Лалафо (xlsx для импорта площадки). Кнопка — на странице сетов.
// Остаток бывшего раздела «Автопубликация»: сам раздел удалён 24.12.2026.
const express = require('express');
const router  = express.Router();

const { protect, editor, canExportLalafo } = require('../middleware/auth');
const Product = require('../models/Product');

router.use(protect, editor);

const LALAFO_COLUMNS = ['Артикул', 'Название', 'Мүнөздөмөсү (характеристики)',
  'Сүрөттөмөсү (описание)', 'Баасы (цена)',
  'Фото 1', 'Фото 2', 'Фото 3', 'Фото 4', 'Фото 5', 'Фото 6', 'Фото 7', 'Фото 8'];

// GET /api/admin/lalafo/export-set?set=…&brand=… — выгрузить сет целиком, минуя очередь.
//
// Очередь наполняется публикацией по одному товару. Когда на площадку заводят
// целую категорию, это неудобно: проще выгрузить весь сет разом. Поэтому строки
// собираются прямо из товаров тем же кодом, что и объявление при публикации
// (buildItem) — формат обязан совпадать, файл читает импорт Лалафо.
//
// Статус очереди не трогаем: это разовая выгрузка, а не отправка накопленного.
router.get('/export-set', canExportLalafo, async (req, res) => {
  try {
    const xlsx = require('xlsx');
    const { buildItem } = require('../lib/publishers/lalafo');
    const { set, brand } = req.query;
    if (!set) return res.status(400).json({ message: 'Не указан сет' });

    const filter = { set };
    if (brand) filter.brand = brand;
    const products = await Product.find(filter).sort({ category: 1, name: 1 }).lean();
    if (!products.length) return res.status(404).json({ message: 'В сете нет товаров' });

    // Детали комплектов на площадке не продаются — они часть другого товара.
    // Объявление на товар, которого нет, — это звонок клиента и отказ.
    // Правило доступности то же, что у каталога в PDF: остаток, «есть» или
    // «под заказ» (его как раз и возят под клиента). «В пути» не считается —
    // товара на складе ещё нет.
    const available = p =>
      p.inStock || p.stock > 0 || p.isOnOrder || p.productStatus === 'test_sale';

    const items = products
      .filter(p => p.productStatus !== 'kit_part' && p.category !== 'kit-part')
      .map(p => ({ ...buildItem(p), available: available(p) }));

    // Не выгружаем, но и не прячем: список уходит в заголовке ответа, кнопка
    // показывает его после скачивания. Причин две:
    // · нет фото — Лалафо требует минимум одно и без него роняет весь импорт;
    // · нет в наличии — по просьбе владельца такие объявления не размещаем.
    const skipped = items
      .filter(i => !i.photos.length || !i.available)
      .map(i => `${i.title} — ${!i.available ? 'нет в наличии' : 'нет фото'}`);

    const rows = items
      .filter(i => i.photos.length && i.available)
      .map(i => {
        const row = {
          'Артикул': i.sku,
          'Название': i.title,
          'Мүнөздөмөсү (характеристики)': i.specs,
          'Сүрөттөмөсү (описание)': i.description,
          'Баасы (цена)': i.price,
        };
        LALAFO_COLUMNS.slice(5).forEach((col, idx) => { row[col] = i.photos[idx] || ''; });
        return row;
      });

    if (!rows.length) {
      return res.status(404).json({ message: 'Выгружать нечего: у товаров сета либо нет фото, либо нет наличия' });
    }

    const ws = xlsx.utils.json_to_sheet(rows, { header: LALAFO_COLUMNS });
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, 'Лалафо');
    // bookSST — таблица общих строк. Без неё SheetJS пишет текст прямо в ячейки
    // (inline strings): формально это валидный xlsx, но чужие импортёры такой
    // файл сплошь и рядом читают как пустой — «найдено 0 объявлений, ошибок 0».
    const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx', bookSST: true });

    // Имя латиницей: кириллическое уезжает на площадку процентной кодировкой
    // («%D0%9B%D0%B0%D0%BB...»), и в списке загрузок его не узнать.
    const name = `Lalafo_${set}.xlsx`;
    // Заголовок читает кнопка: имена в нём кириллические, поэтому кодируем.
    res.setHeader('X-Lalafo-Skipped', encodeURIComponent(JSON.stringify(skipped)));
    res.setHeader('Access-Control-Expose-Headers', 'X-Lalafo-Skipped');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(buf);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
});

module.exports = router;
