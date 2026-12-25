import { useState, useEffect, useCallback } from 'react';
import FeedPriceList from './FeedPriceList';
import { adminStockFeed, adminStockFeedMode, adminStockFeedKey, adminStockFeedFile, adminFeedPriceMode, adminUndoFeedPrices } from '../../api';

// Остатки и цены, которые 1С присылает сама (server/lib/stockFeed.js). Видит только владелец.
// Посылка открывается в том же окне предпросмотра, что и Excel, — своего здесь нет.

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
const STATUS = {
  try:       ['Проба',              '#64748b'],
  preview:   ['Ждёт вас',           '#b45309'],
  blocked:   ['Остановлена',        '#c0392b'],
  applied:   ['Записана',           '#2d7a3a'],
  unchanged: ['Без изменений',      '#64748b'],
  failed:    ['Не прочитана',       '#c0392b'],
};
const fmt = d => new Date(d).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const btn = (on) => ({
  padding: '7px 12px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
  border: `1.5px solid ${on ? '#2d7a3a' : '#e2e8f0'}`, background: on ? '#2d7a3a' : '#fff', color: on ? '#fff' : '#475569',
});

/** onOpen({ file, base, feedRun }) — показать посылку в предпросмотре; reload — число, меняется после записи */
export default function StockFeedPanel({ onOpen, reload }) {
  const [feeds, setFeeds] = useState([]);
  const [key, setKey]     = useState(null);     // { base, key } — показываем один раз
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState(null);     // { base, text }: баз две, сообщение — у своей; без base — у всех
  const [priceRun, setPriceRun] = useState(null);   // чей список цен открыт
  const [note, setNote]   = useState(null);     // { base, text }

  const load = useCallback(() => adminStockFeed().then(r => setFeeds(r.data)).catch(() => setError({ text: 'Не удалось загрузить автообмен' })), []);
  useEffect(() => { load(); }, [load, reload]);

  const act = async (base, fn) => {
    setBusy(true); setError(null);
    try { await fn(); await load(); }
    catch (e) {
      // Лист просим как blob, и текст ошибки приходит в нём же
      let d = e?.response?.data;
      if (d instanceof Blob) d = await d.text().then(JSON.parse).catch(() => null);
      setError({ base, text: d?.error || e.message || 'Не получилось' });
    }
    finally { setBusy(false); }
  };
  const makeKey = f => {
    if (f.hasKey && !window.confirm('Старый ключ перестанет работать, новый нужно вписать на сервере 1С. Создать?')) return;
    act(f.base, async () => { const r = await adminStockFeedKey(f.base); setKey({ base: f.base, key: r.data.key }); });
  };
  const open = (f, run) => act(f.base, async () => {
    const r = await adminStockFeedFile(run._id);
    await onOpen({ file: new File([r.data], `Посылка 1С ${fmt(run.createdAt)}.xlsx`), base: f.base, feedRun: run._id });
  });

  const undoPrices = (f, run) => {
    if (!window.confirm('Вернуть цены, какими они были до этой записи? Карточки, которые вы правили после неё, не изменятся.')) return;
    act(f.base, async () => {
      const { data: r } = await adminUndoFeedPrices(run._id);
      setNote({ base: f.base, text: `Цены возвращены: ${r.restored}.${r.skipped ? ` Не тронуты, их правили позже: ${r.skipped}.` : ''} Сами цены больше не пишутся, пока вы не включите.` });
    });
  };
  // Последняя запись цен — только её и можно откатить
  const undoable = f => f.runs.find(r => r.prices?.written > 0)?._id;

  return feeds.map(f => (
    <div key={f.base} style={{ margin: '0 0 28px', padding: 16, borderRadius: 12, border: '1px solid #e2e8f0', background: '#fff' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <b style={{ flex: 1, minWidth: 200, fontSize: 14 }}>Автообмен с 1С: {f.label}, остатки</b>
        {MODES.map(([m, label, hint]) => (
          <button key={m} type="button" title={m === 'auto' && !f.canAuto ? 'Сначала примените одну посылку вручную' : hint}
            disabled={busy || (m === 'auto' && !f.canAuto)}
            // Включить заново после отката — то же нажатие, поэтому активную «auto» на паузе не блокируем
            onClick={() => (f.mode !== m || f.paused) && act(f.base, () => adminStockFeedMode(f.base, m))}
            style={{ ...btn(f.mode === m && !f.paused), opacity: m === 'auto' && !f.canAuto ? .45 : 1 }}>{label}</button>
        ))}
        {f.keyOf
          ? <span style={{ fontSize: 12.5, color: '#64748b' }}>Ключ общий: {f.keyOf}</span>
          : <button type="button" disabled={busy} onClick={() => makeKey(f)} style={btn(false)}>{f.hasKey ? 'Сменить ключ' : 'Создать ключ'}</button>}
      </div>
      {f.hasKey && f.hasPrices && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
          <b style={{ flex: 1, minWidth: 200, fontSize: 14 }}>Цены: розничные, оптовые, дилерские</b>
          {PRICE_MODES.map(([m, label, hint]) => {
            const locked = m === 'auto' && !f.canAutoPrices;
            return (
              <button key={m} type="button" title={locked ? 'Сначала один раз примените список цен вручную' : hint} disabled={busy || locked}
                onClick={() => f.priceMode !== m && act(f.base, () => adminFeedPriceMode(f.base, m))}
                style={{ ...btn(f.priceMode === m), opacity: locked ? .45 : 1 }}>{label}</button>
            );
          })}
        </div>
      )}
      {note?.base === f.base && <div style={{ marginTop: 10, fontSize: 13, color: '#2d7a3a' }}>{note.text}</div>}

      {f.silent && <div style={{ marginTop: 10, fontSize: 13, color: '#c0392b' }}>1С давно не присылала остатки, последние пришли {fmt(f.heardAt)}. Должны приходить {f.rhythm}. Проверьте, включены ли сервер 1С и компьютер со скриптом.</div>}
      {f.paused && <div style={{ marginTop: 10, fontSize: 13, color: '#c0392b' }}>Загрузку откатили, поэтому сайт сам больше не пишет. Чтобы продолжить, нажмите «Записывать самим».</div>}
      {key?.base === f.base && (
        <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: '#fffbeb', fontSize: 13 }}>
          Впишите этот ключ в настройки скрипта на сервере 1С. Больше он не покажется.
          <code style={{ display: 'block', marginTop: 6, userSelect: 'all', wordBreak: 'break-all' }}>{key.key}</code>
        </div>
      )}
      {error && (!error.base || error.base === f.base) && <div style={{ marginTop: 10, fontSize: 13, fontWeight: 700, color: '#c0392b' }}>{error.text}</div>}

      {!f.runs.length && <div style={{ marginTop: 10, fontSize: 13, color: '#888' }}>1С ещё ничего не присылала.</div>}
      {f.runs.map(r => {
        const [label, color] = STATUS[r.status] || [r.status, '#64748b'];
        return (
          <div key={r._id} style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap', padding: '8px 0', borderTop: '1px solid #f1f5f9', marginTop: 8, fontSize: 13 }}>
            <span style={{ color: '#94a3b8', whiteSpace: 'nowrap' }}>{fmt(r.createdAt)}</span>
            <b style={{ color, whiteSpace: 'nowrap' }}>{label}</b>
            <span style={{ flex: 1, minWidth: 200, color: '#475569' }}>
              {r.summary && <>изменится {r.summary.changed}, в ноль {r.summary.toZero}, с остатком в 1С {r.stocked}</>}
              {r.appliedBy && <> · записал(а) {r.appliedBy}</>}
              {r.disputes?.length > 0 && <div style={{ color: '#b45309' }}>Похоже на переименование, остаток прежний: {r.disputes.join('; ')}</div>}
              {r.skipped?.length > 0 && <div style={{ color: '#b45309' }}>Не в метрах, не взяты, остаток прежний: {r.skipped.join('; ')}</div>}
              {r.reasons?.map(x => <div key={x} style={{ color: '#c0392b' }}>{x}</div>)}
              <PriceLine p={r.prices} />
            </span>
            {r.hasFile && <button type="button" disabled={busy} onClick={() => open(f, r)} style={btn(false)}>Посмотреть и применить</button>}
            {r.prices?.status === 'preview' && r.status !== 'try' && <button type="button" disabled={busy} onClick={() => { setNote(null); setPriceRun(r._id); }} style={btn(false)}>Цены: было и станет</button>}
            {undoable(f) === r._id && <button type="button" disabled={busy} onClick={() => undoPrices(f, r)} style={btn(false)}>Вернуть прежние цены</button>}
          </div>
        );
      })}
      {priceRun && f.runs.some(r => r._id === priceRun) && (
        <FeedPriceList runId={priceRun} onClose={() => { setPriceRun(null); load(); }}
          onDone={r => {
            setPriceRun(null); load();
            setNote({ base: f.base, text: `Записано цен: ${r.written}${r.cleared ? `, из них стало пусто: ${r.cleared}` : ''}. Осталась цена сайта: ${r.kept}.${r.skipped ? ` Пропущено, цену успели поменять: ${r.skipped}.` : ''}` });
          }} />
      )}
    </div>
  ));
}

