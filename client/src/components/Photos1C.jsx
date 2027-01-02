import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { adminStockPhotos } from '../api';
import { cloudinaryOpt } from '../utils/drive';
import './Photos1C.css';

// «Фото из 1С» в карточке товара: своё место, с фото сайта не смешивается. Приходят сами раз в день,
// утром (server/lib/stockPhotos.js). Фото нет — написано почему. Только смотреть.

const day = d => (d ? new Date(d).toLocaleDateString('ru', { day: 'numeric', month: 'long' }) : '');

export default function Photos1C({ productId }) {
  const [data, setData] = useState(null);
  const [full, setFull] = useState('');

  useEffect(() => {
    let live = true;
    setData(null); setFull('');
    if (productId) adminStockPhotos(productId).then(r => { if (live) setData(r.data); })
      .catch(() => { if (live) setData({ photos: [], note: 'Фото из 1С не загрузились. Откройте карточку ещё раз.' }); });
    return () => { live = false; };
  }, [productId]);

  // Escape закрывает сначала фото, а не карточку под ним
  useEffect(() => {
    if (!full) return;
    const h = e => { if (e.key === 'Escape') { e.stopImmediatePropagation(); setFull(''); } };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [full]);

  return (
    <div className="p1c">
      <div className="p1c-title">Фото из 1С</div>
      {!data && <div className="p1c-note">Загружаю…</div>}
      {data?.note && <div className="p1c-note">{data.note}</div>}
      {data?.photos.length > 0 && (
        <div className="p1c-list">
          {data.photos.map(p => (
            <button key={p.url} type="button" className="p1c-item" title="Открыть фото" onClick={() => setFull(p.url)}>
              <img src={cloudinaryOpt(p.url, 400)} alt={`Фото из 1С, ${p.bases.join(' и ')}`} loading="lazy" />
              <b>{p.bases.join(' и ')}</b>
              {p.at && <small>от {day(p.at)}</small>}
            </button>
          ))}
        </div>
      )}
      {full && createPortal(
        <button type="button" className="p1c-full" aria-label="Закрыть фото" onClick={() => setFull('')}><img src={full} alt="" /></button>, document.body)}
    </div>
  );
}
