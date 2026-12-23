/**
 * Запись остатков — по одной. Входов три (админка, бот, автообмен с 1С), запись идёт
 * долго, и две внахлёст перемешали бы остатки и сняли негодный снимок для отката.
 */
let busy = false;

async function withStockLock(fn) {
  if (busy) throw Object.assign(new Error('Идёт другая загрузка остатков. Повторите через пару минут.'), { code: 'STOCK_BUSY' });
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

module.exports = { withStockLock };
