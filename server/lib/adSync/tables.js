/**
 * «Реклама»: прочитанное из Битрикса и Meta → те же таблицы, что раньше приходили файлом. Дальше их считает
 * lib/adReports.js, поэтому на странице и у файла, и у автообновления один расчёт.
 */
const { bday, adOf } = require('./attribute');
const { LETTER, FUNNELS, UNKNOWN, phrases, sorter } = require('./rules');

const LETTERS = Object.fromEntries(Object.entries(LETTER).map(([l, b]) => [b, l]));
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const dayName = d => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const usd = v => `$${v.toFixed(2)}`;
const int = v => String(Math.round(v)).replace(/\B(?=(\d{3})+$)/g, ' ');
const plural = (n, one, few, many) => { const a = n % 10, b = n % 100; return `${int(n)} ${a === 1 && b !== 11 ? one : a > 1 && a < 5 && (b < 12 || b > 14) ? few : many}`; };
const people = n => plural(n, 'человек', 'человека', 'человек'), clients = n => plural(n, 'клиент', 'клиента', 'клиентов'), toClients = n => plural(n, 'клиенту', 'клиентам', 'клиентам');
const NEW = /(^|:)NEW$/;                          // первый этап любой воронки: клиента ещё не взяли в работу
const isNew = d => d.sem === 'P' && NEW.test(d.stage);
const OTHER = { instagram: 'Instagram: комментарии и сообщения', whatsapp: 'WhatsApp без следа рекламы', call: 'Звонки и сделки, заведённые вручную', manual: 'Звонки и сделки, заведённые вручную', unseen: 'WhatsApp: первое сообщение в Битриксе не видно', post: 'Прежние посты', adlink: 'Реклама, но не видно, чья' };

/** Ролик каждой сделки. Короткую ссылку fb.me узнаём по чатам, где рядом с ней видно и сам ролик. */
function sortDeals(deals, rules, sort) {
  const ctx = { ...sort, texts: phrases(rules), deals: rules.deals }, votes = new Map();
  const out = deals.map(d => ({ ...d, ...adOf(d, ctx) }));
  for (const d of out) if (d.ad && d.how !== 'текст') for (const k of d.posts || []) if (k.startsWith('fb.me') && !rules.posts[k]) { const v = votes.get(k) || {}; v[d.ad] = (v[d.ad] || 0) + 1; votes.set(k, v); }
  for (const d of out) {
    if (d.ad) continue;
    const key = (d.posts || []).find(k => k.startsWith('fb.me') && !rules.posts[k]); if (!key) continue;
    const v = Object.entries(votes.get(key) || {}).sort((a, b) => b[1] - a[1]), all = v.reduce((s, x) => s + x[1], 0);
    if (v.length && v[0][1] / all >= 0.7) { d.ad = v[0][0]; d.how = 'ссылка'; } else d.how = 'adlink';
  }
  return out;
}

/**
 * Какая реклама привела покупателя. Продажу часто отмечают в другой сделке того же клиента, поэтому ищем по
 * контакту и телефону последнее обращение с рекламы до продажи.
 * @returns {Map<string, { som, day }>} номер сделки с рекламы → продажа
 */
function soldLeads(leads, won) {
  const by = new Map(), own = new Map(leads.map(d => [d._id, d])), out = new Map();
  const keys = d => [d.contact && `c${d.contact}`, ...(d.phones || [])].filter(Boolean);
  for (const d of leads) for (const k of keys(d)) by.set(k, [...(by.get(k) || []), d]);
  for (const w of won) {
    let lead = own.get(w._id);
    if (!lead) for (const k of keys(w)) {
      const c = (by.get(k) || []).filter(d => +d.created <= +w.moved && +w.created >= +d.created - 36e5);   // сделка, заведённая до рекламы, — не её продажа
      if (c.length) { lead = c[c.length - 1]; break; }
    }
    if (!lead) continue;
    const s = out.get(lead._id) || { som: 0, day: bday(w.moved) };
    s.som += w.sum; out.set(lead._id, s);
  }
  return out;
}

/** Одна и та же сумма у одного клиента четыре дня и больше — похоже на автоповтор, а не на покупки. */
function repeats(won) {
  const g = new Map(), key = d => `${d.cat} ${d.contact} ${d.sum}`;
  for (const d of won) if (d.contact && d.sum) g.set(key(d), (g.get(key(d)) || new Set()).add(bday(d.moved)));
  return d => (g.get(key(d))?.size || 0) >= 4;
}

const group = (rows, key, make, add) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, make(r)); add(m.get(k), r); } return [...m.values()]; };
const byDay = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.from < b.from ? -1 : 1);

