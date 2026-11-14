/**
 * LIMRA RESTAURANT POS & ONLINE ORDER MODULE
 * CANONICAL ORDER SOURCE IDENTIFICATION & LIFECYCLE ENGINE
 *
 * Provides deterministic, backwards-compatible classification across:
 * 1. website_delivery - Customer online home delivery orders
 * 2. website_pickup   - Customer online takeaway/self-pickup orders
 * 3. table_qr        - In-restaurant QR dining rounds (Tables 1-19, multi-round)
 * 4. pos_dine_in     - Cashier-created in-store table orders
 * 5. pos_takeaway    - Cashier-created in-store counter takeaway orders
 * 6. pos_delivery    - Cashier-created phone/walk-in delivery orders
 * 7. unknown         - Unrecognized / malformed records
 */

export const ORDER_SOURCES = Object.freeze({
  WEBSITE_DELIVERY: 'website_delivery',
  WEBSITE_PICKUP: 'website_pickup',
  TABLE_QR: 'table_qr',
  POS_DINE_IN: 'pos_dine_in',
  POS_TAKEAWAY: 'pos_takeaway',
  POS_DELIVERY: 'pos_delivery',
  UNKNOWN: 'unknown'
});

export const SOURCE_LABELS = Object.freeze({
  website_delivery: 'Website Delivery',
  website_pickup: 'Website Pickup',
  table_qr: 'Table QR',
  pos_dine_in: 'POS Dine-in',
  pos_takeaway: 'POS Takeaway',
  pos_delivery: 'POS Delivery',
  unknown: 'Unknown Source'
});

export const SOURCE_BADGES = Object.freeze({
  website_delivery: { label: 'Website Delivery', icon: '🚗', color: '#059669', bg: '#ecfdf5', border: '#a7f3d0' },
  website_pickup:   { label: 'Website Pickup',   icon: '🥡', color: '#4f46e5', bg: '#eef2ff', border: '#c7d2fe' },
  table_qr:         { label: 'Table QR',         icon: '🍽️', color: '#d97706', bg: '#fffbeb', border: '#fde68a' },
  pos_dine_in:      { label: 'POS Dine-in',      icon: '🏪', color: '#2563eb', bg: '#eff6ff', border: '#bfdbfe' },
  pos_takeaway:     { label: 'POS Takeaway',     icon: '🛍️', color: '#7c3aed', bg: '#f5f3ff', border: '#ddd6fe' },
  pos_delivery:     { label: 'POS Delivery',     icon: '🛵', color: '#0891b2', bg: '#ecfeff', border: '#a5f3fc' },
  unknown:          { label: 'Unknown',          icon: '❓', color: '#6b7280', bg: '#f3f4f6', border: '#e5e7eb' }
});

export const ORDER_STATUSES = Object.freeze([
  'pending',
  'confirmed',
  'preparing',
  'ready',
  'delivered',
  'cancelled',
  'hold'
]);

export const TICKET_STATUSES = Object.freeze([
  'OPEN',
  'HOLD',
  'BILLED',
  'PAID',
  'CLOSED',
  'CANCELLED'
]);

export const PAYMENT_STATUSES = Object.freeze([
  'unpaid',
  'paid',
  'refunded',
  'failed'
]);

/**
 * Valid order status transitions map
 */
export const VALID_ORDER_STATUS_TRANSITIONS = Object.freeze({
  pending: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'ready', 'delivered', 'cancelled'],
  preparing: ['ready', 'delivered', 'cancelled'],
  ready: ['delivered', 'cancelled'],
  hold: ['confirmed', 'cancelled'],
  delivered: [], // Terminal fulfillment
  cancelled: []  // Terminal
});

/**
 * Checks whether an order status transition is allowed
 * @param {string} currentStatus
 * @param {string} nextStatus
 * @returns {boolean}
 */
export function canTransitionOrderStatus(currentStatus, nextStatus) {
  if (!currentStatus || !nextStatus) return false;
  if (currentStatus === nextStatus) return true;
  const allowed = VALID_ORDER_STATUS_TRANSITIONS[currentStatus];
  return Array.isArray(allowed) && allowed.includes(nextStatus);
}

