import { Fragment, useState, useEffect, useRef, useMemo, useCallback, createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import { isTubes, pipesLabel } from '../../utils/tubes';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useFrontmen } from '../../context/FrontmenContext';
import AdminProductModal from './AdminProductModal';
import {
  adminGetFacets, adminGetProducts,
  adminGetBrands, adminAddBrandSet, adminUpdateBrandSet, adminDeleteBrandSet, adminReorderBrandSets, adminSetBrandSetMaker,
  adminGetSetLayout,
  adminGetSetCategories,
  adminSaveSetLayout,
  adminCategoryUsage, adminRenameCategory,
  adminDeleteProduct,
  adminSetProductMaker,
  adminUpdateProduct,
  adminSetBrandSetFrozen,
} from '../../api';
import AdminPdfButton from './AdminPdfButton';

import { readyPdfFor } from '../../config/readyCatalogs';
import BrandPdfButton from './BrandPdfButton';
import { SET_CATEGORY_ORDER } from '../../config/setCategoryOrder';
import BrandAboutButton from './BrandAboutButton';
import TubesPdfButton from './TubesPdfButton';
import './AdminSets.css';
import { canEditCatalog, canExportLalafo } from '../../constants/roles';
import LalafoExportButton from './LalafoExportButton';
import { useLazyItems } from '../../hooks/useLazyItems';
import { cloudinaryOpt } from '../../utils/drive';
import { variantKey, sizeModelKey, variantLabel, variantTitle, variantParts, coverOf } from '../../utils/variantKey';
import { SupplierBadge, StatusBadge, SizeBadge, STATUS_BADGE, MakerPicker, MAKERS, sizesDiffer, sizeText } from '../../components/ProductBadges';

// ── страна учёта ───────────────────────────────────────────────────────────────

// Make-in и Matkasym — Кыргызстан, Q-top — Казахстан (свой склад, свой учёт).
const COUNTRIES = [
  { key: 'KG', label: 'Кыргызстан', flag: '🇰🇬' },
  { key: 'KZ', label: 'Казахстан',  flag: '🇰🇿' },
];
const CountryCtx = createContext({ country: 'KG', setCountry: () => {} });
const useCountry = () => useContext(CountryCtx).country;
const useCountrySwitch = () => useContext(CountryCtx).setCountry;

// ── helpers ────────────────────────────────────────────────────────────────────

// Остаток страны: KG — общий stock (Make-in + Matkasym), KZ — склад Q-top в Казахстане.
// Остатки стран не складываются: у Казахстана свой склад и свой учёт.
const stockOf = (p, country) => country === 'KZ' ? (p.stockByBase?.qtop || 0) : (p.stock || 0);

function getStockInfo(product, country = 'KG') {
  const stock = stockOf(product, country);
  // Для независимых комплектов (SKÅDIS, BOAXEL) показываем "Комплект"
  if (product.isKit && product.kitType === 'independent') {
    return { label: 'Комплект', hasStock: true, color: '#7c3aed', bg: '#f5f3ff' };
  }
  // Для зависимых комплектов с stock=0 показываем "Не хватает деталей"
  if (product.isKit && stock === 0) {
    return { label: 'Не хватает деталей', hasStock: false, color: '#9ca3af', bg: '#f3f4f6', isKitMissing: true };
  }
  if (stock > 0) {
    // Единица у товара своя: краску меряют килограммами, «650 шт.» на её
    // карточке читается как ошибка учёта.
    // Трубы 1С считает метрами — рядом ставим число шестиметровых хлыстов,
    // иначе «19825 м» читается как склад из двадцати тысяч труб.
    const tail = isTubes(product) ? ` · ${pipesLabel(stock)}` : '';
    return { label: `${stock} ${product.unit || 'шт'}.${tail}`, hasStock: true, color: '#2d7a3a', bg: '#e8f5e9' };
  }
  // Флаги «в пути» / «под заказ» ведутся по Кыргызстану — в казахстанском каталоге
  // остаток решает всё сам, иначе товар без остатка выглядел бы доступным.
  if (country !== 'KZ') {
    if (product.inTransit && product.inTransitQty > 0) {
      return { label: `Ожидается ${product.inTransitQty}`, hasStock: true, color: '#1d4ed8', bg: '#dbeafe' };
    }
    if (product.inTransit) {
      return { label: 'В пути', hasStock: true, color: '#1d4ed8', bg: '#dbeafe' };
    }
    if (product.isOnOrder) {
      return { label: 'Под заказ', hasStock: true, color: '#b45309', bg: '#fef3c7' };
    }
    if (product.inStock) {
      return { label: 'Есть', hasStock: true, color: '#2d7a3a', bg: '#e8f5e9' };
    }
  }
  return { label: 'Нет', hasStock: false, color: '#c00', bg: '#fce8e8' };
}

// Доступность товара для группировки "В наличии / Нет в наличии".
// Независимый комплект (SKÅDIS, BOAXEL) всегда доступен ("Комплект"), как и в getStockInfo.
function isProductAvailable(p, country = 'KG') {
  if (p.isKit && p.kitType === 'independent') return true;
  if (country === 'KZ') return stockOf(p, country) > 0;
  return p.stock > 0 || p.inStock || p.isOnOrder || p.inTransit;
}

// ── constants ──────────────────────────────────────────────────────────────────

// У труб свой каталог — прайс-лист по размерам вместо карточек с фото
const TUBES_SET = 'dayar-tutuk';

// Сет услуг выгружается по одному разделу: общий PDF там смысла не имеет,
// покраску и сварку показывают разным людям и в разных разговорах.
// Слева — как категория называется в базе, справа — как она должна называться
// в каталоге: «отдел-сварки» в заголовке PDF читалось бы как служебная пометка.
const SERVICES_SET = 'onuguu-set';

// Весь каталог бренда открывается той же панелью, что и сет: в адресе он стоит
// на месте сета, поэтому ссылку на него можно переслать и открыть заново.
const ALL_SETS = '__all__';

// Потолок дозагрузки. Он взят с запасом на весь каталог бренда: в HOME уже под
// тысячу позиций, и по прежней тысяче хвост каталога молча пропадал бы.
const FULL_LIMIT = 3000;

// Первая порция карточек: столько влезает на экран с запасом, дальше догружаем фоном.
const FIRST_CHUNK = 60;

// Внутри категории трубы идут линейками одного сечения: Ø8, Ø12, 20×10… Список
// длинный и весь на одно лицо, поэтому при смене линейки ставим подзаголовок.
// Толщина стенки трубы: «Толщина стенки: 0.5 мм», иначе последнее число названия
const tubeWall = (p) => {
  const sp = (p?.specs || []).find(x => /толщина стенки/i.test(x?.key || ''))?.value;
  const m = String(sp || '').match(/\d+(?:[.,]\d+)?/) || String(p?.name || '').match(/(\d+(?:[.,]\d+)?)\s*(?:мм)?\s*$/);
  return m ? parseFloat(String(m[1] || m[0]).replace(',', '.')) : 0;
};
const tubeWallLabel = (p) => { const w = tubeWall(p); return w ? `${String(w).replace('.', ',')} мм` : (p?.name || ''); };
// Карточка сечения: «Трубы круглые» + «Ø 12 мм» → «Труба круглая Ø 12 мм»
const TUBE_SINGULAR = { 'трубы круглые': 'Труба круглая', 'трубы квадратные': 'Труба квадратная',
  'трубы прямоугольные': 'Труба прямоугольная', 'трубы овальные': 'Труба овальная' };
const tubeTitle = (p) => `${TUBE_SINGULAR[String(p?.category || '').toLowerCase()] || p?.category || 'Труба'} ${tubeSizeOf(p)}`;

const tubeSizeOf = (p) => {
  const raw = String(p?.dimensions || '').replace(/\s*мм$/i, '').trim();
  // Труба без заполненных габаритов сортируется в конец, и без своей подписи
  // она молча дописывалась к последней линейке: Ф10 стояла под «Ø 32 мм».
  if (!raw) return 'Размер не указан';
  return /^[⌀Ø]/.test(raw) ? `Ø ${raw.replace(/^[⌀Ø]\s*/, '')} мм` : `${raw.replace(/[x*]/g, '×')} мм`;
};

const SET_NAMES = {
  'önügüü-set':      'Onuguu Set',
  'dayar-tütük':     'Dayar Tutuk',
  'achyk-asman':     'Achyk Asman',
  'den-sooluk':      'Den Sooluk',
  'zhashyl-ömür':    'Zhashyl Omur',
  'jenil-ashkana':   'Jenil Ashkana',
  'konok-keldi':     'Konok Keldi',
  'korkom-aiym':     'Korkom Aiym',
  'kosh-keliniz':    'Kosh Keliniz',
  'onoi-sakta':      'Onoi Sakta',
  'baary-oorunda':   'Baary Oorunda',
  'sanarip-tv':      'Sanarip TV',
  'shirin-balalyk':  'Shirin Balalyk',
  'taza-kiym':       'Taza Kiym',
  'uydo-ishtoo':     'Uydo Ishtoo',
  'mazza-seiyl':     'Mazza Seiyl',
  'zhashyl-omur-shaar': 'Zhashyl Omur (Shaar)',
  '0-tashtandy':     '0-Tashtandy',
  'bekem-fasad':     'Bekem Fasad',
  'bilim-kelechek':  'Bilim Kelechek',
  'kooz-koopsuzduk': 'Kooz Koopsuzduk',
  'uzak-koldon':     'Uzak Koldon',
  'samples':         'Obraztsy',
  'small-batch':     'Malaya Partiya',
  'misc':            'Raznoe',
  'equipment':       'Oborudovanie',
  'other':           'Prochee',
};

const EXCLUDE = new Set(['samples', 'small-batch', 'misc', 'equipment', 'other']);

const PROCHIYE = [
  { slug: 'samples',     label: 'Obraztsy' },
  { slug: 'small-batch', label: 'Malaya Partiya' },
  { slug: 'misc',        label: 'Raznoe' },
  { slug: 'equipment',   label: 'Oborudovanie' },
  { slug: 'other',       label: 'Prochee' },
];

const BRAND_META = {
  'matkasym-home':   { label: 'HOME',   accent: '#DC1E24' },
  'matkasym-shaar':  { label: 'SHAAR',  accent: '#3463A3' },
  'matkasym-kyzmat': { label: 'KYZMAT', accent: '#267846' },
};

const SET_SUB_ITEMS = {
  'onuguu-set':  ['Лазер', 'Гибка', 'Сварка', 'Труборез', 'Покраска'],
  'dayar-tutuk': ['Трубопрокат'],
};

// Фронтмены и дизайнеры ведут сеты направления — раскладывать их по каналам
// продаж больше не нужно: кто это, видно по привязанному аккаунту.
const FRONTMAN_COLOR = '#3463A3';


// Порядок карточек внутри конкретной категории. Обычный (без записи здесь) —
// сначала линейки, наверх та, где больше остаток, и лишь внутри линейки размер.
// Для баков и урн остаток порядок не задаёт, поэтому им свои режимы:
//   'size'   — чистое возрастание размера. У баков линейка не значит ничего:
//              «120л», «240л с педалью» и «360л (на колесиках)» разъезжаются по
//              трём разным рядам просто из-за суффикса в названии, и 1100-литровый
//              вставал впереди 120-литрового, потому что его на складе больше.
//   'series' — серия идёт целиком (SW, GW, GWR, KARAKOL, NOVOTEL…), внутри серии
//              по возрастанию, сами серии — по своей меньшей модели. Урны выбирают
//              рядом: сначала смотрят линейку, потом размер внутри неё.
//   массив  — серии в заданном порядке, а не по размеру. Владелец задаёт его
//              руками: G, GW, GWR, SW, KARAKOL, NOVOTEL — порядок каталога,
//              который из названий и габаритов не выводится.
const SORTING_URN_SERIES = [
  // Регулярки не пересекаются, поэтому порядок проверки роли не играет:
  // «урна G2» ловится только первой (у GW и GWR после G идёт буква, не цифра),
  // а «Каракол G3» — только по слову «Каракол».
  { label: 'G',       re: /урна\s+G\d/i },
  { label: 'GW',      re: /урна\s+GW\d?\s/i },
  { label: 'GWR',     re: /урна\s+GWR\d?/i },
  { label: 'SW',      re: /урна\s+SW\d?\s/i },
  { label: 'KARAKOL', re: /каракол|karakol/i },
  { label: 'NOVOTEL', re: /novotel|новотел/i },
];

const SET_CATEGORY_SORT = {
  'dayar-tutuk': {
    'Трубы круглые':       'size',
    'Трубы овальные':      'size',
    'Трубы квадратные':    'size',
    'Трубы прямоугольные': 'size',
  },
  '0-tashtandy': {
    'Пластиковые баки':   'size',
    'Мусорные баки':      'size',
    'Сортировочные урны': SORTING_URN_SERIES,
    'Уличные урны':       'series',
  },
};

function toTitle(slug) {
  return SET_NAMES[slug] || slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function useIsMobile() {
  const [mob, setMob] = useState(() => window.innerWidth < 640);
  useEffect(() => {
    const h = () => setMob(window.innerWidth < 640);
    window.addEventListener('resize', h);
    return () => window.removeEventListener('resize', h);
  }, []);
  return mob;
}

// ── BrandSection ──────────────────────────────────────────────────────────────

// Приведение к виду, в котором сравниваем при поиске: регистр и «ё» мешать не должны
function normSearch(str) {
  return String(str || '').toLowerCase().replace(/ё/g, 'е');
}

// ── Порядок карточек внутри категории ─────────────────────────────────────────
// Одна линейка идёт целиком: сначала все SANIRA, потом все SAKURA, потом ECO —
// и внутри линейки от меньшего размера к большему. Буква в скобках про размер
// не говорит (SANIRA(A) меньше, чем SANIRA(S)), поэтому меряем по `dimensions`.

// Латиница, включая скандинавские буквы: JÄLL, HÖSVANS, SKÅDIS
const LAT_UP = 'A-ZÄÖÜÅÆØÉÈ';
const FAMILY_UPPER_RE = new RegExp(`[${LAT_UP}][${LAT_UP}]{2,}`);
const FAMILY_CAPS_RE  = /[A-ZÄÖÜÅÆØ][a-zäöüåæøéè]{2,}/;

// Линейка модели: «SANIRA», «ECO», «Keremet». Латиницы в названии нет —
// берём название без цифр, чтобы «Плечики 007/1608/6135» держались вместе.
function familyKey(name) {
  const s = String(name || '');
  const up = s.match(FAMILY_UPPER_RE);
  if (up) return up[0];
  const caps = s.match(FAMILY_CAPS_RE);
  if (caps) return caps[0];
  return normSearch(s).replace(/\d+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Размер = произведение чисел из «120×38×89 см». Сравниваем только внутри линейки,
// где формат записи одинаковый, поэтому объёма достаточно.
function sizeRank(dim) {
  const nums = String(dim || '').match(/\d+(?:[.,]\d+)?/g);
  if (!nums) return null;
  return nums.reduce((acc, n) => acc * parseFloat(n.replace(',', '.')), 1);
}

// Ручной порядок поверх автоматического. Модели, которых в списке нет (завели
// после настройки), остаются после перечисленных — в том порядке, в каком их
// поставила автоматика. Пропасть со страницы товар не должен.
// Ручной порядок поверх автоматического. Товара, которого в сохранённом списке
// нет, раньше уходил в конец — и размерный ряд труб начинался заново: Ø8…Ø32, а
// потом снова Ø12…Ø32 из привезённой позже партии. Новинку ставим не в конец, а
// вслед за тем товаром, за которым она идёт в автоматическом порядке: её место
// в ряду известно, переставлять её руками никто не просил.
function applyManualOrder(items, order) {
  if (!order || !order.length) return items;
  const at = new Map(order.map((name, i) => [name, i]));

  // Номер известного товара — из сохранённого списка. Неизвестному даём дробный
  // номер сразу за последним известным: целых номеров между ними нет, поэтому
  // новинка встаёт ровно на своё место, не обгоняя следующий известный товар.
  let anchor = -1, run = 0;
  const rank = items.map(([name]) => {
    if (at.has(name)) { anchor = at.get(name); run = 0; return anchor; }
    run += 1;
    return anchor + run / (run + 1);
  });

  return items
    .map((item, i) => ({ item, rank: rank[i], i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(x => x.item);
}

// Перестановка элемента списка: вынули с позиции from, вставили на to.
function moveItem(list, from, to) {
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x);
  return next;
}

// Стрелки перестановки. Одинаковые на категориях и на карточках, в обоих видах.
// stopPropagation обязателен: и заголовок категории, и карточка товара — сами по
// себе кликабельны (сворачивают список, открывают товар).
// Перетаскивание карточек в режиме правки порядка.
//
// Стрелки на 20+ позициях означали десяток кликов, чтобы увести карточку в конец,
// поэтому порядок правится перетаскиванием. Пока карточка едет за курсором,
// соседи разъезжаются и освобождают ей место — так видно, куда она встанет.
//
// Слоты (rect каждой ячейки) снимаем один раз в начале, в координатах документа:
// сетка во время перетаскивания не перестраивается — двигаются только transform-ы,
// поэтому позиции остаются валидными, а страницу можно спокойно прокручивать.
function useCardDrag(onReorder) {
  const [drag, setDrag] = useState(null);   // { group, from, to, dx, dy, w, h }
  const slots = useRef([]);
  const nodes = useRef(new Map());          // группа → элементы карточек

  const register = useCallback((group, index, el) => {
    if (!nodes.current.has(group)) nodes.current.set(group, []);
    nodes.current.get(group)[index] = el || undefined;
  }, []);

  const start = useCallback((group, index) => (e) => {
    if (e.button) return;                   // правая кнопка порядок не меняет
    const origin = { x: e.clientX, y: e.clientY };
    let started = false;

    const nearest = (x, y) => {
      let best = 0, dist = Infinity;
      slots.current.forEach((r, i) => {
        const d = (x - (r.left + r.width / 2)) ** 2 + (y - (r.top + r.height / 2)) ** 2;
        if (d < dist) { dist = d; best = i; }
      });
      return best;
    };

    let frame = 0;
    const move = (ev) => {
      const dx = ev.clientX - origin.x;
      const dy = ev.clientY - origin.y;
      if (!started) {
        if (Math.hypot(dx, dy) < 6) return;  // дрожание руки — ещё не перетаскивание
        const els = (nodes.current.get(group) || []).filter(Boolean);
        if (els.length < 2) { finish(); return; }
        slots.current = els.map(el => {
          const r = el.getBoundingClientRect();
          return { left: r.left + window.scrollX, top: r.top + window.scrollY, width: r.width, height: r.height };
        });
        started = true;
        const r = slots.current[index];
        setDrag({ group, from: index, to: index, dx, dy, w: r.width, h: r.height });
        return;
      }
      ev.preventDefault();
      // события летят чаще, чем перерисовывается сетка на сотню карточек
      if (frame) return;
      const x = ev.clientX + window.scrollX, y = ev.clientY + window.scrollY;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setDrag(d => (d ? { ...d, dx, dy, to: nearest(x, y) } : d));
      });
    };

    const up = () => {
      setDrag(d => {
        if (d && d.to !== d.from) onReorder(d.group, d.from, d.to);
        return null;
      });
      finish();
    };

    function finish() {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    }

    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, [onReorder]);

  // Смещение ячейки: карточки между исходным и целевым местом сдвигаются на слот.
  const styleFor = (group, index) => {
    if (!drag || drag.group !== group) return null;
    if (index === drag.from) {
      return {
        transform: `translate(${drag.dx}px, ${drag.dy}px) scale(1.04)`,
        zIndex: 30, transition: 'none', animation: 'none',
        boxShadow: '0 18px 40px rgba(0,0,0,.22)', cursor: 'grabbing',
      };
    }
    const { from, to } = drag;
    let shifted = index;
    if (from < to && index > from && index <= to) shifted = index - 1;
    else if (from > to && index >= to && index < from) shifted = index + 1;
    if (shifted === index) return { transition: 'transform .18s ease' };
    const a = slots.current[index], b = slots.current[shifted];
    if (!a || !b) return null;
    return {
      transform: `translate(${b.left - a.left}px, ${b.top - a.top}px)`,
      transition: 'transform .18s ease',
    };
  };

  const target = drag && slots.current[drag.to];
  const ghost = target ? {
    left: target.left - window.scrollX, top: target.top - window.scrollY,
    width: drag.w, height: drag.h,
  } : null;

  return { drag, register, start, styleFor, ghost };
}

function MoveArrows({ onUp, onDown, canUp, canDown, size = 24 }) {
  const btn = on => ({
    width: size, height: size, borderRadius: 6, padding: 0,
    border: '1.5px solid ' + (on ? '#cfd6de' : '#eef0f3'),
    background: '#fff', color: on ? '#3463A3' : '#dde2e7',
    fontSize: size > 22 ? 12 : 10, lineHeight: 1,
    cursor: on ? 'pointer' : 'default',
  });
  const stop = (e, fn, on) => { e.stopPropagation(); if (on) fn(); };
  return (
    <span style={{ display: 'inline-flex', gap: 3 }}>
      <button title="Выше" style={btn(canUp)}
        onClick={e => stop(e, onUp, canUp)}>▲</button>
      <button title="Ниже" style={btn(canDown)}
        onClick={e => stop(e, onDown, canDown)}>▼</button>
    </span>
  );
}

// Имя категории правится на месте. Категория — не справочник, а строка в каждом
// товаре: «переименовать» значит пройтись по всем карточкам с этим именем, и
// делать это удобнее там же, где её видно, — в заголовке секции.
function CategoryName({ name, editable, busy, onRename, style }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft]     = useState(name);

  useEffect(() => { if (!editing) setDraft(name); }, [name, editing]);

  const finish = (ok) => {
    setEditing(false);
    const next = draft.trim();
    if (ok && next && next !== name) onRename(next);
    else setDraft(name);
  };

  if (!editable) return <span style={style}>{name}</span>;

  if (editing) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        onClick={e => e.stopPropagation()}>
        <input
          autoFocus
          value={draft}
          disabled={busy}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter')  { e.preventDefault(); finish(true); }
            if (e.key === 'Escape') { e.preventDefault(); finish(false); }
          }}
          style={{ padding: '4px 8px', border: '1.5px solid #3463A3', borderRadius: 6,
                   fontSize: 13, fontWeight: 700, minWidth: 220, textTransform: 'none' }} />
        <button type="button" title="Переименовать везде" onClick={() => finish(true)} disabled={busy}
          style={{ width: 24, height: 24, borderRadius: 6, border: 'none', cursor: 'pointer',
                   background: '#2d7a3a', color: '#fff', fontSize: 12 }}>✓</button>
        <button type="button" title="Отмена" onClick={() => finish(false)} disabled={busy}
          style={{ width: 24, height: 24, borderRadius: 6, cursor: 'pointer',
                   border: '1.5px solid #e3e7ec', background: '#fff', color: '#6b7684', fontSize: 12 }}>✕</button>
      </span>
    );
  }

  return (
    <span
      onClick={e => { e.stopPropagation(); setEditing(true); }}
      title="Нажмите, чтобы переименовать категорию во всех товарах"
      style={{ ...style, cursor: 'text', borderBottom: '1px dashed #b9c4d2' }}>
      {name}{busy ? ' …' : ''}
    </span>
  );
}