const WHY = {
  noans: ['Клиент перестал отвечать.', 'перестали отвечать'], later: ['Клиент думает или купит позже.', 'думают или купят позже'], refused: ['Передумал или только спросил цену.', 'передумали или только спросили цену'],
  else: ['Уже купил в другом месте.', 'купили в другом месте'], other: ['Нужен другой товар или услуга.', 'искали другое'], far: ['Клиент далеко, в другом городе.', 'далеко'], mistake: ['Отмечено как ошибка или повтор.', 'ошибка или повтор'],
  info: ['Записано только «дали информацию», чем кончилось, не видно.'], unclear: ['Запись есть, но причина из неё не ясна.'],
  none_we: ['Причина не записана. В чате последними писали мы, клиент не ответил.'], none_client: ['Причина не записана. В чате последним писал клиент.'], none: ['Причина не записана.'],
};
const DARK = ['info', 'unclear', 'none', 'none_we', 'none_client'];

/** Почему теряются на каждом шаге и что сделать: словами из тех же цифр. */
function reasons({ month, days, leads, unseen, letter, today }) {
  const n = k => days.reduce((s, d) => s + (d[k] || 0), 0), wrote = n('people'), clicks = n('wa_clicks');
  const fresh = leads.filter(d => !d.sale && isNew(d)), closed = leads.filter(d => !d.sale && d.sem === 'F');
  const count = {}; for (const d of closed) { const k = d.why || (d.end ? `none_${d.end}` : 'none'); count[k] = (count[k] || 0) + 1; }
  const steps = [], losses = [], put = (step, why, todo) => steps.push({ month, step, why, todo }), lose = (step, k, reason, proof) => { if (k > 0) losses.push({ step, n: k, reason, proof }); };
  const CLICK = 'Почему не отправили сообщение, Meta не показывает. Это нажатия, а не люди: один человек мог нажать несколько раз.';
  put('wrote', CLICK, 'нажать кнопку в своей рекламе с телефона и проверить, что WhatsApp открывается сразу с готовым вопросом.');
  lose('Нажали кнопку, но не написали', clicks - wrote, CLICK, 'неизвестно');

  const gone = wrote - leads.length, dark = Math.min(unseen, Math.max(gone, 0));
  if (gone > 0) put('bitrix', `${dark ? `По ${dark} чат в Битриксе есть, но первое сообщение в нём не видно. По остальным ${int(gone - dark)}` : 'По ним'} причина не найдена.`, 'раз в день сверять новые чаты в WhatsApp со сделками в Битриксе.');
  const LOST = 'Написали, но в Битриксе с рекламы их не видно';
  lose(LOST, dark, 'Чат в Битриксе есть, но первое сообщение в нём не видно, поэтому не видно и рекламу. Скорее всего, эти люди пришли с неё.', 'догадка');
  lose(LOST, gone - dark, 'Причина не найдена.', 'неизвестно');

  if (fresh.length) {
    const first = fresh.reduce((m, d) => (bday(d.created) < m ? bday(d.created) : m), '9'), old = fresh.filter(d => bday(d.created) < today).length;
    const lost = fresh.filter(d => !FUNNELS[LETTER[letter]].main.includes(d.cat)).length;
    put('worked', `Стоят на первом этапе, самое старое обращение от ${dayName(first)}${old && old < fresh.length ? `, до сегодняшнего дня написали ${old}` : ''}.${lost ? ` ${clients(lost)} попали в чужую воронку, менеджеры могли их не увидеть.` : ''}`,
      `${lost ? `перенести ${clients(lost)} в воронку ${LETTER[letter].toUpperCase()} и ` : ''}ответить ${lost ? 'всем' : toClients(fresh.length)}${lost ? ` ${int(fresh.length)}` : ''}, начать с самых старых.`);
  }
  if (closed.length) {
    const none = DARK.reduce((s, k) => s + (count[k] || 0), 0), said = Object.entries(count).filter(([k]) => WHY[k]?.[1]).sort((a, b) => b[1] - a[1]), again = (count.noans || 0) + (count.later || 0);
    const main = said.length ? `главная: ${int(said[0][1])} ${WHY[said[0][0]][1]}.${said.length > 1 ? ` Ещё ${said.slice(1, 3).map(([k, c]) => `${int(c)} ${WHY[k][1]}`).join(', ')}.` : ''}` : '';
    const blind = none > closed.length * 0.4;
    put('sold', blind ? `У ${int(none)} из ${int(closed.length)} причину понять нельзя: она не записана или записана неясно.${main ? ` Из понятных ${main}` : ''}` : `Причина, которую записали чаще других, ${main}${none ? ` У ${int(none)} причина не записана или неясна.` : ''}`,
      blind ? 'писать причину в каждой закрытой сделке, иначе не понять, что исправлять.' : again ? `написать ещё раз ${toClients(again)}: они не отказались, а замолчали или думают.` : 'посмотреть закрытые сделки вместе с менеджером.');
  }
  for (const k of Object.keys(WHY)) lose('Попали в Битрикс, но сделку закрыли без продажи', count[k], WHY[k][0], DARK.includes(k) ? (k.startsWith('none_') ? 'видно по чату' : 'неизвестно') : 'записано в сделке');
  return { steps, losses };
}