// Что с ценами этой посылки — без самих цифр, они в списке
function PriceLine({ p }) {
  if (!p || p.status === 'off') return null;
  const text = {
    try:       () => `Цены: изменилось бы ${p.changed}`,
    preview:   () => !p.changed ? (p.reasons.length ? `Цены на карточках прежние. ${p.reasons.join(' ')}` : 'Цены совпали с сайтом, подтвердите это в списке') : `Цены ждут вас: ${p.changed}${p.hand ? `, на сайте другая не из 1С: ${p.hand}` : ''}${p.clear || p.lost ? `, в 1С цены нет: ${(p.clear || 0) + (p.lost || 0)}` : ''}${p.written ? `. Уже записано: ${p.written}` : ''}`,
    applied:   () => `Цен записано: ${p.written}${p.cleared ? `, стало пусто: ${p.cleared}` : ''}${p.kept ? `, оставлена цена сайта: ${p.kept}` : ''}`,
    unchanged: () => 'Цены без изменений',
    replaced:  () => 'Цены: список сменил новый',
    undone:    () => 'Цены возвращены к прежним',
    failed:    () => `Цены не приняты: ${p.reasons.join(' ')}`,
  }[p.status];
  return <div style={{ color: p.status === 'failed' ? '#c0392b' : p.status === 'preview' ? '#b45309' : '#475569' }}>{text ? text() : null}</div>;
}
