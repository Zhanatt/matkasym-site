import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { canOpenStockFeed } from '../../constants/roles';
import { cloudinaryOpt, driveThumb } from '../../utils/drive';
import { errorText, when } from './stockUpload';
import LinkPicker from './LinkPicker';
import {
  adminLinks, adminLinksHistory, adminLinkRows, adminLinkCard, adminLinkAll, adminLinkPlan, adminLinkMerge, adminLinkNo, adminLinkApart, adminLinkAck, adminLinkHide, adminLinkTodo, adminLinkUndo, adminStockReview,
} from '../../api';
import './StockFeed.css';
import './SortPage.css';
import './StockLinks.css';

// «Связи с 1С»: наш товар и он же в 1С. Список строит сервер (lib/stockLinks.js), здесь только кнопки.
// Раздел открывают люди, которые 1С не видели: слов «код», «посылка», «номенклатура» на экране нет.
// Видят владелец и дизайнер, это проверяет и сервер.

const BRAND = { 'matkasym-shaar': 'SHAAR', 'matkasym-home': 'HOME' };
const TABS = [
  ['pairs', 'Совпали',  'Слева товар на сайте, справа он же в 1С. Одно и то же? Нажмите «Связать», и остаток на сайте станет верным.'],
  ['dups',  'Дубли',    'Один товар заведён два раза. Выберите, какую карточку оставить. Вторая скроется, её остаток и данные перейдут к первой.'],
  ['asks',  'Вопросы',  'Похоже, но сайт не уверен. Решите вы.'],
  ['none',  'Нет в 1С', 'На сайте эти товары есть, а в 1С их нет. По каждому решите: найти, внести в 1С или скрыть с сайта. Скрытое не удаляется, вернуть можно здесь же.'],
];

const EMPTY = { pairs: [], dups: [], asks: [], none: [], one: [], todo: [], off: [], aside: [], left: 0, partial: [] };

export default function AdminStockLinks() {
  const { user } = useAuth();
  if (!canOpenStockFeed(user?.role)) return <Navigate to="/admin" replace />;
  return <Page />;
}