/** Решение по ролику словами из его цифр. Порог тот же, что на странице: дороже $1 за человека — дорого. */
function verdict({ name, days, active, sale, today, text }) {
  const full = days.filter(d => d.date < today && d.spent_usd > 0), sum = (r, k) => r.reduce((s, d) => s + d[k], 0);
  const first = days[0].date, last = days[days.length - 1].date, spent = sum(days, 'spent_usd'), n = sum(days, 'people'), cost = n ? spent / n : null;
  const two = full.slice(-2), was = sum(two, 'people') ? sum(two, 'spent_usd') / sum(two, 'people') : null, yes = full[full.length - 1];
  const bought = sale?.sold ? ` Купили ${sale.sold}${sale.som ? ` на ${int(sale.som)} сом` : ', сумма не заполнена'}.` : '';
  const each = cost == null ? '' : ` по ${usd(cost)}`;
  if (!active) return { ad: name, status: 'off', about: text || `${dayName(first)} – ${dayName(last)}`, decision: `Не крутится, последний день ${dayName(last)}`, advice: `Итог: потратили ${usd(spent)}, написали ${people(n)}${each}.${bought}` };
  const decision = full.length < 3 ? 'Только запустили, ждём' : was == null || was > 1 ? 'Работает, но дорого' : was > cost * 1.3 && was > 0.5 ? 'Работает, но дорожает' : 'Работает хорошо';
  return { ad: name, status: 'active', about: text || `С ${dayName(first)}`, decision, advice: `С ${dayName(first)} написали ${people(n)}${each}.${yes ? ` ${dayName(yes.date)}: ${people(yes.people)}${yes.people ? ` по ${usd(yes.spent_usd / yes.people)}` : ` за ${usd(yes.spent_usd)}`}.` : ''}${bought}` };
}

/**
 * Всё прочитанное → таблицы трёх направлений.
 * @returns {{ brands: Object<string, object>, fresh: Array }} fresh — новая реклама, про которую не понять, чья она
 */
