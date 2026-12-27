import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  calculateOrderBilling,
  DEFAULT_CASHIER_SECTION_ORDER,
  DEFAULT_CASHIER_SECTIONS_VISIBILITY,
  DEFAULT_POS_WORKSTATION_CONFIG,
  DEFAULT_PRINTER_STUDIO_CONFIG,
  formatBillAmount,
  formatNotesBillingMetadata,
  formatRupee,
  getOrderSource,
  HOLD_SETTLE_PAYMENT_METHODS,
  isExternalOrder,
  MISSING_ITEM_PLACEHOLDER_URL,
  normalizeSiteCmsConfig,
  ORDER_SOURCES,
  resolveCashierGuardrails,
  resolveEffectiveSectionToggles,
  SAC_RESTAURANT_SERVICE,
  TABLE_COUNT,
  type CashierSectionKey,
  type CashierSectionsVisibility,
  type HoldSettlePaymentMethod,
  type PosWorkstationConfig,
} from '@limra/shared';
import {
  ArrowLeftRight,
  Bell,
  BellRing,
  ClipboardList,
  Eye,
  Grid,
  Grid3X3,
  Image as ImageIcon,
  ImageOff,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  LogOut,
  Menu,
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
  X,
} from 'lucide-react';
import { apiGet, apiPatch, apiPost, ApiError } from '../../core/api-client.js';
import { fetchMyAccess, signOut } from '../../core/auth.js';
import type {
  ModuleRouteProps,
  OrderItemRecord,
  OrderRecord,
  PrinterSettingsRecord,
  PrintJobType,
  StaffAccessProfile,
} from '../../core/module-types.js';
import {
  buildResolvedCategoryDirectory,
  getCategoryDisplayLabel,
  matchesMenuSearch,
  mergeMenuCatalog,
  normalizeCategorySlug,
  type CustomCategoryMeta,
} from '../../core/menu-catalog.js';
import {
  clearCartDraft,
  enqueueMutation,
  flushOutbox,
  generateIdempotencyKey,
  listOutboxMutations,
  loadCartDraft,
  saveCartDraft,
} from '../../core/offline-db.js';
import { OrderDetailDrawer } from '../../core/OrderDetailDrawer.js';
import {
  buildKotHtml,
  buildReceiptHtmlWithQr,
  printKot,
  printOrderBill,
  triggerReceiptPreviewPopup,
} from '../../core/print-bridge.js';
import { subscribeStaffRealtime, supabase } from '../../core/supabase.js';
import { CashierItemReportTab } from './CashierItemReportTab.js';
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
  ...DEFAULT_PRINTER_STUDIO_CONFIG,
  restaurant_name: DEFAULT_PRINTER_STUDIO_CONFIG.restaurant_name || 'LIMRA RESTAURANT',
  sac_code: SAC_RESTAURANT_SERVICE,
};

function getOrderLineItems(order: OrderRecord | null | undefined): OrderItemRecord[] {
  if (!order) return [];
  if (Array.isArray(order.items) && order.items.length > 0) return order.items;
  if (Array.isArray(order.order_items) && order.order_items.length > 0) return order.order_items;
  return [];
}

function summarizeOrderItemCounts(order: OrderRecord): { unique: number; totalQty: number } {
  const list = getOrderLineItems(order);
  const totalQty = list.reduce((sum, it) => sum + (Number(it.quantity ?? it.qty ?? 1) || 0), 0);
  return { unique: list.length, totalQty };
}

function normalizePrinterSettingsRecord(
  base: PrinterSettingsRecord,
  incoming: Partial<PrinterSettingsRecord> | null | undefined,
): PrinterSettingsRecord {
  if (!incoming || typeof incoming !== 'object') return base;
  const clean = Object.fromEntries(
    Object.entries(incoming as Record<string, unknown>).filter(
      ([, v]) => v !== undefined && v !== null,
    ),
  ) as Partial<PrinterSettingsRecord>;
  const merged: PrinterSettingsRecord = { ...base, ...clean };
  const resolvedLogo = merged.bill_logo_url || merged.logo_url || merged.restaurant_logo;
  if (resolvedLogo) {
    merged.bill_logo_url = resolvedLogo;
    merged.logo_url = resolvedLogo;
    merged.restaurant_logo = resolvedLogo;
  }
  const resolvedGstin = merged.gstin || merged.restaurant_gstin;
  if (resolvedGstin) {
    merged.gstin = resolvedGstin;
    merged.restaurant_gstin = resolvedGstin;
  }
  const resolvedFssai = merged.fssai_number || merged.restaurant_fssai || merged.fssai;
  if (resolvedFssai) {
    merged.fssai_number = resolvedFssai;
    merged.restaurant_fssai = resolvedFssai;
    merged.fssai = resolvedFssai;
  }
  const resolvedUpi = merged.upi_id || merged.bill_upi_id;
  if (resolvedUpi) {
    merged.upi_id = resolvedUpi;
    merged.bill_upi_id = resolvedUpi;
  }
  const resolvedUpiName = merged.upi_name || merged.bill_upi_payee_name;
  if (resolvedUpiName) {
    merged.upi_name = resolvedUpiName;
    merged.bill_upi_payee_name = resolvedUpiName;
  }
  return merged;
}

const POS_CONFIG_STORAGE_KEY = 'limra_pos_config_v1';
const BILL_FREQ_STORAGE_KEY = 'limra_cashier_item_bill_freq_v1';
const MAX_SEEN_FREQ_ORDER_IDS = 500;
const IST_OFFSET_MS = 5.5 * 3600 * 1000;

interface CashierBillFrequencyStore {
  countsById: Record<string, number>;
  countsByName: Record<string, number>;
  seenOrderIds: string[];
}

function loadBillFreqStore(): CashierBillFrequencyStore {
  try {
    if (typeof localStorage === 'undefined') {
      return { countsById: {}, countsByName: {}, seenOrderIds: [] };
    }
    const raw = localStorage.getItem(BILL_FREQ_STORAGE_KEY);
    if (!raw) return { countsById: {}, countsByName: {}, seenOrderIds: [] };
    const parsed = JSON.parse(raw) as Partial<CashierBillFrequencyStore> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { countsById: {}, countsByName: {}, seenOrderIds: [] };
    }
    const countsById: Record<string, number> = {};
    if (parsed.countsById && typeof parsed.countsById === 'object') {
      for (const [k, v] of Object.entries(parsed.countsById)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) countsById[k] = Math.round(n);
      }
    }
    const countsByName: Record<string, number> = {};
    if (parsed.countsByName && typeof parsed.countsByName === 'object') {
      for (const [k, v] of Object.entries(parsed.countsByName)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) countsByName[k] = Math.round(n);
      }
    }
    const seenOrderIds = Array.isArray(parsed.seenOrderIds)
      ? parsed.seenOrderIds
          .map((id) => String(id || '').trim())
          .filter(Boolean)
          .slice(-MAX_SEEN_FREQ_ORDER_IDS)
      : [];
    return { countsById, countsByName, seenOrderIds };
  } catch {
    return { countsById: {}, countsByName: {}, seenOrderIds: [] };
  }
}

function persistBillFreqStore(store: CashierBillFrequencyStore): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      BILL_FREQ_STORAGE_KEY,
      JSON.stringify({
        countsById: store.countsById,
        countsByName: store.countsByName,
        seenOrderIds: store.seenOrderIds.slice(-MAX_SEEN_FREQ_ORDER_IDS),
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}
const TERMINAL_ORDER_STATUSES = new Set([
  'delivered',
  'completed',
  'closed',
  'settled',
  'cancelled',
  'rejected',
  'void',
]);
const EXPLICIT_POS_SOURCES = new Set([
  'pos',
  'counter',
  'cashier',
  'admin',
  'walk_in',
  'walk-in',
  'pos_dine_in',
  'pos_takeaway',
  'pos_delivery',
]);
const EXPLICIT_ONLINE_SOURCES = new Set([
  'website',
  'online',
  'table_qr',
  'website_delivery',
  'website_pickup',
]);

function toIstDateKey(dateInput: Date | string | number | null | undefined): string {
  if (!dateInput) return '';
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function loadSavedPosConfig(): PosWorkstationConfig {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_POS_WORKSTATION_CONFIG };
    }
    const raw = localStorage.getItem(POS_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_POS_WORKSTATION_CONFIG };
    const parsed = JSON.parse(raw) as Partial<PosWorkstationConfig> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_POS_WORKSTATION_CONFIG };
    }
    return {
      ...DEFAULT_POS_WORKSTATION_CONFIG,
      ...parsed,
      show_item_pictures:
        typeof parsed.show_item_pictures === 'boolean'
          ? parsed.show_item_pictures
          : DEFAULT_POS_WORKSTATION_CONFIG.show_item_pictures,
      grid_density:
        parsed.grid_density === 'compact' || parsed.grid_density === 'comfortable'
          ? parsed.grid_density
          : DEFAULT_POS_WORKSTATION_CONFIG.grid_density,
    };
  } catch {
    return { ...DEFAULT_POS_WORKSTATION_CONFIG };
  }
}

function isGenuineOnlineOrder(order: OrderRecord): boolean {
  const raw = order as unknown as Record<string, unknown>;
  if (raw['isPosOrder'] === true) return false;

  const rawChannel = String(
    raw['source'] ?? raw['order_source'] ?? raw['channel'] ?? '',
  )
    .toLowerCase()
    .trim();
  if (rawChannel) {
    if (EXPLICIT_POS_SOURCES.has(rawChannel)) return false;
    if (EXPLICIT_ONLINE_SOURCES.has(rawChannel)) return true;
  }

  const notes = String(order.notes || '');
  if (/\[SOURCE:\s*(pos|counter|cashier|admin|walk_in)\]/i.test(notes)) return false;
  if (notes.includes('[HOLD_ORDER]')) return false;

  return isExternalOrder(order);
}