function Page() {
  const [raw, setRaw]     = useState(null);       // список, как его прислал сервер
  const [fresh, setFresh] = useState(0);          // товары 1С без карточки: их заводят в «Сортировке»
  const [gone, setGone]   = useState(() => new Map()); // метка → когда сервер записал решение (Infinity — ещё пишет)
  const [doing, setDoing] = useState(() => new Set()); // id решений, которые сейчас отменяются
  const [note, setNote]   = useState(null);       // { ok, text, id } — id решения, его можно отменить
  const [all, setAll]     = useState(false);      // окно «Связать все»
  const [find, setFind]   = useState(null);       // { card, base, not? } — ищем товар в 1С руками
  const [params, setParams] = useSearchParams();
  const marksOf = useRef(new Map());              // id решения → метки, которые оно спрятало
  const loading = useRef(false);
  const again   = useRef(false);
  const known = TABS.map(t => t[0]);
  const tab = [...known, 'history'].includes(params.get('tab')) ? params.get('tab') : null;

  // Список сервер считает долго, поэтому кнопки его не ждут: карточка прячется сразу, список обновляется в фоне.
  // Пока идёт один пересчёт, второй не начинаем, а повторяем один раз после. Решение, записанное уже после
  // начала пересчёта, в его ответе может не учитываться: такая карточка остаётся спрятанной до следующего.
  const load = useCallback(async () => {
    if (loading.current) { again.current = true; return; }
    loading.current = true;
    try {
      do {
        again.current = false;
        const started = performance.now();
        try {
          const r = await adminLinks();
          setRaw(r.data);
          setGone(old => { const n = new Map([...old].filter(([, at]) => at >= started)); return n.size === old.size ? old : n; });
        } catch (e) {
          setRaw(old => old || EMPTY);
          setNote({ ok: false, text: errorText(e, 'Не загрузилось. Обновите страницу.') });
        }
      } while (again.current);
    } finally { loading.current = false; }
  }, []);
  useEffect(() => {
    load();
    adminStockReview().then(r => setFresh(r.data.reduce((n, x) => n + x.newItems.filter(i => !i.isGroup).length, 0))).catch(() => {});
  }, [load]);

  const mark   = list => setGone(old => { const n = new Map(old); list.forEach(t => n.set(t, Infinity)); return n; });
  const saved  = list => { const at = performance.now(); setGone(old => { const n = new Map(old); list.forEach(t => { if (n.get(t) === Infinity) n.set(t, at); }); return n; }); };
  const unmark = list => setGone(old => { const n = new Map(old); list.forEach(t => n.delete(t)); return n; });

  // marks — что спрятать сразу; fn → { id, text }: что сделали и чем это отменить. Не вышло — карточка вернётся.
  const act = (marks, fn) => {
    const list = marks.filter(Boolean);
    mark(list); setNote(null);
    fn().then(r => {
      saved(list);
      if (r.id && list.length) marksOf.current.set(r.id, list);
      setNote({ ok: true, ...r });
    }, e => {
      unmark(list);
      setNote({ ok: false, text: errorText(e, 'Сайт не ответил. Обновите страницу и проверьте, что изменилось.') });
    }).finally(load);
  };
  const link  = (card, row) => act([`${row.base}|${card.id}`], async () => { const { data: d } = await adminLinkCard({ base: row.base, card: card.id, code: row.code, name: row.name }); return { id: d.id, text: `Связано: ${card.name}` }; });
  const no    = (base, card, rows) => act([`${base}|${card.id}`], async () => { const { data: d } = await adminLinkNo({ base, card: card.id, rows: rows.map(r => ({ code: r.code, name: r.name })) }); return { id: d.id, text: 'Больше не предложим' }; });
  const keep  = (d, k, h, photos) => act([d.key, `c|${h.id}`], async () => { const { data: r } = await adminLinkMerge({ keep: k.id, hide: h.id, base: d.base, row: d.row, photos }); return { id: r.id, text: `Осталась «${r.name}», на ней ${r.stock} ${k.unit}` }; });
  const apart = x => act([x.key], async () => { const { data: d } = await adminLinkApart(x.a.id, x.b.id); return { id: d.id, text: 'Запомнили: это разные товары' }; });
  const ack   = x => act([x.key], async () => { const { data: d } = await adminLinkAck(x.base, x.card.id); return { id: d.id, text: 'Убрали из списка' }; });
  const hide  = x => act([x.key], async () => { const { data: d } = await adminLinkHide(x.card.id); return { id: d.id, text: `Скрыто с сайта: ${x.card.name}` }; });
  const todo  = x => act([x.key], async () => { const { data: d } = await adminLinkTodo(x.card.id); return { id: d.id, text: `В списке «Внести в 1С»: ${x.card.name}` }; });
  // Отмена возвращает то, что решение спрятало. key — строка, с которой отменили: она уходит из своего списка сразу
  const undo  = (id, key) => {
    if (doing.has(id)) return;
    setDoing(old => new Set(old).add(id));
    act([key], async () => {
      try {
        const { data: d } = await adminLinkUndo(id);
        unmark(marksOf.current.get(id) || []); marksOf.current.delete(id);
        return { text: d.skipped ? `Отменено. Не тронуты, их уже меняли: ${d.skipped}` : 'Отменено' };
      } finally { setDoing(old => { const n = new Set(old); n.delete(id); return n; }); }
    });
  };
  const linkAll = items => { setAll(false); act(items.map(x => x.key), async () => {
    const { data: d } = await adminLinkAll(items.map(x => ({ base: x.base, card: x.card.id, code: x.row.code, name: x.row.name })));
    return { id: d.id, text: `Связано: ${d.done}${d.failed.length ? `. Не вышло: ${d.failed.length}. ${d.failed[0]}` : ''}` };
  }); };

  // Список без спрятанного: счётчики на вкладках уменьшаются сразу
  const data = useMemo(() => {
    if (!raw || !gone.size) return raw;
    const shown = x => ![x.key, x.card && `c|${x.card.id}`, x.a && `c|${x.a.id}`, x.b && `c|${x.b.id}`].some(t => t && gone.has(t));
    const view = { ...raw };
    ['pairs', 'dups', 'asks', 'none', 'one', 'todo', 'off'].forEach(k => { view[k] = raw[k].filter(shown); });
    const left = l => l.pairs.length + l.dups.length + l.asks.length + l.none.length + l.off.filter(x => x.back).length;
    view.left = Math.max(0, raw.left - (left(raw) - left(view)));
    return view;
  }, [raw, gone]);

  if (!data) return <div className="feed-note">Загружаю…</div>;
  // Без выбора открываем первую вкладку, где есть работа
  const open = tab || known.find(k => data[k].length) || 'pairs';
  const list = data[open] || [];
  const go = k => setParams({ tab: k }, { replace: true });

  return (
    <div className="sort-page lk-page">
      <div className="admin-page-header lk-head">
        <h1 className="admin-page-title">Связи с 1С</h1>
        {data.left > 0 && <span className="lk-left">Осталось <b>{data.left}</b></span>}
      </div>

      <div className="sort-chips" role="tablist">
        {TABS.map(([k, text]) => (
          <button key={k} type="button" role="tab" aria-selected={open === k} className={`sort-chip ${open === k ? 'is-on' : ''}`} onClick={() => go(k)}>{text} <b>{data[k].length}</b></button>
        ))}
        {fresh > 0 && <Link className="sort-chip lk-out" to="/admin/sort?tab=new">Нет на сайте <b>{fresh}</b> ›</Link>}
        <button type="button" role="tab" aria-selected={open === 'history'} className={`sort-chip ${open === 'history' ? 'is-on' : ''}`} onClick={() => go('history')}>История</button>
      </div>

      {open !== 'history' && <p className="lk-hint">{TABS.find(t => t[0] === open)[2]}</p>}
      {data.partial.length > 0 && open !== 'history' && <div className="feed-card lk-soon">Список ещё неполный: сайт ждёт свежие остатки из 1С ({data.partial.join(' и ')}). Они приходят каждые два часа, с 9:00 до 19:15.</div>}

      {open === 'pairs' && list.length > 1 && (
        <button type="button" className="feed-btn feed-btn--on lk-all" onClick={() => setAll(true)}>Связать все {list.length}</button>
      )}
      {open !== 'history' && !list.length && <div className="feed-card">✅ Всё разобрано</div>}

      {open === 'pairs' && list.map(x => (
        <Two key={x.key} left={<Side where="На сайте" x={x.card} />} right={<Side where="В 1С" x={x.row} />} foot={<After card={x.card} row={x.row} />}>
          <button type="button" className="feed-btn feed-btn--on" onClick={() => link(x.card, x.row)}>Связать</button>
          <button type="button" className="feed-btn" onClick={() => no(x.base, x.card, [x.row])}>Не тот товар</button>
          <button type="button" className="feed-btn" onClick={() => setFind(x)}>Найти другой</button>
        </Two>
      ))}

      {open === 'dups' && list.map(x => <Dup key={x.key} x={x} onKeep={(k, h, photos) => keep(x, k, h, photos)} onApart={() => apart(x)} />)}

      {open === 'asks' && list.map(x => (
        <Two key={x.key} title={x.question} left={<Side where="На сайте" x={x.card} />}
          right={x.rows.length === 1 ? <Side where="В 1С" x={x.rows[0]} /> : (
            <div className="lk-options">
              <span className="lk-where">В 1С</span>
              {x.rows.map(r => (
                <button key={r.code + r.name} type="button" className="lk-option" onClick={() => link(x.card, r)}>
                  <Name x={r} /><small>{r.stock} {r.unit} · {r.baseLabel}</small><b>Вот этот</b>
                </button>
              ))}
            </div>
          )} foot={x.rows.length === 1 && <After card={x.card} row={x.rows[0]} />}>
          {x.rows.length === 1 && <button type="button" className="feed-btn feed-btn--on" onClick={() => link(x.card, x.rows[0])}>Да, один товар</button>}
          <button type="button" className="feed-btn" onClick={() => no(x.base, x.card, x.rows)}>{x.rows.length === 1 ? 'Нет, разные' : 'Ни один'}</button>
          <button type="button" className="feed-btn" onClick={() => setFind(x)}>Найти другой</button>
        </Two>
      ))}

      {open === 'none' && <>
        {list.map(x => (
          <Row key={x.key} x={x}>
            <button type="button" className="feed-btn" onClick={() => setFind(x)}>Найти в 1С</button>
            <button type="button" className="feed-btn" onClick={() => todo(x)}>Оставить, внесу в 1С</button>
            <button type="button" className="feed-btn" onClick={() => hide(x)}>Скрыть с сайта</button>
          </Row>
        ))}
        <Group title="Внести в 1С" hint="Эти товары остались на сайте. Когда они появятся в 1С, уйдут из списка сами." list={data.todo} open>
          {x => <Row key={x.key} x={x} sub={by(x)}>
            <button type="button" className="feed-btn" onClick={() => setFind(x)}>Найти в 1С</button>
            <button type="button" className="feed-btn" onClick={() => undo(x.id, x.key)}>Убрать из списка</button>
          </Row>}
        </Group>
        <Group title="Скрыты с сайта" hint="Покупатели их не видят. Карточка, фото и описание целы." list={data.off} open={data.off.some(x => x.back)}>
          {x => <Row key={x.key} x={x} sub={x.back ? `появился в 1С (${x.back})` : by(x)}>
            {x.id && <button type="button" className={`feed-btn ${x.back ? 'feed-btn--on' : ''}`} onClick={() => undo(x.id, x.key)}>Вернуть на сайт</button>}
          </Row>}
        </Group>
        <Group title="Есть в одной базе 1С, а в другой нет" hint="Остаток у них верный. Если товар должен быть и во второй базе, найдите его там." list={data.one}>
          {x => <Row key={x.key} x={x} sub={`есть в ${x.linked}, нет в ${x.baseLabel}`}>
            <button type="button" className="feed-btn" onClick={() => setFind(x)}>Найти в 1С</button>
            <button type="button" className="feed-btn" onClick={() => ack(x)}>Так и есть</button>
          </Row>}
        </Group>
        {data.aside.map(a => (
          <Group key={a.kind} title={a.label} hint="Показаны на сайте, а с 1С не связаны. Этот раздел их не меняет, список здесь для сведения." list={a.names}>
            {(n, i) => <div key={i} className="lk-line">{n}</div>}
          </Group>
        ))}
      </>}

      {open === 'history' && <History key={note?.id || note?.text || ''} doing={doing} onUndo={undo} />}

      {note && (
        <div className={`sort-dock lk-toast ${note.ok ? '' : 'lk-toast--bad'}`} role="status">
          <span className="feed-grow">{note.ok ? '✅' : '❌'} {note.text}</span>
          {note.id && <button type="button" className="feed-btn" disabled={doing.has(note.id)} onClick={() => undo(note.id)}>Отменить</button>}
          <button type="button" className="feed-x" aria-label="Закрыть" onClick={() => setNote(null)}>×</button>
        </div>
      )}

      {all && <AllPairs list={data.pairs} onClose={() => setAll(false)} onGo={linkAll} />}
      {find && <FindRow x={find} onClose={() => setFind(null)}
        onLink={r => { setFind(null); link(find.card, r); }} onKeep={(d, k, h, photos) => { setFind(null); keep({ ...d, key: find.key }, k, h, photos); }} />}
    </div>
  );
}

