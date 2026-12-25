import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import JSZip from 'jszip';
import { signOf } from '../../utils/price';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { adminGetBrands, adminStats, adminGetProducts, adminUploadStock, adminUploadPrices, adminUploadPhotos, adminPreviewNomenclature, adminConfirmNomenclature, adminConfirmStockItems, adminNomenclatureName, adminStockBackups, adminRestoreStockBackup, adminLinkStockItem } from '../../api/index';
import { useAuth } from '../../context/AuthContext';
import { canEditCatalog } from '../../constants/roles';
import SearchSelect from '../../components/SearchSelect';
import StockFeedPanel from './StockFeedPanel';
import StockPreviewDecisions, { decisionsToPayload } from './StockPreviewDecisions';

// PDF.js worker. Берём его из сборки, а не с CDN: на cdnjs выкладывают не
// каждую версию pdf.js, и промах по версии молча ломает разбор PDF.
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// Базы 1С и их прайсы (зеркалит server/lib/stockBases.js).
// Набор цен у баз разный: в Казахстан Matkasym отгружает по экспортному
// прайсу в долларах, у остальных баз экспортного прайса нет.
const STOCK_BASES = [
  { key: 'makein',   label: 'Make-in',     priceTypes: ['retail', 'wholesale', 'dealer', 'cost'] },
  { key: 'matkasym', label: 'Matkasym',    priceTypes: ['retail', 'dealer', 'wholesale', 'cost', 'export'] },
  // Трубы: отчёт другой («Оборотная ведомость по ТМЗ»), и остаток с ценой
  // приходят одним файлом — отдельных кнопок прайса у базы нет.
  { key: 'tubes',    label: 'Matkasym Трубы', priceTypes: [],
    hint: 'Оборотная ведомость по ТМЗ: остаток берётся из сальдо на конец периода, в метрах; цена оттуда же идёт в закупочную' },
  { key: 'qtop',     label: 'Matkasym KZ', priceTypes: ['retail', 'wholesale', 'cost'] },
];

const PRICE_BTN = {
  retail:    { label: '💰 Розничные цены',  color: '#3b5bdb', bg: '#e8f0ff' },
  wholesale: { label: '💰 Оптовые цены',    color: '#c47a00', bg: '#fff8e1' },
  dealer:    { label: '💰 Дилерские цены',  color: '#0d9488', bg: '#e6fffa' },
  cost:      { label: '💰 Закупочные цены', color: '#7c3aed', bg: '#f3e8ff' },
  export:    { label: '💵 Экспорт ($)',     color: '#166534', bg: '#dcfce7' },
};
// Экспортный прайс всегда в долларах; Matkasym KZ закупает по нему же
const currencyOf = (base, type) => type === 'export' ? '$' : base === 'qtop' ? (type === 'cost' ? '$' : '₸') : 'сом';

function StatCard({ label, value, sub, red, green, to, icon }) {
  const navigate = useNavigate();
  const style = {
    background: 'var(--admin-surface)',
    border: '1px solid var(--admin-line)',
    borderRadius: 16,
    padding: '22px 24px',
    cursor: to ? 'pointer' : 'default',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    transition: 'box-shadow .22s, transform .22s, border-color .22s',
    textDecoration: 'none',
    color: 'inherit',
  };

  const inner = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
        <p className="admin-stat-card__label">{label}</p>
        {icon && <span style={{ fontSize: 20, opacity: .5 }}>{icon}</span>}
      </div>
      <p className="admin-stat-card__value" style={red ? { color: 'var(--red)' } : green ? { color: '#2d7a3a' } : {}}>
        {value ?? <span style={{ opacity: .3 }}>—</span>}
      </p>
      {sub && <p style={{ fontSize: 12, color: 'var(--slate)', marginTop: 2 }}>{sub}</p>}
    </>
  );

  if (to) {
    return (
      <Link to={to} className="admin-stat-card" style={style}>
        {inner}
      </Link>
    );
  }
  return <div className="admin-stat-card" style={style}>{inner}</div>;
}

function ProductAlertList({ products, navigate }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
      {products.map(p => (
        <div
          key={p._id}
          onClick={() => navigate(`/admin/products/${p._id}`)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '8px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.7)',
            cursor: 'pointer', fontSize: 13, gap: 12,
            border: '1px solid rgba(0,0,0,0.06)',
            transition: 'background .15s',
          }}
          onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.95)'}
          onMouseLeave={e => e.currentTarget.style.background = 'rgba(255,255,255,0.7)'}
        >
          <span style={{ fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {p.fullName || p.name}
          </span>
          <span style={{ color: 'var(--slate)', fontSize: 12, flexShrink: 0 }}>
            {p.stock} шт. · {p.priceUndefined ? 'цена не определена' : `${(p.price || 0).toLocaleString('ru')} ${signOf(p)}`}
          </span>
          <span style={{ fontSize: 11, color: 'var(--slate)', flexShrink: 0 }}>→</span>
        </div>
      ))}
    </div>
  );
}

// Чем карточка сцеплена со строкой выгрузки — по этому видно, надёжна ли связь:
// код и артикул переживают переименование, имя без пробелов — уже догадка.
const MATCH_LABELS = {
  link:      'указана вами',
  code:      'по коду 1С',
  sku:       'по артикулу',
  name:      'по имени',
  prevName:  'по имени из прошлой выгрузки',
  looseName: 'по имени без пробелов',
  tube:      'по геометрии трубы',
};

// Строка «было → стало» из отчёта о переименовании номенклатуры.
// Имя из 1С показываем целиком и переносом: обрезанное многоточием название
// бесполезно — именно по нему и надо понять, что изменилось.
//
// Кнопки здесь, а не «сходите в карточку и поправьте руками»: список, который
// только показывает расхождения, читают один раз, а потом перестают.
function RenameRow({ item, kind, busy, onResolve }) {
  const mismatch = kind === 'mismatch';
  const suspect  = kind === 'suspect';
  const btn = (extra = {}) => ({
    padding: '5px 11px', borderRadius: 7, fontSize: 12, fontWeight: 700,
    cursor: busy ? 'wait' : 'pointer', opacity: busy ? .5 : 1, ...extra,
  });

  return (
    <div style={{
      padding: '9px 12px', marginBottom: 6, borderRadius: 8,
      background: '#fff', border: '1px solid #e2e8f0',
    }}>
      <div style={{ fontSize: 12.5, color: '#64748b', textDecoration: mismatch ? 'none' : 'line-through' }}>
        {mismatch ? 'На карточке: ' : ''}{item.was}
      </div>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: '#111' }}>
        {mismatch ? 'В базе: ' : '→ '}{item.now}
      </div>
      <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 2 }}>
        {mismatch ? `Связь: ${MATCH_LABELS[item.how] || item.how}` : `Карточка: ${item.card}`}
        {item.sku ? ` · ${item.sku}` : ''}
        {suspect ? ` · в выгрузке ${item.stock} шт. · совпадение ${item.score}%` : ''}
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
        <button
          disabled={busy}
          onClick={() => onResolve(item, 'rename', kind)}
          style={btn({ border: 'none', background: '#1d4ed8', color: '#fff' })}
        >
          {suspect ? `Это он — переименовать и вернуть ${item.stock} шт.` : 'Взять имя из 1С'}
        </button>
        <button
          disabled={busy}
          onClick={() => onResolve(item, suspect ? 'skip' : 'keep', kind)}
          style={btn({ border: '1.5px solid #e2e8f0', background: '#fff', color: '#475569' })}
        >
          {suspect ? 'Это другой товар' : 'Так и называется'}
        </button>
        <Link to={`/admin/products/${item.id}`} style={{ fontSize: 12, color: '#64748b', marginLeft: 'auto' }}>
          Открыть карточку →
        </Link>
      </div>
    </div>
  );
}

