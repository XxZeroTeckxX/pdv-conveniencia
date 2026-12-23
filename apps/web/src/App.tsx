import { useEffect, useMemo } from 'react';
import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
  RouterProvider,
  useLocation,
  useRouteError,
} from 'react-router';
import { ConnectionBanner } from './components/ConnectionBanner.tsx';
import { EnvironmentBanner } from './components/EnvironmentBanner.tsx';
import { Layout } from './components/Layout.tsx';
import { NumLockBanner } from './components/NumLockBanner.tsx';
import { canReloadNow, serverUpdatedTo } from './connection/connection-state.ts';
import { ServerStatusContext } from './connection/server-status.ts';
import { useServerConnection } from './connection/useServerConnection.ts';
import { AboutScreen } from './screens/AboutScreen.tsx';
import { AuditScreen } from './screens/AuditScreen.tsx';
import { BackupsScreen } from './screens/BackupsScreen.tsx';
import { CashCloseScreen } from './screens/CashCloseScreen.tsx';
import { CashDaysScreen, CashReportScreen } from './screens/CashHistoryScreen.tsx';
import { CashierAppScreen } from './screens/CashierAppScreen.tsx';
import { CashScreen } from './screens/CashScreen.tsx';
import { CategoriesScreen } from './screens/CategoriesScreen.tsx';
import { EntriesScreen, EntryDetailScreen } from './screens/EntriesScreen.tsx';
import { EntryScreen } from './screens/EntryScreen.tsx';
import { HelpScreen } from './screens/HelpScreen.tsx';
import { HomeScreen } from './screens/HomeScreen.tsx';
import { LoginScreen } from './screens/LoginScreen.tsx';
import { MyPinScreen } from './screens/MyPinScreen.tsx';
import { ProductEditScreen } from './screens/ProductEditScreen.tsx';
import { ProductsScreen } from './screens/ProductsScreen.tsx';
import { ReportsScreen } from './screens/ReportsScreen.tsx';
import { PromotionEditScreen, PromotionsScreen } from './screens/PromotionsScreen.tsx';
import { SaleScreen } from './screens/SaleScreen.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ScannerProvider } from './components/ScannerProvider.tsx';
import { hasUnsavedWork } from './components/unsaved-work.ts';
import { useClickGuard } from './components/useClickGuard.ts';
import { saveCart } from './logic/sale-state.ts';
import { SaleDetailScreen, SalesScreen } from './screens/SalesScreen.tsx';
import { SettingsLayout } from './screens/SettingsLayout.tsx';
import { FeesScreen, SettingsScreen } from './screens/SettingsScreen.tsx';
import { UsersScreen } from './screens/UsersScreen.tsx';
import {
  HeldSession,
  SessionProvider,
  useCurrentUser,
  useSession,
} from './session/SessionContext.tsx';

/** Cada endereço (novo, produto 1, produto 2…) começa a tela do zero. */
function ProductEditRoute() {
  const location = useLocation();
  return <ProductEditScreen key={location.pathname + location.search} />;
}

/** Cada endereço (novo, combo 1, combo 2…) começa a tela do zero. */
function PromotionEditRoute() {
  const location = useLocation();
  return <PromotionEditScreen key={location.pathname} />;
}

/** Backup, usuários e histórico: só para o administrador. */
function AdminOnly() {
  return useCurrentUser().role === 'admin' ? <Outlet /> : <Navigate to="/" replace />;
}

