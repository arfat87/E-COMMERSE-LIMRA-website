import { supabase } from "./supabase.js";

export const DEFAULT_DELIVERY_PRICING = Object.freeze({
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
  origin_lat: 21.8603074,
  origin_lng: 87.4793798
});

export const DEFAULT_WEBSITE_MEDIA = Object.freeze({
  hero_bg_url: "/images/hero_bg.png",
  profile_photo_url: "/images/logo.png",
  about_photo_url: "/images/about.jpg",
  exterior_photo_url: "/images/restaurant_exterior.png",
  promo_banner_url: "/images/food_biryani.png",
  hero_headline: "",
  hero_tagline: ""
});

let runtimeDeliveryPricing = null;
let runtimeWebsiteMedia = null;

export function resetRuntimePricingMediaState() {
  runtimeDeliveryPricing = null;
  runtimeWebsiteMedia = null;
}

function isMissingSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.message || "");
  return (
    code === "PGRST204" ||
    code === "PGRST205" ||
    code === "42P01" ||
    code === "42703" ||
    /schema cache|does not exist|Could not find the/i.test(msg)
  );
}

function clampNum(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampInt(val, fallback, min, max) {
  const n = parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toBool(val, fallback) {
  if (typeof val === "boolean") return val;
  if (val === "true" || val === 1 || val === "1") return true;
  if (val === "false" || val === 0 || val === "0") return false;
  return fallback;
}

function sanitizeMediaUrl(val, fallback) {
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

/**
 * Great-circle Haversine distance in kilometers between two GPS points.
 */
export function computeHaversineKm(lat1, lng1, lat2, lng2) {
  const a1 = Number(lat1);
  const o1 = Number(lng1);
  const a2 = Number(lat2);
  const o2 = Number(lng2);
  if (![a1, o1, a2, o2].every(Number.isFinite)) return null;
  if (a1 < -90 || a1 > 90 || a2 < -90 || a2 > 90 || o1 < -180 || o1 > 180 || o2 < -180 || o2 > 180) {
    return null;
  }

  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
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
export function isLateNightIst(nowDate = new Date(), startHour = 22, endHour = 5) {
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

export function normalizeDeliveryPricingConfig(raw = {}, base = DEFAULT_DELIVERY_PRICING) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const d = { ...DEFAULT_DELIVERY_PRICING, ...(base || {}) };

  return {
    per_km_rate: Math.round(clampNum(src.per_km_rate, d.per_km_rate, 0, 500) * 100) / 100,
    base_delivery_fee: Math.round(clampNum(src.base_delivery_fee, d.base_delivery_fee, 0, 500) * 100) / 100,
    min_delivery_fee: Math.round(clampNum(src.min_delivery_fee, d.min_delivery_fee, 0, 500) * 100) / 100,
    max_delivery_distance_km: Math.round(clampNum(src.max_delivery_distance_km, d.max_delivery_distance_km, 1, 100) * 10) / 10,
    free_delivery_above: Math.round(clampNum(src.free_delivery_above, d.free_delivery_above, 0, 100000) * 100) / 100,
    min_order_above_5km: Math.round(clampNum(src.min_order_above_5km, d.min_order_above_5km, 0, 100000) * 100) / 100,
    min_order_above_10km: Math.round(clampNum(src.min_order_above_10km, d.min_order_above_10km, 0, 100000) * 100) / 100,
    late_night_enabled: toBool(src.late_night_enabled, d.late_night_enabled),
    late_night_start_hour: clampInt(src.late_night_start_hour, d.late_night_start_hour, 0, 23),
    late_night_end_hour: clampInt(src.late_night_end_hour, d.late_night_end_hour, 0, 23),
    late_night_surcharge: Math.round(clampNum(src.late_night_surcharge, d.late_night_surcharge, 0, 500) * 100) / 100,
    origin_lat: clampNum(src.origin_lat, d.origin_lat, -90, 90),
    origin_lng: clampNum(src.origin_lng, d.origin_lng, -180, 180)
  };
}

export function normalizeWebsiteMedia(raw = {}, base = DEFAULT_WEBSITE_MEDIA) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const d = { ...DEFAULT_WEBSITE_MEDIA, ...(base || {}) };

  return {
    hero_bg_url: sanitizeMediaUrl(src.hero_bg_url, d.hero_bg_url),
    profile_photo_url: sanitizeMediaUrl(src.profile_photo_url, d.profile_photo_url),
    about_photo_url: sanitizeMediaUrl(src.about_photo_url, d.about_photo_url),
    exterior_photo_url: sanitizeMediaUrl(src.exterior_photo_url, d.exterior_photo_url),
    promo_banner_url: sanitizeMediaUrl(src.promo_banner_url, d.promo_banner_url),
    hero_headline: String(src.hero_headline !== undefined ? src.hero_headline : d.hero_headline).trim().slice(0, 140),
    hero_tagline: String(src.hero_tagline !== undefined ? src.hero_tagline : d.hero_tagline).trim().slice(0, 240)
  };
}

/**
 * Evaluates distance-based minimum FOOD order subtotal requirements
 * (strictly excluding delivery charge, late-night fee, and taxes).
 *
 * Tiers:
 * - distanceKm <= 5 (or null/unprovided): requiredMin = 0
 * - 5 < distanceKm <= 10: requiredMin = config.min_order_above_5km (default ₹500)
 * - distanceKm > 10:      requiredMin = config.min_order_above_10km (default ₹1500)
 */
export function evaluateDistanceMinimumOrder({
  distanceKm = null,
  foodSubtotal = 0,
  config = DEFAULT_DELIVERY_PRICING
} = {}) {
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
  let tierKey = "standard";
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
    : requiredMin > 0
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
    message
  };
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
  config = DEFAULT_DELIVERY_PRICING
} = {}) {
  const cfg = normalizeDeliveryPricingConfig(config, DEFAULT_DELIVERY_PRICING);

  let computedDist = null;
  if (distanceKm !== null && distanceKm !== undefined && Number.isFinite(Number(distanceKm)) && Number(distanceKm) >= 0) {
    computedDist = Number(distanceKm);
  } else if (latitude !== null && longitude !== null && latitude !== undefined && longitude !== undefined) {
    computedDist = computeHaversineKm(cfg.origin_lat, cfg.origin_lng, latitude, longitude);
  }

  const roundedDist = computedDist !== null ? Math.round(computedDist * 10) / 10 : null;
  const withinRange = roundedDist === null ? true : roundedDist <= cfg.max_delivery_distance_km;

  const baseFee = Math.round(cfg.base_delivery_fee);
  const rawDistanceFee = roundedDist !== null ? Math.round(roundedDist * cfg.per_km_rate) : 0;
  const preMinFee = baseFee + rawDistanceFee;
  const coreFee = Math.max(Math.round(cfg.min_delivery_fee), preMinFee);

  const numericSubtotal = Number(subtotal) || 0;
  const freeDeliveryApplied = cfg.free_delivery_above > 0 && numericSubtotal >= cfg.free_delivery_above;
  const effectiveCoreFee = freeDeliveryApplied ? 0 : coreFee;
  const distanceFee = freeDeliveryApplied ? 0 : effectiveCoreFee - baseFee;

  const isLateNight =
    cfg.late_night_enabled &&
    isLateNightIst(nowDate, cfg.late_night_start_hour, cfg.late_night_end_hour);
  const lateNightFee = isLateNight ? Math.round(cfg.late_night_surcharge) : 0;
  const totalDeliveryFee = effectiveCoreFee + lateNightFee;

  const parts = [];
  if (freeDeliveryApplied) {
    parts.push("FREE Delivery");
  } else if (roundedDist !== null) {
    const ratePart = `${roundedDist.toFixed(1)} km × ₹${cfg.per_km_rate}/km = ₹${effectiveCoreFee}`;
    parts.push(ratePart);
  } else {
    parts.push(`Delivery ₹${effectiveCoreFee}`);
  }
  if (lateNightFee > 0) {
    parts.push(`Late Night +₹${lateNightFee}`);
  }
  const breakdownLabel =
    parts.length > 1 ? `${parts.join(" + ")} = ₹${totalDeliveryFee}` : parts[0];

  return {
    distanceKm: roundedDist,
    baseFee,
    distanceFee: Math.max(0, distanceFee),
    isLateNight,
    lateNightFee,
    totalDeliveryFee,
    freeDeliveryApplied,
    withinRange,
    maxDistanceKm: cfg.max_delivery_distance_km,
    perKmRate: cfg.per_km_rate,
    breakdownLabel
  };
}

/**
 * Loads delivery_pricing & website_media from store_settings -> printer_settings -> runtime fallback -> defaults.
 */
export async function getDeliveryPricingAndMedia(dbClient = supabase) {
  let dbPricing = null;
  let dbMedia = null;
  let schemaReady = false;

  for (const table of ["store_settings", "printer_settings"]) {
    try {
      const { data, error } = await dbClient.from(table).select("*").limit(1);
      if (!error && Array.isArray(data) && data.length > 0) {
        const row = data[0];
        if (row.delivery_pricing && typeof row.delivery_pricing === "object") {
          dbPricing = dbPricing || { ...row.delivery_pricing };
          schemaReady = true;
        }
        if (row.min_order_above_5km !== undefined && row.min_order_above_5km !== null) {
          dbPricing = dbPricing || {};
          if (dbPricing.min_order_above_5km === undefined) dbPricing.min_order_above_5km = row.min_order_above_5km;
        }
        if (row.min_order_above_10km !== undefined && row.min_order_above_10km !== null) {
          dbPricing = dbPricing || {};
          if (dbPricing.min_order_above_10km === undefined) dbPricing.min_order_above_10km = row.min_order_above_10km;
        }
        if (row.website_media && typeof row.website_media === "object") {
          dbMedia = dbMedia || row.website_media;
          schemaReady = true;
        }
      }
    } catch {}
    if (dbPricing && dbMedia) break;
  }

  const effectivePricing =
    !schemaReady && dbClient === supabase && runtimeDeliveryPricing
      ? runtimeDeliveryPricing
      : dbPricing || {};
  const effectiveMedia =
    !schemaReady && dbClient === supabase && runtimeWebsiteMedia
      ? runtimeWebsiteMedia
      : dbMedia || {};

  return {
    deliveryPricing: normalizeDeliveryPricingConfig(effectivePricing, DEFAULT_DELIVERY_PRICING),
    websiteMedia: normalizeWebsiteMedia(effectiveMedia, DEFAULT_WEBSITE_MEDIA),
    schemaReady
  };
}

/**
 * Saves delivery_pricing and/or website_media into store_settings & printer_settings,
 * degrading cleanly to runtime session cache when columns are not migrated yet.
 */
export async function saveDeliveryPricingAndMedia(
  { delivery_pricing, website_media } = {},
  dbClient = supabase
) {
  const current = await getDeliveryPricingAndMedia(dbClient);
  const nextPricing =
    delivery_pricing !== undefined
      ? normalizeDeliveryPricingConfig(delivery_pricing, current.deliveryPricing)
      : current.deliveryPricing;
  const nextMedia =
    website_media !== undefined
      ? normalizeWebsiteMedia(website_media, current.websiteMedia)
      : current.websiteMedia;

  const nowIso = new Date().toISOString();
  const dbPatch = {
    ...(delivery_pricing !== undefined ? { delivery_pricing: nextPricing } : {}),
    ...(website_media !== undefined ? { website_media: nextMedia } : {}),
    updated_at: nowIso
  };

  let persisted = false;
  let schemaPending = false;

  if (delivery_pricing !== undefined || website_media !== undefined) {
    try {
      const { data: ssRows, error: selErr } = await dbClient
        .from("store_settings")
        .select("store_id")
        .limit(1);
      if (selErr) {
        if (isMissingSchemaError(selErr)) schemaPending = true;
      } else if (Array.isArray(ssRows) && ssRows.length > 0 && ssRows[0].store_id) {
        const { error } = await dbClient
          .from("store_settings")
          .update(dbPatch)
          .eq("store_id", ssRows[0].store_id);
        if (!error) persisted = true;
        else if (isMissingSchemaError(error)) schemaPending = true;
      } else {
        const { error } = await dbClient
          .from("store_settings")
          .insert([{ id: "default", ...dbPatch }]);
        if (!error) persisted = true;
        else if (isMissingSchemaError(error)) schemaPending = true;
      }
    } catch (err) {
      if (isMissingSchemaError(err)) schemaPending = true;
    }

    try {
      const { data: psRows, error: psSelErr } = await dbClient
        .from("printer_settings")
        .select("id")
        .limit(1);
      if (!psSelErr && Array.isArray(psRows) && psRows.length > 0) {
        const { error } = await dbClient
          .from("printer_settings")
          .update(dbPatch)
          .eq("id", psRows[0].id);
        if (!error) persisted = true;
        else if (isMissingSchemaError(error)) schemaPending = true;
      }
    } catch (err) {
      if (isMissingSchemaError(err)) schemaPending = true;
    }

    if (!persisted && dbClient === supabase) {
      runtimeDeliveryPricing = nextPricing;
      runtimeWebsiteMedia = nextMedia;
    } else if (persisted && dbClient === supabase) {
      runtimeDeliveryPricing = null;
      runtimeWebsiteMedia = null;
    }
  }

  return {
    deliveryPricing: nextPricing,
    websiteMedia: nextMedia,
    persisted,
    schemaPending: !persisted && schemaPending
  };
}
