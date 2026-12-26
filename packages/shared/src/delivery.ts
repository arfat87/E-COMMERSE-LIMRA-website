/**
 * @limra/shared — Egra Delivery Pricing, Haversine Distance,
 * IST Late-Night Surcharge & 4-Part Address Sanitizer
 */

export const EGRA_ORIGIN = Object.freeze({
  lat: 21.8603074,
  lng: 87.4793798,
} as const);

export interface DeliveryPricingConfig {
  per_km_rate: number;
  base_delivery_fee: number;
  min_delivery_fee: number;
  max_delivery_distance_km: number;
  free_delivery_above: number;
  min_order_above_5km: number;
  min_order_above_10km: number;
  late_night_enabled: boolean;
  late_night_start_hour: number;
  late_night_end_hour: number;
  late_night_surcharge: number;
  origin_lat: number;
  origin_lng: number;
}

export const DEFAULT_DELIVERY_PRICING: Readonly<DeliveryPricingConfig> = Object.freeze({
  per_km_rate: 10,
  base_delivery_fee: 0,
  min_delivery_fee: 10,
  max_delivery_distance_km: 15,
  free_delivery_above: 0,
  min_order_above_5km: 500,
  min_order_above_10km: 1500,
  late_night_enabled: true,
  late_night_start_hour: 22,
  late_night_end_hour: 5,
  late_night_surcharge: 25,
  origin_lat: EGRA_ORIGIN.lat,
  origin_lng: EGRA_ORIGIN.lng,
});

export interface WebsiteMediaConfig {
  hero_bg_url: string;
  profile_photo_url: string;
  about_photo_url: string;
  exterior_photo_url: string;
  promo_banner_url: string;
  hero_headline: string;
  hero_tagline: string;
}

