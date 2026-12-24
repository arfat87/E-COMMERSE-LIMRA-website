import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  calculateOrderBilling,
  formatBillAmount,
  formatNotesBillingMetadata,
  formatRupee,
  HOLD_SETTLE_PAYMENT_METHODS,
  resolveCashierGuardrails,
  resolveEffectiveSectionToggles,
  SAC_RESTAURANT_SERVICE,
  TABLE_COUNT,
  type HoldSettlePaymentMethod,
} from '@limra/shared';
import {
  ArrowLeftRight,
  Bell,
  Clock,
  Grid,
  LogOut,
  Package,
  PauseCircle,
  Printer,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  TrendingUp,
  Truck,
  UtensilsCrossed,
  Volume2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiGet, apiPatch, apiPost, ApiError } from '../../core/api-client.js';
import { fetchMyAccess, signOut } from '../../core/auth.js';
import type {
  ModuleRouteProps,
  OrderRecord,
  PrinterSettingsRecord,
  StaffAccessProfile,
} from '../../core/module-types.js';
import {
  clearCartDraft,
  enqueueMutation,
  flushOutbox,
  generateIdempotencyKey,
  listOutboxMutations,
  loadCartDraft,
  saveCartDraft,
} from '../../core/offline-db.js';
import { printOrderBill } from '../../core/print-bridge.js';
import { subscribeStaffRealtime, supabase } from '../../core/supabase.js';
import { CashierSalesTab } from './CashierSalesTab.js';
import { CashierStockTab } from './CashierStockTab.js';
import { HoldSettleModal } from './HoldSettleModal.js';
import { ManagerPinModal } from './ManagerPinModal.js';
import type {
  CartLineItem,
  CashierTabKey,
  DeliveryPayload,
  FloorTableState,
  MenuCatalogItem,
} from './types.js';

export interface CashierPortalProps extends ModuleRouteProps {
  initialAccess: StaffAccessProfile;
}

const DEFAULT_PRINTER_SETTINGS: PrinterSettingsRecord = {
  restaurant_name: 'LIMRA RESTAURANT',
  sac_code: SAC_RESTAURANT_SERVICE,
  cgst_rate: 2.5,
  sgst_rate: 2.5,
  bill_paper_width: 80,
  kot_paper_width: 80,
  bill_show_tax_summary: true,
};

function playChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
  } catch {
    // Ignore audio context restriction
  }
}

