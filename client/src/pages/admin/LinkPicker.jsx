import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { cloudinaryOpt } from '../../utils/drive';
import './StockFeed.css';
import './SortPage.css';
import './StockLinks.css';

/**
 * Окно «найти и выбрать»: карточку сайта или товар 1С.
 * find(слова) → ответ сервера со списком; pick(строка) → { button, go } или { note }, если выбрать нельзя.
 */
export default function LinkPicker({ title, about, find, pick, onClose, children }) {
  const [q, setQ]       = useState('');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const finder = useRef(find); finder.current = find;

  useEffect(() => {
    if (q.trim().length < 2) { setList(null); return undefined; }
    let live = true;           // ответ на прежние слова не должен перебить новый
    const t = setTimeout(() => finder.current(q.trim())
      .then(r => { if (live) { setList(r.data); setError(''); } })
      .catch(() => { if (live) setError('Не получилось найти. Проверьте связь.'); }), 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  return createPortal(
    <div className="feed-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="feed-modal lk-modal" role="dialog" aria-label={title}>
        <div className="feed-line"><b className="feed-modal-title feed-grow">{title}</b><button type="button" className="feed-x" aria-label="Закрыть" onClick={onClose}>×</button></div>
        {about && <div className="lk-about">{about}</div>}
        {children || <>
          <input className="sort-search" type="search" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Название или артикул" aria-label="Поиск" />
          {error && <div className="feed-error">{error}</div>}
          <div className="lk-found">
            {list && !list.length && <div className="feed-note">Ничего не нашлось. Попробуйте одно слово.</div>}
            {(list || []).map(x => {
              const p = pick(x);
              return (
                <div key={x.id || `${x.base}|${x.code}|${x.name}`} className="sort-item">
                  <div className="sort-open lk-row">
                    {'img' in x && (x.img ? <img src={cloudinaryOpt(x.img, 160)} alt="" /> : <span className="sort-nophoto">📷</span>)}
                    <span className="sort-text"><span className="sort-name">{x.name}</span><span className="sort-where">{x.stock} {x.unit}{x.baseLabel ? ` · ${x.baseLabel}` : ''}{x.off ? ' · скрыта с сайта' : ''}{p.note ? ` · ${p.note}` : ''}</span></span>
                  </div>
                  {p.button && <button type="button" className="feed-btn feed-btn--on" onClick={p.go}>{p.button}</button>}
                </div>
              );
            })}
          </div>
        </>}
      </div>
    </div>, document.body);
}
