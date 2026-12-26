import type { HoldSettlePaymentMethod } from '@limra/shared';
import type { OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';

export type CashierTabKey =
  | 'pos'
  | 'hold'
  | 'online'
  | 'tables'
  | 'delivery'
  | 'sales'
  | 'item_report'
  | 'stock';

export interface MenuCatalogItem {
  id: number;
  name: string;
  category: string;
  diet: 'veg' | 'non-veg' | 'egg' | 'vegan' | string;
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

export interface CartLineItem {
  key: string;
  menu_item_id: number | null;
  name: string;
  unit_price: number;
  base_price: number;
  quantity: number;
  gst_applicable: boolean;
  notes?: string;
}

export interface FloorTableState {
  tableNumber: number;
  occupied: boolean;
  orders: OrderRecord[];
  runningTotal: number;
}

export interface DeliveryRiderSummary {
  id: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  shift?: string | null;
  status?: string | null;
  is_active?: boolean;
}

export interface DeliveryRiderGps {
  riderId: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  heading: number | null;
  speed: number | null;
  orderId: string | null;
  updatedAt: string;
}

export interface DeliveryPayload {
  orders: OrderRecord[];
  riders: DeliveryRiderSummary[];
  defaultDeliveryPartnerId: string | null;
  riderLocations: Record<string, DeliveryRiderGps>;
}

export interface AnalyticsPayload {
  summary: {
    totalOrders: number;
    completedOrders: number;
    pendingOrders: number;
    cancelledOrders: number;
    grossRevenue: number | null;
    avgOrderValue: number | null;
    financialsMasked: boolean;
  };
  orderTypeBreakdown: Array<{ _id: string; count: number; revenue: number }>;
  paymentBreakdown: Array<{ _id: string; count: number; revenue: number }>;
  topDishes: Array<{ _id: string; totalQuantity: number; totalRevenue: number }>;
}

export interface StockRowView {
  key: string;
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  min: number;
  closeQty: number;
  status: 'Negative' | 'Out' | 'Low' | 'OK' | string;
  rate?: number | null;
  closeValue?: number | null;
  costValue?: number | null;
  retailValue?: number | null;
  potentialProfit?: number | null;
}

export interface StockMovementRow {
  id?: string;
  sku?: string;
  name?: string;
  qty: number;
  unit?: string;
  date?: string;
  supplier?: string;
  usedBy?: string;
  notes?: string;
  rate?: number | null;
  amount?: number | null;
}

export interface StockLedgerResponse {
  costMasked: boolean;
  period: { start: string; end: string; balanced: boolean };
  rows: StockRowView[];
  ins: StockMovementRow[];
  outs: StockMovementRow[];
  lowStockCount: number;
  totals: {
    openItems: number;
    closeItems: number;
    inCount: number;
    outCount: number;
    closeValue: number | null;
  };
  valuation: {
    totalItems: number;
    totalCostValue: number | null;
    totalRetailValue: number | null;
    totalPotentialProfit: number | null;
  };
}

export interface HoldSettleResult {
  order: OrderRecord;
  paymentMethod: HoldSettlePaymentMethod;
}

export type { PrinterSettingsRecord };
