import { useState, useEffect, useMemo, useRef, useCallback, Fragment } from 'react';
import { adminVideoList, adminVideoMarks, adminVideoMark, adminVideoHistory } from '../../api';
import { useAuth } from '../../context/AuthContext';
import SearchSelect from '../../components/SearchSelect';
import { useLazyItems } from '../../hooks/useLazyItems';
import { cloudinaryOpt } from '../../utils/drive';
import { colorKey, variantLabel } from '../../utils/variantKey';
import { errorText } from './stockUpload';
import VideoReport from './VideoReport';
import './StockFeed.css';
import './SortPage.css';
import './VideoPage.css';

// Видео: товары Маткасыма по сетам и крупная галочка «Снято». Отмечают с телефона, прямо на съёмке.
// Видео старше плана (по умолчанию 90 дней) снова в «Снять» с пометкой «Пора переснять». Рядом — отчёт по неделям.
// Открыт всем ролям админки, цен здесь нет. Правила и история — server/lib/videoChecklist.js.

const NO_PHOTO = '/logos/no-photo.png';
const SAVED = 'video_filters';
const REFRESH = 45_000;
const DAY = 864e5;
const SHOW = [['todo', 'Снять'], ['done', 'Снято'], ['all', 'Все']];
const START = { brand: '', set: '', show: 'todo', stock: false, view: 'list' };

