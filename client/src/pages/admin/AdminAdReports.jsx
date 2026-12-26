import { useState, useEffect, useCallback, useRef } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { AD_REPORT_ROLES, canSendAdReport } from '../../constants/roles';
import { adminAdReports, adminAdReportSend } from '../../api';
import AdReportChart, { colorOf } from './AdReportChart';
import { usd, int, som, dm, day, stamp } from './adReportFormat';
import './AdReports.css';

// «Реклама»: отчёты SHAAR, KYZMAT и HOME. Видят владелец и дизайнер, загружает только владелец: это проверяет сервер.
// Цифр в коде нет: они приходят файлом через «Обновить цифры», считает их server/lib/adReports.js.

export default function AdminAdReports() {
  const { user } = useAuth();
  if (!AD_REPORT_ROLES.includes(user?.role)) return <Navigate to="/admin" replace />;
  return <Page canSend={canSendAdReport(user.role)} />;
}

function Page({ canSend }) {
  const [list, setList]   = useState(null);
  const [error, setError] = useState('');
  const [params, setParams] = useSearchParams();

  const load = useCallback(() => adminAdReports()
    .then(r => { setList(r.data); setError(''); })
    .catch(() => setError('Не удалось загрузить отчёты. Обновите страницу.')), []);
  useEffect(() => { load(); }, [load]);

  const now = list?.find(r => r.brand === params.get('report')) || list?.[0];
  const pick = brand => setParams({ report: brand }, { replace: true });

  return (
    <div className="ads-page">
      <div className="ads-top">
        <h1 className="admin-page-title">Реклама</h1>
        {canSend && <Upload onDone={brand => { pick(brand); load(); }} />}
      </div>
      {error && <div className="ads-error">{error}</div>}
      {!list && !error && <p className="ads-muted">Загружаю…</p>}
      {list && <>
        <div className="ads-tabs" role="tablist">
          {list.map(r => <button key={r.brand} role="tab" aria-selected={r === now} onClick={() => pick(r.brand)}>{r.label}</button>)}
        </div>
        {now.view ? <Report key={now.brand} label={now.label} asOf={now.asOf} v={now.view} />
          : <div className="ads-card ads-empty"><b>Отчёт {now.label} готовится</b><span>Он появится здесь, когда загрузят цифры.</span></div>}
      </>}
    </div>
  );
}