// ── «Нет в 1С»: строка товара и сложенные списки под ней ────────────────────
const by = x => (x.at ? `${x.by}, ${when(x.at)}` : '');
function Row({ x, sub, children }) {
  return (
    <div className="sort-item sort-item--new">
      <div className="sort-open lk-row">
        {x.card.img ? <img src={cloudinaryOpt(x.card.img, 160)} alt="" loading="lazy" /> : <span className="sort-nophoto">📷</span>}
        <span className="sort-text">
          <span className="sort-name">{x.card.name}</span>
          <span className="sort-where">{[`${x.card.stock} ${x.card.unit}`, BRAND[x.card.brand], sub].filter(Boolean).join(' · ')}</span>
        </span>
      </div>
      <div className="sort-actions">{children}</div>
    </div>
  );
}
function Group({ title, hint, list, open = false, children }) {
  const [on, setOn] = useState(null);           // null — человек ещё не трогал
  if (!list.length) return null;
  const shown = on ?? open;
  return (
    <section className="lk-group">
      <button type="button" className="lk-group-head" aria-expanded={shown} onClick={() => setOn(!shown)}><span>{shown ? '▾' : '▸'} {title}</span><b>{list.length}</b></button>
      {shown && <><p className="lk-hint">{hint}</p>{list.map(children)}</>}
    </section>
  );
}

