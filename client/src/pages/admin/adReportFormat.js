const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const parts = s => s.split('-').map(Number);

export const usd = v => (v == null ? '—' : `$${v.toFixed(2)}`);
export const int = v => (v == null ? '—' : String(v).replace(/\B(?=(\d{3})+$)/g, '\u00a0'));
/** Сумма продаж. Пустая сумма в сделке — не ноль, об этом пишем словами. */
export const som = s => {
  if (s.sold && s.noSum >= s.sold) return 'сумма не заполнена';
  return `${int(Math.round(s.som))}\u00a0сом${s.noSum ? `, ещё у ${s.noSum} сумма не заполнена` : ''}`;
};
export const dm  = s => { const [, m, d] = parts(s); return `${d}.${String(m).padStart(2, '0')}`; };
export const day = s => { const [, m, d] = parts(s); return `${d}\u00a0${MONTHS[m - 1]}`; };
/** Время данных — по Бишкеку, откуда бы ни смотрели. */
export const stamp = v => {
  const f = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bishkek', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(v)).map(p => [p.type, p.value]));
  return `${day(`${f.year}-${f.month}-${f.day}`)}, ${f.hour}:${f.minute}`;
};
