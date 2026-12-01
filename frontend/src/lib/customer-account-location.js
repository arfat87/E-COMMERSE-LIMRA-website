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
      const latNum = addr.latitude !== undefined && addr.latitude !== null && addr.latitude !== '' ? Number(addr.latitude) : null;
      const lngNum = addr.longitude !== undefined && addr.longitude !== null && addr.longitude !== '' ? Number(addr.longitude) : null;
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
  const latNum = entry?.latitude !== undefined && entry?.latitude !== null && entry?.latitude !== '' ? Number(entry.latitude) : null;
  const lngNum = entry?.longitude !== undefined && entry?.longitude !== null && entry?.longitude !== '' ? Number(entry.longitude) : null;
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
      results.push({
        source: 'zone',
        title: zName,
        subtitle: `Fixed Delivery ₹${Number(z.delivery_fee ?? z.charge ?? 0)} · ${z.estimated_time || '20-35 min'}`,
        delivery_area: zName.toLowerCase(),
        deliveryFee: Number(z.delivery_fee ?? z.charge ?? 0),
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
          results.push({
            source: 'google_places',
            place_id: pred.place_id,
            title: pred.structured_formatting?.main_text || pred.description,
            subtitle: pred.structured_formatting?.secondary_text || pred.description,
            address_line: pred.description,
            delivery_area: matchDeliveryAreaFromText(pred.description, zones).areaKey,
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
    return {
      ...suggestion,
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
          const area = pickComp(['sublocality_level_1', 'sublocality', 'neighborhood', 'route']) || '—';
          const city = pickComp(['locality', 'administrative_area_level_2']) || '—';
          const state = pickComp(['administrative_area_level_1']) || '—';
          const zip = pickComp(['postal_code']) || '—';
          const matched = matchDeliveryAreaFromText(first.formatted_address, deliveryAreas);

          return {
            provider: 'google_maps',
            display_name: first.formatted_address,
            area,
            city,
            state,
            zip,
            delivery_area: matched.areaKey,
            deliveryFee: matched.deliveryFee,
            distanceKm,
            latitude: lat,
            longitude: lng
          };
        }
      } catch (e) {}
    }
  }

  // 2. Fallback to OpenStreetMap Nominatim
  const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`);
  const data = await res.json();
  const displayName = data?.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  const addr = data?.address || {};
  const area = addr.suburb || addr.neighbourhood || addr.village || addr.road || '—';
  const city = addr.city || addr.town || addr.village || addr.county || '—';
  const state = addr.state || '—';
  const zip = addr.postcode || '—';
  const matched = matchDeliveryAreaFromText(displayName, deliveryAreas);

  return {
    provider: 'nominatim',
    display_name: displayName,
    area,
    city,
    state,
    zip,
    delivery_area: matched.areaKey,
    deliveryFee: matched.deliveryFee,
    distanceKm,
    latitude: lat,
    longitude: lng
  };
}

export async function fetchPublicMapsConfig() {
  try {
    const res = await fetch(resolveApiUrl('/api/customer-profile?publicConfig=maps'));
    const json = await res.json();
    if (res.ok && json?.success && json.data) {
      return json.data;
    }
  } catch (e) {}
  return {
    googleMapsEnabled: false,
    googleMapsApiKey: '',
    restaurantCoords: LIMRA_COORDS,
    deliveryAreas: []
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
    throw err;
  }
  return json.data?.profile || null;
}
