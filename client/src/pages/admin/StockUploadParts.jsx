import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import SearchSelect from '../../components/SearchSelect';
import StockPreviewDecisions from './StockPreviewDecisions';
import { rowKey, errorText } from './stockUpload';
import { adminGetBrands, adminConfirmStockItems, adminLinkStockItem, adminNomenclatureName, adminStockReviewNotSame } from '../../api';
import './StockFeed.css';

// Окна загрузки остатков: предпросмотр, итог, товары без карточки, названия.
// Стоят и на дашборде (после Excel), и на странице «Обмен с 1С».

export function FeedModal({ onClose, width = 760, children }) {
  return (
    <div className="feed-overlay" onClick={onClose}>
      <div className="feed-modal" style={{ maxWidth: width }} onClick={e => e.stopPropagation()}>{children}</div>
    </div>
  );
}

function Stat({ label, value, color }) {
  return (
    <div className="feed-stat">
      <div style={{ fontSize: 22, fontWeight: 800, color: color || '#111' }}>{value}</div>
      <div style={{ fontSize: 12, color: '#777' }}>{label}</div>
    </div>
  );
}

/** Предпросмотр остатков: цифры до записи. Принимает то, что вернул useStockPreview */
export function StockPreviewModal({ preview, setPreview, applying, apply }) {
  if (!preview) return null;
  const d = preview.data, p = d.preview || {};
  const danger = (p.toZero || 0) > 100;
  const line = (c, key, color) => (
    <div key={key} className="feed-change">
      <span>{c.name}</span>
      <b style={{ color }}>{c.from} → {c.to}</b>
    </div>
  );
  return (
    <FeedModal width={680} onClose={() => !applying && setPreview(null)}>
      <div className="feed-modal-title" style={{ marginBottom: 12 }}>Остатки {d.baseLabel}</div>
      {!preview.feedRun && <div className="feed-note" style={{ marginBottom: 12 }}>{preview.file.name}{!d.hasCodeColumn && ' · без столбца «Код», ищем по названию'}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <Stat label="изменится" value={p.changed || 0} />
        <Stat label="станет 0" value={p.toZero || 0} color={p.toZero ? '#c0392b' : undefined} />
        <Stat label="больше / меньше" value={`${p.increased || 0} / ${p.decreased || 0}`} />
        <Stat label="новых товаров" value={p.newRows || 0} color={p.newRows ? '#b45309' : undefined} />
      </div>
      {danger && (
        <div className="feed-danger">🛑 Очень много товаров станет 0. Проверьте, та ли это база.</div>
      )}
      {/* То, на чём можно ошибиться, — здесь, перед самой кнопкой, а не в списке посылок */}
      {(preview.warnings || []).map(x => <div key={x} className="feed-error" style={{ margin: '0 0 8px' }}>{x}</div>)}
      <div className="feed-scroll">
        <StockPreviewDecisions data={d} value={preview.decisions}
          onChange={decisions => setPreview(s => (s ? { ...s, decisions, error: '' } : s))} />
        {(p.zeroedSample || []).length > 0 && <div className="feed-list-title" style={{ color: '#c0392b', background: '#fff7f7' }}>Станет 0</div>}
        {(p.zeroedSample || []).map(c => line({ ...c, to: 0 }, 'z' + c.id, '#c0392b'))}
        <div className="feed-list-title">Самые большие изменения</div>
        {(p.changesSample || []).map(c => line(c, 'c' + c.id, c.to > c.from ? '#2d7a3a' : '#c0392b'))}
        {!(p.changesSample || []).length && <div className="feed-note" style={{ padding: 12 }}>Остатки не меняются</div>}
      </div>
      {preview.error && <div className="feed-error">Загрузка не прошла. {preview.error}</div>}
      <div className="feed-row feed-end" style={{ marginTop: 14 }}>
        <button type="button" className="feed-btn" onClick={() => setPreview(null)} disabled={applying}>Отмена</button>
        <button type="button" className={`feed-btn ${danger ? 'feed-btn--red' : 'feed-btn--on'}`} onClick={apply} disabled={applying}>
          {applying ? 'Применяю…' : danger ? 'Всё равно применить' : 'Применить'}
        </button>
      </div>
    </FeedModal>
  );
}

/** Итог загрузки. result: { ok, msg } | { ok, ...отчёт, todo? } | { ok: false, error } */
export function UploadResult({ result: r, undoing, onUndo, onClose }) {
  if (!r) return null;
  return (
    <div className={`feed-result ${r.ok ? '' : 'feed-result--bad'}`}>
      <div className="feed-grow">
        {!r.ok ? `❌ ${r.error}` : r.msg || <>
          ✅ Остатки {r.baseLabel} записаны
          {r.todo && <small><Link to="/admin/stock-feed">Осталось разобрать: {r.todo.items + r.todo.names} →</Link></small>}
        </>}
      </div>
      {r.ok && r.base && r.backupId && !r.msg && (
        <button type="button" className="feed-btn feed-btn--undo" onClick={() => onUndo(r.base)} disabled={undoing}>{undoing ? 'Откатываю…' : 'Отменить'}</button>
      )}
      <button type="button" className="feed-x" aria-label="Закрыть" onClick={onClose}>×</button>
    </div>
  );
}

// ── Товары 1С без карточки ──────────────────────────────────────────────────

// Сеты по брендам: бренд отдельно не спрашиваем, он однозначно следует из сета
function useSets() {
  const [groups, setGroups] = useState([]);
  useEffect(() => {
    adminGetBrands()
      .then(r => setGroups((r.data || []).filter(b => (b.sets || []).length).map(b => ({
        brand: b.key,
        label: b.label || b.key.replace('matkasym-', '').toUpperCase(),
        // Имя сета как есть: labelRu — перевод для витрины, а не название
        sets: b.sets.map(x => ({ value: `${b.key}::${x.key}`, label: x.label || x.key })),
      }))))
      .catch(() => {});
  }, []);
  return groups;
}

// Галочку «завести новую» ставим только там, где похожих карточек нет вовсе
const looksNew = i => !i.isGroup && !i.maybeRenamedFrom && !(i.similar || []).length;

/**
 * Не заводим молча: в выгрузке кроме товаров есть строки-группы и сырьё.
 * Сет у каждого товара свой и обязателен: без него карточка проваливается в «Без сета»,
 * где её никто не видит. Выпадашка сверху проставляет его сразу всем отмеченным.
 *
 * data    — { base, baseLabel, unit?, backupId, items }
 * onDone(текст, строки) — эти строки решены
 */
export function NewItemsPanel({ data, onDone }) {
  const { base, items } = data;
  const groups = useSets();
  const [picks, setPicks] = useState({});      // { [rowKey]: { checked, dest } } — переживает обновление списка
  const [assignTo, setAssignTo] = useState('');
  const [busy, setBusy]   = useState('');
  const [error, setError] = useState('');

  const pick = i => ({ checked: looksNew(i), dest: '', ...picks[rowKey(i)] });
  const set  = (list, change) => setPicks(old => ({ ...old, ...Object.fromEntries(list.map(i => [rowKey(i), { ...pick(i), ...change }])) }));
  const checked = items.filter(i => pick(i).checked);
  const ready   = checked.filter(i => pick(i).dest);
  const noSet   = checked.length - ready.length;

  const act = async (key, fn, fallback) => {
    setBusy(key); setError('');
    try { await fn(); } catch (err) { setError(errorText(err, fallback)); } finally { setBusy(''); }
  };
  const add = () => act('add', async () => {
    const { data: r } = await adminConfirmStockItems(base, ready.map(i => {
      const [brand, set] = pick(i).dest.split('::');
      return { name: i.name, stock: i.stock, buffer: i.buffer, code: i.code, brand, set };
    }), data.backupId);
    onDone(`✅ Создано черновиков: ${r.added}${r.skipped ? `. Пропущено: ${r.skipped}, такие карточки уже есть: ${(r.skippedNames || []).slice(0, 5).join('; ')}` : ''}`, ready);
  }, 'Не удалось добавить');
  // Имя 1С и остаток уходят на старую карточку, фото, цена и описание остаются
  const link = (i, target) => act(rowKey(i), async () => {
    await adminLinkStockItem({ base, productId: target.id, name: i.name, stock: i.stock, buffer: i.buffer, code: i.code });
    onDone(`🔗 «${i.name}» связана с карточкой «${target.name}», остаток ${i.stock}`, [i]);
  }, 'Не удалось связать');

  return (
    <div>
      <div className="feed-sub">{data.baseLabel}: новые товары</div>
      <div className="feed-note">На сайте появятся, когда владелец или дизайнер добавит фото и характеристики.</div>
      <div className="feed-row" style={{ margin: '12px 0' }}>
        <SearchSelect className="feed-set"
          inputStyle={{ padding: '9px 24px 9px 10px', borderRadius: 8, border: '1.5px solid #e0e0e0', fontSize: 13, fontWeight: 600 }}
          value={assignTo} onChange={setAssignTo} emptyLabel="— сет для отмеченных —" placeholder="— сет для отмеченных —"
          options={groups.flatMap(g => g.sets.map(x => ({ ...x, hint: g.label })))} />
        <button type="button" className="feed-btn feed-btn--on" disabled={!assignTo || !checked.length} onClick={() => set(checked, { dest: assignTo })}>Проставить ({checked.length})</button>
        <span className="feed-grow" />
        <button type="button" className="feed-btn" onClick={() => set(items, { checked: true })}>Отметить все</button>
        <button type="button" className="feed-btn" onClick={() => set(items, { checked: false })}>Снять все</button>
      </div>

      <div className="feed-items">
        {items.map(i => {
          const p = pick(i);
          return (
            <div key={rowKey(i)} className={`feed-item ${i.isGroup ? 'feed-item--group' : ''}`}>
              {/* Выпадашка снаружи label: внутри клик по ней снимал бы галочку */}
              <label className="feed-item-name">
                <input type="checkbox" checked={p.checked} onChange={e => set([i], { checked: e.target.checked })} />
                <span>
                  {i.name}
                  {i.isGroup && <em style={{ color: '#b45309', background: '#fef3c7' }}>похоже на группу</em>}
                  {i.maybeRenamedFrom && <em style={{ color: '#1d4ed8', background: '#e0e7ff' }}>возможно, бывший «{i.maybeRenamedFrom}»</em>}
                </span>
              </label>
              <b className="feed-item-stock">{i.stock} {data.unit || 'шт'}</b>
              {!i.isGroup && (i.similar || []).length > 0 && (
                <div className="feed-item-links">
                  {i.similar.slice(0, 2).map(sm => (
                    <button key={sm.id} type="button" onClick={() => link(i, sm)} disabled={!!busy || sm.takenInFile}
                      title={sm.takenInFile ? 'Эта карточка уже получила остаток из другой строки 1С' : `Совпадение ${sm.score}%`}>
                      {busy === rowKey(i) ? '…' : `Связать: ${sm.name}${sm.sku ? ` · ${sm.sku}` : ''}`}
                    </button>
                  ))}
                </div>
              )}
              <div className="feed-item-end">
                <select value={p.dest} aria-label="Сет" className={p.dest ? 'is-set' : p.checked ? 'is-missing' : ''} onChange={e => set([i], { dest: e.target.value })}>
                  <option value="">— сет —</option>
                  {groups.map(g => <optgroup key={g.brand} label={g.label}>{g.sets.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}</optgroup>)}
                </select>
              </div>
            </div>
          );
        })}
      </div>

      {error && <div className="feed-error">{error}</div>}
      <div className="feed-row" style={{ marginTop: 12 }}>
        <span className="feed-grow feed-note" style={noSet ? { color: '#c0392b' } : undefined}>
          {noSet ? `Отмечено без сета: ${noSet}. Их не добавим, пока сет не выбран.` : ready.length ? `Готовы к добавлению: ${ready.length} из ${items.length}` : 'Отметьте товары и выберите им сет'}
        </span>
        <button type="button" className="feed-btn feed-btn--on" disabled={!!busy || !ready.length} onClick={add}>
          {busy === 'add' ? 'Создаю…' : `Создать черновики${ready.length ? ` (${ready.length})` : ''}`}
        </button>
      </div>
    </div>
  );
}

// ── Названия номенклатуры ───────────────────────────────────────────────────

// Имя из 1С показываем целиком: обрезанное многоточием бесполезно, по нему и решают
function NameRow({ item, kind, busy, onResolve }) {
  const suspect = kind === 'suspects';
  return (
    <div className="feed-name">
      <div className="feed-pair"><span>Сайт</span><Link to={`/admin/products/${item.id}`}>{kind === 'mismatch' ? item.was : item.card}</Link></div>
      <div className="feed-pair"><span>1С</span><b>{item.now}{suspect && ` · ${item.stock}`}</b></div>
      <div className="feed-row" style={{ marginTop: 10 }}>
        <button type="button" className="feed-btn" disabled={busy} onClick={() => onResolve(item, suspect ? 'skip' : 'keep', kind)}>{suspect ? 'Нет, другой' : 'Оставить'}</button>
        <button type="button" className="feed-btn feed-btn--blue" disabled={busy} onClick={() => onResolve(item, 'rename', kind)}>{suspect ? 'Да, это он' : 'Взять из 1С'}</button>
      </div>
    </div>
  );
}

/** data — { base, renamed, suspects, mismatch }; onDone(список, id) — строка решена */
export function NamesPanel({ data, onDone, shared = false }) {
  const [all, setAll]     = useState(false);
  const [busy, setBusy]   = useState('');
  const [error, setError] = useState('');

  const resolve = async (item, action, kind) => {
    setBusy(item.id + kind); setError('');
    try {
      // «Это другой товар» — решение про строку выгрузки, а не про карточку: её не трогаем
      if (action === 'skip') { if (shared) await adminStockReviewNotSame(data.base, item.id); }
      else await adminNomenclatureName({
        id: item.id, base: data.base, name: item.now, action,
        // Остаток возвращаем только у догадок: там товар пропал из файла и обнулился
        ...(action === 'rename' && kind === 'suspects' ? { stock: item.stock, code: item.code } : {}),
      });
      onDone(kind, item.id);
    } catch (err) { setError(errorText(err, 'Не удалось сохранить')); }
    finally { setBusy(''); }
  };
  const rows = (list, kind) => list.map(r => <NameRow key={r.id} item={r} kind={kind} busy={busy === r.id + kind} onResolve={resolve} />);
  const { renamed, suspects, mismatch } = data;

  return (
    <div>
      {suspects.length > 0 && <>
        <div className="feed-note" style={{ color: '#9a3412', margin: '10px 0 6px' }}>
          Это один и тот же товар? {suspects.every(s => s.kept) ? 'Остаток пока прежний.' : 'Остаток сейчас 0.'}
        </div>
        {rows(suspects, 'suspects')}
      </>}
      {renamed.length > 0 && <>
        {rows(renamed, 'renamed')}
      </>}
      {/* У каждой базы 1С своя номенклатура, и своё название там — обычное дело */}
      {mismatch.length > 0 && <>
        {rows(all ? mismatch : mismatch.slice(0, 5), 'mismatch')}
        {mismatch.length > 5 && <button type="button" className="feed-link" onClick={() => setAll(v => !v)}>{all ? 'Свернуть' : `Показать все (${mismatch.length})`}</button>}
      </>}
      {error && <div className="feed-error">{error}</div>}
    </div>
  );
}
