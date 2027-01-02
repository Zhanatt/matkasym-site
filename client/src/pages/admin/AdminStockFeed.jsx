import { useState, useEffect, useCallback } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { canOpenStockFeed } from '../../constants/roles';
import StockFeedPanel from './StockFeedPanel';
import FeedPriceList from './FeedPriceList';
import { refreshOldPrices } from '../../components/OldPrice';
import { StockPreviewModal, UploadResult, NamesPanel } from './StockUploadParts';
import { useStockPreview, undoLastUpload, errorText, countNames, when } from './stockUpload';
import {
  adminStockFeed, adminStockFeedMode, adminStockFeedKey, adminStockFeedFile, adminFeedPriceMode, adminUndoFeedPrices,
  adminStockFeedWaiting, adminStockReview, adminDrafts, adminStats, adminLinksCount, adminOldPricesCount, adminStockPhotosSummary,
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
  const [drafts, setDrafts] = useState(0);
  const [stats, setStats]   = useState(null);
  const [links, setLinks]   = useState(0);        // карточки, которые ждут связи с 1С
  const [oldPrices, setOldPrices] = useState(0);  // старые цены, которых нет в 1С: видит только владелец
  const [photos, setPhotos] = useState(null);     // фото из 1С: сколько карточек с фото
  const [result, setResult] = useState(null);     // итог последнего действия
  const [busy, setBusy]     = useState(false);
  const [key, setKey]       = useState(null);     // { base, key } — показываем один раз
  const [priceRun, setPriceRun] = useState(null); // чей список цен открыт
  const [namesOpen, setNamesOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [f, r] = await Promise.all([adminStockFeed(), adminStockReview()]);
      setFeeds(f.data); setReview(r.data);
    } catch (err) { setFeeds(old => old || []); setResult({ ok: false, error: errorText(err, 'Не удалось загрузить обмен с 1С') }); }
    adminStats().then(r => setStats(r.data)).catch(() => {});
    adminLinksCount().then(r => setLinks(r.data.count || 0)).catch(() => {});
    if (owner) adminOldPricesCount().then(r => setOldPrices(r.data.count || 0)).catch(() => {});
    adminStockPhotosSummary().then(r => setPhotos(r.data)).catch(() => {});
    adminDrafts().then(r => setDrafts(r.data.length)).catch(() => {});
    adminStockFeedWaiting().then(r => window.dispatchEvent(new CustomEvent('stock-feed-waiting', { detail: r.data.count }))).catch(() => {});
  }, [owner]);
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
    await stock.open({ file: new File([r.data], `Посылка 1С ${when(run.createdAt)}.xlsx`), base: f.base, feedRun: run._id,
      warnings: [...(run.reasons || []), ...(run.skipped?.length ? [`Не в метрах, не взяты: ${run.skipped.join('; ')}`] : [])] });
  });
  const undo = (base, label) => act(async () => { const msg = await undoLastUpload(base, label); if (msg) show({ ok: true, msg }); });
  const undoPrices = (f, run) => {
    if (!window.confirm('Вернуть цены, какими они были до этой записи? Карточки, которые вы правили после неё, не изменятся.')) return;
    act(async () => {
      const { data: r } = await adminUndoFeedPrices(run._id);
      refreshOldPrices();
      show({ ok: true, msg: `Цены возвращены: ${r.restored}.${r.skipped ? ` Не тронуты, их правили позже: ${r.skipped}.` : ''} Сами цены больше не пишутся, пока вы не включите.` });
    });
  };
  const makeKey = f => {
    if (f.hasKey && !window.confirm('Старый ключ перестанет работать, новый нужно вписать на сервере 1С. Создать?')) return;
    act(async () => { const r = await adminStockFeedKey(f.base); setKey({ base: f.base, key: r.data.key }); });
  };

  if (!feeds) return <div className="feed-note">Загружаю…</div>;

  const rows = feeds.flatMap(f => {
    const last = f.runs.find(r => r.status !== 'try');
    const open = f.runs.find(r => ['preview', 'blocked'].includes(r.state));
    const prices = owner && f.runs.find(r => r.pricesOpen);
    return [
      f.silent && <Row key={f.base + 's'} bad title={`${f.label}: 1С молчит`} text={`с ${when(f.heardAt)}. Проверьте сервер 1С.`} />,
      f.paused && <Row key={f.base + 'p'} bad title={`${f.label}: запись на паузе`} text={owner ? 'после отката. Включите в настройках.' : 'после отката. Включает владелец.'} />,
      last?.state === 'failed'  && <Row key={last._id} bad title={`${f.label}: ошибка`} text={last.reasons?.join(' ')} />,
      last?.state === 'expired' && <Row key={last._id} title={`${f.label}: остатки устарели`} text="Отправьте из 1С ещё раз." />,
      open && <Row key={open._id} bad={open.state === 'blocked'} title={`Остатки ${f.label}`} n={open.summary?.changed} text={open.state === 'blocked' ? 'нужно проверить' : ''}
        button="Посмотреть" main busy={busy} onClick={() => openRun(f, open)} />,
      prices && <Row key={prices._id + 'c'} title={`Цены ${f.label}`} n={prices.prices.changed} text={priceNote(prices.prices)} button="Посмотреть" main busy={busy} onClick={() => { setResult(null); setPriceRun(prices._id); }} />,
    ].filter(Boolean);
  });

  const fresh = review.reduce((n, r) => n + r.newItems.filter(i => !i.isGroup).length, 0) + drafts;
  const names = review.filter(countNames);
  const nameCount = names.reduce((n, r) => n + countNames(r), 0);

  return (
    <div className="feed-page">
      <div className="admin-page-header"><h1 className="admin-page-title">Обмен с 1С</h1></div>

      <UploadResult result={result} undoing={busy} onClose={() => setResult(null)}
        onUndo={base => undo(base, feeds.find(f => f.base === base)?.label || base)} />

      {!rows.length && !fresh && !nameCount && !links && !stats?.unsorted && !oldPrices && <div className="feed-card">✅ Всё разобрано</div>}
      {rows}
      {oldPrices > 0 && <Row title="Старые цены" n={oldPrices} text="внести в 1С" button="Открыть" to="/admin/old-prices" />}
      <Row title="Справочник 1С" text="сырьё, крепёж и товары Matkasym: остаток и все цены" button="Открыть" to="/admin/stock-raw" />
      {links > 0 && <Row title="Связи с 1С" n={links} button="Разобрать" to="/admin/stock-links" />}
      {fresh > 0 && <Row title="Новые товары" n={fresh} button="Разобрать" to="/admin/sort?tab=new" />}
      {nameCount > 0 && (
        <Row title="Разные названия" n={nameCount} button={namesOpen ? 'Свернуть' : 'Разобрать'} onClick={() => setNamesOpen(v => !v)}>
          {namesOpen && names.map(r => (
            <div key={r.base} className="feed-base">
              <div className="feed-sub">{r.baseLabel}</div>
              <NamesPanel shared data={r} onDone={load} />
            </div>
          ))}
        </Row>
      )}
      {stats?.unsorted > 0 && <Row title="Без сета и категории" n={stats.unsorted} button="Разложить" to="/admin/sort" />}

      {photos && <PhotosLine data={photos} />}

      <h2 className="feed-h" style={{ marginTop: 24 }}>Базы</h2>
      {feeds.map(f => (
        <StockFeedPanel key={f.base} feed={f} owner={owner} busy={busy} newKey={key?.base === f.base ? key.key : ''}
          onMode={(x, m) => act(() => adminStockFeedMode(x.base, m))}
          onPriceMode={(x, m) => act(() => adminFeedPriceMode(x.base, m))}
          onKey={makeKey} onUndo={x => undo(x.base, x.label)} onUndoPrices={undoPrices} />
      ))}

      <StockPreviewModal {...stock} />
      {owner && priceRun && (
        <FeedPriceList runId={priceRun} onClose={() => { setPriceRun(null); load(); }}
          onDone={r => { setPriceRun(null); load(); show({ ok: true, msg: `✅ Записано цен: ${r.written}${r.cleared ? `, ушло в старые: ${r.cleared}` : ''}${r.kept ? `, осталась цена сайта: ${r.kept}` : ''}${r.skipped ? `. Пропущено, цену успели поменять: ${r.skipped}` : ''}` }); }} />
      )}
    </div>
  );
}

