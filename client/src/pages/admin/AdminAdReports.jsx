import { useState, useEffect, useCallback, useRef } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { AD_REPORT_ROLES, canSendAdReport } from '../../constants/roles';
import { adminAdReports, adminAdReportSend, adminAdReportLive } from '../../api';
import AdReportMonth from './AdReportMonth';
import AdReportDays from './AdReportDays';
import { Fresh, NewAds, Sources } from './AdReportLive';
import { pickMonth } from './adReportPeriod.mjs';
import { usd, int, day, stamp, bishkek } from './adReportFormat';
import './AdReports.css';

// «Реклама»: отчёты SHAAR, KYZMAT и HOME. Видят владелец и дизайнер, загружает только владелец: это проверяет сервер.
// Цифр в коде нет. Сайт сам берёт их из Битрикса и Meta (server/lib/adSync), а пока это не включено, показывает
// последний загруженный файл. Считает в обоих случаях server/lib/adReports.js.
const ASK = 45e3;   // раз в столько спрашиваем, нет ли новых цифр

export default function AdminAdReports() {
  const { user } = useAuth();
  if (!AD_REPORT_ROLES.includes(user?.role)) return <Navigate to="/admin" replace />;
  return <Page canSend={canSendAdReport(user.role)} />;
}

function Page({ canSend }) {
  const [list, setList]   = useState(null);
  const [error, setError] = useState('');
  const [live, setLive]   = useState(null);
  const [params, setParams] = useSearchParams();
  const shown = useRef('');                          // какие цифры сейчас на экране

  const load = useCallback(() => adminAdReports()
    .then(r => { setList(r.data); setError(''); })
    .catch(() => setError('Не удалось загрузить отчёты. Обновите страницу.')), []);
  // Свежие цифры подтягиваем сами. Пока вкладка не на экране, не спрашиваем: вернулись — спросим сразу
  const ask = useCallback(() => {
    if (document.hidden) return;
    adminAdReportLive().then(({ data }) => {
      setLive(data);
      const v = `${data.on} ${JSON.stringify(data.v)}`;
      if (shown.current && shown.current !== v) load();
      shown.current = v;
    }).catch(() => {});                               // сеть моргнула — на экране остаются прошлые цифры и их время
  }, [load]);
  useEffect(() => {
    load(); ask();
    const t = setInterval(ask, ASK);
    document.addEventListener('visibilitychange', ask);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', ask); };
  }, [load, ask]);

  const now = list?.find(r => r.brand === params.get('report')) || list?.[0];
  // Выбранный месяц остаётся при переходе между вкладками
  const go = change => setParams(was => { const p = new URLSearchParams(was); for (const [k, x] of Object.entries(change)) p.set(k, x); return p; }, { replace: true });
  const pick = brand => go({ report: brand });
  const upload = <Upload onDone={brand => { if (brand) pick(brand); load(); ask(); }} />;
  // Цифры не менялись, а проверены только что: время показываем последнее
  const asOf = r => (r.auto && live?.on ? [live.bitrix.at, live.meta.at].filter(Boolean).sort()[0] || r.asOf : r.asOf);
  const today = bishkek(Date.now()).slice(0, 10);

  return (
    <div className="ads-page">
      <div className="ads-top">
        <h1 className="admin-page-title">Реклама</h1>
        {canSend && !live?.on && upload}
      </div>
      {live?.on && <Fresh live={live} />}
      {canSend && live?.setup?.fresh.length > 0 && <NewAds list={live.setup.fresh} onDone={data => { setLive(data); load(); }} />}
      {error && <div className="ads-error">{error}</div>}
      {!list && !error && <p className="ads-muted">Загружаю…</p>}
      {list && <>
        <div className="ads-tabs" role="tablist">
          {list.map(r => <button key={r.brand} role="tab" aria-selected={r === now} onClick={() => pick(r.brand)}>{r.label}</button>)}
        </div>
        {now.view ? <Brand key={now.brand} r={{ ...now, asOf: asOf(now) }} asked={params.get('month')} today={today} onMonth={month => go({ month })} />
          : <div className="ads-card ads-empty"><b>Отчёт {now.label} готовится</b><span>Он появится здесь, когда загрузят цифры.</span></div>}
      </>}
      {canSend && live?.setup && <Sources live={live}>{live.on && upload}</Sources>}
    </div>
  );
}

/** Месяц: шесть цифр, где теряются клиенты и дни с роликами. Больше на странице ничего нет. */
function Brand({ r, asked, today, onMonth }) {
  const months = r.view.months, m = pickMonth(months, asked, today);
  if (!m) return <div className="ads-card ads-empty"><b>Цифр по месяцам ещё нет</b></div>;
  return <>
    <AdReportMonth asOf={r.asOf} auto={r.auto} months={months} m={m} onPick={onMonth} />
    <AdReportDays key={m.month} days={m.days} ads={r.view.ads} />
    <Won label={r.label} month={m.month} won={r.view.won} />
  </>;
}

/** Все успешные сделки направления за месяц, не только с рекламы: одной строкой, чтобы было с чем сравнить. */
function Won({ label, month, won }) {
  const rows = (won || []).filter(d => d.date.startsWith(month)), add = k => rows.reduce((s, d) => s + (d[k] || 0), 0);
  if (!rows.length) return null;
  return <p className="ads-muted ads-allsales">Все продажи {label} за месяц, с рекламы и без неё: <b>{int(Math.round(add('som')))}&nbsp;сом</b>, сделок {int(add('sold'))}{add('noSum') > 0 && `, у ${add('noSum')} сумма не заполнена`}.</p>;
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
  const rows = c && !c.rules && [['Потратили', 'spent', usd], ['Написали', 'people', int], ['Попал в Битрикс', 'deals', int]];
  return <>
    <button className="ads-btn" disabled={busy} onClick={() => input.current.click()}>{busy ? 'Проверяю…' : 'Обновить цифры'}</button>
    <input ref={input} type="file" accept=".json,application/json" hidden onChange={choose} />
    {error && <div className="ads-error ads-wide">{error}</div>}
    {c?.rules && (
      <div className="ads-card ads-wide">
        <h2>Правила рекламы</h2>
        <p>Считать с {day(c.since)}. Объявлений: {c.ads}, постов: {c.posts}, фраз: {c.texts}. {c.live ? 'Автообновление включится.' : 'Страница пока останется на загруженных цифрах.'}</p>
        <div className="ads-row">
          <button className="ads-btn ads-btn--main" disabled={busy} onClick={() => send(file.text, false)}>Сохранить</button>
          <button className="ads-btn" disabled={busy} onClick={() => setFile(null)}>Отмена</button>
        </div>
      </div>
    )}
    {c && !c.rules && (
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