// Последнее число названия — у труб это толщина стенки: «20×10×0,85» → 0.85.
function lastNumber(name) {
  const nums = String(name || '').match(/\d+(?:[.,]\d+)?/g);
  return nums ? parseFloat(nums[nums.length - 1].replace(',', '.')) : null;
}

const natCompare = (a, b) =>
  String(a).localeCompare(String(b), 'ru', { numeric: true, sensitivity: 'base' });

// items — пары [name, variants] из группировки по модели.
// withCategory — для сборной группы «Нет в наличии»: там сначала держим вместе категорию.
function sortModelsInGroup(items, country, withCategory = false, mode = '') {
  const info = items.map(item => {
    const [name, variants] = item;
    const sized = variants.find(v => sizeRank(v.dimensions) != null);
    return {
      item,
      name,
      cat: withCategory ? (variants[0]?.category || 'Прочее') : '',
      family: familyKey(name),
      size: sized ? sizeRank(sized.dimensions) : null,
      stock: Math.max(0, ...variants.map(v => stockOf(v, country))),
    };
  });

  // Линейку двигает наверх самая ходовая позиция в ней — иначе редкий размер
  // утащил бы всю SANIRA в конец категории.
  const famBest = new Map();
  info.forEach(i => {
    const k = `${i.cat}|${i.family}`;
    famBest.set(k, Math.max(famBest.get(k) ?? 0, i.stock));
  });

  // Размеры внутри линейки склеиваем в ступени: ECO 103,5×34×78 и 104×34×78 —
  // это один размер в разном цвете, между собой их сортируем по названию.
  const byFamily = new Map();
  info.forEach(i => {
    const k = `${i.cat}|${i.family}`;
    if (!byFamily.has(k)) byFamily.set(k, []);
    byFamily.get(k).push(i);
  });
  byFamily.forEach(list => {
    let step = 0, base = null;
    list.filter(i => i.size != null).sort((a, b) => a.size - b.size).forEach(i => {
      if (base == null || i.size / base > 1.02) { step += 1; base = i.size; }
      i.step = step;
    });
  });

  // Размер решает всё: линейки и остаток в порядок не вмешиваются.
  // Карточки без размера — в конец, иначе они разорвали бы возрастающий ряд.
  if (mode === 'size') {
    return info.sort((a, b) => {
      if (a.cat !== b.cat) return a.cat.localeCompare(b.cat, 'ru');
      if ((a.size == null) !== (b.size == null)) return a.size == null ? 1 : -1;
      if (a.size != null && a.size !== b.size) return a.size - b.size;
      return natCompare(a.name, b.name);
    }).map(i => i.item);
  }

  // Серии в заданном порядке. Внутри серии — по возрастанию размера.
  // Не попавшее ни в одну серию уходит в конец: выдумывать ему место в чужом
  // ряду нельзя, а прятать нельзя тем более.
  if (Array.isArray(mode)) {
    const seriesOf = name => {
      const i = mode.findIndex(x => x.re.test(name));
      return i < 0 ? mode.length : i;
    };
    return info.sort((a, b) => {
      if (a.cat !== b.cat) return a.cat.localeCompare(b.cat, 'ru');
      const sa = seriesOf(a.name), sb = seriesOf(b.name);
      if (sa !== sb) return sa - sb;
      if ((a.size == null) !== (b.size == null)) return a.size == null ? 1 : -1;
      if (a.size != null && a.size !== b.size) return a.size - b.size;
      // Размер совпал — значит это одно сечение трубы, и различает их только
      // толщина стенки, последнее число в названии. Сравнивать названия целиком
      // нельзя: natCompare читает «0,85» как «0» и «85», и труба 0,85 встаёт
      // после 0,9, потому что 85 больше 9.
      const ta = lastNumber(a.name), tb = lastNumber(b.name);
      if (ta != null && tb != null && ta !== tb) return ta - tb;
      return natCompare(a.name, b.name);
    }).map(i => i.item);
  }

  // Серия целиком, внутри — по возрастанию. Место серии задаёт её самая
  // маленькая модель: так ряды не перемешиваются, а идут от мелких к крупным.
  if (mode === 'series') {
    const famMin = new Map();
    info.forEach(i => {
      if (i.size == null) return;
      const k = `${i.cat}|${i.family}`;
      famMin.set(k, Math.min(famMin.get(k) ?? Infinity, i.size));
    });
    return info.sort((a, b) => {
      if (a.cat !== b.cat) return a.cat.localeCompare(b.cat, 'ru');
      const ka = `${a.cat}|${a.family}`, kb = `${b.cat}|${b.family}`;
      if (ka !== kb) {
        const ma = famMin.get(ka) ?? Infinity, mb = famMin.get(kb) ?? Infinity;
        if (ma !== mb) return ma - mb;
        return natCompare(a.family, b.family);
      }
      if ((a.size == null) !== (b.size == null)) return a.size == null ? 1 : -1;
      if (a.size != null && a.size !== b.size) return a.size - b.size;
      return natCompare(a.name, b.name);
    }).map(i => i.item);
  }

  return info.sort((a, b) => {
    if (a.cat !== b.cat) return a.cat.localeCompare(b.cat, 'ru');
    const ka = `${a.cat}|${a.family}`, kb = `${b.cat}|${b.family}`;
    if (ka !== kb) {
      const byStock = (famBest.get(kb) || 0) - (famBest.get(ka) || 0);
      return byStock || natCompare(a.family, b.family);
    }
    if (a.step && b.step && a.step !== b.step) return a.step - b.step;
    if ((a.size == null) !== (b.size == null)) return a.size == null ? 1 : -1;
    return natCompare(a.name, b.name);
  }).map(i => i.item);
}

