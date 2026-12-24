import {
  DEFAULT_DELIVERY_PRICING,
  EGRA_ORIGIN,
  computeDistanceDeliveryFee,
  computeHaversineKm,
  parseValidGpsPair,
  type DeliveryPricingConfig,
} from '@limra/shared';
import type { OrderRecord } from '../../core/module-types.js';

export interface DeliveryOrderRecord extends OrderRecord {
  user_id?: string | null;
  subtotal_amount?: number | null;
  location_verified?: boolean | null;
  delivery_assigned_at?: string | null;
  delivery_picked_up_at?: string | null;
  delivery_delivered_at?: string | null;
  delivery_collected_amount?: number | null;
  delivery_settled_at?: string | null;
  delivery_settled_by?: string | null;
  accepted_at?: string | null;
  delivery_pricing_breakdown?: {
    distanceKm?: number | null;
    baseFee?: number;
    distanceFee?: number;
    isLateNight?: boolean;
    lateNightFee?: number;
    totalDeliveryFee?: number;
    freeDeliveryApplied?: boolean;
    perKmRate?: number;
    breakdownLabel?: string;
  } | null;
}

export interface RiderLocationRecord {
  riderId: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  heading: number | null;
  speed: number | null;
  orderId: string | null;
  updatedAt: string;
}

export interface DeliveryPaymentConfig {
  upiId: string;
  merchantName: string;
  razorpayEnabled: boolean;
}

export interface DeliverySummary {
  activeCount: number;
  pendingAcceptCount: number;
  deliveredCount: number;
  unsettledCashAmount: number;
}

export interface DeliveryApiResponse {
  orders?: DeliveryOrderRecord[];
  riderLocation?: RiderLocationRecord | null;
  riderLocations?: Record<string, RiderLocationRecord>;
  deliveryPricing?: Partial<DeliveryPricingConfig>;
  paymentConfig?: Partial<DeliveryPaymentConfig>;
  summary?: DeliverySummary | null;
  riders?: Array<{
    id: string;
    name?: string | null;
    phone?: string | null;
    email?: string | null;
    role?: string | null;
    is_active?: boolean;
  }>;
  googleMapsEnabled?: boolean;
}

export interface PublicMapsConfigResponse {
  googleMapsEnabled?: boolean;
  googleMapsApiKey?: string;
  upiId?: string;
  upi_id?: string;
  merchantName?: string;
  restaurantName?: string;
  razorpayEnabled?: boolean;
  restaurantCoords?: { lat?: number; lng?: number };
  deliveryPricing?: Partial<DeliveryPricingConfig>;
}

export interface RiderGpsState {
  lat: number;
  lng: number;
  accuracy: number | null;
  heading: number | null;
  speed: number | null;
  updatedAt: string;
}

export interface RiderLedgerSummary {
  activeCount: number;
  deliveredCount: number;
  cashCollected: number;
  upiCollected: number;
  cashInHandOwed: number;
  settledCash: number;
  totalDeliveryCharges: number;
}

export function round2(n: unknown): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function formatInr(n: unknown): string {
  return `₹${round2(n).toLocaleString('en-IN')}`;
}

