import { useState, useEffect, useCallback } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { canExportLalafo } from '../../constants/roles';
import {
  lalafoQueue, lalafoQueueProducts, lalafoQueueRecommend, lalafoQueueBrands, lalafoQueueAdd, lalafoQueueEdit, lalafoQueueRemove,
  lalafoQueueReorder, lalafoQueueSettings, lalafoQueueToken,
} from '../../api';
import './Lalafo.css';

// «Лалафо»: очередь объявлений, окно и интервал публикаций, лимиты lalafoClub.
// Публикует расширение Chrome (папка lalafo-extension/ в репозитории): раз в минуту
// спрашивает сайт, не пора ли, и заполняет обычную форму lalafo.kg/ad/post.
// Сервер: server/routes/lalafoQueue.js, расписание — server/lib/lalafoSchedule.js.

// Лимиты аккаунта на 29.12.2026 (кабинет lalafoClub). Сколько уже активных — вписывает владелец.
const CLUB_LIMITS = [
  ['Дом и сад', 400], ['Мебель', 200], ['Электротовары', 100], ['Хозтовары', 5], ['Освещение', 2],
  ['Оборудование для бизнеса', 1], ['Сантехнические работы', 1], ['Двери и комплектующие', 1], ['Фасадные материалы', 1],
];

const STATUS = {
  queued:    ['В очереди', ''],
  sending:   ['Публикуется', 'is-busy'],
  published: ['Размещено', 'is-ok'],
  failed:    ['Ошибка', 'is-bad'],
};

