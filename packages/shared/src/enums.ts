/**
 * @limra/shared — Canonical Enums, Constants, Regexes, RBAC & Role Hierarchy
 */

export const CANONICAL_ORDER_STATUSES = [
  "pending",
  "confirmed",
  "preparing",
  "ready",
  "delivered",
  "cancelled",
  "hold",
] as const;
export type CanonicalOrderStatus = (typeof CANONICAL_ORDER_STATUSES)[number];
export const VALID_FULFILLMENT_STATUSES = CANONICAL_ORDER_STATUSES;
export const ORDER_STATUSES = CANONICAL_ORDER_STATUSES;

export const CANONICAL_DELIVERY_STATUSES = [
  "assigned",
  "accepted",
  "picked_up",
  "out_for_delivery",
  "delivered",
] as const;
export type CanonicalDeliveryStatus = (typeof CANONICAL_DELIVERY_STATUSES)[number];

export const VALID_TICKET_STATUSES = [
  "OPEN",
  "HOLD",
  "BILLED",
  "PAID",
  "CLOSED",
  "CANCELLED",
] as const;
export type TicketStatus = (typeof VALID_TICKET_STATUSES)[number];
export const TICKET_STATUSES = VALID_TICKET_STATUSES;

export const VALID_PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "refunded",
  "failed",
] as const;
export type PaymentStatus = (typeof VALID_PAYMENT_STATUSES)[number];
export const PAYMENT_STATUSES = VALID_PAYMENT_STATUSES;

