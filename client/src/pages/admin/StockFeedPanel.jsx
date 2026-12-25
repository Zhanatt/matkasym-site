import { useState } from 'react';
import { when } from './stockUpload';

// Одна база на странице «Обмен с 1С»: последняя посылка, журнал и настройки.
// Настройки сервер принимает только от владельца, дизайнеру их и не показываем.

const MODES = [
  ['preview', 'Только показывать', 'Посылки считаются, на сайт их записываете вы'],
  ['auto',    'Записывать самим',  'Подозрительная посылка остановится и подождёт вас'],
  ['off',     'Выключено',         'Сайт не принимает посылки'],
];
const PRICE_MODES = [
  ['ask',  'Только показывать', 'Список «было и станет», записываете вы'],
  ['auto', 'Записывать самим',  'Обычные изменения сами; ручные, резкие и новые цены подождут вас'],
  ['off',  'Не брать',          'Цены на сайте остаются как есть'],
];
const MODE_TEXT = { preview: 'остатки записывает человек после просмотра', auto: 'обычные посылки сайт записывает сам', off: 'приём выключен' };

// Что с посылкой сейчас (server/lib/stockFeed.js, stateOf)
export const STATE = {
  try:       ['Проба',          '#64748b'],
  preview:   ['Ждёт решения',   '#b45309'],
  blocked:   ['Остановлена',    '#c0392b'],
  applied:   ['Записана',       '#2d7a3a'],
  unchanged: ['Без изменений',  '#64748b'],
  failed:    ['Не прочитана',   '#c0392b'],
  replaced:  ['Заменена новой', '#94a3b8'],
  expired:   ['Устарела',       '#94a3b8'],
  undone:    ['Откатили',       '#94a3b8'],
};
export const numbers = r => (r.summary ? `изменится ${r.summary.changed}, в ноль ${r.summary.toZero}, с остатком в 1С ${r.stocked}` : '');
const done = r => (r.summary ? `изменено ${r.summary.changed}, в ноль ${r.summary.toZero}` : '');

function RunLine({ run: r, children }) {
  const [label, color] = STATE[r.state] || [r.state, '#64748b'];
  const text = ['applied', 'undone'].includes(r.state) ? done(r) : r.state === 'unchanged' ? '' : numbers(r);
  return (
    <div className="feed-run">
      <span className="feed-run-date">{when(r.createdAt)}</span>
      <b style={{ color }}>{label}</b>
      <span className="feed-grow">
        {text}{r.appliedBy && ` · ${r.appliedBy}`}
        {r.state === 'failed' && r.reasons?.map(x => <div key={x} style={{ color: '#c0392b' }}>{x}</div>)}
        <PriceLine p={r.prices} open={r.pricesOpen} />
      </span>
      {children}
    </div>
  );
}

/**
 * feed — база из /admin/stock-feed; owner — показать настройки
 */
