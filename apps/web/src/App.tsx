import React, { Component, Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { PHASE2_KITCHEN_WAITER_ENABLED, Phase2DisabledScreen } from './core/feature-flags.js';
import type { ModuleRouteProps } from './core/module-types.js';

const StorefrontSurface = lazy(
  () => import('./modules/storefront/index.js') as Promise<{ default: React.ComponentType<ModuleRouteProps> }>,
);
const AdminSurface = lazy(
  () => import('./modules/admin/index.js') as Promise<{ default: React.ComponentType<ModuleRouteProps> }>,
);
const CashierSurface = lazy(
  () => import('./modules/cashier/index.js') as Promise<{ default: React.ComponentType<ModuleRouteProps> }>,
);
const DeliverySurface = lazy(
  () => import('./modules/delivery/index.js') as Promise<{ default: React.ComponentType<ModuleRouteProps> }>,
);
const StockSurface = lazy(
  () => import('./modules/stock/index.js') as Promise<{ default: React.ComponentType<ModuleRouteProps> }>,
);
const TableQrSurface = lazy(
  () => import('./modules/table-qr/index.js') as Promise<{ default: React.ComponentType<ModuleRouteProps> }>,
);

export type SurfaceKey =
  | 'storefront'
  | 'admin'
  | 'cashier'
  | 'delivery'
  | 'stock'
  | 'table-qr'
  | 'phase2-disabled';

export function normalizePathname(rawPathname: string): string {
  const clean = String(rawPathname || '/')
    .split('?')[0]!
    .split('#')[0]!
    .replace(/\/+$/, '') || '/';

  if (clean === '/index.html') return '/';
  if (clean === '/admin.html') return '/admin';
  if (clean === '/admin-login.html') return '/admin-login';
  if (clean === '/privacy.html') return '/privacy';
  if (clean === '/table/index.html') return '/table';
  if (clean === '/table/qr-admin.html') return '/table/qr-admin';
  if (clean === '/portal.html') {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const role = String(params.get('role') || '').toLowerCase();
      if (role === 'delivery') return '/delivery';
      if (role === 'stock' || role === 'stock-user' || role === 'data_user') return '/stock-user';
      if (role === 'waiter') return '/waiter';
      if (role === 'kitchen') return '/kitchen';
    }
    return '/cashier';
  }
  return clean;
}

export function resolveSurfaceKey(routePath: string, routeHash: string): SurfaceKey {
  const normalizedHash = String(routeHash || '').toLowerCase();
  if (
    normalizedHash === '#panel=stock' ||
    normalizedHash === '#panel-stock' ||
    normalizedHash.startsWith('#/inventory/')
  ) {
    return 'stock';
  }

  if (routePath === '/waiter' || routePath === '/kitchen') {
    return PHASE2_KITCHEN_WAITER_ENABLED ? 'cashier' : 'phase2-disabled';
  }
  if (routePath === '/admin' || routePath === '/admin-login') {
    return 'admin';
  }
  if (routePath === '/cashier') {
    return 'cashier';
  }
  if (routePath === '/delivery') {
    return 'delivery';
  }
  if (routePath === '/stock-user') {
    return 'stock';
  }
  if (routePath === '/table' || routePath === '/table/qr-admin') {
    return 'table-qr';
  }
  return 'storefront';
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class ModuleErrorBoundary extends Component<
  { children: React.ReactNode; routeKey: string },
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error || 'Failed to render module'),
    };
  }

  override componentDidUpdate(prevProps: { routeKey: string }): void {
    if (prevProps.routeKey !== this.props.routeKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  override render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[var(--bg-canvas,#FAF8F5)]">
          <div className="max-w-md w-full rounded-2xl bg-white border border-red-200 p-6 text-center space-y-3 shadow-md">
            <div className="text-2xl">⚠️</div>
            <h2 className="text-lg font-bold text-stone-900">Unable to load view</h2>
            <p className="text-xs text-stone-600 break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-[#C8860A] text-white text-sm font-bold cursor-pointer"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function SurfaceLoader(): React.ReactElement {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[var(--bg-canvas,#FAF8F5)] text-stone-700">
      <div className="w-9 h-9 rounded-full border-3 border-amber-200 border-t-[#C8860A] animate-spin" />
      <p className="text-sm font-semibold tracking-tight">Loading LIMRA…</p>
    </div>
  );
}

export function App(): React.ReactElement {
  const [locationState, setLocationState] = useState<{ path: string; hash: string }>(() => ({
    path: typeof window !== 'undefined' ? normalizePathname(window.location.pathname) : '/',
    hash: typeof window !== 'undefined' ? window.location.hash : '',
  }));

  const syncFromWindow = useCallback(() => {
    if (typeof window === 'undefined') return;
    setLocationState({
      path: normalizePathname(window.location.pathname),
      hash: window.location.hash || '',
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.addEventListener('popstate', syncFromWindow);
    window.addEventListener('hashchange', syncFromWindow);
    return () => {
      window.removeEventListener('popstate', syncFromWindow);
      window.removeEventListener('hashchange', syncFromWindow);
    };
  }, [syncFromWindow]);

  const navigate = useCallback(
    (to: string) => {
      if (typeof window === 'undefined') return;
      if (/^https?:\/\//i.test(to)) {
        window.location.assign(to);
        return;
      }
      window.history.pushState({}, '', to);
      syncFromWindow();
    },
    [syncFromWindow],
  );

  const surface = useMemo(
    () => resolveSurfaceKey(locationState.path, locationState.hash),
    [locationState.path, locationState.hash],
  );

  const routeProps: ModuleRouteProps = {
    routePath: locationState.path,
    routeHash: locationState.hash,
    navigate,
  };

  let content: React.ReactElement;
  switch (surface) {
    case 'admin':
      content = <AdminSurface {...routeProps} />;
      break;
    case 'cashier':
      content = <CashierSurface {...routeProps} />;
      break;
    case 'delivery':
      content = <DeliverySurface {...routeProps} />;
      break;
    case 'stock':
      content = <StockSurface {...routeProps} />;
      break;
    case 'table-qr':
      content = <TableQrSurface {...routeProps} />;
      break;
    case 'phase2-disabled':
      content = (
        <Phase2DisabledScreen
          routePath={locationState.path}
          onBack={() => navigate('/')}
        />
      );
      break;
    case 'storefront':
    default:
      content = <StorefrontSurface {...routeProps} />;
      break;
  }

  return (
    <ModuleErrorBoundary routeKey={`${locationState.path}${locationState.hash}`}>
      <Suspense fallback={<SurfaceLoader />}>{content}</Suspense>
    </ModuleErrorBoundary>
  );
}

export default App;
