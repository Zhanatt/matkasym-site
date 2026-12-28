import { useState, useEffect, useCallback, useRef } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { AD_REPORT_ROLES, canSendAdReport } from '../../constants/roles';
import { adminAdReports, adminAdReportSend, adminAdReportLive } from '../../api';
import AdReportChart, { colorOf } from './AdReportChart';
import AdReportPeriod from './AdReportPeriod';
import AdReportMonth from './AdReportMonth';
import { Fresh, NewAds, Sources } from './AdReportLive';
import { readPeriod, countPeriod, countWon, pickMonth } from './adReportPeriod.mjs';
import { usd, int, som, dm, day, stamp, bishkek } from './adReportFormat';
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
  // Выбранная дата остаётся при переходе между вкладками
  const go = change => setParams(was => { const p = new URLSearchParams(was); for (const [k, x] of Object.entries(change)) x === 'all' ? p.delete(k) : p.set(k, x); return p; }, { replace: true });
  const pick = brand => go({ report: brand });
  const upload = <Upload onDone={brand => { if (brand) pick(brand); load(); ask(); }} />;
  // Цифры не менялись, а проверены только что: время показываем последнее
  const asOf = r => (r.auto && live?.on ? [live.bitrix.at, live.meta.at].filter(Boolean).sort()[0] || r.asOf : r.asOf);
  const today = bishkek(Date.now()).slice(0, 10), period = readPeriod(params.get('period'), today);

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
        {now.view ? <Brand key={now.brand} r={{ ...now, asOf: asOf(now) }} asked={params.get('month')} today={today} period={period} open={params.has('period')} go={go} />
          : <div className="ads-card ads-empty"><b>Отчёт {now.label} готовится</b><span>Он появится здесь, когда загрузят цифры.</span></div>}
      </>}
      {canSend && live?.setup && <Sources live={live}>{live.on && upload}</Sources>}
    </div>
  );
}