export const DEFAULT_WEBSITE_MEDIA: Readonly<WebsiteMediaConfig> = Object.freeze({
  hero_bg_url: "/images/hero_bg.png",
  profile_photo_url: "/images/logo.png",
  about_photo_url: "/images/about.jpg",
  exterior_photo_url: "/images/restaurant_exterior.png",
  promo_banner_url: "/images/food_biryani.png",
  hero_headline: "",
  hero_tagline: "",
});

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = parseInt(String(val ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toBool(val: unknown, fallback: boolean): boolean {
  if (typeof val === "boolean") return val;
  if (val === "true" || val === 1 || val === "1") return true;
  if (val === "false" || val === 0 || val === "0") return false;
  return fallback;
}

function sanitizeMediaUrl(val: unknown, fallback: string): string {
  const clean = String(val ?? "").trim();
  if (!clean) return fallback;
  if (
    clean.startsWith("/") ||
    /^https?:\/\//i.test(clean) ||
    /^data:image\/[a-z0-9.+-]+;base64,/i.test(clean)
  ) {
    return clean.slice(0, 2000);
  }
  return fallback;
}

export interface GpsPair {
  latitude: number;
  longitude: number;
}

/**
 * Strictly validates a (latitude, longitude) GPS coordinate pair.
 * Rejects empty strings, null/undefined, NaN/Infinity, out-of-range values, and (0, 0).
 */
export function parseValidGpsPair(rawLat: unknown, rawLng: unknown): GpsPair | null {
  if (
    rawLat === null ||
    rawLat === undefined ||
    rawLat === "" ||
    rawLng === null ||
    rawLng === undefined ||
    rawLng === ""
  ) {
    return null;
  }
  const latVal = typeof rawLat === "string" ? rawLat.trim() : rawLat;
  const lngVal = typeof rawLng === "string" ? rawLng.trim() : rawLng;
  if (latVal === "" || lngVal === "") return null;
  const lat = Number(latVal);
  const lng = Number(lngVal);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { latitude: lat, longitude: lng };
}

/**
 * Great-circle Haversine distance in kilometers between two GPS points.
 * Defaults destination to Egra Restaurant origin (`EGRA_ORIGIN`) when 2 args are passed.
 */
export function computeHaversineKm(
  lat1: number,
  lng1: number,
  lat2: number = EGRA_ORIGIN.lat,
  lng2: number = EGRA_ORIGIN.lng
): number | null {
  const a1 = Number(lat1);
  const o1 = Number(lng1);
  const a2 = Number(lat2);
  const o2 = Number(lng2);
  if (![a1, o1, a2, o2].every(Number.isFinite)) return null;
  if (
    a1 < -90 ||
    a1 > 90 ||
    a2 < -90 ||
    a2 > 90 ||
    o1 < -180 ||
    o1 > 180 ||
    o2 < -180 ||
    o2 > 180
  ) {
    return null;
  }

  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(a2 - a1);
  const dLng = toRad(o2 - o1);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * sinDLng * sinDLng;
  const dist = 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(dist * 100) / 100;
}

/**
 * Checks whether a timestamp falls inside the late-night window in IST (UTC+5:30).
 * Properly handles overnight wraps like 22:00 -> 05:00 IST.
 */
export function isLateNightIst(
  nowDate: Date | string = new Date(),
  startHour = 22,
  endHour = 5
): boolean {
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const ts = d.getTime();
  if (!Number.isFinite(ts)) return false;

  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istHour = new Date(ts + istOffsetMs).getUTCHours();

  const start = clampInt(startHour, 22, 0, 23);
  const end = clampInt(endHour, 5, 0, 23);

  if (start === end) return false;
  if (start > end) {
    return istHour >= start || istHour < end;
  }
  return istHour >= start && istHour < end;
}

export function normalizeDeliveryPricingConfig(
  raw: Record<string, unknown> | Partial<DeliveryPricingConfig> = {},
  base: Partial<DeliveryPricingConfig> = DEFAULT_DELIVERY_PRICING
): DeliveryPricingConfig {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const d: DeliveryPricingConfig = { ...DEFAULT_DELIVERY_PRICING, ...(base || {}) };

  return {
    per_km_rate: Math.round(clampNum(src["per_km_rate"], d.per_km_rate, 0, 500) * 100) / 100,
    base_delivery_fee:
      Math.round(clampNum(src["base_delivery_fee"], d.base_delivery_fee, 0, 500) * 100) / 100,
    min_delivery_fee:
      Math.round(clampNum(src["min_delivery_fee"], d.min_delivery_fee, 0, 500) * 100) / 100,
    max_delivery_distance_km:
      Math.round(clampNum(src["max_delivery_distance_km"], d.max_delivery_distance_km, 1, 100) * 10) /
      10,
    free_delivery_above:
      Math.round(clampNum(src["free_delivery_above"], d.free_delivery_above, 0, 100000) * 100) / 100,
    min_order_above_5km:
      Math.round(clampNum(src["min_order_above_5km"], d.min_order_above_5km, 0, 100000) * 100) / 100,
    min_order_above_10km:
      Math.round(clampNum(src["min_order_above_10km"], d.min_order_above_10km, 0, 100000) * 100) /
      100,
    late_night_enabled: toBool(src["late_night_enabled"], d.late_night_enabled),
    late_night_start_hour: clampInt(src["late_night_start_hour"], d.late_night_start_hour, 0, 23),
    late_night_end_hour: clampInt(src["late_night_end_hour"], d.late_night_end_hour, 0, 23),
    late_night_surcharge:
      Math.round(clampNum(src["late_night_surcharge"], d.late_night_surcharge, 0, 500) * 100) / 100,
    origin_lat: clampNum(src["origin_lat"], d.origin_lat, -90, 90),
    origin_lng: clampNum(src["origin_lng"], d.origin_lng, -180, 180),
  };
}

export function normalizeWebsiteMedia(
  raw: Record<string, unknown> | Partial<WebsiteMediaConfig> = {},
  base: Partial<WebsiteMediaConfig> = DEFAULT_WEBSITE_MEDIA
): WebsiteMediaConfig {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const d: WebsiteMediaConfig = { ...DEFAULT_WEBSITE_MEDIA, ...(base || {}) };

  return {
    hero_bg_url: sanitizeMediaUrl(src["hero_bg_url"], d.hero_bg_url),
    profile_photo_url: sanitizeMediaUrl(src["profile_photo_url"], d.profile_photo_url),
    about_photo_url: sanitizeMediaUrl(src["about_photo_url"], d.about_photo_url),
    exterior_photo_url: sanitizeMediaUrl(src["exterior_photo_url"], d.exterior_photo_url),
    promo_banner_url: sanitizeMediaUrl(src["promo_banner_url"], d.promo_banner_url),
    hero_headline: String(
      src["hero_headline"] !== undefined ? src["hero_headline"] : d.hero_headline
    )
      .trim()
      .slice(0, 140),
    hero_tagline: String(
      src["hero_tagline"] !== undefined ? src["hero_tagline"] : d.hero_tagline
    )
      .trim()
      .slice(0, 240),
  };
}

export interface EvaluateDistanceMinOrderParams {
  distanceKm?: number | string | null;
  foodSubtotal?: number;
  config?: Partial<DeliveryPricingConfig>;
}

export interface DistanceMinOrderResult {
  allowed: boolean;
  requiredMin: number;
  foodSubtotal: number;
  shortfall: number;
  distanceKm: number | null;
  tierLabel: string;
  tierKey: "standard" | "above_5km" | "above_10km";
  thresholdKm: number;
  message: string;
}

/**
 * Evaluates distance-based minimum FOOD order subtotal requirements
 * (strictly excluding delivery charge, late-night fee, and taxes).
 */
export function evaluateDistanceMinimumOrder({
  distanceKm = null,
  foodSubtotal = 0,
  config = DEFAULT_DELIVERY_PRICING,
}: EvaluateDistanceMinOrderParams = {}): DistanceMinOrderResult {
  const cfg = normalizeDeliveryPricingConfig(config, DEFAULT_DELIVERY_PRICING);
  const hasValidDistance =
    distanceKm !== null &&
    distanceKm !== undefined &&
    distanceKm !== "" &&
    Number.isFinite(Number(distanceKm)) &&
    Number(distanceKm) >= 0;

  const rawDist = hasValidDistance ? Number(distanceKm) : null;
  const roundedDist = rawDist !== null ? Math.round(rawDist * 10) / 10 : null;
  const numericFoodSubtotal = Math.max(0, Math.round((Number(foodSubtotal) || 0) * 100) / 100);

  let requiredMin = 0;
  let tierLabel = "Within 5 km";
  let tierKey: "standard" | "above_5km" | "above_10km" = "standard";
  let thresholdKm = 0;

  if (rawDist !== null && rawDist > 10) {
    requiredMin = Number(cfg.min_order_above_10km ?? 1500);
    tierLabel = "Beyond 10 km";
    tierKey = "above_10km";
    thresholdKm = 10;
  } else if (rawDist !== null && rawDist > 5) {
    requiredMin = Number(cfg.min_order_above_5km ?? 500);
    tierLabel = "Beyond 5 km";
    tierKey = "above_5km";
    thresholdKm = 5;
  }

  const allowed = requiredMin <= 0 ? true : numericFoodSubtotal >= requiredMin;
  const shortfall = Math.max(0, Math.round((requiredMin - numericFoodSubtotal) * 100) / 100);
  const message = !allowed
    ? `Minimum food order of ₹${requiredMin} (excluding delivery charge) is required for delivery beyond ${thresholdKm} km. Add ₹${shortfall} more.`
    : requiredMin > 0 && roundedDist !== null
      ? `Order acceptable for delivery (${roundedDist.toFixed(1)} km)`
      : "";

  return {
    allowed,
    requiredMin,
    foodSubtotal: numericFoodSubtotal,
    shortfall,
    distanceKm: roundedDist,
    tierLabel,
    tierKey,
    thresholdKm,
    message,
  };
}

export interface ComputeDeliveryFeeParams {
  latitude?: number | null;
  longitude?: number | null;
  distanceKm?: number | null;
  subtotal?: number;
  nowDate?: Date | string;
  config?: Partial<DeliveryPricingConfig>;
}

export interface DeliveryFeeBreakdown {
  distanceKm: number | null;
  rawDistanceKm: number | null;
  baseFee: number;
  distanceFee: number;
  isLateNight: boolean;
  lateNightFee: number;
  totalDeliveryFee: number;
  freeDeliveryApplied: boolean;
  withinRange: boolean;
  maxDistanceKm: number;
  perKmRate: number;
  breakdownLabel: string;
}

/**
 * Computes distance-based delivery charge (₹/km + base + min fee + free threshold + IST late-night surcharge).
 */
export function computeDistanceDeliveryFee({
  latitude = null,
  longitude = null,
  distanceKm = null,
  subtotal = 0,
  nowDate = new Date(),
  config = DEFAULT_DELIVERY_PRICING,
}: ComputeDeliveryFeeParams = {}): DeliveryFeeBreakdown {
  const cfg = normalizeDeliveryPricingConfig(config, DEFAULT_DELIVERY_PRICING);

  let computedDist: number | null = null;
  if (
    distanceKm !== null &&
    distanceKm !== undefined &&
    Number.isFinite(Number(distanceKm)) &&
    Number(distanceKm) >= 0
  ) {
    computedDist = Number(distanceKm);
  } else if (
    latitude !== null &&
    longitude !== null &&
    latitude !== undefined &&
    longitude !== undefined
  ) {
    computedDist = computeHaversineKm(cfg.origin_lat, cfg.origin_lng, latitude, longitude);
  }

  const roundedDist = computedDist !== null ? Math.round(computedDist * 10) / 10 : null;
  const withinRange = computedDist === null ? true : computedDist <= cfg.max_delivery_distance_km;

  const baseFee = Math.round(cfg.base_delivery_fee);
  const rawDistanceFee = roundedDist !== null ? Math.round(roundedDist * cfg.per_km_rate) : 0;
  const preMinFee = baseFee + rawDistanceFee;
  const coreFee = Math.max(Math.round(cfg.min_delivery_fee), preMinFee);

  const numericSubtotal = Number(subtotal) || 0;
  const freeDeliveryApplied =
    cfg.free_delivery_above > 0 && numericSubtotal >= cfg.free_delivery_above;
  const effectiveCoreFee = freeDeliveryApplied ? 0 : coreFee;
  const distanceFee = freeDeliveryApplied ? 0 : effectiveCoreFee - baseFee;

  const isLateNight =
    cfg.late_night_enabled &&
    isLateNightIst(nowDate, cfg.late_night_start_hour, cfg.late_night_end_hour);
  const lateNightFee = isLateNight ? Math.round(cfg.late_night_surcharge) : 0;
  const totalDeliveryFee = effectiveCoreFee + lateNightFee;

  const parts: string[] = [];
  if (freeDeliveryApplied) {
    parts.push("FREE Delivery");
  } else if (roundedDist !== null && roundedDist <= 1) {
    parts.push(`Min. local delivery fee ₹${effectiveCoreFee} (0–1 km)`);
  } else if (roundedDist !== null) {
    parts.push(`${roundedDist.toFixed(1)} km × ₹${cfg.per_km_rate}/km = ₹${effectiveCoreFee}`);
  } else {
    parts.push(`Delivery ₹${effectiveCoreFee}`);
  }
  if (lateNightFee > 0) {
    parts.push(`Late Night +₹${lateNightFee}`);
  }
  const breakdownLabel =
    parts.length > 1 ? `${parts.join(" + ")} = ₹${totalDeliveryFee}` : (parts[0] ?? "");

  return {
    distanceKm: roundedDist,
    rawDistanceKm: computedDist,
    baseFee,
    distanceFee: Math.max(0, distanceFee),
    isLateNight,
    lateNightFee,
    totalDeliveryFee,
    freeDeliveryApplied,
    withinRange,
    maxDistanceKm: cfg.max_delivery_distance_km,
    perKmRate: cfg.per_km_rate,
    breakdownLabel,
  };
}

const INTERNAL_TAG_RE =
  /\[(?:EMAIL|CGST|SGST|IGST|GST|GPS|SOURCE|TABLE|COUPON|DELIVERY_FEE|DELIVERY_CHARGE|LATE_NIGHT|DISTANCE|PAYMENT|PAYMENT_STATUS|DISCOUNT_PCT|DISCOUNT_AMT|DISCOUNT|ROUND|PARENT_ORDER(?:_ID)?|HOLD_ORDER|BILLED_UNPAID|FINAL_BILL|DELIVERY|SELF PICKUP|WAITER|BILL\s+REQUESTED|TRANSFERRED_[^\]]*|SWAPPED_[^\]]*|VOID[^\]]*|AMEND[^\]]*)[^\]]*\]/gi;

