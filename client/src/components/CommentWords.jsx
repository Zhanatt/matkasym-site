import { useEffect, useState } from 'react';
import api from '../api';

// «Кодовое слово для комментариев»: человек пишет его под роликом в Instagram — бот отвечает ему в Direct
// про этот товар, а в сделке будет видно, что клиент из комментария и что он хотел. «+» понимается сам, его не добавляем.

const BTN = { padding: '6px 10px', borderRadius: 8, border: '1.5px solid #e0e0e0', background: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#333' };

export default function CommentWords({ product }) {
  const id = product._id;
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState(null);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !id) return;
    api.get(`/admin/comment-bot/words/${id}`)
      .then(r => { setWords(r.data.words); setText(r.data.words.join(', ')); })
      .catch(() => setMsg('Не получилось загрузить. Откройте заново.'));
  }, [open, id]);

  const save = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await api.put(`/admin/comment-bot/words/${id}`, { words: text.split(',') });
      setWords(r.data.words); setText(r.data.words.join(', ')); setMsg('Сохранено');
    } catch (e) { setMsg(e.response?.data?.message || 'Не сохранилось'); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: 8 }}>
      <button type="button" style={{ ...BTN, background: open ? '#1a1a1a' : '#fff', color: open ? '#fff' : '#333', borderColor: open ? '#1a1a1a' : '#e0e0e0' }} onClick={() => setOpen(o => !o)}>
        💬 Кодовое слово{(words ?? product.codeWords)?.length ? ` · ${(words ?? product.codeWords).join(', ')}` : ''}
      </button>
      {open && (
        <div style={{ marginTop: 8, background: '#f8fafc', border: '1.5px solid #e2e8f0', borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: '#555', marginBottom: 8, lineHeight: 1.5 }}>
            Слово, которое просим написать в комментарии под роликом, например название сета. Можно несколько через запятую.
            Большие и маленькие буквы, «ң/н», «ү/у» бот не различает. «+» отдельно добавлять не нужно.
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input value={text} onChange={e => setText(e.target.value)} placeholder="Taza Kiyim, Таза кийим" disabled={words === null}
              style={{ flex: 1, minWidth: 0, padding: '7px 10px', borderRadius: 8, border: '1.5px solid #e0e0e0', fontSize: 13 }} />
            <button type="button" style={BTN} disabled={busy || words === null} onClick={save}>{busy ? '…' : 'Сохранить'}</button>
          </div>
          {msg && <div style={{ fontSize: 12, marginTop: 6, color: msg === 'Сохранено' ? '#2d7a3a' : '#b91c1c' }}>{msg}</div>}
        </div>
      )}
    </div>
  );
}