/** Сверху месяц, шесть цифр и путь клиента. Дни, ролики и остальное — под «Подробнее». */
function Brand({ r, asked, today, period, open, go }) {
  const months = r.view.months, m = pickMonth(months, asked, today);
  return <>
    {m && <AdReportMonth label={r.label} asOf={r.asOf} auto={r.auto} months={months} m={m} onPick={month => go({ month })} />}
    <details className="ads-all" open={open || !m}>
      <summary>Подробнее: по дням, ролики, все продажи</summary>
      <Report label={r.label} asOf={r.asOf} auto={r.auto} v={r.view} period={period} onPeriod={x => go({ period: x })} />
    </details>
  </>;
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

function Report({ label, asOf, auto, v, period, onPeriod }) {
  const now = countPeriod(v, period), t = now.total, all = period.key === 'all', whole = v.total;
  const on = now.ads.filter(x => x.a.active), off = now.ads.filter(x => !x.a.active);
  const won = countWon(v, period, bishkek(asOf).slice(0, 10));
  const names = v.ads.map(a => a.ad).sort();
  const tag = !all && <small className="ads-tag">за всё время</small>;       // эти блоки от даты не меняются
  const card = x => <Ad key={x.a.ad} {...x} all={all} color={colorOf(names, x.a.ad)} bitrix={whole.deals != null} />;
  return <>
  <AdReportPeriod label={label} asOf={asOf} v={v} period={period} days={now.days} empty={now.empty} onPick={onPeriod} />
    <div className="ads-report">
    {!now.empty && <>
      <div className={`ads-tiles${t.reach == null && t.clicks == null ? ' ads-tiles--4' : ''}`}>
        <Tile label="Потратили" value={usd(t.spent)} />
        <Tile label="Написали" value={int(t.people)} />
        <Tile label="Один написавший стоил" value={usd(t.cost)} note="цель: меньше $1" />
        {t.deals != null && <Tile blue label="Попал в Битрикс" value={int(t.deals)} note="с рекламы" />}
        {t.reach != null && <Tile label="Увидели рекламу" value={int(t.reach)} note={now.days.length > 1 ? 'сумма по дням' : 'человек'} />}
        {t.clicks != null && <Tile label="Нажали кнопку" value={int(t.clicks)} note="раз, в рекламе" />}
      </div>

      {whole.sales && (
        <div className="ads-card ads-sales">
          {t.sales ? <p><span>Продали с рекламы</span><b>{som(t.sales)}</b><small>купили {int(t.sales.sold)}</small></p> : <p><span>Продажи по дням ещё не загружены.</span></p>}
          {!all && t.sales && <p className="ads-muted">Продажу считаем в тот день, когда её отметили в Битриксе.</p>}
          {t.sales?.sold > 0 && <Fold title="По роликам">
            <table className="ads-table">
              <thead><tr><th /><th>Купили</th><th>Сумма</th></tr></thead>
              <tbody>
                {now.sales.map(s => <tr key={s.from}><td>{s.from}</td><td>{int(s.sold)}</td><td>{som(s)}</td></tr>)}
                <tr><td><b>Всего</b></td><td><b>{int(t.sales.sold)}</b></td><td><b>{som(t.sales)}</b></td></tr>
              </tbody>
            </table>
          </Fold>}
        </div>
      )}

      {won && <Won key={`won${period.from}${period.to}`} label={label} w={won} onPick={onPeriod} />}
      {now.days.length > 1 && <Days key={`${period.from}${period.to}`} days={now.days} total={t} onPick={onPeriod} />}
    </>}
    {now.empty && won && <Won label={label} w={won} onPick={onPeriod} />}

    {v.note && (
      <section className="ads-card ads-ask">
        <h2>Что нужно от вас{tag}</h2>
        {auto && <p className="ads-muted">Записано {day(v.note.date)}, само не обновляется.</p>}
        <ol className="ads-list">{v.note.ask.map(s => <li key={s}>{s}</li>)}</ol>
        <Fold title="Что делаем"><ul className="ads-list">{v.note.doing.map(s => <li key={s}>{s}</li>)}</ul></Fold>
      </section>
    )}

    <section className="ads-card">
      <h2>Все причины, почему теряются{tag}</h2>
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

    {!now.empty && <section>
      <h2 className="ads-h">Ролики</h2>
      {on.length > 0 && off.length > 0 && <Split s={now.split} />}
      {on.length ? <div className="ads-grid">{on.map(card)}</div> : all && <p className="ads-card">Сейчас ни один ролик {label} не крутится.</p>}
      {off.length > 0 && <Fold key={period.key} card open={!on.length || !all} title={`${all ? 'Выключенные ролики' : 'Сейчас выключены'} (${off.length})`}>
        <div className="ads-grid">{off.map(card)}</div>
      </Fold>}
      {!all && now.ads.length < v.ads.length && <p className="ads-muted ads-rest">Остальные ролики {period.from === period.to ? 'в этот день' : 'в эти дни'} не шли.</p>}
    </section>}

    <AdReportChart ads={v.ads} names={names} tag={tag} />

    {v.sources.all > 0 && <Fold card title={<>Попал в Битрикс: откуда пришли{tag}</>}>
      <p className="ads-muted">Новые сделки с {day(v.since)} по {day(v.dealsUntil)}, вместе с уже закрытыми.</p>
      <table className="ads-table"><tbody>
        {v.sources.ads.map(s => <tr key={s.from}><td>{s.from}</td><td>{int(s.deals)}</td></tr>)}
        <tr className="is-bitrix"><td>С рекламы</td><td><b>{int(whole.deals)}</b></td></tr>
        {v.sources.other.map(s => <tr key={s.from}><td>{s.from}</td><td>{int(s.deals)}</td></tr>)}
        <tr><td><b>Все новые сделки</b></td><td><b>{int(v.sources.all)}</b></td></tr>
      </tbody></table>
    </Fold>}

    {v.stages.list.length > 0 && <Fold card title={<>Сейчас в работе: {int(v.stages.total)}{!all && <small className="ads-tag">на {day(v.stages.date)}</small>}</>}>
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
        {whole.clicks != null && <li><b>Нажали кнопку:</b> сколько раз нажали кнопку в рекламе. Считает Meta.</li>}
        <li><b>Написали:</b> нажали кнопку и отправили нам сообщение. Считает Meta по дню сообщения.</li>
        {whole.deals != null && <li><b>Попал в Битрикс:</b> на клиента заведена сделка, и по его чату видно, что он пришёл с рекламы.</li>}
        {v.won && <li><b>Все продажи:</b> все успешные сделки {label}, откуда бы ни пришёл клиент. «Продали с рекламы» входят сюда же.</li>}
        {whole.sold != null && <li><b>Продали:</b> в сделке отмечена продажа, сумма взята из неё. Считаем в тот день, когда продажу отметили.</li>}
      </ul>
    </Fold>
    </div>
  </>;
}

const Tile = ({ label, value, note, blue }) => <div className={`ads-tile${blue ? ' is-bitrix' : ''}`}><span>{label}</span><b>{value}</b>{note && <small>{note}</small>}</div>;

/** Все успешные сделки направления, не только с рекламы: сумма за период и дни, когда продажи были. */
function Won({ label, w, onPick }) {
  const FIRST = 7, [open, setOpen] = useState(false);
  return (
    <section className="ads-card ads-sales ads-won">
      <p><span>Все продажи {label}</span><b>{som({ ...w, noSum: w.sold && w.noSum >= w.sold ? w.noSum : 0 })}</b><small>сделок {int(w.sold)}{w.noSum > 0 && w.noSum < w.sold && `, у ${w.noSum} сумма не заполнена`}</small></p>
      <p className="ads-muted">Все успешные сделки в Битриксе, с рекламы и без неё. {w.note}</p>
      {w.repeat > 0 && <p className="ads-warn">Из них {int(w.repeatSom)}&nbsp;сом похожи на автоповтор: Битрикс каждую ночь создаёт одинаковую сделку у одного клиента (всего {int(w.repeat)}).</p>}
      {w.days.length > 1 && <>
        <table className="ads-table">
          <thead><tr><th>День</th><th>Сделок</th><th>Сумма</th></tr></thead>
          <tbody>{w.days.slice(0, open ? undefined : FIRST).map(d => <tr key={d.date}><td><button className="ads-day" aria-label={`Показать ${day(d.date)}`} onClick={() => onPick(d.date)}>{dm(d.date)}</button></td><td>{int(d.sold)}</td><td>{som(d)}</td></tr>)}</tbody>
        </table>
        {w.days.length > FIRST && <button className="ads-more" onClick={() => setOpen(!open)}>{open ? 'Свернуть' : `Показать все дни (${w.days.length})`}</button>}
        <p className="ads-muted">В остальные дни продаж не отмечали.</p>
      </>}
    </section>
  );
}

/** Итог и дни под ним, новые сверху. День нажимается и становится выбранной датой. */
function Days({ days, total, onPick }) {
  const FIRST = 7, [open, setOpen] = useState(false);
  const bitrix = total.deals != null, sales = !!days[0].sales;
  const row = (name, d) => <><td>{name}</td><td>{usd(d.spent)}</td><td>{int(d.people)}</td>{bitrix && <td className="is-bitrix">{int(d.deals)}</td>}
    {sales && <td>{d.sales.sold ? <>{som(d.sales)}<small>купили {int(d.sales.sold)}</small></> : 0}</td>}</>;
  return (
    <section className="ads-card">
      <h2>По дням</h2>
      <table className="ads-table ads-table--days">
        <thead><tr><th>День</th><th>Потра&shy;тили</th><th>Напи&shy;сали</th>{bitrix && <th className="is-bitrix">Попал в Битрикс</th>}{sales && <th>Продали</th>}</tr></thead>
        <tbody>
          <tr className="ads-sum">{row('Всего', total)}</tr>
          {days.slice(0, open ? undefined : FIRST).map(d => <tr key={d.date}>{row(<button className="ads-day" aria-label={`Показать ${day(d.date)}`} onClick={() => onPick(d.date)}>{dm(d.date)}{d.open && <small>неполный</small>}</button>, d)}</tr>)}
        </tbody>
      </table>
      {days.length > FIRST && <button className="ads-more" onClick={() => setOpen(!open)}>{open ? 'Свернуть' : `Показать все дни (${days.length})`}</button>}
      {sales && <p className="ads-muted">«Написали» стоит в дне сообщения, «Продали» в дне, когда отметили продажу.</p>}
    </section>
  );
}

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

/** a — ролик за всё время, n — его цифры за выбранную дату. */
function Ad({ a, n, all, color, bitrix }) {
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
        <div><b>{int(n.people)}</b><span>написали</span></div>
        <div><b>{usd(n.spent)}</b><span>потратили</span></div>
        <div><b>{usd(n.cost)}</b><span>стоил один</span></div>
        {bitrix && <div className="is-bitrix"><b>{deals ? int(n.deals) : 'не видно'}</b><span>попал в Битрикс</span></div>}
      </div>
      {bitrix && <p className="ads-sold">{n.sales ? <>Купили {int(n.sales.sold)}: <b>{som(n.sales)}</b></> : 'Продажи не видно'}</p>}
      {a.advice && <p>{!all && <b>За всё время: </b>}{a.advice}</p>}
      <Fold title={all ? 'Подробнее' : 'Подробнее за всё время'}>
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
