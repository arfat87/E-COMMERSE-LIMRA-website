import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  calculateOrderBilling,
  DEFAULT_POS_WORKSTATION_CONFIG,
  DEFAULT_PRINTER_STUDIO_CONFIG,
  DEFAULT_SITE_CMS_CONFIG,
  formatBillAmount,
  formatNotesBillingMetadata,
  formatRupee,
  HOLD_SETTLE_PAYMENT_METHODS,
  MISSING_ITEM_PLACEHOLDER_URL,
  normalizeSiteCmsConfig,
  SAC_RESTAURANT_SERVICE,
  TABLE_COUNT,
  type HoldSettlePaymentMethod,
  type PosWorkstationConfig,
} from '@limra/shared';
import {
  Activity,
  AlertTriangle,
  ArrowDownCircle,
  ArrowLeftRight,
  ArrowUpCircle,
  BarChart3,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Eye,
  FileSpreadsheet,
  FileText,
  Globe,
  Grid,
  Image as ImageIcon,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  List,
  LogOut,
  Menu,
  Package,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  Truck,
  Type,
  UserCheck,
  Users,
  Utensils,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { apiGet, apiPatch, apiPost, ApiError } from '../../core/api-client.js';
import { signOut } from '../../core/auth.js';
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
import { generateIdempotencyKey } from '../../core/offline-db.js';
import {
  buildKotHtml,
  buildReceiptHtmlWithQr,
  printOrderBill,
  triggerReceiptPreviewPopup,
} from '../../core/print-bridge.js';
import { OrderDetailDrawer } from '../../core/OrderDetailDrawer.js';
import { subscribeStaffRealtime } from '../../core/supabase.js';
import { AdminBlogSection } from './AdminBlogSection.js';
import { AdminDeliveryControlSection } from './AdminDeliveryControlSection.js';
import { AdminMenuSection } from './AdminMenuSection.js';
import {
  AdminPrinterStudioSection,
  fetchUnifiedPrinterSettings,
  normalizePrinterSettingsPayload,
  readStoredPrinterStudio,
} from './AdminPrinterStudioSection.js';
import { AdminRbacSection } from './AdminRbacSection.js';
import {
  AdminCustomersSection,
  AdminInlineStockSection,
  AdminReportsSection,
} from './AdminReportsStockSection.js';
import { AdminSettingsSection } from './AdminSettingsSection.js';
import { KpiGridSkeleton, TableSkeleton } from './AdminSkeletons.js';
import { AdminSystemHealthSection } from './AdminSystemHealthSection.js';
import { AdminWebsiteStudioSection } from './AdminWebsiteStudioSection.js';
import { HoldSettleModal } from './HoldSettleModal.js';
import type {
  AdminMenuItem,
  AdminMenuSubTabKey,
  AdminReportsTabKey,
  AdminSectionKey,
  AdminStockResponse,
  AdminStockTabKey,
  AdminWebsiteTabKey,
  AlertsStateResponse,
} from './types.js';

export interface AdminPanelProps extends ModuleRouteProps {
  access: StaffAccessProfile;
}

const POS_CONFIG_STORAGE_KEY = 'limra_pos_config_v1';
const ORDERS_HUB_PAGE_SIZE = 25;
const TERMINAL_ORDER_STATUSES = new Set([
  'delivered',
  'completed',
  'closed',
  'settled',
  'cancelled',
  'rejected',
]);

function useLocalDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState<T>(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function readStoredPosConfig(): PosWorkstationConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_POS_WORKSTATION_CONFIG };
  try {
    const raw = window.localStorage.getItem(POS_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_POS_WORKSTATION_CONFIG };
    const parsed = JSON.parse(raw) as Partial<PosWorkstationConfig>;
    return {
      ...DEFAULT_POS_WORKSTATION_CONFIG,
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
    };
  } catch {
    return { ...DEFAULT_POS_WORKSTATION_CONFIG };
  }
}

function isActiveHoldOrder(o: OrderRecord): boolean {
  const st = String(o.status || '').toLowerCase().trim();
  const tk = String(o.ticket_status || '').toUpperCase().trim();
  const ps = String(o.payment_status || '').toLowerCase().trim();
  if (TERMINAL_ORDER_STATUSES.has(st) || tk === 'CLOSED' || tk === 'CANCELLED' || ps === 'paid') {
    return false;
  }
  return (
    tk === 'HOLD' ||
    st === 'hold' ||
    st === 'held' ||
    String(o.notes || '').includes('[HOLD_ORDER]')
  );
}

function isOrderRunningOnTable(o: OrderRecord): boolean {
  const tbl = Number(o.table_number || 0);
  if (!Number.isInteger(tbl) || tbl < 1 || tbl > TABLE_COUNT) return false;
  const st = String(o.status || '').toLowerCase();
  const tk = String(o.ticket_status || '').toUpperCase();
  const pay = String(o.payment_status || '').toLowerCase();
  if (TERMINAL_ORDER_STATUSES.has(st)) return false;
  if (tk === 'CLOSED' || tk === 'CANCELLED') return false;
  if (pay === 'paid' && tk !== 'HOLD' && st !== 'hold' && st !== 'held') return false;
  return true;
}

type AccordionGroupId =
  | 'operations'
  | 'reports'
  | 'inventory'
  | 'menu_studio'
  | 'website_cms'
  | 'fleet_customers'
  | 'settings_admin';

interface NavTarget {
  section: AdminSectionKey;
  reportsTab?: AdminReportsTabKey;
  stockTab?: AdminStockTabKey;
  menuTab?: AdminMenuSubTabKey;
  websiteTab?: AdminWebsiteTabKey;
  healthSubTab?: 'health' | 'store_settings';
}

interface SidebarChildDef {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  target: NavTarget;
  badgeKey?: 'pending' | 'hold' | 'lowStock';
}

interface SidebarAccordionGroupDef {
  id: AccordionGroupId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  children: SidebarChildDef[];
}

const SIDEBAR_GROUPS: ReadonlyArray<SidebarAccordionGroupDef> = [
  {
    id: 'operations',
    label: 'Operations & POS',
    icon: UtensilsCrossed,
    children: [
      {
        id: 'ops_pos',
        label: 'POS Billing Counter',
        icon: UtensilsCrossed,
        target: { section: 'pos' },
      },
      {
        id: 'ops_orders',
        label: 'Live & Hold Orders',
        icon: ClipboardList,
        target: { section: 'orders' },
        badgeKey: 'pending',
      },
      {
        id: 'ops_tables',
        label: 'Tables Floor Plan (19)',
        icon: Grid,
        target: { section: 'tables' },
      },
    ],
  },
  {
    id: 'reports',
    label: 'Reports & Analytics',
    icon: BarChart3,
    children: [
      {
        id: 'rep_items',
        label: 'Item Report',
        icon: Utensils,
        target: { section: 'reports', reportsTab: 'items' },
      },
      {
        id: 'rep_sales',
        label: 'Sales Report',
        icon: TrendingUp,
        target: { section: 'reports', reportsTab: 'sales' },
      },
      {
        id: 'rep_gst',
        label: 'GST Report (996331)',
        icon: FileSpreadsheet,
        target: { section: 'reports', reportsTab: 'gst' },
      },
      {
        id: 'rep_customers',
        label: 'Customer Report',
        icon: UserCheck,
        target: { section: 'reports', reportsTab: 'customers' },
      },
      {
        id: 'rep_audit',
        label: 'Payment & Void Audit',
        icon: ShieldAlert,
        target: { section: 'reports', reportsTab: 'audit' },
      },
    ],
  },
  {
    id: 'inventory',
    label: 'Inventory & Stock',
    icon: Package,
    children: [
      {
        id: 'inv_ledger',
        label: 'Balance & FIFO Ledger',
        icon: Package,
        target: { section: 'stock', stockTab: 'ledger' },
      },
      {
        id: 'inv_in',
        label: 'Stock IN (+ Purchase)',
        icon: ArrowDownCircle,
        target: { section: 'stock', stockTab: 'in' },
      },
      {
        id: 'inv_out',
        label: 'Stock OUT (− Issue)',
        icon: ArrowUpCircle,
        target: { section: 'stock', stockTab: 'out' },
      },
      {
        id: 'inv_val',
        label: 'Low-Stock & Valuation',
        icon: AlertTriangle,
        target: { section: 'stock', stockTab: 'valuation' },
        badgeKey: 'lowStock',
      },
    ],
  },
  {
    id: 'menu_studio',
    label: 'Menu & Catalog',
    icon: Utensils,
    children: [
      {
        id: 'menu_dishes',
        label: 'Dishes & Live Photos',
        icon: ImageIcon,
        target: { section: 'menu', menuTab: 'dishes' },
      },
      {
        id: 'menu_catalog',
        label: 'Categories & Offers',
        icon: Layers,
        target: { section: 'menu', menuTab: 'categories' },
      },
    ],
  },
  {
    id: 'website_cms',
    label: 'Website CMS',
    icon: Globe,
    children: [
      {
        id: 'cms_brand',
        label: 'Brand & Theme',
        icon: Palette,
        target: { section: 'website', websiteTab: 'branding' },
      },
      {
        id: 'cms_hero',
        label: 'Hero & Announcement',
        icon: Sparkles,
        target: { section: 'website', websiteTab: 'hero' },
      },
      {
        id: 'cms_order',
        label: 'Section Order & Visibility',
        icon: SlidersHorizontal,
        target: { section: 'website', websiteTab: 'sections' },
      },
      {
        id: 'cms_blocks',
        label: 'Section Copy (27)',
        icon: Type,
        target: { section: 'website', websiteTab: 'blocks' },
      },
      {
        id: 'cms_about_blog',
        label: 'About / Blog / Gallery',
        icon: BookOpen,
        target: { section: 'blog' },
      },
      {
        id: 'cms_footer',
        label: 'Footer & Contact',
        icon: Phone,
        target: { section: 'website', websiteTab: 'footer' },
      },
    ],
  },
  {
    id: 'fleet_customers',
    label: 'Delivery & Guests',
    icon: Truck,
    children: [
      {
        id: 'fleet_partners',
        label: 'Partners & Egra Zones',
        icon: Truck,
        target: { section: 'delivery_control' },
      },
      {
        id: 'fleet_customers',
        label: 'Customer Directory',
        icon: Users,
        target: { section: 'customers' },
      },
    ],
  },
  {
    id: 'settings_admin',
    label: 'Printer, RBAC & System',
    icon: Settings,
    children: [
      {
        id: 'set_printer',
        label: 'Thermal Printer (58/80)',
        icon: Printer,
        target: { section: 'printer' },
      },
      {
        id: 'set_rbac',
        label: 'Staff & RBAC Toggles',
        icon: Shield,
        target: { section: 'rbac' },
      },
      {
        id: 'set_health',
        label: 'Store, Alerts & Health',
        icon: Activity,
        target: { section: 'system_health', healthSubTab: 'health' },
      },
    ],
  },
];

