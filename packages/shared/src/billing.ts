/**
 * @limra/shared — Canonical Billing, GST (Rule 46 / SAC 996331),
 * State Machine Transitions, FY Invoice Numbering & Order Source Engine
 */

import {
  CANONICAL_ORDER_STATUSES,
  CGST_RATE_PCT,
  FSSAI_REGEX,
  GSTIN_REGEX,
  ORDER_SOURCES,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
  type CanonicalOrderStatus,
  type OrderSource,
} from "./enums.js";

/** Helper: round to 2 decimal places (paise precision) */
export function round2(num: unknown): number {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return 0;
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

/** Helper: safe numeric parsing */
export function safeNum(val: unknown, fallback = 0): number {
  if (val === null || val === undefined || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/** Helper: format rupee with 2 decimal places (e.g. ₹25.00, ₹4.25) */
export function formatRupee(amount: unknown): string {
  const num = Number(amount) || 0;
  return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Helper: format bill amount to whole rupees with .00 (e.g. ₹25.50 -> ₹25.00) */
export function formatBillAmount(amount: unknown): string {
  const num = Math.floor(Math.max(0, Number(amount) || 0));
  return "₹" + num.toLocaleString("en-IN") + ".00";
}

export interface NotesBillingMetadata {
  discountPct: number;
  discountAmt: number;
  couponCode: string | null;
  deliveryFee: number;
  cgstRate: number | null;
  sgstRate: number | null;
  isInterstate: boolean;
  paymentMethod: string | null;
  paymentStatus: string | null;
  tableRound: number | null;
}

/**
 * Parse billing metadata embedded within order notes.
 */
export function parseNotesBillingMetadata(notes: unknown): NotesBillingMetadata {
  const raw = String(notes || "");
  const result: NotesBillingMetadata = {
    discountPct: 0,
    discountAmt: 0,
    couponCode: null,
    deliveryFee: 0,
    cgstRate: null,
    sgstRate: null,
    isInterstate: false,
    paymentMethod: null,
    paymentStatus: null,
    tableRound: null,
  };

  const discPctMatch = raw.match(/\[(?:DISCOUNT_PCT|DISCOUNT):\s*([^\]|%]+)%?\]/i);
  if (discPctMatch?.[1]) {
    const p = parseFloat(discPctMatch[1]);
    if (!Number.isNaN(p) && p >= 0) result.discountPct = p;
  }

  const discAmtMatch = raw.match(/\[DISCOUNT_AMT:\s*([^\]|]+)\]/i);
  if (discAmtMatch?.[1]) {
    const a = parseFloat(discAmtMatch[1]);
    if (!Number.isNaN(a) && a >= 0) result.discountAmt = a;
  }

  const couponMatch = raw.match(/\[COUPON:\s*([^\]|]+)\]/i);
  if (couponMatch?.[1]) {
    result.couponCode = couponMatch[1].trim();
  }

  const feeMatch = raw.match(/\[(?:DELIVERY_FEE|DELIVERY_CHARGE):\s*([^\]|]+)\]/i);
  if (feeMatch?.[1]) {
    const f = parseFloat(feeMatch[1]);
    if (!Number.isNaN(f) && f >= 0) result.deliveryFee = f;
  } else {
    const plainFeeMatch = raw.match(/Delivery\s+(?:charge|fee):\s*₹?\s*([0-9.]+)/i);
    if (plainFeeMatch?.[1]) {
      const f = parseFloat(plainFeeMatch[1]);
      if (!Number.isNaN(f) && f >= 0) result.deliveryFee = f;
    }
  }

  const cgstMatch = raw.match(/\[CGST:\s*([^\]|%]+)%?\]/i);
  if (cgstMatch?.[1]) {
    const c = parseFloat(cgstMatch[1]);
    if (!Number.isNaN(c) && c >= 0) result.cgstRate = c;
  }

  const sgstMatch = raw.match(/\[SGST:\s*([^\]|%]+)%?\]/i);
  if (sgstMatch?.[1]) {
    const s = parseFloat(sgstMatch[1]);
    if (!Number.isNaN(s) && s >= 0) result.sgstRate = s;
  }

  if (/\[IGST:\s*([^\]|%]+)%?\]/i.test(raw)) {
    result.isInterstate = true;
  }

  const payMethodMatch = raw.match(/\[PAYMENT:\s*([^\]|]+)\]/i);
  if (payMethodMatch?.[1]) {
    result.paymentMethod = payMethodMatch[1].trim();
  }

  const payStatusMatch = raw.match(/\[PAYMENT_STATUS:\s*([^\]|]+)\]/i);
  if (payStatusMatch?.[1]) {
    result.paymentStatus = payStatusMatch[1].trim().toLowerCase();
  }

  const roundMatch = raw.match(/\[ROUND:\s*(\d+)\]/i);
  if (roundMatch?.[1]) {
    result.tableRound = parseInt(roundMatch[1], 10);
  }

  return result;
}

