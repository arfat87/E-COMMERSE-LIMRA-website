/**
 * =============================================================================
 * LIMRA Dedicated Cashier Counter Portal (/cashier)
 * Implements LIMRA Master Architecture Pillar 2:
 *   - POS Billing Workstation (CORE · ALWAYS ON, F1 Hold, KOT, F2 Settle, Reload-safe draft)
 *   - Daily Sales Data Only (IST today only, Cash/UPI/Card/Expected Cash, no past/profit)
 *   - Full Historical & Profit Sales (7d / 30d / Custom + Admin Reports link)
 *   - Online Web-App Orders Intake (10s poll + WebAudio chime + Confirm/KOT + Cancel)
 *   - Dine-In Tables 1–19 (buildTableStates, load into POS, direct settle)
 *   - Delivery Dispatch & Rider COD Cash Handover (assign_partner + settle_handover)
 *   - Godown Stock Quick View (stock_items + record_stock_in / record_stock_out)
 *   - Manager 4-digit PIN Override Gate for Manual Discount & Void
 * =============================================================================
 */
import QRCode from 'qrcode';
import { LIMRA_LOGO_BASE64 } from '../lib/logo-data.js';
import { resolveApiUrl } from '../lib/api-base.js';
import {
  staffFetch as defaultStaffFetch,
  fetchDelivery as defaultFetchDelivery,
  deliveryAction as defaultDeliveryAction
} from '../lib/staff-api.js';
import {
  calculateOrderBilling,
  formatNotesBillingMetadata,
  parseNotesBillingMetadata,
  round2
} from '../lib/billing-engine.js';
import { buildEscPosBill, buildEscPosKOT } from '../lib/escpos.js';
import { printQueue } from '../lib/print-queue.js';
import {
  TABLE_COUNT,
  buildTableStates,
  mergeMenuWithOverrides,
  mapsLink
} from '../lib/portal-helpers.js';
import {
  menuItems,
  categoryImages,
  categoryLabels,
  categoryTabOrder,
  categoryEmojis
} from '../data/menu.js';

export const CASHIER_DRAFT_KEY = 'limra_pos_cart_draft';
export const CASHIER_AUTOPRINT_KEY = 'limra_cashier_autoprint';
export const CASHIER_HEARTBEAT_INTERVAL_MS = 60_000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 10000;
const FULL_ACCESS_ROLES = new Set(['owner', 'admin', 'manager']);

export const DEFAULT_CASHIER_TOGGLES = {
  'cashier.pos_billing': true,
  'cashier.hold_orders': true,
  'cashier.kot_print': true,
  'cashier.online_orders': true,
  'cashier.tables': true,
  'cashier.delivery_dispatch': true,
  'cashier.daily_data_only': true,
  'cashier.full_sales': false,
  'cashier.item_report': true,
  'cashier.show_total_sales': true,
  'cashier.shift_management': true,
  'cashier.stock_view': true,
  'cashier.stock_in_out': false,
  'cashier.void_discount': false,
  'cashier.refund_closed': false,
  'cashier.reprint_bill': true,
  'cashier.edit_item_price': false,
  'cashier.customer_lookup': true
};

export const DEFAULT_CASHIER_GUARDRAILS = {
  max_discount_pct: 0,
  require_pin_for_void_refund: true,
  sales_days_limit: 1
};

function clampPortalSalesDaysLimit(value, fallback = 1) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  if (n <= 0) return 0;
  return Math.min(365, n);
}

/**
 * Pure realtime merge helper: merges live `roles` & `admin_users` updates into
 * the Cashier session's effective toggles & guardrails while locking `cashier.pos_billing = true`.
 */
export function mergeLiveCashierAccess(currentMe = {}, { roleRow = null, staffRow = null } = {}) {
  const role = String(staffRow?.role || currentMe?.role || 'cashier').toLowerCase();
  const isPriv = FULL_ACCESS_ROLES.has(role);

  const prevToggles =
    currentMe?.sectionToggles && typeof currentMe.sectionToggles === 'object' ? currentMe.sectionToggles : {};
  const roleToggles =
    roleRow?.section_toggles && typeof roleRow.section_toggles === 'object' ? roleRow.section_toggles : null;
  const userOverrides =
    staffRow?.section_overrides && typeof staffRow.section_overrides === 'object'
      ? staffRow.section_overrides
      : currentMe?.sectionOverrides && typeof currentMe.sectionOverrides === 'object'
      ? currentMe.sectionOverrides
      : {};

  const mergedToggles = {
    ...DEFAULT_CASHIER_TOGGLES,
    ...prevToggles,
    ...(roleToggles || {}),
    ...userOverrides,
    'cashier.pos_billing': true
  };

  const posPermissions = {
    ...(currentMe?.posPermissions && typeof currentMe.posPermissions === 'object' ? currentMe.posPermissions : {}),
    ...(roleRow?.pos_permissions && typeof roleRow.pos_permissions === 'object' ? roleRow.pos_permissions : {})
  };

  const rawMax =
    userOverrides.max_discount_pct ??
    userOverrides['cashier.max_discount_pct'] ??
    posPermissions.max_discount_pct ??
    roleToggles?.max_discount_pct ??
    roleToggles?.['cashier.max_discount_pct'] ??
    currentMe?.cashierGuardrails?.max_discount_pct ??
    DEFAULT_CASHIER_GUARDRAILS.max_discount_pct;
  const maxPct = isPriv
    ? 100
    : Number.isFinite(Number(rawMax))
    ? Math.max(0, Math.min(100, Number(rawMax)))
    : 0;

  const rawReqPin =
    typeof userOverrides.require_pin_for_void_refund === 'boolean'
      ? userOverrides.require_pin_for_void_refund
      : typeof posPermissions.require_pin_for_void_refund === 'boolean'
      ? posPermissions.require_pin_for_void_refund
      : typeof currentMe?.cashierGuardrails?.require_pin_for_void_refund === 'boolean'
      ? currentMe.cashierGuardrails.require_pin_for_void_refund
      : DEFAULT_CASHIER_GUARDRAILS.require_pin_for_void_refund;

  const rawDaysLimit =
    userOverrides.sales_days_limit ??
    userOverrides['cashier.sales_days_limit'] ??
    posPermissions.sales_days_limit ??
    roleToggles?.sales_days_limit ??
    roleToggles?.['cashier.sales_days_limit'] ??
    currentMe?.cashierGuardrails?.sales_days_limit ??
    DEFAULT_CASHIER_GUARDRAILS.sales_days_limit;
  const salesDaysLimit = isPriv ? 0 : clampPortalSalesDaysLimit(rawDaysLimit, DEFAULT_CASHIER_GUARDRAILS.sales_days_limit);

  return {
    ...currentMe,
    role,
    posPermissions,
    sectionOverrides: userOverrides,
    sectionToggles: mergedToggles,
    cashierGuardrails: {
      max_discount_pct: maxPct,
      require_pin_for_void_refund: isPriv ? false : rawReqPin,
      sales_days_limit: salesDaysLimit
    }
  };
}

/**
 * Pure helper: computes normalized flexible discount (`%` or flat `₹`) capped safely at subtotal.
 * Converts flat rupee discounts (`₹2`, `₹5`, `₹25`) cleanly into equivalent `%` for Admin's
 * `max_discount_pct` / Manager 4-digit PIN guardrails while preserving exact `discountAmount`.
 */
export function computeFlexibleDiscountPct({ mode = 'pct', value = 0, subtotal = 0 } = {}) {
  const rawMode = String(mode || 'pct').toLowerCase().trim();
  const normMode = rawMode === 'flat' || rawMode === 'amt' || rawMode === 'rs' || rawMode === '₹' ? 'flat' : 'pct';
  const sub = Math.max(0, round2(Number(subtotal) || 0));
  const raw = Math.max(0, Number(value) || 0);

  if (normMode === 'flat') {
    const discountAmount = sub > 0 ? round2(Math.min(raw, sub)) : 0;
    const effectivePct = sub > 0 ? round2((discountAmount / sub) * 100) : 0;
    return {
      mode: 'flat',
      rawValue: raw,
      discountPct: 0,
      discountAmount,
      effectivePct
    };
  }

  const clampedPct = Math.min(100, round2(raw));
  const discountAmount = sub > 0 ? round2((sub * clampedPct) / 100) : 0;
  return {
    mode: 'pct',
    rawValue: clampedPct,
    discountPct: clampedPct,
    discountAmount,
    effectivePct: clampedPct
  };
}

function shiftIsoDateDays(yyyyMmDd, deltaDays) {
  const m = String(yyyyMmDd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return yyyyMmDd;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/**
 * Pure date-range clamp helper: enforces Admin's `sales_days_limit` guardrail
 * (0 = Unlimited/All Days, 1 = Today IST only, N = Last N IST days inclusive of todayIst).
 */
export function clampDateRangeToDayLimit(fromDate, toDate, daysLimit = 1, todayIst = getIstTodayBounds().istDateLabel) {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(todayIst || '')) ? String(todayIst) : getIstTodayBounds().istDateLabel;
  const limit = clampPortalSalesDaysLimit(daysLimit, 1);
  const minDate = limit === 0 ? null : limit === 1 ? today : shiftIsoDateDays(today, -(limit - 1));

  let clamped = false;
  let to = /^\d{4}-\d{2}-\d{2}$/.test(String(toDate || '')) ? String(toDate) : today;
  if (to > today) {
    to = today;
    clamped = true;
  }
  if (minDate && to < minDate) {
    to = minDate;
    clamped = true;
  }

  let from = /^\d{4}-\d{2}-\d{2}$/.test(String(fromDate || '')) ? String(fromDate) : (minDate || today);
  if (minDate && from < minDate) {
    from = minDate;
    clamped = true;
  }
  if (from > to) {
    from = to;
    clamped = true;
  }

  return { from, to, minDate, maxDate: today, daysLimit: limit, clamped };
}

function normalizeDishLookupName(name = '') {
  return String(name || '')
    .toLowerCase()
    .replace(/\s*\((half|full|regular|standard|half portion|regular \/ full|small|large)\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pure Category-Wise Daily Item Sales Report aggregator for Cashier night closing.
 * Excludes cancelled/voided/refunded orders; groups dishes by Menu Category.
 */
export function buildCategoryItemReport(
  orders = [],
  catalogItems = menuItems,
  labels = categoryLabels,
  tabOrder = categoryTabOrder
) {
  const byId = new Map();
  const byName = new Map();
  for (const item of Array.isArray(catalogItems) ? catalogItems : []) {
    if (!item) continue;
    if (item.id !== undefined && item.id !== null) byId.set(String(item.id), item);
    const norm = normalizeDishLookupName(item.name);
    if (norm && !byName.has(norm)) byName.set(norm, item);
  }

  const orderIndex = new Map();
  (Array.isArray(tabOrder) ? tabOrder : []).forEach((cat, idx) => orderIndex.set(String(cat).toLowerCase(), idx));

  const catMap = new Map();
  let totalQty = 0;
  let totalAmount = 0;
  let totalOrders = 0;
  let excludedOrders = 0;

  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o) continue;
    const status = String(o.status || '').toLowerCase();
    const ticket = String(o.ticket_status || '').toUpperCase();
    const payStatus = String(o.payment_status || 'unpaid').toLowerCase();
    const notes = String(o.notes || '');
    const isExcluded =
      status === 'cancelled' ||
      ticket === 'CANCELLED' ||
      payStatus === 'refunded' ||
      notes.includes('[VOIDED]');
    if (isExcluded) {
      excludedOrders += 1;
      continue;
    }

    totalOrders += 1;
    const items = Array.isArray(o.items) ? o.items : [];
    for (const it of items) {
      if (!it) continue;
      const qty = Math.max(0, Number(it.quantity ?? it.qty ?? 1) || 0);
      if (qty <= 0) continue;
      const rawName = String(it.item_name || it.name || 'Custom Item').trim() || 'Custom Item';
      const unitPrice = Number(it.unit_price ?? it.price ?? 0) || 0;
      const lineAmt =
        it.line_total !== undefined && it.line_total !== null && Number.isFinite(Number(it.line_total))
          ? Math.max(0, Number(it.line_total))
          : round2(unitPrice * qty);

      const matched =
        (it.menu_item_id !== undefined && it.menu_item_id !== null && byId.get(String(it.menu_item_id))) ||
        (it.id !== undefined && it.id !== null && byId.get(String(it.id))) ||
        byName.get(normalizeDishLookupName(rawName)) ||
        null;

      const rawCat = String(matched?.category || it.category || 'other').toLowerCase().trim() || 'other';
      const catId = rawCat === 'chinese-noodles' ? 'noodles' : rawCat;
      const catLabel =
        (labels && (labels[catId] || labels[rawCat])) ||
        (catId === 'combo' ? 'Combos & Deals' : catId === 'other' ? 'Other / Custom' : catId);

      if (!catMap.has(catId)) {
        catMap.set(catId, {
          id: catId,
          label: catLabel,
          totalQty: 0,
          totalAmount: 0,
          itemMap: new Map()
        });
      }
      const bucket = catMap.get(catId);
      bucket.totalQty = round2(bucket.totalQty + qty);
      bucket.totalAmount = round2(bucket.totalAmount + lineAmt);

      const dishKey = rawName.toLowerCase();
      if (!bucket.itemMap.has(dishKey)) {
        bucket.itemMap.set(dishKey, { name: rawName, qty: 0, amount: 0 });
      }
      const dish = bucket.itemMap.get(dishKey);
      dish.qty = round2(dish.qty + qty);
      dish.amount = round2(dish.amount + lineAmt);

      totalQty = round2(totalQty + qty);
      totalAmount = round2(totalAmount + lineAmt);
    }
  }

  const categories = Array.from(catMap.values())
    .map((c) => ({
      id: c.id,
      label: c.label,
      totalQty: c.totalQty,
      totalAmount: c.totalAmount,
      items: Array.from(c.itemMap.values())
        .map((d) => ({
          name: d.name,
          qty: d.qty,
          amount: d.amount,
          unitAvg: d.qty > 0 ? round2(d.amount / d.qty) : 0
        }))
        .sort((a, b) => (b.qty !== a.qty ? b.qty - a.qty : a.name.localeCompare(b.name)))
    }))
    .sort((a, b) => {
      const ia = orderIndex.has(a.id) ? orderIndex.get(a.id) : 9999;
      const ib = orderIndex.has(b.id) ? orderIndex.get(b.id) : 9999;
      if (ia !== ib) return ia - ib;
      if (b.totalQty !== a.totalQty) return b.totalQty - a.totalQty;
      return a.label.localeCompare(b.label);
    });

  return {
    categories,
    totalQty,
    totalAmount,
    totalOrders,
    excludedOrders
  };
}

/**
 * Pure discount & PIN guardrail evaluator for Cashier POS.
 */
export function evaluateCashierDiscountPolicy({
  role = 'cashier',
  toggles = DEFAULT_CASHIER_TOGGLES,
  guardrails = DEFAULT_CASHIER_GUARDRAILS,
  requestedPct = 0,
  requestedAmt = 0,
  subtotal = 0,
  pinUnlocked = false
} = {}) {
  const normRole = String(role || 'cashier').toLowerCase();
  if (FULL_ACCESS_ROLES.has(normRole) || pinUnlocked) {
    return { allowedWithoutPin: true, requiresPin: false, effectivePct: 0, maxAllowedPct: 100 };
  }

  const maxAllowedPct = Math.max(0, Math.min(100, Number(guardrails?.max_discount_pct ?? 0) || 0));
  const effPct =
    Number(requestedPct) > 0
      ? Number(requestedPct)
      : Number(requestedAmt) > 0
      ? Number(subtotal) > 0
        ? round2((Number(requestedAmt) / Number(subtotal)) * 100)
        : 100
      : 0;

  if (effPct <= 0) {
    const canEditWithoutPin = Boolean(toggles?.['cashier.void_discount']) || maxAllowedPct > 0;
    return {
      allowedWithoutPin: canEditWithoutPin,
      requiresPin: !canEditWithoutPin,
      effectivePct: 0,
      maxAllowedPct: Boolean(toggles?.['cashier.void_discount']) ? 100 : maxAllowedPct
    };
  }

  if (toggles?.['cashier.void_discount'] === true) {
    if (maxAllowedPct > 0 && effPct > maxAllowedPct) {
      return { allowedWithoutPin: false, requiresPin: true, effectivePct: effPct, maxAllowedPct };
    }
    return { allowedWithoutPin: true, requiresPin: false, effectivePct: effPct, maxAllowedPct: maxAllowedPct || 100 };
  }

  if (maxAllowedPct > 0 && effPct <= maxAllowedPct) {
    return { allowedWithoutPin: true, requiresPin: false, effectivePct: effPct, maxAllowedPct };
  }

  return { allowedWithoutPin: false, requiresPin: true, effectivePct: effPct, maxAllowedPct };
}

/**
 * Pure stock permission helper: separates `cashier.stock_view` (read-only) vs `cashier.stock_in_out` (adjustments)
 * and ensures cost/profit valuation is never exposed in Cashier Stock.
 */
export function resolveCashierStockAccess(role = 'cashier', toggles = DEFAULT_CASHIER_TOGGLES) {
  const isPriv = FULL_ACCESS_ROLES.has(String(role || '').toLowerCase());
  const canView = isPriv || Boolean(toggles?.['cashier.stock_view']);
  const canAdjust = isPriv || (canView && Boolean(toggles?.['cashier.stock_in_out']));
  return {
    canView,
    canAdjust,
    readOnly: canView && !canAdjust,
    showCostOrProfit: false
  };
}

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

const inr = (n) =>
  `₹${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  })}`;

// ─────────────────────────────────────────────────────────────────────────────
// Pure DOM-free helpers (Unit-testable in Node)
// ─────────────────────────────────────────────────────────────────────────────

/** Returns IST day start/end bounds (UTC ISO strings + epoch ms) independent of local TZ. */
export function getIstTodayBounds(nowMs = Date.now()) {
  const istShifted = new Date(nowMs + IST_OFFSET_MS);
  const startMs =
    Date.UTC(
      istShifted.getUTCFullYear(),
      istShifted.getUTCMonth(),
      istShifted.getUTCDate(),
      0,
      0,
      0,
      0
    ) - IST_OFFSET_MS;
  const endMs = startMs + 24 * 60 * 60 * 1000 - 1;
  return {
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    istDateLabel: istShifted.toISOString().slice(0, 10)
  };
}

/**
 * Pure daily sales metric aggregator for Cashier Daily Data tab.
 * Excludes cancelled/voided/refunded orders from sales totals while keeping count.
 */
export function computeCashierDailyMetrics(orders = [], openingCash = 0) {
  let totalOrders = 0;
  let cancelledOrders = 0;
  let paidOrders = 0;
  let unpaidOrders = 0;
  let totalSales = 0;
  let cashSales = 0;
  let upiSales = 0;
  let cardSales = 0;
  let otherSales = 0;

  const byChannel = {
    table: { count: 0, amount: 0 },
    takeaway: { count: 0, amount: 0 },
    delivery: { count: 0, amount: 0 }
  };

  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o) continue;
    const status = String(o.status || '').toLowerCase();
    const ticket = String(o.ticket_status || '').toUpperCase();
    const payStatus = String(o.payment_status || 'unpaid').toLowerCase();
    const notes = String(o.notes || '');

    const isCancelledOrVoided =
      status === 'cancelled' ||
      ticket === 'CANCELLED' ||
      payStatus === 'refunded' ||
      notes.includes('[VOIDED]');

    if (isCancelledOrVoided) {
      cancelledOrders += 1;
      continue;
    }

    totalOrders += 1;
    const amt = Math.max(0, Number(o.total_amount) || 0);
    totalSales = round2(totalSales + amt);

    const rawType = String(o.order_type || '').toLowerCase();
    const ch = rawType === 'delivery' ? 'delivery' : rawType === 'table' ? 'table' : 'takeaway';
    byChannel[ch].count += 1;
    byChannel[ch].amount = round2(byChannel[ch].amount + amt);

    if (payStatus === 'paid') {
      paidOrders += 1;
      const pm = String(o.payment_method || '').toLowerCase();
      if (pm === 'mixed' || pm.includes('split')) {
        const cashM = notes.match(/\[SPLIT_CASH:\s*([0-9.]+)\]/i);
        const upiM = notes.match(/\[SPLIT_UPI:\s*([0-9.]+)\]/i);
        const cardM = notes.match(/\[SPLIT_CARD:\s*([0-9.]+)\]/i);
        const sc = cashM ? Number(cashM[1]) || 0 : 0;
        const su = upiM ? Number(upiM[1]) || 0 : 0;
        const sk = cardM ? Number(cardM[1]) || 0 : 0;
        if (sc + su + sk > 0) {
          cashSales = round2(cashSales + sc);
          upiSales = round2(upiSales + su);
          cardSales = round2(cardSales + sk);
          const rem = round2(Math.max(0, amt - (sc + su + sk)));
          if (rem > 0) otherSales = round2(otherSales + rem);
        } else {
          otherSales = round2(otherSales + amt);
        }
      } else if (pm.includes('cash')) {
        cashSales = round2(cashSales + amt);
      } else if (pm.includes('upi') || pm.includes('online') || pm.includes('razorpay')) {
        upiSales = round2(upiSales + amt);
      } else if (pm.includes('card')) {
        cardSales = round2(cardSales + amt);
      } else {
        otherSales = round2(otherSales + amt);
      }
    } else {
      unpaidOrders += 1;
    }
  }

  const openFloat = Math.max(0, Number(openingCash) || 0);
  const expectedCash = round2(openFloat + cashSales);
  const aov = totalOrders > 0 ? round2(totalSales / totalOrders) : 0;

  return {
    totalOrders,
    cancelledOrders,
    paidOrders,
    unpaidOrders,
    totalSales,
    cashSales,
    upiSales,
    cardSales,
    otherSales,
    openingCash: openFloat,
    expectedCash,
    aov,
    byChannel
  };
}

/** Infer Veg / Non-Veg cleanly when explicit diet tag is absent. */
export function inferDishDiet(item) {
  const explicit = String(item?.diet || '').toLowerCase();
  if (explicit === 'nonveg' || explicit === 'non-veg' || explicit === 'egg') return 'nonveg';
  if (explicit === 'veg') return 'veg';
  const cat = String(item?.category || '').toLowerCase();
  if (
    cat === 'nonveg-starters' ||
    cat === 'nonveg-curry' ||
    cat === 'nonveg-rice' ||
    cat === 'chinese-nonveg'
  ) {
    return 'nonveg';
  }
  const name = String(item?.name || '').toLowerCase();
  const isNonVegWord = /\b(chicken|mutton|egg|fish|prawn|keema|non-veg|nonveg|seekh|tangdi|lollipop|biryani)\b/.test(
    name
  );
  const isExplicitVegWord = /\b(veg|paneer|mushroom|gobi|aloo|chana|dal|palak|mix veg|soya)\b/.test(name);
  if (isNonVegWord && !isExplicitVegWord) return 'nonveg';
  return 'veg';
}

/**
 * Pure catalog filter for POS Billing search, category pill, and Veg/Non-Veg filter.
 */
