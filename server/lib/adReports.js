/**
 * «Реклама»: отчёты SHAAR, KYZMAT и HOME на /admin/ads. Видят владелец и дизайнер, загружает владелец.
 *
 * Репозиторий открыт всем, поэтому цифр здесь нет: ни в коде, ни в тестах. Они приходят одним файлом
 * через кнопку на странице и живут в базе (models/AdReport.js). Новые цифры — новый файл, без выкладки.
 * Файл собирает server/scripts/ad-report-file.js из тех же CSV, что и отчёт.
 *
 * read() — проверяет файл, build() — считает из строк то, что показывает страница.
 */
const BRANDS = { shaar: 'SHAAR', kyzmat: 'KYZMAT', home: 'HOME' };
const MAX_ROWS = 5000, MAX_TEXT = 3000, MAX_COVER = 90_000;
const NO_AD = 'другое', AD = 'реклама';

/** CSV с кавычками: первая строка — названия столбцов. */
function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(Boolean)) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(Boolean)) rows.push(row);
  const head = rows.shift() || [];
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

class BadFile extends Error {}
const bad = m => { throw new BadFile(m); };
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

// Столбцы файлов: d — дата, k — месяц (2020-03), n — целое от нуля, m — деньги, s — текст; «?» — может не быть
const FILES = {
  days:      { title: 'цифры по дням',          cols: { date: 'd', ad: 's', people: 'n', spent_usd: 'm', complete: 's', reach: 'n?', views3s: 'n?', thruplay: 'n?', wa_clicks: 'n?' } },
  crm:       { title: 'решения по рекламам',    cols: { ad: 's', status: 's', about: 's?', decision: 's?', advice: 's?' } },
  bitrix:    { title: 'этапы в Битриксе',       cols: { date: 'd', stage: 's', deals: 'n' }, optional: true },
  bitrixads: { title: 'откуда пришли сделки',   cols: { date: 'd', kind: 's', from: 's', deals: 'n' }, optional: true },
  result:    { title: 'что стало со сделками',  cols: { from: 's', deals: 'n', closed: 'n', open: 'n', sold: 'n', sold_som: 'm?', sold_nosum: 'n?' }, optional: true },
  sales:     { title: 'продажи по дням',        cols: { date: 'd', from: 's', sold: 'n', sold_som: 'm?', sold_nosum: 'n?' }, optional: true },
  won:       { title: 'все продажи',            cols: { date: 'd', sold: 'n', sold_som: 'm', sold_nosum: 'n', repeat: 'n?', repeat_som: 'm?', note: 's?' }, optional: true },
  leads:     { title: 'сделки с рекламы',       cols: { date: 'd', from: 's', deals: 'n', fresh: 'n', closed: 'n', open: 'n', sold: 'n', sold_som: 'm', sold_nosum: 'n' }, optional: true },
  months:    { title: 'месяцы',                 cols: { month: 'k', rate: 'm', rate_date: 'd', note: 's?' }, optional: true },
  steps:     { title: 'путь клиента',           cols: { month: 'k', step: 's', why: 's', todo: 's?' }, optional: true },
  losses:    { title: 'где теряются клиенты',   cols: { step: 's', n: 'n?', reason: 's', proof: 's?' }, optional: true },
};

function readTable(key, raw) {
  const { title, cols, optional } = FILES[key];
  if (raw == null || raw === '') { if (optional) return []; bad(`В файле нет таблицы «${title}»`); }
  const rows = Array.isArray(raw) ? raw : parseCsv(raw);
  if (rows.length > MAX_ROWS) bad(`«${title}»: слишком много строк`);
  if (!rows.length && !optional) bad(`«${title}»: ни одной строки`);
  return rows.map((r, i) => {
    const out = {}, where = `«${title}», строка ${i + 1}`;
    if (!r || typeof r !== 'object') bad(`${where}: не таблица`);
    for (const [col, type] of Object.entries(cols)) {
      const v = String(r[col] ?? '').trim();
      if (!v) { if (type.endsWith('?')) { out[col] = type[0] === 's' ? '' : null; continue; } bad(`${where}: пусто в «${col}»`); }
      if (v.length > MAX_TEXT) bad(`${where}: слишком длинный текст`);
      if (type[0] === 's') out[col] = v;
      else if (type[0] === 'd') out[col] = isDate(v) ? v : bad(`${where}: «${v}» не дата`);
      else if (type[0] === 'k') out[col] = isDate(`${v}-01`) ? v : bad(`${where}: «${v}» не месяц`);
      else out[col] = (type[0] === 'n' ? /^\d+$/ : /^\d+([.,]\d+)?$/).test(v) ? Number(v.replace(',', '.')) : bad(`${where}: «${v}» в «${col}» не число`);
    }
    return out;
  });
}

