import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CATEGORIES,
  computeNow,
  dayKey,
  detectLowStockItems,
  fmtQty,
  getWeekInfo,
  hasRequiredRole,
  maskStockRowsForRole,
  shiftWeek,
  shouldMaskStockCost,
  todayKey,
  type StockPeriodRow,
} from '@limra/shared';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowLeft,
  ArrowUpCircle,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Layers,
  Lock,
  LogOut,
  Package,
  RefreshCw,
  Search,
  ShieldAlert,
  Warehouse,
} from 'lucide-react';
import { ApiError, apiGet, apiPost } from '../../core/api-client.js';
import {
  fetchMyAccess,
  getSession,
  onAuthStateChange,
  signInWithEmailPassword,
  signOut,
} from '../../core/auth.js';
import type { ModuleRouteProps, StaffAccessProfile } from '../../core/module-types.js';
import {
  enqueueMutation,
  flushOutbox,
  getReferenceCache,
  listOutboxMutations,
  setReferenceCache,
  type OutboxMutationRecord,
} from '../../core/offline-db.js';
import { FifoBatchModal } from './FifoBatchModal.js';
import { StockEntryModal, type StockEntryPayload } from './StockEntryModal.js';
import {
  buildStockDatasetFromApi,
  formatStockInr,
  MASKED_LABEL,
  type StockApiResponse,
} from './types.js';

const STOCK_CACHE_KEY = 'limra_godown_stock_cache_v1';

