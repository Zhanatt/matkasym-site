// Цифры за период: складываем дневные строки отчёта (view.daily с сервера). Весь отчёт — тот же расчёт по всем дням.
const cents = v => Math.round(v * 100) / 100;
const add = (rows, k) => cents(rows.reduce((s, r) => s + (r[k] || 0), 0));
const shift = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Выбор из адреса страницы: today, yesterday, 2020-03-01 или 2020-03-01_2020-03-05. Остальное — всё время. */
export function readPeriod(text, today) {
  if (text === 'today') return { key: text, from: today, to: today };
  if (text === 'yesterday') return { key: text, from: shift(today, -1), to: shift(today, -1) };
  const [a, b = a] = String(text || '').split('_');
  if (![a, b].every(d => DATE.test(d) && !Number.isNaN(Date.parse(d)))) return { key: 'all', from: null, to: null };
  return { key: 'days', from: a < b ? a : b, to: a < b ? b : a };
}
export const writePeriod = (a, b = a) => (a === b ? a : [a, b].sort().join('_'));

/** Дни, за которые есть хоть одна цифра. */
export const daysOf = v => [...new Set([...v.daily, ...(v.won?.days || [])].map(r => r.date))].sort();

/** Отчёт за период. all — весь отчёт. Чего в отчёте нет совсем, остаётся null, а не нулём. */
export function countPeriod(v, { key, from, to }) {
  const all = key === 'all', rows = all ? v.daily : v.daily.filter(r => r.date >= from && r.date <= to);
  const money = list => { const spent = add(list, 'spent'), people = add(list, 'people'); return { spent, people, cost: people ? cents(spent / people) : null }; };
  const sold = (list, whole) => (whole == null ? null : v.salesByDay ? { sold: add(list, 'sold'), som: add(list, 'som'), noSum: add(list, 'noSum') } : all ? whole : null);
  const if_ = (has, list, k) => (has == null ? null : add(list, k));
  const count = list => ({ ...money(list), deals: if_(v.total.deals, list, 'deals'), sales: sold(list, v.total.sales) });

  const ads = v.ads.map(a => { const own = rows.filter(r => r.from === a.ad); return { a, own, n: { ...money(own), deals: if_(a.deals, own, 'deals'), sales: sold(own, a.sales) } }; }).filter(x => all || x.own.length);
  const side = on => ({ ads: ads.filter(x => x.a.active === on).map(x => x.a.ad), ...count(rows.filter(r => r.on === on)) });
  const lost = rows.filter(r => r.on == null && r.deals);
  return {
    empty: !rows.length,
    total: { ...count(rows), reach: if_(v.total.reach, rows, 'reach'), clicks: if_(v.total.clicks, rows, 'clicks') },
    sales: v.sales.map(s => ({ from: s.from, ...sold(rows.filter(r => r.from === s.from), s) })).filter(s => all || s.sold),
    split: { on: side(true), off: side(false), unknown: add(lost, 'deals'), from: [...new Set(lost.map(r => r.from))] },
    ads,
    days: daysOf({ daily: rows }).reverse().map(date => { const list = rows.filter(r => r.date === date); return { date, open: list.some(r => r.done === false), ...count(list), ...(v.salesByDay ? {} : { sales: null }) }; }),
  };
}

/** Все продажи направления за период; last — день, на который сняты цифры: дальше него не ноль, а «ещё не знаем» (null). */
export function countWon(v, { key, from, to }, last) {
  if (!v.won || (key !== 'all' && (from > last || to < v.since))) return null;
  const days = v.won.days.filter(r => key === 'all' || (r.date >= from && r.date <= to));
  return { note: [v.won.note, ...days.map(r => r.note)].filter(Boolean).join(' '), days: [...days].sort((a, b) => (a.date < b.date ? 1 : -1)), ...Object.fromEntries(['sold', 'som', 'noSum', 'repeat', 'repeatSom'].map(k => [k, add(days, k)])) };
}

/** Какой месяц показать: выбранный в адресе, иначе текущий, а если по нему ещё ничего нет — последний загруженный. */
export const pickMonth = (months, asked, today) => months.find(m => m.month === asked) || months.find(m => m.month === today.slice(0, 7)) || months.at(-1) || null;