export interface FormatNotesBillingParams {
  discountPct?: number;
  discountAmt?: number;
  couponCode?: string | null;
  deliveryFee?: number;
  cgstRate?: number;
  sgstRate?: number;
  isInterstate?: boolean;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  tableRound?: number | null;
}

/**
 * Format billing metadata tags into notes string.
 */
export function formatNotesBillingMetadata({
  discountPct = 0,
  discountAmt = 0,
  couponCode = null,
  deliveryFee = 0,
  cgstRate = CGST_RATE_PCT,
  sgstRate = SGST_RATE_PCT,
  isInterstate = false,
  paymentMethod = null,
  paymentStatus = null,
  tableRound = null,
}: FormatNotesBillingParams = {}): string {
  const tags: string[] = [];

  if (tableRound) tags.push(`[ROUND: ${tableRound}]`);
  if (couponCode) tags.push(`[COUPON: ${couponCode}]`);
  if (discountPct > 0) tags.push(`[DISCOUNT_PCT: ${discountPct}%]`);
  if (discountAmt > 0) tags.push(`[DISCOUNT_AMT: ${round2(discountAmt)}]`);
  if (deliveryFee > 0) tags.push(`[DELIVERY_FEE: ${round2(deliveryFee)}]`);

  if (isInterstate) {
    tags.push(`[IGST: ${round2(cgstRate + sgstRate)}%]`);
  } else {
    tags.push(`[CGST: ${round2(cgstRate)}%]`);
    tags.push(`[SGST: ${round2(sgstRate)}%]`);
  }

  if (paymentMethod) tags.push(`[PAYMENT: ${paymentMethod}]`);
  if (paymentStatus) tags.push(`[PAYMENT_STATUS: ${paymentStatus.toUpperCase()}]`);

  return tags.join(" ");
}

export interface BillingItemInput {
  name?: string;
  item_name?: string;
  price?: number | string;
  unit_price?: number | string;
  quantity?: number | string;
  qty?: number | string;
  gst_applicable?: boolean;
  notes?: string | null;
}

export interface BillingCouponInput {
  code?: string;
  discount_pct?: number;
  min_bill?: number;
  max_discount?: number | null;
}

export interface CalculateOrderBillingParams {
  items?: readonly BillingItemInput[];
  deliveryFee?: number;
  coupon?: BillingCouponInput | null;
  discountPct?: number;
  discountAmt?: number;
  cgstRate?: number;
  sgstRate?: number;
  isInterstate?: boolean;
}

export interface NormalizedBillingItem {
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  gst_applicable: boolean;
}

export interface OrderBillingResult {
  items: NormalizedBillingItem[];
  itemCount: number;
  sacCode: string;
  subtotal: number;
  taxableSubtotal: number;
  nonTaxableSubtotal: number;
  discountPct: number;
  discountAmt: number;
  discountAmount: number;
  taxableDiscountAmt: number;
  nonTaxableDiscountAmt: number;
  taxableValue: number;
  taxableAmount: number;
  nonTaxableValue: number;
  nonTaxableAmount: number;
  cgstRate: number;
  cgstAmt: number;
  cgstAmount: number;
  sgstRate: number;
  sgstAmt: number;
  sgstAmount: number;
  igstRate: number;
  igstAmt: number;
  igstAmount: number;
  totalGstRate: number;
  totalGst: number;
  deliveryFee: number;
  grandTotal: number;
  unroundedGrandTotal: number;
  roundedGrandTotal: number;
  roundOff: number;
  isInterstate: boolean;
}

/**
 * Authoritative Order Billing & Tax Calculation Engine (SAC 996331, 5% = 2.5% CGST + 2.5% SGST,
 * Section 15(3) proportional discount allocation).
 */