export function extractOrderCoords(
  order: DeliveryOrderRecord | null | undefined,
): { lat: number; lng: number } | null {
  if (!order) return null;
  const direct = parseValidGpsPair(order.latitude, order.longitude);
  if (direct) {
    return { lat: direct.latitude, lng: direct.longitude };
  }
  const hay = [order.notes, order.delivery_notes, order.landmark].filter(Boolean).join(' ');
  if (!hay) return null;
  const gpsMatch = hay.match(/\[\s*GPS\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/i);
  if (gpsMatch?.[1] && gpsMatch?.[2]) {
    const parsed = parseValidGpsPair(gpsMatch[1], gpsMatch[2]);
    if (parsed) return { lat: parsed.latitude, lng: parsed.longitude };
  }
  return null;
}

export function computeDistanceAndEtaKm(
  order: DeliveryOrderRecord,
  origin: { lat: number; lng: number } = EGRA_ORIGIN,
): { distanceKm: number; etaMinutes: number } | null {
  const coords = extractOrderCoords(order);
  if (!coords) return null;
  const distKm = computeHaversineKm(origin.lat, origin.lng, coords.lat, coords.lng);
  if (distKm === null) return null;
  const roundedKm = Math.round(distKm * 10) / 10;
  const etaMinutes = Math.max(2, Math.round((distKm / 22) * 60 + 3));
  return { distanceKm: roundedKm, etaMinutes };
}

export function buildUpiPaymentUri(params: {
  pa: string;
  pn?: string;
  am?: number;
  tn?: string;
}): string {
  const vpa = String(params.pa || '').trim();
  if (!vpa || !vpa.includes('@')) return '';
  const name = String(params.pn || 'LIMRA Restaurant').trim() || 'LIMRA Restaurant';
  const queryParts = [`pa=${encodeURIComponent(vpa)}`, `pn=${encodeURIComponent(name)}`];
  const amount = Number(params.am);
  if (Number.isFinite(amount) && amount > 0) {
    queryParts.push(`am=${encodeURIComponent(amount.toFixed(2))}`);
  }
  queryParts.push('cu=INR');
  const note = String(params.tn || '').trim().slice(0, 80);
  if (note) {
    queryParts.push(`tn=${encodeURIComponent(note)}`);
  }
  return `upi://pay?${queryParts.join('&')}`;
}

export function resolveOrderDeliveryBreakdown(
  order: DeliveryOrderRecord,
  pricing: Partial<DeliveryPricingConfig> = DEFAULT_DELIVERY_PRICING,
  origin: { lat: number; lng: number } = EGRA_ORIGIN,
) {
  const srv = order.delivery_pricing_breakdown;
  if (srv && typeof srv === 'object') {
    const distKm =
      srv.distanceKm !== null && srv.distanceKm !== undefined && Number.isFinite(Number(srv.distanceKm))
        ? Math.round(Number(srv.distanceKm) * 10) / 10
        : order.distance_km !== null && order.distance_km !== undefined
          ? Math.round(Number(order.distance_km) * 10) / 10
          : null;
    const lateNightFee = Math.max(0, round2(srv.lateNightFee ?? order.late_night_fee ?? 0));
    const totalDeliveryFee = Math.max(0, round2(srv.totalDeliveryFee ?? order.delivery_fee ?? 0));
    const perKmRate = Number.isFinite(Number(srv.perKmRate))
      ? Number(srv.perKmRate)
      : Number(pricing.per_km_rate ?? DEFAULT_DELIVERY_PRICING.per_km_rate);
    return {
      distanceKm: distKm,
      perKmRate,
      lateNightFee,
      totalDeliveryFee,
      freeDeliveryApplied: Boolean(srv.freeDeliveryApplied),
      distanceFee: Math.max(0, round2(srv.distanceFee ?? Math.max(0, totalDeliveryFee - lateNightFee))),
    };
  }

  const coords = extractOrderCoords(order);
  return computeDistanceDeliveryFee({
    latitude: coords?.lat ?? null,
    longitude: coords?.lng ?? null,
    distanceKm: order.distance_km ?? null,
    subtotal: Number(order.subtotal_amount ?? order.subtotal ?? order.total_amount ?? 0),
    nowDate: order.created_at ? new Date(order.created_at) : new Date(),
    config: {
      ...DEFAULT_DELIVERY_PRICING,
      ...pricing,
      origin_lat: origin.lat,
      origin_lng: origin.lng,
    },
  });
}

export function needsRiderAcceptance(order: DeliveryOrderRecord): boolean {
  const st = String(order.status || '').toLowerCase();
  const ds = String(order.delivery_status || '').toLowerCase();
  if (st === 'delivered' || st === 'cancelled' || ds === 'delivered') return false;
  if (['accepted', 'picked_up', 'out_for_delivery'].includes(ds)) return false;
  if (!order.assigned_delivery_partner_id) return true;
  if (st === 'pending' || !ds || ds === 'assigned') return true;
  return false;
}

export function nextDeliveryStep(
  order: DeliveryOrderRecord,
): { status: 'picked_up' | 'out_for_delivery' | 'delivered'; label: string } | null {
  const st = String(order.status || '').toLowerCase();
  const ds = String(order.delivery_status || '').toLowerCase();
  if (st === 'delivered' || st === 'cancelled' || ds === 'delivered') return null;
  if (needsRiderAcceptance(order)) return null;
  if (ds === 'accepted') return { status: 'picked_up', label: '📦 Mark Picked Up' };
  if (ds === 'picked_up') return { status: 'out_for_delivery', label: '🛵 Out for Delivery' };
  if (ds === 'out_for_delivery') return { status: 'delivered', label: '✅ Mark Delivered' };
  return { status: 'picked_up', label: '📦 Mark Picked Up' };
}

export function milestoneStageIndex(order: DeliveryOrderRecord): number {
  const st = String(order.status || '').toLowerCase();
  const ds = String(order.delivery_status || '').toLowerCase();
  if (ds === 'delivered' || st === 'delivered') return 4;
  if (ds === 'out_for_delivery') return 3;
  if (ds === 'picked_up') return 2;
  if (ds === 'accepted' || !needsRiderAcceptance(order)) return 1;
  return 0;
}

/**
 * Computes rider cash handover and collection summary.
 * Strictly sums cash handover ONLY for `delivery_payment_mode = 'cash'` orders
 * (never summing UPI/online orders into cash handover).
 */
export function summarizeRiderLedger(orders: readonly DeliveryOrderRecord[]): RiderLedgerSummary {
  let activeCount = 0;
  let deliveredCount = 0;
  let cashCollected = 0;
  let upiCollected = 0;
  let cashInHandOwed = 0;
  let settledCash = 0;
  let totalDeliveryCharges = 0;

  for (const o of orders) {
    if (!o) continue;
    const status = String(o.status || '').toLowerCase();
    const delStatus = String(o.delivery_status || '').toLowerCase();
    const isCancelled = status === 'cancelled';
    const isDelivered = status === 'delivered' || delStatus === 'delivered';

    const feeRaw = Number(o.delivery_pricing_breakdown?.totalDeliveryFee ?? o.delivery_fee ?? 0);
    if (!isCancelled) {
      if (Number.isFinite(feeRaw) && feeRaw > 0) {
        totalDeliveryCharges += feeRaw;
      }
      if (isDelivered) deliveredCount += 1;
      else activeCount += 1;
    }

    const deliveryMode = String(o.delivery_payment_mode || '').toLowerCase();
    const collectedRaw = Number(o.delivery_collected_amount);
    const amt =
      Number.isFinite(collectedRaw) && collectedRaw > 0 ? collectedRaw : Number(o.total_amount) || 0;

    if (deliveryMode === 'upi') {
      upiCollected += amt;
    } else if (deliveryMode === 'cash') {
      cashCollected += amt;
      if (o.delivery_settled_at) settledCash += amt;
      else cashInHandOwed += amt;
    }
  }

  return {
    activeCount,
    deliveredCount,
    cashCollected: round2(cashCollected),
    upiCollected: round2(upiCollected),
    cashInHandOwed: round2(cashInHandOwed),
    settledCash: round2(settledCash),
    totalDeliveryCharges: round2(totalDeliveryCharges),
  };
}