export const PAYMENT_METHODS = [
  "cash",
  "upi",
  "card",
  "mixed",
  "razorpay",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const HOLD_SETTLE_PAYMENT_METHODS = [
  "cash",
  "upi",
  "card",
  "mixed",
] as const;
export type HoldSettlePaymentMethod = (typeof HOLD_SETTLE_PAYMENT_METHODS)[number];

export const STAFF_ROLES = [
  "owner",
  "admin",
  "manager",
  "cashier",
  "waiter",
  "delivery",
  "kitchen",
  "data_user",
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const PORTAL_ROLES = [
  "cashier",
  "waiter",
  "delivery",
  "kitchen",
  "data_user",
] as const;
export type PortalRole = (typeof PORTAL_ROLES)[number];

export const ROLE_HIERARCHY_RANK: Readonly<Record<StaffRole | "api_readonly" | "customer", number>> =
  Object.freeze({
    owner: 100,
    admin: 80,
    manager: 60,
    cashier: 40,
    waiter: 30,
    delivery: 30,
    kitchen: 30,
    data_user: 30,
    api_readonly: 15,
    customer: 10,
  });

export const ROLE_PORTAL_PATHS: Readonly<Record<StaffRole, string>> = Object.freeze({
  owner: "/admin",
  admin: "/admin",
  manager: "/admin",
  cashier: "/cashier",
  waiter: "/waiter",
  delivery: "/delivery",
  kitchen: "/kitchen",
  data_user: "/stock-user",
});

export function normalizeBackendRole(role: unknown): string {
  if (!role || typeof role !== "string") return "";
  const r = role.toLowerCase().trim();
  if (!r) return "";
  if (r === "owner" || r.includes("owner")) return "owner";
  if (r === "admin" || r === "administrator" || r.includes("admin")) return "admin";
  if (r === "manager" || r.includes("manager")) return "manager";
  if (r === "cashier" || r.includes("cashier") || r.includes("billing")) return "cashier";
  if (r === "waiter" || r === "captain" || r.includes("waiter") || r.includes("captain")) return "waiter";
  if (r === "delivery" || r.includes("delivery") || r.includes("rider")) return "delivery";
  if (r === "kitchen" || r.includes("kitchen") || r.includes("chef") || r.includes("cook")) return "kitchen";
  if (r === "data_user" || r === "stock_user" || r.includes("data / stock") || r.includes("stock user")) {
    return "data_user";
  }
  return r;
}

export function isStaffBackendRole(role: unknown): role is StaffRole {
  const norm = normalizeBackendRole(role);
  return (STAFF_ROLES as readonly string[]).includes(norm);
}

export function portalPathForRole(role: unknown): string | null {
  const norm = normalizeBackendRole(role);
  if ((STAFF_ROLES as readonly string[]).includes(norm)) {
    return ROLE_PORTAL_PATHS[norm as StaffRole];
  }
  return null;
}

export function canManageRole(actorRole: unknown, targetRole: unknown): boolean {
  const actor = normalizeBackendRole(actorRole);
  const target = normalizeBackendRole(targetRole);
  if (!actor || !target) return false;
  if (actor === "owner") return true;
  if (actor === "admin") {
    const targetRank =
      ROLE_HIERARCHY_RANK[target as keyof typeof ROLE_HIERARCHY_RANK] ?? 0;
    return targetRank < ROLE_HIERARCHY_RANK.admin;
  }
  return false;
}

export function hasRequiredRole(userRole: unknown, allowedRoles: readonly string[]): boolean {
  if (!userRole || !allowedRoles || allowedRoles.length === 0) return false;
  const role = normalizeBackendRole(userRole);
  const normalizedAllowed = allowedRoles.map((r) => normalizeBackendRole(r));

  if (role === "owner") return true;
  if (role === "admin") {
    return normalizedAllowed.some((r) =>
      ["admin", "manager", "cashier", "kitchen", "waiter", "delivery", "data_user"].includes(r)
    );
  }
  if (role === "manager") {
    return normalizedAllowed.some((r) =>
      ["manager", "cashier", "kitchen", "waiter", "delivery", "data_user"].includes(r)
    );
  }
  return normalizedAllowed.includes(role);
}

export const CASHIER_18_TOGGLES = [
  "cashier.pos_billing",
  "cashier.hold_orders",
  "cashier.kot_print",
  "cashier.online_orders",
  "cashier.tables",
  "cashier.delivery_dispatch",
  "cashier.daily_data_only",
  "cashier.full_sales",
  "cashier.item_report",
  "cashier.show_total_sales",
  "cashier.shift_management",
  "cashier.stock_view",
  "cashier.stock_in_out",
  "cashier.void_discount",
  "cashier.refund_closed",
  "cashier.reprint_bill",
  "cashier.edit_item_price",
  "cashier.customer_lookup",
] as const;
export type CashierToggleKey = (typeof CASHIER_18_TOGGLES)[number];

export const LOCKED_CASHIER_TOGGLES = ["cashier.pos_billing"] as const;

export interface ToggleDescriptor {
  key: string;
  label: string;
  hint?: string;
  locked?: boolean;
  group?: string;
}

export const CASHIER_TOGGLE_CATALOG: readonly ToggleDescriptor[] = Object.freeze([
  { key: "cashier.pos_billing", label: "POS Billing Workstation", hint: "Always ON — core menu grid, cart, settle & print station", locked: true, group: "Billing & Counter" },
  { key: "cashier.hold_orders", label: "Hold Bill (F1) & Recall", hint: "Pause unpaid bills to Hold queue and resume later", group: "Billing & Counter" },
  { key: "cashier.kot_print", label: "Send & Reprint KOT", hint: "Fire standalone Kitchen Order Tickets from POS counter", group: "Billing & Counter" },
  { key: "cashier.reprint_bill", label: "Reprint Past Customer Receipts", hint: "Allow reprinting closed bills (OFF prevents duplicate-bill fraud)", group: "Billing & Counter" },
  { key: "cashier.edit_item_price", label: "Custom Item Price Override", hint: "Allow editing unit price of cart items (OFF locks to menu master)", group: "Billing & Counter" },
  { key: "cashier.customer_lookup", label: "Customer Phone Auto-Fill", hint: "Auto-fill guest name/address by phone (CSV export always hidden)", group: "Billing & Counter" },
  { key: "cashier.online_orders", label: "Online Orders Queue & Alarm", hint: "View, accept/reject Website orders with audio chime", group: "Operations Tabs" },
  { key: "cashier.tables", label: "Dine-In Tables (1–19)", hint: "Floor plan view, load table rounds & settle bills", group: "Operations Tabs" },
  { key: "cashier.delivery_dispatch", label: "Delivery Dispatch & Rider COD", hint: "Assign riders and confirm COD cash handovers", group: "Operations Tabs" },
  { key: "cashier.daily_data_only", label: "Today's Shift Summary (Daily Only)", hint: "Show only today's IST Cash/UPI/Card totals & expected drawer cash", group: "Sales & Shifts" },
  { key: "cashier.full_sales", label: "Historical Sales & Past Reports", hint: "View past dates within allowed day limit (OFF locks cashier to today only)", group: "Sales & Shifts" },
  { key: "cashier.item_report", label: "Daily Category-Wise Item Report", hint: "Night closing item quantity & category breakdown sheet (print/copy)", group: "Sales & Shifts" },
  { key: "cashier.show_total_sales", label: "Show Total Sales Amount (₹)", hint: "OFF hides revenue/cash/UPI ₹ totals on Cashier while keeping counts & qty visible", group: "Sales & Shifts" },
  { key: "cashier.shift_management", label: "Open / Close Cash Shift", hint: "Manage cash drawer float open/close (OFF restricts to Manager/Admin)", group: "Sales & Shifts" },
  { key: "cashier.stock_view", label: "Godown Stock Quick View (Read-Only)", hint: "See current quantities & Low-Stock badges (cost/profit hidden)", group: "Inventory & Security" },
  { key: "cashier.stock_in_out", label: "Stock-In / Stock-Out Entry", hint: "Record quick +In / −Out stock entries (triggers Low-Stock Email alerts)", group: "Inventory & Security" },
  { key: "cashier.void_discount", label: "Apply Manual Discount / Void Bill", hint: "OFF requires 4-digit Manager PIN to apply manual discounts or void", group: "Inventory & Security" },
  { key: "cashier.refund_closed", label: "Cancel / Refund Closed Paid Bill", hint: "OFF strictly locks paid bills behind Manager PIN + reason", group: "Inventory & Security" },
]);

const ADMIN_CASHIER_FULL_TOGGLES: Record<string, boolean> = {
  "admin.full_control": true,
  "cashier.pos_billing": true,
  "cashier.hold_orders": true,
  "cashier.kot_print": true,
  "cashier.online_orders": true,
  "cashier.tables": true,
  "cashier.delivery_dispatch": true,
  "cashier.daily_data_only": false,
  "cashier.full_sales": true,
  "cashier.item_report": true,
  "cashier.show_total_sales": true,
  "cashier.shift_management": true,
  "cashier.stock_view": true,
  "cashier.stock_in_out": true,
  "cashier.void_discount": true,
  "cashier.refund_closed": true,
  "cashier.reprint_bill": true,
  "cashier.edit_item_price": true,
  "cashier.customer_lookup": true,
};

export const DEFAULT_ROLE_SECTION_TOGGLES: Readonly<Record<StaffRole, Record<string, boolean>>> = {
  owner: { ...ADMIN_CASHIER_FULL_TOGGLES },
  admin: { ...ADMIN_CASHIER_FULL_TOGGLES },
  manager: { ...ADMIN_CASHIER_FULL_TOGGLES },
  cashier: {
    "cashier.pos_billing": true,
    "cashier.hold_orders": true,
    "cashier.kot_print": true,
    "cashier.online_orders": true,
    "cashier.tables": true,
    "cashier.delivery_dispatch": true,
    "cashier.daily_data_only": true,
    "cashier.full_sales": false,
    "cashier.item_report": true,
    "cashier.show_total_sales": true,
    "cashier.shift_management": true,
    "cashier.stock_view": true,
    "cashier.stock_in_out": false,
    "cashier.void_discount": false,
    "cashier.refund_closed": false,
    "cashier.reprint_bill": true,
    "cashier.edit_item_price": false,
    "cashier.customer_lookup": true,
  },
  waiter: {
    "waiter.floor_plan": true,
    "waiter.take_order": true,
    "waiter.alerts": true,
    "waiter.bill_request": true,
    "waiter.table_transfer": false,
  },
  delivery: {
    "delivery.order_queue": true,
    "delivery.live_map": true,
    "delivery.payment_collect": true,
    "delivery.history_handover": true,
  },
  kitchen: {
    "kitchen.kds_queue": true,
    "kitchen.oos_toggle": false,
  },
  data_user: {
    "data_user.inventory": true,
    "data_user.menu_edit": true,
    "data_user.finance": false,
  },
};

export interface CashierGuardrails {
  max_discount_pct: number;
  require_pin_for_void_refund: boolean;
  sales_days_limit: number;
}

export const DEFAULT_CASHIER_GUARDRAILS: Readonly<CashierGuardrails> = Object.freeze({
  max_discount_pct: 0,
  require_pin_for_void_refund: true,
  sales_days_limit: 1,
});

export function clampDiscountPct(value: unknown, fallback = 0): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n * 100) / 100));
}

