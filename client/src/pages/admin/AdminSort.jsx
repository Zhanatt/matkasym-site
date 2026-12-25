import { useState, useEffect, useMemo, useCallback } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { SORT_ROLES } from '../../constants/roles';
import { adminSortList, adminSortMove, adminSortUndo, adminGetBrands, adminStockReview, adminDrafts } from '../../api';
import AdminProductModal from './AdminProductModal';
import NewProducts from './NewProducts';
import { CATEGORIES } from '../../config/categorySpecs';
import SearchSelect from '../../components/SearchSelect';
import { cloudinaryOpt } from '../../utils/drive';
import { errorText, when } from './stockUpload';
import './StockFeed.css';
import './SortPage.css';

// Две вкладки: «Разложить» — весь каталог по сетам и категориям, пачкой и с отменой;
// «Новые» — товары из 1С, которых на сайте ещё нет (NewProducts.jsx).
// Видят владелец и дизайнер, это проверяет и сервер. У редакторов остаётся «Без сета и категории».

const NO_PHOTO = '/logos/no-photo.png';
// Свалочные категории: тот же список на сервере (routes/admin.js, MISC_CATEGORIES)
const MISC = new Set(['other', 'Прочее', 'Другое', '']);
const isMisc = c => !c || MISC.has(c);
const PAGE = 100;   // карточек на экране; отбор и «Отметить все» идут по всему списку
const NEW = '__new__';

const SHOW = [
  ['unsorted', 'Разложить',   p => !p.set || isMisc(p.category)],
  ['lacks',    'Нет данных',  p => p.lacks?.length > 0],
  ['all',      'Все',         () => true],
];
const byName = (a, b) => catName(a).localeCompare(catName(b), 'ru');
const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
const place = (brand, set) => `${brand}::${set}`;
const CAT_LABEL = new Map(CATEGORIES.map(c => [c.value, c.label]));
const catName = c => CAT_LABEL.get(c) || c;
const LACK = { photo: 'нет фото', specs: 'нет характеристик' };

export default function AdminSort() {
  const { user } = useAuth();
  if (!SORT_ROLES.includes(user?.role)) return <Navigate to="/admin" replace />;
  return <Page />;
}

