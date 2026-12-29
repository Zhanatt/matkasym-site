import { useEffect, useState } from 'react';
import api from '../api';

// «Ссылка для сторис»: короткая ссылка /w/<артикул>?c=<канал> открывает WhatsApp с готовым текстом
// и кодом #H-ST-1234. По коду сайт сам пишет в сделку Битрикса, откуда клиент и про какой товар.
// Отдельная ссылка на каждый канал — чтобы было видно, где нажимают чаще.

const CHANNELS = [
  { key: 'ST',  label: 'Сторис' },
  { key: 'AD',  label: 'Таргет' },
  { key: 'PO',  label: 'Пост' },
  { key: 'TG',  label: 'Telegram' },
  { key: 'BIO', label: 'Шапка профиля' },
];
const PAGE = { 'matkasym-home': 'H', 'matkasym-shaar': 'S', 'matkasym-kyzmat': 'K' };

const BTN = { padding: '6px 10px', borderRadius: 8, border: '1.5px solid #e0e0e0', background: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer', color: '#333' };

export default function StoryLinks({ product }) {
  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState('ky');
  const [copied, setCopied] = useState('');
  const [clicks, setClicks] = useState({});
  const [direct, setDirect] = useState({});
  const sku = String(product.sku || '').trim();

  useEffect(() => {
    if (!open || !sku) return;
    api.get(`/admin/lead-source/clicks/${encodeURIComponent(sku)}`)
      .then(r => setClicks(Object.fromEntries(r.data.map(x => [x.channel, x.clicks]))))
      .catch(() => {});
  }, [open, sku]);

  useEffect(() => {
    if (!open || !sku) return;
    api.get(`/admin/lead-source/direct/${encodeURIComponent(sku)}`, { params: { lang } })
      .then(r => setDirect(Object.fromEntries(r.data.map(x => [x.channel, x.url]))))
      .catch(() => setDirect({}));
  }, [open, sku, lang]);

  if (!sku) {
    return <div style={{ fontSize: 12, color: '#999', marginTop: 8 }}>Ссылка для сторис появится, когда у товара будет артикул (SKU).</div>;
  }

  const page = PAGE[product.brand] || 'H';
  const url = ch => `${window.location.origin}/w/${encodeURIComponent(sku)}?c=${ch.toLowerCase()}${lang === 'ky' ? '' : `&lang=${lang}`}`;
  const copy = (key, text) => navigator.clipboard?.writeText(text).then(() => { setCopied(key); setTimeout(() => setCopied(''), 1500); }).catch(() => {});

  return (
    <div style={{ marginTop: 10 }}>
      <button type="button" style={{ ...BTN, background: open ? '#1a1a1a' : '#fff', color: open ? '#fff' : '#333', borderColor: open ? '#1a1a1a' : '#e0e0e0' }} onClick={() => setOpen(o => !o)}>
        🔗 Ссылка для сторис
      </button>
      {open && (
        <div style={{ marginTop: 8, background: '#f8fafc', border: '1.5px solid #e2e8f0', borderRadius: 10, padding: 12 }}>
          <div style={{ fontSize: 12, color: '#555', marginBottom: 8, lineHeight: 1.5 }}>
            Клиент нажмёт и попадёт в WhatsApp с готовым текстом и кодом. По коду в сделке будет видно, откуда он пришёл и про какой товар пишет.
          </div>
          <div style={{ fontSize: 12, color: '#555', marginBottom: 8, lineHeight: 1.5 }}>
            <b>Ссылка</b> — наша, считает нажатия. В Instagram надпись на стикере можно заменить своей, например «Написать в WhatsApp».<br />
            <b>wa.me</b> — сразу WhatsApp, на стикере видно wa.me. Код тот же, источник в сделку придёт, но нажатия не считаются.
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: '#777' }}>Текст сообщения:</span>
            {[['ky', 'кыргызча'], ['ru', 'по-русски']].map(([k, t]) => (
              <button key={k} type="button" onClick={() => setLang(k)} style={{ ...BTN, padding: '3px 8px', background: lang === k ? '#e0e7ff' : '#fff' }}>{t}</button>
            ))}
          </div>
          {CHANNELS.map(ch => (
            <div key={ch.key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 0', borderTop: '1px solid #eef2f7' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{ch.label}{clicks[ch.key] ? <span style={{ fontWeight: 500, color: '#94a3b8' }}> · нажали {clicks[ch.key]}</span> : null}</div>
                <code style={{ fontSize: 11.5, color: '#475569', wordBreak: 'break-all' }}>#{page}-{ch.key}-{sku}</code>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0 }}>
                <button type="button" style={BTN} onClick={() => copy(ch.key, url(ch.key))}>{copied === ch.key ? '✓ Скопировано' : 'Ссылка'}</button>
                {direct[ch.key] && <button type="button" style={{ ...BTN, color: '#128c4a' }} onClick={() => copy(`wa${ch.key}`, direct[ch.key])}>{copied === `wa${ch.key}` ? '✓ Скопировано' : 'wa.me'}</button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
