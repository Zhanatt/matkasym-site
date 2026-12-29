import { useState, useEffect } from 'react';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import LeadSourcePanel from '../../components/LeadSourcePanel';
import CommentBotPanel from '../../components/CommentBotPanel';

// Короткие ссылки для био Instagram: /go/<имя> засчитывает переход и ведёт дальше.
// Здесь видно, сколько людей перешло, и можно поменять, куда ссылка ведёт.

const CARD = { background: '#fff', borderRadius: 14, padding: 20, boxShadow: '0 1px 6px rgba(0,0,0,.07)', marginBottom: 14 };
const L    = { fontSize: 12, fontWeight: 700, color: '#666', display: 'block', marginBottom: 6 };
const INP  = { width: '100%', padding: '9px 12px', borderRadius: 9, border: '1.5px solid #e0e0e0', fontSize: 13, outline: 'none', boxSizing: 'border-box' };
const BTN  = { padding: '8px 16px', borderRadius: 9, border: '1.5px solid #e0e0e0', background: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer', color: '#444' };
const BTN_MAIN = { ...BTN, background: '#1a1a1a', borderColor: '#1a1a1a', color: '#fff' };

const shortUrl = (slug) => `${window.location.origin}/go/${slug}`;

const fmtDate = (d) => d
  ? new Date(d).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : 'ещё не было';

function Stat({ value, label, big }) {
  return (
    <div style={{ textAlign: 'center', minWidth: 70 }}>
      <div style={{ fontSize: big ? 28 : 18, fontWeight: 800, color: big ? '#1a1a1a' : '#555', lineHeight: 1.1 }}>{value}</div>
      <div style={{ fontSize: 11, color: '#999', marginTop: 3 }}>{label}</div>
    </div>
  );
}

export default function AdminLinks() {
  const { user } = useAuth();
  const [links,   setLinks]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState('');
  const [editing, setEditing] = useState(null);   // { _id, title, target }
  const [draft,   setDraft]   = useState(null);   // новая ссылка { slug, title, target }
  const [copied,  setCopied]  = useState('');

  const load = () => {
    api.get('/admin/links')
      .then(r => setLinks(r.data.links || []))
      .catch(e => setError(e.response?.data?.message || 'Не удалось загрузить ссылки'))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const copy = (slug) => {
    navigator.clipboard?.writeText(shortUrl(slug)).then(() => {
      setCopied(slug);
      setTimeout(() => setCopied(''), 1500);
    }).catch(() => {});
  };

  const saveEdit = async () => {
    setError('');
    try {
      await api.patch(`/admin/links/${editing._id}`, { title: editing.title, target: editing.target });
      setEditing(null);
      load();
    } catch (e) {
      setError(e.response?.data?.message || 'Ошибка сохранения');
    }
  };

  const create = async () => {
    setError('');
    try {
      await api.post('/admin/links', draft);
      setDraft(null);
      load();
    } catch (e) {
      setError(e.response?.data?.message || 'Ошибка сохранения');
    }
  };

  const total = links.reduce((s, l) => s + (l.clicks || 0), 0);

  return (
    <div style={{ maxWidth: 860, margin: '0 auto', padding: '28px 0 60px' }}>
      <h1 style={{ margin: '0 0 8px', fontSize: 22, fontWeight: 800 }}>🔗 Ссылки</h1>
      <p style={{ fontSize: 13, color: '#888', margin: '0 0 22px' }}>
        Вставьте короткую ссылку в био Instagram. Человек нажимает — переход засчитывается, и он сразу попадает на нужную страницу.
        {links.length > 0 && <> Всего переходов: <b style={{ color: '#1a1a1a' }}>{total}</b>.</>}
      </p>

      {error && <div style={{ ...CARD, background: '#fdf0ef', color: '#c0392b', fontSize: 13, padding: '12px 16px' }}>{error}</div>}

      {loading ? (
        <div style={{ fontSize: 13, color: '#aaa' }}>Загрузка...</div>
      ) : links.map(l => (
        <div key={l._id} style={CARD}>
          {editing?._id === l._id ? (
            <div>
              <div style={{ marginBottom: 12 }}>
                <label style={L}>Название</label>
                <input style={INP} value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} />
              </div>
              <div style={{ marginBottom: 14 }}>
                <label style={L}>Куда ведёт</label>
                <input style={INP} value={editing.target} placeholder="https://www.instagram.com/…"
                  onChange={e => setEditing({ ...editing, target: e.target.value })} />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button style={BTN_MAIN} onClick={saveEdit}>Сохранить</button>
                <button style={BTN} onClick={() => setEditing(null)}>Отмена</button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 300px', minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 6 }}>{l.title || l.slug}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                  <code style={{ fontSize: 13, background: '#f4f4f4', padding: '4px 8px', borderRadius: 6, wordBreak: 'break-all' }}>
                    {shortUrl(l.slug)}
                  </code>
                  <button style={{ ...BTN, padding: '4px 10px', fontSize: 12 }} onClick={() => copy(l.slug)}>
                    {copied === l.slug ? '✓ Скопировано' : 'Копировать'}
                  </button>
                </div>
                <div style={{ fontSize: 12, color: '#888', wordBreak: 'break-all' }}>
                  ведёт на <a href={l.target} target="_blank" rel="noreferrer" style={{ color: '#2563eb' }}>{l.target}</a>
                </div>
                <div style={{ fontSize: 11, color: '#aaa', marginTop: 4 }}>последний переход: {fmtDate(l.lastClickAt)}</div>
              </div>
              <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                <Stat value={l.clicks} label="всего" big />
                <Stat value={l.week} label="за 7 дней" />
                <Stat value={l.today} label="сегодня" />
              </div>
              <button style={BTN} onClick={() => setEditing({ _id: l._id, title: l.title, target: l.target })}>Изменить</button>
            </div>
          )}
        </div>
      ))}

      {!loading && (draft ? (
        <div style={CARD}>
          <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 12 }}>Новая ссылка</div>
          <div style={{ marginBottom: 12 }}>
            <label style={L}>Название</label>
            <input style={INP} value={draft.title} placeholder="Например: Для дома — @matkasym_home.kg"
              onChange={e => setDraft({ ...draft, title: e.target.value })} />
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={L}>Короткое имя (латиница, без пробелов) — потом не меняется</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 13, color: '#888', whiteSpace: 'nowrap' }}>{window.location.origin}/go/</span>
              <input style={INP} value={draft.slug} placeholder="home"
                onChange={e => setDraft({ ...draft, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} />
            </div>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={L}>Куда ведёт</label>
            <input style={INP} value={draft.target} placeholder="https://www.instagram.com/…"
              onChange={e => setDraft({ ...draft, target: e.target.value })} />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={BTN_MAIN} onClick={create} disabled={!draft.slug || !draft.target}>Добавить</button>
            <button style={BTN} onClick={() => setDraft(null)}>Отмена</button>
          </div>
        </div>
      ) : (
        <button style={BTN} onClick={() => setDraft({ slug: '', title: '', target: '' })}>+ Добавить ссылку</button>
      ))}
      {user?.role === 'owner' && <LeadSourcePanel />}
      {user?.role === 'owner' && <CommentBotPanel />}
    </div>
  );
}
