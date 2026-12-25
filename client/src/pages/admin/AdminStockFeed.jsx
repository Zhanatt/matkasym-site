import { useState, useEffect, useCallback } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { canOpenStockFeed } from '../../constants/roles';
import StockFeedPanel, { numbers } from './StockFeedPanel';
import FeedPriceList from './FeedPriceList';
import { StockPreviewModal, UploadResult, NewItemsPanel, NamesPanel } from './StockUploadParts';
import { useStockPreview, undoLastUpload, errorText, countNames, when } from './stockUpload';
import {
  adminStockFeed, adminStockFeedMode, adminStockFeedKey, adminStockFeedFile, adminFeedPriceMode, adminUndoFeedPrices,
  adminStockFeedWaiting, adminStockReview, adminStockReviewHide, adminStockReviewUnhide, adminStats,
} from '../../api';

// «Обмен с 1С»: посылки, которые 1С шлёт сама, и всё, что после них решает человек.
// Видят владелец и дизайнер; ключи, режимы и цены — только владелец, это проверяет сервер.
// Сверху — то, что ждёт решения, ниже базы с журналом.

export default function AdminStockFeed() {
  const { user } = useAuth();
  if (!canOpenStockFeed(user?.role)) return <Navigate to="/admin" replace />;
  return <Page owner={user.role === 'owner'} />;
}

