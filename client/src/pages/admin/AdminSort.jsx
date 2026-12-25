import { useState, useEffect, useMemo, useCallback } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { SORT_ROLES } from '../../constants/roles';
import { adminSortList, adminSortMove, adminSortUndo, adminGetBrands } from '../../api';
import AdminProductModal from './AdminProductModal';
import SearchSelect from '../../components/SearchSelect';
import { cloudinaryOpt } from '../../utils/drive';
import { errorText, when } from './stockUpload';
import './StockFeed.css';
import './SortPage.css';

// Сортировка товаров по сетам и категориям: весь каталог, а не только потерянное.
// Отбираем, отмечаем, переносим пачкой; последний перенос можно вернуть.
// Видят владелец и дизайнер, это проверяет и сервер. У редакторов остаётся «Без сета и категории».

const NO_PHOTO = '/logos/no-photo.png';
// Свалочные категории: тот же список на сервере (routes/admin.js, MISC_CATEGORIES)
const MISC = new Set(['other', 'Прочее', 'Другое', '']);
const isMisc = c => !c || MISC.has(c);
const isPart = p => p.productStatus === 'kit_part' || p.category === 'kit-part';
const PAGE = 100;   // карточек на экране; отбор и «Отметить все» идут по всему списку
const NEW = '__new__';

