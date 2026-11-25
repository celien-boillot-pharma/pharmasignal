import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell } from '@/components/AppShell';
import { ToastProvider, TooltipProvider } from '@/components/ui';
import { AdminPage, ComingSoon, ConnectorsPage, ForbiddenPage, SuppressionPage } from '@/features/admin-pages';
import { AuthGate, useAuth } from '@/features/auth';
import { DashboardPage } from '@/features/dashboard';
import { OrganizationDetailPage } from '@/features/organization-detail';
import { OrganizationsPage, orgSearchSchema } from '@/features/organizations';
import { ScoringPage } from '@/features/scoring';
import { SignalsPage } from '@/features/signals';
import { ApiError } from '@/lib/api';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    },
  },
});

const rootRoute = createRootRoute({ component: AppShell });
const route = <P extends string>(path: P, component: () => React.ReactNode) => createRoute({ getParentRoute: () => rootRoute, path, component });

const AdminGuard = () => (useAuth().can('admin') ? <AdminPage /> : <ForbiddenPage />);

const orgsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/officines',
  validateSearch: orgSearchSchema,
  component: function Orgs() {
    return <OrganizationsPage search={orgsRoute.useSearch()} />;
  },
});
const orgRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/officines/$id',
  component: function Org() {
    const { id } = orgRoute.useParams();
    return <OrganizationDetailPage key={id} id={id} />;
  },
});

const routeTree = rootRoute.addChildren([
  route('/', DashboardPage),
  orgsRoute,
  orgRoute,
  route('/signaux', SignalsPage),
  route('/scoring', ScoringPage),
  route('/blacklists', SuppressionPage),
  route('/connecteurs', ConnectorsPage),
  route('/admin', AdminGuard),
  route('/listes', () => (
    <ComingSoon title="Listes" phase={6}>Segments dynamiques construits avec le même constructeur de conditions que les blacklists, et 9 playbooks prêts à l’emploi.</ComingSoon>
  )),
  route('/envois', () => (
    <ComingSoon title="Envois" phase={7}>Préparation des envois, revue contact par contact des variables personnalisées, validation humaine puis push lemlist (dry-run par défaut).</ComingSoon>
  )),
  route('/carte', () => <ComingSoon title="Carte" phase={2}>Carte MapLibre des officines par département et commune, colorées par température.</ComingSoon>),
  route('/revue', () => <ComingSoon title="Revue d’identité" phase={2}>Rapprochements à faible confiance et doublons à fusionner.</ComingSoon>),
]);

const router = createRouter({ routeTree, defaultPreload: 'intent' });
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ToastProvider>
          <AuthGate>
            <RouterProvider router={router} />
          </AuthGate>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