export function calculateOrderBilling({
  items = [],
  deliveryFee = 0,
  coupon = null,
  discountPct = 0,
  discountAmt = 0,
  cgstRate = CGST_RATE_PCT,
  sgstRate = SGST_RATE_PCT,
  isInterstate = false,
}: CalculateOrderBillingParams = {}): OrderBillingResult {
  let subtotal = 0;
  let taxableSubtotal = 0;
  let nonTaxableSubtotal = 0;

  const normalizedItems: NormalizedBillingItem[] = (items || []).map((item) => {
    const rawQty = parseFloat(String(item.quantity ?? item.qty ?? ""));
    const qty =
      Number.isFinite(rawQty) && rawQty > 0
        ? Math.max(0.001, Math.round(rawQty * 1000) / 1000)
        : 1;
    const price = Math.max(0, safeNum(item.price ?? item.unit_price, 0));
    const lineTotal = round2(qty * price);

    const isTaxable =
      item.gst_applicable !== false &&
      !(typeof item.notes === "string" && item.notes.includes("[NO_GST]"));

    subtotal = round2(subtotal + lineTotal);
    if (isTaxable) {
      taxableSubtotal = round2(taxableSubtotal + lineTotal);
    } else {
      nonTaxableSubtotal = round2(nonTaxableSubtotal + lineTotal);
    }

    return {
      name: String(item.name || item.item_name || "Item"),
      quantity: qty,
      unit_price: price,
      line_total: lineTotal,
      gst_applicable: isTaxable,
    };
  });

  let finalDiscountAmt = 0;
  let effectiveDiscountPct = 0;

  if (coupon && typeof coupon === "object") {
    const minBill = safeNum(coupon.min_bill, 0);
    const pct = safeNum(coupon.discount_pct, 0);
    if (subtotal >= minBill && pct > 0) {
      effectiveDiscountPct = pct;
      finalDiscountAmt = round2(subtotal * (pct / 100));
      if (coupon.max_discount && finalDiscountAmt > coupon.max_discount) {
        finalDiscountAmt = round2(coupon.max_discount);
      }
    }
  } else if (discountAmt > 0) {
    finalDiscountAmt = round2(discountAmt);
    effectiveDiscountPct = subtotal > 0 ? round2((discountAmt / subtotal) * 100) : 0;
  } else if (discountPct > 0) {
    effectiveDiscountPct = discountPct;
    finalDiscountAmt = round2(subtotal * (discountPct / 100));
  }

  finalDiscountAmt = Math.min(subtotal, Math.max(0, finalDiscountAmt));

  let taxableDiscountAmt = 0;
  let nonTaxableDiscountAmt = 0;

  if (subtotal > 0 && finalDiscountAmt > 0) {
    taxableDiscountAmt = round2(finalDiscountAmt * (taxableSubtotal / subtotal));
    nonTaxableDiscountAmt = round2(finalDiscountAmt - taxableDiscountAmt);
  }

  const netTaxableValue = round2(Math.max(0, taxableSubtotal - taxableDiscountAmt));
  const netNonTaxableValue = round2(Math.max(0, nonTaxableSubtotal - nonTaxableDiscountAmt));

  const cleanCgstRate = Math.max(0, safeNum(cgstRate, CGST_RATE_PCT));
  const cleanSgstRate = Math.max(0, safeNum(sgstRate, SGST_RATE_PCT));
  const totalGstRate = round2(cleanCgstRate + cleanSgstRate);

  let cgstAmt = 0;
  let sgstAmt = 0;
  let igstAmt = 0;
  let totalGst = 0;

  if (netTaxableValue > 0) {
    if (isInterstate) {
      igstAmt = round2(netTaxableValue * (totalGstRate / 100));
      totalGst = igstAmt;
    } else {
      cgstAmt = round2(netTaxableValue * (cleanCgstRate / 100));
      sgstAmt = round2(netTaxableValue * (cleanSgstRate / 100));
      totalGst = round2(cgstAmt + sgstAmt);
    }
  }

  const cleanDeliveryFee = round2(Math.max(0, safeNum(deliveryFee, 0)));
  const unroundedGrandTotal = round2(
    subtotal - finalDiscountAmt + totalGst + cleanDeliveryFee
  );
  const roundedGrandTotal = Math.floor(Math.max(0, unroundedGrandTotal));
  const roundOff = round2(roundedGrandTotal - unroundedGrandTotal);

  return {
    items: normalizedItems,
    itemCount: Math.round(normalizedItems.reduce((acc, i) => acc + i.quantity, 0) * 1000) / 1000,
    sacCode: SAC_RESTAURANT_SERVICE,
    subtotal,
    taxableSubtotal,
    nonTaxableSubtotal,
    discountPct: effectiveDiscountPct,
    discountAmt: finalDiscountAmt,
    discountAmount: finalDiscountAmt,
    taxableDiscountAmt,
    nonTaxableDiscountAmt,
    taxableValue: netTaxableValue,
    taxableAmount: netTaxableValue,
    nonTaxableValue: netNonTaxableValue,
    nonTaxableAmount: netNonTaxableValue,
    cgstRate: isInterstate ? 0 : cleanCgstRate,
    cgstAmt,
    cgstAmount: cgstAmt,
    sgstRate: isInterstate ? 0 : cleanSgstRate,
    sgstAmt,
    sgstAmount: sgstAmt,
    igstRate: isInterstate ? totalGstRate : 0,
    igstAmt,
    igstAmount: igstAmt,
    totalGstRate,
    totalGst,
    deliveryFee: cleanDeliveryFee,
    grandTotal: roundedGrandTotal,
    unroundedGrandTotal,
    roundedGrandTotal,
    roundOff,
    isInterstate,
  };
}

