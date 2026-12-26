import { useState, useRef, useEffect } from 'react';
import { usd, int, dm, day } from './adReportFormat';

// Цвет держится за роликом: порядок по номеру, новые ролики встают в конец. Дальше восьми — серый.
const COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const colorOf = (names, ad) => COLORS[names.indexOf(ad)] || '#94a3b8';

const MODES = [
  { key: 'people', label: 'Написали', title: 'Сколько человек написали по дням', fmt: int },
  { key: 'spent',  label: 'Потратили', title: 'Сколько потратили по дням', fmt: usd },
  { key: 'cost',   label: 'Один стоил', title: 'Сколько стоил один написавший', fmt: usd },
];
/** Шаг оси: круглое число, чтобы делений было не больше пяти. Людей считаем целыми. */
const nice = (max, whole) => { const p = 10 ** Math.floor(Math.log10(max)); return [.1, .2, .25, .5, 1, 2, 2.5].map(k => +(k * p).toFixed(4)).find(v => v * 5 >= max && (!whole || v % 1 === 0)); };
const allDays = list => { const out = []; for (let t = Date.parse(list[0]); t <= Date.parse(list.at(-1)); t += 864e5) out.push(new Date(t).toISOString().slice(0, 10)); return out; };

/** Один график на три вопроса. День под пальцем или мышью расписан строкой ниже. */
export default function AdReportChart({ ads, names, tag }) {
  const box = useRef(null);
  const [W, setW]       = useState(340);
  const [mode, setMode] = useState(MODES[0]);
  const [at, setAt]     = useState(null);
  useEffect(() => {
    const fit = () => setW(box.current?.clientWidth || 340);
    fit();
    const ro = new ResizeObserver(fit); ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const list = names.map(n => ads.find(a => a.ad === n)).filter(a => a.days.length);
  const dates = allDays(list.flatMap(a => a.days.map(d => d.date)).sort());
  const val = (a, date) => a.days.find(d => d.date === date)?.[mode.key] ?? null;
  const cost = mode.key === 'cost';
  const totals = dates.map(d => list.reduce((s, a) => s + (val(a, d) || 0), 0));
  const top = cost ? Math.max(1.2, ...list.flatMap(a => a.days.map(d => d.cost || 0))) : Math.max(1, ...totals);
  const step = nice(top, mode.key === 'people'), ticks = []; for (let v = 0; v < top * 1.02 + step; v += step) { ticks.push(v); if (v >= top) break; }

  const H = 210, L = 36, R = 14, T = 18, B = 24;
  const slot = (W - L - R) / dates.length, bar = Math.min(24, slot * 0.7);
  const x = i => L + slot * (i + 0.5), y = v => H - B - (v / ticks.at(-1)) * (H - B - T);
  const every = Math.ceil(34 / slot);
  const shown = at ?? dates.length - 1;

  const cols = !cost && dates.map((d, i) => {
    let sum = 0;
    return <g key={d}>{list.map(a => {
      const v = val(a, d); if (!v) return null;
      const y0 = y(sum); sum += v; const h = y0 - y(sum);
      return <rect key={a.ad} x={x(i) - bar / 2} y={y(sum)} width={bar} height={Math.max(0.5, h - (h > 4 ? 1.5 : 0))} rx={h > 5 ? 2 : 0} fill={colorOf(names, a.ad)} opacity={a.days.find(q => q.date === d).done ? 1 : 0.55} />;
    })}{mode.key === 'people' && sum > 0 && slot >= 18 && <text x={x(i)} y={y(sum) - 5} textAnchor="middle" className="ads-cap">{sum}</text>}</g>;
  });
  const lines = cost && list.map(a => {
    const c = colorOf(names, a.ad), pts = dates.map((d, i) => { const v = val(a, d); return v == null ? null : [x(i), y(v)]; });
    const path = pts.map((p, i) => p && `${pts[i - 1] ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).filter(Boolean).join('');
    return <g key={a.ad}><path d={path} fill="none" stroke={c} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />{pts.map((p, i) => p && <circle key={i} cx={p[0]} cy={p[1]} r="4" fill={c} stroke="#fff" strokeWidth="1.5" />)}</g>;
  });

  const move = e => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(dates.length - 1, Math.floor(((e.clientX - r.left) / r.width * W - L) / slot)))); };
  const said = list.map(a => ({ a, v: val(a, dates[shown]) })).filter(q => q.v != null);
  return (
    <section className="ads-card">
      <h2>График по дням{tag}</h2>
      <div className="ads-tabs ads-tabs--small">{MODES.map(m => <button key={m.key} aria-selected={m === mode} onClick={() => setMode(m)}>{m.label}</button>)}</div>
      <div ref={box}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} fontSize="11.5" role="img" aria-label={mode.title} onPointerMove={move} onPointerDown={move}>
          {ticks.map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="#e8ecf0" /><text x={L - 6} y={y(v) + 4} textAnchor="end">{mode.key === 'people' ? v : `$${+v.toFixed(2)}`}</text></g>)}
          <rect x={x(shown) - slot / 2} y={T} width={slot} height={H - T - B} fill="#64748b" opacity=".09" />
          {cost && <><line x1={L} x2={W - R} y1={y(1)} y2={y(1)} stroke="#64748b" strokeWidth="1.5" strokeDasharray="6 4" /><text x={W - R} y={y(1) - 5} textAnchor="end">цель $1</text></>}
          {cols}{lines}
          {dates.map((d, i) => (dates.length - 1 - i) % every === 0 && <text key={d} x={x(i)} y={H - 7} textAnchor="middle">{dm(d)}</text>)}
        </svg>
      </div>
      <div className="ads-said"><b>{day(dates[shown])}{!cost && `: ${mode.fmt(+totals[shown].toFixed(2))}`}</b>
        {said.length ? said.map(({ a, v }) => <span key={a.ad}><i style={{ background: colorOf(names, a.ad) }} />{a.ad} <b>{mode.fmt(v)}</b></span>) : <span>{cost ? 'никто не написал' : 'реклама не шла'}</span>}</div>
      <div className="ads-legend">{list.map(a => <span key={a.ad}><i style={{ background: colorOf(names, a.ad) }} />{a.ad}</span>)}</div>
    </section>
  );
}
