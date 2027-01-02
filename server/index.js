const express      = require('express');
const mongoose     = require('mongoose');
const cors         = require('cors');
const cookieParser = require('cookie-parser');
const compression  = require('compression');
const dotenv       = require('dotenv');
const path         = require('path');

dotenv.config();

const app = express();
app.set('json replacer', require('./lib/purchasePrice').hideCost);   // закупочная цена не уходит ни одним ответом

// Middleware
// Сжатие обязательно: клиентский бандл — 3,4 МБ одним файлом, и без gzip каждый
// заход на сайт съедал столько же трафика. На бесплатном тарифе Render (5 ГБ/мес)
// это выбирало лимит за считанные дни. С gzip те же 3,4 МБ едут примерно как 1 МБ.
app.use(compression());
app.use(cors({ origin: process.env.CLIENT_URL || '*', credentials: true }));
app.use(express.json());
app.use(cookieParser());

// Routes
app.use('/api/brands',   require('./routes/brands'));
app.use('/api/media',    require('./routes/mediaPublic')); // фото из R2 под Instagram (поля до 4:5 / 9:16)
app.use('/api/admin/drawings', require('./routes/drawings')); // чертежи PDF (сайт + бот)
// «Правки сайта» дизайнеров через Claude (GitHub Actions) — ДО /api/admin
const siteChanges = require('./routes/siteChanges');
app.use('/api/admin/site-changes', siteChanges.admin);
// Короткие ссылки со счётчиком переходов (био Instagram) — ДО /api/admin
const shortLinks = require('./routes/shortLinks');
app.use('/api/admin/links', shortLinks.admin);
const stockFeed = require('./routes/stockFeed');       // остатки, которые 1С присылает сама — ДО /api/admin
app.use('/api/admin/stock-feed', stockFeed.admin);
app.use('/api/admin/product-sort', require('./routes/productSort')); // товары по сетам и категориям — ДО /api/admin
app.use('/api/admin/stock-links', require('./routes/stockLinks'));   // карточки и товары 1С — тоже ДО /api/admin
app.use('/api/admin/old-prices', require('./routes/oldPrices'));
app.use('/api/admin/stock-raw', require('./routes/stockRaw'));       // весь справочник 1С с ценами, сырьё тоже, владелец, дизайнер и конструктор — ДО /api/admin     // старые цены, которых нет в 1С, только владелец — ДО /api/admin
app.use('/api/admin/stock-photos', require('./routes/stockPhotos')); // фото из 1С на карточке, все роли админки — ДО /api/admin
app.use('/api/admin/ad-reports', require('./routes/adReports'));     // отчёты по рекламе, владелец и дизайнер — ДО /api/admin
app.use('/api/admin/video', require('./routes/videoChecklist'));     // чеклист видео, все роли админки, кроме конструктора — ДО /api/admin
app.use('/api/admin/comment-bot', require('./routes/commentBot')); // кодовые слова из комментариев Instagram — ДО /api/admin
app.use('/api/admin/lead-source', require('./routes/leadSource')); // источник лида WhatsApp по коду, владелец — ДО /api/admin
const lalafoQueue = require('./routes/lalafoQueue');           // очередь Лалафо: админка — ДО /api/admin
app.use('/api/admin/lalafo-queue', lalafoQueue.admin);
app.use('/api/lalafo-ext', lalafoQueue.ext);                      // расширение Chrome, по ключу
app.use('/api/stock-feed', stockFeed.hook);            // сюда шлёт скрипт с сервера 1С, по ключу
app.use('/api/site-changes', siteChanges.hook);       // отчёты воркфлоу, по секрету
app.use('/api/admin',    require('./routes/admin'));
app.use('/api/auth',     require('./routes/auth'));
app.use('/api/orders',   require('./routes/orders'));
app.use('/api/catalog',  require('./routes/catalog'));  // AI-bot context API
app.use('/api/shop',     require('./routes/shop'));     // Telegram Mini App — магазин в канале
app.use('/api/techlist-approve', require('./routes/techlistApprove')); // «Вернуть на доработку» с комментарием
app.use('/api/techlist-form', require('./routes/techlistForm')); // публичная заявка на техлист → задачи R&D в Битриксе
require('./lib/rndAutoAssign').start(); // R&D-канбан: кто перевёл задачу дальше «Завершённых техлистов» — тот ответственный
app.use('/api/admin/lalafo', require('./routes/lalafo')); // выгрузка сета на Лалафо