// Фото из 1С: скольким карточкам достались, скольким нет и почему, и когда обновились (server/lib/stockPhotos.js)
function PhotosLine({ data: d }) {
  const why = [[d.noPhoto, 'в 1С нет фото'], [d.notLinked, 'карточка не связана с 1С'], [d.waiting, 'ещё не приходили'], [d.unreadable, 'файл не открылся']].filter(([n]) => n > 0);
  return (
    <div className="feed-card feed-line">
      <span className="feed-grow"><b>Фото из 1С на карточках</b>
        {why.length > 0 && <small>Без фото: {why.map(([n, t]) => `${t} ${n}`).join(', ')}</small>}
        {d.bases.map(b => (
          <small key={b.base}>{b.label}: {b.doneAt ? `обновлено ${when(b.doneAt)}` : 'ещё не приходили'}
            {b.left > 0 ? `, осталось прислать ${b.left}` : ''}{b.unread > 0 ? `, не прочиталось в 1С ${b.unread}` : ''}</small>
        ))}
        <small>Приходят сами раз в день, в 9 утра</small></span>
      <span className="feed-n">{d.withPhoto} из {d.cards}</span>
    </div>
  );
}

// Сколько цен исчезнет, видно до открытия списка; причины остановки — в самом списке
const priceNote = p => {
  const gone = (p.clear || 0) + (p.lost || 0);
  if (gone) return `в 1С нет: ${gone}`;
  return p.changed ? '' : p.reasons?.length ? 'нужно проверить' : 'подтвердите';
};

// Одна строка — одно дело: название, число, кнопка
function Row({ title, n, text, bad, main, button, to, busy, onClick, children }) {
  const cls = `feed-btn ${main ? 'feed-btn--on' : ''}`;
  return (
    <div className={`feed-card feed-wait ${bad ? 'feed-wait--bad' : ''}`}>
      <div className="feed-line">
        <span className="feed-grow"><b>{title}</b>{text && <small>{text}</small>}</span>
        {n != null && <span className="feed-n">{n}</span>}
        {button && (to ? <Link to={to} className={cls}>{button}</Link> : <button type="button" className={cls} disabled={busy} onClick={onClick}>{button}</button>)}
      </div>
      {children}
    </div>
  );
}
