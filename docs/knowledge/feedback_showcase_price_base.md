---
name: showcase-price-base
description: Цена на витрине matkasym-site — SHAAR всё из Matkasym; HOME розничная и оптовая из Make-in, дилерская из Matkasym
---

Для SHAAR на сайт идут только прайсы базы Matkasym, для HOME розничная и оптовая — из Make-in, дилерская — из Matkasym (уточнил пользователь 25.12.2026; до этого у HOME все три шли из Make-in).

**Why:** загрузка прайса раньше писала на витрину цену Make-in всем товарам из Make-in — баки 120 л/1100 л (SHAAR, есть в обеих базах) показывали 3850 вместо 4110 из прайса Matkasym, и пользователь видел «загрузил — цены не поменялись».

**How to apply:** правило живёт в `SHOWCASE_PRICE_BASE`/`writesShowcasePrice(product, base, type)` (`server/lib/stockBases.js`); им пользуются прайс Excel (`POST /admin/upload-prices`), цены из 1С (`lib/feedPrices.js`) и карточка в сете (`lib/setView.js`). Правило строгое: нет товара или цены в своей базе — на карточке остаётся прежняя цена, чужую не подставляем. Закупочная и KYZMAT — по-старому. Q-top (тенге) на витрину не пишет никогда. Перенос уже загруженных цен — `scripts/resync-showcase-prices.js` (трогает только товары, у которых сменилась база-источник; расхождения дилерских цен у HOME на 2–3 % — ручные правки, их не трогать). См. matkasym-site-project.

Диагностика «прайс загрузил, а результат 0»: каждый загруженный файл лежит в Cloudinary `matkasym/price-uploads/price_<base>_<type>_<ts>` (raw) — скачать и прогнать `parsePriceRows`; часто это повторная загрузка того же файла.
