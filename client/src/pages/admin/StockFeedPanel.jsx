import { useState } from 'react';
import { when } from './stockUpload';

// Одна база на странице «Обмен с 1С»: строка с отметкой, остальное — за кнопкой.
// Режимы и ключ сервер принимает только от владельца, дизайнеру их и не показываем.

const MODES       = [['preview', 'Только показывать'], ['auto', 'Записывать самим'], ['off', 'Выключено']];
const PRICE_MODES = [['ask', 'Только показывать'], ['auto', 'Записывать самим'], ['off', 'Не брать']];

// Что с посылкой сейчас (server/lib/stockFeed.js, stateOf)
const STATE = {
  try:       ['проба',          '#94a3b8'],
  preview:   ['ждёт',           '#b45309'],
  blocked:   ['проверьте',      '#c0392b'],
  applied:   ['записано',       '#2d7a3a'],
  unchanged: ['без изменений',  '#2d7a3a'],
  failed:    ['ошибка',         '#c0392b'],
  replaced:  ['заменена',       '#94a3b8'],
  expired:   ['устарела',       '#94a3b8'],
  undone:    ['откатили',       '#94a3b8'],
};

function Run({ run: r, children }) {
  const [label, color] = STATE[r.state] || [r.state, '#64748b'], p = r.prices;
  return (
    <div className="feed-run">
      <span className="feed-run-date">{when(r.createdAt)}</span>
      <span style={{ color }}>{label}{['applied', 'undone'].includes(r.state) && r.summary ? ` · ${r.summary.changed}` : ''}</span>
      {r.appliedBy && <span className="feed-run-date">{r.appliedBy}</span>}
      {p?.written > 0 && <span>цен {p.written}{p.cleared ? `, в старые ${p.cleared}` : ''}</span>}
      {p?.filled > 0 && <span>из 1С вместо старых {p.filled}</span>}
      {p?.status === 'failed' && <span style={{ color: '#c0392b' }}>цены не приняты: {p.reasons.join(' ')}</span>}
      {children}
    </div>
  );
}

const Modes = ({ title, list, now, locked, busy, onPick }) => (
  <div>
    <div className="feed-note" style={{ marginBottom: 6 }}>{title}</div>
    <div className="feed-modes">
      {list.map(([m, label]) => (
        <button key={m} type="button" className={`feed-btn ${now === m ? 'feed-btn--on' : ''}`} disabled={busy || (m === 'auto' && locked)}
          title={m === 'auto' && locked ? 'Сначала один раз запишите сами' : undefined} onClick={() => now !== m && onPick(m)}>{label}</button>
      ))}
    </div>
  </div>
);

/** feed — база из /admin/stock-feed; owner — показать режимы и ключ */
export default function StockFeedPanel({ feed: f, owner, busy, newKey, onMode, onKey, onPriceMode, onUndo, onUndoPrices }) {
  const [open, setOpen] = useState(false);
  const last = f.runs.find(r => r.status !== 'try');
  const [label, color] = last ? STATE[last.state] || ['', ''] : ['нет данных', '#94a3b8'];
  // Откатить можно только последнюю запись цен
  const undoable = owner ? f.runs.find(r => r.prices?.written > 0)?._id : null;

  return (
    <div className="feed-card">
      <div className="feed-line">
        <span className="feed-grow"><b>{f.label}</b><small><span style={{ color }}>● {label}</span>{last && ` ${when(last.createdAt)}`}</small></span>
        <button type="button" className="feed-btn" aria-expanded={open} onClick={() => setOpen(v => !v)}>{open ? 'Закрыть' : owner ? 'Настройки' : 'История'}</button>
      </div>

      {open && (
        <div className="feed-settings">
          {owner && <Modes title="Остатки" list={MODES} now={f.paused ? '' : f.mode} locked={!f.canAuto} busy={busy} onPick={m => onMode(f, m)} />}
          {owner && f.hasKey && f.hasPrices && <Modes title="Цены" list={PRICE_MODES} now={f.priceMode} locked={!f.canAutoPrices} busy={busy} onPick={m => onPriceMode(f, m)} />}
          {f.runs.length > 0 && (
            <div>
              <div className="feed-note">История</div>
              {f.runs.map(r => (
                <Run key={r._id} run={r}>
                  {undoable === r._id && <button type="button" className="feed-link" disabled={busy} onClick={() => onUndoPrices(f, r)}>Вернуть цены</button>}
                </Run>
              ))}
            </div>
          )}
          <div className="feed-row">
            {f.runs.length > 0 && <button type="button" className="feed-btn feed-btn--undo" disabled={busy} onClick={() => onUndo(f)}>Откатить остатки</button>}
            {owner && !f.keyOf && <button type="button" className="feed-btn" disabled={busy} onClick={() => onKey(f)}>{f.hasKey ? 'Сменить ключ' : 'Создать ключ'}</button>}
          </div>
          {newKey && <div className="feed-key">Впишите в скрипт на сервере 1С. Больше не покажется.<code>{newKey}</code></div>}
        </div>
      )}
    </div>
  );
}