// Короткая ссылка на заказ для стикера-ссылки в историях Instagram.
// Не под /api: чем короче путь, тем лучше — длинный URL стикер не принимает.
// Обязательно ДО отдачи React-сборки, иначе /w/* съест SPA-фолбэк.
app.use('/w', require('./routes/wa'));
// /go/home → Instagram: короткая ссылка для био, считает переходы. Тоже ДО SPA-фолбэка.
app.use('/go', shortLinks.go);

// Health check
app.get('/api/health', (req, res) => res.json({ status: 'OK', time: new Date() }));

// Version endpoint — returns server start time; changes on every redeploy
const SERVER_START = Date.now().toString();
app.get('/api/version', (req, res) => res.json({ version: SERVER_START }));

// Фоновый тик по внешнему пингу (cron-job.org / UptimeRobot).
// Нужен, потому что на бесплатном Render сервис засыпает и внутренний таймер не идёт.
// Защищён ключом: ?key=CRON_KEY (или CATALOG_API_KEY как запасной).
// Старый путь /api/telegram-queue/tick оставлен алиасом — на него настроен внешний cron.
app.get(['/api/cron/tick', '/api/telegram-queue/tick'], async (req, res) => {
  const expected = process.env.CRON_KEY || process.env.CATALOG_API_KEY;
  if (expected && req.query.key !== expected) return res.status(403).json({ message: 'forbidden' });
  // Ответы менеджера по заявкам Telegram-магазина: он двигает сделку в Битриксе,
  // мы по смене стадии пишем покупателю в Telegram.
  const { syncShopDeals } = require('./lib/shopDealSync');
  const shopReplies = await syncShopDeals().catch(e => {
    console.error('[shopDealSync]', e.message);
    return 0;
  });
  // 1С должна слать остатки по расписанию и замолчала — один раз на каждую остановку
  const feedSilence = await require('./lib/stockFeed').checkSilence().catch(e => {
    console.error('[stockFeed] silence check failed:', e.message);
    return null;
  });
  // Напоминание владельцу, если выгрузку остатков сегодня так и не прислали
  const { remindIfNoStockToday } = require('./lib/stockBot');
  const stockReminder = await remindIfNoStockToday().catch(e => {
    console.error('[stockBot] reminder failed:', e.message);
    return null;
  });
  // «Реклама» догоняет то, что пропустила, пока сайт спал. Ответа не ждём: проход бывает дольше таймаута пинга
  require('./lib/adSync').ping().catch(e => console.error('[adSync] ping failed:', e.message));
  // Источник лида: код из первого сообщения WhatsApp → в сделку. Работает, только если владелец включил
  require('./lib/leadSource').sweep().catch(e => console.error('[leadSource] sweep failed:', e.message));
  // Бот кодовых слов из комментариев: забирает события из очереди Битрикса. Без ключа и регистрации ничего не делает
  require('./lib/commentBot').sweep().catch(e => console.error('[commentBot] sweep failed:', e.message));
  res.json({ ok: true, shopReplies, feedSilence, stockReminder });
});