// ── Две половины рядом ──────────────────────────────────────────────────────
function Two({ title, left, right, foot, children }) {
  return (
    <div className="feed-card lk-card">
      {title && <div className="lk-ask">{title}</div>}
      <div className="lk-two">{left}{right}</div>
      {foot}
      <div className="lk-buttons">{children}</div>
    </div>
  );
}
// Чем названия отличаются, видно сразу
const Name = ({ x }) => <span className="lk-name">{x.parts ? x.parts.map((p, i) => (p.d ? <mark key={i}>{p.t}</mark> : p.t)) : x.name}</span>;

// «22 Make-in + 300 Matkasym»: базы — это разные склады, их остатки складываются
const Of = ({ of = [], stock }) => {
  const rest = stock - of.reduce((n, x) => n + x.n, 0);
  const list = [...of.map(x => `${x.n} ${x.label}${x.old ? ' (старое число)' : ''}`), ...(rest > 0 ? [`${rest} не из 1С`] : [])];
  return list.length > 0 && <span className="lk-of">{list.join(' + ')}</span>;
};
// Две карточки одного товара: на одном складе это одно и то же число, а не два
const merged = (a, b) => {
  const of = [...(a.of || [])];
  (b.of || []).forEach(x => { const i = of.findIndex(y => y.base === x.base); if (i < 0) of.push(x); else if (of[i].n < x.n) of[i] = x; });
  return { of, sum: of.reduce((n, x) => n + x.n, 0) };
};

