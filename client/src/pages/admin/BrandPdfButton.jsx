import { useState, useRef, useEffect } from 'react';
import { adminGetProducts, adminGetSetLayouts } from '../../api/index';
import { printCatalog, fitsCatalog, withModelColors } from './catalogPrint';
import { printKyzmatCatalog } from './kyzmatPrint';
import { brandPdfGroups } from './brandPdfGroups';
import { readyPdfFor, brandReadyPdf, downloadReady } from '../../config/readyCatalogs';

// priceMode — когда кнопку ставят в панель каталога, цену там уже выбирают
// своим переключателем; свой прятаем, чтобы их не было два.
const PRICE_MODE_TO_TYPE = { retail: 'price', wholesale: 'priceWholesale', dealer: 'priceDealer', none: 'none' };

// Производитель — то же правило, что у вкладок MATKASYM / КРОСС ТОВАРЫ в сете
// (makerOf в AdminSets.jsx): явный значок важнее поставщика, привозной — кросс.
function makerOf(p) {
  if (p.productStatus === 'test_sale') return 'test';
  if (p.maker === 'matkasym') return 'matkasym';
  const company = (p.supplier?.company || '').trim();
  if (company || p.isSupplied) return 'cross';
  if (p.maker && p.maker !== 'matkasym') return 'cross';
  return 'matkasym';
}

// Пустая вкладка с заглушкой, пока каталог собирается; null — браузер заблокировал.
function openPrintTab() {
  const win = window.open('', '_blank');
  if (!win) return null;
  try {
    win.document.write('<!doctype html><meta charset="utf-8"><title>Каталог…</title>'
      + '<body style="font:15px system-ui,sans-serif;color:#555;display:flex;align-items:center;'
      + 'justify-content:center;height:90vh">Собираем каталог… Вкладка обновится сама.</body>');
  } catch { /* заглушка не обязательна */ }
  return win;
}

// Понятная причина вместо общей фразы: ответ сервера, обрыв связи или текст ошибки.
function pdfErrorReason(e) {
  const data = e?.response?.data;
  const server = typeof data === 'string' ? '' : (data?.message || data?.error);
  if (server) return `сервер ответил «${server}»`;
  if (e?.response?.status) return `сервер ответил кодом ${e.response.status}`;
  if (e?.code === 'ECONNABORTED') return 'сервер слишком долго не отвечал, попробуйте ещё раз';
  if (e?.message === 'Network Error') return 'нет связи с сервером, проверьте интернет и попробуйте ещё раз';
  return e?.message || String(e || 'неизвестная причина');
}