// Telegram bot webhook
app.post('/api/telegram-webhook', async (req, res) => {
  try {
    const update = req.body || {};
    const message = update.message;

    // Реакции на посты приходят отдельными типами обновлений без message — не обрабатываем.
    if (update.message_reaction || update.message_reaction_count) return res.sendStatus(200);

    // Кнопки «Принять / Отклонить» под заявкой конструктора
    if (update.callback_query) {
      // «Утвердить / Отклонить» под сообщением о правке сайта (lib/siteChanges.js)
      const handled = await require('./lib/siteChanges').handleTelegramCallback(update.callback_query)
        .catch(e => { console.error('[siteChanges tg]', e.message); return update.callback_query.data?.startsWith('sc:'); });
      if (handled) return res.sendStatus(200);
      // «Применить / Отмена / Откатить» под загрузкой остатков (lib/stockBot.js)
      const stockHandled = await require('./lib/stockBot').handleStockCallback(update.callback_query)
        .catch(e => { console.error('[stockBot cb]', e.message); return update.callback_query.data?.startsWith('st:'); });
      if (stockHandled) return res.sendStatus(200);
      const { handleDrawingCallback } = require('./lib/drawingBot');
      await handleDrawingCallback(update.callback_query).catch(e => console.error('[drawingBot]', e.message));
      return res.sendStatus(200);
    }

    if (!message) return res.sendStatus(200);

    const chatId = message.chat?.id;
    const text = message.text || '';

    // Выгрузка остатков из 1С файлом. Отвечаем Telegram'у сразу: загрузка идёт
    // дольше таймаута вебхука, и он прислал бы тот же файл повторно.
    // PDF в личке — чертёж от конструктора (lib/drawingBot.js), остальное — остатки.
    if (message.document) {
      res.sendStatus(200);
      const { handleDrawingDocument, isPdf } = require('./lib/drawingBot');
      if (message.chat?.type === 'private' && isPdf(message.document)) {
        handleDrawingDocument(message).catch(e => console.error('[drawingBot]', e.message));
        return;
      }
      const { handleStockDocument } = require('./lib/stockBot');
      handleStockDocument(message).catch(e => console.error('[stockBot]', e.message));
      return;
    }

    // Регистрация конструктора: /konstruktor и ответ с именем
    if (text && message.chat?.type === 'private') {
      const { handleDrawingText } = require('./lib/drawingBot');
      const handled = await handleDrawingText(message).catch(e => { console.error('[drawingBot]', e.message); return false; });
      if (handled) return res.sendStatus(200);
    }

    // /start userId — привязка аккаунта
    if (text.startsWith('/start ')) {
      const userId = text.split(' ')[1];
      if (userId && userId.match(/^[a-f0-9]{24}$/i)) {
        const User = require('./models/User');
        const user = await User.findByIdAndUpdate(userId, { telegramChatId: String(chatId) }, { new: true });
        if (user) {
          // Принятый в боте конструктор привязал аккаунт сайта — делаем его конструктором и там
          const Konstruktor = require('./models/Konstruktor');
          if (await Konstruktor.exists({ chatId: String(chatId), status: 'approved' })) {
            await require('./lib/drawingBot').promoteSiteUser(chatId).catch(e => console.error('[drawingBot] promote', e.message));
          }
          const { sendTelegramMessage } = require('./lib/telegram');
          await sendTelegramMessage(chatId, `✅ Telegram привязан к аккаунту <b>${user.name}</b>!\n\nТеперь ты будешь получать уведомления о новостях сюда.`);
        }
      }
    } else if (/^\/start\b/.test(text) && message.chat?.type === 'private') {
      // Покупатель из канала. Диалог с ботом нужен не ради приветствия: без него
      // Telegram не даст написать первым, и уведомление «товар снова в наличии» не дойдёт.
      const { sendTelegramMessage } = require('./lib/telegram');
      const { APP_LINK } = require('./lib/shopNotify');
      await sendTelegramMessage(chatId,
        '👋 Это бот MATKASYM — товары для дома.\n\n' +
        'Откройте магазин, выберите товар и нажмите «Уточнить наличие»: менеджер проверит остаток ' +
        'и свяжется с вами. Если товара не будет — сообщим сюда, как только он появится на складе.',
        { reply_markup: { inline_keyboard: [[{ text: '🛍 Открыть магазин', url: APP_LINK() }]] } });
    }

    res.sendStatus(200);
  } catch (e) {
    console.error('[Telegram Webhook]', e.message);
    res.sendStatus(200);
  }
});