/** Новые цифры: выбрали файл, посмотрели «было → стало», сохранили. */
function Upload({ onDone }) {
  const input = useRef(null);
  const [file, setFile]   = useState(null);     // { text, check }
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState('');

  const send = async (text, dryRun) => {
    setBusy(true); setError('');
    try {
      const { data } = await adminAdReportSend(text, dryRun);
      if (dryRun) setFile({ text, check: data }); else { setFile(null); onDone(data.brand); }
    } catch (e) { setError(e?.response?.data?.error || 'Не получилось. Попробуйте ещё раз.'); }
    finally { setBusy(false); }
  };
  const choose = async e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { setFile(null); send(await f.text(), true); } };

  const c = file?.check;
  const rows = c && [['Потратили', 'spent', usd], ['Написали', 'people', int], ['Попал в Битрикс', 'deals', int]];
  return <>
    <button className="ads-btn" disabled={busy} onClick={() => input.current.click()}>{busy ? 'Проверяю…' : 'Обновить цифры'}</button>
    <input ref={input} type="file" accept=".json,application/json" hidden onChange={choose} />
    {error && <div className="ads-error ads-wide">{error}</div>}
    {c && (
      <div className="ads-card ads-wide">
        <h2>{c.label}: данные на {stamp(c.now.asOf)}</h2>
        <table className="ads-table">
          <thead><tr><th /><th>Было</th><th>Станет</th></tr></thead>
          <tbody>{rows.map(([t, k, f]) => <tr key={k}><td>{t}</td><td>{f(c.was?.[k])}</td><td><b>{f(c.now[k])}</b></td></tr>)}</tbody>
        </table>
        {c.warnings.length > 0 && <ul className="ads-list ads-warn">{c.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
        <div className="ads-row">
          <button className="ads-btn ads-btn--main" disabled={busy} onClick={() => send(file.text, false)}>Сохранить</button>
          <button className="ads-btn" disabled={busy} onClick={() => setFile(null)}>Отмена</button>
        </div>
      </div>
    )}
  </>;
}

function Report({ label, asOf, v }) {
  const t = v.total, on = v.ads.filter(a => a.active), off = v.ads.filter(a => !a.active);
  const names = v.ads.map(a => a.ad).sort();
  return <div className="ads-report">
    <p className="ads-muted">Данные на {stamp(asOf)}. Всё с {day(v.since)}.</p>

    <div className={`ads-tiles${t.reach == null && t.clicks == null ? ' ads-tiles--4' : ''}`}>
      <Tile label="Потратили" value={usd(t.spent)} />
      <Tile label="Написали" value={int(t.people)} />
      <Tile label="Один написавший стоил" value={usd(t.cost)} note="цель: меньше $1" />
      {t.deals != null && <Tile blue label="Попал в Битрикс" value={int(t.deals)} note="с рекламы" />}
      {t.reach != null && <Tile label="Увидели рекламу" value={int(t.reach)} note="сумма по дням" />}
      {t.clicks != null && <Tile label="Нажали кнопку" value={int(t.clicks)} note="раз, в рекламе" />}
    </div>

    {t.sales && (
      <div className="ads-card ads-sales">
        <p><span>Продали с рекламы</span><b>{som(t.sales)}</b><small>купили {int(t.sales.sold)}</small></p>
        {t.sales.sold > 0 && <Fold title="По роликам">
          <table className="ads-table">
            <thead><tr><th /><th>Купили</th><th>Сумма</th></tr></thead>
            <tbody>
              {v.sales.map(s => <tr key={s.from}><td>{s.from}</td><td>{int(s.sold)}</td><td>{som(s)}</td></tr>)}
              <tr><td><b>Всего</b></td><td><b>{int(t.sales.sold)}</b></td><td><b>{som(t.sales)}</b></td></tr>
            </tbody>
          </table>
        </Fold>}
      </div>
    )}

    <div className="ads-card ads-days">
      {v.today && <DayLine d={v.today} note="день ещё идёт" />}
      {v.lastDay && <DayLine d={v.lastDay} note={v.today ? 'весь день' : 'последний день рекламы'} />}
    </div>

    {v.note && (
      <section className="ads-card ads-ask">
        <h2>Что нужно от вас</h2>
        <ol className="ads-list">{v.note.ask.map(s => <li key={s}>{s}</li>)}</ol>
        <Fold title="Что делаем"><ul className="ads-list">{v.note.doing.map(s => <li key={s}>{s}</li>)}</ul></Fold>
      </section>
    )}

    <section className="ads-card">
      <h2>Где теряются клиенты</h2>
      <table className="ads-table">
        <thead><tr><th>Шаг</th><th>Дошли</th><th>Не дошли</th></tr></thead>
        <tbody>{v.path.map(p => <tr key={p.step} className={p.bitrix ? 'is-bitrix' : ''}><td>{p.step}</td><td><b>{int(p.n)}</b></td><td>{p.gone == null ? '' : int(p.gone)}</td></tr>)}</tbody>
      </table>
      {v.losses.length > 0 && <Fold title="Почему теряются">{v.losses.map(s => (
        <div key={s.step} className="ads-why">
          <h3>{s.step}{s.n ? `: ${s.n}` : ''}</h3>
          {s.rows.map(r => <p key={r.reason}>{r.n != null && <b>{r.n}</b>}<span>{r.reason} {r.proof && <small>({r.proof})</small>}</span></p>)}
        </div>
      ))}
        {v.todo.length > 0 && <div className="ads-todo"><h3>Что сделать первым</h3><ol className="ads-list">{v.todo.map(s => <li key={s}>{s}</li>)}</ol></div>}
      </Fold>}
    </section>

    <section>
      <h2 className="ads-h">Ролики</h2>
      {on.length > 0 && off.length > 0 && <Split s={v.split} />}
      {on.length ? <div className="ads-grid">{on.map(a => <Ad key={a.ad} a={a} color={colorOf(names, a.ad)} bitrix={t.deals != null} />)}</div>
        : <p className="ads-card">Сейчас ни один ролик {label} не крутится.</p>}
      {off.length > 0 && <Fold card open={!on.length} title={`Выключенные ролики (${off.length})`}>
        <div className="ads-grid">{off.map(a => <Ad key={a.ad} a={a} color={colorOf(names, a.ad)} bitrix={t.deals != null} />)}</div>
      </Fold>}
    </section>

    <AdReportChart ads={v.ads} names={names} />

    {v.sources.all > 0 && <Fold card title="Попал в Битрикс: откуда пришли">
      <p className="ads-muted">Новые сделки с {day(v.since)} по {day(v.dealsUntil)}, вместе с уже закрытыми.</p>
      <table className="ads-table"><tbody>
        {v.sources.ads.map(s => <tr key={s.from}><td>{s.from}</td><td>{int(s.deals)}</td></tr>)}
        <tr className="is-bitrix"><td>С рекламы</td><td><b>{int(t.deals)}</b></td></tr>
        {v.sources.other.map(s => <tr key={s.from}><td>{s.from}</td><td>{int(s.deals)}</td></tr>)}
        <tr><td><b>Все новые сделки</b></td><td><b>{int(v.sources.all)}</b></td></tr>
      </tbody></table>
    </Fold>}

    {v.stages.list.length > 0 && <Fold card title={`Сейчас в работе: ${int(v.stages.total)}`}>
      <p className="ads-muted">Все незакрытые сделки на {day(v.stages.date)}, и старые тоже.</p>
      <table className="ads-table"><tbody>{v.stages.list.map(s => <tr key={s.stage}><td>{s.stage}</td><td>{int(s.deals)}</td></tr>)}</tbody></table>
    </Fold>}

    {v.history.length > 0 && <Fold card title="Прошлые записи">{v.history.map(n => (
      <div key={n.date} className="ads-why">
        <h3>{day(n.date)}</h3>
        <ul className="ads-list">{n.doing.map(s => <li key={s}>{s}</li>)}</ul>
        {n.ask.length > 0 && <><h4>Что было нужно</h4><ul className="ads-list">{n.ask.map(s => <li key={s}>{s}</li>)}</ul></>}
      </div>
    ))}</Fold>}

    <Fold card title="Что значат цифры">
      <ul className="ads-list">
        {t.clicks != null && <li><b>Нажали кнопку:</b> сколько раз нажали кнопку в рекламе. Считает Meta.</li>}
        <li><b>Написали:</b> нажали кнопку и отправили нам сообщение. Считает Meta.</li>
        {t.deals != null && <li><b>Попал в Битрикс:</b> на клиента заведена сделка, и по его чату видно, что он пришёл с рекламы.</li>}
        {t.sold != null && <li><b>Продали:</b> в сделке отмечена продажа, сумма взята из неё.</li>}
      </ul>
    </Fold>
  </div>;
}

const Tile = ({ label, value, note, blue }) => <div className={`ads-tile${blue ? ' is-bitrix' : ''}`}><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>;

const DayLine = ({ d, note }) => (
  <p><b>{day(d.date)}</b> <small>{note}</small><br />{usd(d.spent)}, написали {int(d.people)}{d.cost != null && `, один стоил ${usd(d.cost)}`}</p>
);

const Fold = ({ title, children, card, open }) => <details className={`ads-fold${card ? ' ads-card' : ''}`} open={open}><summary>{title}</summary><div>{children}</div></details>;

function Split({ s }) {
  const row = (t, g) => <tr><td>{t}<small>{g.ads.map(a => a.match(/^№\d+/)?.[0] || a).join(', ')}</small></td><td>{usd(g.spent)}</td><td>{int(g.people)}</td>{g.deals != null && <td className="is-bitrix">{int(g.deals)}</td>}</tr>;
  return (
    <div className="ads-card">
      <table className="ads-table">
        <thead><tr><th /><th>Потратили</th><th>Написали</th>{s.on.deals != null && <th className="is-bitrix">Попал в Битрикс</th>}</tr></thead>
        <tbody>
          {row('Активные', s.on)}{row('Выключенные', s.off)}
          {s.unknown > 0 && <tr><td>Ролик не виден<small>{s.from.join('; ')}</small></td><td>—</td><td>—</td><td className="is-bitrix">{int(s.unknown)}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function Ad({ a, color, bitrix }) {
  const tone = !a.active ? 'off' : /слаб|доро|устал/i.test(a.decision) ? 'warn' : /жд[её]м|запустили/i.test(a.decision) ? 'wait' : 'ok';
  const steps = [['Увидели', a.reach], ['Смотрели ролик', a.views], ['Досмотрели', a.thru], ['Нажали кнопку', a.clicks], ['Написали', a.people]].filter(([, n]) => n != null);
  const clicks = a.clicks != null, deals = a.deals != null;
  const pic = a.cover && <img src={a.cover} alt="" />;
  return (
    <article className="ads-card ads-ad">
      <div className="ads-ad-top">
        {a.url ? <a className="ads-pic" href={a.url} target="_blank" rel="noopener noreferrer" aria-label={`Смотреть ${a.title} в Instagram`}>{pic}<span>Смотреть</span></a> : pic && <div className="ads-pic">{pic}</div>}
        <div>
          <h3><i style={{ background: color }} />{a.title}</h3>
          <p className={`ads-verdict is-${tone}`}>{a.decision}</p>
          <p className="ads-muted">{a.about}</p>
        </div>
      </div>
      <div className="ads-nums">
        <div><b>{int(a.people)}</b><span>написали</span></div>
        <div><b>{usd(a.spent)}</b><span>потратили</span></div>
        <div><b>{usd(a.cost)}</b><span>стоил один</span></div>
        {bitrix && <div className="is-bitrix"><b>{deals ? int(a.deals) : 'не видно'}</b><span>попал в Битрикс</span></div>}
      </div>
      {bitrix && <p className="ads-sold">{a.sales ? <>Купили {int(a.sales.sold)}: <b>{som(a.sales)}</b></> : 'Продажи не видно'}</p>}
      {a.advice && <p>{a.advice}</p>}
      <Fold title="Подробнее">
        {a.closed != null && <p>Из попавших в Битрикс: закрыты без продажи {a.closed}, в работе {a.open}.</p>}
        {a.unseen > 0 && <p>Не видно в Битриксе: {a.unseen}{a.maybe ? `. Часть из них может быть среди ${a.maybe} сделок, где не понять, какой ролик` : ''}.</p>}
        {a.fullDays > 0 && <p>Дешевле $1 за человека: {a.cheapDays} из {a.fullDays} дней.</p>}
        {a.reach > 0 && steps.length > 2 && <div className="ads-bars">{steps.map(([t, n]) => <div key={t}><span>{t}</span><i><u style={{ width: `${Math.max(1.5, n / a.reach * 100)}%`, background: color }} /></i><b>{int(n)}</b></div>)}</div>}
        <table className="ads-table ads-table--days">
          <thead><tr><th>День</th>{clicks && <th>Нажали</th>}<th>Напи&shy;сали</th>{deals && <th className="is-bitrix">Попал в Битрикс</th>}<th>Потра&shy;тили</th><th>Один стоил</th></tr></thead>
          <tbody>{a.days.map(d => <tr key={d.date}><td>{dm(d.date)}{!d.done && <small>идёт</small>}</td>{clicks && <td>{int(d.clicks)}</td>}<td>{int(d.people)}</td>{deals && <td className="is-bitrix">{int(d.deals)}</td>}<td>{usd(d.spent)}</td><td>{usd(d.cost)}</td></tr>)}</tbody>
        </table>
      </Fold>
    </article>
  );
}
