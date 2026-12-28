import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import SearchSelect from '../../components/SearchSelect';
import ImageUploader from '../../components/ImageUploader';
import { cloudinaryOpt } from '../../utils/drive';
import { errorText, rowKey } from './stockUpload';
import LinkPicker from './LinkPicker';
import {
  adminStockReview, adminStockReviewHide, adminStockReviewUnhide, adminLinkStockItem,
  adminLinkCard, adminLinkCards, adminDrafts, adminDraftCreate, adminDraftSave, adminDraftPublish, adminDraftRemove,
} from '../../api';

// Новые товары из 1С: строка → черновик → фото, характеристики, сет, категория → на сайт.
// Чего не хватает, решает сервер (lib/productDrafts.js); до публикации товара на сайте нет.

const LACK = { photo: 'фото', specs: 'характеристики', set: 'сет', category: 'категория' };
const place = (brand, set) => (set ? `${brand}::${set}` : '');

/** sets, cats(place) — списки для выбора; onCount(n) — сколько ждёт; onPublished — обновить каталог */
export default function NewProducts({ sets, cats, onCount, onPublished }) {
  const [review, setReview] = useState(null);
  const [drafts, setDrafts] = useState([]);
  const [picked, setPicked] = useState(() => new Set());
  const [edit, setEdit]     = useState(null);        // id открытого черновика
  const [busy, setBusy]     = useState(false);
  const [note, setNote]     = useState(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [same, setSame]     = useState(null);        // строка, которой ищут карточку

  const load = useCallback(async () => {
    const [r, d] = await Promise.all([adminStockReview(), adminDrafts()]);
    setReview(r.data); setDrafts(d.data);
    onCount(d.data.length + r.data.reduce((n, x) => n + x.newItems.filter(i => !i.isGroup).length, 0));
    return d.data;
  }, [onCount]);
  useEffect(() => { load().catch(e => { setReview([]); setNote({ ok: false, text: errorText(e, 'Не загрузилось') }); }); }, [load]);

  const act = async fn => {
    setBusy(true); setNote(null);
    try { const text = await fn(); await load(); if (text) setNote({ ok: true, text }); }
    catch (e) { setNote({ ok: false, text: errorText(e, 'Не получилось. Обновите страницу.') }); }
    finally { setBusy(false); }
  };

  if (!review) return <div className="feed-note">Загружаю…</div>;
  const rows   = review.flatMap(r => r.newItems.map(i => ({ ...i, base: r.base, baseLabel: r.baseLabel, unit: r.unit, backupId: r.backupId, key: `${r.base}|${rowKey(i)}` })));
  const hidden = review.flatMap(r => r.hidden.map(i => ({ ...i, base: r.base })));
  const chosen = rows.filter(r => picked.has(r.key));
  const toggle = key => setPicked(old => { const n = new Set(old); n.has(key) ? n.delete(key) : n.add(key); return n; });

  const make = list => act(async () => {
    const made = [], skipped = [];
    for (const base of [...new Set(list.map(r => r.base))]) {
      const part = list.filter(r => r.base === base);
      const { data } = await adminDraftCreate(base, part, {}, part[0].backupId);
      made.push(...data.created); skipped.push(...data.skippedNames);
    }
    setPicked(new Set());
    if (made.length === 1) { await load(); setEdit(made[0].id); }
    return skipped.length ? `Такие карточки уже есть: ${skipped.slice(0, 5).join('; ')}` : '';
  });
  const link = (r, card) => window.confirm(`Это «${card.name}»?`) && act(async () => {
    // Связь через «Связи с 1С»: там её видно в истории и можно отменить. Трубы тот раздел не ведёт
    if (r.base === 'tubes') await adminLinkStockItem({ base: r.base, productId: card.id, name: r.name, stock: r.stock, buffer: r.buffer, code: r.code });
    else await adminLinkCard({ base: r.base, card: card.id, code: r.code, name: r.name });
    return `Связано: ${card.name}`;
  });
  const publish = d => act(async () => { await adminDraftPublish(d.id); onPublished(); return `На сайте: ${d.fullName}`; });

  const open = drafts.find(d => d.id === edit);
  return (
    <div>
      {note && <div className={`feed-result ${note.ok ? '' : 'feed-result--bad'}`}><div className="feed-grow">{note.ok ? '✅' : '❌'} {note.text}</div><button type="button" className="feed-x" aria-label="Закрыть" onClick={() => setNote(null)}>×</button></div>}
      {!drafts.length && !rows.length && <div className="feed-card">✅ Новых товаров нет</div>}

      {drafts.length > 0 && <h2 className="feed-h">Заполнить · {drafts.length}</h2>}
      {drafts.map(d => (
        <div key={d.id} className="sort-item">
          <button type="button" className="sort-open" onClick={() => setEdit(d.id)}>
            {d.images?.[0] ? <img src={cloudinaryOpt(d.images[0], 160)} alt="" /> : <span className="sort-nophoto">📷</span>}
            <span className="sort-text">
              <span className="sort-name">{d.fullName}</span>
              {d.lacks.length ? <span className="sort-lack">нет: {d.lacks.map(k => LACK[k]).join(', ')}</span> : <span className="sort-ok">готово</span>}
            </span>
          </button>
          {d.lacks.length
            ? <button type="button" className="feed-btn" onClick={() => setEdit(d.id)}>Заполнить</button>
            : <button type="button" className="feed-btn feed-btn--on" disabled={busy} onClick={() => publish(d)}>На сайт</button>}
        </div>
      ))}

      {rows.length > 0 && <h2 className="feed-h" style={{ marginTop: drafts.length ? 24 : 0 }}>Есть в 1С, нет на сайте · {rows.filter(r => !r.isGroup).length}</h2>}
      {rows.map(r => (
        <div key={r.key} className={`sort-item sort-item--new ${picked.has(r.key) ? 'is-on' : ''}`}>
          <label>
            <input type="checkbox" checked={picked.has(r.key)} disabled={busy} onChange={() => toggle(r.key)} />
            <span className="sort-text">
              <span className="sort-name">{r.name}</span>
              <span className="sort-where">{r.stock} {r.unit} · {r.baseLabel}{r.isGroup && <em> · похоже на группу</em>}</span>
            </span>
          </label>
          <div className="sort-actions">
            {(r.similar || []).filter(c => !c.takenInFile).slice(0, 1).map(c => (
              <button key={c.id} type="button" className="feed-btn sort-same" disabled={busy} onClick={() => link(r, c)}>Это «{c.name}»?</button>
            ))}
            <button type="button" className={`feed-btn ${r.isGroup ? '' : 'feed-btn--on'}`} disabled={busy} onClick={() => make([r])}>Завести</button>
            {r.base !== 'tubes' && <button type="button" className="feed-btn" disabled={busy} onClick={() => setSame(r)}>Уже есть</button>}
            <button type="button" className="feed-btn" disabled={busy} onClick={() => act(async () => { await adminStockReviewHide(r.base, r); })}>Не товар</button>
          </div>
        </div>
      ))}

      {hidden.length > 0 && <button type="button" className="feed-link" onClick={() => setHiddenOpen(v => !v)}>Не товар · {hidden.length}</button>}
      {hiddenOpen && hidden.map(i => (
        <div key={`${i.base}|${rowKey(i)}`} className="feed-change"><span>{i.name}</span><button type="button" className="feed-link" onClick={() => act(async () => { await adminStockReviewUnhide(i.base, i); })}>Вернуть</button></div>
      ))}

      {chosen.length > 1 && (
        <div className="sort-dock">
          <b className="sort-dock-title">Выбрано: {chosen.length}</b>
          <button type="button" className="feed-btn feed-btn--on" disabled={busy} onClick={() => make(chosen)}>{busy ? 'Завожу…' : 'Завести все'}</button>
        </div>
      )}
      {same && <LinkPicker title="Какая это карточка?" about={same.name} find={q => adminLinkCards(q, same.base)} onClose={() => setSame(null)}
        pick={c => (c.taken ? { note: 'уже связана' } : { button: 'Это она', go: () => { const r = same; setSame(null); link(r, c); } })} />}
      {open && <DraftEditor key={open.id} draft={open} sets={sets} cats={cats}
        onClose={() => { setEdit(null); load(); }}
        onDone={text => { setEdit(null); setNote({ ok: true, text }); load(); onPublished(); }} />}
    </div>
  );
}

// ── Карточка черновика: на телефоне во весь экран ───────────────────────────
function DraftEditor({ draft, sets, cats, onClose, onDone }) {
  const [d, setD]         = useState(draft);
  // Обычные для категории характеристики — готовыми строками, остаётся вписать значение
  const withKeys = (specs, keys) => [...specs, ...keys.filter(k => !specs.some(s => s.key === k)).map(key => ({ key, value: '' }))];
  const [specs, setSpecs] = useState(() => { const l = withKeys(draft.specs || [], draft.keys); return l.length ? l : [{ key: '', value: '' }]; });
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy]   = useState('');
  const [error, setError] = useState('');
  const [ownCat, setOwnCat] = useState(false);

  const edits = useRef(0);        // правки, сделанные, пока идёт сохранение, ответ сервера не затирает
  const change = patch => { edits.current++; setD(o => ({ ...o, ...patch })); setDirty(true); };
  const row = (i, patch) => { edits.current++; setSpecs(l => l.map((s, n) => (n === i ? { ...s, ...patch } : s))); setDirty(true); };
  const written = specs.filter(s => s.key.trim() && s.value.trim());
  const misc = !d.category || ['other', 'Прочее', 'Другое'].includes(d.category);

  // Фото грузится долго, за это время успевают дописать остальное: берём то, что в полях сейчас
  const now = useRef(); now.current = { d, written };
  const save = async (patch = {}) => {
    const { d, written } = now.current, next = { ...d, ...patch }, at = edits.current;
    const { data } = await adminDraftSave(d.id, {
      fullName: next.fullName, images: next.images || [], specs: written,
      category: next.category, ...(next.set ? { brand: next.brand, set: next.set } : {}),
    });
    if (at === edits.current) { setD(data); setDirty(false); }
    else setD(o => ({ ...o, need: data.need, keys: data.keys, lacks: data.lacks }));
    return data;
  };
  const run = async (name, fn) => {
    setBusy(name); setError('');
    try { await fn(); } catch (e) { setError(errorText(e, 'Не сохранилось. Проверьте связь и нажмите ещё раз.')); } finally { setBusy(''); }
  };
  // Закрыли — сохраняем сами: на телефоне легко уйти, не нажав «Сохранить»
  const close = () => run('save', async () => { if (dirty) await save(); onClose(); });
  const publish = () => run('publish', async () => {
    const saved = await save();
    if (saved.lacks.length) return;
    await adminDraftPublish(d.id);
    onDone(`На сайте: ${saved.fullName}`);
  });
  const remove = () => window.confirm('Удалить черновик? Товар снова появится в новых после следующей записи остатков.')
    && run('remove', async () => { await adminDraftRemove(d.id); onClose(); });
  // Категорию сменили — подсказываем её характеристики, сколько нужно, говорит сервер
  const pickCat = category => run('save', async () => { const s = await save({ category: category || 'other' }); setSpecs(l => withKeys(l.filter(x => x.value.trim()), s.keys)); });

  const left = useMemo(() => [
    !(d.images || []).length && 'фото',
    !d.set && 'сет', misc && 'категория',
    written.length < d.need && `характеристики ${written.length} из ${d.need}`,
  ].filter(Boolean), [d, misc, written.length]);

  return (
    <div className="draft" role="dialog" aria-label="Новый товар">
      <div className="draft-head">
        <button type="button" className="feed-btn" disabled={!!busy} onClick={close}>{busy === 'save' ? 'Сохраняю…' : dirty ? 'Сохранить' : '‹ Назад'}</button>
        <span className="feed-note">{d.stock > 0 ? `${d.stock} ${d.unit || 'шт'}` : 'нет остатка'}</span>
        <button type="button" className="feed-link draft-del" disabled={!!busy} onClick={remove}>Удалить</button>
      </div>
      <div className="draft-body">
        {/* Фото сохраняем сразу: с телефона его второй раз не загружают */}
        <ImageUploader images={d.images || []} onChange={images => { change({ images }); run('save', () => save({ images })); }} />

        <label className="draft-field">Название
          <textarea rows={2} value={d.fullName} onChange={e => change({ fullName: e.target.value })} />
        </label>
        <div className="draft-field">Сет
          <SearchSelect options={sets} value={place(d.brand, d.set)} placeholder="Выберите" onChange={v => { const [brand, set] = v.split('::'); change({ brand, set }); }} />
        </div>
        <div className="draft-field">Категория
          {ownCat
            ? <input autoFocus defaultValue={misc ? '' : d.category} placeholder="Новая категория" onBlur={e => { setOwnCat(false); if (e.target.value.trim()) pickCat(e.target.value.trim()); }} />
            : <SearchSelect options={cats(place(d.brand, d.set), d.category)} value={misc ? '' : d.category} placeholder="Выберите" onChange={pickCat} action={{ label: '➕ новая', onClick: () => setOwnCat(true) }} />}
        </div>

        <div className="draft-field">Характеристики
          {specs.map((s, i) => (
            <div key={i} className="draft-spec">
              <input value={s.key} placeholder="Что" aria-label="Характеристика" onChange={e => row(i, { key: e.target.value })} />
              <input value={s.value} placeholder="Значение" aria-label={`Значение ${s.key}`} onChange={e => row(i, { value: e.target.value })} />
              <button type="button" className="feed-x" aria-label="Убрать" onClick={() => { edits.current++; setSpecs(l => l.filter((_, n) => n !== i)); setDirty(true); }}>×</button>
            </div>
          ))}
          <button type="button" className="feed-link" onClick={() => setSpecs(l => [...l, { key: '', value: '' }])}>+ ещё</button>
        </div>
      </div>
      <div className="draft-foot">
        {error ? <span className="feed-error">{error}</span> : left.length > 0 && <span className="sort-lack">нет: {left.join(', ')}</span>}
        <button type="button" className="feed-btn feed-btn--on" disabled={!!busy || left.length > 0} onClick={publish}>{busy === 'publish' ? 'Публикую…' : 'На сайт'}</button>
      </div>
    </div>
  );
}