function Side({ where, x, chip, children }) {
  const site = 'img' in x;
  return (
    <div className="lk-side">
      <span className="lk-where">{where}{chip && <em>{chip}</em>}</span>
      <span className={`lk-pic ${site ? '' : 'lk-pic--1c'}`}>{site ? (x.img ? <img src={cloudinaryOpt(x.img, 400)} alt="" loading="lazy" /> : 'нет фото') : '1С'}</span>
      <Name x={x} />
      <b className="lk-stock">{x.stock} {x.unit}</b>
      {site && <Of of={x.of} stock={x.stock} />}
      <small>{site ? [BRAND[x.brand], x.sku].filter(Boolean).join(' · ') : [x.baseLabel, x.code].filter(Boolean).join(' · ')}</small>
      {children}
    </div>
  );
}
const After = ({ card, row }) => (row.after !== card.stock
  ? <div className="lk-after">На сайте станет <b>{row.after} {card.unit}</b> вместо {card.stock}<Of of={row.of} stock={row.after} /></div>
  : <div className="lk-after">Остаток на сайте не изменится</div>);

// Перед тем как спрятать вторую карточку: что с неё перейдёт и что останется только на ней
function Dup({ x, onKeep, onApart }) {
  const [step, setStep] = useState(null);       // { me, other, plan } — выбрали, но ещё не сделали
  const [photos, setPhotos] = useState(true);
  const [wait, setWait] = useState(false);
  const [error, setError] = useState('');
  const choose = async (me, other) => {
    setWait(true); setError('');
    try {
      const { data: plan } = await adminLinkPlan(me.id, other.id);
      setPhotos(true); setStep({ me, other, plan });
    } catch (e) { setError(errorText(e, 'Сайт не ответил. Попробуйте ещё раз.')); }
    setWait(false);
  };
  if (step) {
    const { me, other, plan } = step;
    const thumbs = [...plan.photos.images.map(u => cloudinaryOpt(u, 200)), ...plan.photos.drive.map(id => driveThumb(id, 200))];
    return (
      <Two title={`Останется «${me.name}»`} left={<Side where="Останется" x={me} />} right={<Side where="Скроется" x={other} />}
        foot={<div className="lk-plan">
          <p><b>На карточке будет</b> {x.sum} {x.a.unit}</p>
          {plan.moves.length > 0 && <p><b>Перейдёт со второй:</b> {plan.moves.join(', ')}</p>}
          {thumbs.length > 0 && (
            <label className="lk-photos">
              <input type="checkbox" checked={photos} onChange={e => setPhotos(e.target.checked)} />
              <span>Добавить фото второй карточки ({thumbs.length})</span>
              <span className="lk-thumbs">{thumbs.map(u => <img key={u} src={u} alt="" loading="lazy" />)}</span>
            </label>
          )}
          {plan.left.length > 0 && <div><b>Останется только на скрытой:</b><ul>{plan.left.map(t => <li key={t}>{t}</li>)}</ul></div>}
          {plan.prices.length > 0 && <p className="lk-warn">Цена есть только на второй карточке: {plan.prices.join(', ')}. Она не перейдёт.</p>}
          {!plan.moves.length && !plan.left.length && !thumbs.length && !plan.prices.length && <p>На второй карточке нет ничего нового.</p>}
          <small>Скрытая карточка не удаляется, вернуть её можно в «Истории».</small>
        </div>}>
        <button type="button" className="feed-btn feed-btn--on" onClick={() => { setStep(null); onKeep(me, other, photos && thumbs.length > 0); }}>Оставить эту, вторую скрыть</button>
        <button type="button" className="feed-btn" onClick={() => setStep(null)}>Назад</button>
      </Two>
    );
  }
  const side = (me, other) => (
    <Side where="На сайте" x={me} chip={x.best === me.id ? 'лучше эту' : ''}>
      {me.draft ? <small>{me.off ? 'скрыта с сайта' : 'ещё не на сайте'}</small>
        : <button type="button" className={`feed-btn ${x.best === me.id ? 'feed-btn--on' : ''}`} disabled={wait} onClick={() => choose(me, other)}>Оставить эту</button>}
    </Side>
  );
  return (
    <Two left={side(x.a, x.b)} right={side(x.b, x.a)} foot={<div className="lk-after">Останется одна карточка, на ней <b>{x.sum} {x.a.unit}</b><Of of={x.of} stock={x.sum} />{error && <p className="lk-warn">{error}</p>}</div>}>
      {onApart && <button type="button" className="feed-btn" onClick={onApart}>Это разные товары</button>}
    </Two>
  );
}