export default function AdminDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [stats,        setStats]        = useState(null);
  const [liquidationItems, setLiquidationItems] = useState([]);
  const [showAllLiquidation, setShowAllLiquidation] = useState(false);
  const [syncLoading,   setSyncLoading]   = useState(false);
  const [syncResult,    setSyncResult]    = useState(null);
  const [undoingStock,  setUndoingStock]  = useState(false);
  // Предпросмотр загрузки остатков: { file, base, data, decisions } — пишем только после «Применить»
  const [stockPreview,  setStockPreview]  = useState(null);
  const [applyingStock, setApplyingStock] = useState(false);
  const [linkBusy,      setLinkBusy]      = useState('');
  const [stockBase,     setStockBase]     = useState('makein');
  // Товары из выгрузки, которых нет в каталоге — ждут подтверждения
  const [newItems,      setNewItems]      = useState(null);   // { base, items: [{name, stock, buffer, isGroup, checked}] }
  // Названия номенклатуры в 1С: { baseLabel, renamed: [{was, now, card, sku}], suspects, mismatch }
  const [renames,       setRenames]       = useState(null);
  const [showMismatch,  setShowMismatch]  = useState(false);
  const [renameBusy,    setRenameBusy]    = useState('');
  const [renameError,   setRenameError]   = useState('');
  // Сет обязателен: без него карточка проваливается в «Без сета», где её никто
  // не видит. Так за месяцы накопилось полторы сотни товаров, часть с остатком.
  //
  // Сет у каждого товара свой. Одна выгрузка остатков приносит вперемешку и
  // урны, и щиты, и грунтовку — общим сетом на всё окно их не разложить, а
  // добавлять пришлось бы по одному, заново загружая файл. Поэтому сет стоит
  // в строке товара, а выпадашка сверху проставляет его сразу всем отмеченным.
  const [assignTo,      setAssignTo]      = useState('');   // 'бренд::сет' для отмеченных
  const [setGroups,     setSetGroups]     = useState([]);   // [{ brand, brandLabel, sets: [{key,label}] }]
  const [addingItems,   setAddingItems]   = useState(false);
  const [priceLoading,  setPriceLoading]  = useState(null);
  const [photoLoading,       setPhotoLoading]       = useState(false);
  const [nomenclatureLoading, setNomenclatureLoading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({});

  useEffect(() => {
    adminStats().then(r => setStats(r.data)).catch(() => {});
    adminGetProducts({ productStatus: 'liquidation', limit: 500 })
      .then(r => setLiquidationItems(r.data.products || []))
      .catch(() => {});
  }, []);

  const inStockPct = stats && stats.products > 0
    ? Math.round(((stats.products - stats.outOfStock) / stats.products) * 100)
    : null;

  const isOwner = user?.role === 'owner';
  const canEdit = canEditCatalog(user?.role);

  const setProgress = (key, val) => setUploadProgress(p => ({ ...p, [key]: val }));

  const handlePriceUpload = async (e, type) => {
    const file = e.target.files[0];
    if (!file) return;
    setPriceLoading(type);
    setProgress(type, 0);
    setSyncResult(null);
    try {
      const r = await adminUploadPrices(file, type, stockBase, pct => setProgress(type, pct));
      const d = r.data;
      setSyncResult({ ok: true, msg: `✅ ${d.typeLabel} базы «${d.baseLabel}» обновлены (${currencyOf(stockBase, type)}) — совпало: ${d.matched}, пропущено: ${d.skipped}${d.cleared ? `, в прайсе цены нет, на карточке теперь пусто: ${d.cleared}` : ''}${d.clearNote ? `. Внимание: ${d.clearNote}` : ''}` });
    } catch (err) {
      setSyncResult({ ok: false, error: err?.response?.data?.error || 'Ошибка загрузки' });
    } finally {
      setPriceLoading(null);
      setProgress(type, 0);
      e.target.value = '';
    }
  };

  // Справочник сетов — для выпадашек в окне подтверждения. Сеты сгруппированы
  // по бренду: бренд отдельной выпадашкой не нужен, он однозначно следует из сета.
  useEffect(() => {
    adminGetBrands()
      .then(r => setSetGroups((r.data || [])
        .filter(b => (b.sets || []).length)
        .map(b => ({
          brand: b.key,
          brandLabel: b.label || b.key.replace('matkasym-', '').toUpperCase(),
          // Имя сета как есть: labelRu — перевод для витрины, а не название
          sets: (b.sets || []).map(x => ({ key: x.key, label: x.label || x.key })),
        }))))
      .catch(() => setSetGroups([]));
  }, []);

  // Название в 1С может повторяться — различаем позиции ещё и по коду
  const itemKey = i => `${i.code || ''}|${i.name}`;

  const handleAddNewItems = async () => {
    // Идут только те, кому сет проставлен: без сета сервер и не примет.
    const items = newItems.items.filter(i => i.checked && i.dest);
    if (!items.length) { setNewItems(null); return; }
    setAddingItems(true);
    try {
      const r = await adminConfirmStockItems(newItems.base, items.map(i => {
        const [brand, set] = i.dest.split('::');
        return { name: i.name, stock: i.stock, buffer: i.buffer, code: i.code, brand, set };
      }), newItems.backupId);
      setSyncResult({ ok: true, msg: `✅ Добавлено товаров: ${r.data.added}${r.data.skipped ? `, пропущено: ${r.data.skipped}` : ''}` });
      // Добавленные уходят из списка, остальные остаются: сеты проставляют
      // партиями, и закрывать окно после первой значило бы грузить файл заново.
      const added = new Set(items.map(itemKey));
      const rest  = newItems.items.filter(i => !added.has(itemKey(i)));
      setNewItems(rest.length ? { ...newItems, items: rest } : null);
      adminStats().then(r => setStats(r.data)).catch(() => {});
    } catch (err) {
      setSyncResult({ ok: false, error: err?.response?.data?.error || 'Ошибка добавления' });
    } finally { setAddingItems(false); }
  };

  // Решение по расхождению имени. Строку убираем из списка сразу после ответа сервера:
  // отчёт собран по файлу, перезагружать его ради одной строки незачем.
  const LIST_OF_KIND = { renamed: 'renamed', suspect: 'suspects', mismatch: 'mismatch' };
  const resolveName = async (item, action, kind) => {
    const listKey = LIST_OF_KIND[kind];
    const drop = () => setRenames(r => {
      if (!r) return r;
      const next = { ...r, [listKey]: r[listKey].filter(x => x.id !== item.id) };
      return (next.renamed.length || next.suspects.length || next.mismatch.length) ? next : null;
    });

    // «Это другой товар» — решение про строку выгрузки, а не про карточку:
    // на сервер идти незачем, товар останется в списке новых позиций.
    if (action === 'skip') return drop();

    setRenameBusy(item.id + kind);
    setRenameError('');
    try {
      await adminNomenclatureName({
        id: item.id, base: renames.base, name: item.now, action,
        // Остаток возвращаем только у догадок: там товар пропал из файла и обнулился.
        ...(action === 'rename' && kind === 'suspect' ? { stock: item.stock, code: item.code } : {}),
      });
      drop();
    } catch (err) {
      setRenameError(err?.response?.data?.error || 'Не удалось сохранить');
    } finally {
      setRenameBusy('');
    }
  };

  // Связать строку выгрузки со старой карточкой: имя 1С и остаток уходят на неё,
  // фото, цена и описание остаются. Новую карточку не заводим.
  const linkNewItem = async (item, target) => {
    setLinkBusy(item.name);
    try {
      await adminLinkStockItem({ base: newItems.base, productId: target.id, name: item.name, stock: item.stock, buffer: item.buffer, code: item.code });
      setSyncResult({ ok: true, msg: `🔗 «${item.name}» связана с карточкой «${target.name}» — ${item.stock} шт.` });
      setNewItems(n => {
        const rest = n.items.filter(x => itemKey(x) !== itemKey(item));
        return rest.length ? { ...n, items: rest } : null;
      });
      adminStats().then(r => setStats(r.data)).catch(() => {});
    } catch (err) {
      setSyncResult({ ok: false, error: err?.response?.data?.error || 'Не удалось связать' });
    } finally { setLinkBusy(''); }
  };

  // Откат последней загрузки базы — по снимку, сделанному перед ней
  const [feedReload, setFeedReload] = useState(0);
  const undoLastStockUpload = async (base) => {
    const label = STOCK_BASES.find(b => b.key === base)?.label || base;
    let last;
    try {
      const r = await adminStockBackups(30);
      last = (r.data || []).find(b => b.base === base && !b.restoredAt);
    } catch (_) { /* покажем общую ошибку ниже */ }
    if (!last) { setSyncResult({ ok: false, error: `Для базы «${label}» нет загрузки, которую можно откатить` }); return; }
    const when = new Date(last.createdAt).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const sum  = last.summary?.changed != null ? `, изменила ${last.summary.changed} карточек` : '';
    if (!confirm(`Откатить загрузку остатков «${label}» от ${when}${last.createdBy?.name ? ` (${last.createdBy.name})` : ''}${sum}?\n\nОстатки, имена и артикулы 1С вернутся как были до неё.`)) return;
    setUndoingStock(true);
    try {
      const r = await adminRestoreStockBackup(last._id);
      setFeedReload(n => n + 1);   // после отката автозапись встаёт на паузу
      setSyncResult({ ok: true, msg: `↩️ Загрузка «${label}» от ${when} откачена — возвращено ${r.data.restored} карточек${r.data.removedCards?.length ? `, удалено пустых новых: ${r.data.removedCards.length}` : ''}` });
      setNewItems(null); setRenames(null);
      adminStats().then(r => setStats(r.data)).catch(() => {});
    } catch (err) {
      setSyncResult({ ok: false, error: err?.response?.data?.error || 'Ошибка отката' });
    } finally { setUndoingStock(false); }
  };

  // Шаг 1: файл → предпросмотр. Ничего не записывается.
  const handleStockUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setSyncLoading(true);
    setProgress('stock', 0);
    setSyncResult(null);
    try {
      const r = await adminUploadStock(file, stockBase, pct => setProgress('stock', pct), 'preview');
      setStockPreview({ file, base: stockBase, data: r.data, decisions: {} });
    } catch (err) {
      setSyncResult({ ok: false, error: err?.response?.data?.error || 'Ошибка загрузки' });
    } finally {
      setSyncLoading(false);
      setProgress('stock', 0);
      e.target.value = '';
    }
  };

  // То же для посылки, которую прислала сама 1С
  const openFeedRun = async ({ file, base, feedRun }) => {
    const r = await adminUploadStock(file, base, null, 'preview');
    setStockPreview({ file, base, feedRun, data: r.data, decisions: {} });
  };

  // Шаг 2: «Применить» в предпросмотре — запись (сервер сначала делает снимок для отката)
  const applyStockPreview = async () => {
    const { file, base, decisions, feedRun } = stockPreview;
    setApplyingStock(true);
    setSyncLoading(true);
    try {
      const r = await adminUploadStock(file, base, pct => setProgress('stock', pct), 'confirm', { ...decisionsToPayload(decisions), feedRun });
      setStockPreview(null);
      setFeedReload(n => n + 1);
      setSyncResult({ ok: true, ...r.data });
      adminStats().then(r => setStats(r.data)).catch(() => {});
      // Новые строки: сначала предлагаем связать с похожей старой карточкой.
      // Галочку «завести новую» ставим только там, где похожих нет вовсе.
      if (r.data.newItems?.length) {
        setNewItems({
          base: r.data.base,
          baseLabel: r.data.baseLabel,
          backupId: r.data.backupId,
          items: r.data.newItems.map(i => ({
            ...i, checked: !i.isGroup && !i.maybeRenamedFrom && !(i.similar || []).length, dest: '',
          })),
        });
      }
      if (r.data.renamed?.length || r.data.renameSuspects?.length || r.data.nameMismatch?.length) {
        setRenames({
          base:      r.data.base,
          baseLabel: r.data.baseLabel,
          renamed:   r.data.renamed || [],
          suspects:  r.data.renameSuspects || [],
          mismatch:  r.data.nameMismatch || [],
        });
        setShowMismatch(false);
        setRenameError('');
      }
      if (r.data.excelBase64) {
        const binary = atob(r.data.excelBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `пропущенные_${new Date().toISOString().slice(0, 10)}.xlsx`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      const error = err?.response?.data?.error;
      // Сервер отказал — предпросмотр не закрываем: выбранные связи пришлось бы расставлять
      // заново. Без ответа сервера неизвестно, записалось ли, повторять оттуда нельзя.
      if (error) setStockPreview(s => (s ? { ...s, error } : s));
      else { setStockPreview(null); setSyncResult({ ok: false, error: 'Ошибка загрузки' }); }
    } finally {
      setApplyingStock(false);
      setSyncLoading(false);
      setProgress('stock', 0);
    }
  };

  // Extract images from PDF file - renders each page and extracts embedded images
  const extractPhotosFromPdf = async (file) => {
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const results = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const ops = await page.getOperatorList();

      // Find image objects in the page
      for (let i = 0; i < ops.fnArray.length; i++) {
        if (ops.fnArray[i] === pdfjsLib.OPS.paintImageXObject ||
            ops.fnArray[i] === pdfjsLib.OPS.paintJpegXObject) {
          const imgName = ops.argsArray[i][0];
          try {
            const img = await page.objs.get(imgName);
            if (img && img.data) {
              // Convert image data to blob
              const canvas = document.createElement('canvas');
              canvas.width = img.width;
              canvas.height = img.height;
              const ctx = canvas.getContext('2d');
              const imgData = ctx.createImageData(img.width, img.height);

              // Handle different image formats
              if (img.data.length === img.width * img.height * 4) {
                imgData.data.set(img.data);
              } else if (img.data.length === img.width * img.height * 3) {
                // RGB to RGBA
                for (let j = 0; j < img.width * img.height; j++) {
                  imgData.data[j * 4] = img.data[j * 3];
                  imgData.data[j * 4 + 1] = img.data[j * 3 + 1];
                  imgData.data[j * 4 + 2] = img.data[j * 3 + 2];
                  imgData.data[j * 4 + 3] = 255;
                }
              }

              ctx.putImageData(imgData, 0, 0);
              const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
              if (blob && blob.size > 5000) { // Skip tiny images
                results.push({
                  name: `pdf_page${pageNum}_img${results.length + 1}`,
                  blob,
                  ext: 'jpg'
                });
              }
            }
          } catch (e) {
            // Skip problematic images
          }
        }
      }
    }

    return results;
  };

  // Extract images from Excel file on client side
  const extractPhotosFromExcel = async (file) => {
    const arrayBuffer = await file.arrayBuffer();
    const zip = await JSZip.loadAsync(arrayBuffer);

    // Parse shared strings for product names
    let sharedStrings = [];
    const ssFile = zip.file(/xl\/sharedstrings\.xml/i)[0];
    if (ssFile) {
      const ssXml = await ssFile.async('string');
      const parser = new DOMParser();
      const doc = parser.parseFromString(ssXml, 'text/xml');
      const sis = doc.getElementsByTagName('si');
      for (const si of sis) {
        const texts = si.getElementsByTagName('t');
        sharedStrings.push(Array.from(texts).map(t => t.textContent || '').join(''));
      }
    }

    // Parse sheet to find product names by row (column S = 19)
    const sheetFile = zip.file('xl/worksheets/sheet1.xml');
    if (!sheetFile) throw new Error('Лист не найден');
    const sheetXml = await sheetFile.async('string');
    const sheetDoc = new DOMParser().parseFromString(sheetXml, 'text/xml');
    const rows = sheetDoc.getElementsByTagName('row');

    const productsByRow = new Map();
    for (const row of rows) {
      const rowNum = parseInt(row.getAttribute('r') || '0');
      if (rowNum < 80) continue;
      const cells = row.getElementsByTagName('c');
      let itemNum = null, prodName = null;
      for (const cell of cells) {
        const ref = cell.getAttribute('r') || '';
        const col = ref.replace(/[0-9]/g, '');
        const vElem = cell.getElementsByTagName('v')[0];
        const val = vElem?.textContent;
        if (col === 'C' && val) {
          const n = parseInt(val);
          if (!isNaN(n) && n > 0 && n < 10000) itemNum = n;
        }
        if (col === 'S' && val !== undefined) {
          if (cell.getAttribute('t') === 's' && sharedStrings[parseInt(val)]) {
            prodName = sharedStrings[parseInt(val)];
          } else {
            prodName = val;
          }
        }
      }
      if (itemNum && prodName && !prodName.startsWith('Цена:')) {
        productsByRow.set(rowNum, prodName.trim());
      }
    }

    // Parse drawing relationships
    const relsFile = zip.file('xl/drawings/_rels/drawing1.xml.rels');
    const drawingFile = zip.file('xl/drawings/drawing1.xml');
    if (!relsFile || !drawingFile) throw new Error('Нет встроенных изображений');

    const relsXml = await relsFile.async('string');
    const relsDoc = new DOMParser().parseFromString(relsXml, 'text/xml');
    const rels = relsDoc.getElementsByTagName('Relationship');
    const ridToFile = new Map();
    for (const rel of rels) {
      const rid = rel.getAttribute('Id');
      const target = rel.getAttribute('Target') || '';
      if (target.includes('media/')) ridToFile.set(rid, target.replace('../media/', ''));
    }

    // Parse drawing.xml to get image positions
    const drawingXml = await drawingFile.async('string');
    const drawingDoc = new DOMParser().parseFromString(drawingXml, 'text/xml');
    const anchors = drawingDoc.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing', 'twoCellAnchor');

    const result = [];
    const usedProducts = new Set();

    for (const anchor of anchors) {
      const fromElem = anchor.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing', 'from')[0];
      const rowElem = fromElem?.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing', 'row')[0];
      const row = parseInt(rowElem?.textContent || '-1');
      if (row < 80) continue;

      const blip = anchor.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'blip')[0];
      const rid = blip?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed');
      if (!rid || !ridToFile.has(rid)) continue;

      let bestName = null, bestDist = 100;
      for (const [prodRow, name] of productsByRow) {
        const dist = Math.abs(prodRow - row);
        if (dist < bestDist && dist <= 10 && !usedProducts.has(name)) {
          bestDist = dist;
          bestName = name;
        }
      }

      if (bestName) {
        const imgFile = zip.file(`xl/media/${ridToFile.get(rid)}`);
        if (imgFile) {
          usedProducts.add(bestName);
          const blob = await imgFile.async('blob');
          const ext = ridToFile.get(rid).split('.').pop() || 'png';
          result.push({ name: bestName, blob, ext });
        }
      }
    }
    return result;
  };

  const handlePhotoUpload = async (e) => {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    setPhotoLoading(true);
    setProgress('photos', 0);
    setSyncResult(null);

    try {
      let filesToUpload = files;
      let sourceFile = '';

      // If single Excel file, extract photos on client
      if (files.length === 1 && (files[0].name.endsWith('.xlsx') || files[0].name.endsWith('.xls'))) {
        setSyncResult({ ok: true, msg: '📦 Извлекаем фото из Excel...' });
        sourceFile = files[0].name;
        const extracted = await extractPhotosFromExcel(files[0]);
        setSyncResult({ ok: true, msg: `📦 Извлечено ${extracted.length} фото, загружаем...` });
        filesToUpload = extracted.map(({ name, blob, ext }) => {
          const file = new File([blob], `${name}.${ext}`, { type: `image/${ext}` });
          return file;
        });
      }

      // Extract images from PDF
      if (files.length === 1 && files[0].name.endsWith('.pdf')) {
        setSyncResult({ ok: true, msg: '📦 Извлекаем фото из PDF...' });
        sourceFile = files[0].name;
        const extracted = await extractPhotosFromPdf(files[0]);
        if (extracted.length === 0) {
          setSyncResult({ ok: false, error: '❌ Не удалось извлечь фото из PDF. Попробуйте Excel файл.' });
          setPhotoLoading(false);
          e.target.value = '';
          return;
        }
        setSyncResult({ ok: true, msg: `📦 Извлечено ${extracted.length} фото, загружаем...` });
        filesToUpload = extracted.map(({ name, blob, ext }) => {
          const file = new File([blob], `${name}.${ext}`, { type: `image/${ext}` });
          return file;
        });
      }

      // Upload in batches of 10 to avoid memory issues
      const BATCH_SIZE = 10;
      let matched = 0, notFound = 0, total = filesToUpload.length;

      for (let i = 0; i < filesToUpload.length; i += BATCH_SIZE) {
        const batch = filesToUpload.slice(i, i + BATCH_SIZE);
        const r = await adminUploadPhotos(batch, () => {}, sourceFile);
        matched += r.data.matched || 0;
        notFound += r.data.notFound || 0;
        setProgress('photos', Math.round(((i + batch.length) / total) * 100));
      }

      setSyncResult({ ok: true, msg: `✅ Фото загружены — совпало: ${matched}, не найдено: ${notFound}, всего: ${total}` });
    } catch (err) {
      setSyncResult({ ok: false, error: err?.response?.data?.error || err.message || 'Ошибка загрузки' });
    } finally {
      setPhotoLoading(false);
      setProgress('photos', 0);
      e.target.value = '';
    }
  };

  const handleNomenclatureUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setNomenclatureLoading(true);
    setSyncResult(null);
    try {
      const r = await adminPreviewNomenclature(file);
      const items = r.data.items || [];
      if (items.length === 0) {
        setSyncResult({ ok: true, msg: '✅ Новых товаров не найдено — все уже в базе' });
      } else {
        const r2 = await adminConfirmNomenclature(items);
        setSyncResult({ ok: true, msg: `✅ Добавлено ${r2.data.added} товаров из 1С` });
        adminStats().then(r => setStats(r.data)).catch(() => {});
      }
    } catch (err) {
      setSyncResult({ ok: false, error: err?.response?.data?.error || 'Ошибка импорта' });
    } finally {
      setNomenclatureLoading(false);
      e.target.value = '';
    }
  };

  const PREVIEW = 6;
  const liquidationPreview = showAllLiquidation ? liquidationItems : liquidationItems.slice(0, PREVIEW);

  // Список сетов для окна подтверждения. Один и тот же в строке товара и в
  // выпадашке сверху, поэтому собран один раз. Бренд зашит в значение: сет
  // принадлежит своему бренду, спрашивать его отдельно незачем.
  const setOptions = setGroups.map(g => (
    <optgroup key={g.brand} label={g.brandLabel}>
      {g.sets.map(x => <option key={x.key} value={`${g.brand}::${x.key}`}>{x.label}</option>)}
    </optgroup>
  ));
  // Тот же список для поля с поиском: бренд идёт подсказкой второй строкой,
  // по нему тоже ищется — у трёх брендов сетов под полсотни.
  const setSearchOptions = setGroups.flatMap(g =>
    g.sets.map(x => ({ value: `${g.brand}::${x.key}`, label: x.label, hint: g.brandLabel })));

  const newItemsList = newItems?.items || [];
  const checkedCount = newItemsList.filter(i => i.checked).length;
  const readyCount   = newItemsList.filter(i => i.checked && i.dest).length;
  const noSetCount   = checkedCount - readyCount;

  return (
    <div>
      <div className="admin-page-header">
        <div>
          <h1 className="admin-page-title">Дашборд</h1>
          <p style={{ color: 'var(--slate)', fontSize: 13, margin: '2px 0 0' }}>
            Добро пожаловать, {user?.name}
          </p>
        </div>
      </div>

      {/* Stats grid */}
      <div className="admin-stats">
        <StatCard
          label="Каталог всех товаров"
          value={stats?.products}
          sub={inStockPct !== null ? `${inStockPct}% в наличии` : undefined}
          icon="📦"
          to="/admin/all-catalog"
        />
        <StatCard
          label="Товары которых нет в наличии"
          value={stats?.outOfStock}
          sub={stats?.outOfStock > 0 ? 'Требуют внимания' : 'Всё есть'}
          red={stats?.outOfStock > 0}
          green={stats?.outOfStock === 0}
          icon="⚠️"
          to="/admin/out-of-stock"
        />
        <StatCard
          label="Каталог по сетам"
          value="→"
          sub="Линейки, сеты, каталог"
          icon="📋"
          to="/admin/sets"
        />
        <StatCard
          label="Фронтмены"
          value={stats?.frontmen ?? '→'}
          sub="Представители брендов"
          icon="👤"
          to="/admin/frontmen"
        />
        {isOwner && (
          <StatCard
            label="Пользователи"
            value={stats?.users}
            sub={stats?.usersOnline > 0
              ? `● ${stats.usersOnline} онлайн${stats?.pending > 0 ? ` · ${stats.pending} ожидают` : ''}`
              : stats?.pending > 0 ? `${stats.pending} ожидают подтверждения` : 'Нет активных'}
            icon="👥"
            to="/admin/users"
          />
        )}
      </div>

      {/* Quick actions */}
      <div style={{ marginBottom: 32 }}>
        <p style={{ fontWeight: 800, fontSize: 12, textTransform: 'uppercase', letterSpacing: 1, color: 'var(--slate)', marginBottom: 12 }}>
          Быстрые действия
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          {canEdit && (
            <Link to="/admin/products/new" className="btn btn-primary">
              + Добавить товар
            </Link>
          )}
          {/* Выбор базы 1С для остатков — базы независимы, каждая правит только свой остаток */}
          {canEdit && (
            <select
              value={stockBase}
              onChange={e => setStockBase(e.target.value)}
              disabled={syncLoading}
              title={STOCK_BASES.find(b => b.key === stockBase)?.hint || 'Из какой базы 1С выгружены остатки'}
              style={{
                padding: '9px 12px', borderRadius: 8, border: '1.5px solid #2d7a3a',
                color: '#2d7a3a', fontWeight: 700, fontSize: 14, background: '#fff',
                cursor: syncLoading ? 'wait' : 'pointer', outline: 'none',
              }}
            >
              {STOCK_BASES.map(b => <option key={b.key} value={b.key}>База: {b.label}</option>)}
            </select>
          )}
          {canEdit && (
            <button
              onClick={() => undoLastStockUpload(stockBase)}
              disabled={undoingStock || syncLoading}
              title="Вернуть остатки выбранной базы как были до последней загрузки"
              style={{
                padding: '9px 14px', borderRadius: 8, border: '1.5px solid #e74c3c', background: '#fff',
                color: '#e74c3c', fontWeight: 700, fontSize: 14,
                cursor: undoingStock ? 'wait' : 'pointer', opacity: undoingStock || syncLoading ? .5 : 1,
              }}>
              {undoingStock ? 'Откатываю…' : '↩️ Откатить последнюю загрузку'}
            </button>
          )}
          {canEdit && [
            { key: 'stock',     label: `📥 Остатки ${STOCK_BASES.find(b => b.key === stockBase)?.label}`, color: '#2d7a3a', bg: '#e8f5e9', disabled: syncLoading, onChange: handleStockUpload, accept: '.xlsx' },
            // Кнопки цен — только те, что есть у выбранной базы
            ...(STOCK_BASES.find(b => b.key === stockBase)?.priceTypes || []).map(t => ({
              key: t, label: PRICE_BTN[t].label, color: PRICE_BTN[t].color, bg: PRICE_BTN[t].bg,
              disabled: !!priceLoading, onChange: e => handlePriceUpload(e, t), accept: '.xlsx',
            })),
            { key: 'photos',    label: '🖼 Фото',             color: '#7b2d8b', bg: '#f8e8ff', disabled: photoLoading,            onChange: handlePhotoUpload,                          accept: 'image/*,.xlsx,.xls,.pdf', multiple: true },
            { key: 'nomenclature', label: '📥 Новые из 1С',  color: '#7c3aed', bg: '#f3e8ff', disabled: nomenclatureLoading,        onChange: handleNomenclatureUpload,                   accept: '.xlsx' },
          ].map(({ key, label, color, bg, disabled, onChange, accept, multiple }) => {
            const pct = uploadProgress[key] || 0;
            const active = key === 'stock' ? syncLoading : key === 'photos' ? photoLoading : key === 'nomenclature' ? nomenclatureLoading : priceLoading === key;
            return (
              <label key={key} style={{ position: 'relative', overflow: 'hidden', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '9px 18px', borderRadius: 8, cursor: disabled ? 'wait' : 'pointer', border: `1.5px solid ${color}`, color, fontWeight: 700, fontSize: 14, minWidth: 160, background: '#fff', userSelect: 'none' }}>
                <input type="file" accept={accept} multiple={multiple} style={{ display: 'none' }} onChange={onChange} disabled={disabled} />
                {/* progress fill */}
                {active && (
                  <span style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, background: bg, width: `${pct}%`, transition: 'width .2s', borderRadius: 6 }} />
                )}
                <span style={{ position: 'relative', zIndex: 1 }}>
                  {active ? `${pct < 100 ? `${pct}%` : '⏳ Обрабатываю...'}` : label}
                </span>
              </label>
            );
          })}
          <Link to="/admin/sets" className="btn btn-outline">
            📦 Каталог по сетам
          </Link>

          {isOwner && (
            <Link to="/admin/users" className="btn btn-outline">
              👥 Пользователи
            </Link>
          )}
        </div>
      </div>

      {isOwner && <StockFeedPanel onOpen={openFeedRun} reload={feedReload} />}

      {/* Предпросмотр загрузки остатков: цифры до записи. Применяется только по кнопке. */}
      {stockPreview && (() => {
        const d = stockPreview.data, p = d.preview || {};
        const danger = (p.toZero || 0) > 100;
        const Stat = ({ label, value, color }) => (
          <div style={{ flex: '1 1 120px', padding: '10px 12px', borderRadius: 10, background: '#fafafa', border: '1px solid #eee' }}>
            <div style={{ fontSize: 22, fontWeight: 800, color: color || '#111' }}>{value}</div>
            <div style={{ fontSize: 12, color: '#777' }}>{label}</div>
          </div>
        );
        return (
          <div
            style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,.5)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
            onClick={() => !applyingStock && setStockPreview(null)}
          >
            <div style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 680, maxHeight: '85vh', display: 'flex', flexDirection: 'column', padding: 22 }} onClick={e => e.stopPropagation()}>
              <div style={{ fontSize: 18, fontWeight: 800, color: '#111' }}>
                Предпросмотр: остатки базы «{d.baseLabel}»
              </div>
              <div style={{ fontSize: 12.5, color: '#888', margin: '6px 0 14px' }}>
                Файл «{stockPreview.file.name}». Пока ничего не записано. Перед записью сохранится снимок —
                загрузку можно будет откатить кнопкой «Откатить последнюю загрузку».
                {d.warehouses?.length > 0 && <> Склады: {d.warehouses.join(' + ')}.</>}
                {d.hasCodeColumn
                  ? <> По коду 1С нашлось: {d.matchedBy?.code || 0}, новых кодов запомним: {d.codeLearned || 0}.</>
                  : <> В файле нет столбца «Код» — товары ищутся по артикулу и названию.</>}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                <Stat label="изменится карточек" value={p.changed || 0} />
                <Stat label="обнулится" value={p.toZero || 0} color={p.toZero ? '#c0392b' : undefined} />
                <Stat label="вырастет / уменьшится" value={`${p.increased || 0} / ${p.decreased || 0}`} />
                <Stat label="новых строк — без карточки" value={p.newRows || 0} color={p.newRows ? '#b45309' : undefined} />
              </div>
              {danger && (
                <div style={{ padding: '10px 12px', borderRadius: 10, background: '#fff0f0', border: '1.5px solid #e74c3c', color: '#c0392b', fontSize: 13, fontWeight: 700, marginBottom: 12 }}>
                  🛑 Обнуляется очень много карточек — проверьте, та ли выбрана база и тот ли отчёт выгружен.
                </div>
              )}
              <div style={{ flex: 1, overflowY: 'auto', border: '1px solid #eee', borderRadius: 10 }}>
                <StockPreviewDecisions data={d} value={stockPreview.decisions}
                  onChange={decisions => setStockPreview(s => (s ? { ...s, decisions, error: '' } : s))} />
                {(p.zeroedSample || []).length > 0 && (
                  <div style={{ padding: '8px 12px', fontSize: 12, fontWeight: 800, color: '#c0392b', background: '#fff7f7' }}>Обнулятся (самые крупные)</div>
                )}
                {(p.zeroedSample || []).map(c => (
                  <div key={'z' + c.id} style={{ display: 'flex', gap: 10, padding: '6px 12px', borderBottom: '1px solid #f5f5f5', fontSize: 13 }}>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                    <span style={{ fontWeight: 700, color: '#c0392b', whiteSpace: 'nowrap' }}>{c.from} → 0</span>
                  </div>
                ))}
                <div style={{ padding: '8px 12px', fontSize: 12, fontWeight: 800, color: '#444', background: '#fafafa' }}>Крупнейшие изменения</div>
                {(p.changesSample || []).map(c => (
                  <div key={'c' + c.id} style={{ display: 'flex', gap: 10, padding: '6px 12px', borderBottom: '1px solid #f5f5f5', fontSize: 13 }}>
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                    <span style={{ fontWeight: 700, color: c.to > c.from ? '#2d7a3a' : '#c0392b', whiteSpace: 'nowrap' }}>{c.from} → {c.to}</span>
                  </div>
                ))}
                {!(p.changesSample || []).length && <div style={{ padding: 12, fontSize: 13, color: '#888' }}>Остатки не меняются</div>}
              </div>
              {stockPreview.error && (
                <div style={{ marginTop: 12, fontSize: 13, fontWeight: 700, color: '#c0392b' }}>
                  Загрузка не прошла. {stockPreview.error}
                </div>
              )}
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 14 }}>
                <button onClick={() => setStockPreview(null)} disabled={applyingStock}
                  style={{ padding: '9px 16px', borderRadius: 9, border: '1.5px solid #e5e5e5', background: '#fff', color: '#555', fontSize: 13.5, fontWeight: 700, cursor: 'pointer' }}>Отмена</button>
                <button onClick={applyStockPreview} disabled={applyingStock}
                  style={{ padding: '9px 18px', borderRadius: 9, border: 'none', background: danger ? '#c0392b' : '#2d7a3a', color: '#fff', fontSize: 13.5, fontWeight: 700, cursor: applyingStock ? 'wait' : 'pointer', opacity: applyingStock ? .6 : 1 }}>
                  {applyingStock ? 'Применяю…' : danger ? 'Всё равно применить' : 'Применить'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Товары из выгрузки, которых нет в каталоге — подтверждение перед созданием.
          Не добавляем молча: в выгрузке кроме товаров есть строки-группы и сырьё. */}
      {newItems && (
        <div
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,.5)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
          onClick={() => !addingItems && setNewItems(null)}
        >
          <div style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 760, maxHeight: '85vh', display: 'flex', flexDirection: 'column', padding: 22 }} onClick={e => e.stopPropagation()}>
            <div style={{ fontSize: 18, fontWeight: 800, color: '#111' }}>
              В остатках «{newItems.baseLabel}» есть товары, которых нет в каталоге
            </div>
            <div style={{ fontSize: 12.5, color: '#888', margin: '6px 0 14px' }}>
              Отмечены только похожие на товар. Строки-группы («Итого», «01 TAZA KIYM», «Вешалки») распознаны и сняты —
              проверьте, прежде чем добавлять. Сет у каждого товара свой: отметьте те, что идут в один сет, выберите
              его сверху и нажмите «Проставить». Добавить можно частями — окно останется с остальными.
            </div>

            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: '#444' }}>Отмеченным сет:</span>
              <SearchSelect
                style={{ width: 240 }}
                inputStyle={{ padding: '7px 24px 7px 10px', borderRadius: 8, border: '1.5px solid #e0e0e0', fontSize: 13, fontWeight: 600 }}
                value={assignTo} onChange={setAssignTo}
                emptyLabel="— выберите сет —" placeholder="— выберите сет —"
                options={setSearchOptions}
              />
              <button
                onClick={() => setNewItems(n => ({ ...n, items: n.items.map(i => i.checked ? { ...i, dest: assignTo } : i) }))}
                disabled={!assignTo || !checkedCount}
                style={{
                  padding: '6px 12px', borderRadius: 8, border: 'none', background: '#2d7a3a', color: '#fff',
                  fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
                  opacity: !assignTo || !checkedCount ? .45 : 1,
                }}>Проставить ({checkedCount})</button>
              <span style={{ flex: 1 }} />
              <button onClick={() => setNewItems(n => ({ ...n, items: n.items.map(i => ({ ...i, checked: true })) }))}
                style={{ padding: '6px 12px', borderRadius: 8, border: '1.5px solid #e5e5e5', background: '#fff', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>Отметить все</button>
              <button onClick={() => setNewItems(n => ({ ...n, items: n.items.map(i => ({ ...i, checked: false })) }))}
                style={{ padding: '6px 12px', borderRadius: 8, border: '1.5px solid #e5e5e5', background: '#fff', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>Снять все</button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', border: '1px solid #eee', borderRadius: 10 }}>
              {/* Галочка с названием под label, выпадашка снаружи: внутри label
                  клик по ней снимал бы галочку заодно с выбором сета. */}
              {newItems.items.map((it, idx) => (
                <div key={idx} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px',
                  borderBottom: '1px solid #f5f5f5',
                  background: it.isGroup ? '#fafafa' : '#fff',
                }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, cursor: 'pointer' }}>
                    <input type="checkbox" checked={it.checked}
                      onChange={e => { const v = e.target.checked; setNewItems(n => ({ ...n, items: n.items.map((x, i) => i === idx ? { ...x, checked: v } : x) })); }} />
                    <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: it.isGroup ? '#999' : '#222', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.name}
                    </span>
                    {it.isGroup && (
                      <span style={{ fontSize: 10.5, fontWeight: 700, color: '#b45309', background: '#fef3c7', borderRadius: 20, padding: '2px 8px', whiteSpace: 'nowrap' }}>похоже на группу</span>
                    )}
                    {it.maybeRenamedFrom && (
                      <span
                        title={`Похоже на переименованный товар «${it.maybeRenamedFrom}» — не заводите дубль, поправьте имя на карточке`}
                        style={{ fontSize: 10.5, fontWeight: 700, color: '#1d4ed8', background: '#e0e7ff', borderRadius: 20, padding: '2px 8px', whiteSpace: 'nowrap' }}>
                        переименован?
                      </span>
                    )}
                  </label>
                  {/* Похожие старые карточки: связать — и дубль не появится */}
                  {!it.isGroup && (it.similar || []).length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flexShrink: 0, maxWidth: 230 }}>
                      {it.similar.slice(0, 2).map(sm => (
                        <button key={sm.id}
                          onClick={() => linkNewItem(it, sm)}
                          disabled={!!linkBusy || sm.takenInFile}
                          title={sm.takenInFile ? 'Эта карточка уже получила остаток из другой строки файла' : `Связать со старой карточкой «${sm.name}» (${sm.score}%) — фото, цена и описание останутся`}
                          style={{
                            padding: '3px 8px', borderRadius: 7, border: '1.5px solid #c7d2fe', background: '#f5f7ff',
                            color: '#1d4ed8', fontSize: 11.5, fontWeight: 700, textAlign: 'left',
                            cursor: linkBusy ? 'wait' : sm.takenInFile ? 'not-allowed' : 'pointer', opacity: sm.takenInFile ? .45 : 1,
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          }}>
                          {linkBusy === it.name ? '…' : `🔗 ${sm.name} · ${sm.score}%`}
                        </button>
                      ))}
                    </div>
                  )}
                  {/* Сет у строки свой: щиты и урны из одной выгрузки идут в разные. */}
                  <select
                    value={it.dest}
                    onChange={e => { const v = e.target.value; setNewItems(n => ({ ...n, items: n.items.map((x, i) => i === idx ? { ...x, dest: v } : x) })); }}
                    style={{
                      width: 168, flexShrink: 0, padding: '4px 6px', borderRadius: 7, fontSize: 12,
                      fontWeight: 600, cursor: 'pointer',
                      border: `1.5px solid ${it.dest ? '#cfe3d4' : it.checked ? '#f0a0a0' : '#e8e8e8'}`,
                      background: it.dest ? '#f4faf5' : it.checked ? '#fff5f5' : '#fff',
                      color: it.dest ? '#2d7a3a' : '#999',
                    }}>
                    <option value="">— сет —</option>
                    {setOptions}
                  </select>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: '#2d7a3a', minWidth: 60, textAlign: 'right' }}>{it.stock} шт</span>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', alignItems: 'center', marginTop: 14 }}>
              <span style={{ fontSize: 12.5, color: noSetCount ? '#c0392b' : '#888', marginRight: 'auto' }}>
                {readyCount > 0 && <>Готовы к добавлению: <b style={{ color: '#111' }}>{readyCount}</b> из {newItems.items.length}. </>}
                {noSetCount > 0
                  ? `${noSetCount} отмечено без сета — без него товар попадёт в «Без сета», и его никто не увидит`
                  : readyCount === 0 && 'Отметьте товары и проставьте им сет'}
              </span>
              <button onClick={() => setNewItems(null)} disabled={addingItems}
                style={{ padding: '9px 16px', borderRadius: 9, border: '1.5px solid #e5e5e5', background: '#fff', color: '#555', fontSize: 13.5, fontWeight: 700, cursor: 'pointer' }}>Не добавлять</button>
              <button onClick={handleAddNewItems}
                disabled={addingItems || !readyCount}
                style={{ padding: '9px 18px', borderRadius: 9, border: 'none', background: '#2d7a3a', color: '#fff', fontSize: 13.5, fontWeight: 700, cursor: addingItems ? 'wait' : 'pointer', opacity: addingItems || !readyCount ? .5 : 1 }}>
                {addingItems ? 'Добавляю…' : `Добавить в каталог${readyCount ? ` (${readyCount})` : ''}`}</button>
            </div>
          </div>
        </div>
      )}

      {/* Неразобранные товары: без сета их нет в каталоге по сетам, а «Прочее»
          на витрине сета уезжает общей кучей в самый низ. И то и другое прячет
          карточку от людей, поэтому считаем вместе и показываем на дашборде —
          а не ждём, пока кто-то поставит фильтр во «Всём каталоге». */}
      {stats?.unsorted > 0 && (
        <Link to="/admin/no-set" style={{ textDecoration: 'none' }}>
          <div style={{
            marginBottom: 20, padding: '12px 18px', borderRadius: 10,
            background: '#fffbeb', border: '1.5px solid #fcd34d',
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          }}>
            <span style={{ fontSize: 16 }}>⚠️</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: '#92400e' }}>
              Неразобранных товаров: {stats.unsorted}
            </span>
            <span style={{ fontSize: 12.5, color: '#a16207' }}>
              без сета — {stats.noSet}, в категории «Прочее» — {stats.noCat}: их не видно ни в выгрузках, ни на витрине
            </span>
            <span style={{ marginLeft: 'auto', fontSize: 12.5, fontWeight: 700, color: '#92400e' }}>
              Разобрать →
            </span>
          </div>
        </Link>
      )}

      {/* Результат загрузки остатков */}
      {syncResult && (
        <div style={{
          marginBottom: 20, padding: '12px 18px', borderRadius: 10,
          background: syncResult.ok ? '#f0faf2' : '#fff0f0',
          border: `1.5px solid ${syncResult.ok ? '#2d7a3a' : '#e74c3c'}`,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: syncResult.ok ? '#2d7a3a' : '#c0392b' }}>
            {syncResult.ok
              ? (syncResult.msg || <>
                  ✅ Остатки базы <b>{syncResult.baseLabel}</b> обновлены — совпало: {syncResult.matched}, обнулено: {syncResult.zeroed}
                  {syncResult.buffersUpdated > 0 && `, буфер обновлён у ${syncResult.buffersUpdated}`}
                  {syncResult.pricesUpdated > 0 && `, цена обновлена у ${syncResult.pricesUpdated}`}
                  {syncResult.unit === 'м' && (
                    <div style={{ fontSize: 12, fontWeight: 500, opacity: .75, marginTop: 4 }}>
                      Остаток труб записан в метрах — на карточке рядом стоит число шестиметровых хлыстов
                    </div>
                  )}
                  {syncResult.warehouses?.length > 0 && (
                    <div style={{ fontSize: 12, fontWeight: 500, opacity: .75, marginTop: 4 }}>
                      Склады: {syncResult.warehouses.join(' + ')}
                    </div>
                  )}
                </>)
              : `❌ ${syncResult.error}`}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {syncResult.ok && syncResult.base && syncResult.backupId && !syncResult.msg && (
              <button
                onClick={() => undoLastStockUpload(syncResult.base)}
                disabled={undoingStock}
                style={{
                  padding: '5px 12px', borderRadius: 7, border: '1.5px solid #e74c3c',
                  background: '#fff', color: '#e74c3c', fontSize: 12.5, fontWeight: 700,
                  cursor: undoingStock ? 'wait' : 'pointer', opacity: undoingStock ? .5 : 1,
                  whiteSpace: 'nowrap',
                }}
              >
                {undoingStock ? 'Откатываю…' : 'Отменить'}
              </button>
            )}
            <button onClick={() => setSyncResult(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, opacity: .5 }}>×</button>
          </div>
        </div>
      )}

      {/* Переименования номенклатуры в 1С. Связь по артикулу их переживает молча,
          и карточка остаётся со старым названием — пока об этом не скажут. */}
      {renames && (
        <div style={{
          marginBottom: 20, padding: '14px 18px', borderRadius: 10,
          background: '#f5f7ff', border: '1.5px solid #c7d2fe',
        }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#1e3a8a' }}>
              ✏️ Названия номенклатуры в базе «{renames.baseLabel}»
            </div>
            <button onClick={() => setRenames(null)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, opacity: .5, flexShrink: 0 }}>×</button>
          </div>

          {renames.renamed.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 12.5, color: '#475569', marginBottom: 6 }}>
                Товар нашёлся, остаток записан верно — разошлось только название:
                <b> {renames.renamed.length}</b>. Имя на карточке можно подтянуть из 1С одной кнопкой.
              </div>
              {renames.renamed.map(r => (
                <RenameRow key={r.id} item={r} kind="renamed"
                  busy={renameBusy === r.id + 'renamed'} onResolve={resolveName} />
              ))}
            </div>
          )}

          {renames.suspects.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12.5, color: '#9a3412', marginBottom: 6 }}>
                Похоже на переименование, но связать само не получилось — <b>{renames.suspects.every(s => s.kept) ? 'остаток пока прежний' : 'остаток обнулён'}</b>:
                <b> {renames.suspects.length}</b>. Если это тот же товар — кнопка переименует
                карточку и поставит остаток из этой же выгрузки, ждать следующей не нужно.
              </div>
              {renames.suspects.map(r => (
                <RenameRow key={r.id} item={r} kind="suspect"
                  busy={renameBusy === r.id + 'suspect'} onResolve={resolveName} />
              ))}
            </div>
          )}

          {/* Расхождение с каталогом. У каждой из трёх баз 1С своя номенклатура,
              и своё название там — обычное дело: список справочный, не список ошибок. */}
          {renames.mismatch.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12.5, color: '#475569', marginBottom: 6 }}>
                В этой базе называются иначе, чем на карточке: <b>{renames.mismatch.length}</b>.
                Остаток записан верно. У каждой базы своя номенклатура, поэтому другое название —
                норма: «Так и называется» уберёт строку отсюда навсегда. «Взять имя из 1С» —
                когда это опечатка (латиница вместо кириллицы, лишний пробел).
              </div>
              {(showMismatch ? renames.mismatch : renames.mismatch.slice(0, 5)).map(r => (
                <RenameRow key={r.id} item={r} kind="mismatch"
                  busy={renameBusy === r.id + 'mismatch'} onResolve={resolveName} />
              ))}
              {renames.mismatch.length > 5 && (
                <button
                  onClick={() => setShowMismatch(v => !v)}
                  style={{
                    background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                    fontSize: 12.5, fontWeight: 700, color: '#1d4ed8',
                  }}>
                  {showMismatch ? 'Свернуть' : `Показать все (${renames.mismatch.length})`}
                </button>
              )}
            </div>
          )}

          {renameError && (
            <div style={{ marginTop: 10, fontSize: 12.5, fontWeight: 700, color: '#c0392b' }}>
              {renameError}
            </div>
          )}
        </div>
      )}

      {/* ── ЛИКВИДАЦИЯ ── */}
      {liquidationItems.length > 0 && (
        <div style={{
          background: 'linear-gradient(135deg, #fef3c7 0%, #fde68a 100%)',
          border: '1px solid #f59e0b',
          borderRadius: 16,
          padding: '18px 22px',
          marginBottom: 20,
        }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ fontSize: 24 }}>🏷️</span>
              <div>
                <div style={{ fontWeight: 800, fontSize: 15, color: '#92400e', letterSpacing: 0.2 }}>
                  ЛИКВИДАЦИЯ — {liquidationItems.length} {liquidationItems.length === 1 ? 'товар' : liquidationItems.length < 5 ? 'товара' : 'товаров'}
                </div>
                <div style={{ fontSize: 13, color: '#78350f', marginTop: 3, fontWeight: 600 }}>
                  🔥 Нужно распродать: сняты с производства, залежались или требуют акции
                </div>
              </div>
            </div>
            <Link
              to="/admin/all-catalog?productStatus=liquidation"
              style={{ fontSize: 12, fontWeight: 700, color: '#92400e', textDecoration: 'none', flexShrink: 0, padding: '6px 14px', border: '1.5px solid #92400e', borderRadius: 8, background: '#fff' }}
            >
              Все →
            </Link>
          </div>

          <ProductAlertList products={liquidationPreview} navigate={navigate} />

          {liquidationItems.length > PREVIEW && (
            <button
              onClick={() => setShowAllLiquidation(v => !v)}
              style={{ marginTop: 10, background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700, color: '#92400e' }}
            >
              {showAllLiquidation ? 'Свернуть ▲' : `Показать все ${liquidationItems.length} ▼`}
            </button>
          )}
        </div>
      )}

      {/* Pending users alert */}
      {isOwner && stats?.pending > 0 && (
        <Link to="/admin/users" style={{ textDecoration: 'none' }}>
          <div style={{
            background: '#fffbf0',
            border: '1.5px solid #f0c060',
            borderRadius: 12,
            padding: '14px 20px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            cursor: 'pointer',
            transition: 'box-shadow .2s',
          }}
          onMouseEnter={e => e.currentTarget.style.boxShadow = '0 4px 16px rgba(240,192,96,.3)'}
          onMouseLeave={e => e.currentTarget.style.boxShadow = 'none'}
          >
            <span style={{ fontSize: 24 }}>⏳</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, color: '#7a5000' }}>
                {stats.pending} {stats.pending === 1 ? 'пользователь ожидает' : 'пользователей ожидают'} подтверждения
              </div>
              <div style={{ fontSize: 12, color: '#c47a00', marginTop: 2 }}>
                Нажмите чтобы перейти к управлению →
              </div>
            </div>
          </div>
        </Link>
      )}
    </div>
  );
}
