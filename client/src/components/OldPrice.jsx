import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { adminOldPricesBrief } from '../api';
import './OldPrice.css';

// Старая цена: стояла на карточке, а в 1С её нет (server/lib/oldPrices.js). Видит только владелец, остальным
// сервер её не отдаёт. Приходит отдельно от товаров, поэтому в PDF, выгрузки и расчёты попасть не может.
// Показываем только там, где сама цена пустая.

const MODE_BY_FIELD = { price: 'retail', priceWholesale: 'wholesale', priceDealer: 'dealer' };
const EMPTY = {};
let data = null, at = 0, loading = null;
const subs = new Set();

const load = () => (loading ||= adminOldPricesBrief()
  .then(r => { data = r.data || EMPTY; at = Date.now(); subs.forEach(f => f(data)); })
  .catch(() => {})
  .finally(() => { loading = null; }));
/** После записи или возврата цен */
export const refreshOldPrices = () => { at = 0; if (subs.size) load(); };

/** → { id: { retail: 8000 } }; не владельцу — пусто */
export function useOldPrices() {
  const { user } = useAuth();
  const owner = user?.role === 'owner';
  const [now, setNow] = useState(data || EMPTY);
  useEffect(() => {
    if (!owner) return undefined;
    subs.add(setNow);
    if (data) setNow(data);
    if (Date.now() - at > 60_000) load();
    return () => { subs.delete(setNow); };
  }, [owner]);
  return owner ? now : EMPTY;
}

/** type — retail | wholesale | dealer или поле карточки (priceDealer). otherwise — что показать, если старой цены нет */
export default function OldPrice({ id, type, otherwise = null, short = false }) {
  const price = useOldPrices()[id]?.[MODE_BY_FIELD[type] || type];
  if (!(price > 0)) return otherwise;
  return (
    <span className="old-price" title="Старая цена. В 1С её нет, видите только вы">
      <s>{price.toLocaleString('ru')} сом</s>
      <small>{short ? 'старая' : 'Старая цена, в 1С нет'}</small>
    </span>
  );
}