const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
const brandName = b => b.key.replace('matkasym-', '').toUpperCase();
const day = d => {
  const x = new Date(d), year = x.getFullYear() !== new Date().getFullYear();
  return x.toLocaleDateString('ru', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
};
const time = d => new Date(d).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
const saved = () => { try { return { ...START, ...JSON.parse(localStorage.getItem(SAVED)) }; } catch { return START; } };
// fresh — видео есть и не старше плана, due — есть, но пора переснять (или дата не записана), todo — не снято
const stateOf = (m, every) => (!m?.done ? 'todo' : m.at && Date.now() - new Date(m.at) < every * DAY ? 'fresh' : 'due');

export default function AdminVideo() {
  const { user } = useAuth();
  const [data, setData]     = useState(null);        // { brands, products, plan }
  const [marks, setMarks]   = useState({});          // id → { done, by, at, mine, times }
  const [f, setF]           = useState(saved);
  const [search, setSearch] = useState('');
  const [busy, setBusy]     = useState(() => new Set());
  const [failed, setFailed] = useState({});          // id → текст ошибки
  const [fresh, setFresh]   = useState(() => new Set());   // отмечено сейчас: такую отметку убираем без вопроса
  const [open, setOpen]     = useState(null);        // { id, log } — история под строкой
  const [error, setError]   = useState('');
  const now = useRef(marks); now.current = marks;
  const writing = useRef(new Set());
  const edits = useRef(0);

  const load = useCallback(() => {
    setError('');
    return adminVideoList()
      .then(({ data: d }) => { setMarks(d.marks); now.current = d.marks; setData({ brands: d.brands, plan: d.plan, products: prepare(d) }); })
      .catch(e => setError(errorText(e, 'Не удалось загрузить список. Проверьте интернет.')));
  }, []);
  useEffect(() => { load(); }, [load]);

  // Чужие отметки подтягиваем сами. Пока пишется своя, ответ мог устареть — пропускаем его
  useEffect(() => {
    const refresh = () => {
      if (document.hidden || writing.current.size) return;
      const before = edits.current;
      adminVideoMarks().then(r => { if (before === edits.current && !writing.current.size) setMarks(r.data); }).catch(() => {});
    };
    const t = setInterval(refresh, REFRESH);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  const change = next => setF(old => {
    const v = { ...old, ...next };
    try { localStorage.setItem(SAVED, JSON.stringify(v)); } catch { /* без памяти браузера фильтр просто не запомнится */ }
    return v;
  });

  const all = data?.products || [];
  const every = data?.plan?.every || 90;
  const state = id => stateOf(marks[id], every);
  // Сет, которого больше нет, не должен прятать весь список
  const sets  = useMemo(() => (data?.brands || []).filter(b => !f.brand || b.key === f.brand).flatMap(b => b.sets.map(s => ({ ...s, brand: brandName(b) }))), [data, f.brand]);
  const brand = data?.brands.some(b => b.key === f.brand) ? f.brand : '';
  const set   = sets.some(s => s.key === f.set) ? f.set : '';

  const inBrand = useCallback((p, b) => !b || p.brand === b || p.sets.some(s => s.startsWith(`${b}::`)), []);
  // В каком сете товар стоит в списке: выбранный сет, иначе первый сет выбранного направления
  const home  = useCallback(p => set || p.sets.find(s => !brand || s.startsWith(`${brand}::`)) || p.sets[0] || '', [set, brand]);
  const order = useMemo(() => new Map((data?.brands || []).flatMap((b, i) => b.sets.map((s, j) => [s.key, i * 1000 + j]))), [data]);
  const pool  = useMemo(() => (f.stock ? all.filter(p => p.stock) : all), [all, f.stock]);
  const scope = useMemo(() => pool.filter(p => inBrand(p, brand) && (!set || p.sets.includes(set)))
    .map((p, i) => ({ p, i, at: order.get(home(p)) ?? 1e6 })).sort((a, b) => a.at - b.at || a.i - b.i).map(x => x.p), [pool, brand, set, inBrand, home, order]);
  const words = useMemo(() => norm(search).split(/\s+/).filter(Boolean), [search]);
  const found = useMemo(() => (words.length ? scope.filter(p => words.every(w => p.hay.includes(w))) : scope), [scope, words]);

  // Строка не уезжает из-под пальца: состав списка меняют только фильтры и поиск, а не отметки
  const rows = useMemo(() => found.filter(p => {
    if (f.show === 'all') return true;
    return (stateOf(now.current[p.id], every) === 'fresh') === (f.show === 'done');
  }), [found, f.show, every]);
  const { visible, sentinelRef, hasMore } = useLazyItems(rows, 40, null);

  const total = scope.length, done = scope.filter(p => state(p.id) === 'fresh').length, due = scope.filter(p => state(p.id) === 'due').length;
  const foundDone = found.filter(p => state(p.id) === 'fresh').length;
  const counts = { todo: found.length - foundDone, done: foundDone, all: found.length };
  const setOptions = useMemo(() => {
    const n = {};
    pool.forEach(p => p.sets.forEach(s => { n[s] = n[s] || [0, 0]; n[s][1]++; if (stateOf(marks[p.id], every) === 'fresh') n[s][0]++; }));
    return sets.filter(s => n[s.key]).map(s => ({ value: s.key, label: s.label, hint: `${brand ? '' : `${s.brand} · `}снято ${n[s.key][0]} из ${n[s.key][1]}` }));
  }, [sets, pool, marks, brand, every]);
  const setLabel = useMemo(() => new Map((data?.brands || []).flatMap(b => b.sets.map(s => [s.key, s.label]))), [data]);
  const brandOf  = useMemo(() => new Map((data?.brands || []).map(b => [b.key, brandName(b)])), [data]);
  const byColor  = useMemo(() => { const m = new Map(); all.forEach(p => m.set(p.color1, [...(m.get(p.color1) || []), p])); return m; }, [all]);
  // Счёт под заголовком сета — по тем же фильтрам и поиску, что и строки
  const perSet = useMemo(() => {
    const n = new Map();
    found.forEach(p => { const k = home(p), x = n.get(k) || { fresh: 0, due: 0, total: 0 }; x.total++; const s = stateOf(marks[p.id], every); if (s !== 'todo') x[s]++; n.set(k, x); });
    return n;
  }, [found, home, marks, every]);

  const save = async (ids, value) => {
    ids = ids.filter(id => !writing.current.has(id));
    if (!ids.length) return;
    const was = Object.fromEntries(ids.map(id => [id, marks[id]]));
    const put = next => setMarks(old => { const m = { ...old }; ids.forEach(id => { const v = next(id); if (v) m[id] = v; else delete m[id]; }); return m; });
    const lock = on => { ids.forEach(id => (on ? writing.current.add(id) : writing.current.delete(id))); setBusy(new Set(writing.current)); };
    edits.current++;
    lock(true);
    setFailed(old => { const x = { ...old }; ids.forEach(id => delete x[id]); return x; });
    put(id => (value ? { done: true, mine: true, by: '', at: new Date().toISOString(), times: (was[id]?.times || 0) + 1 } : was[id]));
    if (open && ids.includes(open.id)) setOpen(null);
    try {
      const { data: r } = await adminVideoMark(ids, value);
      put(id => r.marks[id]);
      setFresh(old => { const n = new Set(old); ids.forEach(id => (value && r.marks[id]?.mine ? n.add(id) : n.delete(id))); return n; });
    } catch (e) {
      put(id => was[id]);
      const text = errorText(e, 'Не сохранилось. Проверьте интернет и нажмите ещё раз.');
      setFailed(old => ({ ...old, ...Object.fromEntries(ids.map(id => [id, text])) }));
    } finally { edits.current++; lock(false); }
  };
  const toggle = p => {
    const m = marks[p.id];
    if (state(p.id) !== 'fresh') return save([p.id], true);
    const who = [m.by, m.at && day(m.at)].filter(Boolean).join(', ');
    const what = m.times > 1 ? 'Отменить последнюю съёмку? Останется прежняя, и товар снова попадёт в «Снять».' : 'Убрать отметку «Снято»?';
    if (!fresh.has(p.id) && !window.confirm(`${what}\n${p.name}${who ? `\nОтметка: ${who}` : ''}`)) return;
    save([p.id], false);
  };
  const showLog = id => {
    if (open?.id === id) return setOpen(null);
    setOpen({ id, log: null });
    adminVideoHistory(id).then(r => setOpen(o => (o?.id === id ? { id, log: r.data } : o)))
      .catch(() => setOpen(o => (o?.id === id ? { id, log: [], bad: true } : o)));
  };

  if (!data) return error
    ? <div className="feed-card">{error} <button type="button" className="feed-btn" onClick={load}>Повторить</button></div>
    : <div className="feed-note">Загружаю…</div>;

  const elsewhere = f.show !== 'all' && words.length > 0 && counts[f.show] === 0 && counts.all > 0;
  const report = f.view === 'report';

  return (
    <div className="video-page">
      <div className="video-head">
        <h1 className="admin-page-title">Видео</h1>
        <div className="video-count"><b>{done}</b> из {total} снято</div>
      </div>
      <div className="video-bar" role="img" aria-label={`Свежее видео: ${done} из ${total}`}><i style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
      {due > 0 && <div className="video-due-note">Ещё {due} — пора переснять: видео старше {every} дней</div>}

      <div className="video-tabs video-views" role="tablist">
        {[['list', 'Список'], ['report', 'Отчёт']].map(([k, text]) => (
          <button key={k} type="button" role="tab" aria-selected={f.view === k || (k === 'list' && !report)} onClick={() => change({ view: k })}>{text}</button>
        ))}
      </div>

      <div className="video-brands">
        {[{ key: '', name: 'Все' }, ...data.brands.map(b => ({ key: b.key, name: brandName(b) }))].map(b => (
          <button key={b.key} type="button" aria-pressed={brand === b.key} className={`sort-chip ${brand === b.key ? 'is-on' : ''}`} onClick={() => change({ brand: b.key, set: '' })}>{b.name}</button>
        ))}
      </div>

      {report ? <VideoReport brand={brand} canEdit={user?.role === 'owner'} onPlan={plan => setData(d => ({ ...d, plan }))} /> : <>
        <SearchSelect className="video-set" options={setOptions} value={set} onChange={v => change({ set: v })} emptyLabel="Все сеты" placeholder="Все сеты" />
        <input className="sort-search" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Название или артикул" aria-label="Поиск по названию или артикулу" />

        <div className="video-tabs" role="tablist">
          {SHOW.map(([k, text]) => (
            <button key={k} type="button" role="tab" aria-selected={f.show === k} onClick={() => change({ show: k })}>{text} <b>{counts[k]}</b></button>
          ))}
        </div>
        <label className="video-stock">
          <input type="checkbox" checked={f.stock} onChange={e => change({ stock: e.target.checked })} /> Только то, что есть в наличии
        </label>

        {!rows.length && (
          <div className="feed-card">
            {elsewhere
              ? <>{f.show === 'todo' ? 'Уже снято' : 'Ещё не снято'}: {counts.all}. <button type="button" className="feed-link" onClick={() => change({ show: 'all' })}>Показать</button></>
              : words.length ? 'Ничего не нашлось' : f.show === 'todo' && total ? '✅ Здесь всё снято' : f.show === 'done' && total ? 'Здесь пока ничего не снято' : 'Товаров нет'}
          </div>
        )}
        {visible.map((p, i) => {
          const m = marks[p.id], st = state(p.id), on = st === 'fresh';
          const mates = on && fresh.has(p.id) ? byColor.get(p.color1).filter(x => x.id !== p.id && state(x.id) !== 'fresh') : [];
          const where = home(p), prev = visible[i - 1];
          const head = (!prev || home(prev) !== where) && perSet.get(where);
          const due = st === 'due' && m.at ? new Date(new Date(m.at).getTime() + every * DAY) : null;
          return (
            <Fragment key={p.id}>
              {head && (
                <div className="video-set-head">
                  <span>{setLabel.get(where) || 'Без сета'}{!brand && where && <i> · {brandOf.get(where.split('::')[0]) || ''}</i>}</span>
                  <span className="video-set-count">снято {head.fresh} из {head.total}{head.due ? ` · переснять ${head.due}` : ''}</span>
                </div>
              )}
              <div className={`video-item ${on ? 'is-done' : ''} ${st === 'due' ? 'is-due' : ''}`}>
                <div className="video-row">
                  <img src={cloudinaryOpt(p.image || NO_PHOTO, 200)} alt="" loading="lazy" onError={e => { if (!e.target.src.endsWith(NO_PHOTO)) e.target.src = NO_PHOTO; }} />
                  <div className="video-text">
                    <span className="sort-name">{p.name}</span>
                    <span className="sort-where">{[p.sku, !p.stock && 'нет в наличии'].filter(Boolean).join(' · ')}</span>
                    {st === 'due' && <span className="video-due">Пора переснять{due ? ` с ${day(due)}` : ''}</span>}
                    {m && !busy.has(p.id) && (
                      <button type="button" className="video-who" aria-expanded={open?.id === p.id} onClick={() => showLog(p.id)}>
                        {m.done ? 'Снято' : 'Отметка убрана'}: {[m.by, m.at && day(m.at)].filter(Boolean).join(', ') || 'раньше'}
                        {on && ` · до ${day(new Date(m.at).getTime() + every * DAY)}`}{m.times > 1 ? ` · съёмок: ${m.times}` : ''} <i>▾</i>
                      </button>
                    )}
                  </div>
                  <button type="button" role="checkbox" aria-checked={on} aria-label={`${st === 'due' ? 'Переснято' : 'Снято'}: ${p.name}`} className="video-tick" disabled={busy.has(p.id)} onClick={() => toggle(p)}>
                    <i>{on && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.6 4.6L19 7.5" /></svg>}</i>
                    {st === 'due' ? 'Переснято' : 'Снято'}
                  </button>
                </div>
                {failed[p.id] && <div className="video-more video-bad" role="alert">{failed[p.id]}</div>}
                {open?.id === p.id && (
                  <div className="video-more">
                    {!open.log ? 'Загружаю…' : open.bad ? 'Не удалось загрузить историю' : !open.log.length ? 'Кто и когда отметил, не записано' : open.log.map((x, j) => (
                      <div key={j}>{x.done ? 'Снято' : 'Отметка убрана'}: {x.by || 'имя не записано'}{x.at ? `, ${day(x.at)} ${time(x.at)}` : ''}</div>
                    ))}
                  </div>
                )}
                {mates.length > 0 && (
                  <div className="video-more">
                    <button type="button" className="feed-btn video-mates" onClick={() => save(mates.map(x => x.id), true)}>
                      Отметить и другие цвета: {mates.map(x => variantLabel(x, [p, ...mates])).join(', ')}
                    </button>
                  </div>
                )}
              </div>
            </Fragment>
          );
        })}
        <div ref={sentinelRef} className="feed-note">{hasMore ? 'Загружаю…' : ''}</div>
      </>}
    </div>
  );
}

// Порядок как в каталоге: направление, сет, а внутри цвета одной модели рядом
function prepare({ brands, products }) {
  const order = new Map(brands.flatMap((b, i) => b.sets.map((s, j) => [s.key, i * 1000 + j])));
  const at = p => order.get(p.sets[0]) ?? 1e6;
  return products
    .map(p => ({ ...p, hay: norm(`${p.name} ${p.title} ${p.sku} ${p.color}`), color1: `${p.brand}|${p.category}|${colorKey(p.title)}` }))
    .map(p => ({ p, at: at(p) }))
    .sort((a, b) => a.at - b.at || a.p.color1.localeCompare(b.p.color1, 'ru') || a.p.name.localeCompare(b.p.name, 'ru'))
    .map(x => x.p);
}