export function clampSalesDaysLimit(value: unknown, fallback = 1): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  if (n <= 0) return 0;
  return Math.min(365, n);
}

export function resolveEffectiveSectionToggles(
  role: unknown,
  roleToggles: Record<string, boolean | number> = {},
  userOverrides: Record<string, boolean | number> = {}
): Record<string, boolean | number> {
  const normRole = normalizeBackendRole(role);
  const defaults =
    (STAFF_ROLES as readonly string[]).includes(normRole)
      ? DEFAULT_ROLE_SECTION_TOGGLES[normRole as StaffRole]
      : {};
  const merged: Record<string, boolean | number> = {
    ...defaults,
    ...(roleToggles && typeof roleToggles === "object" ? roleToggles : {}),
    ...(userOverrides && typeof userOverrides === "object" ? userOverrides : {}),
  };

  if (["owner", "admin", "manager", "cashier"].includes(normRole)) {
    merged["cashier.pos_billing"] = true;
  }
  return merged;
}

export function resolveCashierGuardrails(
  role: unknown,
  posPermissions: Record<string, unknown> = {},
  roleToggles: Record<string, unknown> = {},
  userOverrides: Record<string, unknown> = {}
): CashierGuardrails {
  const normRole = normalizeBackendRole(role);
  if (["owner", "admin", "manager"].includes(normRole)) {
    return {
      max_discount_pct: 100,
      require_pin_for_void_refund: false,
      sales_days_limit: 0,
    };
  }

  let maxDisc = DEFAULT_CASHIER_GUARDRAILS.max_discount_pct;
  let requirePin = DEFAULT_CASHIER_GUARDRAILS.require_pin_for_void_refund;
  let salesDaysLimit = DEFAULT_CASHIER_GUARDRAILS.sales_days_limit;

  const sources = [roleToggles, posPermissions, userOverrides];
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    const rawMax = src["max_discount_pct"] ?? src["cashier.max_discount_pct"];
    if (rawMax !== undefined && rawMax !== null && rawMax !== "") {
      maxDisc = clampDiscountPct(rawMax, maxDisc);
    }
    if (typeof src["require_pin_for_void_refund"] === "boolean") {
      requirePin = src["require_pin_for_void_refund"];
    } else if (typeof src["cashier.require_pin_for_void_refund"] === "boolean") {
      requirePin = src["cashier.require_pin_for_void_refund"];
    }
    const rawDays = src["sales_days_limit"] ?? src["cashier.sales_days_limit"];
    if (rawDays !== undefined && rawDays !== null && rawDays !== "") {
      salesDaysLimit = clampSalesDaysLimit(rawDays, salesDaysLimit);
    }
  }

  return {
    max_discount_pct: maxDisc,
    require_pin_for_void_refund: requirePin,
    sales_days_limit: salesDaysLimit,
  };
}