function readNotes(raw) {
  let list = raw ?? [];
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { bad('Заметки не читаются'); } }
  if (!Array.isArray(list)) bad('Заметки не читаются');
  const lines = v => String(v || '').split('|').map(s => s.trim()).filter(Boolean);
  return list.map(n => ({ date: isDate(n?.date) ? n.date : bad('В заметке нет даты'), doing: lines(n.doing), ask: lines(n.ask) }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

function readAds(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) bad('Список роликов не читается');
  return raw.map(a => {
    const out = { ad: String(a?.ad || '').trim(), title: String(a?.title || '').trim().slice(0, 200), url: String(a?.url || ''), cover: String(a?.cover || ''), gone: a?.gone === true };
    if (!out.ad) bad('У ролика нет названия');
    if (out.url && !/^https:\/\/(www\.)?instagram\.com\/[\w./-]+$/.test(out.url)) bad(`${out.ad}: ссылка ведёт не в Instagram`);
    if (out.cover && (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(out.cover) || out.cover.length > MAX_COVER)) bad(`${out.ad}: обложка не подходит, нужна картинка до 60 КБ`);
    return out;
  });
}

/** Файл → проверенные данные. Ошибка с понятным текстом, если что-то не так. */
function read(raw) {
  let f; try { f = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : raw); } catch { bad('Это не файл отчёта'); }
  if (!f || typeof f !== 'object' || !Object.hasOwn(BRANDS, f.report)) bad('Это не файл отчёта: нет названия SHAAR, KYZMAT или HOME');
  const at = new Date(f.asOf);
  if (!/T\d{2}:\d{2}.*(Z|[+-]\d{2}:\d{2})$/.test(String(f.asOf)) || Number.isNaN(+at)) bad('Не указано, на какое время данные');
  if (+at > Date.now() + 15 * 60e3) bad('Время данных в будущем');
  const data = { notes: readNotes(f.notes), ads: readAds(f.ads), wonNote: String(f.wonNote || '').trim().slice(0, 300) };
  for (const k of Object.keys(FILES)) data[k] = readTable(k, f[k]);
  const seen = new Set();
  for (const d of data.days) { const k = `${d.date} ${d.ad}`; if (seen.has(k)) bad(`«${FILES.days.title}»: ${k} встречается дважды`); seen.add(k); }
  return { brand: f.report, asOf: at, data };
}

