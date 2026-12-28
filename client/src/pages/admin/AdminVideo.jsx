import { useState, useEffect, useMemo, useRef, useCallback, memo, Fragment } from 'react';
import { adminVideoList, adminVideoDays, adminVideoTick } from '../../api';
import { errorText } from './stockUpload';
import './SortPage.css';
import './VideoPage.css';

// Видео: таблица. Слева товары Маткасыма по сетам, справа дни месяца. В ячейке галочка — в этот день сняли видео,
// или кружок — план снять в этот день. Что ставить, выбирают переключателем сверху.
// Ничего не считаем: галочки смотрят сами. Открыт всем ролям админки, цен здесь нет. Правила — server/lib/videoChecklist.js.

const SAVED = 'video_filters';
const REFRESH = 45_000;
const WEEK = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
const brandName = key => key.replace('matkasym-', '').toUpperCase();
const pad = n => String(n).padStart(2, '0');
const shift = (month, by) => { const [y, m] = month.split('-').map(Number), d = new Date(Date.UTC(y, m - 1 + by, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
const monthName = month => { const [y, m] = month.split('-').map(Number); const s = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('ru', { month: 'long', year: 'numeric', timeZone: 'UTC' }); return s[0].toUpperCase() + s.slice(1).replace(' г.', ''); };
const daysIn = month => { const [y, m] = month.split('-').map(Number), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => { const day = `${month}-${pad(i + 1)}`; return { day, n: i + 1, w: new Date(`${day}T00:00:00Z`).getUTCDay() }; }); };
const saved = () => { try { return { brand: '', mode: 'shot', ...JSON.parse(localStorage.getItem(SAVED)) }; } catch { return { brand: '', mode: 'shot' }; } };
const date = day => day.split('-').reverse().join('.');

export default function AdminVideo() {
  const [data, setData]   = useState(null);     // { today, brands, products }
  const [month, setMonth] = useState('');
  const [ticks, setTicks] = useState({});       // id → { day → { by, mine, old } }
  const [f, setF]         = useState(saved);
  const [search, setSearch] = useState('');
  const [busy, setBusy]   = useState(() => new Set());   // 'id|day'
  const [error, setError] = useState('');
  const [bad, setBad]     = useState('');
  const wrap = useRef(null);
  const writing = useRef(0);
  const shown = useRef('');   // месяц на экране: ответ по прошлому месяцу не должен лечь поверх

  const load = useCallback(() => {
    setError('');
    adminVideoList().then(({ data: d }) => { setData(d); setMonth(m => m || d.today.slice(0, 7)); })
      .catch(e => setError(errorText(e, 'Не удалось загрузить список. Проверьте интернет.')));
  }, []);
  useEffect(load, [load]);

  const loadDays = useCallback((m, quiet) => {
    if (!m) return;
    const at = writing.current;
    shown.current = m;
    adminVideoDays(m).then(r => { if (shown.current === m && (!quiet || at === writing.current)) setTicks(r.data); })
      .catch(e => { if (!quiet) setBad(errorText(e, 'Не удалось загрузить галочки')); });
  }, []);
  useEffect(() => { setTicks({}); loadDays(month); }, [month, loadDays]);
  // Чужие галочки подтягиваем сами
  useEffect(() => {
    const refresh = () => { if (!document.hidden && !busy.size) loadDays(month, true); };
    const t = setInterval(refresh, REFRESH);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', refresh); };
  }, [month, busy, loadDays]);

  const change = next => setF(old => {
    const v = { ...old, ...next };
    try { localStorage.setItem(SAVED, JSON.stringify(v)); } catch { /* фильтр просто не запомнится */ }
    return v;
  });

  const brands = data?.brands || [];
  const brand = brands.some(b => b.key === f.brand) ? f.brand : '';
  const words = useMemo(() => norm(search).split(/\s+/).filter(Boolean), [search]);
  // Товар стоит в первом сете выбранного направления; сеты — в порядке каталога
  const groups = useMemo(() => {
    if (!data) return [];
    const order = new Map(), label = new Map();
    brands.forEach((b, i) => b.sets.forEach((s, j) => { order.set(s.key, i * 1000 + j); label.set(s.key, s.label); }));
    const by = new Map();
    data.products.forEach(p => {
      if (brand && p.brand !== brand && !p.sets.some(s => s.startsWith(`${brand}::`))) return;
      if (words.length && !words.every(w => norm(`${p.name} ${p.sku}`).includes(w))) return;
      const k = p.sets.find(s => !brand || s.startsWith(`${brand}::`)) || '';
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(p);
    });
    return [...by.entries()]
      .map(([k, list]) => ({ key: k, label: label.get(k) || 'Без сета', brand: k ? k.split('::')[0] : list[0].brand, list: list.sort((a, b) => a.name.localeCompare(b.name, 'ru')) }))
      .sort((a, b) => (order.get(a.key) ?? 1e6) - (order.get(b.key) ?? 1e6));
  }, [data, brands, brand, words]);
  const cols = useMemo(() => (month ? daysIn(month) : []), [month]);
  const today = data?.today || '';

  // Открыли месяц — показываем сегодняшний день
  useEffect(() => {
    const el = wrap.current?.querySelector('th.is-today');
    if (el && wrap.current) wrap.current.scrollLeft = Math.max(0, el.offsetLeft - wrap.current.clientWidth / 2);
  }, [month, data]);

  const toggle = useCallback(async (p, day, was, kind) => {
    const key = `${p.id}|${day}`;
    if (was?.old) return;
    const same = !!was && !!was.plan === (kind === 'plan');
    const done = !same;
    const what = was?.plan ? 'план' : 'галочку';
    if (was && !was.mine && !window.confirm(`${same ? 'Убрать' : 'Заменить'} ${what}?\n${p.name}\n${date(day)}${was.by ? `, поставил(а): ${was.by}` : ''}`)) return;
    writing.current++;
    setBad('');
    setBusy(s => new Set(s).add(key));
    const put = v => setTicks(t => { const row = { ...(t[p.id] || {}) }; if (v) row[day] = v; else delete row[day]; return { ...t, [p.id]: row }; });
    put(done ? { by: '', mine: true, ...(kind === 'plan' ? { plan: true } : {}) } : null);
    try {
      const { data: r } = await adminVideoTick(p.id, day, kind, done);
      put(r.tick);
    } catch (e) {
      put(was || null);
      setBad(`${p.name}: ${errorText(e, 'не сохранилось. Проверьте интернет и нажмите ещё раз.')}`);
    } finally {
      writing.current++;
      setBusy(s => { const n = new Set(s); n.delete(key); return n; });
    }
  }, []);

  if (!data) return error
    ? <div className="feed-card">{error} <button type="button" className="feed-btn" onClick={load}>Повторить</button></div>
    : <div className="feed-note">Загружаю…</div>;

  return (
    <div className="vt-page">
      <h1 className="admin-page-title">Видео</h1>
      <div className="vt-bar">
        <div className="video-brands">
          {[{ key: '', name: 'Все' }, ...brands.map(b => ({ key: b.key, name: brandName(b.key) }))].map(b => (
            <button key={b.key} type="button" aria-pressed={brand === b.key} className={`sort-chip ${brand === b.key ? 'is-on' : ''}`} onClick={() => change({ brand: b.key })}>{b.name}</button>
          ))}
        </div>
        <div className="vt-month">
          <button type="button" aria-label="Прошлый месяц" onClick={() => setMonth(m => shift(m, -1))}>‹</button>
          <b>{month && monthName(month)}</b>
          <button type="button" aria-label="Следующий месяц" disabled={!month || month >= shift(today.slice(0, 7), 12)} onClick={() => setMonth(m => shift(m, 1))}>›</button>
        </div>
        <div className="vt-mode" role="radiogroup" aria-label="Что ставить в ячейку">
          {[['shot', 'Снято', 'Галочка: в этот день сняли видео'], ['plan', 'План', 'Кружок: в этот день планируем снять']].map(([k, text, hint]) => (
            <button key={k} type="button" role="radio" aria-checked={f.mode === k} title={hint} className={f.mode === k ? 'is-on' : ''} onClick={() => change({ mode: k })}>
              <i className={`vt-mark vt-mark-${k}`} aria-hidden="true">{k === 'shot' && <svg viewBox="0 0 24 24"><path d="M5 12.5l4.6 4.6L19 7.5" /></svg>}</i>{text}
            </button>
          ))}
        </div>
        <input className="sort-search vt-search" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Название или артикул" aria-label="Поиск по названию или артикулу" />
      </div>
      <div className="vt-legend">
        {f.mode === 'plan' ? 'Ставите кружки «План» — можно и на будущие дни.' : 'Ставите галочки «Снято».'} Нажмите на свой знак ещё раз, чтобы убрать. Светлая галочка — прежняя отметка.
      </div>
      {bad && <div className="vt-bad" role="alert">{bad}</div>}

      {!groups.length ? <div className="feed-card">{words.length ? 'Ничего не нашлось' : 'Товаров нет'}</div> : (
        <div className="vt-wrap" ref={wrap}>
          <table className="vt">
            <thead>
              <tr>
                <th className="vt-name">Товар</th>
                {cols.map(c => (
                  <th key={c.day} className={`${c.day === today ? 'is-today' : ''} ${c.w === 0 || c.w === 6 ? 'is-off' : ''}`}>
                    <b>{c.n}</b><span>{WEEK[c.w]}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map(g => (
                <Fragment key={g.key || g.brand}>
                  <tr className="vt-set">
                    <th className="vt-name">{g.label}{!brand && <i> · {brandName(g.brand)}</i>}</th>
                    <td colSpan={cols.length} />
                  </tr>
                  {g.list.map(p => <Row key={p.id} p={p} cols={cols} today={today} mode={f.mode} row={ticks[p.id]} busy={busy} onTick={toggle} />)}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const Row = memo(function Row({ p, cols, today, mode, row, busy, onTick }) {
  return (
    <tr>
      <th className="vt-name" title={p.name}>
        <span>{p.name}</span>
        {p.sku && <small>{p.sku}</small>}
      </th>
      {cols.map(c => {
        const x = row?.[c.day], wait = busy.has(`${p.id}|${c.day}`), later = c.day > today && mode !== 'plan';
        return (
          <td key={c.day} className={`${c.day === today ? 'is-today' : ''} ${c.w === 0 || c.w === 6 ? 'is-off' : ''}`}>
            <button type="button" role="checkbox" aria-checked={!!x && !!x.plan === (mode === 'plan')} disabled={later || wait || x?.old}
              className={x ? (x.old ? 'is-old' : x.plan ? 'is-plan' : 'is-on') : ''}
              aria-label={`${p.name}, ${c.n}: ${x ? (x.plan ? 'план' : 'снято') : 'пусто'}`}
              title={x ? `${x.old ? 'Прежняя отметка' : x.plan ? 'План' : 'Снято'}${x.by ? `: ${x.by}` : x.old ? '' : ': вы'}` : later ? 'День ещё не наступил — сюда можно поставить только план' : mode === 'plan' ? 'Запланировать на этот день' : 'Отметить: снято в этот день'}
              onClick={() => onTick(p, c.day, x, mode)}>
              {x && !x.plan && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.6 4.6L19 7.5" /></svg>}
              {x?.plan && <i className="vt-mark vt-mark-plan" aria-hidden="true" />}
            </button>
          </td>
        );
      })}
    </tr>
  );
}, (a, b) => a.row === b.row && a.cols === b.cols && a.today === b.today && a.mode === b.mode && a.p === b.p && a.onTick === b.onTick
  && a.cols.every(c => a.busy.has(`${a.p.id}|${c.day}`) === b.busy.has(`${b.p.id}|${c.day}`)));
