import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { adminVideoList, adminVideoMarks, adminVideoMark, adminVideoHistory } from '../../api';
import SearchSelect from '../../components/SearchSelect';
import { useLazyItems } from '../../hooks/useLazyItems';
import { cloudinaryOpt } from '../../utils/drive';
import { colorKey, variantLabel } from '../../utils/variantKey';
import { errorText } from './stockUpload';
import './StockFeed.css';
import './SortPage.css';
import './VideoPage.css';

// Чеклист видео: товар и крупная галочка «Снято». Отмечают с телефона, прямо на съёмке.
// Открыт всем ролям админки, цен здесь нет. Правила и история — server/lib/videoChecklist.js.

const NO_PHOTO = '/logos/no-photo.png';
const SAVED = 'video_filters';
const REFRESH = 45_000;
const SHOW = [['todo', 'Не снято'], ['done', 'Снято'], ['all', 'Все']];
const START = { brand: '', set: '', show: 'todo', stock: false };

const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
const brandName = b => b.key.replace('matkasym-', '').toUpperCase();
const day = d => {
  const x = new Date(d), year = x.getFullYear() !== new Date().getFullYear();
  return x.toLocaleDateString('ru', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
};
const time = d => new Date(d).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
const saved = () => { try { return { ...START, ...JSON.parse(localStorage.getItem(SAVED)) }; } catch { return START; } };

export default function AdminVideo() {
  const [data, setData]     = useState(null);        // { brands, products }
  const [marks, setMarks]   = useState({});          // id → { done, by, at, mine }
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
      .then(({ data: d }) => { setMarks(d.marks); now.current = d.marks; setData({ brands: d.brands, products: prepare(d) }); })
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
  const isDone = id => !!marks[id]?.done;
  // Сет, которого больше нет, не должен прятать весь список
  const sets  = useMemo(() => (data?.brands || []).filter(b => !f.brand || b.key === f.brand).flatMap(b => b.sets.map(s => ({ ...s, brand: brandName(b) }))), [data, f.brand]);
  const brand = data?.brands.some(b => b.key === f.brand) ? f.brand : '';
  const set   = sets.some(s => s.key === f.set) ? f.set : '';

  const inBrand = useCallback((p, b) => !b || p.brand === b || p.sets.some(s => s.startsWith(`${b}::`)), []);
  const pool  = useMemo(() => (f.stock ? all.filter(p => p.stock) : all), [all, f.stock]);
  const scope = useMemo(() => pool.filter(p => inBrand(p, brand) && (!set || p.sets.includes(set))), [pool, brand, set, inBrand]);
  const words = useMemo(() => norm(search).split(/\s+/).filter(Boolean), [search]);
  const found = useMemo(() => (words.length ? scope.filter(p => words.every(w => p.hay.includes(w))) : scope), [scope, words]);

  // Строка не уезжает из-под пальца: состав списка меняют только фильтры и поиск, а не отметки
  const rows = useMemo(() => found.filter(p => f.show === 'all' || !!now.current[p.id]?.done === (f.show === 'done')), [found, f.show]);
  const { visible, sentinelRef, hasMore } = useLazyItems(rows, 40, null);

  const total = scope.length, done = scope.filter(p => isDone(p.id)).length;
  const foundDone = found.filter(p => isDone(p.id)).length;
  const counts = { todo: found.length - foundDone, done: foundDone, all: found.length };
  const setOptions = useMemo(() => {
    const n = {};
    pool.forEach(p => p.sets.forEach(s => { n[s] = n[s] || [0, 0]; n[s][1]++; if (marks[p.id]?.done) n[s][0]++; }));
    return sets.filter(s => n[s.key]).map(s => ({ value: s.key, label: s.label, hint: `${brand ? '' : `${s.brand} · `}снято ${n[s.key][0]} из ${n[s.key][1]}` }));
  }, [sets, pool, marks, brand]);
  const setLabel = useMemo(() => new Map((data?.brands || []).flatMap(b => b.sets.map(s => [s.key, s.label]))), [data]);
  const byColor  = useMemo(() => { const m = new Map(); all.forEach(p => m.set(p.color1, [...(m.get(p.color1) || []), p])); return m; }, [all]);

  const save = async (ids, value) => {
    ids = ids.filter(id => !writing.current.has(id));
    if (!ids.length) return;
    const was = Object.fromEntries(ids.map(id => [id, marks[id]]));
    const put = next => setMarks(old => { const m = { ...old }; ids.forEach(id => { const v = next(id); if (v) m[id] = v; else delete m[id]; }); return m; });
    const lock = on => { ids.forEach(id => (on ? writing.current.add(id) : writing.current.delete(id))); setBusy(new Set(writing.current)); };
    edits.current++;
    lock(true);
    setFailed(old => { const x = { ...old }; ids.forEach(id => delete x[id]); return x; });
    put(() => ({ done: value, mine: true, by: '', at: null }));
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
    if (!m?.done) return save([p.id], true);
    const who = [m.by, m.at && day(m.at)].filter(Boolean).join(', ');
    if (!fresh.has(p.id) && !window.confirm(`Убрать отметку «Снято»?\n${p.name}${who ? `\nОтметка: ${who}` : ''}`)) return;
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

  return (
    <div className="video-page">
      <div className="video-head">
        <h1 className="admin-page-title">Видео</h1>
        <div className="video-count"><b>{done}</b> из {total} снято</div>
      </div>
      <div className="video-bar" role="img" aria-label={`Снято ${done} из ${total}`}><i style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>

      <div className="video-brands">
        {[{ key: '', name: 'Все' }, ...data.brands.map(b => ({ key: b.key, name: brandName(b) }))].map(b => (
          <button key={b.key} type="button" aria-pressed={brand === b.key} className={`sort-chip ${brand === b.key ? 'is-on' : ''}`} onClick={() => change({ brand: b.key, set: '' })}>{b.name}</button>
        ))}
      </div>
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
      {visible.map(p => {
        const m = marks[p.id], on = !!m?.done;
        const mates = on && fresh.has(p.id) ? byColor.get(p.color1).filter(x => x.id !== p.id && !isDone(x.id)) : [];
        const where = p.sets.map(s => setLabel.get(s)).filter(Boolean)[0];
        return (
          <div key={p.id} className={`video-item ${on ? 'is-done' : ''}`}>
            <div className="video-row">
              <img src={cloudinaryOpt(p.image || NO_PHOTO, 200)} alt="" loading="lazy" onError={e => { if (!e.target.src.endsWith(NO_PHOTO)) e.target.src = NO_PHOTO; }} />
              <div className="video-text">
                <span className="sort-name">{p.name}</span>
                <span className="sort-where">{[where, p.sku, !p.stock && 'нет в наличии'].filter(Boolean).join(' · ')}</span>
                {m && !busy.has(p.id) && (
                  <button type="button" className="video-who" aria-expanded={open?.id === p.id} onClick={() => showLog(p.id)}>
                    {on ? 'Отметка' : 'Отметка убрана'}: {[m.by, m.at && day(m.at)].filter(Boolean).join(', ') || 'раньше'} <i>▾</i>
                  </button>
                )}
              </div>
              <button type="button" role="checkbox" aria-checked={on} aria-label={`Снято: ${p.name}`} className="video-tick" disabled={busy.has(p.id)} onClick={() => toggle(p)}>
                <i>{on && <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.6 4.6L19 7.5" /></svg>}</i>
                Снято
              </button>
            </div>
            {failed[p.id] && <div className="video-more video-bad" role="alert">{failed[p.id]}</div>}
            {open?.id === p.id && (
              <div className="video-more">
                {!open.log ? 'Загружаю…' : open.bad ? 'Не удалось загрузить историю' : !open.log.length ? 'Кто и когда отметил, не записано' : open.log.map((x, i) => (
                  <div key={i}>{x.done ? 'Снято' : 'Отметка убрана'}: {x.by || 'имя не записано'}{x.at ? `, ${day(x.at)} ${time(x.at)}` : ''}</div>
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
        );
      })}
      <div ref={sentinelRef} className="feed-note">{hasMore ? 'Загружаю…' : ''}</div>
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
