import { useState, useEffect, useRef } from 'react';
import { reelKey } from './adReportPeriod.mjs';
import { int, day } from './adReportFormat';

const FIRST = 10;
const WEEK = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const kgs = v => (v == null ? '—' : <>{int(v)}&nbsp;<i>сом</i></>);
const sums = x => (x.som == null ? '—' : x.sold > 0 && x.noSum >= x.sold ? 'не заполнена' : <>{kgs(Math.round(x.som))}{x.noSum > 0 && <small>у {int(x.noSum)} не заполнена</small>}</>);

/** Месяц по дням, свежие сверху. Нажали на день — видно, из каких видео пришли его лиды. */
export default function AdReportDays({ days, ads }) {
  const [all, setAll] = useState(false), [open, setOpen] = useState(null), [play, setPlay] = useState(null);
  const by = new Map(ads.map(a => [a.ad, a]));
  if (!days?.length) return null;
  const other = days.some(d => d.other != null);
  return (
    <section className={`ads-card ads-days${other ? ' has-other' : ''}`}>
      <h2>По дням</h2>
      <p className="ads-muted">Нажмите на день, чтобы увидеть, из какого видео пришли лиды.</p>
      <div className="ads-dh" aria-hidden="true"><span>День</span><span>Потратили</span><span>Лиды с таргета</span>{other && <span>Остальные</span>}<span>Цена лида</span><span>Обработано</span><span>Успешка</span><span>Сумма</span></div>
      {days.slice(0, all ? undefined : FIRST).map(d => (
        <div key={d.date} className={`ads-d${open === d.date ? ' is-open' : ''}`}>
          <button className="ads-dr" aria-expanded={open === d.date} onClick={() => setOpen(open === d.date ? null : d.date)}>
            <b className="ads-dn">{day(d.date)}<small>{d.open ? 'ещё идёт' : WEEK[new Date(d.date).getUTCDay()]}</small></b>
            <Cells x={d} other={other} />
          </button>
          {open === d.date && <div className="ads-src">{d.ads.map(a => <Source key={a.ad || ''} x={a} ad={by.get(a.ad)} onPlay={setPlay} other={other} />)}</div>}
        </div>
      ))}
      {days.length > FIRST && <button className="ads-more" onClick={() => setAll(!all)}>{all ? 'Свернуть' : `Показать все дни (${days.length})`}</button>}
      {play && <Player ad={play} onClose={() => setPlay(null)} />}
    </section>
  );
}

const Cells = ({ x, other }) => <>
  <span data-t="потратили">{kgs(x.spent)}</span>
  <span data-t="лиды с таргета" className="is-lead">{int(x.leads)}</span>
  {other && <span data-t="остальные">{x.other == null ? '' : int(x.other)}</span>}
  <span data-t="цена лида">{kgs(x.cost)}</span>
  <span data-t="обработано">{int(x.worked)}</span>
  <span data-t="успешка" className={x.sold > 0 ? 'is-sold' : ''}>{int(x.sold)}</span>
  <span data-t="сумма">{x.sold > 0 ? sums(x) : x.sold === 0 ? '0' : '—'}</span>
</>;

/** Одно видео в этом дне. Обложка с кнопкой открывает ролик, без ссылки — просто картинка. */
function Source({ x, ad, onPlay, other }) {
  const can = ad && reelKey(ad.url), pic = ad?.cover ? <img src={ad.cover} alt="" /> : <i className="ads-nopic" />;
  const title = x.ad ? ad?.title || x.ad : 'Ролик не определён';
  return (
    <div className="ads-dr ads-sr">
      <div className="ads-sn">
        {can ? <button className="ads-play" aria-label={`Смотреть: ${title}`} onClick={() => onPlay(ad)}>{pic}<u /></button> : <span className="ads-play">{pic}</span>}
        <b>{title}{!x.ad ? <small>по чату не видно, из какого видео</small> : !can && <small>{ad?.gone ? 'видео удалено из Instagram' : 'нет ссылки на видео'}</small>}</b>
      </div>
      <Cells x={x} other={other} />
    </div>
  );
}

const WAIT = 7000;
/**
 * Ролик играет во встроенном проигрывателе Instagram: у нас нет ни файла, ни его копии, и до нажатия ничего не
 * грузится. Удалённый или скрытый пост проигрыватель не сообщает размер, по этому и узнаём, что показать нечего.
 */
function Player({ ad, onClose }) {
  const frame = useRef(null), box = useRef(null), [state, setState] = useState('wait');
  useEffect(() => {
    const t = setTimeout(() => setState(s => (s === 'wait' ? 'none' : s)), WAIT);
    const heard = e => {
      if (e.origin !== 'https://www.instagram.com' || e.source !== frame.current?.contentWindow) return;
      try { if ((typeof e.data === 'string' ? JSON.parse(e.data) : e.data).type === 'MEASURE') setState('ready'); } catch { /* чужое сообщение */ }
    };
    const key = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('message', heard); window.addEventListener('keydown', key); box.current?.focus();
    return () => { clearTimeout(t); window.removeEventListener('message', heard); window.removeEventListener('keydown', key); };
  }, [onClose]);
  return (
    <div className="ads-modal" role="dialog" aria-modal="true" aria-label={ad.title} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ads-player" ref={box} tabIndex={-1}>
        <div className="ads-player-top"><b>{ad.title}</b><button aria-label="Закрыть" onClick={onClose}>×</button></div>
        <div className={`ads-frame is-${state}`}>
          {state === 'none' ? <div className="ads-noplay">{ad.cover && <img src={ad.cover} alt="" />}<p>Здесь ролик не открылся. Возможно, его удалили или скрыли.</p></div>
            : <iframe ref={frame} title={ad.title} src={`https://www.instagram.com/p/${reelKey(ad.url)}/embed/`} scrolling="no" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen />}
          {state === 'wait' && <p>Открываю ролик…</p>}
        </div>
        <a href={ad.url} target="_blank" rel="noopener noreferrer">Открыть в Instagram</a>
      </div>
    </div>
  );
}
