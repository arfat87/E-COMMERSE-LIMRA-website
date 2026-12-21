/**
 * =============================================================================
 * LIMRA RESTAURANT — CUSTOMER ACCOUNT, MULTI-ADDRESS BOOK & BLINKIT LOCATION ENGINE
 * =============================================================================
 * Pure, testable helpers for:
 * 1. Phone-default + Email customer authentication validation
 * 2. Multi-Address Book CRUD (Home / Work / Other, Default star, GPS coordinates)
 * 3. Customer Privacy Preferences normalization
 * 4. Blinkit-style Delivery Location matching, Header formatting & Google Maps SDK loader
 * 5. Server persistence wrappers (/api/auth sync-session & /api/customer-profile)
 */

import { resolveApiUrl } from './api-base.js';

export const LIMRA_COORDS = { lat: 21.8603074, lng: 87.4793798 };
export const ACTIVE_LOCATION_STORAGE_KEY = 'limra_active_delivery_location';
export const USER_PROFILE_CACHE_KEY = 'limra_user_profile';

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
  origin_lat: LIMRA_COORDS.lat,
  origin_lng: LIMRA_COORDS.lng
});

export const DEFAULT_WEBSITE_MEDIA = Object.freeze({
  hero_bg_url: '/images/hero_bg.png',
  profile_photo_url: '/images/logo.png',
  about_photo_url: '/images/about.jpg',
  exterior_photo_url: '/images/restaurant_exterior.png',
  promo_banner_url: '/images/food_biryani.png',
  hero_headline: '',
  hero_tagline: ''
});

function toFiniteNumber(val, fallback) {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Strictly validates a (latitude, longitude) GPS coordinate pair.
 * Rejects empty strings, null/undefined, NaN/Infinity, out-of-range values,
 * and (0, 0) Null Island (which Number("") / Number(null) silently coerces to).
 */
export function parseValidGpsPair(rawLat, rawLng) {
  if (
    rawLat === null || rawLat === undefined || rawLat === '' ||
    rawLng === null || rawLng === undefined || rawLng === ''
  ) {
    return null;
  }
  const latVal = typeof rawLat === 'string' ? rawLat.trim() : rawLat;
  const lngVal = typeof rawLng === 'string' ? rawLng.trim() : rawLng;
  if (latVal === '' || lngVal === '') return null;
  const lat = Number(latVal);
  const lng = Number(lngVal);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { latitude: lat, longitude: lng };
}

export function normalizeDeliveryPricingConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    per_km_rate: Math.max(0, toFiniteNumber(src.per_km_rate, DEFAULT_DELIVERY_PRICING.per_km_rate)),
    base_delivery_fee: Math.max(0, toFiniteNumber(src.base_delivery_fee, DEFAULT_DELIVERY_PRICING.base_delivery_fee)),
    min_delivery_fee: Math.max(0, toFiniteNumber(src.min_delivery_fee, DEFAULT_DELIVERY_PRICING.min_delivery_fee)),
    max_delivery_distance_km: Math.max(1, toFiniteNumber(src.max_delivery_distance_km, DEFAULT_DELIVERY_PRICING.max_delivery_distance_km)),
    free_delivery_above: Math.max(0, toFiniteNumber(src.free_delivery_above, DEFAULT_DELIVERY_PRICING.free_delivery_above)),
    min_order_above_5km: Math.max(0, toFiniteNumber(src.min_order_above_5km, DEFAULT_DELIVERY_PRICING.min_order_above_5km)),
    min_order_above_10km: Math.max(0, toFiniteNumber(src.min_order_above_10km, DEFAULT_DELIVERY_PRICING.min_order_above_10km)),
    late_night_enabled: src.late_night_enabled !== undefined ? Boolean(src.late_night_enabled) : DEFAULT_DELIVERY_PRICING.late_night_enabled,
    late_night_start_hour: Math.min(23, Math.max(0, Math.floor(toFiniteNumber(src.late_night_start_hour, DEFAULT_DELIVERY_PRICING.late_night_start_hour)))),
    late_night_end_hour: Math.min(23, Math.max(0, Math.floor(toFiniteNumber(src.late_night_end_hour, DEFAULT_DELIVERY_PRICING.late_night_end_hour)))),
    late_night_surcharge: Math.max(0, toFiniteNumber(src.late_night_surcharge, DEFAULT_DELIVERY_PRICING.late_night_surcharge)),
    origin_lat: toFiniteNumber(src.origin_lat, DEFAULT_DELIVERY_PRICING.origin_lat),
    origin_lng: toFiniteNumber(src.origin_lng, DEFAULT_DELIVERY_PRICING.origin_lng)
  };
}

export function normalizeWebsiteMedia(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const cleanUrl = (v, fb) => {
    const s = String(v || '').trim();
    if (!s) return fb;
    if (/^(https?:\/\/|\/|data:image\/)/i.test(s)) return s;
    return fb;
  };
  return {
    hero_bg_url: cleanUrl(src.hero_bg_url, DEFAULT_WEBSITE_MEDIA.hero_bg_url),
    profile_photo_url: cleanUrl(src.profile_photo_url, DEFAULT_WEBSITE_MEDIA.profile_photo_url),
    about_photo_url: cleanUrl(src.about_photo_url, DEFAULT_WEBSITE_MEDIA.about_photo_url),
    exterior_photo_url: cleanUrl(src.exterior_photo_url, DEFAULT_WEBSITE_MEDIA.exterior_photo_url),
    promo_banner_url: cleanUrl(src.promo_banner_url, DEFAULT_WEBSITE_MEDIA.promo_banner_url),
    hero_headline: String(src.hero_headline || '').trim().slice(0, 120),
    hero_tagline: String(src.hero_tagline || '').trim().slice(0, 220)
  };
}