function tables({ rules, picks, units, days, deals, stages = {}, names = {}, rates = {}, files = {}, now = Date.now() }) {
  const today = bday(now), sort = sorter({ rules, picks, units, days });
  const all = sortDeals(deals.filter(d => bday(d.created) >= rules.since), rules, sort).sort((a, b) => Number(a._id) - Number(b._id));
  const won = deals.filter(d => d.sem === 'S' && bday(d.moved) >= rules.since).sort((a, b) => Number(a._id) - Number(b._id));
  const leads = all.filter(d => d.ad && d.ad !== 'X'), sold = soldLeads(leads, won), again = repeats(won), brands = {};
  for (const d of leads) d.sale = sold.get(d._id) || null;

  for (const [brand, funnel] of Object.entries(FUNNELS)) {
    // Лиды с рекламы и остальные — только из воронки навигаторов направления (funnel.main). Лид с чужой рекламы там идёт в «остальные», а сделки других воронок не считаем
    const L = LETTERS[brand], mine = leads.filter(d => d.ad[0] === L && funnel.main.includes(d.cat)), from = d => d.ad.slice(2), file = files[brand] || {};
    const spend = group(days.filter(d => sort.ads.get(d.adId)?.[0] === L && (d.spent || d.people || d.clicks)), d => `${d.date} ${sort.ads.get(d.adId)}`,
      d => ({ date: d.date, ad: sort.ads.get(d.adId).slice(2), people: 0, spent_usd: 0, complete: d.date < today ? 'yes' : 'no', reach: 0, views3s: 0, thruplay: 0, wa_clicks: 0 }),
      (z, d) => { z.people += d.people; z.spent_usd = Math.round((z.spent_usd + d.spent) * 100) / 100; z.reach += d.reach; z.views3s += d.views; z.thruplay += d.thru; z.wa_clicks += d.clicks; }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (!spend.length) continue;
    const table = group(mine, d => `${bday(d.created)} ${d.ad}`, d => ({ date: bday(d.created), from: from(d), deals: 0, fresh: 0, open: 0, closed: 0, sold: 0, sold_som: 0, sold_nosum: 0 }), (z, d) => {
      z.deals++;
      if (d.sale) { z.sold++; z.sold_som += d.sale.som; if (!d.sale.som) z.sold_nosum++; } else if (d.sem === 'F') z.closed++; else { z.open++; if (isNew(d)) z.fresh++; }
    }).sort(byDay);
    const total = group(table, r => r.from, r => ({ from: r.from, deals: 0, closed: 0, open: 0, sold: 0, sold_som: 0, sold_nosum: 0 }), (z, r) => { for (const k of ['deals', 'closed', 'open', 'sold', 'sold_som', 'sold_nosum']) z[k] += r[k]; });
    const guests = all.filter(d => funnel.main.includes(d.cat) && d.ad?.[0] !== L);
    const other = group(guests, d => `${bday(d.created)} ${d.ad ? (d.ad === 'X' ? 'x' : 'd') : d.how}`, d => ({ date: bday(d.created), kind: 'другое', from: d.ad === 'X' ? 'Реклама другого направления, тот же номер' : d.ad ? `Реклама ${LETTER[d.ad[0]].toUpperCase()}` : OTHER[d.how] || OTHER.manual, deals: 0 }), z => { z.deals++; });
    const months = [...new Set([...spend, ...table].map(r => r.date.slice(0, 7)))].sort(), steps = [];
    let losses = [];
    for (const month of months) {
      const x = reasons({ month, letter: L, today, days: spend.filter(d => d.date.startsWith(month)), leads: mine.filter(d => bday(d.created).startsWith(month)), unseen: guests.filter(d => d.how === 'unseen' && bday(d.created).startsWith(month)).length });
      steps.push(...x.steps); losses.push(...x.losses);
    }
    losses = group(losses, l => `${l.step} ${l.reason}`, l => ({ ...l, n: 0 }), (z, l) => { z.n += l.n; });
    const live = new Set(units.filter(u => u.status === 'ACTIVE').map(u => sort.ads.get(u._id))), was = new Map((file.crm || []).map(c => [c.ad, c]));
    const roll = group(spend, r => r.ad, r => ({ name: r.ad, days: [] }), (z, r) => z.days.push(r));
    const crm = roll.map(a => verdict({ ...a, today, active: live.has(`${L}|${a.name}`), sale: (r => r && { sold: r.sold, som: r.sold_som })(total.find(t => t.from === a.name)), text: rules.about[`${L}|${a.name}`] || was.get(a.name)?.about }));
    const pics = new Map((file.ads || []).map(a => [a.ad, { ...a }]));   // ссылку и обложку, которых нет в файле, берём из Meta
    for (const [id, ad] of sort.ads) {
      const u = sort.unit.get(id), name = ad.slice(2); if (ad[0] !== L || !u || !(u.cover || u.url)) continue;
      const a = pics.get(name) || { ad: name, title: name, url: '', cover: '' }, url = /^https:\/\/(www\.)?instagram\.com\/[\w./-]+$/.test(u.url) ? u.url : '';
      pics.set(name, { ...a, url: a.gone ? a.url : a.url || url, cover: a.cover || u.cover || '' });
    }
    const sales = won.filter(d => funnel.won.includes(d.cat));
    brands[brand] = {
      days: spend, crm, bitrixads: [...table.map(r => ({ date: r.date, kind: /не видно/.test(r.from) ? 'реклама, ролик не виден' : 'реклама', from: r.from, deals: r.deals })), ...other].sort(byDay),
      bitrix: funnel.main.flatMap(cat => Object.entries(stages[cat] || {}).filter(([, n]) => n > 0).map(([id, n]) => ({ date: today, stage: names[id] || id, deals: n }))),
      result: total, leads: table, steps, losses,
      sales: group(mine.filter(d => d.sale), d => `${d.sale.day} ${d.ad}`, d => ({ date: d.sale.day, from: from(d), sold: 0, sold_som: 0, sold_nosum: 0 }), (z, d) => { z.sold++; z.sold_som += d.sale.som; if (!d.sale.som) z.sold_nosum++; }).sort(byDay),
      won: group(sales, d => bday(d.moved), d => ({ date: bday(d.moved), sold: 0, sold_som: 0, sold_nosum: 0, repeat: 0, repeat_som: 0, note: '' }), (z, d) => {
        z.sold++; z.sold_som += d.sum; if (!d.sum) z.sold_nosum++;
        if (again(d)) { z.repeat++; z.repeat_som += d.sum; }
        if (d.sum >= 1e6) z.note = `${dayName(z.date)} ${int(d.sum)} сом это одна сделка.`;
      }).sort((a, b) => (a.date < b.date ? -1 : 1)),
      wonNote: '', months: months.filter(m => rates[m]).map(m => ({ month: m, rate: rates[m].rate, rate_date: rates[m].date, note: rules.monthNotes[brand]?.[m] || '' })),
      notes: file.notes || [], ads: [...pics.values()],
    };
  }
  return { brands, fresh: sort.fresh };
}

module.exports = { tables, soldLeads, repeats, verdict, dayName, UNKNOWN };