/**
 * Authoritatively determines the operational source of an order.
 * Works seamlessly for:
 * 1. Tagged orders containing `[SOURCE: ...]`
 * 2. In-memory cashier sessions (`options.cashierCreatedOrderIds`)
 * 3. Historical orders prior to tagging via deterministic heuristics
 * 4. Offline / queued orders via idempotency keys
 *
 * @param {Object} order - Order record
 * @param {Object} [options] - Optional runtime context
 * @param {Set<string>} [options.cashierCreatedOrderIds] - In-memory Set of locally-created cashier IDs
 * @returns {string} One of ORDER_SOURCES
 */
export function getOrderSource(order, options = {}) {
  if (!order || typeof order !== 'object') {
    return ORDER_SOURCES.UNKNOWN;
  }

  const notes = String(order.notes || '').trim();
  const orderType = String(order.order_type || '').toLowerCase().trim();
  const idempotencyKey = String(order.idempotency_key || '').trim();
  const tableNum = order.table_number !== null && order.table_number !== undefined
    ? Number(order.table_number)
    : (notes.match(/\[TABLE:\s*([^\]|]+)\]/i) ? Number(notes.match(/\[TABLE:\s*([^\]|]+)\]/i)[1].replace(/\D/g, '')) : null);
  const isTableType = orderType === 'table' || orderType === 'dine_in' || (tableNum !== null && !isNaN(tableNum) && tableNum > 0);

  // 1. Session & In-Memory Cashier Check (guarantees cashier actions are never classified as external)
  const cashierIds = options.cashierCreatedOrderIds;
  const isCashierSessionOrder = cashierIds && (
    (order.id && cashierIds.has(String(order.id))) ||
    (order.order_number && cashierIds.has(String(order.order_number)))
  );

  const isPosIdempotency = idempotencyKey.startsWith('pos_create_') || idempotencyKey.startsWith('adm_');

  // 2. Explicit Tag Parsing in Notes: [SOURCE: pos | website | table_qr]
  const sourceTagMatch = notes.match(/\[SOURCE:\s*([a-z_]+)\]/i);
  if (sourceTagMatch) {
    const rawTag = sourceTagMatch[1].toLowerCase().trim();
    if (rawTag === 'pos') {
      if (isTableType) return ORDER_SOURCES.POS_DINE_IN;
      if (orderType === 'delivery' || notes.includes('[DELIVERY]')) return ORDER_SOURCES.POS_DELIVERY;
      return ORDER_SOURCES.POS_TAKEAWAY;
    }
    if (rawTag === 'table_qr') {
      return ORDER_SOURCES.TABLE_QR;
    }
    if (rawTag === 'website') {
      if (orderType === 'delivery' || notes.includes('[DELIVERY]')) return ORDER_SOURCES.WEBSITE_DELIVERY;
      return ORDER_SOURCES.WEBSITE_PICKUP;
    }
  }

  // 3. Explicit In-Memory Cashier Suppression & Explicit POS Markers
  const hasExplicitPosMarkers =
    /\[WAITER:\s*[^\]]+\]/i.test(notes) ||
    notes.includes('[HOLD_ORDER]') ||
    notes.includes('[BILLED_UNPAID]') ||
    notes.includes('[FINAL_BILL]') ||
    /\[DELIVERY\]\s*Place:/i.test(notes) ||
    idempotencyKey.startsWith('pos_hold_') ||
    idempotencyKey.startsWith('pos_bill_') ||
    idempotencyKey.startsWith('pos_kot_');

  if (isCashierSessionOrder || isPosIdempotency || hasExplicitPosMarkers) {
    if (isTableType) return ORDER_SOURCES.POS_DINE_IN;
    if (orderType === 'delivery' || notes.includes('[DELIVERY]')) return ORDER_SOURCES.POS_DELIVERY;
    return ORDER_SOURCES.POS_TAKEAWAY;
  }

  // 4. Table QR Determination (authoritative for all rounds)
  // Table QR orders placed via place_table_round or saveTableRound ALWAYS have [ROUND: N] in notes
  const hasRoundTag = /\[ROUND:\s*\d+\]/i.test(notes);
  const hasParentTag = /\[PARENT_ORDER_ID:\s*([^\]|]+)\]/i.test(notes);
  const isTableQrIdempotency = idempotencyKey.startsWith('table_') || idempotencyKey.startsWith('tbl_');

  if (isTableType && (hasRoundTag || hasParentTag || isTableQrIdempotency)) {
    return ORDER_SOURCES.TABLE_QR;
  }

  // If table type without any round/parent/table_qr markers -> POS Dine-in
  if (isTableType) {
    return ORDER_SOURCES.POS_DINE_IN;
  }

  // 5. Delivery Classification: Website Delivery vs POS Delivery
  const isDeliveryType = orderType === 'delivery' || notes.includes('[DELIVERY]');
  if (isDeliveryType) {
    // POS delivery marker
    const hasPosPlace = /\[DELIVERY\]\s*Place:/i.test(notes);
    if (hasPosPlace) {
      return ORDER_SOURCES.POS_DELIVERY;
    }

    // Authentic Website delivery markers
    const hasWebsiteArea = /Selected Area:/i.test(notes);
    const hasWebsiteDistance = /Distance:\s*[\d.]+\s*km/i.test(notes);
    const hasCoordinates = (order.latitude !== null && order.latitude !== undefined && !isNaN(Number(order.latitude))) &&
                           (order.longitude !== null && order.longitude !== undefined && !isNaN(Number(order.longitude)));
    const hasLocationVerified = order.location_verified === true;
    const hasCustomerEmail = /\[EMAIL:\s*[^\]|]+\]/i.test(notes);
    const hasRazorpayOnline = /\[PAYMENT:\s*Online\s*\(Razorpay\)/i.test(notes);
    const hasAuthUserId = Boolean(order.user_id && String(order.user_id).trim() !== '');
    const hasWebsiteDeliveryNotes = Boolean(order.delivery_notes && String(order.delivery_notes).trim() !== '');

    if (hasWebsiteArea || hasWebsiteDistance || hasCoordinates || hasLocationVerified || hasCustomerEmail || hasRazorpayOnline || hasAuthUserId || hasWebsiteDeliveryNotes) {
      return ORDER_SOURCES.WEBSITE_DELIVERY;
    }

    // Default untagged delivery safely to POS delivery so non-website orders never leak into Online Orders
    return ORDER_SOURCES.POS_DELIVERY;
  }

  // 6. Pickup / Takeaway Classification: Website Pickup vs POS Takeaway
  const isPickupType = orderType === 'pickup' || orderType === 'takeaway' || notes.includes('[SELF PICKUP]');
  if (isPickupType) {
    // POS takeaway markers
    const hasBilledUnpaid = notes.includes('[BILLED_UNPAID]') || notes.includes('[FINAL_BILL]');
    const isWalkInName = (order.customer_name || '').trim().toLowerCase() === 'walk-in guest';
    const isDefaultPhone = (order.customer_phone || '').trim() === '9999999999';

    if (hasBilledUnpaid || isWalkInName || isDefaultPhone || orderType === 'takeaway') {
      return ORDER_SOURCES.POS_TAKEAWAY;
    }

    // Authentic Website pickup markers
    const hasCustomerEmail = /\[EMAIL:\s*[^\]|]+\]/i.test(notes);
    const hasRazorpayOnline = /\[PAYMENT:\s*Online\s*\(Razorpay\)/i.test(notes);
    const hasAuthUserId = Boolean(order.user_id && String(order.user_id).trim() !== '');
    const hasWebPaymentTag = /\[PAYMENT:\s*(Cash on Delivery|Pay at Restaurant|Card|Online|UPI)\s*-\s*(UNPAID|PAID)/i.test(notes);

    if (hasCustomerEmail || hasRazorpayOnline || hasAuthUserId || (orderType === 'pickup' && hasWebPaymentTag)) {
      return ORDER_SOURCES.WEBSITE_PICKUP;
    }

    // Default untagged pickup safely to POS takeaway so local/POS orders never leak into Online Orders
    return ORDER_SOURCES.POS_TAKEAWAY;
  }

  return ORDER_SOURCES.UNKNOWN;
}

