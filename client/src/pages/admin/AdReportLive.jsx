import { useState } from 'react';
import { adminAdReportPick } from '../../api';
import { usd, int, day, stamp, bishkek } from './adReportFormat';

const time = at => (bishkek(at).slice(0, 10) === bishkek(Date.now()).slice(0, 10) ? `в ${stamp(at).split(', ')[1]}` : stamp(at));

/** Когда цифры обновились. Источник молчит — говорим прямо, с какого времени стоят прошлые. */
export function Fresh({ live }) {
  const late = [['Битрикс', live.bitrix], ['Meta', live.meta]].filter(([, s]) => s.late);
  if (late.length) return <p className="ads-fresh is-late" role="status"><i />{late.map(([name, s]) => `${name} не отвечает, его цифры ${stamp(s.at)}.`).join(' ')} Как только ответит, всё обновится само.</p>;
  return <p className="ads-fresh" role="status"><i />Обновляется само. Сделки проверены {time(live.bitrix.at)}, расход {time(live.meta.at)}.</p>;
}

const WHOSE = [['S', 'SHAAR'], ['K', 'KYZMAT'], ['H', 'HOME'], ['X', 'Не показывать']];
/** Запустили новую рекламу, а чья она, по ней не видно. Пока не выбрали, на страницу она не попадает. */
export function NewAds({ list, onDone }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pick = async (id, to) => {
    setBusy(true); setError('');
    try { onDone((await adminAdReportPick(id, to)).data); } catch (e) { setError(e?.response?.data?.error || 'Не получилось. Попробуйте ещё раз.'); } finally { setBusy(false); }
  };
  return (
    <section className="ads-card ads-ask">
      <h2>Новая реклама: чья она?</h2>
      <p className="ads-muted">Пока не выберете, в цифры она не входит.</p>
      {error && <div className="ads-error">{error}</div>}
      {list.map(a => (
        <div key={a.id} className="ads-pick">
          <b>{a.name}</b>
          <div className="ads-muted">С {day(a.first)}: потратили {usd(a.spent)}, написали {int(a.people)}</div>
          <div className="ads-row">{WHOSE.map(([to, label]) => <button key={to} className="ads-btn" disabled={busy} onClick={() => pick(a.id, to)}>{label}</button>)}</div>
        </div>
      ))}
    </section>
  );
}

/** Только владельцу: какой ключ принят, а какого не хватает. Самих ключей сервер не отдаёт. */
export function Sources({ live, children }) {
  const s = live.setup, k = s.keys, wait = 'Ещё не проверен', all = k && k.site.ok && k.deals.ok && k.spend.ok;
  const work = (src, x) => x.error || (x.left > 0 ? `Читаю чаты, осталось ${int(x.left)}` : src.at ? `Проверено ${time(src.at)}` : '');
  const row = (name, key, more) => <tr><td><i className={`ads-dot${key?.ok ? ' is-ok' : ''}`} />{name}</td><td>{key?.text || wait}{key?.ok && more && <small>{more}</small>}</td></tr>;
  return (
    <details className="ads-fold ads-card" open={!all}>
      <summary>{all ? 'Откуда берутся цифры' : 'Ключи для автообновления'}</summary>
      <div>
        <table className="ads-table ads-sources"><tbody>
          {row('Битрикс, «Заявки сайта»', k?.site)}
          {row('Битрикс, «Реклама»', k?.deals, work(live.bitrix, s.bitrix))}
          {row('Meta, расход', k?.spend, work(live.meta, s.meta))}
          {s.rate && <tr><td><i className={`ads-dot${s.rate.error ? '' : ' is-ok'}`} />Курс доллара</td><td>{s.rate.rate ? `${String(s.rate.rate).replace('.', ',')} сом на ${day(s.rate.date)}` : s.rate.error}</td></tr>}
        </tbody></table>
        {k && !k.site.ok && <p className="ads-muted">Пока ключа «Заявки сайта» нет, заявки уходят в Битрикс по прежнему ключу. Удалять его рано.</p>}
        {k && <p className="ads-muted">Ключи проверены {time(k.at)}. Сами значения здесь не показываются.</p>}
        {[...s.bitrix.notes, ...s.meta.notes].map(n => <p key={n} className="ads-muted">{n}</p>)}
        {children}
      </div>
    </details>
  );
}