const sum = (rows, k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
const cents = v => Math.round(v * 100) / 100;
const costOf = (spent, people) => (people ? cents(spent / people) : null);
const has = (rows, k) => rows.some(r => r[k] != null);
const nums = s => String(s).match(/№\s*\d+/g)?.map(x => x.replace(/\s/g, '')) || [];
const last = rows => rows.reduce((m, r) => (r.date > m ? r.date : m), '');
const money = rows => { const spent = cents(sum(rows, 'spent_usd')), people = sum(rows, 'people'); return { spent, people, cost: costOf(spent, people) }; };

/** Продажи: сколько, на какую сумму в сомах и у скольких сумма в сделке не заполнена. */
const salesOf = rows => ({ sold: sum(rows, 'sold'), som: cents(sum(rows, 'sold_som')), noSum: rows.reduce((s, r) => s + (r.sold_nosum ?? (r.sold_som == null ? r.sold : 0)), 0) });

/** Где продажи по дням не складываются в общие. Пусто — сходится. */
function salesGap(result, sales) {
  const of = (rows, from) => salesOf(rows.filter(r => r.from === from)), key = s => `${s.sold} ${s.som} ${s.noSum}`;
  return [...new Set([...result, ...sales].map(r => r.from))].filter(f => key(of(result, f)) !== key(of(sales, f)));
}

/** Делит целое по долям так, чтобы части в сумме дали ровно его: 100 на трёх равных — 33, 34, 33. */
function shareOut(whole, parts) {
  const all = parts.reduce((s, p) => s + p, 0); let run = 0, given = 0;
  return parts.map(p => { run += p; const till = all ? Math.round(whole * run / all) : 0, own = till - given; given = till; return own; });
}

/**
 * Дни месяца, свежие сверху, и из каких роликов пришли лиды каждого дня. Лид, обработка и продажа стоят в дне,
 * когда клиент написал, поэтому дни складываются в цифры месяца, а ролики — в цифры дня, до сома.
 * Лиды, по которым ролик не виден, идут последней строкой без названия (ad: null).
 */
function daysOf(days, l, known, spent, other = null) {
  const d = days.filter(r => r.spent_usd || l.some(x => x.date === r.date && x.from === r.ad));   // включена, но не показывалась — не строка
  const dates = [...new Set([...d, ...l, ...(other || [])].map(r => r.date))].sort(),   // день только с «остальными» — тоже строка, чтобы дни сходились с месяцем
    usdOf = rows => cents(sum(rows, 'spent_usd')), got = l.length > 0;
  const line = (rows, money) => { const n = k => (got ? sum(rows, k) : null), deals = n('deals'); return { spent: money, leads: deals, cost: money && deals ? Math.round(money / deals) : null, worked: got ? deals - n('fresh') : null, sold: n('sold'), som: got ? cents(n('sold_som')) : null, noSum: n('sold_nosum') }; };
  const money = spent == null ? dates.map(() => null) : shareOut(spent, dates.map(x => usdOf(d.filter(r => r.date === x))));
  return dates.map((date, i) => {
    const dd = d.filter(r => r.date === date), ll = l.filter(r => r.date === date), names = [...new Set([...dd.map(r => r.ad), ...ll.map(r => r.from).filter(f => known.has(f))])];
    const som = money[i] == null ? names.map(() => null) : shareOut(money[i], names.map(a => usdOf(dd.filter(r => r.ad === a)))), lost = ll.filter(r => !known.has(r.from));
    const ads = names.map((ad, k) => ({ ad, ...line(ll.filter(r => r.from === ad), som[k]) })).sort((a, b) => (b.leads || 0) - (a.leads || 0) || (b.spent || 0) - (a.spent || 0));
    if (lost.length) ads.push({ ad: null, ...line(lost, null) });
    return { date, open: dd.some(r => r.complete !== 'yes'), ...line(ll, money[i]), other: other ? sum(other.filter(r => r.date === date), 'deals') : null, ads };
  }).reverse();
}

const STEPS = { wrote: 'Написали нам', bitrix: 'Попал в Битрикс', worked: 'Обработан', sold: 'Купил' };
/**
 * Месяц с 1 числа: расход в сомах, лиды с рекламы, сколько обработано и продано, цена лида и путь клиента.
 * Продажу считаем у того месяца, когда клиент пришёл, а не когда заплатил. Нет таблицы — null, а не ноль.
 */
function monthsOf({ days, leads = [], months = [], steps = [], bitrixads = [] }, known) {
  const others = bitrixads.filter(r => r.kind === NO_AD);   // сделки в воронке направления не с его рекламы
  const keys = [...new Set([...days, ...leads].map(r => r.date.slice(0, 7)))].sort();
  return keys.map(month => {
    const in_ = r => r.date.startsWith(month), d = days.filter(in_), l = leads.filter(in_), o = others.filter(in_), info = months.find(m => m.month === month);
    const sent = steps.filter(s => s.month === month), usd = cents(sum(d, 'spent_usd')), spent = info ? Math.round(usd * info.rate) : null;
    const clicks = has(d, 'wa_clicks') ? sum(d, 'wa_clicks') : null, people = d.length ? sum(d, 'people') : null;
    const got = l.length > 0, n = k => (got ? sum(l, k) : null), all = n('deals'), fresh = n('fresh'), sold = n('sold');
    const row = (key, count, gone, more) => { const t = sent.find(s => s.step === key); return { key, step: STEPS[key], n: count, gone: gone != null && gone >= 0 ? gone : null, why: t?.why || '', todo: t?.todo || '', ...more }; };
    const path = [row('wrote', people, clicks == null || people == null ? null : clicks - people)];
    if (clicks != null) path.unshift({ key: 'clicks', step: 'Нажали кнопку WhatsApp', n: clicks, gone: null, why: '', todo: '' });
    if (got) path.push(row('bitrix', all, people == null ? null : people - all), row('worked', all - fresh, fresh), row('sold', sold, n('closed'), { open: n('open') - fresh }));
    return {
      month, from: [...d, ...l].reduce((m, r) => (r.date < m ? r.date : m), `${month}-99`), usd, spent, rate: info?.rate ?? null, rateDate: info?.rate_date || null, note: info?.note || '',
      leads: all, other: bitrixads.length ? sum(o, 'deals') : null, worked: got ? all - fresh : null, sold, som: n('sold_som') == null ? null : cents(n('sold_som')), noSum: n('sold_nosum'),
      cost: spent != null && all ? Math.round(spent / all) : null, path, days: daysOf(d, l, known, spent, bitrixads.length ? o : null),
    };
  });
}

/** Данные → то, что показывает страница. Все суммы считаются здесь, из строк. */
function build({ days, crm, bitrix, bitrixads, result, sales = [], won = [], wonNote = '', leads = [], months = [], steps: byStep = [], losses, notes, ads }) {
  const names = [...new Set([...crm.map(c => c.ad), ...days.map(d => d.ad)])];
  const active = ad => crm.find(c => c.ad === ad)?.status === 'active';
  const fromAds = bitrixads.filter(d => d.kind !== NO_AD);
  const unsure = fromAds.filter(d => d.kind !== AD);              // пришли с рекламы, но ролик не виден
  const withBitrix = bitrixads.length > 0;
  const maybe = ad => { const n = nums(ad); return x => { const l = nums(x.from); return !l.length || l.some(v => n.includes(v)); }; };

  const list = names.map(ad => {
    const mine = days.filter(d => d.ad === ad).sort((a, b) => (a.date < b.date ? -1 : 1)), c = crm.find(x => x.ad === ad) || {}, meta = ads.find(x => x.ad === ad) || {};
    const got = bitrixads.filter(d => d.from === ad), r = result.find(x => x.from === ad), full = mine.filter(d => d.complete === 'yes');
    const m = money(mine), deals = got.length || r ? sum(got, 'deals') : null;   // ни одной строки о ролике — «не видно», а не ноль
    return {
      ad, title: meta.title || ad, url: meta.url || '', cover: meta.cover || '', gone: !!meta.gone, active: active(ad), about: c.about || '', decision: c.decision || '', advice: c.advice || '', ...m,
      ...Object.fromEntries([['reach', 'reach'], ['views', 'views3s'], ['thru', 'thruplay'], ['clicks', 'wa_clicks']].map(([k, col]) => [k, has(mine, col) ? sum(mine, col) : null])),
      deals, closed: r?.closed ?? null, open: r?.open ?? null, sold: r?.sold ?? null, sales: r ? salesOf([r]) : null,
      unseen: deals == null ? null : m.people - deals,             // написали, но в Битриксе с этого ролика не видны
      maybe: sum(unsure.filter(maybe(ad)), 'deals'),
      fullDays: full.length, cheapDays: full.filter(d => d.people && d.spent_usd / d.people <= 1).length,
      days: mine.map(d => ({ date: d.date, done: d.complete === 'yes', people: d.people, spent: d.spent_usd, cost: costOf(d.spent_usd, d.people), clicks: d.wa_clicks, reach: d.reach, views: d.views3s,
        deals: deals == null ? null : sum(got.filter(x => x.date === d.date), 'deals') })),
    };
  });

  const byFrom = kindOk => [...bitrixads.filter(kindOk).reduce((m, d) => m.set(d.from, (m.get(d.from) || 0) + d.deals), new Map())].map(([from, deals]) => ({ from, deals }));
  const total = { ...money(days), reach: has(days, 'reach') ? sum(days, 'reach') : null, clicks: has(days, 'wa_clicks') ? sum(days, 'wa_clicks') : null, deals: withBitrix ? sum(fromAds, 'deals') : null, sold: result.length ? sum(result, 'sold') : null, sales: result.length ? salesOf(result) : null };

  // Активные и выключенные. Сделку без ролика относим к группе, только если все возможные ролики в одной
  const group = on => { const g = list.filter(a => a.active === on); return { ads: g.map(a => a.ad), ...money(days.filter(d => g.some(a => a.ad === d.ad))), deals: withBitrix ? sum(g, 'deals') : null }; };
  const split = { on: group(true), off: group(false), unknown: 0, from: [] };
  const side = d => { const can = new Set(list.filter(a => maybe(a.ad)(d)).map(a => a.active)); return can.size === 1 ? can.has(true) : null; };
  if (withBitrix) for (const d of unsure) {
    const on = side(d);
    if (on != null) split[on ? 'on' : 'off'].deals += d.deals; else { split.unknown += d.deals; if (!split.from.includes(d.from)) split.from.push(d.from); }
  }

  // Путь клиента: сколько дошли и сколько нет
  const path = [];
  if (total.clicks != null) path.push({ step: 'Нажали кнопку', n: total.clicks, gone: null });
  path.push({ step: 'Написали', n: total.people, gone: total.clicks == null ? null : total.clicks - total.people });
  if (withBitrix) path.push({ step: 'Попал в Битрикс', n: total.deals, gone: total.people - total.deals, bitrix: true });
  if (result.length) path.push({ step: 'Сделка ещё в работе', n: sum(result, 'open'), gone: sum(result, 'closed') }, { step: 'Отмечена продажа', n: sum(result, 'sold'), gone: null });

  const steps = [...new Set(losses.map(l => l.step))].map(step => { const rows = losses.filter(l => l.step === step); return { step, n: sum(rows, 'n') || null, rows: rows.map(({ n, reason, proof }) => ({ n, reason, proof })) }; });
  const isTodo = s => /^Что сделать/i.test(s.step);

  const done = days.filter(d => d.complete === 'yes' && d.spent_usd > 0), open = days.filter(d => d.complete !== 'yes');
  const day = rows => { const date = last(rows); return date ? { date, ...money(rows.filter(d => d.date === date)) } : null; };
  const stageDate = last(bitrix), stages = bitrix.filter(b => b.date === stageDate).map(({ stage, deals }) => ({ stage, deals }));

  return {
    since: days.reduce((m, d) => (d.date < m ? d.date : m), days[0].date), until: last(days), dealsUntil: last(bitrixads) > stageDate ? last(bitrixads) : stageDate,
    months: monthsOf({ days, leads, months, steps: byStep, bitrixads }, new Set(names)),
    // Все успешные сделки направления, с рекламы и без неё; repeat — из них похожие на автоповтор. null — не загружены
    won: won.length ? { note: wonNote, days: won.map(r => ({ date: r.date, sold: r.sold, som: r.sold_som, noSum: r.sold_nosum, repeat: r.repeat || 0, repeatSom: r.repeat_som || 0, note: r.note })) } : null,
    total, sales: result.map(r => ({ from: r.from, ...salesOf([r]) })), lastDay: day(done), today: day(open), split, path, losses: steps.filter(s => !isTodo(s)), todo: steps.filter(isTodo).flatMap(s => s.rows.map(r => r.reason)),
    ads: list, sources: { ads: byFrom(d => d.kind !== NO_AD), other: byFrom(d => d.kind === NO_AD), all: sum(bitrixads, 'deals') },
    stages: { date: stageDate, list: stages, total: sum(stages, 'deals') }, note: notes[0] || null, history: notes.slice(1),
  };
}

/** Что уходит на страницу: месяцы с днями, ролики и все продажи. Остальное из расчёта нужно только для проверки файла. */
const forPage = v => v && ({ months: v.months, ads: v.ads.map(({ ad, title, url, cover, gone }) => ({ ad, title, url, cover, gone })), won: v.won && v.won.days.map(({ date, sold, som, noSum }) => ({ date, sold, som, noSum })) });

/** Что в файле не сходится само с собой. Не мешает сохранить, но владелец это видит до записи. */
function warnings({ days, crm, bitrixads, result, sales, won = [], leads = [], months = [], steps = [], losses }) {
  const out = [], v = build({ days, crm, bitrix: [], bitrixads, result, leads, months, losses, notes: [], ads: [] });
  for (const d of new Set(days.map(x => x.ad))) if (!crm.some(c => c.ad === d)) out.push(`${d}: нет решения, ролик считается выключенным`);
  for (const f of new Set(bitrixads.filter(d => d.kind === AD).map(d => d.from))) if (!v.ads.some(a => a.ad === f)) out.push(`${f}: есть сделки, но нет ролика с таким названием`);
  if (bitrixads.length && result.length) for (const r of result) {
    const n = sum(bitrixads.filter(d => d.from === r.from), 'deals');
    if (n !== r.deals) out.push(`${r.from}: сделок по дням ${n}, а в итоге ${r.deals}`);
    if (r.closed + r.open + r.sold !== r.deals) out.push(`${r.from}: закрытые, в работе и продажи не складываются в ${r.deals}`);
    if ((r.sold_nosum || 0) > r.sold || (r.sold_som > 0 && salesOf([r]).noSum >= r.sold)) out.push(`${r.from}: сумма продаж не сходится с их числом`);
  }
  for (const f of salesGap(result, sales)) out.push(`${f}: продажи по дням не складываются в общие`);
  if (won.length) for (const date of new Set(sales.map(r => r.date))) {
    const ad = salesOf(sales.filter(r => r.date === date)), all = salesOf(won.filter(r => r.date === date));
    if (ad.sold > all.sold || ad.som > all.som) out.push(`${date}: с рекламы продано больше, чем всего`);
  }
  for (const r of leads) if (r.fresh > r.open || r.closed + r.open + r.sold !== r.deals || r.sold_nosum > r.sold) out.push(`${r.date}, ${r.from}: сделки с рекламы не складываются`);
  if (leads.length && bitrixads.length) for (const m of v.months) {
    const n = sum(bitrixads.filter(d => d.kind !== NO_AD && d.date.startsWith(m.month)), 'deals');
    if (n !== m.leads) out.push(`${m.month}: лидов в месяце ${m.leads}, а сделок с рекламы ${n}`);
  }
  if (leads.length) for (const m of v.months) if (!months.some(x => x.month === m.month)) out.push(`${m.month}: нет курса, цену лида в сомах не посчитать`);
  for (const s of steps) if (!Object.hasOwn(STEPS, s.step)) out.push(`Путь клиента: шаг «${s.step}» не показывается`);
  const gone = v.path.map(p => p.gone).filter(n => n != null);
  for (const s of v.losses) if (s.n && !gone.includes(s.n)) out.push(`«${s.step}»: причины складываются в ${s.n}, на пути клиента такого числа нет`);
  return out;
}

/** Обложки и ссылки меняются редко: чего нет в новом файле, берём из прошлого. */
function keepAds(fresh, old = []) {
  const all = new Map(old.map(a => [a.ad, a]));
  for (const a of fresh) { const was = all.get(a.ad) || {}; all.set(a.ad, { ad: a.ad, title: a.title || was.title || '', url: a.url || was.url || '', cover: a.cover || was.cover || '', gone: a.gone || (!a.url && !!was.gone) }); }
  return [...all.values()];
}

module.exports = { BRANDS, BadFile, parseCsv, read, build, forPage, warnings, keepAds };