function slugify(name) {
  return name.trim().toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function BrandSection({ brandKey, sets, accent, subItems = {}, autoOpenSet, onOpenCatalog, onCloseCatalog, frontmen, productCount = 0, stockStats = null }) {
  const country = useCountry();
  const switchCountry = useCountrySwitch();
  const [editing, setEditing]     = useState(false);
  const [catalogSlug, setCatalog] = useState(() => autoOpenSet || null);
  // KYZMAT: под сетом — его настоящие категории, в порядке страницы сета.
  // Обновляем при открытии направления и после закрытия сета: там могли
  // переименовать категорию или поменять порядок.
  const liveSubs = brandKey === 'matkasym-kyzmat';
  const [setCats, setSetCats] = useState(null);
  useEffect(() => {
    if (!liveSubs || catalogSlug) return;
    adminGetSetCategories(brandKey).then(r => setSetCats(r.data)).catch(() => {});
  }, [brandKey, catalogSlug, liveSubs]);
  // Число своих товаров MATKASYM в каждом сете — для значка CROSS. Нужно всем
  // направлениям, а не только KYZMAT, поэтому грузится отдельно.
  const [ownCounts, setOwnCounts] = useState(null);
  useEffect(() => {
    if (catalogSlug) return;
    adminGetSetCategories(brandKey).then(r => setOwnCounts(r.data)).catch(() => {});
  }, [brandKey, catalogSlug]);
  const subsFor = slug => {
    if (!liveSubs) return subItems[slug] || null;
    if (!setCats) return null;
    const cats = (setCats.sets?.[slug] || []).map(c => c.category);
    if (!cats.length) return null;
    const saved = setCats.order?.[slug] || [];
    const rank = saved.length
      ? Object.fromEntries(saved.map((c, i) => [c, i]))
      : (SET_CATEGORY_ORDER[slug] || {});
    return [...cats].sort((a, b) => {
      if (a === 'Прочее') return 1;
      if (b === 'Прочее') return -1;
      const d = (rank[a] ?? 999) - (rank[b] ?? 999);
      return d || a.localeCompare(b, 'ru');
    });
  };
  const isMobile                  = useIsMobile();

  function handleOpenCatalog(slug) {
    setCatalog(slug);
    onOpenCatalog?.(brandKey, slug);
  }

  function handleCloseCatalog() {
    setCatalog(null);
    onCloseCatalog?.();
  }

  const [customSets,  setCustomSets]  = useState([]);
  const [allBrands,   setAllBrands]   = useState([]);
  const [showBorrow,  setShowBorrow]  = useState(false);
  const [showAddSet,  setShowAddSet]  = useState(false);
  const [newSetName,  setNewSetName]  = useState('');
  const [addingSet,   setAddingSet]   = useState(false);
  const [addSetError, setAddSetError] = useState('');
  const [editingSetKey, setEditingSetKey] = useState(null);
  const [editSetLabel,  setEditSetLabel]  = useState('');

  // Drag and drop state
  const [draggedIdx, setDraggedIdx] = useState(null);
  const [dragOverIdx, setDragOverIdx] = useState(null);
  const [localOrder, setLocalOrder] = useState([]);

  useEffect(() => {
    adminGetBrands().then(r => {
      setAllBrands(r.data || []);
      const brand = r.data.find(b => b.key === brandKey);
      if (brand) setCustomSets(brand.sets || []);
    });
  }, [brandKey]);

  // Сет может стоять сразу у нескольких брендов: карточки у него общие, и
  // правка в одном направлении сразу видна в другом. Здесь — где ещё он есть.
  const sharedWith = useCallback(
    slug => allBrands.filter(b => b.key !== brandKey && (b.sets || []).some(s => s.key === slug)),
    [allBrands, brandKey],
  );

  // Чужие сеты, которых у нас ещё нет, — их и предлагаем подключить.
  const borrowable = useMemo(() => {
    const mine = new Set(customSets.map(s => s.key));
    return allBrands
      .filter(b => b.key !== brandKey && BRAND_META[b.key])
      .flatMap(b => (b.sets || [])
        .filter(s => !mine.has(s.key))
        .map(s => ({ brandKey: b.key, key: s.key, label: s.label || toTitle(s.key) })));
  }, [allBrands, customSets, brandKey]);

  const getFrontmenForSet = slug =>
    frontmen.filter(f =>
      (f.kind || 'frontman') === 'frontman' &&
      f.brand === brandKey && f.sets?.includes(slug)
    );

  // Дизайнеры ведут сеты без привязки к каналу продаж — отдельная колонка справа
  const getDesignersForSet = slug =>
    frontmen.filter(f => f.kind === 'designer' && f.brand === brandKey && f.sets?.includes(slug));
  const DESIGNER_COLOR = '#be185d';

  // Sets come from DB (customSets), sorted by order field
  const allSets = useMemo(() => {
    if (customSets.length === 0) return []; // Show nothing while loading
    const sorted = [...customSets].sort((a, b) => (a.order ?? 999) - (b.order ?? 999)).map(s => s.key);
    // В казахстанском каталоге скрываем сеты, которых на складе Q-top нет:
    // список приходит из фасетов, посчитанных с фильтром по стране.
    if (country === 'KZ') {
      const available = new Set(sets);
      return sorted.filter(k => available.has(k));
    }
    return sorted;
  }, [customSets, country, sets]);

  // During drag, use localOrder for visual feedback
  const displaySets = localOrder.length > 0 ? localOrder : allSets;

  // Сеты в том порядке, в каком они на экране — с их названиями. В PDF каталога
  // уходил customSets как есть, то есть порядок базы: на экране сеты стояли
  // один за другим, а в файле шли вперемешку.
  const orderedSets = useMemo(
    () => allSets.map(k => customSets.find(x => x.key === k)).filter(Boolean),
    [allSets, customSets],
  );

  const handleDragStart = (e, idx) => {
    setDraggedIdx(idx);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e, idx) => {
    e.preventDefault();
    if (draggedIdx !== idx) setDragOverIdx(idx);
  };

  const handleDragLeave = () => {
    setDragOverIdx(null);
  };

  const handleDrop = async (e, idx) => {
    e.preventDefault();
    if (draggedIdx === null || draggedIdx === idx) {
      setDraggedIdx(null);
      setDragOverIdx(null);
      setLocalOrder([]);
      return;
    }
    const currentSets = localOrder.length > 0 ? localOrder : allSets;
    const newOrder = [...currentSets];
    const [moved] = newOrder.splice(draggedIdx, 1);
    newOrder.splice(idx, 0, moved);
    setLocalOrder(newOrder);
    setDraggedIdx(null);
    setDragOverIdx(null);
    try {
      const res = await adminReorderBrandSets(brandKey, newOrder);
      setCustomSets(res.data.sets || []);
      setLocalOrder([]); // Reset after save - allSets will recalculate from customSets
    } catch (e) {
      console.error('Reorder failed:', e);
      setLocalOrder([]); // Reset on error too
    }
  };

  const handleDragEnd = () => {
    setDraggedIdx(null);
    setDragOverIdx(null);
  };

  async function handleAddSet() {
    const name = newSetName.trim();
    if (!name) return;
    const slug = slugify(name);
    setAddingSet(true);
    setAddSetError('');
    try {
      const res = await adminAddBrandSet(brandKey, slug, name);
      setCustomSets(res.data.sets || []);
      setNewSetName('');
      setShowAddSet(false);
    } catch (e) {
      setAddSetError(e?.response?.data?.error || 'Ошибка при добавлении сета');
    } finally { setAddingSet(false); }
  }

  // Тот же сет в другом бренде — это не копия: ключ один, карточки одни,
  // и правка видна сразу с обеих сторон. Здесь только добавляется строка в
  // список сетов бренда, товары никуда не копируются.
  async function handleBorrowSet(item) {
    try {
      const res = await adminAddBrandSet(brandKey, item.key, item.label);
      setCustomSets(res.data.sets || []);
      setAllBrands(prev => prev.map(b => b.key === brandKey ? res.data : b));
      setShowBorrow(false);
    } catch (e) {
      alert(e?.response?.data?.error || 'Не удалось подключить сет');
    }
  }

  async function handleDeleteSet(slug) {
    if (!window.confirm(`Удалить сет «${slug}»?`)) return;
    const res = await adminDeleteBrandSet(brandKey, slug);
    setCustomSets(res.data.sets || []);
  }

  async function handleUpdateSet(slug) {
    if (!editSetLabel.trim()) return;
    try {
      const res = await adminUpdateBrandSet(brandKey, slug, { label: editSetLabel.trim() });
      setCustomSets(res.data.sets || []);
      setEditingSetKey(null);
      setEditSetLabel('');
    } catch (e) {
      alert(e?.response?.data?.error || 'Ошибка при обновлении');
    }
  }

  // Заморозка: сет не печатается в общем PDF-каталоге направления
  async function handleToggleMaker(slug, on) {
    try {
      const res = await adminSetBrandSetMaker(brandKey, slug, on ? 'matkasym' : '');
      setCustomSets(res.data.sets || []);
    } catch (e) {
      alert(e?.response?.data?.error || 'Не удалось изменить отметку');
    }
  }

  async function handleToggleFrozen(slug, frozen) {
    try {
      const res = await adminSetBrandSetFrozen(brandKey, slug, frozen);
      setCustomSets(res.data.sets || []);
    } catch (e) {
      alert(e?.response?.data?.error || 'Не удалось изменить заморозку');
    }
  }

  function startEditSet(slug, currentLabel) {
    setEditingSetKey(slug);
    setEditSetLabel(currentLabel);
  }

  const pad = isMobile ? '20px 16px' : '32px 36px';

  return (
    <div style={{ background: '#fff', borderRadius: 12, padding: pad, boxShadow: '0 1px 4px rgba(0,0,0,.07)' }}>

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 20, flexWrap: 'wrap', gap: 10 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
            {/* Название бренда открывает весь его каталог: раньше товары можно
                было смотреть только по одному сету, а «покажи всё» просили часто. */}
            <button
              onClick={() => handleOpenCatalog(ALL_SETS)}
              title={`Открыть весь каталог ${BRAND_META[brandKey].label}`}
              style={{
                padding: 0, border: 'none', background: 'none', cursor: 'pointer',
                fontSize: isMobile ? 36 : 46, fontWeight: 800, letterSpacing: -1,
                color: '#1c1c1c', lineHeight: 1, fontFamily: 'inherit',
                textDecoration: 'underline', textDecorationStyle: 'dotted',
                textDecorationColor: '#c8cdd4', textUnderlineOffset: 6,
              }}>
              {BRAND_META[brandKey].label}
            </button>
            {productCount > 0 && (
              <div style={{ fontSize: 14, fontWeight: 600, color: '#888' }}>
                {productCount} тов.
              </div>
            )}
            {/* Пунктир под названием на телефоне читается слабо — рядом стоит
                явная кнопка с тем же действием. */}
            <button
              onClick={() => handleOpenCatalog(ALL_SETS)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 5,
                padding: '4px 10px', borderRadius: 20, cursor: 'pointer',
                border: `1px solid ${accent}33`, background: `${accent}14`,
                color: accent, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap',
              }}>
              Весь каталог <span style={{ fontSize: 13, lineHeight: 1 }}>›</span>
            </button>
          </div>
          <div style={{ height: 3, width: 50, background: accent, borderRadius: 2, margin: '8px 0 6px' }} />
          <div style={{ fontSize: 12, color: '#6b8997' }}>
            Линейки <span style={{ fontWeight: 700, color: accent }}>сетов</span>
          </div>

          {/* Счётчик наличия по бренду: позиции (модели) · штуки на складе */}
          {stockStats && (stockStats.inMod > 0 || stockStats.outMod > 0) && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, background: '#f0fdf4',
                border: '1px solid #bbf7d0', borderRadius: 20, padding: '5px 12px' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#16a34a' }} />
                <span style={{ fontSize: 12.5, color: '#5b6572' }}>В наличии</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: '#15803d' }}>{stockStats.inMod} поз</span>
                <span style={{ fontSize: 11, color: '#86b89a' }}>·</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: '#15803d' }}>{stockStats.inUnits.toLocaleString('ru-RU')} шт</span>
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, background: '#fef2f2',
                border: '1px solid #fecaca', borderRadius: 20, padding: '5px 12px' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#dc2626' }} />
                <span style={{ fontSize: 12.5, color: '#5b6572' }}>Нет</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: '#b91c1c' }}>{stockStats.outMod} поз</span>
                <span style={{ fontSize: 11, color: '#e0a0a0' }}>·</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: '#b91c1c' }}>{stockStats.outUnits.toLocaleString('ru-RU')} шт</span>
              </span>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {!editing && (
            <>
              <BrandAboutButton brandKey={brandKey} sets={customSets} brandLabel={BRAND_META[brandKey].label} stockStats={stockStats} country={country} />
              <BrandPdfButton brandKey={brandKey} sets={orderedSets} brandLabel={BRAND_META[brandKey].label} currency={CURRENCY[country] || CURRENCY.KG} />
            </>
          )}
          {editing ? (
            <>
              <button onClick={() => { setShowAddSet(v => !v); setShowBorrow(false); }} style={btn('#f0fff4','#267846')}>+ Сет</button>
              <button onClick={() => { setShowBorrow(v => !v); setShowAddSet(false); }} style={btn('#eef4ff','#1d4ed8')}
                title="Показать здесь сет другого направления — товары общие">↔ Общий сет</button>
              <button onClick={() => { setEditing(false); setShowAddSet(false); setNewSetName(''); }} style={btn(accent,'#fff',true)}>Готово</button>
            </>
          ) : (
            <button onClick={() => setEditing(true)} style={btn('#f5f5f5','#333')}>✏️ Изменить</button>
          )}
        </div>
      </div>

      {/* Add-set form */}
      {editing && showAddSet && (
        <div style={{ marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap',
          background: '#f0fff4', borderRadius: 8, padding: '10px 12px', border: '1px solid #c8ecd4' }}>
          <input
            value={newSetName}
            onChange={e => setNewSetName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleAddSet()}
            placeholder="Название сета"
            autoFocus
            style={{ flex: 1, minWidth: 160, fontSize: 13, border: '1px solid #b2d8c0',
              borderRadius: 6, padding: '6px 10px', outline: 'none' }}
          />
          {newSetName.trim() && (
            <span style={{ fontSize: 11, color: '#888', flexShrink: 0, fontFamily: 'monospace' }}>
              /{slugify(newSetName.trim())}
            </span>
          )}
          <button onClick={handleAddSet} disabled={addingSet || !newSetName.trim()}
            style={btn('#267846','#fff',true)}>
            {addingSet ? '…' : 'Добавить'}
          </button>
          <button onClick={() => { setShowAddSet(false); setNewSetName(''); setAddSetError(''); }}
            style={btn('#f5f5f5','#555')}>Отмена</button>
          {addSetError && (
            <span style={{ fontSize: 11, color: '#c00', width: '100%' }}>{addSetError}</span>
          )}
        </div>
      )}

      {/* Подключение сета другого направления */}
      {editing && showBorrow && (
        <div style={{ marginBottom: 12, background: '#f5f8ff', borderRadius: 8, padding: '10px 12px',
          border: '1px solid #cddcff' }}>
          <div style={{ fontSize: 12, color: '#3b5b8c', marginBottom: 8 }}>
            Сет появится и здесь, и там, где он уже есть. Товары общие: правка карточки видна с обеих сторон.
          </div>
          {borrowable.length === 0 ? (
            <div style={{ fontSize: 12.5, color: '#8a9ab5' }}>Все сеты других направлений уже подключены</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {borrowable.map(item => (
                <button key={`${item.brandKey}:${item.key}`} onClick={() => handleBorrowSet(item)}
                  title={`Подключить «${item.label}» из ${BRAND_META[item.brandKey].label}`}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 10px',
                    borderRadius: 8, border: '1px solid #cddcff', background: '#fff', cursor: 'pointer',
                    fontSize: 12.5, color: '#1c1c1c' }}>
                  {item.label}
                  <span style={{ fontSize: 10.5, fontWeight: 800, color: BRAND_META[item.brandKey].accent }}>
                    {BRAND_META[item.brandKey].label}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Заголовки колонок */}
      {!isMobile && (
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8, paddingLeft: 200 }}>
          {[{ label: 'Фронтмены', color: FRONTMAN_COLOR }, { label: 'Дизайнеры', color: DESIGNER_COLOR }].map(col => (
            <div key={col.label} style={{
              flex: 1,
              textAlign: 'center',
              fontSize: 10,
              fontWeight: 700,
              color: col.color,
              textTransform: 'uppercase',
              letterSpacing: 0.5,
            }}>
              {col.label}
            </div>
          ))}
        </div>
      )}

      {/* Sets list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {displaySets.map((slug, i) => {
          const customSet = customSets.find(cs => cs.key === slug);
          const displayLabel = customSet?.label || toTitle(slug);
          const isEditingThis = editingSetKey === slug;
          const isDragging = draggedIdx === i;
          const isDragOver = dragOverIdx === i;

          return (
          <div key={slug}
            draggable={editing}
            onDragStart={e => handleDragStart(e, i)}
            onDragOver={e => handleDragOver(e, i)}
            onDragLeave={handleDragLeave}
            onDrop={e => handleDrop(e, i)}
            onDragEnd={handleDragEnd}
            style={{
              padding: '8px 10px',
              background: isDragOver ? '#e3f2fd' : (i % 2 === 0 ? '#f8f9fb' : '#fff'),
              borderRadius: 6,
              opacity: isDragging ? 0.5 : 1,
              border: isDragOver ? `2px dashed ${accent}` : '2px solid transparent',
              cursor: editing ? 'grab' : 'default',
              transition: 'all 0.15s',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {editing && (
                <span style={{ color: '#bbb', fontSize: 14, cursor: 'grab', flexShrink: 0 }} title="Перетащить">
                  ≡
                </span>
              )}
              <span style={{ width: 20, textAlign: 'right', fontWeight: 700, fontSize: 12, color: accent, flexShrink: 0 }}>
                {i + 1}
              </span>
              <span style={{ color: '#ccc', fontSize: 13 }}>|</span>

              {editing && isEditingThis ? (
                <div style={{ flex: 1, display: 'flex', gap: 6, alignItems: 'center', maxWidth: 150 }}>
                  <input
                    value={editSetLabel}
                    onChange={e => setEditSetLabel(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && handleUpdateSet(slug)}
                    autoFocus
                    style={{ flex: 1, fontSize: 13, border: '1px solid #ccc', borderRadius: 4, padding: '4px 8px' }}
                  />
                  <button onClick={() => handleUpdateSet(slug)} style={btn('#267846','#fff',true)}>✓</button>
                  <button onClick={() => { setEditingSetKey(null); setEditSetLabel(''); }} style={btn('#f5f5f5','#555')}>✕</button>
                </div>
              ) : (
                <span
                  onClick={() => !editing && handleOpenCatalog(slug)}
                  onDoubleClick={() => editing && customSet && startEditSet(slug, displayLabel)}
                  style={{ fontSize: 13, color: '#1c1c1c', width: isMobile ? 'auto' : 140, flexShrink: 0,
                    cursor: editing ? (customSet ? 'text' : 'default') : 'pointer',
                    textDecoration: editing ? 'none' : 'underline',
                    textDecorationStyle: 'dotted', textDecorationColor: '#bbb',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}
                  title={editing && customSet ? 'Двойной клик для редактирования' : displayLabel}
                >{displayLabel}</span>
              )}

              {/* Сет стоит и в другом направлении — товары у них общие */}
              {!isEditingThis && sharedWith(slug).map(b => (
                <span key={b.key} title={`Тот же сет показан в ${BRAND_META[b.key]?.label || b.label}. Карточки общие`}
                  style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: .3, flexShrink: 0,
                    padding: '1px 5px', borderRadius: 5, whiteSpace: 'nowrap',
                    color: BRAND_META[b.key]?.accent || '#555',
                    background: `${BRAND_META[b.key]?.accent || '#555'}14`,
                    border: `1px solid ${BRAND_META[b.key]?.accent || '#555'}33` }}>
                  ↔ {BRAND_META[b.key]?.label || b.label}
                </span>
              ))}

              {/* Сет своего производства — отмечен руками */}
              {!isEditingThis && customSet?.maker === 'matkasym' && (
                <span title="Сет MATKASYM — собственное производство"
                  style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center',
                    padding: '3px 6px', borderRadius: 5, background: '#fff', border: '1px solid #f3c4cb' }}>
                  <img src="/logos/logo-main.png" alt="MATKASYM" style={{ height: 9, display: 'block' }} />
                </span>
              )}

              {/* В сете нет ни одного своего товара MATKASYM — только привозные */}
              {!isEditingThis && customSet?.maker !== 'matkasym' && ownCounts?.own && ownCounts.own[slug] === 0 && (ownCounts.sets?.[slug] || []).length > 0 && (
                <span title="В сете нет товаров MATKASYM — только кросс-товары"
                  style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: .3, flexShrink: 0,
                    padding: '1px 6px', borderRadius: 5, whiteSpace: 'nowrap',
                    color: '#b45309', background: '#fef3c7', border: '1px solid #fde68a' }}>
                  CROSS
                </span>
              )}

              {!isEditingThis && customSet?.frozen && (
                <span title="Заморожен: в общий PDF-каталог не печатается"
                  style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: .3, flexShrink: 0,
                    padding: '1px 6px', borderRadius: 5, whiteSpace: 'nowrap',
                    color: '#0369a1', background: '#e0f2fe', border: '1px solid #bae6fd' }}>
                  ❄ ЗАМОРОЗКА
                </span>
              )}

              {editing && !isEditingThis && customSet && (
                <button onClick={() => handleToggleMaker(slug, customSet.maker !== 'matkasym')}
                  title={customSet.maker === 'matkasym' ? 'Снять отметку «сет MATKASYM»' : 'Отметить как сет MATKASYM (своё производство)'}
                  style={{ flexShrink: 0, fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 6, cursor: 'pointer',
                    border: '1px solid ' + (customSet.maker === 'matkasym' ? '#f3c4cb' : '#e0e0e0'),
                    background: customSet.maker === 'matkasym' ? '#fdecee' : '#fff', color: customSet.maker === 'matkasym' ? '#b8001b' : '#555' }}>
                  {customSet.maker === 'matkasym' ? '✓ MATKASYM' : '+ MATKASYM'}
                </button>
              )}

              {editing && !isEditingThis && customSet && (
                <button onClick={() => handleToggleFrozen(slug, !customSet.frozen)}
                  title={customSet.frozen ? 'Разморозить: сет снова попадёт в общий PDF-каталог' : 'Заморозить: сет не попадёт в общий PDF-каталог'}
                  style={{ flexShrink: 0, fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 6, cursor: 'pointer',
                    border: '1px solid ' + (customSet.frozen ? '#7dd3fc' : '#e0e0e0'),
                    background: customSet.frozen ? '#e0f2fe' : '#fff', color: customSet.frozen ? '#0369a1' : '#555' }}>
                  {customSet.frozen ? '❄ Разморозить' : '❄ Заморозить'}
                </button>
              )}

              {editing && !isEditingThis && (
                <>
                  <button onClick={() => startEditSet(slug, displayLabel)}
                    title="Редактировать название"
                    style={{ color: '#666', background: 'none', border: 'none',
                      cursor: 'pointer', fontSize: 12, padding: '0 2px', flexShrink: 0, lineHeight: 1 }}>
                    ✏️
                  </button>
                  {/* Delete only for custom sets (not in static list) */}
                  {!sets.includes(slug) && (
                    <button onClick={() => handleDeleteSet(slug)}
                      title="Удалить сет"
                      style={{ color: '#c00', background: 'none', border: 'none',
                        cursor: 'pointer', fontSize: 13, padding: '0 2px', flexShrink: 0, lineHeight: 1 }}>
                      ✕
                    </button>
                  )}
                </>
              )}

              {/* Колонки: кто ведёт сет */}
              {!isMobile && !editing && (
                <div style={{ display: 'flex', flex: 1, marginLeft: 8 }}>
                  <div style={{ flex: 1, display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'center', minHeight: 20 }}>
                    {getFrontmenForSet(slug).map(f => (
                      <span key={f._id} style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: f.color || FRONTMAN_COLOR,
                        background: `${f.color || FRONTMAN_COLOR}15`,
                        padding: '2px 6px',
                        borderRadius: 4,
                        whiteSpace: 'nowrap',
                      }}>
                        {f.name}
                      </span>
                    ))}
                    {getFrontmenForSet(slug).length === 0 && (
                      <span style={{ fontSize: 10, color: '#ddd' }}>—</span>
                    )}
                  </div>

                  {/* Дизайнеры сета */}
                  <div style={{ flex: 1, display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'center', minHeight: 20 }}>
                    {getDesignersForSet(slug).map(d => (
                      <span key={d._id} style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: d.color || DESIGNER_COLOR,
                        background: `${d.color || DESIGNER_COLOR}15`,
                        padding: '2px 6px',
                        borderRadius: 4,
                        whiteSpace: 'nowrap',
                      }}>{d.name}</span>
                    ))}
                    {getDesignersForSet(slug).length === 0 && (
                      <span style={{ fontSize: 10, color: '#ddd' }}>—</span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {subsFor(slug) && (
              <div style={{ paddingLeft: 36, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {subsFor(slug).map(sub => (
                  <div key={sub} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '2px 0' }}>
                    <div style={{ width: 3, height: 13, background: accent, borderRadius: 2, flexShrink: 0 }} />
                    <span style={{ color: '#bbb', fontSize: 11 }}>—</span>
                    <span style={{ fontSize: 12, color: '#555' }}>{sub}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );})}
      </div>

      {catalogSlug && (
        <SetCatalogPanel
          brandKey={brandKey}
          setSlug={catalogSlug}
          // Название сета — то, что задали при правке сетов (ÖNDÜRÜÜ), а не из адреса (onuguu-set)
          titleOverride={catalogSlug === ALL_SETS
            ? `${BRAND_META[brandKey].label} — весь каталог`
            : (customSets.find(cs => cs.key === catalogSlug)?.label || undefined)}
          fetchParams={catalogSlug === ALL_SETS ? { brand: brandKey } : undefined}
          brandSets={catalogSlug === ALL_SETS ? orderedSets : undefined}
          onClose={handleCloseCatalog}
        />
      )}
    </div>
  );
}


// ── SetCatalogPanel ───────────────────────────────────────────────────────────

const RETAIL_BRANDS = new Set(['matkasym-home', 'matkasym-shaar']);
const NO_PHOTO      = '/logos/no-photo.png';

// Обложка карточки с вариантами — coverOf из utils/variantKey (общий с PDF).

// Квадрат цвета вместо фото рисуем только для HEX — так заведены краски. Словом
// в поле «Цвет» («white», «белый») помечены обычные товары, и у них вместо
// заглушки «нет фото» выходил пустой белый квадрат.
const TEXT_COLORS = {
  'black': '#222', 'белый': '#fff', 'белая': '#fff', 'white': '#fff',
  'чёрный': '#222', 'черный': '#222', 'черная': '#222', 'чёрная': '#222',
  'серый': '#999', 'серая': '#999', 'gray': '#999', 'grey': '#999',
  'красный': '#e53935', 'красная': '#e53935', 'red': '#e53935',
  'синий': '#1e88e5', 'синяя': '#1e88e5', 'blue': '#1e88e5',
  'зелёный': '#43a047', 'зеленый': '#43a047', 'зелёная': '#43a047', 'зеленая': '#43a047', 'green': '#43a047',
  'жёлтый': '#fdd835', 'желтый': '#fdd835', 'yellow': '#fdd835',
  'розовый': '#ec407a', 'розовая': '#ec407a', 'pink': '#ec407a',
  'бежевый': '#d4c5a9', 'бежевая': '#d4c5a9', 'beige': '#d4c5a9',
  'коричневый': '#795548', 'коричневая': '#795548', 'brown': '#795548',
  'оранжевый': '#ff9800', 'оранжевая': '#ff9800', 'orange': '#ff9800',
  'фиолетовый': '#7b1fa2', 'фиолетовая': '#7b1fa2', 'purple': '#7b1fa2',
  'бирюзовый': '#00bcd4', 'бирюзовая': '#00bcd4',
  'голубой': '#42a5f5', 'голубая': '#42a5f5',
  'тёмно-серый': '#555', 'темно-серый': '#555', 'антрацит': '#444',
  'светло-серый': '#ccc', 'светло-серая': '#ccc',
  'золотой': '#c9a84c', 'золотая': '#c9a84c',
  'серебристый': '#bbb', 'серебристая': '#bbb',
};
const colorToHex = c => {
  const s = String(c || '').trim();
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return s;
  return TEXT_COLORS[s.toLowerCase()] || null;
};
const isSwatch = c => colorToHex(c) !== null;

// Компонент для отображения изображения или цвета (для красок)
function ProductImage({ product, size = 80, className = '', style = {} }) {
  const hasImage = product.images?.[0];
  const hasColor = isSwatch(product.color);

  if (hasColor && !hasImage) {
    return (
      <div
        className={className}
        style={{
          width: size,
          height: size,
          minWidth: size,
          background: colorToHex(product.color) || product.color,
          borderRadius: 8,
          border: '1px solid rgba(0,0,0,0.1)',
          boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.2)',
          ...style
        }}
        title={product.name}
      />
    );
  }

  const img = cloudinaryOpt(hasImage || NO_PHOTO, size);
  return (
    <img
      src={img}
      alt={product.name}
      className={className}
      style={{ width: size, height: size, objectFit: 'cover', borderRadius: 8, ...style }}
      onError={e => { e.target.src = NO_PHOTO; }}
    />
  );
}

const PRICE_MODES = [
  { key: 'retail',    label: 'Розничная', short: 'Розн.' },
  { key: 'wholesale', label: 'Оптовая',   short: 'Опт.'  },
  { key: 'dealer',    label: 'Дилерская', short: 'Дил.'  },
  { key: 'none',      label: 'Без цен',   short: 'Без'   },
];

function getPrice(product, mode) {
  if (mode === 'retail')    return product.price;
  if (mode === 'wholesale') return product.priceWholesale;
  if (mode === 'dealer')    return product.priceDealer;
  return null;
}
function getPriceLabel(mode) {
  return PRICE_MODES.find(m => m.key === mode)?.label || '';
}
// Валюта страны учёта: Кыргызстан — сом, Казахстан (склад Q-top) — тенге
const CURRENCY = { KG: 'сом', KZ: '₸' };
const fmtPrice = (price, country) =>
  price > 0 ? `${price.toLocaleString('ru')} ${CURRENCY[country] || CURRENCY.KG}` : '—';

