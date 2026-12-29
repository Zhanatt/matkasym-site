// Маткасым → Лалафо: заполнение формы lalafo.kg/ad/post.
//
// Шаги — те же, что делает человек:
//   1. фото в «Добавить фото» и текст в «Описание»;
//   2. «Создать вручную»;
//   3. «Категория → Выбрать», поиск по последнему звену и выбор подсказки с нужным путём;
//   4. город, цена;
//   5. режим «confirm»: оставляем форму человеку, он проверяет и жмёт «Разместить»;
//      режим «auto»: жмём «Разместить» сами.
// Успех видит фоновая часть: вкладка уходит со страницы подачи.
//
// Классы на Лалафо — хэшированные CSS-модули (LFButton_LFButton__cJp8r), поэтому ищем
// по началу имени класса и по тексту, а не по точному классу.

(() => {
  if (window.__matkasymLalafo) return;
  window.__matkasymLalafo = true;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

  async function waitFor(fn, ms = 15000, step = 300) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  // React следит за value через свой сеттер: присваивание el.value он не заметит
  function setValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const visible = el => !!el && el.offsetParent !== null;
  const byText = (sel, text) => [...document.querySelectorAll(sel)].find(e => visible(e) && norm(e.innerText) === norm(text));

  // Плашка сверху страницы: что сделано и что осталось человеку
  function banner(text, kind = 'info') {
    let el = document.getElementById('matkasym-lalafo-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'matkasym-lalafo-banner';
      Object.assign(el.style, {
        position: 'fixed', top: '10px', left: '50%', transform: 'translateX(-50%)', zIndex: 2147483647,
        maxWidth: '560px', padding: '12px 16px', borderRadius: '12px', font: '600 14px/1.4 sans-serif',
        boxShadow: '0 6px 24px rgba(0,0,0,.2)', whiteSpace: 'pre-line',
      });
      document.body.appendChild(el);
    }
    const colors = { info: ['#eff6ff', '#1e3a8a'], ok: ['#f0fdf4', '#166534'], warn: ['#fffbeb', '#92400e'], bad: ['#fef2f2', '#991b1b'] }[kind];
    el.style.background = colors[0]; el.style.color = colors[1];
    el.textContent = 'Маткасым → Лалафо\n' + text;
  }

  const toFile = p => {
    const bin = atob(p.b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return new File([buf], p.name, { type: p.type });
  };

  async function putPhotos(photos) {
    const input = await waitFor(() => document.querySelector('input#imageUploadInput, input[type=file][accept*=image]'));
    if (!input) throw new Error('Не нашёл поле «Добавить фото» — возможно, вы не вошли в аккаунт');
    const dt = new DataTransfer();
    photos.forEach(p => dt.items.add(toFile(p)));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    // Ждём, пока миниатюры загрузятся на Лалафо
    await sleep(2000 + photos.length * 1500);
  }

  async function putDescription(text) {
    const ta = await waitFor(() => document.querySelector('textarea[name="posting-description"]') || [...document.querySelectorAll('textarea')].find(visible));
    if (!ta) throw new Error('Не нашёл поле «Описание»');
    setValue(ta, text);
    await sleep(500);
  }

  async function manual() {
    const btn = await waitFor(() => byText('button', 'Создать вручную'), 8000);
    if (btn) { btn.click(); await sleep(1500); }
  }

  async function pickCategory(path) {
    const parts = String(path || '').split(/›|>|•|\//).map(norm).filter(Boolean);
    if (!parts.length) throw new Error('У объявления не указана категория Лалафо');
    const leaf = parts[parts.length - 1];

    // Первая кнопка «Выбрать» на форме — у категории (ниже такие же у «Состояния» и «Доставки»)
    const open = await waitFor(() => byText('button', 'Выбрать'), 10000);
    if (!open) throw new Error('Не нашёл поле «Категория»');
    open.click();

    const search = await waitFor(() => document.querySelector('input.LFSearchInput, input[placeholder*="Поиск в категориях"]'));
    if (!search) throw new Error('Не открылось окно выбора категории');
    setValue(search, leaf);

    // Подсказка: <p>Ведра для мусора</p><p><span>в</span><span>Дом и сад</span>…<span>Ведра для мусора</span></p>
    const items = () => [...document.querySelectorAll('div[class*="SearchSuggestionItem__"]')].filter(visible);
    const pathOf = el => {
      const p = el.querySelectorAll('p');
      const segs = p[1] ? [...p[1].querySelectorAll('span')].map(s => s.textContent.trim()).filter(t => t && t !== 'в') : [];
      return { name: norm(p[0]?.textContent), segs: segs.map(norm), text: segs.join(' › ') };
    };
    // Список обновляется с задержкой: ждём, пока в нём появится наше последнее звено
    await waitFor(() => items().some(el => pathOf(el).name.includes(leaf)), 8000);
    const list = items().map(el => ({ el, ...pathOf(el) }));
    const hit = list.find(x => x.name === leaf && parts.every(p => x.segs.includes(p)))
      || (parts.length === 1 && list.find(x => x.name === leaf));
    if (!hit) {
      const seen = [...new Set(list.slice(0, 6).map(x => x.text))].join('; ');
      throw new Error(`Категория «${path}» не нашлась. Лалафо предлагает: ${seen || 'ничего'}`);
    }
    hit.el.click();
    await sleep(1500);
  }

  async function pickCity(city) {
    if (!city) return;
    const box = [...document.querySelectorAll('[class*="LFSelect_selectInput"]')].find(e => /город/i.test(e.innerText) || /город/i.test(e.closest('div')?.parentElement?.innerText || ''));
    if (!box) throw new Error('Не нашёл поле «Город»');
    if (norm(box.innerText) === norm(city)) return;
    box.click();
    const opt = await waitFor(() => [...document.querySelectorAll('li[class*="LFSelectList_option"]')].find(li => norm(li.innerText) === norm(city)), 5000);
    if (!opt) throw new Error(`Город «${city}» не нашёлся в списке`);
    opt.click();
    await sleep(500);
  }

  async function putPrice(price) {
    if (!price) return;   // пусто — «Договорная»
    const input = document.querySelector('input[type=number][placeholder*="Договорн"]') || document.querySelector('input[type=number]');
    if (!input) throw new Error('Не нашёл поле «Цена»');
    setValue(input, String(price));
    await sleep(300);
  }

  const pageErrors = () => [...document.querySelectorAll('[class*="rror"]')]
    .filter(visible).map(e => e.innerText.trim()).filter(t => t && t.length < 120);

  async function run({ item, mode, photos }) {
    const steps = [];
    const report = result => chrome.runtime.sendMessage({ type: 'result', result });
    try {
      banner(`Заполняю: ${item.title}`);
      await putPhotos(photos); steps.push('фото');
      await putDescription(item.description); steps.push('описание');
      await manual();
      await pickCategory(item.category); steps.push('категория');
      await pickCity(item.city); steps.push('город');
      await putPrice(item.price); steps.push('цена');
    } catch (e) {
      if (mode === 'auto') {
        banner(`Не получилось: ${e.message}`, 'bad');
        report({ ok: false, error: e.message });
        return;
      }
      // Человек рядом: оставляем форму, он доделает сам
      banner(`Заполнил: ${steps.join(', ') || 'ничего'}.\n${e.message}\nДоделайте вручную и нажмите «Разместить».`, 'warn');
      chrome.runtime.sendMessage({ type: 'notify', title: 'Лалафо: доделайте форму', message: e.message });
      return;
    }

    if (mode !== 'auto') {
      banner('Форма заполнена. Проверьте обязательные поля категории и нажмите «Разместить».', 'ok');
      chrome.runtime.sendMessage({ type: 'notify', title: 'Лалафо: объявление готово', message: `${item.title} — проверьте и нажмите «Разместить»` });
      return;
    }

    const publish = byText('button', 'Разместить');
    if (!publish) { report({ ok: false, error: 'Не нашёл кнопку «Разместить»' }); return; }
    banner('Нажимаю «Разместить»…');
    publish.click();
    // Если через 25 секунд мы всё ещё на странице подачи — Лалафо форму не принял
    await sleep(25000);
    if (location.href.startsWith('https://lalafo.kg/ad/post')) {
      const errs = pageErrors();
      const error = 'Лалафо не принял форму' + (errs.length ? ': ' + errs.slice(0, 3).join('; ') : ' — проверьте обязательные поля категории');
      banner(error, 'bad');
      report({ ok: false, error });
    }
  }

  // Лалафо — одностраничное приложение: после «Разместить» адрес может смениться
  // без перезагрузки. Тогда фоновая часть этого не увидит — сообщаем отсюда.
  let filling = false;
  const startHref = location.href;
  setInterval(() => {
    if (filling && location.href !== startHref && !location.href.startsWith('https://lalafo.kg/ad/post')) {
      filling = false;
      chrome.runtime.sendMessage({ type: 'result', result: { ok: true, url: location.href } });
    }
  }, 1000);

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type !== 'fill') return false;
    filling = true;
    reply({ ok: true });
    run(msg);
    return false;
  });
})();