export function filterCashierCatalog(items = [], { query = '', category = 'all', diet = 'all' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const cat = String(category || 'all').trim().toLowerCase();
  const dFilter = String(diet || 'all').trim().toLowerCase();

  return (Array.isArray(items) ? items : []).filter((item) => {
    if (!item) return false;
    if (cat && cat !== 'all') {
      const itemCat = String(item.category || '').toLowerCase();
      if (cat === 'combo' || cat === 'combos') {
        const isComboItem =
          item.isCombo === true ||
          itemCat === 'combo' ||
          itemCat === 'combos' ||
          String(item.id || '').startsWith('combo-');
        if (!isComboItem) return false;
      } else if (cat === 'noodles') {
        if (itemCat !== 'noodles' && itemCat !== 'chinese-noodles') return false;
      } else if (itemCat !== cat) {
        return false;
      }
    }
    if (dFilter === 'veg' || dFilter === 'nonveg') {
      if (inferDishDiet(item) !== dFilter) return false;
    }
    if (q) {
      const hay = [item.name, item.category, item.sku, item.barcode, item.id]
        .filter((x) => x !== undefined && x !== null)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Pure helper: resolve primary dish photo + guaranteed category fallback photo (never blank). */
export function resolveDishImageUrls(item = {}) {
  const catKey = String(item?.category || '').toLowerCase();
  const fallback = categoryImages[catKey] || '/images/food_biryani.png';
  const explicit = String(item?.image || '').trim();
  if (explicit) {
    return { primary: explicit, fallback };
  }
  const rawId = item?.id;
  if (!item?.isCombo && rawId !== undefined && rawId !== null && /^\d+$/.test(String(rawId))) {
    return { primary: `/media/items/${rawId}.jpg`, fallback };
  }
  return { primary: fallback, fallback };
}

/**
 * Builds deep, bold, high-contrast TVS RP3200 Plus calibrated thermal HTML matching
 * Admin POS (`generateBillWithTaxHtml`, `generateKOTHtml`, `buildThermalHtmlDocument`) 1-to-1.
 * Supports `type`: `'KOT'`, `'BILL'`, or `'KOT_AND_BILL'` (`page-break-after: always`).
 */
export function buildPrintableThermalHtml({
  order = {},
  items = [],
  type = 'BILL',
  printerSettings = {},
  qrDataUrl = '',
  reviewQrDataUrl = ''
} = {}) {
  const mode = String(type || 'BILL').toUpperCase();
  const p = printerSettings && typeof printerSettings === 'object' ? printerSettings : {};

  const rawWidth =
    mode === 'KOT'
      ? p.kot_paper_width || 80
      : p.bill_paper_width || 80;
  const isA4 = String(rawWidth).toUpperCase() === 'A4';
  const is58 = String(rawWidth) === '58';
  const paperWidthMm = isA4 ? '210' : is58 ? '58' : '80';
  const printableWidthMm = isA4 ? '210' : is58 ? '58' : '72';
  const wPx = isA4 ? 595 : is58 ? 220 : 272;
  const sideGapPx = 2;

  const fontSizeNum = parseFloat(p.bill_font_size ?? 11.5) || 11.5;
  const fontSizePx = `${fontSizeNum}px`;
  const headerFontSize = `${Math.max(13, fontSizeNum + 3.5)}px`;
  const subFontSize = `${Math.max(9.5, fontSizeNum - 1)}px`;
  const totalFontSize = `${Math.max(13, fontSizeNum + 2.5)}px`;
  const kotFontSize = p.kot_font_size === 'xlarge' ? '16px' : p.kot_font_size === 'medium' ? '12px' : '14px';
  const fontWeight = p.bill_font_weight || '800';
  const lineSpacing = p.bill_density === 'ultra-compact' ? '1.15' : p.bill_density === 'comfortable' ? '1.35' : '1.25';
  const rowPadding = p.bill_density === 'ultra-compact' ? '1px 1px' : '2px 1px';

  const restName = String(p.restaurant_name || 'LIMRA RESTAURANT').trim();
  const restAddr = String(p.restaurant_address || p.address || '').trim();
  const restPhone = String(p.restaurant_phone || p.phone || '').trim();
  const restGstin = String(p.restaurant_gstin || p.gstin || '').trim();
  const restFssai = String(p.restaurant_fssai || p.fssai || '').trim();
  const footerMsg = String(p.bill_footer_message || p.footer_text || 'Thank You! Visit Again.').trim();
  const showLogo = p.bill_show_logo !== false;
  const logoSrc =
    p.bill_logo_url && !String(p.bill_logo_url).startsWith('/images/logo.png')
      ? p.bill_logo_url
      : LIMRA_LOGO_BASE64 || p.bill_logo_url || '/images/logo.png';

  const orderNum = order.order_number || String(order.id || 'COUNTER').slice(0, 8);
  const orderType = String(order.order_type || (order.table_number ? 'table' : 'takeaway')).toLowerCase();
  const isDelivery = orderType === 'delivery';
  const isPickup = orderType === 'pickup' || orderType === 'takeaway';
  const tableInfo = order.table_number ? String(order.table_number) : '';

  let orderTypeLabel = 'DINE-IN';
  if (isDelivery) orderTypeLabel = 'HOME DELIVERY';
  else if (tableInfo) orderTypeLabel = `TABLE ${tableInfo}`;
  else if (isPickup) orderTypeLabel = 'TAKEAWAY';

  const invoiceBadge = `TAX INVOICE — ${orderTypeLabel}`;

  const formattedDate = new Date(order.created_at || Date.now()).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
  const formattedTime = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });

  const normalizedItems = (Array.isArray(items) ? items : [])
    .map((it) => {
      const qty = Number(it.quantity ?? it.qty ?? 1) || 0;
      const rate = Number(it.unit_price ?? it.price ?? 0) || 0;
      const amt = Number(it.line_total ?? round2(qty * rate));
      const name = String(it.item_name || it.name || 'Item');
      const note = String(it.notes || it.note || '').trim();
      return { qty, rate, amt, name, note };
    })
    .filter((it) => it.qty > 0);

  const parsedMeta = parseNotesBillingMetadata(order.notes || '');
  const cgstRate = Number(p.cgst_rate ?? parsedMeta.cgstRate ?? 2.5);
  const sgstRate = Number(p.sgst_rate ?? parsedMeta.sgstRate ?? 2.5);
  const deliveryFee = isDelivery ? Math.max(0, Number(order.delivery_fee ?? parsedMeta.deliveryFee ?? 0) || 0) : 0;
  const rawDiscPct = Number(order.discount_pct ?? parsedMeta.discountPct ?? 0) || 0;
  const rawDiscAmt = rawDiscPct > 0 ? 0 : Number(order.discount_amount ?? parsedMeta.discountAmt ?? 0) || 0;

  const billing = calculateOrderBilling({
    items: normalizedItems.map((it) => ({ name: it.name, price: it.rate, qty: it.qty })),
    deliveryFee,
    discountPct: rawDiscPct,
    discountAmt: rawDiscAmt,
    cgstRate,
    sgstRate
  });

  const cleanOrderNotes = String(order.notes || '')
    .replace(/\[[A-Z0-9_]+:[^\]]*\]/g, '')
    .trim();

  const payMode = String(order.payment_method || 'CASH').toUpperCase();
  const payStatus = String(order.payment_status || 'UNPAID').toUpperCase();
  const qrSize = p.bill_qr_size || 'medium';
  const qrDimension = qrSize === 'small' ? '58px' : qrSize === 'large' ? '82px' : '65px';

  // Column widths calibrated to 272px (80mm), 220px (58mm), or 595px (A4)
  const colWidths = isA4
    ? { item: '310px', qty: '60px', rate: '100px', amt: '120px' }
    : is58
    ? { item: '104px', qty: '24px', rate: '38px', amt: '50px' }
    : { item: '136px', qty: '28px', rate: '44px', amt: '60px' };

  const renderKotSection = () => `
    <div style="width:${wPx}px;max-width:${wPx}px;font-family:'Courier New',Courier,monospace,sans-serif;font-size:11px;font-weight:800;color:#000 !important;padding:0 ${sideGapPx}px;margin:0;line-height:1.3;box-sizing:border-box;-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;">
      <div style="text-align:center;border-bottom:2px solid #000;padding-bottom:4px;margin-bottom:6px;color:#000;">
        <div style="font-size:14px;font-weight:900;letter-spacing:1px;color:#000;">** KOT - KITCHEN ORDER **</div>
        <div style="font-size:10px;font-weight:800;color:#000;">${esc(restName)} · TVS RP3200 PLUS ESC/POS</div>
      </div>
      <div style="font-size:10.5px;font-weight:800;line-height:1.3;margin-bottom:4px;color:#000;">
        <div style="display:flex;justify-content:space-between;">
          <span><strong>Order #:</strong> ${esc(orderNum)}</span>
          <span><strong>Time:</strong> ${esc(formattedTime)}</span>
        </div>
        ${tableInfo ? `<div style="margin-top:3px;font-size:12px;font-weight:900;border:1px solid #000;padding:1px 3px;text-align:center;color:#000;">🪑 TABLE: ${esc(tableInfo)}</div>` : ''}
        <div><strong>Type:</strong> ${esc(orderTypeLabel)}</div>
        ${order.customer_name ? `<div><strong>Customer:</strong> ${esc(order.customer_name)}</div>` : ''}
      </div>
      <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
      <div>
        ${normalizedItems
          .map(
            (it) => `
          <div style="padding:3px 0;border-bottom:1px dashed #000;color:#000;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:4px;">
              <span style="font-weight:800;font-size:${kotFontSize};line-height:1.2;color:#000;">${esc(it.name)}</span>
              <span style="font-weight:900;font-size:${kotFontSize};border:1px solid #000;padding:0 4px;white-space:nowrap;color:#000;">x${it.qty}</span>
            </div>
            ${it.note ? `<div style="font-size:10.5px;font-weight:900;color:#000;margin-top:2px;padding:1px 3px;border-left:3px solid #000;background:#eee;">↳ NOTE: ${esc(it.note)}</div>` : ''}
          </div>`
          )
          .join('')}
      </div>
      ${cleanOrderNotes ? `<div style="font-size:10.5px;font-weight:900;color:#000;margin-top:4px;padding:2px 4px;border-left:3px solid #000;background:#eee;">↳ ORDER NOTE: ${esc(cleanOrderNotes)}</div>` : ''}
      <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
      <div style="text-align:center;font-size:10.5px;font-weight:900;margin-top:4px;color:#000;">— KITCHEN COPY —</div>
      <div style="height:3mm;line-height:1;"></div>
    </div>
  `;

  const renderBillSection = () => `
    <div style="width:${wPx}px;max-width:${wPx}px;font-family:'Courier New',Courier,monospace,sans-serif;font-size:${fontSizePx};font-weight:${fontWeight};color:#000 !important;padding:0 ${sideGapPx}px;margin:0;box-sizing:border-box;line-height:${lineSpacing};-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;">
      <div style="text-align:center;margin-bottom:3px;color:#000;">
        ${
          showLogo && logoSrc
            ? `<div style="margin-bottom:2px;text-align:center;">
                 <img src="${logoSrc}" alt="Logo" style="max-height:38px;max-width:120px;margin:0 auto;display:block;filter:grayscale(100%) contrast(200%);image-rendering:-webkit-optimize-contrast;" />
               </div>`
            : ''
        }
        <div style="font-size:${headerFontSize};font-weight:900;letter-spacing:0.5px;text-transform:uppercase;color:#000;">${esc(restName)}</div>
        ${restAddr ? `<div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">${esc(restAddr)}</div>` : ''}
        ${
          restPhone || restGstin || restFssai
            ? `<div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">
                 ${restPhone ? `Tel: ${esc(restPhone)} ` : ''}
                 ${restGstin ? `| GSTIN: ${esc(restGstin)} ` : ''}
                 ${restFssai ? `| FSSAI: ${esc(restFssai)}` : ''}
               </div>`
            : ''
        }
        <div style="font-size:${subFontSize};font-weight:900;border-top:1.5px solid #000;border-bottom:1.5px solid #000;padding:2px 0;margin-top:3px;letter-spacing:0.3px;color:#000;">
          ${esc(invoiceBadge)}
        </div>
      </div>

      ${
        isDelivery && (order.delivery_notes || order.landmark)
          ? `<div style="margin:2px 0;padding:2px 4px;border:1px solid #000;border-radius:2px;font-size:${subFontSize};font-weight:700;text-align:left;line-height:1.2;color:#000;">
               <div><strong>Delivery:</strong> ${esc(order.delivery_notes || order.landmark)}</div>
             </div>`
          : ''
      }

      <div style="font-size:${subFontSize};font-weight:700;line-height:1.3;margin-bottom:3px;border-bottom:1px dashed #000;padding-bottom:2px;color:#000;">
        <div style="display:flex;justify-content:space-between;">
          <span><strong>Bill #:</strong> ${esc(orderNum)}</span>
          <span><strong>Date:</strong> ${esc(formattedDate)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;">
          <span><strong>Cust:</strong> ${esc(order.customer_name || 'Walk-in')}</span>
          <span>${order.customer_phone && order.customer_phone !== '9999999999' ? `<strong>Phone:</strong> ${esc(order.customer_phone)}` : ''}</span>
        </div>
      </div>

      <table style="width:100%;border-collapse:collapse;table-layout:fixed;border-bottom:1.5px solid #000;margin-bottom:3px;color:#000;">
        <thead>
          <tr style="border-top:1.5px solid #000;border-bottom:1.5px solid #000;">
            <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:left;width:${colWidths.item};color:#000;vertical-align:top;">Item</th>
            <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:center;width:${colWidths.qty};color:#000;vertical-align:top;">Qty</th>
            <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:right;width:${colWidths.rate};padding-right:4px;color:#000;vertical-align:top;">Rate</th>
            <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:right;width:${colWidths.amt};color:#000;vertical-align:top;">Amt</th>
          </tr>
        </thead>
        <tbody>
          ${normalizedItems
            .map(
              (it) => `
            <tr style="border-bottom:1px dashed #000;">
              <td style="padding:${rowPadding};font-size:${fontSizePx};font-weight:800;line-height:1.2;color:#000;word-break:break-word;vertical-align:top;">
                ${esc(it.name)}
                ${it.note ? `<div style="font-size:${subFontSize};font-style:italic;font-weight:700;color:#000;margin-top:1px;">↳ Note: ${esc(it.note)}</div>` : ''}
              </td>
              <td style="padding:${rowPadding};font-size:${fontSizePx};text-align:center;font-weight:900;color:#000;vertical-align:top;">${it.qty}</td>
              <td style="padding:${rowPadding};font-size:${fontSizePx};text-align:right;padding-right:4px;font-weight:700;color:#000;vertical-align:top;font-variant-numeric:tabular-nums;">₹${it.rate.toFixed(0)}</td>
              <td style="padding:${rowPadding};font-size:${fontSizePx};text-align:right;font-weight:900;color:#000;vertical-align:top;font-variant-numeric:tabular-nums;">₹${round2(it.amt).toFixed(2)}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>

      <div style="font-size:${fontSizePx};line-height:${lineSpacing};color:#000;">
        <div style="display:flex;justify-content:space-between;font-weight:700;"><span>Subtotal:</span><span>₹${billing.subtotal.toFixed(2)}</span></div>
        ${
          billing.discountAmt > 0
            ? `<div style="display:flex;justify-content:space-between;font-weight:700;"><span>Discount${billing.discountPct > 0 ? ` (${billing.discountPct}%)` : ''}:</span><span>-₹${billing.discountAmt.toFixed(2)}</span></div>
               <div style="display:flex;justify-content:space-between;font-weight:700;"><span>Net Taxable:</span><span>₹${billing.taxableAmount.toFixed(2)}</span></div>`
            : ''
        }
        <div style="display:flex;justify-content:space-between;font-weight:700;"><span>CGST @${billing.cgstRate}%:</span><span>₹${billing.cgstAmt.toFixed(2)}</span></div>
        <div style="display:flex;justify-content:space-between;font-weight:700;"><span>SGST @${billing.sgstRate}%:</span><span>₹${billing.sgstAmt.toFixed(2)}</span></div>
        ${billing.deliveryFee > 0 ? `<div style="display:flex;justify-content:space-between;font-weight:700;"><span>Delivery Fee:</span><span>₹${billing.deliveryFee.toFixed(2)}</span></div>` : ''}
        ${billing.roundOff !== 0 ? `<div style="display:flex;justify-content:space-between;font-weight:700;color:#000;"><span>Round Off:</span><span>${billing.roundOff < 0 ? '-' : '+'}₹${Math.abs(billing.roundOff).toFixed(2)}</span></div>` : ''}
        <div style="display:flex;justify-content:space-between;font-weight:900;font-size:${totalFontSize};border-top:1.5px solid #000;border-bottom:1.5px solid #000;margin-top:2px;padding:3px 0;color:#000;">
          <span>GRAND TOTAL:</span><span>₹${billing.grandTotal.toFixed(2)}</span>
        </div>
      </div>

      <div style="border-bottom:1px dashed #000;margin-bottom:3px;padding:2px 0;font-size:${subFontSize};font-weight:800;display:flex;justify-content:space-between;color:#000;">
        <span><strong>Pay:</strong> ${esc(payMode)}</span>
        <span><strong>Status:</strong> ${esc(payStatus)}</span>
      </div>

      ${
        qrDataUrl && p.bill_upi_id
          ? `<div style="margin-top:3px;padding-top:2px;text-align:center;color:#000;">
               <div style="font-size:${subFontSize};font-weight:900;letter-spacing:0.3px;">SCAN &amp; PAY VIA UPI</div>
               <img src="${qrDataUrl}" alt="UPI QR" style="width:${qrDimension};height:${qrDimension};margin:2px auto;display:block;image-rendering:pixelated;" />
               <div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">UPI: <strong>${esc(p.bill_upi_id)}</strong> (₹${billing.grandTotal.toFixed(2)})</div>
             </div>`
          : ''
      }

      ${
        reviewQrDataUrl
          ? `<div style="margin-top:3px;padding-top:3px;border-top:1px dashed #000;text-align:center;color:#000;">
               <div style="font-size:${subFontSize};font-weight:900;letter-spacing:0.3px;">${esc(p.bill_review_heading || 'LOVE YOUR EXPERIENCE?')}</div>
               <div style="font-size:12px;letter-spacing:2px;margin:1px 0;color:#000;">&#9733;&#9733;&#9733;&#9733;&#9733;</div>
               <img src="${reviewQrDataUrl}" alt="Google Review QR" style="width:${qrDimension};height:${qrDimension};margin:2px auto;display:block;image-rendering:pixelated;" />
               <div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">${esc(p.bill_review_subtext || 'Scan to leave us a Google Review')}</div>
             </div>`
          : ''
      }

      <div style="text-align:center;border-top:1px dashed #000;padding-top:3px;margin-top:3px;font-size:${subFontSize};color:#000;">
        <div style="font-weight:900;">${esc(footerMsg)}</div>
        <div style="margin-top:1px;font-weight:700;">${esc(restName)}</div>
      </div>
      <div style="height:3mm;line-height:1;"></div>
    </div>
  `;

  let bodyHtml = '';
  if (mode === 'KOT') {
    bodyHtml = renderKotSection();
  } else if (mode === 'KOT_AND_BILL') {
    bodyHtml = `${renderKotSection()}<div class="cp-page-break" style="page-break-after:always;break-after:page;height:1px;"></div>${renderBillSection()}`;
  } else {
    bodyHtml = renderBillSection();
  }

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(mode)} #${esc(orderNum)}</title>
  <style>
    @page { size: ${paperWidthMm}mm auto; margin: 0mm; }
    @media print {
      html, body {
        width: ${printableWidthMm}mm !important;
        margin: 0 !important;
        padding: 0 !important;
        height: auto !important;
        overflow: visible !important;
      }
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: #fff;
      color: #000 !important;
      width: ${printableWidthMm}mm;
      font-family: 'Courier New', Courier, monospace, sans-serif;
      font-weight: 800;
      -webkit-font-smoothing: antialiased;
    }
    .thermal-print-wrapper {
      width: ${wPx}px !important;
      max-width: ${wPx}px !important;
      margin: 0 !important;
      padding: 0 !important;
      color: #000 !important;
    }
    .cp-page-break {
      page-break-after: always;
      break-after: page;
      height: 1px;
    }
  </style>
</head>
<body>
  <div class="thermal-print-wrapper">
    ${bodyHtml}
  </div>
</body>
</html>`;
}

/** Generates optional UPI & Google 5-Star Review QR Data URLs cleanly for thermal bills. */
async function resolveThermalQrAssets({ order = {}, items = [], type = 'BILL', printerSettings = {} } = {}) {
  const mode = String(type || 'BILL').toUpperCase();
  if (mode === 'KOT') return { qrDataUrl: '', reviewQrDataUrl: '' };
  const p = printerSettings || {};
  let qrDataUrl = '';
  let reviewQrDataUrl = '';
  try {
    if (p.bill_qr_size !== 'none' && p.bill_upi_id && QRCode?.toDataURL) {
      const amt = Number(order.total_amount || 0);
      const payee = encodeURIComponent(p.bill_upi_payee_name || p.restaurant_name || 'LIMRA Restaurant');
      const vpa = encodeURIComponent(String(p.bill_upi_id).trim());
      const note = encodeURIComponent(`Bill #${order.order_number || ''}`);
      const uri = `upi://pay?pa=${vpa}&pn=${payee}${amt > 0 ? `&am=${amt.toFixed(2)}` : ''}&cu=INR&tn=${note}`;
      qrDataUrl = await QRCode.toDataURL(uri, { width: 160, margin: 1, color: { dark: '#000000', light: '#ffffff' } });
    }
  } catch {
    qrDataUrl = '';
  }
  try {
    if (p.bill_show_review_qr !== false && p.bill_review_url && QRCode?.toDataURL) {
      reviewQrDataUrl = await QRCode.toDataURL(String(p.bill_review_url).trim(), {
        width: 160,
        margin: 1,
        color: { dark: '#000000', light: '#ffffff' }
      });
    }
  } catch {
    reviewQrDataUrl = '';
  }
  return { qrDataUrl, reviewQrDataUrl };
}

/** Prints Admin-calibrated deep thermal HTML via a hidden iframe (zero popup blockers). */
async function printViaBrowserIframe({ order, items, type = 'BILL', printerSettings = {} } = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  try {
    const { qrDataUrl, reviewQrDataUrl } = await resolveThermalQrAssets({ order, items, type, printerSettings });
    const html = buildPrintableThermalHtml({ order, items, type, printerSettings, qrDataUrl, reviewQrDataUrl });
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
    document.body.appendChild(iframe);
    const doc = iframe.contentWindow?.document;
    if (!doc) {
      iframe.remove();
      return false;
    }
    doc.open();
    doc.write(html);
    doc.close();
    const cleanup = () => {
      try { iframe.remove(); } catch {}
    };
    const triggerPrint = () => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        // Non-fatal
      } finally {
        setTimeout(cleanup, 1500);
      }
    };
    setTimeout(triggerPrint, 150);
    return true;
  } catch {
    return false;
  }
}

