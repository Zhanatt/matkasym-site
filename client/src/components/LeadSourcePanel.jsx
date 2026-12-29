import { useEffect, useState } from 'react';
import api from '../api';

// Только владелец. Проверка и включение автоматики «код из WhatsApp → источник и товар в сделке».
// Пока выключено, сайт ничего в Битрикс не пишет. Сначала проверьте на одной тестовой сделке.

const CARD = { background: '#fff', borderRadius: 14, padding: 20, boxShadow: '0 1px 6px rgba(0,0,0,.07)', marginTop: 24 };
const INP  = { padding: '9px 12px', borderRadius: 9, border: '1.5px solid #e0e0e0', fontSize: 13, outline: 'none', width: 160 };
const BTN  = { padding: '8px 14px', borderRadius: 9, border: '1.5px solid #e0e0e0', background: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', color: '#444' };
const STATUS = { done: 'записано', nosku: 'код есть, товара нет', nocode: 'кода нет', old: 'старая метка', error: 'ошибка' };
const fmt = d => d ? new Date(d).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

export default function LeadSourcePanel() {
  const [state, setState] = useState(null);
  const [deal, setDeal] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [fresh, setFresh] = useState(null);

  const load = () => api.get('/admin/lead-source/state').then(r => setState(r.data)).catch(e => setError(e.response?.data?.message || 'Не удалось загрузить'));
  useEffect(() => { load(); }, []);

  const run = async (kind) => {
    setError(''); setResult(null); setBusy(kind);
    try { setResult((await api.post(`/admin/lead-source/${kind}`, { deal })).data); load(); }
    catch (e) { setError(e.response?.data?.message || 'Ошибка'); }
    finally { setBusy(''); }
  };
  const scan = async () => {
    setError(''); setBusy('scan');
    try { setFresh((await api.post('/admin/lead-source/scan', { hours: 3 })).data); }
    catch (e) { setError(e.response?.data?.message || 'Ошибка'); }
    finally { setBusy(''); }
  };
  const toggle = async () => {
    const live = !state?.live;
    if (live && !window.confirm('Включить? Сайт будет сам писать источник и товар во все новые сделки WhatsApp с кодом.')) return;
    setBusy('live');
    try { await api.post('/admin/lead-source/live', { live }); load(); } catch (e) { setError(e.response?.data?.message || 'Ошибка'); }
    finally { setBusy(''); }
  };

  return (
    <div style={CARD}>
      <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 6 }}>📥 Источник лида в Битриксе</div>
      <div style={{ fontSize: 13, color: '#666', lineHeight: 1.5, marginBottom: 14 }}>
        Клиент пишет в WhatsApp по «Ссылке для сторис» с кодом, например #H-ST-1234. Сайт находит код в чате и пишет в сделку, откуда клиент, товар, цену и фото.
        Поле «Источник» не меняется.
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: state?.live ? '#2d7a3a' : '#c0392b' }}>
          {state ? (state.live ? `Включено с ${fmt(state.liveSince)}` : 'Выключено') : '…'}
        </span>
        <button style={BTN} disabled={!state || busy} onClick={toggle}>{state?.live ? 'Выключить' : 'Включить'}</button>
        {state?.lastSweep && <span style={{ fontSize: 12, color: '#999' }}>последняя проверка {fmt(state.lastSweep)}{state.lastError ? ` · ${state.lastError}` : ''}</span>}
      </div>

      <div style={{ marginBottom: 14 }}>
        <button style={BTN} disabled={!!busy} onClick={scan}>{busy === 'scan' ? 'Читаю чаты…' : 'Сделки WhatsApp за 3 часа'}</button>
        {fresh && (fresh.length ? fresh.map(f => (
          <div key={f.dealId} onClick={() => { setDeal(f.dealId); setResult(null); }} style={{ fontSize: 12, color: '#555', padding: '4px 0', borderTop: '1px solid #f1f5f9', cursor: 'pointer' }}>
            {fmt(f.created)} · сделка {f.dealId} · {STATUS[f.status] || f.status}{f.code ? ` · ${f.code}` : ''}{f.product ? ` · ${f.product}` : ''}{f.error ? ` · ${f.error}` : ''}
          </div>
        )) : <div style={{ fontSize: 12, color: '#999', marginTop: 6 }}>За 3 часа сделок WhatsApp нет.</div>)}
      </div>

      <div style={{ fontSize: 12, fontWeight: 700, color: '#666', marginBottom: 6 }}>Проверить одну сделку</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input style={INP} placeholder="Номер сделки" value={deal} onChange={e => setDeal(e.target.value)} />
        <button style={BTN} disabled={!deal || busy} onClick={() => run('check')}>{busy === 'check' ? '…' : 'Что будет записано'}</button>
        <button style={BTN} disabled={!deal || busy || !result || !['done', 'nosku'].includes(result.status) || result.written} onClick={() => run('apply')}>{busy === 'apply' ? '…' : 'Записать в эту сделку'}</button>
      </div>
      {error && <div style={{ color: '#c0392b', fontSize: 13, marginTop: 10 }}>{error}</div>}
      {result && (
        <div style={{ marginTop: 12, background: '#f8fafc', borderRadius: 10, padding: 12, fontSize: 13, lineHeight: 1.6 }}>
          <div><b>Сделка {result.dealId}</b> · {STATUS[result.status] || result.status}{result.written ? ' · ✓ записано в Битрикс' : ''}</div>
          {result.status === 'nocode' && <div>В первых сообщениях клиента ({result.messages}) кода нет.{result.chatError ? ` Чат прочитан не полностью: ${result.chatError}` : ''}</div>}
          {result.comment && <pre style={{ whiteSpace: 'pre-wrap', margin: '8px 0 0', fontFamily: 'inherit' }}>{result.comment}</pre>}
          {result.fields && <div style={{ color: '#64748b', marginTop: 6 }}>Описание источника: {result.fields.SOURCE_DESCRIPTION}</div>}
          {result.product?.image && <img src={result.product.image} alt="" style={{ maxWidth: 120, borderRadius: 8, marginTop: 8 }} />}
        </div>
      )}

      {state?.recent?.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#666', marginBottom: 6 }}>Последние сделки</div>
          {state.recent.map(r => (
            <div key={r._id} style={{ fontSize: 12, color: '#555', padding: '3px 0', borderTop: '1px solid #f1f5f9' }}>
              {fmt(r.createdAt)} · сделка {r._id} · {STATUS[r.status] || r.status}{r.code ? ` · ${r.code}` : ''}{r.test ? ' · вручную' : ''}{r.error ? ` · ${r.error}` : ''}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
