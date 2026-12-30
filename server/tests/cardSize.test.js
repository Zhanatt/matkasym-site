// Плашка размера (у урн — объёма) на фото карточки: client/src/utils/cardSize.mjs.
// Ловит случай «размер в данных есть, а плашки нет», который возвращался много раз
// (вешалка ARCHA, 30.12.2026): размер в восьмой характеристике, которую краткий
// список не отдавал, и вариант без размера, который прятал плашку у всей карточки.
// Запуск: node --test server/tests/cardSize.test.js (пакеты не нужны)
const test   = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const load = () => import('../../client/src/utils/cardSize.mjs');

// Краткий товар, как его отдаёт список сета: две первые характеристики + sizeSpecs
function brief(p) {
  const specs = p.specs || [];
  const out = { ...p, specs: specs.slice(0, 2) };
  const extra = specs.slice(2).filter(s => SIZE_KEY.test(s.key));
  if (extra.length) out.sizeSpecs = extra;
  return out;
}
let SIZE_KEY;

const ARCHA_BLACK = {
  _id: 'a1', name: 'Вешалка напольная ARCHA', fullName: 'Вешалка напольная ARCHA (Черная)', brand: 'matkasym-home',
  category: 'Напольные вешалки', color: 'black', dimensions: '52x52x175',
  specs: [{ key: 'Кол-во крючков', value: '9' }, { key: 'Макс. нагрузка', value: '27' }, { key: 'Вес', value: '3.2 кг' },
    { key: 'Габариты (ДхШ)', value: '1750х518 мм' }, { key: 'Габариты в упаковке', value: '1230х355x35мм' }],
};
const ARCHA_WHITE = {
  _id: 'a2', name: 'Вешалка напольная ARCHA (Белая)', fullName: 'Вешалка напольная ARCHA (Белая)', brand: 'matkasym-home',
  category: 'Напольные вешалки', color: 'white', dimensions: '',
  specs: [{ key: 'Материал каркаса', value: 'профильная труба 20×10×0.5 мм' }, { key: 'Кол-во полок', value: '1' },
    { key: 'Кол-во крючков', value: '9' }, { key: 'Конструкция', value: 'разборная' }, { key: 'Покрытие', value: 'порошковая' },
    { key: 'Габариты (ДхШ)', value: '1750х518 мм' }, { key: 'Габариты в упаковке', value: '1230х355x35мм' }],
};

test('ключ характеристик размера один и тот же на сервере и в карточке', async () => {
  const { SIZE_SPEC_KEY } = await load();
  const Product = { find: () => ({ select: () => ({ lean: async () => [] }) }) };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === '../models/Product' ? Product : orig.call(this, req, ...rest); };
  try {
    const brief = require('../lib/productBrief');
    assert.equal(brief.SIZE_SPEC_KEY.source, SIZE_SPEC_KEY.source);
    assert.equal(brief.SIZE_SPEC_KEY.flags, SIZE_SPEC_KEY.flags);
  } finally { Module._load = orig; }
  SIZE_KEY = SIZE_SPEC_KEY;
  // все ключи, из которых карточка берёт размер или объём, сервер отдаёт
  for (const key of ['Габариты', 'Габариты (ДхШ)', 'Размер', 'Размеры, см', 'Высота', 'Глубина (разнос опор)',
    'Объём', 'Объем', 'Вместимость отделения', 'Объём секции', 'Кол-во секций', 'Количество отделений']) {
    assert.ok(SIZE_SPEC_KEY.test(key), key);
  }
});

test('attachSizeSpecs добавляет краткому товару «Габариты» из дальних характеристик', async () => {
  const full = [{ _id: 'a2', specs: ARCHA_WHITE.specs }];
  const Product = { find: () => ({ select: () => ({ lean: async () => full }) }) };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === '../models/Product' ? Product : orig.call(this, req, ...rest); };
  try {
    delete require.cache[require.resolve('../lib/productBrief')];
    const { attachSizeSpecs } = require('../lib/productBrief');
    const list = [{ _id: 'a2', specs: ARCHA_WHITE.specs.slice(0, 2) }];
    await attachSizeSpecs(list);
    assert.deepEqual(list[0].sizeSpecs.map(s => s.key), ['Габариты (ДхШ)', 'Габариты в упаковке']);
  } finally { Module._load = orig; }
});

test('ARCHA: плашка есть, хотя размер у белой только в восьмой характеристике', async () => {
  const { cardBadge, badgeOf, badgeText, variantRowSize } = await load();
  SIZE_KEY ||= (await load()).SIZE_SPEC_KEY;
  const black = brief(ARCHA_BLACK), white = brief(ARCHA_WHITE);
  assert.equal(badgeText(badgeOf(black)), '52×52×175 см');
  assert.equal(badgeText(badgeOf(white)), '175×52 см');
  // размеры у цветов в данных записаны по-разному — плашка у варианта с фото
  assert.equal(badgeText(cardBadge(black, [black, white], black)), '52×52×175 см');
  // а строки вариантов показывают каждый свой
  assert.equal(variantRowSize(white, [black, white], 'Белая'), '175×52 см');
});