export function CashierPortal({
  initialAccess,
  navigate,
}: CashierPortalProps): React.ReactElement {
  const [access, setAccess] = useState<StaffAccessProfile>(initialAccess);
  const [activeTab, setActiveTab] = useState<CashierTabKey>('pos');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [pendingOutboxCount, setPendingOutboxCount] = useState(0);
  const [realtimeMode, setRealtimeMode] = useState<'SUBSCRIBED' | 'FALLBACK_POLLING' | 'CLOSED'>(
    'FALLBACK_POLLING',
  );
  const [toast, setToast] = useState<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(
    null,
  );

  // Core Data
  const [menu, setMenu] = useState<MenuCatalogItem[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [tables, setTables] = useState<FloorTableState[]>([]);
  const [deliveryData, setDeliveryData] = useState<DeliveryPayload>({
    orders: [],
    riders: [],
    defaultDeliveryPartnerId: null,
    riderLocations: {},
  });
  const [printerSettings, setPrinterSettings] = useState<PrinterSettingsRecord>(
    DEFAULT_PRINTER_SETTINGS,
  );

  // POS Cart State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [orderType, setOrderType] = useState<'dine_in' | 'takeaway' | 'delivery'>('dine_in');
  const [tableNumber, setTableNumber] = useState<number>(1);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [discountPct, setDiscountPct] = useState<number>(0);
  const [posNotes, setPosNotes] = useState('');
  const [posPayMethod, setPosPayMethod] = useState<HoldSettlePaymentMethod>('cash');
  const [cart, setCart] = useState<CartLineItem[]>([]);
  const [resumedOrderId, setResumedOrderId] = useState<string | null>(null);
  const [submittingPos, setSubmittingPos] = useState(false);

  // Modals & Drawers
  const [selectedHoldOrder, setSelectedHoldOrder] = useState<OrderRecord | null>(null);
  const [holdSettleOrder, setHoldSettleOrder] = useState<OrderRecord | null>(null);
  const [pinModal, setPinModal] = useState<{
    open: boolean;
    title: string;
    description: string;
    requireReason: boolean;
    onAuthorized: (pin: string, reason: string) => Promise<void>;
  } | null>(null);
  const [pinUnlockedDiscount, setPinUnlockedDiscount] = useState(false);

  // Table transfer/swap
  const [transferFrom, setTransferFrom] = useState<number>(1);
  const [transferTo, setTransferTo] = useState<number>(2);
  const [swapA, setSwapA] = useState<number>(1);
  const [swapB, setSwapB] = useState<number>(2);

  // Rider assignment cache
  const [riderSelection, setRiderSelection] = useState<Record<string, string>>({});

  const lastPendingCountRef = useRef<number>(0);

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

  const effectiveToggles = useMemo(
    () =>
      resolveEffectiveSectionToggles(
        access.role,
        access.sectionToggles,
        access.sectionOverrides,
      ),
    [access.role, access.sectionToggles, access.sectionOverrides],
  );

  const guardrails = useMemo(
    () =>
      resolveCashierGuardrails(
        access.role,
        access.posPermissions,
        effectiveToggles,
        access.sectionOverrides,
      ),
    [access.role, access.posPermissions, effectiveToggles, access.sectionOverrides],
  );

  const isPrivileged = ['owner', 'admin', 'manager'].includes(access.role);
  const can = useCallback(
    (key: string) => isPrivileged || Boolean(effectiveToggles[key]),
    [isPrivileged, effectiveToggles],
  );

  const visibleTabs = useMemo(() => {
    const list: Array<{
      key: CashierTabKey;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      badge?: number;
    }> = [{ key: 'pos', label: 'POS Billing', icon: UtensilsCrossed }];

    const holdCount = orders.filter(
      (o) =>
        String(o.ticket_status || '').toUpperCase() === 'HOLD' ||
        String(o.status || '').toLowerCase() === 'hold',
    ).length;
    const onlinePendingCount = orders.filter(
      (o) => String(o.status || '').toLowerCase() === 'pending',
    ).length;

    if (can('cashier.hold_orders')) {
      list.push({ key: 'hold', label: 'Hold Orders', icon: PauseCircle, badge: holdCount });
    }
    if (can('cashier.online_orders')) {
      list.push({
        key: 'online',
        label: 'Online Orders',
        icon: Bell,
        badge: onlinePendingCount,
      });
    }
    if (can('cashier.tables')) {
      list.push({ key: 'tables', label: 'Tables 1–19', icon: Grid });
    }
    if (can('cashier.delivery_dispatch')) {
      list.push({ key: 'delivery', label: 'Delivery Dispatch', icon: Truck });
    }
    if (can('cashier.daily_data_only') || can('cashier.full_sales')) {
      list.push({ key: 'sales', label: 'Shift & Sales', icon: TrendingUp });
    }
    if (can('cashier.stock_view') || can('cashier.stock_in_out')) {
      list.push({ key: 'stock', label: 'Godown Stock', icon: Package });
    }
    return list;
  }, [can, orders]);

  useEffect(() => {
    if (!visibleTabs.some((t) => t.key === activeTab)) {
      setActiveTab('pos');
    }
  }, [visibleTabs, activeTab]);

  // Load persisted draft on mount
  useEffect(() => {
    void loadCartDraft().then((draft) => {
      if (draft && Array.isArray(draft.items) && draft.items.length > 0) {
        const restored: CartLineItem[] = draft.items.map((it, idx) => ({
          key: String(it['key'] || `restored-${idx}`),
          menu_item_id: it['menu_item_id'] ? Number(it['menu_item_id']) : null,
          name: String(it['name'] || 'Item'),
          unit_price: Number(it['unit_price'] || 0),
          base_price: Number(it['base_price'] ?? it['unit_price'] ?? 0),
          quantity: Number(it['quantity'] || 1),
          gst_applicable: it['gst_applicable'] !== false,
        }));
        setCart(restored);
        if (draft.orderType === 'takeaway' || draft.orderType === 'delivery') {
          setOrderType(draft.orderType);
        } else {
          setOrderType('dine_in');
        }
        if (draft.tableNumber) setTableNumber(draft.tableNumber);
        setCustomerName(draft.customerName || '');
        setCustomerPhone(draft.customerPhone || '');
        setDiscountPct(Number(draft.discountPct || 0));
        setPosNotes(draft.notes || '');
      }
    });
  }, []);

  // Auto-save cart draft to Dexie
  useEffect(() => {
    void saveCartDraft({
      orderType,
      tableNumber: orderType === 'dine_in' ? tableNumber : null,
      customerName,
      customerPhone,
      deliveryFee: 0,
      discountPct,
      notes: posNotes,
      paymentMode: posPayMethod,
      items: cart.map((c) => ({ ...c })),
    }).catch(() => {});
  }, [cart, orderType, tableNumber, customerName, customerPhone, discountPct, posNotes, posPayMethod]);

  const refreshOutboxCount = useCallback(async () => {
    const pending = await listOutboxMutations(['pending', 'syncing', 'failed', 'conflict']).catch(
      () => [],
    );
    setPendingOutboxCount(pending.length);
  }, []);

  const loadPrinterSettings = useCallback(async () => {
    try {
      const { data } = await supabase.from('printer_settings').select('*').limit(1).maybeSingle();
      if (data && typeof data === 'object') {
        setPrinterSettings({ ...DEFAULT_PRINTER_SETTINGS, ...(data as PrinterSettingsRecord) });
      }
    } catch {
      // Default settings
    }
  }, []);

  const loadMenu = useCallback(async () => {
    try {
      const rows = await apiGet<MenuCatalogItem[]>('/api/menu', { auth: false });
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
      // Keep cached menu if offline
    }
  }, []);

  const loadOrders = useCallback(async () => {
    try {
      const rows = await apiGet<OrderRecord[]>('/api/orders', { query: { limit: 150 } });
      if (Array.isArray(rows)) {
        const pendingCount = rows.filter(
          (o) => String(o.status || '').toLowerCase() === 'pending',
        ).length;
        if (pendingCount > lastPendingCountRef.current && lastPendingCountRef.current > 0) {
          playChime();
        }
        lastPendingCountRef.current = pendingCount;
        setOrders(rows);
      }
    } catch {
      // Keep current orders if offline
    }
  }, []);

  const loadTables = useCallback(async () => {
    if (!can('cashier.tables')) return;
    try {
      const res = await apiGet<{ tableCount: number; tables: FloorTableState[] }>('/api/tables');
      if (Array.isArray(res?.tables)) {
        setTables(res.tables);
      }
    } catch {
      // Ignore offline error
    }
  }, [can]);

  const loadDelivery = useCallback(async () => {
    if (!can('cashier.delivery_dispatch')) return;
    try {
      const res = await apiGet<DeliveryPayload>('/api/delivery');
      if (res && typeof res === 'object') {
        setDeliveryData({
          orders: Array.isArray(res.orders) ? res.orders : [],
          riders: Array.isArray(res.riders) ? res.riders : [],
          defaultDeliveryPartnerId: res.defaultDeliveryPartnerId ?? null,
          riderLocations: res.riderLocations || {},
        });
      }
    } catch {
      // Ignore offline error
    }
  }, [can]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadOrders(), loadTables(), loadDelivery(), refreshOutboxCount()]);
  }, [loadOrders, loadTables, loadDelivery, refreshOutboxCount]);

  useEffect(() => {
    void loadMenu();
    void loadPrinterSettings();
    void refreshAll();
  }, [loadMenu, loadPrinterSettings, refreshAll]);

  // Network listeners + Outbox flush
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void flushOutbox()
        .then(() => refreshAll())
        .catch(() => {});
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshAll]);

  // Live RBAC toggle polling (every 15s) + Heartbeat (every 60s)
  useEffect(() => {
    const rbacTimer = setInterval(() => {
      fetchMyAccess()
        .then((next) => setAccess(next))
        .catch(() => {});
    }, 15_000);

    const sendHeartbeat = () => {
      apiPost('/api/alerts', { action: 'pos_heartbeat', portal: 'cashier' }).catch(() => {});
    };
    sendHeartbeat();
    const hbTimer = setInterval(sendHeartbeat, 60_000);

    return () => {
      clearInterval(rbacTimer);
      clearInterval(hbTimer);
    };
  }, []);

  // Supabase Realtime DB Broadcast (`orders:staff`) with polling fallback
  useEffect(() => {
    const unsub = subscribeStaffRealtime({
      onOrderUpdated: () => {
        void loadOrders();
        void loadTables();
      },
      onStatusChange: (status) => setRealtimeMode(status),
      pollFallback: () => refreshAll(),
      pollIntervalMs: 10_000,
    });
    return unsub;
  }, [loadOrders, loadTables, refreshAll]);

  // Customer Phone Auto-fill (respecting cashier.customer_lookup)
  useEffect(() => {
    if (!can('cashier.customer_lookup')) return;
    const digits = customerPhone.replace(/\D/g, '').slice(-10);
    if (digits.length === 10 && !customerName.trim()) {
      const match = orders.find(
        (o) =>
          String(o.customer_phone || '').replace(/\D/g, '').slice(-10) === digits &&
          o.customer_name &&
          o.customer_name !== 'Walk-in Guest',
      );
      if (match?.customer_name) {
        setCustomerName(match.customer_name);
      }
      if (match?.delivery_address && !deliveryAddress.trim()) {
        setDeliveryAddress(match.delivery_address);
      }
    }
  }, [customerPhone, customerName, deliveryAddress, orders, can]);

  const categories = useMemo(() => {
    const set = new Set<string>(['ALL']);
    for (const item of menu) {
      if (item.category) set.add(item.category);
    }
    return Array.from(set);
  }, [menu]);

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menu.filter((item) => {
      if (selectedCategory !== 'ALL' && item.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        String(item.id).includes(q)
      );
    });
  }, [menu, selectedCategory, searchQuery]);

  const effectiveMaxDiscount = pinUnlockedDiscount ? 100 : guardrails.max_discount_pct;
  const clampedDiscountPct = Math.min(Math.max(0, discountPct), effectiveMaxDiscount);

  const cartBilling = useMemo(
    () =>
      calculateOrderBilling({
        items: cart.map((c) => ({
          name: c.name,
          unit_price: c.unit_price,
          quantity: c.quantity,
          gst_applicable: c.gst_applicable,
        })),
        discountPct: clampedDiscountPct,
        cgstRate: Number(printerSettings.cgst_rate ?? 2.5),
        sgstRate: Number(printerSettings.sgst_rate ?? 2.5),
      }),
    [cart, clampedDiscountPct, printerSettings.cgst_rate, printerSettings.sgst_rate],
  );

  const addToCart = (item: MenuCatalogItem) => {
    if (!item.available) {
      showToast(`${item.name} is currently marked Out of Stock.`, 'error');
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.menu_item_id === item.id);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [
        ...prev,
        {
          key: `mi-${item.id}`,
          menu_item_id: item.id,
          name: item.name,
          unit_price: Number(item.price),
          base_price: Number(item.price),
          quantity: 1,
          gst_applicable: item.gst_applicable !== false,
        },
      ];
    });
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.key === key ? { ...c, quantity: Math.max(0, c.quantity + delta) } : c))
        .filter((c) => c.quantity > 0),
    );
  };

  const updateCartPrice = (key: string, price: number) => {
    if (!can('cashier.edit_item_price')) return;
    setCart((prev) =>
      prev.map((c) => (c.key === key ? { ...c, unit_price: Math.max(0, price) } : c)),
    );
  };

  const clearPosCart = () => {
    setCart([]);
    setCustomerName('');
    setCustomerPhone('');
    setDeliveryAddress('');
    setDiscountPct(0);
    setPosNotes('');
    setResumedOrderId(null);
    setPinUnlockedDiscount(false);
    void clearCartDraft();
  };

  const handleDiscountChange = (nextPct: number) => {
    const clean = Math.max(0, Math.min(100, Number(nextPct) || 0));
    if (clean > guardrails.max_discount_pct && !can('cashier.void_discount') && !pinUnlockedDiscount) {
      setPinModal({
        open: true,
        title: 'Manager PIN Required for Discount',
        description: `Your role discount cap is ${guardrails.max_discount_pct}%. Enter 4-digit Manager PIN to allow ${clean}% discount.`,
        requireReason: false,
        onAuthorized: async () => {
          setPinUnlockedDiscount(true);
          setDiscountPct(clean);
          setPinModal(null);
          showToast('Discount unlocked via Manager PIN', 'success');
        },
      });
      return;
    }
    setDiscountPct(clean);
  };

  const submitPosOrder = useCallback(
    async (mode: 'hold' | 'kot' | 'settle') => {
      if (cart.length === 0 || submittingPos) return;
      if (mode === 'hold' && !can('cashier.hold_orders')) {
        showToast('Hold Orders is disabled by Administrator.', 'error');
        return;
      }
      if (mode === 'kot' && !can('cashier.kot_print')) {
        showToast('KOT printing is disabled by Administrator.', 'error');
        return;
      }
      if (orderType === 'delivery' && (!customerName.trim() || !customerPhone.trim())) {
        showToast('Customer Name and Phone are required for Delivery orders.', 'error');
        return;
      }

      setSubmittingPos(true);
      const idempotencyKey = generateIdempotencyKey(`pos_${mode}`);
      const isHold = mode === 'hold' || mode === 'kot';
      const metaTag = formatNotesBillingMetadata({
        discountPct: clampedDiscountPct,
        cgstRate: Number(printerSettings.cgst_rate ?? 2.5),
        sgstRate: Number(printerSettings.sgst_rate ?? 2.5),
        paymentMethod: isHold ? null : posPayMethod,
        paymentStatus: isHold ? 'unpaid' : 'paid',
      });
      const fullNotes = `[SOURCE: pos] ${isHold ? '[HOLD_ORDER]' : ''} ${metaTag} ${posNotes}`.trim();

      const resumedItemsPayload = cart.map((c) => ({
        menu_item_id: c.menu_item_id,
        name: c.name,
        quantity: c.quantity,
        unit_price: c.unit_price,
        gst_applicable: c.gst_applicable,
      }));
      const isResumedPatch = Boolean(resumedOrderId && (mode === 'settle' || mode === 'hold'));
      const resumedSettlePayload = resumedOrderId
        ? {
            id: resumedOrderId,
            status: 'delivered',
            ticket_status: 'CLOSED',
            payment_status: 'paid',
            payment_method: posPayMethod,
            payment_confirmed_by_cashier: true,
            discount_pct: clampedDiscountPct,
            notes: fullNotes,
            items: resumedItemsPayload,
            idempotency_key: idempotencyKey,
          }
        : null;
      const resumedHoldPayload = resumedOrderId
        ? {
            id: resumedOrderId,
            status: 'hold',
            ticket_status: 'HOLD',
            discount_pct: clampedDiscountPct,
            notes: fullNotes,
            items: resumedItemsPayload,
            idempotency_key: idempotencyKey,
          }
        : null;

      const payload = {
        customer_name:
          customerName.trim() ||
          (orderType === 'dine_in' ? `Table ${tableNumber}` : 'Walk-in Guest'),
        customer_phone: customerPhone.replace(/\D/g, '').slice(-10) || '9999999999',
        order_type: orderType === 'dine_in' ? 'table' : orderType,
        table_number: orderType === 'dine_in' ? tableNumber : null,
        table_zone: orderType === 'dine_in' ? (tableNumber <= 12 ? 'indoor' : 'outdoor') : null,
        delivery_address: orderType === 'delivery' ? deliveryAddress.trim() || null : null,
        status: isHold ? 'hold' : 'delivered',
        ticket_status: isHold ? 'HOLD' : 'CLOSED',
        payment_status: isHold ? 'unpaid' : 'paid',
        payment_method: isHold ? 'pay_later' : posPayMethod,
        notes: fullNotes,
        items: resumedItemsPayload,
        idempotency_key: idempotencyKey,
      };

      try {
        let savedOrder: OrderRecord;
        if (isResumedPatch && mode === 'settle' && resumedSettlePayload) {
          savedOrder = await apiPatch<OrderRecord>('/api/orders', resumedSettlePayload, {
            idempotencyKey,
          });
        } else if (isResumedPatch && mode === 'hold' && resumedHoldPayload) {
          savedOrder = await apiPatch<OrderRecord>('/api/orders', resumedHoldPayload, {
            idempotencyKey,
          });
        } else {
          savedOrder = await apiPost<OrderRecord>('/api/orders', payload, { idempotencyKey });
        }

        const printType = mode === 'kot' ? 'KOT' : mode === 'settle' ? 'BILL' : null;
        if (printType) {
          await printOrderBill(
            {
              ...savedOrder,
              payment_method: isHold ? 'pay_later' : posPayMethod,
              payment_status: isHold ? 'unpaid' : 'paid',
            },
            savedOrder.items ??
              cart.map((c) => ({
                item_name: c.name,
                quantity: c.quantity,
                unit_price: c.unit_price,
                line_total: c.quantity * c.unit_price,
                gst_applicable: c.gst_applicable,
              })),
            printerSettings,
            { type: printType },
          ).catch(() => {});
        }

        showToast(
          mode === 'hold'
            ? `Order #${savedOrder.order_number || ''} placed on Hold`
            : mode === 'kot'
              ? `KOT sent to kitchen (#${savedOrder.order_number || ''})`
              : `Bill settled via ${posPayMethod.toUpperCase()} (#${savedOrder.order_number || ''})`,
          'success',
        );
        clearPosCart();
        await refreshAll();
      } catch (err) {
        if (err instanceof ApiError) {
          showToast(err.message, 'error');
        } else {
          const queuedMethod = isResumedPatch ? 'PATCH' : 'POST';
          const queuedType =
            isResumedPatch && mode === 'settle'
              ? 'HOLD_SETTLE'
              : mode === 'settle'
                ? 'POS_SETTLE'
                : 'POS_HOLD';
          const queuedPayload =
            isResumedPatch && mode === 'settle' && resumedSettlePayload
              ? resumedSettlePayload
              : isResumedPatch && mode === 'hold' && resumedHoldPayload
                ? resumedHoldPayload
                : payload;

          await enqueueMutation({
            queueName: 'admin_mutations',
            type: queuedType,
            endpoint: '/api/orders',
            method: queuedMethod,
            payload: queuedPayload,
            idempotencyKey,
          });
          showToast('Offline: Order queued in Dexie outbox for automatic sync.', 'info');
          clearPosCart();
          await refreshOutboxCount();
        }
      } finally {
        setSubmittingPos(false);
      }
    },
    [
      cart,
      submittingPos,
      can,
      orderType,
      customerName,
      customerPhone,
      deliveryAddress,
      tableNumber,
      clampedDiscountPct,
      printerSettings,
      posPayMethod,
      posNotes,
      resumedOrderId,
      showToast,
      refreshAll,
      refreshOutboxCount,
    ],
  );

  // Hotkeys: F1 = Hold, F2 = Settle
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeTab !== 'pos') return;
      if (e.key === 'F1') {
        e.preventDefault();
        void submitPosOrder('hold');
      } else if (e.key === 'F2') {
        e.preventDefault();
        void submitPosOrder('settle');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, submitPosOrder]);

  const resumeOrderIntoPos = (order: OrderRecord) => {
    const loadedItems: CartLineItem[] = (order.items || []).map((it, idx) => ({
      key: `res-${it.id || idx}`,
      menu_item_id: it.menu_item_id ?? null,
      name: it.item_name || it.name || 'Item',
      unit_price: Number(it.unit_price ?? it.price ?? 0),
      base_price: Number(it.unit_price ?? it.price ?? 0),
      quantity: Number(it.quantity ?? it.qty ?? 1),
      gst_applicable: it.gst_applicable !== false,
    }));
    setCart(loadedItems);
    setOrderType(
      order.order_type === 'delivery'
        ? 'delivery'
        : order.order_type === 'takeaway' || order.order_type === 'pickup'
          ? 'takeaway'
          : 'dine_in',
    );
    if (order.table_number) setTableNumber(Number(order.table_number));
    setCustomerName(order.customer_name || '');
    setCustomerPhone(order.customer_phone || '');
    setDeliveryAddress(order.delivery_address || '');
    setResumedOrderId(order.id);
    setSelectedHoldOrder(null);
    setActiveTab('pos');
    showToast(`Resumed Order #${order.order_number || order.id.slice(0, 6)} in POS`, 'info');
  };

  const updateOrderStage = async (
    order: OrderRecord,
    patch: Record<string, unknown>,
    successMsg: string,
  ) => {
    try {
      await apiPatch('/api/orders', { id: order.id, ...patch });
      showToast(successMsg, 'success');
      await refreshAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update order.', 'error');
    }
  };

  const requestVoidOrder = (order: OrderRecord) => {
    const needsPin = !can('cashier.void_discount') || guardrails.require_pin_for_void_refund;
    if (needsPin && !isPrivileged) {
      setPinModal({
        open: true,
        title: `Void / Cancel Order #${order.order_number || order.id.slice(0, 6)}`,
        description: 'Enter 4-digit Manager PIN and audit reason to void this order.',
        requireReason: true,
        onAuthorized: async (pin, reason) => {
          await apiPatch('/api/orders', {
            id: order.id,
            action: 'void',
            reason,
            manager_pin: pin,
          });
          setPinModal(null);
          showToast('Order voided and logged.', 'success');
          await refreshAll();
        },
      });
      return;
    }
    const reason = window.prompt('Enter reason for voiding this order (min 3 chars):', 'Customer cancelled');
    if (!reason || reason.trim().length < 3) return;
    void apiPatch('/api/orders', { id: order.id, action: 'void', reason: reason.trim() })
      .then(() => {
        showToast('Order voided.', 'success');
        return refreshAll();
      })
      .catch((err) => showToast(err instanceof Error ? err.message : 'Void failed.', 'error'));
  };

  const handleTableTransfer = async () => {
    if (transferFrom === transferTo) {
      showToast('Source and destination tables must be different.', 'error');
      return;
    }
    try {
      await apiPost('/api/tables', {
        action: 'transfer',
        from_table: transferFrom,
        to_table: transferTo,
      });
      showToast(`Transferred Table ${transferFrom} to Table ${transferTo}`, 'success');
      await refreshAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Table transfer failed.', 'error');
    }
  };

  const handleTableSwap = async () => {
    if (swapA === swapB) {
      showToast('Select two different tables to swap.', 'error');
      return;
    }
    try {
      await apiPost('/api/tables', { action: 'swap', table_a: swapA, table_b: swapB });
      showToast(`Swapped Table ${swapA} and Table ${swapB}`, 'success');
      await refreshAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Table swap failed.', 'error');
    }
  };

  const handleAssignRider = async (orderId: string, partnerId: string) => {
    if (!partnerId) {
      showToast('Select a delivery partner first.', 'error');
      return;
    }
    try {
      await apiPost('/api/delivery', { action: 'assign_partner', orderId, partnerId });
      showToast('Delivery partner assigned.', 'success');
      await loadDelivery();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to assign rider.', 'error');
    }
  };

  const handleSettleRiderHandover = async (riderId: string) => {
    try {
      await apiPost('/api/delivery', { action: 'settle_handover', riderId });
      showToast('Rider COD cash handover settled.', 'success');
      await loadDelivery();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Handover settlement failed.', 'error');
    }
  };

  const holdOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          String(o.ticket_status || '').toUpperCase() === 'HOLD' ||
          String(o.status || '').toLowerCase() === 'hold',
      ),
    [orders],
  );

  const onlineQueueOrders = useMemo(
    () =>
      orders.filter((o) => {
        const st = String(o.status || '').toLowerCase();
        const tk = String(o.ticket_status || '').toUpperCase();
        return tk !== 'HOLD' && ['pending', 'confirmed', 'preparing', 'ready'].includes(st);
      }),
    [orders],
  );

  // Cash-only handover summary per rider (strictly delivery_payment_mode === 'cash')
  const riderCashSummaries = useMemo(() => {
    const map = new Map<
      string,
      { riderId: string; name: string; unsettledCash: number; count: number; gps?: string }
    >();
    for (const r of deliveryData.riders) {
      const loc = deliveryData.riderLocations[r.id];
      map.set(r.id, {
        riderId: r.id,
        name: r.name || r.email || 'Rider',
        unsettledCash: 0,
        count: 0,
        gps: loc ? `${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}` : undefined,
      });
    }
    for (const o of deliveryData.orders) {
      const rid = o.assigned_delivery_partner_id;
      if (!rid) continue;
      if (
        String(o.status || '').toLowerCase() === 'delivered' &&
        String(o.delivery_payment_mode || '').toLowerCase() === 'cash' &&
        !(o as unknown as Record<string, unknown>)['delivery_settled_at']
      ) {
        const entry = map.get(rid) || { riderId: rid, name: 'Rider', unsettledCash: 0, count: 0 };
        entry.unsettledCash += Number(
          (o as unknown as Record<string, unknown>)['delivery_collected_amount'] ?? o.total_amount ?? 0,
        );
        entry.count += 1;
        map.set(rid, entry);
      }
    }
    return Array.from(map.values());
  }, [deliveryData]);

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-stone-900 flex flex-col">
      {/* Top POS Bar */}
      <header className="sticky top-0 z-30 bg-[#1C1917] text-white border-b border-white/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#C8860A] flex items-center justify-center font-black text-sm">
            L
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-extrabold tracking-tight">LIMRA Cashier POS</h1>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/20 text-amber-300 border border-amber-400/30">
                {access.role}
              </span>
            </div>
            <p className="text-[11px] text-stone-400">
              {access.name || access.email || 'Counter Terminal'} · SAC {SAC_RESTAURANT_SERVICE}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ${
              isOnline
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'bg-red-500/20 text-red-300 border border-red-500/40'
            }`}
          >
            {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {isOnline ? (realtimeMode === 'SUBSCRIBED' ? 'Live Sync' : 'Online') : 'Offline Mode'}
          </span>

          {pendingOutboxCount > 0 && (
            <button
              type="button"
              onClick={() => void flushOutbox().then(() => refreshAll())}
              className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500 text-stone-950 cursor-pointer"
            >
              Sync Outbox ({pendingOutboxCount})
            </button>
          )}

          {isPrivileged && (
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold cursor-pointer"
            >
              Admin Hub
            </button>
          )}

          <button
            type="button"
            onClick={() => void refreshAll()}
            aria-label="Refresh counter data"
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => void signOut().then(() => navigate('/admin-login'))}
            className="px-3 py-1.5 rounded-xl bg-red-600/80 hover:bg-red-600 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      {/* 7-Tab Navigation Strip */}
      <nav
        aria-label="Cashier POS Tabs"
        className="bg-white border-b border-[#E7E0D6] px-4 py-2 flex items-center gap-1.5 overflow-x-auto"
      >
        {visibleTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-extrabold transition-colors cursor-pointer ${
                active
                  ? 'bg-[#C8860A] text-white shadow-xs'
                  : 'bg-[#FAF8F5] text-stone-700 hover:bg-[#EFEAE2]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
              {typeof tab.badge === 'number' && tab.badge > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    active ? 'bg-white text-[#A16207]' : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Toast Banner */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-50 px-4 py-3 rounded-xl shadow-lg text-xs font-bold border ${
            toast.kind === 'error'
              ? 'bg-red-600 text-white border-red-700'
              : toast.kind === 'success'
                ? 'bg-emerald-700 text-white border-emerald-800'
                : 'bg-stone-900 text-white border-stone-700'
          }`}
        >
          {toast.msg}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 p-4 max-w-[1600px] w-full mx-auto">
        {activeTab === 'pos' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Menu Grid */}
            <section className="lg:col-span-7 xl:col-span-8 space-y-3">
              <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3 flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search dish name, category, or ID…"
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-stone-300 text-xs font-medium focus:outline-none focus:border-[#C8860A]"
                  />
                </div>
                <span className="text-[11px] font-bold text-stone-500">
                  Hotkeys: <kbd className="px-1.5 py-0.5 rounded bg-stone-100 border">F1</kbd> Hold ·{' '}
                  <kbd className="px-1.5 py-0.5 rounded bg-stone-100 border">F2</kbd> Settle
                </span>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border transition-colors cursor-pointer ${
                      selectedCategory === cat
                        ? 'bg-stone-900 text-white border-stone-900'
                        : 'bg-white text-stone-700 border-[#E7E0D6] hover:bg-stone-50'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5">
                {filteredMenu.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={!item.available}
                    onClick={() => addToCart(item)}
                    className={`text-left rounded-2xl border p-3 transition-all cursor-pointer flex flex-col justify-between gap-2 ${
                      item.available
                        ? 'bg-white border-[#E7E0D6] hover:border-[#C8860A] hover:shadow-sm'
                        : 'bg-stone-100 border-stone-200 opacity-55 cursor-not-allowed'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span
                          className={`w-2.5 h-2.5 rounded-full ${
                            item.diet === 'non-veg' ? 'bg-red-600' : 'bg-emerald-600'
                          }`}
                        />
                        <span className="text-[10px] font-semibold text-stone-400 uppercase truncate">
                          {item.category}
                        </span>
                      </div>
                      <h3 className="text-xs font-extrabold text-stone-900 line-clamp-2">
                        {item.name}
                      </h3>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-black text-[#A16207] tabular-nums">
                        ₹{Number(item.price).toFixed(0)}
                      </span>
                      {!item.available && (
                        <span className="text-[10px] font-bold text-red-600">OOS</span>
                      )}
                    </div>
                  </button>
                ))}
                {filteredMenu.length === 0 && (
                  <div className="col-span-full bg-white border border-[#E7E0D6] rounded-2xl p-8 text-center text-xs text-stone-500">
                    No menu items match your filter.
                  </div>
                )}
              </div>
            </section>

            {/* Billing Cart */}
            <aside className="lg:col-span-5 xl:col-span-4 bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3.5 sticky top-16">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold text-stone-900 flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-[#C8860A]" />
                  {resumedOrderId ? 'Resumed Ticket' : 'Current Counter Bill'}
                </h2>
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={clearPosCart}
                    className="text-xs font-bold text-red-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {(['dine_in', 'takeaway', 'delivery'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setOrderType(t)}
                    className={`py-2 rounded-xl text-xs font-bold border capitalize cursor-pointer ${
                      orderType === t
                        ? 'bg-[#FEF8EE] border-[#C8860A] text-[#A16207]'
                        : 'bg-stone-50 border-stone-200 text-stone-600'
                    }`}
                  >
                    {t.replace('_', ' ')}
                  </button>
                ))}
              </div>

              {orderType === 'dine_in' && (
                <div>
                  <label className="block text-[11px] font-bold text-stone-600 mb-1">
                    Table Number (1–19)
                  </label>
                  <select
                    value={tableNumber}
                    onChange={(e) => setTableNumber(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs font-bold bg-white"
                  >
                    {Array.from({ length: TABLE_COUNT }, (_, idx) => idx + 1).map((n) => (
                      <option key={n} value={n}>
                        Table {n} ({n <= 12 ? 'Indoor' : 'Outdoor'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="Guest Phone (10 digits)"
                  maxLength={14}
                  className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
                />
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Guest Name"
                  maxLength={80}
                  className="px-3 py-2 rounded-xl border border-stone-300 text-xs"
                />
              </div>

              {orderType === 'delivery' && (
                <input
                  type="text"
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="Delivery address & landmark"
                  className="w-full px-3 py-2 rounded-xl border border-stone-300 text-xs"
                />
              )}

              {/* Cart Items */}
              <div className="max-h-60 overflow-y-auto divide-y divide-stone-100 border border-stone-200 rounded-xl">
                {cart.length === 0 ? (
                  <p className="p-6 text-center text-xs text-stone-400">
                    Tap dishes on the left to add them to this bill.
                  </p>
                ) : (
                  cart.map((line) => (
                    <div key={line.key} className="p-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-stone-900 truncate">{line.name}</p>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          {can('cashier.edit_item_price') ? (
                            <input
                              type="number"
                              min="0"
                              value={line.unit_price}
                              onChange={(e) =>
                                updateCartPrice(line.key, Number(e.target.value) || 0)
                              }
                              className="w-16 px-1.5 py-0.5 rounded border border-stone-300 text-[11px] font-bold tabular-nums"
                            />
                          ) : (
                            <span className="text-[11px] text-stone-500 tabular-nums">
                              ₹{line.unit_price}
                            </span>
                          )}
                          <span className="text-[11px] text-stone-400">
                            × {line.quantity} = ₹{(line.unit_price * line.quantity).toFixed(2)}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => updateCartQty(line.key, -1)}
                          className="w-7 h-7 rounded-lg bg-stone-100 hover:bg-stone-200 font-bold text-sm cursor-pointer"
                        >
                          −
                        </button>
                        <span className="w-6 text-center text-xs font-extrabold tabular-nums">
                          {line.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(line.key, 1)}
                          className="w-7 h-7 rounded-lg bg-stone-100 hover:bg-stone-200 font-bold text-sm cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-stone-500 mb-1">
                    Discount % (Max {effectiveMaxDiscount}%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={discountPct}
                    onChange={(e) => handleDiscountChange(Number(e.target.value))}
                    className="w-full px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-stone-500 mb-1">
                    Direct Settle Mode
                  </label>
                  <select
                    value={posPayMethod}
                    onChange={(e) => setPosPayMethod(e.target.value as HoldSettlePaymentMethod)}
                    className="w-full px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold bg-white"
                  >
                    {HOLD_SETTLE_PAYMENT_METHODS.map((pm) => (
                      <option key={pm} value={pm}>
                        {pm.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <input
                type="text"
                value={posNotes}
                onChange={(e) => setPosNotes(e.target.value)}
                placeholder="Kitchen / bill notes…"
                className="w-full px-3 py-1.5 rounded-xl border border-stone-200 text-xs"
              />

              {/* GST Breakdown */}
              <div className="rounded-xl bg-[#FAF8F5] border border-[#E7E0D6] p-3 space-y-1 text-xs">
                <div className="flex justify-between text-stone-600">
                  <span>Subtotal</span>
                  <span className="tabular-nums font-semibold">{formatRupee(cartBilling.subtotal)}</span>
                </div>
                {cartBilling.discountAmt > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Discount ({cartBilling.discountPct}%)</span>
                    <span className="tabular-nums font-semibold">
                      -{formatRupee(cartBilling.discountAmt)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-stone-600">
                  <span>CGST @ {cartBilling.cgstRate}% (SAC {SAC_RESTAURANT_SERVICE})</span>
                  <span className="tabular-nums">{formatRupee(cartBilling.cgstAmt)}</span>
                </div>
                <div className="flex justify-between text-stone-600">
                  <span>SGST @ {cartBilling.sgstRate}%</span>
                  <span className="tabular-nums">{formatRupee(cartBilling.sgstAmt)}</span>
                </div>
                <div className="flex justify-between text-base font-black text-stone-900 pt-1.5 border-t border-stone-200">
                  <span>Grand Total</span>
                  <span className="tabular-nums">{formatBillAmount(cartBilling.grandTotal)}</span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={cart.length === 0 || submittingPos || !can('cashier.hold_orders')}
                  onClick={() => void submitPosOrder('hold')}
                  className="py-2.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-40 text-amber-950 text-xs font-extrabold cursor-pointer"
                >
                  Hold (F1)
                </button>
                <button
                  type="button"
                  disabled={cart.length === 0 || submittingPos || !can('cashier.kot_print')}
                  onClick={() => void submitPosOrder('kot')}
                  className="py-2.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 disabled:opacity-40 text-stone-800 text-xs font-extrabold cursor-pointer"
                >
                  Send KOT
                </button>
                <button
                  type="button"
                  disabled={cart.length === 0 || submittingPos}
                  onClick={() => void submitPosOrder('settle')}
                  className="py-2.5 rounded-xl bg-[#C8860A] hover:bg-[#A16207] disabled:opacity-40 text-white text-xs font-extrabold cursor-pointer"
                >
                  Settle (F2)
                </button>
              </div>
            </aside>
          </div>
        )}

        {activeTab === 'hold' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 space-y-3">
              <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-extrabold text-stone-900">
                    Hold Orders Queue ({holdOrders.length})
                  </h2>
                  <p className="text-xs text-stone-500">
                    Settling a held order strictly requires explicit Cash / UPI / Card / Split selection.
                  </p>
                </div>
              </div>
              {holdOrders.length === 0 ? (
                <div className="bg-white border border-[#E7E0D6] rounded-2xl p-10 text-center text-xs text-stone-500">
                  No held orders right now. Press F1 in POS Billing to place a bill on Hold.
                </div>
              ) : (
                holdOrders.map((ord) => (
                  <div
                    key={ord.id}
                    className={`bg-white border rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 ${
                      selectedHoldOrder?.id === ord.id
                        ? 'border-[#C8860A] ring-2 ring-[#C8860A]/20'
                        : 'border-[#E7E0D6]'
                    }`}
                  >
                    <div
                      className="cursor-pointer flex-1 min-w-[200px]"
                      onClick={() => setSelectedHoldOrder(ord)}
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-sm text-stone-900">
                          #{ord.order_number || ord.id.slice(0, 6)}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900">
                          {ord.table_number ? `Table ${ord.table_number}` : (ord.order_type || 'HOLD').toUpperCase()}
                        </span>
                      </div>
                      <p className="text-xs text-stone-500 mt-0.5">
                        {ord.customer_name || 'Walk-in Guest'} · {(ord.items || []).length} item(s) ·{' '}
                        {ord.created_at ? new Date(ord.created_at).toLocaleTimeString('en-IN') : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-base font-black text-stone-900 tabular-nums mr-2">
                        {formatBillAmount(ord.total_amount || 0)}
                      </span>
                      <button
                        type="button"
                        onClick={() => resumeOrderIntoPos(ord)}
                        className="px-3 py-2 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-xs font-bold cursor-pointer"
                      >
                        Resume in POS
                      </button>
                      <button
                        type="button"
                        onClick={() => setHoldSettleOrder(ord)}
                        className="px-3.5 py-2 rounded-xl bg-[#C8860A] hover:bg-[#A16207] text-white text-xs font-extrabold cursor-pointer"
                      >
                        Settle Bill
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="lg:col-span-5 bg-white border border-[#E7E0D6] rounded-2xl p-4">
              {selectedHoldOrder ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between border-b border-stone-200 pb-3">
                    <div>
                      <h3 className="font-extrabold text-sm text-stone-900">
                        Held Ticket #{selectedHoldOrder.order_number || selectedHoldOrder.id.slice(0, 6)}
                      </h3>
                      <p className="text-xs text-stone-500">
                        {selectedHoldOrder.customer_name || 'Walk-in Guest'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setHoldSettleOrder(selectedHoldOrder)}
                      className="px-3 py-1.5 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
                    >
                      Settle Now
                    </button>
                  </div>
                  <div className="divide-y divide-stone-100">
                    {(selectedHoldOrder.items || []).map((it, idx) => (
                      <div key={it.id || idx} className="py-2 flex justify-between text-xs">
                        <span className="font-semibold">
                          {it.quantity ?? it.qty ?? 1}× {it.item_name || it.name}
                        </span>
                        <span className="font-bold tabular-nums">
                          ₹
                          {Number(
                            it.line_total ??
                              Number(it.quantity ?? it.qty ?? 1) *
                                Number(it.unit_price ?? it.price ?? 0),
                          ).toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="pt-2 border-t border-stone-200 flex justify-between font-black text-sm">
                    <span>Total Payable</span>
                    <span>{formatBillAmount(selectedHoldOrder.total_amount || 0)}</span>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-stone-500 text-center py-8">
                  Click any held order to inspect its items before settling.
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'online' && (
          <div className="space-y-3">
            <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-[#C8860A]" />
                <h2 className="text-base font-extrabold text-stone-900">
                  Live Online &amp; Active Orders ({onlineQueueOrders.length})
                </h2>
              </div>
              <button
                type="button"
                onClick={playChime}
                className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold cursor-pointer"
              >
                Test Alert Sound
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {onlineQueueOrders.map((ord) => (
                <div
                  key={ord.id}
                  className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-black text-sm">
                          #{ord.order_number || ord.id.slice(0, 6)}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 text-amber-900">
                          {ord.status}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-stone-100 text-stone-700">
                          {ord.payment_status || 'unpaid'}
                        </span>
                      </div>
                      <p className="text-xs text-stone-600 mt-1">
                        {ord.customer_name || 'Guest'} · {ord.customer_phone || ''}
                      </p>
                      {ord.delivery_address && (
                        <p className="text-[11px] text-stone-500 mt-0.5">{ord.delivery_address}</p>
                      )}
                    </div>
                    <span className="text-base font-black text-stone-900 tabular-nums">
                      {formatBillAmount(ord.total_amount || 0)}
                    </span>
                  </div>

                  <div className="text-xs text-stone-700 bg-[#FAF8F5] rounded-xl p-2.5 space-y-1">
                    {(ord.items || []).map((it, idx) => (
                      <div key={it.id || idx} className="flex justify-between">
                        <span>
                          {it.quantity ?? it.qty ?? 1}× {it.item_name || it.name}
                        </span>
                        <span className="tabular-nums">
                          ₹{Number(it.line_total ?? 0).toFixed(0)}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {ord.status === 'pending' && (
                      <button
                        type="button"
                        onClick={() =>
                          void updateOrderStage(ord, { status: 'confirmed' }, 'Order accepted')
                        }
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                      >
                        Accept
                      </button>
                    )}
                    {ord.status === 'confirmed' && (
                      <button
                        type="button"
                        onClick={() =>
                          void updateOrderStage(ord, { status: 'preparing' }, 'Marked preparing')
                        }
                        className="px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-bold cursor-pointer"
                      >
                        Preparing
                      </button>
                    )}
                    {ord.status === 'preparing' && (
                      <button
                        type="button"
                        onClick={() =>
                          void updateOrderStage(ord, { status: 'ready' }, 'Marked ready')
                        }
                        className="px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-bold cursor-pointer"
                      >
                        Ready
                      </button>
                    )}
                    {can('cashier.kot_print') && (
                      <button
                        type="button"
                        onClick={() =>
                          void printOrderBill(ord, ord.items || [], printerSettings, {
                            type: 'KOT',
                          })
                        }
                        className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        KOT
                      </button>
                    )}
                    {can('cashier.reprint_bill') && (
                      <button
                        type="button"
                        onClick={() =>
                          void printOrderBill(ord, ord.items || [], printerSettings, {
                            type: 'BILL',
                            isReprint: ord.payment_status === 'paid',
                          })
                        }
                        className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        Bill
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setHoldSettleOrder(ord)}
                      className="px-3 py-1.5 rounded-xl bg-[#C8860A] text-white text-xs font-bold cursor-pointer"
                    >
                      Settle
                    </button>
                    <button
                      type="button"
                      onClick={() => requestVoidOrder(ord)}
                      className="px-3 py-1.5 rounded-xl border border-red-200 text-red-700 text-xs font-bold cursor-pointer"
                    >
                      Void
                    </button>
                  </div>
                </div>
              ))}
              {onlineQueueOrders.length === 0 && (
                <div className="col-span-full bg-white border border-[#E7E0D6] rounded-2xl p-10 text-center text-xs text-stone-500">
                  All online &amp; active kitchen orders are caught up.
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'tables' && (
          <div className="space-y-4">
            <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-extrabold text-stone-900">
                  Dine-In Floor Plan (Tables 1–19)
                </h2>
                <p className="text-xs text-stone-500">
                  Tap an occupied table to settle or resume; transfer/swap running sessions atomically.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1.5 bg-[#FAF8F5] px-2.5 py-1.5 rounded-xl border border-stone-200">
                  <span className="font-bold">Transfer:</span>
                  <select
                    value={transferFrom}
                    onChange={(e) => setTransferFrom(Number(e.target.value))}
                    className="bg-white border border-stone-300 rounded px-1.5 py-1"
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
                    className="bg-white border border-stone-300 rounded px-1.5 py-1"
                  >
                    {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        T{n}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleTableTransfer()}
                    className="px-2.5 py-1 rounded-lg bg-stone-900 text-white font-bold cursor-pointer"
                  >
                    Move
                  </button>
                </div>

                <div className="flex items-center gap-1.5 bg-[#FAF8F5] px-2.5 py-1.5 rounded-xl border border-stone-200">
                  <ArrowLeftRight className="w-3.5 h-3.5 text-stone-600" />
                  <select
                    value={swapA}
                    onChange={(e) => setSwapA(Number(e.target.value))}
                    className="bg-white border border-stone-300 rounded px-1.5 py-1"
                  >
                    {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        T{n}
                      </option>
                    ))}
                  </select>
                  <span>⇄</span>
                  <select
                    value={swapB}
                    onChange={(e) => setSwapB(Number(e.target.value))}
                    className="bg-white border border-stone-300 rounded px-1.5 py-1"
                  >
                    {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        T{n}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleTableSwap()}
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
              ).map((tbl) => {
                const primaryOrder = tbl.orders[0] ?? null;
                return (
                  <div
                    key={tbl.tableNumber}
                    className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 ${
                      tbl.occupied
                        ? 'bg-[#FEF8EE] border-[#C8860A]'
                        : 'bg-white border-[#E7E0D6]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-black text-stone-900">
                        Table {tbl.tableNumber}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          tbl.occupied
                            ? 'bg-amber-200 text-amber-950'
                            : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {tbl.occupied ? 'Occupied' : 'Free'}
                      </span>
                    </div>
                    <div>
                      <p className="text-lg font-black text-stone-900 tabular-nums">
                        {tbl.occupied ? formatBillAmount(tbl.runningTotal) : '₹0.00'}
                      </p>
                      <p className="text-[11px] text-stone-500">
                        {tbl.occupied ? `${tbl.orders.length} round(s)` : tbl.tableNumber <= 12 ? 'Indoor' : 'Outdoor'}
                      </p>
                    </div>
                    {tbl.occupied && primaryOrder ? (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => resumeOrderIntoPos(primaryOrder)}
                          className="flex-1 py-1.5 rounded-xl border border-stone-300 bg-white text-[11px] font-bold cursor-pointer"
                        >
                          POS
                        </button>
                        <button
                          type="button"
                          onClick={() => setHoldSettleOrder(primaryOrder)}
                          className="flex-1 py-1.5 rounded-xl bg-[#C8860A] text-white text-[11px] font-extrabold cursor-pointer"
                        >
                          Settle
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setOrderType('dine_in');
                          setTableNumber(tbl.tableNumber);
                          setActiveTab('pos');
                        }}
                        className="py-1.5 rounded-xl border border-stone-200 bg-[#FAF8F5] hover:bg-[#EFEAE2] text-[11px] font-bold cursor-pointer"
                      >
                        New Bill
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'delivery' && (
          <div className="space-y-4">
            <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4">
              <h2 className="text-base font-extrabold text-stone-900 mb-3">
                Rider Cash-Only Handover Ledger (delivery_payment_mode = &apos;cash&apos;)
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {riderCashSummaries.map((r) => (
                  <div
                    key={r.riderId}
                    className="rounded-xl border border-stone-200 bg-[#FAF8F5] p-3.5 flex items-center justify-between gap-2"
                  >
                    <div>
                      <p className="font-bold text-sm text-stone-900">{r.name}</p>
                      <p className="text-xs text-stone-500">
                        {r.count} unsettled COD order(s)
                        {r.gps ? ` · GPS ${r.gps}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-black text-stone-900 tabular-nums">
                        {formatRupee(r.unsettledCash)}
                      </p>
                      {r.unsettledCash > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleSettleRiderHandover(r.riderId)}
                          className="mt-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold cursor-pointer"
                        >
                          Settle Cash
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {riderCashSummaries.length === 0 && (
                  <p className="text-xs text-stone-500 col-span-full">No riders configured yet.</p>
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-extrabold text-stone-900">
                Delivery Dispatch Queue ({deliveryData.orders.length})
              </h3>
              <div className="space-y-2.5">
                {deliveryData.orders.slice(0, 30).map((ord) => {
                  const chosenRider =
                    riderSelection[ord.id] ??
                    ord.assigned_delivery_partner_id ??
                    deliveryData.defaultDeliveryPartnerId ??
                    '';
                  return (
                    <div
                      key={ord.id}
                      className="rounded-xl border border-stone-200 p-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-[220px]">
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-xs">
                            #{ord.order_number || ord.id.slice(0, 6)}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-700">
                            {ord.delivery_status || ord.status}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-900">
                            {ord.payment_status} ({ord.delivery_payment_mode || ord.payment_method || 'cod'})
                          </span>
                        </div>
                        <p className="text-xs text-stone-600 mt-0.5">
                          {ord.customer_name} · {ord.customer_phone} · {ord.delivery_address || 'Address on order'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-black tabular-nums mr-1">
                          {formatBillAmount(ord.total_amount || 0)}
                        </span>
                        <select
                          value={chosenRider}
                          onChange={(e) =>
                            setRiderSelection((prev) => ({ ...prev, [ord.id]: e.target.value }))
                          }
                          className="px-2.5 py-1.5 rounded-xl border border-stone-300 text-xs bg-white"
                        >
                          <option value="">Select Rider…</option>
                          {deliveryData.riders.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name || r.email}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => void handleAssignRider(ord.id, chosenRider)}
                          className="px-3 py-1.5 rounded-xl bg-stone-900 text-white text-xs font-bold cursor-pointer"
                        >
                          Assign
                        </button>
                      </div>
                    </div>
                  );
                })}
                {deliveryData.orders.length === 0 && (
                  <p className="text-xs text-stone-500 text-center py-6">
                    No delivery orders found.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'sales' && (
          <CashierSalesTab
            role={access.role}
            toggles={effectiveToggles}
            posPermissions={access.posPermissions}
            sectionOverrides={access.sectionOverrides}
            onToast={showToast}
          />
        )}

        {activeTab === 'stock' && (
          <CashierStockTab
            toggles={effectiveToggles}
            role={access.role}
            onToast={showToast}
          />
        )}
      </main>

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

      {pinModal && (
        <ManagerPinModal
          open={pinModal.open}
          title={pinModal.title}
          description={pinModal.description}
          requireReason={pinModal.requireReason}
          onClose={() => setPinModal(null)}
          onConfirm={async (pin, reason) => {
            await pinModal.onAuthorized(pin, reason);
          }}
        />
      )}
    </div>
  );
}