// Строки вариантов под карточкой HOME: чем отличается (цвет/размер), остаток
// именно этого варианта и — если цены разные — его цена. Остатки не
// складываем: «12 шт.» на карточке не скажет, есть ли нужный цвет.
// Раздел внизу страницы, куда собраны карточки с отметкой «не в PDF»
const PDF_HIDDEN_GROUP = 'Не в PDF';

// Отметка «не в PDF» на фото карточки. В режиме выбора — кружок-галочка у каждой
// карточки, вне режима — плашка только у отмеченных.
function PdfHideMark({ variants, active }) {
  const hidden = variants.length > 0 && variants.every(v => v.hideInPdf);
  if (!active && !hidden) return null;
  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 3, pointerEvents: 'none',
      background: hidden ? 'rgba(255,255,255,.55)' : 'transparent' }}>
      {active ? (
        <span style={{ position: 'absolute', top: 8, right: 8, width: 26, height: 26, borderRadius: '50%',
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, fontWeight: 800,
          background: hidden ? '#dc2626' : 'rgba(255,255,255,.95)', color: '#fff',
          border: `2px solid ${hidden ? '#dc2626' : '#cbd5e1'}`, boxShadow: '0 1px 4px rgba(0,0,0,.15)' }}>
          {hidden ? '✕' : ''}
        </span>
      ) : null}
      {hidden && (
        <span style={{ position: 'absolute', bottom: 8, left: 8, padding: '3px 8px', borderRadius: 6,
          background: '#dc2626', color: '#fff', fontSize: 10, fontWeight: 700, letterSpacing: .3 }}>
          Не в PDF
        </span>
      )}
    </div>
  );
}

function VariantRows({ variants, allVariants = variants, country, accent, showPrice, priceMode, onOpen }) {
  // Размеры у вариантов разные — плашки на фото нет (SizeBadge), поэтому размер
  // дописываем в строку: «Черная — 103×31×80 см». Если размер уже в подписи
  // («60*90»), второй раз не пишем.
  const withSize = sizesDiffer(allVariants);
  const addSize = (v, label) => {
    if (!withSize || /\d\s*[xх×*]\s*\d/i.test(label)) return label;
    const s = sizeText(v);
    return s ? `${label} — ${s}` : label;
  };
  // одинаковые подписи («60*90» дважды) — дубли; у них показываем артикул, чтобы различать
  const labelOf = v => (/^трубы/i.test(v.category || '') ? tubeWallLabel(v) : addSize(v, variantLabel(v, variants)));
  const labels = variants.map(labelOf);
  const dup = l => labels.filter(x => x === l).length > 1;
  return (
    <div style={{ marginTop: 8, borderTop: '1px solid #f0f0f0', paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 2 }}>
      {variants.map(v => {
        const info = getStockInfo(v, country);
        const swatch = colorToHex(v.color);
        return (
          <div key={v._id}
            onClick={onOpen ? e => { e.stopPropagation(); onOpen(v); } : undefined}
            title={v.name}
            style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 4px', margin: '0 -4px',
              borderRadius: 6, cursor: onOpen ? 'pointer' : undefined, fontSize: 11, lineHeight: 1.25 }}
            onMouseEnter={e => { if (onOpen) e.currentTarget.style.background = '#f5f6f8'; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
          >
            {swatch && <span style={{ width: 9, height: 9, borderRadius: '50%', background: swatch, border: '1px solid #ddd', flexShrink: 0 }} />}
            <span style={{ flex: 1, minWidth: 0, color: '#333', overflow: 'hidden', textOverflow: 'ellipsis',
              // с размером строка длинная — пусть переносится, а не обрезается
              whiteSpace: withSize ? 'normal' : 'nowrap' }}>
              {labelOf(v)}
              {dup(labelOf(v)) && (
                <span style={{ color: '#aaa', marginLeft: 5, fontSize: 10 }}>{v.sku || 'без артикула'}</span>
              )}
            </span>
            {showPrice && (
              <span style={{ fontWeight: 700, color: accent, whiteSpace: 'nowrap' }}>
                {v.priceUndefined ? '—' : fmtPrice(getPrice(v, priceMode), country)}
              </span>
            )}
            <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 4, whiteSpace: 'nowrap',
              background: info.bg, color: info.color }}>{info.label}</span>
          </div>
        );
      })}
    </div>
  );
}

// Вкладки «MATKASYM / IKEA / Китай / TEST» над сеткой HOME. Живут в шапке
// панели, а прокручивается только сетка — поэтому всегда на виду.
const MAKER_TABS = [
  { key: 'matkasym', logo: '/logos/logo-main.png', label: 'MATKASYM' },
  { key: 'cross',    label: 'КРОСС ТОВАРЫ' },
  { key: 'test',     label: 'TEST' },
];

// Значок проставлен у немногих, поэтому без него производителя угадываем:
// привозной товар (IKEA, Китай и т.д.) — КРОСС ТОВАРЫ, свой — MATKASYM.
// Тестовые продажи (test_sale) — отдельно, во вкладке TEST, кто бы их ни делал.
// Явный значок MATKASYM важнее поставщика: товар делаем сами, хоть деталь и с IKEA.
function makerOf(p) {
  if (p.productStatus === 'test_sale') return 'test';
  if (p.maker === 'matkasym') return 'matkasym';
  const company = (p.supplier?.company || '').trim();
  if (company || p.isSupplied) return 'cross';
  if (p.maker && p.maker !== 'matkasym') return 'cross';
  return 'matkasym';
}

function MakerTabs({ value, onChange, counts, accent, mobile = false }) {
  return (
    <div role="tablist" style={{
      display: 'flex', gap: 3, padding: 3, borderRadius: 11, background: '#f1f3f5',
      marginLeft: mobile ? 0 : 'auto', width: mobile ? '100%' : 'auto', boxSizing: 'border-box',
    }}>
      {MAKER_TABS.map(t => {
        const active = value === t.key;
        const n = counts[t.key] || 0;
        return (
          <button key={t.key} role="tab" aria-selected={active} aria-label={t.label}
            onClick={() => onChange(t.key)}
            style={{
              flex: mobile ? 1 : 'none', minWidth: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              height: mobile ? 36 : 32, padding: mobile ? '0 6px' : '0 14px',
              border: 'none', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit',
              background: active ? '#fff' : 'transparent',
              boxShadow: active ? '0 1px 3px rgba(0,0,0,.12)' : 'none',
              outline: active ? `1.5px solid ${accent}` : 'none',
              color: active ? '#111' : '#5b6572',
              fontSize: mobile ? 12.5 : 13, fontWeight: 700, whiteSpace: 'nowrap',
              opacity: n || active ? 1 : 0.45,
              transition: 'background .15s, box-shadow .15s',
            }}>
            {t.logo
              ? <img src={t.logo} alt={t.label} style={{ height: mobile ? 9 : 10, maxWidth: '100%', display: 'block' }} />
              : t.key === 'test'
                ? <span style={{ padding: '1px 6px', borderRadius: 4, background: '#7c3aed', color: '#fff',
                    fontSize: mobile ? 11 : 11.5, fontWeight: 800, letterSpacing: .5 }}>{t.label}</span>
                : <span>{t.label}</span>}
            <span style={{
              fontSize: 11, fontWeight: 700, padding: '1px 6px', borderRadius: 10,
              background: active ? accent : '#e2e6ea', color: active ? '#fff' : '#5b6572',
            }}>{n}</span>
          </button>
        );
      })}
    </div>
  );
}

