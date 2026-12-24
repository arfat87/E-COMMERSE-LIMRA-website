import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  calculateOrderBilling,
  formatBillAmount,
  formatNotesBillingMetadata,
  formatRupee,
  HOLD_SETTLE_PAYMENT_METHODS,
  SAC_RESTAURANT_SERVICE,
  TABLE_COUNT,
  type HoldSettlePaymentMethod,
} from '@limra/shared';
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  ClipboardList,
  Grid,
  LayoutDashboard,
  LogOut,
  Package,
  Power,
  Printer,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShoppingBag,
  Users,
  Utensils,
  UtensilsCrossed,
} from 'lucide-react';
import { apiGet, apiPatch, apiPost, ApiError } from '../../core/api-client.js';
import { signOut } from '../../core/auth.js';
import type {
  ModuleRouteProps,
  OrderRecord,
  PrinterSettingsRecord,
  StaffAccessProfile,
} from '../../core/module-types.js';
import { generateIdempotencyKey } from '../../core/offline-db.js';
import { printOrderBill } from '../../core/print-bridge.js';
import { subscribeStaffRealtime, supabase } from '../../core/supabase.js';
import { AdminMenuSection } from './AdminMenuSection.js';
import { AdminRbacSection } from './AdminRbacSection.js';
import {
  AdminCustomersSection,
  AdminInlineStockSection,
  AdminReportsSection,
} from './AdminReportsStockSection.js';
import { AdminSettingsSection } from './AdminSettingsSection.js';
import { HoldSettleModal } from './HoldSettleModal.js';
import type {
  AdminMenuItem,
  AdminSectionKey,
  AlertsStateResponse,
} from './types.js';

export interface AdminPanelProps extends ModuleRouteProps {
  access: StaffAccessProfile;
}

const SECTIONS: ReadonlyArray<{
  key: AdminSectionKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'overview', label: '1. Dashboard Overview', icon: LayoutDashboard },
  { key: 'pos', label: '2. POS Billing', icon: UtensilsCrossed },
  { key: 'online', label: '3. Online Orders', icon: Bell },
  { key: 'orders', label: '4. Orders Hub', icon: ClipboardList },
  { key: 'tables', label: '5. Tables Floor Plan', icon: Grid },
  { key: 'menu', label: '6. Menu Hub', icon: Utensils },
  { key: 'customers', label: '7. Customers', icon: Users },
  { key: 'rbac', label: '8. Master Access & Fleet', icon: Shield },
  { key: 'reports', label: '9. Sales & GST Report', icon: BarChart3 },
  { key: 'stock', label: '10. Godown Stock', icon: Package },
  { key: 'settings', label: '11. Settings & Media', icon: Settings },
];

const DEFAULT_PRINTER: PrinterSettingsRecord = {
  restaurant_name: 'LIMRA RESTAURANT',
  sac_code: SAC_RESTAURANT_SERVICE,
  cgst_rate: 2.5,
  sgst_rate: 2.5,
  bill_paper_width: 80,
  kot_paper_width: 80,
  bill_show_tax_summary: true,
};

interface TableFloorRow {
  tableNumber: number;
  occupied: boolean;
  orders: OrderRecord[];
  runningTotal: number;
}