/** Guarded localStorage persistence for reload-safe POS cart draft. */
export function saveCashierDraft(draft) {
  try {
    if (typeof localStorage === 'undefined') return false;
    if (draft === null || draft === undefined) {
      localStorage.removeItem(CASHIER_DRAFT_KEY);
      return true;
    }
    const payload = {
      ...draft,
      savedAt: new Date().toISOString()
    };
    localStorage.setItem(CASHIER_DRAFT_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadCashierDraft() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(CASHIER_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers for audio chime, thermal preview, and ESC/POS stripping
// ─────────────────────────────────────────────────────────────────────────────

function stripEscPosControls(raw = '') {
  return String(raw || '')
    .replace(/\x1B\x70[\s\S]{3}/g, '')
    .replace(/\x1B[@aE!-\x61][\s\S]?/g, '')
    .replace(/\x1D\x56[\s\S]{2}/g, '')
    .replace(/[\x00-\x09\x0B-\x1F\x7F]/g, '');
}

function playNewOrderChime() {
  try {
    if (typeof window === 'undefined') return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const playTone = (freq, startAt, dur) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startAt);
      gain.gain.setValueAtTime(0.001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.16, startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + dur + 0.02);
    };
    const t = ctx.currentTime;
    playTone(784, t, 0.16);
    playTone(1046.5, t + 0.17, 0.24);
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch {
    // Autoplay blocked or unsupported — non-fatal
  }
}

function makeIdempotencyKey(prefix = 'pos') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isComboActiveAndValid(combo) {
  if (!combo || combo.available === false) return false;
  const exp = combo.expiry_date || combo.valid_until || combo.expires_at;
  if (!exp) return true;
  const expStr = String(exp).trim();
  const expDate = /^\d{4}-\d{2}-\d{2}$/.test(expStr)
    ? new Date(`${expStr}T23:59:59+05:30`)
    : new Date(expStr);
  return Number.isNaN(expDate.getTime()) ? true : expDate.getTime() >= Date.now();
}

function formatCouponDateValid(coupon) {
  if (!coupon || coupon.active === false) return false;
  if (coupon.max_uses && Number(coupon.used_count || 0) >= Number(coupon.max_uses)) return false;
  if (coupon.expiry_date) {
    const expStr = String(coupon.expiry_date).trim();
    const expDate = /^\d{4}-\d{2}-\d{2}$/.test(expStr)
      ? new Date(`${expStr}T23:59:59+05:30`)
      : new Date(expStr);
    if (!Number.isNaN(expDate.getTime()) && expDate.getTime() < Date.now()) return false;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Cashier Portal Mount
// ─────────────────────────────────────────────────────────────────────────────

export function mountCashierPortal({
  root,
  me: initialMe,
  allowed: allowedProp,
  toast: toastProp,
  staffFetch: staffFetchProp,
  fetchDelivery: fetchDeliveryProp,
  deliveryAction: deliveryActionProp,
  supabaseClient = null,
  onAccessUpdated = null,
  onLogout
} = {}) {
  if (!root) throw new Error('mountCashierPortal requires a root DOM element.');

  // Load portal styles dynamically in browser only so Node unit tests never choke on .css
  if (typeof document !== 'undefined') {
    import('./portal-base.css').catch(() => {});
    import('./cashier-portal.css').catch(() => {});
  }

  const staffFetch = staffFetchProp || defaultStaffFetch;
  const fetchDelivery = fetchDeliveryProp || defaultFetchDelivery;
  const deliveryAction = deliveryActionProp || defaultDeliveryAction;

  let liveMe = mergeLiveCashierAccess(initialMe || {});
  const isPrivileged = () => FULL_ACCESS_ROLES.has(String(liveMe?.role || '').toLowerCase());
  const hasExplicitToggle = (key) =>
    Boolean(liveMe?.sectionToggles && Object.prototype.hasOwnProperty.call(liveMe.sectionToggles, key));
  const allowed = (key) => {
    if (key === 'cashier.pos_billing') return true;
    if (isPrivileged()) return true;
    if (hasExplicitToggle(key)) return Boolean(liveMe.sectionToggles[key]);
    if (typeof allowedProp === 'function') return Boolean(allowedProp(key));
    return Boolean(DEFAULT_CASHIER_TOGGLES[key]);
  };
  const getGuardrails = () => liveMe?.cashierGuardrails || DEFAULT_CASHIER_GUARDRAILS;

  const toast =
    typeof toastProp === 'function'
      ? toastProp
      : (msg, bad = false) => {
          if (typeof document === 'undefined') return;
          const el = document.createElement('div');
          el.className = `lp-toast${bad ? ' bad' : ''}`;
          el.textContent = msg;
          document.body.appendChild(el);
          setTimeout(() => el.remove(), 3200);
        };

  // Tabs gated by Admin section toggles (POS Billing is CORE · ALWAYS ON)
  const ALL_TABS = [
    { id: 'pos', label: 'POS Billing', icon: '🧾', always: true },
    { id: 'hold', label: 'Hold Orders', icon: '⏸️', toggle: 'cashier.hold_orders' },
    { id: 'daily', label: 'Daily Sales', icon: '📊', toggle: 'cashier.daily_data_only' },
    { id: 'item_report', label: 'Item Report', icon: '📋', toggle: 'cashier.item_report' },
    { id: 'full_sales', label: 'Full Sales', icon: '📈', toggle: 'cashier.full_sales' },
    { id: 'online', label: 'Online Orders', icon: '🛒', toggle: 'cashier.online_orders' },
    { id: 'tables', label: 'Tables 1–19', icon: '🪑', toggle: 'cashier.tables' },
    { id: 'dispatch', label: 'Delivery & Handover', icon: '🛵', toggle: 'cashier.delivery_dispatch' },
    { id: 'stock', label: 'Godown Stock', icon: '📦', toggle: 'cashier.stock_view' }
  ];
  const getVisibleTabs = () => ALL_TABS.filter((t) => t.always || allowed(t.toggle));
  const canShowTotalSales = () => allowed('cashier.show_total_sales');
  const getSalesDayLimit = () => (isPrivileged() ? 0 : clampPortalSalesDaysLimit(getGuardrails().sales_days_limit, 1));
  const renderSalesAmount = (amount) =>
    canShowTotalSales() ? inr(amount) : '<span class="cp-sales-hidden-mask">Hidden by Admin</span>';
  const renderLimitPillHtml = () => {
    const lim = getSalesDayLimit();
    const label = lim === 0 ? 'All Days' : lim === 1 ? 'Admin Limit: Today Only' : `Admin Limit: Last ${lim} Days`;
    return `<span class="cp-limit-pill ${lim === 0 ? 'unlimited' : ''}">${esc(label)}</span>`;
  };

  // Silently restore offline POS cart draft on mount (zero noisy banner above menu)
  const initialDraft = loadCashierDraft();

  const readAutoPrintPref = () => {
    try {
      if (typeof localStorage === 'undefined') return true;
      const v = localStorage.getItem(CASHIER_AUTOPRINT_KEY);
      return v === null ? true : v !== 'false';
    } catch {
      return true;
    }
  };

  const state = {
    activeTab: 'pos',
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    autoPrint: readAutoPrintPref(),
    custDrawerOpen: false,
    activeShift: null,
    printerSettings: {
      restaurant_name: 'LIMRA RESTAURANT',
      bill_paper_width: 80,
      kot_paper_width: 80,
      cgst_rate: 2.5,
      sgst_rate: 2.5
    },
    catalog: mergeMenuWithOverrides(menuItems, []),
    combos: [],
    allRecentOrders: [],
    dailyOrders: [],
    dailyFrom: '',
    dailyTo: '',
    itemReportOrders: [],
    itemReportFrom: '',
    itemReportTo: '',
    itemReportCategory: 'all',
    itemReportSearch: '',
    fullSalesOrders: [],
    fullSalesRange: '7d',
    fullSalesFrom: '',
    fullSalesTo: '',
    fullSalesSearch: '',
    dailySearch: '',
    onlineFilter: 'pending',
    knownPendingOnlineIds: null,
    deliveryData: { orders: [], riders: [], defaultDeliveryPartnerId: null },
    stockItems: [],
    stockSearch: '',
    stockCategory: 'all',
    stockLowOnly: false,
    stockQuickQtyMap: {},
    // Catalog UI state
    catSearch: '',
    catCategory: 'all',
    catDiet: 'all',
    catView: 'grid', // 'grid' | 'list'
    // Persistent POS Cart Draft state
    cart: Array.isArray(initialDraft?.cart) ? initialDraft.cart : [],
    orderType: initialDraft?.orderType || 'takeaway', // 'table' | 'takeaway' | 'delivery'
    tableNumber: Number(initialDraft?.tableNumber || 1),
    customerPhone: String(initialDraft?.customerPhone || ''),
    customerName: String(initialDraft?.customerName || ''),
    customerAddress: String(initialDraft?.customerAddress || ''),
    deliveryFee: Number(initialDraft?.deliveryFee || 0),
    notes: String(initialDraft?.notes || ''),
    coupon: initialDraft?.coupon || null,
    couponCodeInput: String(initialDraft?.coupon?.code || initialDraft?.couponCodeInput || ''),
    discountMode: initialDraft?.discountMode || (initialDraft?.discountType === 'amt' ? 'flat' : 'pct'), // 'pct' | 'flat'
    discountValue: Number(initialDraft?.discountValue || 0),
    activeOrderId: initialDraft?.activeOrderId || null,
    activeOrderNumber: initialDraft?.activeOrderNumber || null,
    loadedOrderIds: Array.isArray(initialDraft?.loadedOrderIds) ? initialDraft.loadedOrderIds : [],
    pinUnlockedBy: null, // { name, role } for current bill manual discount override
    mobileBillOpen: false,
    modalOpen: false,
    pollTimer: null,
    heartbeatTimer: null,
    realtimeChannel: null,
    headerResizeObserver: null,
    destroyed: false
  };

  const persistDraft = () => {
    saveCashierDraft({
      cart: state.cart,
      orderType: state.orderType,
      tableNumber: state.tableNumber,
      customerPhone: state.customerPhone,
      customerName: state.customerName,
      customerAddress: state.customerAddress,
      deliveryFee: state.deliveryFee,
      notes: state.notes,
      coupon: state.coupon,
      couponCodeInput: state.couponCodeInput,
      discountMode: state.discountMode,
      discountType: state.discountMode === 'flat' ? 'amt' : 'pct',
      discountValue: state.discountValue,
      activeOrderId: state.activeOrderId,
      activeOrderNumber: state.activeOrderNumber,
      loadedOrderIds: state.loadedOrderIds
    });
  };

  const resetCartDraft = () => {
    state.cart = [];
    state.customerPhone = '';
    state.customerName = '';
    state.customerAddress = '';
    state.deliveryFee = 0;
    state.notes = '';
    state.coupon = null;
    state.couponCodeInput = '';
    state.discountMode = 'pct';
    state.discountValue = 0;
    state.activeOrderId = null;
    state.activeOrderNumber = null;
    state.loadedOrderIds = [];
    state.pinUnlockedBy = null;
    state.custDrawerOpen = false;
    saveCashierDraft(null);
  };

  const getCurrentBilling = () => {
    const rawSubtotal = round2(
      state.cart.reduce((s, c) => s + (Number(c.price) || 0) * (Number(c.qty) || 0), 0)
    );
    const flexDisc = !state.coupon
      ? computeFlexibleDiscountPct({ mode: state.discountMode, value: state.discountValue, subtotal: rawSubtotal })
      : { discountPct: 0, discountAmount: 0 };
    return calculateOrderBilling({
      items: state.cart.map((c) => ({
        name: c.variantName ? `${c.name} (${c.variantName})` : c.name,
        price: c.price,
        qty: c.qty,
        notes: c.note || ''
      })),
      deliveryFee: state.orderType === 'delivery' ? state.deliveryFee : 0,
      coupon: state.coupon,
      discountPct: flexDisc.discountPct,
      discountAmt: flexDisc.discountPct > 0 ? 0 : flexDisc.discountAmount,
      cgstRate: Number(state.printerSettings?.cgst_rate ?? 2.5),
      sgstRate: Number(state.printerSettings?.sgst_rate ?? 2.5)
    });
  };

  const buildMergedCatalog = () => [...state.combos, ...state.catalog];

  // ── Data Fetchers ─────────────────────────────────────────────────────────
  const loadMenuAndSettings = async () => {
    try {
      const res = await fetch(resolveApiUrl('/api/menu'));
      const json = await res.json().catch(() => ({}));
      const overrides = Array.isArray(json?.data) ? json.data : [];
      const baseImgById = new Map(menuItems.map((m) => [Number(m.id), m.image || '']));
      const ovImgById = new Map(overrides.map((ov) => [Number(ov.id), ov.image || ov.image_url || '']));
      state.catalog = mergeMenuWithOverrides(menuItems, overrides).map((it) => ({
        ...it,
        image: ovImgById.get(Number(it.id)) || baseImgById.get(Number(it.id)) || ''
      }));
    } catch {
      // Keep bundled fallback
    }

    try {
      const combosRows = await staffFetch('/api/db', {
        method: 'POST',
        body: { action: 'select', table: 'combos', options: { limit: 100 } }
      });
      state.combos = (Array.isArray(combosRows) ? combosRows : [])
        .filter(isComboActiveAndValid)
        .map((c) => ({
          id: `combo-${c.id}`,
          combo_id: Number(c.id),
          name: c.name || 'Combo Meal',
          category: 'combo',
          emoji: '🍱',
          price: Number(c.price || 0),
          mrp: Number(c.mrp || 0),
          available: c.available !== false,
          image: c.image_url || '/images/food_biryani.png',
          isCombo: true
        }));
    } catch {
      // Non-fatal
    }

    try {
      const shiftRows = await staffFetch('/api/db', {
        method: 'POST',
        body: {
          action: 'select',
          table: 'cash_shifts',
          filter: { status: 'open' },
          options: { limit: 1 }
        }
      });
      state.activeShift = Array.isArray(shiftRows) && shiftRows.length > 0 ? shiftRows[0] : null;
    } catch {
      state.activeShift = null;
    }

    try {
      const prRows = await staffFetch('/api/db', {
        method: 'POST',
        body: { action: 'select', table: 'printer_settings', options: { limit: 1 } }
      });
      if (Array.isArray(prRows) && prRows[0]) {
        state.printerSettings = { ...state.printerSettings, ...prRows[0] };
      }
    } catch {
      // Non-fatal
    }
  };

  const refreshOrdersAndTabs = async () => {
    try {
      const recent = await staffFetch('/api/orders', { query: { limit: '250' } });
      state.allRecentOrders = Array.isArray(recent) ? recent : [];

      // Check for newly arrived pending online orders -> WebAudio chime
      if (allowed('cashier.online_orders')) {
        const pendingOnline = state.allRecentOrders.filter(
          (o) =>
            ['delivery', 'takeaway', 'pickup'].includes(String(o.order_type || '').toLowerCase()) &&
            String(o.status || '').toLowerCase() === 'pending' &&
            String(o.ticket_status || '').toUpperCase() !== 'HOLD'
        );
        const currIds = new Set(pendingOnline.map((o) => String(o.id)));
        if (state.knownPendingOnlineIds === null) {
          state.knownPendingOnlineIds = currIds;
        } else {
          const newlyArrived = pendingOnline.filter((o) => !state.knownPendingOnlineIds.has(String(o.id)));
          state.knownPendingOnlineIds = currIds;
          if (newlyArrived.length > 0) {
            playNewOrderChime();
            toast(`🔔 New Online Order #${newlyArrived[0].order_number || ''} received!`);
          }
        }
      }
    } catch {
      // Keep stale cache if temporarily offline
    }

    if (state.activeTab === 'daily' && allowed('cashier.daily_data_only')) {
      await fetchDailyOrders();
    } else if (state.activeTab === 'item_report' && allowed('cashier.item_report')) {
      await fetchItemReportOrders();
    } else if (state.activeTab === 'full_sales' && allowed('cashier.full_sales')) {
      await fetchFullSalesOrders();
    } else if (state.activeTab === 'dispatch' && allowed('cashier.delivery_dispatch')) {
      await loadDispatchData();
    } else if (state.activeTab === 'stock' && allowed('cashier.stock_view')) {
      await loadStockItems();
    }
    updateHeaderBadges();
    renderActiveTabBody();
  };

  const fetchOrdersForIstDateRange = async (fromDate, toDate, limit = '500') => {
    const startIso = new Date(`${fromDate}T00:00:00+05:30`).toISOString();
    const endIso = new Date(`${toDate}T23:59:59.999+05:30`).toISOString();
    const startMs = Date.parse(startIso);
    const endMs = Date.parse(endIso);
    const rows = await staffFetch('/api/orders', {
      query: { startDate: startIso, endDate: endIso, limit: String(limit) }
    });
    const list = Array.isArray(rows) ? rows : [];
    return list.filter((o) => {
      const ts = new Date(o.created_at || 0).getTime();
      return ts >= startMs && ts <= endMs;
    });
  };

  const fetchDailyOrders = async () => {
    const todayIst = getIstTodayBounds().istDateLabel;
    const clamped = clampDateRangeToDayLimit(
      state.dailyFrom || todayIst,
      state.dailyTo || todayIst,
      getSalesDayLimit(),
      todayIst
    );
    state.dailyFrom = clamped.from;
    state.dailyTo = clamped.to;
    try {
      state.dailyOrders = await fetchOrdersForIstDateRange(clamped.from, clamped.to, '400');
    } catch (e) {
      toast(e.message || 'Failed to load daily sales', true);
    }
  };

  const fetchItemReportOrders = async () => {
    const todayIst = getIstTodayBounds().istDateLabel;
    const clamped = clampDateRangeToDayLimit(
      state.itemReportFrom || todayIst,
      state.itemReportTo || todayIst,
      getSalesDayLimit(),
      todayIst
    );
    state.itemReportFrom = clamped.from;
    state.itemReportTo = clamped.to;
    try {
      state.itemReportOrders = await fetchOrdersForIstDateRange(clamped.from, clamped.to, '500');
    } catch (e) {
      toast(e.message || 'Failed to load item report', true);
    }
  };

  const fetchFullSalesOrders = async () => {
    const todayIst = getIstTodayBounds().istDateLabel;
    const dayLimit = getSalesDayLimit();
    let reqFrom = state.fullSalesFrom;
    let reqTo = state.fullSalesTo || todayIst;
    if (state.fullSalesRange === '30d') {
      reqFrom = shiftIsoDateDays(todayIst, -29);
      reqTo = todayIst;
    } else if (state.fullSalesRange === '7d') {
      reqFrom = shiftIsoDateDays(todayIst, -6);
      reqTo = todayIst;
    } else if (!reqFrom) {
      reqFrom = shiftIsoDateDays(todayIst, -6);
    }
    const clamped = clampDateRangeToDayLimit(reqFrom, reqTo, dayLimit, todayIst);
    if (state.fullSalesRange === 'custom') {
      state.fullSalesFrom = clamped.from;
      state.fullSalesTo = clamped.to;
    }
    try {
      state.fullSalesOrders = await fetchOrdersForIstDateRange(clamped.from, clamped.to, '500');
    } catch (e) {
      toast(e.message || 'Failed to load sales report', true);
    }
  };

  const loadDispatchData = async () => {
    try {
      const data = await fetchDelivery();
      state.deliveryData = {
        orders: Array.isArray(data?.orders) ? data.orders : [],
        riders: Array.isArray(data?.riders) ? data.riders : [],
        defaultDeliveryPartnerId: data?.defaultDeliveryPartnerId || null
      };
    } catch (e) {
      toast(e.message || 'Failed to load delivery dispatch', true);
    }
  };

  const loadStockItems = async () => {
    try {
      const rows = await staffFetch('/api/db', {
        method: 'POST',
        body: {
          action: 'select',
          table: 'stock_items',
          options: { limit: 500, sort: { name: 1 } }
        }
      });
      state.stockItems = Array.isArray(rows) ? rows : [];
    } catch (e) {
      toast(e.message || 'Failed to load godown stock', true);
    }
  };

  // ── Realtime Customer Status Broadcast Helper (Bug 2) ─────────────────────
  const publishCashierOrderStatusRealtime = async (ord, newStatus, { ticketStatus, deliveryStatus, acceptedAt } = {}) => {
    if (!ord?.id) return;
    try {
      const { supabase } = await import('../lib/supabase.js');
      if (!supabase?.realtime?.publish) return;
      const orderId = ord.id;
      const orderNum = ord.order_number || String(orderId).slice(0, 6);
      const cleanPhone = String(ord.customer_phone || '').replace(/\D/g, '').slice(-10);
      const normalizedStatus = String(newStatus || ord.status || 'pending').toLowerCase();
      const nowIso = ord.updated_at || new Date().toISOString();
      const resolvedDeliveryStatus = deliveryStatus !== undefined ? deliveryStatus : (ord.delivery_status || null);
      const resolvedTicketStatus = ticketStatus !== undefined ? ticketStatus : (ord.ticket_status || null);
      const resolvedAcceptedAt =
        acceptedAt ||
        ord.accepted_at ||
        ((normalizedStatus === 'confirmed' || normalizedStatus === 'preparing') ? nowIso : null);

      const statusTitles = {
        confirmed: ['Order Accepted!', `Your order #${orderNum} has been accepted by LIMRA Restaurant.`, 'order_confirmed'],
        preparing: ['Order Accepted & Preparing', `The kitchen is preparing your order #${orderNum}.`, 'order_preparing'],
        ready: ['Order Ready', `Your order #${orderNum} is freshly packed and ready!`, 'order_ready'],
        out_for_delivery: ['Out for Delivery', `Your order #${orderNum} is on the way!`, 'out_for_delivery'],
        delivered: ['Order Delivered', `Your order #${orderNum} has been delivered. Enjoy your meal!`, 'order_delivered'],
        cancelled: ['Order Cancelled', `Your order #${orderNum} has been cancelled.`, 'order_rejected']
      };
      const [title, message, notifType] =
        resolvedDeliveryStatus === 'assigned' && deliveryStatus === 'assigned'
          ? ['Rider Assigned', `A delivery partner has been assigned to your order #${orderNum}.`, 'delivery_assigned']
          : statusTitles[normalizedStatus] || [
              'Order Updated',
              `Your order #${orderNum} status is now ${normalizedStatus}.`,
              'order_status'
            ];

      const publishes = [
        supabase.realtime.publish(`order-updates:${orderId}`, 'order_status_updated', {
          orderId,
          id: orderId,
          order_id: orderId,
          order_number: orderNum,
          status: normalizedStatus,
          ticket_status: resolvedTicketStatus,
          delivery_status: resolvedDeliveryStatus,
          accepted_at: resolvedAcceptedAt,
          updated_at: nowIso,
          message
        })
      ];

      if (cleanPhone.length === 10 && cleanPhone !== '9999999999') {
        publishes.push(
          supabase.realtime.publish(`customer-notifications:${cleanPhone}`, 'notification_created', {
            orderId,
            id: orderId,
            order_id: orderId,
            order_number: orderNum,
            status: normalizedStatus,
            ticket_status: resolvedTicketStatus,
            delivery_status: resolvedDeliveryStatus,
            accepted_at: resolvedAcceptedAt,
            title,
            message,
            type: notifType,
            created_at: nowIso,
            updated_at: nowIso
          })
        );
      }

      await Promise.allSettled(publishes);
    } catch (rtErr) {
      console.warn('[Cashier Realtime Publish Warning]:', rtErr?.message || rtErr);
    }
  };

  // ── Thermal Printing Helpers (WS / Silent Bridge + Admin-Exact 80mm Iframe Fallback) ──
  const sendSingleEscPosJob = async ({ order, items, type }) => {
    const rawBuffer =
      type === 'KOT'
        ? buildEscPosKOT(order, items, state.printerSettings)
        : buildEscPosBill(order, items, state.printerSettings);

    const paperWidth =
      type === 'KOT'
        ? state.printerSettings?.kot_paper_width || 80
        : state.printerSettings?.bill_paper_width || 80;

    let spooledToBridge = false;
    await printQueue.enqueue(
      {
        orderId: order.id || `draft-${Date.now()}`,
        orderNumber: order.order_number || 'COUNTER',
        type,
        paperWidth,
        payload: rawBuffer
      },
      async (queuedJob) => {
        if (state.printerSettings?.direct_print_enabled) {
          const uniqueJobId = `${queuedJob.orderNumber || 'COUNTER'}_${queuedJob.type}_${queuedJob.id}`;
          const plainText = stripEscPosControls(queuedJob.payload);
          let htmlDoc = null;
          try {
            const { qrDataUrl, reviewQrDataUrl } = await resolveThermalQrAssets({
              order,
              items,
              type,
              printerSettings: state.printerSettings
            });
            htmlDoc = buildPrintableThermalHtml({
              order,
              items,
              type,
              printerSettings: state.printerSettings,
              qrDataUrl,
              reviewQrDataUrl
            });
          } catch {}

          // 1. Local hardware daemon ws://127.0.0.1:3000 with explicit ack (2.5s timeout)
          if (typeof WebSocket !== 'undefined') {
            const sent = await new Promise((resolve) => {
              let done = false;
              let ws = null;
              const finish = (ok) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                try { ws?.close(); } catch {}
                resolve(ok);
              };
              const timer = setTimeout(() => finish(false), 2500);
              try {
                ws = new WebSocket('ws://127.0.0.1:3000');
                ws.onopen = () => {
                  try {
                    ws.send(JSON.stringify({
                      action: 'print',
                      type: queuedJob.type,
                      jobId: uniqueJobId,
                      escposText: queuedJob.payload,
                      html: htmlDoc,
                      plainText,
                      printerName: state.printerSettings?.printer_name || 'RP3200 plus(U) 1',
                      paperWidth
                    }));
                  } catch {
                    finish(false);
                  }
                };
                ws.onmessage = (event) => {
                  try {
                    const ack = JSON.parse(String(event?.data || '{}'));
                    if (ack && (ack.ok === true || ack.success === true)) {
                      finish(true);
                    } else {
                      finish(false);
                    }
                  } catch {
                    finish(false);
                  }
                };
                ws.onerror = () => finish(false);
                ws.onclose = () => finish(false);
              } catch {
                finish(false);
              }
            });
            if (sent) {
              spooledToBridge = true;
              return { success: true, spooled: true };
            }
          }

          // 2. Fallback to local silent HTTP spooler (/api/print-silent) when running with local server
          try {
            const silentRes = await staffFetch('/api/print-silent', {
              method: 'POST',
              body: {
                html: htmlDoc,
                escposText: queuedJob.payload,
                plainText,
                type: queuedJob.type,
                printerName: state.printerSettings?.printer_name || 'RP3200 plus(U) 1',
                paperWidth,
                jobId: uniqueJobId
              }
            });
            if (silentRes && (silentRes.ok === true || silentRes.success !== false)) {
              spooledToBridge = true;
              return { success: true, spooled: true };
            }
          } catch {
            // Silent spooler unavailable in cloud browser -> fall through to deep 80mm iframe print
          }
        }
        return { success: true };
      }
    );
    return { rawBuffer, paperWidth, spooledToBridge };
  };

  const dispatchToPrintQueue = async ({
    order,
    items,
    type = 'BILL',
    title = 'Thermal Receipt',
    forceBrowserPrint = false
  }) => {
    const mode = String(type || 'BILL').toUpperCase();
    const shouldPrint = forceBrowserPrint || state.autoPrint;

    if (mode === 'KOT_AND_BILL') {
      const kotRes = await sendSingleEscPosJob({ order, items, type: 'KOT' });
      const billRes = await sendSingleEscPosJob({ order, items, type: 'BILL' });
      if (kotRes.spooledToBridge && billRes.spooledToBridge) {
        toast(`🖨️ KOT + Customer Bill #${order?.order_number || ''} sent to thermal printer!`);
        return;
      }
      if (shouldPrint) {
        const printed = await printViaBrowserIframe({
          order,
          items,
          type: 'KOT_AND_BILL',
          printerSettings: state.printerSettings
        });
        if (!printed) {
          openThermalModal({ title, rawBuffer: billRes.rawBuffer, paperWidth: billRes.paperWidth });
        }
      }
      return;
    }

    const res = await sendSingleEscPosJob({ order, items, type: mode });
    if (res.spooledToBridge) {
      toast(`🖨️ ${mode} #${order?.order_number || ''} sent to thermal printer!`);
      return;
    }
    if (shouldPrint) {
      const printed = await printViaBrowserIframe({
        order,
        items,
        type: mode,
        printerSettings: state.printerSettings
      });
      if (!printed) {
        openThermalModal({ title, rawBuffer: res.rawBuffer, paperWidth: res.paperWidth });
      }
    }
  };

  // ── Modals Infrastructure ─────────────────────────────────────────────────
  const closeModal = () => {
    state.modalOpen = false;
    root.querySelector('#cp-modal-host')?.replaceChildren();
  };

  const openModal = (html, onMount, { modalClass = '' } = {}) => {
    const host = root.querySelector('#cp-modal-host');
    if (!host) return;
    state.modalOpen = true;
    const cls = modalClass ? `lp-modal ${modalClass}` : 'lp-modal';
    host.innerHTML = `<div class="lp-modal-backdrop" id="cp-backdrop"><div class="${cls}">${html}</div></div>`;
    const backdrop = host.querySelector('#cp-backdrop');
    backdrop?.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    host.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', closeModal));
    if (typeof onMount === 'function') onMount(host.querySelector('.lp-modal'));
  };

  const openThermalModal = ({ title, rawBuffer, paperWidth }) => {
    const cleanText = stripEscPosControls(rawBuffer);
    openModal(
      `
      <div class="lp-card-title">
        <span>🖨️ ${esc(title)} (${esc(paperWidth)}mm)</span>
        <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
      </div>
      <pre class="cp-receipt-pre">${esc(cleanText)}</pre>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;">
        <button type="button" class="lp-btn ghost sm" id="cp-copy-escpos">Copy Text</button>
        <button type="button" class="lp-btn sm" id="cp-browser-print">🖨️ Print Slip</button>
        <button type="button" class="lp-btn sm success" data-close-modal>Done</button>
      </div>
      `,
      (modal) => {
        modal.querySelector('#cp-copy-escpos')?.addEventListener('click', async () => {
          try {
            await navigator.clipboard?.writeText(cleanText);
            toast('Receipt text copied');
          } catch {
            toast('Copy unavailable', true);
          }
        });
        modal.querySelector('#cp-browser-print')?.addEventListener('click', () => {
          const w = window.open('', '_blank', 'width=360,height=620');
          if (!w) {
            window.print();
            return;
          }
          w.document.write(
            `<!doctype html><html><head><title>${esc(title)}</title><style>body{font-family:monospace;font-size:12px;width:${paperWidth === 58 ? '58mm' : '80mm'};margin:0 auto;padding:8px;}pre{white-space:pre-wrap;margin:0;}</style></head><body><pre>${esc(cleanText)}</pre></body></html>`
          );
          w.document.close();
          w.focus();
          setTimeout(() => {
            w.print();
            w.close();
          }, 150);
        });
      }
    );
  };

  const openManagerPinModal = ({ actionLabel = 'Manager Authorization', onVerified }) => {
    let pin = '';
    openModal(
      `
      <div class="lp-card-title">
        <span>🔐 ${esc(actionLabel)}</span>
        <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
      </div>
      <p class="lp-muted" style="font-size:0.84rem;margin:0 0 8px;">
        Enter a 4-digit Manager / Admin PIN to authorize this action.
      </p>
      <div id="cp-pin-err" class="lp-login-err lp-hidden"></div>
      <div class="cp-pin-dots" id="cp-pin-dots"></div>
      <div class="cp-pin-pad">
        ${['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', '⌫']
          .map((k) => `<button type="button" class="cp-pin-key" data-pk="${esc(k)}">${esc(k)}</button>`)
          .join('')}
      </div>
      <button type="button" id="cp-pin-verify-btn" class="lp-btn" style="width:100%;margin-top:12px;">
        Verify PIN &amp; Authorize
      </button>
      `,
      (modal) => {
        const dotsEl = modal.querySelector('#cp-pin-dots');
        const errEl = modal.querySelector('#cp-pin-err');
        const verifyBtn = modal.querySelector('#cp-pin-verify-btn');

        const drawDots = () => {
          dotsEl.innerHTML = Array.from({ length: 4 }, (_, i) =>
            `<span class="cp-pin-dot ${i < pin.length ? 'filled' : ''}"></span>`
          ).join('');
        };
        drawDots();

        const submitPin = async () => {
          if (pin.length < 4) {
            errEl.textContent = 'Please enter a 4-digit PIN.';
            errEl.classList.remove('lp-hidden');
            return;
          }
          errEl.classList.add('lp-hidden');
          verifyBtn.disabled = true;
          verifyBtn.textContent = 'Verifying…';
          try {
            const res = await staffFetch('/api/db', {
              method: 'POST',
              body: { action: 'rpc', rpc: 'verify_staff_pin', params: { p_pin: pin } }
            });
            if (!res?.success || !res?.staff) {
              throw new Error(res?.error || 'Invalid Manager PIN.');
            }
            const staffRole = String(res.staff.role_name || res.staff.role || '').toLowerCase();
            const canOverride =
              FULL_ACCESS_ROLES.has(staffRole) ||
              Boolean(res.pos_permissions?.void_discount) ||
              Boolean(res.backoffice_permissions?.void_discount);
            if (!canOverride) {
              throw new Error(`${res.staff.name || 'Staff'} does not have Manager override permission.`);
            }
            toast(`Authorized by ${res.staff.name || staffRole}`);
            closeModal();
            if (typeof onVerified === 'function') onVerified({ ...res.staff, _verifiedPin: pin });
          } catch (e) {
            errEl.textContent = e.message || 'PIN verification failed.';
            errEl.classList.remove('lp-hidden');
            pin = '';
            drawDots();
          } finally {
            verifyBtn.disabled = false;
            verifyBtn.textContent = 'Verify PIN & Authorize';
          }
        };

        modal.querySelectorAll('[data-pk]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const k = btn.dataset.pk;
            if (k === 'Clear') pin = '';
            else if (k === '⌫') pin = pin.slice(0, -1);
            else if (pin.length < 6) pin += k;
            drawDots();
            if (pin.length === 4) submitPin();
          });
        });

        verifyBtn?.addEventListener('click', submitPin);
      }
    );
  };

  const openVariantModal = (item) => {
    const basePrice = Number(item.price || 0);
    const halfPrice = Math.max(10, Math.round(basePrice * 0.6));
    const variants = [
      { label: 'Regular / Full', price: basePrice },
      { label: 'Half Portion', price: halfPrice }
    ];
    let chosenVariant = variants[0];
    let qty = 1;
    let spice = 'Medium Spice';
    let customNote = '';

    openModal(
      `
      <div class="lp-card-title">
        <span>${esc(item.emoji || '🍽️')} ${esc(item.name)}</span>
        <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div>
          <label class="lp-field-label">Portion / Variant</label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            ${variants
              .map(
                (v, idx) => `
              <button type="button" class="cp-type-btn ${idx === 0 ? 'active' : ''}" data-var-idx="${idx}">
                ${esc(v.label)} · ${inr(v.price)}
              </button>`
              )
              .join('')}
          </div>
        </div>
        <div>
          <label class="lp-field-label">Spice Level</label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${['Mild / No Chilli', 'Medium Spice', 'Extra Spicy', 'Less Oil'].map(
              (s, i) =>
                `<button type="button" class="cp-cat-pill ${i === 1 ? 'active' : ''}" data-spice="${esc(s)}">${esc(s)}</button>`
            ).join('')}
          </div>
        </div>
        <div>
          <label class="lp-field-label" for="cp-var-note">Kitchen Note (Optional)</label>
          <input id="cp-var-note" class="lp-input" placeholder="e.g. No onion, pack separate gravy" />
        </div>
        <div class="cp-inline-row" style="justify-content:space-between;">
          <div class="cp-qty-box">
            <button type="button" class="cp-qty-btn" id="cp-var-dec">−</button>
            <span class="cp-qty-val" id="cp-var-qty">1</span>
            <button type="button" class="cp-qty-btn" id="cp-var-inc">+</button>
          </div>
          <button type="button" class="lp-btn" id="cp-var-add">
            Add to Bill · <span id="cp-var-total">${inr(basePrice)}</span>
          </button>
        </div>
      </div>
      `,
      (modal) => {
        const updateTotal = () => {
          modal.querySelector('#cp-var-qty').textContent = String(qty);
          modal.querySelector('#cp-var-total').textContent = inr(chosenVariant.price * qty);
        };
        modal.querySelectorAll('[data-var-idx]').forEach((b) => {
          b.addEventListener('click', () => {
            modal.querySelectorAll('[data-var-idx]').forEach((x) => x.classList.remove('active'));
            b.classList.add('active');
            chosenVariant = variants[Number(b.dataset.varIdx)] || variants[0];
            updateTotal();
          });
        });
        modal.querySelectorAll('[data-spice]').forEach((b) => {
          b.addEventListener('click', () => {
            modal.querySelectorAll('[data-spice]').forEach((x) => x.classList.remove('active'));
            b.classList.add('active');
            spice = b.dataset.spice;
          });
        });
        modal.querySelector('#cp-var-dec')?.addEventListener('click', () => {
          if (qty > 1) { qty -= 1; updateTotal(); }
        });
        modal.querySelector('#cp-var-inc')?.addEventListener('click', () => {
          qty += 1; updateTotal();
        });
        modal.querySelector('#cp-var-note')?.addEventListener('input', (e) => {
          customNote = e.target.value;
        });
        modal.querySelector('#cp-var-add')?.addEventListener('click', () => {
          const noteText = [spice !== 'Medium Spice' ? spice : '', customNote.trim()].filter(Boolean).join(', ');
          addItemToCart(item, {
            qty,
            variantName: chosenVariant.label === 'Regular / Full' ? '' : chosenVariant.label,
            priceOverride: chosenVariant.price,
            note: noteText
          });
          closeModal();
        });
      }
    );
  };

  // ── Cart Mutations ────────────────────────────────────────────────────────
  const addItemToCart = (item, { qty = 1, variantName = '', priceOverride = null, note = '' } = {}) => {
    if (!item || item.available === false) {
      toast(`${item?.name || 'Item'} is Sold Out`, true);
      return;
    }
    const price = priceOverride !== null ? Number(priceOverride) : Number(item.price || 0);
    const key = `${item.id}::${variantName}::${note}`;
    const existing = state.cart.find((c) => c.key === key);
    if (existing) {
      existing.qty = round2(existing.qty + qty);
    } else {
      state.cart.push({
        key,
        id: item.id,
        menu_item_id: item.isCombo ? null : Number(item.id),
        combo_id: item.isCombo ? Number(item.combo_id) : null,
        name: item.name,
        variantName,
        price,
        qty,
        note
      });
    }
    persistDraft();
    renderPosRightPanel();
    syncCatalogCartBadges();
  };

  const changeCartQty = (idx, delta) => {
    const entry = state.cart[idx];
    if (!entry) return;
    const nextQty = round2(entry.qty + delta);
    if (nextQty <= 0) state.cart.splice(idx, 1);
    else entry.qty = nextQty;
    persistDraft();
    renderPosRightPanel();
    syncCatalogCartBadges();
  };

  // ── Order Submission / Hold / KOT / Settlement ────────────────────────────
  const buildOrderNotesPayload = (extraTags = '') => {
    const billing = getCurrentBilling();
    const flexDisc = !state.coupon
      ? computeFlexibleDiscountPct({ mode: state.discountMode, value: state.discountValue, subtotal: billing.subtotal })
      : { discountPct: 0, discountAmount: 0 };
    const metaTags = formatNotesBillingMetadata({
      discountPct: flexDisc.discountPct,
      discountAmt: flexDisc.discountPct > 0 ? 0 : flexDisc.discountAmount,
      couponCode: state.coupon?.code || null,
      deliveryFee: state.orderType === 'delivery' ? state.deliveryFee : 0,
      cgstRate: billing.cgstRate,
      sgstRate: billing.sgstRate
    });
    const addrTag = state.orderType === 'delivery' && state.customerAddress.trim()
      ? `[ADDR: ${state.customerAddress.trim()}]`
      : '';
    const pinTag = state.pinUnlockedBy ? `[PIN_AUTH: ${state.pinUnlockedBy.name || 'Manager'}]` : '';
    return [metaTags, addrTag, pinTag, extraTags, state.notes.trim()].filter(Boolean).join(' ').trim();
  };

  const createBackendOrder = async ({ paymentMethod = 'cash', paymentStatus = 'unpaid', extraNotes = '' } = {}) => {
    if (state.orderType === 'delivery') {
      if (!state.customerName.trim() || !state.customerPhone.trim()) {
        throw new Error('Customer Name and Phone are required for Delivery orders.');
      }
    }
    return staffFetch('/api/orders', {
      method: 'POST',
      body: {
        customerName:
          state.customerName.trim() ||
          (state.orderType === 'table' ? `Table ${state.tableNumber}` : 'Walk-in Guest'),
        customerPhone: state.customerPhone.trim() || '9999999999',
        orderType: state.orderType,
        tableNumber: state.orderType === 'table' ? state.tableNumber : null,
        deliveryNotes: state.orderType === 'delivery' ? state.customerAddress.trim() || null : null,
        deliveryFee: state.orderType === 'delivery' ? Number(state.deliveryFee || 0) : 0,
        couponCode: state.coupon?.code || null,
        paymentMethod,
        paymentStatus,
        notes: buildOrderNotesPayload(extraNotes),
        idempotencyKey: makeIdempotencyKey('cashier'),
        items: state.cart.map((c) => ({
          id: c.id,
          menu_item_id: c.menu_item_id,
          combo_id: c.combo_id,
          name: c.variantName ? `${c.name} (${c.variantName})` : c.name,
          price: c.price,
          quantity: c.qty,
          notes: c.note || ''
        }))
      }
    });
  };

  /** Persists newly added or quantity-updated items & recalculated totals onto an existing held/loaded order. */
  const syncEditedOrderItemsToDb = async (orderId, { extraNotes = '', statusOverride = null, ticketStatusOverride = null } = {}) => {
    const billing = getCurrentBilling();
    const notePayload = buildOrderNotesPayload(extraNotes);
    const newItemsToInsert = [];
    const kotDeltaItems = [];

    for (const c of state.cart) {
      const displayName = c.variantName ? `${c.name} (${c.variantName})` : c.name;
      if (!c.dbItemId) {
        newItemsToInsert.push({
          order_id: orderId,
          menu_item_id: c.menu_item_id || null,
          item_name: displayName,
          unit_price: Number(c.price || 0),
          quantity: Number(c.qty || 1),
          line_total: round2(Number(c.price || 0) * Number(c.qty || 1)),
          notes: c.note || null
        });
        kotDeltaItems.push({
          item_name: displayName,
          quantity: c.qty,
          unit_price: c.price,
          notes: c.note || ''
        });
      } else if (Number(c.qty) !== Number(c.originalQty || 0)) {
        try {
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'update',
              table: 'order_items',
              filter: { id: c.dbItemId },
              data: {
                quantity: Number(c.qty),
                unit_price: Number(c.price || 0),
                line_total: round2(Number(c.price || 0) * Number(c.qty || 1))
              }
            }
          });
        } catch {
          // Non-fatal fallback
        }
        const delta = round2(Number(c.qty) - Number(c.originalQty || 0));
        if (delta > 0) {
          kotDeltaItems.push({
            item_name: displayName,
            quantity: delta,
            unit_price: c.price,
            notes: c.note || 'ADD-ON'
          });
        }
      }
    }

    if (newItemsToInsert.length > 0) {
      try {
        await staffFetch('/api/db', {
          method: 'POST',
          body: { action: 'insert', table: 'order_items', data: newItemsToInsert }
        });
      } catch {
        // Non-fatal fallback
      }
    }

    const orderTotalsPatch = {
      total_amount: billing.grandTotal,
      subtotal_amount: billing.subtotal,
      discount_pct: billing.discountPct,
      discount_amount: billing.discountAmt,
      taxable_amount: billing.taxableAmount,
      cgst_amount: billing.cgstAmt,
      sgst_amount: billing.sgstAmt,
      delivery_fee: billing.deliveryFee,
      round_off_amount: billing.roundOff,
      notes: notePayload,
      ...(statusOverride ? { status: statusOverride } : {}),
      ...(ticketStatusOverride ? { ticket_status: ticketStatusOverride } : {}),
      updated_at: new Date().toISOString()
    };

    try {
      await staffFetch('/api/db', {
        method: 'POST',
        body: { action: 'update', table: 'orders', filter: { id: orderId }, data: orderTotalsPatch }
      });
    } catch {
      // Schema-safe fallback if extended columns aren't migrated
      await staffFetch('/api/db', {
        method: 'POST',
        body: {
          action: 'update',
          table: 'orders',
          filter: { id: orderId },
          data: {
            total_amount: billing.grandTotal,
            notes: notePayload,
            ...(statusOverride ? { status: statusOverride } : {}),
            updated_at: new Date().toISOString()
          }
        }
      }).catch(() => {});
    }

    return { billing, kotDeltaItems };
  };

  const triggerHoldBill = async () => {
    if (!allowed('cashier.hold_orders')) {
      toast('Hold Bill is turned OFF by Administrator.', true);
      return;
    }
    if (!state.cart.length) {
      toast('Add items to the cart before holding a bill.', true);
      return;
    }
    const allItemsSnapshot = state.cart.map((c) => ({
      item_name: c.variantName ? `${c.name} (${c.variantName})` : c.name,
      quantity: c.qty,
      unit_price: c.price,
      line_total: round2(c.qty * c.price),
      notes: c.note || ''
    }));
    const billingSnap = getCurrentBilling();
    try {
      let targetOrder = null;
      let kotItemsToPrint = allItemsSnapshot;
      if (state.activeOrderId) {
        const { kotDeltaItems } = await syncEditedOrderItemsToDb(state.activeOrderId, {
          statusOverride: 'hold',
          ticketStatusOverride: 'HOLD'
        });
        targetOrder = await staffFetch('/api/orders', {
          method: 'PATCH',
          body: { id: state.activeOrderId, status: 'hold', ticket_status: 'HOLD', notes: buildOrderNotesPayload() }
        });
        if (kotDeltaItems.length > 0) kotItemsToPrint = kotDeltaItems;
      } else {
        const created = await createBackendOrder({ paymentMethod: 'cash', paymentStatus: 'unpaid' });
        targetOrder = await staffFetch('/api/orders', {
          method: 'PATCH',
          body: { id: created.id, status: 'hold', ticket_status: 'HOLD' }
        });
      }
      const printOrder = {
        ...(targetOrder || {}),
        order_number: targetOrder?.order_number || state.activeOrderNumber || 'HOLD',
        order_type: targetOrder?.order_type || state.orderType,
        table_number: targetOrder?.table_number || (state.orderType === 'table' ? state.tableNumber : null),
        customer_name: targetOrder?.customer_name || state.customerName || 'Walk-in Guest',
        total_amount: billingSnap.grandTotal,
        notes: buildOrderNotesPayload()
      };
      toast(`⏸️ Bill #${printOrder.order_number} placed on HOLD · Printing KOT…`);
      resetCartDraft();
      renderActiveTabBody();
      await refreshOrdersAndTabs();
      await dispatchToPrintQueue({
        order: printOrder,
        items: kotItemsToPrint,
        type: 'KOT',
        title: `KOT #${printOrder.order_number}`
      });
    } catch (e) {
      toast(e.message || 'Failed to hold bill', true);
    }
  };

  const triggerFireKot = async () => {
    if (!allowed('cashier.kot_print')) {
      toast('KOT Print is turned OFF by Administrator.', true);
      return;
    }
    if (!state.cart.length) {
      toast('Cart is empty — add items to fire KOT.', true);
      return;
    }
    const itemsSnapshot = state.cart.map((c) => ({
      item_name: c.variantName ? `${c.name} (${c.variantName})` : c.name,
      quantity: c.qty,
      unit_price: c.price,
      notes: c.note || ''
    }));
    try {
      let orderObj = {
        id: state.activeOrderId || `kot-${Date.now()}`,
        order_number: state.activeOrderNumber || 'COUNTER',
        order_type: state.orderType,
        table_number: state.orderType === 'table' ? state.tableNumber : null,
        customer_name: state.customerName.trim() || 'Walk-in Guest',
        notes: state.notes.trim(),
        created_at: new Date().toISOString()
      };
      let kotItems = itemsSnapshot;
      if (!state.activeOrderId && state.online) {
        const created = await createBackendOrder({ paymentMethod: 'cash', paymentStatus: 'unpaid' });
        const confirmedOrd = await staffFetch('/api/orders', {
          method: 'PATCH',
          body: { id: created.id, status: 'confirmed' }
        });
        const mergedConfirmed = { ...created, ...(confirmedOrd && typeof confirmedOrd === 'object' ? confirmedOrd : {}) };
        await publishCashierOrderStatusRealtime(mergedConfirmed, 'confirmed', { acceptedAt: mergedConfirmed.accepted_at });
        state.activeOrderId = created.id;
        state.activeOrderNumber = created.order_number;
        state.loadedOrderIds = [created.id];
        persistDraft();
        orderObj = { ...orderObj, ...created };
        toast(`🖨️ KOT #${created.order_number} sent to Kitchen!`);
        refreshOrdersAndTabs();
      } else if (state.activeOrderId && state.online) {
        const { kotDeltaItems } = await syncEditedOrderItemsToDb(state.activeOrderId);
        if (kotDeltaItems.length > 0) kotItems = kotDeltaItems;
        toast(`🖨️ KOT #${orderObj.order_number} printed!`);
        refreshOrdersAndTabs();
      } else {
        toast(`🖨️ KOT #${orderObj.order_number} printed!`);
      }
      await dispatchToPrintQueue({
        order: orderObj,
        items: kotItems,
        type: 'KOT',
        title: `KOT #${orderObj.order_number}`,
        forceBrowserPrint: true
      });
    } catch (e) {
      toast(e.message || 'KOT error — printing local slip', true);
      await dispatchToPrintQueue({
        order: {
          order_number: state.activeOrderNumber || 'OFFLINE',
          order_type: state.orderType,
          table_number: state.orderType === 'table' ? state.tableNumber : null,
          notes: state.notes
        },
        items: itemsSnapshot,
        type: 'KOT',
        title: 'Offline KOT Slip',
        forceBrowserPrint: true
      });
    }
  };

  const openSettleModal = ({ grandTotal, onConfirm }) => {
    let mode = 'cash';
    let cashTendered = grandTotal;
    let txnRef = '';
    let splitCash = grandTotal;
    let splitUpi = 0;
    let splitCard = 0;

    openModal(
      `
      <div class="lp-card-title">
        <span>💳 Settle Bill · ${inr(grandTotal)}</span>
        <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div>
          <label class="lp-field-label">Payment Mode</label>
          <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;">
            ${[
              ['cash', '💵 Cash'],
              ['upi', '📱 UPI'],
              ['card', '💳 Card'],
              ['mixed', '🔀 Split']
            ]
              .map(([m, lbl]) => `<button type="button" class="cp-type-btn ${m === 'cash' ? 'active' : ''}" data-pm="${m}">${lbl}</button>`)
              .join('')}
          </div>
        </div>

        <div id="cp-pm-cash-box">
          <label class="lp-field-label" for="cp-cash-tendered">Cash Tendered (₹)</label>
          <input id="cp-cash-tendered" class="lp-input" type="number" min="0" step="1" value="${grandTotal}" />
          <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">
            ${[grandTotal, 100, 200, 500, 1000, 2000]
              .filter((v, idx, a) => a.indexOf(v) === idx)
              .map((v) => `<button type="button" class="cp-cat-pill" data-denom="${v}">${v === grandTotal ? 'Exact' : `₹${v}`}</button>`)
              .join('')}
          </div>
          <div style="margin-top:8px;font-weight:800;font-size:0.95rem;" id="cp-change-due">
            Change Due: ₹0
          </div>
        </div>

        <div id="cp-pm-ref-box" class="lp-hidden">
          <label class="lp-field-label" for="cp-txn-ref">UPI / Card Ref No. (Optional)</label>
          <input id="cp-txn-ref" class="lp-input" placeholder="UTR / Auth code" />
        </div>

        <div id="cp-pm-split-box" class="lp-hidden">
          <div class="cp-form-grid">
            <div>
              <label class="lp-field-label">Cash (₹)</label>
              <input id="cp-sp-cash" class="lp-input" type="number" min="0" step="1" value="${grandTotal}" />
            </div>
            <div>
              <label class="lp-field-label">UPI (₹)</label>
              <input id="cp-sp-upi" class="lp-input" type="number" min="0" step="1" value="0" />
            </div>
            <div>
              <label class="lp-field-label">Card (₹)</label>
              <input id="cp-sp-card" class="lp-input" type="number" min="0" step="1" value="0" />
            </div>
          </div>
          <div id="cp-split-status" class="lp-muted" style="font-size:0.82rem;margin-top:6px;">
            Split Total: ${inr(grandTotal)} / ${inr(grandTotal)}
          </div>
        </div>

        <button type="button" id="cp-confirm-settle" class="lp-btn success" style="width:100%;">
          ✅ Confirm Payment &amp; Print Receipt
        </button>
      </div>
      `,
      (modal) => {
        const cashBox = modal.querySelector('#cp-pm-cash-box');
        const refBox = modal.querySelector('#cp-pm-ref-box');
        const splitBox = modal.querySelector('#cp-pm-split-box');
        const changeEl = modal.querySelector('#cp-change-due');
        const tenderInput = modal.querySelector('#cp-cash-tendered');
        const splitStatus = modal.querySelector('#cp-split-status');
        const confirmBtn = modal.querySelector('#cp-confirm-settle');

        const updateChange = () => {
          const diff = round2((Number(cashTendered) || 0) - grandTotal);
          changeEl.textContent = diff >= 0 ? `Change Due: ${inr(diff)}` : `Short by: ${inr(Math.abs(diff))}`;
          changeEl.style.color = diff >= 0 ? 'var(--lp-green)' : 'var(--lp-red)';
        };

        const updateSplit = () => {
          const sum = round2(splitCash + splitUpi + splitCard);
          const diff = round2(grandTotal - sum);
          splitStatus.textContent =
            diff === 0
              ? `✅ Balanced: ${inr(sum)} / ${inr(grandTotal)}`
              : `⚠️ Remaining: ${inr(diff)} (Entered: ${inr(sum)})`;
        };

        modal.querySelectorAll('[data-pm]').forEach((btn) => {
          btn.addEventListener('click', () => {
            modal.querySelectorAll('[data-pm]').forEach((x) => x.classList.remove('active'));
            btn.classList.add('active');
            mode = btn.dataset.pm;
            cashBox.classList.toggle('lp-hidden', mode !== 'cash');
            refBox.classList.toggle('lp-hidden', mode !== 'upi' && mode !== 'card');
            splitBox.classList.toggle('lp-hidden', mode !== 'mixed');
          });
        });

        tenderInput?.addEventListener('input', (e) => {
          cashTendered = Number(e.target.value || 0);
          updateChange();
        });
        modal.querySelectorAll('[data-denom]').forEach((b) => {
          b.addEventListener('click', () => {
            cashTendered = Number(b.dataset.denom || 0);
            if (tenderInput) tenderInput.value = String(cashTendered);
            updateChange();
          });
        });
        modal.querySelector('#cp-txn-ref')?.addEventListener('input', (e) => {
          txnRef = e.target.value;
        });
        modal.querySelector('#cp-sp-cash')?.addEventListener('input', (e) => {
          splitCash = Number(e.target.value || 0);
          updateSplit();
        });
        modal.querySelector('#cp-sp-upi')?.addEventListener('input', (e) => {
          splitUpi = Number(e.target.value || 0);
          updateSplit();
        });
        modal.querySelector('#cp-sp-card')?.addEventListener('input', (e) => {
          splitCard = Number(e.target.value || 0);
          updateSplit();
        });

        confirmBtn?.addEventListener('click', async () => {
          if (mode === 'cash' && Number(cashTendered) < grandTotal) {
            toast('Cash tendered is less than Grand Total.', true);
            return;
          }
          if (mode === 'mixed' && Math.abs(round2(splitCash + splitUpi + splitCard) - grandTotal) > 0.01) {
            toast('Split amounts must equal Grand Total.', true);
            return;
          }
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Settling…';
          try {
            const splitNote =
              mode === 'mixed'
                ? `[SPLIT_CASH: ${splitCash}] [SPLIT_UPI: ${splitUpi}] [SPLIT_CARD: ${splitCard}]`
                : '';
            await onConfirm({ paymentMethod: mode, txnRef: txnRef.trim() || null, splitNote });
          } finally {
            confirmBtn.disabled = false;
            confirmBtn.textContent = '✅ Confirm Payment & Print Receipt';
          }
        });
      }
    );
  };

  const triggerSettleBill = () => {
    if (!state.cart.length) {
      toast('Add items to the cart before settling.', true);
      return;
    }
    if (state.orderType === 'delivery' && (!state.customerName.trim() || !state.customerPhone.trim())) {
      toast('Customer Name & Phone are required for Delivery orders.', true);
      return;
    }
    const billing = getCurrentBilling();
    openSettleModal({
      grandTotal: billing.grandTotal,
      onConfirm: async ({ paymentMethod, txnRef, splitNote }) => {
        try {
          let settledOrder = null;
          const itemsForPrint = state.cart.map((c) => ({
            item_name: c.variantName ? `${c.name} (${c.variantName})` : c.name,
            quantity: c.qty,
            unit_price: c.price,
            line_total: round2(c.qty * c.price),
            notes: c.note || ''
          }));

          if (state.loadedOrderIds.length > 0) {
            if (state.activeOrderId) {
              await syncEditedOrderItemsToDb(state.activeOrderId, { extraNotes: splitNote });
            }
            const notePayload = buildOrderNotesPayload(splitNote);
            for (const oid of state.loadedOrderIds) {
              settledOrder = await staffFetch('/api/orders', {
                method: 'PATCH',
                body: {
                  id: oid,
                  status: 'delivered',
                  payment_status: 'paid',
                  ticket_status: 'CLOSED',
                  payment_method: paymentMethod,
                  ...(txnRef ? { txn_ref: txnRef } : {}),
                  ...(notePayload ? { notes: notePayload } : {}),
                  idempotencyKey: makeIdempotencyKey('settle')
                }
              });
            }
          } else {
            const created = await createBackendOrder({
              paymentMethod,
              paymentStatus: 'unpaid',
              extraNotes: splitNote
            });
            settledOrder = await staffFetch('/api/orders', {
              method: 'PATCH',
              body: {
                id: created.id,
                status: 'delivered',
                payment_status: 'paid',
                ticket_status: 'CLOSED',
                payment_method: paymentMethod,
                ...(txnRef ? { txn_ref: txnRef } : {}),
                idempotencyKey: makeIdempotencyKey('settle')
              }
            });
          }

          closeModal();
          toast(`✅ Bill #${settledOrder?.order_number || ''} settled (${paymentMethod.toUpperCase()}) · Printing KOT & Bill…`);
          const receiptOrder = {
            ...(settledOrder || {}),
            order_number: settledOrder?.order_number || state.activeOrderNumber || 'BILL',
            order_type: settledOrder?.order_type || state.orderType,
            table_number: settledOrder?.table_number || (state.orderType === 'table' ? state.tableNumber : null),
            customer_name: settledOrder?.customer_name || state.customerName || 'Walk-in Guest',
            customer_phone: settledOrder?.customer_phone || state.customerPhone || '',
            delivery_notes: settledOrder?.delivery_notes || state.customerAddress || '',
            payment_method: paymentMethod,
            payment_status: 'paid',
            total_amount: billing.grandTotal,
            discount_pct: billing.discountPct,
            discount_amount: billing.discountAmt,
            delivery_fee: billing.deliveryFee,
            notes: buildOrderNotesPayload(splitNote)
          };
          resetCartDraft();
          renderActiveTabBody();
          await refreshOrdersAndTabs();
          // Create Bill & Settle auto-prints KOT first, then Customer Bill
          await publishCashierOrderStatusRealtime(receiptOrder, 'delivered', { ticketStatus: 'CLOSED' });
          await dispatchToPrintQueue({
            order: receiptOrder,
            items: itemsForPrint,
            type: 'KOT_AND_BILL',
            title: `KOT & Receipt #${receiptOrder.order_number}`,
            forceBrowserPrint: true
          });
        } catch (e) {
          toast(e.message || 'Settlement failed', true);
        }
      }
    });
  };

  // ── Load Order / Table into POS Cart ──────────────────────────────────────
  const loadOrdersIntoPosCart = (ordersList, { orderType, tableNumber } = {}) => {
    const arr = Array.isArray(ordersList) ? ordersList : [ordersList].filter(Boolean);
    if (!arr.length) return;
    const primary = arr[0];
    const parsedMeta = parseNotesBillingMetadata(primary.notes || '');
    state.cart = [];
    for (const ord of arr) {
      for (const it of ord.items || []) {
        const qty = Number(it.quantity ?? it.qty ?? 1);
        const price = Number(it.unit_price ?? it.price ?? 0);
        const name = it.item_name || it.name || 'Item';
        state.cart.push({
          key: `${it.menu_item_id || it.id || name}::${it.id || qty}::${Math.random().toString(36).slice(2, 6)}`,
          id: it.menu_item_id || it.id,
          dbItemId: it.id || null,
          originalQty: qty,
          menu_item_id: it.menu_item_id || null,
          combo_id: null,
          name,
          variantName: '',
          price,
          qty,
          note: it.notes || ''
        });
      }
    }
    state.orderType = orderType || primary.order_type || (primary.table_number ? 'table' : 'takeaway');
    state.tableNumber = Number(tableNumber || primary.table_number || 1);
    state.customerName = primary.customer_name || '';
    state.customerPhone = primary.customer_phone === '9999999999' ? '' : primary.customer_phone || '';
    state.customerAddress = primary.delivery_notes || primary.landmark || '';
    state.deliveryFee = Number(primary.delivery_fee ?? parsedMeta.deliveryFee ?? 0) || 0;
    const discPct = Number(primary.discount_pct ?? parsedMeta.discountPct ?? 0) || 0;
    const discAmt = Number(primary.discount_amount ?? parsedMeta.discountAmt ?? 0) || 0;
    if (discPct > 0) {
      state.discountMode = 'pct';
      state.discountValue = discPct;
    } else if (discAmt > 0) {
      state.discountMode = 'flat';
      state.discountValue = discAmt;
    } else {
      state.discountMode = 'pct';
      state.discountValue = 0;
    }
    state.activeOrderId = primary.id;
    state.activeOrderNumber = primary.order_number;
    state.loadedOrderIds = arr.map((o) => o.id);
    persistDraft();
    switchTab('pos');
    toast(`Loaded #${primary.order_number || ''} into POS Billing — add items & press Hold + KOT or Settle`);
  };

  // ── Header & Navigation ───────────────────────────────────────────────────
  const renderNavTabs = () => {
    const nav = root.querySelector('#cp-nav-tabs');
    if (!nav) return;
    const tabs = getVisibleTabs();
    if (!tabs.some((t) => t.id === state.activeTab)) {
      state.activeTab = 'pos';
    }
    nav.innerHTML = tabs
      .map(
        (t) => `
      <button type="button" class="lp-tab ${t.id === state.activeTab ? 'active' : ''}" data-tab="${t.id}">
        <span>${t.icon}</span>
        <span>${esc(t.label)}</span>
        <span class="cp-tab-badge lp-hidden" id="cp-badge-${t.id}">0</span>
      </button>`
      )
      .join('');
    nav.querySelectorAll('.lp-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    updateHeaderBadges();
  };

  const openShiftManagementModal = () => {
    if (!allowed('cashier.shift_management')) {
      toast('Shift Open/Close is restricted to Manager/Admin.', true);
      return;
    }
    const isOpen = Boolean(state.activeShift);
    openModal(
      `
      <div class="lp-card-title">
        <span>💼 ${isOpen ? 'Close Current Cash Shift' : 'Open Cash Shift'}</span>
        <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
      </div>
      ${
        isOpen
          ? `<div style="display:flex;flex-direction:column;gap:10px;">
               <div class="lp-muted" style="font-size:0.84rem;">
                 Opening Float: <b>${inr(state.activeShift.opening_cash || 0)}</b>
               </div>
               <div>
                 <label class="lp-field-label" for="cp-shift-counted">Counted Drawer Cash (₹)</label>
                 <input id="cp-shift-counted" class="lp-input" type="number" min="0" step="1" placeholder="Enter counted cash" />
               </div>
               <button type="button" id="cp-shift-action-btn" class="lp-btn warn">Close Shift</button>
             </div>`
          : `<div style="display:flex;flex-direction:column;gap:10px;">
               <div>
                 <label class="lp-field-label" for="cp-shift-float">Opening Cash Float (₹)</label>
                 <input id="cp-shift-float" class="lp-input" type="number" min="0" step="1" value="1000" />
               </div>
               <button type="button" id="cp-shift-action-btn" class="lp-btn success">Open Shift</button>
             </div>`
      }
      `,
      (modal) => {
        modal.querySelector('#cp-shift-action-btn')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            if (isOpen) {
              const counted = Math.max(0, Number(modal.querySelector('#cp-shift-counted')?.value || 0));
              await staffFetch('/api/db', {
                method: 'POST',
                body: {
                  action: 'update',
                  table: 'cash_shifts',
                  filter: { id: state.activeShift.id },
                  data: {
                    status: 'closed',
                    actual_cash: counted,
                    closed_at: new Date().toISOString()
                  }
                }
              });
              state.activeShift = null;
              toast('Cash shift closed.');
            } else {
              const floatAmt = Math.max(0, Number(modal.querySelector('#cp-shift-float')?.value || 0));
              const created = await staffFetch('/api/db', {
                method: 'POST',
                body: {
                  action: 'insert',
                  table: 'cash_shifts',
                  data: {
                    status: 'open',
                    opening_cash: floatAmt,
                    opened_by: liveMe?.email || 'Cashier',
                    opened_at: new Date().toISOString()
                  }
                }
              });
              state.activeShift = Array.isArray(created) ? created[0] : created;
              toast(`Shift opened with float ${inr(floatAmt)}.`);
            }
            closeModal();
            updateHeaderBadges();
          } catch (err) {
            toast(err?.message || 'Shift update failed.', true);
            btn.disabled = false;
          }
        });
      }
    );
  };

  const syncHeaderHeightVar = () => {
    if (typeof document === 'undefined') return;
    const headerEl = root.querySelector('.lp-header');
    const shellEl = root.querySelector('.lp-shell');
    const h = headerEl ? Math.ceil(headerEl.getBoundingClientRect().height || 112) : 112;
    if (shellEl) shellEl.style.setProperty('--cp-header-h', `${h}px`);
    root.style.setProperty('--cp-header-h', `${h}px`);
  };

  const setMobileBillOpen = (open) => {
    state.mobileBillOpen = Boolean(open);
    const panel = root.querySelector('#cp-pos-cart-panel');
    const backdrop = root.querySelector('#cp-mobile-bill-backdrop');
    if (panel) panel.classList.toggle('mobile-open', state.mobileBillOpen);
    if (backdrop) backdrop.classList.toggle('open', state.mobileBillOpen);
  };

  const renderShell = () => {
    const shiftLabel = state.activeShift
      ? `Shift Open · Float ${inr(state.activeShift.opening_cash || 0)}`
      : 'Counter Ready';
    const canManageShift = allowed('cashier.shift_management');

    root.innerHTML = `
      <div class="lp-shell ${state.activeTab === 'pos' ? 'cp-pos-active' : ''}">
        <header class="lp-header">
          <div class="lp-header-top">
            <div class="lp-brand">
              <img class="lp-brand-logo" src="/images/logo.png" alt="LIMRA" />
              <div>
                <div class="lp-brand-title">LIMRA Cashier Counter</div>
                <span class="lp-brand-sub">Fast POS Billing, Receipts &amp; Shift Desk</span>
              </div>
            </div>
            <div class="lp-user-bar">
              <span id="cp-net-pill" class="cp-status-pill ${state.online ? '' : 'offline'}">
                <span class="cp-status-dot"></span>
                <span>${state.online ? 'Online' : 'Offline Draft Safe'}</span>
              </span>
              <button type="button" id="cp-autoprint-pill" class="cp-autoprint-pill ${state.autoPrint ? 'on' : 'off'}" aria-pressed="${state.autoPrint}" title="Toggle automatic 80mm KOT & Customer Bill printing">
                🖨️ Auto-Print: ${state.autoPrint ? 'ON' : 'OFF'}
              </button>
              <button type="button" id="cp-shift-pill" class="lp-badge brand" style="border:none;cursor:${canManageShift ? 'pointer' : 'default'};" title="${canManageShift ? 'Click to open or close cash shift' : 'Shift management restricted to Manager/Admin'}">💼 ${esc(shiftLabel)}</button>
              <span class="lp-badge brand">👤 ${esc(liveMe?.email || 'Cashier')} (${esc(liveMe?.role || 'cashier')})</span>
              <button type="button" class="lp-btn ghost" id="cp-logout-btn">Logout</button>
            </div>
          </div>
          <nav class="lp-nav-tabs" id="cp-nav-tabs"></nav>
        </header>
        <main class="lp-main ${state.activeTab === 'pos' ? 'cp-pos-main' : ''}" id="cp-tab-body"></main>
        <div id="cp-modal-host"></div>
      </div>
    `;

    root.querySelector('#cp-logout-btn')?.addEventListener('click', async () => {
      if (typeof onLogout === 'function') await onLogout();
    });
    root.querySelector('#cp-autoprint-pill')?.addEventListener('click', (e) => {
      state.autoPrint = !state.autoPrint;
      try { localStorage.setItem(CASHIER_AUTOPRINT_KEY, state.autoPrint ? 'true' : 'false'); } catch {}
      const btn = e.currentTarget;
      btn.classList.toggle('on', state.autoPrint);
      btn.classList.toggle('off', !state.autoPrint);
      btn.setAttribute('aria-pressed', String(state.autoPrint));
      btn.textContent = `🖨️ Auto-Print: ${state.autoPrint ? 'ON' : 'OFF'}`;
      toast(state.autoPrint ? '🖨️ Auto-Print enabled (80mm KOT & Bill)' : '🖨️ Auto-Print paused (manual Print buttons still active)');
    });
    root.querySelector('#cp-shift-pill')?.addEventListener('click', () => {
      if (allowed('cashier.shift_management')) openShiftManagementModal();
    });

    renderNavTabs();
    renderActiveTabBody();
    syncHeaderHeightVar();

    if (typeof ResizeObserver !== 'undefined') {
      if (state.headerResizeObserver) {
        try { state.headerResizeObserver.disconnect(); } catch {}
      }
      const headerEl = root.querySelector('.lp-header');
      if (headerEl) {
        state.headerResizeObserver = new ResizeObserver(() => syncHeaderHeightVar());
        state.headerResizeObserver.observe(headerEl);
      }
    }
  };

  const updateHeaderBadges = () => {
    const netPill = root.querySelector('#cp-net-pill');
    if (netPill) {
      netPill.classList.toggle('offline', !state.online);
      const txt = netPill.querySelector('span:last-child');
      if (txt) txt.textContent = state.online ? 'Online' : 'Offline Draft Safe';
    }
    const shiftPill = root.querySelector('#cp-shift-pill');
    if (shiftPill) {
      shiftPill.textContent = state.activeShift
        ? `💼 Shift Open · Float ${inr(state.activeShift.opening_cash || 0)}`
        : '💼 Counter Ready';
    }

    const heldOrdersCount = state.allRecentOrders.filter((o) => {
      const st = String(o.status || '').toLowerCase();
      const ts = String(o.ticket_status || '').toUpperCase();
      return (st === 'hold' || ts === 'HOLD') && o.payment_status !== 'paid' && st !== 'cancelled' && st !== 'delivered';
    }).length;

    const pendingOnlineCount = state.allRecentOrders.filter(
      (o) =>
        ['delivery', 'takeaway', 'pickup'].includes(String(o.order_type || '').toLowerCase()) &&
        String(o.status || '').toLowerCase() === 'pending' &&
        String(o.ticket_status || '').toUpperCase() !== 'HOLD'
    ).length;

    const occupiedTablesCount = buildTableStates(state.allRecentOrders, TABLE_COUNT).filter(
      (t) => t.state !== 'free'
    ).length;

    const setBadge = (tabId, count) => {
      const b = root.querySelector(`#cp-badge-${tabId}`);
      if (!b) return;
      b.textContent = String(count);
      b.classList.toggle('lp-hidden', count <= 0);
    };
    setBadge('hold', heldOrdersCount);
    setBadge('online', pendingOnlineCount);
    setBadge('tables', occupiedTablesCount);
  };

  const switchTab = async (tabId) => {
    if (!getVisibleTabs().some((t) => t.id === tabId)) return;
    state.activeTab = tabId;
    state.mobileBillOpen = false;
    root.querySelector('.lp-shell')?.classList.toggle('cp-pos-active', tabId === 'pos');
    root.querySelector('#cp-tab-body')?.classList.toggle('cp-pos-main', tabId === 'pos');
    root.querySelectorAll('#cp-nav-tabs .lp-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabId);
    });
    renderActiveTabBody();
    syncHeaderHeightVar();
    if (tabId === 'daily') await fetchDailyOrders();
    else if (tabId === 'item_report') await fetchItemReportOrders();
    else if (tabId === 'full_sales') await fetchFullSalesOrders();
    else if (tabId === 'dispatch') await loadDispatchData();
    else if (tabId === 'stock') await loadStockItems();
    renderActiveTabBody();
  };

  // ── Tab 1: POS Billing Workstation ────────────────────────────────────────
  const getCartQtyByItemId = () => {
    const map = new Map();
    for (const entry of state.cart) {
      const k = String(entry.id);
      map.set(k, round2((map.get(k) || 0) + (Number(entry.qty) || 0)));
    }
    return map;
  };

  const syncCatalogCartBadges = () => {
    const host = root.querySelector('#cp-pos-catalog');
    if (!host) return;
    const qtyMap = getCartQtyByItemId();
    host.querySelectorAll('[data-item-id]').forEach((card) => {
      const id = String(card.dataset.itemId || '');
      const qty = qtyMap.get(id) || 0;
      card.classList.toggle('in-cart', qty > 0);
      let badge = card.querySelector('.cp-dish-qty-badge');
      if (qty > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'cp-dish-qty-badge';
          card.prepend(badge);
        }
        badge.textContent = `×${qty}`;
      } else if (badge) {
        badge.remove();
      }
    });
  };

  const renderPosCatalog = () => {
    const host = root.querySelector('#cp-pos-catalog');
    if (!host) return;
    const filtered = filterCashierCatalog(buildMergedCatalog(), {
      query: state.catSearch,
      category: state.catCategory,
      diet: state.catDiet
    });

    host.className = '';
    if (!filtered.length) {
      const emptyMsg =
        state.catCategory === 'combos' || state.catCategory === 'combo'
          ? '🍱 No active combos configured yet.'
          : `No dishes match "${esc(state.catSearch)}".`;
      host.innerHTML = `<div class="lp-card lp-muted" style="text-align:center;padding:24px;">${emptyMsg}</div>`;
      return;
    }

    const cartQtyMap = getCartQtyByItemId();

    if (state.catView === 'list') {
      host.innerHTML = `<div class="cp-catalog-list">${filtered
        .map((item) => {
          const soldOut = item.available === false;
          const isNonVeg = inferDishDiet(item) === 'nonveg';
          const inCartQty = cartQtyMap.get(String(item.id)) || 0;
          const { primary, fallback } = resolveDishImageUrls(item);
          return `
            <div class="cp-dish-row ${soldOut ? 'soldout' : ''} ${inCartQty > 0 ? 'in-cart' : ''}" data-item-id="${esc(item.id)}" style="position:relative;">
              ${inCartQty > 0 ? `<span class="cp-dish-qty-badge" style="position:static;margin-right:4px;">×${inCartQty}</span>` : ''}
              <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
                <img src="${esc(primary)}" alt="${esc(item.name)}" loading="lazy" style="width:40px;height:40px;border-radius:8px;object-fit:cover;flex-shrink:0;background:#F1F5F9;" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${esc(fallback)}';}else{this.src='/images/food_biryani.png';}" />
                <span class="cp-diet-dot ${isNonVeg ? 'nonveg' : ''}"></span>
                <div style="min-width:0;">
                  <div style="font-weight:700;font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(item.name)}</div>
                  <div class="lp-muted" style="font-size:0.75rem;">${esc(categoryLabels[item.category] || item.category)}</div>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                ${soldOut ? `<span class="lp-badge bad">Sold Out</span>` : `<span class="cp-dish-price">${inr(item.price)}</span>`}
                <button type="button" class="cp-opt-btn" data-opt-id="${esc(item.id)}" ${soldOut ? 'disabled' : ''}>⚙️</button>
              </div>
            </div>`;
        })
        .join('')}</div>`;
    } else {
      host.innerHTML = `<div class="cp-catalog-grid">${filtered
        .map((item) => {
          const soldOut = item.available === false;
          const isNonVeg = inferDishDiet(item) === 'nonveg';
          const inCartQty = cartQtyMap.get(String(item.id)) || 0;
          const { primary, fallback } = resolveDishImageUrls(item);
          return `
            <div class="cp-dish-card ${soldOut ? 'soldout' : ''} ${inCartQty > 0 ? 'in-cart' : ''}" data-item-id="${esc(item.id)}">
              ${inCartQty > 0 ? `<span class="cp-dish-qty-badge">×${inCartQty}</span>` : ''}
              <img class="cp-dish-thumb" src="${esc(primary)}" alt="${esc(item.name)}" loading="lazy" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${esc(fallback)}';}else{this.src='/images/food_biryani.png';}" />
              <div class="cp-dish-meta">
                <span class="cp-diet-dot ${isNonVeg ? 'nonveg' : ''}" title="${isNonVeg ? 'Non-Veg' : 'Veg'}"></span>
                ${soldOut ? `<span class="lp-badge bad">Sold Out</span>` : `<span class="lp-muted" style="font-size:0.7rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(categoryLabels[item.category] || item.category)}</span>`}
              </div>
              <div class="cp-dish-name">${esc(item.name)}</div>
              <div class="cp-dish-foot">
                <span class="cp-dish-price">${inr(item.price)}</span>
                <button type="button" class="cp-opt-btn" data-opt-id="${esc(item.id)}" ${soldOut ? 'disabled' : ''}>+ Opt</button>
              </div>
            </div>`;
        })
        .join('')}</div>`;
    }

    const allMap = new Map(buildMergedCatalog().map((it) => [String(it.id), it]));
    host.querySelectorAll('[data-item-id]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-opt-id]')) return;
        const item = allMap.get(String(card.dataset.itemId));
        if (item && item.available !== false) addItemToCart(item, { qty: 1 });
      });
    });
    host.querySelectorAll('[data-opt-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = allMap.get(String(btn.dataset.optId));
        if (item && item.available !== false) openVariantModal(item);
      });
    });
  };

  const updateMobileBillBar = (billing) => {
    const bar = root.querySelector('#cp-mobile-bill-bar');
    if (!bar) return;
    const count = billing?.itemCount || 0;
    const grand = billing?.grandTotal || 0;
    bar.innerHTML = `
      <div class="cp-mobile-bill-summary">
        <span class="cp-mobile-bill-count">🧾 ${count} item${count === 1 ? '' : 's'}</span>
        <strong class="cp-mobile-bill-total">${inr(grand)}</strong>
      </div>
      <button type="button" id="cp-open-mobile-bill-btn" class="lp-btn sm success cp-mobile-bill-btn" style="background:#059669;border-color:#059669;color:#ffffff;">
        ${state.mobileBillOpen ? 'Hide Bill ▼' : 'View Bill & Settle ▲'}
      </button>
    `;
    bar.querySelector('#cp-open-mobile-bill-btn')?.addEventListener('click', () => {
      setMobileBillOpen(!state.mobileBillOpen);
      updateMobileBillBar(getCurrentBilling());
    });
  };

  const renderPosRightPanel = () => {
    const panel = root.querySelector('#cp-pos-cart-panel');
    if (!panel) return;
    const billing = getCurrentBilling();
    const guardrails = getGuardrails();
    const flexDisc = computeFlexibleDiscountPct({
      mode: state.discountMode,
      value: state.discountValue,
      subtotal: billing.subtotal
    });
    const discPolicy = evaluateCashierDiscountPolicy({
      role: liveMe?.role,
      toggles: liveMe?.sectionToggles,
      guardrails,
      requestedPct: flexDisc.mode === 'pct' ? flexDisc.discountPct : 0,
      requestedAmt: flexDisc.mode === 'flat' ? flexDisc.discountAmount : 0,
      subtotal: billing.subtotal,
      pinUnlocked: Boolean(state.pinUnlockedBy)
    });
    const canEditDiscount =
      allowed('cashier.void_discount') || Boolean(state.pinUnlockedBy) || Number(guardrails.max_discount_pct || 0) > 0;
    const canHold = allowed('cashier.hold_orders');
    const canKot = allowed('cashier.kot_print');
    const canEditPrice = allowed('cashier.edit_item_price');
    const canLookupCustomer = allowed('cashier.customer_lookup');

    const totalQty = round2(state.cart.reduce((s, c) => s + (Number(c.qty) || 0), 0));
    const totalGst = round2((billing.cgstAmt || 0) + (billing.sgstAmt || 0));
    const hasCustInfo = Boolean(
      state.customerName.trim() ||
      state.customerPhone.trim() ||
      (state.orderType === 'delivery' && (state.customerAddress.trim() || state.deliveryFee > 0)) ||
      state.notes.trim() ||
      state.coupon
    );
    const custPillText = state.customerName.trim()
      ? state.customerName.trim().slice(0, 12)
      : state.customerPhone.trim()
      ? state.customerPhone.trim().slice(-10)
      : 'Details';

    panel.classList.toggle('mobile-open', state.mobileBillOpen);
    panel.innerHTML = `
      <div class="lp-card cp-cart-card" style="position:relative;">
        <div class="cp-bill-topbar">
          <div class="cp-order-types">
            <button type="button" class="cp-type-btn ${state.orderType === 'table' ? 'active' : ''}" data-otype="table">🍽️ Table</button>
            <button type="button" class="cp-type-btn ${state.orderType === 'takeaway' ? 'active' : ''}" data-otype="takeaway">🥡 Takeaway</button>
            <button type="button" class="cp-type-btn ${state.orderType === 'delivery' ? 'active' : ''}" data-otype="delivery">🛵 Delivery</button>
          </div>
          ${
            state.orderType === 'table'
              ? `<select id="cp-table-sel" class="cp-inline-table-sel" aria-label="Table number">
                   ${Array.from({ length: TABLE_COUNT }, (_, i) => i + 1)
                     .map((n) => `<option value="${n}" ${n === state.tableNumber ? 'selected' : ''}>T-${n}</option>`)
                     .join('')}
                 </select>`
              : ''
          }
          <button type="button" id="cp-cust-pill-btn" class="cp-cust-pill-btn ${hasCustInfo ? 'filled' : ''} ${state.custDrawerOpen ? 'active' : ''}" title="Customer, Address, Coupon &amp; Notes">
            👤 ${esc(custPillText)}
          </button>
          ${
            state.cart.length
              ? `<button type="button" id="cp-clear-cart-btn" class="cp-clear-icon-btn" title="Void / Clear Cart" aria-label="Clear cart">🗑️</button>`
              : ''
          }
          <button type="button" class="lp-btn sm ghost cp-bill-close-btn" id="cp-close-mobile-bill-btn" aria-label="Close bill drawer">✕</button>
        </div>

        ${
          state.orderType === 'delivery'
            ? `<button type="button" id="cp-deliv-mini-bar" class="cp-deliv-mini-bar" style="width:100%;text-align:left;cursor:pointer;">
                 <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                   📍 ${esc(state.customerAddress.trim() || 'Set Delivery Address & Customer')}
                 </span>
                 <span style="flex-shrink:0;font-weight:800;">Fee ${inr(state.deliveryFee)} · ✎ Edit</span>
               </button>`
            : ''
        }

        ${
          state.custDrawerOpen
            ? `<div class="cp-cust-drawer" id="cp-cust-drawer">
                 <div class="cp-cust-drawer-head">
                   <span>👤 Customer, Delivery &amp; Bill Details ${state.activeOrderNumber ? `(#${esc(state.activeOrderNumber)})` : ''}</span>
                   <button type="button" class="lp-btn sm ghost" id="cp-close-cust-drawer" style="min-height:26px;padding:0 8px;">Done ✕</button>
                 </div>
                 <div class="cp-form-grid-compact">
                   <input id="cp-cust-name" class="lp-input" placeholder="Customer name${state.orderType === 'delivery' ? ' *' : ' (opt)'}" value="${esc(state.customerName)}" />
                   <input id="cp-cust-phone" class="lp-input" type="tel" placeholder="${canLookupCustomer ? 'Phone (auto-fill)' : 'Phone'}" value="${esc(state.customerPhone)}" />
                 </div>
                 ${
                   state.orderType === 'delivery'
                     ? `<div class="cp-form-grid-compact">
                          <input id="cp-cust-addr" class="lp-input" placeholder="Area / Address / Landmark" value="${esc(state.customerAddress)}" />
                          <input id="cp-deliv-fee" class="lp-input" type="number" min="0" step="5" placeholder="Delivery Fee ₹" value="${state.deliveryFee || ''}" />
                        </div>`
                     : ''
                 }
                 <input id="cp-kitchen-notes" class="lp-input" placeholder="📝 Kitchen / Bill note (optional)…" value="${esc(state.notes)}" style="min-height:32px;padding:4px 8px;font-size:0.8rem;" />
                 <div class="cp-inline-row">
                   <input id="cp-coupon-input" class="lp-input" placeholder="🏷️ Promo coupon code" value="${esc(state.couponCodeInput)}" ${state.coupon ? 'readonly' : ''} style="min-height:32px;padding:4px 8px;font-size:0.8rem;" />
                   ${
                     state.coupon
                       ? `<button type="button" class="lp-btn sm warn" id="cp-remove-coupon" style="min-height:32px;">✕ ${esc(state.coupon.discount_pct)}%</button>`
                       : `<button type="button" class="lp-btn sm ghost" id="cp-apply-coupon" style="min-height:32px;">Apply</button>`
                   }
                 </div>
               </div>`
            : ''
        }

        <div class="cp-cart-ledger cp-bill-scroll">
          <div class="cp-ledger-head">
            <span>Item${state.cart.length ? ` (${state.cart.length} · ${totalQty})` : ''}</span>
            <span style="text-align:center;">Qty</span>
            <span style="text-align:right;">Amt</span>
            <span></span>
          </div>
          ${
            state.cart.length
              ? state.cart
                  .map(
                    (c, idx) => `
                  <div class="cp-ledger-row">
                    <div class="cp-ledger-item-info">
                      <div class="cp-ledger-name">
                        ${esc(c.name)}${c.variantName ? ` <span class="lp-badge" style="font-size:0.68rem;">${esc(c.variantName)}</span>` : ''}
                      </div>
                      <div class="cp-ledger-rate">
                        <span>@${inr(c.price)}</span>
                        ${canEditPrice ? `<button type="button" class="lp-btn sm ghost" data-edit-price="${idx}" style="padding:0 5px;min-height:18px;font-size:0.7rem;margin-left:4px;">✎</button>` : ''}
                        ${c.note ? ` · <i>${esc(c.note)}</i>` : ''}
                      </div>
                    </div>
                    <div class="cp-qty-pill">
                      <button type="button" class="cp-qty-btn" data-cdec="${idx}" aria-label="Decrease quantity">−</button>
                      <span class="cp-qty-val">${c.qty}</span>
                      <button type="button" class="cp-qty-btn" data-cinc="${idx}" aria-label="Increase quantity">+</button>
                    </div>
                    <div class="cp-ledger-amt">${inr(round2(c.price * c.qty))}</div>
                    <button type="button" class="cp-cart-remove-btn" data-crem="${idx}" title="Remove item" aria-label="Remove item">✕</button>
                  </div>`
                  )
                  .join('')
              : `<div class="lp-muted" style="text-align:center;padding:34px 12px;font-size:0.84rem;">Tap dishes on the left to build the bill.</div>`
          }
        </div>

        <div class="cp-bill-footer">
          <div class="cp-footer-totals-strip">
            <div class="cp-footer-meta-col">
              <div class="cp-footer-subline">
                ${state.cart.length} item${state.cart.length === 1 ? '' : 's'} · Sub <b>${inr(billing.subtotal)}</b> · GST <b>${inr(totalGst)}</b>${billing.deliveryFee > 0 ? ` · Del <b>${inr(billing.deliveryFee)}</b>` : ''}${billing.discountAmt > 0 ? ` · <b style="color:#059669;">−${inr(billing.discountAmt)}</b>` : ''}
              </div>
              <div class="cp-disc-inline">
                <span style="font-size:0.74rem;font-weight:700;color:#475569;">🏷️ Disc</span>
                <div class="cp-disc-mode-seg" role="group" aria-label="Discount type">
                  <button type="button" class="cp-disc-mode-btn ${state.discountMode !== 'flat' ? 'active' : ''}" data-disc-mode="pct" ${!canEditDiscount ? 'disabled' : ''}>%</button>
                  <button type="button" class="cp-disc-mode-btn ${state.discountMode === 'flat' ? 'active' : ''}" data-disc-mode="flat" ${!canEditDiscount ? 'disabled' : ''}>₹</button>
                </div>
                <input id="cp-disc-val" class="lp-input" type="number" min="0" step="1" style="width:62px;min-height:26px;padding:2px 6px;font-size:0.78rem;text-align:center;" placeholder="${!canEditDiscount ? 'PIN' : '0'}" value="${state.discountValue || ''}" ${!canEditDiscount ? 'readonly' : ''} />
                ${
                  !canEditDiscount || discPolicy.requiresPin
                    ? `<button type="button" class="lp-btn sm warn" id="cp-unlock-disc" style="min-height:26px;padding:0 6px;font-size:0.72rem;">🔐 PIN</button>`
                    : state.pinUnlockedBy
                    ? `<span class="lp-badge ok" style="font-size:0.7rem;">PIN</span>`
                    : ''
                }
              </div>
            </div>
            <div class="cp-footer-grand-col">
              <span class="cp-footer-grand-label">Grand Total</span>
              <span class="cp-footer-grand-val">${inr(billing.grandTotal)}</span>
            </div>
          </div>

          <div class="cp-bill-actions">
            ${canHold ? `<button type="button" class="lp-btn warn cp-hold-btn" id="cp-hold-btn">⏸️ Hold (F1)</button>` : ''}
            ${canKot ? `<button type="button" class="lp-btn ghost" id="cp-kot-btn">🖨️ KOT</button>` : ''}
            <button type="button" class="lp-btn success cp-settle-btn" id="cp-settle-btn" style="background:#059669;border-color:#059669;color:#ffffff;">✅ Settle ${inr(billing.grandTotal)} (F2)</button>
          </div>
        </div>
      </div>
    `;

    updateMobileBillBar(billing);

    panel.querySelector('#cp-cust-pill-btn')?.addEventListener('click', () => {
      state.custDrawerOpen = !state.custDrawerOpen;
      renderPosRightPanel();
    });
    panel.querySelector('#cp-deliv-mini-bar')?.addEventListener('click', () => {
      state.custDrawerOpen = !state.custDrawerOpen;
      renderPosRightPanel();
    });
    panel.querySelector('#cp-close-cust-drawer')?.addEventListener('click', () => {
      state.custDrawerOpen = false;
      renderPosRightPanel();
    });

    panel.querySelector('#cp-close-mobile-bill-btn')?.addEventListener('click', () => {
      setMobileBillOpen(false);
      updateMobileBillBar(getCurrentBilling());
    });

    panel.querySelectorAll('[data-otype]').forEach((b) => {
      b.addEventListener('click', () => {
        state.orderType = b.dataset.otype;
        persistDraft();
        renderPosRightPanel();
      });
    });
    panel.querySelector('#cp-table-sel')?.addEventListener('change', (e) => {
      state.tableNumber = Number(e.target.value || 1);
      persistDraft();
    });
    panel.querySelector('#cp-cust-phone')?.addEventListener('input', (e) => {
      state.customerPhone = e.target.value;
      persistDraft();
      if (canLookupCustomer) {
        const cleanDigits = String(state.customerPhone || '').replace(/\D/g, '').slice(-10);
        if (cleanDigits.length === 10) {
          const matchedOrder = state.allRecentOrders.find((o) =>
            String(o.customer_phone || '').replace(/\D/g, '').endsWith(cleanDigits)
          );
          if (matchedOrder) {
            if (!state.customerName && matchedOrder.customer_name && matchedOrder.customer_name !== 'Walk-in Guest') {
              state.customerName = matchedOrder.customer_name;
              const nameInp = panel.querySelector('#cp-cust-name');
              if (nameInp) nameInp.value = state.customerName;
            }
            if (state.orderType === 'delivery' && !state.customerAddress && (matchedOrder.delivery_notes || matchedOrder.landmark)) {
              state.customerAddress = matchedOrder.delivery_notes || matchedOrder.landmark;
              const addrInp = panel.querySelector('#cp-cust-addr');
              if (addrInp) addrInp.value = state.customerAddress;
            }
            persistDraft();
          }
        }
      }
    });
    panel.querySelector('#cp-cust-name')?.addEventListener('input', (e) => {
      state.customerName = e.target.value;
      persistDraft();
    });
    panel.querySelector('#cp-cust-addr')?.addEventListener('input', (e) => {
      state.customerAddress = e.target.value;
      persistDraft();
    });
    panel.querySelector('#cp-deliv-fee')?.addEventListener('input', (e) => {
      state.deliveryFee = Math.max(0, Number(e.target.value || 0));
      persistDraft();
      renderPosRightPanel();
    });
    panel.querySelector('#cp-kitchen-notes')?.addEventListener('input', (e) => {
      state.notes = e.target.value;
      persistDraft();
    });
    panel.querySelector('#cp-coupon-input')?.addEventListener('input', (e) => {
      state.couponCodeInput = e.target.value.toUpperCase();
      persistDraft();
    });

    panel.querySelectorAll('[data-cdec]').forEach((b) =>
      b.addEventListener('click', () => changeCartQty(Number(b.dataset.cdec), -1))
    );
    panel.querySelectorAll('[data-cinc]').forEach((b) =>
      b.addEventListener('click', () => changeCartQty(Number(b.dataset.cinc), 1))
    );
    panel.querySelectorAll('[data-crem]').forEach((b) =>
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.crem);
        if (state.cart[idx]) {
          state.cart.splice(idx, 1);
          persistDraft();
          renderPosRightPanel();
          syncCatalogCartBadges();
        }
      })
    );
    panel.querySelectorAll('[data-edit-price]').forEach((b) => {
      b.addEventListener('click', () => {
        if (!allowed('cashier.edit_item_price')) {
          return toast('Item price override is locked by Administrator.', true);
        }
        const idx = Number(b.dataset.editPrice);
        const item = state.cart[idx];
        if (!item) return;
        openModal(
          `
          <div class="lp-card-title">
            <span>✎ Edit Price — ${esc(item.name)}</span>
            <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
          </div>
          <label class="lp-field-label" for="cp-edit-item-price-inp">Custom Unit Price (₹)</label>
          <input id="cp-edit-item-price-inp" class="lp-input" type="number" min="0" step="1" value="${Number(item.price || 0)}" />
          <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;">
            <button type="button" class="lp-btn sm ghost" data-close-modal>Cancel</button>
            <button type="button" class="lp-btn sm success" id="cp-save-item-price-btn">Apply Price</button>
          </div>
          `,
          (modal) => {
            modal.querySelector('#cp-save-item-price-btn')?.addEventListener('click', () => {
              const nextPrice = Number(modal.querySelector('#cp-edit-item-price-inp')?.value);
              if (!Number.isFinite(nextPrice) || nextPrice < 0) {
                return toast('Enter a valid non-negative price.', true);
              }
              item.price = round2(nextPrice);
              persistDraft();
              closeModal();
              renderPosRightPanel();
              toast(`Updated ${item.name} price to ${inr(item.price)}`);
            });
          }
        );
      });
    });

    panel.querySelector('#cp-apply-coupon')?.addEventListener('click', async () => {
      const code = String(state.couponCodeInput || '').trim().toUpperCase();
      if (!code) return toast('Enter a coupon code.', true);
      try {
        const rows = await staffFetch('/api/db', {
          method: 'POST',
          body: { action: 'select', table: 'coupons', filter: { code }, options: { limit: 1 } }
        });
        const found = Array.isArray(rows) ? rows[0] : null;
        if (!found || !formatCouponDateValid(found)) {
          return toast(`Coupon "${code}" is invalid, expired, or usage limit reached.`, true);
        }
        const sub = getCurrentBilling().subtotal;
        if (Number(found.min_bill || 0) > sub) {
          return toast(`Minimum bill ${inr(found.min_bill)} required for ${code}.`, true);
        }
        state.coupon = found;
        state.discountValue = 0;
        persistDraft();
        renderPosRightPanel();
        toast(`Coupon ${code} (${found.discount_pct}% OFF) applied!`);
      } catch (e) {
        toast(e.message || 'Coupon lookup failed', true);
      }
    });

    panel.querySelector('#cp-remove-coupon')?.addEventListener('click', () => {
      state.coupon = null;
      state.couponCodeInput = '';
      persistDraft();
      renderPosRightPanel();
    });

    panel.querySelector('#cp-unlock-disc')?.addEventListener('click', () => {
      openManagerPinModal({
        actionLabel: 'Manager PIN for Discount',
        onVerified: (staff) => {
          state.pinUnlockedBy = staff;
          renderPosRightPanel();
        }
      });
    });

    const handleDiscountChange = (overrideMode = null) => {
      const nextMode = overrideMode || state.discountMode || 'pct';
      const rawVal = Math.max(0, Number(panel.querySelector('#cp-disc-val')?.value || 0));
      const flex = computeFlexibleDiscountPct({ mode: nextMode, value: rawVal, subtotal: billing.subtotal });
      const check = evaluateCashierDiscountPolicy({
        role: liveMe?.role,
        toggles: liveMe?.sectionToggles,
        guardrails: getGuardrails(),
        requestedPct: flex.mode === 'pct' ? flex.discountPct : 0,
        requestedAmt: flex.mode === 'flat' ? flex.discountAmount : 0,
        subtotal: billing.subtotal,
        pinUnlocked: Boolean(state.pinUnlockedBy)
      });
      if (check.requiresPin) {
        openManagerPinModal({
          actionLabel: `Manager PIN Required (Discount > ${check.maxAllowedPct}%)`,
          onVerified: (staff) => {
            state.pinUnlockedBy = staff;
            state.discountMode = flex.mode;
            state.discountValue = flex.mode === 'pct' ? flex.discountPct : flex.rawValue;
            persistDraft();
            renderPosRightPanel();
          }
        });
        renderPosRightPanel();
        return;
      }
      state.discountMode = flex.mode;
      state.discountValue = flex.mode === 'pct' ? flex.discountPct : flex.rawValue;
      persistDraft();
      renderPosRightPanel();
    };
    panel.querySelectorAll('[data-disc-mode]').forEach((b) => {
      b.addEventListener('click', () => handleDiscountChange(b.dataset.discMode));
    });
    panel.querySelector('#cp-disc-val')?.addEventListener('change', () => handleDiscountChange(state.discountMode));

    panel.querySelector('#cp-clear-cart-btn')?.addEventListener('click', () => {
      const performClear = () => {
        resetCartDraft();
        renderPosRightPanel();
        syncCatalogCartBadges();
        toast('Cart cleared');
      };
      const needsVoidPin =
        state.loadedOrderIds.length > 0 &&
        (!allowed('cashier.void_discount') || getGuardrails().require_pin_for_void_refund);
      if (needsVoidPin && !isPrivileged() && !state.pinUnlockedBy) {
        openManagerPinModal({
          actionLabel: 'Manager PIN to Void / Clear Loaded Bill',
          onVerified: () => performClear()
        });
      } else {
        performClear();
      }
    });

    panel.querySelector('#cp-hold-btn')?.addEventListener('click', triggerHoldBill);
    panel.querySelector('#cp-kot-btn')?.addEventListener('click', triggerFireKot);
    panel.querySelector('#cp-settle-btn')?.addEventListener('click', triggerSettleBill);
  };

  const renderPosTab = (container) => {
    const categoryButtons = [
      { id: 'all', label: 'All Items', emoji: '🍽️' },
      ...categoryTabOrder.map((c) => ({
        id: c === 'combo' ? 'combos' : c,
        label: categoryLabels[c] || c,
        emoji: categoryEmojis[c] || '🍽️'
      }))
    ];

    container.innerHTML = `
      <div class="cp-pos-grid">
        <section class="lp-card cp-catalog-pane">
          <div class="cp-toolbar">
            <div class="cp-search-wrap">
              <input id="cp-cat-search" class="lp-input" placeholder="Search dish, combo, ID, barcode…" value="${esc(state.catSearch)}" />
            </div>
            <div class="cp-seg">
              <button type="button" class="cp-seg-btn ${state.catDiet === 'all' ? 'active' : ''}" data-diet="all">All</button>
              <button type="button" class="cp-seg-btn ${state.catDiet === 'veg' ? 'active' : ''}" data-diet="veg">🟢 Veg</button>
              <button type="button" class="cp-seg-btn ${state.catDiet === 'nonveg' ? 'active' : ''}" data-diet="nonveg">🔴 Non-Veg</button>
            </div>
            <div class="cp-seg">
              <button type="button" class="cp-seg-btn ${state.catView === 'grid' ? 'active' : ''}" data-view="grid">⊞ Tiles</button>
              <button type="button" class="cp-seg-btn ${state.catView === 'list' ? 'active' : ''}" data-view="list">☰ List</button>
            </div>
          </div>
          <div class="cp-cat-strip" id="cp-cat-strip">
            ${categoryButtons
              .map(
                (c) => `
              <button type="button" class="cp-cat-pill ${state.catCategory === c.id ? 'active' : ''}" data-cat="${esc(c.id)}">
                <span>${c.emoji}</span>
                <span>${esc(c.label)}</span>
              </button>`
              )
              .join('')}
          </div>
          <div id="cp-pos-catalog"></div>
        </section>
        <aside id="cp-pos-cart-panel" class="cp-bill-pane ${state.mobileBillOpen ? 'mobile-open' : ''}"></aside>
      </div>
      <div id="cp-mobile-bill-backdrop" class="cp-mobile-bill-backdrop ${state.mobileBillOpen ? 'open' : ''}"></div>
      <div id="cp-mobile-bill-bar" class="cp-mobile-bill-bar"></div>
    `;

    container.querySelector('#cp-mobile-bill-backdrop')?.addEventListener('click', () => {
      setMobileBillOpen(false);
      updateMobileBillBar(getCurrentBilling());
    });

    container.querySelector('#cp-cat-search')?.addEventListener('input', (e) => {
      state.catSearch = e.target.value;
      renderPosCatalog();
    });
    container.querySelectorAll('[data-diet]').forEach((b) => {
      b.addEventListener('click', () => {
        state.catDiet = b.dataset.diet;
        container.querySelectorAll('[data-diet]').forEach((x) => x.classList.toggle('active', x === b));
        renderPosCatalog();
      });
    });
    container.querySelectorAll('[data-view]').forEach((b) => {
      b.addEventListener('click', () => {
        state.catView = b.dataset.view;
        container.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
        renderPosCatalog();
      });
    });
    container.querySelectorAll('[data-cat]').forEach((b) => {
      b.addEventListener('click', () => {
        state.catCategory = b.dataset.cat;
        container.querySelectorAll('[data-cat]').forEach((x) => x.classList.toggle('active', x === b));
        renderPosCatalog();
      });
    });

    renderPosCatalog();
    renderPosRightPanel();
  };

  // ── Tab 1b: Dedicated Hold Orders Tab + Full In-Place Hold Order & Discount Editor ──
  const computeHoldOrderBilling = (ord, { mode = null, value = null, itemsOverride = null, deliveryFeeOverride = null } = {}) => {
    const parsedMeta = parseNotesBillingMetadata(ord.notes || '');
    const rawItems = Array.isArray(itemsOverride) ? itemsOverride : Array.isArray(ord.items) ? ord.items : [];
    const activeItems = rawItems
      .map((it) => ({
        name: it.item_name || it.name || 'Item',
        price: Number(it.unit_price ?? it.price ?? 0),
        qty: Number(it.quantity ?? it.qty ?? 1)
      }))
      .filter((it) => it.qty > 0);
    const rawSubtotal = round2(activeItems.reduce((s, it) => s + it.price * it.qty, 0));

    let discMode = mode;
    let discVal = value;
    if (discMode === null || discVal === null) {
      const storedPct = Number(ord.discount_pct ?? parsedMeta.discountPct ?? 0) || 0;
      const storedAmt = Number(ord.discount_amount ?? parsedMeta.discountAmt ?? 0) || 0;
      if (storedPct > 0) {
        discMode = 'pct';
        discVal = storedPct;
      } else if (storedAmt > 0) {
        discMode = 'flat';
        discVal = storedAmt;
      } else {
        discMode = 'pct';
        discVal = 0;
      }
    }

    const flex = computeFlexibleDiscountPct({ mode: discMode, value: discVal, subtotal: rawSubtotal });
    const deliveryFee =
      deliveryFeeOverride !== null
        ? Math.max(0, Number(deliveryFeeOverride) || 0)
        : Number(ord.delivery_fee ?? parsedMeta.deliveryFee ?? 0) || 0;

    const billing = calculateOrderBilling({
      items: activeItems,
      deliveryFee,
      discountPct: flex.discountPct,
      discountAmt: flex.discountPct > 0 ? 0 : flex.discountAmount,
      cgstRate: Number(state.printerSettings?.cgst_rate ?? parsedMeta.cgstRate ?? 2.5),
      sgstRate: Number(state.printerSettings?.sgst_rate ?? parsedMeta.sgstRate ?? 2.5)
    });

    return { ...billing, flex };
  };

  const persistHoldOrderMutation = async ({
    ord,
    editedItems = null,
    removedDbItemIds = [],
    discountMode = 'pct',
    discountValue = 0,
    customerName = null,
    customerPhone = null,
    tableNumber = null,
    baseNotes = null,
    pinStaff = null
  }) => {
    const activeItems = (Array.isArray(editedItems) ? editedItems : (ord.items || [])).filter(
      (it) => Number(it.quantity ?? it.qty ?? 0) > 0
    );
    const billing = computeHoldOrderBilling(ord, {
      mode: discountMode,
      value: discountValue,
      itemsOverride: activeItems
    });
    const flex = billing.flex;
    const existingMeta = parseNotesBillingMetadata(ord.notes || '');
    const cleanBase =
      baseNotes !== null
        ? String(baseNotes).trim()
        : String(ord.notes || '')
            .replace(/\[(?:DISC_PCT|DISC_AMT|COUPON|DELIVERY_FEE|CGST_RATE|SGST_RATE|PIN_AUTH):[^\]]*\]/gi, '')
            .trim();
    const newMeta = formatNotesBillingMetadata({
      discountPct: flex.discountPct,
      discountAmt: flex.discountPct > 0 ? 0 : flex.discountAmount,
      couponCode: existingMeta.couponCode || null,
      deliveryFee: Number(ord.delivery_fee ?? existingMeta.deliveryFee ?? 0) || 0,
      cgstRate: billing.cgstRate,
      sgstRate: billing.sgstRate
    });
    const pinTag = pinStaff ? `[PIN_AUTH: ${pinStaff.name || 'Manager'}]` : '';
    const nextNotes = [newMeta, pinTag, cleanBase].filter(Boolean).join(' ').trim();

    const kotDeltaItems = [];

    // 1. Persist item deltas if editedItems supplied
    if (Array.isArray(editedItems)) {
      const toInsert = [];
      for (const it of editedItems) {
        const qty = Number(it.quantity ?? it.qty ?? 0);
        const unitPrice = Number(it.unit_price ?? it.price ?? 0);
        const itemName = it.item_name || it.name || 'Item';
        if (!it.dbItemId) {
          if (qty > 0) {
            toInsert.push({
              order_id: ord.id,
              menu_item_id: it.menu_item_id || null,
              item_name: itemName,
              unit_price: unitPrice,
              quantity: qty,
              line_total: round2(qty * unitPrice),
              notes: it.notes || null
            });
            kotDeltaItems.push({ item_name: itemName, quantity: qty, unit_price: unitPrice, notes: it.notes || '' });
          }
        } else if (qty <= 0) {
          removedDbItemIds.push(it.dbItemId);
        } else if (qty !== Number(it.originalQty || 0)) {
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'update',
              table: 'order_items',
              filter: { id: it.dbItemId },
              data: { quantity: qty, unit_price: unitPrice, line_total: round2(qty * unitPrice) }
            }
          }).catch(() => {});
          const diff = round2(qty - Number(it.originalQty || 0));
          if (diff > 0) {
            kotDeltaItems.push({ item_name: itemName, quantity: diff, unit_price: unitPrice, notes: 'ADD-ON' });
          }
        }
      }

      if (toInsert.length > 0) {
        await staffFetch('/api/db', {
          method: 'POST',
          body: { action: 'insert', table: 'order_items', data: toInsert }
        }).catch(() => {});
      }

      const uniqueRemoved = Array.from(new Set(removedDbItemIds.filter(Boolean)));
      for (const rmId of uniqueRemoved) {
        try {
          await staffFetch('/api/db', {
            method: 'POST',
            body: { action: 'delete', table: 'order_items', filter: { id: rmId } }
          });
        } catch {
          // Cashier role fallback: zero out quantity/line_total when DELETE is admin-only
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'update',
              table: 'order_items',
              filter: { id: rmId },
              data: { quantity: 0, line_total: 0, notes: '[REMOVED]' }
            }
          }).catch(() => {});
        }
      }
    }

    // 2. Persist order totals, discount, customer/table & notes
    const orderPatch = {
      discount_pct: flex.discountPct,
      discount_amount: billing.discountAmt,
      taxable_amount: billing.taxableAmount,
      cgst_amount: billing.cgstAmt,
      sgst_amount: billing.sgstAmt,
      round_off_amount: billing.roundOff,
      total_amount: billing.grandTotal,
      notes: nextNotes,
      ...(customerName !== null ? { customer_name: customerName || 'Walk-in Guest' } : {}),
      ...(customerPhone !== null ? { customer_phone: customerPhone || '9999999999' } : {}),
      ...(tableNumber !== null ? { table_number: Number(tableNumber) } : {}),
      updated_at: new Date().toISOString()
    };

    try {
      await staffFetch('/api/db', {
        method: 'POST',
        body: { action: 'update', table: 'orders', filter: { id: ord.id }, data: orderPatch }
      });
    } catch {
      await staffFetch('/api/db', {
        method: 'POST',
        body: {
          action: 'update',
          table: 'orders',
          filter: { id: ord.id },
          data: { total_amount: billing.grandTotal, notes: nextNotes, updated_at: new Date().toISOString() }
        }
      }).catch(async () => {
        await staffFetch('/api/orders', { method: 'PATCH', body: { id: ord.id, notes: nextNotes } });
      });
    }

    return { billing, nextNotes, kotDeltaItems, activeItems };
  };

  /** Full In-Place Hold Order & Discount Editor Modal (edit items, search+add dishes, % or ₹ discount, save, print, settle). */
  const openHoldOrderEditorModal = (ord) => {
    const initialBilling = computeHoldOrderBilling(ord);
    const guardrails = getGuardrails();
    const orderNum = ord.order_number || String(ord.id).slice(0, 6);
    const oType = String(ord.order_type || (ord.table_number ? 'table' : 'takeaway')).toLowerCase();
    const cleanInitialNotes = String(ord.notes || '')
      .replace(/\[(?:DISC_PCT|DISC_AMT|COUPON|DELIVERY_FEE|CGST_RATE|SGST_RATE|PIN_AUTH):[^\]]*\]/gi, '')
      .trim();

    const draft = {
      customerName: ord.customer_name || '',
      customerPhone: ord.customer_phone === '9999999999' ? '' : ord.customer_phone || '',
      tableNumber: Number(ord.table_number || 1),
      notes: cleanInitialNotes,
      discountMode: initialBilling.flex.mode, // 'pct' | 'flat'
      discountValue: initialBilling.flex.mode === 'pct' ? initialBilling.flex.discountPct : initialBilling.flex.rawValue,
      pinStaff: null,
      searchQuery: '',
      removedDbItemIds: [],
      items: (Array.isArray(ord.items) ? ord.items : [])
        .filter((it) => Number(it.quantity ?? it.qty ?? 1) > 0)
        .map((it) => ({
          dbItemId: it.id || null,
          originalQty: Number(it.quantity ?? it.qty ?? 1),
          menu_item_id: it.menu_item_id || null,
          item_name: it.item_name || it.name || 'Item',
          unit_price: Number(it.unit_price ?? it.price ?? 0),
          quantity: Number(it.quantity ?? it.qty ?? 1),
          notes: it.notes || ''
        }))
    };

    const renderEditorBody = (modal) => {
      const billing = computeHoldOrderBilling(ord, {
        mode: draft.discountMode,
        value: draft.discountValue,
        itemsOverride: draft.items
      });
      const canEditDiscount =
        allowed('cashier.void_discount') || Boolean(draft.pinStaff) || Number(guardrails.max_discount_pct || 0) > 0;
      const totalGst = round2((billing.cgstAmt || 0) + (billing.sgstAmt || 0));

      const q = draft.searchQuery.trim().toLowerCase();
      const searchHits = q
        ? filterCashierCatalog(buildMergedCatalog(), { query: q }).filter((it) => it.available !== false).slice(0, 8)
        : [];

      modal.innerHTML = `
        <div class="cp-hold-editor-head">
          <div>
            <strong style="font-size:1rem;color:#0F172A;">✏️ Edit Hold Order #${esc(orderNum)}</strong>
            <span class="lp-badge warn" style="margin-left:6px;">${oType === 'table' ? `Table ${draft.tableNumber}` : oType.toUpperCase()}</span>
          </div>
          <button type="button" class="lp-btn sm ghost" data-close-modal aria-label="Close editor">✕</button>
        </div>

        <div class="cp-hold-editor-body">
          <div class="cp-form-grid-compact" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));">
            <input id="cp-he-name" class="lp-input" placeholder="Customer name" value="${esc(draft.customerName)}" />
            <input id="cp-he-phone" class="lp-input" type="tel" placeholder="Phone number" value="${esc(draft.customerPhone)}" />
            ${
              oType === 'table'
                ? `<select id="cp-he-table" class="lp-select">
                     ${Array.from({ length: TABLE_COUNT }, (_, i) => i + 1)
                       .map((n) => `<option value="${n}" ${n === draft.tableNumber ? 'selected' : ''}>Table ${n}</option>`)
                       .join('')}
                   </select>`
                : ''
            }
            <input id="cp-he-notes" class="lp-input" placeholder="Order / kitchen note" value="${esc(draft.notes)}" />
          </div>

          <div class="cp-hold-add-search">
            <input id="cp-he-search" class="lp-input" placeholder="🔍 Search dish to add to this Hold Order…" value="${esc(draft.searchQuery)}" />
            ${
              searchHits.length
                ? `<div class="cp-hold-add-results">
                     ${searchHits
                       .map(
                         (it) => `
                       <div class="cp-hold-add-row">
                         <span><b>${esc(it.name)}</b> <span class="lp-muted">· ${inr(it.price)}</span></span>
                         <button type="button" class="lp-btn sm success" data-he-add="${esc(it.id)}" style="min-height:28px;padding:0 10px;">+ Add</button>
                       </div>`
                       )
                       .join('')}
                   </div>`
                : q
                ? `<div class="lp-muted" style="font-size:0.78rem;padding:4px 2px;">No matching dishes for "${esc(draft.searchQuery)}".</div>`
                : ''
            }
          </div>

          <div class="cp-hold-edit-items">
            ${
              draft.items.length
                ? draft.items
                    .map(
                      (it, idx) => `
                    <div class="cp-ledger-row">
                      <div class="cp-ledger-item-info">
                        <div class="cp-ledger-name">${esc(it.item_name)}</div>
                        <div class="cp-ledger-rate">@${inr(it.unit_price)}${!it.dbItemId ? ' · <b style="color:#059669;">NEW</b>' : ''}</div>
                      </div>
                      <div class="cp-qty-pill">
                        <button type="button" class="cp-qty-btn" data-he-dec="${idx}">−</button>
                        <span class="cp-qty-val">${it.quantity}</span>
                        <button type="button" class="cp-qty-btn" data-he-inc="${idx}">+</button>
                      </div>
                      <div class="cp-ledger-amt">${inr(round2(it.unit_price * it.quantity))}</div>
                      <button type="button" class="cp-cart-remove-btn" data-he-rem="${idx}" title="Remove item">✕</button>
                    </div>`
                    )
                    .join('')
                : `<div class="lp-muted" style="text-align:center;padding:18px;">No items in order. Search above to add dishes.</div>`
            }
          </div>

          <div class="cp-hold-discount-row" style="justify-content:space-between;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:0.82rem;color:#0F172A;">🏷️ Discount:</strong>
              <div class="cp-disc-mode-seg">
                <button type="button" class="cp-disc-mode-btn ${draft.discountMode !== 'flat' ? 'active' : ''}" data-he-dmode="pct" ${!canEditDiscount ? 'disabled' : ''}>%</button>
                <button type="button" class="cp-disc-mode-btn ${draft.discountMode === 'flat' ? 'active' : ''}" data-he-dmode="flat" ${!canEditDiscount ? 'disabled' : ''}>₹ Flat</button>
              </div>
              <input id="cp-he-disc-val" class="lp-input" type="number" min="0" step="1" value="${draft.discountValue || ''}" placeholder="${draft.discountMode === 'flat' ? '₹ e.g. 5' : '% e.g. 2'}" style="width:92px;min-height:32px;padding:3px 8px;" ${!canEditDiscount ? 'readonly' : ''} />
              ${
                !canEditDiscount
                  ? `<button type="button" class="lp-btn sm warn" id="cp-he-pin-btn">🔐 Unlock PIN</button>`
                  : draft.pinStaff
                  ? `<span class="lp-badge ok">PIN: ${esc(draft.pinStaff.name || 'Manager')}</span>`
                  : ''
              }
            </div>
            <span class="lp-muted" style="font-size:0.78rem;">
              ${billing.discountAmt > 0 ? `Saving −${inr(billing.discountAmt)} (${billing.flex.effectivePct}%)` : 'No discount'}
            </span>
          </div>

          <div class="cp-hold-edit-totals">
            <div style="display:flex;justify-content:space-between;font-size:0.82rem;"><span>Subtotal</span><b>${inr(billing.subtotal)}</b></div>
            ${billing.discountAmt > 0 ? `<div style="display:flex;justify-content:space-between;font-size:0.82rem;color:#059669;"><span>Discount${draft.discountMode === 'pct' ? ` (${billing.flex.discountPct}%)` : ` (Flat ₹${billing.flex.discountAmount})`}</span><b>−${inr(billing.discountAmt)}</b></div>` : ''}
            <div style="display:flex;justify-content:space-between;font-size:0.82rem;"><span>GST (${billing.cgstRate + billing.sgstRate}%)</span><span>${inr(totalGst)}</span></div>
            ${billing.deliveryFee > 0 ? `<div style="display:flex;justify-content:space-between;font-size:0.82rem;"><span>Delivery Fee</span><span>${inr(billing.deliveryFee)}</span></div>` : ''}
            <div style="display:flex;justify-content:space-between;font-size:1.05rem;font-weight:800;color:#0F172A;border-top:1px solid #CBD5E1;padding-top:6px;margin-top:3px;">
              <span>Grand Total</span>
              <span>${inr(billing.grandTotal)}</span>
            </div>
          </div>
        </div>

        <div class="cp-hold-edit-footer">
          <button type="button" class="lp-btn sm ghost" id="cp-he-print-bill">🖨️ Print Bill</button>
          <button type="button" class="lp-btn sm" id="cp-he-save">💾 Save Changes</button>
          <button type="button" class="lp-btn sm success" id="cp-he-settle" style="background:#059669;border-color:#059669;color:#ffffff;">✅ Confirm &amp; Settle (${inr(billing.grandTotal)})</button>
        </div>
      `;

      modal.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModal));
      modal.querySelector('#cp-he-name')?.addEventListener('input', (e) => { draft.customerName = e.target.value; });
      modal.querySelector('#cp-he-phone')?.addEventListener('input', (e) => { draft.customerPhone = e.target.value; });
      modal.querySelector('#cp-he-table')?.addEventListener('change', (e) => { draft.tableNumber = Number(e.target.value || 1); });
      modal.querySelector('#cp-he-notes')?.addEventListener('input', (e) => { draft.notes = e.target.value; });

      const searchInp = modal.querySelector('#cp-he-search');
      searchInp?.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        draft.searchQuery = e.target.value;
        renderEditorBody(modal);
        const refreshed = modal.querySelector('#cp-he-search');
        if (refreshed) {
          refreshed.focus();
          try { refreshed.setSelectionRange(pos, pos); } catch {}
        }
      });

      const catalogMap = new Map(buildMergedCatalog().map((it) => [String(it.id), it]));
      modal.querySelectorAll('[data-he-add]').forEach((b) => {
        b.addEventListener('click', () => {
          const item = catalogMap.get(String(b.dataset.heAdd));
          if (!item) return;
          const existing = draft.items.find((x) => !x.dbItemId && String(x.menu_item_id) === String(item.id) && x.item_name === item.name);
          if (existing) {
            existing.quantity = round2(existing.quantity + 1);
          } else {
            draft.items.push({
              dbItemId: null,
              originalQty: 0,
              menu_item_id: item.isCombo ? null : Number(item.id),
              item_name: item.name,
              unit_price: Number(item.price || 0),
              quantity: 1,
              notes: ''
            });
          }
          draft.searchQuery = '';
          renderEditorBody(modal);
        });
      });

      modal.querySelectorAll('[data-he-dec]').forEach((b) => {
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.heDec);
          const it = draft.items[idx];
          if (!it) return;
          if (it.quantity <= 1) {
            if (it.dbItemId) draft.removedDbItemIds.push(it.dbItemId);
            draft.items.splice(idx, 1);
          } else {
            it.quantity = round2(it.quantity - 1);
          }
          renderEditorBody(modal);
        });
      });
      modal.querySelectorAll('[data-he-inc]').forEach((b) => {
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.heInc);
          if (draft.items[idx]) {
            draft.items[idx].quantity = round2(draft.items[idx].quantity + 1);
            renderEditorBody(modal);
          }
        });
      });
      modal.querySelectorAll('[data-he-rem]').forEach((b) => {
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.heRem);
          const it = draft.items[idx];
          if (it?.dbItemId) draft.removedDbItemIds.push(it.dbItemId);
          draft.items.splice(idx, 1);
          renderEditorBody(modal);
        });
      });

      const applyEditorDiscount = (nextMode, nextRaw) => {
        const sub = round2(draft.items.reduce((s, it) => s + it.unit_price * it.quantity, 0));
        const flex = computeFlexibleDiscountPct({ mode: nextMode, value: nextRaw, subtotal: sub });
        const check = evaluateCashierDiscountPolicy({
          role: liveMe?.role,
          toggles: liveMe?.sectionToggles,
          guardrails,
          requestedPct: flex.mode === 'pct' ? flex.discountPct : 0,
          requestedAmt: flex.mode === 'flat' ? flex.discountAmount : 0,
          subtotal: sub,
          pinUnlocked: Boolean(draft.pinStaff)
        });
        if (check.requiresPin) {
          openManagerPinModal({
            actionLabel: `Manager PIN for Discount (> ${check.maxAllowedPct}%)`,
            onVerified: (staff) => {
              draft.pinStaff = staff;
              draft.discountMode = flex.mode;
              draft.discountValue = flex.mode === 'pct' ? flex.discountPct : flex.rawValue;
              openModal('', (m2) => renderEditorBody(m2), { modalClass: 'cp-hold-editor-modal' });
            }
          });
          return;
        }
        draft.discountMode = flex.mode;
        draft.discountValue = flex.mode === 'pct' ? flex.discountPct : flex.rawValue;
        renderEditorBody(modal);
      };

      modal.querySelectorAll('[data-he-dmode]').forEach((b) => {
        b.addEventListener('click', () => {
          const curVal = Number(modal.querySelector('#cp-he-disc-val')?.value || 0);
          applyEditorDiscount(b.dataset.heDmode, curVal);
        });
      });
      modal.querySelector('#cp-he-disc-val')?.addEventListener('change', (e) => {
        applyEditorDiscount(draft.discountMode, Math.max(0, Number(e.target.value || 0)));
      });
      modal.querySelector('#cp-he-pin-btn')?.addEventListener('click', () => {
        openManagerPinModal({
          actionLabel: `Manager PIN to Edit Discount on #${orderNum}`,
          onVerified: (staff) => {
            draft.pinStaff = staff;
            openModal('', (m2) => renderEditorBody(m2), { modalClass: 'cp-hold-editor-modal' });
          }
        });
      });

      const runSave = async ({ closeAfter = true, printSupplementalKot = true } = {}) => {
        if (!draft.items.length) {
          toast('Order must have at least 1 item.', true);
          return null;
        }
        const res = await persistHoldOrderMutation({
          ord,
          editedItems: draft.items,
          removedDbItemIds: draft.removedDbItemIds,
          discountMode: draft.discountMode,
          discountValue: draft.discountValue,
          customerName: draft.customerName,
          customerPhone: draft.customerPhone,
          tableNumber: oType === 'table' ? draft.tableNumber : null,
          baseNotes: draft.notes,
          pinStaff: draft.pinStaff
        });
        if (closeAfter) closeModal();
        toast(`💾 Hold Order #${orderNum} updated · Total ${inr(res.billing.grandTotal)}`);
        await refreshOrdersAndTabs();
        if (printSupplementalKot && res.kotDeltaItems.length > 0 && state.autoPrint) {
          await dispatchToPrintQueue({
            order: { ...ord, customer_name: draft.customerName, table_number: oType === 'table' ? draft.tableNumber : ord.table_number, notes: res.nextNotes },
            items: res.kotDeltaItems,
            type: 'KOT',
            title: `Add-On KOT #${orderNum}`
          });
        }
        return res;
      };

      modal.querySelector('#cp-he-save')?.addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          await runSave({ closeAfter: true, printSupplementalKot: true });
        } catch (err) {
          toast(err?.message || 'Save failed', true);
          e.currentTarget.disabled = false;
        }
      });

      modal.querySelector('#cp-he-print-bill')?.addEventListener('click', () => {
        const b = computeHoldOrderBilling(ord, {
          mode: draft.discountMode,
          value: draft.discountValue,
          itemsOverride: draft.items
        });
        dispatchToPrintQueue({
          order: {
            ...ord,
            customer_name: draft.customerName || ord.customer_name,
            customer_phone: draft.customerPhone || ord.customer_phone,
            table_number: oType === 'table' ? draft.tableNumber : ord.table_number,
            total_amount: b.grandTotal,
            discount_pct: b.flex.discountPct,
            discount_amount: b.discountAmt
          },
          items: draft.items,
          type: 'BILL',
          title: `Bill #${orderNum}`,
          forceBrowserPrint: true
        });
      });

      modal.querySelector('#cp-he-settle')?.addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          const saved = await runSave({ closeAfter: false, printSupplementalKot: false });
          if (!saved) {
            e.currentTarget.disabled = false;
            return;
          }
          openSettleModal({
            grandTotal: saved.billing.grandTotal,
            onConfirm: async ({ paymentMethod, txnRef, splitNote }) => {
              try {
                const nextNotes = [saved.nextNotes || '', splitNote || ''].filter(Boolean).join(' ').trim();
                const settled = await staffFetch('/api/orders', {
                  method: 'PATCH',
                  body: {
                    id: ord.id,
                    status: 'delivered',
                    payment_status: 'paid',
                    ticket_status: 'CLOSED',
                    payment_method: paymentMethod,
                    ...(txnRef ? { txn_ref: txnRef } : {}),
                    ...(nextNotes ? { notes: nextNotes } : {}),
                    idempotencyKey: makeIdempotencyKey('hold-edit-settle')
                  }
                });
                closeModal();
                toast(`✅ Hold Order #${orderNum} settled (${paymentMethod.toUpperCase()}) · Printing Bill…`);
                await refreshOrdersAndTabs();
                await publishCashierOrderStatusRealtime(
                  { ...ord, ...(settled && typeof settled === 'object' ? settled : {}), customer_phone: draft.customerPhone || ord.customer_phone },
                  'delivered',
                  { ticketStatus: 'CLOSED' }
                );
                await dispatchToPrintQueue({
                  order: {
                    ...(settled || ord),
                    customer_name: draft.customerName || ord.customer_name,
                    customer_phone: draft.customerPhone || ord.customer_phone,
                    payment_method: paymentMethod,
                    payment_status: 'paid',
                    total_amount: saved.billing.grandTotal,
                    discount_pct: saved.billing.flex.discountPct,
                    discount_amount: saved.billing.discountAmt,
                    notes: nextNotes
                  },
                  items: saved.activeItems,
                  type: 'BILL',
                  title: `Customer Bill #${orderNum}`,
                  forceBrowserPrint: true
                });
              } catch (err) {
                toast(err?.message || 'Settlement failed', true);
              }
            }
          });
        } catch (err) {
          toast(err?.message || 'Could not save before settling', true);
          e.currentTarget.disabled = false;
        }
      });
    };

    openModal('', (modal) => renderEditorBody(modal), { modalClass: 'cp-hold-editor-modal' });
  };

  const renderHoldOrdersTab = (container) => {
    if (!allowed('cashier.hold_orders')) {
      container.innerHTML = `<div class="lp-card lp-muted" style="text-align:center;padding:28px;">Hold Orders is turned OFF by Administrator.</div>`;
      return;
    }

    const heldOrders = state.allRecentOrders.filter((o) => {
      const st = String(o.status || '').toLowerCase();
      const ts = String(o.ticket_status || '').toUpperCase();
      return (st === 'hold' || ts === 'HOLD') && o.payment_status !== 'paid' && st !== 'cancelled' && st !== 'delivered';
    });

    const guardrails = getGuardrails();
    const canKot = allowed('cashier.kot_print');

    container.innerHTML = `
      <div class="lp-card" style="margin-bottom:14px;">
        <div class="lp-card-title" style="margin-bottom:0;flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>⏸️ Hold Orders (${heldOrders.length})</span>
            <span class="lp-muted" style="font-size:0.8rem;">Edit items &amp; % / ₹ discount in-place, print KOT/Bill, or Confirm &amp; Settle</span>
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="lp-btn sm" id="cp-hold-new-btn">➕ New Order</button>
            <button type="button" class="lp-btn sm ghost" id="cp-hold-refresh-btn">↻ Refresh</button>
          </div>
        </div>
      </div>

      ${
        heldOrders.length
          ? `<div class="cp-hold-grid">
              ${heldOrders
                .map((ord) => {
                  const billing = computeHoldOrderBilling(ord);
                  const orderNum = ord.order_number || String(ord.id).slice(0, 6);
                  const oType = String(ord.order_type || (ord.table_number ? 'table' : 'takeaway')).toLowerCase();
                  const channelBadge =
                    oType === 'table' && ord.table_number
                      ? `🍽️ Table ${esc(ord.table_number)}`
                      : oType === 'delivery'
                      ? '🛵 Delivery'
                      : '🥡 Takeaway';
                  const heldTime = new Date(ord.created_at || Date.now()).toLocaleTimeString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: true
                  });
                  const items = (Array.isArray(ord.items) ? ord.items : []).filter(
                    (it) => Number(it.quantity ?? it.qty ?? 1) > 0
                  );
                  const discMode = billing.flex.mode;
                  const discDisplayVal = discMode === 'pct' ? billing.flex.discountPct : billing.flex.rawValue;
                  return `
                    <article class="cp-hold-card" data-hold-card="${esc(ord.id)}" data-hold-dmode="${esc(discMode)}">
                      <div class="cp-hold-card-head">
                        <div>
                          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <strong style="font-size:0.96rem;color:#0F172A;">#${esc(orderNum)}</strong>
                            <span class="lp-badge brand">${channelBadge}</span>
                          </div>
                          <div class="lp-muted" style="font-size:0.78rem;margin-top:2px;">
                            ${esc(ord.customer_name || 'Walk-in Guest')}${ord.customer_phone && ord.customer_phone !== '9999999999' ? ` · ${esc(ord.customer_phone)}` : ''} · 🕒 ${esc(heldTime)}
                          </div>
                        </div>
                        <span class="lp-badge warn">HOLD</span>
                      </div>

                      <div class="cp-hold-items">
                        ${
                          items.length
                            ? items
                                .map((it) => {
                                  const q = Number(it.quantity ?? it.qty ?? 1);
                                  const p = Number(it.unit_price ?? it.price ?? 0);
                                  const amt = Number(it.line_total ?? round2(q * p));
                                  return `
                                    <div class="cp-hold-item-row">
                                      <span><b>${q}×</b> ${esc(it.item_name || it.name || 'Item')}</span>
                                      <b>${inr(amt)}</b>
                                    </div>`;
                                })
                                .join('')
                            : `<div class="lp-muted" style="font-size:0.8rem;">No items synced yet.</div>`
                        }
                      </div>

                      <div style="display:flex;flex-direction:column;gap:3px;font-size:0.8rem;padding:6px 8px;border-radius:8px;background:#F8FAFC;border:1px solid #E2E8F0;">
                        <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><b>${inr(billing.subtotal)}</b></div>
                        ${billing.discountAmt > 0 ? `<div style="display:flex;justify-content:space-between;color:#059669;"><span>Discount${discMode === 'pct' ? ` (${billing.flex.discountPct}%)` : ` (Flat ₹${billing.flex.discountAmount})`}</span><b>−${inr(billing.discountAmt)}</b></div>` : ''}
                        <div style="display:flex;justify-content:space-between;"><span>GST (${billing.cgstRate + billing.sgstRate}%)</span><span>${inr(round2(billing.cgstAmt + billing.sgstAmt))}</span></div>
                        ${billing.deliveryFee > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Delivery Fee</span><span>${inr(billing.deliveryFee)}</span></div>` : ''}
                        <div style="display:flex;justify-content:space-between;font-size:0.95rem;font-weight:800;color:#0F172A;border-top:1px solid #CBD5E1;padding-top:4px;margin-top:2px;">
                          <span>Grand Total</span>
                          <span>${inr(billing.grandTotal)}</span>
                        </div>
                      </div>

                      <div class="cp-hold-discount-row">
                        <div class="cp-disc-mode-seg" role="group" aria-label="Discount mode">
                          <button type="button" class="cp-disc-mode-btn ${discMode !== 'flat' ? 'active' : ''}" data-hold-dmode-btn="pct" data-hold-for="${esc(ord.id)}">%</button>
                          <button type="button" class="cp-disc-mode-btn ${discMode === 'flat' ? 'active' : ''}" data-hold-dmode-btn="flat" data-hold-for="${esc(ord.id)}">₹</button>
                        </div>
                        <input type="number" class="lp-input" min="0" step="1" value="${discDisplayVal || ''}" placeholder="${discMode === 'flat' ? '₹' : '%'}" data-hold-disc-inp="${esc(ord.id)}" style="width:74px;min-height:30px;padding:3px 6px;text-align:center;" />
                        <button type="button" class="lp-btn sm ghost" data-hold-disc-apply="${esc(ord.id)}" style="min-height:30px;">Apply</button>
                      </div>

                      <div class="cp-hold-actions">
                        <button type="button" class="lp-btn sm" data-hold-edit="${esc(ord.id)}" style="grid-column:1 / -1;">✏️ Edit Order &amp; Discount</button>
                        <button type="button" class="lp-btn sm ghost" data-hold-add="${esc(ord.id)}">➕ Open in POS</button>
                        ${canKot ? `<button type="button" class="lp-btn sm ghost" data-hold-kot="${esc(ord.id)}">🖨️ KOT</button>` : ''}
                        <button type="button" class="lp-btn sm ghost" data-hold-bill="${esc(ord.id)}">🖨️ Bill</button>
                        <button type="button" class="lp-btn success cp-hold-confirm-btn" data-hold-settle="${esc(ord.id)}" style="background:#059669;border-color:#059669;color:#ffffff;">✅ Confirm &amp; Settle (${inr(billing.grandTotal)})</button>
                      </div>
                    </article>`;
                })
                .join('')}
            </div>`
          : `<div class="lp-card lp-muted" style="text-align:center;padding:32px;">
               <div style="font-size:1.8rem;margin-bottom:6px;">⏸️</div>
               <div>No active hold orders right now. Press <b>Hold (F1)</b> in POS Billing to park an order.</div>
             </div>`
      }
    `;

    container.querySelector('#cp-hold-new-btn')?.addEventListener('click', () => {
      resetCartDraft();
      switchTab('pos');
    });
    container.querySelector('#cp-hold-refresh-btn')?.addEventListener('click', () => refreshOrdersAndTabs());

    // 0. Open Full In-Place Hold Order Editor Modal
    container.querySelectorAll('[data-hold-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = heldOrders.find((h) => String(h.id) === String(btn.dataset.holdEdit));
        if (ord) openHoldOrderEditorModal(ord);
      });
    });

    // 1. Open in POS Billing
    container.querySelectorAll('[data-hold-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = heldOrders.find((h) => String(h.id) === String(btn.dataset.holdAdd));
        if (ord) loadOrdersIntoPosCart([ord]);
      });
    });

    // 2. Toggle % vs ₹ flat mode right on Hold card
    container.querySelectorAll('[data-hold-dmode-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ordId = String(btn.dataset.holdFor || '');
        const mode = btn.dataset.holdDmodeBtn === 'flat' ? 'flat' : 'pct';
        const card = container.querySelector(`[data-hold-card="${ordId}"]`);
        if (!card) return;
        card.dataset.holdDmode = mode;
        card.querySelectorAll('[data-hold-dmode-btn]').forEach((x) => {
          x.classList.toggle('active', x.dataset.holdDmodeBtn === mode);
        });
        const inp = card.querySelector(`[data-hold-disc-inp="${ordId}"]`);
        if (inp) inp.placeholder = mode === 'flat' ? '₹' : '%';
      });
    });

    // 2b. Inline Discount (% or ₹) Apply (respecting max_discount_pct & Manager PIN gate)
    container.querySelectorAll('[data-hold-disc-apply]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ordId = String(btn.dataset.holdDiscApply || '');
        const ord = heldOrders.find((h) => String(h.id) === ordId);
        if (!ord) return;
        const card = container.querySelector(`[data-hold-card="${ordId}"]`);
        const mode = card?.dataset.holdDmode === 'flat' ? 'flat' : 'pct';
        const inp = container.querySelector(`[data-hold-disc-inp="${ordId}"]`);
        const reqVal = Math.max(0, Number(inp?.value || 0));
        const currentBilling = computeHoldOrderBilling(ord);
        const flex = computeFlexibleDiscountPct({ mode, value: reqVal, subtotal: currentBilling.subtotal });

        const applyNow = async (pinStaff = null) => {
          try {
            const res = await persistHoldOrderMutation({
              ord,
              discountMode: flex.mode,
              discountValue: flex.mode === 'pct' ? flex.discountPct : flex.rawValue,
              pinStaff
            });
            const label = flex.mode === 'pct' ? `${flex.discountPct}%` : `₹${flex.discountAmount}`;
            toast(`Applied ${label} discount to #${ord.order_number || ''} · New Total: ${inr(res.billing.grandTotal)}`);
            await refreshOrdersAndTabs();
          } catch (e) {
            toast(e.message || 'Could not update discount', true);
          }
        };

        const check = evaluateCashierDiscountPolicy({
          role: liveMe?.role,
          toggles: liveMe?.sectionToggles,
          guardrails,
          requestedPct: flex.mode === 'pct' ? flex.discountPct : 0,
          requestedAmt: flex.mode === 'flat' ? flex.discountAmount : 0,
          subtotal: currentBilling.subtotal,
          pinUnlocked: false
        });
        if (check.requiresPin) {
          openManagerPinModal({
            actionLabel: `Manager PIN for Discount on #${ord.order_number || ''}`,
            onVerified: (staff) => applyNow(staff)
          });
        } else {
          applyNow(null);
        }
      });
    });

    // 3. Print KOT immediately
    container.querySelectorAll('[data-hold-kot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = heldOrders.find((h) => String(h.id) === String(btn.dataset.holdKot));
        if (!ord) return;
        const activeItems = (ord.items || []).filter((it) => Number(it.quantity ?? it.qty ?? 1) > 0);
        dispatchToPrintQueue({
          order: ord,
          items: activeItems,
          type: 'KOT',
          title: `KOT #${ord.order_number || ''}`,
          forceBrowserPrint: true
        });
      });
    });

    // 4. Print Customer Bill / Proforma immediately
    container.querySelectorAll('[data-hold-bill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = heldOrders.find((h) => String(h.id) === String(btn.dataset.holdBill));
        if (!ord) return;
        const billing = computeHoldOrderBilling(ord);
        const activeItems = (ord.items || []).filter((it) => Number(it.quantity ?? it.qty ?? 1) > 0);
        dispatchToPrintQueue({
          order: { ...ord, total_amount: billing.grandTotal, discount_pct: billing.flex.discountPct, discount_amount: billing.discountAmt },
          items: activeItems,
          type: 'BILL',
          title: `Bill #${ord.order_number || ''}`,
          forceBrowserPrint: true
        });
      });
    });

    // 5. Confirm & Settle Bill -> opens Settle modal -> auto-prints final Customer Bill
    container.querySelectorAll('[data-hold-settle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = heldOrders.find((h) => String(h.id) === String(btn.dataset.holdSettle));
        if (!ord) return;
        const billing = computeHoldOrderBilling(ord);
        const activeItems = (ord.items || []).filter((it) => Number(it.quantity ?? it.qty ?? 1) > 0);
        openSettleModal({
          grandTotal: billing.grandTotal,
          onConfirm: async ({ paymentMethod, txnRef, splitNote }) => {
            try {
              const nextNotes = [ord.notes || '', splitNote || ''].filter(Boolean).join(' ').trim();
              const settled = await staffFetch('/api/orders', {
                method: 'PATCH',
                body: {
                  id: ord.id,
                  status: 'delivered',
                  payment_status: 'paid',
                  ticket_status: 'CLOSED',
                  payment_method: paymentMethod,
                  ...(txnRef ? { txn_ref: txnRef } : {}),
                  ...(nextNotes ? { notes: nextNotes } : {}),
                  idempotencyKey: makeIdempotencyKey('hold-settle')
                }
              });
              closeModal();
              toast(`✅ Hold Order #${ord.order_number || ''} confirmed & settled (${paymentMethod.toUpperCase()}) · Printing Bill…`);
              await refreshOrdersAndTabs();
              await publishCashierOrderStatusRealtime(
                { ...ord, ...(settled && typeof settled === 'object' ? settled : {}) },
                'delivered',
                { ticketStatus: 'CLOSED' }
              );
              await dispatchToPrintQueue({
                order: {
                  ...(settled || ord),
                  payment_method: paymentMethod,
                  payment_status: 'paid',
                  total_amount: billing.grandTotal,
                  discount_pct: billing.flex.discountPct,
                  discount_amount: billing.discountAmt,
                  notes: nextNotes
                },
                items: activeItems,
                type: 'BILL',
                title: `Customer Bill #${ord.order_number || ''}`,
                forceBrowserPrint: true
              });
            } catch (e) {
              toast(e.message || 'Failed to settle held order', true);
            }
          }
        });
      });
    });
  };

  // ── Shared Refund Closed Bill Helper (PIN-gated when cashier.refund_closed is OFF) ──
  const openRefundClosedModal = (ord) => {
    const performRefund = (authorizedBy = null) => {
      openModal(
        `
        <div class="lp-card-title">
          <span>↩️ Refund Closed Bill #${esc(ord.order_number || '')}</span>
          <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="lp-muted" style="font-size:0.84rem;">
            Amount: <b>${inr(ord.total_amount)}</b>${authorizedBy ? ` · Authorized by <b>${esc(authorizedBy.name || 'Manager')}</b>` : ''}
          </div>
          <div>
            <label class="lp-field-label" for="cp-refund-reason">Refund Reason (min 3 chars)</label>
            <input id="cp-refund-reason" class="lp-input" placeholder="e.g. Wrong item billed / customer refund" />
          </div>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button type="button" class="lp-btn sm ghost" data-close-modal>Cancel</button>
            <button type="button" class="lp-btn sm danger" id="cp-confirm-refund-btn">Confirm Refund</button>
          </div>
        </div>
        `,
        (modal) => {
          modal.querySelector('#cp-confirm-refund-btn')?.addEventListener('click', async () => {
            const reason = String(modal.querySelector('#cp-refund-reason')?.value || '').trim();
            if (reason.length < 3) return toast('Enter a valid refund reason (min 3 chars).', true);
            try {
              const pinTag = authorizedBy ? `[REFUND_PIN_AUTH: ${authorizedBy.name || 'Manager'}]` : '';
              const refundedOrd = await staffFetch('/api/orders', {
                method: 'PATCH',
                body: {
                  id: ord.id,
                  action: 'void',
                  status: 'cancelled',
                  payment_status: 'refunded',
                  ticket_status: 'CANCELLED',
                  reason,
                  ...(authorizedBy?._verifiedPin ? { manager_pin: authorizedBy._verifiedPin } : {}),
                  ...(authorizedBy?.id ? { authorized_by_staff_id: authorizedBy.id } : {}),
                  notes: `${ord.notes || ''} [REFUNDED] ${pinTag} [REASON: ${reason}]`.trim(),
                  idempotencyKey: makeIdempotencyKey('refund')
                }
              });
              await publishCashierOrderStatusRealtime(
                { ...ord, ...(refundedOrd && typeof refundedOrd === 'object' ? refundedOrd : {}) },
                'cancelled',
                { ticketStatus: 'CANCELLED' }
              );
              closeModal();
              toast(`Bill #${ord.order_number || ''} marked REFUNDED.`);
              await refreshOrdersAndTabs();
            } catch (e) {
              toast(e.message || 'Refund failed', true);
            }
          });
        }
      );
    };

    const needsPin =
      !isPrivileged() && (!allowed('cashier.refund_closed') || getGuardrails().require_pin_for_void_refund);
    if (needsPin) {
      openManagerPinModal({
        actionLabel: `Manager PIN to Refund Bill #${ord.order_number || ''}`,
        onVerified: (staff) => performRefund(staff)
      });
    } else {
      performRefund(null);
    }
  };

  // ── Tab 2: Daily Sales Data Only (Respects show_total_sales & sales_days_limit) ──
  const renderDailyTab = (container) => {
    const todayIst = getIstTodayBounds().istDateLabel;
    const dayLimit = getSalesDayLimit();
    const clamped = clampDateRangeToDayLimit(state.dailyFrom || todayIst, state.dailyTo || todayIst, dayLimit, todayIst);
    state.dailyFrom = clamped.from;
    state.dailyTo = clamped.to;
    const rangeLabel = clamped.from === clamped.to ? clamped.from : `${clamped.from} → ${clamped.to}`;
    const openingCash = Number(state.activeShift?.opening_cash || 0);
    const metrics = computeCashierDailyMetrics(state.dailyOrders, openingCash);
    const canReprint = allowed('cashier.reprint_bill');
    const canRefundDirect = allowed('cashier.refund_closed');
    const showMoney = canShowTotalSales();
    const q = state.dailySearch.trim().toLowerCase();
    const filtered = state.dailyOrders.filter((o) => {
      if (!q) return true;
      return [o.order_number, o.customer_name, o.customer_phone, o.order_type, o.payment_method, o.status]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });

    container.innerHTML = `
      <div class="lp-kpi-grid">
        <div class="lp-kpi"><div class="lp-kpi-label">Orders (${esc(rangeLabel)})</div><div class="lp-kpi-val">${metrics.totalOrders}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Cash Sales</div><div class="lp-kpi-val">${renderSalesAmount(metrics.cashSales)}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">UPI Sales</div><div class="lp-kpi-val">${renderSalesAmount(metrics.upiSales)}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Card Sales</div><div class="lp-kpi-val">${renderSalesAmount(metrics.cardSales)}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Expected Drawer Cash</div><div class="lp-kpi-val" style="color:var(--lp-green);">${renderSalesAmount(metrics.expectedCash)}</div></div>
      </div>

      <div class="lp-card">
        <div class="lp-card-title" style="flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>📊 Counter Orders (${esc(rangeLabel)})</span>
            ${renderLimitPillHtml()}
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            ${
              dayLimit !== 1
                ? `<input type="date" id="cp-daily-from" class="lp-input" style="max-width:148px;" value="${esc(clamped.from)}" ${clamped.minDate ? `min="${esc(clamped.minDate)}"` : ''} max="${esc(clamped.maxDate)}" />
                   <input type="date" id="cp-daily-to" class="lp-input" style="max-width:148px;" value="${esc(clamped.to)}" ${clamped.minDate ? `min="${esc(clamped.minDate)}"` : ''} max="${esc(clamped.maxDate)}" />
                   <button type="button" class="lp-btn sm" id="cp-daily-apply">Apply</button>`
                : ''
            }
            <input id="cp-daily-search" class="lp-input" style="max-width:220px;" placeholder="Search orders…" value="${esc(state.dailySearch)}" />
            <button type="button" class="lp-btn sm ghost" id="cp-daily-refresh">↻ Refresh</button>
          </div>
        </div>
        <div class="cp-table-wrap">
          <table class="cp-table">
            <thead>
              <tr><th>Bill #</th><th>Time (IST)</th><th>Channel</th><th>Customer</th><th>Payment</th><th>Status</th><th>Total</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .map((o) => {
                        const t = new Date(o.created_at || Date.now()).toLocaleString('en-IN', {
                          timeZone: 'Asia/Kolkata',
                          ...(clamped.from !== clamped.to ? { day: '2-digit', month: 'short' } : {}),
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: true
                        });
                        const paid = o.payment_status === 'paid';
                        const refunded = o.payment_status === 'refunded' || o.status === 'cancelled';
                        return `
                          <tr>
                            <td><b>#${esc(o.order_number || String(o.id).slice(0, 6))}</b></td>
                            <td>${esc(t)}</td>
                            <td>${esc(o.order_type || 'counter')}${o.table_number ? ` (T${esc(o.table_number)})` : ''}</td>
                            <td>${esc(o.customer_name || 'Guest')}</td>
                            <td>
                              <span class="lp-badge ${paid ? 'ok' : 'warn'}">${esc(String(o.payment_method || 'unpaid').toUpperCase())} · ${paid ? 'PAID' : 'UNPAID'}</span>
                            </td>
                            <td>${esc(o.status || 'pending')}</td>
                            <td><b>${showMoney ? inr(o.total_amount) : '<span class="cp-sales-hidden-mask">Hidden</span>'}</b></td>
                            <td>
                              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                ${canReprint ? `<button type="button" class="lp-btn sm ghost" data-daily-kot="${esc(o.id)}">🖨️ KOT</button><button type="button" class="lp-btn sm ghost" data-daily-print="${esc(o.id)}">🖨️ Bill</button>` : '<span class="lp-muted" style="font-size:0.75rem;">Reprint Off</span>'}
                                ${paid && !refunded ? `<button type="button" class="lp-btn sm ${canRefundDirect ? 'danger' : 'warn'}" data-daily-refund="${esc(o.id)}">${canRefundDirect ? '↩️ Refund' : '🔐 Refund'}</button>` : ''}
                              </div>
                            </td>
                          </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="8" class="lp-muted" style="text-align:center;padding:20px;">No orders recorded in this range.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelector('#cp-daily-from')?.addEventListener('change', (e) => {
      state.dailyFrom = e.target.value;
    });
    container.querySelector('#cp-daily-to')?.addEventListener('change', (e) => {
      state.dailyTo = e.target.value;
    });
    container.querySelector('#cp-daily-apply')?.addEventListener('click', async () => {
      await fetchDailyOrders();
      renderDailyTab(container);
    });
    container.querySelector('#cp-daily-search')?.addEventListener('input', (e) => {
      state.dailySearch = e.target.value;
      renderDailyTab(container);
    });
    container.querySelector('#cp-daily-refresh')?.addEventListener('click', async () => {
      await fetchDailyOrders();
      renderDailyTab(container);
    });
    container.querySelectorAll('[data-daily-kot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!allowed('cashier.reprint_bill') && !allowed('cashier.kot_print')) return toast('KOT reprint is disabled by Administrator.', true);
        const ord = state.dailyOrders.find((x) => String(x.id) === String(btn.dataset.dailyKot));
        if (ord) {
          dispatchToPrintQueue({
            order: ord,
            items: ord.items || [],
            type: 'KOT',
            title: `KOT #${ord.order_number || ''}`,
            forceBrowserPrint: true
          });
        }
      });
    });
    container.querySelectorAll('[data-daily-print]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!allowed('cashier.reprint_bill')) return toast('Reprint is disabled by Administrator.', true);
        const ord = state.dailyOrders.find((x) => String(x.id) === String(btn.dataset.dailyPrint));
        if (ord) {
          dispatchToPrintQueue({
            order: ord,
            items: ord.items || [],
            type: 'BILL',
            title: `Receipt #${ord.order_number || ''}`,
            forceBrowserPrint: true
          });
        }
      });
    });
    container.querySelectorAll('[data-daily-refund]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = state.dailyOrders.find((x) => String(x.id) === String(btn.dataset.dailyRefund));
        if (ord) openRefundClosedModal(ord);
      });
    });
  };

  // ── Tab 2b: Category-Wise Daily Item Sales Report (Night Closing Register Sheet) ──
  const renderItemReportTab = (container) => {
    const todayIst = getIstTodayBounds().istDateLabel;
    const dayLimit = getSalesDayLimit();
    const clamped = clampDateRangeToDayLimit(
      state.itemReportFrom || todayIst,
      state.itemReportTo || todayIst,
      dayLimit,
      todayIst
    );
    state.itemReportFrom = clamped.from;
    state.itemReportTo = clamped.to;
    const rangeLabel = clamped.from === clamped.to ? clamped.from : `${clamped.from} → ${clamped.to}`;
    const showMoney = canShowTotalSales();

    const report = buildCategoryItemReport(state.itemReportOrders, buildMergedCatalog(), categoryLabels, categoryTabOrder);
    const allCats = report.categories;
    const q = state.itemReportSearch.trim().toLowerCase();
    const visibleCats = allCats
      .filter((c) => state.itemReportCategory === 'all' || c.id === state.itemReportCategory)
      .map((c) => {
        const items = q ? c.items.filter((it) => it.name.toLowerCase().includes(q) || c.label.toLowerCase().includes(q)) : c.items;
        return {
          ...c,
          items,
          totalQty: round2(items.reduce((s, it) => s + it.qty, 0)),
          totalAmount: round2(items.reduce((s, it) => s + it.amount, 0))
        };
      })
      .filter((c) => c.items.length > 0);

    const buildPlainTextClosingSheet = () => {
      const lines = [
        `LIMRA RESTAURANT — CATEGORY-WISE ITEM SALES REPORT`,
        `Date: ${rangeLabel} (IST) · Orders: ${report.totalOrders} · Total Items Sold: ${report.totalQty}`,
        ...(showMoney ? [`Total Item Sales: ${inr(report.totalAmount)}`] : ['Total Sales Amount: Hidden by Admin']),
        '===================================================='
      ];
      for (const c of visibleCats) {
        lines.push('');
        lines.push(
          `[${c.label.toUpperCase()}]  Qty: ${c.totalQty}${showMoney ? `  |  Amount: ${inr(c.totalAmount)}` : ''}`
        );
        lines.push('----------------------------------------------------');
        for (const it of c.items) {
          lines.push(
            `  - ${it.name}: ${it.qty} pcs${showMoney ? `  @ ${inr(it.unitAvg)} = ${inr(it.amount)}` : ''}`
          );
        }
      }
      return lines.join('\n');
    };

    container.innerHTML = `
      <div class="lp-kpi-grid">
        <div class="lp-kpi"><div class="lp-kpi-label">Report Range (IST)</div><div class="lp-kpi-val" style="font-size:1.02rem;">${esc(rangeLabel)}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Valid Orders</div><div class="lp-kpi-val">${report.totalOrders}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Total Items Sold</div><div class="lp-kpi-val">${report.totalQty}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Categories Active</div><div class="lp-kpi-val">${allCats.length}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Item Sales Total</div><div class="lp-kpi-val">${renderSalesAmount(report.totalAmount)}</div></div>
      </div>

      <div class="lp-card" style="margin-bottom:14px;">
        <div class="cp-item-report-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:0.98rem;">📋 Category-Wise Night Closing Item Report</strong>
            ${renderLimitPillHtml()}
          </div>
          <div class="cp-item-report-actions">
            <button type="button" class="lp-btn sm ghost" id="cp-ir-copy">📋 Copy Text</button>
            <button type="button" class="lp-btn sm success" id="cp-ir-print" style="background:#059669;border-color:#059669;color:#ffffff;">🖨️ Print Night Report</button>
            <button type="button" class="lp-btn sm ghost" id="cp-ir-refresh">↻ Refresh</button>
          </div>
        </div>
        <div class="cp-item-report-filters" style="margin-top:10px;">
          <input type="date" id="cp-ir-from" class="lp-input" style="max-width:155px;" value="${esc(clamped.from)}" ${clamped.minDate ? `min="${esc(clamped.minDate)}"` : ''} max="${esc(clamped.maxDate)}" ${dayLimit === 1 ? 'disabled' : ''} />
          <input type="date" id="cp-ir-to" class="lp-input" style="max-width:155px;" value="${esc(clamped.to)}" ${clamped.minDate ? `min="${esc(clamped.minDate)}"` : ''} max="${esc(clamped.maxDate)}" ${dayLimit === 1 ? 'disabled' : ''} />
          ${dayLimit !== 1 ? `<button type="button" class="lp-btn sm" id="cp-ir-apply">Apply</button>` : ''}
          <select id="cp-ir-cat" class="lp-select" style="max-width:200px;">
            <option value="all" ${state.itemReportCategory === 'all' ? 'selected' : ''}>All Categories (${allCats.length})</option>
            ${allCats.map((c) => `<option value="${esc(c.id)}" ${state.itemReportCategory === c.id ? 'selected' : ''}>${esc(c.label)} (${c.totalQty})</option>`).join('')}
          </select>
          <input id="cp-ir-search" class="lp-input" style="max-width:220px;" placeholder="Filter dish name…" value="${esc(state.itemReportSearch)}" />
        </div>
      </div>

      ${
        visibleCats.length
          ? `<div class="cp-item-report-grid">
              ${visibleCats
                .map(
                  (c) => `
                <article class="cp-item-report-cat-card">
                  <div class="cp-item-report-cat-head">
                    <span class="cp-item-report-cat-title">${esc(c.label)}</span>
                    <div class="cp-item-report-cat-meta">
                      <span class="cp-item-report-qty-pill">${c.totalQty} sold</span>
                      ${
                        showMoney
                          ? `<span class="cp-item-report-amt-pill">${inr(c.totalAmount)}</span>`
                          : `<span class="cp-sales-hidden-mask">Hidden by Admin</span>`
                      }
                    </div>
                  </div>
                  <table class="cp-item-report-table">
                    <thead>
                      <tr>
                        <th>Dish Name</th>
                        <th class="num">Qty Sold</th>
                        <th class="num">Avg ₹</th>
                        <th class="num">Line Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${c.items
                        .map(
                          (it) => `
                        <tr>
                          <td>${esc(it.name)}</td>
                          <td class="num"><b>${it.qty}</b></td>
                          <td class="num">${showMoney ? inr(it.unitAvg) : '<span class="cp-sales-hidden-mask">—</span>'}</td>
                          <td class="num"><b>${showMoney ? inr(it.amount) : '<span class="cp-sales-hidden-mask">Hidden</span>'}</b></td>
                        </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>
                </article>`
                )
                .join('')}
            </div>`
          : `<div class="lp-card lp-muted" style="text-align:center;padding:28px;">No item sales found for ${esc(rangeLabel)}.</div>`
      }
    `;

    container.querySelector('#cp-ir-from')?.addEventListener('change', (e) => {
      state.itemReportFrom = e.target.value;
    });
    container.querySelector('#cp-ir-to')?.addEventListener('change', (e) => {
      state.itemReportTo = e.target.value;
    });
    container.querySelector('#cp-ir-apply')?.addEventListener('click', async () => {
      await fetchItemReportOrders();
      renderItemReportTab(container);
    });
    container.querySelector('#cp-ir-cat')?.addEventListener('change', (e) => {
      state.itemReportCategory = e.target.value;
      renderItemReportTab(container);
    });
    container.querySelector('#cp-ir-search')?.addEventListener('input', (e) => {
      state.itemReportSearch = e.target.value;
      renderItemReportTab(container);
    });
    container.querySelector('#cp-ir-refresh')?.addEventListener('click', async () => {
      await fetchItemReportOrders();
      renderItemReportTab(container);
    });
    container.querySelector('#cp-ir-copy')?.addEventListener('click', async () => {
      const txt = buildPlainTextClosingSheet();
      try {
        await navigator.clipboard?.writeText(txt);
        toast('Night closing item report copied!');
      } catch {
        toast('Clipboard copy unavailable.', true);
      }
    });
    container.querySelector('#cp-ir-print')?.addEventListener('click', () => {
      const w = window.open('', '_blank', 'width=720,height=840');
      const rowsHtml = visibleCats
        .map(
          (c) => `
          <h3>${esc(c.label)} — ${c.totalQty} items${showMoney ? ` · ${inr(c.totalAmount)}` : ''}</h3>
          <table>
            <thead><tr><th>Dish</th><th class="num">Qty</th><th class="num">Avg ₹</th><th class="num">Total</th></tr></thead>
            <tbody>
              ${c.items
                .map(
                  (it) =>
                    `<tr><td>${esc(it.name)}</td><td class="num">${it.qty}</td><td class="num">${showMoney ? inr(it.unitAvg) : '—'}</td><td class="num">${showMoney ? inr(it.amount) : 'Hidden'}</td></tr>`
                )
                .join('')}
            </tbody>
          </table>`
        )
        .join('');
      const docHtml = `<!doctype html><html><head><title>LIMRA Night Closing Item Report (${esc(rangeLabel)})</title><style>body{font-family:system-ui,sans-serif;color:#0f172a;padding:20px;max-width:720px;margin:0 auto;}h1{font-size:18px;margin:0 0 4px;}p{margin:0 0 14px;color:#475569;font-size:13px;}h3{margin:16px 0 6px;font-size:14px;border-bottom:1px solid #cbd5e1;padding-bottom:4px;}table{width:100%;border-collapse:collapse;font-size:12.5px;margin-bottom:8px;}th,td{padding:5px 6px;border-bottom:1px solid #e2e8f0;text-align:left;}th.num,td.num{text-align:right;font-variant-numeric:tabular-nums;}</style></head><body><h1>LIMRA RESTAURANT — Category-Wise Item Sales Report</h1><p>Date: ${esc(rangeLabel)} (IST) · Valid Orders: ${report.totalOrders} · Total Qty: ${report.totalQty}${showMoney ? ` · Total: ${inr(report.totalAmount)}` : ' · Totals Hidden by Admin'}</p>${rowsHtml || '<p>No items sold.</p>'}</body></html>`;
      if (!w) {
        window.print();
        return;
      }
      w.document.write(docHtml);
      w.document.close();
      w.focus();
      setTimeout(() => {
        w.print();
        w.close();
      }, 150);
    });
  };

  // ── Tab 3: Full Historical & Profit (Clamped to sales_days_limit + show_total_sales) ──
  const renderFullSalesTab = (container) => {
    const todayIst = getIstTodayBounds().istDateLabel;
    const dayLimit = getSalesDayLimit();
    const clamped = clampDateRangeToDayLimit(
      state.fullSalesFrom || shiftIsoDateDays(todayIst, -6),
      state.fullSalesTo || todayIst,
      dayLimit,
      todayIst
    );
    const metrics = computeCashierDailyMetrics(state.fullSalesOrders, 0);
    const canReprint = allowed('cashier.reprint_bill');
    const canRefundDirect = allowed('cashier.refund_closed');
    const showMoney = canShowTotalSales();
    const q = state.fullSalesSearch.trim().toLowerCase();
    const filtered = state.fullSalesOrders.filter((o) => {
      if (!q) return true;
      return [o.order_number, o.customer_name, o.order_type, o.payment_method, o.status]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });

    container.innerHTML = `
      <div class="lp-card" style="margin-bottom:14px;">
        <div class="lp-card-title" style="flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>📈 Historical Sales &amp; Channel Analytics</span>
            ${renderLimitPillHtml()}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <div class="cp-seg">
              <button type="button" class="cp-seg-btn ${state.fullSalesRange === '7d' ? 'active' : ''}" data-fs-range="7d">7 Days</button>
              <button type="button" class="cp-seg-btn ${state.fullSalesRange === '30d' ? 'active' : ''}" data-fs-range="30d">30 Days</button>
              <button type="button" class="cp-seg-btn ${state.fullSalesRange === 'custom' ? 'active' : ''}" data-fs-range="custom">Custom</button>
            </div>
            ${
              state.fullSalesRange === 'custom'
                ? `<input type="date" id="cp-fs-from" class="lp-input" style="max-width:150px;" value="${esc(clamped.from)}" ${clamped.minDate ? `min="${esc(clamped.minDate)}"` : ''} max="${esc(clamped.maxDate)}" />
                   <input type="date" id="cp-fs-to" class="lp-input" style="max-width:150px;" value="${esc(clamped.to)}" ${clamped.minDate ? `min="${esc(clamped.minDate)}"` : ''} max="${esc(clamped.maxDate)}" />
                   <button type="button" class="lp-btn sm" id="cp-fs-apply">Apply</button>`
                : ''
            }
          </div>
        </div>
      </div>

      <div class="lp-kpi-grid">
        <div class="lp-kpi"><div class="lp-kpi-label">Total Revenue</div><div class="lp-kpi-val">${renderSalesAmount(metrics.totalSales)}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Orders</div><div class="lp-kpi-val">${metrics.totalOrders}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Avg Order Value (AOV)</div><div class="lp-kpi-val">${renderSalesAmount(metrics.aov)}</div></div>
        <div class="lp-kpi"><div class="lp-kpi-label">Channel Split</div><div class="lp-kpi-val" style="font-size:0.95rem;">${showMoney ? `T:${inr(metrics.byChannel.table.amount)} · W:${inr(metrics.byChannel.takeaway.amount)} · D:${inr(metrics.byChannel.delivery.amount)}` : `T:${metrics.byChannel.table.count} · W:${metrics.byChannel.takeaway.count} · D:${metrics.byChannel.delivery.count} orders`}</div></div>
      </div>

      <div class="lp-card">
        <div class="lp-card-title">
          <span>Order Ledger (${filtered.length})</span>
          <input id="cp-fs-search" class="lp-input" style="max-width:260px;" placeholder="Filter historical orders…" value="${esc(state.fullSalesSearch)}" />
        </div>
        <div class="cp-table-wrap">
          <table class="cp-table">
            <thead>
              <tr><th>Bill #</th><th>Date (IST)</th><th>Channel</th><th>Customer</th><th>Payment</th><th>Total</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${
                filtered.length
                  ? filtered
                      .slice(0, 150)
                      .map((o) => {
                        const dt = new Date(o.created_at || Date.now()).toLocaleString('en-IN', {
                          timeZone: 'Asia/Kolkata',
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit'
                        });
                        const paid = o.payment_status === 'paid';
                        const refunded = o.payment_status === 'refunded' || o.status === 'cancelled';
                        return `
                          <tr>
                            <td><b>#${esc(o.order_number || String(o.id).slice(0, 6))}</b></td>
                            <td>${esc(dt)}</td>
                            <td>${esc(o.order_type || '')}</td>
                            <td>${esc(o.customer_name || 'Guest')}</td>
                            <td><span class="lp-badge ${paid ? 'ok' : 'warn'}">${esc(String(o.payment_method || '').toUpperCase())}</span></td>
                            <td><b>${showMoney ? inr(o.total_amount) : '<span class="cp-sales-hidden-mask">Hidden</span>'}</b></td>
                            <td>
                              <div style="display:flex;gap:6px;">
                                ${canReprint ? `<button type="button" class="lp-btn sm ghost" data-fs-print="${esc(o.id)}">🖨️</button>` : ''}
                                ${paid && !refunded ? `<button type="button" class="lp-btn sm ${canRefundDirect ? 'danger' : 'warn'}" data-fs-refund="${esc(o.id)}">${canRefundDirect ? '↩️' : '🔐'}</button>` : ''}
                              </div>
                            </td>
                          </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="7" class="lp-muted" style="text-align:center;padding:20px;">No historical orders in selected range.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-fs-range]').forEach((b) => {
      b.addEventListener('click', async () => {
        state.fullSalesRange = b.dataset.fsRange;
        if (state.fullSalesRange !== 'custom') await fetchFullSalesOrders();
        renderFullSalesTab(container);
      });
    });
    container.querySelector('#cp-fs-from')?.addEventListener('change', (e) => {
      state.fullSalesFrom = e.target.value;
    });
    container.querySelector('#cp-fs-to')?.addEventListener('change', (e) => {
      state.fullSalesTo = e.target.value;
    });
    container.querySelector('#cp-fs-apply')?.addEventListener('click', async () => {
      await fetchFullSalesOrders();
      renderFullSalesTab(container);
    });
    container.querySelector('#cp-fs-search')?.addEventListener('input', (e) => {
      state.fullSalesSearch = e.target.value;
      renderFullSalesTab(container);
    });
    container.querySelectorAll('[data-fs-print]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!allowed('cashier.reprint_bill')) return toast('Reprint is disabled by Administrator.', true);
        const ord = state.fullSalesOrders.find((x) => String(x.id) === String(btn.dataset.fsPrint));
        if (ord) {
          dispatchToPrintQueue({ order: ord, items: ord.items || [], type: 'BILL', title: `Receipt #${ord.order_number || ''}` });
        }
      });
    });
    container.querySelectorAll('[data-fs-refund]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = state.fullSalesOrders.find((x) => String(x.id) === String(btn.dataset.fsRefund));
        if (ord) openRefundClosedModal(ord);
      });
    });
  };

  // ── Tab 4: Online Web-App Orders ──────────────────────────────────────────
  const renderOnlineTab = (container) => {
    const onlineAll = state.allRecentOrders.filter((o) =>
      ['delivery', 'takeaway', 'pickup'].includes(String(o.order_type || '').toLowerCase()) &&
      String(o.ticket_status || '').toUpperCase() !== 'HOLD'
    );
    const list = onlineAll.filter((o) => {
      const s = String(o.status || '').toLowerCase();
      if (state.onlineFilter === 'pending') return s === 'pending';
      if (state.onlineFilter === 'active') return ['confirmed', 'preparing', 'ready'].includes(s);
      return true;
    });

    container.innerHTML = `
      <div class="lp-card" style="margin-bottom:14px;">
        <div class="lp-card-title">
          <span>🛒 Online Web-App Orders Intake (Live 10s Poll + Chime)</span>
          <div class="cp-seg">
            <button type="button" class="cp-seg-btn ${state.onlineFilter === 'pending' ? 'active' : ''}" data-of="pending">Pending</button>
            <button type="button" class="cp-seg-btn ${state.onlineFilter === 'active' ? 'active' : ''}" data-of="active">In Progress</button>
            <button type="button" class="cp-seg-btn ${state.onlineFilter === 'all' ? 'active' : ''}" data-of="all">All Recent</button>
          </div>
        </div>
      </div>

      <div class="cp-order-cards">
        ${
          list.length
            ? list
                .map((o) => {
                  const isPaid = o.payment_status === 'paid';
                  const gMaps = mapsLink(o);
                  const isPending = String(o.status || '').toLowerCase() === 'pending';
                  const canCancel = !isPaid && !['delivered', 'cancelled'].includes(String(o.status || '').toLowerCase());
                  return `
                    <div class="cp-order-card">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                        <div>
                          <b style="font-size:1rem;">#${esc(o.order_number || String(o.id).slice(0, 6))}</b>
                          <span class="lp-badge">${esc(String(o.order_type || '').toUpperCase())}</span>
                        </div>
                        <span class="lp-badge ${isPaid ? 'ok' : 'warn'}">${isPaid ? 'PREPAID' : `COD DUE: ${inr(o.total_amount)}`}</span>
                      </div>

                      <div style="font-size:0.85rem;">
                        <div><b>${esc(o.customer_name || 'Customer')}</b> · <a href="tel:${esc(o.customer_phone || '')}">${esc(o.customer_phone || '')}</a></div>
                        ${o.landmark || o.delivery_notes ? `<div class="lp-muted">📍 ${esc([o.landmark, o.delivery_notes].filter(Boolean).join(' · '))}</div>` : ''}
                        ${gMaps ? `<div><a href="${esc(gMaps)}" target="_blank" rel="noopener noreferrer" style="font-size:0.78rem;font-weight:700;color:var(--lp-brand);">🗺️ Open GPS Pin in Maps</a></div>` : ''}
                      </div>

                      <div style="background:var(--lp-surface-alt);border-radius:8px;padding:8px;font-size:0.8rem;">
                        ${(o.items || []).map((it) => `<div>${esc(it.quantity || 1)}× ${esc(it.item_name || it.name)} — ${inr(it.line_total || it.unit_price)}</div>`).join('')}
                        <div style="border-top:1px solid var(--lp-border);margin-top:6px;padding-top:4px;font-weight:800;">Total: ${inr(o.total_amount)}</div>
                      </div>

                      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;">
                        ${
                          isPending
                            ? `<button type="button" class="lp-btn sm success" data-onl-confirm="${esc(o.id)}">🔥 Confirm &amp; Fire KOT</button>`
                            : `<span class="lp-badge ok">Status: ${esc(o.status)}</span>`
                        }
                        ${
                          canCancel
                            ? `<button type="button" class="lp-btn sm danger" data-onl-cancel="${esc(o.id)}">✕ Cancel</button>`
                            : ''
                        }
                      </div>
                    </div>`;
                })
                .join('')
            : `<div class="lp-card lp-muted" style="grid-column:1/-1;text-align:center;">No orders in "${esc(state.onlineFilter)}" view.</div>`
        }
      </div>
    `;

    container.querySelectorAll('[data-of]').forEach((b) => {
      b.addEventListener('click', () => {
        state.onlineFilter = b.dataset.of;
        renderOnlineTab(container);
      });
    });

    container.querySelectorAll('[data-onl-confirm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ord = onlineAll.find((x) => String(x.id) === String(btn.dataset.onlConfirm));
        if (!ord) return;
        btn.disabled = true;
        try {
          const updatedOrd = await staffFetch('/api/orders', { method: 'PATCH', body: { id: ord.id, status: 'confirmed' } });
          const mergedOrd = { ...ord, ...(updatedOrd && typeof updatedOrd === 'object' ? updatedOrd : {}) };
          await publishCashierOrderStatusRealtime(mergedOrd, 'confirmed', { acceptedAt: mergedOrd.accepted_at });
          toast(`Order #${ord.order_number} confirmed!`);
          await refreshOrdersAndTabs();
          if (allowed('cashier.kot_print')) {
            await dispatchToPrintQueue({ order: ord, items: ord.items || [], type: 'KOT', title: `Online KOT #${ord.order_number}` });
          }
        } catch (e) {
          toast(e.message || 'Confirm failed', true);
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('[data-onl-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ord = onlineAll.find((x) => String(x.id) === String(btn.dataset.onlCancel));
        if (!ord) return;
        openModal(
          `
          <div class="lp-card-title">
            <span>❌ Cancel Online Order #${esc(ord.order_number)}</span>
            <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
          </div>
          <label class="lp-field-label" for="cp-cancel-reason">Cancellation Reason (min 3 chars)</label>
          <input id="cp-cancel-reason" class="lp-input" placeholder="e.g. Customer requested cancel / Out of delivery area" />
          <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;">
            <button type="button" class="lp-btn sm ghost" data-close-modal>Back</button>
            <button type="button" class="lp-btn sm danger" id="cp-confirm-cancel">Confirm Cancel</button>
          </div>
          `,
          (modal) => {
            modal.querySelector('#cp-confirm-cancel')?.addEventListener('click', async () => {
              const reason = String(modal.querySelector('#cp-cancel-reason')?.value || '').trim();
              if (reason.length < 3) return toast('Enter a valid reason (min 3 chars).', true);
              try {
                const cancelledOrd = await staffFetch('/api/orders', {
                  method: 'PATCH',
                  body: {
                    id: ord.id,
                    status: 'cancelled',
                    ticket_status: 'CANCELLED',
                    notes: `${ord.notes || ''} [CANCEL_REASON: ${reason}]`.trim()
                  }
                });
                await publishCashierOrderStatusRealtime(
                  { ...ord, ...(cancelledOrd && typeof cancelledOrd === 'object' ? cancelledOrd : {}) },
                  'cancelled',
                  { ticketStatus: 'CANCELLED' }
                );
                closeModal();
                toast(`Order #${ord.order_number} cancelled.`);
                await refreshOrdersAndTabs();
              } catch (e) {
                toast(e.message || 'Cancel failed', true);
              }
            });
          }
        );
      });
    });
  };

  // ── Tab 5: Dine-In Tables 1–19 ────────────────────────────────────────────
  const renderTablesTab = (container) => {
    const tableStates = buildTableStates(state.allRecentOrders, TABLE_COUNT);

    container.innerHTML = `
      <div class="lp-card" style="margin-bottom:14px;">
        <div class="lp-card-title">
          <span>🪑 Dine-In Floor Plan (Tables 1–19)</span>
          <div style="display:flex;gap:8px;font-size:0.78rem;">
            <span class="lp-badge ok">Free</span>
            <span class="lp-badge warn">Occupied</span>
            <span class="lp-badge bad">Food Ready</span>
          </div>
        </div>
        <div class="cp-tables-grid">
          ${tableStates
            .map((t) => {
              const sum = t.orders.reduce((acc, o) => acc + (Number(o.total_amount) || 0), 0);
              return `
                <button type="button" class="cp-table-tile ${t.state}" data-tnum="${t.table}">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <span class="cp-table-num">Table ${t.table}</span>
                    ${t.billRequested ? `<span class="lp-badge bad">Bill Due</span>` : ''}
                  </div>
                  <div class="lp-muted" style="font-size:0.8rem;margin-top:6px;">
                    ${t.orders.length ? `${t.orders.length} round(s) · <b>${inr(sum)}</b>` : 'Vacant'}
                  </div>
                </button>`;
            })
            .join('')}
        </div>
      </div>
    `;

    container.querySelectorAll('[data-tnum]').forEach((tile) => {
      tile.addEventListener('click', () => {
        const tState = tableStates.find((x) => x.table === Number(tile.dataset.tnum));
        if (!tState) return;
        if (!tState.orders.length) {
          state.orderType = 'table';
          state.tableNumber = tState.table;
          persistDraft();
          switchTab('pos');
          toast(`Table ${tState.table} selected for new order`);
          return;
        }
        const combinedTotal = round2(tState.orders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0));
        const allItems = tState.orders.flatMap((o) => o.items || []);

        openModal(
          `
          <div class="lp-card-title">
            <span>🪑 Table ${tState.table} — Active Bill (${tState.orders.length} round(s))</span>
            <button type="button" class="lp-btn sm ghost" data-close-modal>✕</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;max-height:46vh;overflow-y:auto;">
            ${tState.orders
              .map(
                (ord, idx) => `
              <div style="border:1px solid var(--lp-border);border-radius:10px;padding:10px;background:var(--lp-surface-alt);">
                <div style="display:flex;justify-content:space-between;font-weight:700;font-size:0.84rem;">
                  <span>Round ${idx + 1} · #${esc(ord.order_number || '')}</span>
                  <span>${esc(ord.status)} · ${inr(ord.total_amount)}</span>
                </div>
                <div style="font-size:0.8rem;margin-top:4px;">
                  ${(ord.items || []).map((it) => `<div>${esc(it.quantity || 1)}× ${esc(it.item_name || it.name)} — ${inr(it.line_total || it.unit_price)}</div>`).join('')}
                </div>
              </div>`
              )
              .join('')}
          </div>
          <div style="display:flex;justify-content:space-between;font-weight:800;font-size:1.05rem;margin:12px 0;">
            <span>Table Grand Total</span>
            <span>${inr(combinedTotal)}</span>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="lp-btn sm ghost" id="cp-tbl-load">🧾 Load into POS Cart</button>
            <button type="button" class="lp-btn sm success" id="cp-tbl-settle" style="flex:1;">💳 Settle Table Bill</button>
          </div>
          `,
          (modal) => {
            modal.querySelector('#cp-tbl-load')?.addEventListener('click', () => {
              closeModal();
              loadOrdersIntoPosCart(tState.orders, { orderType: 'table', tableNumber: tState.table });
            });
            modal.querySelector('#cp-tbl-settle')?.addEventListener('click', () => {
              openSettleModal({
                grandTotal: combinedTotal,
                onConfirm: async ({ paymentMethod, txnRef, splitNote }) => {
                  try {
                    let lastSettled = null;
                    for (const ord of tState.orders) {
                      lastSettled = await staffFetch('/api/orders', {
                        method: 'PATCH',
                        body: {
                          id: ord.id,
                          status: 'delivered',
                          payment_status: 'paid',
                          ticket_status: 'CLOSED',
                          payment_method: paymentMethod,
                          ...(txnRef ? { txn_ref: txnRef } : {}),
                          ...(splitNote ? { notes: `${ord.notes || ''} ${splitNote}`.trim() } : {}),
                          idempotencyKey: makeIdempotencyKey('tbl-settle')
                        }
                      });
                      await publishCashierOrderStatusRealtime(
                        { ...ord, ...(lastSettled && typeof lastSettled === 'object' ? lastSettled : {}) },
                        'delivered',
                        { ticketStatus: 'CLOSED' }
                      );
                    }
                    closeModal();
                    toast(`Table ${tState.table} settled (${inr(combinedTotal)})!`);
                    await refreshOrdersAndTabs();
                    await dispatchToPrintQueue({
                      order: {
                        ...(lastSettled || tState.orders[0]),
                        table_number: tState.table,
                        total_amount: combinedTotal,
                        payment_method: paymentMethod,
                        payment_status: 'paid'
                      },
                      items: allItems,
                      type: 'BILL',
                      title: `Table ${tState.table} Receipt`
                    });
                  } catch (e) {
                    toast(e.message || 'Table settlement failed', true);
                  }
                }
              });
            });
          }
        );
      });
    });
  };

  // ── Tab 6: Delivery Dispatch & Rider COD Cash Handover ────────────────────
  const renderDispatchTab = (container) => {
    const orders = state.deliveryData.orders || [];
    const riders = state.deliveryData.riders || [];
    const defaultId = state.deliveryData.defaultDeliveryPartnerId;

    const openDeliveries = orders.filter((o) => !['delivered', 'cancelled'].includes(String(o.status || '').toLowerCase()));

    // Aggregate unsettled COD cash per rider
    const riderHandoverMap = new Map();
    for (const r of riders) {
      riderHandoverMap.set(String(r.id), { rider: r, count: 0, amount: 0 });
    }
    for (const o of orders) {
      if (o.status !== 'delivered' || o.delivery_settled_at) continue;
      const isCashCollected =
        Number(o.delivery_collected_amount) > 0 ||
        o.delivery_payment_mode === 'cash' ||
        String(o.payment_method || '').toLowerCase() === 'cash';
      if (!isCashCollected) continue;
      const rid = String(o.assigned_delivery_partner_id || '');
      if (!rid) continue;
      if (!riderHandoverMap.has(rid)) {
        riderHandoverMap.set(rid, {
          rider: { id: rid, name: 'Assigned Rider', phone: '' },
          count: 0,
          amount: 0
        });
      }
      const bucket = riderHandoverMap.get(rid);
      bucket.count += 1;
      bucket.amount = round2(bucket.amount + (Number(o.delivery_collected_amount) || Number(o.total_amount) || 0));
    }
    const handoverRows = Array.from(riderHandoverMap.values()).filter((x) => x.count > 0 || x.rider.is_active !== false);

    container.innerHTML = `
      <div class="lp-card" style="margin-bottom:14px;">
        <div class="lp-card-title">
          <span>🛵 Active Delivery Queue &amp; Rider Assignment</span>
          <button type="button" class="lp-btn sm ghost" id="cp-disp-refresh">↻ Refresh</button>
        </div>
        <div class="cp-table-wrap">
          <table class="cp-table">
            <thead>
              <tr><th>Order #</th><th>Customer</th><th>Payment</th><th>Delivery Stage</th><th>Assigned Rider</th></tr>
            </thead>
            <tbody>
              ${
                openDeliveries.length
                  ? openDeliveries
                      .map((o) => {
                        const paid = o.payment_status === 'paid';
                        return `
                          <tr>
                            <td><b>#${esc(o.order_number || String(o.id).slice(0, 6))}</b></td>
                            <td>${esc(o.customer_name || '')} <div class="lp-muted" style="font-size:0.75rem;">${esc(o.customer_phone || '')}</div></td>
                            <td><span class="lp-badge ${paid ? 'ok' : 'warn'}">${paid ? 'PREPAID' : `COD ${inr(o.total_amount)}`}</span></td>
                            <td><span class="lp-badge">${esc(o.delivery_status || o.status || 'pending')}</span></td>
                            <td>
                              <select class="lp-select" data-assign-ord="${esc(o.id)}">
                                <option value="">-- Select Rider --</option>
                                ${riders
                                  .map(
                                    (r) => `<option value="${esc(r.id)}" ${String(r.id) === String(o.assigned_delivery_partner_id) ? 'selected' : ''}>${esc(r.name)}${String(r.id) === String(defaultId) ? ' (Default)' : ''}</option>`
                                  )
                                  .join('')}
                              </select>
                            </td>
                          </tr>`;
                      })
                      .join('')
                  : `<tr><td colspan="5" class="lp-muted" style="text-align:center;padding:18px;">No open delivery orders right now.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="lp-card">
        <div class="lp-card-title">
          <span>💵 Rider COD Cash Handover Ledger</span>
        </div>
        <div class="cp-table-wrap">
          <table class="cp-table">
            <thead>
              <tr><th>Rider</th><th>Phone</th><th>Unsettled Deliveries</th><th>Cash-in-Hand Due</th><th>Action</th></tr>
            </thead>
            <tbody>
              ${
                handoverRows.length
                  ? handoverRows
                      .map(
                        (row) => `
                      <tr>
                        <td><b>${esc(row.rider.name || 'Rider')}</b> ${String(row.rider.id) === String(defaultId) ? `<span class="lp-badge ok">Default</span>` : ''}</td>
                        <td>${esc(row.rider.phone || '—')}</td>
                        <td>${row.count}</td>
                        <td><b style="color:${row.amount > 0 ? 'var(--lp-amber)' : 'var(--lp-green)'};">${inr(row.amount)}</b></td>
                        <td>
                          <button type="button" class="lp-btn sm success" data-settle-rider="${esc(row.rider.id)}" ${row.amount <= 0 && row.count <= 0 ? 'disabled' : ''}>
                            ✅ Confirm Cash Handover
                          </button>
                        </td>
                      </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="5" class="lp-muted" style="text-align:center;padding:18px;">No delivery riders found.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelector('#cp-disp-refresh')?.addEventListener('click', async () => {
      await loadDispatchData();
      renderDispatchTab(container);
    });

    container.querySelectorAll('[data-assign-ord]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        if (!sel.value) return;
        try {
          await deliveryAction('assign_partner', { orderId: sel.dataset.assignOrd, partnerId: sel.value });
          const assignedOrd = orders.find((x) => String(x.id) === String(sel.dataset.assignOrd));
          if (assignedOrd) {
            await publishCashierOrderStatusRealtime(assignedOrd, assignedOrd.status || 'confirmed', { deliveryStatus: 'assigned' });
          }
          toast('Delivery partner assigned');
          await loadDispatchData();
          renderDispatchTab(container);
        } catch (e) {
          toast(e.message || 'Assignment failed', true);
        }
      });
    });

    container.querySelectorAll('[data-settle-rider]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await deliveryAction('settle_handover', { riderId: btn.dataset.settleRider });
          toast('Rider COD cash handover confirmed & settled!');
          await loadDispatchData();
          renderDispatchTab(container);
        } catch (e) {
          toast(e.message || 'Handover failed', true);
          btn.disabled = false;
        }
      });
    });
  };

  // ── Tab 7: Godown Stock Quick View (Super Easy 1-Tap Inline In/Out, Cost/Profit Hidden) ──
  const renderStockTab = (container) => {
    const stockAccess = resolveCashierStockAccess(liveMe?.role, liveMe?.sectionToggles);
    const canAdjust = stockAccess.canAdjust;
    const q = state.stockSearch.trim().toLowerCase();
    const categories = ['all', ...Array.from(new Set(state.stockItems.map((s) => s.category).filter(Boolean)))];
    const lowCount = state.stockItems.filter((s) => Number(s.qty || 0) <= Number(s.min_stock ?? s.min_qty ?? 0)).length;
    const filtered = state.stockItems
      .filter((s) => {
        const qty = Number(s.qty || 0);
        const minQty = Number(s.min_stock ?? s.min_qty ?? 0);
        if (state.stockLowOnly && qty > minQty) return false;
        if (state.stockCategory !== 'all' && s.category !== state.stockCategory) return false;
        if (q && ![s.name, s.sku, s.category, s.godown].join(' ').toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        const aLow = Number(a.qty || 0) <= Number(a.min_stock ?? a.min_qty ?? 0) ? 0 : 1;
        const bLow = Number(b.qty || 0) <= Number(b.min_stock ?? b.min_qty ?? 0) ? 0 : 1;
        if (aLow !== bLow) return aLow - bLow;
        return String(a.name || '').localeCompare(String(b.name || ''));
      });

    container.innerHTML = `
      <div class="lp-card">
        <div class="lp-card-title" style="flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>📦 Quick Godown Stock (${filtered.length} items)</span>
            ${canAdjust ? '<span class="lp-badge ok">⚡ 1-Tap In / Out ON</span>' : '<span class="lp-badge warn">🔒 Read-Only</span>'}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <input id="cp-stk-search" class="lp-input" style="max-width:220px;" placeholder="Search SKU / item…" value="${esc(state.stockSearch)}" />
            <button type="button" class="lp-btn sm ${state.stockLowOnly ? 'danger' : 'ghost'}" id="cp-stk-low">
              ⚠️ Low Stock Only${lowCount > 0 ? ` (${lowCount})` : ''}
            </button>
            <button type="button" class="lp-btn sm ghost" id="cp-stk-refresh">↻ Refresh</button>
          </div>
        </div>

        <div class="cp-cat-strip" style="margin-bottom:12px;">
          ${categories
            .map(
              (c) => `
            <button type="button" class="cp-cat-pill ${c === state.stockCategory ? 'active' : ''}" data-stk-cat="${esc(c)}">
              ${c === 'all' ? `All (${state.stockItems.length})` : esc(c)}
            </button>`
            )
            .join('')}
        </div>

        ${
          filtered.length
            ? `<div class="cp-stk-quick-list">
                ${filtered
                  .map((s) => {
                    const idStr = String(s.id);
                    const qty = Number(s.qty || 0);
                    const minQty = Number(s.min_stock ?? s.min_qty ?? 0);
                    const unit = s.unit || 'pcs';
                    const isOut = qty <= 0;
                    const isLow = qty <= minQty;
                    const presetVal = Number(state.stockQuickQtyMap[idStr] || 1);
                    return `
                      <article class="cp-stk-quick-card ${isOut ? 'is-out' : isLow ? 'is-low' : ''}" data-stk-card="${esc(idStr)}">
                        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                          <div style="min-width:0;">
                            <div style="font-weight:800;font-size:0.92rem;color:#0F172A;line-height:1.25;">${esc(s.name)}</div>
                            <div class="lp-muted" style="font-size:0.76rem;margin-top:2px;">
                              ${esc(s.category || 'General')}${s.sku ? ` · SKU: ${esc(s.sku)}` : ''}
                            </div>
                          </div>
                          <span class="lp-badge ${isOut ? 'bad' : isLow ? 'warn' : 'ok'}">${isOut ? 'OUT' : isLow ? 'LOW' : 'OK'}</span>
                        </div>

                        <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:9px;background:#F8FAFC;border:1px solid #E2E8F0;">
                          <div>
                            <span style="font-size:0.75rem;color:#64748B;font-weight:700;">Current Stock:</span>
                            <strong style="font-size:1.05rem;color:${isOut ? '#DC2626' : isLow ? '#B45309' : '#0F172A'};margin-left:4px;">${qty} ${esc(unit)}</strong>
                          </div>
                          <span style="font-size:0.75rem;color:#64748B;font-weight:600;">Min: ${minQty} ${esc(unit)}</span>
                        </div>

                        ${
                          canAdjust
                            ? `<div class="cp-stk-quick-controls">
                                 ${[1, 5, 10]
                                   .map(
                                     (p) => `
                                   <button type="button" class="cp-stk-preset-btn ${presetVal === p ? 'active' : ''}" data-stk-preset="${p}" data-stk-for="${esc(idStr)}">${p}</button>`
                                   )
                                   .join('')}
                                 <input type="number" class="cp-stk-qty-inp" min="0.01" step="any" value="${esc(presetVal)}" data-stk-qty-for="${esc(idStr)}" aria-label="Quantity for ${esc(s.name)}" />
                                 <button type="button" class="cp-stk-in-btn" data-stk-in="${esc(idStr)}" style="flex:1;">+ IN</button>
                                 <button type="button" class="cp-stk-out-btn" data-stk-out="${esc(idStr)}" style="flex:1;">− OUT</button>
                               </div>`
                            : `<div class="lp-muted" style="font-size:0.78rem;padding-top:4px;border-top:1px dashed #E2E8F0;">🔒 View Only — Admin can enable Quick In/Out</div>`
                        }
                      </article>`;
                  })
                  .join('')}
              </div>`
            : `<div class="lp-muted" style="text-align:center;padding:28px;">No stock items match your filter.</div>`
        }
      </div>
    `;

    container.querySelector('#cp-stk-search')?.addEventListener('input', (e) => {
      state.stockSearch = e.target.value;
      renderStockTab(container);
    });
    container.querySelectorAll('[data-stk-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.stockCategory = btn.dataset.stkCat || 'all';
        renderStockTab(container);
      });
    });
    container.querySelector('#cp-stk-low')?.addEventListener('click', () => {
      state.stockLowOnly = !state.stockLowOnly;
      renderStockTab(container);
    });
    container.querySelector('#cp-stk-refresh')?.addEventListener('click', async () => {
      await loadStockItems();
      renderStockTab(container);
    });

    const submitInlineStockAdjust = async (item, direction, rawQty, cardEl) => {
      if (!allowed('cashier.stock_in_out')) {
        return toast('Stock-In / Stock-Out is disabled by Administrator.', true);
      }
      const qty = Number(rawQty);
      if (!Number.isFinite(qty) || qty <= 0) {
        return toast('Enter a positive quantity.', true);
      }
      const isIn = direction === 'in';
      const today = new Date().toISOString().slice(0, 10);
      const btns = cardEl ? Array.from(cardEl.querySelectorAll('.cp-stk-in-btn, .cp-stk-out-btn')) : [];
      btns.forEach((b) => { b.disabled = true; });
      try {
        if (isIn) {
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'rpc',
              rpc: 'record_stock_in',
              params: {
                p_entry_id: `in_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                p_item_id: item.id,
                p_qty: qty,
                p_cost_price: null,
                p_supplier: item.supplier || null,
                p_notes: `[Cashier Quick IN: ${liveMe?.email || 'staff'}]`,
                p_date: today,
                p_update_master_cost: false
              }
            }
          });
        } else {
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'rpc',
              rpc: 'record_stock_out',
              params: {
                p_entry_id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                p_item_id: item.id,
                p_qty: qty,
                p_reason: 'Counter / Kitchen Usage',
                p_used_by: liveMe?.email || 'Cashier',
                p_notes: 'Quick Cashier Stock Out',
                p_allow_negative: false,
                p_date: today
              }
            }
          });
          // Non-blocking Low-Stock Email Alert evaluator trigger
          staffFetch('/api/alerts', {
            method: 'POST',
            body: {
              action: 'check_stock',
              itemIds: [String(item.id)],
              itemNames: item.name ? [String(item.name)] : undefined,
              triggerSource: 'cashier_stock_out'
            }
          }).catch(() => {});
        }
        toast(`${isIn ? '📥 +' : '📤 −'}${qty} ${item.unit || 'pcs'} ${item.name} recorded!`);
        await loadStockItems();
        renderStockTab(container);
      } catch (e) {
        toast(e.message || 'Stock adjustment failed', true);
        btns.forEach((b) => { b.disabled = false; });
      }
    };

    if (canAdjust) {
      container.querySelectorAll('[data-stk-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const itemId = String(btn.dataset.stkFor || '');
          const val = Number(btn.dataset.stkPreset || 1);
          state.stockQuickQtyMap[itemId] = val;
          const card = btn.closest('[data-stk-card]');
          const inp = card?.querySelector('[data-stk-qty-for]');
          if (inp) inp.value = String(val);
          card?.querySelectorAll('[data-stk-preset]').forEach((p) => {
            p.classList.toggle('active', Number(p.dataset.stkPreset) === val);
          });
        });
      });

      container.querySelectorAll('[data-stk-qty-for]').forEach((inp) => {
        inp.addEventListener('input', () => {
          const itemId = String(inp.dataset.stkQtyFor || '');
          const val = Number(inp.value);
          if (Number.isFinite(val) && val > 0) {
            state.stockQuickQtyMap[itemId] = val;
          }
          const card = inp.closest('[data-stk-card]');
          card?.querySelectorAll('[data-stk-preset]').forEach((p) => {
            p.classList.toggle('active', Number(p.dataset.stkPreset) === val);
          });
        });
      });

      container.querySelectorAll('[data-stk-in]').forEach((b) => {
        b.addEventListener('click', () => {
          const idStr = String(b.dataset.stkIn || '');
          const it = state.stockItems.find((s) => String(s.id) === idStr);
          const card = b.closest('[data-stk-card]');
          const qtyVal = card?.querySelector('[data-stk-qty-for]')?.value || state.stockQuickQtyMap[idStr] || 1;
          if (it) submitInlineStockAdjust(it, 'in', qtyVal, card);
        });
      });

      container.querySelectorAll('[data-stk-out]').forEach((b) => {
        b.addEventListener('click', () => {
          const idStr = String(b.dataset.stkOut || '');
          const it = state.stockItems.find((s) => String(s.id) === idStr);
          const card = b.closest('[data-stk-card]');
          const qtyVal = card?.querySelector('[data-stk-qty-for]')?.value || state.stockQuickQtyMap[idStr] || 1;
          if (it) submitInlineStockAdjust(it, 'out', qtyVal, card);
        });
      });
    }
  };

  const renderActiveTabBody = () => {
    const body = root.querySelector('#cp-tab-body');
    if (!body) return;
    if (state.activeTab === 'pos') renderPosTab(body);
    else if (state.activeTab === 'hold') renderHoldOrdersTab(body);
    else if (state.activeTab === 'daily') renderDailyTab(body);
    else if (state.activeTab === 'item_report') renderItemReportTab(body);
    else if (state.activeTab === 'full_sales') renderFullSalesTab(body);
    else if (state.activeTab === 'online') renderOnlineTab(body);
    else if (state.activeTab === 'tables') renderTablesTab(body);
    else if (state.activeTab === 'dispatch') renderDispatchTab(body);
    else if (state.activeTab === 'stock') renderStockTab(body);
  };

  // ── Live Realtime RBAC Sync (roles & admin_users) + 60s POS Heartbeat ─────
  const applyLiveAccessUpdate = (patch = {}, notifyUser = true) => {
    if (state.destroyed) return;
    liveMe = mergeLiveCashierAccess(liveMe, patch);
    if (typeof onAccessUpdated === 'function') {
      try { onAccessUpdated(liveMe); } catch {}
    }
    const tabs = getVisibleTabs();
    const tabHiddenNow = !tabs.some((t) => t.id === state.activeTab);
    if (tabHiddenNow) {
      state.activeTab = 'pos';
    }
    const shiftPill = root.querySelector('#cp-shift-pill');
    if (shiftPill) {
      shiftPill.style.cursor = allowed('cashier.shift_management') ? 'pointer' : 'default';
    }
    renderNavTabs();
    renderActiveTabBody();
    if (notifyUser) {
      toast(tabHiddenNow ? 'Section turned OFF by Admin — returned to POS Billing.' : 'Cashier access updated live by Admin.');
    }
  };

  const refreshLiveRbacFallback = async () => {
    try {
      const fresh = await staffFetch('/api/rbac');
      if (fresh && fresh.sectionToggles) {
        const prevJson = JSON.stringify({ t: liveMe?.sectionToggles, g: liveMe?.cashierGuardrails });
        const merged = mergeLiveCashierAccess({ ...liveMe, ...fresh });
        const nextJson = JSON.stringify({ t: merged.sectionToggles, g: merged.cashierGuardrails });
        if (prevJson !== nextJson) {
          liveMe = merged;
          if (typeof onAccessUpdated === 'function') {
            try { onAccessUpdated(liveMe); } catch {}
          }
          const tabs = getVisibleTabs();
          if (!tabs.some((t) => t.id === state.activeTab)) state.activeTab = 'pos';
          renderNavTabs();
          renderActiveTabBody();
          toast('Cashier access synced live.');
        }
      }
    } catch {
      // Non-fatal fallback
    }
  };

  let activeRealtimeClient = supabaseClient;
  const startRealtimeRbacSubscription = async () => {
    try {
      if (!activeRealtimeClient && typeof window !== 'undefined') {
        const mod = await import('../lib/supabase.js');
        activeRealtimeClient = mod?.supabase || null;
      }
      if (!activeRealtimeClient || typeof activeRealtimeClient.channel !== 'function' || state.destroyed) return;

      const channelName = `cashier-rbac-live-${liveMe?.staffId || liveMe?.userId || 'terminal'}-${Date.now()}`;
      const ch = activeRealtimeClient
        .channel(channelName)
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'roles' },
          (payload) => {
            const row = payload?.new;
            if (!row) return;
            const rowRole = String(row.name || '').toLowerCase();
            const matchesRole =
              (liveMe?.roleId && String(row.id) === String(liveMe.roleId)) ||
              rowRole === String(liveMe?.role || 'cashier').toLowerCase() ||
              rowRole.includes('cashier');
            if (matchesRole) {
              applyLiveAccessUpdate({ roleRow: row }, true);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'admin_users' },
          (payload) => {
            const row = payload?.new;
            if (!row) return;
            const matchesMe =
              (liveMe?.staffId && String(row.id) === String(liveMe.staffId)) ||
              (liveMe?.userId && String(row.user_id) === String(liveMe.userId)) ||
              (liveMe?.email && String(row.email || '').toLowerCase() === String(liveMe.email).toLowerCase());
            if (matchesMe) {
              if (row.is_active === false) {
                toast('Your staff account was deactivated by Administrator.', true);
                if (typeof onLogout === 'function') onLogout();
                return;
              }
              applyLiveAccessUpdate({ staffRow: row }, true);
            }
          }
        );

      state.realtimeChannel = ch;
      ch.subscribe();
    } catch {
      // Realtime unavailable in offline/test mode — graceful fallback via periodic poll
    }
  };

  const sendCashierHeartbeat = async () => {
    if (state.destroyed) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const deviceId =
      typeof localStorage !== 'undefined' ? localStorage.getItem('limra_pos_device_id') || null : null;
    try {
      await staffFetch('/api/alerts', {
        method: 'POST',
        body: {
          action: 'pos_heartbeat',
          portal: 'cashier',
          deviceId,
          deviceName: `Cashier POS (${liveMe?.email || 'Counter'})`,
          storeId: liveMe?.storeId || null
        }
      });
    } catch {
      // Non-blocking heartbeat
    }
  };

  // ── Keyboard Shortcuts (F1 Hold, F2 Settle, Esc Mobile Bill) + Network Listeners + Polling ──
  const onKeyDown = (e) => {
    if (state.destroyed || state.activeTab !== 'pos' || state.modalOpen) return;
    if (e.key === 'Escape' && state.mobileBillOpen) {
      setMobileBillOpen(false);
      updateMobileBillBar(getCurrentBilling());
      return;
    }
    if (e.key === 'F1') {
      e.preventDefault();
      if (allowed('cashier.hold_orders')) {
        triggerHoldBill();
      } else {
        toast('Hold Bill is turned OFF by Administrator.', true);
      }
    } else if (e.key === 'F2') {
      e.preventDefault();
      triggerSettleBill();
    }
  };

  const onOnlineStatus = () => {
    state.online = typeof navigator !== 'undefined' ? navigator.onLine : true;
    updateHeaderBadges();
    if (state.online) {
      refreshOrdersAndTabs();
      sendCashierHeartbeat();
    }
  };

  if (typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown);
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnlineStatus);
    window.addEventListener('offline', onOnlineStatus);
    window.addEventListener('resize', syncHeaderHeightVar);
  }

  renderShell();
  loadMenuAndSettings().then(() => {
    if (state.activeTab === 'pos') renderPosCatalog();
    updateHeaderBadges();
  });
  refreshOrdersAndTabs();
  startRealtimeRbacSubscription();
  sendCashierHeartbeat();

  let pollTicks = 0;
  state.pollTimer = setInterval(() => {
    if (typeof document === 'undefined' || !document.hidden) {
      pollTicks += 1;
      refreshOrdersAndTabs();
      // Graceful RBAC refresh fallback every 60s in case Realtime socket drops
      if (pollTicks % 6 === 0) refreshLiveRbacFallback();
    }
  }, POLL_INTERVAL_MS);

  state.heartbeatTimer = setInterval(() => {
    sendCashierHeartbeat();
  }, CASHIER_HEARTBEAT_INTERVAL_MS);

  const destroy = () => {
    state.destroyed = true;
    clearInterval(state.pollTimer);
    clearInterval(state.heartbeatTimer);
    if (state.realtimeChannel && activeRealtimeClient && typeof activeRealtimeClient.removeChannel === 'function') {
      try { activeRealtimeClient.removeChannel(state.realtimeChannel); } catch {}
    } else if (state.realtimeChannel && typeof state.realtimeChannel.unsubscribe === 'function') {
      try { state.realtimeChannel.unsubscribe(); } catch {}
    }
    state.realtimeChannel = null;
    if (state.headerResizeObserver) {
      try { state.headerResizeObserver.disconnect(); } catch {}
      state.headerResizeObserver = null;
    }
    if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnlineStatus);
      window.removeEventListener('offline', onOnlineStatus);
      window.removeEventListener('resize', syncHeaderHeightVar);
    }
  };
  destroy.destroy = destroy;
  destroy.applyLiveAccessUpdate = applyLiveAccessUpdate;
  return destroy;
}
