import type {
  DeliveryPartnerControls,
  DeliveryPricingConfig,
  PaginationMeta,
  PosWorkstationConfig,
  PrinterStudioConfig,
  WebsiteMediaConfig,
} from '@limra/shared';
import type { OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';

export type AdminSectionKey =
  | 'overview'
  | 'pos'
  | 'online'
  | 'orders'
  | 'tables'
  | 'printer'
  | 'menu'
  | 'website'
  | 'blog'
  | 'customers'
  | 'delivery_control'
  | 'rbac'
  | 'reports'
  | 'stock'
  | 'system_health'
  | 'settings';

export type AdminReportsTabKey = 'items' | 'sales' | 'gst' | 'customers' | 'audit';
export type AdminStockTabKey = 'ledger' | 'in' | 'out' | 'valuation';
export type AdminMenuSubTabKey = 'dishes' | 'categories' | 'combos' | 'coupons' | 'zones';
export type AdminWebsiteTabKey =
  | 'branding'
  | 'hero'
  | 'blocks'
  | 'sections'
  | 'story'
  | 'gallery'
  | 'footer';

export interface AdminMenuItem {
  id: number;
  name: string;
  category: string;
  diet: string;
  price: number;
  mrp?: number | null;
  description?: string;
  image?: string;
  available: boolean;
  featured?: boolean;
  gst_applicable?: boolean;
  sac_code?: string;
  is_combo?: boolean;
}

export interface AdminComboRecord {
  id: number;
  name: string;
  description?: string;
  price: number;
  original_price?: number | null;
  image?: string;
  available: boolean;
  items_summary?: string;
}

export interface AdminCouponRecord {
  id: string;
  code: string;
  discount_pct: number;
  min_bill: number;
  max_discount?: number | null;
  active: boolean;
  expiry_date?: string | null;
  max_uses?: number | null;
  used_count?: number;
}

export interface AdminDeliveryZone {
  id: string;
  name: string;
  delivery_fee: number;
  min_order: number;
  estimated_time?: string;
}

export interface CustomerProfileRow {
  id: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  addresses?: Array<Record<string, unknown>>;
  created_at?: string;
  last_login_at?: string;
}

export interface RbacRoleRow {
  id: string;
  name: string;
  is_system?: boolean;
  pos_permissions?: Record<string, unknown>;
  backoffice_permissions?: Record<string, unknown>;
  section_toggles?: Record<string, boolean | number>;
}

export interface RbacStaffRow {
  id: string;
  user_id?: string | null;
  email: string;
  name: string;
  phone?: string | null;
  role: string;
  role_id?: string | null;
  shift?: string | null;
  status?: string | null;
  is_active: boolean;
  section_overrides?: Record<string, boolean | number>;
}

export interface RbacMatrixResponse {
  me: Record<string, unknown>;
  roles: RbacRoleRow[];
  staff: RbacStaffRow[];
}

export interface AlertsStateResponse {
  settings: {
    admin_alert_emails: string[];
    notify_on_new_online_order: boolean;
    unaccepted_order_alert_minutes: number;
    unaccepted_order_critical_minutes: number;
    notify_on_low_stock: boolean;
    low_stock_alert_cooldown_hours: number;
    daily_digest_enabled: boolean;
    daily_digest_time: string;
    store_accepting_online_orders: boolean;
    delivery_pricing?: DeliveryPricingConfig;
    website_media?: WebsiteMediaConfig;
  };
  delivery_pricing: DeliveryPricingConfig;
  website_media: WebsiteMediaConfig;
  logs: Array<{
    id?: string;
    event_type?: string;
    recipient?: string;
    subject?: string;
    status?: string;
    created_at?: string;
  }>;
  posHeartbeat: {
    isOnline: boolean;
    latestLastSeenAt: string | null;
    secondsSinceLastSeen: number | null;
    activeDeviceCount: number;
  };
}

export interface AdminDeliveryPayload {
  orders: OrderRecord[];
  riders: Array<{
    id: string;
    name?: string | null;
    phone?: string | null;
    email?: string | null;
    is_active?: boolean;
  }>;
  defaultDeliveryPartnerId: string | null;
  googleMapsEnabled?: boolean;
  deliveryPricing?: DeliveryPricingConfig;
  deliveryControls?: DeliveryPartnerControls;
  riderLocations: Record<
    string,
    {
      riderId: string;
      latitude: number;
      longitude: number;
      accuracy?: number | null;
      speed?: number | null;
      orderId?: string | null;
      updatedAt: string;
    }
  >;
}

export interface AdminStockResponse {
  costMasked: boolean;
  rows: Array<{
    key: string;
    id: string;
    sku: string;
    name: string;
    category: string;
    unit: string;
    min: number;
    closeQty: number;
    rate?: number | null;
    closeValue?: number | null;
    retailPrice?: number | null;
    retailValue?: number | null;
    status: string;
  }>;
  ins: Array<Record<string, unknown>>;
  outs: Array<Record<string, unknown>>;
  lowStockCount: number;
  lowStock?: Array<Record<string, unknown>>;
  valuation: {
    totalItems: number;
    totalCostValue: number | null;
    totalRetailValue: number | null;
    totalPotentialProfit: number | null;
    overallMarginPct?: number | null;
  };
}

export interface LatencyHistogramStats {
  p50: number;
  p95: number;
  p99: number;
  count: number;
  errorCount?: number;
  errorRate: number;
}

export interface SystemHealthResponse {
  telemetry?: {
    global?: LatencyHistogramStats;
    routes?: Record<string, LatencyHistogramStats>;
  };
  redis?: {
    mode?: 'upstash' | 'memory_lru' | string;
    configured?: boolean;
    hits?: number;
    misses?: number;
    hitRate?: number;
    entries?: number;
  };
  circuitBreakers?: Array<{
    name: string;
    state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' | string;
    failures?: number;
    failureThreshold?: number;
    lastFailureAt?: string | null;
    nextAttemptAt?: string | null;
  }> | Record<string, {
    state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' | string;
    failures?: number;
    failureThreshold?: number;
    lastFailureAt?: string | null;
    nextAttemptAt?: string | null;
  }>;
  recentLogs?: Array<{
    timestamp?: string;
    level?: 'info' | 'warn' | 'error' | string;
    requestId?: string;
    traceId?: string;
    method?: string;
    path?: string;
    status?: number;
    durationMs?: number;
    role?: string;
    message?: string;
    meta?: Record<string, unknown>;
  }>;
  uptimeSec?: number;
  timestamp?: string;
}

export type {
  DeliveryPartnerControls,
  OrderRecord,
  PaginationMeta,
  PosWorkstationConfig,
  PrinterSettingsRecord,
  PrinterStudioConfig,
};