/** Phase-2 Feature Gate: Kitchen KDS & Waiter portals remain disabled in Phase 1. */
export const PHASE2_KITCHEN_WAITER_ENABLED = false as const;

export const TABLE_COUNT = 19;

/** GST & Indian Regulatory Constants (Rule 46 / Restaurant Service SAC 996331) */
export const SAC_RESTAURANT_SERVICE = "996331" as const;
export const GST_RATE_PCT = 5 as const;
export const CGST_RATE_PCT = 2.5 as const;
export const SGST_RATE_PCT = 2.5 as const;

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const FSSAI_REGEX = /^[0-9]{14}$/;
export const UTR_12_DIGIT_REGEX = /^[0-9]{12}$/;

/** Canonical Order Sources */
export const ORDER_SOURCES = Object.freeze({
  WEBSITE_DELIVERY: "website_delivery",
  WEBSITE_PICKUP: "website_pickup",
  TABLE_QR: "table_qr",
  POS_DINE_IN: "pos_dine_in",
  POS_TAKEAWAY: "pos_takeaway",
  POS_DELIVERY: "pos_delivery",
  UNKNOWN: "unknown",
} as const);
export type OrderSource = (typeof ORDER_SOURCES)[keyof typeof ORDER_SOURCES];

export const SOURCE_LABELS: Readonly<Record<OrderSource, string>> = Object.freeze({
  website_delivery: "Website Delivery",
  website_pickup: "Website Pickup",
  table_qr: "Table QR",
  pos_dine_in: "POS Dine-in",
  pos_takeaway: "POS Takeaway",
  pos_delivery: "POS Delivery",
  unknown: "Unknown Source",
});

export interface SourceBadge {
  label: string;
  icon: string;
  color: string;
  bg: string;
  border: string;
}

export const SOURCE_BADGES: Readonly<Record<OrderSource, SourceBadge>> = Object.freeze({
  website_delivery: { label: "Website Delivery", icon: "🚗", color: "#059669", bg: "#ecfdf5", border: "#a7f3d0" },
  website_pickup: { label: "Website Pickup", icon: "🥡", color: "#4f46e5", bg: "#eef2ff", border: "#c7d2fe" },
  table_qr: { label: "Table QR", icon: "🍽️", color: "#d97706", bg: "#fffbeb", border: "#fde68a" },
  pos_dine_in: { label: "POS Dine-in", icon: "🏪", color: "#2563eb", bg: "#eff6ff", border: "#bfdbfe" },
  pos_takeaway: { label: "POS Takeaway", icon: "🛍️", color: "#7c3aed", bg: "#f5f3ff", border: "#ddd6fe" },
  pos_delivery: { label: "POS Delivery", icon: "🛵", color: "#0891b2", bg: "#ecfeff", border: "#a5f3fc" },
  unknown: { label: "Unknown", icon: "❓", color: "#6b7280", bg: "#f3f4f6", border: "#e5e7eb" },
});