function Page({ owner }) {
  const [feeds, setFeeds]   = useState(null);
  const [review, setReview] = useState([]);
  const [stats, setStats]   = useState(null);
  const [result, setResult] = useState(null);     // итог последнего действия
  const [busy, setBusy]     = useState(false);
  const [key, setKey]       = useState(null);     // { base, key } — показываем один раз
  const [priceRun, setPriceRun] = useState(null); // чей список цен открыт

  const load = useCallback(async () => {
    try {
      const [f, r] = await Promise.all([adminStockFeed(), adminStockReview()]);
      setFeeds(f.data); setReview(r.data);
    } catch (err) { setFeeds(old => old || []); setResult({ ok: false, error: errorText(err, 'Не удалось загрузить обмен с 1С') }); }
    adminStats().then(r => setStats(r.data)).catch(() => {});
    adminStockFeedWaiting().then(r => window.dispatchEvent(new CustomEvent('stock-feed-waiting', { detail: r.data.count }))).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const show = r => { setResult(r); window.scrollTo?.({ top: 0, behavior: 'smooth' }); };
  const act = async fn => {
    setBusy(true); setResult(null);
    try { await fn(); await load(); }
    catch (e) {
      // Лист просим как blob, и текст ошибки приходит в нём же
      let d = e?.response?.data;
      if (d instanceof Blob) d = await d.text().then(JSON.parse).catch(() => null);
      show({ ok: false, error: d?.error || d?.message || 'Не получилось' });
    }
    finally { setBusy(false); }
  };

  const stock = useStockPreview({
    onDone: d => { show({ ok: true, ...d }); load(); },
    onLost: error => { show({ ok: false, error }); load(); },
  });
  const openRun = (f, run) => act(async () => {
    const r = await adminStockFeedFile(run._id);
    await stock.open({ file: new File([r.data], `Посылка 1С ${when(run.createdAt)}.xlsx`), base: f.base, feedRun: run._id });
  });
  const undo = (base, label) => act(async () => { const msg = await undoLastUpload(base, label); if (msg) show({ ok: true, msg }); });
  const undoPrices = (f, run) => {
    if (!window.confirm('Вернуть цены, какими они были до этой записи? Карточки, которые вы правили после неё, не изменятся.')) return;
    act(async () => {
      const { data: r } = await adminUndoFeedPrices(run._id);
      show({ ok: true, msg: `Цены возвращены: ${r.restored}.${r.skipped ? ` Не тронуты, их правили позже: ${r.skipped}.` : ''} Сами цены больше не пишутся, пока вы не включите.` });
    });
  };
  const makeKey = f => {
    if (f.hasKey && !window.confirm('Старый ключ перестанет работать, новый нужно вписать на сервере 1С. Создать?')) return;
    act(async () => { const r = await adminStockFeedKey(f.base); setKey({ base: f.base, key: r.data.key }); });
  };

  if (!feeds) return <div className="feed-note">Загружаю…</div>;

  const waiting = feeds.flatMap(f => {
    const last = f.runs.find(r => r.status !== 'try');
    const open = f.runs.find(r => ['preview', 'blocked'].includes(r.state));
    const prices = owner && f.runs.find(r => r.pricesOpen);
    return [
      f.silent && <Alert key={f.base + 's'} title={`${f.label}: 1С давно не присылала остатки`} bad>
        Последние пришли {when(f.heardAt)}, должны приходить {f.rhythm}. Проверьте, включены ли сервер 1С и компьютер со скриптом.</Alert>,
      f.paused && <Alert key={f.base + 'p'} title={`${f.label}: автозапись на паузе`} bad>
        Загрузку откатили, поэтому сайт сам больше не пишет. {owner ? 'Чтобы продолжить, нажмите «Записывать самим» в настройках базы.' : 'Включает её владелец.'}</Alert>,
      last?.state === 'failed' && <Alert key={last._id} title={`${f.label}: посылка от ${when(last.createdAt)} не прочитана`} bad>{last.reasons?.join(' ')}</Alert>,
      last?.state === 'expired' && <Alert key={last._id} title={`${f.label}: посылка от ${when(last.createdAt)} устарела`}>
        Ей больше суток, остатки в 1С уже другие. Нужна новая отправка из 1С.</Alert>,
      open && (
        <Alert key={open._id} title={`${f.label}: остатки от ${when(open.createdAt)}`} bad={open.state === 'blocked'}
          action={<button type="button" className="feed-btn feed-btn--on" disabled={busy} onClick={() => openRun(f, open)}>Посмотреть и применить</button>}>
          {numbers(open)}
          {open.reasons?.map(x => <div key={x} style={{ color: '#c0392b' }}>{x}</div>)}
          {open.disputes?.length > 0 && <div>Похоже на переименование, решите в окне: {open.disputes.length}</div>}
          {open.skipped?.length > 0 && <div>Не в метрах, не взяты: {open.skipped.join('; ')}</div>}
        </Alert>
      ),
      prices && (
        <Alert key={prices._id + 'c'} title={`${f.label}: цены от ${when(prices.createdAt)}`}
          action={<button type="button" className="feed-btn feed-btn--on" disabled={busy} onClick={() => { setResult(null); setPriceRun(prices._id); }}>Цены: было и станет</button>}>
          {prices.prices.changed ? `изменится ${prices.prices.changed}${prices.prices.hand ? `, на сайте другая не из 1С: ${prices.prices.hand}` : ''}` : 'Цены совпали с сайтом, подтвердите это в списке'}
          {prices.prices.written > 0 && `. Уже записано: ${prices.prices.written}`}
          <div>Дизайнер этого не видит, цены записываете только вы.</div>
        </Alert>
      ),
    ].filter(Boolean);
  });

  const items = review.filter(r => r.newItems.length || r.hidden.length);
  const names = review.filter(countNames);
  const itemCount = r => r.newItems.filter(i => !i.isGroup).length;
  const total = (list, fn) => list.reduce((n, r) => n + fn(r), 0);
  const byBase = (list, fn) => list.filter(fn).map(r => `${r.baseLabel} ${fn(r)}`).join(', ');
  const nothing = !waiting.length && !total(items, itemCount) && !names.length && !stats?.unsorted;

  return (
    <div className="feed-page">
      <div className="admin-page-header">
        <div>
          <h1 className="admin-page-title">Обмен с 1С</h1>
          <p className="feed-note" style={{ margin: '2px 0 0' }}>Видят только владелец и дизайнер</p>
        </div>
      </div>

      <UploadResult result={result} undoing={busy} onClose={() => setResult(null)}
        onUndo={base => undo(base, feeds.find(f => f.base === base)?.label || base)} />

      <h2 className="feed-h">Ждёт решения</h2>
      {nothing && <div className="feed-card feed-note">Решать нечего: всё записано и разобрано.</div>}
      {waiting}

      {items.length > 0 && (
        <Fold title="Товары без карточки" count={total(items, itemCount)} hint={byBase(items, itemCount)}>
          {items.map(r => (
            <div key={r.base} className="feed-base">
              {r.newItems.length > 0 && (
                <NewItemsPanel data={{ ...r, items: r.newItems }}
                  onHide={async i => { await adminStockReviewHide(r.base, i); await load(); }}
                  onDone={msg => { setResult({ ok: true, msg }); load(); }} />
              )}
              {r.hidden.length > 0 && <Hidden rows={r.hidden} label={r.baseLabel} onShow={i => act(() => adminStockReviewUnhide(r.base, i))} />}
            </div>
          ))}
        </Fold>
      )}
      {names.length > 0 && (
        <Fold title="Названия номенклатуры" count={total(names, countNames)} hint={byBase(names, countNames)}>
          {names.map(r => (
            <div key={r.base} className="feed-base">
              <div className="feed-sub">{r.baseLabel}</div>
              <NamesPanel shared data={r} onDone={load} />
            </div>
          ))}
        </Fold>
      )}
      {stats?.unsorted > 0 && (
        <Alert title={`Неразобранные товары: ${stats.unsorted}`} action={<Link to="/admin/no-set" className="feed-btn">Разобрать →</Link>}>
          без сета {stats.noSet}, в категории «Прочее» {stats.noCat}: их не видно ни в выгрузках, ни на витрине
        </Alert>
      )}

      <h2 className="feed-h" style={{ marginTop: 28 }}>Базы 1С</h2>
      {feeds.map(f => (
        <StockFeedPanel key={f.base} feed={f} owner={owner} busy={busy} newKey={key?.base === f.base ? key.key : ''}
          onMode={(x, m) => act(() => adminStockFeedMode(x.base, m))}
          onPriceMode={(x, m) => act(() => adminFeedPriceMode(x.base, m))}
          onKey={makeKey} onUndo={x => undo(x.base, x.label)} onUndoPrices={undoPrices} />
      ))}

      <StockPreviewModal {...stock} />
      {owner && priceRun && (
        <FeedPriceList runId={priceRun} onClose={() => { setPriceRun(null); load(); }}
          onDone={r => {
            setPriceRun(null); load();
            show({ ok: true, msg: `Записано цен: ${r.written}. Осталась цена сайта: ${r.kept}.${r.skipped ? ` Пропущено, цену успели поменять: ${r.skipped}.` : ''}` });
          }} />
      )}
    </div>
  );
}

function Alert({ title, bad, action, children }) {
  return (
    <div className={`feed-card feed-wait ${bad ? 'feed-wait--bad' : ''}`}>
      <div className="feed-row">
        <div className="feed-grow">
          <b>{title}</b>
          <div className="feed-note">{children}</div>
        </div>
        {action}
      </div>
    </div>
  );
}

function Fold({ title, count, hint, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`feed-card ${count ? 'feed-wait' : ''}`}>
      <button type="button" className="feed-fold" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span className="feed-grow"><b>{title}: {count}</b>{hint && <span className="feed-note">{hint}</span>}</span>
        <span className="feed-btn">{open ? 'Свернуть' : 'Разобрать'}</span>
      </button>
      {open && children}
    </div>
  );
}

function Hidden({ rows, label, onShow }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ marginTop: 10 }}>
      <button type="button" className="feed-link" aria-expanded={open} onClick={() => setOpen(v => !v)}>{label}, отмечены «Не товар»: {rows.length}</button>
      {open && rows.map(i => (
        <div key={`${i.code}|${i.name}`} className="feed-change">
          <span>{i.name}</span>
          <button type="button" className="feed-link" onClick={() => onShow(i)}>Вернуть</button>
        </div>
      ))}
    </div>
  );
}