/**
 * Validate payment status transitions:
 * - unpaid -> paid, failed
 * - failed -> unpaid, paid
 * - paid -> refunded
 * - refunded -> terminal
 */
export function isValidPaymentTransition(currentStatus: unknown, targetStatus: unknown): boolean {
  const curr = String(currentStatus || "unpaid").toLowerCase().trim();
  const tgt = String(targetStatus || "unpaid").toLowerCase().trim();

  if (curr === tgt) return true;
  if (curr === "refunded") return false;
  if (curr === "paid") return tgt === "refunded";
  if (curr === "unpaid") return tgt === "paid" || tgt === "failed";
  if (curr === "failed") return tgt === "unpaid" || tgt === "paid";
  return false;
}

/**
 * Validate order fulfillment status transitions.
 */
export function isValidFulfillmentTransition(
  currentStatus: unknown,
  targetStatus: unknown,
  role = "staff"
): boolean {
  const curr = String(currentStatus || "pending").toLowerCase().trim();
  const tgt = String(targetStatus || "pending").toLowerCase().trim();

  if (curr === tgt) return true;
  if (curr === "cancelled") return false;

  if (curr === "delivered") {
    if (tgt === "cancelled") {
      return ["owner", "manager", "admin"].includes(role);
    }
    return false;
  }

  if (role === "kitchen" && !["preparing", "ready", "delivered"].includes(tgt)) {
    return false;
  }

  switch (curr) {
    case "pending":
      return ["confirmed", "preparing", "hold", "delivered", "cancelled"].includes(tgt);
    case "confirmed":
      return ["preparing", "hold", "ready", "delivered", "cancelled"].includes(tgt);
    case "preparing":
      return ["ready", "hold", "delivered", "cancelled"].includes(tgt);
    case "ready":
      return ["hold", "delivered", "cancelled"].includes(tgt);
    case "hold":
      return ["pending", "confirmed", "preparing", "ready", "delivered", "cancelled"].includes(tgt);
    default:
      return false;
  }
}

/**
 * Validate ticket status transitions:
 * - OPEN -> HOLD, BILLED, CLOSED, CANCELLED
 * - HOLD -> OPEN, BILLED, PAID, CLOSED, CANCELLED
 * - BILLED -> PAID, CLOSED, OPEN
 * - PAID -> CLOSED
 * - CLOSED / CANCELLED -> terminal
 */
export function isValidTicketTransition(currentStatus: unknown, targetStatus: unknown): boolean {
  const curr = String(currentStatus || "OPEN").toUpperCase().trim();
  const tgt = String(targetStatus || "OPEN").toUpperCase().trim();

  if (curr === tgt) return true;
  if (curr === "CLOSED" || curr === "CANCELLED") return false;

  switch (curr) {
    case "OPEN":
      return ["HOLD", "BILLED", "CLOSED", "CANCELLED"].includes(tgt);
    case "HOLD":
      return ["OPEN", "BILLED", "PAID", "CLOSED", "CANCELLED"].includes(tgt);
    case "BILLED":
      return ["PAID", "CLOSED", "OPEN"].includes(tgt);
    case "PAID":
      return ["CLOSED"].includes(tgt);
    default:
      return false;
  }
}