// Serve React build in production
if (process.env.NODE_ENV === 'production') {
  const clientBuild = path.join(__dirname, '../client/dist');
  // В именах файлов сборки есть хеш (index-DC_VoRZH.js), поэтому их можно кэшировать
  // навсегда: после нового деплоя имя другое и браузер скачает новое сам.
  // Раньше кэш-заголовков не было — при каждом обновлении версии всё качалось заново.
  app.use(express.static(clientBuild, {
    setHeaders: (res, filePath) => {
      // Vite кладёт в assets/ только файлы с хешем в имени (index-Dtiv0LFe.js)
      if (/[\\/]assets[\\/]/.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));
  app.get('*', (req, res) => {
    // index.html кэшировать нельзя: в нём ссылки на файлы сборки
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(clientBuild, 'index.html'));
  });
}

// Connect to MongoDB
mongoose
  .connect(process.env.MONGO_URI)
  .then(async () => {
    console.log('✅ MongoDB подключён');


    // Migration: остаток, накопленный до разделения баз 1С, — это остаток Make-in.
    // Обязана пройти до первой загрузки остатков: stock считается как сумма stockByBase,
    // и без неё сумма нулей обнулила бы весь сайт.
    // Условие «все базы по нулям, а stock > 0» делает её идемпотентной: товар,
    // у которого остаток уже разложен по базам, второй раз не тронется.
    try {
      const Product = require('./models/Product');
      const r = await Product.updateMany(
        {
          stock: { $gt: 0 },
          $or: [{ stockByBase: { $exists: false } }, {
            'stockByBase.makein': { $in: [0, null] },
            'stockByBase.matkasym': { $in: [0, null] },
            'stockByBase.qtop': { $in: [0, null] },
            // Без этого условия трубы (остаток только на складе трубопроката)
            // при каждом деплое получали makein = stock, и следующая загрузка
            // Matkasym удваивала их остаток (16 труб, сентябрь–декабрь 2026).
            'stockByBase.tubes': { $in: [0, null] },
          }],
        },
        [{ $set: { 'stockByBase.makein': '$stock' } }],
      );
      if (r.modifiedCount) console.log(`✅ Migration: stockByBase.makein проставлен у ${r.modifiedCount} товаров`);
    } catch (e) {
      console.error('⚠️ Migration stockByBase failed:', e.message);
    }

    // Migration: заявки на заказ перешли с двух статусов (active/done) на этапы.
    // Старое 'active' → 'new' (Новые заявки); 'done' остаётся.
    try {
      const ProductRequest = require('./models/ProductRequest');
      const r = await ProductRequest.updateMany({ status: 'active' }, { $set: { status: 'new' } });
      if (r.modifiedCount) console.log(`✅ Migration: заявок active→new: ${r.modifiedCount}`);
    } catch (e) {
      console.error('⚠️ Migration product-request stages failed:', e.message);
    }

    // Предпросмотр «Правок сайта» (Render PR preview) работает на БОЕВОЙ базе и с теми же
    // ключами: фоновые задачи в нём запускать нельзя — автопубликации ушли бы дважды,
    // бот перенастроился бы. Render ставит IS_PULL_REQUEST=true сам.
    const IS_PREVIEW = process.env.IS_PULL_REQUEST === 'true';
    if (IS_PREVIEW) console.log('👀 Предпросмотр PR: фоновые задачи и Telegram-настройки пропущены');

    if (!IS_PREVIEW) {
    // «Правки сайта»: этот деплой мог принести утверждённые правки — сказать авторам, что можно смотреть
    setTimeout(() => require('./lib/siteChanges').checkAllDeployed().catch(e => console.error('[siteChanges]', e.message)), 15_000);

    // Реакции Telegram приходят только тем, кто на них подписан: вебхук заведён
    // снаружи, и в его allowed_updates этих типов нет — дописываем при старте.
    require('./lib/telegram').ensureWebhookUpdates()
      .then(r => { if (!r.ok) console.log('[telegram] подписка на реакции не настроена:', r.reason); })
      .catch(e => console.error('[telegram] ensureWebhookUpdates:', e.message));
    // Меню команд бота: общее (вход в регистрацию конструктора) и меню чертежей владельцам
    require('./lib/drawingBot').setDefaultCommands()
      .catch(e => console.error('[drawingBot] setDefaultCommands:', e.message));

    // Цены, ставшие пустыми до раздела «Старые цены», — туда же (lib/oldPrices.js)
    require('./lib/oldPrices').backfill()
      .then(n => { if (n) console.log(`✅ Старые цены: перенесено ${n}`); })
      .catch(e => console.error('[oldPrices] backfill:', e.message));

    // «Реклама»: сделки из Битрикса, расход из Meta, курс (lib/adSync)
    require('./lib/adSync').run();

    // Внутренний тик каждую минуту (пока сервис не спит).
    // Дублируется внешним cron-пингом /api/cron/tick для надёжности на Render free.
    setInterval(() => {
      // Ответы менеджера по заявкам магазина (см. lib/shopDealSync.js)
      require('./lib/shopDealSync').syncShopDeals()
        .catch(e => console.error('[shopDealSync] interval tick failed:', e.message));
      // …не замолчала ли 1С (lib/stockFeed.js)
      require('./lib/stockFeed').checkSilence()
        .catch(e => console.error('[stockFeed] silence check failed:', e.message));
    }, 60 * 1000);
    }

    app.listen(process.env.PORT, () =>
      console.log(`🚀 Сервер запущен на http://localhost:${process.env.PORT}`)
    );
  })
  .catch(err => {
    console.error('❌ Ошибка подключения к MongoDB:', err.message);
    process.exit(1);
  });
