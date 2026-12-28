import { TITLES } from './AdReportPeriod';
import { usd, int, day, stamp, bishkek } from './adReportFormat';

const title = m => `${TITLES[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
const kgs = v => (v == null ? '—' : <>{int(Math.round(v))}&nbsp;<i>сом</i></>);

/** Главное на странице: месяц, цена лида и ещё пять цифр. Всё только по клиентам с рекламы. */
export default function AdReportMonth({ label, asOf, auto, months, m, onPick }) {
  const at = months.indexOf(m), go = i => onPick(months[i].month);
  const now = bishkek(asOf).slice(0, 7) === m.month, wait = m.leads == null ? null : m.leads - m.worked, none = m.sold > 0 && m.noSum >= m.sold;
  return (
    <>
      <div className="ads-month-top">
        <button aria-label="Прошлый месяц" disabled={at <= 0} onClick={() => go(at - 1)}>‹</button>
        <h2>{title(m.month)}</h2>
        <button aria-label="Следующий месяц" disabled={at >= months.length - 1} onClick={() => go(at + 1)}>›</button>
      </div>
      <p className="ads-muted ads-month-note">{!now ? `Весь месяц. Данные на ${stamp(asOf)}.` : auto ? 'Месяц ещё идёт.' : `Цифры сняты ${stamp(asOf)}. Месяц ещё идёт.`} {m.note}</p>
      <div className="ads-card ads-price">
        <span>Цена одного лида</span>
        <b>{kgs(m.cost)}</b>
        <small>{m.cost == null ? 'Не хватает данных, чтобы посчитать' : 'расход на таргет, делённый на лиды в Битриксе'}</small>
      </div>
      <div className="ads-tiles ads-five">
        <Tile label="Потратили на таргет" value={kgs(m.spent)} note={usd(m.usd)} />
        <Tile blue label="Лиды в Битриксе" value={int(m.leads)} note={`с рекламы ${label}`} />
        <Tile label="Обработано" value={int(m.worked)} note={wait == null ? 'нет данных' : wait ? `ещё ${int(wait)} не взяли в работу` : 'все лиды'} />
        <Tile label="Успешка" value={int(m.sold)} note="купили с рекламы" />
        <Tile label="Сумма успешки" value={none ? '—' : kgs(m.som)} note={m.noSum ? `у ${int(m.noSum)} сумма не заполнена` : m.sold === 0 ? 'продаж с рекламы не отмечено' : 'из сделок в Битриксе'} />
      </div>
      {m.rate && <p className="ads-muted ads-rate">Курс Нацбанка: {String(m.rate).replace('.', ',')} сом за доллар на {day(m.rateDate)}.</p>}
      <Path path={m.path} />
    </>
  );
}

const Tile = ({ label, value, note, blue }) => <div className={`ads-tile${blue ? ' is-bitrix' : ''}`}><span>{label}</span><b>{value}</b><small>{note}</small></div>;

const GONE = { wrote: 'Не написали', bitrix: 'Не видно в Битриксе', worked: 'Не взяли в работу', sold: 'Закрыты без покупки' };

/** Путь клиента: на каждом шаге сколько дошло, сколько нет, почему и что с этим делать. */
function Path({ path }) {
  const top = path[0]?.n || 0;
  return (
    <section className="ads-card ads-path">
      <h2>Где теряются клиенты</h2>
      <ol>
        {path.map((p, i) => {
          const was = i ? path[i - 1].n : null;
          return (
            <li key={p.key}>
              <div className={`ads-step${p.key === 'bitrix' ? ' is-bitrix' : ''}`}><span>{p.step}</span><b>{int(p.n)}</b></div>
              <i className={p.key === 'bitrix' ? 'is-bitrix' : ''}><u style={{ width: `${top ? Math.min(100, Math.max(1, (p.n || 0) / top * 100)) : 0}%` }} /></i>
              {was > 0 && p.n != null && <small>{share(p.n, was)} от прошлого шага</small>}
              {p.gone > 0 && <p className="ads-gone"><b>{GONE[p.key]}: {int(p.gone)}.</b> {p.why || 'Причина не записана.'}{p.open > 0 && ` Ещё ${int(p.open)} в работе.`}</p>}
              {p.todo && <p className="ads-do"><b>Что сделать:</b> {p.todo}</p>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
const share = (n, of) => { const v = n / of * 100; return v > 0 && v < 1 ? 'меньше 1%' : `${Math.round(v)}%`; };
