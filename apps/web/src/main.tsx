import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell } from '@/components/AppShell';
import { ToastProvider, TooltipProvider } from '@/components/ui';
import { z } from 'zod';
import { ConfirmProvider } from '@/components/primitives';
import { AdminPage, ForbiddenPage, SuppressionPage } from '@/features/admin-pages';
import { ConnectorsPage } from '@/features/connectors';
import { IdentityReviewPage } from '@/features/identity';
import { ListDetailPage, ListsPage } from '@/features/lists';
import { MapPage } from '@/features/map';
import { MeetingsPage } from '@/features/meetings';
import { CrossSellPage } from '@/features/crosssell';
import { GroupementsPage } from '@/features/groupements';
import { GrowthPage } from '@/features/growth';
import { ScenariosPage } from '@/features/scenarios';
import { PushesPage, PushReviewPage } from '@/features/pushes';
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
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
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

const listsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/listes',
  validateSearch: z.object({ new: z.coerce.number().optional().catch(undefined), tab: z.enum(['lists', 'playbooks']).optional().catch(undefined) }),
  component: function Lists() {
    return <ListsPage search={listsRoute.useSearch()} />;
  },
});
const listRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/listes/$id',
  component: function ListDetail() {
    const { id } = listRoute.useParams();
    return <ListDetailPage key={id} id={id} />;
  },
});
const pushRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/envois/$id',
  component: function PushReview() {
    const { id } = pushRoute.useParams();
    return <PushReviewPage key={id} id={id} />;
  },
});

const routeTree = rootRoute.addChildren([
  route('/', DashboardPage),
  orgsRoute,
  orgRoute,
  route('/signaux', SignalsPage),
  route('/rendez-vous', MeetingsPage),
  route('/scoring', ScoringPage),
  route('/blacklists', SuppressionPage),
  route('/connecteurs', ConnectorsPage),
  route('/admin', AdminGuard),
  listsRoute,
  listRoute,
  route('/scenarios', ScenariosPage),
  route('/envois', PushesPage),
  pushRoute,
  route('/carte', MapPage),
  route('/revue', IdentityReviewPage),
  route('/cross-sell', CrossSellPage),
  route('/groupements', GroupementsPage),
  route('/resultats-growth', GrowthPage),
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
          <ConfirmProvider>
            <AuthGate>
              <RouterProvider router={router} />
            </AuthGate>
          </ConfirmProvider>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