export function normalizeOrderStatus(
  status: unknown,
  fallback: CanonicalOrderStatus = "pending"
): CanonicalOrderStatus {
  const s = String(status || "").toLowerCase().trim();
  if (!s) return fallback;
  if ((CANONICAL_ORDER_STATUSES as readonly string[]).includes(s)) {
    return s as CanonicalOrderStatus;
  }
  if (s === "placed" || s === "new") return "pending";
  if (s === "accepted" || s === "approved") return "confirmed";
  if (s === "cooking" || s === "in_kitchen" || s === "making") return "preparing";
  if (s === "out_for_delivery" || s === "out for delivery" || s === "on_the_way" || s === "dispatched") {
    return "ready";
  }
  if (s === "completed" || s === "closed" || s === "settled") return "delivered";
  if (s === "rejected" || s === "void" || s === "voided") return "cancelled";
  if (s === "held" || s === "on_hold") return "hold";
  return fallback;
}

/**
 * Computes the Indian Financial Year code (`YY-YY`, e.g. `'26-27'`) in `Asia/Kolkata`
 * (April 1 through March 31).
 */
export function getIndianFinancialYearCode(date: Date | string = new Date()): string {
  const d = date instanceof Date ? date : new Date(date);
  const ts = d.getTime();
  if (!Number.isFinite(ts)) {
    throw new RangeError("Invalid date provided to getIndianFinancialYearCode");
  }

  // Asia/Kolkata is fixed UTC+05:30 (no DST)
  const istMs = ts + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1; // 1..12

  const fyStart = month >= 4 ? year : year - 1;
  const fyEnd = fyStart + 1;
  const s2 = String(fyStart % 100).padStart(2, "0");
  const e2 = String(fyEnd % 100).padStart(2, "0");
  return `${s2}-${e2}`;
}

/**
 * Formats a Rule 46 sequential FY invoice number, e.g. `LIM/26-27/0001`.
 */
export function formatFyInvoiceNumber(seq: number, date: Date | string = new Date()): string {
  const fy = getIndianFinancialYearCode(date);
  const cleanSeq = Math.max(1, Math.floor(Number.isFinite(seq) ? seq : 1));
  return `LIM/${fy}/${String(cleanSeq).padStart(4, "0")}`;
}

/** Validates a 15-character Indian GSTIN. */
export function validateGstin(val: string): boolean {
  return GSTIN_REGEX.test(String(val ?? "").trim());
}

/** Validates a 14-digit Indian FSSAI license number. */
export function validateFssai(val: string): boolean {
  return FSSAI_REGEX.test(String(val ?? "").trim());
}

/** Valid order status transitions map */
export const VALID_ORDER_STATUS_TRANSITIONS: Readonly<Record<CanonicalOrderStatus, readonly CanonicalOrderStatus[]>> =
  Object.freeze({
    pending: ["confirmed", "cancelled"],
    confirmed: ["preparing", "ready", "delivered", "cancelled"],
    preparing: ["ready", "delivered", "cancelled"],
    ready: ["delivered", "cancelled"],
    hold: ["confirmed", "cancelled"],
    delivered: [],
    cancelled: [],
  });

export function canTransitionOrderStatus(currentStatus: string, nextStatus: string): boolean {
  if (!currentStatus || !nextStatus) return false;
  if (currentStatus === nextStatus) return true;
  const allowed = VALID_ORDER_STATUS_TRANSITIONS[currentStatus as CanonicalOrderStatus];
  return Array.isArray(allowed) && (allowed as readonly string[]).includes(nextStatus);
}

export interface OrderSourceInput {
  id?: string | number | null;
  order_number?: string | number | null;
  order_type?: string | null;
  table_number?: number | string | null;
  table_zone?: string | null;
  notes?: string | null;
  idempotency_key?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  location_verified?: boolean | null;
  user_id?: string | null;
  delivery_notes?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  parent_order_id?: string | null;
  consolidated_into_order_id?: string | null;
}

export interface OrderSourceOptions {
  cashierCreatedOrderIds?: Set<string>;
}

/**
 * Authoritatively determines the operational source of an order.
 */