// ── Связать все: сначала список ─────────────────────────────────────────────
function AllPairs({ list, onClose, onGo }) {
  const [off, setOff] = useState(() => new Set());
  const chosen = list.filter(x => !off.has(x.key));
  const toggle = key => setOff(old => { const n = new Set(old); n.has(key) ? n.delete(key) : n.add(key); return n; });
  return createPortal(
    <div className="feed-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="feed-modal lk-modal" role="dialog" aria-label="Связать все">
        <div className="feed-line"><b className="feed-modal-title feed-grow">Проверьте список</b><button type="button" className="feed-x" aria-label="Закрыть" onClick={onClose}>×</button></div>
        <p className="lk-hint">Сверху название на сайте, снизу в 1С. Не уверены? Снимите галочку.</p>
        <div className="feed-scroll">
          {list.map(x => (
            <label key={x.key} className="lk-check">
              <input type="checkbox" checked={!off.has(x.key)} onChange={() => toggle(x.key)} />
              <span><Name x={x.card} /><Name x={x.row} /></span>
              <b>{x.row.after !== x.card.stock ? `${x.card.stock} → ${x.row.after}` : x.card.stock}</b>
            </label>
          ))}
        </div>
        <div className="lk-buttons">
          <button type="button" className="feed-btn feed-btn--on" disabled={!chosen.length} onClick={() => onGo(chosen)}>Связать {chosen.length}</button>
          <button type="button" className="feed-btn" onClick={onClose}>Не сейчас</button>
        </div>
      </div>
    </div>, document.body);
}