const time = d => (d ? new Date(d).toLocaleString('ru', { timeZone: 'Asia/Bishkek', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
const errText = e => e?.response?.data?.message || e.message;

export default function AdminLalafo() {
  const { user } = useAuth();
  if (!canExportLalafo(user)) return <Navigate to="/admin" replace />;
  return <Page />;
}

function Page() {
  const [data, setData]   = useState(null);
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState(null);   // { brand, set } — чьи товары предлагать

  const load = useCallback(() => lalafoQueue()
    .then(r => { setData(r.data); setError(''); })
    .catch(e => setError('Не удалось загрузить очередь: ' + errText(e))), []);
  useEffect(() => { load(); const t = setInterval(load, 30e3); return () => clearInterval(t); }, [load]);

  if (!data) return <div className="llf-page"><h1 className="admin-page-title">Лалафо</h1>{error ? <div className="llf-error">{error}</div> : <p className="llf-muted">Загружаю…</p>}</div>;
  const { settings, items, stats, gate } = data;
  const dir = chosen || { brand: settings.brand ?? 'matkasym-shaar', set: '' };

  return (
    <div className="llf-page">
      <h1 className="admin-page-title">Лалафо</h1>
      {error && <div className="llf-error">{error}</div>}
      <Status settings={settings} stats={stats} gate={gate} items={items} onChange={load} />
      <Direction settings={settings} pick={dir} setPick={setChosen} onSaved={load} />
      <Recommend items={items} pick={dir} onDone={load} />
      <Add pick={dir} onDone={load} />
      <QueueList items={items} limits={settings.limits} onChange={load} />
      <Schedule settings={settings} onSaved={load} />
      <Limits settings={settings} onSaved={load} />
      <Key settings={settings} onDone={load} />
    </div>
  );
}

/** Включено ли, сколько ушло сегодня, когда следующее */
function Status({ settings, stats, gate, items, onChange }) {
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setBusy(true);
    try { await lalafoQueueSettings({ enabled: !settings.enabled }); await onChange(); }
    catch (e) { alert(errText(e)); } finally { setBusy(false); }
  };
  const queued = items.filter(i => i.status === 'queued').length;
  const noCat  = items.filter(i => i.status === 'queued' && !i.category).length;
  const seen   = settings.lastSeenAt && Date.now() - new Date(settings.lastSeenAt) < 5 * 60e3;
  return (
    <div className="llf-card llf-status">
      <div className="llf-row llf-between">
        <div>
          <b className={settings.enabled ? 'llf-on' : 'llf-off'}>{settings.enabled ? '● Публикация включена' : '● На паузе'}</b>
          <div className="llf-muted">
            Сегодня {stats.sentToday} из {settings.perDay} · в очереди {queued}
            {gate && !gate.ok && settings.enabled && <> · {gate.reason}{gate.nextAt && `, следующее ${time(gate.nextAt)}`}</>}
          </div>
          <div className="llf-muted">
            Расширение: {settings.lastSeenAt ? (seen ? 'на связи' : `последний раз ${time(settings.lastSeenAt)}`) : 'ещё не подключали'}
            {' · '}{settings.mode === 'auto' ? 'нажимает «Разместить» само' : 'заполняет форму, «Разместить» нажимаете вы'}
          </div>
        </div>
        <button className={`llf-btn ${settings.enabled ? '' : 'llf-btn--main'}`} disabled={busy} onClick={toggle}>
          {settings.enabled ? 'Пауза' : 'Включить'}
        </button>
      </div>
      {noCat > 0 && <p className="llf-warn">У {noCat} объявл. не указана категория Лалафо — расширение их пропускает.</p>}
    </div>
  );
}

/** Поиск товаров и постановка в очередь */
/** Направление и сет: чьи товары предлагать и искать */
function Direction({ settings, pick, setPick, onSaved }) {
  const [brands, setBrands] = useState([]);
  useEffect(() => { lalafoQueueBrands().then(r => setBrands(r.data)).catch(() => {}); }, []);
  const sets = (brands.find(b => b.key === pick.brand) || {}).sets || [];
  const saveBrand = async brand => {
    setPick({ brand, set: '' });
    try { await lalafoQueueSettings({ brand }); onSaved(); } catch (e) { alert(errText(e)); }
  };
  return (
    <div className="llf-card">
      <h2>Чьи товары выкладываем</h2>
      <div className="llf-grid">
        <label>Направление (запоминается для этого аккаунта)
          <select className="llf-input" value={pick.brand} onChange={e => saveBrand(e.target.value)}>
            {!brands.some(b => b.key === pick.brand) && <option value={pick.brand}>{pick.brand || 'Все'}</option>}
            {brands.map(b => <option key={b.key} value={b.key}>{b.label}</option>)}
          </select>
        </label>
        <label>Сет
          <select className="llf-input" value={pick.set} onChange={e => setPick({ ...pick, set: e.target.value })}>
            <option value="">Все сеты направления</option>
            {sets.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}

/** Рекомендуем выложить: по остатку на складе */
function Recommend({ items, pick, onDone }) {
  const [list, setList] = useState(null);
  const [full, setFull] = useState(0);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const load = useCallback(() => {
    setList(null);
    lalafoQueueRecommend(pick.brand, pick.set).then(r => { setList(r.data.items); setFull(r.data.skippedFull); }).catch(e => setNote('Ошибка: ' + errText(e)));
  }, [pick.brand, pick.set]);
  useEffect(() => { load(); }, [load, items.length]);
  const add = async p => {
    setBusy(p._id); setNote('');
    try {
      const { data } = await lalafoQueueAdd([p._id], p.category);
      if (data.skipped.length) setNote(data.skipped.join('\n'));
      onDone(); load();
    } catch (e) { setNote('Ошибка: ' + errText(e)); } finally { setBusy(''); }
  };
  return (
    <div className="llf-card">
      <h2>Рекомендуем выложить</h2>
      <p className="llf-muted">Товары выбранного направления и сета с фото, у которых больше всего остаток. Не показываем: нулевой остаток, сырьё и заготовки, уже в очереди, размещённые за 30 дней и те, где категория Лалафо заполнена{full ? ` (скрыто ${full})` : ''}.</p>
      {list == null ? <p className="llf-muted">Загружаю…</p> : !list.length ? <p className="llf-muted">Сейчас рекомендовать нечего.</p> : (
        <div className="llf-found">
          {list.map(p => (
            <div key={p._id} className="llf-found-row">
              {p.image ? <img src={p.image} alt="" /> : <span className="llf-noimg" />}
              <span className="llf-grow"><b>{p.title}</b><small>{p.sku} · остаток {p.stock} · {p.photos} фото{p.category ? ` · ${p.category.split('›').pop().trim()}` : ' · категорию Лалафо выберете в очереди'}{p.free != null ? ` · свободно мест ${p.free}` : ''}</small></span>
              <button className="llf-btn" disabled={busy === p._id} onClick={() => add(p)}>В очередь</button>
            </div>
          ))}
        </div>
      )}
      {note && <p className="llf-note">{note}</p>}
    </div>
  );
}

function Add({ pick, onDone }) {
  const [q, setQ]           = useState('');
  const [found, setFound]   = useState([]);
  const [picked, setPicked] = useState({});
  const [category, setCategory] = useState('');
  const [busy, setBusy]     = useState(false);
  const [note, setNote]     = useState('');

  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => lalafoQueueProducts(q, pick.brand, pick.set).then(r => setFound(r.data)).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [q, pick.brand, pick.set]);

  const ids = Object.keys(picked).filter(k => picked[k]);
  const add = async () => {
    setBusy(true); setNote('');
    try {
      const { data } = await lalafoQueueAdd(ids, category);
      setNote(`Добавлено: ${data.added}.` + (data.skipped.length ? ` Не добавлены:\n• ${data.skipped.join('\n• ')}` : ''));
      setPicked({}); onDone();
    } catch (e) { setNote('Ошибка: ' + errText(e)); } finally { setBusy(false); }
  };

  return (
    <div className="llf-card">
      <h2>Добавить в очередь</h2>
      <input className="llf-input" placeholder="Артикул или название" value={q} onChange={e => setQ(e.target.value)} />
      {found.length > 0 && (
        <div className="llf-found">
          {found.map(p => (
            <label key={p._id} className={`llf-found-row ${!p.photos ? 'is-dim' : ''}`}>
              <input type="checkbox" disabled={!p.photos} checked={!!picked[p._id]} onChange={e => setPicked(s => ({ ...s, [p._id]: e.target.checked }))} />
              {p.image ? <img src={p.image} alt="" /> : <span className="llf-noimg" />}
              <span><b>{p.title}</b><small>{p.sku} · {p.photos ? `${p.photos} фото` : 'нет фото'}{!p.available && ' · нет в наличии'}</small></span>
            </label>
          ))}
        </div>
      )}
      {ids.length > 0 && (
        <div className="llf-row llf-wrap">
          <input className="llf-input llf-grow" value={category} onChange={e => setCategory(e.target.value)}
            placeholder="Категория Лалафо (можно позже): Дом и сад › Хозтовары › Мусорные баки" />
          <button className="llf-btn llf-btn--main" disabled={busy} onClick={add}>Добавить {ids.length}</button>
        </div>
      )}
      {note && <p className="llf-note">{note}</p>}
      <p className="llf-muted">Один и тот же товар второй раз за 30 дней не ставится: Лалафо отключает повторные объявления без восстановления.</p>
    </div>
  );
}

/** Сама очередь */
function QueueList({ items, limits, onChange }) {
  const waiting = items.filter(i => i.status !== 'published');
  const done    = items.filter(i => i.status === 'published');
  const move = async (idx, dir) => {
    const list = items.filter(i => i.status === 'queued');
    const j = idx + dir;
    if (j < 0 || j >= list.length) return;
    [list[idx], list[j]] = [list[j], list[idx]];
    await lalafoQueueReorder(list.map(i => i._id)).catch(e => alert(errText(e)));
    onChange();
  };
  let qi = -1;
  return (
    <div className="llf-card">
      <h2>Очередь</h2>
      {!waiting.length && <p className="llf-muted">Пусто. Добавьте товары выше.</p>}
      {waiting.map(i => {
        if (i.status === 'queued') qi++;
        const idx = qi;
        return <Item key={i._id} item={i} limits={limits} onChange={onChange}
          onUp={i.status === 'queued' ? () => move(idx, -1) : null}
          onDown={i.status === 'queued' ? () => move(idx, 1) : null} />;
      })}
      {done.length > 0 && <>
        <h3 className="llf-sub">Размещено за 2 недели</h3>
        {done.map(i => <Item key={i._id} item={i} limits={limits} onChange={onChange} />)}
      </>}
    </div>
  );
}

function Item({ item, limits, onChange, onUp, onDown }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ category: item.category || '', price: item.price ?? '', city: item.city || '', description: item.description || '' });
  const [busy, setBusy] = useState(false);
  const [label, cls] = STATUS[item.status] || [item.status, ''];
  const editable = item.status === 'queued' || item.status === 'failed';

  const save = async (extra = {}) => {
    setBusy(true);
    try { await lalafoQueueEdit(item._id, { ...f, ...extra }); setOpen(false); onChange(); }
    catch (e) { alert(errText(e)); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm(`Убрать из очереди «${item.title}»? На самом Лалафо ничего не изменится.`)) return;
    await lalafoQueueRemove(item._id).catch(e => alert(errText(e)));
    onChange();
  };

  return (
    <div className="llf-item">
      <div className="llf-row">
        {item.photos?.[0] ? <img className="llf-thumb" src={item.photos[0]} alt="" /> : <span className="llf-noimg" />}
        <div className="llf-grow">
          <div><b>{item.title}</b> <span className={`llf-badge ${cls}`}>{label}</span></div>
          <small className="llf-muted">
            {item.sku} · {item.photos?.length || 0} фото · {item.price ? `${item.price} сом` : 'договорная'}
            {' · '}{item.category || <span className="llf-red">нет категории</span>}
            {item.limitGroup && ` · лимит «${item.limitGroup}»`}
            {item.publishedAt && ` · ${time(item.publishedAt)}`}
          </small>
          {item.error && <div className="llf-red">{item.error}</div>}
          {item.lalafoUrl && <a href={item.lalafoUrl} target="_blank" rel="noreferrer">Открыть на Лалафо</a>}
        </div>
        <div className="llf-actions">
          {onUp && <button className="llf-icon" onClick={onUp} title="Выше">↑</button>}
          {onDown && <button className="llf-icon" onClick={onDown} title="Ниже">↓</button>}
          {editable && <button className="llf-icon" onClick={() => setOpen(o => !o)} title="Изменить">✎</button>}
          {item.status === 'failed' && <button className="llf-icon" disabled={busy} onClick={() => save({ retry: true })} title="Поставить заново">↻</button>}
          {item.status !== 'sending' && <button className="llf-icon" onClick={remove} title="Убрать">✕</button>}
        </div>
      </div>
      {open && (
        <div className="llf-edit">
          <label>Категория Лалафо — как в окне «Выбрать категорию», через ›
            <input className="llf-input" list="llf-groups" value={f.category} onChange={e => setF({ ...f, category: e.target.value })} placeholder="Дом и сад › Хозтовары › Мусорные баки" />
          </label>
          <datalist id="llf-groups">{(limits || []).map(l => <option key={l.group} value={l.group} />)}</datalist>
          <div className="llf-row llf-wrap">
            <label>Цена, сом (пусто — договорная)<input className="llf-input" type="number" value={f.price} onChange={e => setF({ ...f, price: e.target.value })} /></label>
            <label>Город (пусто — из настроек)<input className="llf-input" value={f.city} onChange={e => setF({ ...f, city: e.target.value })} /></label>
          </div>
          <label>Текст объявления ({f.description.length}/6000) — без телефонов и ссылок, Лалафо их запрещает
            <textarea className="llf-input" rows={7} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} />
          </label>
          <div className="llf-row">
            <button className="llf-btn llf-btn--main" disabled={busy} onClick={() => save()}>Сохранить</button>
            <button className="llf-btn" onClick={() => setOpen(false)}>Отмена</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Окно, сколько в день, интервал */
function Schedule({ settings, onSaved }) {
  const [f, setF] = useState(() => pick(settings));
  const [busy, setBusy] = useState(false);
  useEffect(() => setF(pick(settings)), [settings]);

  // Считаем тут же, без сервера: человек меняет цифры и сразу видит рекомендацию
  const toMin = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
  const len = Math.max(0, (toMin(f.windowEnd) ?? 0) - (toMin(f.windowStart) ?? 0));
  const perDay = Math.max(1, +f.perDay || 1);
  const rec = len ? (perDay > 1 ? Math.floor(len / (perDay - 1)) : len) : 0;
  const interval = +f.intervalMin > 0 ? +f.intervalMin : rec;
  const fits = len && interval ? Math.floor(len / interval) + 1 : 0;

  const save = async () => {
    setBusy(true);
    try { await lalafoQueueSettings({ ...f, intervalMin: f.manual ? f.intervalMin : null }); onSaved(); }
    catch (e) { alert(errText(e)); } finally { setBusy(false); }
  };

  return (
    <div className="llf-card">
      <h2>Расписание</h2>
      <div className="llf-grid">
        <label>Объявлений в день<input className="llf-input" type="number" min="1" max="100" value={f.perDay} onChange={e => setF({ ...f, perDay: e.target.value })} /></label>
        <label>С (Бишкек)<input className="llf-input" type="time" value={f.windowStart} onChange={e => setF({ ...f, windowStart: e.target.value })} /></label>
        <label>До<input className="llf-input" type="time" value={f.windowEnd} onChange={e => setF({ ...f, windowEnd: e.target.value })} /></label>
      </div>
      <p className="llf-rec">
        Рекомендуемый интервал: <b>{rec ? `${rec} мин` : '—'}</b>
        {rec > 0 && ` (${Math.floor(rec / 60) ? `${Math.floor(rec / 60)} ч ` : ''}${rec % 60} мин) — тогда все ${perDay} уйдут с ${f.windowStart} до ${f.windowEnd}.`}
      </p>
      <label className="llf-check">
        <input type="checkbox" checked={f.manual} onChange={e => setF({ ...f, manual: e.target.checked, intervalMin: e.target.checked ? (f.intervalMin || rec) : '' })} />
        Свой интервал
      </label>
      {f.manual && (
        <label>Интервал, минут<input className="llf-input" type="number" min="1" value={f.intervalMin} onChange={e => setF({ ...f, intervalMin: e.target.value })} /></label>
      )}
      {f.manual && fits < perDay && <p className="llf-warn">С интервалом {interval} мин за окно успеет только {fits} из {perDay}. Уменьшите интервал до {rec} мин или расширьте окно.</p>}
      <div className="llf-grid">
        <label>Кто нажимает «Разместить»
          <select className="llf-input" value={f.mode} onChange={e => setF({ ...f, mode: e.target.value })}>
            <option value="confirm">Я сам — расширение только заполняет</option>
            <option value="auto">Расширение само</option>
          </select>
        </label>
        <label>Город по умолчанию<input className="llf-input" value={f.city} onChange={e => setF({ ...f, city: e.target.value })} /></label>
      </div>
      <label className="llf-check"><input type="checkbox" checked={f.showPrice} onChange={e => setF({ ...f, showPrice: e.target.checked })} /> Ставить цену из карточки (выключено — «Договорная»)</label>
      <label>Последний абзац каждого объявления (о компании, без телефонов и ссылок)
        <textarea className="llf-input" rows={2} value={f.adFooter} onChange={e => setF({ ...f, adFooter: e.target.value })} />
      </label>
      <p className="llf-muted">Текст объявления собирается сам: название с ключевыми словами, «Характеристики», «Размеры», описание, «Где подойдёт» и этот абзац. Первую строку Лалафо берёт в заголовок, поэтому она до 70 знаков.</p>
      <button className="llf-btn llf-btn--main" disabled={busy} onClick={save}>Сохранить расписание</button>
    </div>
  );
}

const pick = s => ({
  perDay: s.perDay, windowStart: s.windowStart, windowEnd: s.windowEnd,
  manual: !!s.intervalMin, intervalMin: s.intervalMin || '', mode: s.mode, city: s.city, adFooter: s.adFooter || '', showPrice: !!s.showPrice,
});

/** Лимиты lalafoClub по категориям */
function Limits({ settings, onSaved }) {
  const [rows, setRows] = useState(() => settings.limits || []);
  const [busy, setBusy] = useState(false);
  useEffect(() => setRows(settings.limits || []), [settings]);
  const set = (i, k, v) => setRows(r => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => {
    setBusy(true);
    try { await lalafoQueueSettings({ limits: rows }); onSaved(); }
    catch (e) { alert(errText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="llf-card">
      <h2>Лимиты категорий</h2>
      <p className="llf-muted">Сколько активных объявлений можно держать в категории. Сверх лимита Лалафо отправляет объявление в «Ожидают оплату», поэтому полную категорию расширение пропускает. «Активных сейчас» сверьте с кабинетом Лалафо: сайт прибавляет по одному за каждое размещённое, но не знает о снятых.</p>
      <table className="llf-table">
        <thead><tr><th>Категория</th><th>Лимит</th><th>Активных сейчас</th><th>Свободно</th><th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td><input className="llf-input" value={r.group} onChange={e => set(i, 'group', e.target.value)} /></td>
              <td><input className="llf-input llf-num" type="number" value={r.limit} onChange={e => set(i, 'limit', e.target.value)} /></td>
              <td><input className="llf-input llf-num" type="number" value={r.active} onChange={e => set(i, 'active', e.target.value)} /></td>
              <td className={(+r.limit - +r.active) <= 0 ? 'llf-red' : ''}>{Math.max(0, (+r.limit || 0) - (+r.active || 0))}</td>
              <td><button className="llf-icon" onClick={() => setRows(x => x.filter((_, j) => j !== i))}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="llf-row llf-wrap">
        <button className="llf-btn" onClick={() => setRows(r => [...r, { group: '', limit: 0, active: 0 }])}>+ Категория</button>
        {!rows.length && <button className="llf-btn" onClick={() => setRows(CLUB_LIMITS.map(([group, limit]) => ({ group, limit, active: 0 })))}>Подставить лимиты lalafoClub</button>}
        <button className="llf-btn llf-btn--main" disabled={busy} onClick={save}>Сохранить лимиты</button>
      </div>
    </div>
  );
}

/** Ключ для расширения */
function Key({ settings, onDone }) {
  const [token, setToken] = useState('');
  const make = async () => {
    if (settings.hasToken && !window.confirm('Старый ключ перестанет работать, расширение придётся настроить заново. Продолжить?')) return;
    try { const { data } = await lalafoQueueToken(); setToken(data.token); onDone(); }
    catch (e) { alert(errText(e)); }
  };
  return (
    <div className="llf-card">
      <h2>Ключ расширения</h2>
      <p className="llf-muted">В настройках расширения впишите адрес сайта <b>{window.location.origin}</b> и этот ключ.{settings.tokenAt && ` Текущий ключ выдан ${time(settings.tokenAt)}.`}</p>
      {token
        ? <div className="llf-token"><code>{token}</code><button className="llf-btn" onClick={() => navigator.clipboard?.writeText(token)}>Скопировать</button><small>Ключ показывается один раз.</small></div>
        : <button className="llf-btn" onClick={make}>{settings.hasToken ? 'Выдать новый ключ' : 'Получить ключ'}</button>}
    </div>
  );
}
