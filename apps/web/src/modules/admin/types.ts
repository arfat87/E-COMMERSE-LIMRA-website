import type { DeliveryPricingConfig, WebsiteMediaConfig } from '@limra/shared';
import type { OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';

export type AdminSectionKey =
  | 'overview'
  | 'pos'
  | 'online'
  | 'orders'
  | 'tables'
  | 'menu'
  | 'customers'
  | 'rbac'
  | 'reports'
  | 'stock'
  | 'settings';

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
  riderLocations: Record<
    string,
    { riderId: string; latitude: number; longitude: number; updatedAt: string }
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
    status: string;
  }>;
  ins: Array<Record<string, unknown>>;
  outs: Array<Record<string, unknown>>;
  lowStockCount: number;
  valuation: {
    totalItems: number;
    totalCostValue: number | null;
    totalRetailValue: number | null;
    totalPotentialProfit: number | null;
  };
}

export type { OrderRecord, PrinterSettingsRecord };
