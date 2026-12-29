import { int, usd, day, stamp } from './adReportFormat';

const TITLES = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const title = m => `${TITLES[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
const kgs = v => (v == null ? '—' : <>{int(Math.round(v))}&nbsp;<i>сом</i></>);

/** Главное на странице: месяц, цена лида и ещё пять цифр. Всё только по клиентам с рекламы. */
export default function AdReportMonth({ asOf, auto, months, m, onPick }) {
  const at = months.indexOf(m), go = i => onPick(months[i].month);
  const wait = m.leads == null ? 0 : m.leads - m.worked, none = m.sold > 0 && m.noSum >= m.sold;
  const line = [!auto && `Данные на ${stamp(asOf)}`, m.rate && `курс ${String(m.rate).replace('.', ',')} на ${day(m.rateDate)}`].filter(Boolean).join(', ');
  return (
    <>
      <div className="ads-month-top">
        <button aria-label="Прошлый месяц" disabled={at <= 0} onClick={() => go(at - 1)}>‹</button>
        <h2>{title(m.month)}</h2>
        <button aria-label="Следующий месяц" disabled={at >= months.length - 1} onClick={() => go(at + 1)}>›</button>
      </div>
      {line && <p className="ads-muted ads-month-note">{line[0].toUpperCase() + line.slice(1)}</p>}
      <div className="ads-card ads-price">
        <span>Цена одного лида</span>
        <b>{kgs(m.cost)}</b>
        {m.cost == null && <small>Не хватает данных, чтобы посчитать</small>}
      </div>
      <div className={`ads-tiles ${m.other == null ? 'ads-five' : 'ads-six'}`}>
        <Tile label="Потратили" value={kgs(m.spent)} note={usd(m.usd)} />
        <Tile blue label="Лиды с таргета" value={int(m.leads)} />
        {m.other != null && <Tile label="Остальные" value={int(m.other)} note="без рекламы этой страницы" />}
        <Tile label="Обработано" value={int(m.worked)} note={wait > 0 && `${int(wait)} ждут ответа`} />
        <Tile label="Успешка" value={int(m.sold)} />
        <Tile label="Сумма успешки" value={none ? '—' : kgs(m.som)} note={m.noSum > 0 && `у ${int(m.noSum)} сумма не заполнена`} />
      </div>
      <Path path={m.path} />
    </>
  );
}

const Tile = ({ label, value, note, blue }) => <div className={`ads-tile${blue ? ' is-bitrix' : ''}`}><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>;

const GONE = { wrote: 'не написали', bitrix: 'не видно в Битриксе', worked: 'не взяли в работу', sold: 'закрыты без покупки' };
const TELL = ['worked', 'sold'];                    // причина и дело — только там, где от нас что-то зависит

/** Путь клиента: сколько дошло до каждого шага и сколько потеряли. */
function Path({ path }) {
  const top = path[0]?.n || 0;
  return (
    <section className="ads-card ads-path">
      <h2>Где теряются клиенты</h2>
      <ol>
        {path.map(p => (
          <li key={p.key}>
            <div className="ads-step"><span>{p.step}</span><b>{int(p.n)}</b></div>
            <i className={p.key === 'bitrix' ? 'is-bitrix' : ''}><u style={{ width: `${top ? Math.min(100, Math.max(1, (p.n || 0) / top * 100)) : 0}%` }} /></i>
            {p.gone > 0 && <p className="ads-gone"><b>{int(p.gone)} {GONE[p.key]}</b>{TELL.includes(p.key) && p.why && <>. {p.why}</>}</p>}
            {TELL.includes(p.key) && p.gone > 0 && p.todo && <p className="ads-do"><b>Что сделать:</b> {p.todo}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