function getOnlineChannelLabel(order: OrderRecord): string {
  const src = getOrderSource(order);
  if (src === ORDER_SOURCES.TABLE_QR) {
    return order.table_number ? `Table QR · T${order.table_number}` : 'Table QR';
  }
  if (src === ORDER_SOURCES.WEBSITE_DELIVERY) return 'Website Delivery';
  if (src === ORDER_SOURCES.WEBSITE_PICKUP) return 'Website Pickup';
  if (order.table_number) return `Table QR · T${order.table_number}`;
  return String(order.order_type || '').toLowerCase() === 'delivery'
    ? 'Website Delivery'
    : 'Website Online';
}

function isActiveHoldOrder(order: OrderRecord): boolean {
  const st = String(order.status || '').toLowerCase().trim();
  const tk = String(order.ticket_status || '').toUpperCase().trim();
  const ps = String(order.payment_status || '').toLowerCase().trim();
  if (TERMINAL_ORDER_STATUSES.has(st)) return false;
  if (tk === 'CLOSED' || tk === 'CANCELLED') return false;
  if (ps === 'paid') return false;
  return (
    tk === 'HOLD' ||
    st === 'hold' ||
    st === 'held' ||
    String(order.notes || '').includes('[HOLD_ORDER]')
  );
}

function getOrderRunningLabel(order: OrderRecord): 'Held' | 'Running' | null {
  const tbl = Number(order.table_number || 0);
  if (!Number.isInteger(tbl) || tbl < 1 || tbl > TABLE_COUNT) return null;

  const st = String(order.status || '').toLowerCase().trim();
  const tk = String(order.ticket_status || '').toUpperCase().trim();
  const ps = String(order.payment_status || '').toLowerCase().trim();

  if (TERMINAL_ORDER_STATUSES.has(st)) return null;
  if (tk === 'CLOSED' || tk === 'CANCELLED') return null;
  if (isActiveHoldOrder(order)) return 'Held';
  if (ps === 'paid') return null;
  return 'Running';
}

