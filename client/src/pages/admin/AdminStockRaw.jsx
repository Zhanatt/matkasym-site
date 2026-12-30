import { useState, useEffect } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { canOpenStockRaw, canOpenStockFeed } from '../../constants/roles';
import { adminStockRaw } from '../../api';
import { cloudinaryOpt } from '../../utils/drive';
import './StockFeed.css';
import './StockRaw.css';

// «Справочник 1С»: справочник Matkasym из последней посылки — сырьё, крепёж и детали, без готовой продукции,
// с картинкой, остатком, тремя ценами 1С и остальными её типами цен (server/lib/stockRaw.js, stockPhotos.js). Только смотреть. Видят владелец, дизайнеры и конструкторы,
// все со всеми ценами. Ссылка на «Обмен с 1С» — тем, кому он открыт (конструктору нет).

const when = d => (d ? new Date(d).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '—');
const som  = n => (n ? `${n.toLocaleString('ru')} сом` : '—');
const cost = (n, t) => `${n.toLocaleString('ru')} ${t.som !== false ? 'сом' : t.currency || ''}`.trim();

// Только заполненные цены, по одной на строку блока: пустые «—» мешали читать
function pricesOf(r, types = []) {
  const list = [['розн.', r.retail && som(r.retail)], ['опт.', r.wholesale && som(r.wholesale)], ['дил.', r.dealer && som(r.dealer)],
    ...types.map((t, k) => [t.name.toLowerCase(), r.other?.[k] > 0 && cost(r.other[k], t)])].filter(([, v]) => v);
  if (!list.length) return <span className="raw-none">цен в 1С нет</span>;
  return list.map(([k, v]) => <span key={k}>{k} <b>{v}</b></span>);
}

export default function AdminStockRaw() {
  const { user } = useAuth();
  if (!canOpenStockRaw(user?.role)) return <Navigate to="/admin" replace />;
  return <Page feed={canOpenStockFeed(user.role)} />;
}

function Page({ feed }) {
  const [q, setQ]       = useState('');
  const [folder, setFolder] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => adminStockRaw(q.trim(), 300, folder)
      .then(r => { if (live) { setData(r.data); setError(''); } })
      .catch(() => { if (live) setError('Не загрузилось. Обновите страницу.'); }), 300);
    return () => { live = false; clearTimeout(t); };
  }, [q, folder]);

  return (
    <div className="feed-page">
      {feed && <Link to="/admin/stock-feed" className="feed-link">← Обмен с 1С</Link>}
      <div className="admin-page-header"><h1 className="admin-page-title">Справочник 1С Matkasym</h1></div>

      <div className="feed-card feed-line">
        <span className="feed-grow"><b>Сырьё, крепёж и детали</b>
          <small>Посылка: {when(data?.at)} · цены из посылки: {when(data?.pricesAt)}{data?.pricesNote ? ` · ${data.pricesNote}` : ''}</small>
          <small>Готовая продукция здесь не показана. Остаток — сумма складов: {(data?.warehouses || []).join(', ') || '—'}. На сайт отсюда ничего не пишется.</small>
          <small>Картинки из 1С: {data?.photos || 0}. Новые и изменённые приходят с каждой выгрузкой.</small>
          <small>Другие типы цен 1С: {data?.otherTypes?.length ? data.otherTypes.map(t => `${t.name} (${t.count})`).join(', ') : '—'}{data?.otherNote ? ` · ${data.otherNote}` : ''}</small></span>
        {data && <span className="feed-n">{data.total}</span>}
      </div>
      {error && <div className="feed-error">{error}</div>}

      <div className="raw-tools">
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Название, код или папка" aria-label="Поиск" />
      </div>
      {data?.folders?.length > 0 && (
        <div className="raw-tools">
          <select value={folder} onChange={e => setFolder(e.target.value)} aria-label="Папка">
            <option value="">Все папки</option>
            {data.folders.map(f => <option key={f.name} value={f.name}>{f.name || 'без папки'} ({f.count})</option>)}
          </select>
        </div>
      )}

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
                <small>код {r.code || '—'} · {r.folder || 'без папки'}</small>
                <span className="raw-nums">
                  <span className="raw-stock">Остаток <b>{r.stock.toLocaleString('ru')} {r.unit}</b></span>
                  <span className="raw-prices">{pricesOf(r, data.otherTypes)}</span>
                </span>
              </span>
            </div>
          ))}
          {data.total > data.items.length && <div className="feed-item">Показаны первые {data.items.length} из {data.total}. Уточните поиск.</div>}
        </div>
      )}
    </div>
  );
}