export function AdminPanel({
  access,
  routeHash,
  navigate,
}: AdminPanelProps): React.ReactElement {
  const [section, setSection] = useState<AdminSectionKey>(() => {
    const h = String(routeHash || '').toLowerCase();
    if (h === '#panel=stock' || h === '#panel-stock') return 'stock';
    return 'overview';
  });

  useEffect(() => {
    const h = String(routeHash || '').toLowerCase();
    if (h === '#panel=stock' || h === '#panel-stock') {
      setSection('stock');
    }
  }, [routeHash]);
  const [toast, setToast] = useState<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(
    null,
  );

  // Core data
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [menu, setMenu] = useState<AdminMenuItem[]>([]);
  const [tables, setTables] = useState<TableFloorRow[]>([]);
  const [printerSettings, setPrinterSettings] = useState<PrinterSettingsRecord>(DEFAULT_PRINTER);
  const [storeOpen, setStoreOpen] = useState<boolean>(true);
  const [posHeartbeatOnline, setPosHeartbeatOnline] = useState<boolean>(false);

  // Orders Hub filter
  const [ordersSubTab, setOrdersSubTab] = useState<'live' | 'hold' | 'closed'>('live');
  const [ordersSearch, setOrdersSearch] = useState('');
  const [holdSettleOrder, setHoldSettleOrder] = useState<OrderRecord | null>(null);

  // Compact POS Billing Workstation
  const [posSearch, setPosSearch] = useState('');
  const [posType, setPosType] = useState<'dine_in' | 'takeaway' | 'delivery'>('dine_in');
  const [posTable, setPosTable] = useState<number>(1);
  const [posCustName, setPosCustName] = useState('');
  const [posCustPhone, setPosCustPhone] = useState('');
  const [posPayMethod, setPosPayMethod] = useState<HoldSettlePaymentMethod>('cash');
  const [posCart, setPosCart] = useState<
    Array<{ id: number; name: string; price: number; qty: number; gst_applicable: boolean }>
  >([]);
  const [submittingPos, setSubmittingPos] = useState(false);

  // Table transfer/swap
  const [transferFrom, setTransferFrom] = useState(1);
  const [transferTo, setTransferTo] = useState(2);
  const [swapA, setSwapA] = useState(1);
  const [swapB, setSwapB] = useState(2);

  const lastPendingRef = useRef(0);

  const showToast = useCallback(
    (msg: string, kind: 'success' | 'error' | 'info' = 'info') => {
      setToast({ msg, kind });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const loadOrders = useCallback(async () => {
    try {
      const rows = await apiGet<OrderRecord[]>('/api/orders', { query: { limit: 200 } });
      if (Array.isArray(rows)) {
        const pendingCount = rows.filter(
          (o) => String(o.status || '').toLowerCase() === 'pending',
        ).length;
        if (pendingCount > lastPendingRef.current && lastPendingRef.current > 0) {
          showToast(`${pendingCount} pending online order(s) waiting`, 'info');
        }
        lastPendingRef.current = pendingCount;
        setOrders(rows);
      }
    } catch {
      // Non-fatal
    }
  }, [showToast]);

  const loadMenu = useCallback(async () => {
    try {
      const rows = await apiGet<AdminMenuItem[]>('/api/menu', { auth: false });
      if (Array.isArray(rows)) {
        setMenu(
          rows.map((r) => ({
            ...r,
            price: Number(r.price || 0),
            available: r.available !== false,
            category: r.category || 'General',
            diet: r.diet || 'veg',
          })),
        );
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const loadTables = useCallback(async () => {
    try {
      const res = await apiGet<{ tables: TableFloorRow[] }>('/api/tables');
      if (Array.isArray(res?.tables)) setTables(res.tables);
    } catch {
      // Non-fatal
    }
  }, []);

  const loadAlertsMeta = useCallback(async () => {
    try {
      const res = await apiGet<AlertsStateResponse>('/api/alerts');
      if (res?.settings) {
        setStoreOpen(res.settings.store_accepting_online_orders !== false);
      }
      if (res?.posHeartbeat) {
        setPosHeartbeatOnline(Boolean(res.posHeartbeat.isOnline));
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const loadPrinterSettings = useCallback(async () => {
    try {
      const { data } = await supabase.from('printer_settings').select('*').limit(1).maybeSingle();
      if (data && typeof data === 'object') {
        setPrinterSettings({ ...DEFAULT_PRINTER, ...(data as PrinterSettingsRecord) });
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadOrders(), loadTables(), loadAlertsMeta()]);
  }, [loadOrders, loadTables, loadAlertsMeta]);

  useEffect(() => {
    void loadMenu();
    void loadPrinterSettings();
    void refreshAll();
  }, [loadMenu, loadPrinterSettings, refreshAll]);

  useEffect(() => {
    const unsub = subscribeStaffRealtime({
      onOrderUpdated: () => {
        void loadOrders();
        void loadTables();
      },
      pollFallback: () => refreshAll(),
      pollIntervalMs: 10_000,
    });
    return unsub;
  }, [loadOrders, loadTables, refreshAll]);

  const handleToggleStoreOnline = async () => {
    const next = !storeOpen;
    try {
      await apiPatch('/api/alerts', { store_accepting_online_orders: next });
      setStoreOpen(next);
      showToast(
        next ? 'Storefront is now OPEN for online orders.' : 'Storefront PAUSED for online orders.',
        next ? 'success' : 'info',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to toggle store status.', 'error');
    }
  };

  // KPI Metrics (Today IST)
  const todayMetrics = useMemo(() => {
    const todayPrefix = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    let revenue = 0;
    let count = 0;
    let pending = 0;
    let hold = 0;

    for (const o of orders) {
      const st = String(o.status || '').toLowerCase();
      const tk = String(o.ticket_status || '').toUpperCase();
      if (st === 'pending') pending += 1;
      if (st === 'hold' || tk === 'HOLD') hold += 1;
      if (o.created_at) {
        const istDay = new Date(new Date(o.created_at).getTime() + 5.5 * 3600 * 1000)
          .toISOString()
          .slice(0, 10);
        if (istDay === todayPrefix && st !== 'cancelled') {
          count += 1;
          revenue += Number(o.total_amount || 0);
        }
      }
    }
    return { revenue, count, pending, hold };
  }, [orders]);

  // Compact POS billing
  const posBilling = useMemo(
    () =>
      calculateOrderBilling({
        items: posCart.map((c) => ({
          name: c.name,
          unit_price: c.price,
          quantity: c.qty,
          gst_applicable: c.gst_applicable,
        })),
        cgstRate: Number(printerSettings.cgst_rate ?? 2.5),
        sgstRate: Number(printerSettings.sgst_rate ?? 2.5),
      }),
    [posCart, printerSettings.cgst_rate, printerSettings.sgst_rate],
  );

  const submitAdminPos = async (mode: 'hold' | 'kot' | 'settle') => {
    if (posCart.length === 0 || submittingPos) return;
    setSubmittingPos(true);
    const idemp = generateIdempotencyKey(`adm_${mode}`);
    const isHold = mode !== 'settle';

    try {
      const created = await apiPost<OrderRecord>(
        '/api/orders',
        {
          customer_name:
            posCustName.trim() || (posType === 'dine_in' ? `Table ${posTable}` : 'Walk-in Guest'),
          customer_phone: posCustPhone.replace(/\D/g, '').slice(-10) || '9999999999',
          order_type: posType === 'dine_in' ? 'table' : posType,
          table_number: posType === 'dine_in' ? posTable : null,
          status: isHold ? 'hold' : 'delivered',
          ticket_status: isHold ? 'HOLD' : 'CLOSED',
          payment_status: isHold ? 'unpaid' : 'paid',
          payment_method: isHold ? 'pay_later' : posPayMethod,
          notes: `[SOURCE: pos] ${isHold ? '[HOLD_ORDER]' : ''} ${formatNotesBillingMetadata({
            paymentMethod: isHold ? null : posPayMethod,
            paymentStatus: isHold ? 'unpaid' : 'paid',
          })}`.trim(),
          items: posCart.map((c) => ({
            menu_item_id: c.id,
            name: c.name,
            quantity: c.qty,
            unit_price: c.price,
            gst_applicable: c.gst_applicable,
          })),
          idempotency_key: idemp,
        },
        { idempotencyKey: idemp },
      );

      if (mode === 'kot' || mode === 'settle') {
        await printOrderBill(
          {
            ...created,
            payment_method: isHold ? 'pay_later' : posPayMethod,
            payment_status: isHold ? 'unpaid' : 'paid',
          },
          created.items ??
            posCart.map((c) => ({
              item_name: c.name,
              quantity: c.qty,
              unit_price: c.price,
              line_total: c.qty * c.price,
            })),
          printerSettings,
          { type: mode === 'kot' ? 'KOT' : 'BILL' },
        ).catch(() => {});
      }

      showToast(
        mode === 'hold'
          ? `Order #${created.order_number || ''} held.`
          : mode === 'kot'
            ? `KOT sent (#${created.order_number || ''}).`
            : `Settled #${created.order_number || ''} via ${posPayMethod.toUpperCase()}.`,
        'success',
      );
      setPosCart([]);
      setPosCustName('');
      setPosCustPhone('');
      await refreshAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'POS submission failed.', 'error');
    } finally {
      setSubmittingPos(false);
    }
  };

  const handleOrderAction = async (
    order: OrderRecord,
    patch: Record<string, unknown>,
    msg: string,
  ) => {
    try {
      await apiPatch('/api/orders', { id: order.id, ...patch });
      showToast(msg, 'success');
      await refreshAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Order update failed.', 'error');
    }
  };

  const handleVoidOrder = async (order: OrderRecord) => {
    const reason = window.prompt(
      `Enter audit reason to void Order #${order.order_number || order.id.slice(0, 6)}:`,
      'Customer cancelled / billing error',
    );
    if (!reason || reason.trim().length < 3) return;
    try {
      await apiPatch('/api/orders', { id: order.id, action: 'void', reason: reason.trim() });
      showToast('Order voided & logged in financial audit.', 'success');
      await refreshAll();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Void failed.', 'error');
    }
  };

  const onlinePending = useMemo(
    () =>
      orders.filter((o) => {
        const st = String(o.status || '').toLowerCase();
        const tk = String(o.ticket_status || '').toUpperCase();
        return tk !== 'HOLD' && ['pending', 'confirmed', 'preparing', 'ready'].includes(st);
      }),
    [orders],
  );

  const filteredHubOrders = useMemo(() => {
    const q = ordersSearch.trim().toLowerCase();
    return orders.filter((o) => {
      const st = String(o.status || '').toLowerCase();
      const tk = String(o.ticket_status || '').toUpperCase();
      const isHold = st === 'hold' || tk === 'HOLD';
      const isClosed =
        tk === 'CLOSED' || st === 'delivered' || st === 'cancelled' || o.payment_status === 'paid';
      if (ordersSubTab === 'hold' && !isHold) return false;
      if (ordersSubTab === 'closed' && !isClosed) return false;
      if (ordersSubTab === 'live' && (isHold || isClosed)) return false;
      if (!q) return true;
      return (
        String(o.order_number || '').includes(q) ||
        String(o.customer_name || '').toLowerCase().includes(q) ||
        String(o.customer_phone || '').includes(q)
      );
    });
  }, [orders, ordersSubTab, ordersSearch]);

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-stone-900 flex flex-col lg:flex-row">
      {/* Sidebar (11 Pruned Sections) */}
      <aside className="lg:w-64 shrink-0 bg-[#1C1917] text-white flex flex-col border-b lg:border-b-0 lg:border-r border-white/10">
        <div className="p-4 border-b border-white/10 flex items-center justify-between">
          <div>
            <h1 className="text-sm font-extrabold tracking-tight text-amber-400">
              LIMRA Admin Hub
            </h1>
            <p className="text-[11px] text-stone-400 uppercase font-bold">{access.role}</p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/cashier')}
            className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-bold cursor-pointer"
          >
            /cashier
          </button>
        </div>

        <nav className="p-2 flex lg:flex-col gap-1 overflow-x-auto flex-1">
          {SECTIONS.map((s) => {
            const Icon = s.icon;
            const active = section === s.key;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => setSection(s.key)}
                className={`shrink-0 flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-bold transition-colors text-left cursor-pointer ${
                  active
                    ? 'bg-[#C8860A] text-white'
                    : 'text-stone-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{s.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/10 space-y-2">
          <button
            type="button"
            onClick={() => void handleToggleStoreOnline()}
            className={`w-full py-2 px-3 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer ${
              storeOpen
                ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                : 'bg-red-600/20 text-red-300 border border-red-500/40'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            Store: {storeOpen ? 'OPEN Online' : 'PAUSED'}
          </button>
          <button
            type="button"
            onClick={() => void signOut().then(() => navigate('/admin-login'))}
            className="w-full py-2 px-3 rounded-xl bg-white/10 hover:bg-red-600/80 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-white border-b border-[#E7E0D6] px-5 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-extrabold text-stone-900">
              {SECTIONS.find((s) => s.key === section)?.label}
            </h2>
            <p className="text-xs text-stone-500">
              {access.email} · POS Terminal: {posHeartbeatOnline ? 'Online' : 'Standby'} · SAC{' '}
              {SAC_RESTAURANT_SERVICE}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </header>

        {toast && (
          <div
            role="status"
            className={`fixed bottom-4 right-4 z-50 px-4 py-3 rounded-xl shadow-lg text-xs font-bold ${
              toast.kind === 'error'
                ? 'bg-red-600 text-white'
                : toast.kind === 'success'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-stone-900 text-white'
            }`}
          >
            {toast.msg}
          </div>
        )}

        <main className="flex-1 p-5 space-y-5 max-w-[1440px] w-full mx-auto">
          {/* 1. Dashboard Overview */}
          {section === 'overview' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4">
                  <p className="text-[11px] font-bold uppercase text-stone-500">Today Revenue</p>
                  <p className="text-2xl font-black text-stone-900 mt-1 tabular-nums">
                    {formatRupee(todayMetrics.revenue)}
                  </p>
                </div>
                <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4">
                  <p className="text-[11px] font-bold uppercase text-stone-500">Today Orders</p>
                  <p className="text-2xl font-black text-stone-900 mt-1 tabular-nums">
                    {todayMetrics.count}
                  </p>
                </div>
                <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4">
                  <p className="text-[11px] font-bold uppercase text-stone-500">Pending Online</p>
                  <p className="text-2xl font-black text-amber-700 mt-1 tabular-nums">
                    {todayMetrics.pending}
                  </p>
                </div>
                <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4">
                  <p className="text-[11px] font-bold uppercase text-stone-500">Held Bills</p>
                  <p className="text-2xl font-black text-stone-900 mt-1 tabular-nums">
                    {todayMetrics.hold}
                  </p>
                </div>
              </div>

              <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSection('pos')}
                  className="px-4 py-2 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
                >
                  Open POS Counter
                </button>
                <button
                  type="button"
                  onClick={() => setSection('orders')}
                  className="px-4 py-2 rounded-xl border border-stone-300 text-xs font-bold cursor-pointer"
                >
                  Review Orders Hub
                </button>
                <button
                  type="button"
                  onClick={() => setSection('rbac')}
                  className="px-4 py-2 rounded-xl border border-stone-300 text-xs font-bold cursor-pointer"
                >
                  Manage 18 Cashier Toggles
                </button>
                <button
                  type="button"
                  onClick={() => setSection('stock')}
                  className="px-4 py-2 rounded-xl border border-stone-300 text-xs font-bold cursor-pointer"
                >
                  Godown Stock Ledger
                </button>
              </div>
            </div>
          )}

          {/* 2. POS Billing Workstation */}
          {section === 'pos' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-7 space-y-3">
                <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3 relative">
                  <Search className="w-4 h-4 text-stone-400 absolute left-6 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={posSearch}
                    onChange={(e) => setPosSearch(e.target.value)}
                    placeholder="Search menu item…"
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-stone-300 text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {menu
                    .filter((m) =>
                      !posSearch.trim()
                        ? true
                        : m.name.toLowerCase().includes(posSearch.trim().toLowerCase()),
                    )
                    .slice(0, 48)
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={!item.available}
                        onClick={() =>
                          setPosCart((prev) => {
                            const ex = prev.find((c) => c.id === item.id);
                            if (ex) {
                              return prev.map((c) =>
                                c.id === item.id ? { ...c, qty: c.qty + 1 } : c,
                              );
                            }
                            return [
                              ...prev,
                              {
                                id: item.id,
                                name: item.name,
                                price: Number(item.price),
                                qty: 1,
                                gst_applicable: item.gst_applicable !== false,
                              },
                            ];
                          })
                        }
                        className="text-left p-3 rounded-2xl bg-white border border-[#E7E0D6] hover:border-[#C8860A] disabled:opacity-50 cursor-pointer"
                      >
                        <p className="text-xs font-extrabold text-stone-900 line-clamp-2">
                          {item.name}
                        </p>
                        <p className="text-sm font-black text-[#A16207] mt-1">₹{item.price}</p>
                      </button>
                    ))}
                </div>
              </div>

              <div className="lg:col-span-5 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3">
                <h3 className="text-sm font-extrabold text-stone-900 flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-[#C8860A]" />
                  Admin POS Cart ({posCart.length})
                </h3>
                <div className="grid grid-cols-3 gap-1.5 text-xs">
                  {(['dine_in', 'takeaway', 'delivery'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setPosType(t)}
                      className={`py-1.5 rounded-xl font-bold border capitalize cursor-pointer ${
                        posType === t
                          ? 'bg-[#FEF8EE] border-[#C8860A] text-[#A16207]'
                          : 'bg-stone-50 border-stone-200'
                      }`}
                    >
                      {t.replace('_', ' ')}
                    </button>
                  ))}
                </div>
                {posType === 'dine_in' && (
                  <select
                    value={posTable}
                    onChange={(e) => setPosTable(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold bg-white"
                  >
                    {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        Table {n}
                      </option>
                    ))}
                  </select>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={posCustName}
                    onChange={(e) => setPosCustName(e.target.value)}
                    placeholder="Guest Name"
                    className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs"
                  />
                  <input
                    type="tel"
                    value={posCustPhone}
                    onChange={(e) => setPosCustPhone(e.target.value)}
                    placeholder="Phone"
                    className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs"
                  />
                </div>
                <div className="max-h-52 overflow-y-auto divide-y divide-stone-100 border border-stone-200 rounded-xl">
                  {posCart.map((c) => (
                    <div key={c.id} className="p-2 flex items-center justify-between text-xs">
                      <span className="font-semibold">
                        {c.name} (₹{c.price})
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setPosCart((prev) =>
                              prev
                                .map((x) => (x.id === c.id ? { ...x, qty: x.qty - 1 } : x))
                                .filter((x) => x.qty > 0),
                            )
                          }
                          className="w-6 h-6 rounded bg-stone-100 font-bold cursor-pointer"
                        >
                          −
                        </button>
                        <span className="font-bold">{c.qty}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setPosCart((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, qty: x.qty + 1 } : x)),
                            )
                          }
                          className="w-6 h-6 rounded bg-stone-100 font-bold cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                  {posCart.length === 0 && (
                    <p className="p-5 text-center text-xs text-stone-400">Cart is empty.</p>
                  )}
                </div>
                <select
                  value={posPayMethod}
                  onChange={(e) => setPosPayMethod(e.target.value as HoldSettlePaymentMethod)}
                  className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold bg-white"
                >
                  {HOLD_SETTLE_PAYMENT_METHODS.map((pm) => (
                    <option key={pm} value={pm}>
                      Settle Mode: {pm.toUpperCase()}
                    </option>
                  ))}
                </select>
                <div className="rounded-xl bg-[#FAF8F5] p-3 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>{formatRupee(posBilling.subtotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>GST (5%)</span>
                    <span>{formatRupee(posBilling.totalGst)}</span>
                  </div>
                  <div className="flex justify-between font-black text-sm pt-1 border-t border-stone-200">
                    <span>Total</span>
                    <span>{formatBillAmount(posBilling.grandTotal)}</span>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={() => void submitAdminPos('hold')}
                    className="py-2 rounded-xl border border-amber-300 bg-amber-50 text-xs font-extrabold cursor-pointer"
                  >
                    Hold
                  </button>
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={() => void submitAdminPos('kot')}
                    className="py-2 rounded-xl border border-stone-300 text-xs font-extrabold cursor-pointer"
                  >
                    KOT
                  </button>
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={() => void submitAdminPos('settle')}
                    className="py-2 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
                  >
                    Settle
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 3. Online Orders Intake */}
          {section === 'online' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {onlinePending.map((o) => (
                <div
                  key={o.id}
                  className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-2.5"
                >
                  <div className="flex justify-between items-start">
                    <div>
                      <span className="font-black text-sm">#{o.order_number || o.id.slice(0, 6)}</span>
                      <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 text-amber-900">
                        {o.status}
                      </span>
                      <p className="text-xs text-stone-600 mt-0.5">
                        {o.customer_name} · {o.customer_phone}
                      </p>
                    </div>
                    <span className="font-black text-base tabular-nums">
                      {formatBillAmount(o.total_amount || 0)}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {o.status === 'pending' && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleOrderAction(o, { status: 'confirmed' }, 'Accepted order')
                        }
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                      >
                        Accept
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void handleOrderAction(o, { status: 'preparing' }, 'Preparing')
                      }
                      className="px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-bold cursor-pointer"
                    >
                      Preparing
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOrderAction(o, { status: 'ready' }, 'Ready')}
                      className="px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-bold cursor-pointer"
                    >
                      Ready
                    </button>
                    <button
                      type="button"
                      onClick={() => setHoldSettleOrder(o)}
                      className="px-3 py-1.5 rounded-xl bg-[#C8860A] text-white text-xs font-bold cursor-pointer"
                    >
                      Settle
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleVoidOrder(o)}
                      className="px-3 py-1.5 rounded-xl border border-red-200 text-red-700 text-xs font-bold cursor-pointer"
                    >
                      Void
                    </button>
                  </div>
                </div>
              ))}
              {onlinePending.length === 0 && (
                <div className="col-span-full bg-white border border-[#E7E0D6] rounded-2xl p-8 text-center text-xs text-stone-500">
                  No pending online orders.
                </div>
              )}
            </div>
          )}

          {/* 4. Orders Hub (Live / Hold / Closed) */}
          {section === 'orders' && (
            <div className="space-y-3">
              <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-1.5">
                  {(['live', 'hold', 'closed'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setOrdersSubTab(t)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-extrabold uppercase cursor-pointer ${
                        ordersSubTab === t
                          ? 'bg-[#C8860A] text-white'
                          : 'bg-[#FAF8F5] text-stone-700'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={ordersSearch}
                  onChange={(e) => setOrdersSearch(e.target.value)}
                  placeholder="Search order #, guest, phone…"
                  className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs"
                />
              </div>

              <div className="bg-white border border-[#E7E0D6] rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#FAF8F5] border-b border-stone-200 text-stone-600 uppercase">
                      <tr>
                        <th className="px-4 py-2.5 font-bold">Order / Invoice</th>
                        <th className="px-4 py-2.5 font-bold">Guest</th>
                        <th className="px-4 py-2.5 font-bold">Status</th>
                        <th className="px-4 py-2.5 font-bold">Payment</th>
                        <th className="px-4 py-2.5 font-bold text-right">Amount</th>
                        <th className="px-4 py-2.5 font-bold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredHubOrders.slice(0, 80).map((o) => (
                        <tr key={o.id}>
                          <td className="px-4 py-2.5">
                            <div className="font-black text-stone-900">
                              #{o.order_number || o.id.slice(0, 6)}
                            </div>
                            {o.invoice_number && (
                              <div className="text-[11px] font-mono text-stone-500">
                                {o.invoice_number}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            <div>{o.customer_name || 'Walk-in'}</div>
                            <div className="text-[11px] text-stone-500">{o.customer_phone}</div>
                          </td>
                          <td className="px-4 py-2.5 uppercase font-bold">
                            {o.ticket_status || o.status}
                          </td>
                          <td className="px-4 py-2.5">
                            {o.payment_status} ({o.payment_method || '—'})
                          </td>
                          <td className="px-4 py-2.5 text-right font-black tabular-nums">
                            {formatBillAmount(o.total_amount || 0)}
                          </td>
                          <td className="px-4 py-2.5 text-right space-x-1.5">
                            {o.payment_status !== 'paid' && (
                              <button
                                type="button"
                                onClick={() => setHoldSettleOrder(o)}
                                className="px-2.5 py-1 rounded-lg bg-[#C8860A] text-white font-bold cursor-pointer"
                              >
                                Settle
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void printOrderBill(o, o.items || [], printerSettings, {
                                  type: 'BILL',
                                  isReprint: o.payment_status === 'paid',
                                })
                              }
                              className="px-2.5 py-1 rounded-lg border border-stone-300 font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Printer className="w-3 h-3" />
                              Print
                            </button>
                            {o.payment_status !== 'refunded' && (
                              <button
                                type="button"
                                onClick={() => void handleVoidOrder(o)}
                                className="px-2.5 py-1 rounded-lg border border-red-200 text-red-700 font-bold cursor-pointer"
                              >
                                Void
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 5. Tables Floor Plan */}
          {section === 'tables' && (
            <div className="space-y-4">
              <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigate('/table/qr-admin')}
                    className="px-3 py-1.5 rounded-xl bg-stone-900 text-white text-xs font-bold cursor-pointer"
                  >
                    Open QR Admin (/table/qr-admin)
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span>Transfer:</span>
                    <select
                      value={transferFrom}
                      onChange={(e) => setTransferFrom(Number(e.target.value))}
                      className="border border-stone-300 rounded px-2 py-1 bg-white"
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          T{n}
                        </option>
                      ))}
                    </select>
                    <span>→</span>
                    <select
                      value={transferTo}
                      onChange={(e) => setTransferTo(Number(e.target.value))}
                      className="border border-stone-300 rounded px-2 py-1 bg-white"
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          T{n}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        void apiPost('/api/tables', {
                          action: 'transfer',
                          from_table: transferFrom,
                          to_table: transferTo,
                        })
                          .then(() => {
                            showToast(`Transferred T${transferFrom} → T${transferTo}`, 'success');
                            return loadTables();
                          })
                          .catch((err) =>
                            showToast(err instanceof Error ? err.message : 'Transfer failed.', 'error'),
                          )
                      }
                      className="px-2.5 py-1 rounded-lg bg-stone-900 text-white font-bold cursor-pointer"
                    >
                      Move
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                    <select
                      value={swapA}
                      onChange={(e) => setSwapA(Number(e.target.value))}
                      className="border border-stone-300 rounded px-2 py-1 bg-white"
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          T{n}
                        </option>
                      ))}
                    </select>
                    <select
                      value={swapB}
                      onChange={(e) => setSwapB(Number(e.target.value))}
                      className="border border-stone-300 rounded px-2 py-1 bg-white"
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          T{n}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        void apiPost('/api/tables', {
                          action: 'swap',
                          table_a: swapA,
                          table_b: swapB,
                        })
                          .then(() => {
                            showToast(`Swapped T${swapA} ⇄ T${swapB}`, 'success');
                            return loadTables();
                          })
                          .catch((err) =>
                            showToast(err instanceof Error ? err.message : 'Swap failed.', 'error'),
                          )
                      }
                      className="px-2.5 py-1 rounded-lg bg-[#C8860A] text-white font-bold cursor-pointer"
                    >
                      Swap
                    </button>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3">
                {(tables.length > 0
                  ? tables
                  : Array.from({ length: TABLE_COUNT }, (_, i) => ({
                      tableNumber: i + 1,
                      occupied: false,
                      orders: [],
                      runningTotal: 0,
                    }))
                ).map((tbl) => (
                  <div
                    key={tbl.tableNumber}
                    className={`rounded-2xl border p-4 ${
                      tbl.occupied ? 'bg-[#FEF8EE] border-[#C8860A]' : 'bg-white border-[#E7E0D6]'
                    }`}
                  >
                    <div className="flex justify-between items-center">
                      <span className="font-black text-sm">Table {tbl.tableNumber}</span>
                      <span className="text-[10px] font-bold uppercase">
                        {tbl.occupied ? 'Occupied' : 'Free'}
                      </span>
                    </div>
                    <p className="text-lg font-black mt-2 tabular-nums">
                      {formatBillAmount(tbl.runningTotal)}
                    </p>
                    {tbl.occupied && tbl.orders[0] && (
                      <button
                        type="button"
                        onClick={() => setHoldSettleOrder(tbl.orders[0]!)}
                        className="mt-2 w-full py-1.5 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
                      >
                        Settle Table
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 6. Menu Hub */}
          {section === 'menu' && (
            <AdminMenuSection menu={menu} onReloadMenu={loadMenu} onToast={showToast} />
          )}

          {/* 7. Customers Directory */}
          {section === 'customers' && (
            <AdminCustomersSection orders={orders} onToast={showToast} />
          )}

          {/* 8. Master Access & Fleet */}
          {section === 'rbac' && (
            <AdminRbacSection actorRole={access.role} onToast={showToast} />
          )}

          {/* 9. Daily Sales & GST Report */}
          {section === 'reports' && (
            <AdminReportsSection printerSettings={printerSettings} onToast={showToast} />
          )}

          {/* 10. Godown Stock (#panel=stock inline) */}
          {section === 'stock' && <AdminInlineStockSection onToast={showToast} />}

          {/* 11. Settings, Alerts & Media */}
          {section === 'settings' && (
            <AdminSettingsSection
              printerSettings={printerSettings}
              onUpdatedPrinterSettings={setPrinterSettings}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      <HoldSettleModal
        open={Boolean(holdSettleOrder)}
        order={holdSettleOrder}
        printerSettings={printerSettings}
        onClose={() => setHoldSettleOrder(null)}
        onSettled={() => {
          setHoldSettleOrder(null);
          void refreshAll();
        }}
        onToast={showToast}
      />
    </div>
  );
}