function SetCatalogPanel({ brandKey, setSlug, onClose, accentOverride, titleOverride, fetchParams, brandSets }) {
  const country     = useCountry();
  const { user }    = useAuth();
  // Порядок и удаление — только владелец, редактор и дизайнер. Сервер проверяет
  // сам (middleware editor), здесь просто не показываем кнопку остальным:
  // складу и закупщику она бы кончилась ошибкой 403.
  const canEdit     = canEditCatalog(user?.role);
  const canLalafo   = canExportLalafo(user);
  const accent      = accentOverride || BRAND_META[brandKey]?.accent || '#555';
  const defaultMode = RETAIL_BRANDS.has(brandKey) ? 'retail' : 'retail';
  const [priceMode, setPriceMode]         = useState(defaultMode);
  const [products,  setProducts]          = useState([]);
  // Производитель ставится всем вариантам карточки сразу — значок у них общий.
  // Выбранное запоминаем: снимок из памяти вкладки и дозагрузка сета, ушедшая
  // до клика, принесли бы старый значок, и карточка вернулась бы во вкладку
  // «КРОСС ТОВАРЫ», хотя в базе уже MATKASYM.
  const makerOverrides = useRef({});
  const withMakers = list => list.map(p => {
    const m = makerOverrides.current[String(p._id)];
    return m === undefined || p.maker === m ? p : { ...p, maker: m };
  });
  const setMaker = async (variants, maker) => {
    const ids = new Set(variants.map(v => String(v._id)));
    try {
      await adminSetProductMaker([...ids], maker);
      ids.forEach(id => { makerOverrides.current[id] = maker; });
      setProducts(prev => prev.map(p => (ids.has(String(p._id)) ? { ...p, maker } : p)));
      try {
        Object.keys(sessionStorage).filter(k => k.startsWith('setCache:')).forEach(k => {
          const list = JSON.parse(sessionStorage.getItem(k) || '[]');
          if (!list.some(p => ids.has(String(p._id)))) return;
          sessionStorage.setItem(k, JSON.stringify(withMakers(list)));
        });
      } catch { /* снимок не обновился — свежая загрузка всё равно поправит */ }
    } catch (err) {
      alert(err.response?.data?.error || 'Не удалось сохранить производителя');
    }
  };
  // Режим «Скрыть из PDF»: нажатие на карточку не открывает её, а ставит или
  // снимает отметку hideInPdf — такие карточки PDF-каталог не печатает.
  // У склеенной карточки отметка ставится всем её вариантам сразу.
  const [pdfHideMode, setPdfHideMode] = useState(false);
  // Отмеченные карточки живут в разделе «Не в PDF» внизу страницы. Пока режим
  // включён, карточка остаётся там, где её нажали, — иначе она уезжала бы из-под
  // пальца, а соседи сдвигались. Здесь — где она стояла до нажатия (id → была ли
  // скрыта); по «Готово» забываем, и карточки расходятся по своим местам.
  const [pdfPlace, setPdfPlace] = useState({});
  const togglePdfHideMode = () => { setPdfPlace({}); setPdfHideMode(m => !m); };
  const toggleHidePdf = async (variants) => {
    const hide = !variants.every(v => v.hideInPdf);
    const ids = new Set(variants.map(v => String(v._id)));
    setPdfPlace(prev => ({
      ...Object.fromEntries(variants.map(v => [String(v._id), Boolean(v.hideInPdf)])),
      ...prev,   // помним самое первое место, а не последнее нажатие
    }));
    setProducts(prev => prev.map(p => (ids.has(String(p._id)) ? { ...p, hideInPdf: hide } : p)));
    try {
      await Promise.all([...ids].map(id => adminUpdateProduct(id, { hideInPdf: hide })));
    } catch (err) {
      setProducts(prev => prev.map(p => (ids.has(String(p._id)) ? { ...p, hideInPdf: !hide } : p)));
      alert(err.response?.data?.error || 'Не удалось сохранить отметку «не в PDF»');
    }
  };
  const [loading,   setLoading]           = useState(true);
  const [loadingMore, setLoadingMore]     = useState(false);   // хвост сета едет фоном
  const scrollRef = useRef(null);
  const [detailProduct, setDetailProduct] = useState(null);
  const [viewMode,  setViewMode]  = useState(() => localStorage.getItem('adminCatalogView') || 'grid');
  // Порядок, заданный руками. Пустой = не настраивали, работает автоматический.
  const [catOrder,  setCatOrder]  = useState([]);      // ['Трубы круглые', ...]
  const [prodOrder, setProdOrder] = useState({});      // { 'Трубы круглые': ['Труба круглая 8×0,5', ...] }
  const [editMode,  setEditMode]  = useState(false);
  const [saving,    setSaving]    = useState(false);
  // Снимок на случай «Отмена»: правки видно сразу на странице, откатывать не с чего.
  const snapshot = useRef(null);
  const [toDelete, setToDelete] = useState(null);   // { name, variants } — ждём подтверждения
  const [deleting, setDeleting] = useState(false);
  const isMobile = useIsMobile();

  const toggleView = () => {
    const next = viewMode === 'grid' ? 'list' : 'grid';
    setViewMode(next);
    localStorage.setItem('adminCatalogView', next);
  };

  // Lock body scroll while panel is open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  // Сет на три сотни позиций едет несколько секунд, и всё это время страница
  // показывала «Загрузка…». Теперь она оживает раньше: сперва прошлый снимок из
  // памяти вкладки, следом первая порция карточек, а остальное дозагружается
  // фоном и просто дорисовывается.
  useEffect(() => {
    let cancelled = false;
    const base     = fetchParams || { set: setSlug };
    // v2 — с тех пор ответ сета считает остаток и цены по базе 1С (setView),
    // и старые снимки показали бы прежние цифры до первого обновления страницы.
    const cacheKey = `setCache:v2:${brandKey}:${setSlug}:${country}:${fetchParams ? JSON.stringify(fetchParams) : ''}`;

    const remember = (list) => {
      try { sessionStorage.setItem(cacheKey, JSON.stringify(list)); }
      catch { /* снимку не хватило места — обойдёмся без него */ }
    };

    setLoadingMore(false);
    let shownFromCache = false;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) { setProducts(withMakers(JSON.parse(cached))); shownFromCache = true; }
    } catch { /* снимок битый — грузим как обычно */ }
    setLoading(!shownFromCache);

    (async () => {
      try {
        const first = await adminGetProducts({ ...base, brief: 1, setView: 1, page: 1, limit: FIRST_CHUNK, country });
        if (cancelled) return;
        const shown = withMakers(first.data.products || []);
        setProducts(shown);
        setLoading(false);

        if ((first.data.total || 0) > shown.length) {
          setLoadingMore(true);
          const full = await adminGetProducts({ ...base, brief: 1, setView: 1, page: 1, limit: FULL_LIMIT, country });
          if (cancelled) return;
          const all = withMakers(full.data.products || []);
          setProducts(all);
          remember(all);
          setLoadingMore(false);
        } else {
          remember(shown);
        }
      } catch {
        if (!cancelled) { setLoading(false); setLoadingMore(false); }
      }
    })();

    return () => { cancelled = true; };
  }, [brandKey, setSlug, country, fetchParams && JSON.stringify(fetchParams)]);

  useEffect(() => {
    adminGetSetLayout(brandKey, setSlug)
      .then(r => { setCatOrder(r.data.categories || []); setProdOrder(r.data.products || {}); })
      .catch(() => { setCatOrder([]); setProdOrder({}); });
    setEditMode(false);
  }, [brandKey, setSlug]);

  // Поиск внутри сета: позиций бывает под сотню и больше, глазами не найти.
  // Ищем по названию, артикулу, цвету, размерам и категории; если слов несколько —
  // совпасть должны все, в любом порядке («люк 600» находит «Люк потолочный 600×600»).
  const [query, setQuery] = useState('');
  const words = useMemo(() => normSearch(query).split(/\s+/).filter(Boolean), [query]);

  // Вкладки по производителю (MATKASYM / IKEA / Китай) — только в HOME: там
  // свои товары вперемешку с привозными. Видны всем сотрудникам.
  const isHomeBrand = brandKey === 'matkasym-home';
  // Варианты одной позиции — одной карточкой со строками снизу: в HOME (цвет,
  // размер) и в KYZMAT (толщина услуги: «Гибка 1–2 мм», «Сварка 3–4 мм»).
  // Трубы не склеиваем — у каждого сечения своя карточка и свой прайс.
  // Трубы склеиваются по сечению (Ø12, 20×10): одна карточка, строки — толщина стенки.
  // В SHAAR склеиваем только размеры одной модели (щиты 50*40 / 60*50 / 90*70), цвета — отдельно.
  const isShaarBrand = brandKey === 'matkasym-shaar';
  const mergesVariants = isHomeBrand || brandKey === 'matkasym-kyzmat' || isShaarBrand;
  const modelKeyOf = p => `${p.category || ''}|${isShaarBrand ? sizeModelKey(p.name) : variantKey(p.name)}`;
  const isTubeItem = p => !isHomeBrand && /^трубы/i.test(p.category || '');
  const mergeable = p => !p.isKit;
  const showMakerTabs = isHomeBrand;
  const [makerTab, setMakerTab] = useState('matkasym');

  // Всё, что показываем: без деталей комплектов и с учётом поиска.
  // От этого списка считаются и группы, и счётчики, и PDF — что на экране, то и в выгрузке.
  const searchedProducts = useMemo(() => {
    const base = products.filter(p => p.productStatus !== 'kit_part' && p.category !== 'kit-part');
    if (!words.length) return base;
    return base.filter(p => {
      const hay = normSearch([p.name, p.fullName, p.sku, p.supplier?.sku, p.color, p.dimensions, p.category]
        .filter(Boolean).join(' '));
      return words.every(w => hay.includes(w));
    });
  }, [products, words]);

  // Ключ карточки: варианты с одним ключом склеиваются в одну карточку (см. models)
  // «Отдельная карточка» (separateCard): размеры модели не склеиваем — в одну
  // карточку идут только товары с тем же name, то есть цвета одного размера.
  const cardKeyOf = (p) => {
    const tubeSize = isTubeItem(p) ? tubeSizeOf(p) : '';
    return !mergesVariants || !mergeable(p) ? p.name
      : isShaarBrand && (isTubeItem(p) || !sizeModelKey(p.name)) ? p.name
      : tubeSize && tubeSize !== 'Размер не указан' ? `${p.category}|tube|${tubeSize}`
      : p.separateCard ? `${p.category || ''}|own|${p.name}`
      : modelKeyOf(p);
  };

  // Режим правки: «Разделить» ставит separateCard всем товарам карточки — каждый
  // размер становится своей карточкой; «Склеить» снимает отметку со всех
  // размеров этой модели, и они снова собираются в одну.
  const toggleSeparate = async (variants) => {
    const separate = !variants.some(v => v.separateCard);
    const modelKeys = new Set(variants.map(modelKeyOf));
    const ids = new Set((separate ? variants : products.filter(p => p.separateCard
      && modelKeys.has(modelKeyOf(p)))).map(p => String(p._id)));
    setProducts(prev => prev.map(p => (ids.has(String(p._id)) ? { ...p, separateCard: separate } : p)));
    try {
      await Promise.all([...ids].map(id => adminUpdateProduct(id, { separateCard: separate })));
    } catch (err) {
      setProducts(prev => prev.map(p => (ids.has(String(p._id)) ? { ...p, separateCard: !separate } : p)));
      alert(err.response?.data?.error || 'Не удалось сохранить отметку «отдельная карточка»');
    }
  };

  // Производитель — общий для всей карточки, чтобы она не разъезжалась по
  // вкладкам: хоть у одного варианта значок MATKASYM — карточка в MATKASYM
  // (значок важнее поставщика), иначе решает первый вариант.
  const makerByCard = useMemo(() => {
    const byKey = {};
    searchedProducts.forEach(p => {
      const key = cardKeyOf(p);
      const m = makerOf(p);
      if (!byKey[key] || (m === 'matkasym' && p.maker === 'matkasym' && byKey[key] !== 'test')) byKey[key] = m;
    });
    return byKey;
  }, [searchedProducts, mergesVariants]);

  // Сколько карточек (моделей) у каждого производителя — для цифр на вкладках
  const makerCounts = useMemo(() => {
    const counts = {};
    Object.values(makerByCard).forEach(m => { counts[m] = (counts[m] || 0) + 1; });
    return counts;
  }, [makerByCard]);

  const shownProducts = useMemo(() => {
    if (!showMakerTabs) return searchedProducts;
    return searchedProducts.filter(p => makerByCard[cardKeyOf(p)] === makerTab);
  }, [searchedProducts, showMakerTabs, makerTab, makerByCard]);

  // Переключили вкладку — к началу списка, иначе остаёмся посреди пустоты
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }); }, [makerTab]);

  // В HOME варианты одной модели (цвет, размер) — одна карточка, даже если
  // цвет вписан в название: «Стул MARIUS 45 белый» и «…черный». Комплекты не
  // склеиваем — у них свой расчёт остатка. В остальных брендах — по name, как было.
  const models = useMemo(() => {
    const grouped = {};
    shownProducts.forEach(p => {
      const key = cardKeyOf(p);
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(p);
    });
    const entries = Object.values(grouped).map(variants => {
      // Первым — вариант в наличии: с него берутся фото и цена карточки
      // сначала то, что в наличии; дальше — по первому числу варианта
      // (толщина 0,5–1 → 1–2 → 2–3, размер 50*80 → 60*90), иначе как пришли
      // Лист «0,5×1000×2000»: сперва формат листа, внутри — толщина
      const sheetKey = part => {
        const n = String(part).match(/\d+(?:[.,]\d+)?/g)?.map(x => parseFloat(x.replace(',', '.'))) || [];
        return n.length === 3 && n[0] < 20 && n[1] >= 100 ? n[1] * 100 + n[0] : null;
      };
      const firstNum = v => {
        if (isTubeItem(v)) return tubeWall(v);
        const part = variantParts(v.name)[0] || '';
        return sheetKey(part) ?? (parseFloat(String(part).replace(',', '.')) || 0);
      };
      const sorted = [...variants].sort((a, b) =>
        (Number(isProductAvailable(b, country)) - Number(isProductAvailable(a, country)))
        || (firstNum(a) - firstNum(b)));
      const names = new Set(sorted.map(v => v.name));
      const title = names.size < 2 ? sorted[0].name
        : isTubeItem(sorted[0]) ? tubeTitle(sorted[0]) : variantTitle(sorted[0].name);
      return [title, sorted];
    });
    // Заголовок — ключ карточки (порядок, удаление), он должен быть уникальным
    const seen = new Set();
    return entries.map(([title, variants]) => {
      const name = seen.has(title) ? variants[0].name : title;
      seen.add(name);
      return [name, variants];
    });
  }, [shownProducts, isHomeBrand, mergesVariants, country]);

  // Все товары склеенной карточки, к которой относится открытый товар, — для
  // списка вариантов в окне товара (переключиться, поправить, удалить дубль)
  const detailSiblings = useMemo(() => {
    if (!detailProduct) return null;
    const id = String(detailProduct._id);
    return models.find(([, vs]) => vs.some(v => String(v._id) === id))?.[1] || null;
  }, [detailProduct, models]);
  // сколько карточек сета отмечено «не в PDF» — видно на кнопке
  const hiddenPdfCount = useMemo(
    () => models.filter(([, vs]) => vs.length && vs.every(v => v.hideInPdf)).length,
    [models]);

  // Счётчик: в наличии / нет в наличии — позиции (модели) и количество (штук на складе)
  const stockSummary = useMemo(() => {
    const shown = shownProducts;
    let inUnits = 0, outUnits = 0;
    shown.forEach(p => {
      if (isProductAvailable(p, country)) inUnits += stockOf(p, country);
      else outUnits += stockOf(p, country);
    });
    const inMod  = models.filter(([, v]) => v.some(x => isProductAvailable(x, country))).length;
    const outMod = models.length - inMod;
    // Единицу в итоге пишем, только если она во всём сете одна. Складывать
    // килограммы краски со штуками сварки в одно число нельзя — «5863 шт»
    // на сете услуг было именно таким сложением.
    const units = new Set(shown.map(p => p.unit || 'шт'));
    const unit  = units.size === 1 ? [...units][0] : null;
    return { inMod, outMod, inUnits, outUnits, unit };
  }, [shownProducts, models]);

  const renderStockStats = (fontSize) => (
    <div style={{ fontSize, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
      <span style={{ color: '#1e7e34', fontWeight: 600, whiteSpace: 'nowrap' }}>
        ● В наличии: {stockSummary.inMod} поз{stockSummary.unit ? ` · ${stockSummary.inUnits} ${stockSummary.unit}` : ''}
      </span>
      <span style={{ color: '#c0392b', fontWeight: 600, whiteSpace: 'nowrap' }}>
        ● Нет в наличии: {stockSummary.outMod} поз{stockSummary.unit ? ` · ${stockSummary.outUnits} ${stockSummary.unit}` : ''}
      </span>
      {loadingMore && (
        <span style={{ color: '#aaa', fontWeight: 500, whiteSpace: 'nowrap' }} title="Считаем по уже загруженным позициям">
          догружаем…
        </span>
      )}
    </div>
  );

  // Универсальная группировка по категориям для ВСЕХ сетов
  const categoryGroups = useMemo(() => {
    if (models.length === 0) return null;
    const groupsMap = {};
    models.forEach(([name, variants]) => {
      const p = variants[0];
      const hasStock = variants.some(v => isProductAvailable(v, country));
      const cat = p.category || 'Прочее';
      const targetGroup = hasStock ? cat : 'Нет в наличии';
      if (!groupsMap[targetGroup]) groupsMap[targetGroup] = [];
      groupsMap[targetGroup].push([name, variants]);
    });
    // Порядок категорий: сначала заданный руками в админке, потом старый
    // захардкоженный (для сетов, которые ещё не переносили), потом алфавит.
    const saved = {};
    catOrder.forEach((c, i) => { saved[c] = i; });
    const customOrder = catOrder.length ? saved : (SET_CATEGORY_ORDER[setSlug] || {});
    const result = Object.entries(groupsMap)
      .filter(([, items]) => items.length > 0)
      .sort((a, b) => {
        if (a[0] === 'Нет в наличии') return 1;
        if (b[0] === 'Нет в наличии') return -1;
        if (a[0] === 'Прочее') return 1;
        if (b[0] === 'Прочее') return -1;
        const orderA = customOrder[a[0]] ?? 999;
        const orderB = customOrder[b[0]] ?? 999;
        if (orderA !== orderB) return orderA - orderB;
        return a[0].localeCompare(b[0], 'ru');
      })
      // Внутри категории — по линейкам и размерам, а не вперемешку по остатку
      .map(([groupName, items]) => [
        groupName,
        applyManualOrder(
          sortModelsInGroup(items, country, groupName === 'Нет в наличии', (SET_CATEGORY_SORT[setSlug] || {})[groupName] || ''),
          prodOrder[groupName],
        ),
      ]);
    // «Нет в наличии» делим по категориям — в том же порядке, что и «В наличии»;
    // категории, которых там нет, идут следом по алфавиту, «Прочее» — последним.
    const rank = new Map();
    result.forEach(([g], i) => { if (g !== 'Нет в наличии') rank.set(g, i); });
    const rankOf = it => {
      const c = it[1][0]?.category || 'Прочее';
      return c === 'Прочее' ? 100000 : (rank.get(c) ?? 50000);
    };
    return result.map(([g, items]) => g !== 'Нет в наличии' ? [g, items] : [g, items
      .map((it, i) => ({ it, i }))
      .sort((a, b) => rankOf(a.it) - rankOf(b.it)
        || (rankOf(a.it) === 50000 ? (a.it[1][0]?.category || '').localeCompare(b.it[1][0]?.category || '', 'ru') : 0)
        || a.i - b.i)
      .map(x => x.it)]);
  }, [models, setSlug, country, catOrder, prodOrder]);

  // Подзаголовок категории внутри «Нет в наличии»: нужен, когда категория сменилась.
  const outCatHead = (items, idx) => {
    const cat = items[idx]?.[1]?.[0]?.category || 'Прочее';
    const prev = idx > 0 ? (items[idx - 1]?.[1]?.[0]?.category || 'Прочее') : null;
    if (cat === prev) return null;
    const count = items.filter(it => (it[1][0]?.category || 'Прочее') === cat).length;
    return { cat, count };
  };

  // Общая переменная для групп — теперь только categoryGroups
  const accordionGroups = categoryGroups;

  // То, что на экране: сверху актуальные карточки, а скрытые из PDF — одним
  // разделом в самом низу, по категориям в том же порядке. PDF, пункты выбора и
  // порядок по-прежнему считаются от accordionGroups — на них раздел не влияет.
  const displayGroups = useMemo(() => {
    if (!accordionGroups) return null;
    const isHidden = ([, vs]) => vs.length > 0
      && vs.every(v => pdfPlace[String(v._id)] ?? Boolean(v.hideInPdf));
    const shown = accordionGroups
      .map(([g, items]) => [g, items.filter(it => !isHidden(it))])
      .filter(([, items]) => items.length > 0);
    const byCat = new Map();
    accordionGroups.forEach(([, items]) => items.filter(isHidden).forEach(it => {
      const cat = it[1][0]?.category || 'Прочее';
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push(it);
    }));
    return byCat.size ? [...shown, [PDF_HIDDEN_GROUP, [...byCat.values()].flat()]] : shown;
  }, [accordionGroups, pdfPlace]);
  // Пункты PDF сета услуг — его настоящие разделы: названия категорий правят
  // на сайте («Услуга сварки»), и вписанный в код список переставал совпадать.
  const servicesPdfChoices = useMemo(
    () => (accordionGroups || []).map(([g]) => g).filter(g => g !== 'Нет в наличии')
      .map(g => ({ category: g, label: g })),
    [accordionGroups]);

  // Перетаскивание карточек. Ссылка на группы — через ref: колбэк живёт дольше
  // одного рендера, а замыкание на accordionGroups устаревало бы после каждого.
  const groupsRef = useRef([]);
  groupsRef.current = { all: accordionGroups || [], shown: displayGroups || [] };
  const reorderProduct = useCallback((cat, from, to) => {
    const namesOf = groups => (groups.find(([name]) => name === cat)?.[1] || []).map(([name]) => name);
    const shown = namesOf(groupsRef.current.shown);
    if (!shown.length) return;
    // Тащат среди видимых карточек; скрытые из PDF остаются в порядке на своих
    // местах, чтобы вернуться туда же, когда отметку снимут.
    const moved = moveItem(shown, from, to);
    const isShown = new Set(shown);
    let i = 0;
    const names = namesOf(groupsRef.current.all).map(n => (isShown.has(n) ? moved[i++] : n));
    setProdOrder(prev => ({ ...prev, [cat]: names }));
  }, []);
  const cardDrag = useCardDrag(reorderProduct);

  // ── Режим правки порядка ────────────────────────────────────────────────
  // Тащим прямо по странице: так видно результат, а не абстрактный список.
  // Порядок правим в состоянии сразу — сетка перестраивается под курсором;
  // на сервер уходит только по «Сохранить».
  const catNames = (accordionGroups || [])
    .map(([n]) => n)
    .filter(n => n !== 'Нет в наличии' && n !== 'Прочее');
  // Категории, которые видно сверху: где скрыто всё, заголовка нет, и стрелки её перешагивают
  const shownCats = (displayGroups || []).map(([n]) => n).filter(n => catNames.includes(n));

  function startEdit() {
    // Снимок — то, что видно сейчас: автоматический порядок становится
    // отправной точкой, иначе первая же перестановка всё перемешала бы.
    const prods = {};
    (accordionGroups || []).forEach(([cat, items]) => { prods[cat] = items.map(([n]) => n); });
    snapshot.current = { cats: catOrder, prods: prodOrder };
    setCatOrder(catNames);
    setProdOrder(prods);
    setEditMode(true);
  }

  function cancelEdit() {
    if (snapshot.current) { setCatOrder(snapshot.current.cats); setProdOrder(snapshot.current.prods); }
    snapshot.current = null;
    setEditMode(false);
  }

  async function saveEdit() {
    setSaving(true);
    try {
      const r = await adminSaveSetLayout(brandKey, setSlug, catOrder, prodOrder);
      setCatOrder(r.data.categories || catOrder);
      setProdOrder(r.data.products || prodOrder);
      snapshot.current = null;
      setEditMode(false);
    } catch (e) {
      alert('Не удалось сохранить порядок: ' + (e.response?.data?.message || e.message));
    } finally { setSaving(false); }
  }

  // Сохранённый порядок со временем отстаёт от каталога: партию труб завезли
  // позже, в списке её нет, и ряд ломается. Сброс возвращает автоматический
  // порядок — по категориям и размерам, — чтобы не разбирать список руками.
  async function resetEdit() {
    if (!confirm('Вернуть автоматический порядок? Расстановка, сделанная руками, пропадёт.')) return;
    setSaving(true);
    try {
      await adminSaveSetLayout(brandKey, setSlug, [], {});
      setCatOrder([]);
      setProdOrder({});
      snapshot.current = null;
      setEditMode(false);
    } catch (e) {
      alert('Не удалось сбросить порядок: ' + (e.response?.data?.message || e.message));
    } finally { setSaving(false); }
  }

  // Категорию двигаем стрелками: их в сете единицы, и тащить целую секцию
  // мимо десятков карточек неудобно. Сами карточки — перетаскиванием.
  const moveCategory = (name, dir) => {
    const from = catOrder.indexOf(name);
    let to     = from + dir;
    while (catOrder[to] !== undefined && !shownCats.includes(catOrder[to])) to += dir;
    if (from < 0 || to < 0 || to >= catOrder.length) return;
    setCatOrder(moveItem(catOrder, from, to));
  };

  // Переименование категории. Порядок стрелками — настройка этой страницы, а
  // переименование трогает сами товары, и не только те, что на экране: имя
  // может стоять у карточек других сетов. Поэтому сначала показываем, где оно
  // используется, и только потом меняем.
  const [renamingCat, setRenamingCat] = useState(null);

  async function renameCategory(from, to) {
    const next = String(to || '').trim();
    if (!next || next === from || renamingCat) return;

    let usage = null;
    try { usage = (await adminCategoryUsage(from)).data; } catch { /* спросим без цифр */ }
    const places = usage?.places || [];
    const here   = places.filter(x => x.brand === brandKey && x.set === setSlug)
                         .reduce((n, x) => n + x.count, 0);
    const others = places.filter(x => !(x.brand === brandKey && x.set === setSlug));
    const lines = [`Переименовать категорию «${from}» → «${next}»?`, ''];
    if (usage) {
      lines.push(`Изменится у ${usage.total} товаров: ${here} в этом сете` +
        (others.length ? `, ${usage.total - here} в других (${others.slice(0, 4).map(x => toTitle(x.set || '—')).join(', ')}${others.length > 4 ? '…' : ''})` : ''));
      lines.push('', 'Имя категории хранится в каждом товаре — поменяется у всех сразу.');
    }
    if (!window.confirm(lines.join('\n'))) return;

    setRenamingCat(from);
    try {
      await adminRenameCategory(from, next);
      // Локально переписываем то же самое, чтобы страница не перезагружалась:
      // товары, порядок категорий и порядок карточек внутри них.
      setProducts(prev => prev.map(p => (p.category === from ? { ...p, category: next } : p)));
      setCatOrder(prev => [...new Set(prev.map(c => (c === from ? next : c)))]);
      setProdOrder(prev => {
        const out = {};
        Object.entries(prev || {}).forEach(([cat, names]) => {
          const key = cat === from ? next : cat;
          out[key] = [...(out[key] || []), ...names.filter(n => !(out[key] || []).includes(n))];
        });
        return out;
      });
      setOpenGroups(prev => {
        if (!prev || !(from in prev)) return prev;
        const { [from]: was, ...rest } = prev;
        return { ...rest, [next]: was };
      });
    } catch (e) {
      alert('Не удалось переименовать: ' + (e.response?.data?.error || e.message));
    } finally { setRenamingCat(null); }
  }

  // Удаление товара из каталога. Карточка на витрине — это модель, у неё может
  // быть несколько вариантов (цвета) с разными id, поэтому сносим все: иначе
  // карточка осталась бы на месте, но с урезанным набором.
  async function confirmDelete() {
    if (!toDelete) return;
    setDeleting(true);
    try {
      for (const v of toDelete.variants) await adminDeleteProduct(v._id);
      const gone = new Set(toDelete.variants.map(v => String(v._id)));
      setProducts(prev => prev.filter(p => !gone.has(String(p._id))));
      setToDelete(null);
    } catch (e) {
      alert('Не удалось удалить: ' + (e.response?.data?.error || e.response?.data?.message || e.message));
    } finally { setDeleting(false); }
  }



  const [openGroups, setOpenGroups] = useState({});

  // Ссылка «Посмотреть на сайте» из «Правок сайта» ведёт сразу к нужному месту:
  // ?cat=<категория>[,<ещё>] — к разделам, ?focus=<id>[,<id>…] — к карточкам товаров.
  // Подсвечиваем все сразу и по очереди прокручиваем к каждому; плашка внизу — листать вручную.
  const [jumpParams] = useSearchParams();
  const jumpCat = jumpParams.get('cat');
  const jumpFocus = jumpParams.get('focus');
  const [jumpEls, setJumpEls] = useState([]);
  const [jumpIdx, setJumpIdx] = useState(0);
  const jumpedRef = useRef('');
  useEffect(() => {
    const key = `${jumpCat}|${jumpFocus}`;
    if ((!jumpCat && !jumpFocus) || jumpedRef.current === key || !products.length) return;
    const ids = (jumpFocus || '').split(',').map(x => x.trim()).filter(Boolean);
    const cats = (jumpCat || '').split(',').map(x => x.trim()).filter(Boolean);
    // в списке разделы свёрнуты — раскрыть те, где нужные товары
    const open = new Set([...cats, ...ids.map(id => products.find(p => String(p._id) === id)?.category).filter(Boolean)]);
    if (open.size) setOpenGroups(prev => ({ ...prev, ...Object.fromEntries([...open].map(c => [c, true])) }));
    let tries = 0;
    const t = setInterval(() => {
      const found = [
        ...ids.map(id => document.querySelector(`[data-product-ids~="${CSS.escape(id)}"]`)),
        ...cats.map(c => document.querySelector(`[data-category="${CSS.escape(c)}"]`)),
      ].filter(Boolean);
      const uniq = [...new Set(found)];
      if (uniq.length >= ids.length + cats.length || ++tries > 25) {
        clearInterval(t);
        jumpedRef.current = key;
        if (!uniq.length) return;
        uniq.forEach(el => { el.style.transition = 'box-shadow .3s'; el.style.boxShadow = '0 0 0 3px #e10523, 0 0 24px rgba(225,5,35,.3)'; });
        setJumpEls(uniq); setJumpIdx(0);
      }
    }, 200);
    return () => clearInterval(t);
  }, [jumpCat, jumpFocus, products.length]);
  // Прокрутка к текущему; автоматически по очереди, пока человек не нажал сам
  const jumpAuto = useRef(true);
  useEffect(() => {
    const el = jumpEls[jumpIdx];
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (!jumpAuto.current || jumpIdx >= jumpEls.length - 1) return;
    const t = setTimeout(() => setJumpIdx(i => i + 1), 2500);
    return () => clearTimeout(t);
  }, [jumpEls, jumpIdx]);
  const jumpClose = () => { jumpEls.forEach(el => { el.style.boxShadow = ''; }); setJumpEls([]); };
  const jumpGo = d => { jumpAuto.current = false; setJumpIdx(i => (i + d + jumpEls.length) % jumpEls.length); };

  // Разделение на товары в наличии и без
  // "В наличии" = stock > 0 ИЛИ inStock ИЛИ isOnOrder ИЛИ inTransit
  const { inStockModels, outOfStockModels } = useMemo(() => {
    const inStock = [];
    const outOfStock = [];
    models.forEach(([name, variants]) => {
      const p = variants[0];
      const isAvailable = isProductAvailable(p, country);
      if (isAvailable) {
        inStock.push([name, variants]);
      } else {
        outOfStock.push([name, variants]);
      }
    });
    return {
      inStockModels:    sortModelsInGroup(inStock, country, true),
      outOfStockModels: sortModelsInGroup(outOfStock, country, true),
    };
  }, [models, country]);

  const { visible, sentinelRef, hasMore } = useLazyItems(inStockModels, 24, scrollRef.current);

  const priceLabel = getPriceLabel(priceMode);

  // Сет, за который отвечает одна база 1С: карточки в нём показывают её остаток
  // и её прайс, а не сумму по Кыргызстану. Подписываем — иначе одни и те же
  // стеллажи в Baary Oorunda и Onoy Sakta выглядят расхождением в учёте.
  const viewBaseLabel = useMemo(
    () => products.find(p => p._setView)?._setView?.baseLabel || '',
    [products],
  );

  // On desktop — full screen (covers sidebar too); on mobile — full screen
  const panelStyle = {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
    background: '#f7f8fa', zIndex: 1500,
    display: 'flex', flexDirection: 'column',
  };

  return createPortal(
    <>
      {/* «Правки сайта»: изменённые элементы — сколько их и листать по очереди */}
      {jumpEls.length > 0 && (
        <div style={{
          position: 'fixed', left: '50%', bottom: 18, transform: 'translateX(-50%)', zIndex: 1600,
          background: '#1c1c1c', color: '#fff', borderRadius: 999, padding: '6px 8px 6px 16px',
          display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, boxShadow: '0 8px 24px rgba(0,0,0,.25)',
        }}>
          <span>Изменено: {jumpEls.length}{jumpEls.length > 1 ? ` · ${jumpIdx + 1} из ${jumpEls.length}` : ''}</span>
          {jumpEls.length > 1 && <>
            <button onClick={() => jumpGo(-1)} style={{ border: 'none', background: '#333', color: '#fff', borderRadius: 999, width: 28, height: 28, cursor: 'pointer' }}>◀</button>
            <button onClick={() => jumpGo(1)} style={{ border: 'none', background: '#333', color: '#fff', borderRadius: 999, width: 28, height: 28, cursor: 'pointer' }}>▶</button>
          </>}
          <button onClick={jumpClose} title="Убрать подсветку" style={{ border: 'none', background: 'transparent', color: '#aaa', fontSize: 18, cursor: 'pointer', padding: '0 6px' }}>×</button>
        </div>
      )}
      {/* Mobile-only backdrop tap-to-close */}
      {isMobile && (
        <div onClick={onClose}
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,.35)', zIndex: 1499 }} />
      )}

      <div style={panelStyle}>

        {/* Header */}
        <div style={{
          background: '#fff',
          borderBottom: '1px solid #eee',
          flexShrink: 0,
          position: 'relative',
          zIndex: 10,
        }}>
          {/* Row 1: Back, Title, Stats, Price toggle, View toggle */}
          <div style={{
            padding: isMobile ? '10px 12px' : '0 20px',
            height: isMobile ? 'auto' : 56,
            display: 'flex',
            alignItems: 'center',
            gap: isMobile ? 8 : 12,
          }}>
            <button onClick={onClose}
              style={{
                background: isMobile ? '#f5f5f5' : 'none',
                border: 'none',
                cursor: 'pointer',
                fontSize: isMobile ? 18 : 22,
                color: '#555',
                padding: isMobile ? '8px 10px' : '0 4px',
                flexShrink: 0,
                lineHeight: 1,
                borderRadius: isMobile ? 8 : 0,
              }}>
              ←
            </button>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{
                fontWeight: 800,
                fontSize: isMobile ? 16 : 18,
                color: '#111',
                lineHeight: 1.2,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}>
                {titleOverride || toTitle(setSlug)}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 2 }}>
                {BRAND_META[brandKey]?.label && (
                  <span style={{ fontSize: 11, color: accent, fontWeight: 600 }}>
                    {BRAND_META[brandKey].label}
                  </span>
                )}
                {viewBaseLabel && (
                  <span title={`Остатки и цены в этом сете — из базы ${viewBaseLabel}`}
                    style={{ fontSize: 10.5, fontWeight: 700, color: '#3f5b8b', background: '#eef3fb',
                      border: '1px solid #d6e2f4', borderRadius: 5, padding: '1px 6px' }}>
                    📦 {viewBaseLabel}
                  </span>
                )}
                {/* Каталог другой страны — иначе пустой сет выглядит поломкой */}
                {country !== 'KG' && (
                  <button onClick={() => switchCountry('KG')} title="Вернуться к каталогу Кыргызстана"
                    style={{ fontSize: 10.5, fontWeight: 700, color: '#8a6d1f', background: '#fff6e0',
                      border: '1px solid #f0dca8', borderRadius: 5, padding: '1px 6px', cursor: 'pointer' }}>
                    🇰🇿 каталог Казахстана
                  </button>
                )}
              </div>
            </div>

            {/* Stats inline - hide on mobile */}
            {!loading && !isMobile && (
              <div style={{ flexShrink: 0 }}>
                {renderStockStats(11)}
              </div>
            )}

            {/* Price toggle */}
            <div style={{ display: 'flex', gap: 0, background: '#f5f5f5', borderRadius: 8, padding: 3, flexShrink: 0 }}>
              {PRICE_MODES.map(m => (
                <button key={m.key} onClick={() => setPriceMode(m.key)} style={{
                  padding: isMobile ? '5px 8px' : '4px 10px',
                  borderRadius: 6,
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: isMobile ? 10 : 11,
                  fontWeight: 600,
                  background: priceMode === m.key ? accent : 'transparent',
                  color: priceMode === m.key ? '#fff' : '#888',
                }}>{m.short}</button>
              ))}
            </div>

            {/* View toggle */}
            <button onClick={toggleView} title={viewMode === 'grid' ? 'Список' : 'Сетка'} style={{
              padding: isMobile ? '6px 10px' : '5px 10px',
              borderRadius: 6,
              border: '1.5px solid #e0e0e0',
              background: '#fff',
              cursor: 'pointer',
              fontSize: isMobile ? 14 : 16,
              color: '#555',
              lineHeight: 1,
              flexShrink: 0,
            }}>
              {viewMode === 'grid' ? '☰' : '⊞'}
            </button>

            {!isMobile && canLalafo && (
              <LalafoExportButton brand={brandKey} set={setSlug} />
            )}

            {/* Какие карточки не печатать в PDF-каталоге — выбирают прямо на сетке */}
            {canEdit && !editMode && (
              <button onClick={togglePdfHideMode}
                title="Отметить карточки, которые не попадут в PDF-каталог"
                style={{
                  padding: '7px 12px', borderRadius: 9, cursor: 'pointer', whiteSpace: 'nowrap',
                  border: `1.5px solid ${pdfHideMode ? '#2563eb' : '#e0e0e0'}`,
                  background: pdfHideMode ? '#2563eb' : '#fff',
                  color: pdfHideMode ? '#fff' : '#555', fontSize: 12, fontWeight: 600,
                }}>
                {pdfHideMode ? '✓ Готово' : `🙈 Скрыть из PDF${hiddenPdfCount ? ` · ${hiddenPdfCount}` : ''}`}
              </button>
            )}

            {/* Порядок правится владельцем прямо на странице, без правки кода.
                Только на десктопе: перетаскивание на тач-экране не работает. */}
            {!isMobile && canEdit && accordionGroups && !editMode && (
              <button onClick={startEdit} title="Изменить порядок категорий и товаров" style={{
                padding: '7px 12px', borderRadius: 9, cursor: 'pointer',
                border: '1.5px solid #e0e0e0', background: '#fff',
                color: '#555', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
              }}>✎ Порядок</button>
            )}
            {!isMobile && canEdit && editMode && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button onClick={cancelEdit} style={{
                  padding: '7px 12px', borderRadius: 9, cursor: 'pointer',
                  border: '1.5px solid #e0e0e0', background: '#fff',
                  color: '#555', fontSize: 12, fontWeight: 600,
                }}>Отмена</button>
                <button onClick={resetEdit} disabled={saving}
                  title="Вернуть порядок по категориям и размерам, забыв расстановку руками" style={{
                  padding: '7px 12px', borderRadius: 9, cursor: saving ? 'default' : 'pointer',
                  border: '1.5px solid #f0c0c0', background: '#fff',
                  color: '#c0392b', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
                }}>Сбросить</button>
                <button onClick={saveEdit} disabled={saving} style={{
                  padding: '7px 14px', borderRadius: 9, cursor: saving ? 'default' : 'pointer',
                  border: 'none', background: saving ? '#9bb3d4' : '#3463A3',
                  color: '#fff', fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap',
                }}>{saving ? 'Сохраняю...' : 'Сохранить порядок'}</button>
              </div>
            )}

            {/* PDF button on desktop */}
            {!isMobile && (
              setSlug === TUBES_SET
                ? <TubesPdfButton products={shownProducts} priceMode={priceMode} pending={loadingMore} />
                : brandSets
                  /* «Весь каталог» печатает BrandPdfButton: он тянет товары сам и
                     раскладывает их сет → категория → карточка, как на экране.
                     Панельная кнопка печатала то, что видно, и сеты в PDF шли
                     вперемешку — горшки, мангал, коврик подряд. */
                  ? <BrandPdfButton brandKey={brandKey} sets={brandSets} brandLabel={titleOverride}
                      currency={CURRENCY[country] || CURRENCY.KG} priceMode={priceMode} />
                  : <AdminPdfButton products={shownProducts} groups={accordionGroups} label={titleOverride || toTitle(setSlug)} priceMode={priceMode} currency={CURRENCY[country] || CURRENCY.KG} choices={setSlug === SERVICES_SET ? servicesPdfChoices : null} services={setSlug === SERVICES_SET} pending={loadingMore} readyPdf={readyPdfFor(setSlug, brandKey)} />
            )}
          </div>

          {/* Row 2 on mobile: Stats + PDF button */}
          {isMobile && (
            <div style={{
              padding: '8px 12px',
              borderTop: '1px solid #f0f0f0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}>
              {!loading && renderStockStats(11)}
              {setSlug === TUBES_SET
                ? <TubesPdfButton products={shownProducts} priceMode={priceMode} pending={loadingMore} />
                : brandSets
                  /* «Весь каталог» печатает BrandPdfButton: он тянет товары сам и
                     раскладывает их сет → категория → карточка, как на экране.
                     Панельная кнопка печатала то, что видно, и сеты в PDF шли
                     вперемешку — горшки, мангал, коврик подряд. */
                  ? <BrandPdfButton brandKey={brandKey} sets={brandSets} brandLabel={titleOverride}
                      currency={CURRENCY[country] || CURRENCY.KG} priceMode={priceMode} />
                  : <AdminPdfButton products={shownProducts} groups={accordionGroups} label={titleOverride || toTitle(setSlug)} priceMode={priceMode} currency={CURRENCY[country] || CURRENCY.KG} choices={setSlug === SERVICES_SET ? servicesPdfChoices : null} services={setSlug === SERVICES_SET} pending={loadingMore} readyPdf={readyPdfFor(setSlug, brandKey)} />}
            </div>
          )}

          {/* Поиск по этому сету — отдельной строкой, чтобы не тесниться в шапке */}
          {!loading && (
            <div style={{
              padding: isMobile ? '8px 12px' : '10px 20px',
              borderTop: '1px solid #f0f0f0',
              display: 'flex', alignItems: 'center', gap: 10,
            }}>
              <div style={{ position: 'relative', flex: 1, maxWidth: isMobile ? 'none' : 420 }}>
                <span style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)',
                  fontSize: 13, color: '#9aa5b1', pointerEvents: 'none' }}>🔍</span>
                <input
                  type="search"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Escape') setQuery(''); }}
                  placeholder={`Поиск в «${titleOverride || toTitle(setSlug)}» — название, артикул, размер`}
                  style={{
                    width: '100%', boxSizing: 'border-box',
                    padding: isMobile ? '8px 30px 8px 32px' : '7px 30px 7px 32px',
                    borderRadius: 9, border: '1.5px solid #e5e7eb', outline: 'none',
                    fontSize: isMobile ? 13 : 13.5, fontFamily: 'inherit', background: '#fff',
                  }}
                  onFocus={e => { e.target.style.borderColor = accent; }}
                  onBlur={e => { e.target.style.borderColor = '#e5e7eb'; }}
                />
                {query && (
                  <button onClick={() => setQuery('')} title="Очистить (Esc)"
                    style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
                      width: 20, height: 20, borderRadius: 6, border: 'none', background: '#eef1f4',
                      color: '#64748b', fontSize: 12, lineHeight: 1, cursor: 'pointer' }}>✕</button>
                )}
              </div>
              {query && (
                <span style={{ fontSize: 12, color: models.length ? '#5b6572' : '#c0392b', whiteSpace: 'nowrap' }}>
                  {models.length ? `Найдено: ${models.length} поз.` : 'Ничего не найдено'}
                </span>
              )}
              {showMakerTabs && !isMobile && (
                <MakerTabs value={makerTab} onChange={setMakerTab} counts={makerCounts} accent={accent} />
              )}
            </div>
          )}

          {/* На телефоне вкладки — отдельной строкой во всю ширину, под поиском */}
          {!loading && showMakerTabs && isMobile && (
            <div style={{ padding: '0 12px 8px' }}>
              <MakerTabs value={makerTab} onChange={setMakerTab} counts={makerCounts} accent={accent} mobile />
            </div>
          )}
        </div>

        {/* Product grid — scrollable */}
        <div ref={scrollRef} style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overscrollBehavior: 'contain',
          WebkitOverflowScrolling: 'touch',
          padding: isMobile ? '12px 10px' : '20px 24px',
        }}>
          {loading ? (
            <div style={{ color: '#aaa', fontSize: 14, textAlign: 'center', paddingTop: 60 }}>Загрузка…</div>
          ) : models.length === 0 ? (
            <div style={{ textAlign: 'center', paddingTop: 60, color: '#bbb', fontSize: 14 }}>
              {showMakerTabs && searchedProducts.length ? (
                <div>Товаров {MAKER_TABS.find(t => t.key === makerTab)?.label} здесь нет{query ? ` по запросу «${query}»` : ''} — загляните в соседние вкладки.</div>
              ) : query ? (
                <>
                  <div>По запросу «{query}» в этом сете ничего нет.</div>
                  <button onClick={() => setQuery('')}
                    style={{ marginTop: 12, padding: '7px 14px', fontSize: 13, fontWeight: 600, color: '#fff',
                      background: accent, border: 'none', borderRadius: 8, cursor: 'pointer' }}>
                    Показать все товары
                  </button>
                </>
              ) : country === 'KZ' ? (
                <>
                  <div style={{ fontSize: 15, color: '#888' }}>В каталоге Казахстана этих товаров нет</div>
                  <div style={{ marginTop: 6, fontSize: 12.5 }}>
                    Казахстан показывает только то, что заведено в базе Q-top — здесь таких позиций нет.
                  </div>
                  <button onClick={() => switchCountry('KG')}
                    style={{ marginTop: 14, padding: '7px 14px', fontSize: 13, fontWeight: 600, color: '#fff',
                      background: accent, border: 'none', borderRadius: 8, cursor: 'pointer' }}>
                    🇰🇬 Показать каталог Кыргызстана
                  </button>
                </>
              ) : 'Нет товаров'}
            </div>
          ) : viewMode === 'list' && accordionGroups ? (
            /* Animated Accordion for tubes (dayar-tutuk) */
            <>
              <style>{`
                @keyframes tubeAccordionSlideIn {
                  from { opacity: 0; transform: translateY(-8px); }
                  to { opacity: 1; transform: translateY(0); }
                }
                @keyframes tubeItemFadeIn {
                  from { opacity: 0; transform: translateX(-12px); }
                  to { opacity: 1; transform: translateX(0); }
                }
                @keyframes tubePulse {
                  0%, 100% { box-shadow: 0 0 0 0 rgba(38, 120, 70, 0.2); }
                  50% { box-shadow: 0 0 0 4px rgba(38, 120, 70, 0); }
                }
                .tube-accordion-group {
                  border: 1px solid #e0e0e0;
                  border-radius: 14px;
                  overflow: hidden;
                  background: linear-gradient(135deg, #fff 0%, #fafbfc 100%);
                  box-shadow: 0 2px 8px rgba(0,0,0,0.04);
                  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
                }
                .tube-accordion-group:hover {
                  box-shadow: 0 4px 16px rgba(0,0,0,0.08);
                  border-color: #c8d4c8;
                }
                .tube-accordion-header {
                  display: flex;
                  align-items: center;
                  justify-content: space-between;
                  padding: 14px 18px;
                  cursor: pointer;
                  background: linear-gradient(135deg, #f8faf8 0%, #f0f4f0 100%);
                  transition: all 0.25s ease;
                  position: relative;
                  overflow: hidden;
                }
                .tube-accordion-header::before {
                  content: '';
                  position: absolute;
                  left: 0;
                  top: 0;
                  height: 100%;
                  width: 4px;
                  background: linear-gradient(180deg, #267846 0%, #3a9d5c 100%);
                  transform: scaleY(0);
                  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
                }
                .tube-accordion-header.open::before {
                  transform: scaleY(1);
                }
                .tube-accordion-header:hover {
                  background: linear-gradient(135deg, #f0f7f0 0%, #e8f2e8 100%);
                }
                .tube-accordion-header.open {
                  background: linear-gradient(135deg, #e8f5e9 0%, #dceedd 100%);
                  border-bottom: 1px solid #c8e6c9;
                }
                .tube-accordion-icon {
                  width: 28px;
                  height: 28px;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                  background: linear-gradient(135deg, #267846 0%, #2d8a50 100%);
                  border-radius: 8px;
                  color: #fff;
                  font-size: 12px;
                  font-weight: 700;
                  transition: all 0.35s cubic-bezier(0.4, 0, 0.2, 1);
                  box-shadow: 0 2px 6px rgba(38, 120, 70, 0.3);
                }
                .tube-accordion-icon.open {
                  transform: rotate(90deg);
                  background: linear-gradient(135deg, #1b5e20 0%, #267846 100%);
                }
                .tube-accordion-title {
                  font-size: 15px;
                  font-weight: 700;
                  color: #1a3d1a;
                  letter-spacing: -0.3px;
                  transition: color 0.2s;
                }
                .tube-accordion-header:hover .tube-accordion-title {
                  color: #267846;
                }
                .tube-accordion-badge {
                  font-size: 11px;
                  font-weight: 600;
                  color: #fff;
                  background: linear-gradient(135deg, #78909c 0%, #607d8b 100%);
                  padding: 3px 10px;
                  border-radius: 12px;
                  box-shadow: 0 1px 3px rgba(0,0,0,0.1);
                  transition: all 0.25s;
                }
                .tube-accordion-header.open .tube-accordion-badge {
                  background: linear-gradient(135deg, #267846 0%, #2d8a50 100%);
                }
                .tube-accordion-content {
                  max-height: 0;
                  overflow: hidden;
                  transition: max-height 0.4s cubic-bezier(0.4, 0, 0.2, 1);
                  background: #fff;
                }
                .tube-accordion-content.open {
                  max-height: 2000px;
                }
                .tube-item {
                  display: flex;
                  align-items: center;
                  gap: 12px;
                  padding: 10px 14px;
                  border-bottom: 1px solid #f0f0f0;
                  cursor: pointer;
                  transition: all 0.2s ease;
                  position: relative;
                }
                .tube-item:last-child {
                  border-bottom: none;
                }
                .tube-item::after {
                  content: '';
                  position: absolute;
                  left: 0;
                  top: 0;
                  bottom: 0;
                  width: 0;
                  background: linear-gradient(90deg, rgba(38, 120, 70, 0.08) 0%, transparent 100%);
                  transition: width 0.3s ease;
                }
                .tube-item:hover::after {
                  width: 100%;
                }
                .tube-item:hover {
                  background: #f8faf8;
                }
                .tube-item:active {
                  transform: scale(0.995);
                }
                .tube-item-img {
                  width: 48px;
                  height: 48px;
                  object-fit: cover;
                  border-radius: 10px;
                  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
                  transition: transform 0.2s, box-shadow 0.2s;
                  position: relative;
                  z-index: 1;
                }
                .tube-item:hover .tube-item-img {
                  transform: scale(1.05);
                  box-shadow: 0 4px 12px rgba(0,0,0,0.12);
                }
                .tube-item-name {
                  font-size: 13px;
                  font-weight: 600;
                  color: #222;
                  transition: color 0.2s;
                  position: relative;
                  z-index: 1;
                }
                .tube-item:hover .tube-item-name {
                  color: #267846;
                }
                .tube-item-price {
                  font-size: 13px;
                  font-weight: 800;
                  transition: transform 0.2s;
                  position: relative;
                  z-index: 1;
                }
                .tube-item:hover .tube-item-price {
                  transform: scale(1.05);
                }
                .tube-stock-badge {
                  font-size: 10px;
                  font-weight: 700;
                  padding: 4px 10px;
                  border-radius: 6px;
                  transition: all 0.2s;
                  position: relative;
                  z-index: 1;
                }
                .tube-stock-badge.in-stock {
                  background: linear-gradient(135deg, #e8f5e9 0%, #c8e6c9 100%);
                  color: #2d7a3a;
                }
                .tube-stock-badge.out-stock {
                  background: linear-gradient(135deg, #ffebee 0%, #ffcdd2 100%);
                  color: #c62828;
                }
              `}</style>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {displayGroups.map(([groupName, groupItems], groupIdx) => {
                  // в списке строк вариантов нет — склеенные позиции разворачиваем обратно
                  const items = mergesVariants ? groupItems.flatMap(([n, vs]) => (vs.length > 1 ? vs.map(v => [v.name, [v]]) : [[n, vs]])) : groupItems;
                  const isOpen = openGroups[groupName] ?? false;
                  const isOutOfStockGroup = groupName === 'Нет в наличии';
                  const isPdfHiddenGroup = groupName === PDF_HIDDEN_GROUP;
                  // разделы внизу: собраны из разных категорий, их не двигают и не переименовывают
                  const isTailGroup = isOutOfStockGroup || isPdfHiddenGroup;
                  const byTubeSize = setSlug === TUBES_SET && !isPdfHiddenGroup
                    && new Set(items.map(([, v]) => tubeSizeOf(v[0]))).size > 1;
                  return (
                    <div
                      key={groupName}
                      data-category={groupName}
                      className="tube-accordion-group"
                      style={{ animation: `tubeAccordionSlideIn 0.4s ease ${groupIdx * 0.08}s both`, marginTop: isTailGroup ? 24 : 0 }}
                    >
                      <div
                        className={`tube-accordion-header ${isOpen ? 'open' : ''}`}
                        onClick={() => setOpenGroups(prev => ({ ...prev, [groupName]: !prev[groupName] }))}
                        style={{ opacity: isTailGroup ? 0.7 : 1 }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div className={`tube-accordion-icon ${isOpen ? 'open' : ''}`}>▶</div>
                          {editMode && !isTailGroup && groupName !== 'Прочее' && (
                            <MoveArrows
                              onUp={() => moveCategory(groupName, -1)}
                              onDown={() => moveCategory(groupName, 1)}
                              canUp={shownCats.indexOf(groupName) > 0}
                              canDown={shownCats.indexOf(groupName) < shownCats.length - 1}
                            />
                          )}
                          <span className="tube-accordion-title">
                            <CategoryName
                              name={groupName}
                              editable={editMode && !isTailGroup && groupName !== 'Прочее'}
                              busy={renamingCat === groupName}
                              onRename={next => renameCategory(groupName, next)}
                            />
                          </span>
                        </div>
                        <span className="tube-accordion-badge">{items.length} шт</span>
                      </div>
                      <div className={`tube-accordion-content ${isOpen ? 'open' : ''}`}>
                        {items.map(([name, variants], itemIdx) => {
                          const primary = variants[0];
                          const size = byTubeSize ? tubeSizeOf(primary) : '';
                          const sizeHead = size && size !== (itemIdx > 0 ? tubeSizeOf(items[itemIdx - 1][1][0]) : null);
                          const price = getPrice(primary, priceMode);
                          const stockInfo = getStockInfo(primary, country);
                          const hasStock = stockInfo.hasStock;
                          const stockLabel = stockInfo.label;
                          const catHead = isTailGroup ? outCatHead(items, itemIdx) : null;
                          const draggable = editMode && !isPdfHiddenGroup;
                          return (
                            // название повторяется у вариантов и в сборных разделах — ключ по товару
                            <Fragment key={primary._id}>
                            {catHead && (
                              <div style={{
                                display: 'flex', alignItems: 'center', gap: 10,
                                padding: '12px 14px 6px', fontSize: 12, fontWeight: 800,
                                color: '#777', textTransform: 'uppercase', letterSpacing: 0.4,
                              }}>
                                {catHead.cat}
                                <span style={{ fontWeight: 500, color: '#aaa' }}>{catHead.count} тов.</span>
                                <span style={{ flex: 1, height: 1, background: '#e0e0e0' }} />
                              </div>
                            )}
                            {sizeHead && (
                              <div style={{
                                display: 'flex', alignItems: 'center', gap: 10,
                                padding: '10px 14px 6px', fontSize: 12, fontWeight: 700,
                                color: '#6b7684', letterSpacing: 0.4,
                              }}>
                                {size}
                                <span style={{ flex: 1, height: 1, background: '#ececec' }} />
                              </div>
                            )}
                            <div
                              ref={el => cardDrag.register(groupName, itemIdx, el)}
                              className="tube-item"
                              onClick={() => { if (!editMode) setDetailProduct(primary); }}
                              onPointerDown={draggable ? cardDrag.start(groupName, itemIdx) : undefined}
                              style={{ animation: isOpen ? `tubeItemFadeIn 0.3s ease ${itemIdx * 0.03}s both` : 'none',
                                opacity: isOutOfStockGroup || (isPdfHiddenGroup && !hasStock) ? 0.5 : 1,
                                cursor: draggable ? 'grab' : 'pointer',
                                touchAction: draggable ? 'none' : undefined,
                                ...(cardDrag.styleFor(groupName, itemIdx) || {}) }}
                            >
                              <ProductImage product={primary} size={80} className="tube-item-img" />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div className="tube-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {name}
                                </div>
                              </div>
                              <div
                                className="tube-item-price"
                                style={{
                                  color: primary.priceUndefined ? '#888' : accent,
                                  fontStyle: primary.priceUndefined ? 'italic' : 'normal'
                                }}
                              >
                                {primary.priceUndefined ? 'Цена не определена' : fmtPrice(price, country)}
                              </div>
                              {editMode && (
                                <button
                                  title="Удалить товар из каталога"
                                  onClick={e => { e.stopPropagation(); setToDelete({ name, variants }); }}
                                  style={{
                                    width: 26, height: 26, borderRadius: '50%', border: 'none',
                                    background: '#d64545', color: '#fff', fontSize: 15, lineHeight: 1,
                                    fontWeight: 700, cursor: 'pointer', padding: 0, flexShrink: 0,
                                  }}
                                >×</button>
                              )}
                              <div className={`tube-stock-badge ${hasStock ? 'in-stock' : 'out-stock'}`}>
                                {stockLabel}
                              </div>
                            </div>
                            </Fragment>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : viewMode === 'list' ? (
            <div style={{ border: '1px solid #eee', borderRadius: 8, overflow: 'hidden' }}>
              {visible.map(([name, variants]) => {
                const primary  = variants[0];
                const price    = getPrice(primary, priceMode);
                const stockInfo = getStockInfo(primary, country);
                const stockLabel = stockInfo.label;
                return (
                  <div key={name} onClick={() => setDetailProduct(primary)}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px',
                      borderBottom: '1px solid #f0f0f0', background: '#fff', cursor: 'pointer' }}
                    onMouseEnter={e => e.currentTarget.style.background = '#f7f8fa'}
                    onMouseLeave={e => e.currentTarget.style.background = '#fff'}
                  >
                    <ProductImage product={primary} size={44} style={{ flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#111', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <SupplierBadge product={primary} size="small" />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
                      </div>
                      {primary.sku && <div style={{ fontSize: 10, color: '#ccc' }}>{primary.sku}</div>}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: primary.priceUndefined ? '#888' : accent, flexShrink: 0, fontStyle: primary.priceUndefined ? 'italic' : 'normal' }}>
                      {primary.priceUndefined ? 'Цена не определена' : fmtPrice(price, country)}
                    </div>
                    <div style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 5, flexShrink: 0,
                      background: stockInfo.bg, color: stockInfo.color }}>
                      {stockLabel}
                    </div>
                  </div>
                );
              })}
              {hasMore && <div ref={sentinelRef} style={{ height: 20 }} />}
            </div>
          ) : accordionGroups ? (
            /* Grid view with category sections */
            <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
              {editMode && (
                <div style={{
                  background: '#eef2f7', border: '1px solid #d6e0ec', borderRadius: 10,
                  padding: '9px 12px', fontSize: 12, color: '#3c5a80', lineHeight: 1.5,
                }}>
                  Тащите карточку на новое место — соседи расступятся и покажут, куда она встанет.
                  Стрелки ▲▼ у заголовка переставляют всю категорию. Между категориями товары
                  не переносятся: категория задаётся в карточке товара. Крестик удаляет товар
                  из каталога. Порядок сохранится только по кнопке «Сохранить порядок».
                </div>
              )}
              {displayGroups.map(([groupName, items]) => {
                const isOutOfStock = groupName === 'Нет в наличии';
                const isPdfHiddenGroup = groupName === PDF_HIDDEN_GROUP;
                // разделы внизу: собраны из разных категорий, их не двигают и не переименовывают
                const isTailGroup = isOutOfStock || isPdfHiddenGroup;
                // Карточки «Не в PDF» не перетаскивают: их место — порядок своей категории
                const draggable = editMode && !isPdfHiddenGroup;
                // Разбивка по сечению нужна только там, где сечений в категории несколько;
                // когда сечение — одна карточка со строками толщин, заголовок над ней лишний
                const byTubeSize = setSlug === TUBES_SET && !mergesVariants && !isPdfHiddenGroup
                  && new Set(items.map(([, v]) => tubeSizeOf(v[0]))).size > 1;
                // «Прочее» и «Нет в наличии» всегда последние — их не двигаем.
                const catDraggable = editMode && !isTailGroup && groupName !== 'Прочее';
                return (
                <div key={groupName} data-category={groupName} style={{ marginTop: isTailGroup ? 24 : 0 }}>
                  <div style={{
                    fontSize: 14,
                    fontWeight: 800,
                    color: isPdfHiddenGroup ? '#dc2626' : isOutOfStock ? '#999' : '#1c1c1c',
                    textTransform: 'uppercase',
                    letterSpacing: 0.5,
                    marginBottom: 12,
                    paddingBottom: 8,
                    borderBottom: `2px solid ${isTailGroup ? '#e0e0e0' : accent}`,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    background: catDraggable ? '#fbfcfd' : 'transparent',
                  }}>
                    {catDraggable && (
                      <MoveArrows
                        onUp={() => moveCategory(groupName, -1)}
                        onDown={() => moveCategory(groupName, 1)}
                        canUp={shownCats.indexOf(groupName) > 0}
                        canDown={shownCats.indexOf(groupName) < shownCats.length - 1}
                      />
                    )}
                    <CategoryName
                      name={groupName}
                      editable={catDraggable}
                      busy={renamingCat === groupName}
                      onRename={next => renameCategory(groupName, next)}
                    />
                    <span style={{ fontSize: 12, fontWeight: 500, color: '#999' }}>{items.length} тов.</span>
                  </div>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(200px, 1fr))',
                    gap: isMobile ? 10 : 16,
                  }}>
                    {items.map(([name, variants], idx) => {
                      const primary    = variants[0];
                      const size       = byTubeSize ? tubeSizeOf(primary) : '';
                      const sizeHead   = size && size !== (idx > 0 ? tubeSizeOf(items[idx - 1][1][0]) : null);
                      const price      = getPrice(primary, priceMode);
                      const stockInfo  = getStockInfo(primary, country);
                      const stockLabel = stockInfo.label;
                      const showBadge  = STATUS_BADGE[primary.productStatus];
                      const cover      = coverOf(variants);
                      const hasColorOnly = isSwatch(primary.color) && !cover.images?.[0];
                      const isOut = isOutOfStock || (isPdfHiddenGroup && !variants.some(v => isProductAvailable(v, country)));
                      const cardOpacity = isOut ? 0.5 : (stockInfo.isKitMissing ? 0.5 : 1);
                      // Варианты HOME — строками под карточкой, у каждого свой остаток
                      // Строками — только те варианты, что есть: «Нет» в списке лишь
                      // мешает. Остался один — обычная карточка (он первый, он и primary).
                      // Нет ни одного — карточка в «Нет в наличии», и там видно все варианты.
                      const available = mergesVariants ? variants.filter(v => isProductAvailable(v, country)) : [];
                      const inStockVariants = available.length ? available : variants;
                      const variantRows = mergesVariants && inStockVariants.length > 1;
                      const prices = variantRows ? inStockVariants.map(v => getPrice(v, priceMode) || 0) : [];
                      const samePrice = !variantRows || prices.every(x => x === prices[0]);
                      const catHead = isTailGroup ? outCatHead(items, idx) : null;
                      return (
                        <Fragment key={primary._id}>
                        {catHead && (
                          <div style={{
                            gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 10,
                            marginTop: idx ? 8 : 0, fontSize: 12, fontWeight: 800,
                            color: '#777', textTransform: 'uppercase', letterSpacing: 0.4,
                          }}>
                            {catHead.cat}
                            <span style={{ fontWeight: 500, color: '#aaa' }}>{catHead.count} тов.</span>
                            <span style={{ flex: 1, height: 1, background: '#e0e0e0' }} />
                          </div>
                        )}
                        {sizeHead && (
                          <div style={{
                            gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 10,
                            marginTop: idx ? 8 : 0, fontSize: 12, fontWeight: 700,
                            color: '#6b7684', letterSpacing: 0.4,
                          }}>
                            {size}
                            <span style={{ flex: 1, height: 1, background: '#ececec' }} />
                          </div>
                        )}
                        <div
                          data-product-ids={variants.map(v => v._id).join(' ')}
                          ref={el => cardDrag.register(groupName, idx, el)}
                          // В режиме правки карточка тащится, а не открывается:
                          // иначе каждое перетаскивание кончалось бы модалкой товара.
                          onClick={() => { if (editMode) return; if (pdfHideMode) toggleHidePdf(variants); else setDetailProduct(primary); }}
                          onPointerDown={draggable ? cardDrag.start(groupName, idx) : undefined}
                          className={draggable ? 'set-jiggle' : undefined}
                          style={{ border: '1px solid #e8e8e8', borderRadius: 12, overflow: 'hidden',
                            background: '#fff', boxShadow: '0 1px 4px rgba(0,0,0,.05)',
                            cursor: draggable ? 'grab' : 'pointer', transition: 'box-shadow .15s',
                            opacity: cardOpacity, position: 'relative',
                            // на тач-экране палец должен тащить карточку, а не листать страницу
                            touchAction: draggable ? 'none' : undefined,
                            // Фазу качания сдвигаем по позиции, иначе вся сетка
                            // дёргается синхронно и это читается как дрожь экрана.
                            animationDelay: `${(idx % 7) * 45}ms`,
                            ...(cardDrag.styleFor(groupName, idx) || {}) }}
                          onMouseEnter={e => { if (editMode) return; e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,.12)'; e.currentTarget.style.transform = 'translateY(-2px)'; }}
                          onMouseLeave={e => { if (editMode) return; e.currentTarget.style.boxShadow = '0 1px 4px rgba(0,0,0,.05)';  e.currentTarget.style.transform = 'none'; }}
                        >
                          {editMode && (
                            <button
                              className="set-del"
                              title="Удалить товар из каталога"
                              onPointerDown={e => e.stopPropagation()}
                              onClick={e => { e.stopPropagation(); setToDelete({ name, variants }); }}
                            >×</button>
                          )}
                          <div className="set-photo" style={{ aspectRatio: '1', overflow: 'hidden', background: hasColorOnly ? (colorToHex(primary.color) || primary.color) : '#f8f8f8', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <PdfHideMark variants={variants} active={pdfHideMode} />
                            {/* Разделить склеенные размеры по своим карточкам или склеить обратно */}
                            {editMode && mergesVariants && !isTubeItem(primary) && mergeable(primary)
                              && (variants.some(v => v.separateCard) || new Set(variants.map(v => v.name)).size > 1) && (
                              <button
                                title={variants.some(v => v.separateCard)
                                  ? 'Склеить с другими размерами этой модели в одну карточку'
                                  : 'Разделить: каждый размер — отдельная карточка (цвета остаются вместе)'}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={e => { e.stopPropagation(); toggleSeparate(variants); }}
                                style={{ position: 'absolute', bottom: 6, left: 6, zIndex: 3, padding: '3px 8px',
                                  fontSize: 11, fontWeight: 600, borderRadius: 6, border: '1px solid #3463A3',
                                  background: '#fff', color: '#3463A3', cursor: 'pointer' }}
                              >{variants.some(v => v.separateCard) ? 'Склеить' : 'Разделить'}</button>
                            )}
                            {!hasColorOnly && (
                              <img src={cloudinaryOpt(cover.images?.[0] || NO_PHOTO, 400)} alt={name}
                                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                                onError={e => { e.target.src = NO_PHOTO; }} />
                            )}
                            {/* Производитель — выбирают прямо здесь (владелец и дизайнеры); пока не выбран, виден поставщик.
                                В режиме правки левый верхний угол занят крестиком — сдвигаем вниз. */}
                              <div style={{ position: 'absolute', top: editMode ? 36 : 6, left: 6, display: 'flex', flexDirection: 'column', gap: 4, zIndex: 2 }}>
                                <MakerPicker product={primary} onChange={maker => setMaker(variants, maker)} />
                                {primary.isSupplied && !MAKERS[primary.maker] && <SupplierBadge product={primary} />}
                              </div>
                            {showBadge && (
                              <div style={{ position: 'absolute', top: 6, right: 6 }}>
                                <StatusBadge product={primary} />
                              </div>
                            )}
                            {/* Размер стеллажа — снизу справа, как значок IKEA сверху */}
                            <div style={{ position: 'absolute', bottom: 6, right: 6 }}>
                              <SizeBadge product={primary} variants={variants} />
                            </div>
                          </div>
                          <div style={{ padding: '10px 11px' }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: '#111', lineHeight: 1.3,
                              display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                              {name}
                            </div>
                            {variants.length > 1 && !mergesVariants && <div style={{ fontSize: 10, color: '#aaa', marginTop: 2 }}>{variants.length} вариантов</div>}
                            {!variantRows && primary.specs?.slice(0, 2).map(s => (
                              <div key={s.key} style={{ fontSize: 10, color: '#888', marginTop: 2, lineHeight: 1.2 }}>
                                <span style={{ color: '#bbb' }}>{s.key}:</span> {s.value}
                              </div>
                            ))}
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 7 }}>
                              <div>
                                {primary.isKit && primary.kitType === 'independent' ? (
                                  <div style={{ fontSize: 11, color: '#7c3aed', fontStyle: 'italic' }}>Цены в деталях</div>
                                ) : primary.priceUndefined ? (
                                  <div style={{ fontSize: 11, color: '#888', fontStyle: 'italic' }}>Цена не определена</div>
                                ) : variantRows && !samePrice ? (
                                  <div style={{ fontSize: 10.5, color: '#888' }}>{priceLabel}: у каждого варианта своя</div>
                                ) : (
                                  <>
                                    <div style={{ fontSize: 9, color: '#aaa', fontWeight: 500, lineHeight: 1 }}>{priceLabel}</div>
                                    <div style={{ fontSize: 14, fontWeight: 800, color: accent, lineHeight: 1.2 }}>
                                      {fmtPrice(price, country)}
                                    </div>
                                  </>
                                )}
                              </div>
                              {!variantRows && (
                                <div style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 5,
                                  background: stockInfo.bg, color: stockInfo.color }}>
                                  {stockLabel}
                                </div>
                              )}
                            </div>
                            {variantRows ? (
                              <VariantRows variants={inStockVariants} allVariants={variants} country={country} accent={accent}
                                showPrice={!samePrice} priceMode={priceMode}
                                onOpen={editMode || pdfHideMode ? null : setDetailProduct} />
                            ) : primary.sku && <div style={{ fontSize: 9, color: '#ccc', marginTop: 2 }}>{primary.sku}</div>}
                          </div>
                        </div>
                        </Fragment>
                      );
                    })}
                  </div>
                </div>
              );})}
            </div>
          ) : (
            <div style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(200px, 1fr))',
              gap: isMobile ? 10 : 16,
            }}>
              {visible.map(([name, variants]) => {
                const primary    = variants[0];
                const price      = getPrice(primary, priceMode);
                const stockInfo  = getStockInfo(primary, country);
                const stockLabel = stockInfo.label;
                const showBadge  = STATUS_BADGE[primary.productStatus];
                const cover      = coverOf(variants);
                const hasColorOnly = isSwatch(primary.color) && !cover.images?.[0];
                return (
                  <div key={name} onClick={() => (pdfHideMode ? toggleHidePdf(variants) : setDetailProduct(primary))}
                    style={{ border: '1px solid #e8e8e8', borderRadius: 12, overflow: 'hidden',
                      background: '#fff', boxShadow: '0 1px 4px rgba(0,0,0,.05)',
                      cursor: 'pointer', transition: 'box-shadow .15s, transform .15s',
                      opacity: stockInfo.isKitMissing ? 0.5 : 1 }}
                    onMouseEnter={e => { e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,.12)'; e.currentTarget.style.transform = 'translateY(-2px)'; }}
                    onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 1px 4px rgba(0,0,0,.05)';  e.currentTarget.style.transform = 'none'; }}
                  >
                    <div className="set-photo" style={{ aspectRatio: '1', overflow: 'hidden', background: hasColorOnly ? (colorToHex(primary.color) || primary.color) : '#f8f8f8', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <PdfHideMark variants={variants} active={pdfHideMode} />
                      {!hasColorOnly && (
                        <img src={cloudinaryOpt(cover.images?.[0] || NO_PHOTO, 400)} alt={name}
                          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                          onError={e => { e.target.src = NO_PHOTO; }} />
                      )}
                      {/* Производитель — выбирают прямо здесь (владелец и дизайнеры); пока не выбран, виден поставщик */}
                        <div style={{ position: 'absolute', top: 6, left: 6, display: 'flex', flexDirection: 'column', gap: 4, zIndex: 2 }}>
                          <MakerPicker product={primary} onChange={maker => setMaker(variants, maker)} />
                          {primary.isSupplied && !MAKERS[primary.maker] && <SupplierBadge product={primary} />}
                        </div>
                      {showBadge && (
                        <div style={{ position: 'absolute', top: 6, right: 6 }}>
                          <StatusBadge product={primary} />
                        </div>
                      )}
                      {/* Размер стеллажа — снизу справа, как значок IKEA сверху */}
                      <div style={{ position: 'absolute', bottom: 6, right: 6 }}>
                        <SizeBadge product={primary} variants={variants} />
                      </div>
                    </div>
                    <div style={{ padding: '10px 11px' }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#111', lineHeight: 1.3,
                        display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                        {name}
                      </div>
                      {variants.length > 1 && <div style={{ fontSize: 10, color: '#aaa', marginTop: 2 }}>{variants.length} вариантов</div>}
                      {primary.specs?.slice(0, 2).map(s => (
                        <div key={s.key} style={{ fontSize: 10, color: '#888', marginTop: 2, lineHeight: 1.2 }}>
                          <span style={{ color: '#bbb' }}>{s.key}:</span> {s.value}
                        </div>
                      ))}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 7 }}>
                        <div>
                          {primary.isKit && primary.kitType === 'independent' ? (
                            <div style={{ fontSize: 11, color: '#7c3aed', fontStyle: 'italic' }}>Цены в деталях</div>
                          ) : primary.priceUndefined ? (
                            <div style={{ fontSize: 11, color: '#888', fontStyle: 'italic' }}>Цена не определена</div>
                          ) : (
                            <>
                              <div style={{ fontSize: 9, color: '#aaa', fontWeight: 500, lineHeight: 1 }}>{priceLabel}</div>
                              <div style={{ fontSize: 14, fontWeight: 800, color: accent, lineHeight: 1.2 }}>
                                {fmtPrice(price, country)}
                              </div>
                            </>
                          )}
                        </div>
                        <div style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 5,
                          background: stockInfo.bg, color: stockInfo.color }}>
                          {stockLabel}
                        </div>
                      </div>
                      {primary.sku && <div style={{ fontSize: 9, color: '#ccc', marginTop: 2 }}>{primary.sku}</div>}
                    </div>
                  </div>
                );
              })}
              {hasMore && <div ref={sentinelRef} style={{ height: 20, gridColumn: '1 / -1' }} />}
            </div>
          )}

          {/* Секция "Нет в наличии" */}
          {!accordionGroups && outOfStockModels.length > 0 && (
            <>
              <div style={{
                marginTop: 32,
                marginBottom: 16,
                paddingBottom: 8,
                borderBottom: '2px solid #e0e0e0',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}>
                <span style={{ fontSize: 14, fontWeight: 800, color: '#888', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  НЕТ В НАЛИЧИИ
                </span>
                <span style={{ fontSize: 12, color: '#bbb' }}>{outOfStockModels.length} тов.</span>
              </div>
              <div style={{
                display: 'grid',
                gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(200px, 1fr))',
                gap: isMobile ? 10 : 16,
              }}>
                {outOfStockModels.map(([name, variants]) => {
                  const primary    = variants[0];
                  const price      = getPrice(primary, priceMode);
                  const showBadge  = STATUS_BADGE[primary.productStatus];
                  const cover      = coverOf(variants);
                  const hasColorOnly = isSwatch(primary.color) && !cover.images?.[0];
                  return (
                    <div key={name} onClick={() => setDetailProduct(primary)}
                      style={{ border: '1px solid #e8e8e8', borderRadius: 12, overflow: 'hidden',
                        background: '#fff', boxShadow: '0 1px 4px rgba(0,0,0,.05)',
                        cursor: 'pointer', transition: 'box-shadow .15s, transform .15s',
                        opacity: 0.5 }}
                      onMouseEnter={e => { e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,.12)'; e.currentTarget.style.transform = 'translateY(-2px)'; }}
                      onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 1px 4px rgba(0,0,0,.05)';  e.currentTarget.style.transform = 'none'; }}
                    >
                      <div className="set-photo" style={{ aspectRatio: '1', overflow: 'hidden', background: hasColorOnly ? (colorToHex(primary.color) || primary.color) : '#f8f8f8', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        {!hasColorOnly && (
                          <img src={cloudinaryOpt(cover.images?.[0] || NO_PHOTO, 400)} alt={name}
                            style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                            onError={e => { e.target.src = NO_PHOTO; }} />
                        )}
                        {/* Производитель — выбирают прямо здесь (владелец и дизайнеры); пока не выбран, виден поставщик */}
                          <div style={{ position: 'absolute', top: 6, left: 6, display: 'flex', flexDirection: 'column', gap: 4, zIndex: 2 }}>
                            <MakerPicker product={primary} onChange={maker => setMaker(variants, maker)} />
                            {primary.isSupplied && !MAKERS[primary.maker] && <SupplierBadge product={primary} />}
                          </div>
                        {showBadge && (
                          <div style={{ position: 'absolute', top: 6, right: 6 }}>
                            <StatusBadge product={primary} />
                          </div>
                        )}
                        {/* Размер стеллажа — снизу справа, как значок IKEA сверху */}
                        <div style={{ position: 'absolute', bottom: 6, right: 6 }}>
                          <SizeBadge product={primary} variants={variants} />
                        </div>
                      </div>
                      <div style={{ padding: '10px 11px' }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#111', lineHeight: 1.3,
                          display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                          {name}
                        </div>
                        {variants.length > 1 && <div style={{ fontSize: 10, color: '#aaa', marginTop: 2 }}>{variants.length} вариантов</div>}
                        {primary.specs?.slice(0, 2).map(s => (
                          <div key={s.key} style={{ fontSize: 10, color: '#888', marginTop: 2, lineHeight: 1.2 }}>
                            <span style={{ color: '#bbb' }}>{s.key}:</span> {s.value}
                          </div>
                        ))}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 7 }}>
                          <div>
                            {primary.priceUndefined ? (
                              <div style={{ fontSize: 11, color: '#888', fontStyle: 'italic' }}>Цена не определена</div>
                            ) : (
                              <>
                                <div style={{ fontSize: 9, color: '#aaa', fontWeight: 500, lineHeight: 1 }}>{priceLabel}</div>
                                <div style={{ fontSize: 14, fontWeight: 800, color: accent, lineHeight: 1.2 }}>
                                  {fmtPrice(price, country)}
                                </div>
                              </>
                            )}
                          </div>
                          <div style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 5,
                            background: '#fce8e8', color: '#c00' }}>
                            Нет
                          </div>
                        </div>
                        {primary.sku && <div style={{ fontSize: 9, color: '#ccc', marginTop: 2 }}>{primary.sku}</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Product detail modal */}

      {toDelete && (

        <div

          onClick={() => !deleting && setToDelete(null)}

          style={{

            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 10000,

            background: 'rgba(17,20,24,.5)', display: 'flex',

            alignItems: 'center', justifyContent: 'center', padding: 16,

          }}

        >

          <div onClick={e => e.stopPropagation()} style={{

            background: '#fff', borderRadius: 14, width: 'min(420px, 100%)',

            padding: '20px 22px', boxShadow: '0 12px 40px rgba(0,0,0,.28)',

          }}>

            <div style={{ fontSize: 16, fontWeight: 800, color: '#111' }}>Точно удалить?</div>

            <div style={{ fontSize: 13, color: '#444', marginTop: 10, lineHeight: 1.55 }}>

              Товар <b>«{toDelete.name}»</b> будет удалён из каталога.

              {toDelete.variants.length > 1 && (

                <> Вместе с ним удалятся все <b>{toDelete.variants.length}</b> вариантов этой модели.</>

              )}

            </div>

            {/* Показываем артикулы: по названию модели легко снести не тот товар. */}

            <div style={{ fontSize: 11, color: '#8b98a5', marginTop: 8, lineHeight: 1.5 }}>

              {toDelete.variants.map(v => v.sku).filter(Boolean).join(' · ') || 'без артикула'}

            </div>

            <div style={{ fontSize: 11, color: '#c0392b', marginTop: 10 }}>

              Отменить удаление нельзя.

            </div>

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18 }}>

              <button onClick={() => setToDelete(null)} disabled={deleting} style={{

                padding: '8px 14px', borderRadius: 9, border: '1.5px solid #e0e0e0',

                background: '#fff', color: '#555', fontSize: 13, fontWeight: 600,

                cursor: deleting ? 'default' : 'pointer',

              }}>Отмена</button>

              <button onClick={confirmDelete} disabled={deleting} style={{

                padding: '8px 16px', borderRadius: 9, border: 'none',

                background: deleting ? '#e0a0a0' : '#d64545', color: '#fff',

                fontSize: 13, fontWeight: 700, cursor: deleting ? 'default' : 'pointer',

              }}>{deleting ? 'Удаляю...' : 'Удалить'}</button>

            </div>

          </div>

        </div>

      )}


      {detailProduct && (
        <AdminProductModal key={detailProduct._id} product={detailProduct} country={country} onClose={() => setDetailProduct(null)}
          siblings={detailSiblings} onSwitch={setDetailProduct}
          onDeleted={id => {
            setProducts(p => p.filter(x => x._id !== id));
            // удалили один из вариантов — открываем соседний, чтобы дальше чистить дубли
            const next = (detailSiblings || []).find(v => v._id !== id);
            setDetailProduct(next || null);
          }} />
      )}

      {/* Место, куда встанет карточка: рамка переезжает вслед за расступанием соседей */}
      {cardDrag.ghost && (
        <div style={{
          position: 'fixed', pointerEvents: 'none', zIndex: 28,
          left: cardDrag.ghost.left, top: cardDrag.ghost.top,
          width: cardDrag.ghost.width, height: cardDrag.ghost.height,
          border: '2px dashed #3463A3', borderRadius: 12,
          background: 'rgba(52,99,163,.07)',
          transition: 'left .18s ease, top .18s ease',
        }} />
      )}
    </>,
    document.body
  );
}

// ── ProchiyeSection ───────────────────────────────────────────────────────────

function ProchiyeSection() {
  const [catalogSlug, setCatalog] = useState(null);
  const [catalogTitle, setCatalogTitle] = useState('');
  const isMobile = useIsMobile();
  const accent   = '#555';
  const pad      = isMobile ? '20px 16px' : '32px 36px';

  function openCatalog(slug, label) {
    setCatalog(slug);
    setCatalogTitle(label);
  }

  return (
    <div style={{ background: '#fff', borderRadius: 12, padding: pad, boxShadow: '0 1px 4px rgba(0,0,0,.07)' }}>
      <div style={{ marginBottom: 20 }}>
        <div style={{ fontSize: isMobile ? 36 : 46, fontWeight: 800, letterSpacing: -1, color: '#1c1c1c', lineHeight: 1 }}>
          ПРОЧИЕ
        </div>
        <div style={{ height: 3, width: 50, background: accent, borderRadius: 2, margin: '8px 0 6px' }} />
        <div style={{ fontSize: 12, color: '#6b8997' }}>
          Дополнительные категории товаров
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {PROCHIYE.map((item, i) => (
          <div key={item.slug}
            style={{ padding: '8px 10px', background: i % 2 === 0 ? '#f8f9fb' : '#fff', borderRadius: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 20, textAlign: 'right', fontWeight: 700, fontSize: 12, color: accent, flexShrink: 0 }}>
                {i + 1}
              </span>
              <span style={{ color: '#ccc', fontSize: 13 }}>|</span>
              <span onClick={() => openCatalog(item.slug, item.label)}
                style={{ fontSize: 13, color: '#1c1c1c', flex: 1, cursor: 'pointer',
                  textDecoration: 'underline', textDecorationStyle: 'dotted', textDecorationColor: '#bbb' }}>
                {item.label}
              </span>
            </div>
          </div>
        ))}
      </div>

      {catalogSlug && (
        <SetCatalogPanel
          brandKey={null}
          setSlug={catalogSlug}
          accentOverride={accent}
          titleOverride={catalogTitle}
          onClose={() => setCatalog(null)}
        />
      )}
    </div>
  );
}

// ── helpers ───────────────────────────────────────────────────────────────────

function btn(bg, color, bold) {
  return { padding: '6px 12px', borderRadius: 6, border: 'none', cursor: 'pointer',
    background: bg, color, fontWeight: bold ? 700 : 500, fontSize: 13, whiteSpace: 'nowrap' };
}

// ── main page ─────────────────────────────────────────────────────────────────

export default function AdminSets() {
  const [sets, setSets]     = useState({});
  const [loading, setLoad]  = useState(true);
  const [searchParams, setSearchParams] = useSearchParams();
  const { frontmen } = useFrontmen();
  const [country, setCountry] = useState(() => localStorage.getItem('adminSetsCountry') || 'KG');

  useEffect(() => { localStorage.setItem('adminSetsCountry', country); }, [country]);
  const countryCtx = useMemo(() => ({ country, setCountry }), [country]);

  // Читаем brand и set из URL
  const urlBrand = searchParams.get('brand');
  const urlSet = searchParams.get('set');

  function handleOpenCatalog(brand, set) {
    setSearchParams({ brand, set });
  }

  function handleCloseCatalog() {
    setSearchParams({});
  }

  const [brandCounts, setBrandCounts] = useState({});
  const [brandStats, setBrandStats]   = useState({});   // бренд → {inMod, outMod, inUnits, outUnits}

  useEffect(() => {
    setLoad(true);
    // Load sets for all brands from API
    Promise.all(
      Object.keys(BRAND_META).map(k =>
        adminGetFacets({ brand: k, country }).then(r => [k, {
          sets: r.data.sets.filter(s => !EXCLUDE.has(s)),
          count: r.data.productCount || 0,
          stockStats: r.data.stockStats || null,
        }])
      )
    ).then(res => {
      const setsObj = {};
      const countsObj = {};
      const statsObj = {};
      res.forEach(([k, data]) => {
        setsObj[k] = data.sets;
        countsObj[k] = data.count;
        statsObj[k] = data.stockStats;
      });
      setSets(setsObj);
      setBrandCounts(countsObj);
      setBrandStats(statsObj);
      setLoad(false);
    });
  }, [country]);

  const isKZ = country === 'KZ';

  return (
    <CountryCtx.Provider value={countryCtx}>
    <div style={{ maxWidth: 860, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 24 }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 700, color: '#111' }}>Линейки сетов</div>
          <div style={{ fontSize: 12, color: '#aaa', marginTop: 2 }}>
            {isKZ
              ? 'Склад Q-top — остатки и учёт в Казахстане'
              : 'Каталог товаров по брендам и сетам'}
          </div>
        </div>
        {/* Страна учёта: у Казахстана свой склад (Q-top), с Кыргызстаном не смешивается */}
        <div style={{ display: 'inline-flex', background: '#f0f0ee', borderRadius: 10, padding: 3, gap: 3 }}>
          {COUNTRIES.map(c => (
            <button
              key={c.key}
              onClick={() => setCountry(c.key)}
              style={{
                padding: '7px 14px', borderRadius: 8, border: 'none', cursor: 'pointer',
                fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap',
                background: country === c.key ? '#fff' : 'transparent',
                color:      country === c.key ? '#111' : '#888',
                boxShadow:  country === c.key ? '0 1px 3px rgba(0,0,0,.08)' : 'none',
              }}
            >{c.flag} {c.label}</button>
          ))}
        </div>
      </div>
      {loading
        ? <div style={{ color: '#aaa', fontSize: 14 }}>Загрузка…</div>
        : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {Object.entries(BRAND_META)
              // В казахстанском каталоге показываем только бренды, у которых есть товары Q-top
              .filter(([key]) => !isKZ || (brandCounts[key] || 0) > 0)
              .map(([key, meta]) => {
                const baseSets = sets[key] || [];
                return (
                  <BrandSection
                    key={key}
                    brandKey={key}
                    sets={baseSets}
                    accent={meta.accent}
                    subItems={SET_SUB_ITEMS}
                    autoOpenSet={urlBrand === key ? urlSet : null}
                    onOpenCatalog={handleOpenCatalog}
                    onCloseCatalog={handleCloseCatalog}
                    frontmen={frontmen}
                    productCount={brandCounts[key] || 0}
                    stockStats={brandStats[key] || null}
                  />
                );
              })}
            {isKZ && Object.keys(BRAND_META).every(k => (brandCounts[k] || 0) === 0) && (
              <div style={{ textAlign: 'center', padding: '48px 20px', background: '#fff', border: '1px solid #eee', borderRadius: 16 }}>
                <div style={{ fontSize: 40, marginBottom: 10 }}>🇰🇿</div>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#111', marginBottom: 6 }}>Товары Q-top ещё не загружены</div>
                <div style={{ fontSize: 13, color: '#999', maxWidth: 420, margin: '0 auto' }}>
                  Загрузите остатки базы Q-top на дашборде — товары казахстанского склада появятся здесь.
                </div>
              </div>
            )}
          </div>
        )
      }
    </div>
    </CountryCtx.Provider>
  );
}
