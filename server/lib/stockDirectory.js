/**
 * Список товаров 1С для раздела «Связи с 1С»: что есть в базе и сколько, вместе с нулями.
 * Обновляется каждой посылкой (lib/stockFeed.js). Остаток считаем теми же складами, что и загрузка:
 * человек связывает карточку — и сразу видит то число, которое поставит следующая посылка.
 */
const { BASES } = require('./stockBases');
const StockDirectory = require('../models/StockDirectory');

// Сырьё, услуги и детали карточками не бывают: среди девяти тысяч строк они только мешают искать
const NOT_GOODS = /сырь|материал|услуг|запасн|мбп|полуфабрикат|комплектующ|столов|топлив|отход|удалени|устаревш/i;
const PART_NAME = /^\s*(пф\s|гибка|лазер|сварка|упаковка\s|покраска|листог|трубог|этикет)|\(упаковка\s*\d+/i;

function toItems(batch) {
  const base  = BASES[batch.base];
  const at    = list => batch.warehouses.map((w, i) => (list.some(re => re.test(w)) ? i : -1)).filter(i => i >= 0);
  const main  = at(base.feedWarehouses || base.warehouses);
  const rules = (base.groupWarehouses || []).map(g => ({ group: g.group, cols: at(g.warehouses) })).filter(g => g.cols.length);
  return batch.items.flatMap(([code, name, folder, qty, unit]) => {
    const path = folder >= 0 ? batch.folders[folder] : [];
    const rule = rules.find(g => path.some(f => g.group.test(f)));
    const cols = rule ? rule.cols : main;
    // Make-in сайт складывает по складам, где минус каждого — ноль; у остальных ноль берём от суммы
    const stock = base.legacyParser
      ? cols.reduce((n, c) => n + Math.max(0, Math.floor(qty[c])), 0)
      : Math.max(0, Math.floor(cols.reduce((n, c) => n + qty[c], 0)));
    if (!stock && (PART_NAME.test(name) || (!rule && path.some(f => NOT_GOODS.test(f))))) return [];
    return [{ code: code.trim(), name: name.trim(), stock, unit: String(unit || '').trim() }];
  });
}

const save = batch => StockDirectory.updateOne({ base: batch.base }, { $set: { at: new Date(), items: toItems(batch) } }, { upsert: true });

module.exports = { save, toItems, NOT_GOODS, PART_NAME };
