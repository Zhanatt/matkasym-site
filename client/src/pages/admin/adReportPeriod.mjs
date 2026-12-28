/** Какой месяц показать: выбранный в адресе, иначе текущий, а если по нему ещё ничего нет — последний загруженный. */
export const pickMonth = (months, asked, today) => months.find(m => m.month === asked) || months.find(m => m.month === today.slice(0, 7)) || months.at(-1) || null;

/** Ключ ролика из ссылки на пост или рилс. Без него проигрыватель Instagram не открыть. */
export const reelKey = url => String(url || '').match(/^https:\/\/(?:www\.)?instagram\.com\/(?:[\w.]+\/)?(?:p|reel)\/([\w-]+)/)?.[1] || null;
