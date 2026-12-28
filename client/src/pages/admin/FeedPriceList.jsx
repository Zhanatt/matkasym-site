import { useState, useEffect } from 'react';
import { adminFeedPrices, adminApplyFeedPrices } from '../../api';
import { refreshOldPrices } from '../../components/OldPrice';

// Цены из 1С до записи: было → станет (server/lib/feedPrices.js). Видит только владелец.
// Галочка — взять цену из 1С. Без неё останется цена сайта, и об этой паре больше не
// спросим, пока в 1С цена не сменится. О цене, которой в 1С нет, спросим и в следующий раз.

const TYPE = { retail: 'розничная', wholesale: 'оптовая', dealer: 'дилерская' };
const SECTIONS = [
  ['hand',  'На сайте цена не из 1С', 'Её поставили на сайте, а в 1С записана другая. Галочки сняты: останется цена сайта.', '#c0392b', false],
  ['jump',  'Похоже на ошибку', 'Цена изменилась больше чем в полтора раза вверх или на треть вниз либо не вяжется с другими ценами этого товара. Проверьте, нет ли опечатки в 1С. Галочки сняты.', '#b45309', false],
  ['clear', 'В 1С цены нет', 'С сайта она уйдёт. Старая цена останется, её будете видеть только вы, пока не внесёте в 1С.', '#c0392b', true],
  ['lost',  'Карточка не связана с 1С', 'По коду и названию товар в этой базе не нашёлся. Сначала проверьте, нет ли его там под другим названием. С галочкой цена уйдёт с сайта, старую будете видеть только вы. Галочки сняты.', '#b45309', false],
  ['new',   'На сайте цены не было', 'С розничной ценой товар, который есть в наличии, появится и в Telegram-магазине.', '#1d4ed8', true],
  ['usual', 'Остальные', '', '#444', true],
];
const keyOf = c => `${c.id}:${c.type}`;
const money = n => Number(n).toLocaleString('ru');
const btn = { padding: '9px 16px', borderRadius: 9, border: '1.5px solid #e5e5e5', background: '#fff', color: '#555', fontSize: 13.5, fontWeight: 700, cursor: 'pointer' };