function playToneSequence(ctx: AudioContext): void {
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const notes = [784, 987.77, 1174.66];
    notes.forEach((freq, idx) => {
      const start = ctx.currentTime + idx * 0.13;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.26);
    });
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
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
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

  // Core Data (seeded with full merged catalog for Website & Admin parity)
  const [menu, setMenu] = useState<MenuCatalogItem[]>(() =>
    mergeMenuCatalog([]).map((item, idx) => ({
      id: Number.isFinite(Number(item.id)) ? Number(item.id) : idx + 1,
      name: item.name,
      category: item.category || 'biryani',
      diet: item.diet || 'veg',
      price: Number(item.price || 0),
      mrp: item.mrp ?? null,
      description: item.description || '',
      image: item.image || MISSING_ITEM_PLACEHOLDER_URL,
      available: item.available !== false,
      featured: item.featured === true,
      gst_applicable: item.gst_applicable !== false,
      sac_code: item.sac_code || '996331',
      is_combo: item.is_combo === true,
    })),
  );
  const [customCategories, setCustomCategories] = useState<CustomCategoryMeta[]>([]);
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
  const [cashierSectionOrder, setCashierSectionOrder] = useState<CashierSectionKey[]>([
    ...DEFAULT_CASHIER_SECTION_ORDER,
  ]);
  const [cashierSectionsVisibility, setCashierSectionsVisibility] =
    useState<CashierSectionsVisibility>({ ...DEFAULT_CASHIER_SECTIONS_VISIBILITY });
  const [billFreqStore, setBillFreqStore] =
    useState<CashierBillFrequencyStore>(loadBillFreqStore);

  // POS Cart State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [posConfig, setPosConfig] = useState<PosWorkstationConfig>(loadSavedPosConfig);
  const [orderType, setOrderType] = useState<'dine_in' | 'takeaway' | 'delivery'>('dine_in');
  const [tableNumber, setTableNumber] = useState<number | ''>('');
  const [tableSelectError, setTableSelectError] = useState(false);
  const [resumedTableNumber, setResumedTableNumber] = useState<number | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [discountPct, setDiscountPct] = useState<number>(0);
  const [posNotes, setPosNotes] = useState('');
  const [posPayMethod, setPosPayMethod] = useState<HoldSettlePaymentMethod>('cash');
  const [cart, setCart] = useState<CartLineItem[]>([]);
  const [resumedOrderId, setResumedOrderId] = useState<string | null>(null);
  const [submittingPos, setSubmittingPos] = useState(false);
  const [onlineDateFilter, setOnlineDateFilter] = useState<'today' | 'all_active'>('today');

  // Modals & Drawers
  const [selectedHoldOrder, setSelectedHoldOrder] = useState<OrderRecord | null>(null);
  const [detailOrder, setDetailOrder] = useState<OrderRecord | null>(null);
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

  // Single reusable AudioContext for continuous online order alerting
  const audioCtxRef = useRef<AudioContext | null>(null);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  }, []);

  const playOrderAlertChime = useCallback(() => {
    const ctx = ensureAudioContext();
    if (ctx) playToneSequence(ctx);
  }, [ensureAudioContext]);

  // Unlock AudioContext on first user gesture and close cleanly on unmount
  useEffect(() => {
    const unlock = () => {
      ensureAudioContext();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
      audioCtxRef.current = null;
    };
  }, [ensureAudioContext]);

  // Persist Cashier POS Workstation config (harmonized with Admin POS)
  useEffect(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(POS_CONFIG_STORAGE_KEY, JSON.stringify(posConfig));
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [posConfig]);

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

  // Running / Active Table Lock (computed from loaded orders + occupied tables)
  const runningTableStatusMap = useMemo(() => {
    const map = new Map<number, 'Held' | 'Running'>();
    for (const o of orders) {
      const label = getOrderRunningLabel(o);
      if (label) {
        const tbl = Number(o.table_number);
        const prev = map.get(tbl);
        if (!prev || label === 'Held') {
          map.set(tbl, label);
        }
      }
    }
    for (const t of tables) {
      if (t.occupied && t.tableNumber >= 1 && t.tableNumber <= TABLE_COUNT) {
        if (!map.has(t.tableNumber)) {
          map.set(t.tableNumber, 'Running');
        }
      }
    }
    return map;
  }, [orders, tables]);

  const runningTableNumbers = useMemo(
    () => new Set<number>(runningTableStatusMap.keys()),
    [runningTableStatusMap],
  );

  const activeTableOrderMap = useMemo(() => {
    const map = new Map<number, OrderRecord>();
    for (const o of orders) {
      const label = getOrderRunningLabel(o);
      if (label) {
        const tbl = Number(o.table_number);
        if (!map.has(tbl) || label === 'Held') {
          map.set(tbl, o);
        }
      }
    }
    for (const t of tables) {
      if (t.occupied && t.orders[0] && !map.has(t.tableNumber)) {
        map.set(t.tableNumber, t.orders[0]);
      }
    }
    return map;
  }, [orders, tables]);

  // Auto-clear selected table in POS Billing if it becomes running (unless editing that resumed bill)
  useEffect(() => {
    if (
      orderType === 'dine_in' &&
      tableNumber !== '' &&
      runningTableNumbers.has(tableNumber) &&
      !(resumedOrderId && resumedTableNumber === tableNumber)
    ) {
      setTableNumber('');
    }
  }, [orderType, tableNumber, runningTableNumbers, resumedOrderId, resumedTableNumber]);

  // Strictly genuine online customer orders (Website Delivery/Pickup or Table QR)
  const pendingOnlineOrders = useMemo(
    () =>
      orders.filter((o) => {
        if (!isGenuineOnlineOrder(o)) return false;
        if (isActiveHoldOrder(o)) return false;
        const st = String(o.status || '').toLowerCase().trim();
        return st === 'pending' || st === 'new';
      }),
    [orders],
  );

  // Continuous looping alert tone while any genuine online order awaits Accept or Cancel
  const canOnlineOrders = can('cashier.online_orders');
  const pendingOnlineCount = pendingOnlineOrders.length;
  useEffect(() => {
    if (!canOnlineOrders || pendingOnlineCount <= 0) return;
    playOrderAlertChime();
    const intervalId = window.setInterval(() => {
      playOrderAlertChime();
    }, 3500);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [canOnlineOrders, pendingOnlineCount, playOrderAlertChime]);

  const visibleTabs = useMemo(() => {
    const holdCount = orders.filter((o) => isActiveHoldOrder(o)).length;

    const tabDefs: Record<
      CashierTabKey,
      {
        key: CashierTabKey;
        label: string;
        icon: React.ComponentType<{ className?: string }>;
        badge?: number;
        rbacAllowed: boolean;
      }
    > = {
      pos: {
        key: 'pos',
        label: 'POS Billing',
        icon: UtensilsCrossed,
        rbacAllowed: true,
      },
      hold: {
        key: 'hold',
        label: 'Hold Orders',
        icon: PauseCircle,
        badge: holdCount,
        rbacAllowed: can('cashier.hold_orders'),
      },
      online: {
        key: 'online',
        label: 'Online Orders',
        icon: Bell,
        badge: pendingOnlineCount,
        rbacAllowed: can('cashier.online_orders'),
      },
      tables: {
        key: 'tables',
        label: 'Tables 1–19',
        icon: Grid,
        rbacAllowed: can('cashier.tables'),
      },
      delivery: {
        key: 'delivery',
        label: 'Delivery Dispatch',
        icon: Truck,
        rbacAllowed: can('cashier.delivery_dispatch'),
      },
      sales: {
        key: 'sales',
        label: 'Shift & Sales',
        icon: TrendingUp,
        rbacAllowed: can('cashier.daily_data_only') || can('cashier.full_sales'),
      },
      item_report: {
        key: 'item_report',
        label: 'Item Report',
        icon: ClipboardList,
        rbacAllowed: can('cashier.item_report'),
      },
      stock: {
        key: 'stock',
        label: 'Godown Stock',
        icon: Package,
        rbacAllowed: can('cashier.stock_view') || can('cashier.stock_in_out'),
      },
    };

    const orderedKeys: CashierTabKey[] = [];
    const seen = new Set<CashierTabKey>();
    for (const k of cashierSectionOrder) {
      if (k in tabDefs && !seen.has(k)) {
        orderedKeys.push(k);
        seen.add(k);
      }
    }
    for (const k of DEFAULT_CASHIER_SECTION_ORDER) {
      if (!seen.has(k)) {
        orderedKeys.push(k);
        seen.add(k);
      }
    }

    const list: Array<{
      key: CashierTabKey;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      badge?: number;
    }> = [];

    for (const key of orderedKeys) {
      const def = tabDefs[key];
      if (!def.rbacAllowed) continue;
      if (cashierSectionsVisibility[key] === false) continue;
      list.push({
        key: def.key,
        label: def.label,
        icon: def.icon,
        badge: def.badge,
      });
    }

    // Defensive fallback so cashier never renders an empty navigation rail
    if (list.length === 0) {
      list.push({ key: 'pos', label: 'POS Billing', icon: UtensilsCrossed });
    }
    return list;
  }, [can, orders, pendingOnlineCount, cashierSectionOrder, cashierSectionsVisibility]);

  useEffect(() => {
    if (visibleTabs.length > 0 && !visibleTabs.some((t) => t.key === activeTab)) {
      setActiveTab(visibleTabs[0]!.key);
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
      tableNumber: orderType === 'dine_in' && tableNumber !== '' ? tableNumber : null,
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
    let merged: PrinterSettingsRecord = { ...DEFAULT_PRINTER_SETTINGS };
    try {
      const apiRes = await apiGet<
        | ({ data?: Partial<PrinterSettingsRecord> } & Partial<PrinterSettingsRecord>)
        | null
      >('/api/printer-settings');
      const payload =
        apiRes && typeof apiRes === 'object' && apiRes.data && typeof apiRes.data === 'object'
          ? apiRes.data
          : apiRes;
      if (payload && typeof payload === 'object') {
        merged = normalizePrinterSettingsRecord(merged, payload);
        setPrinterSettings(merged);
        return;
      }
    } catch {
      // Fall back to CMS + direct printer_settings table
    }
    try {
      const cmsRes = await apiGet<{ config?: { printer_studio?: Partial<PrinterSettingsRecord> } }>(
        '/api/cms',
        { auth: false },
      );
      if (cmsRes?.config?.printer_studio && typeof cmsRes.config.printer_studio === 'object') {
        merged = normalizePrinterSettingsRecord(merged, cmsRes.config.printer_studio);
      }
    } catch {
      // Non-fatal CMS fallback
    }
    try {
      const { data } = await supabase.from('printer_settings').select('*').limit(1).maybeSingle();
      if (data && typeof data === 'object') {
        merged = normalizePrinterSettingsRecord(merged, data as Partial<PrinterSettingsRecord>);
      }
    } catch {
      // Default settings
    }
    setPrinterSettings(merged);
  }, []);

  const dispatchOrPreviewPrint = useCallback(
    async (
      order: OrderRecord,
      items: OrderItemRecord[],
      options: { type: PrintJobType; isReprint?: boolean },
    ) => {
      const effectiveItems = items.length > 0 ? items : getOrderLineItems(order);
      if (printerSettings?.auto_silent_print === false) {
        const html =
          options.type === 'KOT'
            ? buildKotHtml(order, effectiveItems, printerSettings, options)
            : await buildReceiptHtmlWithQr(order, effectiveItems, printerSettings, options);
        const slipTitle =
          options.type === 'KOT'
            ? 'KOT'
            : options.type === 'KOT_AND_BILL'
              ? 'KOT + Tax Invoice'
              : 'Tax Invoice';
        const title = `${slipTitle} Preview #${
          order.order_number || String(order.id).slice(0, 6)
        }`;
        triggerReceiptPreviewPopup(html, title, async () => {
          if (options.type === 'KOT') {
            await printKot(order, effectiveItems, printerSettings, options).catch(() => {});
          } else {
            await printOrderBill(order, effectiveItems, printerSettings, options).catch(() => {});
          }
        });
        return;
      }
      if (options.type === 'KOT') {
        await printKot(order, effectiveItems, printerSettings, options).catch(() => {});
      } else {
        await printOrderBill(order, effectiveItems, printerSettings, options).catch(() => {});
      }
    },
    [printerSettings],
  );

  const loadCashierLayoutConfig = useCallback(async () => {
    try {
      const cmsRes = await apiGet<{ config?: Record<string, unknown> }>('/api/cms', {
        auth: false,
      });
      if (cmsRes?.config && typeof cmsRes.config === 'object') {
        const normalized = normalizeSiteCmsConfig(cmsRes.config);
        setCashierSectionOrder(normalized.cashier_section_order);
        setCashierSectionsVisibility(normalized.cashier_sections_visibility);
      }
    } catch {
      // Keep current or default Cashier section order & visibility
    }
  }, []);

  const loadMenu = useCallback(async () => {
    try {
      const [rows, catRes] = await Promise.all([
        apiGet<Array<Record<string, unknown>>>('/api/menu', { auth: false }),
        apiGet<CustomCategoryMeta[]>('/api/cms/categories', {
          query: { includeHidden: 'true' },
        }).catch(() => []),
      ]);
      if (Array.isArray(catRes)) {
        setCustomCategories(catRes);
      }
      const merged = mergeMenuCatalog(Array.isArray(rows) ? rows : []);
      setMenu(
        merged.map((item, idx) => ({
          id: Number.isFinite(Number(item.id)) ? Number(item.id) : idx + 1,
          name: item.name,
          category: item.category || 'biryani',
          diet: item.diet || 'veg',
          price: Number(item.price || 0),
          mrp: item.mrp ?? null,
          description: item.description || '',
          image: item.image || MISSING_ITEM_PLACEHOLDER_URL,
          available: item.available !== false,
          featured: item.featured === true,
          gst_applicable: item.gst_applicable !== false,
          sac_code: item.sac_code || '996331',
          is_combo: item.is_combo === true,
        })),
      );
    } catch {
      // Keep cached merged menu if offline
    }
  }, []);

  const loadOrders = useCallback(async () => {
    try {
      const rows = await apiGet<OrderRecord[]>('/api/orders', { query: { limit: 150 } });
      if (Array.isArray(rows)) {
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
    await Promise.all([
      loadOrders(),
      loadTables(),
      loadDelivery(),
      loadCashierLayoutConfig(),
      refreshOutboxCount(),
    ]);
  }, [loadOrders, loadTables, loadDelivery, loadCashierLayoutConfig, refreshOutboxCount]);

  useEffect(() => {
    void loadMenu();
    void loadPrinterSettings();
    void refreshAll();
  }, [loadMenu, loadPrinterSettings, refreshAll]);

  // Sync Cashier-only item billing frequency store whenever loaded orders update
  useEffect(() => {
    if (orders.length === 0) return;
    setBillFreqStore((prev) => {
      const seenSet = new Set(prev.seenOrderIds);
      const nextById = { ...prev.countsById };
      const nextByName = { ...prev.countsByName };
      const nextSeen = [...prev.seenOrderIds];

      const aggById: Record<string, number> = {};
      const aggByName: Record<string, number> = {};
      let changed = false;

      for (const ord of orders) {
        const st = String(ord.status || '').toLowerCase().trim();
        if (st === 'cancelled' || st === 'rejected' || st === 'void') continue;
        const lineItems = getOrderLineItems(ord);
        if (lineItems.length === 0) continue;

        const oid = String(ord.id || '').trim();
        const isUnseen = Boolean(oid && !seenSet.has(oid));

        for (const it of lineItems) {
          const qty = Math.max(0, Number(it.quantity ?? it.qty ?? 1) || 0);
          if (qty <= 0) continue;
          const idKey = it.menu_item_id != null ? String(it.menu_item_id) : '';
          const nameKey = String(it.item_name || it.name || '').trim().toLowerCase();

          if (idKey) {
            aggById[idKey] = (aggById[idKey] || 0) + qty;
            if (isUnseen) {
              nextById[idKey] = (nextById[idKey] || 0) + qty;
              changed = true;
            }
          }
          if (nameKey) {
            aggByName[nameKey] = (aggByName[nameKey] || 0) + qty;
            if (isUnseen) {
              nextByName[nameKey] = (nextByName[nameKey] || 0) + qty;
              changed = true;
            }
          }
        }

        if (isUnseen && oid) {
          seenSet.add(oid);
          nextSeen.push(oid);
          changed = true;
        }
      }

      // Ensure counts never fall behind loaded orders aggregate
      for (const [k, aggVal] of Object.entries(aggById)) {
        if (aggVal > (nextById[k] || 0)) {
          nextById[k] = aggVal;
          changed = true;
        }
      }
      for (const [k, aggVal] of Object.entries(aggByName)) {
        if (aggVal > (nextByName[k] || 0)) {
          nextByName[k] = aggVal;
          changed = true;
        }
      }

      if (!changed) return prev;
      const updated: CashierBillFrequencyStore = {
        countsById: nextById,
        countsByName: nextByName,
        seenOrderIds: nextSeen.slice(-MAX_SEEN_FREQ_ORDER_IDS),
      };
      persistBillFreqStore(updated);
      return updated;
    });
  }, [orders]);

  const recordBilledItemsFrequency = useCallback(
    (items: readonly CartLineItem[], orderId?: string | null) => {
      if (items.length === 0) return;
      setBillFreqStore((prev) => {
        const nextById = { ...prev.countsById };
        const nextByName = { ...prev.countsByName };
        const nextSeen = [...prev.seenOrderIds];
        const oid = String(orderId || '').trim();
        if (oid && !nextSeen.includes(oid)) {
          nextSeen.push(oid);
        }
        for (const line of items) {
          const qty = Math.max(0, Number(line.quantity || 0));
          if (qty <= 0) continue;
          if (line.menu_item_id != null) {
            const idKey = String(line.menu_item_id);
            nextById[idKey] = (nextById[idKey] || 0) + qty;
          }
          const nameKey = line.name.trim().toLowerCase();
          if (nameKey) {
            nextByName[nameKey] = (nextByName[nameKey] || 0) + qty;
          }
        }
        const updated: CashierBillFrequencyStore = {
          countsById: nextById,
          countsByName: nextByName,
          seenOrderIds: nextSeen.slice(-MAX_SEEN_FREQ_ORDER_IDS),
        };
        persistBillFreqStore(updated);
        return updated;
      });
    },
    [],
  );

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

  // Live RBAC toggle & Admin layout polling (every 15s) + Heartbeat (every 60s)
  useEffect(() => {
    const rbacTimer = setInterval(() => {
      fetchMyAccess()
        .then((next) => setAccess(next))
        .catch(() => {});
      void loadCashierLayoutConfig();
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
  }, [loadCashierLayoutConfig]);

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

  const resolvedCategories = useMemo(
    () => buildResolvedCategoryDirectory(menu, customCategories),
    [menu, customCategories],
  );

  const getItemBilledCount = useCallback(
    (item: MenuCatalogItem): number => {
      const byId = billFreqStore.countsById[String(item.id)] || 0;
      const byName = billFreqStore.countsByName[item.name.trim().toLowerCase()] || 0;
      return Math.max(byId, byName);
    },
    [billFreqStore],
  );

  const isAllCategory = selectedCategory.toUpperCase() === 'ALL';

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim();
    const targetSlug = isAllCategory ? 'all' : normalizeCategorySlug(selectedCategory).toLowerCase();
    const indexed = menu
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => {
        if (!isAllCategory && normalizeCategorySlug(item.category).toLowerCase() !== targetSlug) {
          return false;
        }
        if (!q) return true;
        return (
          matchesMenuSearch(item, q, getCategoryDisplayLabel(item.category, customCategories)) ||
          String(item.id).includes(q)
        );
      });

    // Cashier-only: in "All" category, bubble most frequently billed items to the top
    if (isAllCategory) {
      indexed.sort((a, b) => {
        const freqDiff = getItemBilledCount(b.item) - getItemBilledCount(a.item);
        return freqDiff !== 0 ? freqDiff : a.idx - b.idx;
      });
    }

    return indexed.map(({ item }) => item);
  }, [menu, isAllCategory, selectedCategory, searchQuery, getItemBilledCount]);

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
    setTableNumber('');
    setResumedTableNumber(null);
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
      if (orderType === 'dine_in') {
        if (tableNumber === '') {
          setTableSelectError(true);
          showToast('Select an available table (T1–T19) first to Hold / KOT / Settle.', 'error');
          return;
        }
        const isEditingSameResumedTable = Boolean(
          resumedOrderId && resumedTableNumber === tableNumber,
        );
        if (!isEditingSameResumedTable && runningTableNumbers.has(tableNumber)) {
          setTableSelectError(true);
          showToast(
            `Table T${tableNumber} is currently running — tap it in Hold Orders / Tables to resume or settle.`,
            'error',
          );
          setTableNumber('');
          return;
        }
      }
      setTableSelectError(false);

      const resolvedTableNumber = orderType === 'dine_in' && tableNumber !== '' ? tableNumber : null;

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
      const isResumedPatch = Boolean(resumedOrderId);
      const resumedSettlePayload = resumedOrderId
        ? {
            id: resumedOrderId,
            table_number: resolvedTableNumber,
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
            table_number: resolvedTableNumber,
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
          (orderType === 'dine_in' && resolvedTableNumber
            ? `Table ${resolvedTableNumber}`
            : 'Walk-in Guest'),
        customer_phone: customerPhone.replace(/\D/g, '').slice(-10) || '9999999999',
        order_type: orderType === 'dine_in' ? 'table' : orderType,
        table_number: resolvedTableNumber,
        table_zone:
          resolvedTableNumber !== null
            ? resolvedTableNumber <= 12
              ? 'indoor'
              : 'outdoor'
            : null,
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
        } else if (isResumedPatch && (mode === 'hold' || mode === 'kot') && resumedHoldPayload) {
          savedOrder = await apiPatch<OrderRecord>('/api/orders', resumedHoldPayload, {
            idempotencyKey,
          });
        } else {
          savedOrder = await apiPost<OrderRecord>('/api/orders', payload, { idempotencyKey });
        }

        const savedItemsForState: OrderItemRecord[] =
          savedOrder.items ??
          cart.map((c) => ({
            item_name: c.name,
            quantity: c.quantity,
            unit_price: c.unit_price,
            line_total: c.quantity * c.unit_price,
            gst_applicable: c.gst_applicable,
          }));

        const mergedSavedOrder: OrderRecord = {
          ...savedOrder,
          table_number: savedOrder.table_number ?? resolvedTableNumber,
          order_type: savedOrder.order_type ?? payload.order_type,
          status: savedOrder.status ?? (isHold ? 'hold' : 'delivered'),
          ticket_status: savedOrder.ticket_status ?? (isHold ? 'HOLD' : 'CLOSED'),
          payment_method: isHold ? 'pay_later' : posPayMethod,
          payment_status: isHold ? 'unpaid' : 'paid',
          notes: savedOrder.notes || fullNotes,
          items: savedItemsForState,
        };

        // Optimistically update orders list so Hold Queue badge & Table Lock reflect immediately
        if (mergedSavedOrder.id) {
          setOrders((prev) => {
            const exists = prev.some((o) => o.id === mergedSavedOrder.id);
            return exists
              ? prev.map((o) => (o.id === mergedSavedOrder.id ? { ...o, ...mergedSavedOrder } : o))
              : [mergedSavedOrder, ...prev];
          });
        }

        const printType: PrintJobType | null =
          mode === 'kot'
            ? 'KOT'
            : mode === 'settle'
              ? !isResumedPatch && can('cashier.kot_print')
                ? 'KOT_AND_BILL'
                : 'BILL'
              : null;
        if (printType) {
          await dispatchOrPreviewPrint(mergedSavedOrder, savedItemsForState, {
            type: printType,
          }).catch(() => {});
        }

        const tableTag = resolvedTableNumber ? ` (Table T${resolvedTableNumber})` : '';
        showToast(
          mode === 'hold'
            ? `Order #${savedOrder.order_number || ''}${tableTag} placed on Hold`
            : mode === 'kot'
              ? `KOT sent to kitchen (#${savedOrder.order_number || ''}${tableTag})`
              : printType === 'KOT_AND_BILL'
                ? `Settled via ${posPayMethod.toUpperCase()} (#${savedOrder.order_number || ''}) — KOT & Bill sent`
                : `Bill settled via ${posPayMethod.toUpperCase()} (#${savedOrder.order_number || ''})`,
          'success',
        );
        recordBilledItemsFrequency(cart, savedOrder?.id);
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
          recordBilledItemsFrequency(cart);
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
      dispatchOrPreviewPrint,
      posPayMethod,
      posNotes,
      resumedOrderId,
      resumedTableNumber,
      runningTableNumbers,
      recordBilledItemsFrequency,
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
    const loadedItems: CartLineItem[] = getOrderLineItems(order).map((it, idx) => ({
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
    if (order.table_number) {
      const tNum = Number(order.table_number);
      setTableNumber(tNum);
      setResumedTableNumber(tNum);
    } else {
      setTableNumber('');
      setResumedTableNumber(null);
    }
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
    () => orders.filter((o) => isActiveHoldOrder(o)),
    [orders],
  );

  const todayOnlineOrders = useMemo(() => {
    const todayKey = toIstDateKey(new Date());
    return orders
      .filter((o) => {
        if (!isGenuineOnlineOrder(o)) return false;
        if (isActiveHoldOrder(o)) return false;
        const orderDay = toIstDateKey(o.created_at || o.updated_at);
        return orderDay === todayKey;
      })
      .sort((a, b) => {
        const aPending = ['pending', 'new'].includes(String(a.status || '').toLowerCase()) ? 0 : 1;
        const bPending = ['pending', 'new'].includes(String(b.status || '').toLowerCase()) ? 0 : 1;
        if (aPending !== bPending) return aPending - bPending;
        return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
      });
  }, [orders]);

  const allActiveOnlineOrders = useMemo(
    () =>
      orders
        .filter((o) => {
          if (!isGenuineOnlineOrder(o)) return false;
          if (isActiveHoldOrder(o)) return false;
          const st = String(o.status || '').toLowerCase().trim();
          return ['pending', 'new', 'confirmed', 'accepted', 'preparing', 'ready'].includes(st);
        })
        .sort((a, b) => {
          const aPending = ['pending', 'new'].includes(String(a.status || '').toLowerCase()) ? 0 : 1;
          const bPending = ['pending', 'new'].includes(String(b.status || '').toLowerCase()) ? 0 : 1;
          if (aPending !== bPending) return aPending - bPending;
          return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
        }),
    [orders],
  );

  const onlineQueueOrders =
    onlineDateFilter === 'today' ? todayOnlineOrders : allActiveOnlineOrders;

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

  const activeTabMeta = useMemo(
    () => visibleTabs.find((t) => t.key === activeTab) ?? visibleTabs[0],
    [visibleTabs, activeTab],
  );

  const renderSidebarNav = (onAfterSelect?: () => void) => (
    <div className="flex flex-col h-full bg-white">
      {/* Brand Header inside Sidebar */}
      <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#0c831f] text-white flex items-center justify-center font-display font-black text-sm shadow-xs shrink-0">
            L
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-display text-sm font-extrabold tracking-tight text-slate-900 truncate">
                LIMRA POS
              </span>
              <span className="px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0] shrink-0">
                {access.role}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 truncate">
              {access.name || access.email || 'Counter Terminal'}
            </p>
          </div>
        </div>
        {onAfterSelect && (
          <button
            type="button"
            onClick={onAfterSelect}
            aria-label="Close navigation menu"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer lg:hidden"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Navigation Links */}
      <nav aria-label="Cashier POS Sidebar" className="flex-1 overflow-y-auto p-3 space-y-1">
        <p className="px-2.5 pb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
          Counter Operations
        </p>
        {visibleTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setActiveTab(tab.key);
                onAfterSelect?.();
              }}
              aria-current={active ? 'page' : undefined}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-xs font-bold transition-colors cursor-pointer border ${
                active
                  ? 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0] font-extrabold shadow-2xs'
                  : 'bg-transparent text-slate-600 border-transparent hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#0c831f]' : 'text-slate-400'}`} />
                <span className="truncate">{tab.label}</span>
              </span>
              {typeof tab.badge === 'number' && tab.badge > 0 && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                    active
                      ? 'bg-[#0c831f] text-white'
                      : 'bg-amber-100 text-amber-900 border border-amber-200'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Sidebar Footer: Admin Hub Shortcut + Hotkeys */}
      <div className="p-3 border-t border-slate-200 space-y-2 bg-[#f8fafc]">
        {isPrivileged && (
          <button
            type="button"
            onClick={() => {
              onAfterSelect?.();
              navigate('/admin');
            }}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
          >
            <LayoutDashboard className="w-3.5 h-3.5 text-[#0c831f]" />
            Open Admin Hub
          </button>
        )}
        <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 text-[10px] text-slate-500 flex items-center justify-between">
          <span>
            <kbd className="px-1 py-0.5 rounded bg-slate-100 border border-slate-200 font-bold text-slate-700">
              F1
            </kbd>{' '}
            Hold
          </span>
          <span>
            <kbd className="px-1 py-0.5 rounded bg-slate-100 border border-slate-200 font-bold text-slate-700">
              F2
            </kbd>{' '}
            Settle
          </span>
          <span className="font-mono font-semibold text-slate-400">SAC {SAC_RESTAURANT_SERVICE}</span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#f8fafc] text-[#0f172a] flex">
      {/* Desktop Left Sidebar Navigation Rail */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 shrink-0 border-r border-slate-200 bg-white sticky top-0 h-screen z-30">
        {renderSidebarNav()}
      </aside>

      {/* Mobile Collapsible Sidebar Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Cashier navigation menu"
        >
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative z-10 w-64 max-w-[82vw] h-full shadow-2xl border-r border-slate-200 bg-white">
            {renderSidebarNav(() => setMobileNavOpen(false))}
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        {/* Minimal Slim Top Header */}
        <header className="sticky top-0 z-20 h-14 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-3 sm:px-5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open cashier menu"
              className="lg:hidden p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm font-extrabold tracking-tight text-slate-900 truncate">
                {activeTabMeta?.label || 'POS Billing'}
              </h1>
              <p className="text-[11px] text-slate-500 hidden sm:block truncate">
                LIMRA Counter Terminal · SAC {SAC_RESTAURANT_SERVICE}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                isOnline
                  ? 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0]'
                  : 'bg-red-50 text-red-700 border-red-200'
              }`}
            >
              {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">
                {isOnline ? (realtimeMode === 'SUBSCRIBED' ? 'Live Sync' : 'Online') : 'Offline'}
              </span>
            </span>

            {pendingOutboxCount > 0 && (
              <button
                type="button"
                onClick={() => void flushOutbox().then(() => refreshAll())}
                className="px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 cursor-pointer"
              >
                Outbox ({pendingOutboxCount})
              </button>
            )}

            <button
              type="button"
              onClick={() => void refreshAll()}
              aria-label="Refresh counter data"
              title="Refresh counter data"
              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void signOut().then(() => navigate('/admin-login'))}
              className="px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </header>

        {/* Persistent Non-Blocking Alert Strip While Pending Online Orders Are Ringing */}
        {canOnlineOrders && pendingOnlineCount > 0 && (
          <div
            role="alert"
            className="bg-amber-50 border-b border-amber-200 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2 text-xs font-extrabold text-amber-950">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-amber-500 text-white animate-pulse shrink-0">
                <BellRing className="w-3.5 h-3.5" />
              </span>
              <span>
                {pendingOnlineCount} New Online Order{pendingOnlineCount === 1 ? '' : 's'} Waiting —
                Accept or Cancel to silence alert
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={playOrderAlertChime}
                className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 text-[11px] font-bold cursor-pointer"
              >
                Ring Now
              </button>
              <button
                type="button"
                onClick={() => {
                  setOnlineDateFilter('today');
                  setActiveTab('online');
                }}
                className="px-3 py-1 rounded-lg bg-[#0c831f] hover:bg-[#096a18] text-white text-[11px] font-extrabold cursor-pointer"
              >
                Open Online Orders ({pendingOnlineCount})
              </button>
            </div>
          </div>
        )}

        {/* Toast Banner */}
        {toast && (
          <div
            role="status"
            className={`fixed bottom-4 right-4 z-50 px-4 py-3 rounded-xl shadow-lg text-xs font-bold border ${
              toast.kind === 'error'
                ? 'bg-red-600 text-white border-red-700'
                : toast.kind === 'success'
                  ? 'bg-[#0c831f] text-white border-[#096a18]'
                  : 'bg-slate-900 text-white border-slate-800'
            }`}
          >
            {toast.msg}
          </div>
        )}

        {/* Main Content */}
        <main className="flex-1 p-3 sm:p-4 max-w-[1600px] w-full mx-auto limra-page-enter">
          {activeTab === 'pos' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Menu Grid */}
              <section className="lg:col-span-7 xl:col-span-8 space-y-3">
                <div className="bg-white border border-slate-200 rounded-2xl p-3 shadow-xs flex flex-wrap items-center gap-2.5">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search dish name, category, or ID…"
                      className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs font-medium text-slate-900 focus:outline-none focus:border-[#0c831f]"
                    />
                  </div>

                  {/* Pictures ON/OFF Toggle */}
                  <button
                    type="button"
                    aria-pressed={posConfig.show_item_pictures}
                    onClick={() =>
                      setPosConfig((prev) => ({
                        ...prev,
                        show_item_pictures: !prev.show_item_pictures,
                      }))
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${
                      posConfig.show_item_pictures
                        ? 'bg-[#f0fdf4] border-[#bbf7d0] text-[#0c831f]'
                        : 'bg-[#f8fafc] border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {posConfig.show_item_pictures ? (
                      <ImageIcon className="w-3.5 h-3.5" />
                    ) : (
                      <ImageOff className="w-3.5 h-3.5" />
                    )}
                    <span>Pictures: {posConfig.show_item_pictures ? 'ON' : 'OFF'}</span>
                  </button>

                  {/* Compact / Card Grid Toggle */}
                  <div
                    role="group"
                    aria-label="POS grid density"
                    className="inline-flex items-center rounded-xl border border-slate-200 bg-[#f8fafc] p-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={posConfig.grid_density === 'compact'}
                      onClick={() =>
                        setPosConfig((prev) => ({ ...prev, grid_density: 'compact' }))
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                        posConfig.grid_density === 'compact'
                          ? 'bg-[#0c831f] text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Grid3X3 className="w-3.5 h-3.5" />
                      Compact
                    </button>
                    <button
                      type="button"
                      aria-pressed={posConfig.grid_density === 'comfortable'}
                      onClick={() =>
                        setPosConfig((prev) => ({ ...prev, grid_density: 'comfortable' }))
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                        posConfig.grid_density === 'comfortable'
                          ? 'bg-[#0c831f] text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      Card Grid
                    </button>
                  </div>

                  {isAllCategory && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#f0fdf4] border border-[#bbf7d0] text-[11px] font-semibold text-[#0c831f]">
                      <TrendingUp className="w-3 h-3" />
                      Sorted by most billed
                    </span>
                  )}

                  <span className="text-[11px] font-bold text-slate-500 hidden xl:inline">
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700">
                      F1
                    </kbd>{' '}
                    Hold ·{' '}
                    <kbd className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700">
                      F2
                    </kbd>{' '}
                    Settle
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pb-1">
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('ALL')}
                    className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border transition-colors cursor-pointer ${
                      isAllCategory
                        ? 'bg-[#0c831f] text-white border-[#0c831f]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    All ({menu.length})
                  </button>
                  {resolvedCategories.map((cat) => (
                    <button
                      key={cat.slug}
                      type="button"
                      onClick={() => setSelectedCategory(cat.slug)}
                      className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                        selectedCategory === cat.slug
                          ? 'bg-[#0c831f] text-white border-[#0c831f]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <span>{cat.emoji}</span>
                      <span>{cat.label}</span>
                      <span className="text-[10px] opacity-80">({cat.itemCount})</span>
                    </button>
                  ))}
                </div>

                <div
                  className={
                    posConfig.grid_density === 'compact'
                      ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2'
                      : 'grid grid-cols-2 sm:grid-cols-3 gap-3'
                  }
                >
                  {filteredMenu.map((item) => {
                    const isCompact = posConfig.grid_density === 'compact';
                    const billedCount = getItemBilledCount(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={!item.available}
                        onClick={() => addToCart(item)}
                        className={`text-left rounded-2xl border transition-all cursor-pointer flex flex-col justify-between overflow-hidden ${
                          isCompact ? 'p-2.5 gap-1.5' : 'p-3 gap-2'
                        } ${
                          item.available
                            ? 'bg-white border-slate-200 hover:border-[#0c831f] hover:shadow-sm'
                            : 'bg-slate-100 border-slate-200 opacity-55 cursor-not-allowed'
                        }`}
                      >
                        {posConfig.show_item_pictures && (
                          <div
                            className={`w-full overflow-hidden rounded-xl bg-slate-100 border border-slate-100 ${
                              isCompact ? 'h-16' : 'h-24'
                            }`}
                          >
                            <img
                              src={item.image || MISSING_ITEM_PLACEHOLDER_URL}
                              alt={item.name}
                              loading="lazy"
                              onError={(e) => {
                                const img = e.currentTarget;
                                if (img.dataset['fallbackApplied']) return;
                                img.dataset['fallbackApplied'] = '1';
                                img.src = MISSING_ITEM_PLACEHOLDER_URL;
                              }}
                              className="w-full h-full object-cover"
                            />
                          </div>
                        )}
                        <div>
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span
                              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                                item.diet === 'non-veg' ? 'bg-red-600' : 'bg-[#0c831f]'
                              }`}
                            />
                            <span className="text-[10px] font-semibold text-slate-400 uppercase truncate">
                              {getCategoryDisplayLabel(item.category, customCategories)}
                            </span>
                          </div>
                          <h3
                            className={`font-extrabold text-slate-900 line-clamp-2 ${
                              isCompact ? 'text-[11px] leading-snug' : 'text-xs'
                            }`}
                          >
                            {item.name}
                          </h3>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className={`font-black text-[#0c831f] tabular-nums ${
                              isCompact ? 'text-xs' : 'text-sm'
                            }`}
                          >
                            ₹{Number(item.price).toFixed(0)}
                          </span>
                          <div className="flex items-center gap-1">
                            {billedCount > 0 && (
                              <span
                                title={`Billed ${billedCount} time(s)`}
                                className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]/70 tabular-nums"
                              >
                                {billedCount}x
                              </span>
                            )}
                            {!item.available && (
                              <span className="text-[10px] font-bold text-red-600">OOS</span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                  {filteredMenu.length === 0 && (
                    <div className="col-span-full bg-white border border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-500">
                      No menu items match your filter.
                    </div>
                  )}
                </div>
              </section>

              {/* Billing Cart */}
              <aside className="lg:col-span-5 xl:col-span-4 bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3.5 sticky top-18">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                    <ShoppingBag className="w-4 h-4 text-[#0c831f]" />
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
                      className={`py-2 rounded-xl text-xs font-bold border capitalize cursor-pointer transition-colors ${
                        orderType === t
                          ? 'bg-[#f0fdf4] border-[#0c831f] text-[#0c831f]'
                          : 'bg-[#f8fafc] border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {t.replace('_', ' ')}
                    </button>
                  ))}
                </div>

                {orderType === 'dine_in' && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="block text-[11px] font-bold text-slate-600">
                        Select Table (1–{TABLE_COUNT})
                      </label>
                      <span
                        className={`text-[10px] font-semibold ${
                          tableSelectError && tableNumber === ''
                            ? 'text-amber-700 font-extrabold'
                            : 'text-slate-500'
                        }`}
                      >
                        {tableNumber !== ''
                          ? `Selected: T${tableNumber}`
                          : tableSelectError
                            ? 'Pick a table to Hold / Settle'
                            : runningTableNumbers.size > 0
                              ? `${runningTableNumbers.size} active · tap free or resume`
                              : 'Tap a free table'}
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Dine-in table selector"
                      className={`grid grid-cols-5 gap-1.5 max-h-40 overflow-y-auto p-1 rounded-xl border transition-colors ${
                        tableSelectError && tableNumber === ''
                          ? 'border-amber-400 bg-amber-50/70 ring-2 ring-amber-200'
                          : 'border-slate-200 bg-[#f8fafc]'
                      }`}
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, idx) => idx + 1).map((n) => {
                        const runningLabel = runningTableStatusMap.get(n) ?? null;
                        const activeOrderForTable = activeTableOrderMap.get(n) ?? null;
                        const isSameResumed = Boolean(resumedOrderId && resumedTableNumber === n);
                        const canQuickResume = Boolean(
                          runningLabel && !isSameResumed && activeOrderForTable && cart.length === 0,
                        );
                        const isRunningLocked = Boolean(runningLabel && !isSameResumed && !canQuickResume);
                        const isSelected = tableNumber === n;
                        const isHeld = runningLabel === 'Held';
                        return (
                          <button
                            key={n}
                            type="button"
                            disabled={isRunningLocked}
                            aria-disabled={isRunningLocked ? 'true' : undefined}
                            aria-pressed={isSelected}
                            title={
                              canQuickResume
                                ? `Table T${n} is ${runningLabel} — tap to resume into POS`
                                : isRunningLocked
                                  ? `Table T${n} is ${runningLabel} — clear cart or open Hold Orders / Tables to resume`
                                  : `Table ${n} (${n <= 12 ? 'Indoor' : 'Outdoor'})`
                            }
                            onClick={() => {
                              if (canQuickResume && activeOrderForTable) {
                                setTableSelectError(false);
                                resumeOrderIntoPos(activeOrderForTable);
                                return;
                              }
                              if (isRunningLocked) return;
                              setTableSelectError(false);
                              setTableNumber(n);
                            }}
                            className={`rounded-lg border px-1.5 py-1.5 text-center transition-colors flex flex-col items-center justify-center ${
                              isSelected
                                ? 'bg-[#0c831f] border-[#0c831f] text-white shadow-2xs cursor-pointer'
                                : canQuickResume
                                  ? isHeld
                                    ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100 cursor-pointer'
                                    : 'bg-sky-50 border-sky-300 text-sky-900 hover:bg-sky-100 cursor-pointer'
                                  : isRunningLocked
                                    ? isHeld
                                      ? 'bg-amber-50/60 border-amber-200 text-amber-700/75 cursor-not-allowed opacity-80'
                                      : 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed opacity-75'
                                    : 'bg-white border-slate-200 text-slate-800 hover:border-[#0c831f] hover:bg-[#f0fdf4] cursor-pointer'
                            }`}
                          >
                            <span className="text-[11px] font-extrabold leading-tight inline-flex items-center gap-0.5">
                              {isRunningLocked && <Lock className="w-2.5 h-2.5" />}
                              T{n}
                            </span>
                            <span
                              className={`text-[9px] font-bold leading-tight mt-0.5 ${
                                isSelected
                                  ? 'text-emerald-100'
                                  : isHeld
                                    ? 'text-amber-700'
                                    : runningLabel
                                      ? 'text-sky-700'
                                      : 'text-slate-400'
                              }`}
                            >
                              {isSameResumed
                                ? 'Editing'
                                : runningLabel
                                  ? canQuickResume
                                    ? `${runningLabel} ↺`
                                    : runningLabel
                                  : n <= 12
                                    ? 'In'
                                    : 'Out'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="Guest Phone (10 digits)"
                    maxLength={14}
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs text-slate-900 focus:outline-none focus:border-[#0c831f]"
                  />
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Guest Name"
                    maxLength={80}
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs text-slate-900 focus:outline-none focus:border-[#0c831f]"
                  />
                </div>

                {orderType === 'delivery' && (
                  <input
                    type="text"
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="Delivery address & landmark"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs text-slate-900 focus:outline-none focus:border-[#0c831f]"
                  />
                )}

                {/* Cart Items */}
                <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {cart.length === 0 ? (
                    <p className="p-6 text-center text-xs text-slate-400">
                      Tap dishes on the left to add them to this bill.
                    </p>
                  ) : (
                    cart.map((line) => (
                      <div key={line.key} className="p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-slate-900 truncate">{line.name}</p>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            {can('cashier.edit_item_price') ? (
                              <input
                                type="number"
                                min="0"
                                value={line.unit_price}
                                onChange={(e) =>
                                  updateCartPrice(line.key, Number(e.target.value) || 0)
                                }
                                className="w-16 px-1.5 py-0.5 rounded border border-slate-300 text-[11px] font-bold text-slate-900 tabular-nums"
                              />
                            ) : (
                              <span className="text-[11px] text-slate-500 tabular-nums">
                                ₹{line.unit_price}
                              </span>
                            )}
                            <span className="text-[11px] text-slate-400">
                              × {line.quantity} = ₹{(line.unit_price * line.quantity).toFixed(2)}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => updateCartQty(line.key, -1)}
                            className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-sm cursor-pointer"
                          >
                            −
                          </button>
                          <span className="w-6 text-center text-xs font-extrabold text-slate-900 tabular-nums">
                            {line.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateCartQty(line.key, 1)}
                            className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-sm cursor-pointer"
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
                    <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                      Discount % (Max {effectiveMaxDiscount}%)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={discountPct}
                      onChange={(e) => handleDiscountChange(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-900 focus:outline-none focus:border-[#0c831f]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                      Direct Settle Mode
                    </label>
                    <select
                      value={posPayMethod}
                      onChange={(e) => setPosPayMethod(e.target.value as HoldSettlePaymentMethod)}
                      className="w-full px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-bold bg-white text-slate-900 focus:outline-none focus:border-[#0c831f]"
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
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs text-slate-900 focus:outline-none focus:border-[#0c831f]"
                />

                {/* GST Breakdown */}
                <div className="rounded-xl bg-[#f8fafc] border border-slate-200 p-3 space-y-1 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="tabular-nums font-semibold">{formatRupee(cartBilling.subtotal)}</span>
                  </div>
                  {cartBilling.discountAmt > 0 && (
                    <div className="flex justify-between text-[#0c831f]">
                      <span>Discount ({cartBilling.discountPct}%)</span>
                      <span className="tabular-nums font-semibold">
                        -{formatRupee(cartBilling.discountAmt)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-600">
                    <span>CGST @ {cartBilling.cgstRate}% (SAC {SAC_RESTAURANT_SERVICE})</span>
                    <span className="tabular-nums">{formatRupee(cartBilling.cgstAmt)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>SGST @ {cartBilling.sgstRate}%</span>
                    <span className="tabular-nums">{formatRupee(cartBilling.sgstAmt)}</span>
                  </div>
                  <div className="flex justify-between text-base font-black text-slate-900 pt-1.5 border-t border-slate-200">
                    <span>Grand Total</span>
                    <span className="tabular-nums">{formatBillAmount(cartBilling.grandTotal)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={cart.length === 0 || submittingPos || !can('cashier.hold_orders')}
                    onClick={() => void submitPosOrder('hold')}
                    className="py-2.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-40 text-amber-900 text-xs font-extrabold cursor-pointer"
                  >
                    Hold (F1)
                  </button>
                  <button
                    type="button"
                    disabled={cart.length === 0 || submittingPos || !can('cashier.kot_print')}
                    onClick={() => void submitPosOrder('kot')}
                    className="py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-800 text-xs font-extrabold cursor-pointer"
                  >
                    Send KOT
                  </button>
                  <button
                    type="button"
                    disabled={cart.length === 0 || submittingPos}
                    onClick={() => void submitPosOrder('settle')}
                    className="py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] disabled:opacity-40 text-white text-xs font-extrabold cursor-pointer shadow-xs"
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
                <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-extrabold text-slate-900">
                      Hold Orders Queue ({holdOrders.length})
                    </h2>
                    <p className="text-xs text-slate-500">
                      Settling a held order strictly requires explicit Cash / UPI / Card / Split selection.
                    </p>
                  </div>
                </div>
                {holdOrders.length === 0 ? (
                  <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-xs text-slate-500 shadow-xs">
                    No held orders right now. Press F1 in POS Billing to place a bill on Hold.
                  </div>
                ) : (
                  holdOrders.map((ord) => {
                    const counts = summarizeOrderItemCounts(ord);
                    return (
                      <div
                        key={ord.id}
                        className={`bg-white border rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3 ${
                          selectedHoldOrder?.id === ord.id
                            ? 'border-[#0c831f] ring-2 ring-[#0c831f]/15'
                            : 'border-slate-200'
                        }`}
                      >
                        <div
                          className="cursor-pointer flex-1 min-w-[200px]"
                          onClick={() => setSelectedHoldOrder(ord)}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-extrabold text-sm text-slate-900">
                              #{ord.order_number || ord.id.slice(0, 6)}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]">
                              {ord.table_number ? `Table ${ord.table_number}` : (ord.order_type || 'HOLD').toUpperCase()}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDetailOrder(ord);
                              }}
                              className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 hover:bg-[#f0fdf4] text-slate-700 hover:text-[#0c831f] border border-slate-200 hover:border-[#bbf7d0] transition-colors cursor-pointer"
                            >
                              {counts.unique > 0
                                ? `${counts.unique} ${counts.unique === 1 ? 'item' : 'items'} (${counts.totalQty} qty)`
                                : 'View items'}
                            </button>
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {ord.customer_name || 'Walk-in Guest'} ·{' '}
                            {ord.created_at ? new Date(ord.created_at).toLocaleTimeString('en-IN') : ''}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-black text-slate-900 tabular-nums mr-1">
                            {formatBillAmount(ord.total_amount || 0)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setDetailOrder(ord)}
                            className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5 text-slate-500" />
                            Details
                          </button>
                          <button
                            type="button"
                            onClick={() => resumeOrderIntoPos(ord)}
                            className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
                          >
                            Resume in POS
                          </button>
                          <button
                            type="button"
                            onClick={() => setHoldSettleOrder(ord)}
                            className="px-3.5 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer"
                          >
                            Settle Bill
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
                {selectedHoldOrder ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between border-b border-slate-200 pb-3 gap-2">
                      <div>
                        <h3 className="font-extrabold text-sm text-slate-900">
                          Held Ticket #{selectedHoldOrder.order_number || selectedHoldOrder.id.slice(0, 6)}
                        </h3>
                        <p className="text-xs text-slate-500">
                          {selectedHoldOrder.customer_name || 'Walk-in Guest'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDetailOrder(selectedHoldOrder)}
                          className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5 text-slate-500" />
                          Details
                        </button>
                        <button
                          type="button"
                          onClick={() => setHoldSettleOrder(selectedHoldOrder)}
                          className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer"
                        >
                          Settle Now
                        </button>
                      </div>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {getOrderLineItems(selectedHoldOrder).map((it, idx) => (
                        <div key={it.id || idx} className="py-2 flex justify-between text-xs">
                          <span className="font-semibold text-slate-800">
                            {it.quantity ?? it.qty ?? 1}× {it.item_name || it.name}
                          </span>
                          <span className="font-bold text-slate-900 tabular-nums">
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
                    <div className="pt-2 border-t border-slate-200 flex justify-between font-black text-sm text-slate-900">
                      <span>Total Payable</span>
                      <span>{formatBillAmount(selectedHoldOrder.total_amount || 0)}</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 text-center py-8">
                    Click any held order to inspect its items before settling.
                  </p>
                )}
              </div>
            </div>
          )}

          {activeTab === 'online' && (
            <div className="space-y-3">
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] flex items-center justify-center text-[#0c831f]">
                    <Volume2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-base font-extrabold text-slate-900">
                      Online Customer Orders ({onlineQueueOrders.length})
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Website Delivery, Pickup &amp; Table QR orders only · POS counter bills excluded
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Online orders scope"
                    className="inline-flex items-center rounded-xl border border-slate-200 bg-[#f8fafc] p-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={onlineDateFilter === 'today'}
                      onClick={() => setOnlineDateFilter('today')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        onlineDateFilter === 'today'
                          ? 'bg-[#0c831f] text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Today&apos;s Online ({todayOnlineOrders.length})
                    </button>
                    <button
                      type="button"
                      aria-pressed={onlineDateFilter === 'all_active'}
                      onClick={() => setOnlineDateFilter('all_active')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        onlineDateFilter === 'all_active'
                          ? 'bg-[#0c831f] text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      All Active Online ({allActiveOnlineOrders.length})
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={playOrderAlertChime}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Test Alert Sound
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {onlineQueueOrders.map((ord) => {
                  const st = String(ord.status || '').toLowerCase().trim();
                  const isPending = st === 'pending' || st === 'new';
                  const counts = summarizeOrderItemCounts(ord);
                  const ordItems = getOrderLineItems(ord);
                  return (
                    <div
                      key={ord.id}
                      className={`bg-white border rounded-2xl p-4 shadow-xs space-y-3 ${
                        isPending
                          ? 'border-amber-300 ring-2 ring-amber-200/60'
                          : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-black text-sm text-slate-900">
                              #{ord.order_number || ord.id.slice(0, 6)}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]">
                              {getOnlineChannelLabel(ord)}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                isPending
                                  ? 'bg-amber-100 text-amber-900 border-amber-300'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {ord.status}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                              {ord.payment_status || 'unpaid'}
                            </span>
                            <button
                              type="button"
                              onClick={() => setDetailOrder(ord)}
                              className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 hover:bg-[#f0fdf4] text-slate-700 hover:text-[#0c831f] border border-slate-200 hover:border-[#bbf7d0] transition-colors cursor-pointer"
                            >
                              {counts.unique > 0
                                ? `${counts.unique} ${counts.unique === 1 ? 'item' : 'items'} (${counts.totalQty} qty)`
                                : 'View items'}
                            </button>
                          </div>
                          <p className="text-xs text-slate-600 mt-1">
                            {ord.customer_name || 'Guest'} · {ord.customer_phone || ''}
                            {ord.created_at
                              ? ` · ${new Date(ord.created_at).toLocaleTimeString('en-IN', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}`
                              : ''}
                          </p>
                          {ord.delivery_address && (
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {ord.delivery_address}
                            </p>
                          )}
                        </div>
                        <span className="text-base font-black text-slate-900 tabular-nums">
                          {formatBillAmount(ord.total_amount || 0)}
                        </span>
                      </div>

                      <div className="text-xs text-slate-700 bg-[#f8fafc] border border-slate-100 rounded-xl p-2.5 space-y-1">
                        {ordItems.map((it, idx) => (
                          <div key={it.id || idx} className="flex justify-between">
                            <span>
                              {it.quantity ?? it.qty ?? 1}× {it.item_name || it.name}
                            </span>
                            <span className="tabular-nums font-semibold">
                              ₹{Number(it.line_total ?? 0).toFixed(0)}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDetailOrder(ord)}
                          className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5 text-slate-500" />
                          Details
                        </button>
                        {isPending && (
                          <button
                            type="button"
                            onClick={() =>
                              void updateOrderStage(ord, { status: 'confirmed' }, 'Order accepted')
                            }
                            className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-bold cursor-pointer"
                          >
                            Accept
                          </button>
                        )}
                        {st === 'confirmed' && (
                          <button
                            type="button"
                            onClick={() =>
                              void updateOrderStage(
                                ord,
                                { status: 'preparing' },
                                'Marked preparing',
                              )
                            }
                            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
                          >
                            Preparing
                          </button>
                        )}
                        {st === 'preparing' && (
                          <button
                            type="button"
                            onClick={() =>
                              void updateOrderStage(ord, { status: 'ready' }, 'Marked ready')
                            }
                            className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer"
                          >
                            Ready
                          </button>
                        )}
                        {can('cashier.kot_print') && (
                          <button
                            type="button"
                            onClick={() =>
                              void dispatchOrPreviewPrint(ord, ordItems, {
                                type: 'KOT',
                              })
                            }
                            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            KOT
                          </button>
                        )}
                        {can('cashier.reprint_bill') && (
                          <button
                            type="button"
                            onClick={() =>
                              void dispatchOrPreviewPrint(ord, ordItems, {
                                type: 'BILL',
                                isReprint: ord.payment_status === 'paid',
                              })
                            }
                            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            Bill
                          </button>
                        )}
                        {!TERMINAL_ORDER_STATUSES.has(st) && (
                          <button
                            type="button"
                            onClick={() => setHoldSettleOrder(ord)}
                            className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-bold cursor-pointer"
                          >
                            Settle
                          </button>
                        )}
                        {st !== 'cancelled' && st !== 'rejected' && (
                          <button
                            type="button"
                            onClick={() => requestVoidOrder(ord)}
                            className="px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold cursor-pointer"
                          >
                            {isPending ? 'Cancel / Reject' : 'Void'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {onlineQueueOrders.length === 0 && (
                  <div className="col-span-full bg-white border border-slate-200 rounded-2xl p-10 text-center text-xs text-slate-500 shadow-xs">
                    {onlineDateFilter === 'today'
                      ? "No online customer orders placed today yet. Switch to 'All Active Online' to inspect earlier open orders."
                      : 'All online customer orders are caught up.'}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'tables' && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-extrabold text-slate-900">
                    Dine-In Floor Plan (Tables 1–19)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Tap an occupied table to settle or resume; transfer/swap running sessions atomically.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <div className="flex items-center gap-1.5 bg-[#f8fafc] px-2.5 py-1.5 rounded-xl border border-slate-200">
                    <span className="font-bold text-slate-700">Transfer:</span>
                    <select
                      value={transferFrom}
                      onChange={(e) => setTransferFrom(Number(e.target.value))}
                      className="bg-white border border-slate-200 rounded-lg px-1.5 py-1 text-slate-900 font-semibold"
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          T{n}
                        </option>
                      ))}
                    </select>
                    <span className="text-slate-400">→</span>
                    <select
                      value={transferTo}
                      onChange={(e) => setTransferTo(Number(e.target.value))}
                      className="bg-white border border-slate-200 rounded-lg px-1.5 py-1 text-slate-900 font-semibold"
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
                      className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold cursor-pointer"
                    >
                      Move
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 bg-[#f8fafc] px-2.5 py-1.5 rounded-xl border border-slate-200">
                    <ArrowLeftRight className="w-3.5 h-3.5 text-slate-500" />
                    <select
                      value={swapA}
                      onChange={(e) => setSwapA(Number(e.target.value))}
                      className="bg-white border border-slate-200 rounded-lg px-1.5 py-1 text-slate-900 font-semibold"
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          T{n}
                        </option>
                      ))}
                    </select>
                    <span className="text-slate-400">⇄</span>
                    <select
                      value={swapB}
                      onChange={(e) => setSwapB(Number(e.target.value))}
                      className="bg-white border border-slate-200 rounded-lg px-1.5 py-1 text-slate-900 font-semibold"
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
                      className="px-2.5 py-1 rounded-lg bg-[#0c831f] hover:bg-[#096a18] text-white font-bold cursor-pointer"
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
                  const isTableHeld = Boolean(primaryOrder && isActiveHoldOrder(primaryOrder));
                  return (
                    <div
                      key={tbl.tableNumber}
                      className={`rounded-2xl border p-4 shadow-xs flex flex-col justify-between gap-3 ${
                        tbl.occupied
                          ? isTableHeld
                            ? 'bg-amber-50/70 border-amber-400'
                            : 'bg-[#f0fdf4] border-[#0c831f]'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-black text-slate-900">
                          Table {tbl.tableNumber}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            tbl.occupied
                              ? isTableHeld
                                ? 'bg-amber-500 text-white'
                                : 'bg-[#0c831f] text-white'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {tbl.occupied ? (isTableHeld ? 'Held' : 'Occupied') : 'Free'}
                        </span>
                      </div>
                      <div>
                        <p className="text-lg font-black text-slate-900 tabular-nums">
                          {tbl.occupied ? formatBillAmount(tbl.runningTotal) : '₹0.00'}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {tbl.occupied ? `${tbl.orders.length} round(s)` : tbl.tableNumber <= 12 ? 'Indoor' : 'Outdoor'}
                        </p>
                      </div>
                      {tbl.occupied && primaryOrder ? (
                        <div className="space-y-1.5">
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (tbl.orders.length > 1) {
                                  const mergedItems = tbl.orders.flatMap((o) => getOrderLineItems(o));
                                  setDetailOrder({
                                    ...primaryOrder,
                                    items: mergedItems,
                                    order_items: mergedItems,
                                    total_amount: tbl.runningTotal,
                                  });
                                } else {
                                  setDetailOrder(primaryOrder);
                                }
                              }}
                              className="flex-1 py-1.5 rounded-xl border border-[#bbf7d0] bg-white hover:bg-slate-50 text-[#0c831f] text-[11px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              Details
                            </button>
                            {can('cashier.hold_orders') && !isTableHeld && (
                              <button
                                type="button"
                                onClick={() =>
                                  void updateOrderStage(
                                    primaryOrder,
                                    {
                                      status: 'hold',
                                      ticket_status: 'HOLD',
                                      notes: `${String(primaryOrder.notes || '').trim()} [HOLD_ORDER]`.trim(),
                                    },
                                    `Table T${tbl.tableNumber} placed on Hold`,
                                  )
                                }
                                className="flex-1 py-1.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[11px] font-extrabold cursor-pointer"
                              >
                                Hold
                              </button>
                            )}
                          </div>
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => resumeOrderIntoPos(primaryOrder)}
                              className="flex-1 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-[11px] font-bold cursor-pointer"
                            >
                              POS
                            </button>
                            <button
                              type="button"
                              onClick={() => setHoldSettleOrder(primaryOrder)}
                              className="flex-1 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-[11px] font-extrabold cursor-pointer"
                            >
                              Settle
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setResumedOrderId(null);
                            setResumedTableNumber(null);
                            setOrderType('dine_in');
                            setTableNumber(tbl.tableNumber);
                            setActiveTab('pos');
                          }}
                          className="py-1.5 rounded-xl border border-slate-200 bg-[#f8fafc] hover:bg-slate-100 text-slate-700 text-[11px] font-bold cursor-pointer"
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
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
                <h2 className="text-base font-extrabold text-slate-900 mb-3">
                  Rider Cash-Only Handover Ledger (delivery_payment_mode = &apos;cash&apos;)
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {riderCashSummaries.map((r) => (
                    <div
                      key={r.riderId}
                      className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3.5 flex items-center justify-between gap-2"
                    >
                      <div>
                        <p className="font-bold text-sm text-slate-900">{r.name}</p>
                        <p className="text-xs text-slate-500">
                          {r.count} unsettled COD order(s)
                          {r.gps ? ` · GPS ${r.gps}` : ''}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-black text-slate-900 tabular-nums">
                          {formatRupee(r.unsettledCash)}
                        </p>
                        {r.unsettledCash > 0 && (
                          <button
                            type="button"
                            onClick={() => void handleSettleRiderHandover(r.riderId)}
                            className="mt-1 px-2.5 py-1 rounded-lg bg-[#0c831f] hover:bg-[#096a18] text-white text-[11px] font-bold cursor-pointer"
                          >
                            Settle Cash
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {riderCashSummaries.length === 0 && (
                    <p className="text-xs text-slate-500 col-span-full">No riders configured yet.</p>
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3">
                <h3 className="text-sm font-extrabold text-slate-900">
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
                        className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-[220px]">
                          <div className="flex items-center gap-2">
                            <span className="font-extrabold text-xs text-slate-900">
                              #{ord.order_number || ord.id.slice(0, 6)}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200/70 text-slate-700">
                              {ord.delivery_status || ord.status}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]">
                              {ord.payment_status} ({ord.delivery_payment_mode || ord.payment_method || 'cod'})
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 mt-0.5">
                            {ord.customer_name} · {ord.customer_phone} · {ord.delivery_address || 'Address on order'}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-black text-slate-900 tabular-nums mr-1">
                            {formatBillAmount(ord.total_amount || 0)}
                          </span>
                          <select
                            value={chosenRider}
                            onChange={(e) =>
                              setRiderSelection((prev) => ({ ...prev, [ord.id]: e.target.value }))
                            }
                            className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs bg-white text-slate-900"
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
                            className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-bold cursor-pointer"
                          >
                            Assign
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {deliveryData.orders.length === 0 && (
                    <p className="text-xs text-slate-500 text-center py-6">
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
              onInspectOrder={(ord) => setDetailOrder(ord)}
            />
          )}

          {activeTab === 'item_report' && (
            <CashierItemReportTab
              orders={orders}
              menu={menu}
              printerSettings={printerSettings}
              cashierName={access.name || access.email || 'Cashier'}
              role={access.role}
              toggles={effectiveToggles}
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
      </div>

      <OrderDetailDrawer
        order={detailOrder}
        onClose={() => setDetailOrder(null)}
        onPrintBill={
          detailOrder &&
          (can('cashier.reprint_bill') || detailOrder.payment_status !== 'paid')
            ? (ord) => {
                void dispatchOrPreviewPrint(ord, getOrderLineItems(ord), {
                  type: 'BILL',
                  isReprint: ord.payment_status === 'paid',
                });
              }
            : undefined
        }
        onPrintKot={
          can('cashier.kot_print')
            ? (ord) => {
                void dispatchOrPreviewPrint(ord, getOrderLineItems(ord), {
                  type: 'KOT',
                });
              }
            : undefined
        }
        onEditInPos={
          detailOrder &&
          !TERMINAL_ORDER_STATUSES.has(String(detailOrder.status || '').toLowerCase().trim())
            ? (ord) => {
                setDetailOrder(null);
                resumeOrderIntoPos(ord);
              }
            : undefined
        }
        onSettle={
          detailOrder &&
          !TERMINAL_ORDER_STATUSES.has(String(detailOrder.status || '').toLowerCase().trim())
            ? (ord) => {
                setDetailOrder(null);
                setHoldSettleOrder(ord);
              }
            : undefined
        }
      />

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