test('вариант без размера не прячет плашку у всей карточки', async () => {
  const { cardBadge, badgeText } = await load();
  const black = { ...ARCHA_BLACK, specs: [] };
  const white = { ...ARCHA_WHITE, specs: [] };
  assert.equal(badgeText(cardBadge(white, [white, black], white)), '52×52×175 см');
  assert.equal(badgeText(cardBadge(black, [black, { ...black, _id: 'b', color: 'white' }])), '52×52×175 см');
});

test('любой товар с размером в данных получает плашку', async () => {
  const { badgeOf, cardBadge } = await load();
  const cases = [
    { name: 'Вешалка NOVEL', brand: 'matkasym-home', dimensions: '176×65×65 см' },
    { name: 'Стеллаж ADIK A3', brand: 'matkasym-home', category: 'ADIK', dimensions: '90×40×185' },
    { name: 'Шкаф AICHUROK', brand: 'matkasym-home', dimensions: 'H1850*W900*D400' },
    { name: 'Коврик 60*90', brand: 'matkasym-home' },
    { name: 'Скамейка BEKEM', brand: 'matkasym-shaar', category: 'Скамейки', dimensions: '1500х450х420 мм' },
    { name: 'Парта', brand: 'matkasym-shaar', specs: [{ key: 'Габариты', value: '1200×500×760 мм' }] },
    { name: 'Стремянка 3 ст.', brand: 'matkasym-home', specs: [{ key: 'Высота', value: '120' }, { key: 'Глубина (разнос опор)', value: '60' }] },
    { name: 'Горшок', brand: 'matkasym-home', dimensions: 'Ø 30 см' },
    { name: 'Полка', brand: 'matkasym-home', specs: [{ key: 'Цвет', value: 'белый' }, { key: 'Вес', value: '2' }],
      sizeSpecs: [{ key: 'Габариты', value: '60x20x15 см' }] },
  ];
  for (const p of cases) {
    assert.ok(badgeOf(p), `нет плашки: ${p.name}`);
    assert.ok(cardBadge(p, [p, { ...p, dimensions: '', specs: [], sizeSpecs: [], name: 'Без размера' }]), `карточка без плашки: ${p.name}`);
  }
});

test('урны и баки — объём, а не размер', async () => {
  const { badgeOf, cardBadge, badgeText } = await load();
  const g3 = { name: 'Урна Каракол G3', brand: 'matkasym-shaar', category: 'Урны', dimensions: '900×400×1000',
    specs: [{ key: 'Цвет', value: 'серый' }, { key: 'Материал', value: 'сталь' }],
    sizeSpecs: [{ key: 'Вместимость отделения', value: '45 л' }, { key: 'Кол-во секций', value: '3' }] };
  assert.equal(badgeText(badgeOf(g3)), '135 л');
  assert.equal(badgeText(badgeOf({ name: 'TEGEREK 35 л', category: 'Урны' })), '35 л');
  assert.equal(badgeText(badgeOf({ name: 'Бак пластиковый', category: 'Пластиковые баки', specs: [{ key: 'Объём', value: '120' }] })), '120 л');
  assert.equal(badgeText(badgeOf({ name: 'Урна', category: 'Урны', volume: '1100 л' })), '1100 л');
  // объём одинаковый, габариты разные (цвета) — плашка объёма остаётся
  const a = { name: 'Урна SW4', category: 'Урны', dimensions: '400×400×900', sizeSpecs: [{ key: 'Объём', value: '60' }] };
  const b = { ...a, dimensions: '410×400×900' };
  assert.equal(badgeText(cardBadge(a, [a, b])), '60 л');
  // урна без объёма — хотя бы размер
  assert.equal(badgeText(badgeOf({ name: 'Урна уличная', category: 'Урны', dimensions: '400×400×900' })), '40×40×90 см');
  // крышка — не урна
  assert.equal(badgeOf({ name: 'Крышка для бака Tazalyk 120 л', category: 'Комплектующие' }), null);
});

test('трубам и услугам плашку не ставим', async () => {
  const { badgeOf } = await load();
  assert.equal(badgeOf({ name: 'Труба 20×20', category: 'Трубы квадратные', dimensions: '20×20' }), null);
  assert.equal(badgeOf({ name: 'Лазерная резка', category: 'Услуги лазерной резки', dimensions: '1500×3000' }), null);
});
