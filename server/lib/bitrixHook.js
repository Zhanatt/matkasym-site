/**
 * Адрес входящего вебхука Битрикса из переменной окружения. Репозиторий открыт всем, поэтому сам адрес
 * в код, тесты и журнал не пишем: в нём ключ.
 *   BITRIX_WEBHOOK      — заявки, сделки и товары сайта, права: crm
 *   BITRIX_ADS_WEBHOOK  — «Реклама», права: crm и imopenlines
 */
const HOOK = /^https:\/\/[\w-]+\.bitrix24\.[a-z.]+\/rest\/\d+\/[A-Za-z0-9]+(?=\/|$)/;

/** Адрес копируют с кавычками, пробелами и методом на конце («…/profile.json»). Не похоже на вебхук — пустая строка. */
function cleanHook(value) {
  const m = String(value ?? '').trim().replace(/^["'«]+/, '').match(HOOK);
  return m ? `${m[0]}/` : '';
}

function hookFrom(name) {
  const hook = cleanHook(process.env[name]);
  if (!hook && process.env[name]) console.error(`[bitrix] ${name} заполнена, но на адрес вебхука не похожа`);
  return hook;
}

// Отпечаток прежнего ключа: он лежал в открытом репозитории, и вписать его на Render ещё раз нельзя
const LEAKED = 'fc2bc3772f4affc3';
const isLeaked = hook => require('crypto').createHash('sha256').update(cleanHook(hook).split('/').at(-2) || '').digest('hex').slice(0, 16) === LEAKED;

module.exports = { cleanHook, hookFrom, isLeaked };