const SHOW = [
  ['unsorted', 'Не разобраны',  p => !p.set || isMisc(p.category)],
  ['no-set',   'Без сета',      p => !p.set],
  ['no-cat',   'В «Прочем»',    p => isMisc(p.category)],
  ['all',      'Все товары',    () => true],
];
const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е');
const place = (brand, set) => `${brand}::${set}`;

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

  const load = useCallback(() => adminSortList()
    .then(r => { setItems(r.data.products); setLast(r.data.last); })
    .catch(e => { setItems(old => old || []); setNote({ ok: false, text: errorText(e, 'Не удалось загрузить товары') }); }), []);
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
  const byName = (a, b) => a.localeCompare(b, 'ru');
  const fromCats = useMemo(() => [...catsOf(p => !fromSet || place(p.brand, p.set) === fromSet)].sort((a, b) => byName(a[0], b[0]))
    .map(([c, n]) => ({ value: c, label: c, hint: `товаров: ${n}` })), [catsOf, fromSet]);
  const toCats = useMemo(() => {
    const here  = toSet ? catsOf(p => place(p.brand, p.set) === toSet) : new Map();
    const brand = toSet && toSet.split('::')[0];
    const other = [...catsOf(p => !brand || p.brand === brand).keys()].filter(c => !here.has(c)).sort(byName);
    return [...[...here.keys()].sort(byName).map(c => ({ value: c, label: c, hint: 'уже есть в этом сете' })), ...other.map(c => ({ value: c, label: c }))];
  }, [catsOf, toSet]);

  const category = toCat === NEW ? newCat.trim() : toCat;
  const shownPicked = shown.reduce((n, p) => n + (picked.has(p._id) ? 1 : 0), 0);
  const allPicked = shown.length > 0 && shownPicked === shown.length;
  const toggle = id => !busy && setPicked(old => { const n = new Set(old); n.has(id) ? n.delete(id) : n.add(id); return n; });
  // «Отметить все» — всех, кто прошёл отбор, а не только видимую сотню
  const toggleAll = () => setPicked(old => { const n = new Set(old); shown.forEach(p => (allPicked ? n.delete(p._id) : n.add(p._id))); return n; });

  const describe = to => [to.set && `сет «${label.set(to.brand, to.set)}» (${label.brand(to.brand)})`, to.category && `категория «${to.category}»`].filter(Boolean).join(', ');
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
    if (!window.confirm(`Перенести товаров: ${ids.length}.\nКуда: ${describe(to)}.${hidden ? `\n\nИз них сейчас не видно в списке: ${hidden}.` : ''}`)) return;
    act(async () => {
      const { data: r } = await adminSortMove(ids, to);
      setPicked(new Set());
      return `Перенесено: ${r.moved}. ${describe(to)}.${r.same ? ` Уже были там: ${r.same}.` : ''}${r.missing ? ` Карточек больше нет: ${r.missing}.` : ''}`;
    });
  };
  const undo = () => {
    if (!window.confirm(`Вернуть последний перенос (${last.count}), ${describe(last.to)}?\nТовары встанут туда, где были до него.`)) return;
    act(async () => {
      const { data: r } = await adminSortUndo(last.id);
      return `Возвращено: ${r.restored}.${r.skipped ? ` Не тронуты, их переложили ещё раз: ${r.skipped}.` : ''}`;
    });
  };

  if (!items) return <div className="feed-note">Загружаю…</div>;
  const left = counts.unsorted;

  return (
    <div className="sort-page">
      <div className="admin-page-header">
        <div>
          <h1 className="admin-page-title">Сортировка товаров</h1>
          <p className="feed-note" style={{ margin: '2px 0 0' }}>Отметьте товары, внизу выберите сет или категорию и нажмите «Перенести»</p>
        </div>
      </div>

      <div className="feed-card">
        <div className="feed-row">
          <b className="feed-grow">{left ? `Осталось разобрать: ${left} из ${all.length}` : `Все ${all.length} товаров разобраны`}</b>
          {last && <button type="button" className="feed-btn" disabled={busy} onClick={undo} title={`${last.by}, ${when(last.at)}`}>↩ Вернуть последний перенос ({last.count})</button>}
        </div>
        <div className="sort-bar"><span style={{ width: `${all.length ? Math.round((all.length - left) / all.length * 100) : 0}%` }} /></div>
      </div>

      {note && (
        <div className={`feed-result ${note.ok ? '' : 'feed-result--bad'}`}>
          <div className="feed-grow">{note.ok ? '✅' : '❌'} {note.text}</div>
          <button type="button" className="feed-x" aria-label="Закрыть" onClick={() => setNote(null)}>×</button>
        </div>
      )}

      <div className="feed-card">
        <div className="sort-chips">
          {SHOW.map(([k, text]) => (
            <button key={k} type="button" aria-pressed={show === k} className={`sort-chip ${show === k ? 'is-on' : ''}`} onClick={() => setShow(k)}>{text} <b>{counts[k]}</b></button>
          ))}
        </div>
        <div className="sort-filters">
          <SearchSelect options={setOptions} value={fromSet} onChange={v => { setFromSet(v); setFromCat(''); }} emptyLabel="Любой сет" placeholder="Любой сет" />
          <SearchSelect options={fromCats} value={fromCat} onChange={setFromCat} emptyLabel="Любая категория" placeholder="Любая категория" />
          <input className="sort-search" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Название или артикул" aria-label="Поиск" />
        </div>
      </div>

      <div className="feed-row" style={{ margin: '0 2px 10px' }}>
        <span className="feed-note feed-grow">Найдено: {shown.length}</span>
        <button type="button" className="feed-link" disabled={busy || !shown.length} onClick={toggleAll}>{allPicked ? 'Снять все' : `Отметить все (${shown.length})`}</button>
        {picked.size > 0 && <button type="button" className="feed-link" disabled={busy} onClick={() => setPicked(new Set())}>Сбросить отметки ({picked.size})</button>}
      </div>

      {!shown.length && <div className="feed-card feed-note">{show !== 'all' && !left ? 'Здесь всё разобрано. Чтобы переложить товар, откройте «Все товары».' : 'Ничего не нашлось. Измените отбор или откройте «Все товары».'}</div>}
      {shown.slice(0, limit).map(p => {
        const on = picked.has(p._id);
        return (
          <div key={p._id} className={`sort-item ${on ? 'is-on' : ''}`}>
            {/* Вся строка — под галочку: список разбирают с телефона */}
            <label>
              <input type="checkbox" checked={on} disabled={busy} onChange={() => toggle(p._id)} />
              <img src={cloudinaryOpt(p.images?.[0] || NO_PHOTO, 120)} alt="" loading="lazy" onError={e => { if (!e.target.src.endsWith(NO_PHOTO)) e.target.src = NO_PHOTO; }} />
              <span className="sort-text">
                <span className="sort-name">{p.fullName || p.name}</span>
                <span className="sort-where">
                  {label.brand(p.brand)} · {p.set ? label.set(p.brand, p.set) : <em>нет сета</em>} · {isMisc(p.category) ? <em>нет категории</em> : p.category === 'kit-part' ? 'деталь комплекта' : p.category}
                </span>
                <span className="feed-note">{p.sku || 'без артикула'} · {p.stock > 0 ? `${p.stock} ${p.unit || 'шт'}` : 'нет остатка'}{isPart(p) && ' · в каталоге скрыта'}</span>
              </span>
            </label>
            <button type="button" className="sort-info" title="Подробнее о товаре" aria-label="Подробнее о товаре" onClick={() => setDetail(p)}>ⓘ</button>
          </div>
        );
      })}
      {shown.length > limit && <button type="button" className="feed-btn" style={{ width: '100%' }} onClick={() => setLimit(n => n + PAGE)}>Показать ещё {Math.min(PAGE, shown.length - limit)} из {shown.length - limit}</button>}

      {picked.size > 0 && (
        <div className="sort-dock">
          <b className="sort-dock-title">Перенести: {picked.size}</b>
          <SearchSelect options={setOptions} value={toSet} onChange={v => { setToSet(v); setToCat(''); }} disabled={busy} emptyLabel="Сет не менять" placeholder="Сет не менять" />
          {toCat === NEW
            ? <span className="sort-new">
                <input className="sort-search" autoFocus value={newCat} onChange={e => setNewCat(e.target.value)} placeholder="Название новой категории" aria-label="Новая категория" />
                <button type="button" className="feed-x" aria-label="Выбрать из списка" onClick={() => setToCat('')}>×</button>
              </span>
            : <SearchSelect options={toCats} value={toCat} onChange={setToCat} disabled={busy} emptyLabel="Категорию не менять" placeholder="Категорию не менять"
                action={{ label: '➕ своя категория…', onClick: q => { setToCat(NEW); setNewCat(q || ''); } }} />}
          <button type="button" className="feed-btn feed-btn--on" disabled={busy || !(toSet || category)} onClick={move}>{busy ? 'Переношу…' : 'Перенести'}</button>
        </div>
      )}

      {detail && <AdminProductModal product={detail} onClose={() => { setDetail(null); load(); }} onDeleted={() => { setDetail(null); load(); }} />}
    </div>
  );
}