// ── Найти товар в 1С руками. Он уже у другой карточки — значит, это дубль ───
function FindRow({ x, onClose, onLink, onKeep }) {
  const [twin, setTwin] = useState(null);
  return (
    <LinkPicker title={twin ? 'Этот товар уже у другой карточки' : 'Найти товар в 1С'} about={twin ? 'Выберите, какую карточку оставить. Вторая скроется.' : x.card.name} onClose={onClose}
      find={q => adminLinkRows(q, x.base)}
      pick={r => (r.ownerCard?.id === x.card.id ? { note: 'уже связан с этой карточкой' }
        : r.ownerCard ? { note: `у карточки «${r.owner}»`, button: 'Это он', go: () => setTwin(r) } : { button: 'Это он', go: () => onLink(r) })}>
      {twin && <Dup onKeep={(k, h, photos) => onKeep({ base: twin.base, row: null }, k, h, photos)}
        x={{ a: x.card, b: twin.ownerCard, best: x.card.img || !twin.ownerCard.img ? x.card.id : twin.ownerCard.id, ...merged(x.card, twin.ownerCard) }} />}
    </LinkPicker>
  );
}

// ── История ─────────────────────────────────────────────────────────────────
const DID = { link: 'Связано', merge: 'Осталась одна карточка', no: 'Не тот товар', apart: 'Разные товары', ack: 'Нет в 1С', hide: 'Скрыто с сайта', todo: 'Внести в 1С' };
function History({ doing, onUndo }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => { adminLinksHistory().then(r => setList(r.data)).catch(() => setError(true)); }, []);
  if (error) return <div className="feed-card">Не загрузилось. Обновите страницу.</div>;
  if (!list) return <div className="feed-note">Загружаю…</div>;
  if (!list.length) return <div className="feed-card">Пока никто ничего не решал</div>;
  return list.map(a => (
    <div key={a.id} className={`feed-card lk-did ${a.undoneAt ? 'is-undone' : ''}`}>
      <div className="feed-line">
        <span className="feed-grow"><b>{DID[a.type]}: {a.title}</b>
          <small>{a.by}, {when(a.at)}{a.undoneAt && ` · отменено: ${a.undoneBy}, ${when(a.undoneAt)}`}</small></span>
        {!a.undoneAt && <button type="button" className="feed-btn" disabled={doing.has(a.id)} onClick={() => onUndo(a.id)}>Отменить</button>}
      </div>
      {a.lines.length > 0 && (a.lines.length > 3
        ? <details><summary>Показать {a.lines.length}</summary>{a.lines.map((l, i) => <div key={i}>{l}</div>)}</details>
        : a.lines.map((l, i) => <div key={i} className="lk-line">{l}</div>))}
    </div>
  ));
}
