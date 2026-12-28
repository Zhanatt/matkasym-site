import { useState } from 'react';
import { day, range, stamp, bishkek } from './adReportFormat';
import { daysOf, writePeriod } from './adReportPeriod.mjs';

export const TITLES = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const PRESETS = [['all', 'Всё время'], ['today', 'Сегодня'], ['yesterday', 'Вчера']];

/** Выбор даты и крупная подпись, за какой период цифры ниже. */
export default function AdReportPeriod({ label, asOf, v, period: p, days, empty, onPick }) {
  const [open, setOpen] = useState(false);
  const choose = key => { setOpen(false); onPick(key); };
  const custom = p.key === 'days', one = p.from === p.to;
  const title = { all: `Всё время: ${range(v.since, v.until)}`, today: `Сегодня, ${p.to && day(p.to)}`, yesterday: `Вчера, ${p.to && day(p.to)}` }[p.key] || range(p.from, p.to);

  const taken = bishkek(asOf).slice(0, 10), partial = days.find(d => d.open);
  const note = !empty
    ? !partial ? `Данные на ${stamp(asOf)}.`
      : partial.date === taken && bishkek(Date.now()).startsWith(taken) ? `Цифры сняты ${stamp(asOf)}. День ещё идёт.`
      : `За ${day(partial.date)} цифры неполные: сняты ${stamp(asOf)}.`
    : p.from > taken ? `Цифр за ${{ today: 'сегодня', yesterday: 'вчера' }[p.key] || (one ? 'этот день' : 'эти дни')} ещё нет. Последние сняты ${stamp(asOf)}.`
    : `${one ? 'В этот день' : 'В эти дни'} реклама ${label} не шла, продаж с неё тоже не было.${p.to >= taken ? ` Данные на ${stamp(asOf)}.` : ''}`;

  return (
    <div className="ads-period">
      <div className="ads-chips">
        {PRESETS.map(([key, t]) => <button key={key} aria-pressed={p.key === key} onClick={() => choose(key)}>{t}</button>)}
        <button aria-pressed={custom} aria-expanded={open} onClick={() => setOpen(!open)}>{custom ? range(p.from, p.to) : 'Выбрать дату'} ▾</button>
      </div>
      {open && <Calendar v={v} period={p} onPick={onPick} onClose={() => setOpen(false)} />}
      <h2 className="ads-when">{title}</h2>
      <p className="ads-muted">{note}</p>
      {empty && <button className="ads-btn" onClick={() => choose('all')}>Показать всё время</button>}
    </div>
  );
}

/** Месяц с днями. Нажали день — он и выбран, нажали ещё один — отрезок между ними. */
function Calendar({ v, period: p, onPick, onClose }) {
  const has = new Set(daysOf(v)), list = [...has], months = [];
  for (let [y, m] = list[0].split('-').map(Number), last = list.at(-1).slice(0, 7); ; m === 12 ? (y++, m = 1) : m++) { const k = `${y}-${String(m).padStart(2, '0')}`; months.push(k); if (k >= last) break; }
  const [at, setAt] = useState(() => { const i = months.indexOf(p.to?.slice(0, 7)); return i < 0 ? months.length - 1 : i; });
  const [y, m] = months[at].split('-').map(Number);
  const first = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7, size = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const start = p.key === 'days' && p.from === p.to && p.from;
  return (
    <div className="ads-card ads-cal">
      <div className="ads-cal-top">
        <button aria-label="Прошлый месяц" disabled={!at} onClick={() => setAt(at - 1)}>‹</button>
        <b>{TITLES[m - 1]} {y}</b>
        <button aria-label="Следующий месяц" disabled={at === months.length - 1} onClick={() => setAt(at + 1)}>›</button>
      </div>
      <div className="ads-cal-days">
        {['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(d => <span key={d}>{d}</span>)}
        {Array.from({ length: size }, (_, i) => {
          const d = `${months[at]}-${String(i + 1).padStart(2, '0')}`, on = p.key !== 'all' && d >= p.from && d <= p.to;
          return <button key={d} style={i ? undefined : { gridColumnStart: first + 1 }} disabled={!has.has(d)} aria-label={day(d)} aria-pressed={on}
            onClick={() => onPick(start && start !== d ? writePeriod(start, d) : d)}>{i + 1}</button>;
        })}
      </div>
      <p className="ads-muted">Нажмите день. Чтобы взять несколько дней, нажмите ещё один. Серые дни без цифр.</p>
      <button className="ads-btn" onClick={onClose}>Готово</button>
    </div>
  );
}
