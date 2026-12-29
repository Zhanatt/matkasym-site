import { useEffect, useState } from 'react';
import api from '../api';

// Только владелец. Бот кодовых слов из комментариев Instagram (server/lib/commentBot.js).
// Пока выключен, бот только записывает, что бы сделал: в Битриксе ничего не меняется, клиентам ничего не уходит.

const CARD = { background: '#fff', borderRadius: 14, padding: 20, boxShadow: '0 1px 6px rgba(0,0,0,.07)', marginTop: 24 };
const BTN  = { padding: '8px 14px', borderRadius: 9, border: '1.5px solid #e0e0e0', background: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', color: '#444' };
const TA   = { width: '100%', minHeight: 70, padding: '8px 10px', borderRadius: 9, border: '1.5px solid #e0e0e0', fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' };
const fmt = d => d ? new Date(d).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const SOURCE = { comment: 'комментарий', direct: 'Direct', unknown: 'не понял' };
const KIND = { code: 'кодовое слово', plus: '«+»', none: 'без слова', noise: 'мусор', fromComment: 'после комментария' };
const ACTION = { reply: 'ответ в Direct', finish: 'закрыть без сделки', operator: 'оператору' };

export default function CommentBotPanel() {
  const [s, setS] = useState(null);
  const [texts, setTexts] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = () => api.get('/admin/comment-bot/state').then(r => { setS(r.data); setTexts(t => t || { replyText: r.data.replyText, plusText: r.data.plusText }); })
    .catch(e => setError(e.response?.data?.message || 'Не удалось загрузить'));
  useEffect(() => { load(); }, []);

  const post = async (path, body, confirm) => {
    if (confirm && !window.confirm(confirm)) return;
    setError(''); setBusy(path);
    try { await api.post(`/admin/comment-bot/${path}`, body); await load(); }
    catch (e) { setError(e.response?.data?.message || 'Ошибка'); }
    finally { setBusy(''); }
  };

  return (
    <div style={CARD}>
      <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 6 }}>💬 Комментарии Instagram → Битрикс</div>
      <div style={{ fontSize: 13, color: '#666', lineHeight: 1.5, marginBottom: 14 }}>
        Кодовое слово под роликом → бот пишет человеку в Direct про товар. Ответит — сделка «Новое обращение» с пометкой «из комментария» и товаром.
        Не дописались, а слово было — сделка сразу. Без кодового слова комментарий в воронку не попадает. Кодовые слова задаются в карточке товара.
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        {!s ? '…' : !s.hasKey ? <span style={{ fontSize: 13, color: '#c0392b' }}>Нет ключа BITRIX_BOT_WEBHOOK на Render</span>
          : !s.registered ? <button style={BTN} disabled={!!busy} onClick={() => post('register', {}, 'Зарегистрировать бота в Битриксе? Он появится в списке ботов, но на линии сам не встанет.')}>Зарегистрировать бота в Битриксе</button>
          : <>
              <span style={{ fontSize: 13, fontWeight: 700, color: s.live ? '#2d7a3a' : '#c0392b' }}>{s.live ? `Включён с ${fmt(s.liveSince)}` : 'Выключен: только записывает решения'}</span>
              <button style={BTN} disabled={!!busy} onClick={() => post('live', { live: !s.live }, s.live ? null : 'Включить? Бот начнёт отвечать клиентам в Direct и менять сделки.')}>{s.live ? 'Выключить' : 'Включить'}</button>
              <button style={BTN} disabled={!!busy} onClick={() => post('sweep')}>{busy === 'sweep' ? '…' : 'Проверить сейчас'}</button>
            </>}
        {s?.lastRun && <span style={{ fontSize: 12, color: '#999' }}>последний проход {fmt(s.lastRun)}{s.lastError ? ` · ${s.lastError}` : ''}</span>}
      </div>
      {error && <div style={{ fontSize: 13, color: '#b91c1c', marginBottom: 10 }}>{error}</div>}

      {texts && <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
        <label style={{ fontSize: 12, color: '#555' }}>Ответ на кодовое слово ({'{товар}'} и {'{цена}'} подставятся из карточки)
          <textarea style={TA} value={texts.replyText} onChange={e => setTexts({ ...texts, replyText: e.target.value })} /></label>
        <label style={{ fontSize: 12, color: '#555' }}>Ответ на «+»
          <textarea style={TA} value={texts.plusText} onChange={e => setTexts({ ...texts, plusText: e.target.value })} /></label>
        <div><button style={BTN} disabled={!!busy} onClick={() => post('texts', texts)}>Сохранить тексты</button></div>
      </div>}

      {s?.conflicts?.length > 0 && <div style={{ fontSize: 13, color: '#b91c1c', marginBottom: 10 }}>Одно слово у двух карточек: {s.conflicts.map(c => c.word).join(', ')}</div>}
      {s && <div style={{ fontSize: 13, marginBottom: 10 }}>Кодовые слова: {s.words.length ? s.words.map(w => `${w.words.join(', ')} → ${w.name}`).join(' · ') : 'пока ни у одного товара'}</div>}

      {s?.recent?.length > 0 && <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
          <thead><tr style={{ textAlign: 'left', color: '#777' }}>{['Когда', 'Откуда', 'Текст', 'Решение', 'Товар', 'Итог'].map(h => <th key={h} style={{ padding: '6px 4px' }}>{h}</th>)}</tr></thead>
          <tbody>{s.recent.map(r => (
            <tr key={r.chatId} style={{ borderTop: '1px solid #eef2f7', verticalAlign: 'top' }}>
              <td style={{ padding: '6px 4px', whiteSpace: 'nowrap' }}>{fmt(r.at)}</td>
              <td style={{ padding: '6px 4px' }}>{SOURCE[r.source]}</td>
              <td style={{ padding: '6px 4px', maxWidth: 220 }}>{r.text}</td>
              <td style={{ padding: '6px 4px' }}>{KIND[r.kind]} → {ACTION[r.action] || r.action}</td>
              <td style={{ padding: '6px 4px' }}>{r.product || '—'}</td>
              <td style={{ padding: '6px 4px' }}>{r.dry ? 'не включён' : [r.replied && 'написал', r.replyError && `не написал: ${r.replyError}`, r.dealDone && `сделка ${r.dealId}`, r.error].filter(Boolean).join(' · ') || '—'}</td>
            </tr>))}</tbody>
        </table>
      </div>}
    </div>
  );
}