export default function StockManagerSurface({
  routeHash,
  navigate,
}: ModuleRouteProps): React.ReactElement {
  const [authChecking, setAuthChecking] = useState(true);
  const [profile, setProfile] = useState<StaffAccessProfile | null>(null);
  const [authError, setAuthError] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [currentWeek, setCurrentWeek] = useState(() => getWeekInfo(new Date()));
  const [activeTab, setActiveTab] = useState<'ledger' | 'movements' | 'variance'>('ledger');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  const [stockData, setStockData] = useState<StockApiResponse | null>(null);
  const [loadingStock, setLoadingStock] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [usingCachedOffline, setUsingCachedOffline] = useState(false);
  const [pendingOutbox, setPendingOutbox] = useState<OutboxMutationRecord[]>([]);
  const [toastMsg, setToastMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const [entryModal, setEntryModal] = useState<{ mode: 'IN' | 'OUT'; sku?: string } | null>(null);
  const [batchModalSku, setBatchModalSku] = useState<string | null>(null);

  const isEmbeddedAdminPanel = useMemo(() => {
    const h = String(routeHash || '').toLowerCase();
    return h === '#panel=stock' || h === '#panel-stock' || h.startsWith('#/inventory/');
  }, [routeHash]);

  const showToast = useCallback((text: string, isError = false) => {
    setToastMsg({ text, isError });
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 4000);
    return () => clearTimeout(t);
  }, [toastMsg]);

  const checkSessionAndAccess = useCallback(async () => {
    setAuthChecking(true);
    setAuthError('');
    try {
      const session = await getSession();
      if (!session) {
        setProfile(null);
        return;
      }
      const access = await fetchMyAccess();
      setProfile(access);
    } catch (err) {
      setProfile(null);
      if (err instanceof ApiError && err.isAuthError) {
        setAuthError(err.message);
      } else {
        setAuthError(err instanceof Error ? err.message : 'Unable to verify staff session.');
      }
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkSessionAndAccess();
    const unsub = onAuthStateChange(() => {
      void checkSessionAndAccess();
    });
    return unsub;
  }, [checkSessionAndAccess]);

  const roleAllowed = useMemo(() => {
    if (!profile || !profile.authenticated || !profile.isActive) return false;
    if (hasRequiredRole(profile.role, ['data_user', 'owner', 'admin', 'manager'])) return true;
    if (profile.role === 'cashier') {
      return Boolean(
        profile.sectionToggles['cashier.stock_view'] ||
          profile.sectionToggles['cashier.stock_in_out'],
      );
    }
    return false;
  }, [profile]);

  const canWriteStock = useMemo(() => {
    if (!profile) return false;
    if (hasRequiredRole(profile.role, ['owner', 'admin', 'manager'])) return true;
    if (profile.role === 'data_user') {
      return profile.sectionToggles['data_user.inventory'] !== false;
    }
    if (profile.role === 'cashier') {
      return profile.sectionToggles['cashier.stock_in_out'] === true;
    }
    return false;
  }, [profile]);

  const clientCostMasked = useMemo(() => {
    if (!profile) return true;
    return shouldMaskStockCost({
      role: profile.role,
      sectionToggles: profile.sectionToggles,
    });
  }, [profile]);

  const costMasked = Boolean(clientCostMasked || stockData?.costMasked === true);

  const refreshOutboxCount = useCallback(async () => {
    try {
      const all = await listOutboxMutations(['pending', 'syncing', 'failed', 'conflict']);
      setPendingOutbox(all.filter((m) => m.queueName === 'stock_mutations'));
    } catch {
      setPendingOutbox([]);
    }
  }, []);

  const loadStock = useCallback(async () => {
    if (!roleAllowed) return;
    setLoadingStock(true);
    setLoadError('');
    try {
      const from = dayKey(currentWeek.start);
      const to = dayKey(currentWeek.end);
      const resp = await apiGet<StockApiResponse>('/api/stock', {
        query: { from, to },
      });
      setStockData(resp);
      setUsingCachedOffline(false);
      await setReferenceCache(STOCK_CACHE_KEY, resp, 60 * 60 * 1000);
    } catch (err) {
      if (err instanceof ApiError && err.isAuthError) {
        setLoadError(err.message);
      } else {
        const cached = await getReferenceCache<StockApiResponse>(STOCK_CACHE_KEY, {
          allowStale: true,
        });
        if (cached) {
          setStockData(cached);
          setUsingCachedOffline(true);
          setLoadError('');
        } else {
          setLoadError(err instanceof Error ? err.message : 'Unable to fetch Godown stock ledger.');
        }
      }
    } finally {
      setLoadingStock(false);
      await refreshOutboxCount();
    }
  }, [roleAllowed, currentWeek.start, currentWeek.end, refreshOutboxCount]);

  useEffect(() => {
    void loadStock();
  }, [loadStock]);

  const dataset = useMemo(() => buildStockDatasetFromApi(stockData), [stockData]);
  const liveComputed = useMemo(() => computeNow(dataset), [dataset]);

  const permissionInput = useMemo(
    () => ({
      role: profile?.role || 'data_user',
      sectionToggles: profile?.sectionToggles || {},
    }),
    [profile],
  );

  const displayRows: StockPeriodRow[] = useMemo(() => {
    const apiRows = stockData?.rows;
    const baseRows: StockPeriodRow[] =
      Array.isArray(apiRows) && apiRows.length > 0
        ? apiRows.map((r) => ({
            key: r.key || r.sku || r.id || '',
            id: r.id || r.sku || '',
            sku: r.sku || r.key || '',
            name: r.name || r.sku || 'Item',
            category: r.category || 'Other',
            unit: r.unit || 'pcs',
            min: Number(r.min ?? r.min_stock ?? r.min_qty ?? 0),
            rate: costMasked ? 0 : Number(r.rate ?? r.cost ?? 0),
            supplier: r.supplier || '',
            orphan: Boolean(r.orphan),
            openQty: Number(r.openQty ?? 0),
            openValue: costMasked ? 0 : Number(r.openValue ?? 0),
            openDeficitQty: Number(r.openDeficitQty ?? 0),
            openDeficitValue: costMasked ? 0 : Number(r.openDeficitValue ?? 0),
            netOpenValue: costMasked ? 0 : Number(r.netOpenValue ?? 0),
            inQty: Number(r.inQty ?? 0),
            inValue: costMasked ? 0 : Number(r.inValue ?? 0),
            outQty: Number(r.outQty ?? 0),
            outValue: costMasked ? 0 : Number(r.outValue ?? 0),
            closeQty: Number(r.closeQty ?? r.storedQty ?? r.qty ?? 0),
            closeValue: costMasked ? 0 : Number(r.closeValue ?? 0),
            deficitQty: Number(r.deficitQty ?? 0),
            deficitValue: costMasked ? 0 : Number(r.deficitValue ?? 0),
            netCloseValue: costMasked ? 0 : Number(r.netCloseValue ?? 0),
            deficitCoveredQty: Number(r.deficitCoveredQty ?? 0),
            deficitCoveredValue: costMasked ? 0 : Number(r.deficitCoveredValue ?? 0),
            deficitVariance: costMasked ? 0 : Number(r.deficitVariance ?? 0),
            ledgerVariance: Number(r.ledgerVariance ?? 0),
            hasDiscrepancy: Boolean(r.hasDiscrepancy),
            unitMismatch: Boolean(r.unitMismatch),
            oldestLot: null,
            missingRate: Boolean(r.missingRate),
            status:
              r.status ||
              (Number(r.closeQty ?? 0) < 0
                ? 'Negative'
                : Number(r.closeQty ?? 0) <= 0
                  ? 'Out'
                  : Number(r.min ?? 0) > 0 && Number(r.closeQty ?? 0) <= Number(r.min ?? 0)
                    ? 'Low'
                    : 'OK'),
            hasMovement: Boolean(r.hasMovement || Number(r.inQty ?? 0) > 0 || Number(r.outQty ?? 0) > 0),
          }))
        : liveComputed.rows;

    return maskStockRowsForRole(
      baseRows as unknown as Array<Record<string, unknown>>,
      permissionInput,
    ) as unknown as StockPeriodRow[];
  }, [stockData?.rows, liveComputed.rows, costMasked, permissionInput]);

  const lowStockRows = useMemo(
    () =>
      detectLowStockItems(displayRows as unknown as Array<Record<string, unknown>>) as unknown as StockPeriodRow[],
    [displayRows],
  );

  const varianceRows = useMemo(
    () =>
      displayRows.filter(
        (r) => r.hasDiscrepancy || r.deficitQty > 0 || (!costMasked && r.missingRate),
      ),
    [displayRows, costMasked],
  );

  const categories = useMemo(() => {
    const set = new Set<string>(CATEGORIES);
    displayRows.forEach((r) => {
      if (r.category) set.add(r.category);
    });
    return Array.from(set);
  }, [displayRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return displayRows.filter((r) => {
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
      if (lowStockOnly && r.status !== 'Low' && r.status !== 'Out' && r.status !== 'Negative') {
        return false;
      }
      if (q) {
        return (
          r.name.toLowerCase().includes(q) ||
          r.sku.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [displayRows, categoryFilter, lowStockOnly, searchQuery]);

  const combinedMovements = useMemo(() => {
    const ins = (stockData?.ins || []).map((m) => ({
      id: m.id || `in-${m.sku}-${m.date}`,
      type: 'IN' as const,
      date: m.date || todayKey(),
      sku: m.sku || m.key || '',
      name: m.name || m.description || m.sku || 'Item',
      unit: m.unit || 'pcs',
      qty: Number(m.qty || 0),
      rate: costMasked ? null : Number(m.rate ?? m.costPrice ?? 0),
      amount: costMasked ? null : Number(m.amount ?? 0),
      party: m.supplier || 'Vendor Purchase',
      notes: m.notes || '',
    }));

    const outs = (stockData?.outs || []).map((m) => ({
      id: m.id || `out-${m.sku}-${m.date}`,
      type: 'OUT' as const,
      date: m.date || todayKey(),
      sku: m.sku || m.key || '',
      name: m.name || m.description || m.sku || 'Item',
      unit: m.unit || 'pcs',
      qty: Number(m.qty || 0),
      rate: costMasked ? null : Number(m.rate ?? 0),
      amount: costMasked ? null : Number(m.amount ?? 0),
      party: m.usedBy || 'Kitchen Prep',
      notes: m.notes || '',
    }));

    const q = searchQuery.trim().toLowerCase();
    return [...ins, ...outs]
      .filter((m) => {
        if (!q) return true;
        return (
          m.name.toLowerCase().includes(q) ||
          m.sku.toLowerCase().includes(q) ||
          m.party.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }, [stockData?.ins, stockData?.outs, costMasked, searchQuery]);

  const handleRecordMovement = async (payload: StockEntryPayload) => {
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    if (!isOnline) {
      await enqueueMutation({
        queueName: 'stock_mutations',
        type: `stock_${payload.type.toLowerCase()}`,
        endpoint: '/api/stock',
        method: 'POST',
        payload,
      });
      await refreshOutboxCount();
      showToast(`Offline: queued Stock ${payload.type} for ${payload.sku} in Dexie outbox.`);
      return;
    }

    try {
      await apiPost('/api/stock', payload, { autoIdempotency: true });
      showToast(`Stock ${payload.type} recorded for ${payload.sku}.`);
      await loadStock();
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        throw err;
      }
      // Network/5xx fallback to Dexie offline outbox
      await enqueueMutation({
        queueName: 'stock_mutations',
        type: `stock_${payload.type.toLowerCase()}`,
        endpoint: '/api/stock',
        method: 'POST',
        payload,
      });
      await refreshOutboxCount();
      showToast(`Queued Stock ${payload.type} offline in Dexie outbox (will auto-sync).`);
    }
  };

  const handleFlushOutbox = async () => {
    try {
      const res = await flushOutbox(async (job) => {
        return await apiPost(job.endpoint, job.payload, {
          idempotencyKey: job.idempotencyKey,
        });
      });
      await refreshOutboxCount();
      if (res.synced > 0) {
        showToast(`Synced ${res.synced} queued stock movement(s).`);
        await loadStock();
      } else if (res.failed > 0) {
        showToast(`${res.failed} queued stock movement(s) failed to sync.`, true);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Outbox sync failed.', true);
    }
  };

  const handlePortalLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setAuthError('');
    try {
      const { error } = await signInWithEmailPassword(loginEmail, loginPassword);
      if (error) setAuthError(error.message);
      else await checkSessionAndAccess();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoginBusy(false);
    }
  };

  if (authChecking) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[#faf8f5] text-stone-700 p-6">
        <div className="h-9 w-9 rounded-full border-3 border-amber-200 border-t-[#c8860a] animate-spin" />
        <p className="text-sm font-semibold">Checking Godown Stock session…</p>
      </div>
    );
  }

  if (!profile || !profile.authenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#faf8f5] p-6">
        <div className="w-full max-w-md rounded-2xl border border-[#e7e0d6] bg-white p-6 shadow-lg space-y-5">
          <div className="text-center space-y-2">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#fef8ee] border border-[#fde68a] text-[#c8860a]">
              <Warehouse className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-extrabold text-stone-900">LIMRA · Godown Stock</h1>
            <p className="text-xs text-stone-500">
              Sign in as Stock/Data User, Manager, or Admin to manage Phase-1 Godown Inventory &amp; FIFO batches.
            </p>
          </div>

          {authError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              {authError}
            </div>
          )}

          <form onSubmit={handlePortalLogin} className="space-y-3">
            <div>
              <label htmlFor="stk-login-email" className="block text-xs font-bold text-stone-700 mb-1">
                Staff Email
              </label>
              <input
                id="stk-login-email"
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="stock@limraresturent.in"
                className="w-full rounded-xl border border-[#d6ccc0] px-3 py-2.5 text-sm focus:border-[#c8860a] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="stk-login-pass" className="block text-xs font-bold text-stone-700 mb-1">
                Password
              </label>
              <input
                id="stk-login-pass"
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full rounded-xl border border-[#d6ccc0] px-3 py-2.5 text-sm focus:border-[#c8860a] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loginBusy}
              className="w-full rounded-xl bg-[#c8860a] py-2.5 text-sm font-bold text-white hover:bg-[#a16207] disabled:opacity-60 cursor-pointer"
            >
              {loginBusy ? 'Signing In…' : 'Sign In to Godown Stock'}
            </button>
          </form>

          <div className="flex items-center justify-between pt-2 border-t border-stone-100 text-xs">
            <button
              type="button"
              onClick={() => navigate('/admin-login?redirect=%2Fstock-user')}
              className="font-bold text-[#a16207] hover:underline cursor-pointer"
            >
              Open Staff Login
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="font-semibold text-stone-500 hover:text-stone-800 cursor-pointer"
            >
              Storefront
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!roleAllowed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#faf8f5] p-6">
        <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 text-center space-y-4 shadow-md">
          <ShieldAlert className="mx-auto h-10 w-10 text-red-600" />
          <h1 className="text-lg font-extrabold text-stone-900">Stock Access Restricted</h1>
          <p className="text-xs text-stone-600">
            Role <strong>{profile.role}</strong> does not have permission for Godown Stock management.
          </p>
          <div className="flex justify-center gap-2">
            {profile.portalPath && (
              <button
                type="button"
                onClick={() => navigate(profile.portalPath!)}
                className="rounded-xl bg-[#c8860a] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                Go to My Portal
              </button>
            )}
            <button
              type="button"
              onClick={() => void signOut()}
              className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-bold text-stone-700 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#faf8f5] text-stone-900 pb-12">
      <header className="sticky top-0 z-30 border-b border-[#e7e0d6] bg-white/95 backdrop-blur-xs">
        <div className="mx-auto max-w-7xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {isEmbeddedAdminPanel && (
              <button
                type="button"
                onClick={() => navigate('/admin')}
                className="inline-flex items-center gap-1 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-50 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Admin
              </button>
            )}
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fef8ee] border border-[#fde68a] text-[#c8860a]">
              <Warehouse className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-extrabold tracking-tight text-stone-900">
                LIMRA · Phase-1 Godown Stock Suite
              </h1>
              <p className="text-[11px] text-stone-500">
                {profile.name || profile.email || profile.role} · Role:{' '}
                <strong className="uppercase">{profile.role}</strong>
                {costMasked ? ' · Finance Masked' : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-xl border border-[#d6ccc0] bg-[#faf8f5] px-2 py-1 text-xs font-bold">
              <button
                type="button"
                onClick={() => setCurrentWeek((w) => shiftWeek(w, -1))}
                className="rounded-lg p-1 hover:bg-stone-200 cursor-pointer"
                aria-label="Previous week"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-1.5">
                {currentWeek.title} ({currentWeek.rangeLabel})
              </span>
              <button
                type="button"
                onClick={() => setCurrentWeek((w) => shiftWeek(w, 1))}
                className="rounded-lg p-1 hover:bg-stone-200 cursor-pointer"
                aria-label="Next week"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {canWriteStock && (
              <>
                <button
                  type="button"
                  onClick={() => setEntryModal({ mode: 'IN' })}
                  className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <ArrowDownCircle className="h-4 w-4" /> + Stock IN
                </button>
                <button
                  type="button"
                  onClick={() => setEntryModal({ mode: 'OUT' })}
                  className="inline-flex items-center gap-1 rounded-xl bg-amber-600 px-3 py-2 text-xs font-extrabold text-white hover:bg-amber-700 cursor-pointer"
                >
                  <ArrowUpCircle className="h-4 w-4" /> − Stock OUT
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void loadStock()}
              className="inline-flex items-center gap-1 rounded-xl border border-[#d6ccc0] bg-white px-3 py-2 text-xs font-bold text-stone-700 hover:bg-stone-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingStock ? 'animate-spin' : ''}`} />
              Sync
            </button>

            <button
              type="button"
              onClick={() => void signOut()}
              className="inline-flex items-center gap-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-bold text-stone-700 hover:bg-stone-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" /> Logout
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 space-y-4">
        {toastMsg && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs font-bold ${
              toastMsg.isError
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            {toastMsg.text}
          </div>
        )}

        {costMasked && (
          <div
            className="flex items-center gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-900"
            data-testid="stock-cost-masked-banner"
          >
            <Lock className="h-4 w-4 shrink-0" />
            <span>
              Cost &amp; Profit Visibility: <strong>{MASKED_LABEL}</strong> — Unit purchase prices,
              inventory valuation, and profit margins are hidden for this role while quantities and
              low-stock alerts remain active.
            </span>
          </div>
        )}

        {(usingCachedOffline || pendingOutbox.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs font-bold text-sky-900">
            <span className="inline-flex items-center gap-1.5">
              <CloudOff className="h-4 w-4" />
              {usingCachedOffline ? 'Showing cached offline ledger.' : 'Online.'}{' '}
              {pendingOutbox.length > 0 &&
                `${pendingOutbox.length} queued stock movement(s) in Dexie outbox.`}
            </span>
            {pendingOutbox.length > 0 && (
              <button
                type="button"
                onClick={() => void handleFlushOutbox()}
                className="rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
              >
                Flush Offline Outbox
              </button>
            )}
          </div>
        )}

        {/* Low Stock Alert Banner */}
        {lowStockRows.length > 0 && (
          <section className="rounded-2xl border border-amber-300 bg-[#fef8ee] p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-extrabold text-amber-900">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                Low / Out-of-Stock Alerts ({lowStockRows.length} SKUs)
              </div>
              <button
                type="button"
                onClick={() => setLowStockOnly((v) => !v)}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold border cursor-pointer ${
                  lowStockOnly
                    ? 'bg-[#c8860a] text-white border-[#c8860a]'
                    : 'bg-white text-stone-800 border-[#d6ccc0]'
                }`}
              >
                {lowStockOnly ? 'Showing Low/Out Only (Clear)' : `Filter Low Stock (${lowStockRows.length})`}
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {lowStockRows.slice(0, 8).map((item) => (
                <div
                  key={item.sku}
                  className="inline-flex items-center gap-2 rounded-xl border border-amber-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <span className="font-bold text-stone-900">{item.name}</span>
                  <span
                    className={`font-mono font-extrabold ${
                      item.closeQty <= 0 ? 'text-red-600' : 'text-amber-700'
                    }`}
                  >
                    {fmtQty(item.closeQty)}/{fmtQty(item.min)} {item.unit}
                  </span>
                  {canWriteStock && (
                    <button
                      type="button"
                      onClick={() => setEntryModal({ mode: 'IN', sku: item.sku })}
                      className="rounded-lg bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white cursor-pointer"
                    >
                      +IN
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* KPI Cards */}
        <section className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="rounded-2xl border border-[#e7e0d6] bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase text-stone-500">Tracked SKUs</div>
            <div className="mt-1 text-xl font-black text-stone-900">{displayRows.length}</div>
            <div className="text-[11px] text-stone-500">
              {lowStockRows.length} low / out-of-stock
            </div>
          </div>

          <div className="rounded-2xl border border-[#e7e0d6] bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase text-stone-500">Opening Stock Value</div>
            <div className="mt-1 text-lg font-black font-mono text-stone-900">
              {formatStockInr(stockData?.totals?.openValue ?? null, costMasked)}
            </div>
            <div className="text-[11px] text-stone-500">
              {stockData?.totals?.openItems ?? 0} items on hand
            </div>
          </div>

          <div className="rounded-2xl border border-[#e7e0d6] bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase text-stone-500">Purchases (+ IN)</div>
            <div className="mt-1 text-lg font-black font-mono text-emerald-700">
              {formatStockInr(stockData?.totals?.inValue ?? null, costMasked)}
            </div>
            <div className="text-[11px] text-stone-500">
              {stockData?.totals?.inCount ?? stockData?.ins?.length ?? 0} inward entries
            </div>
          </div>

          <div className="rounded-2xl border border-[#e7e0d6] bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase text-stone-500">Usage (− OUT)</div>
            <div className="mt-1 text-lg font-black font-mono text-amber-700">
              {formatStockInr(stockData?.totals?.outValue ?? null, costMasked)}
            </div>
            <div className="text-[11px] text-stone-500">
              {stockData?.totals?.outCount ?? stockData?.outs?.length ?? 0} outward issues
            </div>
          </div>

          <div className="rounded-2xl border border-[#e7e0d6] bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase text-stone-500">
              Closing Valuation / Margin
            </div>
            <div className="mt-1 text-lg font-black font-mono text-stone-900">
              {formatStockInr(
                stockData?.valuation?.totalCostValue ?? stockData?.totals?.closeValue ?? null,
                costMasked,
              )}
            </div>
            <div className="text-[11px] text-stone-500">
              {costMasked
                ? `Profit Margin: ${MASKED_LABEL}`
                : `Est. Margin: ${stockData?.valuation?.overallMarginPct ?? 0}%`}
            </div>
          </div>
        </section>

        {/* Controls & Tabs */}
        <section className="rounded-2xl border border-[#e7e0d6] bg-white p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab('ledger')}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold cursor-pointer ${
                  activeTab === 'ledger'
                    ? 'bg-stone-900 text-white'
                    : 'bg-[#faf8f5] text-stone-700 hover:bg-stone-200/70'
                }`}
              >
                <Package className="inline h-3.5 w-3.5 mr-1" />
                Godown Ledger ({filteredRows.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('movements')}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold cursor-pointer ${
                  activeTab === 'movements'
                    ? 'bg-stone-900 text-white'
                    : 'bg-[#faf8f5] text-stone-700 hover:bg-stone-200/70'
                }`}
              >
                <Layers className="inline h-3.5 w-3.5 mr-1" />
                In / Out Log ({combinedMovements.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('variance')}
                className={`rounded-xl px-3.5 py-2 text-xs font-bold cursor-pointer ${
                  activeTab === 'variance'
                    ? 'bg-stone-900 text-white'
                    : 'bg-[#faf8f5] text-stone-700 hover:bg-stone-200/70'
                }`}
              >
                <AlertTriangle className="inline h-3.5 w-3.5 mr-1" />
                Deficit &amp; Variance ({varianceRows.length})
              </button>
            </div>

            <div className="relative w-full sm:w-72">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search SKU, item, supplier…"
                className="w-full rounded-xl border border-[#d6ccc0] bg-[#faf8f5] pl-9 pr-3 py-2 text-xs font-semibold text-stone-900 focus:border-[#c8860a] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {activeTab === 'ledger' && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`rounded-full px-3 py-1 text-[11px] font-bold border cursor-pointer ${
                  categoryFilter === 'all'
                    ? 'bg-[#c8860a] text-white border-[#c8860a]'
                    : 'bg-[#faf8f5] text-stone-700 border-[#d6ccc0]'
                }`}
              >
                All Categories
              </button>
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`rounded-full px-3 py-1 text-[11px] font-bold border cursor-pointer ${
                    categoryFilter === cat
                      ? 'bg-[#c8860a] text-white border-[#c8860a]'
                      : 'bg-[#faf8f5] text-stone-700 border-[#d6ccc0]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}

          {loadError ? (
            <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center space-y-2">
              <p className="text-xs font-bold text-red-700">{loadError}</p>
              <button
                type="button"
                onClick={() => void loadStock()}
                className="rounded-xl bg-[#c8860a] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : activeTab === 'ledger' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 text-[10px] uppercase text-stone-500">
                  <tr>
                    <th className="py-2.5 pr-3">Item &amp; SKU</th>
                    <th className="py-2.5 pr-3">Category</th>
                    <th className="py-2.5 pr-3 text-right">Unit Cost</th>
                    <th className="py-2.5 pr-3 text-right">Open</th>
                    <th className="py-2.5 pr-3 text-right">+IN</th>
                    <th className="py-2.5 pr-3 text-right">−OUT</th>
                    <th className="py-2.5 pr-3 text-right">Closing Bal</th>
                    <th className="py-2.5 pr-3 text-right">Closing Value</th>
                    <th className="py-2.5 pr-3 text-center">Alert Status</th>
                    <th className="py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-8 text-center text-stone-500">
                        No stock items match your filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => (
                      <tr key={row.sku} className="hover:bg-[#faf8f5]">
                        <td className="py-2.5 pr-3">
                          <div className="font-bold text-stone-900">{row.name}</div>
                          <div className="font-mono text-[11px] text-indigo-700">
                            {row.sku} · {row.unit}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 text-stone-600">{row.category}</td>
                        <td className="py-2.5 pr-3 text-right font-mono">
                          {formatStockInr(row.rate, costMasked)}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono">{fmtQty(row.openQty)}</td>
                        <td className="py-2.5 pr-3 text-right font-mono text-emerald-700 font-bold">
                          {row.inQty > 0 ? `+${fmtQty(row.inQty)}` : '—'}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono text-amber-700 font-bold">
                          {row.outQty > 0 ? `−${fmtQty(row.outQty)}` : '—'}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-extrabold">
                          {fmtQty(row.closeQty)} {row.unit}
                          {row.deficitQty > 0 && (
                            <div className="text-[10px] text-red-600">
                              Deficit −{fmtQty(row.deficitQty)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-bold">
                          {formatStockInr(row.closeValue, costMasked)}
                        </td>
                        <td className="py-2.5 pr-3 text-center">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              row.status === 'Negative' || row.status === 'Out'
                                ? 'bg-red-100 text-red-800'
                                : row.status === 'Low'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {row.status} (Min {fmtQty(row.min)})
                          </span>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap space-x-1">
                          <button
                            type="button"
                            onClick={() => setBatchModalSku(row.sku)}
                            className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-[11px] font-bold text-stone-700 hover:bg-stone-50 cursor-pointer"
                          >
                            FIFO Lots
                          </button>
                          {canWriteStock && (
                            <>
                              <button
                                type="button"
                                onClick={() => setEntryModal({ mode: 'IN', sku: row.sku })}
                                className="rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white cursor-pointer"
                              >
                                +IN
                              </button>
                              <button
                                type="button"
                                onClick={() => setEntryModal({ mode: 'OUT', sku: row.sku })}
                                className="rounded-lg bg-amber-600 px-2 py-1 text-[11px] font-bold text-white cursor-pointer"
                              >
                                −OUT
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : activeTab === 'movements' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 text-[10px] uppercase text-stone-500">
                  <tr>
                    <th className="py-2.5 pr-3">Date</th>
                    <th className="py-2.5 pr-3">Type</th>
                    <th className="py-2.5 pr-3">Item &amp; SKU</th>
                    <th className="py-2.5 pr-3 text-right">Qty</th>
                    <th className="py-2.5 pr-3 text-right">Unit Rate</th>
                    <th className="py-2.5 pr-3 text-right">Total</th>
                    <th className="py-2.5 pr-3">Party / Purpose</th>
                    <th className="py-2.5">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {combinedMovements.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-stone-500">
                        No stock movements recorded in this week.
                      </td>
                    </tr>
                  ) : (
                    combinedMovements.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2.5 pr-3 font-mono text-stone-600">{m.date}</td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              m.type === 'IN'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {m.type}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="font-bold text-stone-900">{m.name}</div>
                          <div className="font-mono text-[11px] text-indigo-700">{m.sku}</div>
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-bold">
                          {m.type === 'IN' ? '+' : '−'} {fmtQty(m.qty)} {m.unit}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono">
                          {formatStockInr(m.rate, costMasked)}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-bold">
                          {formatStockInr(m.amount, costMasked)}
                        </td>
                        <td className="py-2.5 pr-3 text-stone-700">{m.party}</td>
                        <td className="py-2.5 text-stone-500">{m.notes || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-3">
              {varianceRows.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center text-xs font-bold text-emerald-800">
                  All Godown FIFO ledgers are balanced with zero deficit or theoretical variance.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {varianceRows.map((r) => (
                    <div
                      key={r.sku}
                      className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/60 p-3 text-xs"
                    >
                      <div>
                        <div className="font-extrabold text-stone-900">
                          {r.name} ({r.sku})
                        </div>
                        <div className="text-red-800 mt-0.5 space-x-2">
                          {r.deficitQty > 0 && (
                            <span>
                              Deficit: <strong>−{fmtQty(r.deficitQty)} {r.unit}</strong>
                            </span>
                          )}
                          {r.hasDiscrepancy && (
                            <span>
                              Theoretical vs Actual Variance:{' '}
                              <strong>{fmtQty(r.ledgerVariance)} {r.unit}</strong>
                            </span>
                          )}
                          {!costMasked && r.missingRate && <span>Missing purchase rate (₹0)</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setBatchModalSku(r.sku)}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-bold text-stone-800 cursor-pointer shrink-0"
                      >
                        Inspect Lots
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {entryModal && (
        <StockEntryModal
          initialMode={entryModal.mode}
          initialSku={entryModal.sku}
          rows={displayRows}
          dataset={dataset}
          costMasked={costMasked}
          onClose={() => setEntryModal(null)}
          onSubmit={handleRecordMovement}
        />
      )}

      {batchModalSku && (
        <FifoBatchModal
          sku={batchModalSku}
          dataset={dataset}
          costMasked={costMasked}
          onClose={() => setBatchModalSku(null)}
        />
      )}
    </div>
  );
}