export function getOrderSource(
  order: OrderSourceInput | null | undefined,
  options: OrderSourceOptions = {}
): OrderSource {
  if (!order || typeof order !== "object") {
    return ORDER_SOURCES.UNKNOWN;
  }

  const notes = String(order.notes || "").trim();
  const orderType = String(order.order_type || "").toLowerCase().trim();
  const idempotencyKey = String(order.idempotency_key || "").trim();
  const tableMatch = notes.match(/\[TABLE:\s*([^\]|]+)\]/i);
  const tableNum =
    order.table_number !== null && order.table_number !== undefined
      ? Number(order.table_number)
      : tableMatch?.[1]
        ? Number(tableMatch[1].replace(/\D/g, ""))
        : null;
  const isTableType =
    orderType === "table" ||
    orderType === "dine_in" ||
    (tableNum !== null && !Number.isNaN(tableNum) && tableNum > 0);

  const cashierIds = options.cashierCreatedOrderIds;
  const isCashierSessionOrder = Boolean(
    cashierIds &&
      ((order.id && cashierIds.has(String(order.id))) ||
        (order.order_number && cashierIds.has(String(order.order_number))))
  );

  const isPosIdempotency =
    idempotencyKey.startsWith("pos_create_") || idempotencyKey.startsWith("adm_");

  const sourceTagMatch = notes.match(/\[SOURCE:\s*([a-z_]+)\]/i);
  if (sourceTagMatch?.[1]) {
    const rawTag = sourceTagMatch[1].toLowerCase().trim();
    if (rawTag === "pos") {
      if (isTableType) return ORDER_SOURCES.POS_DINE_IN;
      if (orderType === "delivery" || notes.includes("[DELIVERY]")) return ORDER_SOURCES.POS_DELIVERY;
      return ORDER_SOURCES.POS_TAKEAWAY;
    }
    if (rawTag === "table_qr") {
      return ORDER_SOURCES.TABLE_QR;
    }
    if (rawTag === "website") {
      if (orderType === "delivery" || notes.includes("[DELIVERY]")) return ORDER_SOURCES.WEBSITE_DELIVERY;
      return ORDER_SOURCES.WEBSITE_PICKUP;
    }
  }

  const hasExplicitPosMarkers =
    /\[WAITER:\s*[^\]]+\]/i.test(notes) ||
    notes.includes("[HOLD_ORDER]") ||
    notes.includes("[BILLED_UNPAID]") ||
    notes.includes("[FINAL_BILL]") ||
    /\[DELIVERY\]\s*Place:/i.test(notes) ||
    idempotencyKey.startsWith("pos_hold_") ||
    idempotencyKey.startsWith("pos_bill_") ||
    idempotencyKey.startsWith("pos_kot_");

  if (isCashierSessionOrder || isPosIdempotency || hasExplicitPosMarkers) {
    if (isTableType) return ORDER_SOURCES.POS_DINE_IN;
    if (orderType === "delivery" || notes.includes("[DELIVERY]")) return ORDER_SOURCES.POS_DELIVERY;
    return ORDER_SOURCES.POS_TAKEAWAY;
  }

  const hasRoundTag = /\[ROUND:\s*\d+\]/i.test(notes);
  const hasParentTag = /\[PARENT_ORDER_ID:\s*([^\]|]+)\]/i.test(notes);
  const isTableQrIdempotency =
    idempotencyKey.startsWith("table_") || idempotencyKey.startsWith("tbl_");

  if (isTableType && (hasRoundTag || hasParentTag || isTableQrIdempotency)) {
    return ORDER_SOURCES.TABLE_QR;
  }

  if (isTableType) {
    return ORDER_SOURCES.POS_DINE_IN;
  }

  const isDeliveryType = orderType === "delivery" || notes.includes("[DELIVERY]");
  if (isDeliveryType) {
    if (/\[DELIVERY\]\s*Place:/i.test(notes)) {
      return ORDER_SOURCES.POS_DELIVERY;
    }

    const hasWebsiteArea = /Selected Area:/i.test(notes);
    const hasWebsiteDistance = /Distance:\s*[\d.]+\s*km/i.test(notes);
    const hasCoordinates =
      order.latitude !== null &&
      order.latitude !== undefined &&
      !Number.isNaN(Number(order.latitude)) &&
      order.longitude !== null &&
      order.longitude !== undefined &&
      !Number.isNaN(Number(order.longitude));
    const hasLocationVerified = order.location_verified === true;
    const hasCustomerEmail = /\[EMAIL:\s*[^\]|]+\]/i.test(notes);
    const hasRazorpayOnline = /\[PAYMENT:\s*Online\s*\(Razorpay\)/i.test(notes);
    const hasAuthUserId = Boolean(order.user_id && String(order.user_id).trim() !== "");
    const hasWebsiteDeliveryNotes = Boolean(
      order.delivery_notes && String(order.delivery_notes).trim() !== ""
    );

    if (
      hasWebsiteArea ||
      hasWebsiteDistance ||
      hasCoordinates ||
      hasLocationVerified ||
      hasCustomerEmail ||
      hasRazorpayOnline ||
      hasAuthUserId ||
      hasWebsiteDeliveryNotes
    ) {
      return ORDER_SOURCES.WEBSITE_DELIVERY;
    }

    return ORDER_SOURCES.POS_DELIVERY;
  }

  const isPickupType =
    orderType === "pickup" || orderType === "takeaway" || notes.includes("[SELF PICKUP]");
  if (isPickupType) {
    const hasBilledUnpaid = notes.includes("[BILLED_UNPAID]") || notes.includes("[FINAL_BILL]");
    const isWalkInName = (order.customer_name || "").trim().toLowerCase() === "walk-in guest";
    const isDefaultPhone = (order.customer_phone || "").trim() === "9999999999";

    if (hasBilledUnpaid || isWalkInName || isDefaultPhone || orderType === "takeaway") {
      return ORDER_SOURCES.POS_TAKEAWAY;
    }

    const hasCustomerEmail = /\[EMAIL:\s*[^\]|]+\]/i.test(notes);
    const hasRazorpayOnline = /\[PAYMENT:\s*Online\s*\(Razorpay\)/i.test(notes);
    const hasAuthUserId = Boolean(order.user_id && String(order.user_id).trim() !== "");
    const hasWebPaymentTag = /\[PAYMENT:\s*(Cash on Delivery|Pay at Restaurant|Card|Online|UPI)\s*-\s*(UNPAID|PAID)/i.test(
      notes
    );

    if (
      hasCustomerEmail ||
      hasRazorpayOnline ||
      hasAuthUserId ||
      (orderType === "pickup" && hasWebPaymentTag)
    ) {
      return ORDER_SOURCES.WEBSITE_PICKUP;
    }

    return ORDER_SOURCES.POS_TAKEAWAY;
  }

  return ORDER_SOURCES.UNKNOWN;
}

