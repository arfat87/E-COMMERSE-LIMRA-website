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

export function buildTableStates(orders, count = TABLE_COUNT) {
  const states = Array.from({ length: count }, (_, i) => ({ table: i + 1, state: 'free', orders: [] }));
  for (const o of orders || []) {
    const n = Number(o.table_number);
    if (!n || n < 1 || n > count || !isActiveOrder(o)) continue;
    const t = states[n - 1];
    t.orders.push(o);
    if (o.status === 'ready') t.state = 'ready';
    else if (t.state !== 'ready') t.state = 'occupied';
  }
  return states;
}

export function mapsLink(order) {
  const lat = Number(order?.latitude);
  const lng = Number(order?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
  }
  const q = [order?.landmark, order?.delivery_notes, order?.notes].filter(Boolean).join(' ');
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