function Page() {
  const [items, setItems]   = useState(null);
  const [last, setLast]     = useState(null);        // последний перенос: { id, count, to, by, at }
  const [brands, setBrands] = useState([]);
  const [show, setShow]     = useState('unsorted');
  const [fromSet, setFromSet] = useState('');        // отбор: 'бренд::сет'
  const [fromCat, setFromCat] = useState('');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [toSet, setToSet]   = useState('');          // куда: 'бренд::сет'
  const [toCat, setToCat]   = useState('');
  const [newCat, setNewCat] = useState('');
  const [limit, setLimit]   = useState(PAGE);
  const [busy, setBusy]     = useState(false);
  const [note, setNote]     = useState(null);        // { ok, text }
  const [detail, setDetail] = useState(null);
  const [filters, setFilters] = useState(false);
  const [fresh, setFresh]   = useState(null);        // сколько новых товаров ждёт
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'new' ? 'new' : 'sort';

  const load = useCallback(() => adminSortList()
    .then(r => { setItems(r.data.products); setLast(r.data.last); })
    .catch(e => { setItems(old => old || []); setNote({ ok: false, text: errorText(e, 'Не удалось загрузить товары') }); }), []);
  // Счётчик на вкладке «Новые» — и когда она закрыта
  useEffect(() => {
    Promise.all([adminStockReview(), adminDrafts()])
      .then(([r, d]) => setFresh(d.data.length + r.data.reduce((n, x) => n + x.newItems.filter(i => !i.isGroup).length, 0))).catch(() => {});
  }, []);
  useEffect(() => { load(); adminGetBrands().then(r => setBrands(r.data || [])).catch(() => {}); }, [load]);

  const label = useMemo(() => {
    const sets = new Map(), names = new Map();
    brands.forEach(b => {
      names.set(b.key, b.label || b.key.replace('matkasym-', '').toUpperCase());
      (b.sets || []).forEach(s => sets.set(place(b.key, s.key), s.label || s.key));
    });
    return { brand: k => names.get(k) || k, set: (b, s) => sets.get(place(b, s)) || s };
  }, [brands]);
  const setOptions = useMemo(() => brands.flatMap(b => (b.sets || []).map(s => ({ value: place(b.key, s.key), label: s.label || s.key, hint: label.brand(b.key) }))), [brands, label]);

  const all = items || [];
  const counts = useMemo(() => Object.fromEntries(SHOW.map(([k, , fn]) => [k, all.filter(fn).length])), [all]);
  const shown = useMemo(() => {
    const q = norm(search).trim(), fits = SHOW.find(s => s[0] === show)[2];
    return all.filter(p => fits(p)
      && (!fromSet || place(p.brand, p.set) === fromSet)
      && (!fromCat || p.category === fromCat)
      && (!q || norm(p.fullName || p.name).includes(q) || norm(p.sku).includes(q)));
  }, [all, show, fromSet, fromCat, search]);
  useEffect(() => { setLimit(PAGE); }, [show, fromSet, fromCat, search]);

  // Категории берём те, что уже есть: новое имя рядом с существующим «Коврики» — ещё одна группа
  // из одного товара на витрине. Первыми те, что уже живут в выбранном сете.
  const catsOf = useCallback(where => {
    const n = new Map();
    all.forEach(p => { if (!isMisc(p.category) && p.category !== 'kit-part' && where(p)) n.set(p.category, (n.get(p.category) || 0) + 1); });
    return n;
  }, [all]);
    const fromCats = useMemo(() => [...catsOf(p => !fromSet || place(p.brand, p.set) === fromSet)].sort((a, b) => byName(a[0], b[0]))
    .map(([c, n]) => ({ value: c, label: `${catName(c)} · ${n}` })), [catsOf, fromSet]);
  // Для сета: сначала его категории, потом остальные категории бренда
  const catsFor = useCallback((where, now) => {
    const here  = where ? catsOf(p => place(p.brand, p.set) === where) : new Map();
    const brand = where && where.split('::')[0];
    const other = [...catsOf(p => !brand || p.brand === brand).keys()].filter(c => !here.has(c)).sort(byName);
    const list  = [...[...here.keys()].sort(byName), ...other];
    if (now && !isMisc(now) && !list.includes(now)) list.unshift(now);
    return list.map(c => ({ value: c, label: catName(c) }));
  }, [catsOf]);
  const toCats = useMemo(() => catsFor(toSet), [catsFor, toSet]);

  const category = toCat === NEW ? newCat.trim() : toCat;
  const shownPicked = shown.reduce((n, p) => n + (picked.has(p._id) ? 1 : 0), 0);
  const allPicked = shown.length > 0 && shownPicked === shown.length;
  const toggle = id => !busy && setPicked(old => { const n = new Set(old); n.has(id) ? n.delete(id) : n.add(id); return n; });
  // «Отметить все» — всех, кто прошёл отбор, а не только видимую сотню
  const toggleAll = () => setPicked(old => { const n = new Set(old); shown.forEach(p => (allPicked ? n.delete(p._id) : n.add(p._id))); return n; });

  const describe = to => [to.set && label.set(to.brand, to.set), to.category && catName(to.category)].filter(Boolean).join(' · ');
  const act = async fn => {
    setBusy(true); setNote(null);
    try { setNote({ ok: true, text: await fn() }); await load(); }
    catch (e) { setNote({ ok: false, text: errorText(e, 'Сайт не ответил. Обновите страницу и проверьте, что изменилось.') }); }
    finally { setBusy(false); }
  };
  const move = () => {
    const ids = [...picked], to = {};
    // Бренд пишем вместе с сетом: сет принадлежит бренду, товар в чужом выпал бы из каталога
    if (toSet) [to.brand, to.set] = toSet.split('::');
    if (category) to.category = category;
    const hidden = picked.size - shownPicked;
    if (!window.confirm(`Перенести ${ids.length} → ${describe(to)}?${hidden ? `\nИз них не видно в списке: ${hidden}.` : ''}`)) return;
    act(async () => {
      const { data: r } = await adminSortMove(ids, to);
      setPicked(new Set());
      return `${r.moved} → ${describe(to)}`;
    });
  };
  const undo = () => {
    if (!window.confirm(`Вернуть ${last.count} товаров обратно?\n${last.by}, ${when(last.at)}: ${describe(last.to)}`)) return;
    act(async () => {
      const { data: r } = await adminSortUndo(last.id);
      return `Возвращено: ${r.restored}${r.skipped ? `. Переложены ещё раз и не тронуты: ${r.skipped}` : ''}`;
    });
  };

  if (!items) return <div className="feed-note">Загружаю…</div>;

  return (
    <div className="sort-page">
      <div className="admin-page-header"><h1 className="admin-page-title">Сортировка</h1></div>
      <div className="sort-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'sort'} onClick={() => setParams({}, { replace: true })}>Товары <b>{all.length}</b></button>
        <button type="button" role="tab" aria-selected={tab === 'new'} onClick={() => setParams({ tab: 'new' }, { replace: true })}>Новые из 1С {fresh > 0 && <b className="is-red">{fresh}</b>}</button>
      </div>

      {tab === 'new' ? <NewProducts sets={setOptions} cats={catsFor} onCount={setFresh} onPublished={load} /> : <>
        {note && (
          <div className={`feed-result ${note.ok ? '' : 'feed-result--bad'}`}>
            <div className="feed-grow">{note.ok ? '✅' : '❌'} {note.text}</div>
            <button type="button" className="feed-x" aria-label="Закрыть" onClick={() => setNote(null)}>×</button>
          </div>
        )}

        <div className="sort-find">
          <input className="sort-search" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Поиск" aria-label="Поиск по названию или артикулу" />
          <button type="button" className={`feed-btn ${fromSet || fromCat ? 'feed-btn--on' : ''}`} aria-expanded={filters} onClick={() => setFilters(v => !v)}>Отбор</button>
        </div>
        {filters && (
          <div className="sort-filters">
            <SearchSelect options={setOptions} value={fromSet} onChange={v => { setFromSet(v); setFromCat(''); }} emptyLabel="Любой сет" placeholder="Любой сет" />
            <SearchSelect options={fromCats} value={fromCat} onChange={setFromCat} emptyLabel="Любая категория" placeholder="Любая категория" />
          </div>
        )}
        <div className="sort-chips">
          {SHOW.map(([k, text]) => (
            <button key={k} type="button" aria-pressed={show === k} className={`sort-chip ${show === k ? 'is-on' : ''}`} onClick={() => setShow(k)}>{text} <b>{counts[k]}</b></button>
          ))}
        </div>

        <div className="feed-line sort-tools">
          <button type="button" className="feed-link" disabled={busy || !shown.length} onClick={toggleAll}>{allPicked ? 'Снять все' : `Выбрать все ${shown.length}`}</button>
          <span className="feed-grow" />
          {last && !picked.size && <button type="button" className="feed-link" disabled={busy} onClick={undo}>↩ Вернуть {last.count}</button>}
          {picked.size > 0 && <button type="button" className="feed-link" disabled={busy} onClick={() => setPicked(new Set())}>Сбросить</button>}
        </div>

        {!shown.length && <div className="feed-card">{search || fromSet || fromCat ? 'Ничего не нашлось' : '✅ Всё разобрано'}</div>}
        {shown.slice(0, limit).map(p => {
          const on = picked.has(p._id);
          return (
            <div key={p._id} className={`sort-item ${on ? 'is-on' : ''}`}>
              {/* Вся строка — под галочку: список разбирают с телефона */}
              <label>
                <input type="checkbox" checked={on} disabled={busy} onChange={() => toggle(p._id)} />
                <img src={cloudinaryOpt(p.images?.[0] || NO_PHOTO, 160)} alt="" loading="lazy" onError={e => { if (!e.target.src.endsWith(NO_PHOTO)) e.target.src = NO_PHOTO; }} />
                <span className="sort-text">
                  <span className="sort-name">{p.fullName || p.name}</span>
                  <span className="sort-where">
                    {p.set ? label.set(p.brand, p.set) : <em>нет сета</em>} · {isMisc(p.category) ? <em>нет категории</em> : p.category === 'kit-part' ? 'деталь комплекта' : catName(p.category)}
                  </span>
                  {show === 'lacks' && p.lacks?.length > 0 && <span className="sort-lack">{p.lacks.map(k => LACK[k]).join(', ')}</span>}
                </span>
              </label>
              <button type="button" className="sort-info" aria-label="Открыть карточку" onClick={() => setDetail(p)}>›</button>
            </div>
          );
        })}
        {shown.length > limit && <button type="button" className="feed-btn" style={{ width: '100%' }} onClick={() => setLimit(n => n + PAGE)}>Показать ещё</button>}

        {picked.size > 0 && (
          <div className="sort-dock">
            <b className="sort-dock-title">Выбрано: {picked.size}</b>
            <SearchSelect options={setOptions} value={toSet} onChange={v => { setToSet(v); setToCat(''); }} disabled={busy} emptyLabel="Сет" placeholder="Сет" />
            {toCat === NEW
              ? <span className="sort-new">
                  <input className="sort-search" autoFocus value={newCat} onChange={e => setNewCat(e.target.value)} placeholder="Новая категория" aria-label="Новая категория" />
                  <button type="button" className="feed-x" aria-label="Выбрать из списка" onClick={() => setToCat('')}>×</button>
                </span>
              : <SearchSelect options={toCats} value={toCat} onChange={setToCat} disabled={busy} emptyLabel="Категория" placeholder="Категория"
                  action={{ label: '➕ новая', onClick: q => { setToCat(NEW); setNewCat(q || ''); } }} />}
            <button type="button" className="feed-btn feed-btn--on" disabled={busy || !(toSet || category)} onClick={move}>{busy ? 'Переношу…' : 'Перенести'}</button>
          </div>
        )}
        {detail && <AdminProductModal product={detail} onClose={() => { setDetail(null); load(); }} onDeleted={() => { setDetail(null); load(); }} />}
      </>}
    </div>
  );
}