/**
 * Parses order source from either an Order record or a raw notes string.
 */
export function parseOrderSource(
  orderOrNotes: OrderSourceInput | string | null | undefined,
  options: OrderSourceOptions = {}
): OrderSource {
  if (typeof orderOrNotes === "string") {
    return getOrderSource({ notes: orderOrNotes }, options);
  }
  return getOrderSource(orderOrNotes, options);
}

/**
 * Formats canonical `[SOURCE: ...]` notes tag for order source tagging.
 */
export function formatOrderSourceTag(source: string): string {
  const s = String(source || "").toLowerCase().trim();
  if (!s || s === ORDER_SOURCES.UNKNOWN) return "";
  if (
    s === "pos" ||
    s === ORDER_SOURCES.POS_DINE_IN ||
    s === ORDER_SOURCES.POS_TAKEAWAY ||
    s === ORDER_SOURCES.POS_DELIVERY
  ) {
    return "[SOURCE: pos]";
  }
  if (s === "table_qr" || s === ORDER_SOURCES.TABLE_QR) {
    return "[SOURCE: table_qr]";
  }
  if (
    s === "website" ||
    s === ORDER_SOURCES.WEBSITE_DELIVERY ||
    s === ORDER_SOURCES.WEBSITE_PICKUP
  ) {
    return "[SOURCE: website]";
  }
  return `[SOURCE: ${s}]`;
}

export function isExternalOrder(
  order: OrderSourceInput | null | undefined,
  options: OrderSourceOptions = {}
): boolean {
  const source = getOrderSource(order, options);
  return (
    source === ORDER_SOURCES.WEBSITE_DELIVERY ||
    source === ORDER_SOURCES.WEBSITE_PICKUP ||
    source === ORDER_SOURCES.TABLE_QR
  );
}

export interface TableRoundInfo {
  isTableQr: boolean;
  isDineIn?: boolean;
  tableNumber: number | null;
  tableZone: string;
  roundNumber: number;
  parentOrderId: string | null;
  sessionId: string | null;
  isSubsequentRound: boolean;
  label: string;
}

