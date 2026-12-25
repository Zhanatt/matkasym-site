import { useState } from 'react';
import { adminUploadStock, adminStockBackups, adminRestoreStockBackup } from '../../api';
import { decisionsToPayload } from './StockPreviewDecisions';

// Загрузка остатков: предпросмотр, запись, откат. Общее для Excel на дашборде и посылок
// на странице «Обмен с 1С» — окна к нему в StockUploadParts.jsx.

export const errorText = (err, fallback) => err?.response?.data?.error || err?.response?.data?.message || fallback;
export const when = d => new Date(d).toLocaleString('ru', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Строка 1С: название там повторяется, различаем ещё и по коду */
export const rowKey = i => `${i.code || ''}|${i.name}`;
export const countNames = r => (r?.renamed?.length || 0) + (r?.suspects?.length || 0) + (r?.mismatch?.length || 0);

// «Пропущенные»: карточки, которых нет в выгрузке, — сервер отдаёт их готовым файлом
function saveMissing(base64) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `пропущенные_${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Предпросмотр остатков: пишем только после «Применить».
 * onDone(отчёт) — записано; onLost(текст) — сервер не ответил, и записалось ли, неизвестно.
 */
export function useStockPreview({ onDone, onLost }) {
  const [preview, setPreview]   = useState(null);   // { file, base, feedRun?, data, decisions, error? }
  const [applying, setApplying] = useState(false);

  // feedRun — лист прислала сама 1С, это id её посылки
  // warnings — почему посылку стоит проверить: показываем перед «Применить»
  const open = async ({ file, base, feedRun, warnings }, onProgress) => {
    const r = await adminUploadStock(file, base, onProgress, 'preview');
    setPreview({ file, base, feedRun, warnings, data: r.data, decisions: {} });
  };

  const apply = async () => {
    const { file, base, decisions, feedRun } = preview;
    setApplying(true);
    try {
      const { data } = await adminUploadStock(file, base, null, 'confirm', { ...decisionsToPayload(decisions), feedRun });
      setPreview(null);
      if (data.excelBase64) saveMissing(data.excelBase64);
      onDone({ ...data, newItems: data.newItems || [], renamed: data.renamed || [], renameSuspects: data.renameSuspects || [], nameMismatch: data.nameMismatch || [] });
    } catch (err) {
      const error = errorText(err, '');
      // Сервер отказал — предпросмотр не закрываем: выбранные связи пришлось бы расставлять
      // заново. Без ответа сервера неизвестно, записалось ли, повторять оттуда нельзя.
      if (error) setPreview(s => (s ? { ...s, error } : s));
      else { setPreview(null); onLost('Сайт не ответил. Обновите страницу и проверьте, записались ли остатки.'); }
    } finally { setApplying(false); }
  };

  return { preview, setPreview, applying, open, apply };
}

/** Откат последней загрузки базы по снимку. → текст результата; '' — передумали */
export async function undoLastUpload(base, label) {
  const { data } = await adminStockBackups(30);
  const last = (data || []).find(b => b.base === base && !b.restoredAt);
  if (!last) throw Object.assign(new Error(), { response: { data: { error: `Для базы «${label}» нет загрузки, которую можно откатить` } } });
  const at  = when(last.createdAt);
  const sum = last.summary?.changed != null ? `, изменила ${last.summary.changed} карточек` : '';
  if (!window.confirm(`Откатить загрузку остатков «${label}» от ${at}${last.createdBy?.name ? ` (${last.createdBy.name})` : ''}${sum}?\n\nОстатки, имена и артикулы 1С вернутся как были до неё.`)) return '';
  const r = await adminRestoreStockBackup(last._id);
  return `↩️ Загрузка «${label}» от ${at} откачена — возвращено ${r.data.restored} карточек${r.data.removedCards?.length ? `, удалено пустых новых: ${r.data.removedCards.length}` : ''}`;
}