function resolveHashToSection(hash: string | undefined): AdminSectionKey | null {
  const h = String(hash || '').toLowerCase().replace(/^#/, '');
  if (!h) return null;
  if (h === 'panel=stock' || h === 'panel-stock' || h === 'stock') return 'stock';
  if (h === 'panel=pos' || h === 'pos') return 'pos';
  if (h === 'panel=orders' || h === 'orders') return 'orders';
  if (h === 'panel=online' || h === 'online') return 'online';
  if (h === 'panel=tables' || h === 'tables') return 'tables';
  if (h === 'panel=reports' || h === 'reports') return 'reports';
  if (h === 'panel=menu' || h === 'menu') return 'menu';
  if (h === 'panel=website' || h === 'website') return 'website';
  if (h === 'panel=blog' || h === 'blog') return 'blog';
  if (h === 'panel=customers' || h === 'customers') return 'customers';
  if (h === 'panel=delivery' || h === 'panel=delivery_control' || h === 'delivery_control') {
    return 'delivery_control';
  }
  if (h === 'panel=printer' || h === 'printer') return 'printer';
  if (h === 'panel=rbac' || h === 'rbac') return 'rbac';
  if (h === 'panel=settings' || h === 'settings') return 'settings';
  if (h === 'panel=health' || h === 'panel=system_health' || h === 'system_health') {
    return 'system_health';
  }
  return null;
}

function groupForSection(section: AdminSectionKey): AccordionGroupId | null {
  if (section === 'pos' || section === 'orders' || section === 'online' || section === 'tables') {
    return 'operations';
  }
  if (section === 'reports') return 'reports';
  if (section === 'stock') return 'inventory';
  if (section === 'menu') return 'menu_studio';
  if (section === 'website' || section === 'blog') return 'website_cms';
  if (section === 'delivery_control' || section === 'customers') return 'fleet_customers';
  if (section === 'printer' || section === 'rbac' || section === 'system_health' || section === 'settings') {
    return 'settings_admin';
  }
  return null;
}

const DEFAULT_PRINTER: PrinterSettingsRecord = {
  ...DEFAULT_PRINTER_STUDIO_CONFIG,
  restaurant_name: 'LIMRA RESTAURANT',
  sac_code: SAC_RESTAURANT_SERVICE,
  cgst_rate: 2.5,
  sgst_rate: 2.5,
  bill_paper_width: 80,
  kot_paper_width: 80,
  bill_show_tax_summary: true,
  auto_silent_print: true,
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
  const [section, setSection] = useState<AdminSectionKey>(
    () => resolveHashToSection(routeHash) || 'overview',
  );
  const [reportsTab, setReportsTab] = useState<AdminReportsTabKey>('items');
  const [stockTab, setStockTab] = useState<AdminStockTabKey>('ledger');
  const [menuTab, setMenuTab] = useState<AdminMenuSubTabKey>('dishes');
  const [websiteTab, setWebsiteTab] = useState<AdminWebsiteTabKey>('branding');
  const [healthSubTab, setHealthSubTab] = useState<'health' | 'store_settings'>('health');

  const [openGroups, setOpenGroups] = useState<Record<AccordionGroupId, boolean>>(() => {
    const initialSection = resolveHashToSection(routeHash) || 'overview';
    const activeGrp = groupForSection(initialSection);
    return {
      operations: activeGrp === 'operations' || initialSection === 'overview',
      reports: activeGrp === 'reports',
      inventory: activeGrp === 'inventory',
      menu_studio: activeGrp === 'menu_studio',
      website_cms: activeGrp === 'website_cms',
      fleet_customers: activeGrp === 'fleet_customers',
      settings_admin: activeGrp === 'settings_admin',
    };
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    const resolved = resolveHashToSection(routeHash);
    if (resolved) {
      setSection(resolved);
      const grp = groupForSection(resolved);
      if (grp) {
        setOpenGroups((prev) => ({ ...prev, [grp]: true }));
      }
      if (resolved === 'settings') {
        setHealthSubTab('store_settings');
      }
    }
  }, [routeHash]);

  const [toast, setToast] = useState<{ msg: string; kind: 'success' | 'error' | 'info' } | null>(
    null,
  );

  // Core data (seeded with full merged catalog for 100% Website & Table QR parity)
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [menu, setMenu] = useState<AdminMenuItem[]>(() =>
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
  const [tables, setTables] = useState<TableFloorRow[]>([]);
  const [lowStockCount, setLowStockCount] = useState<number>(0);
  const [printerSettings, setPrinterSettings] = useState<PrinterSettingsRecord>(() => ({
    ...DEFAULT_PRINTER,
    ...readStoredPrinterStudio(),
  }));
  const [posConfig, setPosConfig] = useState<PosWorkstationConfig>(() => readStoredPosConfig());
  const [storeOpen, setStoreOpen] = useState<boolean>(true);
  const [posHeartbeatOnline, setPosHeartbeatOnline] = useState<boolean>(false);

  // Orders Hub filter + pagination
  const [ordersSubTab, setOrdersSubTab] = useState<'pending' | 'live' | 'hold' | 'closed'>('live');
  const [ordersSearch, setOrdersSearch] = useState('');
  const debouncedOrdersSearch = useLocalDebouncedValue(ordersSearch, 250);
  const [ordersPage, setOrdersPage] = useState(1);
  const [holdSettleOrder, setHoldSettleOrder] = useState<OrderRecord | null>(null);
  const [detailOrder, setDetailOrder] = useState<OrderRecord | null>(null);

  // Compact POS Billing Workstation
  const [posSearch, setPosSearch] = useState('');
  const [posCategory, setPosCategory] = useState<string>('all');
  const debouncedPosSearch = useLocalDebouncedValue(posSearch, 250);
  const [posType, setPosType] = useState<'dine_in' | 'takeaway' | 'delivery'>('dine_in');
  const [posTable, setPosTable] = useState<number | ''>('');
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
  const mainContentRef = useRef<HTMLDivElement | null>(null);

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

  const navigateTarget = useCallback((target: NavTarget) => {
    setSection(target.section);
    if (target.reportsTab) setReportsTab(target.reportsTab);
    if (target.stockTab) setStockTab(target.stockTab);
    if (target.menuTab) setMenuTab(target.menuTab);
    if (target.websiteTab) setWebsiteTab(target.websiteTab);
    if (target.healthSubTab) setHealthSubTab(target.healthSubTab);
    else if (target.section === 'settings') setHealthSubTab('store_settings');

    const grp = groupForSection(target.section);
    if (grp) {
      setOpenGroups((prev) => ({ ...prev, [grp]: true }));
    }
    setMobileNavOpen(false);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const toggleGroup = (id: AccordionGroupId) => {
    setOpenGroups((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  // Running / Active Table Lock (mirrors Cashier POS running-table guard)
  const runningTableNumbers = useMemo(() => {
    const busy = new Set<number>();
    for (const o of orders) {
      if (isOrderRunningOnTable(o)) {
        busy.add(Number(o.table_number));
      }
    }
    for (const tbl of tables) {
      if (
        tbl.occupied &&
        tbl.tableNumber >= 1 &&
        tbl.tableNumber <= TABLE_COUNT &&
        (tbl.orders.length === 0 || tbl.orders.some((o) => isOrderRunningOnTable(o)))
      ) {
        busy.add(tbl.tableNumber);
      }
    }
    return busy;
  }, [orders, tables]);

  // Auto-clear selected table in Admin POS if it becomes running/occupied
  useEffect(() => {
    if (posTable !== '' && runningTableNumbers.has(posTable)) {
      setPosTable('');
    }
  }, [posTable, runningTableNumbers]);

  const dispatchPrintRespectingMode = useCallback(
    async (
      order: OrderRecord,
      items: OrderItemRecord[],
      opts: { type: PrintJobType; isReprint?: boolean },
    ) => {
      if (printerSettings.auto_silent_print === false) {
        const html =
          opts.type === 'KOT'
            ? buildKotHtml(order, items, printerSettings, { isReprint: opts.isReprint })
            : await buildReceiptHtmlWithQr(order, items, printerSettings, {
                type: opts.type,
                isReprint: opts.isReprint,
              });
        const slipTitle =
          opts.type === 'KOT'
            ? 'KOT'
            : opts.type === 'KOT_AND_BILL'
              ? 'KOT + Tax Invoice'
              : 'Tax Invoice';
        const label = `${slipTitle} #${order.order_number || order.id.slice(0, 6)}`;
        triggerReceiptPreviewPopup(html, `Print Preview — ${label}`, async () => {
          const res = await printOrderBill(order, items, printerSettings, opts);
          if (!res.success) {
            showToast(res.error || 'Print dispatch failed.', 'error');
          } else {
            showToast(`Printed ${label} via ${res.channel.toUpperCase()}.`, 'success');
          }
        });
        return;
      }

      await printOrderBill(order, items, printerSettings, opts).catch(() => {});
    },
    [printerSettings, showToast],
  );

  const loadOrders = useCallback(async () => {
    try {
      const rows = await apiGet<OrderRecord[]>('/api/orders', { query: { limit: 300 } });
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
    } finally {
      setLoadingOrders(false);
    }
  }, [showToast]);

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
      // Keep merged base catalog if offline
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

  const loadStockMeta = useCallback(async () => {
    try {
      const res = await apiGet<AdminStockResponse>('/api/stock');
      if (res) {
        const low =
          res.lowStockCount ??
          (res.rows || []).filter(
            (r) => String(r.status || '').toUpperCase() !== 'OK' || r.closeQty <= r.min,
          ).length;
        setLowStockCount(low);
      }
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

  const loadPrinterAndCmsConfigs = useCallback(async () => {
    try {
      const [unifiedPrinter, cmsRes] = await Promise.all([
        fetchUnifiedPrinterSettings(),
        apiGet<{ config?: Record<string, unknown> }>('/api/cms').catch(() => null),
      ]);

      const storedPrinter = readStoredPrinterStudio();
      let cmsPrinter: Partial<PrinterSettingsRecord> = {};
      if (cmsRes?.config) {
        const normCms = normalizeSiteCmsConfig(cmsRes.config, DEFAULT_SITE_CMS_CONFIG);
        if (normCms.pos_config) {
          setPosConfig(normCms.pos_config);
          try {
            window.localStorage.setItem(
              POS_CONFIG_STORAGE_KEY,
              JSON.stringify(normCms.pos_config),
            );
          } catch {
            // Ignore
          }
        }
        if (normCms.printer_studio) {
          cmsPrinter = normCms.printer_studio;
        }
      }

      setPrinterSettings(
        normalizePrinterSettingsPayload({
          ...DEFAULT_PRINTER,
          ...cmsPrinter,
          ...storedPrinter,
          ...(unifiedPrinter || {}),
        }),
      );
    } catch {
      // Non-fatal
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadOrders(), loadTables(), loadAlertsMeta(), loadStockMeta()]);
  }, [loadOrders, loadTables, loadAlertsMeta, loadStockMeta]);

  useEffect(() => {
    void loadMenu();
    void loadPrinterAndCmsConfigs();
    void refreshAll();
  }, [loadMenu, loadPrinterAndCmsConfigs, refreshAll]);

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

  const updatePosConfig = useCallback(
    async (patch: Partial<PosWorkstationConfig>) => {
      const next: PosWorkstationConfig = { ...posConfig, ...patch };
      setPosConfig(next);
      try {
        window.localStorage.setItem(POS_CONFIG_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      try {
        await apiPatch('/api/cms', { config: { pos_config: next } });
      } catch {
        // LocalStorage fallback already saved
      }
    },
    [posConfig],
  );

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

  // Executive Dashboard KPIs + Top Movers + Channel Split (Today IST)
  const dashboardMetrics = useMemo(() => {
    const todayPrefix = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    let revenue = 0;
    let gstCollected = 0;
    let count = 0;
    let pending = 0;
    let hold = 0;

    const dishMap = new Map<string, { name: string; qty: number; revenue: number }>();
    const channels: Record<string, { label: string; count: number; revenue: number }> = {
      pos: { label: 'POS Counter', count: 0, revenue: 0 },
      table: { label: 'Table QR Dine-In', count: 0, revenue: 0 },
      delivery: { label: 'Home Delivery', count: 0, revenue: 0 },
      web: { label: 'Pickup / Web', count: 0, revenue: 0 },
    };

    for (const o of orders) {
      const st = String(o.status || '').toLowerCase();
      const tk = String(o.ticket_status || '').toUpperCase();
      if (st === 'pending') pending += 1;
      if (st === 'hold' || tk === 'HOLD') hold += 1;

      const isCancelled = st === 'cancelled' || tk === 'CANCELLED';
      if (!isCancelled) {
        const amt = Number(o.total_amount || 0);
        const notes = String(o.notes || '').toLowerCase();
        const oType = String(o.order_type || '').toLowerCase();
        if (notes.includes('[source: pos]') || notes.includes('[source: cashier]')) {
          channels.pos!.count += 1;
          channels.pos!.revenue += amt;
        } else if (oType === 'table' || oType === 'dine_in' || o.table_number) {
          channels.table!.count += 1;
          channels.table!.revenue += amt;
        } else if (oType === 'delivery') {
          channels.delivery!.count += 1;
          channels.delivery!.revenue += amt;
        } else {
          channels.web!.count += 1;
          channels.web!.revenue += amt;
        }

        for (const it of o.items || []) {
          const name = String(it.item_name || it.name || 'Item').trim();
          const qty = Number(it.quantity ?? it.qty ?? 1);
          const rev = Number(it.line_total ?? qty * Number(it.unit_price ?? it.price ?? 0));
          const cur = dishMap.get(name) || { name, qty: 0, revenue: 0 };
          cur.qty += qty;
          cur.revenue += rev;
          dishMap.set(name, cur);
        }

        if (o.created_at) {
          const istDay = new Date(new Date(o.created_at).getTime() + 5.5 * 3600 * 1000)
            .toISOString()
            .slice(0, 10);
          if (istDay === todayPrefix) {
            count += 1;
            revenue += amt;
            gstCollected += Number(o.cgst_amount || 0) + Number(o.sgst_amount || 0);
          }
        }
      }
    }

    const topMovers = Array.from(dishMap.values())
      .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
      .slice(0, 6);
    const totalChannelRev = Object.values(channels).reduce((s, c) => s + c.revenue, 0);
    const channelList = Object.values(channels).map((c) => ({
      ...c,
      pct: totalChannelRev > 0 ? Math.round((c.revenue / totalChannelRev) * 100) : 0,
    }));

    return { revenue, gstCollected, count, pending, hold, topMovers, channelList };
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

  const submitAdminPos = useCallback(
    async (mode: 'hold' | 'kot' | 'settle') => {
      if (posCart.length === 0 || submittingPos) return;

      if (posType === 'dine_in') {
        if (posTable === '') {
          showToast('Please select an available table before placing a dine-in order.', 'error');
          return;
        }
        if (runningTableNumbers.has(posTable)) {
          showToast(
            `Table T${posTable} is currently running — settle or edit it from Held Bills / Tables first.`,
            'error',
          );
          setPosTable('');
          return;
        }
      }

      setSubmittingPos(true);
      const idemp = generateIdempotencyKey(`adm_${mode}`);
      const isHold = mode !== 'settle';
      const selectedTableNum = posType === 'dine_in' && posTable !== '' ? posTable : null;

      try {
        const created = await apiPost<OrderRecord>(
          '/api/orders',
          {
            customer_name:
              posCustName.trim() ||
              (selectedTableNum ? `Table ${selectedTableNum}` : 'Walk-in Guest'),
            customer_phone: posCustPhone.replace(/\D/g, '').slice(-10) || '9999999999',
            order_type: posType === 'dine_in' ? 'table' : posType,
            table_number: selectedTableNum,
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

        const mergedCreated: OrderRecord = {
          ...created,
          table_number: created.table_number ?? selectedTableNum,
          status: created.status ?? (isHold ? 'hold' : 'delivered'),
          ticket_status: created.ticket_status ?? (isHold ? 'HOLD' : 'CLOSED'),
          payment_method: isHold ? 'pay_later' : posPayMethod,
          payment_status: isHold ? 'unpaid' : 'paid',
          items:
            created.items ??
            posCart.map((c) => ({
              item_name: c.name,
              quantity: c.qty,
              unit_price: c.price,
              line_total: c.qty * c.price,
            })),
        };
        if (mergedCreated.id) {
          setOrders((prev) =>
            prev.some((o) => o.id === mergedCreated.id)
              ? prev.map((o) => (o.id === mergedCreated.id ? { ...o, ...mergedCreated } : o))
              : [mergedCreated, ...prev],
          );
        }

        if (mode === 'kot' || mode === 'settle') {
          await dispatchPrintRespectingMode(mergedCreated, mergedCreated.items || [], {
            type: mode === 'kot' ? 'KOT' : 'KOT_AND_BILL',
          });
        }

        showToast(
          mode === 'hold'
            ? `Order #${created.order_number || ''}${selectedTableNum ? ` (Table T${selectedTableNum})` : ''} held.`
            : mode === 'kot'
              ? `KOT sent (#${created.order_number || ''}).`
              : `Settled #${created.order_number || ''} via ${posPayMethod.toUpperCase()} — KOT & Bill sent.`,
          'success',
        );
        setPosCart([]);
        setPosCustName('');
        setPosCustPhone('');
        if (isHold && posType === 'dine_in') {
          setPosTable('');
        }
        await refreshAll();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'POS submission failed.', 'error');
      } finally {
        setSubmittingPos(false);
      }
    },
    [
      posCart,
      submittingPos,
      posCustName,
      posType,
      posTable,
      runningTableNumbers,
      posCustPhone,
      posPayMethod,
      dispatchPrintRespectingMode,
      showToast,
      refreshAll,
    ],
  );

  const heldOrders = useMemo(
    () => orders.filter((o) => isActiveHoldOrder(o)),
    [orders],
  );

  // Keyboard shortcuts on POS Billing Workstation: F1 (Hold), F2 (Settle / Hold-Settle), F4 (Send KOT)
  useEffect(() => {
    if (section !== 'pos' || holdSettleOrder) return undefined;
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'F1') {
        evt.preventDefault();
        if (posCart.length > 0) void submitAdminPos('hold');
      } else if (evt.key === 'F2') {
        evt.preventDefault();
        if (posCart.length > 0) {
          void submitAdminPos('settle');
        } else if (heldOrders.length > 0) {
          setHoldSettleOrder(heldOrders[0]!);
        }
      } else if (evt.key === 'F4') {
        evt.preventDefault();
        if (posCart.length > 0) void submitAdminPos('kot');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [section, holdSettleOrder, posCart.length, heldOrders, submitAdminPos]);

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
        return !isActiveHoldOrder(o) && ['pending', 'confirmed', 'preparing', 'ready'].includes(st);
      }),
    [orders],
  );

  const posCategories = useMemo(
    () => buildResolvedCategoryDirectory(menu, customCategories),
    [menu, customCategories],
  );

  const filteredPosMenu = useMemo(() => {
    const q = debouncedPosSearch.trim();
    const targetSlug =
      posCategory === 'all' ? 'all' : normalizeCategorySlug(posCategory).toLowerCase();
    return menu.filter((m) => {
      if (targetSlug !== 'all' && normalizeCategorySlug(m.category).toLowerCase() !== targetSlug) {
        return false;
      }
      if (!q) return true;
      return matchesMenuSearch(m, q, getCategoryDisplayLabel(m.category, customCategories));
    });
  }, [menu, debouncedPosSearch, posCategory, customCategories]);

  const filteredHubOrders = useMemo(() => {
    const q = debouncedOrdersSearch.trim().toLowerCase();
    return orders.filter((o) => {
      const st = String(o.status || '').toLowerCase();
      const tk = String(o.ticket_status || '').toUpperCase();
      const isHold = isActiveHoldOrder(o);
      const isClosed =
        tk === 'CLOSED' || st === 'delivered' || st === 'cancelled' || o.payment_status === 'paid';
      if (ordersSubTab === 'pending' && (st !== 'pending' || isHold)) return false;
      if (ordersSubTab === 'hold' && !isHold) return false;
      if (ordersSubTab === 'closed' && !isClosed) return false;
      if (ordersSubTab === 'live' && (isHold || isClosed)) return false;
      if (!q) return true;
      return (
        String(o.order_number || '').includes(q) ||
        String(o.invoice_number || '').toLowerCase().includes(q) ||
        String(o.customer_name || '').toLowerCase().includes(q) ||
        String(o.customer_phone || '').includes(q)
      );
    });
  }, [orders, ordersSubTab, debouncedOrdersSearch]);

  useEffect(() => {
    setOrdersPage(1);
  }, [ordersSubTab, debouncedOrdersSearch]);

  const totalHubPages = Math.max(1, Math.ceil(filteredHubOrders.length / ORDERS_HUB_PAGE_SIZE));
  const paginatedHubOrders = useMemo(() => {
    const safePage = Math.min(ordersPage, totalHubPages);
    const start = (safePage - 1) * ORDERS_HUB_PAGE_SIZE;
    return filteredHubOrders.slice(start, start + ORDERS_HUB_PAGE_SIZE);
  }, [filteredHubOrders, ordersPage, totalHubPages]);

  const isChildActive = (child: SidebarChildDef): boolean => {
    const t = child.target;
    if (t.section === 'reports') {
      return section === 'reports' && reportsTab === t.reportsTab;
    }
    if (t.section === 'stock') {
      return section === 'stock' && stockTab === t.stockTab;
    }
    if (t.section === 'menu') {
      if (section !== 'menu') return false;
      if (t.menuTab === 'dishes') return menuTab === 'dishes';
      return menuTab !== 'dishes';
    }
    if (t.section === 'website') {
      if (section !== 'website') return false;
      return websiteTab === t.websiteTab;
    }
    if (t.section === 'blog') {
      return (
        section === 'blog' ||
        (section === 'website' && (websiteTab === 'story' || websiteTab === 'gallery'))
      );
    }
    if (t.section === 'orders') {
      return section === 'orders' || section === 'online';
    }
    if (t.section === 'system_health') {
      return section === 'system_health' || section === 'settings';
    }
    return section === t.section;
  };

  const activePageTitle = useMemo(() => {
    if (section === 'overview') return 'Executive Dashboard';
    for (const grp of SIDEBAR_GROUPS) {
      const hit = grp.children.find((c) => isChildActive(c));
      if (hit) return hit.label;
    }
    return 'Executive Dashboard';
  }, [section, reportsTab, stockTab, menuTab, websiteTab]);

  const getBadgeCount = (key?: 'pending' | 'hold' | 'lowStock'): number => {
    if (key === 'pending') return dashboardMetrics.pending;
    if (key === 'hold') return dashboardMetrics.hold;
    if (key === 'lowStock') return lowStockCount;
    return 0;
  };

  const renderSidebarContent = (compactRail: boolean) => (
    <>
      {/* Calm Minimal Brand Header */}
      <div className="h-14 px-4 border-b border-slate-200/70 flex items-center justify-between gap-2 shrink-0">
        {!compactRail && (
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[#0c831f] text-white font-display font-bold text-xs flex items-center justify-center shrink-0">
              L
            </div>
            <div className="min-w-0 leading-tight">
              <h1 className="font-display text-sm font-semibold tracking-tight text-slate-900 truncate">
                LIMRA
              </h1>
              <p className="text-[11px] text-slate-400 capitalize truncate">{access.role}</p>
            </div>
          </div>
        )}
        <button
          type="button"
          onClick={() => setSidebarCollapsed((c) => !c)}
          aria-label={compactRail ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer mx-auto lg:mx-0 transition-colors"
        >
          {compactRail ? (
            <PanelLeftOpen className="w-4 h-4" />
          ) : (
            <PanelLeftClose className="w-4 h-4" />
          )}
        </button>
      </div>

      {/* Serene Minimal Accordion Nav */}
      <nav className="px-3 py-4 flex-1 overflow-y-auto space-y-1" aria-label="Admin Navigation">
        {/* Top-Level Executive Dashboard */}
        <button
          type="button"
          title="Executive Dashboard"
          onClick={() => navigateTarget({ section: 'overview' })}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] transition-colors text-left cursor-pointer ${
            compactRail ? 'justify-center px-2' : ''
          } ${
            section === 'overview'
              ? 'bg-emerald-50/80 text-[#0c831f] font-semibold border-l-2 border-[#0c831f]'
              : 'font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <LayoutDashboard className="w-4 h-4 shrink-0" />
          {!compactRail && <span className="truncate">Executive Dashboard</span>}
        </button>

        <div className="pt-2 space-y-1">
          {SIDEBAR_GROUPS.map((group) => {
            const GroupIcon = group.icon;
            const isOpen = Boolean(openGroups[group.id]);
            const hasActiveChild = group.children.some((c) => isChildActive(c));

            if (compactRail) {
              return (
                <button
                  key={group.id}
                  type="button"
                  title={group.label}
                  onClick={() => {
                    setSidebarCollapsed(false);
                    setOpenGroups((prev) => ({ ...prev, [group.id]: true }));
                    navigateTarget(group.children[0]!.target);
                  }}
                  className={`w-full flex items-center justify-center p-2.5 rounded-lg transition-colors cursor-pointer ${
                    hasActiveChild
                      ? 'bg-emerald-50/80 text-[#0c831f]'
                      : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <GroupIcon className="w-4 h-4 shrink-0" />
                </button>
              );
            }

            return (
              <div key={group.id} className="pt-1">
                <button
                  type="button"
                  onClick={() => toggleGroup(group.id)}
                  aria-expanded={isOpen}
                  className="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg text-[11px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-700 transition-colors text-left cursor-pointer"
                >
                  <span className="truncate">{group.label}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 text-slate-400 transition-transform duration-150 ${
                      isOpen ? 'rotate-180 text-slate-600' : ''
                    }`}
                  />
                </button>

                {isOpen && (
                  <div className="mt-0.5 space-y-0.5">
                    {group.children.map((child) => {
                      const ChildIcon = child.icon;
                      const active = isChildActive(child);
                      const badgeCount = getBadgeCount(child.badgeKey);
                      return (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => navigateTarget(child.target)}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] transition-colors text-left cursor-pointer ${
                            active
                              ? 'bg-emerald-50/80 text-[#0c831f] font-semibold border-l-2 border-[#0c831f]'
                              : 'font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <ChildIcon
                              className={`w-4 h-4 shrink-0 ${
                                active ? 'text-[#0c831f]' : 'text-slate-400'
                              }`}
                            />
                            <span className="truncate">{child.label}</span>
                          </span>
                          {badgeCount > 0 && (
                            <span
                              className={`text-[11px] font-semibold tabular-nums ${
                                child.badgeKey === 'lowStock' || child.badgeKey === 'pending'
                                  ? 'text-red-600'
                                  : 'text-[#0c831f]'
                              }`}
                            >
                              {badgeCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </nav>

      {/* Quiet Minimal Footer */}
      <div className="px-3 py-3 border-t border-slate-200/70 space-y-1">
        {!compactRail && (
          <button
            type="button"
            onClick={() => navigate('/cashier')}
            className="w-full py-2 px-3 rounded-lg text-[13px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 inline-flex items-center gap-2.5 cursor-pointer transition-colors"
          >
            <Receipt className="w-4 h-4 text-slate-400 shrink-0" />
            <span>Cashier POS</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleToggleStoreOnline()}
          title={`Store: ${storeOpen ? 'Open' : 'Paused'}`}
          className={`w-full py-2 px-3 rounded-lg text-[13px] font-medium hover:bg-slate-50 inline-flex items-center gap-2.5 cursor-pointer transition-colors ${
            compactRail ? 'justify-center px-2' : ''
          } ${storeOpen ? 'text-slate-700' : 'text-red-600'}`}
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              storeOpen ? 'bg-[#0c831f]' : 'bg-red-500'
            }`}
          />
          {!compactRail && <span>{storeOpen ? 'Store Open' : 'Store Paused'}</span>}
        </button>
        <button
          type="button"
          onClick={() => void signOut().then(() => navigate('/admin-login'))}
          title="Sign Out"
          className={`w-full py-2 px-3 rounded-lg text-[13px] font-medium text-slate-500 hover:bg-slate-50 hover:text-red-600 inline-flex items-center gap-2.5 cursor-pointer transition-colors ${
            compactRail ? 'justify-center px-2' : ''
          }`}
        >
          <LogOut className="w-4 h-4 shrink-0" />
          {!compactRail && <span>Sign Out</span>}
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col lg:flex-row scroll-smooth">
      {/* Calm Desktop Sidebar (w-60) */}
      <aside
        className={`hidden lg:flex shrink-0 bg-white text-slate-900 flex-col border-r border-slate-200/70 sticky top-0 h-screen transition-all duration-200 ${
          sidebarCollapsed ? 'w-[64px]' : 'w-60'
        }`}
      >
        {renderSidebarContent(sidebarCollapsed)}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[85vw] bg-white text-slate-900 flex flex-col h-full shadow-xl border-r border-slate-200/70">
            <div className="flex justify-end px-3 py-2 border-b border-slate-200/70">
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderSidebarContent(false)}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div ref={mainContentRef} className="flex-1 flex flex-col min-w-0">
        {/* Minimalist Single-Line Top Bar (h-14) */}
        <header className="h-14 bg-white border-b border-slate-200/70 px-5 sm:px-7 flex items-center justify-between gap-3 sticky top-0 z-30 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open admin navigation"
              className="lg:hidden p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h2 className="text-base font-semibold text-slate-900 truncate tracking-tight">
              {activePageTitle}
            </h2>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
              <span
                className={`w-2 h-2 rounded-full ${
                  posHeartbeatOnline ? 'bg-[#0c831f]' : 'bg-amber-400'
                }`}
              />
              {posHeartbeatOnline ? 'POS Online' : 'POS Standby'}
            </span>
            <button
              type="button"
              onClick={() => void refreshAll()}
              aria-label="Refresh data"
              title="Refresh data"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loadingOrders ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => navigateTarget({ section: 'pos' })}
              className="px-3 py-1.5 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              New Bill
            </button>
          </div>
        </header>

        {toast && (
          <div
            role="status"
            className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl shadow-lg text-xs font-medium ${
              toast.kind === 'error'
                ? 'bg-red-600 text-white'
                : toast.kind === 'success'
                  ? 'bg-[#0c831f] text-white'
                  : 'bg-slate-900 text-white'
            }`}
          >
            {toast.msg}
          </div>
        )}

        <main className="flex-1 p-5 sm:p-7 space-y-6 max-w-[1400px] w-full mx-auto limra-page-enter">
          {/* 1. EXECUTIVE DASHBOARD */}
          {section === 'overview' && (
            <div className="space-y-6">
              {loadingOrders && orders.length === 0 ? (
                <KpiGridSkeleton count={6} columnsClassName="grid-cols-2 md:grid-cols-3 xl:grid-cols-6" />
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
                  <button
                    type="button"
                    onClick={() => navigateTarget({ section: 'reports', reportsTab: 'sales' })}
                    className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl p-5 text-left transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-slate-500">Today Revenue</p>
                    <p className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums mt-2">
                      {formatRupee(dashboardMetrics.revenue)}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">Incl. 5% GST</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigateTarget({ section: 'orders' })}
                    className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl p-5 text-left transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-slate-500">Today Orders</p>
                    <p className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums mt-2">
                      {dashboardMetrics.count}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">{orders.length} loaded</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigateTarget({ section: 'reports', reportsTab: 'gst' })}
                    className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl p-5 text-left transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-slate-500">GST Collected</p>
                    <p className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums mt-2">
                      {formatRupee(dashboardMetrics.gstCollected)}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">SAC {SAC_RESTAURANT_SERVICE}</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOrdersSubTab('pending');
                      navigateTarget({ section: 'orders' });
                    }}
                    className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl p-5 text-left transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-slate-500">Pending Online</p>
                    <p
                      className={`text-2xl font-semibold tracking-tight tabular-nums mt-2 ${
                        dashboardMetrics.pending > 0 ? 'text-red-600' : 'text-slate-900'
                      }`}
                    >
                      {dashboardMetrics.pending}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">Awaiting accept</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOrdersSubTab('hold');
                      navigateTarget({ section: 'orders' });
                    }}
                    className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl p-5 text-left transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-slate-500">Held Bills</p>
                    <p className="text-2xl font-semibold tracking-tight text-slate-900 tabular-nums mt-2">
                      {dashboardMetrics.hold}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">Open tables</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigateTarget({ section: 'stock', stockTab: 'valuation' })}
                    className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl p-5 text-left transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-slate-500">Low Stock</p>
                    <p
                      className={`text-2xl font-semibold tracking-tight tabular-nums mt-2 ${
                        lowStockCount > 0 ? 'text-red-600' : 'text-slate-900'
                      }`}
                    >
                      {lowStockCount}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">Reorder alerts</p>
                  </button>
                </div>
              )}

              {/* Top Movers & Channel Split */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-7 bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">Top Movers</h3>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Best-selling dishes across active orders
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'reports', reportsTab: 'items' })}
                      className="text-xs font-semibold text-[#0c831f] hover:underline cursor-pointer"
                    >
                      View all →
                    </button>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {dashboardMetrics.topMovers.map((item, idx) => (
                      <div
                        key={item.name}
                        className="py-3 flex items-center justify-between gap-4 text-xs"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="text-[11px] font-medium text-slate-400 w-4 tabular-nums">
                            {idx + 1}
                          </span>
                          <span className="font-medium text-slate-800 truncate">{item.name}</span>
                        </div>
                        <div className="flex items-center gap-5 shrink-0 tabular-nums">
                          <span className="text-slate-500">{item.qty} sold</span>
                          <span className="font-semibold text-slate-900 w-20 text-right">
                            {formatRupee(item.revenue)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {dashboardMetrics.topMovers.length === 0 && (
                      <p className="py-8 text-center text-xs text-slate-400">
                        No dish sales recorded yet.
                      </p>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">Channel Split</h3>
                      <p className="text-xs text-slate-400 mt-0.5">Revenue by order source</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'reports', reportsTab: 'sales' })}
                      className="text-xs font-semibold text-[#0c831f] hover:underline cursor-pointer"
                    >
                      Sales report →
                    </button>
                  </div>
                  <div className="space-y-4 pt-1">
                    {dashboardMetrics.channelList.map((ch) => (
                      <div key={ch.label} className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-700">{ch.label}</span>
                          <span className="tabular-nums text-slate-500">
                            {ch.count} ·{' '}
                            <span className="font-semibold text-slate-900">
                              {formatRupee(ch.revenue)}
                            </span>{' '}
                            ({ch.pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#0c831f] transition-all duration-300"
                            style={{ width: `${Math.max(ch.pct, ch.count > 0 ? 3 : 0)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Quiet Quick Navigation Row */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                      Counter
                    </p>
                    <h3 className="text-sm font-semibold text-slate-900 mt-1">
                      POS Billing &amp; Tables
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Fast checkout, running-table lock, KOT routing &amp; 19-table floor plan.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'pos' })}
                      className="px-3 py-1.5 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white font-semibold cursor-pointer transition-colors"
                    >
                      Open POS
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'tables' })}
                      className="font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Tables (19)
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                      Storefront
                    </p>
                    <h3 className="text-sm font-semibold text-slate-900 mt-1">
                      Menu &amp; Website CMS
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Manage live dish photos, inline prices, combos &amp; all 27 section blocks.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'menu', menuTab: 'dishes' })}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold cursor-pointer"
                    >
                      Menu Studio
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'website', websiteTab: 'blocks' })}
                      className="font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Website CMS
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                      Godown
                    </p>
                    <h3 className="text-sm font-semibold text-slate-900 mt-1">
                      Inventory &amp; FIFO Stock
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Record purchases, kitchen issues, par alerts &amp; live FIFO valuation.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'stock', stockTab: 'in' })}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold cursor-pointer"
                    >
                      Stock IN
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'stock', stockTab: 'ledger' })}
                      className="font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      FIFO Ledger
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between gap-4">
                  <div>
                    <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                      Operations
                    </p>
                    <h3 className="text-sm font-semibold text-slate-900 mt-1">
                      Fleet, Printer &amp; RBAC
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Rider GPS, Egra distance rules, 58/80mm thermal receipts &amp; permissions.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'delivery_control' })}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold cursor-pointer"
                    >
                      Delivery Fleet
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTarget({ section: 'printer' })}
                      className="font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Printer Studio
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 2. POS BILLING COUNTER (with Running-Table Lock) */}
          {section === 'pos' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 space-y-4">
                <div className="bg-white border border-slate-200/80 rounded-xl p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={posSearch}
                        onChange={(e) => setPosSearch(e.target.value)}
                        placeholder="Search menu item or category…"
                        className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-[#0c831f]"
                      />
                    </div>
                    <div className="flex items-center gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          void updatePosConfig({
                            show_item_pictures: !posConfig.show_item_pictures,
                          })
                        }
                        className={`px-3 py-1.5 rounded-lg border font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                          posConfig.show_item_pictures
                            ? 'bg-emerald-50/80 border-emerald-200 text-[#0c831f]'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        Pictures: {posConfig.show_item_pictures ? 'ON' : 'OFF'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void updatePosConfig({
                            grid_density:
                              posConfig.grid_density === 'compact' ? 'comfortable' : 'compact',
                          })
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {posConfig.grid_density === 'compact' ? (
                          <>
                            <List className="w-3.5 h-3.5" /> Compact
                          </>
                        ) : (
                          <>
                            <LayoutGrid className="w-3.5 h-3.5" /> Card Grid
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Category Filter Pills (Full Website & Table QR parity) */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPosCategory('all')}
                      className={`px-2.5 py-1 rounded-full font-bold shrink-0 cursor-pointer transition-colors ${
                        posCategory === 'all'
                          ? 'bg-[#0c831f] text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      All ({menu.length})
                    </button>
                    {posCategories.map((cat) => (
                      <button
                        key={cat.slug}
                        type="button"
                        onClick={() => setPosCategory(cat.slug)}
                        className={`px-2.5 py-1 rounded-full font-bold shrink-0 cursor-pointer transition-colors inline-flex items-center gap-1 ${
                          posCategory === cat.slug
                            ? 'bg-[#0c831f] text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        <span>{cat.emoji}</span>
                        <span>{cat.label}</span>
                        <span className="text-[10px] opacity-80">({cat.itemCount})</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div
                  className={
                    posConfig.grid_density === 'compact'
                      ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 max-h-[680px] overflow-y-auto pr-0.5'
                      : 'grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-[680px] overflow-y-auto pr-0.5'
                  }
                >
                  {filteredPosMenu.map((item) => (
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
                      className={`text-left rounded-xl bg-white border border-slate-200/80 hover:border-[#0c831f] disabled:opacity-45 cursor-pointer transition-colors overflow-hidden ${
                        posConfig.grid_density === 'compact' ? 'p-2.5' : 'p-3'
                      }`}
                    >
                      {posConfig.show_item_pictures && (
                        <div
                          className={`w-full rounded-lg bg-slate-100 overflow-hidden mb-2 ${
                            posConfig.grid_density === 'compact' ? 'aspect-[16/9]' : 'aspect-[4/3]'
                          }`}
                        >
                          <img
                            src={item.image || MISSING_ITEM_PLACEHOLDER_URL}
                            alt={item.name}
                            loading="lazy"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).src =
                                MISSING_ITEM_PLACEHOLDER_URL;
                            }}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      )}
                      <p className="text-xs font-semibold text-slate-900 line-clamp-2">
                        {item.name}
                      </p>
                      <p className="text-[10px] text-slate-500 truncate mt-0.5">
                        {getCategoryDisplayLabel(item.category, customCategories)}
                      </p>
                      <div className="flex items-center justify-between mt-1">
                        <p className="text-sm font-semibold text-[#0c831f] tabular-nums">
                          ₹{item.price}
                        </p>
                        {!item.available && (
                          <span className="text-[10px] font-medium text-red-600">OOS</span>
                        )}
                      </div>
                    </button>
                  ))}
                  {filteredPosMenu.length === 0 && (
                    <div className="col-span-full bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500 space-y-2">
                      <p>No dishes match the selected category or search.</p>
                      <button
                        type="button"
                        onClick={() => {
                          setPosSearch('');
                          setPosCategory('all');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#f0fdf4] border border-emerald-200 text-[#0c831f] font-bold cursor-pointer"
                      >
                        Show All Dishes
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="lg:col-span-5 bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 sticky top-20">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Current Bill ({posCart.length})
                  </h3>
                  <span className="text-[11px] font-mono text-slate-400">
                    F1 Hold · F2 Settle · F4 KOT
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5 text-xs">
                  {(['dine_in', 'takeaway', 'delivery'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setPosType(t)}
                      className={`py-2 rounded-lg font-medium border capitalize cursor-pointer transition-colors ${
                        posType === t
                          ? 'bg-emerald-50/80 border-[#0c831f] text-[#0c831f] font-semibold'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {t.replace('_', ' ')}
                    </button>
                  ))}
                </div>

                {/* Running-Table Lock Selector (Tables 1..19) */}
                {posType === 'dine_in' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-slate-600">
                        Select Available Table
                        {posTable !== '' && (
                          <span className="ml-1.5 font-semibold text-[#0c831f]">
                            · Table T{posTable}
                          </span>
                        )}
                      </span>
                      <span className="text-slate-400">
                        {runningTableNumbers.size} Running ·{' '}
                        {TABLE_COUNT - runningTableNumbers.size} Free
                      </span>
                    </div>
                    <div
                      className="grid grid-cols-5 gap-1.5"
                      role="group"
                      aria-label="Dine-in table selector"
                    >
                      {Array.from({ length: TABLE_COUNT }, (_, i) => i + 1).map((n) => {
                        const isRunning = runningTableNumbers.has(n);
                        const isSelected = posTable === n && !isRunning;
                        return (
                          <button
                            key={n}
                            type="button"
                            disabled={isRunning}
                            aria-disabled={isRunning}
                            title={
                              isRunning
                                ? `Table T${n} is currently running — settle from Held Bills or Tables first`
                                : `Select Table T${n}`
                            }
                            onClick={() => {
                              if (!isRunning) setPosTable(n);
                            }}
                            className={`py-1.5 px-1 rounded-lg border text-center transition-colors ${
                              isRunning
                                ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed opacity-70'
                                : isSelected
                                  ? 'bg-emerald-50 border-[#0c831f] text-[#0c831f] font-semibold cursor-pointer'
                                  : 'bg-white border-slate-200 text-slate-700 hover:border-slate-400 cursor-pointer'
                            }`}
                          >
                            <div className="text-[11px] font-semibold leading-tight">T{n}</div>
                            {isRunning && (
                              <div className="text-[9px] font-medium text-slate-400 leading-tight">
                                Running
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {runningTableNumbers.size > 0 && (
                      <p className="text-[11px] text-slate-400">
                        Running tables are locked until settled or cancelled in Held Bills / Tables.
                      </p>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={posCustName}
                    onChange={(e) => setPosCustName(e.target.value)}
                    placeholder="Guest Name"
                    className="px-3 py-2 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-[#0c831f]"
                  />
                  <input
                    type="tel"
                    value={posCustPhone}
                    onChange={(e) => setPosCustPhone(e.target.value)}
                    placeholder="Phone"
                    className="px-3 py-2 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-[#0c831f]"
                  />
                </div>

                <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 border border-slate-200/80 rounded-lg">
                  {posCart.map((c) => (
                    <div key={c.id} className="px-3 py-2 flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800 truncate pr-2">
                        {c.name} <span className="text-slate-400">₹{c.price}</span>
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setPosCart((prev) =>
                              prev
                                .map((x) => (x.id === c.id ? { ...x, qty: x.qty - 1 } : x))
                                .filter((x) => x.qty > 0),
                            )
                          }
                          className="w-6 h-6 rounded-md bg-slate-100 hover:bg-slate-200 font-semibold cursor-pointer"
                        >
                          −
                        </button>
                        <span className="font-semibold text-slate-900 w-5 text-center tabular-nums">
                          {c.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setPosCart((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, qty: x.qty + 1 } : x)),
                            )
                          }
                          className="w-6 h-6 rounded-md bg-slate-100 hover:bg-slate-200 font-semibold cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                  {posCart.length === 0 && (
                    <p className="p-6 text-center text-xs text-slate-400">
                      Select dishes from the menu to start billing.
                    </p>
                  )}
                </div>

                <select
                  value={posPayMethod}
                  onChange={(e) => setPosPayMethod(e.target.value as HoldSettlePaymentMethod)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium bg-white focus:outline-none focus:border-[#0c831f]"
                >
                  {HOLD_SETTLE_PAYMENT_METHODS.map((pm) => (
                    <option key={pm} value={pm}>
                      Settle Mode: {pm.toUpperCase()}
                    </option>
                  ))}
                </select>

                <div className="rounded-lg bg-slate-50/80 border border-slate-200/70 p-3.5 text-xs space-y-1.5">
                  <div className="flex justify-between text-slate-500">
                    <span>Subtotal</span>
                    <span className="tabular-nums">{formatRupee(posBilling.subtotal)}</span>
                  </div>
                  <div className="flex justify-between text-slate-500">
                    <span>GST (5%)</span>
                    <span className="tabular-nums">{formatRupee(posBilling.totalGst)}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-sm text-slate-900 pt-2 border-t border-slate-200/80">
                    <span>Total</span>
                    <span className="tabular-nums">{formatBillAmount(posBilling.grandTotal)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={() => void submitAdminPos('hold')}
                    className="py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-40"
                  >
                    Hold (F1)
                  </button>
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={() => void submitAdminPos('kot')}
                    className="py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-40"
                  >
                    KOT (F4)
                  </button>
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submittingPos}
                    onClick={() => void submitAdminPos('settle')}
                    className="py-2 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-semibold cursor-pointer disabled:opacity-40 transition-colors"
                  >
                    Settle (F2)
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 3. LIVE & HOLD ORDERS HUB (also handles legacy #panel=online route) */}
          {(section === 'orders' || section === 'online') && (
            <div className="space-y-5">
              {onlinePending.length > 0 && (
                <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Active Online &amp; Kitchen Queue ({onlinePending.length})
                    </h3>
                    <span className="text-xs font-medium text-[#0c831f]">Live sync</span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {onlinePending.slice(0, 8).map((o) => {
                      const lineItems = o.items || o.order_items || [];
                      return (
                        <div
                          key={o.id}
                          className="bg-slate-50/70 border border-slate-200/80 rounded-xl p-4 space-y-3"
                        >
                          <div className="flex justify-between items-start gap-2">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setDetailOrder(o)}
                                  className="font-semibold text-sm text-slate-900 hover:text-[#0c831f] hover:underline cursor-pointer"
                                >
                                  #{o.order_number || o.id.slice(0, 6)}
                                </button>
                                <span className="text-[11px] font-medium uppercase text-amber-700">
                                  {o.status}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setDetailOrder(o)}
                                  className="px-2 py-0.5 rounded-md bg-white border border-slate-200 hover:border-[#0c831f] text-[11px] font-medium text-slate-600 hover:text-[#0c831f] cursor-pointer transition-colors"
                                >
                                  {lineItems.length > 0
                                    ? `${lineItems.length} item${lineItems.length === 1 ? '' : 's'} · View Details`
                                    : 'View Details'}
                                </button>
                              </div>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {o.customer_name} · {o.customer_phone}
                              </p>
                            </div>
                            <span className="font-semibold text-sm tabular-nums text-slate-900">
                              {formatBillAmount(o.total_amount || 0)}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => setDetailOrder(o)}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 text-[#0c831f]" />
                              Details
                            </button>
                            {o.status === 'pending' && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleOrderAction(o, { status: 'confirmed' }, 'Accepted order')
                                }
                                className="px-3 py-1.5 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-semibold cursor-pointer"
                              >
                                Accept
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void handleOrderAction(o, { status: 'preparing' }, 'Preparing')
                              }
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
                            >
                              Preparing
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleOrderAction(o, { status: 'ready' }, 'Ready')
                              }
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
                            >
                              Ready
                            </button>
                            <button
                              type="button"
                              onClick={() => setHoldSettleOrder(o)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium cursor-pointer"
                            >
                              Settle
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleVoidOrder(o)}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-red-50 text-red-600 text-xs font-medium cursor-pointer"
                            >
                              Void
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="bg-white border border-slate-200/80 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      { k: 'live', label: 'Live Active' },
                      { k: 'pending', label: `Pending (${dashboardMetrics.pending})` },
                      { k: 'hold', label: `Held Bills (${dashboardMetrics.hold})` },
                      { k: 'closed', label: 'Closed / Paid' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.k}
                      type="button"
                      onClick={() => setOrdersSubTab(t.k)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                        ordersSubTab === t.k
                          ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={ordersSearch}
                  onChange={(e) => setOrdersSearch(e.target.value)}
                  placeholder="Search order #, invoice, guest, phone…"
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs w-full sm:w-64 focus:outline-none focus:border-[#0c831f]"
                />
              </div>

              {loadingOrders && orders.length === 0 ? (
                <TableSkeleton rows={6} columns={6} />
              ) : (
                <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50/70 border-b border-slate-200/70 text-slate-500">
                        <tr>
                          <th className="px-4 py-3 font-medium">Order / Invoice</th>
                          <th className="px-4 py-3 font-medium">Guest</th>
                          <th className="px-4 py-3 font-medium">Status</th>
                          <th className="px-4 py-3 font-medium">Payment</th>
                          <th className="px-4 py-3 font-medium text-right">Amount</th>
                          <th className="px-4 py-3 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedHubOrders.map((o) => {
                          const lineItems = o.items || o.order_items || [];
                          return (
                            <tr key={o.id} className="hover:bg-slate-50/60">
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setDetailOrder(o)}
                                    className="font-semibold text-slate-900 hover:text-[#0c831f] hover:underline cursor-pointer text-left"
                                  >
                                    #{o.order_number || o.id.slice(0, 6)}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDetailOrder(o)}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-emerald-50 text-[10px] font-medium text-slate-600 hover:text-[#0c831f] cursor-pointer transition-colors"
                                  >
                                    {lineItems.length > 0
                                      ? `${lineItems.length} item${lineItems.length === 1 ? '' : 's'}`
                                      : 'Details'}
                                  </button>
                                </div>
                                {o.invoice_number && (
                                  <div className="text-[11px] font-mono text-slate-400">
                                    {o.invoice_number}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3">
                                <div className="font-medium text-slate-800">
                                  {o.customer_name || 'Walk-in'}
                                </div>
                                <div className="text-[11px] text-slate-400">{o.customer_phone}</div>
                              </td>
                              <td className="px-4 py-3 uppercase font-medium text-slate-600">
                                {o.ticket_status || o.status}
                              </td>
                              <td className="px-4 py-3 text-slate-600">
                                {o.payment_status} ({o.payment_method || '—'})
                              </td>
                              <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-900">
                                {formatBillAmount(o.total_amount || 0)}
                              </td>
                              <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => setDetailOrder(o)}
                                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Eye className="w-3 h-3 text-[#0c831f]" />
                                  Details
                                </button>
                                {o.payment_status !== 'paid' && (
                                  <button
                                    type="button"
                                    onClick={() => setHoldSettleOrder(o)}
                                    className="px-2.5 py-1 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white font-semibold cursor-pointer"
                                  >
                                    Settle
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    void dispatchPrintRespectingMode(o, lineItems, {
                                      type: 'BILL',
                                      isReprint: o.payment_status === 'paid',
                                    })
                                  }
                                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Printer className="w-3 h-3" />
                                  Print
                                </button>
                                {o.payment_status !== 'refunded' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleVoidOrder(o)}
                                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-red-50 text-red-600 font-medium cursor-pointer"
                                  >
                                    Void
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {paginatedHubOrders.length === 0 && (
                          <tr>
                            <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                              No orders match this view.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="px-4 py-3 border-t border-slate-200/70 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500">
                      Showing {paginatedHubOrders.length} of {filteredHubOrders.length} order(s) · Page{' '}
                      {Math.min(ordersPage, totalHubPages)} of {totalHubPages}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={ordersPage <= 1}
                        onClick={() => setOrdersPage((p) => Math.max(1, p - 1))}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" /> Prev
                      </button>
                      <button
                        type="button"
                        disabled={ordersPage >= totalHubPages}
                        onClick={() => setOrdersPage((p) => Math.min(totalHubPages, p + 1))}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        Next <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 4. TABLES FLOOR PLAN (19) */}
          {section === 'tables' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200/80 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => navigate('/table/qr-admin')}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer"
                >
                  Open QR Admin (/table/qr-admin)
                </button>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-500 font-medium">Transfer:</span>
                    <select
                      value={transferFrom}
                      onChange={(e) => setTransferFrom(Number(e.target.value))}
                      className="border border-slate-200 rounded-lg px-2 py-1 bg-white font-medium"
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
                      className="border border-slate-200 rounded-lg px-2 py-1 bg-white font-medium"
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
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 font-semibold cursor-pointer"
                    >
                      Move
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <ArrowLeftRight className="w-3.5 h-3.5 text-slate-400" />
                    <select
                      value={swapA}
                      onChange={(e) => setSwapA(Number(e.target.value))}
                      className="border border-slate-200 rounded-lg px-2 py-1 bg-white font-medium"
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
                      className="border border-slate-200 rounded-lg px-2 py-1 bg-white font-medium"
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
                      className="px-2.5 py-1 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white font-semibold cursor-pointer"
                    >
                      Swap
                    </button>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3.5">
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
                    className={`rounded-xl border p-4 ${
                      tbl.occupied
                        ? 'bg-emerald-50/50 border-emerald-200'
                        : 'bg-white border-slate-200/80'
                    }`}
                  >
                    <div className="flex justify-between items-center">
                      <span className="font-semibold text-sm text-slate-900">
                        Table {tbl.tableNumber}
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          tbl.occupied ? 'text-[#0c831f]' : 'text-slate-400'
                        }`}
                      >
                        {tbl.occupied ? 'Running' : 'Free'}
                      </span>
                    </div>
                    <p className="text-lg font-semibold text-slate-900 mt-2 tabular-nums">
                      {formatBillAmount(tbl.runningTotal)}
                    </p>
                    {tbl.occupied && tbl.orders[0] && (
                      <div className="mt-3 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDetailOrder(tbl.orders[0]!)}
                          className="flex-1 py-1.5 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3 h-3 text-[#0c831f]" />
                          Details
                        </button>
                        <button
                          type="button"
                          onClick={() => setHoldSettleOrder(tbl.orders[0]!)}
                          className="flex-1 py-1.5 px-2 rounded-lg bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-semibold cursor-pointer transition-colors"
                        >
                          Settle
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 5. THERMAL PRINTER STUDIO */}
          {section === 'printer' && (
            <AdminPrinterStudioSection
              printerSettings={printerSettings}
              onUpdatedPrinterSettings={setPrinterSettings}
              onToast={showToast}
            />
          )}

          {/* 6. WEBSITE CMS STUDIO */}
          {section === 'website' && (
            <AdminWebsiteStudioSection
              activeTab={websiteTab}
              onTabChange={setWebsiteTab}
              onOpenBlog={() => navigateTarget({ section: 'blog' })}
              onToast={showToast}
            />
          )}

          {/* 7. ABOUT / BLOG / GALLERY HUB */}
          {section === 'blog' && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200/80 rounded-xl p-2 flex flex-wrap gap-1 text-xs">
                <button
                  type="button"
                  onClick={() => navigateTarget({ section: 'blog' })}
                  className="px-3.5 py-2 rounded-lg bg-emerald-50/80 text-[#0c831f] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Blog &amp; Chef Letters
                </button>
                <button
                  type="button"
                  onClick={() => navigateTarget({ section: 'website', websiteTab: 'story' })}
                  className="px-3.5 py-2 rounded-lg text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  About Story &amp; Kitchen Photo
                </button>
                <button
                  type="button"
                  onClick={() => navigateTarget({ section: 'website', websiteTab: 'gallery' })}
                  className="px-3.5 py-2 rounded-lg text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  Photo Gallery
                </button>
              </div>
              <AdminBlogSection onToast={showToast} />
            </div>
          )}

          {/* 8. MENU & CATALOG STUDIO */}
          {section === 'menu' && (
            <AdminMenuSection
              menu={menu}
              activeTab={menuTab}
              onTabChange={setMenuTab}
              onReloadMenu={loadMenu}
              onToast={showToast}
            />
          )}

          {/* 9. CUSTOMER DIRECTORY */}
          {section === 'customers' && (
            <AdminCustomersSection orders={orders} onToast={showToast} />
          )}

          {/* 10. DELIVERY FLEET & EGRA ZONES */}
          {section === 'delivery_control' && (
            <AdminDeliveryControlSection onToast={showToast} />
          )}

          {/* 11. STAFF & RBAC */}
          {section === 'rbac' && (
            <AdminRbacSection actorRole={access.role} onToast={showToast} />
          )}

          {/* 12. REPORTS & ANALYTICS */}
          {section === 'reports' && (
            <AdminReportsSection
              printerSettings={printerSettings}
              activeTab={reportsTab}
              onTabChange={setReportsTab}
              onToast={showToast}
            />
          )}

          {/* 13. INVENTORY & GODOWN STOCK */}
          {section === 'stock' && (
            <AdminInlineStockSection
              activeTab={stockTab}
              onTabChange={setStockTab}
              onToast={showToast}
            />
          )}

          {/* 14. STORE, ALERTS & P95 SYSTEM HEALTH */}
          {(section === 'system_health' || section === 'settings') && (
            <div className="space-y-5">
              <div className="bg-white border border-slate-200/80 rounded-xl p-2 flex flex-wrap gap-1 text-xs">
                <button
                  type="button"
                  onClick={() => setHealthSubTab('health')}
                  className={`px-3.5 py-2 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    healthSubTab === 'health'
                      ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  P95 System Health &amp; Telemetry
                </button>
                <button
                  type="button"
                  onClick={() => setHealthSubTab('store_settings')}
                  className={`px-3.5 py-2 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    healthSubTab === 'store_settings'
                      ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                  }`}
                >
                  <Settings className="w-3.5 h-3.5" />
                  Store Operations, Payments, Regulatory &amp; Alerts
                </button>
              </div>

              {healthSubTab === 'health' ? (
                <AdminSystemHealthSection onToast={showToast} />
              ) : (
                <AdminSettingsSection
                  printerSettings={printerSettings}
                  onUpdatedPrinterSettings={setPrinterSettings}
                  onToast={showToast}
                />
              )}
            </div>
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

      <OrderDetailDrawer
        order={detailOrder}
        onClose={() => setDetailOrder(null)}
        onPrintBill={(ord) =>
          void dispatchPrintRespectingMode(ord, ord.items || ord.order_items || [], {
            type: 'BILL',
            isReprint: ord.payment_status === 'paid',
          })
        }
        onPrintKot={(ord) =>
          void dispatchPrintRespectingMode(ord, ord.items || ord.order_items || [], {
            type: 'KOT',
          })
        }
        onSettle={
          detailOrder && detailOrder.payment_status !== 'paid'
            ? (ord) => {
                setDetailOrder(null);
                setHoldSettleOrder(ord);
              }
            : undefined
        }
      />
    </div>
  );
}