/**
 * Strips internal system `[TAG:...]` metadata from legacy order notes for clean customer/rider display.
 */
export function stripInternalOrderTags(text = ""): string {
  return String(text || "")
    .replace(INTERNAL_TAG_RE, " ")
    .replace(/\s*\|\s*(?=\||$)/g, " ")
    .replace(/^\s*\|\s*|\s*\|\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Sanitizes a delivery address string by stripping any embedded `[TAG:...]` metadata,
 * collapsing extra whitespace, and capping length to 400 characters.
 */
export function sanitizeDeliveryAddress(address: unknown): string {
  return stripInternalOrderTags(String(address ?? "")).slice(0, 400);
}

export interface OrderAddressInput {
  delivery_address?: string | null;
  address?: string | null;
  address_line?: string | null;
  notes?: string | null;
  landmark?: string | null;
  delivery_notes?: string | null;
  rider_notes?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
}

export interface FourPartAddress {
  delivery_address: string;
  primaryAddress: string;
  landmark: string;
  delivery_notes: string;
  instructions: string;
  rider_notes: string;
  riderNotes: string;
  latitude: number | null;
  longitude: number | null;
  gps: GpsPair | null;
  mapsUrl: string | null;
}

export function buildGoogleMapsDirectionsUrl(order: OrderAddressInput | null | undefined): string | null {
  if (!order) return null;
  const gps = parseValidGpsPair(order.latitude, order.longitude);
  if (gps) {
    return `https://www.google.com/maps/dir/?api=1&destination=${gps.latitude},${gps.longitude}&travelmode=driving`;
  }
  const primary = sanitizeDeliveryAddress(
    order.delivery_address || order.address_line || order.address || order.notes || ""
  );
  const landmark = sanitizeDeliveryAddress(order.landmark || "");
  const q = [primary, landmark].filter(Boolean).join(", ").trim();
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
}

/**
 * Extracts a clean 4-part structured delivery address from an order record:
 *   1. `delivery_address` / `primaryAddress` (never raw `[TAG:...]` metadata)
 *   2. `landmark`
 *   3. `delivery_notes` / `instructions` (customer delivery instructions)
 *   4. `gps` (`latitude`, `longitude`, `mapsUrl`), plus `rider_notes`
 */
export function parseFourPartAddress(order: OrderAddressInput | null | undefined): FourPartAddress {
  if (!order || typeof order !== "object") {
    return {
      delivery_address: "",
      primaryAddress: "",
      landmark: "",
      delivery_notes: "",
      instructions: "",
      rider_notes: "",
      riderNotes: "",
      latitude: null,
      longitude: null,
      gps: null,
      mapsUrl: null,
    };
  }

  const structuredAddr = sanitizeDeliveryAddress(
    order.delivery_address || order.address_line || order.address || ""
  );
  const cleanedLegacyNotes = sanitizeDeliveryAddress(order.notes || "");
  const primaryAddress = structuredAddr || cleanedLegacyNotes;
  const landmark = sanitizeDeliveryAddress(order.landmark || "");
  const instructions = sanitizeDeliveryAddress(order.delivery_notes || "");
  const riderNotes = String(order.rider_notes || "").trim();

  let gps = parseValidGpsPair(order.latitude, order.longitude);
  if (!gps && order.notes) {
    const gpsMatch = String(order.notes).match(/\[GPS:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\]/i);
    if (gpsMatch?.[1] && gpsMatch?.[2]) {
      gps = parseValidGpsPair(gpsMatch[1], gpsMatch[2]);
    }
  }

  const mapsUrl = buildGoogleMapsDirectionsUrl({
    delivery_address: primaryAddress,
    landmark,
    latitude: gps?.latitude ?? null,
    longitude: gps?.longitude ?? null,
  });

  return {
    delivery_address: primaryAddress,
    primaryAddress,
    landmark,
    delivery_notes: instructions,
    instructions,
    rider_notes: riderNotes,
    riderNotes,
    latitude: gps?.latitude ?? null,
    longitude: gps?.longitude ?? null,
    gps,
    mapsUrl,
  };
}