/** Erro fora das telas (menu, faixas): segue para o ErrorBoundary de fora, em português. */
function RouteError(): never {
  throw useRouteError();
}

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<Layout />} errorElement={<RouteError />}>
      <Route index element={<HomeScreen />} />
      <Route
        path="venda"
        element={
          <ErrorBoundary
            reset={{
              label: 'Limpar a venda em andamento',
              action: () => {
                saveCart(window.localStorage, []);
              },
            }}
          >
            <SaleScreen />
          </ErrorBoundary>
        }
      />
      <Route path="vendas" element={<SalesScreen />} />
      <Route path="vendas/:id" element={<SaleDetailScreen />} />
      <Route path="caixa" element={<CashScreen />} />
      <Route path="caixa/fechar" element={<CashCloseScreen />} />
      <Route path="caixa/anteriores" element={<CashDaysScreen />} />
      <Route path="caixa/:id" element={<CashReportScreen />} />
      <Route path="produtos" element={<ProductsScreen />} />
      <Route path="produtos/categorias" element={<CategoriesScreen />} />
      <Route path="produtos/novo" element={<ProductEditRoute />} />
      <Route path="produtos/:id" element={<ProductEditRoute />} />
      <Route path="combos" element={<PromotionsScreen />} />
      <Route path="combos/novo" element={<PromotionEditRoute />} />
      <Route path="combos/:id" element={<PromotionEditRoute />} />
      <Route path="entrada" element={<EntryScreen />} />
      <Route path="entradas" element={<EntriesScreen />} />
      <Route path="entradas/:id" element={<EntryDetailScreen />} />
      <Route path="relatorios" element={<ReportsScreen />} />
      <Route path="ajuda" element={<HelpScreen />} />
      <Route path="ajustes" element={<SettingsLayout />}>
        <Route index element={<Navigate to="/ajustes/loja" replace />} />
        <Route path="loja" element={<SettingsScreen />} />
        <Route path="taxas" element={<FeesScreen />} />
        <Route path="pin" element={<MyPinScreen />} />
        <Route path="app-do-caixa" element={<CashierAppScreen />} />
        <Route path="sobre" element={<AboutScreen />} />
        <Route element={<AdminOnly />}>
          <Route path="backup" element={<BackupsScreen />} />
          <Route path="usuarios" element={<UsersScreen />} />
          <Route path="historico" element={<AuditScreen />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>,
  ),
);

/**
 * As telas, com alguém dentro. Se a sessão cai com algo por salvar, elas esperam atrás do PIN,
 * como estavam; sem nada por salvar, começam de novo depois dele.
 */
function Screens() {
  const { info, held, loading } = useSession();
  if (loading) return <p className="soft centered">Conectando…</p>;
  const inside = held?.user ?? null;
  return (
    <>
      {held !== null && inside !== null && (
        <HeldSession info={held}>
          <ErrorBoundary>
            <RouterProvider key={inside.id} router={router} />
          </ErrorBoundary>
        </HeldSession>
      )}
      {(info?.user ?? null) === null && <LoginScreen />}
    </>
  );
}

/** Sem ninguém mexer por este tempo, a tela pode se atualizar. */
const IDLE_BEFORE_RELOAD_MS = 30_000;

export function App() {
  useClickGuard();
  const { status, health, maintenanceMessage, loadedVersion } = useServerConnection();
  const updatedTo = serverUpdatedTo(loadedVersion, health);

  // Servidor atualizado com a tela aberta: recarrega a interface assim que não houver venda
  // em andamento, texto sendo digitado, algo por salvar nem janela aberta, e
  // depois de um tempo sem ninguém mexer: o troco ainda estava na tela. A venda
  // pendente e o carrinho ficam no armazenamento do app e sobreviveriam à recarga, mas esperar
  // evita surpresa no meio.
  useEffect(() => {
    if (updatedTo === null) return;
    let used = Date.now();
    const using = (): void => {
      used = Date.now();
    };
    const tryReload = (): void => {
      if (Date.now() - used < IDLE_BEFORE_RELOAD_MS) return;
      if (document.querySelector('[role="dialog"]') !== null) return;
      const active = document.activeElement;
      const typingWithText =
        (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
        active.value !== '';
      const busy = typingWithText || hasUnsavedWork();
      if (canReloadNow(window.localStorage, busy)) window.location.reload();
    };
    const timer = window.setInterval(tryReload, 2000);
    window.addEventListener('keydown', using, true);
    window.addEventListener('pointerdown', using, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', using, true);
      window.removeEventListener('pointerdown', using, true);
    };
  }, [updatedTo]);
  const server = useMemo(() => ({ status, health }), [status, health]);
  return (
    <div className="app">
      <EnvironmentBanner environment={health?.environment ?? null} />
      <ConnectionBanner status={status} maintenanceMessage={maintenanceMessage} />
      <NumLockBanner />
      {updatedTo !== null && (
        <div className="connection-banner maintenance" role="status">
          <strong>Versão nova ({updatedTo}).</strong> Termine o que está fazendo: a tela se atualiza
          sozinha.
        </div>
      )}
      <ScannerProvider>
        <SessionProvider>
          <ServerStatusContext value={server}>
            <Screens />
          </ServerStatusContext>
        </SessionProvider>
      </ScannerProvider>
    </div>
  );
}
