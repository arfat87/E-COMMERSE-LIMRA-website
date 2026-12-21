/**
 * =============================================================================
 * LIMRA DELIVERY PARTNER PORTAL (/delivery)
 * =============================================================================
 * Dedicated mobile-first portal for Delivery Partners:
 *   - Prominent Accept Order flow for pending/unassigned/unaccepted drops
 *   - Forward milestones: Accepted -> Picked Up -> Out for Delivery -> Delivered
 *   - Embedded Dual Live Map (Google Maps when API key configured, else Leaflet)
 *   - Live Rider GPS watchPosition tracker + periodic update_rider_location sync
 *   - 1-tap Turn-by-Turn Google Maps deep link from live Rider GPS origin
 *   - Doorstep Cash / Dynamic UPI QR settlement & Rider COD Handover Ledger
 */
import QRCode from 'qrcode';
import { staffFetch } from '../lib/staff-api.js';
import { mapsLink, nextDeliveryStep, parseDeliveryAddress } from '../lib/portal-helpers.js';

export { parseDeliveryAddress };

const DEFAULT_ORIGIN = { lat: 21.8603074, lng: 87.4793798 };
const DEFAULT_DELIVERY_PRICING = {
  per_km_rate: 10,
  base_delivery_fee: 0,
  min_delivery_fee: 10,
  max_delivery_distance_km: 15,
  free_delivery_above: 0,
  late_night_enabled: true,
  late_night_start_hour: 22,
  late_night_end_hour: 5,
  late_night_surcharge: 25
};
const DEFAULT_MERCHANT_NAME = 'LIMRA Restaurant';
const DUTY_STORAGE_KEY = 'limra_rider_duty_on';
const SOUND_STORAGE_KEY = 'limra_rider_sound_on';
const POLL_INTERVAL_MS = 10000;
const GPS_SYNC_THROTTLE_MS = 15000;

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const inr = (n) => `₹${round2(n).toLocaleString('en-IN')}`;
const toRad = (deg) => (deg * Math.PI) / 180;

function isValidLatLng(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a === 0 && b === 0) return false;
  return Math.abs(a) <= 90 && Math.abs(b) <= 180;
}

/**
 * Extracts customer GPS coordinates from an order's DB columns (`latitude`/`longitude`)
 * with automatic fallback parsing from `notes` / `delivery_notes` (`[GPS: lat,lng]` or
 * `maps.google.com/?q=lat,lng`) so Live Maps work even on pre-migration databases.
 */
