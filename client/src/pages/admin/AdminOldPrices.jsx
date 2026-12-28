import { useState, useEffect, useMemo } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { adminOldPrices, adminOldPricesFile } from '../../api';
import './StockFeed.css';
import './OldPrices.css';

// «Старые цены: внести в 1С». Цены, которые стояли на сайте, а в 1С их нет (server/lib/oldPrices.js).
// Внесли цену в 1С — со следующей посылкой она встаёт на карточку, а строка отсюда уходит. Видит только владелец.

const TYPES = [['retail', 'Розничные'], ['wholesale', 'Оптовые'], ['dealer', 'Дилерские']];
const PAGE  = 100;
const day   = d => new Date(d).toLocaleDateString('ru');

export default function AdminOldPrices() {
  const { user } = useAuth();
  if (user?.role !== 'owner') return <Navigate to="/admin" replace />;
  return <Page />;
}

function Page() {
  const [rows, setRows]   = useState(null);
  const [error, setError] = useState('');
  const [base, setBase]   = useState('');
  const [type, setType]   = useState('');
  const [q, setQ]         = useState('');
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy]   = useState(false);

  useEffect(() => { adminOldPrices().then(r => setRows(r.data)).catch(() => setError('Не загрузилось. Обновите страницу.')); }, []);
  useEffect(() => { setShown(PAGE); }, [base, type, q]);

  const bases = useMemo(() => [...new Map((rows || []).map(r => [r.base, r.baseLabel]))], [rows]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list  = (rows || []).filter(r => (!base || r.base === base) && (!type || r.type === type)
    && words.every(w => `${r.name} ${r.code} ${r.sku}`.toLowerCase().includes(w)));

  const download = async () => {
    setBusy(true); setError('');
    try {
      const { data } = await adminOldPricesFile({ base, type, q });
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url; a.download = 'Старые цены, внести в 1С.xlsx'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { setError('Файл не получился. Попробуйте ещё раз.'); }
    setBusy(false);
  };
  const chip = (on, label, n, pick) => <button key={label} type="button" className={`feed-btn ${on ? 'feed-btn--on' : ''}`} aria-pressed={on} onClick={pick}>{label}{n != null && ` ${n}`}</button>;

  if (!rows) return <div className={error ? 'feed-error' : 'feed-note'}>{error || 'Загружаю…'}</div>;
  return (
    <div className="feed-page">
      <Link to="/admin/stock-feed" className="feed-link">← Обмен с 1С</Link>
      <div className="admin-page-header"><h1 className="admin-page-title">Старые цены: внести в 1С</h1></div>

      <div className="feed-card feed-line">
        <span className="feed-grow"><b>Осталось внести</b><small>Внесёте цену в 1С, и она сама появится на сайте. Этот список видите только вы.</small></span>
        <span className="feed-n">{rows.length}</span>
      </div>
      {error && <div className="feed-error">{error}</div>}

      {rows.length > 0 && (
        <>
          <div className="old-tools">
            <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Название или код" aria-label="Поиск" />
            <button type="button" className="feed-btn" disabled={busy || !list.length} onClick={download}>{busy ? 'Готовлю…' : 'Скачать Excel'}</button>
          </div>
          <div className="feed-modes old-chips">
            {chip(!base, 'Все базы', null, () => setBase(''))}
            {bases.map(([k, label]) => chip(base === k, label, rows.filter(r => r.base === k).length, () => setBase(base === k ? '' : k)))}
          </div>
          <div className="feed-modes old-chips">
            {chip(!type, 'Все цены', null, () => setType(''))}
            {TYPES.map(([k, label]) => chip(type === k, label, rows.filter(r => r.type === k && (!base || r.base === base)).length, () => setType(type === k ? '' : k)))}
          </div>

          <div className="feed-items old-list">
            {!list.length && <div className="feed-item">Ничего не нашлось</div>}
            {list.slice(0, shown).map(r => (
              <div key={`${r.id}:${r.type}`} className="feed-item">
                <span className="old-name">
                  <Link to={`/admin/products/${r.id}`}>{r.name}</Link>
                  <small>{r.baseLabel} · {r.typeLabel.toLowerCase()} · {r.code ? `код ${r.code}` : 'не связан с 1С'}</small>
                  <small>{origin(r)}</small>
                </span>
                <s className="old-sum">{r.price.toLocaleString('ru')} сом</s>
              </div>
            ))}
          </div>
          {list.length > shown && <button type="button" className="feed-btn old-more" onClick={() => setShown(n => n + PAGE)}>Показать ещё, осталось {list.length - shown}</button>}
        </>
      )}
      {!rows.length && <div className="feed-card">✅ Все цены внесены</div>}
    </div>
  );
}

// Кто ставил и откуда цена
const origin = r => [
  r.manual ? `поставлена вручную${r.setAt ? ` ${day(r.setAt)}` : ''}${r.by ? `, ${r.by}` : ''}` : '',
  r.from && r.from !== r.baseLabel ? `была из базы ${r.from}` : '',
  `убрана с сайта ${day(r.movedAt)}`,
].filter(Boolean).join(' · ');
