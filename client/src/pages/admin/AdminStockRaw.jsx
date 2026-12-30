import { useState, useEffect } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { canOpenStockRaw } from '../../constants/roles';
import { adminStockRaw } from '../../api';
import { cloudinaryOpt } from '../../utils/drive';
import './StockFeed.css';
import './StockRaw.css';

// «Справочник 1С»: весь справочник Matkasym из последней посылки — сырьё, крепёж и товары,
// с картинкой, остатком, тремя ценами 1С и остальными её типами цен (server/lib/stockRaw.js, stockPhotos.js). Только смотреть. Видят владелец и конструкторы;
// конструктору сервер не отдаёт оптовую, дилерскую и остальные цены (lib/stockRaw.js → forRole).

const when = d => (d ? new Date(d).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '—');
const som  = n => (n ? `${n.toLocaleString('ru')} сом` : '—');
const cost = (n, t) => `${n.toLocaleString('ru')} ${t.som !== false ? 'сом' : t.currency || ''}`.trim();

export default function AdminStockRaw() {
  const { user } = useAuth();
  if (!canOpenStockRaw(user?.role)) return <Navigate to="/admin" replace />;
  return <Page owner={user.role === 'owner'} />;
}

function Page({ owner }) {
  const [q, setQ]       = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => adminStockRaw(q.trim(), 100)
      .then(r => { if (live) { setData(r.data); setError(''); } })
      .catch(() => { if (live) setError('Не загрузилось. Обновите страницу.'); }), 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  return (
    <div className="feed-page">
      {owner && <Link to="/admin/stock-feed" className="feed-link">← Обмен с 1С</Link>}
      <div className="admin-page-header"><h1 className="admin-page-title">Справочник 1С Matkasym</h1></div>

      <div className="feed-card feed-line">
        <span className="feed-grow"><b>Сырьё, крепёж и товары</b>
          <small>Посылка: {when(data?.at)}{owner ? <> · цены из посылки: {when(data?.pricesAt)}{data?.pricesNote ? ` · ${data.pricesNote}` : ''}</> : null}</small>
          <small>Остаток — сумма складов: {(data?.warehouses || []).join(', ') || '—'}. На сайт отсюда ничего не пишется.</small>
          <small>Картинки из 1С: {data?.photos || 0}. Новые и изменённые приходят с каждой выгрузкой.</small>
          {owner && <small>Другие типы цен 1С: {data?.otherTypes?.length ? data.otherTypes.map(t => `${t.name} (${t.count})`).join(', ') : '—'}{data?.otherNote ? ` · ${data.otherNote}` : ''}</small>}</span>
        {data && <span className="feed-n">{data.total}</span>}
      </div>
      {error && <div className="feed-error">{error}</div>}

      <div className="raw-tools">
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Название, код или папка" aria-label="Поиск" />
      </div>

      {!data && !error && <div className="feed-note">Загружаю…</div>}
      {data && !data.at && <div className="feed-card">Справочник появится после следующей выгрузки из 1С.</div>}
      {data?.at && (
        <div className="feed-items raw-list">
          {!data.items.length && <div className="feed-item">Ничего не нашлось</div>}
          {data.items.map(r => (
            <div key={`${r.code}|${r.name}`} className="feed-item">
              {r.photo
                ? <a href={r.photo} target="_blank" rel="noreferrer" className="raw-photo"><img src={cloudinaryOpt(r.photo, 200)} alt="" loading="lazy" /></a>
                : <span className="raw-photo raw-nophoto" aria-hidden="true" />}
              <span className="raw-name">
                <b>{r.name}</b>
                <small>код {r.code || '—'} · {r.folder || 'без папки'}{r.goods ? '' : ' · сырьё/деталь'}</small>
                <small>Остаток {r.stock} {r.unit} · розн. {som(r.retail)}{owner ? ` · опт. ${som(r.wholesale)} · дил. ${som(r.dealer)}` : ''}</small>
                {owner && r.other && (data.otherTypes || []).some((t, k) => r.other[k] > 0) && (
                  <small>{(data.otherTypes || []).map((t, k) => (r.other[k] > 0 ? `${t.name.toLowerCase()} ${cost(r.other[k], t)}` : null)).filter(Boolean).join(' · ')}</small>
                )}
              </span>
            </div>
          ))}
          {data.total > data.items.length && <div className="feed-item">Показаны первые {data.items.length} из {data.total}. Уточните поиск.</div>}
        </div>
      )}
    </div>
  );
}
