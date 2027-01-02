// Что попадает в PDF-каталог (catalogPrint.js → fitsCatalog). Один фильтр на все
// выгрузки: кнопка «📄 PDF» в админке и сборка на сервере
// (server/scripts/build-generated-catalog.js) берут его отсюда.
// Проверка: node --test server/tests/catalogFit.test.js (пакеты не нужны).

// ВРЕМЕННО: тестовые товары HOME в PDF-каталог не идут. Попросили 18.09.2026
// «пока не разрешу снова» — значит запрет снимается руками, поставьте false.
// Остальных брендов это не касается: у SHAAR своих тестовых семнадцать, и их
// просили не трогать.
//
// Держим отдельным флагом, а не правкой условия ниже: у тестовой продажи бывает
// остаток, и «убрать test_sale из перечисления» её бы не отсекло — она прошла
// бы по stock, как обычный товар.
const HIDE_TEST_SALE = { 'matkasym-home': true };

// Каталог без оглядки на склад (решение Жаната 02.01.2027). Сайт и менеджеры
// показывают только то, что есть в наличии, а каталог должен привлекать
// клиентов всем ассортиментом: товар без остатка продают под заказ. Поэтому у
// этих брендов в каталог идёт всё с фото, кроме отмеченного «Не в PDF»
// (hideInPdf) — так убирают неликвид и хлам. Подписи «под заказ» нет: остатки
// меняются быстрее, чем каталог. У остальных брендов каталог по-прежнему
// собирается по остатку и галочке «Под заказ».
export const CATALOG_IGNORES_STOCK = { 'matkasym-home': true };

export const isTestSale = p => p.productStatus === 'test_sale';

export const hasPhoto = p => Boolean(p.images?.[0]) || /^#[0-9a-f]{6}$/i.test(String(p.color || '').trim());

export const fitsCatalog = p =>
  Boolean(p)
  && p.productStatus !== 'kit_part'
  // Цвет из pdfGroup печатается кружком на карточке группы — своё фото ему не нужно
  && (hasPhoto(p) || Boolean(p.pdfGroup))
  && !p.hideInPdf
  && !(isTestSale(p) && HIDE_TEST_SALE[p.brand])
  && (Boolean(CATALOG_IGNORES_STOCK[p.brand]) || p.inStock || p.stock > 0 || p.isOnOrder || isTestSale(p));
