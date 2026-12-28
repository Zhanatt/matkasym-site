/**
 * Закупочная цена (себестоимость) на сайте не показывается никому, включая владельца (решение от 28.12.2026).
 * Значения в базе целы: их не отдаём, не принимаем и не стираем. Вернуть — откатить эту правку.
 *
 * hideCost стоит в index.js как 'json replacer', то есть чистит КАЖДЫЙ ответ res.json — админку, магазин, бота.
 * Новому маршруту помнить о ней не нужно. Закупка по заявкам (ProductRequest.purchasePrice) — отдельный учёт, на сайте его больше нет.
 */
const COST_FIELDS = ['priceCost', 'costCurrency'];
const COST_LABEL  = 'Себестоимость';   // так поле подписано в истории изменений и в старых новостях о цене

// У привозных цена поставщика бывает и строкой характеристик: «Цена EXW: 395 ¥»
const isCostSpec = s => !!s && typeof s.key === 'string'
  && (/exw|закуп|себестоим/i.test(s.key) || (/цена|стоимость/i.test(s.key) && /поставщ|завод|юан|¥|cny|usd|\$/i.test(`${s.key} ${s.value ?? ''}`)));
const isCostChange = c => c?.field === COST_LABEL;

function hideCost(key, value) {
  if (COST_FIELDS.includes(key)) return undefined;
  if (key === 'pricesByBase' && value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([base, v]) => {
      if (!v || typeof v !== 'object') return [base, v];
      const { cost, ...rest } = v;
      return [base, rest];
    }));
  }
  if (Array.isArray(value) && value.some(x => isCostSpec(x) || isCostChange(x))) return value.filter(x => !isCostSpec(x) && !isCostChange(x));
  if (key === 'message' && typeof value === 'string' && value.includes(`${COST_LABEL}:`)) {
    return value.split('\n').filter(l => !l.startsWith(`${COST_LABEL}:`)).join('\n');
  }
  return value;
}

/**
 * Что пришло на запись карточки. Форма шлёт её целиком, а закупочной в ней нет: приняли бы как есть —
 * стёрли бы записанную. pricesByBase не берём ни от кого, цены баз пишут только 1С и прайсы Excel.
 * old — карточка до правки (у новой нет).
 */
function keepCost(body, old) {
  if (!body) return body;
  Object.keys(body).forEach(k => { if ([...COST_FIELDS, 'pricesByBase'].includes(k.split('.')[0])) delete body[k]; });
  if (Array.isArray(body.specs)) {
    const specs = body.specs.filter(s => !isCostSpec(s));
    // Строку с ценой поставщика возвращаем на прежнее место
    [...(old?.specs || [])].forEach((s, i) => { if (isCostSpec(s)) specs.splice(i, 0, s); });
    body.specs = specs;
  }
  return body;
}

module.exports = { COST_LABEL, isCostSpec, hideCost, keepCost };