/**
 * Checks if `nowDate` falls within the late-night surcharge window in IST (UTC+5:30).
 * Handles overnight wrap cleanly (e.g. 22 -> 5 means 22:00..23:59 and 00:00..04:59 IST).
 */
export function isLateNightIst(nowDate = new Date(), startHour = 22, endHour = 5) {
  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (Number.isNaN(d.getTime())) return false;
  const istMs = d.getTime() + 330 * 60 * 1000; // UTC+5:30
  const istHour = new Date(istMs).getUTCHours();
  const s = ((Math.floor(Number(startHour)) % 24) + 24) % 24;
  const e = ((Math.floor(Number(endHour)) % 24) + 24) % 24;
  if (s === e) return false;
  if (s > e) {
    return istHour >= s || istHour < e;
  }
  return istHour >= s && istHour < e;
}

/**
 * Evaluates distance-based minimum FOOD order subtotal requirements
 * (strictly excluding delivery fee, late-night surcharge, and taxes).
 * Mirrors `backend/api/lib/delivery-pricing.js` identically.
 */
export function evaluateDistanceMinimumOrder({
  distanceKm = null,
  foodSubtotal = 0,
  config = DEFAULT_DELIVERY_PRICING
} = {}) {
  const cfg = normalizeDeliveryPricingConfig(config);
  const hasValidDistance =
    distanceKm !== null &&
    distanceKm !== undefined &&
    distanceKm !== '' &&
    Number.isFinite(Number(distanceKm)) &&
    Number(distanceKm) >= 0;

  const rawDist = hasValidDistance ? Number(distanceKm) : null;
  const roundedDist = rawDist !== null ? Math.round(rawDist * 10) / 10 : null;
  const numericFoodSubtotal = Math.max(0, Math.round((Number(foodSubtotal) || 0) * 100) / 100);

  let requiredMin = 0;
  let tierLabel = 'Within 5 km';
  let tierKey = 'standard';
  let thresholdKm = 0;

  if (rawDist !== null && rawDist > 10) {
    requiredMin = Number(cfg.min_order_above_10km ?? 1500);
    tierLabel = 'Beyond 10 km';
    tierKey = 'above_10km';
    thresholdKm = 10;
  } else if (rawDist !== null && rawDist > 5) {
    requiredMin = Number(cfg.min_order_above_5km ?? 500);
    tierLabel = 'Beyond 5 km';
    tierKey = 'above_5km';
    thresholdKm = 5;
  }

  const allowed = requiredMin <= 0 ? true : numericFoodSubtotal >= requiredMin;
  const shortfall = Math.max(0, Math.round((requiredMin - numericFoodSubtotal) * 100) / 100);
  const message = !allowed
    ? `Minimum food order of ₹${requiredMin} (excluding delivery charge) is required for delivery beyond ${thresholdKm} km. Add ₹${shortfall} more.`
    : requiredMin > 0
      ? `Order acceptable for delivery (${roundedDist.toFixed(1)} km)`
      : '';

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
 * Computes live distance-based delivery fee (₹/km) + optional IST late-night surcharge.
 * Mirrors `backend/api/lib/delivery-pricing.js` identically.
 */
export function computeDistanceDeliveryFee({
  latitude = null,
  longitude = null,
  distanceKm = null,
  subtotal = 0,
  nowDate = new Date(),
  config = DEFAULT_DELIVERY_PRICING
} = {}) {
  const cfg = normalizeDeliveryPricingConfig(config);
  let dist = null;
  const validGps = parseValidGpsPair(latitude, longitude);
  if (validGps) {
    dist = Math.max(0.1, computeHaversineKm(validGps.latitude, validGps.longitude, cfg.origin_lat, cfg.origin_lng));
  }
  if (dist === null && distanceKm !== null && distanceKm !== undefined && distanceKm !== '') {
    const numDist = Number(distanceKm);
    if (Number.isFinite(numDist) && numDist > 0) {
      dist = numDist;
    }
  }

  const roundedDist = dist !== null ? Math.round(dist * 10) / 10 : 0;
  const withinRange = dist === null ? true : roundedDist <= cfg.max_delivery_distance_km;
  const baseFee = Math.round(cfg.base_delivery_fee);
  const rawDistanceFee = roundedDist > 0 ? Math.round(roundedDist * cfg.per_km_rate) : 0;
  const subtotalNum = Math.max(0, toFiniteNumber(subtotal, 0));
  const freeDeliveryApplied = cfg.free_delivery_above > 0 && subtotalNum >= cfg.free_delivery_above;

  const isLateNight = cfg.late_night_enabled
    ? isLateNightIst(nowDate, cfg.late_night_start_hour, cfg.late_night_end_hour)
    : false;
  const lateNightFee = isLateNight ? Math.round(cfg.late_night_surcharge) : 0;

  let distanceFee = freeDeliveryApplied ? 0 : Math.max(roundedDist > 0 ? Math.round(cfg.min_delivery_fee) : 0, baseFee + rawDistanceFee);
  if (roundedDist === 0 && !freeDeliveryApplied && baseFee > 0) {
    distanceFee = Math.max(Math.round(cfg.min_delivery_fee), baseFee);
  }
  const totalDeliveryFee = freeDeliveryApplied ? lateNightFee : distanceFee + lateNightFee;

  let breakdownLabel = '';
  if (!withinRange) {
    breakdownLabel = `Out of Delivery Zone (Max ${cfg.max_delivery_distance_km} km — Switch to Self-Pickup)`;
  } else if (freeDeliveryApplied) {
    breakdownLabel = lateNightFee > 0
      ? `Free Delivery + 🌙 Late Night ₹${lateNightFee}`
      : `Free Delivery (Order ≥ ₹${cfg.free_delivery_above})`;
  } else if (roundedDist > 0) {
    const core = `📍 ${roundedDist.toFixed(1)} km × ₹${cfg.per_km_rate}/km = ₹${distanceFee}`;
    breakdownLabel = lateNightFee > 0 ? `${core} + 🌙 Late Night ₹${lateNightFee}` : core;
  } else {
    breakdownLabel = `₹${cfg.per_km_rate}/km (min ₹${cfg.min_delivery_fee})${lateNightFee > 0 ? ` + 🌙 Late Night ₹${lateNightFee}` : ''}`;
  }

  return {
    distanceKm: roundedDist,
    baseFee,
    distanceFee,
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

const BUILTIN_AREA_CHARGES = {
  jerthan: 20,
  kudi: 40,
  egra: 100,
  qiya: 20,
  alangiri: 40,
  dobandhi: 50,
  mohanpur: 80,
  'kasba gola': 80,
  rajnagar: 100,
  atla: 150,
  boita: 50
};

const VALID_ADDRESS_TAGS = new Set(['Home', 'Work', 'Other']);

export function normalizeAuthMethod(method) {
  return String(method || '').trim().toLowerCase() === 'email' ? 'email' : 'phone';
}

export function validateCustomerLoginInput({ method = 'phone', phone = '', email = '' } = {}) {
  const normalizedMethod = normalizeAuthMethod(method);
  if (normalizedMethod === 'email') {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.endsWith('@limraresturent.in')) {
      return {
        valid: false,
        method: 'email',
        cleanPhone: '',
        cleanEmail,
        error: 'Please enter a valid email address.'
      };
    }
    return { valid: true, method: 'email', cleanPhone: '', cleanEmail, error: null };
  }

  const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
  if (cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
    return {
      valid: false,
      method: 'phone',
      cleanPhone,
      cleanEmail: '',
      error: 'Please enter a valid 10-digit Indian mobile number (e.g. 9876543210).'
    };
  }
  return { valid: true, method: 'phone', cleanPhone, cleanEmail: '', error: null };
}

function generateLocalAddrId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `addr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeAddressBook(addressesOrProfile) {
  let rawList = [];
  let defaultAddrId = null;

  if (Array.isArray(addressesOrProfile)) {
    rawList = addressesOrProfile;
  } else if (addressesOrProfile && typeof addressesOrProfile === 'object') {
    defaultAddrId = addressesOrProfile.default_address_id || null;
    if (Array.isArray(addressesOrProfile.addresses)) {
      rawList = addressesOrProfile.addresses;
    } else if (addressesOrProfile.address || addressesOrProfile.address_line || addressesOrProfile.delivery_area) {
      rawList = [{
        id: defaultAddrId || 'primary-address',
        label: 'Home',
        address_line: addressesOrProfile.address || addressesOrProfile.address_line || '',
        landmark: addressesOrProfile.landmark || '',
        delivery_area: addressesOrProfile.delivery_area || '',
        latitude: addressesOrProfile.latitude ?? null,
        longitude: addressesOrProfile.longitude ?? null,
        delivery_notes: addressesOrProfile.delivery_notes || '',
        location_verified: Boolean(addressesOrProfile.location_verified),
        is_default: true
      }];
    }
  }

  const normalized = rawList
    .filter((a) => a && typeof a === 'object')
    .slice(0, 10)
    .map((addr, idx) => {
      const rawTag = String(addr.label || 'Home').trim();
      const label = VALID_ADDRESS_TAGS.has(rawTag) ? rawTag : 'Other';
      const line = String(addr.address_line || addr.address || '').trim().slice(0, 300);
      const gps = parseValidGpsPair(addr.latitude, addr.longitude);
      const latNum = gps ? gps.latitude : null;
      const lngNum = gps ? gps.longitude : null;
      const id = String(addr.id || `addr_${idx}_${line.slice(0, 10).replace(/\W+/g, '')}` || generateLocalAddrId());

      return {
        id,
        label,
        address_line: line,
        address: line,
        landmark: String(addr.landmark || '').trim().slice(0, 160),
        delivery_area: String(addr.delivery_area || '').trim().slice(0, 120),
        delivery_notes: String(addr.delivery_notes || '').trim().slice(0, 200),
        latitude: latNum !== null && Number.isFinite(latNum) ? Number(latNum.toFixed(7)) : null,
        longitude: lngNum !== null && Number.isFinite(lngNum) ? Number(lngNum.toFixed(7)) : null,
        location_verified: Boolean(addr.location_verified || (addr.delivery_area && addr.delivery_area !== 'custom') || (latNum !== null && lngNum !== null)),
        is_default: Boolean(addr.is_default || (defaultAddrId && String(id) === String(defaultAddrId)))
      };
    })
    .filter((a) => a.address_line || a.delivery_area || (a.latitude !== null && a.longitude !== null));

  if (normalized.length > 0) {
    let seenDefault = false;
    for (const item of normalized) {
      if (item.is_default && !seenDefault) {
        seenDefault = true;
      } else {
        item.is_default = false;
      }
    }
    if (!seenDefault) {
      normalized[0].is_default = true;
    }
  }

  return normalized;
}

export function upsertAddressInBook(addresses = [], entry = {}) {
  const book = normalizeAddressBook(addresses);
  const rawTag = String(entry?.label || 'Home').trim();
  const label = VALID_ADDRESS_TAGS.has(rawTag) ? rawTag : 'Other';
  const line = String(entry?.address_line || entry?.address || '').trim().slice(0, 300);
  const gps = parseValidGpsPair(entry?.latitude, entry?.longitude);
  const latNum = gps ? gps.latitude : null;
  const lngNum = gps ? gps.longitude : null;
  const targetId = entry?.id ? String(entry.id) : generateLocalAddrId();

  const nextEntry = {
    id: targetId,
    label,
    address_line: line,
    address: line,
    landmark: String(entry?.landmark || '').trim().slice(0, 160),
    delivery_area: String(entry?.delivery_area || '').trim().slice(0, 120),
    delivery_notes: String(entry?.delivery_notes || '').trim().slice(0, 200),
    latitude: latNum !== null && Number.isFinite(latNum) ? Number(latNum.toFixed(7)) : null,
    longitude: lngNum !== null && Number.isFinite(lngNum) ? Number(lngNum.toFixed(7)) : null,
    location_verified: Boolean(entry?.location_verified || (entry?.delivery_area && entry.delivery_area !== 'custom') || (latNum !== null && lngNum !== null)),
    is_default: Boolean(entry?.is_default || book.length === 0)
  };

  const existingIdx = book.findIndex((a) => String(a.id) === targetId);
  let updated;
  if (existingIdx !== -1) {
    updated = [...book];
    updated[existingIdx] = nextEntry;
  } else {
    updated = [nextEntry, ...book].slice(0, 10);
  }

  if (nextEntry.is_default) {
    updated = updated.map((a) => ({ ...a, is_default: String(a.id) === targetId }));
  }

  return normalizeAddressBook(updated);
}

export function deleteAddressFromBook(addresses = [], id) {
  const strId = String(id || '');
  const filtered = normalizeAddressBook(addresses).filter((a) => String(a.id) !== strId);
  return normalizeAddressBook(filtered);
}

export function setDefaultAddressInBook(addresses = [], id) {
  const strId = String(id || '');
  const book = normalizeAddressBook(addresses).map((a) => ({
    ...a,
    is_default: String(a.id) === strId
  }));
  return normalizeAddressBook(book);
}

export function normalizeCustomerPrivacyPrefs(prefs) {
  const raw = prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
  return {
    save_addresses: raw.save_addresses !== false,
    order_updates: raw.order_updates !== false,
    promo_offers: Boolean(raw.promo_offers),
    share_live_location: raw.share_live_location !== false
  };
}

export function computeHaversineKm(lat1, lng1, lat2 = LIMRA_COORDS.lat, lng2 = LIMRA_COORDS.lng) {
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function matchDeliveryAreaFromText(addressText, deliveryAreas = []) {
  const lower = String(addressText || '').trim().toLowerCase();
  const normalizedZones = Array.isArray(deliveryAreas) && deliveryAreas.length > 0
    ? deliveryAreas.map((z) => ({
        areaKey: String(z.name || '').trim().toLowerCase(),
        areaLabel: String(z.name || '').trim(),
        deliveryFee: Number(z.delivery_fee ?? z.charge ?? 0),
        minOrder: Number(z.min_order ?? 0),
        estimatedTime: z.estimated_time || '20-35 mins'
      }))
    : Object.entries(BUILTIN_AREA_CHARGES).map(([k, fee]) => ({
        areaKey: k,
        areaLabel: k.replace(/\b\w/g, (c) => c.toUpperCase()),
        deliveryFee: fee,
        minOrder: 0,
        estimatedTime: '20-35 mins'
      }));

  if (lower) {
    // Prefer longest match first so e.g. 'kasba gola' matches cleanly
    const sorted = [...normalizedZones].sort((a, b) => b.areaKey.length - a.areaKey.length);
    for (const z of sorted) {
      if (z.areaKey && lower.includes(z.areaKey)) {
        return { ...z, isCustom: false };
      }
    }
  }

  return {
    areaKey: 'custom',
    areaLabel: 'Custom / GPS Location',
    deliveryFee: null,
    minOrder: 0,
    estimatedTime: '25-40 mins',
    isCustom: true
  };
}

export function formatHeaderLocationSummary(locationObj, deliveryAreas = []) {
  if (!locationObj || (!locationObj.delivery_area && !locationObj.address_line && !locationObj.address)) {
    return {
      title: 'Set Delivery Location',
      subtitle: '⚡ 20-30 min · Tap to choose area or GPS',
      isSet: false
    };
  }

  const areaKey = String(locationObj.delivery_area || '').trim().toLowerCase();
  const addrLine = String(locationObj.address_line || locationObj.address || '').trim();
  const label = String(locationObj.label || '').trim();
  const matched = areaKey && areaKey !== 'custom'
    ? matchDeliveryAreaFromText(areaKey, deliveryAreas)
    : matchDeliveryAreaFromText(addrLine, deliveryAreas);

  const areaDisplay = (!matched.isCustom && matched.areaLabel)
    ? matched.areaLabel
    : (addrLine ? addrLine.split(',')[0].trim().slice(0, 26) : 'Pinned Location');

  const title = label && VALID_ADDRESS_TAGS.has(label)
    ? `${label} · ${areaDisplay}`
    : areaDisplay;

  let feePart = '';
  if (!matched.isCustom && matched.deliveryFee !== null) {
    feePart = `₹${matched.deliveryFee} Delivery`;
  } else if (locationObj.distanceKm) {
    feePart = `${Number(locationObj.distanceKm).toFixed(1)} km (₹10/km)`;
  } else {
    feePart = 'GPS Verified';
  }

  const eta = matched.estimatedTime || '20-30 min';
  return {
    title,
    subtitle: `⚡ ${eta} · ${feePart}`,
    isSet: true
  };
}

/**
 * Auto-validates a delivery location (selected zone or GPS coordinates) against configured
 * delivery areas and max serviceable radius.
 */
export function validateDeliveryZoneSelection(locationObj, deliveryAreas = [], maxDeliveryKm = 18) {
  if (!locationObj || typeof locationObj !== 'object') {
    return {
      deliverable: false,
      outOfZone: false,
      areaKey: '',
      areaLabel: '',
      deliveryFee: null,
      minOrder: 0,
      estimatedTime: '25-35 mins',
      distanceKm: null,
      suggestPickup: false,
      message: 'Select a delivery area or pin your GPS location.'
    };
  }

  const areaKey = String(locationObj.delivery_area || '').trim().toLowerCase();
  const addrLine = String(locationObj.address_line || locationObj.address || '').trim();
  const matched = areaKey && areaKey !== 'custom'
    ? matchDeliveryAreaFromText(areaKey, deliveryAreas)
    : matchDeliveryAreaFromText(addrLine, deliveryAreas);

  let distanceKm = Number.isFinite(Number(locationObj.distanceKm)) ? Number(locationObj.distanceKm) : null;
  if (distanceKm === null && locationObj.latitude !== null && locationObj.latitude !== undefined && locationObj.longitude !== null && locationObj.longitude !== undefined) {
    const lat = Number(locationObj.latitude);
    const lng = Number(locationObj.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      distanceKm = Number(Math.max(0.1, computeHaversineKm(lat, lng)).toFixed(1));
    }
  }

  if (!matched.isCustom) {
    return {
      deliverable: true,
      outOfZone: false,
      areaKey: matched.areaKey,
      areaLabel: matched.areaLabel,
      deliveryFee: matched.deliveryFee,
      minOrder: matched.minOrder || 0,
      estimatedTime: matched.estimatedTime || '20-35 mins',
      distanceKm,
      suggestPickup: false,
      message: `Delivering to ${matched.areaLabel} · ₹${matched.deliveryFee} delivery · ${matched.estimatedTime || '20-35 mins'}`
    };
  }

  if (distanceKm !== null && distanceKm > maxDeliveryKm) {
    return {
      deliverable: false,
      outOfZone: true,
      areaKey: 'custom',
      areaLabel: 'Outside Standard Zone',
      deliveryFee: null,
      minOrder: 0,
      estimatedTime: 'Self-Pickup Available',
      distanceKm,
      suggestPickup: true,
      message: `Sorry, this pin is ${distanceKm.toFixed(1)} km away (we deliver within ${maxDeliveryKm} km). You can switch to Self-Pickup!`
    };
  }

  const dynamicFee = distanceKm !== null ? Math.max(20, Math.round(distanceKm * 10)) : null;
  return {
    deliverable: true,
    outOfZone: false,
    areaKey: 'custom',
    areaLabel: 'Custom GPS Location',
    deliveryFee: dynamicFee,
    minOrder: 0,
    estimatedTime: '25-40 mins',
    distanceKm,
    suggestPickup: false,
    message: dynamicFee !== null
      ? `GPS location verified (${distanceKm.toFixed(1)} km · est. ₹${dynamicFee} delivery)`
      : 'Custom address selected · Delivery charge calculated by distance'
  };
}

let googleMapsLoaderPromise = null;

export async function loadGoogleMapsSdk(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  if (window.google?.maps?.places) {
    return window.google.maps;
  }
  if (googleMapsLoaderPromise) {
    return googleMapsLoaderPromise;
  }

  googleMapsLoaderPromise = new Promise((resolve) => {
    const existingScript = document.querySelector('script[data-limra-gmaps="true"]');
    if (existingScript) {
      existingScript.addEventListener('load', () => resolve(window.google?.maps || null), { once: true });
      existingScript.addEventListener('error', () => resolve(null), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(cleanKey)}&libraries=places`;
    script.async = true;
    script.defer = true;
    script.dataset.limraGmaps = 'true';
    script.onload = () => resolve(window.google?.maps || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

  return googleMapsLoaderPromise;
}

export async function searchLocationSuggestions(query, { apiKey = '', deliveryAreas = [] } = {}) {
  const q = String(query || '').trim();
  const lower = q.toLowerCase();
  const results = [];

  // 1. Instant local delivery zone matches
  const zones = Array.isArray(deliveryAreas) ? deliveryAreas : [];
  for (const z of zones) {
    const zName = String(z.name || '').trim();
    if (!q || zName.toLowerCase().includes(lower)) {
      const fee = Number(z.delivery_fee ?? z.charge ?? 0);
      const minOrder = Number(z.min_order ?? 0);
      const eta = z.estimated_time || '20-35 min';
      results.push({
        source: 'zone',
        title: zName,
        subtitle: `Delivery ₹${fee}${minOrder > 0 ? ` · Min ₹${minOrder}` : ''} · ${eta}`,
        delivery_area: zName.toLowerCase(),
        deliveryFee: fee,
        minOrder,
        estimatedTime: eta,
        address_line: `${zName}, Egra, Purba Medinipur`,
        latitude: null,
        longitude: null
      });
    }
  }

  if (!q || q.length < 2) {
    return results.slice(0, 8);
  }

  // 2. Google Maps Places Autocomplete (if configured & SDK loaded)
  if (apiKey) {
    const maps = await loadGoogleMapsSdk(apiKey);
    if (maps?.places?.AutocompleteService) {
      try {
        const svc = new maps.places.AutocompleteService();
        const predictions = await new Promise((resolve) => {
          svc.getPlacePredictions(
            {
              input: lower.includes('egra') ? q : `${q}, Egra, West Bengal`,
              componentRestrictions: { country: 'in' }
            },
            (preds, status) => {
              if (status === maps.places.PlacesServiceStatus.OK && Array.isArray(preds)) {
                resolve(preds);
              } else {
                resolve([]);
              }
            }
          );
        });

        for (const pred of predictions.slice(0, 5)) {
          const matched = matchDeliveryAreaFromText(pred.description, zones);
          results.push({
            source: 'google_places',
            place_id: pred.place_id,
            title: pred.structured_formatting?.main_text || pred.description,
            subtitle: pred.structured_formatting?.secondary_text || pred.description,
            address_line: pred.description,
            delivery_area: matched.areaKey,
            deliveryFee: matched.deliveryFee,
            minOrder: matched.minOrder ?? 0,
            estimatedTime: matched.estimatedTime || '25-40 mins',
            latitude: null,
            longitude: null
          });
        }
        if (predictions.length > 0) {
          return results.slice(0, 8);
        }
      } catch (e) {}
    }
  }

  // 3. OpenStreetMap Nominatim fallback
  try {
    const osmQuery = lower.includes('egra') ? q : `${q}, Egra, Purba Medinipur`;
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(osmQuery)}`);
    const data = await res.json();
    if (Array.isArray(data)) {
      for (const item of data) {
        const displayName = String(item.display_name || '');
        const matched = matchDeliveryAreaFromText(displayName, zones);
        results.push({
          source: 'nominatim',
          title: displayName.split(',')[0] || displayName,
          subtitle: displayName,
          address_line: displayName,
          delivery_area: matched.areaKey,
          deliveryFee: matched.deliveryFee,
          minOrder: matched.minOrder ?? 0,
          estimatedTime: matched.estimatedTime || '25-40 mins',
          latitude: parseFloat(item.lat),
          longitude: parseFloat(item.lon)
        });
      }
    }
  } catch (e) {}

  return results.slice(0, 8);
}

export async function resolvePlaceCoordinates(suggestion, { apiKey = '', deliveryAreas = [] } = {}) {
  if (!suggestion) return null;
  if (suggestion.latitude !== null && suggestion.longitude !== null && Number.isFinite(Number(suggestion.latitude))) {
    const lat = Number(suggestion.latitude);
    const lng = Number(suggestion.longitude);
    const matched = matchDeliveryAreaFromText(suggestion.address_line || suggestion.title || '', deliveryAreas);
    return {
      ...suggestion,
      delivery_area: suggestion.delivery_area || matched.areaKey,
      deliveryFee: suggestion.deliveryFee ?? matched.deliveryFee,
      minOrder: suggestion.minOrder ?? matched.minOrder ?? 0,
      estimatedTime: suggestion.estimatedTime || matched.estimatedTime || '25-40 mins',
      distanceKm: Math.min(50, Math.max(0.1, computeHaversineKm(lat, lng)))
    };
  }

  if (suggestion.place_id && apiKey) {
    const maps = await loadGoogleMapsSdk(apiKey);
    if (maps?.Geocoder) {
      try {
        const geocoder = new maps.Geocoder();
        const geoRes = await geocoder.geocode({ placeId: suggestion.place_id });
        const first = geoRes?.results?.[0];
        const loc = first?.geometry?.location;
        if (loc) {
          const lat = loc.lat();
          const lng = loc.lng();
          const formatted = first.formatted_address || suggestion.address_line;
          const matched = matchDeliveryAreaFromText(formatted, deliveryAreas);
          return {
            ...suggestion,
            address_line: formatted,
            delivery_area: matched.areaKey,
            deliveryFee: matched.deliveryFee,
            minOrder: matched.minOrder ?? 0,
            estimatedTime: matched.estimatedTime || '25-40 mins',
            latitude: lat,
            longitude: lng,
            distanceKm: Math.min(50, Math.max(0.1, computeHaversineKm(lat, lng)))
          };
        }
      } catch (e) {}
    }
  }

  return suggestion;
}

export async function reverseGeocodeCoordinates(lat, lng, { apiKey = '', deliveryAreas = [] } = {}) {
  const distanceKm = Math.min(50, Math.max(0.1, computeHaversineKm(lat, lng)));

  // 1. Try Google Maps Geocoder when key is available
  if (apiKey) {
    const maps = await loadGoogleMapsSdk(apiKey);
    if (maps?.Geocoder) {
      try {
        const geocoder = new maps.Geocoder();
        const geoRes = await geocoder.geocode({ location: { lat, lng } });
        const first = geoRes?.results?.[0];
        if (first?.formatted_address) {
          const comps = Array.isArray(first.address_components) ? first.address_components : [];
          const pickComp = (types) => comps.find((c) => c.types.some((t) => types.includes(t)))?.long_name || '';
          const streetNum = pickComp(['street_number', 'premise']);
          const route = pickComp(['route']);
          const street = [streetNum, route].filter(Boolean).join(' ');
          const landmark = pickComp(['point_of_interest', 'establishment', 'landmark', 'subpremise']);
          const area = pickComp(['sublocality_level_1', 'sublocality_level_2', 'sublocality', 'neighborhood', 'route']) || '—';
          const city = pickComp(['locality', 'administrative_area_level_2']) || '—';
          const state = pickComp(['administrative_area_level_1']) || '—';
          const zip = pickComp(['postal_code']) || '—';
          const formattedParts = [street, area !== '—' ? area : '', city !== '—' ? city : '', zip !== '—' ? zip : ''].filter(Boolean);
          const formattedAddress = formattedParts.length >= 2 ? formattedParts.join(', ') : first.formatted_address;
          const matched = matchDeliveryAreaFromText(first.formatted_address, deliveryAreas);

          return {
            provider: 'google_maps',
            display_name: first.formatted_address,
            formattedAddress,
            street,
            landmark,
            area,
            city,
            state,
            zip,
            pincode: zip !== '—' ? zip : '',
            delivery_area: matched.areaKey,
            deliveryFee: matched.deliveryFee,
            minOrder: matched.minOrder ?? 0,
            estimatedTime: matched.estimatedTime || '25-40 mins',
            distanceKm,
            latitude: lat,
            longitude: lng
          };
        }
      } catch (e) {}
    }
  }

  // 2. Fallback to OpenStreetMap Nominatim
  const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${lat}&lon=${lng}`);
  const data = await res.json();
  const displayName = data?.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  const addr = data?.address || {};
  const street = [addr.house_number, addr.road || addr.pedestrian || addr.footway].filter(Boolean).join(' ');
  const landmark = addr.amenity || addr.building || addr.shop || addr.tourism || addr.leisure || '';
  const area = addr.suburb || addr.neighbourhood || addr.hamlet || addr.village || addr.road || '—';
  const city = addr.city || addr.town || addr.village || addr.county || addr.state_district || '—';
  const state = addr.state || '—';
  const zip = addr.postcode || '—';
  const formattedParts = [street, area !== '—' ? area : '', city !== '—' ? city : '', zip !== '—' ? zip : ''].filter(Boolean);
  const formattedAddress = formattedParts.length >= 2 ? formattedParts.join(', ') : displayName;
  const matched = matchDeliveryAreaFromText(displayName, deliveryAreas);

  return {
    provider: 'nominatim',
    display_name: displayName,
    formattedAddress,
    street,
    landmark,
    area,
    city,
    state,
    zip,
    pincode: zip !== '—' ? zip : '',
    delivery_area: matched.areaKey,
    deliveryFee: matched.deliveryFee,
    minOrder: matched.minOrder ?? 0,
    estimatedTime: matched.estimatedTime || '25-40 mins',
    distanceKm,
    latitude: lat,
    longitude: lng
  };
}

/**
 * Dual Map Engine (Google Maps when API key is configured, Leaflet fallback automatically).
 * Renders LIMRA restaurant marker + draggable customer delivery pin with click-to-move support.
 */
export async function mountInteractivePinMap(containerEl, {
  lat = LIMRA_COORDS.lat,
  lng = LIMRA_COORDS.lng,
  zoom = 15,
  apiKey = '',
  hasInitialPin = false,
  onPinChange = null
} = {}) {
  if (!containerEl || typeof window === 'undefined') return null;

  const initLat = Number.isFinite(Number(lat)) ? Number(lat) : LIMRA_COORDS.lat;
  const initLng = Number.isFinite(Number(lng)) ? Number(lng) : LIMRA_COORDS.lng;

  // 1. Try Google Maps Engine when public key is configured
  if (apiKey) {
    const gmaps = await loadGoogleMapsSdk(apiKey);
    if (gmaps?.Map && gmaps?.Marker) {
      try {
        containerEl.innerHTML = '';
        let mapType = 'roadmap';
        const gMap = new gmaps.Map(containerEl, {
          center: { lat: initLat, lng: initLng },
          zoom,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false
        });

        // LIMRA Restaurant Marker
        new gmaps.Marker({
          position: { lat: LIMRA_COORDS.lat, lng: LIMRA_COORDS.lng },
          map: gMap,
          title: 'LIMRA Restaurant — Egra',
          label: { text: 'L', color: '#ffffff', fontWeight: 'bold' }
        });

        let pinMarker = null;
        const placePin = (nextLat, nextLng, nextZoom = null, fireCallback = false) => {
          const pos = { lat: Number(nextLat), lng: Number(nextLng) };
          if (!pinMarker) {
            pinMarker = new gmaps.Marker({
              position: pos,
              map: gMap,
              draggable: true,
              title: 'Your Delivery Location'
            });
            pinMarker.addListener('dragend', () => {
              const p = pinMarker.getPosition();
              if (p && typeof onPinChange === 'function') {
                onPinChange({ lat: p.lat(), lng: p.lng() });
              }
            });
          } else {
            pinMarker.setPosition(pos);
          }
          gMap.panTo(pos);
          if (typeof nextZoom === 'number') gMap.setZoom(nextZoom);
          if (fireCallback && typeof onPinChange === 'function') {
            onPinChange(pos);
          }
        };

        if (hasInitialPin) {
          placePin(initLat, initLng, null, false);
        }

        gMap.addListener('click', (e) => {
          const p = e?.latLng;
          if (p) placePin(p.lat(), p.lng(), null, true);
        });

        return {
          engine: 'google_maps',
          setPin: (nLat, nLng, nZoom = 16, fireCallback = false) => placePin(nLat, nLng, nZoom, fireCallback),
          setView: (nLat, nLng, nZoom = 15) => {
            gMap.setCenter({ lat: Number(nLat), lng: Number(nLng) });
            if (typeof nZoom === 'number') gMap.setZoom(nZoom);
          },
          toggleLayer: () => {
            mapType = mapType === 'roadmap' ? 'hybrid' : 'roadmap';
            gMap.setMapTypeId(mapType);
            return mapType === 'hybrid' ? 'satellite' : 'street';
          },
          invalidateSize: () => {
            try { gmaps.event.trigger(gMap, 'resize'); } catch {}
          },
          destroy: () => {
            containerEl.innerHTML = '';
          }
        };
      } catch (e) {
        console.warn('[DualMap] Google Maps mount failed, falling back to Leaflet:', e);
      }
    }
  }

  // 2. Leaflet Interactive Map Fallback
  const L = window.L;
  if (!L) return null;

  containerEl.innerHTML = '';
  const lMap = L.map(containerEl).setView([initLat, initLng], zoom);
  const streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors'
  }).addTo(lMap);
  const satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    attribution: 'Tiles © Esri'
  });
  let currentLayer = 'street';

  const restaurantIcon = L.icon({
    iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-gold.png',
    shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/0.7.7/images/marker-shadow.png',
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34],
    shadowSize: [41, 41]
  });

  const clientIcon = L.icon({
    iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png',
    shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/0.7.7/images/marker-shadow.png',
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34],
    shadowSize: [41, 41]
  });

  L.marker([LIMRA_COORDS.lat, LIMRA_COORDS.lng], { icon: restaurantIcon })
    .addTo(lMap)
    .bindPopup('<b>LIMRA Restaurant</b><br>Egra, Purba Medinipur');

  let pinMarker = null;
  const placePin = (nextLat, nextLng, nextZoom = null, fireCallback = false) => {
    const pos = { lat: Number(nextLat), lng: Number(nextLng) };
    if (!pinMarker) {
      pinMarker = L.marker([pos.lat, pos.lng], { icon: clientIcon, draggable: true }).addTo(lMap);
      pinMarker.on('dragend', () => {
        const ll = pinMarker.getLatLng();
        if (ll && typeof onPinChange === 'function') {
          onPinChange({ lat: ll.lat, lng: ll.lng });
        }
      });
    } else {
      pinMarker.setLatLng([pos.lat, pos.lng]);
    }
    if (typeof nextZoom === 'number') lMap.setView([pos.lat, pos.lng], nextZoom);
    else lMap.panTo([pos.lat, pos.lng]);
    if (fireCallback && typeof onPinChange === 'function') {
      onPinChange(pos);
    }
  };

  if (hasInitialPin) {
    placePin(initLat, initLng, null, false);
  }

  lMap.on('click', (e) => {
    if (e?.latlng) placePin(e.latlng.lat, e.latlng.lng, null, true);
  });

  return {
    engine: 'leaflet',
    setPin: (nLat, nLng, nZoom = 16, fireCallback = false) => placePin(nLat, nLng, nZoom, fireCallback),
    setView: (nLat, nLng, nZoom = 15) => lMap.setView([Number(nLat), Number(nLng)], nZoom),
    toggleLayer: () => {
      if (currentLayer === 'street') {
        lMap.removeLayer(streetLayer);
        satelliteLayer.addTo(lMap);
        currentLayer = 'satellite';
      } else {
        lMap.removeLayer(satelliteLayer);
        streetLayer.addTo(lMap);
        currentLayer = 'street';
      }
      return currentLayer;
    },
    invalidateSize: () => {
      try { lMap.invalidateSize(); } catch {}
    },
    destroy: () => {
      try { lMap.remove(); } catch {}
    }
  };
}

