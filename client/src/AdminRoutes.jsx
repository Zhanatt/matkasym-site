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
import AdminFrontmen      from './pages/admin/AdminFrontmen';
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
import AdminPublish         from './pages/admin/AdminPublish';
import AdminPublishFlow     from './pages/admin/AdminPublishFlow';
import AdminPublishAccounts from './pages/admin/AdminPublishAccounts';
import AdminPublishHistory  from './pages/admin/AdminPublishHistory';
import AdminReviewLayout from './pages/admin/AdminReviewLayout';
import AdminCatalogLayout from './pages/admin/AdminCatalogLayout';
import AdminNoSet from './pages/admin/AdminNoSet';
import AdminVideoLayout from './pages/admin/AdminVideoLayout';
import AdminSalesLayout from './pages/admin/AdminSalesLayout';
import AdminSupplyLayout from './pages/admin/AdminSupplyLayout';
import AdminRequestsLayout from './pages/admin/AdminRequestsLayout';
import AdminProductReview from './pages/admin/AdminProductReview';
import AdminReviewResults from './pages/admin/AdminReviewResults';
import AdminReviewVotes   from './pages/admin/AdminReviewVotes';
import AdminReceiveAlerts from './pages/admin/AdminReceiveAlerts';
import AdminPendingReceive from './pages/admin/AdminPendingReceive';
import AdminVideoSchedule from './pages/admin/AdminVideoSchedule';
import AdminVideoReport from './pages/admin/AdminVideoReport';
import AdminVideoReportDetail from './pages/admin/AdminVideoReportDetail';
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
          <Route path="sets/frontmen" element={<AdminFrontmen />} />
          <Route path="all-catalog"  element={<AdminAllCatalog />} />
          <Route path="nomenclature" element={<AdminNomenclature />} />
          <Route path="no-set"       element={<AdminNoSet />} />
        </Route>
        {/* Прежний адрес живёт: на него есть ссылки и закладки. */}
        <Route path="frontmen" element={<Navigate to="/admin/sets/frontmen" replace />} />


        <Route path="users" element={<AdminUsers />} />
        <Route path="history" element={<AdminHistory />} />
        <Route path="drawings" element={<AdminDrawings />} />
        <Route path="site-changes" element={<AdminSiteChanges />} />
        <Route path="links" element={<AdminLinks />} />
        <Route element={<AdminSalesLayout />}>
          <Route path="sales-chart"          element={<AdminSalesChart />} />
          <Route path="sales-chart/:setSlug" element={<AdminSetSalesChart />} />
          <Route path="agent-sales"          element={<AdminAgentSales />} />
        </Route>
        <Route path="news" element={<AdminNews />} />
        <Route path="news/create" element={<AdminNewsCreate />} />
        <Route path="publish"           element={<AdminPublish />} />
        <Route path="publish/flow"      element={<AdminPublishFlow />} />
        <Route path="publish/accounts"  element={<AdminPublishAccounts />} />
        <Route path="publish/history"   element={<AdminPublishHistory />} />
        <Route element={<AdminRequestsLayout />}>
          <Route path="shop-requests"     element={<AdminShopRequests />} />
          <Route path="tech-requests"     element={<AdminTechRequests />} />
          <Route path="tech-requests/new" element={<AdminTechRequestForm />} />
          <Route path="tech-requests/:id" element={<AdminTechRequestDetail />} />
        </Route>
        {/* Аудит одним разделом: вкладки вместо двух пунктов меню.
            Адреса прежние — старые ссылки и закладки продолжают работать. */}
        <Route path="review" element={<AdminReviewLayout />}>
          <Route index element={<AdminProductReview />} />
          <Route path="results" element={<AdminReviewResults />} />
          <Route path="votes" element={<AdminReviewVotes />} />
        </Route>
        {/* Поступления и поставщики — вкладки одного раздела. Маршрут без
            своего пути: адреса остаются прежними, меняется только обрамление. */}
        <Route element={<AdminSupplyLayout />}>
          <Route path="pending-receive" element={<AdminPendingReceive />} />
          <Route path="receive-alerts"  element={<AdminReceiveAlerts />} />
          <Route path="out-of-stock"    element={<AdminOutOfStock />} />
          <Route path="buffer-stock"    element={<AdminBufferStock />} />
          <Route path="suppliers"       element={<AdminSuppliers />} />
        </Route>
        <Route element={<AdminVideoLayout />}>
          <Route path="video-schedule" element={<AdminVideoSchedule />} />
          <Route path="video-report" element={<AdminVideoReport />} />
          <Route path="video-report/:frontmanId" element={<AdminVideoReportDetail />} />
        </Route>
      </Route>
      {/* Любой другой путь ведёт в админку */}
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
  );
}