/**
 * Returns true if the order originated from an external customer channel (Website or Table QR)
 * that requires review/processing in the ONLINE ORDER module.
 *
 * @param {Object} order
 * @param {Object} [options]
 * @returns {boolean}
 */
export function isExternalOrder(order, options = {}) {
  const source = getOrderSource(order, options);
  return (
    source === ORDER_SOURCES.WEBSITE_DELIVERY ||
    source === ORDER_SOURCES.WEBSITE_PICKUP ||
    source === ORDER_SOURCES.TABLE_QR
  );
}

/**
 * Extracts structured Table QR round and session information.
 *
 * @param {Object} order
 * @param {Array<Object>} [allOrders=[]]
 * @returns {Object}
 */
export function getTableRoundInfo(order, allOrders = []) {
  if (!order || typeof order !== 'object') {
    return {
      isTableQr: false,
      tableNumber: null,
      tableZone: 'indoor',
      roundNumber: 1,
      parentOrderId: null,
      sessionId: null,
      isSubsequentRound: false,
      label: ''
    };
  }

  const notes = String(order.notes || '').trim();
  const source = getOrderSource(order);
  const isTable = source === ORDER_SOURCES.TABLE_QR || source === ORDER_SOURCES.POS_DINE_IN;

  let tableNumber = order.table_number !== null && order.table_number !== undefined
    ? Number(order.table_number)
    : null;

  if (tableNumber === null) {
    const tableMatch = notes.match(/\[TABLE:\s*([^\]|]+)\]/i);
    if (tableMatch) {
      tableNumber = parseInt(tableMatch[1].replace(/\D/g, ''), 10) || null;
    }
  }

  let tableZone = order.table_zone || (tableNumber !== null && tableNumber > 9 ? 'outdoor' : 'indoor');

  // Extract explicit Round Number
  let roundNumber = 1;
  const roundMatch = notes.match(/\[ROUND:\s*(\d+)\]/i);
  if (roundMatch) {
    roundNumber = parseInt(roundMatch[1], 10) || 1;
  }

  // Extract explicit Parent Order ID
  let parentOrderId = null;
  const parentMatch = notes.match(/\[PARENT_ORDER(?:_ID)?:\s*([^\]|]+)\]/i);
  if (parentMatch) {
    parentOrderId = parentMatch[1].trim();
  } else if (order.parent_order_id) {
    parentOrderId = String(order.parent_order_id);
  } else if (order.consolidated_into_order_id) {
    parentOrderId = String(order.consolidated_into_order_id);
  }

  // Session ID resolution: parent order ID if round > 1, else this order's ID
  const sessionId = parentOrderId || String(order.id || '');
  const isSubsequentRound = roundNumber > 1 || Boolean(parentOrderId);

  // Label construction
  let label = '';
  if (tableNumber !== null) {
    label = isSubsequentRound
      ? `Table ${tableNumber} · Round ${roundNumber}`
      : `Table ${tableNumber} · Round 1`;
  } else {
    label = `Round ${roundNumber}`;
  }

  return {
    isTableQr: source === ORDER_SOURCES.TABLE_QR,
    isDineIn: isTable,
    tableNumber,
    tableZone,
    roundNumber,
    parentOrderId,
    sessionId,
    isSubsequentRound,
    label
  };
}

