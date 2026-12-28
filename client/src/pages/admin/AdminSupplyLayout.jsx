import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { supplyHome } from '../../constants/roles';
import AdminTabsLayout from './AdminTabsLayout';

// Склад целиком: чего не хватает, сколько должно лежать и от кого везём.
//
// Права у вкладок разные, поэтому пункт меню ведёт не на одну и ту же вкладку,
// а на ту, что открыта роли (supplyHome в constants/roles.js).
const TABS = [
  { to: '/admin/receive-alerts',  label: 'Оповещения о приёмке' },
  { to: '/admin/out-of-stock',    label: 'Нет в наличии' },
  { to: '/admin/buffer-stock',    label: 'Буферный запас',
    roles: ['owner', 'editor', 'designer'] },
  { to: '/admin/suppliers',       label: 'Поставщики',
    roles: ['owner', 'navigator', 'warehouse', 'designer'] },
];

// Прежний адрес «Поступлений»: на него остались ссылки в старых сообщениях Telegram
export function SupplyHome() {
  const { user } = useAuth();
  return <Navigate to={supplyHome(user?.role)} replace />;
}

export default function AdminSupplyLayout() {
  return <AdminTabsLayout tabs={TABS} />;
}