export function getTableRoundInfo(
  order: OrderSourceInput | null | undefined,
  _allOrders: readonly OrderSourceInput[] = []
): TableRoundInfo {
  if (!order || typeof order !== "object") {
    return {
      isTableQr: false,
      tableNumber: null,
      tableZone: "indoor",
      roundNumber: 1,
      parentOrderId: null,
      sessionId: null,
      isSubsequentRound: false,
      label: "",
    };
  }

  const notes = String(order.notes || "").trim();
  const source = getOrderSource(order);
  const isTable = source === ORDER_SOURCES.TABLE_QR || source === ORDER_SOURCES.POS_DINE_IN;

  let tableNumber =
    order.table_number !== null && order.table_number !== undefined
      ? Number(order.table_number)
      : null;

  if (tableNumber === null) {
    const tableMatch = notes.match(/\[TABLE:\s*([^\]|]+)\]/i);
    if (tableMatch?.[1]) {
      tableNumber = parseInt(tableMatch[1].replace(/\D/g, ""), 10) || null;
    }
  }

  const tableZone =
    order.table_zone || (tableNumber !== null && tableNumber > 9 ? "outdoor" : "indoor");

  let roundNumber = 1;
  const roundMatch = notes.match(/\[ROUND:\s*(\d+)\]/i);
  if (roundMatch?.[1]) {
    roundNumber = parseInt(roundMatch[1], 10) || 1;
  }

  let parentOrderId: string | null = null;
  const parentMatch = notes.match(/\[PARENT_ORDER(?:_ID)?:\s*([^\]|]+)\]/i);
  if (parentMatch?.[1]) {
    parentOrderId = parentMatch[1].trim();
  } else if (order.parent_order_id) {
    parentOrderId = String(order.parent_order_id);
  } else if (order.consolidated_into_order_id) {
    parentOrderId = String(order.consolidated_into_order_id);
  }

  const sessionId = parentOrderId || String(order.id || "");
  const isSubsequentRound = roundNumber > 1 || Boolean(parentOrderId);
  const label =
    tableNumber !== null
      ? `Table ${tableNumber} · Round ${roundNumber}`
      : `Round ${roundNumber}`;

  return {
    isTableQr: source === ORDER_SOURCES.TABLE_QR,
    isDineIn: isTable,
    tableNumber,
    tableZone,
    roundNumber,
    parentOrderId,
    sessionId,
    isSubsequentRound,
    label,
  };
}

export interface OrderDisplayGroup {
  groupType: "unknown" | "table_session" | "standalone" | "pos";
  groupId: string;
  key: string;
  source: OrderSource;
  tableNumber?: number | null;
  tableZone?: string;
  roundNumber?: number;
  parentOrderId?: string | null;
  isParent?: boolean;
  orderType?: string | null;
}

export function getOrderDisplayGroup(
  order: OrderSourceInput | null | undefined,
  allOrders: readonly OrderSourceInput[] = []
): OrderDisplayGroup {
  if (!order || typeof order !== "object") {
    return {
      groupType: "unknown",
      groupId: "unknown",
      key: "unknown",
      source: ORDER_SOURCES.UNKNOWN,
    };
  }

  const source = getOrderSource(order);

  if (source === ORDER_SOURCES.TABLE_QR) {
    const roundInfo = getTableRoundInfo(order, allOrders);
    const sessionKey = roundInfo.sessionId || String(order.id || "");
    return {
      groupType: "table_session",
      groupId: sessionKey,
      key: `table_session_${sessionKey}`,
      tableNumber: roundInfo.tableNumber,
      tableZone: roundInfo.tableZone,
      roundNumber: roundInfo.roundNumber,
      parentOrderId: roundInfo.parentOrderId,
      isParent: !roundInfo.parentOrderId,
      source: ORDER_SOURCES.TABLE_QR,
    };
  }

  if (source === ORDER_SOURCES.WEBSITE_DELIVERY || source === ORDER_SOURCES.WEBSITE_PICKUP) {
    const orderKey = String(order.id || order.order_number || Math.random());
    return {
      groupType: "standalone",
      groupId: orderKey,
      key: `order_${orderKey}`,
      orderType: order.order_type ?? null,
      source,
    };
  }

  const posKey = String(order.id || order.order_number || Math.random());
  return {
    groupType: "pos",
    groupId: posKey,
    key: `pos_${posKey}`,
    source,
  };
}
