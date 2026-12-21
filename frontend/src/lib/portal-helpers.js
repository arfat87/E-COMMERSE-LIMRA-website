/** Pure, DOM-free helpers for the staff portals (unit-testable in Node). */

export const TABLE_COUNT = 19;
export const KITCHEN_NEXT = { pending: 'preparing', confirmed: 'preparing', preparing: 'ready' };

const PORTAL_SEGMENTS = {
  cashier: 'cashier',
  waiter: 'waiter',
  delivery: 'delivery',
  kitchen: 'kitchen',
  'stock-user': 'data_user'
};

/** Portal role key from the URL path (`/waiter`) or `?role=` fallback (dev server). */
export function resolvePortalKey(pathname = '', search = '') {
  const seg = String(pathname).replace(/\/+$/, '').split('/').pop().replace(/\.html$/, '').toLowerCase();
  if (PORTAL_SEGMENTS[seg]) return PORTAL_SEGMENTS[seg];
  const q = new URLSearchParams(search).get('role');
  return q && Object.values(PORTAL_SEGMENTS).includes(q) ? q : null;
}

export const isActiveOrder = (o) =>
  !['delivered', 'cancelled'].includes(String(o?.status)) && o?.payment_status !== 'paid';

export function buildBillRequestNote(existingNotes = '', staffLabel = '') {
  const base = String(existingNotes || '').trim();
  if (base.includes('[BILL REQUESTED]')) return base;
  const tag = staffLabel ? `[BILL REQUESTED] by ${String(staffLabel).trim()}` : '[BILL REQUESTED]';
  return base ? `${base} ${tag}` : tag;
}

export function hasBillRequested(orders = []) {
  return Boolean(
    (orders || []).some(
      (o) =>
        isActiveOrder(o) &&
        (String(o?.ticket_status || '').toUpperCase() === 'HOLD' ||
          String(o?.notes || '').includes('[BILL REQUESTED]'))
    )
  );
}

export function mergeMenuWithOverrides(baseItems = [], overrides = []) {
  const map = new Map();
  for (const ov of overrides || []) {
    if (ov && ov.id !== undefined && ov.id !== null) {
      map.set(Number(ov.id), ov);
    }
  }
  return (baseItems || []).map((item) => {
    const ov = map.get(Number(item.id));
    return {
      id: Number(item.id),
      name: item.name,
      category: item.category || 'other',
      emoji: item.emoji || '🍽️',
      price: ov?.price !== undefined && ov?.price !== null ? Number(ov.price) : Number(item.price || 0),
      available: ov ? ov.available !== false : true
    };
  });
}

export function buildTableStates(orders, count = TABLE_COUNT) {
  const states = Array.from({ length: count }, (_, i) => ({
    table: i + 1,
    state: 'free',
    orders: [],
    billRequested: false
  }));
  for (const o of orders || []) {
    const n = Number(o.table_number);
    if (!n || n < 1 || n > count || !isActiveOrder(o)) continue;
    const t = states[n - 1];
    t.orders.push(o);
    if (o.status === 'ready') t.state = 'ready';
    else if (t.state !== 'ready') t.state = 'occupied';
  }
  for (const t of states) {
    t.billRequested = hasBillRequested(t.orders);
  }
  return states;
}

const INTERNAL_TAG_RE = /\[(?:EMAIL|CGST|SGST|IGST|GST|GPS|SOURCE|TABLE|COUPON|DELIVERY_FEE|LATE_NIGHT|DISTANCE|BILL\s+REQUESTED|TRANSFERRED_[^\]]*|SWAPPED_[^\]]*|VOID[^\]]*|AMEND[^\]]*)[^\]]*\]/gi;

/**
 * Strips internal system tags (`[EMAIL:...]`, `[CGST:...]`, `[GPS:...]`, etc.)
 * from legacy `orders.notes` text for clean customer-facing / rider display.
 */
export function stripInternalOrderTags(text = '') {
  return String(text || '')
    .replace(INTERNAL_TAG_RE, ' ')
    .replace(/\s*\|\s*(?=\||$)/g, ' ')
    .replace(/^\s*\|\s*|\s*\|\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Extracts a clean 4-part delivery address hierarchy from an order record:
 *   1. primaryAddress: structured `delivery_address` (or tag-stripped legacy `notes`)
 *   2. landmark: `landmark`
 *   3. instructions: customer `delivery_notes` (kept cleanly separate)
 *   4. riderNotes: rider-only `rider_notes`
 */
export function parseDeliveryAddress(order) {
  if (!order || typeof order !== 'object') {
    return { primaryAddress: '', landmark: '', instructions: '', riderNotes: '' };
  }
  const structuredAddr = String(order.delivery_address || '').trim();
  const cleanedLegacyNotes = stripInternalOrderTags(order.notes || '');
  const primaryAddress = structuredAddr || cleanedLegacyNotes;
  const landmark = String(order.landmark || '').trim();
  const instructions = String(order.delivery_notes || '').trim();
  const riderNotes = String(order.rider_notes || '').trim();

  return {
    primaryAddress,
    landmark,
    instructions,
    riderNotes
  };
}

export function mapsLink(order) {
  const lat = Number(order?.latitude);
  const lng = Number(order?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
  }
  const { primaryAddress, landmark } = parseDeliveryAddress(order);
  const q = [primaryAddress, landmark].filter(Boolean).join(', ').trim();
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
}

/** Delivery milestones only — there is intentionally NO accept / reject step. */
export function nextDeliveryStep(order) {
  const s = order?.delivery_status;
  if (s === 'delivered' || order?.status === 'delivered') return null;
  if (s === 'out_for_delivery') return { status: 'delivered', label: '✅ Delivered' };
  if (s === 'picked_up') return { status: 'out_for_delivery', label: '🛵 Out for delivery' };
  return { status: 'picked_up', label: '📦 Picked up' };
}