export default function FeedPriceList({ runId, onClose, onDone }) {
  const [data, setData]   = useState(null);
  const [yes, setYes]     = useState(new Set());
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    adminFeedPrices(runId).then(({ data: d }) => {
      setData(d);
      const on = new Set(SECTIONS.filter(s => s[4]).map(s => s[0]));
      setYes(new Set(d.list.filter(c => on.has(c.kind)).map(keyOf)));
    }).catch(e => setError(e?.response?.data?.error || 'Не удалось открыть список'));
  }, [runId]);

  const set = (keys, on) => setYes(old => { const n = new Set(old); keys.forEach(k => (on ? n.add(k) : n.delete(k))); return n; });
  const apply = async () => {
    setBusy(true); setError('');
    try { const r = await adminApplyFeedPrices(runId, [...yes]); refreshOldPrices(); onDone(r.data); }
    catch (e) { setError(e?.response?.data?.error || 'Не получилось записать цены'); setBusy(false); }
  };

  const list = data?.list || [];
  // Отмеченные товары, которые есть в наличии и сейчас продаются в Telegram-магазине
  const leaves = list.filter(c => c.inShop && yes.has(keyOf(c))).length;
  return (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,.5)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={() => !busy && onClose()}>
      <div style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 720, maxHeight: '85vh', display: 'flex', flexDirection: 'column', padding: 22 }} onClick={e => e.stopPropagation()}>
        <div style={{ fontSize: 18, fontWeight: 800, color: '#111' }}>Цены из 1С: было и станет</div>
        <div style={{ fontSize: 12.5, color: '#888', margin: '6px 0 12px' }}>
          Пока ничего не записано. Галочка: взять как в 1С. Если цены там нет, старая останется видна только вам.
          {data?.types && <> Типы в 1С: {data.types.map(t => `«${t.name}» (${t.count})`).join(', ')}.</>}
        </div>
        {leaves > 0 && <div style={{ fontSize: 12.5, fontWeight: 700, color: '#c0392b', marginBottom: 8 }}>Из Telegram-магазина пропадёт товаров в наличии: {leaves}. Вернутся, когда внесёте розничную цену в 1С.</div>}
        {data?.reasons?.map(r => <div key={r} style={{ fontSize: 12.5, color: '#b45309', marginBottom: 6 }}>{r}</div>)}

        <div style={{ flex: 1, overflowY: 'auto', border: '1px solid #eee', borderRadius: 10 }}>
          {!data && !error && <div style={{ padding: 14, fontSize: 13, color: '#888' }}>Загружаю…</div>}
          {data && !list.length && <div style={{ padding: 14, fontSize: 13, color: '#888' }}>Цены на карточках не изменятся. После записи сайт запомнит, что они совпали с 1С.</div>}
          {SECTIONS.map(([kind, title, hint, color]) => {
            // Поставленные вручную — первыми: их и нужно проверить глазами
            const rows = list.filter(c => c.kind === kind).sort((a, b) => !!b.manualAt - !!a.manualAt);
            if (!rows.length) return null;
            const keys = rows.map(keyOf), all = keys.every(k => yes.has(k));
            return (
              <div key={kind}>
                <label style={{ display: 'flex', gap: 10, padding: '9px 12px', background: '#fafafa', borderBottom: '1px solid #eee', cursor: 'pointer' }}>
                  <input type="checkbox" checked={all} disabled={busy} onChange={() => set(keys, !all)} />
                  <span style={{ fontSize: 12.5 }}><b style={{ color }}>{title}: {rows.length}</b>{hint && <span style={{ display: 'block', color: '#777' }}>{hint}</span>}</span>
                </label>
                {rows.map(c => (
                  <label key={keyOf(c)} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '7px 12px', borderBottom: '1px solid #f5f5f5', fontSize: 13, cursor: 'pointer' }}>
                    <input type="checkbox" checked={yes.has(keyOf(c))} disabled={busy} onChange={() => set([keyOf(c)], !yes.has(keyOf(c)))} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      {c.name}
                      <span style={{ display: 'block', fontSize: 11.5, color: '#999' }}>
                        {TYPE[c.type]}{c.odd && ', не вяжется с другими ценами товара'}{c.old > 0 && `, старая была ${money(c.old)}`}{c.inShop && ', есть в Telegram-магазине'}{c.kit && ', комплект: нет цены у одной из деталей'}{c.manualAt && `, поставлена вручную ${new Date(c.manualAt).toLocaleDateString('ru')}`}
                      </span>
                    </span>
                    <span style={{ whiteSpace: 'nowrap', fontWeight: 700 }}>
                      {c.to ? <><span style={{ color: '#999' }}>{c.from ? money(c.from) : 'нет'}</span> → <span style={{ color: c.to > c.from ? '#2d7a3a' : '#c0392b' }}>{money(c.to)} сом</span></>
                        : <><s style={{ color: '#999' }}>{money(c.from)}</s> <span style={{ color: '#64748b' }}>→ старая</span></>}
                    </span>
                  </label>
                ))}
              </div>
            );
          })}
        </div>

        {error && <div style={{ marginTop: 12, fontSize: 13, fontWeight: 700, color: '#c0392b' }}>{error}</div>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
          {data && <span style={{ flex: 1, minWidth: 180, fontSize: 12.5, color: '#777' }}>Из 1С: {yes.size}, останется цена сайта: {list.length - yes.size}</span>}
          <button type="button" style={btn} disabled={busy} onClick={onClose}>Закрыть</button>
          <button type="button" disabled={busy || !data} onClick={apply}
            style={{ ...btn, border: 'none', background: '#2d7a3a', color: '#fff', opacity: busy || !data ? .6 : 1 }}>{busy ? 'Записываю…' : 'Записать цены'}</button>
        </div>
      </div>
    </div>
  );
}