export function extractOrderCoords(order) {
  if (!order || typeof order !== 'object') return null;

  const colPairs = [
    [order.latitude, order.longitude],
    [order.delivery_latitude, order.delivery_longitude],
    [order.customer_lat, order.customer_lng]
  ];
  for (const [rawLat, rawLng] of colPairs) {
    if (rawLat !== null && rawLat !== undefined && rawLat !== '' && rawLng !== null && rawLng !== undefined && rawLng !== '') {
      if (isValidLatLng(rawLat, rawLng)) {
        return { lat: Number(rawLat), lng: Number(rawLng), source: 'column' };
      }
    }
  }

  const hay = [order.notes, order.delivery_notes, order.landmark].filter(Boolean).join(' ');
  if (!hay) return null;

  const patterns = [
    /\[\s*GPS\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/i,
    /(?:maps\.google\.com\/?\?(?:[^#\s]*&)?q=|google\.com\/maps\/?(?:dir\/)?\?(?:[^#\s]*&)?(?:q|destination)=)(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i,
    /lat(?:itude)?\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*[,|\s]+\s*l(?:ng|on|ongitude)\s*[:=]\s*(-?\d+(?:\.\d+)?)/i
  ];
  for (const re of patterns) {
    const m = hay.match(re);
    if (m && isValidLatLng(m[1], m[2])) {
      return { lat: Number(m[1]), lng: Number(m[2]), source: 'notes' };
    }
  }

  return null;
}

/**
 * Computes straight-line Haversine distance (km) and estimated travel time (mins)
 * from the given origin (rider's live GPS or restaurant origin) to the customer's pinned coordinates.
 * Returns `{ distanceKm, etaMinutes }` or `null` if coordinates are missing/invalid.
 */
export function computeDistanceAndEtaKm(order, origin = DEFAULT_ORIGIN) {
  const coords = extractOrderCoords(order);
  if (!coords) return null;
  const { lat, lng } = coords;

  const oLat = Number.isFinite(Number(origin?.lat)) ? Number(origin.lat) : DEFAULT_ORIGIN.lat;
  const oLng = Number.isFinite(Number(origin?.lng)) ? Number(origin.lng) : DEFAULT_ORIGIN.lng;

  const dLat = toRad(lat - oLat);
  const dLng = toRad(lng - oLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(oLat)) * Math.cos(toRad(lat)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  const rawKm = 6371 * c;

  const distanceKm = Math.round(rawKm * 10) / 10;
  const etaMinutes = Math.max(2, Math.round((rawKm / 22) * 60 + 3));
  return { distanceKm, etaMinutes };
}

/**
 * Builds a properly URL-encoded `upi://pay?...` deep link URI.
 * Returns empty string if no real merchant UPI VPA (`pa`) is configured.
 */
export function buildUpiPaymentUri({ pa, pn, am, tn } = {}) {
  const vpa = String(pa || '').trim();
  if (!vpa || !vpa.includes('@')) return '';
  const name = String(pn || DEFAULT_MERCHANT_NAME).trim() || DEFAULT_MERCHANT_NAME;
  const params = [
    `pa=${encodeURIComponent(vpa)}`,
    `pn=${encodeURIComponent(name)}`
  ];

  const amountNum = Number(am);
  if (Number.isFinite(amountNum) && amountNum > 0) {
    params.push(`am=${encodeURIComponent(amountNum.toFixed(2))}`);
  }
  params.push('cu=INR');

  const note = String(tn || '').trim().slice(0, 80);
  if (note) {
    params.push(`tn=${encodeURIComponent(note)}`);
  }

  return `upi://pay?${params.join('&')}`;
}

/**
 * Checks if a date falls inside the configured late-night IST window (handles overnight 22->5 wrap).
 */
function isLateNightIstClient(dateInput, startHour = 22, endHour = 5) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  const ts = d.getTime();
  if (!Number.isFinite(ts)) return false;
  const istHour = new Date(ts + 5.5 * 60 * 60 * 1000).getUTCHours();
  const s = Number.isFinite(Number(startHour)) ? Number(startHour) : 22;
  const e = Number.isFinite(Number(endHour)) ? Number(endHour) : 5;
  if (s === e) return false;
  return s > e ? istHour >= s || istHour < e : istHour >= s && istHour < e;
}

/**
 * Resolves distance (km), ₹/km rate, delivery fee & late-night surcharge breakdown for a delivery order.
 * Prefers server-enriched `order.delivery_pricing_breakdown` with safe client fallback.
 */
export function resolveOrderDeliveryBreakdown(order, pricing = DEFAULT_DELIVERY_PRICING, origin = DEFAULT_ORIGIN) {
  if (!order || typeof order !== 'object') return null;
  const cfg = { ...DEFAULT_DELIVERY_PRICING, ...(pricing && typeof pricing === 'object' ? pricing : {}) };
  const srv = order.delivery_pricing_breakdown;

  if (srv && typeof srv === 'object') {
    const distKm =
      srv.distanceKm !== null && srv.distanceKm !== undefined && Number.isFinite(Number(srv.distanceKm))
        ? Math.round(Number(srv.distanceKm) * 10) / 10
        : order.distance_km !== null && order.distance_km !== undefined && Number.isFinite(Number(order.distance_km))
        ? Math.round(Number(order.distance_km) * 10) / 10
        : null;
    const lateNightFee = Math.max(0, round2(srv.lateNightFee ?? order.late_night_fee ?? 0));
    const totalDeliveryFee = Math.max(0, round2(srv.totalDeliveryFee ?? order.delivery_fee ?? 0));
    const perKmRate = Number.isFinite(Number(srv.perKmRate)) ? Number(srv.perKmRate) : cfg.per_km_rate;
    const distanceFee = Math.max(
      0,
      round2(srv.distanceFee !== undefined ? srv.distanceFee : Math.max(0, totalDeliveryFee - lateNightFee))
    );
    return {
      distanceKm: distKm,
      perKmRate,
      baseFee: Math.max(0, round2(srv.baseFee ?? cfg.base_delivery_fee)),
      distanceFee,
      isLateNight: Boolean(srv.isLateNight || lateNightFee > 0),
      lateNightFee,
      totalDeliveryFee,
      freeDeliveryApplied: Boolean(srv.freeDeliveryApplied),
      breakdownLabel: String(srv.breakdownLabel || '').trim()
    };
  }

  let distKm =
    order.distance_km !== null && order.distance_km !== undefined && Number.isFinite(Number(order.distance_km))
      ? Math.round(Number(order.distance_km) * 10) / 10
      : null;
  if (distKm === null) {
    const h = computeDistanceAndEtaKm(order, origin);
    if (h) distKm = h.distanceKm;
  }

  const storedFee =
    order.delivery_fee !== null && order.delivery_fee !== undefined && Number.isFinite(Number(order.delivery_fee))
      ? Math.max(0, round2(order.delivery_fee))
      : null;
  const storedLn =
    order.late_night_fee !== null && order.late_night_fee !== undefined && Number.isFinite(Number(order.late_night_fee))
      ? Math.max(0, round2(order.late_night_fee))
      : null;

  const isLateNight =
    storedLn !== null
      ? storedLn > 0
      : Boolean(cfg.late_night_enabled) &&
        isLateNightIstClient(order.created_at || Date.now(), cfg.late_night_start_hour, cfg.late_night_end_hour);
  const lateNightFee = storedLn !== null ? storedLn : isLateNight ? Math.round(cfg.late_night_surcharge) : 0;

  let totalDeliveryFee = storedFee;
  if (totalDeliveryFee === null) {
    const core =
      distKm !== null
        ? Math.max(Math.round(cfg.min_delivery_fee), Math.round(cfg.base_delivery_fee) + Math.round(distKm * cfg.per_km_rate))
        : Math.round(cfg.min_delivery_fee);
    totalDeliveryFee = core + lateNightFee;
  }
  const distanceFee = Math.max(0, round2(totalDeliveryFee - lateNightFee));
  const freeDeliveryApplied = totalDeliveryFee === 0 && lateNightFee === 0;

  return {
    distanceKm: distKm,
    perKmRate: cfg.per_km_rate,
    baseFee: Math.round(cfg.base_delivery_fee),
    distanceFee,
    isLateNight,
    lateNightFee,
    totalDeliveryFee,
    freeDeliveryApplied,
    breakdownLabel:
      distKm !== null
        ? `${distKm.toFixed(1)} km × ₹${cfg.per_km_rate}/km${lateNightFee > 0 ? ` + Late Night ₹${lateNightFee}` : ''}`
        : `Delivery ₹${totalDeliveryFee}`
  };
}

/**
 * Summarizes rider drop counts, doorstep cash/UPI collection, and total delivery charges purely from `orders`.
 */
export function summarizeRiderLedger(orders = []) {
  let activeCount = 0;
  let deliveredCount = 0;
  let cashCollected = 0;
  let upiCollected = 0;
  let cashInHandOwed = 0;
  let settledCash = 0;
  let totalDeliveryCharges = 0;
  let deliveredDeliveryCharges = 0;

  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o || typeof o !== 'object') continue;
    const status = String(o.status || '').toLowerCase();
    const delStatus = String(o.delivery_status || '').toLowerCase();
    const isCancelled = status === 'cancelled';
    const isDelivered = status === 'delivered' || delStatus === 'delivered';

    const feeRaw = Number(
      o.delivery_pricing_breakdown?.totalDeliveryFee ?? o.delivery_fee ?? 0
    );
    const orderDeliveryFee = Number.isFinite(feeRaw) && feeRaw > 0 ? feeRaw : 0;

    if (!isCancelled) {
      totalDeliveryCharges += orderDeliveryFee;
      if (isDelivered) {
        deliveredCount += 1;
        deliveredDeliveryCharges += orderDeliveryFee;
      } else {
        activeCount += 1;
      }
    }

    const mode = String(o.delivery_payment_mode || '').toLowerCase();
    const payMethod = String(o.payment_method || '').toLowerCase();
    const isPaid = String(o.payment_status || '').toLowerCase() === 'paid';
    const collectedRaw = Number(o.delivery_collected_amount);
    const hasCollectedAmt = Number.isFinite(collectedRaw) && collectedRaw > 0;
    const amt = hasCollectedAmt ? collectedRaw : Number(o.total_amount) || 0;

    if (mode === 'upi') {
      upiCollected += amt;
    } else if (
      mode === 'cash' ||
      (!mode && payMethod === 'cash' && (hasCollectedAmt || (isDelivered && isPaid)))
    ) {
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
    deliveredDeliveryCharges: round2(deliveredDeliveryCharges)
  };
}

function readBoolStorage(key, fallback = true) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw !== 'false' && raw !== '0';
  } catch {
    return fallback;
  }
}

function writeBoolStorage(key, value) {
  try {
    localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function elapsedLabel(iso) {
  if (!iso) return '';
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (!Number.isFinite(mins)) return '';
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m ago`;
}

function sanitizeTel(phone) {
  const cleaned = String(phone || '').replace(/[^\d+]/g, '');
  return cleaned || null;
}

function buildWhatsAppUrl(phone, orderNumber) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  const intl = digits.length === 10 ? `91${digits}` : digits;
  const text = `Hi, this is your LIMRA Delivery Partner with Order #${orderNumber || ''}.`;
  return `https://wa.me/${intl}?text=${encodeURIComponent(text)}`;
}

function buildMapEmbedUrl(order) {
  const coords = extractOrderCoords(order);
  if (coords) {
    return `https://maps.google.com/maps?q=${coords.lat},${coords.lng}&z=16&output=embed`;
  }
  const { primaryAddress, landmark } = parseDeliveryAddress(order);
  const q = [primaryAddress, landmark].filter(Boolean).join(', ').trim();
  return q ? `https://maps.google.com/maps?q=${encodeURIComponent(q)}&z=16&output=embed` : null;
}

function playSoftChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [587.33, 880]; // D5 -> A5 soft chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + idx * 0.14;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch {
    // Browser autoplay policy may block before first user interaction.
  }
}

/**
 * Returns true if a delivery order still needs to be accepted by the rider
 * before advancing through Picked Up -> Out for Delivery -> Delivered.
 */
export function needsRiderAcceptance(order) {
  if (!order || typeof order !== 'object') return false;
  const st = String(order.status || '').toLowerCase();
  const ds = String(order.delivery_status || '').toLowerCase();
  if (st === 'delivered' || st === 'cancelled' || ds === 'delivered') return false;
  if (['accepted', 'picked_up', 'out_for_delivery'].includes(ds)) return false;
  if (!order.assigned_delivery_partner_id) return true;
  if (st === 'pending' || !ds || ds === 'assigned') return true;
  return false;
}

/**
 * Builds a Turn-by-Turn Google Maps Directions URL using rider's live GPS as origin
 * (falling back to restaurant origin or destination-only search if GPS is absent).
 */
export function buildTurnByTurnGoogleMapsUrl(order, riderCoords = null, fallbackOrigin = null) {
  if (!order) return null;
  const custCoords = extractOrderCoords(order);

  const orig =
    riderCoords && Number.isFinite(Number(riderCoords.lat)) && Number.isFinite(Number(riderCoords.lng))
      ? { lat: Number(riderCoords.lat), lng: Number(riderCoords.lng) }
      : fallbackOrigin && Number.isFinite(Number(fallbackOrigin.lat)) && Number.isFinite(Number(fallbackOrigin.lng))
      ? { lat: Number(fallbackOrigin.lat), lng: Number(fallbackOrigin.lng) }
      : null;

  if (custCoords) {
    const originParam = orig ? `&origin=${orig.lat},${orig.lng}` : '';
    return `https://www.google.com/maps/dir/?api=1${originParam}&destination=${custCoords.lat},${custCoords.lng}&travelmode=driving`;
  }
  return mapsLink(order);
}

function milestoneStageIndex(order) {
  const ds = String(order?.delivery_status || '').toLowerCase();
  if (ds === 'delivered' || String(order?.status || '').toLowerCase() === 'delivered') return 4;
  if (ds === 'out_for_delivery') return 3;
  if (ds === 'picked_up') return 2;
  if (ds === 'accepted' || !needsRiderAcceptance(order)) return 1;
  return 0;
}

let googleMapsLoaderPromise = null;
function loadGoogleMapsSdk(apiKey) {
  if (typeof window === 'undefined' || !apiKey) return Promise.resolve(null);
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  if (googleMapsLoaderPromise) return googleMapsLoaderPromise;
  googleMapsLoaderPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.google?.maps || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
  return googleMapsLoaderPromise;
}

/**
 * Mounts the dedicated Delivery Partner Portal into `root`.
 */
export function mountDeliveryPortal({
  root,
  me,
  allowed = () => true,
  toast = () => {},
  fetchDelivery,
  deliveryAction,
  onLogout
}) {
  if (typeof document !== 'undefined') {
    import('./portal-base.css').catch(() => {});
    import('./delivery-portal.css').catch(() => {});
  }

  const canQueue = Boolean(allowed('delivery.order_queue'));
  const canMap = Boolean(allowed('delivery.live_map'));
  const canCollect = Boolean(allowed('delivery.payment_collect'));
  const canHistory = Boolean(allowed('delivery.history_handover'));

  if (!canQueue) {
    root.innerHTML = `
      <div class="lp-shell">
        <header class="lp-header">
          <div class="lp-header-top">
            <div class="lp-brand">
              <img class="lp-brand-logo" src="/images/logo.png" alt="LIMRA" />
              <div>
                <div class="lp-brand-title">LIMRA · Delivery Partner</div>
                <span class="lp-brand-sub">${esc(me?.email || 'Rider')}</span>
              </div>
            </div>
            <div class="lp-user-bar">
              <button type="button" class="lp-btn ghost" id="dp-logout-btn">Logout</button>
            </div>
          </div>
        </header>
        <main class="lp-main">
          <div class="lp-card" style="max-width:540px;margin:24px auto;text-align:center;">
            <h2 style="margin:0 0 8px;">Delivery Queue Unavailable</h2>
            <p class="lp-muted" style="margin:0;">
              The Delivery Order Queue is currently turned OFF by the Administrator.
              Please contact your shift manager to enable <code>delivery.order_queue</code>.
            </p>
          </div>
        </main>
      </div>`;
    root.querySelector('#dp-logout-btn')?.addEventListener('click', () => onLogout?.());
    return { destroy() {} };
  }

  const state = {
    tab: 'queue', // 'queue' | 'history'
    dutyOn: readBoolStorage(DUTY_STORAGE_KEY, true),
    soundOn: readBoolStorage(SOUND_STORAGE_KEY, true),
    historyFilter: 'all', // 'all' | 'unsettled' | 'settled'
    orders: [],
    summary: null,
    origin: { ...DEFAULT_ORIGIN },
    deliveryPricing: { ...DEFAULT_DELIVERY_PRICING },
    googleMapsEnabled: false,
    googleMapsApiKey: '',
    riderGps: null, // { lat, lng, accuracy, heading, speed, updatedAt }
    gpsTracking: false,
    gpsError: '',
    lastGpsSyncAt: 0,
    focusedOrderId: null,
    upiVpa: '',
    merchantName: DEFAULT_MERCHANT_NAME,
    razorpayEnabled: false,
    loading: true,
    error: '',
    seenActiveIds: new Set(),
    initialLoadDone: false,
    remarkDrafts: new Map(),
    expandedBills: new Set(),
    expandedMaps: new Set(),
    pendingQueueRender: false,
    upiModalOrder: null,
    upiTxnRef: '',
    upiBusy: false
  };

  // Persistent map engine handles (never destroyed unnecessarily on 10s polls)
  let gpsWatchId = null;
  let activeMapEngine = null; // 'google' | 'leaflet'
  let leafletMap = null;
  let leafletLayers = { rider: null, customer: null, route: null };
  let googleMap = null;
  let googleLayers = { rider: null, customer: null, route: null };

  root.innerHTML = `
    <div class="lp-shell">
      <header class="lp-header">
        <div class="lp-header-top">
          <div class="lp-brand">
            <img class="lp-brand-logo" src="/images/logo.png" alt="LIMRA" />
            <div>
              <div class="lp-brand-title">LIMRA · Delivery Partner</div>
              <span class="lp-brand-sub">Accept Drops, Live GPS Navigation &amp; Doorstep Settlement</span>
            </div>
          </div>
          <div class="dp-header-right">
            <span class="dp-email-badge" title="${esc(me?.email || '')}">${esc(me?.email || me?.name || 'Rider')}</span>
            <button type="button" id="dp-duty-btn" class="dp-duty-pill ${state.dutyOn ? 'on' : 'off'}" role="switch" aria-checked="${state.dutyOn}">
              <span class="dp-duty-dot"></span>
              <span id="dp-duty-label">${state.dutyOn ? 'Duty ON' : 'Duty OFF'}</span>
            </button>
            <button type="button" id="dp-sound-btn" class="dp-sound-btn ${state.soundOn ? '' : 'muted'}" aria-pressed="${state.soundOn}">
              ${state.soundOn ? '🔔 Sound' : '🔕 Muted'}
            </button>
            <button type="button" id="dp-logout-btn" class="lp-btn ghost">Logout</button>
          </div>
        </div>
        <nav class="lp-nav-tabs dp-desktop-tabs" aria-label="Delivery sections">
          <button type="button" class="lp-tab active" data-tab="queue">🛵 Active Drops</button>
          ${canHistory ? '<button type="button" class="lp-tab" data-tab="history">💰 Cash Handover &amp; History</button>' : ''}
        </nav>
      </header>

      <main class="lp-main dp-main">
        <div id="dp-duty-banner"></div>
        <div id="dp-kpi-strip" class="dp-kpi-grid"></div>
        ${
          canMap
            ? `<section id="dp-live-map-section" class="lp-card dp-live-map-card" aria-label="Live delivery GPS map">
                 <div class="dp-live-map-head">
                   <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                     <span style="font-weight:800;font-size:0.95rem;">🗺️ Live Route &amp; Rider GPS</span>
                     <span id="dp-map-engine-pill" class="lp-badge">Map Ready</span>
                     <span id="dp-gps-status-pill" class="dp-gps-pill">📡 GPS Standby</span>
                   </div>
                   <div class="dp-live-map-controls">
                     <button type="button" id="dp-gps-track-btn" class="lp-btn sm">📡 Start Live Tracking</button>
                     <a id="dp-live-tbt-link" class="lp-btn sm dp-btn-maps lp-hidden" target="_blank" rel="noopener noreferrer" href="#">🧭 Open Turn-by-Turn in Google Maps</a>
                   </div>
                 </div>
                 <div id="dp-map-order-picker" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;"></div>
                 <div id="dp-live-map-canvas" class="dp-live-map-canvas"></div>
                 <div id="dp-live-map-meta" class="dp-live-map-foot lp-muted" style="font-size:0.8rem;margin-top:8px;">
                   Enable Live Tracking to share your current GPS and plot the route to the customer drop.
                 </div>
               </section>`
            : ''
        }
        <section id="pt-queue" class="dp-queue-grid" aria-label="Active delivery drops">
          <div class="lp-card"><p class="lp-muted">Loading delivery drops…</p></div>
        </section>
        ${canHistory ? '<section id="pt-history" class="lp-hidden" aria-label="Cash handover and history"></section>' : ''}
      </main>

      <nav class="dp-bottom-nav ${canHistory ? '' : 'single'}" aria-label="Mobile navigation">
        <button type="button" class="dp-bnav-btn active" data-tab="queue">🛵 Active Drops</button>
        ${canHistory ? '<button type="button" class="dp-bnav-btn" data-tab="history">💰 Cash &amp; History</button>' : ''}
      </nav>

      <div id="dp-modal-root"></div>
    </div>`;

  const dutyBtn = root.querySelector('#dp-duty-btn');
  const dutyLabel = root.querySelector('#dp-duty-label');
  const soundBtn = root.querySelector('#dp-sound-btn');
  const logoutBtn = root.querySelector('#dp-logout-btn');
  const dutyBannerEl = root.querySelector('#dp-duty-banner');
  const kpiEl = root.querySelector('#dp-kpi-strip');
  const liveMapSectionEl = root.querySelector('#dp-live-map-section');
  const mapCanvasEl = root.querySelector('#dp-live-map-canvas');
  const mapEnginePillEl = root.querySelector('#dp-map-engine-pill');
  const gpsStatusPillEl = root.querySelector('#dp-gps-status-pill');
  const gpsTrackBtnEl = root.querySelector('#dp-gps-track-btn');
  const liveTbtLinkEl = root.querySelector('#dp-live-tbt-link');
  const mapOrderPickerEl = root.querySelector('#dp-map-order-picker');
  const mapMetaEl = root.querySelector('#dp-live-map-meta');
  const queueEl = root.querySelector('#pt-queue');
  const historyEl = root.querySelector('#pt-history');
  const modalRoot = root.querySelector('#dp-modal-root');

  const getActiveOrders = () =>
    state.orders.filter((o) => {
      const s = String(o?.status || '').toLowerCase();
      const ds = String(o?.delivery_status || '').toLowerCase();
      return s !== 'delivered' && s !== 'cancelled' && ds !== 'delivered';
    });

  const getFocusedDropOrder = () => {
    const active = getActiveOrders();
    if (!active.length) return null;
    if (state.focusedOrderId) {
      const hit = active.find((o) => String(o.id) === String(state.focusedOrderId));
      if (hit) return hit;
    }
    const withGps = active.find((o) => Boolean(extractOrderCoords(o)));
    return withGps || active[0];
  };

  const syncRiderLocationToServer = async (force = false) => {
    if (!state.riderGps) return;
    const now = Date.now();
    if (!force && now - state.lastGpsSyncAt < GPS_SYNC_THROTTLE_MS) return;
    state.lastGpsSyncAt = now;
    const focused = getFocusedDropOrder();
    try {
      await deliveryAction('update_rider_location', {
        latitude: state.riderGps.lat,
        longitude: state.riderGps.lng,
        accuracy: state.riderGps.accuracy,
        heading: state.riderGps.heading,
        speed: state.riderGps.speed,
        ...(focused ? { orderId: String(focused.id) } : {})
      });
    } catch {
      // Non-blocking telemetry sync
    }
  };

  const renderLiveMapWidget = async () => {
    if (!canMap || !mapCanvasEl) return;
    const activeOrders = getActiveOrders();
    const focused = getFocusedDropOrder();

    // Update GPS status pill & button
    if (gpsStatusPillEl) {
      if (state.gpsTracking && state.riderGps) {
        const acc = state.riderGps.accuracy ? ` ±${Math.round(state.riderGps.accuracy)}m` : '';
        gpsStatusPillEl.className = 'dp-gps-pill live';
        gpsStatusPillEl.textContent = `📡 Live GPS Active${acc}`;
      } else if (state.gpsError) {
        gpsStatusPillEl.className = 'dp-gps-pill error';
        gpsStatusPillEl.textContent = `⚠️ ${state.gpsError}`;
      } else if (state.riderGps) {
        gpsStatusPillEl.className = 'dp-gps-pill';
        gpsStatusPillEl.textContent = '📍 Last GPS Cached';
      } else {
        gpsStatusPillEl.className = 'dp-gps-pill';
        gpsStatusPillEl.textContent = '📡 GPS Standby';
      }
    }
    if (gpsTrackBtnEl) {
      gpsTrackBtnEl.textContent = state.gpsTracking ? '⏹ Stop Live Tracking' : '📡 Start Live Tracking';
      gpsTrackBtnEl.className = `lp-btn sm ${state.gpsTracking ? 'danger' : ''}`;
    }

    // Order selector pills
    if (mapOrderPickerEl) {
      if (activeOrders.length > 0) {
        mapOrderPickerEl.innerHTML = activeOrders
          .slice(0, 6)
          .map((o) => {
            const isSel = focused && String(o.id) === String(focused.id);
            const num = o.order_number || String(o.id).slice(0, 6);
            return `<button type="button" class="dp-filter-chip ${isSel ? 'active' : ''}" data-focus-order="${esc(o.id)}">#${esc(num)} · ${esc(o.customer_name || 'Drop')}</button>`;
          })
          .join('');
        mapOrderPickerEl.querySelectorAll('[data-focus-order]').forEach((b) => {
          b.addEventListener('click', () => {
            state.focusedOrderId = b.dataset.focusOrder;
            renderLiveMapWidget();
          });
        });
      } else {
        mapOrderPickerEl.innerHTML = '';
      }
    }

    const riderLatLng = state.riderGps
      ? { lat: Number(state.riderGps.lat), lng: Number(state.riderGps.lng) }
      : { lat: Number(state.origin.lat), lng: Number(state.origin.lng) };

    const custCoords = focused ? extractOrderCoords(focused) : null;
    const custLat = custCoords ? custCoords.lat : NaN;
    const custLng = custCoords ? custCoords.lng : NaN;
    const hasCustGps = Boolean(custCoords);

    // 1-tap Turn-by-Turn Google Maps button from rider's live GPS
    if (liveTbtLinkEl) {
      const tbtUrl = focused ? buildTurnByTurnGoogleMapsUrl(focused, state.riderGps, state.origin) : null;
      if (tbtUrl) {
        liveTbtLinkEl.href = tbtUrl;
        liveTbtLinkEl.classList.remove('lp-hidden');
      } else {
        liveTbtLinkEl.classList.add('lp-hidden');
      }
    }

    // Distance, ETA & Delivery Fee breakdown summary
    if (mapMetaEl) {
      if (focused) {
        const feeInfo = resolveOrderDeliveryBreakdown(focused, state.deliveryPricing, state.origin);
        const distEta = hasCustGps ? computeDistanceAndEtaKm(focused, riderLatLng) : null;
        const srcLabel = state.riderGps ? 'from your live GPS' : 'from restaurant';
        const feeBadges = feeInfo
          ? `<div class="dp-fee-breakdown" style="margin-top:6px;">
               ${feeInfo.distanceKm !== null ? `<span>📍 ${feeInfo.distanceKm.toFixed(1)} km · ₹${feeInfo.perKmRate}/km</span>` : ''}
               <span class="dp-fee-chip">🛵 Fee: ${feeInfo.freeDeliveryApplied ? 'FREE' : inr(feeInfo.totalDeliveryFee)}</span>
               ${feeInfo.lateNightFee > 0 ? `<span class="dp-late-night-pill">🌙 Late Night +${inr(feeInfo.lateNightFee)}</span>` : ''}
             </div>`
          : '';
        if (hasCustGps) {
          mapMetaEl.innerHTML = `<div>Drop <b>#${esc(focused.order_number || '')}</b> (${esc(focused.customer_name || 'Customer')}) · ${
            distEta ? `<b>~${distEta.distanceKm} km · ~${distEta.etaMinutes} mins</b> (${srcLabel})` : 'GPS pinned'
          }</div>${feeBadges}`;
        } else {
          mapMetaEl.innerHTML = `<div>Drop <b>#${esc(focused.order_number || '')}</b> has no GPS pin — showing ${state.riderGps ? 'your live rider GPS' : 'restaurant origin'}.</div>${feeBadges}`;
        }
      } else {
        mapMetaEl.textContent = state.riderGps
          ? `Live GPS locked (${riderLatLng.lat.toFixed(5)}, ${riderLatLng.lng.toFixed(5)}). Waiting for next delivery drop.`
          : 'Enable Live Tracking to share your current GPS and plot the route to the customer drop.';
      }
    }

    // Dual Map Engine: Google Maps when configured, otherwise Leaflet (window.L)
    if (state.googleMapsEnabled && state.googleMapsApiKey) {
      const gmaps = await loadGoogleMapsSdk(state.googleMapsApiKey);
      if (gmaps?.Map) {
        if (leafletMap) {
          try { leafletMap.remove(); } catch {}
          leafletMap = null;
          leafletLayers = { rider: null, customer: null, route: null };
        }
        activeMapEngine = 'google';
        if (mapEnginePillEl) mapEnginePillEl.textContent = 'Google Maps Live';

        if (!googleMap) {
          mapCanvasEl.innerHTML = '';
          googleMap = new gmaps.Map(mapCanvasEl, {
            center: riderLatLng,
            zoom: 14,
            mapTypeControl: false,
            streetViewControl: false,
            fullscreenControl: true
          });
        }

        if (!googleLayers.rider) {
          googleLayers.rider = new gmaps.Marker({
            map: googleMap,
            position: riderLatLng,
            title: state.riderGps ? 'Your Live GPS' : 'LIMRA Kitchen',
            icon: {
              path: gmaps.SymbolPath.CIRCLE,
              scale: 9,
              fillColor: '#2563EB',
              fillOpacity: 1,
              strokeColor: '#FFFFFF',
              strokeWeight: 3
            }
          });
        } else {
          googleLayers.rider.setPosition(riderLatLng);
        }

        if (hasCustGps) {
          const dest = { lat: custLat, lng: custLng };
          if (!googleLayers.customer) {
            googleLayers.customer = new gmaps.Marker({
              map: googleMap,
              position: dest,
              title: `Drop #${focused.order_number || ''}`,
              icon: {
                path: gmaps.SymbolPath.CIRCLE,
                scale: 9,
                fillColor: '#DC2626',
                fillOpacity: 1,
                strokeColor: '#FFFFFF',
                strokeWeight: 3
              }
            });
          } else {
            googleLayers.customer.setPosition(dest);
            googleLayers.customer.setMap(googleMap);
          }
          if (!googleLayers.route) {
            googleLayers.route = new gmaps.Polyline({
              map: googleMap,
              path: [riderLatLng, dest],
              strokeColor: '#0284C7',
              strokeOpacity: 0.9,
              strokeWeight: 4
            });
          } else {
            googleLayers.route.setPath([riderLatLng, dest]);
            googleLayers.route.setMap(googleMap);
          }
          const bounds = new gmaps.LatLngBounds();
          bounds.extend(riderLatLng);
          bounds.extend(dest);
          googleMap.fitBounds(bounds, 48);
          if (gmaps.event?.addListenerOnce) {
            gmaps.event.addListenerOnce(googleMap, 'idle', () => {
              if (googleMap.getZoom() > 16) googleMap.setZoom(16);
            });
          }
        } else {
          googleLayers.customer?.setMap(null);
          googleLayers.route?.setMap(null);
          googleMap.setCenter(riderLatLng);
          googleMap.setZoom(14);
        }
        return;
      }
    }

    // Seamless Leaflet Interactive Map Engine
    const L = typeof window !== 'undefined' ? window.L : null;
    if (L && typeof L.map === 'function') {
      activeMapEngine = 'leaflet';
      if (mapEnginePillEl) mapEnginePillEl.textContent = 'Live Interactive Map';

      if (!leafletMap) {
        mapCanvasEl.innerHTML = '';
        leafletMap = L.map(mapCanvasEl, { zoomControl: true }).setView([riderLatLng.lat, riderLatLng.lng], 14);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap'
        }).addTo(leafletMap);
      }

      const riderPoint = [riderLatLng.lat, riderLatLng.lng];
      if (!leafletLayers.rider) {
        leafletLayers.rider = L.circleMarker(riderPoint, {
          radius: 9,
          color: '#FFFFFF',
          weight: 3,
          fillColor: '#2563EB',
          fillOpacity: 1
        }).addTo(leafletMap);
      } else {
        leafletLayers.rider.setLatLng(riderPoint);
      }
      leafletLayers.rider.bindPopup(state.riderGps ? '🛵 Your Live GPS' : '🍽️ LIMRA Kitchen');

      if (hasCustGps) {
        const custPoint = [custLat, custLng];
        if (!leafletLayers.customer) {
          leafletLayers.customer = L.circleMarker(custPoint, {
            radius: 9,
            color: '#FFFFFF',
            weight: 3,
            fillColor: '#DC2626',
            fillOpacity: 1
          }).addTo(leafletMap);
        } else {
          leafletLayers.customer.setLatLng(custPoint);
        }
        leafletLayers.customer.bindPopup(`📍 Drop #${esc(focused.order_number || '')} · ${esc(focused.customer_name || 'Customer')}`);

        if (!leafletLayers.route) {
          leafletLayers.route = L.polyline([riderPoint, custPoint], {
            color: '#0284C7',
            weight: 4,
            dashArray: '8 6'
          }).addTo(leafletMap);
        } else {
          leafletLayers.route.setLatLngs([riderPoint, custPoint]);
        }
        leafletMap.fitBounds([riderPoint, custPoint], { padding: [36, 36], maxZoom: 16 });
      } else {
        if (leafletLayers.customer) {
          leafletMap.removeLayer(leafletLayers.customer);
          leafletLayers.customer = null;
        }
        if (leafletLayers.route) {
          leafletMap.removeLayer(leafletLayers.route);
          leafletLayers.route = null;
        }
        leafletMap.setView(riderPoint, 14);
      }
      setTimeout(() => leafletMap?.invalidateSize?.(), 100);
    } else if (mapEnginePillEl) {
      mapEnginePillEl.textContent = 'Maps Link Ready';
    }
  };

  const updateActiveCardLiveDistances = () => {
    if (!queueEl || !canMap) return;
    const distOrigin = state.riderGps ? { lat: state.riderGps.lat, lng: state.riderGps.lng } : state.origin;
    const fromLabel = state.riderGps ? ' · Live GPS' : '';
    queueEl.querySelectorAll('[data-order-dist]').forEach((el) => {
      const ordId = el.dataset.orderDist;
      const ord = state.orders.find((x) => String(x.id) === String(ordId));
      if (!ord) return;
      const de = computeDistanceAndEtaKm(ord, distOrigin);
      if (de) {
        el.textContent = `🛵 ~${de.distanceKm} km · ~${de.etaMinutes} mins${fromLabel}`;
      }
    });
    queueEl.querySelectorAll('[data-tbt-order]').forEach((a) => {
      const ordId = a.dataset.tbtOrder;
      const ord = state.orders.find((x) => String(x.id) === String(ordId));
      if (!ord) return;
      const url = buildTurnByTurnGoogleMapsUrl(ord, state.riderGps, state.origin);
      if (url) a.href = url;
    });
  };

  const stopLiveGpsTracking = () => {
    if (gpsWatchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      try { navigator.geolocation.clearWatch(gpsWatchId); } catch {}
    }
    gpsWatchId = null;
    state.gpsTracking = false;
    renderLiveMapWidget();
    updateActiveCardLiveDistances();
  };

  const startLiveGpsTracking = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      state.gpsError = 'GPS unsupported in this browser';
      toast('Geolocation is not supported on this device.', true);
      renderLiveMapWidget();
      return;
    }
    if (gpsWatchId !== null) return;
    state.gpsError = '';
    state.gpsTracking = true;
    renderLiveMapWidget();
    gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        state.riderGps = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          updatedAt: new Date().toISOString()
        };
        state.gpsError = '';
        renderLiveMapWidget();
        updateActiveCardLiveDistances();
        syncRiderLocationToServer(false);
      },
      (err) => {
        const codeMsg =
          err?.code === 1
            ? 'GPS permission denied — allow location in browser settings'
            : err?.code === 2
            ? 'GPS signal unavailable — move outdoors and retry'
            : err?.code === 3
            ? 'GPS timed out — tap Start Live Tracking to retry'
            : err?.message || 'Location permission denied';
        state.gpsError = codeMsg;
        state.gpsTracking = false;
        if (gpsWatchId !== null) {
          try { navigator.geolocation.clearWatch(gpsWatchId); } catch {}
          gpsWatchId = null;
        }
        toast(`GPS: ${codeMsg}`, true);
        renderLiveMapWidget();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
  };

  gpsTrackBtnEl?.addEventListener('click', () => {
    if (state.gpsTracking) {
      stopLiveGpsTracking();
      toast('Live GPS tracking paused');
    } else {
      startLiveGpsTracking();
      toast('Live GPS tracking started');
    }
  });

  const syncTabs = () => {
    root.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });
    if (state.tab === 'history' && canHistory && historyEl) {
      queueEl.classList.add('lp-hidden');
      liveMapSectionEl?.classList.add('lp-hidden');
      historyEl.classList.remove('lp-hidden');
    } else {
      state.tab = 'queue';
      queueEl.classList.remove('lp-hidden');
      liveMapSectionEl?.classList.remove('lp-hidden');
      historyEl?.classList.add('lp-hidden');
      if (canMap) renderLiveMapWidget();
    }
  };

  const renderDutyBanner = () => {
    if (!dutyBannerEl) return;
    dutyBannerEl.innerHTML = state.dutyOn
      ? ''
      : `<div class="dp-duty-banner">
           <span>⏸ You are currently <b>Duty OFF</b>. Toggle Duty ON in the header when ready for new drops.</span>
           <button type="button" class="lp-btn sm success" id="dp-banner-duty-on">Go Duty ON</button>
         </div>`;
    dutyBannerEl.querySelector('#dp-banner-duty-on')?.addEventListener('click', () => toggleDuty(true));
  };

  const toggleDuty = (nextVal) => {
    state.dutyOn = typeof nextVal === 'boolean' ? nextVal : !state.dutyOn;
    writeBoolStorage(DUTY_STORAGE_KEY, state.dutyOn);
    dutyBtn?.classList.toggle('on', state.dutyOn);
    dutyBtn?.classList.toggle('off', !state.dutyOn);
    dutyBtn?.setAttribute('aria-checked', String(state.dutyOn));
    if (dutyLabel) dutyLabel.textContent = state.dutyOn ? 'Duty ON' : 'Duty OFF';
    renderDutyBanner();
    toast(state.dutyOn ? 'Duty ON — ready for drops' : 'Duty OFF');
  };

  dutyBtn?.addEventListener('click', () => toggleDuty());

  soundBtn?.addEventListener('click', () => {
    state.soundOn = !state.soundOn;
    writeBoolStorage(SOUND_STORAGE_KEY, state.soundOn);
    soundBtn.classList.toggle('muted', !state.soundOn);
    soundBtn.setAttribute('aria-pressed', String(state.soundOn));
    soundBtn.textContent = state.soundOn ? '🔔 Sound' : '🔕 Muted';
    if (state.soundOn) {
      playSoftChime();
      toast('New-order audio alerts ON');
    } else {
      toast('Audio alerts muted');
    }
  });

  logoutBtn?.addEventListener('click', () => onLogout?.());

  root.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.tab;
      if (next === 'history' && !canHistory) return;
      state.tab = next;
      syncTabs();
      if (next === 'history') renderHistory();
      else renderQueue(true);
    });
  });

  const renderKpis = () => {
    const ledger = summarizeRiderLedger(state.orders);
    const activeCount = state.summary?.activeCount ?? ledger.activeCount;
    const pendingAcceptCount =
      state.summary?.pendingAcceptCount ?? getActiveOrders().filter((o) => needsRiderAcceptance(o)).length;
    const deliveredCount = state.summary?.deliveredCount ?? ledger.deliveredCount;
    const codOwed = ledger.cashInHandOwed;
    const totalDeliveryCharges = ledger.totalDeliveryCharges;

    kpiEl.innerHTML = `
      <div class="lp-kpi">
        <div class="lp-kpi-label">Active Drops</div>
        <div class="lp-kpi-val">${activeCount}${pendingAcceptCount > 0 ? ` <span class="lp-badge warn">${pendingAcceptCount} New</span>` : ''}</div>
      </div>
      <div class="lp-kpi">
        <div class="lp-kpi-label">Delivered</div>
        <div class="lp-kpi-val" style="color:var(--lp-green);">${deliveredCount}</div>
      </div>
      <div class="lp-kpi">
        <div class="lp-kpi-label">Total Delivery Charges</div>
        <div class="lp-kpi-val" style="color:#0284C7;">${inr(totalDeliveryCharges)}</div>
      </div>
      ${canHistory ? `
      <div class="lp-kpi ${codOwed > 0 ? 'dp-kpi-highlight' : ''}">
        <div class="lp-kpi-label">COD Cash Owed</div>
        <div class="lp-kpi-val">${inr(codOwed)}</div>
      </div>` : ''}`;
  };

  const renderStepperHtml = (order) => {
    const idx = milestoneStageIndex(order);
    const stages = ['New', 'Accepted', 'Picked Up', 'Out for Delivery', 'Delivered'];
    return `
      <div class="dp-stepper" aria-label="Delivery milestone progress">
        ${stages.map((label, i) => {
          const cls = i < idx ? 'done' : i === idx ? 'current' : '';
          return `
            <div class="dp-step ${cls}">
              <span class="dp-step-dot">${i < idx ? '✓' : i + 1}</span>
              <span>${esc(label)}</span>
            </div>`;
        }).join('')}
      </div>`;
  };

  const renderBillItemsHtml = (order) => {
    const items = Array.isArray(order.items) ? order.items : [];
    const rows = items.length
      ? items.map((it) => {
          const qty = Number(it.quantity) || 1;
          const name = it.item_name || it.name || 'Item';
          const linePrice = Number(it.line_total ?? (Number(it.unit_price || it.price || 0) * qty));
          return `<div class="dp-bill-row"><span>${qty} × ${esc(name)}</span><span>${inr(linePrice)}</span></div>`;
        }).join('')
      : '<div class="dp-bill-row lp-muted"><span>Item details synced at counter</span><span>—</span></div>';

    const feeInfo = resolveOrderDeliveryBreakdown(order, state.deliveryPricing, state.origin);
    const fee = feeInfo ? feeInfo.totalDeliveryFee : (Number(order.delivery_fee) || 0);
    const subtotal = order.subtotal_amount !== undefined && order.subtotal_amount !== null
      ? Number(order.subtotal_amount)
      : Math.max(0, (Number(order.total_amount) || 0) - fee);

    return `
      <div class="dp-bill-body">
        ${rows}
        <div class="dp-bill-row" style="margin-top:6px;padding-top:6px;border-top:1px solid var(--lp-border);">
          <span class="lp-muted">Subtotal</span><span>${inr(subtotal)}</span>
        </div>
        ${fee > 0 ? `<div class="dp-bill-row"><span class="lp-muted">Delivery Fee${feeInfo?.distanceKm !== null ? ` (${feeInfo.distanceKm.toFixed(1)} km · ₹${feeInfo.perKmRate}/km)` : ''}</span><span>${inr(feeInfo ? feeInfo.distanceFee : fee)}</span></div>` : ''}
        ${feeInfo?.lateNightFee > 0 ? `<div class="dp-bill-row"><span class="lp-muted">🌙 Late-Night Surcharge</span><span>+${inr(feeInfo.lateNightFee)}</span></div>` : ''}
        <div class="dp-bill-row total"><span>Grand Total</span><span>${inr(order.total_amount)}</span></div>
      </div>`;
  };

  const isQueueInputFocused = () => {
    const active = document.activeElement;
    return Boolean(
      active &&
      queueEl.contains(active) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
    );
  };

  const renderQueue = (force = false) => {
    if (!force && isQueueInputFocused()) {
      state.pendingQueueRender = true;
      return;
    }
    state.pendingQueueRender = false;

    if (state.loading && !state.orders.length) {
      queueEl.innerHTML = '<div class="lp-card"><p class="lp-muted">Loading assigned drops…</p></div>';
      return;
    }

    if (state.error && !state.orders.length) {
      queueEl.innerHTML = `
        <div class="lp-card dp-empty-card">
          <p style="color:var(--lp-red);font-weight:700;margin:0 0 10px;">${esc(state.error)}</p>
          <button type="button" class="lp-btn sm" id="dp-retry-btn">Retry</button>
        </div>`;
      queueEl.querySelector('#dp-retry-btn')?.addEventListener('click', () => refresh(true));
      return;
    }

    const activeOrders = state.orders.filter((o) => {
      const s = String(o?.status || '').toLowerCase();
      const ds = String(o?.delivery_status || '').toLowerCase();
      return s !== 'delivered' && s !== 'cancelled' && ds !== 'delivered';
    });

    if (!activeOrders.length) {
      queueEl.innerHTML = `
        <div class="lp-card dp-empty-card" style="grid-column:1 / -1;">
          <div style="font-size:2rem;margin-bottom:6px;">🛵</div>
          <h3 style="margin:0 0 6px;">No Active Drops Right Now</h3>
          <p class="lp-muted" style="margin:0;">
            Auto-routed delivery orders appear here automatically every 10 seconds.
          </p>
        </div>`;
      return;
    }

    queueEl.innerHTML = activeOrders.map((o) => {
      const id = String(o.id);
      const orderNum = o.order_number || id.slice(0, 8);
      const isPaid = String(o.payment_status || '').toLowerCase() === 'paid';
      const needsAccept = needsRiderAcceptance(o);
      const step = needsAccept ? null : nextDeliveryStep(o);
      const distOrigin = state.riderGps ? { lat: state.riderGps.lat, lng: state.riderGps.lng } : state.origin;
      const distEta = canMap ? computeDistanceAndEtaKm(o, distOrigin) : null;
      const feeInfo = resolveOrderDeliveryBreakdown(o, state.deliveryPricing, state.origin);
      const orderCoords = extractOrderCoords(o);
      const hasGps = Boolean(o.location_verified || orderCoords);
      const navLink = canMap ? buildTurnByTurnGoogleMapsUrl(o, state.riderGps, state.origin) : null;
      const embedUrl = canMap ? buildMapEmbedUrl(o) : null;
      const mapOpen = state.expandedMaps.has(id);
      const billOpen = state.expandedBills.has(id);
      const tel = sanitizeTel(o.customer_phone);
      const waUrl = buildWhatsAppUrl(o.customer_phone, orderNum);

      const parsedAddr = parseDeliveryAddress(o);
      const addrPrimary = parsedAddr.primaryAddress;
      const landmark = parsedAddr.landmark;
      const custInstructions = parsedAddr.instructions;
      const riderNotes = parsedAddr.riderNotes;
      const storedDistanceKm =
        o.distance_km !== null && o.distance_km !== undefined && Number.isFinite(Number(o.distance_km))
          ? Math.round(Number(o.distance_km) * 10) / 10
          : feeInfo?.distanceKm ?? null;
      const remarkVal = state.remarkDrafts.has(id) ? state.remarkDrafts.get(id) : '';
      const itemsCount = Array.isArray(o.items)
        ? o.items.reduce((sum, it) => sum + (Number(it.quantity) || 1), 0)
        : 0;

      const paySub = isPaid
        ? (o.delivery_payment_mode
          ? `Collected (${String(o.delivery_payment_mode).toUpperCase()})`
          : 'Paid online')
        : 'Collect at doorstep';

      return `
        <article class="lp-card dp-order-card step-${esc(needsAccept ? 'pending' : (o.delivery_status || 'accepted'))}" data-order-id="${esc(id)}">
          <div class="dp-order-head">
            <div>
              <div class="dp-order-num">#${esc(orderNum)} · ${esc(o.customer_name || 'Customer')}</div>
              <div class="dp-order-meta">
                ${esc(formatTime(o.created_at))} ${elapsedLabel(o.created_at) ? `· ${esc(elapsedLabel(o.created_at))}` : ''}
              </div>
            </div>
            <span class="lp-badge ${o.delivery_status === 'out_for_delivery' ? 'warn' : ''}">
              ${esc(String(o.delivery_status || 'assigned').replace(/_/g, ' ').toUpperCase())}
            </span>
          </div>

          <div class="dp-pay-banner ${isPaid ? 'prepaid' : 'cod'}">
            <span>${isPaid ? '✅ PREPAID (₹0 Due)' : `💰 COD DUE: ${inr(o.total_amount)}`}</span>
            <span class="dp-pay-sub">${esc(paySub)}</span>
          </div>

          ${feeInfo ? `
          <div class="dp-fee-breakdown">
            ${feeInfo.distanceKm !== null ? `<span>📍 ${feeInfo.distanceKm.toFixed(1)} km · ₹${feeInfo.perKmRate}/km</span>` : '<span>🛵 Distance Fee</span>'}
            <span class="dp-fee-chip">Delivery: ${feeInfo.freeDeliveryApplied ? 'FREE' : inr(feeInfo.totalDeliveryFee)}</span>
            ${feeInfo.lateNightFee > 0 ? `<span class="dp-late-night-pill">🌙 Late Night +${inr(feeInfo.lateNightFee)}</span>` : ''}
          </div>` : ''}

          ${renderStepperHtml(o)}

          <div class="dp-address-box">
            <div class="dp-address-line">📍 ${esc(addrPrimary || landmark || 'Address not provided')}</div>
            ${landmark ? `<div class="dp-landmark">🏷 Landmark: ${esc(landmark)}</div>` : ''}
            ${custInstructions ? `<div class="dp-landmark">📝 Customer Instructions: ${esc(custInstructions)}</div>` : ''}
            ${riderNotes ? `<div class="dp-landmark">🗒 Rider Note: ${esc(riderNotes)}</div>` : ''}
            ${canMap && (hasGps || distEta || storedDistanceKm !== null) ? `
              <div class="dp-pill-row">
                ${hasGps ? '<span class="dp-pill gps">✓ GPS Verified</span>' : ''}
                ${distEta
                  ? `<span class="dp-pill eta dp-card-dist-pill" data-order-dist="${esc(id)}">🛵 ~${distEta.distanceKm} km · ~${distEta.etaMinutes} mins${state.riderGps ? ' · Live GPS' : ''}</span>`
                  : storedDistanceKm !== null
                    ? `<span class="dp-pill eta">🛵 ${storedDistanceKm.toFixed(1)} km</span>`
                    : ''}
              </div>` : ''}
            <div class="dp-comms-row">
              ${tel ? `<a class="lp-btn ghost" href="tel:${esc(tel)}">📞 Call Customer</a>` : ''}
              ${waUrl ? `<a class="lp-btn dp-btn-wa" target="_blank" rel="noopener noreferrer" href="${esc(waUrl)}">💬 WhatsApp</a>` : ''}
              ${navLink ? `<a class="lp-btn dp-btn-maps" data-tbt-order="${esc(id)}" target="_blank" rel="noopener noreferrer" href="${esc(navLink)}">🧭 Open Turn-by-Turn in Google Maps</a>` : ''}
              ${canMap && hasGps ? `<button type="button" class="lp-btn ghost" data-act="focus-live-map">📍 Show on Live Map</button>` : ''}
              ${embedUrl ? `<button type="button" class="lp-btn ghost" data-act="toggle-map">${mapOpen ? '🙈 Hide Preview' : '🗺 Quick Map'}</button>` : ''}
            </div>
            ${mapOpen && embedUrl ? `
              <div class="dp-map-frame-wrap">
                <iframe
                  class="dp-map-iframe"
                  title="Delivery map preview for order #${esc(orderNum)}"
                  loading="lazy"
                  referrerpolicy="no-referrer-when-downgrade"
                  src="${esc(embedUrl)}"></iframe>
              </div>` : ''}
          </div>

          <div class="dp-bill-box">
            <button type="button" class="dp-bill-toggle" data-act="toggle-bill" aria-expanded="${billOpen}">
              <span>🧾 Itemized Bill (${itemsCount || '—'} items) · <b>${inr(o.total_amount)}</b></span>
              <span>${billOpen ? '▲ Hide' : '▼ View'}</span>
            </button>
            ${billOpen ? renderBillItemsHtml(o) : ''}
          </div>

          <div class="dp-action-block">
            <input
              type="text"
              class="lp-input dp-remark-input"
              data-remark-for="${esc(id)}"
              maxlength="240"
              placeholder="Optional delivery remark (e.g. Handed to customer, At gate)"
              value="${esc(remarkVal)}" />
            ${needsAccept ? `
              <button
                type="button"
                class="lp-btn dp-accept-btn"
                data-act="accept-order">
                ✅ Accept Order
              </button>` : ''}
            ${step ? `
              <button
                type="button"
                class="lp-btn dp-step-cta ${step.status === 'delivered' ? 'success' : ''}"
                data-act="step"
                data-status="${esc(step.status)}"
                ${step.status === 'delivered' && !isPaid ? 'title="Collect Cash or UPI payment before marking Delivered"' : ''}>
                ${esc(step.status === 'delivered' && !isPaid ? '🔒 Collect Payment Before Delivered' : step.label)}
              </button>` : ''}
            ${!isPaid && canCollect ? `
              <div class="dp-pay-actions">
                <button type="button" class="lp-btn warn" data-act="collect-cash">
                  💵 Collect Cash (${inr(o.total_amount)})
                </button>
                <button type="button" class="lp-btn" data-act="open-upi">
                  📲 UPI / Online QR
                </button>
              </div>` : ''}
          </div>
        </article>`;
    }).join('');

    queueEl.querySelectorAll('[data-remark-for]').forEach((inp) => {
      inp.addEventListener('input', () => {
        state.remarkDrafts.set(inp.dataset.remarkFor, inp.value);
      });
      inp.addEventListener('blur', () => {
        if (state.pendingQueueRender && !isQueueInputFocused()) {
          renderQueue(true);
        }
      });
    });

    queueEl.querySelectorAll('[data-act="toggle-map"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.closest('[data-order-id]')?.dataset.orderId;
        if (!id) return;
        if (state.expandedMaps.has(id)) state.expandedMaps.delete(id);
        else state.expandedMaps.add(id);
        renderQueue(true);
      });
    });

    queueEl.querySelectorAll('[data-act="toggle-bill"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.closest('[data-order-id]')?.dataset.orderId;
        if (!id) return;
        if (state.expandedBills.has(id)) state.expandedBills.delete(id);
        else state.expandedBills.add(id);
        renderQueue(true);
      });
    });

    queueEl.querySelectorAll('[data-act="focus-live-map"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.closest('[data-order-id]')?.dataset.orderId;
        if (!id) return;
        state.focusedOrderId = id;
        renderLiveMapWidget();
        liveMapSectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    queueEl.querySelectorAll('[data-act="accept-order"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.closest('[data-order-id]')?.dataset.orderId;
        if (!id) return;
        btn.disabled = true;
        btn.textContent = 'Accepting…';
        try {
          await deliveryAction('accept_order', { orderId: id });
          state.focusedOrderId = id;
          toast('Order accepted! Live Map focused — proceed to Picked Up when ready.');
          await refresh(true);
          if (canMap && liveMapSectionEl) {
            renderLiveMapWidget();
          }
        } catch (err) {
          toast(err?.message || 'Could not accept delivery order.', true);
          btn.disabled = false;
          btn.textContent = '✅ Accept Order';
        }
      });
    });

    queueEl.querySelectorAll('[data-act="step"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const card = btn.closest('[data-order-id]');
        const id = card?.dataset.orderId;
        const nextStatus = btn.dataset.status;
        if (!id || !nextStatus) return;
        const order = state.orders.find((x) => String(x.id) === id);
        if (nextStatus === 'delivered' && order && String(order.payment_status || '').toLowerCase() !== 'paid') {
          toast('Collect Cash or verify UPI payment first before marking this order Delivered.', true);
          return;
        }
        const remark = (state.remarkDrafts.get(id) || '').trim();
        btn.disabled = true;
        try {
          await deliveryAction('update_status', {
            orderId: id,
            status: nextStatus,
            ...(remark ? { notes: remark } : {})
          });
          state.remarkDrafts.delete(id);
          toast(`Order updated: ${nextStatus.replace(/_/g, ' ')}`);
          await refresh(true);
        } catch (err) {
          toast(err?.message || 'Could not update delivery milestone.', true);
          btn.disabled = false;
        }
      });
    });

    queueEl.querySelectorAll('[data-act="collect-cash"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.closest('[data-order-id]')?.dataset.orderId;
        const order = state.orders.find((x) => String(x.id) === id);
        if (!order) return;
        const amount = round2(order.total_amount);
        btn.disabled = true;
        try {
          await deliveryAction('collect_payment', {
            orderId: id,
            paymentMode: 'cash',
            amount
          });
          toast(`Collected ${inr(amount)} in Cash`);
          await refresh(true);
        } catch (err) {
          toast(err?.message || 'Cash collection failed.', true);
          btn.disabled = false;
        }
      });
    });

    queueEl.querySelectorAll('[data-act="open-upi"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.closest('[data-order-id]')?.dataset.orderId;
        const order = state.orders.find((x) => String(x.id) === id);
        if (order) openUpiModal(order);
      });
    });
  };

  const renderHistory = () => {
    if (!canHistory || !historyEl) return;
    const ledger = summarizeRiderLedger(state.orders);
    const delivered = state.orders.filter(
      (o) => String(o?.status || '').toLowerCase() === 'delivered' ||
             String(o?.delivery_status || '').toLowerCase() === 'delivered'
    );

    const filtered = delivered.filter((o) => {
      if (state.historyFilter === 'settled') return Boolean(o.delivery_settled_at);
      if (state.historyFilter === 'unsettled') {
        const mode = String(o.delivery_payment_mode || o.payment_method || '').toLowerCase();
        return !o.delivery_settled_at && mode === 'cash';
      }
      return true;
    });

    historyEl.innerHTML = `
      <div class="dp-ledger-grid">
        <div class="lp-kpi">
          <div class="lp-kpi-label">Completed Drops</div>
          <div class="lp-kpi-val">${ledger.deliveredCount}</div>
        </div>
        <div class="lp-kpi">
          <div class="lp-kpi-label">Total Delivery Charges</div>
          <div class="lp-kpi-val" style="color:#0284C7;">${inr(ledger.totalDeliveryCharges)}</div>
        </div>
        <div class="lp-kpi">
          <div class="lp-kpi-label">Cash Collected</div>
          <div class="lp-kpi-val">${inr(ledger.cashCollected)}</div>
        </div>
        <div class="lp-kpi">
          <div class="lp-kpi-label">UPI Collected</div>
          <div class="lp-kpi-val" style="color:var(--lp-green);">${inr(ledger.upiCollected)}</div>
        </div>
        <div class="lp-kpi">
          <div class="lp-kpi-label">Settled Cash</div>
          <div class="lp-kpi-val">${inr(ledger.settledCash)}</div>
        </div>
        <div class="lp-kpi dp-owed-hero">
          <div class="lp-kpi-label">Cash-in-Hand Owed to Counter</div>
          <div class="lp-kpi-val">${inr(ledger.cashInHandOwed)}</div>
        </div>
      </div>

      <div class="lp-card">
        <div class="lp-card-title">
          <span>Delivered Trips &amp; Settlement Log</span>
          <span class="lp-badge">${filtered.length} trips</span>
        </div>
        <div class="dp-filter-row">
          <button type="button" class="dp-filter-chip ${state.historyFilter === 'all' ? 'active' : ''}" data-hfilter="all">All (${delivered.length})</button>
          <button type="button" class="dp-filter-chip ${state.historyFilter === 'unsettled' ? 'active' : ''}" data-hfilter="unsettled">With Rider</button>
          <button type="button" class="dp-filter-chip ${state.historyFilter === 'settled' ? 'active' : ''}" data-hfilter="settled">Settled</button>
        </div>
        ${filtered.length ? `
          <div class="dp-table-wrap">
            <table class="dp-table">
              <thead>
                <tr>
                  <th>Order #</th>
                  <th>Customer</th>
                  <th>Delivered At</th>
                  <th>Mode</th>
                  <th>Del. Fee</th>
                  <th>Amount</th>
                  <th>Handover</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.slice(0, 60).map((o) => {
                  const mode = String(o.delivery_payment_mode || o.payment_method || 'prepaid').toUpperCase();
                  const amt = Number(o.delivery_collected_amount) || Number(o.total_amount) || 0;
                  const feeInfo = resolveOrderDeliveryBreakdown(o, state.deliveryPricing, state.origin);
                  const delFee = feeInfo ? feeInfo.totalDeliveryFee : (Number(o.delivery_fee) || 0);
                  const settled = Boolean(o.delivery_settled_at);
                  const modeBadgeCls = mode === 'CASH' ? 'warn' : 'ok';
                  return `
                    <tr>
                      <td><b>#${esc(o.order_number || String(o.id).slice(0, 8))}</b></td>
                      <td>${esc(o.customer_name || 'Customer')}</td>
                      <td>${esc(formatDateTime(o.delivery_delivered_at || o.updated_at || o.created_at))}</td>
                      <td><span class="lp-badge ${modeBadgeCls}">${esc(mode)}</span></td>
                      <td><b>${inr(delFee)}</b>${feeInfo?.lateNightFee > 0 ? ` <span class="dp-late-night-pill" style="padding:1px 6px;">🌙 +${inr(feeInfo.lateNightFee)}</span>` : ''}</td>
                      <td><b>${inr(amt)}</b></td>
                      <td><span class="lp-badge ${settled ? 'ok' : 'warn'}">${settled ? 'Settled' : 'With Rider'}</span></td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>`
          : '<p class="lp-muted" style="margin:8px 0 0;">No delivered orders match this filter yet.</p>'}
      </div>`;

    historyEl.querySelectorAll('[data-hfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.historyFilter = btn.dataset.hfilter || 'all';
        renderHistory();
      });
    });
  };

  const closeUpiModal = () => {
    state.upiModalOrder = null;
    state.upiTxnRef = '';
    state.upiBusy = false;
    if (modalRoot) modalRoot.innerHTML = '';
  };

  const openUpiModal = async (order) => {
    state.upiModalOrder = order;
    state.upiTxnRef = '';
    state.upiBusy = false;

    const orderNum = order.order_number || String(order.id).slice(0, 8);
    const amount = round2(order.total_amount);
    const hasRealVpa = Boolean(state.upiVpa && state.upiVpa.includes('@'));
    const upiUri = hasRealVpa
      ? buildUpiPaymentUri({
          pa: state.upiVpa,
          pn: state.merchantName,
          am: amount,
          tn: `Order-${orderNum}`
        })
      : '';

    let qrDataUrl = '';
    if (upiUri) {
      try {
        qrDataUrl = await QRCode.toDataURL(upiUri, {
          width: 240,
          margin: 2,
          color: { dark: '#1e1410', light: '#ffffff' }
        });
      } catch {
        qrDataUrl = '';
      }
    }

    if (!state.upiModalOrder || String(state.upiModalOrder.id) !== String(order.id)) return;

    modalRoot.innerHTML = `
      <div class="lp-modal-backdrop" id="dp-upi-backdrop" role="dialog" aria-modal="true" aria-labelledby="dp-upi-title">
        <div class="lp-modal dp-upi-modal">
          <h3 id="dp-upi-title" style="margin:0 0 4px;">Doorstep Online / UPI Payment</h3>
          <p class="lp-muted" style="margin:0;font-size:0.84rem;">
            Order #${esc(orderNum)} · ${esc(order.customer_name || 'Customer')}
          </p>
          <div class="dp-upi-amount" style="margin-top:8px;">${inr(amount)}</div>

          ${state.razorpayEnabled ? `
            <div style="margin:10px 0;padding:10px;border:1px solid var(--lp-border);border-radius:10px;background:rgba(2,132,199,0.06);">
              <div style="font-weight:700;font-size:0.84rem;margin-bottom:6px;">⚡ Razorpay Instant Payment Link / QR (Auto-Verified)</div>
              <div id="dp-rzp-link-box" style="display:flex;flex-direction:column;align-items:center;gap:6px;">
                <button type="button" class="lp-btn sm" id="dp-rzp-gen-btn">Generate Razorpay Payment QR</button>
              </div>
            </div>` : ''}

          <div class="dp-qr-wrap">
            ${hasRealVpa
              ? (qrDataUrl
                ? `<img class="dp-qr-img" src="${esc(qrDataUrl)}" alt="UPI QR Code for Order #${esc(orderNum)}" />`
                : '<p class="lp-muted">QR unavailable — use UPI deep link below.</p>') +
                `<div style="font-size:0.78rem;font-weight:700;color:var(--lp-muted);">
                  ${esc(state.merchantName)} · <code>${esc(state.upiVpa)}</code>
                </div>`
              : `<div style="padding:12px;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:0.84rem;font-weight:600;">
                  ⚠️ Restaurant UPI ID is not configured in Admin Settings (<code>bill_upi_id</code>).<br/>
                  Please configure the real restaurant UPI ID in Admin Settings or collect Cash instead.
                </div>`}
          </div>

          ${hasRealVpa && upiUri ? `
            <div style="margin-bottom:12px;">
              <a class="lp-btn ghost sm" href="${esc(upiUri)}">📲 Open Customer UPI App</a>
            </div>` : ''}

          ${hasRealVpa ? `
            <div style="text-align:left;">
              <label class="lp-field-label" for="dp-upi-ref">12-Digit UPI UTR / Transaction Ref (Required)</label>
              <input
                id="dp-upi-ref"
                class="lp-input"
                type="text"
                inputmode="numeric"
                maxlength="20"
                placeholder="Enter exact 12-digit UTR (e.g. 432198765432)"
                value="${esc(state.upiTxnRef)}" />
              <div id="dp-upi-ref-err" style="color:#dc2626;font-size:0.76rem;margin-top:4px;min-height:16px;"></div>
            </div>` : ''}

          <div class="dp-modal-actions">
            <button type="button" class="lp-btn ghost" id="dp-upi-cancel">Close</button>
            ${hasRealVpa ? '<button type="button" class="lp-btn success" id="dp-upi-confirm">✅ Verify &amp; Confirm UPI Paid</button>' : ''}
          </div>
        </div>
      </div>`;

    modalRoot.querySelector('#dp-upi-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'dp-upi-backdrop' && !state.upiBusy) closeUpiModal();
    });
    modalRoot.querySelector('#dp-upi-cancel')?.addEventListener('click', () => {
      if (!state.upiBusy) closeUpiModal();
    });

    const rzpGenBtn = modalRoot.querySelector('#dp-rzp-gen-btn');
    const rzpBox = modalRoot.querySelector('#dp-rzp-link-box');
    rzpGenBtn?.addEventListener('click', async () => {
      if (!rzpBox) return;
      rzpGenBtn.disabled = true;
      rzpGenBtn.textContent = 'Generating Razorpay QR…';
      try {
        const res = await deliveryAction('create_doorstep_payment_link', { orderId: order.id });
        const linkUrl = res?.paymentLinkUrl || res?.data?.paymentLinkUrl;
        if (!linkUrl) throw new Error('Payment link URL not returned.');
        const linkQr = await QRCode.toDataURL(linkUrl, { width: 200, margin: 2 }).catch(() => '');
        rzpBox.innerHTML = `
          ${linkQr ? `<img src="${esc(linkQr)}" alt="Razorpay Payment QR" style="width:180px;height:180px;border-radius:8px;background:#fff;padding:4px;" />` : ''}
          <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;">
            <a class="lp-btn sm" target="_blank" rel="noopener noreferrer" href="${esc(linkUrl)}">🔗 Open Link</a>
            <button type="button" class="lp-btn sm success" id="dp-rzp-check-btn">🔄 Check Paid Status</button>
          </div>`;
        rzpBox.querySelector('#dp-rzp-check-btn')?.addEventListener('click', async () => {
          await refresh(true);
          const latest = state.orders.find((x) => String(x.id) === String(order.id));
          if (latest && String(latest.payment_status || '').toLowerCase() === 'paid') {
            toast(`Razorpay payment confirmed for Order #${orderNum}!`);
            closeUpiModal();
          } else {
            toast('Payment not received yet. Ask customer to complete payment and check again.');
          }
        });
      } catch (err) {
        rzpGenBtn.disabled = false;
        rzpGenBtn.textContent = 'Generate Razorpay Payment QR';
        toast(err?.message || 'Could not generate Razorpay payment link.', true);
      }
    });

    const refInput = modalRoot.querySelector('#dp-upi-ref');
    const refErr = modalRoot.querySelector('#dp-upi-ref-err');
    refInput?.addEventListener('input', () => {
      state.upiTxnRef = refInput.value;
      if (refErr) refErr.textContent = '';
    });

    const confirmBtn = modalRoot.querySelector('#dp-upi-confirm');
    confirmBtn?.addEventListener('click', async () => {
      if (state.upiBusy) return;
      const cleanRef = state.upiTxnRef.trim();
      const isValidUtr = /^\d{12}$/.test(cleanRef) || /^pay_[A-Za-z0-9]{6,}$/.test(cleanRef);
      if (!isValidUtr) {
        if (refErr) refErr.textContent = 'Please enter a valid 12-digit UPI UTR number from the customer payment receipt.';
        refInput?.focus();
        return;
      }

      state.upiBusy = true;
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Verifying…';
      try {
        await deliveryAction('collect_payment', {
          orderId: order.id,
          paymentMode: 'upi',
          amount,
          txnRef: cleanRef
        });
        toast(`Verified UPI payment of ${inr(amount)} (UTR: ${cleanRef})`);
        closeUpiModal();
        await refresh(true);
      } catch (err) {
        state.upiBusy = false;
        confirmBtn.disabled = false;
        confirmBtn.textContent = '✅ Verify & Confirm UPI Paid';
        if (refErr) refErr.textContent = err?.message || 'Could not verify UPI payment.';
        toast(err?.message || 'Could not record UPI payment.', true);
      }
    });
  };

  const loadPublicConfig = async () => {
    try {
      const cfg = await staffFetch('/api/customer-profile?publicConfig=maps');
      if (cfg?.restaurantCoords?.lat && cfg?.restaurantCoords?.lng) {
        state.origin = {
          lat: Number(cfg.restaurantCoords.lat),
          lng: Number(cfg.restaurantCoords.lng)
        };
      }
      state.googleMapsEnabled = Boolean(cfg?.googleMapsEnabled);
      state.googleMapsApiKey = String(cfg?.googleMapsApiKey || '').trim();
      if (cfg?.deliveryPricing && typeof cfg.deliveryPricing === 'object') {
        state.deliveryPricing = { ...state.deliveryPricing, ...cfg.deliveryPricing };
      }
      if (cfg?.upiId || cfg?.upi_id) {
        state.upiVpa = String(cfg.upiId || cfg.upi_id).trim();
      }
      if (cfg?.merchantName || cfg?.restaurantName) {
        state.merchantName = String(cfg.merchantName || cfg.restaurantName).trim();
      }
      if (cfg?.razorpayEnabled !== undefined) {
        state.razorpayEnabled = Boolean(cfg.razorpayEnabled);
      }
      if (canMap) renderLiveMapWidget();
      if (state.orders.length) renderQueue(false);
    } catch {
      // Safe fallback to DEFAULT_ORIGIN and Leaflet map (never fake UPI VPA).
    }
  };

  const refresh = async (forceQueueRender = false) => {
    try {
      const data = await fetchDelivery();
      const orders = Array.isArray(data?.orders) ? data.orders : [];
      state.orders = orders;
      state.summary = data?.summary || null;
      if (data?.deliveryPricing && typeof data.deliveryPricing === 'object') {
        state.deliveryPricing = { ...state.deliveryPricing, ...data.deliveryPricing };
      }
      if (data?.paymentConfig && typeof data.paymentConfig === 'object') {
        if (data.paymentConfig.upiId) state.upiVpa = String(data.paymentConfig.upiId).trim();
        if (data.paymentConfig.merchantName) state.merchantName = String(data.paymentConfig.merchantName).trim();
        if (data.paymentConfig.razorpayEnabled !== undefined) {
          state.razorpayEnabled = Boolean(data.paymentConfig.razorpayEnabled);
        }
      }
      if (!state.riderGps && data?.riderLocation?.latitude && data?.riderLocation?.longitude) {
        state.riderGps = {
          lat: Number(data.riderLocation.latitude),
          lng: Number(data.riderLocation.longitude),
          accuracy: data.riderLocation.accuracy ?? null,
          heading: data.riderLocation.heading ?? null,
          speed: data.riderLocation.speed ?? null,
          updatedAt: data.riderLocation.updatedAt || null
        };
      }
      state.loading = false;
      state.error = '';

      const activeIds = new Set(
        orders
          .filter((o) => !['delivered', 'cancelled'].includes(String(o?.status || '').toLowerCase()))
          .map((o) => String(o.id))
      );

      if (state.initialLoadDone && state.soundOn && state.dutyOn) {
        const hasNewDrop = [...activeIds].some((id) => !state.seenActiveIds.has(id));
        if (hasNewDrop) {
          playSoftChime();
          toast('New delivery drop available!');
        }
      }
      state.seenActiveIds = activeIds;
      state.initialLoadDone = true;

      renderKpis();
      if (canMap && state.tab === 'queue') renderLiveMapWidget();
      renderQueue(forceQueueRender);
      if (state.tab === 'history') renderHistory();
    } catch (err) {
      state.loading = false;
      state.error = err?.message || 'Failed to load delivery queue.';
      if (!state.orders.length) renderQueue(true);
    }
  };

  renderDutyBanner();
  syncTabs();
  loadPublicConfig();
  refresh(true);

  const pollId = setInterval(() => {
    if (typeof document === 'undefined') return;
    if (!document.body.contains(root)) {
      clearInterval(pollId);
      stopLiveGpsTracking();
      return;
    }
    if (!document.hidden) refresh(false);
  }, POLL_INTERVAL_MS);

  return {
    destroy() {
      clearInterval(pollId);
      stopLiveGpsTracking();
      if (leafletMap) {
        try { leafletMap.remove(); } catch {}
        leafletMap = null;
      }
      googleMap = null;
    }
  };
}