export async function fetchPublicStoreOnlineStatus() {
  try {
    const res = await fetch(resolveApiUrl('/api/alerts?publicStatus=store'), {
      cache: 'no-store'
    });
    const json = await res.json();
    if (res.ok && json) {
      const rawFlag =
        json?.data?.store_accepting_online_orders ??
        json?.store_accepting_online_orders;
      if (typeof rawFlag === 'boolean') {
        return {
          store_accepting_online_orders: rawFlag,
          updated_at: json?.data?.updated_at || null
        };
      }
    }
  } catch (e) {}
  return {
    store_accepting_online_orders: true,
    updated_at: null
  };
}

export async function fetchPublicMapsConfig() {
  try {
    const res = await fetch(resolveApiUrl('/api/customer-profile?publicConfig=maps'));
    const json = await res.json();
    if (res.ok && json?.success && json.data) {
      return {
        ...json.data,
        deliveryPricing: normalizeDeliveryPricingConfig(json.data.deliveryPricing || json.data.delivery_pricing),
        websiteMedia: normalizeWebsiteMedia(json.data.websiteMedia || json.data.website_media)
      };
    }
  } catch (e) {}
  return {
    googleMapsEnabled: false,
    googleMapsApiKey: '',
    restaurantCoords: LIMRA_COORDS,
    deliveryAreas: [],
    deliveryPricing: normalizeDeliveryPricingConfig(DEFAULT_DELIVERY_PRICING),
    websiteMedia: normalizeWebsiteMedia(DEFAULT_WEBSITE_MEDIA)
  };
}

export async function syncCustomerSessionOnServer(accessToken, extra = {}) {
  if (!accessToken) return null;
  try {
    const res = await fetch(resolveApiUrl('/api/auth'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({ action: 'sync-session', ...extra })
    });
    const json = await res.json();
    if (res.ok && json?.success) {
      return json.profile || null;
    }
  } catch (e) {}
  return null;
}

export async function fetchCustomerProfileFromServer(accessToken) {
  if (!accessToken) return null;
  try {
    const res = await fetch(resolveApiUrl('/api/customer-profile'), {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    const json = await res.json();
    if (res.ok && json?.success) {
      return json.data?.profile || null;
    }
  } catch (e) {}
  return null;
}

export async function saveCustomerProfileToServer(accessToken, payload) {
  if (!accessToken) {
    throw new Error('Authentication token required.');
  }
  const res = await fetch(resolveApiUrl('/api/customer-profile'), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(payload || {})
  });
  const json = await res.json();
  if (!res.ok || !json?.success) {
    const msg = json?.error?.message || json?.message || 'Failed to update customer profile.';
    const err = new Error(msg);
    err.code = json?.error?.code;
    err.status = res.status;
    throw err;
  }
  return json.data?.profile || null;
}