export default function BrandPdfButton({ brandKey, sets = [], brandLabel = 'Каталог', currency = 'сом', priceMode }) {
  const [loading,   setLoading]   = useState(false);
  const [progress,  setProgress]  = useState(0);
  const [ownType,   setPriceType] = useState('price');
  const priceType = priceMode ? (PRICE_MODE_TO_TYPE[priceMode] || 'price') : ownType;
  const timerRef = useRef(null);
  const [updating, setUpdating] = useState(false); // каталог изменился, ждём новый файл
  // Чьи товары класть в каталог: все, только MATKASYM или только кросс-товары
  const [makerFilter, setMakerFilter] = useState('all');

  // Каталог под встречу: не весь бренд, а отмеченные сеты — например, для
  // строительной компании щиты, фасад, урны и скамейки. null — отмечены все.
  const [picked, setPicked] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef(null);
  // Замороженный сет в общий каталог не идёт: по умолчанию он не отмечен,
  // но поставить галочку вручную можно — для отдельной встречи.
  const isFrozen = key => !!sets.find(s => s.key === key)?.frozen;
  const isPicked = key => (picked ? picked.has(key) : !isFrozen(key));
  const pickedCount = sets.filter(s => isPicked(s.key)).length;

  useEffect(() => {
    if (!pickerOpen) return;
    const close = e => { if (!pickerRef.current?.contains(e.target)) setPickerOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [pickerOpen]);

  const togglePick = key => {
    const next = new Set(sets.filter(s => isPicked(s.key)).map(s => s.key));
    if (next.has(key)) next.delete(key); else next.add(key);
    const byDefault = sets.filter(s => !isFrozen(s.key)).map(s => s.key);
    const same = next.size === byDefault.length && byDefault.every(k => next.has(k));
    setPicked(same ? null : next);
  };

  const handleClick = async () => {
    if (loading) return;
    // Готовый сохранённый файл: один отмеченный сет с розничными ценами или весь бренд с любым типом цены.
    // Сервер сам проверяет, менялись ли данные. Файла ещё нет — собираем в браузере, как раньше.
    // Цены в файлах в сомах, для Казахстана всегда собираем.
    const onlyPicked = picked && picked.size === 1 ? [...picked][0] : null;
    // Готовые файлы собраны по всем товарам — при выборе производителя собираем заново.
    const ready = currency !== 'сом' || makerFilter !== 'all' ? null
      : onlyPicked ? (priceType === 'price' ? readyPdfFor(onlyPicked, brandKey) : null)
      : !picked ? brandReadyPdf(brandKey, priceType) : null;
    // Вкладку под каталог открываем прямо по нажатию: сборка идёт долго, и
    // window.open после неё браузер уже не считает ответом на клик — блокирует,
    // а пользователь видел только «Ошибка при создании PDF».
    let win = ready ? null : openPrintTab();
    if (ready) {
      setLoading(true); setProgress(60);
      const done = await downloadReady(ready, () => setUpdating(true));
      setUpdating(false);
      if (done) {
        setProgress(100);
        setTimeout(() => { setLoading(false); setProgress(0); }, 600);
        return;
      }
      win = openPrintTab();
    }
    const closeTab = () => { if (win && !win.closed) win.close(); };
    setLoading(true);
    setProgress(5);

    timerRef.current = setInterval(() => {
      setProgress(p => p < 88 ? p + (88 - p) * 0.08 : p);
    }, 300);

    try {
      if (!win) throw new Error('Браузер заблокировал новую вкладку с каталогом — разрешите всплывающие окна для этого сайта и нажмите «PDF» ещё раз');
      // brief=1 — иначе сервер отдаёт полные документы со всеми деталями
      // комплектов на девятьсот позиций, и запрос на Render (512 МБ) просто
      // не доезжает: прогресс доходил до 80% и вываливалась «Ошибка при
      // создании PDF». Каталогу из товара нужны только фото, цена, габариты и
      // пара характеристик — ровно то, что в brief.
      const [res, layoutRes] = await Promise.all([
        adminGetProducts({ brand: brandKey, brief: 1, limit: 5000 }),
        adminGetSetLayouts(brandKey).catch(() => ({ data: { layouts: {} } })),
      ]);
      const allProducts = res.data.products || [];
      const layouts = layoutRes.data?.layouts || {};

      // KYZMAT — своя вёрстка (kyzmatPrint.js): разделы сами отбирают товары,
      // палитре красок нужны и позиции без остатка
      const isKyzmat = brandKey === 'matkasym-kyzmat';
      const availableProducts = withModelColors(
        allProducts.filter(isKyzmat ? (p => p.productStatus !== 'kit_part') : fitsCatalog).filter(p => isPicked(p.set))
          .filter(p => makerFilter === 'all' || makerOf(p) === makerFilter),
        allProducts);

      if (picked && picked.size === 0) {
        closeTab();
        alert('Не выбран ни один сет');
        clearInterval(timerRef.current);
        setLoading(false);
        setProgress(0);
        return;
      }

      if (availableProducts.length === 0) {
        closeTab();
        alert(makerFilter !== 'all'
          ? `Нечего выгружать: в отмеченных сетах нет ${makerFilter === 'cross' ? 'кросс-товаров' : 'товаров MATKASYM'} с остатком`
          : 'Нечего выгружать: в каталог идут товары с остатком, детали комплектов в него не входят');
        clearInterval(timerRef.current);
        setLoading(false);
        setProgress(0);
        return;
      }

      // При выборе сетов вручную хвоста нет — в каталог идёт ровно отмеченное.
      const pdfGroups = brandPdfGroups(availableProducts, sets, layouts, { withRest: !picked });

      if (pdfGroups.length === 0) {
        closeTab();
        alert('Нет товаров для выгрузки');
        clearInterval(timerRef.current);
        setLoading(false);
        setProgress(0);
        return;
      }

      const brand = brandKey === 'matkasym-kyzmat' ? 'kyzmat'
                  : brandKey === 'matkasym-shaar' ? 'shaar' : 'home';

      if (isKyzmat) await printKyzmatCatalog(pdfGroups, priceType, { win });
      else await printCatalog(pdfGroups, brandLabel, priceType, brand, currency, { win });

      clearInterval(timerRef.current);
      setProgress(100);
    } catch (e) {
      console.error('Brand PDF error:', e);
      closeTab();
      alert(`Ошибка при создании PDF: ${pdfErrorReason(e)}`);
      clearInterval(timerRef.current);
    } finally {
      setTimeout(() => { setLoading(false); setProgress(0); }, 600);
    }
  };

  return (
    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
      {!priceMode && (
      <select
        value={ownType}
        onChange={e => setPriceType(e.target.value)}
        disabled={loading}
        style={{ padding: '5px 8px', borderRadius: 6, border: '1.5px solid #e0e0e0',
          fontSize: 12, background: '#fff', cursor: 'pointer', outline: 'none' }}
      >
        <option value="price">Розничная</option>
        <option value="priceWholesale">Оптовая</option>
        <option value="priceDealer">Дилерская</option>
        <option value="none">Без цены</option>
      </select>
      )}

      <select
        value={makerFilter}
        onChange={e => setMakerFilter(e.target.value)}
        disabled={loading}
        title="Чьи товары положить в каталог"
        style={{ padding: '5px 8px', borderRadius: 6, border: '1.5px solid #e0e0e0',
          fontSize: 12, background: makerFilter !== 'all' ? '#eef4ff' : '#fff',
          color: makerFilter !== 'all' ? '#1a73e8' : '#333', cursor: 'pointer', outline: 'none' }}
      >
        <option value="all">Все товары</option>
        <option value="matkasym">MATKASYM</option>
        <option value="cross">Кросс товары</option>
      </select>

      {sets.length > 1 && (
        <div ref={pickerRef} style={{ position: 'relative' }}>
          <button
            type="button"
            onClick={() => setPickerOpen(v => !v)}
            disabled={loading}
            title="Какие сеты положить в каталог"
            style={{ padding: '5px 10px', borderRadius: 6, border: '1.5px solid #e0e0e0',
              background: picked ? '#eef4ff' : '#fff', color: picked ? '#1a73e8' : '#333',
              fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            {picked ? `Сеты: ${pickedCount} из ${sets.length}` : 'Все сеты'} ▾
          </button>
          {pickerOpen && (
            <div style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 50,
              background: '#fff', border: '1px solid #e3e6ea', borderRadius: 10,
              boxShadow: '0 10px 30px rgba(0,0,0,.14)', padding: 8, minWidth: 240,
              maxHeight: 360, overflowY: 'auto' }}>
              <div style={{ display: 'flex', gap: 6, padding: '2px 4px 8px', borderBottom: '1px solid #f0f0f0', marginBottom: 4 }}>
                <button type="button" onClick={() => setPicked(null)}
                  style={{ flex: 1, padding: '4px 0', fontSize: 11.5, border: '1px solid #e0e0e0', borderRadius: 6, background: '#fff', cursor: 'pointer' }}>
                  Все
                </button>
                <button type="button" onClick={() => setPicked(new Set())}
                  style={{ flex: 1, padding: '4px 0', fontSize: 11.5, border: '1px solid #e0e0e0', borderRadius: 6, background: '#fff', cursor: 'pointer' }}>
                  Снять все
                </button>
              </div>
              {sets.map(s => (
                <label key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 6px',
                  borderRadius: 6, fontSize: 13, cursor: 'pointer', userSelect: 'none' }}>
                  <input type="checkbox" checked={isPicked(s.key)} onChange={() => togglePick(s.key)} />
                  {s.label || s.key}
                  {s.frozen && <span title="Заморожен: в общий каталог не идёт" style={{ marginLeft: 'auto', fontSize: 11, color: '#0369a1' }}>❄ заморожен</span>}
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      <button
        onClick={handleClick}
        disabled={loading}
        title="Скачает готовый каталог; если отмечено несколько сетов — откроет диалог печати"
        style={{
          position: 'relative', overflow: 'hidden',
          padding: '5px 14px', borderRadius: 6, border: 'none',
          cursor: loading ? 'wait' : 'pointer',
          background: '#1a73e8', color: '#fff',
          fontWeight: 700, fontSize: 12, whiteSpace: 'nowrap', minWidth: 90,
        }}
      >
        {loading && (
          <span style={{
            position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(255,255,255,0.22)',
            width: `${progress}%`,
            transition: 'width 0.25s ease',
            borderRadius: 6,
          }} />
        )}
        <span style={{ position: 'relative', zIndex: 1 }}>
          {updating ? '⏳ обновляем каталог' : loading ? `⏳ ${Math.round(progress)}%` : '📄 PDF'}
        </span>
      </button>
    </div>
  );
}