/**
 * Computes grouping metadata for the ONLINE ORDER dashboard.
 * - Table QR rounds are grouped by session (`sessionId`).
 * - Website orders are standalone groups.
 *
 * @param {Object} order
 * @param {Array<Object>} [allOrders=[]]
 * @returns {Object}
 */
export function getOrderDisplayGroup(order, allOrders = []) {
  if (!order || typeof order !== 'object') {
    return {
      groupType: 'unknown',
      groupId: 'unknown',
      key: 'unknown',
      source: ORDER_SOURCES.UNKNOWN
    };
  }

  const source = getOrderSource(order);

  if (source === ORDER_SOURCES.TABLE_QR) {
    const roundInfo = getTableRoundInfo(order, allOrders);
    const sessionKey = roundInfo.sessionId || String(order.id || '');
    return {
      groupType: 'table_session',
      groupId: sessionKey,
      key: `table_session_${sessionKey}`,
      tableNumber: roundInfo.tableNumber,
      tableZone: roundInfo.tableZone,
      roundNumber: roundInfo.roundNumber,
      parentOrderId: roundInfo.parentOrderId,
      isParent: !roundInfo.parentOrderId,
      source: ORDER_SOURCES.TABLE_QR
    };
  }

  if (source === ORDER_SOURCES.WEBSITE_DELIVERY || source === ORDER_SOURCES.WEBSITE_PICKUP) {
    const orderKey = String(order.id || order.order_number || Math.random());
    return {
      groupType: 'standalone',
      groupId: orderKey,
      key: `order_${orderKey}`,
      orderType: order.order_type,
      source
    };
  }

  const posKey = String(order.id || order.order_number || Math.random());
  return {
    groupType: 'pos',
    groupId: posKey,
    key: `pos_${posKey}`,
    source
  };
}
