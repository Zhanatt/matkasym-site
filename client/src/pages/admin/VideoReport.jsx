import { useState, useEffect } from 'react';
import { adminVideoReport, adminVideoPlan } from '../../api';
import { errorText } from './stockUpload';

// Отчёт по видео: сколько видео свежих, что пора переснять, как снимали по неделям против плана и кто сколько снял.
// Считает сервер (report в server/lib/videoChecklist.js), здесь только показ. План меняет владелец.

const EVERY = [30, 45, 60, 90, 120, 180, 365];
const day = d => {
  const x = new Date(d), year = x.getFullYear() !== new Date().getFullYear();
  return x.toLocaleDateString('ru', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
};
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const brandName = key => key.replace('matkasym-', '').toUpperCase();
const videos = n => `${n} видео`;
const weeksWord = n => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? 'неделя' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'недели' : 'недель'; };

export default function VideoReport({ brand, canEdit, onPlan }) {
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  const [hover, setHover] = useState(null);

  const load = () => {
    setError('');
    adminVideoReport(brand).then(x => setR(x.data)).catch(e => setError(errorText(e, 'Не удалось загрузить отчёт. Проверьте интернет.')));
  };
  useEffect(load, [brand]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="feed-card">{error} <button type="button" className="feed-btn" onClick={load}>Повторить</button></div>;
  if (!r || r.brand !== brand) return <div className="feed-note">Считаю…</div>;

  const { total, plan, weeks } = r;
  const week = weeks[weeks.length - 1];
  const top = Math.max(plan.weekly, ...weeks.map(w => w.n), 1);
  const byBrand = !brand && new Set(r.sets.map(s => s.brand)).size > 1;

  return (
    <div className="vr">
      <Plan plan={plan} canEdit={canEdit} onSaved={p => { onPlan(p); load(); }} />

      <div className="vr-tiles">
        <Tile big value={`${pct(total.fresh, total.total)}%`} label={`свежее видео: ${total.fresh} из ${total.total}`} tone="good" />
        <Tile value={total.due} label="пора переснять" tone={total.due ? 'warn' : ''} />
        <Tile value={total.todo} label="ни разу не снято" tone={total.todo ? 'bad' : ''} />
        <Tile value={total.soon} label="устареет за 2 недели" />
      </div>

      <section className="vr-card">
        <div className="vr-head">
          <h2>По неделям</h2>
          {plan.weekly > 0 && <span className={`vr-streak ${r.streak ? 'is-on' : ''}`}>{r.streak ? `${r.streak} ${weeksWord(r.streak)} подряд по плану` : 'План ни разу подряд не выполнен'}</span>}
        </div>
        <div className="vr-now">
          На этой неделе: <b>{videos(week.n)}</b>{plan.weekly > 0 && <> из {plan.weekly}</>}
          {plan.weekly > 0 && <div className="video-bar"><i style={{ width: `${Math.min(100, pct(week.n, plan.weekly))}%` }} /></div>}
        </div>
        <div className="vr-chart" role="img" aria-label={`Снято по неделям: ${weeks.map(w => `${day(w.start)} — ${w.n}`).join(', ')}`}>
          {plan.weekly > 0 && <div className="vr-goal" style={{ bottom: `${(plan.weekly / top) * 100}%` }}><span>план {plan.weekly}</span></div>}
          {weeks.map((w, i) => (
            <div key={i} className={`vr-col ${hover === i ? 'is-hover' : ''}`} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => setHover(hover === i ? null : i)}>
              {hover === i && <div className="vr-tip">Неделя с {day(w.start)}<br /><b>{videos(w.n)}</b>{plan.weekly > 0 && ` · план ${plan.weekly}`}</div>}
              <i className={plan.weekly > 0 && w.n < plan.weekly ? 'is-low' : ''} style={{ height: `${(w.n / top) * 100}%` }} />
            </div>
          ))}
        </div>
        <div className="vr-axis">{weeks.map((w, i) => <span key={i}>{i % 2 === weeks.length % 2 ? '' : day(w.start)}</span>)}</div>
        <p className="vr-note">Серым — недели ниже плана. Отменённые отметки не считаются.</p>
      </section>

      <section className="vr-card">
        <h2>Кто снимал</h2>
        {!r.people.length ? <p className="vr-note">За 12 недель отметок нет.</p> : (
          <div className="vr-scroll">
            <table className="vr-table">
              <thead><tr><th>Кто</th><th>Эта неделя</th><th>Прошлая</th><th>Этот месяц</th><th>12 недель</th></tr></thead>
              <tbody>{r.people.map(p => <tr key={p.name}><td>{p.name}</td><td>{p.week || '—'}</td><td>{p.prev || '—'}</td><td>{p.month || '—'}</td><td><b>{p.all}</b></td></tr>)}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="vr-card">
        <h2>По сетам</h2>
        <div className="vr-scroll">
          <table className="vr-table vr-sets">
            <thead><tr><th>Сет</th><th>Свежее</th><th>Переснять</th><th>Не снято</th></tr></thead>
            <tbody>
              {r.sets.map((s, i) => (
                <SetRow key={s.key} s={s} head={byBrand && s.brand !== r.sets[i - 1]?.brand ? brandName(s.brand) : ''} />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <List title={`Пора переснять: ${r.dueCount}`} rows={r.due} more={r.dueCount - r.due.length}
        line={x => (x.at ? `снято ${day(x.at)}${x.by ? `, ${x.by}` : ''}` : 'когда снято — не записано')} />
      <List title={`Устареет за 2 недели: ${r.soon.length}`} rows={r.soon} line={x => `до ${day(x.dueAt)} · снято ${day(x.at)}${x.by ? `, ${x.by}` : ''}`} />
    </div>
  );
}

function Tile({ value, label, tone = '', big }) {
  return <div className={`vr-tile ${tone ? `is-${tone}` : ''} ${big ? 'is-big' : ''}`}><b>{value}</b><span>{label}</span></div>;
}

function SetRow({ s, head }) {
  const p = pct(s.fresh, s.total);
  return (
    <>
      {head && <tr className="vr-brand"><td colSpan={4}>{head}</td></tr>}
      <tr>
        <td>{s.label}</td>
        <td><div className="vr-meter"><div><i style={{ width: `${p}%` }} /></div><span>{s.fresh} из {s.total}</span></div></td>
        <td className={s.due ? 'is-warn' : ''}>{s.due || '—'}</td>
        <td className={s.todo ? 'is-bad' : ''}>{s.todo || '—'}</td>
      </tr>
    </>
  );
}

function List({ title, rows, line, more = 0 }) {
  if (!rows.length) return null;
  return (
    <details className="vr-card vr-list">
      <summary><h2>{title}</h2></summary>
      {rows.map(x => (
        <div key={x.id} className="vr-row">
          <span className="sort-name">{x.name}</span>
          <span className="sort-where">{[x.set, x.sku, line(x)].filter(Boolean).join(' · ')}</span>
        </div>
      ))}
      {more > 0 && <p className="vr-note">И ещё {more} — во вкладке «Снять» списка.</p>}
    </details>
  );
}

function Plan({ plan, canEdit, onSaved }) {
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const text = <>Видео переснимаем каждые <b>{plan.every} дней</b>{plan.weekly > 0 ? <> · план <b>{plan.weekly} в неделю</b></> : ''}</>;
  if (!edit) return (
    <div className="vr-plan">
      <span>{text}</span>
      {canEdit && <button type="button" className="feed-link" onClick={() => setEdit({ every: plan.every, weekly: plan.weekly })}>Изменить</button>}
    </div>
  );
  const save = () => {
    setBusy(true); setErr('');
    adminVideoPlan({ every: Number(edit.every), weekly: Number(edit.weekly) })
      .then(x => { setEdit(null); onSaved(x.data); })
      .catch(e => setErr(errorText(e, 'Не сохранилось')))
      .finally(() => setBusy(false));
  };
  return (
    <div className="vr-plan vr-plan-edit">
      <label>Переснимать каждые
        <select value={edit.every} onChange={e => setEdit({ ...edit, every: e.target.value })}>
          {[...new Set([...EVERY, plan.every])].sort((a, b) => a - b).map(d => <option key={d} value={d}>{d} дней</option>)}
        </select>
      </label>
      <label>План в неделю
        <input type="number" min="0" max="1000" inputMode="numeric" value={edit.weekly} onChange={e => setEdit({ ...edit, weekly: e.target.value })} />
      </label>
      <button type="button" className="feed-btn" disabled={busy} onClick={save}>Сохранить</button>
      <button type="button" className="feed-link" onClick={() => setEdit(null)}>Отмена</button>
      {err && <div className="video-bad">{err}</div>}
    </div>
  );
}
