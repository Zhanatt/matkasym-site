import { Routes, Route, Navigate } from 'react-router-dom';
import { useVersionCheck } from './hooks/useVersionCheck';
import AdminLayout        from './pages/admin/AdminLayout';
import AdminLogin         from './pages/admin/AdminLogin';
import AdminResetPassword from './pages/admin/AdminResetPassword';
import AdminDashboard     from './pages/admin/AdminDashboard';
import AdminProductForm   from './pages/admin/AdminProductForm';
import AdminUsers         from './pages/admin/AdminUsers';
import AdminHistory       from './pages/admin/AdminHistory';
import AdminSalesChart    from './pages/admin/AdminSalesChart';
import AdminSetSalesChart from './pages/admin/AdminSetSalesChart';
import AdminAgentSales    from './pages/admin/AdminAgentSales';
import AdminProductView   from './pages/admin/AdminProductView';
import AdminSets          from './pages/admin/AdminSets';
import AdminDrawings      from './pages/admin/AdminDrawings';
import AdminSiteChanges   from './pages/admin/AdminSiteChanges';
import AdminSuppliers     from './pages/admin/AdminSuppliers';
import AdminOutOfStock    from './pages/admin/AdminOutOfStock';
import AdminBufferStock   from './pages/admin/AdminBufferStock';
import AdminNomenclature  from './pages/admin/AdminNomenclature';
import AdminTechRequests     from './pages/admin/AdminTechRequests';
import AdminTechRequestForm  from './pages/admin/AdminTechRequestForm';
import AdminTechRequestDetail from './pages/admin/AdminTechRequestDetail';
import AdminAllCatalog    from './pages/admin/AdminAllCatalog';
import AdminNews         from './pages/admin/AdminNews';
import AdminNewsCreate   from './pages/admin/AdminNewsCreate';
import AdminCatalogLayout from './pages/admin/AdminCatalogLayout';
import AdminNoSet from './pages/admin/AdminNoSet';
import AdminSalesLayout from './pages/admin/AdminSalesLayout';
import AdminSupplyLayout, { SupplyHome } from './pages/admin/AdminSupplyLayout';
import AdminRequestsLayout from './pages/admin/AdminRequestsLayout';
import AdminReceiveAlerts from './pages/admin/AdminReceiveAlerts';
import AdminStockFeed     from './pages/admin/AdminStockFeed';
import AdminOldPrices     from './pages/admin/AdminOldPrices';
import AdminStockRaw      from './pages/admin/AdminStockRaw';
import AdminStockLinks    from './pages/admin/AdminStockLinks';
import AdminVideo         from './pages/admin/AdminVideo';
import AdminSort          from './pages/admin/AdminSort';
import AdminAdReports     from './pages/admin/AdminAdReports';
import AdminLalafo        from './pages/admin/AdminLalafo';
import AdminShopRequests  from './pages/admin/AdminShopRequests';
import AdminLinks         from './pages/admin/AdminLinks';

/**
 * Продакт матрица — всё, что живёт под /admin.
 *
 * Вынесено из App.jsx отдельным модулем, чтобы Vite собрал админку в собственный чанк:
 * Telegram-магазин открывают покупатели с телефона, и качать ради витрины трёхмегабайтную
 * админку они не должны. Пути здесь относительные — компонент подключён как /* .
 */
export default function AdminRoutes() {
  useVersionCheck();   // авто-перезагрузка вкладки после нового деплоя

  return (
    <Routes>
      <Route path="admin/login" element={<AdminLogin />} />
      <Route path="admin/reset-password/:token" element={<AdminResetPassword />} />
      <Route path="admin" element={<AdminLayout />}>
        <Route index element={<AdminDashboard />} />
        <Route path="products/new" element={<AdminProductForm />} />
        <Route path="products/:id" element={<AdminProductView />} />
        <Route path="products/:id/edit" element={<AdminProductForm />} />
        {/* Сеты и закреплённые за ними люди — вкладками одного раздела:
            меню стало слишком длинным, а работа это одна. */}
        {/* Каталог: сеты, люди на них, плоский список карточек и номенклатура
            для 1С. Обёртка без своего пути — адреса страниц не меняются. */}
        <Route element={<AdminCatalogLayout />}>
          <Route path="sets" element={<AdminSets />} />
          <Route path="all-catalog"  element={<AdminAllCatalog />} />
          <Route path="nomenclature" element={<AdminNomenclature />} />
          <Route path="no-set"       element={<AdminNoSet />} />
        </Route>
        {/* Страницы «Фронтмены и дизайнеры» больше нет: старые ссылки и закладки ведут в каталог. */}
        <Route path="sets/frontmen" element={<Navigate to="/admin/sets" replace />} />
        <Route path="frontmen" element={<Navigate to="/admin/sets" replace />} />


        <Route path="users" element={<AdminUsers />} />
        <Route path="history" element={<AdminHistory />} />
        <Route path="drawings" element={<AdminDrawings />} />
        <Route path="site-changes" element={<AdminSiteChanges />} />
        <Route path="links" element={<AdminLinks />} />
        <Route path="stock-feed" element={<AdminStockFeed />} />
        <Route path="old-prices" element={<AdminOldPrices />} />
        <Route path="stock-raw" element={<AdminStockRaw />} />
        <Route path="stock-links" element={<AdminStockLinks />} />
        <Route path="video" element={<AdminVideo />} />
        <Route path="sort" element={<AdminSort />} />
        <Route path="ads" element={<AdminAdReports />} />
        <Route path="lalafo" element={<AdminLalafo />} />
        <Route element={<AdminSalesLayout />}>
          <Route path="sales-chart"          element={<AdminSalesChart />} />
          <Route path="sales-chart/:setSlug" element={<AdminSetSalesChart />} />
          <Route path="agent-sales"          element={<AdminAgentSales />} />
        </Route>
        <Route path="news" element={<AdminNews />} />
        <Route path="news/create" element={<AdminNewsCreate />} />
        <Route element={<AdminRequestsLayout />}>
          <Route path="shop-requests"     element={<AdminShopRequests />} />
          <Route path="tech-requests"     element={<AdminTechRequests />} />
          <Route path="tech-requests/new" element={<AdminTechRequestForm />} />
          <Route path="tech-requests/:id" element={<AdminTechRequestDetail />} />
        </Route>
        {/* Приёмка, наличие и поставщики — вкладки одного раздела. Маршрут без
            своего пути: адреса остаются прежними, меняется только обрамление. */}
        <Route path="pending-receive" element={<SupplyHome />} />
        <Route element={<AdminSupplyLayout />}>
          <Route path="receive-alerts"  element={<AdminReceiveAlerts />} />
          <Route path="out-of-stock"    element={<AdminOutOfStock />} />
          <Route path="buffer-stock"    element={<AdminBufferStock />} />
          <Route path="suppliers"       element={<AdminSuppliers />} />
        </Route>
      </Route>
      {/* Любой другой путь ведёт в админку */}
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
  );
}