export default function StockFeedPanel({ feed: f, owner, busy, newKey, onMode, onKey, onPriceMode, onUndo, onUndoPrices }) {
  const [history, setHistory]   = useState(false);
  const [settings, setSettings] = useState(false);
  const last = f.runs.find(r => r.status !== 'try') || f.runs[0];
  const rest = f.runs.filter(r => r !== last);
  // Откатить можно только последнюю запись цен
  const undoable = owner ? f.runs.find(r => r.prices?.written > 0)?._id : null;
  const undoButton = r => undoable === r._id && <button type="button" className="feed-btn" disabled={busy} onClick={() => onUndoPrices(f, r)}>Вернуть прежние цены</button>;

  return (
    <div className="feed-card">
      <div className="feed-row">
        <b style={{ fontSize: 15 }}>{f.label}</b>
        <span className="feed-note feed-grow">{f.paused ? 'автозапись на паузе после отката' : MODE_TEXT[f.mode]}</span>
      </div>
      {last ? <RunLine run={last}>{undoButton(last)}</RunLine> : <div className="feed-note" style={{ marginTop: 8 }}>1С ещё ничего не присылала.</div>}

      <div className="feed-row" style={{ marginTop: 8, gap: 18 }}>
        {last && <button type="button" className="feed-link" aria-expanded={history} onClick={() => setHistory(v => !v)}>{history ? 'Свернуть историю' : `История${rest.length ? ` (${rest.length})` : ''}`}</button>}
        {owner && <button type="button" className="feed-link" aria-expanded={settings} onClick={() => setSettings(v => !v)}>{settings ? 'Свернуть настройки' : 'Настройки'}</button>}
      </div>

      {history && (
        <div style={{ marginTop: 6 }}>
          {rest.map(r => <RunLine key={r._id} run={r}>{undoButton(r)}</RunLine>)}
          <button type="button" className="feed-btn feed-btn--undo" style={{ marginTop: 10 }} disabled={busy} onClick={() => onUndo(f)}>Откатить последнюю загрузку</button>
        </div>
      )}

      {owner && settings && (
        <div className="feed-settings">
          <div className="feed-row">
            <b className="feed-grow">Остатки</b>
            {MODES.map(([m, label, hint]) => {
              const locked = m === 'auto' && !f.canAuto;
              return (
                <button key={m} type="button" title={locked ? 'Сначала примените одну посылку вручную' : hint} disabled={busy || locked}
                  className={`feed-btn ${f.mode === m && !f.paused ? 'feed-btn--on' : ''}`}
                  // Включить заново после отката — то же нажатие, поэтому активную «auto» на паузе не блокируем
                  onClick={() => (f.mode !== m || f.paused) && onMode(f, m)}>{label}</button>
              );
            })}
          </div>
          {f.hasKey && f.hasPrices && (
            <div className="feed-row">
              <b className="feed-grow">Цены: розничные, оптовые, дилерские</b>
              {PRICE_MODES.map(([m, label, hint]) => {
                const locked = m === 'auto' && !f.canAutoPrices;
                return (
                  <button key={m} type="button" title={locked ? 'Сначала один раз примените список цен вручную' : hint} disabled={busy || locked}
                    className={`feed-btn ${f.priceMode === m ? 'feed-btn--on' : ''}`} onClick={() => f.priceMode !== m && onPriceMode(f, m)}>{label}</button>
                );
              })}
            </div>
          )}
          <div className="feed-row">
            <b className="feed-grow">Ключ для скрипта на сервере 1С</b>
            {f.keyOf ? <span className="feed-note">Общий с базой {f.keyOf}</span>
              : <button type="button" className="feed-btn" disabled={busy} onClick={() => onKey(f)}>{f.hasKey ? 'Сменить ключ' : 'Создать ключ'}</button>}
          </div>
          {newKey && (
            <div className="feed-key">
              Впишите этот ключ в настройки скрипта на сервере 1С. Больше он не покажется.
              <code>{newKey}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Что с ценами этой посылки — без самих цифр, они в списке. Дизайнеру сервер их не отдаёт
function PriceLine({ p, open }) {
  if (!p || p.status === 'off') return null;
  const text = {
    try:       () => `Цены: изменилось бы ${p.changed}`,
    preview:   () => (open ? `Цены ждут решения: ${p.changed}` : 'Цены: список устарел'),
    applied:   () => `Цен записано: ${p.written}${p.kept ? `, оставлена цена сайта: ${p.kept}` : ''}`,
    unchanged: () => 'Цены без изменений',
    replaced:  () => 'Цены: список сменил новый',
    undone:    () => 'Цены возвращены к прежним',
    failed:    () => `Цены не приняты: ${p.reasons.join(' ')}`,
  }[p.status];
  return <div style={{ color: p.status === 'failed' ? '#c0392b' : p.status === 'preview' && open ? '#b45309' : '#475569' }}>{text ? text() : null}</div>;
}
