import './style.css';
import { insforge, saveOrder, saveBooking, getCustomerBookings, getCustomerOrders, getMenuOverrides, getCoupons, getCombos, getCustomDishes, getDeliveryAreas, offlineSync } from './lib/insforge.js';
import { calculateOrderBilling, formatBillAmount, formatRupee } from './lib/billing-engine.js';
import { menuItems, categoryImages, categoryLabels, categoryEmojis, categoryTabOrder } from './data/menu.js';
import { sendEmailNotification, generateOrderPlacedHtml } from './lib/email-service.js';
import { NotificationService } from './lib/notifications.js';
import { initLanguageSystem, applyTranslations, t, getLanguage, setLanguage } from './lib/i18n.js';
import { resolveApiUrl } from './lib/api-base.js';
import { initPwaInstall } from './lib/pwa-install.js';
import {
  LIMRA_COORDS,
  ACTIVE_LOCATION_STORAGE_KEY,
  USER_PROFILE_CACHE_KEY,
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_WEBSITE_MEDIA,
  normalizeAuthMethod,
  validateCustomerLoginInput,
  normalizeAddressBook,
  upsertAddressInBook,
  deleteAddressFromBook,
  setDefaultAddressInBook,
  normalizeCustomerPrivacyPrefs,
  normalizeDeliveryPricingConfig,
  normalizeWebsiteMedia,
  isLateNightIst,
  parseValidGpsPair,
  evaluateDistanceMinimumOrder,
  computeDistanceDeliveryFee,
  matchDeliveryAreaFromText,
  formatHeaderLocationSummary,
  validateDeliveryZoneSelection,
  loadGoogleMapsSdk,
  mountInteractivePinMap,
  searchLocationSuggestions,
  resolvePlaceCoordinates,
  reverseGeocodeCoordinates,
  fetchPublicMapsConfig,
  fetchPublicStoreOnlineStatus,
  syncCustomerSessionOnServer,
  fetchCustomerProfileFromServer,
  saveCustomerProfileToServer
} from './lib/customer-account-location.js';

let activeCombos = [];
let activeCustomDishes = [];
let storeAcceptingOnlineOrders = true;
let liveDeliveryPricing = normalizeDeliveryPricingConfig(DEFAULT_DELIVERY_PRICING);
let liveWebsiteMedia = normalizeWebsiteMedia(DEFAULT_WEBSITE_MEDIA);
let pendingMandatoryCheckout = false;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showCartToast(message, type = 'success') {
  if (typeof showToast === 'function') {
    showToast(message, type);
  }
}

function applyWebsiteMediaToDom(mediaObj) {
  liveWebsiteMedia = normalizeWebsiteMedia(mediaObj);
  if (typeof document === 'undefined') return;

  document.querySelectorAll('img[data-website-media]').forEach((img) => {
    const key = img.getAttribute('data-website-media');
    const url = key ? liveWebsiteMedia[key] : '';
    if (url) img.src = url;
  });

  document.querySelectorAll('[data-website-media-bg]').forEach((el) => {
    const key = el.getAttribute('data-website-media-bg');
    const url = key ? liveWebsiteMedia[key] : '';
    if (url) el.style.backgroundImage = `url('${url.replace(/'/g, "\\'")}')`;
  });

  const headlineEl = document.getElementById('hero-headline-text');
  if (headlineEl && liveWebsiteMedia.hero_headline) {
    headlineEl.textContent = liveWebsiteMedia.hero_headline;
  }
  const taglineEl = document.getElementById('hero-tagline-text');
  if (taglineEl && liveWebsiteMedia.hero_tagline) {
    taglineEl.textContent = liveWebsiteMedia.hero_tagline;
  }
}

function updateCustomerWelcomeStrip() {
  const strip = document.getElementById('customer-welcome-strip');
  const heading = document.getElementById('customer-welcome-heading');
  const sub = document.getElementById('customer-welcome-sub');
  if (!strip) return;

  const firstName = String(userProfile?.name || currentUser?.user_metadata?.full_name || '').trim().split(/\s+/)[0];
  if (currentUser && firstName) {
    strip.classList.remove('hidden');
    if (heading) heading.textContent = `Hungry, ${firstName}? Order fresh Dum Biryani & Kebabs in 2 taps!`;
    const activeLocText = userProfile?.delivery_area
      ? `Delivering to ${userProfile.delivery_area} · ₹${liveDeliveryPricing.per_km_rate}/km live GPS delivery`
      : `Hot from our tandoor & handi · ₹${liveDeliveryPricing.per_km_rate}/km transparent GPS delivery`;
    if (sub) sub.textContent = activeLocText;
  } else {
    strip.classList.remove('hidden');
    if (heading) heading.textContent = 'Craving Authentic Dum Biryani & Tandoori? Order Hot in 2 Taps!';
    if (sub) sub.textContent = `Fresh from LIMRA Kitchen, Egra · Transparent ₹${liveDeliveryPricing.per_km_rate}/km GPS delivery`;
  }
}

function renderChefsCravingsStrip() {
  const strip = document.getElementById('chefs-cravings-strip');
  if (!strip) return;
  const all = getAllCombinedMenuItems().filter((m) => m.available !== false);
  const featured = all.filter((m) => m.featured);
  const picks = (featured.length >= 6 ? featured : [...featured, ...all.filter((m) => !m.featured)]).slice(0, 8);
  if (picks.length === 0) return;

  strip.innerHTML = picks.map((item) => {
    const imgSrc = item.image || categoryImages[item.category] || '/images/food_biryani.png';
    const isVeg = item.veg === true || item.type === 'veg';
    const cartItem = cart.find((c) => String(c.id) === String(item.id));
    const qty = cartItem ? cartItem.qty : 0;
    return `
      <div class="snap-start shrink-0 w-40 sm:w-44 rounded-2xl border border-stone-200 bg-white overflow-hidden shadow-xs hover:shadow-md transition-all flex flex-col cursor-pointer" data-craving-card="${escapeHtml(String(item.id))}">
        <div class="relative h-24 w-full bg-stone-100 overflow-hidden">
          <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.name)}" class="w-full h-full object-cover" loading="lazy" onerror="this.src='/images/food_biryani.png'" />
          <span class="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full text-[9px] font-black bg-stone-900/85 text-amber-300 border border-amber-400/40">⭐ Bestseller</span>
        </div>
        <div class="p-2.5 flex-1 flex flex-col justify-between gap-1.5">
          <div class="flex items-start gap-1">
            <span class="inline-flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border shrink-0 mt-0.5" style="border-color:${isVeg ? '#15803d' : '#dc2626'};background:#fff;"><span class="w-1.5 h-1.5 rounded-full" style="background:${isVeg ? '#15803d' : '#dc2626'}"></span></span>
            <h3 class="text-[11px] font-extrabold text-stone-900 leading-tight line-clamp-2">${escapeHtml(item.name)}</h3>
          </div>
          <div class="flex items-center justify-between gap-1 pt-0.5">
            <span class="text-xs font-black text-stone-900" style="font-variant-numeric:tabular-nums">₹${item.price}</span>
            <button type="button" class="craving-add-btn px-2.5 py-1 rounded-lg text-[10px] font-extrabold text-white shadow-2xs active:scale-95 transition-transform cursor-pointer" data-craving-add="${escapeHtml(String(item.id))}" style="background:var(--brand-primary, #c8860a)">
              ${qty > 0 ? `✓ ${qty} IN CART` : '+ ADD'}
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  strip.querySelectorAll('.craving-add-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      addToCart(btn.dataset.cravingAdd);
      renderChefsCravingsStrip();
    });
  });
  strip.querySelectorAll('[data-craving-card]').forEach((card) => {
    card.addEventListener('click', () => {
      openProductDetailModal(card.dataset.cravingCard);
    });
  });
}

function applyStoreOnlineStatusUI(isAccepting) {
  storeAcceptingOnlineOrders = isAccepting !== false;
  const banner = document.getElementById('store-online-status-banner');
  const statusPill = document.getElementById('store-live-status-pill');
  const cartNotice = document.getElementById('cart-store-closed-notice');
  const placeBtn = document.getElementById('place-order-btn');

  if (banner) {
    banner.classList.toggle('hidden', storeAcceptingOnlineOrders);
  }
  if (statusPill) {
    if (storeAcceptingOnlineOrders) {
      statusPill.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold shrink-0 shadow-2xs';
      statusPill.innerHTML = '<span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span><span>🟢 Open · 20-30 Min Delivery</span>';
    } else {
      statusPill.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-red-50 text-red-700 border border-red-200 font-bold shrink-0 shadow-2xs';
      statusPill.innerHTML = '<span class="w-2 h-2 rounded-full bg-red-500"></span><span>🔴 Online Orders Paused</span>';
    }
  }
  if (cartNotice) {
    cartNotice.classList.toggle('hidden', storeAcceptingOnlineOrders);
  }
  if (placeBtn) {
    if (!storeAcceptingOnlineOrders) {
      placeBtn.disabled = true;
      placeBtn.style.opacity = '0.6';
      placeBtn.style.cursor = 'not-allowed';
      placeBtn.innerHTML = '🔴 Online Ordering Temporarily Paused';
    } else {
      placeBtn.disabled = false;
      placeBtn.style.opacity = '';
      placeBtn.style.cursor = '';
    }
  }
}

async function refreshStoreOnlineStatus() {
  const status = await fetchPublicStoreOnlineStatus();
  applyStoreOnlineStatusUI(status?.store_accepting_online_orders !== false);
  if (storeAcceptingOnlineOrders && typeof updateCartUI === 'function') {
    updateCartUI();
  }
}

export function getAllCombinedMenuItems() {
  const formattedCombos = (activeCombos || []).filter(c => c.available !== false).map(c => ({
    id: `combo-${c.id}`,
    name: c.name,
    price: parseFloat(c.price || 0),
    mrp: parseFloat(c.mrp || 0),
    category: 'combo',
    emoji: '🍱',
    image: c.image_url || c.image || '/images/food_biryani.png',
    description: c.description || (Array.isArray(c.items) ? `Includes: ${c.items.map(i => `${i.qty || 1}x ${i.name}`).join(' + ')}` : 'Special Combo Deal'),
    featured: true,
    isCombo: true,
    is_combo: true,
    combo_id: c.id,
    items: c.items || [],
    gst_applicable: c.gst_applicable !== false
  }));

  let custom = activeCustomDishes;
  if (!custom || custom.length === 0) {
    try {
      custom = JSON.parse(localStorage.getItem('limra_custom_foods') || '[]');
    } catch (e) {
      custom = [];
    }
  }

  const all = [...formattedCombos, ...menuItems, ...(custom || [])];
  return all.filter(item => {
    if (item.is_deleted === true) return false;
    const override = (activeMenuOverrides || []).find(o => String(o.id) === String(item.id));
    if (override && (override.is_deleted === true || (typeof override.description === 'string' && override.description.includes('[DELETED]')))) {
      return false;
    }
    return true;
  });
}

// ═══════════════════════════════════════
// ANTIGRAVITY REACTIVE STORE SYSTEM
// ═══════════════════════════════════════
class AntigravityStore {
  constructor(initialState = {}, storageKey = null) {
    this._state = initialState;
    this._listeners = [];
    this._storageKey = storageKey;

    if (this._storageKey) {
      try {
        const persisted = localStorage.getItem(this._storageKey);
        if (persisted) {
          const parsed = JSON.parse(persisted);
          this._state = { ...this._state, ...parsed };
        }
      } catch (err) {
        console.warn('[Antigravity] Hydration failed:', err);
      }
    }
  }

  get state() {
    return this._state;
  }

  set state(newState) {
    this._state = newState;
    if (this._storageKey) {
      try {
        localStorage.setItem(this._storageKey, JSON.stringify(this._state));
      } catch (err) {
        console.warn('[Antigravity] LocalStorage mirror failed:', err);
      }
    }
    this._listeners.forEach(listener => listener(this._state));
  }

  subscribe(listener) {
    this._listeners.push(listener);
    return () => {
      this._listeners = this._listeners.filter(l => l !== listener);
    };
  }
}

// ═══════════════════════════════════════
// CART STATE & ANTIGRAVITY STORE SYNC
// ═══════════════════════════════════════
function loadCartFromStorage() {
  try {
    const raw = JSON.parse(localStorage.getItem('limra-cart') || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.map(item => ({
      id: typeof item.id === 'string' && item.id.startsWith('combo-') ? item.id : (isNaN(Number(item.id)) ? item.id : Number(item.id)),
      name: String(item.name || ''),
      price: Number(item.price) || 0,
      qty: Math.max(1, Number(item.qty) || 1),
      gst_applicable: item.gst_applicable !== false
    })).filter(item => item.id && item.name);
  } catch {
    return [];
  }
}

const antigravityCartStore = new AntigravityStore({
  items: loadCartFromStorage()
}, 'limra-cart-state');

let cart = antigravityCartStore.state.items;

antigravityCartStore.subscribe((state) => {
  cart = state.items;
  localStorage.setItem('limra-cart', JSON.stringify(cart));
});

let currentMenuCategory = 'all';

// Global Location Badge helper (defined at top level for scope availability)
function updateLocationBadge(verified) {
  const badge = document.getElementById('order-location-badge');
  if (!badge) return;
  if (verified) {
    badge.textContent = '🟢 Location Verified';
    badge.className = 'text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-full flex items-center gap-1';
  } else {
    badge.textContent = '🔴 Location Unverified';
    badge.className = 'text-[10px] font-bold text-red-500 bg-red-50 border border-red-100 px-2 py-0.5 rounded-full flex items-center gap-1';
  }
}

function isDeliveryAvailable() {
  const now = new Date();
  const istMs = now.getTime() + 330 * 60 * 1000;
  const istDate = new Date(istMs);
  const timeVal = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
  // Standard daytime delivery hours: 10:00 AM – 11:00 PM IST
  const inStandardHours = timeVal >= (10 * 60) && timeVal <= (23 * 60);
  if (inStandardHours) return true;
  // Also allow delivery during Admin-enabled Late-Night Delivery window (e.g. 22:00–05:00 IST)
  if (liveDeliveryPricing?.late_night_enabled) {
    return isLateNightIst(now, liveDeliveryPricing.late_night_start_hour, liveDeliveryPricing.late_night_end_hour);
  }
  return false;
}

// ═══════════════════════════════════════
// DELIVERY STATE
// ═══════════════════════════════════════
const DELIVERY_RATE = 10; // ₹ per km
let isDelivery = isDeliveryAvailable();    // true = delivery, false = self pickup
let deliveryKm = 0;       // km entered by customer
let deliveryMap = null;
let deliveryMarker = null;
let selectedDeliveryArea = ""; // selected place name
const AREA_DELIVERY_CHARGES = {
  'jerthan': 20,
  'kudi': 40,
  'egra': 100,
  'qiya': 20,
  'alangiri': 40,
  'dobandhi': 50,
  'mohanpur': 80,
  'kasba gola': 80,
  'rajnagar': 100,
  'atla': 150,
  'boita': 50
};
let streetLayer = null;
let satelliteLayer = null;
let currentMapLayer = 'street';
let mapSelectedLat = null;
let mapSelectedLng = null;
let mapSelectedAddress = '';

function getCurrentDeliveryCoords() {
  const latRaw = document.getElementById('order-latitude')?.value;
  const lngRaw = document.getElementById('order-longitude')?.value;
  const fromInputs = parseValidGpsPair(latRaw, lngRaw);
  if (fromInputs) return fromInputs;
  const fromMap = parseValidGpsPair(mapSelectedLat, mapSelectedLng);
  if (fromMap) return fromMap;
  return { latitude: null, longitude: null };
}

function getRawCartSubtotal() {
  return (Array.isArray(cart) ? cart : []).reduce((sum, entry) => {
    const unitPrice = Number(entry?.price ?? entry?.item?.price ?? 0) || 0;
    const qty = Number(entry?.qty ?? entry?.quantity ?? 1) || 0;
    return sum + unitPrice * qty;
  }, 0);
}

function getDeliveryFeeBreakdown(overrideOpts = {}) {
  if (!isDelivery) {
    return {
      distanceKm: 0,
      baseFee: 0,
      distanceFee: 0,
      isLateNight: false,
      lateNightFee: 0,
      totalDeliveryFee: 0,
      freeDeliveryApplied: false,
      withinRange: true,
      maxDistanceKm: liveDeliveryPricing.max_delivery_distance_km,
      perKmRate: liveDeliveryPricing.per_km_rate,
      breakdownLabel: 'Self Pickup (₹0 Delivery)'
    };
  }
  const coords = getCurrentDeliveryCoords();
  const rawLat = overrideOpts.latitude !== undefined ? overrideOpts.latitude : coords.latitude;
  const rawLng = overrideOpts.longitude !== undefined ? overrideOpts.longitude : coords.longitude;
  const validGps = parseValidGpsPair(rawLat, rawLng);
  const km = overrideOpts.distanceKm !== undefined ? overrideOpts.distanceKm : (parseFloat(deliveryKm) || 0);
  const subtotal = overrideOpts.subtotal !== undefined ? overrideOpts.subtotal : getRawCartSubtotal();

  if (validGps || km > 0) {
    return computeDistanceDeliveryFee({
      latitude: validGps ? validGps.latitude : null,
      longitude: validGps ? validGps.longitude : null,
      distanceKm: km > 0 ? km : null,
      subtotal,
      config: liveDeliveryPricing
    });
  }

  // Fallback before GPS is pinned (flat area preview + late-night check)
  const baseCalc = computeDistanceDeliveryFee({
    distanceKm: 0,
    subtotal,
    config: liveDeliveryPricing
  });
  const flatAreaFee = selectedDeliveryArea && selectedDeliveryArea !== 'custom'
    ? Number(AREA_DELIVERY_CHARGES[selectedDeliveryArea] || 0)
    : 0;
  const totalFee = flatAreaFee > 0 ? flatAreaFee + baseCalc.lateNightFee : baseCalc.totalDeliveryFee;
  return {
    ...baseCalc,
    distanceFee: flatAreaFee,
    totalDeliveryFee: totalFee,
    breakdownLabel: flatAreaFee > 0
      ? `Area est. ₹${flatAreaFee}${baseCalc.lateNightFee > 0 ? ` + 🌙 Late Night ₹${baseCalc.lateNightFee}` : ''} (Pin GPS for exact ₹${liveDeliveryPricing.per_km_rate}/km)`
      : baseCalc.breakdownLabel
  };
}

function getDeliveryCharge() {
  if (!isDelivery) return 0;
  const calc = getDeliveryFeeBreakdown();
  if (!calc.withinRange) return 0;
  return calc.totalDeliveryFee;
}

const ACTIVE_LIVE_ORDER_STORAGE_KEY = 'limra_active_live_order';

function normalizeCleanPhone10(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '').slice(-10);
  return digits.length === 10 ? digits : '';
}

function evaluateCartDistanceMinOrder(distanceKm, foodSubtotal = getCartSubtotal()) {
  return evaluateDistanceMinimumOrder({
    distanceKm,
    foodSubtotal,
    config: liveDeliveryPricing
  });
}

function renderDistanceMinOrderBanner(el, minEval, { isDeliveryMode = true, withinRange = true } = {}) {
  if (!el) return;
  if (!isDeliveryMode || !withinRange || !minEval || !(Number(minEval.requiredMin) > 0)) {
    el.classList.add('hidden');
    el.classList.remove('is-blocked', 'is-accepted');
    el.innerHTML = '';
    return;
  }

  el.classList.remove('hidden');
  const distNum = Number(minEval.distanceKm || 0);
  const tierKm = Number(minEval.thresholdKm || (distNum > 10 ? 10 : 5));
  const reqFormatted = Math.round(Number(minEval.requiredMin || 0)).toLocaleString('en-IN');

  if (!minEval.allowed) {
    const shortfallFormatted = Math.ceil(Number(minEval.shortfall || 0)).toLocaleString('en-IN');
    const foodFormatted = Math.round(Number(minEval.foodSubtotal || 0)).toLocaleString('en-IN');
    el.classList.remove('is-accepted');
    el.classList.add('is-blocked');
    el.innerHTML = `
      <span class="shrink-0 text-sm leading-none mt-0.5">⚠️</span>
      <div class="min-w-0">
        <div>Minimum ₹${reqFormatted} food order required (excluding delivery charge) for delivery beyond ${tierKm} km — <strong>Add ₹${shortfallFormatted} more</strong></div>
        <div class="text-[10px] opacity-80 mt-0.5">Food subtotal: ₹${foodFormatted} · Delivery distance: ${distNum.toFixed(1)} km</div>
      </div>
    `;
  } else {
    el.classList.remove('is-blocked');
    el.classList.add('is-accepted');
    el.innerHTML = `
      <span class="shrink-0 text-sm leading-none mt-0.5">✅</span>
      <div class="min-w-0">
        <div>✅ Order Acceptable for delivery (${distNum.toFixed(1)} km)</div>
        <div class="text-[10px] opacity-85 mt-0.5">Meets ₹${reqFormatted} minimum food order (excluding delivery charge)</div>
      </div>
    `;
  }
}

function updateProfileDeliveryFeeDisplay(area) {
  const badge = document.getElementById('profile-delivery-fee-badge');
  const amountSpan = document.getElementById('profile-delivery-charge-amount');
  const card = document.getElementById('profile-delivery-info-card');
  if (!amountSpan) return;

  const cleanArea = String(area || '').toLowerCase().trim();
  if (!cleanArea) {
    amountSpan.textContent = 'Select area above';
    if (badge) badge.classList.add('hidden');
    if (card) {
      card.className = 'p-2.5 rounded-xl bg-amber-50/90 border border-amber-200/90 text-[11px] text-amber-900 flex items-center justify-between transition-all';
    }
    return;
  }

  if (cleanArea === 'custom') {
    amountSpan.textContent = '₹10 / km (GPS / Custom Location)';
    if (badge) {
      badge.textContent = '🚚 Delivery: ₹10/km';
      badge.classList.remove('hidden');
    }
    if (card) {
      card.className = 'p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-[11px] text-blue-900 flex items-center justify-between transition-all';
    }
  } else {
    const fee = AREA_DELIVERY_CHARGES[cleanArea] ?? 0;
    amountSpan.textContent = `₹${fee} (Standard Flat Rate)`;
    if (badge) {
      badge.textContent = `🚚 Delivery: ₹${fee}`;
      badge.classList.remove('hidden');
    }
    if (card) {
      card.className = 'p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 flex items-center justify-between transition-all';
    }
  }
}

let appliedCoupon = null; // holds { code, discount_pct, min_bill }

function getCartBillingDetails() {
  const delivery = getDeliveryCharge();
  const formattedItems = cart.map(item => ({
    name: item.name,
    price: item.price,
    qty: item.qty,
    gst_applicable: item.gst_applicable !== false
  }));
  return calculateOrderBilling({
    items: formattedItems,
    coupon: appliedCoupon,
    deliveryFee: delivery,
    cgstRate: 2.5,
    sgstRate: 2.5
  });
}

function getCouponDiscountAmount() {
  return getCartBillingDetails().discountAmt;
}

function getTaxesAmount() {
  return getCartBillingDetails().totalGst;
}

function getSelectedPaymentMethod() {
  const onlineTile = document.getElementById('pay-tile-online');
  const codTile = document.getElementById('pay-tile-cod');
  if (onlineTile && onlineTile.classList.contains('selected')) {
    return 'Online Payment (Razorpay)';
  }
  if (codTile && codTile.classList.contains('selected')) {
    return 'Cash on Delivery (COD)';
  }
  const radios = document.getElementsByName('payment_method');
  if (radios && radios.length > 0) {
    for (let r of radios) {
      if (r.checked) {
        if (r.value === 'online') return 'Online Payment (Razorpay)';
        if (r.value === 'cod') return 'Cash on Delivery (COD)';
        if (r.value === 'upi') return 'UPI / WhatsApp Pay';
        if (r.value === 'card') return 'Card on Delivery';
      }
    }
  }
  return 'Cash on Delivery (COD)';
}

function saveCart() {
  localStorage.setItem('limra-cart', JSON.stringify(cart));
}

function getCartSubtotal() {
  return Math.round(getRawCartSubtotal() * 100) / 100;
}

function getCartTotal() {
  return getCartBillingDetails().grandTotal;
}

// Micro-interactions & spring animations
function animateBadgePop() {
  const badge = document.getElementById('cart-badge');
  if (!badge) return;
  badge.classList.remove('animate-badge-pop');
  void badge.offsetWidth; // trigger reflow
  badge.classList.add('animate-badge-pop');
}

function getCartCount() {
  return cart.reduce((sum, item) => sum + item.qty, 0);
}

function addToCart(id) {
  const item = getAllCombinedMenuItems().find(m => String(m.id) === String(id));
  if (!item) return;
  
  if (item.available === false) {
    showToast(`${item.name} is currently sold out`, 'error', 1800);
    return;
  }
  
  const currentItems = [...antigravityCartStore.state.items];
  const existing = currentItems.find(c => String(c.id) === String(id));
  let newQty = 1;
  if (existing) {
    existing.qty += 1;
    newQty = existing.qty;
  } else {
    currentItems.push({
      id: item.id,
      name: item.name,
      price: item.price,
      qty: 1,
      gst_applicable: item.gst_applicable !== false
    });
  }
  antigravityCartStore.state = { items: currentItems };
  updateCartUI();
  animateBadgePop();
  showToast(`Added ${item.name} (Qty: ${newQty})`, 'success', 1600);

  // Trigger targeted menu card and button spring bounce micro-interaction
  const btn = document.querySelector(`.add-btn[data-id="${id}"]`);
  if (btn) {
    btn.classList.remove('animate-btn-spring');
    void btn.offsetWidth; // trigger reflow
    btn.classList.add('animate-btn-spring');
    btn.addEventListener('animationend', () => {
      btn.classList.remove('animate-btn-spring');
    }, { once: true });

    const card = btn.closest('.menu-card');
    if (card) {
      card.classList.remove('animate-card-spring');
      void card.offsetWidth; // trigger reflow
      card.classList.add('animate-card-spring');
      card.addEventListener('animationend', () => {
        card.classList.remove('animate-card-spring');
      }, { once: true });
    }
  }
}

function removeFromCart(id) {
  const currentItems = antigravityCartStore.state.items.filter(c => String(c.id) !== String(id));
  antigravityCartStore.state = { items: currentItems };
  updateCartUI();
  animateBadgePop();
}

function updateQty(id, delta) {
  const currentItems = [...antigravityCartStore.state.items];
  const item = currentItems.find(c => String(c.id) === String(id));
  if (!item) return;

  if (delta > 0) {
    const menuItem = getAllCombinedMenuItems().find(m => String(m.id) === String(id));
    if (menuItem && menuItem.available === false) {
      showToast(`${item.name} is currently sold out`, 'error', 1800);
      return;
    }
  }

  item.qty += delta;
  if (item.qty <= 0) {
    removeFromCart(id);
    showToast(`Removed from cart`, 'info', 1400);
    return;
  }
  antigravityCartStore.state = { items: currentItems };
  updateCartUI();
  animateBadgePop();
  showToast(`${item.name} (Qty: ${item.qty})`, 'info', 1400);
}

function clearCart() {
  appliedCoupon = null;
  const couponInput = document.getElementById('cart-coupon-input');
  if (couponInput) couponInput.value = '';
  const couponStatus = document.getElementById('cart-coupon-status');
  if (couponStatus) {
    couponStatus.textContent = '';
    couponStatus.classList.add('hidden');
  }
  antigravityCartStore.state = { items: [] };
  updateCartUI();
  animateBadgePop();
}

// ═══════════════════════════════════════
// TOAST NOTIFICATION SYSTEM
// ═══════════════════════════════════════
function showToast(message, type = 'info', duration = 3200) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
  }
  const icons = { success: '✅', error: '❌', info: 'ℹ️' };
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `<span class="toast-icon">${icons[type] || 'ℹ️'}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  const remove = () => {
    toast.classList.add('removing');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  };
  const timer = setTimeout(remove, duration);
  toast.addEventListener('click', () => { clearTimeout(timer); remove(); });
}

function renderCardActionButton(container, itemId, qty, isAvailable = true) {
  if (!container) return;
  if (!isAvailable) {
    container.innerHTML = `<button class="add-btn" disabled style="background:#e2e8f0; color:#94a3b8; border:none; cursor:not-allowed">+ Sold Out</button>`;
    return;
  }
  if (qty > 0) {
    container.innerHTML = `
      <div class="card-stepper-btn" onclick="event.stopPropagation()">
        <button type="button" class="card-stepper-op" data-action="minus" data-id="${itemId}" aria-label="Decrease quantity">−</button>
        <span class="card-stepper-val">${qty}</span>
        <button type="button" class="card-stepper-op" data-action="plus" data-id="${itemId}" aria-label="Increase quantity">+</button>
      </div>
    `;
    const minusBtn = container.querySelector('[data-action="minus"]');
    const plusBtn = container.querySelector('[data-action="plus"]');
    if (minusBtn) minusBtn.onclick = (e) => { e.stopPropagation(); updateQty(itemId, -1); };
    if (plusBtn) plusBtn.onclick = (e) => { e.stopPropagation(); updateQty(itemId, 1); };
  } else {
    container.innerHTML = `<button type="button" class="add-btn tap-active" data-id="${itemId}">+ Add</button>`;
    const addBtn = container.querySelector('.add-btn');
    if (addBtn) addBtn.onclick = (e) => { e.stopPropagation(); addToCart(itemId); };
  }
}

function updateCartUI() {
  const count = getCartCount();
  const subtotal = getCartSubtotal();

  // Auto-remove coupon if subtotal drops below minimum order value
  if (appliedCoupon && subtotal < appliedCoupon.min_bill) {
    const oldCode = appliedCoupon.code;
    const oldMinBill = appliedCoupon.min_bill;
    appliedCoupon = null;
    const input = document.getElementById('cart-coupon-input');
    if (input) input.value = '';
    const status = document.getElementById('cart-coupon-status');
    if (status) {
      status.textContent = `Coupon ${oldCode} removed (min order ₹${oldMinBill} not met)`;
      status.className = 'text-[10px] font-bold text-red-500 block';
      status.classList.remove('hidden');
    }
  }

  const billingDetails = getCartBillingDetails();
  const discount = billingDetails.discountAmt;
  const delivery = billingDetails.cleanDeliveryFee;
  const taxes = billingDetails.totalGst;
  const roundOff = billingDetails.roundOff;
  const total = billingDetails.grandTotal;

  // Render Discount Row
  const discRow = document.getElementById('cart-discount-row-3');
  const discPctSpan = document.getElementById('cart-discount-pct-3');
  const discValSpan = document.getElementById('cart-discount-3');
  if (discRow) {
    if (discount > 0) {
      discRow.classList.remove('hidden');
      if (discPctSpan) discPctSpan.textContent = appliedCoupon.discount_pct;
      if (discValSpan) discValSpan.textContent = discount.toFixed(2);
    } else {
      discRow.classList.add('hidden');
    }
  }

  // Header & Floating Badges
  const badge = document.getElementById('cart-badge');
  if (badge) {
    badge.textContent = count;
    badge.classList.toggle('hidden', count === 0);
  }
  const viewBadge = document.getElementById('view-cart-badge');
  if (viewBadge) viewBadge.textContent = count;

  const viewCartBtn = document.getElementById('view-cart-btn');
  if (viewCartBtn) {
    viewCartBtn.classList.toggle('hidden', count === 0);
  }

  // Sync Bottom Navigation Cart Badge
  const bottomBadge = document.getElementById('bottom-nav-cart-badge');
  if (bottomBadge) {
    bottomBadge.textContent = count;
    bottomBadge.classList.toggle('hidden', count === 0);
  }

  // Sync Floating App Quick Cart Pill
  const floatingBar = document.getElementById('floating-cart-bar');
  const liveOrderBarEl = document.getElementById('live-order-status-bar');
  if (floatingBar) {
    if (count > 0) {
      floatingBar.classList.add('visible');
      liveOrderBarEl?.classList.add('above-cart-bar');
      const countEl = document.getElementById('floating-cart-count');
      const amtEl = document.getElementById('floating-cart-amount');
      if (countEl) countEl.textContent = `${count} ${count === 1 ? 'ITEM' : 'ITEMS'} IN CART`;
      if (amtEl) amtEl.textContent = formatBillAmount(total);
    } else {
      floatingBar.classList.remove('visible');
      liveOrderBarEl?.classList.remove('above-cart-bar');
    }
  }

  // Toggle Checkout form visibility based on cart count
  const formFields = document.getElementById('checkout-form-fields');
  if (formFields) {
    formFields.classList.toggle('hidden', count === 0);
  }
  
  const cartEmpty = document.getElementById('cart-empty');
  if (cartEmpty) {
    cartEmpty.classList.toggle('hidden', count > 0);
  }

  // Step 3 Breakdown
  const sub3 = document.getElementById('cart-subtotal-3');
  if (sub3) sub3.textContent = (Number(subtotal) || 0).toFixed(2);
  const del3 = document.getElementById('cart-delivery-charge-3');
  if (del3) del3.textContent = (Number(delivery) || 0).toFixed(2);
  const tax3 = document.getElementById('cart-taxes-3');
  if (tax3) tax3.textContent = (Number(taxes) || 0).toFixed(2);
  const roundOffRow3 = document.getElementById('cart-roundoff-row-3');
  const roundOff3 = document.getElementById('cart-roundoff-3');
  if (roundOffRow3) {
    if (roundOff !== 0) {
      roundOffRow3.classList.remove('hidden');
      if (roundOff3) roundOff3.textContent = Math.abs(roundOff).toFixed(2);
    } else {
      roundOffRow3.classList.add('hidden');
    }
  }
  const tot3 = document.getElementById('cart-total-3');
  if (tot3) tot3.textContent = (Number(total) || 0).toFixed(2);
  
  const delRow3 = document.getElementById('delivery-charge-row-3');
  if (delRow3) {
    delRow3.style.display = isDelivery ? '' : 'none';
  }

  // Live Distance & Late-Night Fee Breakdown in Cart Drawer
  const feeCalc = getDeliveryFeeBreakdown();
  const delLabel3 = document.getElementById('cart-delivery-label-3');
  if (delLabel3) {
    if (!feeCalc.withinRange) {
      delLabel3.textContent = '🛵 Out of Delivery Zone';
    } else if (feeCalc.distanceKm > 0) {
      delLabel3.textContent = `🛵 Delivery (${feeCalc.distanceKm.toFixed(1)} km × ₹${feeCalc.perKmRate}/km)`;
    } else {
      delLabel3.textContent = '🛵 Delivery Charge';
    }
  }
  if (del3) {
    del3.textContent = feeCalc.withinRange ? (Number(feeCalc.distanceFee) || 0).toFixed(2) : '0.00';
  }
  const lateNightRow3 = document.getElementById('cart-late-night-row-3');
  const lateNightVal3 = document.getElementById('cart-late-night-charge-3');
  if (lateNightRow3 && lateNightVal3) {
    if (isDelivery && feeCalc.withinRange && feeCalc.lateNightFee > 0) {
      lateNightVal3.textContent = Number(feeCalc.lateNightFee).toFixed(2);
      lateNightRow3.classList.remove('hidden');
    } else {
      lateNightRow3.classList.add('hidden');
    }
  }
  const breakdownBox = document.getElementById('cart-delivery-breakdown-box');
  const breakdownText = document.getElementById('cart-delivery-breakdown-text');
  const lateBadge = document.getElementById('cart-late-night-badge');
  const outRangeBox = document.getElementById('cart-out-of-range-box');
  const outRangeMsg = document.getElementById('cart-out-of-range-msg');
  if (breakdownBox) {
    if (isDelivery && (feeCalc.distanceKm > 0 || feeCalc.isLateNight || !feeCalc.withinRange)) {
      breakdownBox.classList.remove('hidden');
      if (breakdownText) {
        breakdownText.textContent = !feeCalc.withinRange
          ? `Out of Delivery Zone (Max ${feeCalc.maxDistanceKm} km — Switch to Self-Pickup)`
          : feeCalc.breakdownLabel;
      }
      if (lateBadge) {
        lateBadge.textContent = `🌙 Late Night +₹${feeCalc.lateNightFee}`;
        lateBadge.classList.toggle('hidden', !feeCalc.withinRange || !feeCalc.isLateNight || feeCalc.lateNightFee <= 0);
      }
      if (outRangeBox && outRangeMsg) {
        outRangeBox.classList.toggle('hidden', feeCalc.withinRange);
        outRangeMsg.textContent = `⚠️ ${feeCalc.distanceKm.toFixed(1)} km — Out of Delivery Zone (Max ${feeCalc.maxDistanceKm} km — Switch to Self-Pickup)`;
      }
    } else {
      breakdownBox.classList.add('hidden');
    }
  }

  const distanceMinEval = (isDelivery && feeCalc.withinRange && feeCalc.distanceKm > 5)
    ? evaluateCartDistanceMinOrder(feeCalc.distanceKm, subtotal)
    : null;
  renderDistanceMinOrderBanner(
    document.getElementById('cart-address-min-order-banner'),
    distanceMinEval,
    { isDeliveryMode: isDelivery, withinRange: feeCalc.withinRange }
  );
  renderDistanceMinOrderBanner(
    document.getElementById('cart-checkout-min-order-banner'),
    distanceMinEval,
    { isDeliveryMode: isDelivery, withinRange: feeCalc.withinRange }
  );

  // Dynamically refresh open location/map preview banners when cart subtotal changes
  if (typeof pendingBlinkitLocation !== 'undefined' && pendingBlinkitLocation) {
    renderBlinkitPreviewCard(pendingBlinkitLocation);
  }
  if (mapSelectedLat !== null && mapSelectedLng !== null && isDelivery) {
    const mapMinCalc = computeDistanceDeliveryFee({
      latitude: mapSelectedLat,
      longitude: mapSelectedLng,
      subtotal,
      config: liveDeliveryPricing
    });
    const mapMinEval = mapMinCalc.withinRange && mapMinCalc.distanceKm > 5
      ? evaluateCartDistanceMinOrder(mapMinCalc.distanceKm, subtotal)
      : null;
    renderDistanceMinOrderBanner(
      document.getElementById('map-min-order-banner'),
      mapMinEval,
      { isDeliveryMode: true, withinRange: mapMinCalc.withinRange }
    );
  }

  // Step 5 Confirmation Breakdown
  const confSub = document.getElementById('confirm-subtotal');
  if (confSub) confSub.textContent = (Number(subtotal) || 0).toFixed(2);
  const confDel = document.getElementById('confirm-delivery-charge');
  if (confDel) confDel.textContent = (Number(delivery) || 0).toFixed(2);
  const confTax = document.getElementById('confirm-taxes');
  if (confTax) confTax.textContent = (Number(taxes) || 0).toFixed(2);
  const confTot = document.getElementById('confirm-total');
  if (confTot) confTot.textContent = (Number(total) || 0).toFixed(2);
  
  const confDelRow = document.getElementById('confirm-delivery-charge-row');
  if (confDelRow) {
    confDelRow.style.display = isDelivery ? '' : 'none';
  }

  // Dynamic Place Order Button Text
  const placeBtn = document.getElementById('place-order-btn');
  if (placeBtn && !storeAcceptingOnlineOrders) {
    placeBtn.disabled = true;
    placeBtn.style.opacity = '0.6';
    placeBtn.style.cursor = 'not-allowed';
    placeBtn.innerHTML = '🔴 Online Ordering Temporarily Paused';
  } else if (placeBtn && isDelivery && !feeCalc.withinRange) {
    placeBtn.disabled = true;
    placeBtn.style.opacity = '0.65';
    placeBtn.style.cursor = 'not-allowed';
    placeBtn.innerHTML = `⚠️ Outside ${feeCalc.maxDistanceKm} km Delivery Range — Switch to Pickup`;
  } else if (placeBtn && isDelivery && distanceMinEval && !distanceMinEval.allowed) {
    placeBtn.disabled = true;
    placeBtn.style.opacity = '0.65';
    placeBtn.style.cursor = 'not-allowed';
    const tierKm = Number(distanceMinEval.thresholdKm || (distanceMinEval.distanceKm > 10 ? 10 : 5));
    const reqFmt = Math.round(Number(distanceMinEval.requiredMin || 0)).toLocaleString('en-IN');
    const shortFmt = Math.ceil(Number(distanceMinEval.shortfall || 0)).toLocaleString('en-IN');
    placeBtn.innerHTML = `⚠️ Add ₹${shortFmt} More Food (Min ₹${reqFmt} for &gt;${tierKm} km)`;
  } else if (placeBtn) {
    placeBtn.disabled = false;
    placeBtn.style.opacity = '';
    placeBtn.style.cursor = '';
    const payMode = getSelectedPaymentMethod();
    const isOnline = payMode.toLowerCase().includes('online') || payMode.toLowerCase().includes('razorpay');
    if (isOnline) {
      placeBtn.innerHTML = `💳 Pay ${formatBillAmount(total)} Online &amp; Confirm Order ➔`;
    } else {
      if (isDelivery) {
        placeBtn.innerHTML = `🛍️ Place Delivery Order (${formatBillAmount(total)} COD) ➔`;
      } else {
        placeBtn.innerHTML = `🥡 Confirm Pickup Order (${formatBillAmount(total)}) ➔`;
      }
    }
  }

  if (typeof updateCheckoutAuthBanner === 'function') {
    updateCheckoutAuthBanner();
  }

  // Items list
  renderCartItems();

  // Update all card buttons and in-card steppers across active menu grids
  const combinedItems = getAllCombinedMenuItems();
  document.querySelectorAll('.menu-card').forEach(card => {
    const actionWrap = card.querySelector('.menu-card-action-wrap');
    const itemId = card.dataset.id || card.querySelector('[data-id]')?.dataset?.id;
    if (!itemId) return;
    const cartItem = cart.find(c => String(c.id) === String(itemId));
    const qty = cartItem ? cartItem.qty : 0;
    const mItem = combinedItems.find(m => String(m.id) === String(itemId));
    const isAvail = mItem ? mItem.available !== false : (card.dataset.available !== 'false');
    if (actionWrap) {
      renderCardActionButton(actionWrap, itemId, qty, isAvail);
    }
  });
  renderChefsCravingsStrip();
}

function renderCartItems() {
  const container = document.getElementById('cart-items');
  // Clear existing item rows
  const existingRows = container.querySelectorAll('.cart-row');
  existingRows.forEach(r => r.remove());

  cart.forEach(item => {
    const el = document.createElement('div');
    el.className = 'cart-row flex items-center justify-between gap-3 p-3 rounded-2xl bg-slate-50/80 border border-slate-100 shadow-sm';
    el.innerHTML = `
      <div class="flex items-center gap-2.5 flex-1 min-w-0">
        <span class="text-sm font-bold truncate text-slate-800">${item.name}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <div class="flex items-center gap-1 bg-white rounded-lg border border-slate-200 p-0.5 shadow-xs">
          <button class="qty-btn-minus w-6 h-6 flex items-center justify-center text-xs font-bold text-slate-600 hover:bg-slate-100 rounded" data-id="${item.id}">−</button>
          <span class="text-xs font-bold w-5 text-center text-slate-800">${item.qty}</span>
          <button class="qty-btn-plus w-6 h-6 flex items-center justify-center text-xs font-bold text-slate-600 hover:bg-slate-100 rounded" data-id="${item.id}">+</button>
        </div>
        <span class="text-xs font-bold text-slate-800 w-14 text-right">₹${item.price * item.qty}</span>
        <button class="cart-remove-btn text-slate-400 hover:text-red-500 p-1 transition-colors" data-id="${item.id}" aria-label="Remove item">
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>
    `;

    el.querySelector('.qty-btn-minus').addEventListener('click', () => updateQty(item.id, -1));
    el.querySelector('.qty-btn-plus').addEventListener('click', () => updateQty(item.id, 1));
    el.querySelector('.cart-remove-btn').addEventListener('click', () => removeFromCart(item.id));

    container.appendChild(el);
  });
}

function animateBadge() {
  const badge = document.getElementById('cart-badge');
  if (!badge) return;
  badge.classList.remove('anim-pop');
  void badge.offsetWidth;
  badge.classList.add('anim-pop');
}

// Build WhatsApp order message
function buildOrderMessage() {
  const billing = getCartBillingDetails();
  const subtotal = billing.subtotal;
  const delivery = billing.cleanDeliveryFee;
  const taxes = billing.totalGst;
  const roundOff = billing.roundOff;
  const total = billing.grandTotal;

  let msg = '🛒 *NEW ORDER — LIMRA Restaurant*\n';
  msg += '═══════════════════════\n\n';

  cart.forEach(item => {
    msg += `• *${item.name}* x ${item.qty} = ₹${(item.price * item.qty).toFixed(2)}\n`;
  });

  msg += '\n═══════════════════════\n';
  msg += `*Subtotal:* ₹${subtotal.toFixed(2)}\n`;

  if (appliedCoupon) {
    const discAmt = billing.discountAmt;
    msg += `*Discount (${appliedCoupon.code} - ${appliedCoupon.discount_pct}%):* -₹${discAmt.toFixed(2)}\n`;
  }

  if (isDelivery) {
    msg += `*Delivery Fee:* ₹${delivery.toFixed(2)}\n`;
  }
  msg += `*Taxes (5% GST Incl.):* ₹${taxes.toFixed(2)}\n`;
  if (roundOff !== 0) {
    msg += `*Round Off:* -₹${Math.abs(roundOff).toFixed(2)}\n`;
  }
  msg += `*Grand Total:* ${formatBillAmount(total)}\n`;
  if (isDelivery) {
    const address = document.getElementById('order-address')?.value.trim();
    if (address) msg += `\n📍 *Deliver to:* ${address}`;
  } else {
    msg += ` (Self Pickup — Free)`;
  }
  msg += '\n\nPlease confirm my order. Thank you! 🙏';
  return encodeURIComponent(msg);
}

// ═══════════════════════════════════════
// RENDER MENU CARDS (Premium Swiggy/Zomato Style)
// ═══════════════════════════════════════
function createMenuCard(item) {
  const imgSrc = item.image || categoryImages[item.category] || '/images/food_biryani.png';
  const card = document.createElement('article');
  card.className = 'menu-card';
  card.dataset.category = item.category;
  card.dataset.id = item.id;
  card.dataset.available = item.available !== false ? 'true' : 'false';
  card.setAttribute('role', 'listitem');

  const isAvailable = item.available !== false;
  if (!isAvailable) {
    card.classList.add('menu-card-sold-out');
  }

  // Badges
  const isCombo = item.isCombo || item.category === 'combo' || (typeof item.id === 'string' && item.id.startsWith('combo-'));
  const discountBadge = item.discount
    ? `<span class="card-discount-badge">${item.discount}% OFF</span>`
    : '';
  const bestsellerRibbon = isCombo
    ? `<span class="bestseller-ribbon" style="background:linear-gradient(135deg, #c8860a, #a16207); color:#ffffff; font-weight:800;">🍱 Combo Pack</span>`
    : (item.featured ? `<span class="bestseller-ribbon" style="background:linear-gradient(135deg, #1c1917, #3e2712); color:#fde68a; border:1px solid rgba(200,134,10,0.45); font-weight:800;">⭐ Bestseller</span>` : '');

  const soldOutOverlay = !isAvailable
    ? `<div class="absolute inset-0 z-10 flex items-center justify-center bg-stone-950/55 backdrop-blur-[1px]">
         <span class="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-white/95 text-red-700 border border-red-200 shadow-sm">
           Currently Unavailable
         </span>
       </div>`
    : '';

  // Crisp FSSAI Veg/Non-Veg indicator
  const isVeg = item.veg === true || item.type === 'veg';
  const vegDot = isCombo
    ? `<span class="text-sm mr-1 shrink-0" title="Combo Meal">🍱</span>`
    : `<span class="food-type-icon ${isVeg ? 'veg' : 'non-veg'} inline-flex items-center justify-center w-4 h-4 rounded-[4px] border-2 shrink-0 mt-0.5 mr-1" style="border-color:${isVeg ? '#15803d' : '#dc2626'}; background:#ffffff;" title="${isVeg ? 'Pure Veg (FSSAI)' : 'Non-Veg (FSSAI)'}" aria-label="${isVeg ? 'Vegetarian' : 'Non-Vegetarian'}"><span class="w-2 h-2 rounded-full" style="background:${isVeg ? '#15803d' : '#dc2626'};"></span></span>`;

  // Price display
  const mrpLine = item.mrp && parseFloat(item.mrp) > parseFloat(item.price)
    ? `<span class="menu-card-price-old" style="font-variant-numeric:tabular-nums">₹${item.mrp}</span>`
    : '';

  card.innerHTML = `
    <div class="menu-card-img-wrap relative overflow-hidden">
      <div class="w-full bg-neutral-100 animate-pulse" style="aspect-ratio:4/3;border-radius:0">
        <img src="${imgSrc}" alt="${item.name} — LIMRA Restaurant" class="card-img ${!isAvailable ? 'grayscale opacity-75' : ''}" loading="lazy" width="400" height="300"
          onload="this.parentElement.classList.remove('animate-pulse','bg-neutral-100')" onerror="this.src='/images/food_biryani.png'; this.parentElement.classList.remove('animate-pulse','bg-neutral-100');" />
      </div>
      ${soldOutOverlay}
      ${bestsellerRibbon}
      ${discountBadge}
    </div>
    <div class="menu-card-body">
      <div class="flex items-start gap-1">
        ${vegDot}
        <h3 class="menu-card-name flex-1">${item.name}</h3>
      </div>
      ${item.description ? `<p class="menu-card-desc">${item.description}</p>` : ''}
      <div class="menu-card-footer">
        <div class="flex items-baseline flex-wrap gap-1">
          <span class="menu-card-price" style="font-variant-numeric:tabular-nums">₹${item.price}</span>
          ${mrpLine}
        </div>
        <div class="menu-card-action-wrap"></div>
      </div>
    </div>
  `;

  const actionWrap = card.querySelector('.menu-card-action-wrap');
  const cartItem = cart.find(c => String(c.id) === String(item.id));
  const currentQty = cartItem ? cartItem.qty : 0;
  renderCardActionButton(actionWrap, item.id, currentQty, isAvailable);

  card.style.cursor = 'pointer';
  card.addEventListener('click', (e) => {
    if (e.target.closest('.card-stepper-btn') || e.target.closest('.add-btn') || e.target.closest('.menu-card-action-wrap')) return;
    openProductDetailModal(item.id);
  });

  return card;
}

// Category aliases to support group categories, story bubbles, and legacy names
export const categoryAliases = {
  // Combos & Deals
  'combo': ['combo'],
  'combos': ['combo'],
  'deals': ['combo'],

  // Tandoor & Kabab
  'tandoori': ['tandoor-kabab'],
  'tandoor': ['tandoor-kabab'],
  'kababs': ['tandoor-kabab'],
  'kebab': ['tandoor-kabab'],
  'kebabs': ['tandoor-kabab'],
  'tandoor-kabab': ['tandoor-kabab'],
  
  // Chinese & Noodles
  'chinese': ['chinese-veg', 'chinese-nonveg', 'noodles'],
  'chinese-veg': ['chinese-veg'],
  'chinese-nonveg': ['chinese-nonveg'],
  'noodles': ['noodles'],
  'noodle': ['noodles'],
  
  // Fried Rice & Rice
  'rice': ['veg-rice', 'nonveg-rice'],
  'fried-rice': ['veg-rice', 'nonveg-rice'],
  'veg-rice': ['veg-rice'],
  'nonveg-rice': ['nonveg-rice'],
  
  // Curries / Gravies
  'curries': ['veg-curry', 'nonveg-curry'],
  'curry': ['veg-curry', 'nonveg-curry'],
  'gravy': ['veg-curry', 'nonveg-curry'],
  'gravies': ['veg-curry', 'nonveg-curry'],
  'veg-curry': ['veg-curry'],
  'nonveg-curry': ['nonveg-curry'],
  
  // Starters
  'starters': ['veg-starters', 'nonveg-starters'],
  'starter': ['veg-starters', 'nonveg-starters'],
  'veg-starters': ['veg-starters'],
  'nonveg-starters': ['nonveg-starters'],
  
  // Soups
  'soups': ['soup'],
  'soup': ['soup'],
  
  // Breads / Naan & Roti
  'breads': ['bread'],
  'bread': ['bread'],
  'naan': ['bread'],
  'roti': ['bread'],
  
  // Biryani
  'biryani': ['biryani'],
  
  // Thali
  'thali': ['thali'],
  
  // Desserts
  'dessert': ['desserts'],
  'desserts': ['desserts'],
  'sweets': ['desserts'],
  
  // Salads & Papad
  'salads': ['salads'],
  'salad': ['salads'],
  
  // Momos & Chaat
  'momos': ['momos-chaat'],
  'chaat': ['momos-chaat'],
  'momos-chaat': ['momos-chaat'],
  
  // Beverages & Drinks
  'drinks': ['juices', 'lassi', 'milkshakes', 'mocktails', 'beverages'],
  'beverages': ['beverages'],
  'juices': ['juices'],
  'lassi': ['lassi'],
  'milkshakes': ['milkshakes'],
  'mocktails': ['mocktails']
};

function renderMenuGrid(containerId, category = 'all', searchQuery = '') {
  const grid = document.getElementById(containerId);
  if (!grid) return;

  grid.innerHTML = '';
  grid.classList.add('visible');
  grid.setAttribute('aria-busy', 'true');

  const allItems = getAllCombinedMenuItems();
  let filtered = [];
  if (category === 'all') {
    filtered = allItems;
  } else if (category === 'featured') {
    filtered = allItems.filter(m => m.featured === true);
  } else if (category === 'combo') {
    filtered = allItems.filter(m => m.category === 'combo' || m.isCombo);
  } else {
    const matchCats = categoryAliases[category] || [category];
    filtered = allItems.filter(m => matchCats.includes(m.category));
  }

  if (searchQuery && searchQuery.trim()) {
    const q = searchQuery.toLowerCase().trim();
    filtered = filtered.filter(item => 
      (item.name || '').toLowerCase().includes(q) || 
      (item.category || '').toLowerCase().includes(q) ||
      (item.description || '').toLowerCase().includes(q)
    );
  }

  if (filtered.length === 0) {
    grid.innerHTML = '<p class="col-span-full text-center py-12 text-sm" style="color:var(--color-text-muted)">No dishes found in this category.</p>';
    grid.setAttribute('aria-busy', 'false');
    return;
  }

  filtered.forEach((item, index) => {
    const card = createMenuCard(item);
    card.classList.add('reveal');
    card.style.transitionDelay = `${Math.min(index * 35, 350)}ms`;
    grid.appendChild(card);
  });

  grid.setAttribute('aria-busy', 'false');
  observeRevealElements(grid);
  updateCartUI();
}

// ═══════════════════════════════════════
// MENU & ORDER FILTER TABS
// ═══════════════════════════════════════
function syncTabActiveState(activeCategory) {
  const matchCats = categoryAliases[activeCategory] || [activeCategory];
  let matched = false;

  document.querySelectorAll('.tab-btn').forEach(t => {
    const tabCat = t.dataset.category;
    let isActive = false;
    if (tabCat === activeCategory) {
      isActive = true;
    } else if (activeCategory === 'all' && tabCat === 'all') {
      isActive = true;
    } else if (activeCategory === 'featured' && tabCat === 'featured') {
      isActive = true;
    } else if (matchCats.includes(tabCat) && !matched) {
      isActive = true;
      matched = true;
    }
    t.classList.toggle('active', isActive);
    t.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });

  // Scroll active tab into view horizontally inside category scroll container
  const activeTab = document.querySelector('[data-tab-bar="order"] .tab-btn.active');
  if (activeTab) {
    activeTab.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
}

function buildCategoryTabButtons() {
  const tabsHtml = [
    '<button type="button" class="tab-btn" data-category="featured">⭐ Specials</button>',
    '<button type="button" class="tab-btn active" data-category="all">All</button>',
    ...categoryTabOrder.map(cat => {
      const emoji = categoryEmojis[cat] || '';
      const label = categoryLabels[cat] || cat;
      return `<button type="button" class="tab-btn" data-category="${cat}">${emoji} ${label}</button>`;
    }),
  ].join('');

  document.querySelectorAll('[data-tab-bar]').forEach(bar => {
    bar.innerHTML = tabsHtml;
  });
}

function initMenuTabs() {
  buildCategoryTabButtons();
  document.querySelectorAll('.tab-btn').forEach(tab => {
    tab.setAttribute('aria-pressed', tab.classList.contains('active') ? 'true' : 'false');
    tab.addEventListener('click', () => {
      const cat = tab.dataset.category;
      currentMenuCategory = cat;
      syncTabActiveState(cat);
      
      const foodSearchInput = document.getElementById('food-search-input');
      const query = foodSearchInput ? foodSearchInput.value : '';
      
      renderMenuGrid('menu-grid', cat, query);
      renderMenuGrid('order-grid', cat, query);
    });
  });

  // Story bubble category quick filters
  document.querySelectorAll('[data-story-cat]').forEach(bubble => {
    bubble.addEventListener('click', (e) => {
      const cat = bubble.dataset.storyCat;
      if (!cat) return;
      currentMenuCategory = cat;

      // Clear search so category dishes are fully shown
      const foodSearchInput = document.getElementById('food-search-input');
      if (foodSearchInput) foodSearchInput.value = '';
      const clearBtn = document.getElementById('btn-clear-food-search');
      if (clearBtn) clearBtn.style.display = 'none';
      const dropdown = document.getElementById('search-dropdown');
      if (dropdown) dropdown.classList.remove('visible');

      syncTabActiveState(cat);
      renderMenuGrid('menu-grid', cat);
      renderMenuGrid('order-grid', cat);

      const orderSection = document.getElementById('order');
      if (orderSection) {
        orderSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });

  // Promo slide category CTAs
  document.querySelectorAll('[data-promo-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.promoCat;
      if (!cat) return;
      currentMenuCategory = cat;

      const foodSearchInput = document.getElementById('food-search-input');
      if (foodSearchInput) foodSearchInput.value = '';
      const clearBtn = document.getElementById('btn-clear-food-search');
      if (clearBtn) clearBtn.style.display = 'none';

      syncTabActiveState(cat);
      renderMenuGrid('menu-grid', cat);
      renderMenuGrid('order-grid', cat);

      const orderSection = document.getElementById('order');
      if (orderSection) {
        orderSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });
}


// ═══════════════════════════════════════
// CART DRAWER
// ═══════════════════════════════════════
let openAuthDrawer = null;
let closeAuthDrawer = null;

function updateCheckoutAuthBanner() {
  const banner = document.getElementById('checkout-auth-banner');
  const authText = document.getElementById('checkout-auth-text');
  const loginBtn = document.getElementById('checkout-drawer-login-btn');
  if (!banner) return;

  if (currentUser) {
    banner.className = 'text-[11px] rounded-xl p-2.5 flex items-center justify-between border bg-emerald-50/80 border-emerald-200 text-emerald-900';
    if (authText) {
      const uName = userProfile?.name || currentUser.name || 'Valued Guest';
      authText.innerHTML = `👤 Logged in: <strong class="text-slate-900">${escapeHtml(uName)}</strong> <span class="hidden sm:inline text-emerald-600 font-semibold">• Address auto-saved</span>`;
    }
    if (loginBtn) {
      loginBtn.textContent = 'Profile Info';
      loginBtn.className = 'text-[10px] font-bold text-emerald-800 bg-white border border-emerald-300 px-2 py-0.5 rounded-lg hover:bg-emerald-50 transition-colors';
      loginBtn.onclick = (e) => {
        e.preventDefault();
        closeCart();
        if (typeof openAuthDrawer === 'function') openAuthDrawer();
        const tabProfile = document.getElementById('auth-tab-profile');
        tabProfile?.click();
      };
    }
  } else {
    banner.className = 'text-[11px] rounded-xl p-2.5 flex items-center justify-between border bg-slate-50 border-slate-200 text-slate-600';
    if (authText) {
      authText.textContent = 'Ordering as Guest';
    }
    if (loginBtn) {
      loginBtn.textContent = 'Log In / Sign Up';
      loginBtn.className = 'text-[10px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2 py-0.5 rounded-lg transition-colors';
      loginBtn.onclick = (e) => {
        e.preventDefault();
        closeCart();
        if (typeof openAuthDrawer === 'function') openAuthDrawer();
      };
    }
  }
}

function openCart() {
  const drawer = document.getElementById('cart-drawer');
  const overlay = document.getElementById('cart-overlay');
  drawer.classList.remove('closed');
  drawer.classList.add('open');
  overlay.classList.remove('hidden');
  setTimeout(() => overlay.classList.add('opacity-100'), 10);
  document.body.style.overflow = 'hidden';

  updateCheckoutAuthBanner();
  refreshStoreOnlineStatus();

  const hydrateVerifiedCoordsIntoCheckout = (loc) => {
    if (!loc || typeof loc !== 'object') return false;
    const validGps = parseValidGpsPair(loc.latitude, loc.longitude);
    if (!validGps) return false;
    const lat = validGps.latitude;
    const lng = validGps.longitude;

    const latEl = document.getElementById('order-latitude');
    const lngEl = document.getElementById('order-longitude');
    const verEl = document.getElementById('order-location-verified');
    const distEl = document.getElementById('order-distance');
    const addrEl = document.getElementById('order-address');
    const landmarkEl = document.getElementById('order-landmark');
    const notesEl = document.getElementById('order-delivery-notes');
    const areaEl = document.getElementById('order-delivery-area');

    if (latEl && !latEl.value) latEl.value = String(lat);
    if (lngEl && !lngEl.value) lngEl.value = String(lng);
    if (verEl) verEl.value = 'true';
    mapSelectedLat = lat;
    mapSelectedLng = lng;

    const computedFee = computeDistanceDeliveryFee({
      latitude: lat,
      longitude: lng,
      subtotal: getCartSubtotal(),
      config: liveDeliveryPricing
    });
    deliveryKm = computedFee.distanceKm;
    if (distEl) distEl.value = deliveryKm.toFixed(1);

    const line = loc.address_line || loc.address || '';
    if (addrEl && !addrEl.value.trim() && line) addrEl.value = line;
    if (landmarkEl && !landmarkEl.value.trim() && loc.landmark) landmarkEl.value = loc.landmark;
    if (notesEl && !notesEl.value.trim() && loc.delivery_notes) notesEl.value = loc.delivery_notes;
    if (areaEl && !areaEl.value && loc.delivery_area) {
      areaEl.value = loc.delivery_area;
      selectedDeliveryArea = loc.delivery_area;
    }
    updateLocationBadge(true);
    return true;
  };

  if (currentUser && userProfile) {
    const nameEl = document.getElementById('order-customer-name');
    const phoneEl = document.getElementById('order-customer-phone');
    const emailEl = document.getElementById('order-customer-email');
    const addrEl = document.getElementById('order-address');
    const landmarkEl = document.getElementById('order-landmark');
    const notesEl = document.getElementById('order-delivery-notes');
    const areaEl = document.getElementById('order-delivery-area');

    if (nameEl && !nameEl.value.trim() && userProfile.name) {
      nameEl.value = userProfile.name;
    }
    if (phoneEl && !phoneEl.value.trim() && userProfile.phone) {
      phoneEl.value = userProfile.phone;
    }
    if (emailEl && !emailEl.value.trim() && userProfile.email) {
      emailEl.value = userProfile.email;
    }

    const book = normalizeAddressBook(userProfile);
    const defaultAddr = book.find((a) => a.is_default) || book[0] || null;
    const hydratedFromDefault = hydrateVerifiedCoordsIntoCheckout(defaultAddr) || hydrateVerifiedCoordsIntoCheckout(userProfile);

    if (!hydratedFromDefault) {
      if (addrEl && !addrEl.value.trim() && userProfile.address) {
        addrEl.value = userProfile.address;
      }
      if (landmarkEl && !landmarkEl.value.trim() && userProfile.landmark) {
        landmarkEl.value = userProfile.landmark;
      }
      if (notesEl && !notesEl.value.trim() && userProfile.delivery_notes) {
        notesEl.value = userProfile.delivery_notes;
      }
      if (areaEl && userProfile.delivery_area) {
        areaEl.value = userProfile.delivery_area;
        selectedDeliveryArea = userProfile.delivery_area;
      }
    }
    updateCartUI();
  } else if (!currentUser) {
    try {
      const activeLocRaw = localStorage.getItem(ACTIVE_LOCATION_STORAGE_KEY);
      if (activeLocRaw) {
        hydrateVerifiedCoordsIntoCheckout(JSON.parse(activeLocRaw));
      }
      const raw = localStorage.getItem('limra-customer-details');
      if (raw) {
        const guestData = JSON.parse(raw);
        const nameEl = document.getElementById('order-customer-name');
        const phoneEl = document.getElementById('order-customer-phone');
        const emailEl = document.getElementById('order-customer-email');
        const addrEl = document.getElementById('order-address');
        const landmarkEl = document.getElementById('order-landmark');
        const areaEl = document.getElementById('order-delivery-area');

        if (nameEl && !nameEl.value.trim() && guestData.name) nameEl.value = guestData.name;
        if (phoneEl && !phoneEl.value.trim() && guestData.phone) phoneEl.value = guestData.phone;
        if (emailEl && !emailEl.value.trim() && guestData.email) emailEl.value = guestData.email;
        const hydratedGuest = hydrateVerifiedCoordsIntoCheckout(guestData);
        if (!hydratedGuest) {
          if (addrEl && !addrEl.value.trim() && guestData.address) addrEl.value = guestData.address;
          if (landmarkEl && !landmarkEl.value.trim() && guestData.landmark) landmarkEl.value = guestData.landmark;
          if (areaEl && (guestData.delivery_area || guestData.selectedDeliveryArea)) {
            const gArea = guestData.delivery_area || guestData.selectedDeliveryArea;
            areaEl.value = gArea;
            selectedDeliveryArea = gArea;
          }
        }
      }
      updateCartUI();
    } catch (e) {}
  }
}

function closeCart() {
  const drawer = document.getElementById('cart-drawer');
  const overlay = document.getElementById('cart-overlay');
  drawer.classList.add('closed');
  drawer.classList.remove('open');
  overlay.classList.remove('opacity-100');
  setTimeout(() => overlay.classList.add('hidden'), 350);
  document.body.style.overflow = '';
}

// ═══════════════════════════════════════
// BOOKING TABS
// ═══════════════════════════════════════
function initBookingTabs() {
  const tabs = document.querySelectorAll('.booking-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => {
        t.classList.remove('active', 'bg-brand-gold', 'text-brand-dark');
        t.classList.add('text-brand-muted');
      });
      tab.classList.add('active', 'bg-brand-gold', 'text-brand-dark');
      tab.classList.remove('text-brand-muted');
      // Hide all panels
      document.querySelectorAll('.booking-panel').forEach(p => p.classList.add('hidden'));
      // Show selected
      document.getElementById(`tab-${tab.dataset.tab}`).classList.remove('hidden');
    });
  });
}

// ═══════════════════════════════════════
// BOOKING FORMS → DATABASE (admin dashboard)
// ═══════════════════════════════════════
const WA_NUMBER = '919739083418';

function submitToWhatsApp(message) {
  const url = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(message)}`;
  window.open(url, '_blank');
}

// ═══════════════════════════════════════
// SUCCESS CONFIRMATION MODAL LOGIC
// ═══════════════════════════════════════
function showSuccessModal({ title, message, emailUrl }) {
  const modal = document.getElementById('success-notification-modal');
  const content = document.getElementById('success-modal-content');
  const titleEl = document.getElementById('success-modal-title');
  const msgEl = document.getElementById('success-modal-msg');
  const emailBtn = document.getElementById('success-modal-email-btn');
  const closeBtn = document.getElementById('success-modal-close-btn');

  if (!modal || !content) return;

  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;

  if (emailBtn) {
    const newEmailBtn = emailBtn.cloneNode(true);
    emailBtn.parentNode.replaceChild(newEmailBtn, emailBtn);
    newEmailBtn.addEventListener('click', () => {
      if (emailUrl) window.open(emailUrl, '_blank');
    });
  }

  if (closeBtn) {
    const newCloseBtn = closeBtn.cloneNode(true);
    closeBtn.parentNode.replaceChild(newCloseBtn, closeBtn);
    newCloseBtn.addEventListener('click', () => closeModal());
  }

  const closeModal = () => {
    modal.classList.add('opacity-0', 'pointer-events-none');
    content.classList.remove('scale-100');
    content.classList.add('scale-95');
  };

  modal.onclick = (e) => {
    if (e.target === modal) closeModal();
  };

  // Show modal
  modal.classList.remove('opacity-0', 'pointer-events-none');
  content.classList.remove('scale-95');
  content.classList.add('scale-100');
}

function buildBookingPayload(type, data, extra = {}) {
  const email = data.email?.trim() || '';
  const emailNote = email ? `[EMAIL: ${email}]` : '';
  const bookingNotes = [data.notes || '', emailNote].filter(Boolean).join(' | ');
  
  return {
    type,
    customer_name: String(data.name || '').trim(),
    customer_phone: String(data.phone || '').trim(),
    booking_date: data.date || null,
    booking_time: data.time || null,
    guests: data.guests ? parseInt(data.guests, 10) : null,
    preference: data.preference || null,
    seat_label: extra.seat || null,
    event_type: data.event || null,
    budget: data.budget || null,
    catering: data.catering || null,
    venue: data.venue || null,
    message: data.message || null,
    notes: bookingNotes || null,
    status: 'pending',
  };
}

function setBookingStatus(form, message, isError = false) {
  const el = form.querySelector('.booking-status-msg');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  el.style.color = isError ? 'var(--color-red-badge)' : 'var(--color-accent)';
  el.style.background = isError ? '#fdecea' : 'var(--color-accent-bg)';
}

function clearBookingStatus(form) {
  const el = form.querySelector('.booking-status-msg');
  if (el) el.classList.add('hidden');
}

async function handleBookingSubmit(form, type, getExtra = () => ({})) {
  clearBookingStatus(form);

  const data = Object.fromEntries(new FormData(form));
  if (!data.name?.trim() || !data.phone?.trim()) {
    setBookingStatus(form, 'Please enter your name and phone number.', true);
    return;
  }
  
  const email = data.email?.trim() || '';
  if (email && !email.includes('@')) {
    setBookingStatus(form, 'Please enter a valid email address.', true);
    return;
  }

  const btn = form.querySelector('.booking-submit-btn') || form.querySelector('button[type="submit"]');
  const originalHtml = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Submitting...';

  try {
    const result = await saveBooking(buildBookingPayload(type, data, getExtra()));
    const ref = result?.booking_number ? `Booking #${result.booking_number}` : 'Booking';
    setBookingStatus(form, `✓ ${ref} received! We will confirm by phone soon.`);

    const extra = getExtra();
    const guests = data.guests || '';
    const date = data.date || '';
    const time = data.time || '';

    // Email (mailto) Link
    const emailSubject = `Booking Confirmed successfully! - SK Arif (${ref})`;
    const emailBody = `Dear Restaurant Management,\n\nI have successfully submitted a booking enquiry on your website.\n\nBooking Details:\n---------------------------------------------\nReference: ${ref}\nName: ${data.name}\nPhone: ${data.phone}\nEmail: ${email}\nType: ${BOOKING_TYPE_LABELS[type] || type}\nDate: ${date || '—'}\nTime: ${time || '—'}\nGuests: ${guests || '—'}${extra.seat ? `\nSelected Table: ${extra.seat}` : ''}\n---------------------------------------------\n\nMy reservation is booked. Please contact me as soon as possible to confirm.\n\nBest regards,\n${data.name}`;
    const emailUrl = `mailto:limrarestaurant99@gmail.com?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`;

    // Show Success Modal
    showSuccessModal({
      title: `${ref} Booked Successfully!`,
      message: `Your booking has been successfully recorded in our system. We look forward to welcoming you to LIMRA Restaurant!`,
      emailUrl
    });

    form.reset();
    if (type === 'table') {
      document.getElementById('seat-selected-msg')?.classList.add('hidden');
      const label = document.getElementById('seat-selected-label');
      if (label) label.textContent = '';
    }

    setTimeout(() => clearBookingStatus(form), 8000);
  } catch (err) {
    console.error('Booking error:', err);
    const detail = err?.message || 'Please try again or call 097390 83418.';
    setBookingStatus(form, `Booking failed: ${detail}`, true);
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

const BOOKING_TYPE_LABELS = {
  table: '🪑 Table',
  party: '🎉 Party',
  wedding: '💍 Wedding',
};

const BOOKING_STATUS_LABELS = {
  pending: 'Pending confirmation',
  confirmed: 'Confirmed',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

function initCustomerBookingLookup() {
  const form = document.getElementById('check-booking-form');
  const resultEl = document.getElementById('customer-bookings-result');
  if (!form || !resultEl) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = new FormData(form).get('phone')?.toString().trim();
    if (!phone) return;

    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Searching...';
    resultEl.classList.remove('hidden');
    resultEl.innerHTML = '<p class="text-sm" style="color:var(--color-text-muted)">Loading...</p>';

    try {
      const list = await getCustomerBookings(phone);
      if (!list.length) {
        resultEl.innerHTML = '<p class="text-sm p-3 rounded-xl" style="background:var(--color-surface); color:var(--color-text-muted)">No bookings found for this number. Submit a new booking above.</p>';
        return;
      }

      resultEl.innerHTML = list.map(b => `
        <div class="p-4 rounded-xl border" style="background:var(--color-white); border-color:var(--color-border)">
          <div class="flex flex-wrap justify-between gap-2 mb-2">
            <span class="font-semibold text-sm">Booking #${escapeHtml(b.booking_number)}</span>
            <span class="text-xs font-bold px-2 py-1 rounded-full" style="background:var(--color-accent-bg); color:var(--color-accent)">${escapeHtml(BOOKING_STATUS_LABELS[b.status] || b.status)}</span>
          </div>
          <p class="text-sm" style="color:var(--color-text-secondary)">${escapeHtml(BOOKING_TYPE_LABELS[b.type] || b.type)} · ${escapeHtml(b.customer_name)}</p>
          <p class="text-xs mt-1" style="color:var(--color-text-muted)">
            ${b.booking_date ? `Date: ${escapeHtml(b.booking_date)}` : ''}${b.booking_time ? ` · ${escapeHtml(b.booking_time)}` : ''}${b.guests ? ` · ${escapeHtml(b.guests)} guests` : ''}${b.seat_label ? ` · Seat ${escapeHtml(b.seat_label)}` : ''}
          </p>
        </div>
      `).join('');
    } catch (err) {
      console.error(err);
      resultEl.innerHTML = `<p class="text-sm" style="color:var(--color-red-badge)">${escapeHtml(err?.message || 'Could not load bookings.')}</p>`;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Check bookings';
    }
  });
}

function initBookingForms() {
  const tableForm = document.getElementById('table-booking-form');
  tableForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const seat = document.getElementById('seat-selected-label')?.textContent || '';
    handleBookingSubmit(tableForm, 'table', () => ({
      seat: seat && seat !== 'Not selected' ? seat : null,
    }));
  });

  const partyForm = document.getElementById('party-booking-form');
  partyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleBookingSubmit(partyForm, 'party');
  });

  const weddingForm = document.getElementById('wedding-booking-form');
  weddingForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleBookingSubmit(weddingForm, 'wedding');
  });
}

// ═══════════════════════════════════════
// TABLE SEAT SELECTION
// ═══════════════════════════════════════
function initSeatSelection() {
  const seats = document.querySelectorAll('.seat');
  let selectedSeat = null;

  seats.forEach(seat => {
    seat.addEventListener('click', () => {
      if (selectedSeat) {
        selectedSeat.classList.remove('ring-2', 'ring-brand-gold', 'scale-110', 'brightness-125');
      }
      if (selectedSeat === seat) {
        selectedSeat = null;
        document.getElementById('seat-selected-msg').classList.add('hidden');
        return;
      }
      selectedSeat = seat;
      seat.classList.add('ring-2', 'ring-brand-gold', 'scale-110');

      const label = seat.dataset.seat;
      const type = label.startsWith('O') ? 'Outdoor' : 'Indoor';
      document.getElementById('seat-selected-label').textContent = `Table ${label} (${type})`;
      document.getElementById('seat-selected-msg').classList.remove('hidden');

      // Update form preference
      const prefSelect = document.querySelector('#table-booking-form select[name="preference"]');
      if (prefSelect) {
        prefSelect.value = type === 'Outdoor' ? 'Outdoor' : 'Indoor';
      }
    });
  });
}

// ═══════════════════════════════════════
// GALLERY FILTER + LIGHTBOX
// ═══════════════════════════════════════
function initGallery() {
  const filters = document.querySelectorAll('.gal-filter');
  const items = document.querySelectorAll('.gallery-item');

  filters.forEach(filter => {
    filter.addEventListener('click', () => {
      filters.forEach(f => f.classList.remove('active'));
      filter.classList.add('active');

      const cat = filter.dataset.filter;
      items.forEach(item => {
        if (cat === 'all' || item.dataset.category === cat) {
          item.style.display = '';
          setTimeout(() => item.style.opacity = '1', 10);
        } else {
          item.style.opacity = '0';
          setTimeout(() => item.style.display = 'none', 300);
        }
      });
    });
  });

  // Lightbox
  const lightbox = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbLabel = document.getElementById('lb-label');
  let galleryItems = Array.from(items);
  let currentIdx = 0;

  function openLightbox(idx) {
    currentIdx = idx;
    const item = galleryItems[idx];
    lbImg.src = item.dataset.src;
    lbLabel.textContent = item.dataset.label;
    lightbox.classList.remove('hidden');
    setTimeout(() => lightbox.classList.add('opacity-100'), 10);
    document.body.style.overflow = 'hidden';
  }

  function closeLightbox() {
    lightbox.classList.remove('opacity-100');
    setTimeout(() => lightbox.classList.add('hidden'), 300);
    document.body.style.overflow = '';
  }

  function showPrev() {
    const visibleItems = galleryItems.filter(i => i.style.display !== 'none');
    const visIdx = visibleItems.indexOf(galleryItems[currentIdx]);
    const prev = visibleItems[(visIdx - 1 + visibleItems.length) % visibleItems.length];
    currentIdx = galleryItems.indexOf(prev);
    lbImg.src = prev.dataset.src;
    lbLabel.textContent = prev.dataset.label;
  }

  function showNext() {
    const visibleItems = galleryItems.filter(i => i.style.display !== 'none');
    const visIdx = visibleItems.indexOf(galleryItems[currentIdx]);
    const next = visibleItems[(visIdx + 1) % visibleItems.length];
    currentIdx = galleryItems.indexOf(next);
    lbImg.src = next.dataset.src;
    lbLabel.textContent = next.dataset.label;
  }

  items.forEach((item, idx) => {
    item.addEventListener('click', () => openLightbox(idx));
  });

  document.getElementById('lb-close').addEventListener('click', closeLightbox);
  document.getElementById('lb-prev').addEventListener('click', showPrev);
  document.getElementById('lb-next').addEventListener('click', showNext);
  lightbox.addEventListener('click', (e) => { if (e.target === lightbox) closeLightbox(); });

  document.addEventListener('keydown', (e) => {
    if (lightbox.classList.contains('hidden')) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft') showPrev();
    if (e.key === 'ArrowRight') showNext();
  });
}

// ═══════════════════════════════════════
// SCROLL ANIMATIONS
// ═══════════════════════════════════════
let revealObserver = null;

function initScrollAnimations() {
  revealObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        revealObserver.unobserve(entry.target);
      }
    });
  }, { threshold: 0.08, rootMargin: '0px 0px -40px 0px' });

  observeRevealElements(document);
}

function observeRevealElements(root) {
  if (!revealObserver || !root) return;
  root.querySelectorAll('.reveal, .reveal-l, .reveal-r').forEach(el => {
    if (el.classList.contains('menu-product-grid')) return;
    if (el.dataset.revealObserved) return;
    el.dataset.revealObserved = '1';
    if (isElementInViewport(el)) {
      el.classList.add('visible');
      return;
    }
    revealObserver.observe(el);
  });
}

function isElementInViewport(el) {
  const rect = el.getBoundingClientRect();
  return rect.top < window.innerHeight && rect.bottom > 0;
}

// ═══════════════════════════════════════
// STICKY HEADER
// ═══════════════════════════════════════
function initHeader() {
  const header = document.getElementById('site-header');
  const navLinks = document.querySelectorAll('.nav-link');
  const sections = ['home', 'about', 'menu', 'order', 'booking', 'gallery', 'visit'];

  window.addEventListener('scroll', () => {
    // Scroll effect
    if (window.scrollY > 50) {
      header.classList.add('header-scrolled');
    } else {
      header.classList.remove('header-scrolled');
    }

    // Active nav
    let current = 'home';
    sections.forEach(id => {
      const section = document.getElementById(id);
      if (section && window.scrollY >= section.offsetTop - 120) {
        current = id;
      }
    });
    navLinks.forEach(link => {
      link.classList.remove('active');
      if (link.getAttribute('href') === `#${current}`) {
        link.classList.add('active');
      }
    });

    // Back to top
    const btt = document.getElementById('back-to-top');
    if (window.scrollY > 400) {
      btt.classList.remove('opacity-0', 'pointer-events-none');
      btt.classList.add('opacity-100');
    } else {
      btt.classList.add('opacity-0', 'pointer-events-none');
      btt.classList.remove('opacity-100');
    }
  });
}

// ═══════════════════════════════════════
// MOBILE NAV
// ═══════════════════════════════════════
function initMobileNav() {
  const btn = document.getElementById('hamburger-btn');
  const nav = document.getElementById('mobile-nav');
  let open = false;

  btn.addEventListener('click', () => {
    open = !open;
    nav.classList.toggle('hidden', !open);
    const b1 = document.getElementById('hb1');
    const b2 = document.getElementById('hb2');
    const b3 = document.getElementById('hb3');
    if (open) {
      b1.style.transform = 'rotate(45deg) translate(4px, 5px)';
      b2.style.opacity = '0';
      b3.style.transform = 'rotate(-45deg) translate(4px, -5px)';
    } else {
      b1.style.transform = ''; b2.style.opacity = '1'; b3.style.transform = '';
    }
  });

  document.querySelectorAll('.mobile-nav-link').forEach(link => {
    link.addEventListener('click', () => {
      open = false;
      nav.classList.add('hidden');
      const b1 = document.getElementById('hb1');
      const b2 = document.getElementById('hb2');
      const b3 = document.getElementById('hb3');
      b1.style.transform = ''; b2.style.opacity = '1'; b3.style.transform = '';
    });
  });
}

// ═══════════════════════════════════════
// SMOOTH SCROLL FOR ANCHOR LINKS
// ═══════════════════════════════════════
function initSmoothScroll() {
  document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function(e) {
      const href = this.getAttribute('href');
      if (href === '#') return;
      const target = document.querySelector(href);
      if (target) {
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });
}

// ═══════════════════════════════════════
// BACK TO TOP
// ═══════════════════════════════════════
function initBackToTop() {
  const btn = document.getElementById('back-to-top');
  if (btn) {
    btn.addEventListener('click', () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
}

// ═══════════════════════════════════════
// NATIVE APP BOTTOM NAVIGATION DOCK & SYNC
// ═══════════════════════════════════════
function initBottomNav() {
  const navTabs = document.querySelectorAll('.bottom-nav-tab');
  const floatingCart = document.getElementById('floating-cart-bar');
  const bottomCartBtn = document.getElementById('bottom-nav-cart-btn');

  if (floatingCart) {
    floatingCart.addEventListener('click', () => openCart());
  }
  if (bottomCartBtn) {
    bottomCartBtn.addEventListener('click', (e) => {
      e.preventDefault();
      openCart();
    });
  }

  // Active section tracking on scroll
  const sections = ['home', 'order', 'booking', 'social-hub', 'gallery', 'about', 'visit'];
  const sectionEls = sections.map(id => document.getElementById(id)).filter(Boolean);

  if ('IntersectionObserver' in window && sectionEls.length > 0) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const id = entry.target.id;
          const activeTarget = (id === 'menu') ? 'order' : id;
          
          // Update Bottom Nav Active State
          navTabs.forEach(tab => {
            if (tab.dataset.target) {
              tab.classList.toggle('active', tab.dataset.target === activeTarget);
            }
          });

          // Update Desktop Top Nav Active State
          document.querySelectorAll('#site-header nav a.nav-link').forEach(link => {
            const href = link.getAttribute('href')?.replace('#', '');
            link.classList.toggle('active', href === activeTarget || href === id);
          });
        }
      });
    }, { threshold: 0.2, rootMargin: '-10% 0px -40% 0px' });

    sectionEls.forEach(el => observer.observe(el));
  }
}

// ═══════════════════════════════════════
// PROMO CAROUSEL
// ═══════════════════════════════════════
function initPromoCarousel() {
  const track = document.getElementById('promo-track');
  const dots = document.querySelectorAll('#promo-dots .promo-dot');
  const slides = document.querySelectorAll('#promo-track .promo-slide');
  const prevBtn = document.getElementById('promo-prev');
  const nextBtn = document.getElementById('promo-next');
  if (!track || slides.length === 0) return;

  let current = 0;
  let autoTimer = null;
  let touchStartX = 0;
  let isAnimating = false;

  const goTo = (idx) => {
    if (isAnimating) return;
    isAnimating = true;
    slides[current].classList.remove('active');
    current = (idx + slides.length) % slides.length;
    slides[current].classList.add('active');
    track.style.transform = `translateX(-${current * 100}%)`;
    dots.forEach((d, i) => d.classList.toggle('active', i === current));
    setTimeout(() => { isAnimating = false; }, 460);
  };

  const startAuto = () => {
    autoTimer = setInterval(() => goTo(current + 1), 4200);
  };
  const stopAuto = () => clearInterval(autoTimer);

  if (prevBtn) prevBtn.addEventListener('click', () => { stopAuto(); goTo(current - 1); startAuto(); });
  if (nextBtn) nextBtn.addEventListener('click', () => { stopAuto(); goTo(current + 1); startAuto(); });

  dots.forEach(dot => {
    dot.addEventListener('click', () => {
      const idx = parseInt(dot.dataset.idx, 10);
      stopAuto(); goTo(idx); startAuto();
    });
  });

  // Touch/swipe support
  track.addEventListener('touchstart', (e) => { touchStartX = e.touches[0].clientX; stopAuto(); }, { passive: true });
  track.addEventListener('touchend', (e) => {
    const diff = touchStartX - e.changedTouches[0].clientX;
    if (Math.abs(diff) > 40) goTo(diff > 0 ? current + 1 : current - 1);
    startAuto();
  });

  // Pause when off-screen
  if ('IntersectionObserver' in window) {
    const carousel = document.getElementById('promo-carousel');
    if (carousel) {
      const obs = new IntersectionObserver(([entry]) => {
        entry.isIntersecting ? startAuto() : stopAuto();
      }, { threshold: 0.3 });
      obs.observe(carousel);
    }
  } else {
    startAuto();
  }
}

// ═══════════════════════════════════════
// ZOMATO-STYLE LIVE SEARCH DROPDOWN
// ═══════════════════════════════════════
function initSearchDropdown() {
  const input = document.getElementById('food-search-input');
  const clearBtn = document.getElementById('btn-clear-food-search');
  const dropdown = document.getElementById('search-dropdown');
  if (!input || !dropdown) return;

  let debounceTimer = null;
  const { categoryLabels: catLabels } = { categoryLabels: window._catLabels || {} };

  const renderDropdown = (query) => {
    query = query.trim().toLowerCase();
    dropdown.innerHTML = '';
    if (!query || query.length < 2) {
      dropdown.classList.remove('visible');
      return;
    }
    const allCombined = getAllCombinedMenuItems();
    const results = allCombined.filter(item =>
      (item.name.toLowerCase().includes(query) ||
       (item.description || '').toLowerCase().includes(query) ||
       (item.category || '').toLowerCase().includes(query))
    ).slice(0, 10);

    if (results.length === 0) {
      dropdown.innerHTML = `<div class="search-no-results">😔 No dishes found for "<strong>${query}</strong>"</div>`;
    } else {
      results.forEach(item => {
        const imgSrc = item.image || categoryImages[item.category] || '/images/food_biryani.png';
        const cartItem = cart.find(c => String(c.id) === String(item.id));
        const inCart = cartItem && cartItem.qty > 0;
        const isSoldOut = item.available === false;
        const row = document.createElement('div');
        row.className = 'search-result-row';
        row.setAttribute('role', 'option');
        row.innerHTML = `
          <img src="${imgSrc}" alt="${item.name}" class="search-result-img" loading="lazy" />
          <div class="search-result-info">
            <div class="search-result-name">${item.name}</div>
            <div class="search-result-cat">${item.category || ''}</div>
          </div>
          <span class="search-result-price">₹${item.price}</span>
          <button class="search-result-add" data-id="${item.id}" ${isSoldOut ? 'disabled style="background:#e2e8f0; color:#94a3b8; border:none; cursor:not-allowed;"' : ''}>
            ${isSoldOut ? 'Sold Out' : (inCart ? `In Cart (${cartItem.qty})` : '+ Add')}
          </button>
        `;
        const addBtn = row.querySelector('.search-result-add');
        if (!isSoldOut) {
          addBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            addToCart(item.id);
            const updated = cart.find(c => String(c.id) === String(item.id));
            addBtn.textContent = `In Cart (${updated?.qty || 1})`;
            addBtn.style.background = 'var(--color-accent)';
            addBtn.style.color = '#fff';
          });
        }
        row.addEventListener('click', () => {
          dropdown.classList.remove('visible');
          input.value = '';
          if (clearBtn) clearBtn.style.display = 'none';
          openProductDetailModal(item.id);
        });
        dropdown.appendChild(row);
      });
    }
    dropdown.classList.add('visible');
  };

  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const val = input.value;
    if (clearBtn) clearBtn.style.display = val ? 'flex' : 'none';
    // Also update the main menu grid filter
    renderMenuGrid('order-grid', currentMenuCategory, val);
    debounceTimer = setTimeout(() => renderDropdown(val), 180);
  });

  clearBtn && clearBtn.addEventListener('click', () => {
    input.value = '';
    clearBtn.style.display = 'none';
    dropdown.classList.remove('visible');
    renderMenuGrid('order-grid', currentMenuCategory, '');
    input.focus();
  });

  // Close dropdown on outside click
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.zomato-search-wrap')) {
      dropdown.classList.remove('visible');
    }
  });

  input.addEventListener('focus', () => {
    if (input.value.trim().length >= 2) dropdown.classList.add('visible');
  });
}

// ═══════════════════════════════════════
// STICKY CATEGORY TAB BAR
// ═══════════════════════════════════════
function initStickyTabBar() {
  const bar = document.getElementById('sticky-cat-bar');
  if (!bar) return;
  const observer = new IntersectionObserver(
    ([entry]) => bar.classList.toggle('stuck', !entry.isIntersecting),
    { rootMargin: `-${56}px 0px 0px 0px`, threshold: 0 }
  );
  // Observe a sentinel above the bar (the order section heading)
  const orderSection = document.getElementById('order');
  if (orderSection) observer.observe(orderSection);
}

// ═══════════════════════════════════════
// PAYMENT TILE SELECTOR
// ═══════════════════════════════════════
function initPaymentTiles() {
  const codTile = document.getElementById('pay-tile-cod');
  const onlineTile = document.getElementById('pay-tile-online');
  if (!codTile || !onlineTile) return;

  const selectTile = (selectedTile, otherTile, radioVal) => {
    selectedTile.classList.add('selected');
    otherTile.classList.remove('selected');
    const radio = selectedTile.querySelector('input[type="radio"]');
    if (radio) radio.checked = true;
    const otherRadio = otherTile.querySelector('input[type="radio"]');
    if (otherRadio) otherRadio.checked = false;
    updateCartUI();
  };

  codTile.addEventListener('click', () => selectTile(codTile, onlineTile, 'cod'));
  onlineTile.addEventListener('click', () => selectTile(onlineTile, codTile, 'online'));
}

// ═══════════════════════════════════════
// INIT
// ═══════════════════════════════════════
function initSearchableDeliveryArea() {
  const select = document.getElementById('order-delivery-area');
  if (!select) return;

  // Hide the native select
  select.style.display = 'none';

  // Check if our custom dropdown wrapper already exists (to avoid duplicate insertion on hot reloads)
  let wrapper = document.getElementById('searchable-delivery-area-wrapper');
  if (wrapper) {
    wrapper.remove();
  }

  wrapper = document.createElement('div');
  wrapper.id = 'searchable-delivery-area-wrapper';
  wrapper.className = 'relative w-full';

  // Trigger button/bar
  const trigger = document.createElement('div');
  trigger.className = 'cart-input flex items-center justify-between cursor-pointer py-2.5 px-3 bg-white border border-slate-200 rounded-xl text-slate-800 text-xs font-semibold shadow-sm transition-all duration-200 hover:border-slate-300';
  trigger.innerHTML = `
    <span id="searchable-area-trigger-label" class="truncate">-- Select Area / Village --</span>
    <svg class="w-3.5 h-3.5 text-slate-400 transition-transform duration-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg>
  `;

  // Dropdown panel
  const dropdown = document.createElement('div');
  dropdown.className = 'absolute left-0 right-0 mt-1.5 p-2 bg-white border border-slate-100 rounded-2xl shadow-xl z-50 hidden transition-all duration-200 scale-95 opacity-0';
  dropdown.style.transformOrigin = 'top';

  // Search input
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = '🔍 Search place name...';
  searchInput.className = 'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:outline-none focus:border-slate-300 mb-2';

  // Options list container
  const optionsList = document.createElement('div');
  optionsList.className = 'max-h-48 overflow-y-auto space-y-0.5';

  dropdown.appendChild(searchInput);
  dropdown.appendChild(optionsList);
  wrapper.appendChild(trigger);
  wrapper.appendChild(dropdown);

  // Insert wrapper right after the native select
  select.parentNode.insertBefore(wrapper, select.nextSibling);

  // Toggle dropdown state
  let isOpen = false;
  function openDropdown() {
    isOpen = true;
    dropdown.classList.remove('hidden');
    // Force reflow
    dropdown.offsetHeight;
    dropdown.classList.remove('scale-95', 'opacity-0');
    dropdown.classList.add('scale-100', 'opacity-100');
    const arrowSvg = trigger.querySelector('svg');
    if (arrowSvg) arrowSvg.style.transform = 'rotate(180deg)';
    searchInput.focus();
  }

  function closeDropdown() {
    isOpen = false;
    dropdown.classList.remove('scale-100', 'opacity-100');
    dropdown.classList.add('scale-95', 'opacity-0');
    const arrowSvg = trigger.querySelector('svg');
    if (arrowSvg) arrowSvg.style.transform = 'rotate(0deg)';
    setTimeout(() => {
      if (!isOpen) dropdown.classList.add('hidden');
    }, 200);
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isOpen) closeDropdown();
    else openDropdown();
  });

  document.addEventListener('click', (e) => {
    if (!wrapper.contains(e.target)) {
      closeDropdown();
    }
  });

  // Re-populate options based on search query
  function populateOptions(filter = '') {
    const options = Array.from(select.options);
    optionsList.innerHTML = '';

    const matching = options.filter(opt => {
      if (!opt.value) return filter === ''; // Always show first option only when empty filter
      return opt.text.toLowerCase().includes(filter.toLowerCase());
    });

    if (matching.length === 0) {
      optionsList.innerHTML = `<div class="text-center py-3 text-[11px] text-slate-400 font-medium">No places match search</div>`;
      return;
    }

    matching.forEach(opt => {
      const optEl = document.createElement('div');
      optEl.className = 'px-3 py-2 text-xs font-semibold rounded-lg cursor-pointer transition-colors duration-150 hover:bg-slate-50 text-slate-700';
      if (opt.value === select.value) {
        optEl.className += ' bg-emerald-50 text-emerald-600 hover:bg-emerald-50';
      }
      optEl.textContent = opt.text;
      optEl.addEventListener('click', () => {
        select.value = opt.value;
        const label = document.getElementById('searchable-area-trigger-label');
        if (label) label.textContent = opt.text;
        
        // Trigger select change event to fire native listener
        select.dispatchEvent(new Event('change'));
        closeDropdown();
      });
      optionsList.appendChild(optEl);
    });
  }

  searchInput.addEventListener('input', () => {
    populateOptions(searchInput.value);
  });

  // Observe select value changes from outside (e.g. prefill from address book)
  const observer = new MutationObserver(() => {
    const selectedOpt = select.options[select.selectedIndex];
    const label = document.getElementById('searchable-area-trigger-label');
    if (label && selectedOpt) {
      label.textContent = selectedOpt.text;
    }
  });
  observer.observe(select, { attributes: true, childList: true, characterData: true, subtree: true });
  
  // Also track value property programmatic writes (guard against re-definition on reload)
  if (!select.dataset.valueHooked) {
    select.dataset.valueHooked = 'true';
    const nativeDescriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    Object.defineProperty(select, 'value', {
      configurable: true,
      set: function(val) {
        nativeDescriptor.set.call(this, val);
        const selectedOpt = this.options[this.selectedIndex];
        const label = document.getElementById('searchable-area-trigger-label');
        if (label && selectedOpt) {
          label.textContent = selectedOpt.text;
        }
      },
      get: function() {
        return nativeDescriptor.get.call(this);
      }
    });
  }

  // Initial populate
  populateOptions();
}

let databaseDeliveryAreas = [];

async function loadDeliveryAreas() {
  try {
    const data = await getDeliveryAreas();
    if (data && data.length > 0) {
      databaseDeliveryAreas = data;
      
      // Update AREA_DELIVERY_CHARGES dynamically
      data.forEach(item => {
        AREA_DELIVERY_CHARGES[item.name.toLowerCase()] = Number(item.delivery_fee ?? item.charge ?? 0);
      });
      
      // Update index.html dropdown options while preserving any active/cached selection
      const select = document.getElementById('order-delivery-area');
      if (select) {
        const curOrderVal = select.value || selectedDeliveryArea || '';
        select.innerHTML = '<option value="">-- Select Area / Village --</option>' + 
          data.map(item => `<option value="${item.name.toLowerCase()}">${item.name} (₹${item.delivery_fee ?? item.charge} Delivery)</option>`).join('') +
          '<option value="custom">Other / Custom Location (₹10/km)</option>';
        
        // Initialize custom searchable select wrapper
        initSearchableDeliveryArea();
        if (curOrderVal) {
          select.value = curOrderVal;
        }
      }

      // Also update profile-delivery-area dropdown options
      const profileSelect = document.getElementById('profile-delivery-area');
      if (profileSelect) {
        const curVal = profileSelect.value || userProfile?.delivery_area || selectedDeliveryArea || '';
        profileSelect.innerHTML = '<option value="">-- Select Your Delivery Area --</option>' + 
          data.map(item => `<option value="${item.name.toLowerCase()}">${item.name} (₹${item.delivery_fee ?? item.charge} Delivery)</option>`).join('') +
          '<option value="custom">Other / Custom Location (₹10/km)</option>';
        if (curVal) {
          profileSelect.value = curVal;
          updateProfileDeliveryFeeDisplay(curVal);
        }
      }

      updateHeaderLocationDisplay();
      if (typeof renderBlinkitLocationModalLists === 'function') {
        renderBlinkitLocationModalLists();
      }
      updateCartUI();
    }
  } catch (err) {
    console.warn('[Website] Failed to load delivery areas from database:', err);
  }
}

let activeMenuOverrides = [];

// Ultra-fast LocalStorage cache with 10-minute TTL to drastically cut Supabase egress
function getFastCache(key, ttlMs = 600000) {
  try {
    const raw = localStorage.getItem(`limra_fast_${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Date.now() - parsed.t < ttlMs) return parsed.d;
  } catch (e) {}
  return null;
}

function setFastCache(key, data) {
  try {
    localStorage.setItem(`limra_fast_${key}`, JSON.stringify({ t: Date.now(), d: data }));
  } catch (e) {}
}

async function loadCombos() {
  const cached = getFastCache('combos');
  if (cached && Array.isArray(cached)) activeCombos = cached;
  try {
    const combos = await getCombos();
    if (combos && Array.isArray(combos)) {
      activeCombos = combos;
      setFastCache('combos', combos);
    }
  } catch (err) {
    console.warn('[Website] Failed to load combos from database:', err);
  }
}

async function loadCustomDishes() {
  const cached = getFastCache('custom_dishes');
  if (cached && Array.isArray(cached)) activeCustomDishes = cached;
  try {
    const dishes = await getCustomDishes();
    if (dishes && Array.isArray(dishes)) {
      activeCustomDishes = dishes;
      setFastCache('custom_dishes', dishes);
      try {
        localStorage.setItem('limra_custom_foods', JSON.stringify(dishes));
      } catch (e) {}
    }
  } catch (err) {
    console.warn('[Website] Failed to load custom dishes from database:', err);
  }
}

function applyOverridesToList(overrides) {
  if (!overrides || !Array.isArray(overrides)) return;
  menuItems.forEach(item => {
    const override = overrides.find(o => String(o.id) === String(item.id));
    if (override) {
      if (override.name) item.name = override.name;
      if (override.category) item.category = override.category;
      if (override.diet) {
        item.diet = override.diet;
        item.is_veg = override.diet === 'veg';
      }
      if (override.image) item.image = override.image;
      if (override.is_deleted === true || (typeof override.description === 'string' && override.description.includes('[DELETED]'))) {
        item.is_deleted = true;
        item.available = false;
      }
      if (override.price !== null && override.price !== undefined) item.price = parseFloat(override.price);
      if (override.mrp !== null && override.mrp !== undefined) item.mrp = parseFloat(override.mrp);
      if (override.available !== undefined) item.available = override.available;
      if (override.featured !== undefined) item.featured = override.featured;
      if (override.description !== undefined) item.description = override.description;
      if (override.gst_applicable !== undefined) {
        item.gst_applicable = override.gst_applicable;
      } else if (typeof override.description === 'string' && override.description.includes('[NO_GST]')) {
        item.gst_applicable = false;
      }
    }
  });
}

async function loadMenuOverridesAndApply() {
  const cached = getFastCache('overrides');
  if (cached && Array.isArray(cached)) {
    activeMenuOverrides = cached;
    applyOverridesToList(cached);
  }
  try {
    activeMenuOverrides = await getMenuOverrides();
    if (activeMenuOverrides && Array.isArray(activeMenuOverrides)) {
      setFastCache('overrides', activeMenuOverrides);
      applyOverridesToList(activeMenuOverrides);
    }
  } catch (err) {
    console.error('Failed to load menu overrides:', err);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initScrollAnimations();

  // 1. Instantly apply any cached data for 0ms initial render
  const cachedOverrides = getFastCache('overrides');
  if (cachedOverrides) applyOverridesToList(cachedOverrides);
  const cachedCombos = getFastCache('combos');
  if (cachedCombos) activeCombos = cachedCombos;
  const cachedDishes = getFastCache('custom_dishes');
  if (cachedDishes) activeCustomDishes = cachedDishes;

  // 2. Render static menu immediately with zero delay (0ms perceived load time!)
  renderMenuGrid('menu-grid', 'all');
  renderMenuGrid('order-grid', 'all');
  renderChefsCravingsStrip();
  updateCustomerWelcomeStrip();

  // 3. Hydrate live updates in the background without blocking the UI
  refreshStoreOnlineStatus();
  setInterval(refreshStoreOnlineStatus, 60000);
  Promise.allSettled([
    loadDeliveryAreas(),
    loadCombos(),
    loadCustomDishes(),
    loadMenuOverridesAndApply()
  ]).then(() => {
    renderMenuGrid('menu-grid', currentMenuCategory || 'all');
    renderMenuGrid('order-grid', currentMenuCategory || 'all');
    renderChefsCravingsStrip();
  });

  // Food Search
  const foodSearchInput = document.getElementById('food-search-input');
  const clearFoodSearchBtn = document.getElementById('btn-clear-food-search');
  if (foodSearchInput) {
    foodSearchInput.addEventListener('input', () => {
      const query = foodSearchInput.value;
      if (clearFoodSearchBtn) {
        if (query) clearFoodSearchBtn.classList.remove('hidden');
        else clearFoodSearchBtn.classList.add('hidden');
      }
      renderMenuGrid('menu-grid', currentMenuCategory, query);
      renderMenuGrid('order-grid', currentMenuCategory, query);
    });
  }
  if (clearFoodSearchBtn && foodSearchInput) {
    clearFoodSearchBtn.addEventListener('click', () => {
      foodSearchInput.value = '';
      clearFoodSearchBtn.classList.add('hidden');
      renderMenuGrid('menu-grid', currentMenuCategory, '');
      renderMenuGrid('order-grid', currentMenuCategory, '');
    });
  }

  updateCartUI();

  // Cart drawer
  document.getElementById('cart-toggle-btn').addEventListener('click', openCart);
  document.getElementById('cart-close-btn').addEventListener('click', closeCart);
  document.getElementById('cart-overlay').addEventListener('click', closeCart);
  document.getElementById('cart-clear-btn').addEventListener('click', clearCart);
  document.getElementById('view-cart-btn').addEventListener('click', openCart);
  document.getElementById('cart-browse-btn')?.addEventListener('click', closeCart);

  // ── Leaflet Delivery Map & Distance Logic (Modal-based) ────────────────
  function haversineDistance(lat1, lon1, lat2, lon2) {
    const toRad = x => (x * Math.PI) / 180;
    const R = 6371; // km
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  function openMapModal({ mandatory = false } = {}) {
    const modal = document.getElementById('delivery-map-modal');
    const content = document.getElementById('delivery-map-modal-content');
    if (!modal || !content) return;
    pendingMandatoryCheckout = Boolean(mandatory);
    const hintEl = document.getElementById('map-mandatory-hint');
    if (hintEl) hintEl.classList.toggle('hidden', !mandatory);
    modal.classList.remove('opacity-0', 'pointer-events-none');
    content.classList.remove('scale-95');
    content.classList.add('scale-100');
    initDeliveryMap();
  }

  function closeMapModal() {
    const modal = document.getElementById('delivery-map-modal');
    const content = document.getElementById('delivery-map-modal-content');
    if (!modal || !content) return;
    modal.classList.add('opacity-0', 'pointer-events-none');
    content.classList.remove('scale-100');
    content.classList.add('scale-95');
  }

  let dualDeliveryMapCtrl = null;
  let deliveryMapUiBound = false;

  async function initDeliveryMap() {
    if (!isDelivery) return;
    const mapContainer = document.getElementById('delivery-map');
    if (!mapContainer) return;

    const limraCoords = [LIMRA_COORDS.lat, LIMRA_COORDS.lng];
    const existingLat = parseFloat(document.getElementById('order-latitude')?.value);
    const existingLng = parseFloat(document.getElementById('order-longitude')?.value);
    const hasExisting = Number.isFinite(existingLat) && Number.isFinite(existingLng);

    if (!dualDeliveryMapCtrl) {
      const apiKey = getActiveGoogleMapsKey();
      if (!apiKey && typeof L === 'undefined') {
        setTimeout(initDeliveryMap, 300);
        return;
      }

      dualDeliveryMapCtrl = await mountInteractivePinMap(mapContainer, {
        lat: hasExisting ? existingLat : limraCoords[0],
        lng: hasExisting ? existingLng : limraCoords[1],
        zoom: hasExisting ? 16 : 14,
        apiKey,
        hasInitialPin: hasExisting,
        onPinChange: async (pos) => {
          await updatePinnedLocation(pos);
        }
      });

      if (!dualDeliveryMapCtrl) {
        setTimeout(initDeliveryMap, 300);
        return;
      }

      const engineBadge = document.getElementById('delivery-map-engine-badge');
      if (engineBadge) {
        engineBadge.textContent = dualDeliveryMapCtrl.engine === 'google_maps' ? 'Google Maps' : 'Leaflet Map';
      }
    }

    if (!deliveryMapUiBound) {
      deliveryMapUiBound = true;

      // UI Overlays - Layer Switcher
      const layerBtn = document.getElementById('map-layer-toggle-btn');
      if (layerBtn) {
        layerBtn.addEventListener('click', () => {
          const nextLayer = dualDeliveryMapCtrl?.toggleLayer?.();
          currentMapLayer = nextLayer || (currentMapLayer === 'street' ? 'satellite' : 'street');
          layerBtn.innerHTML = currentMapLayer === 'satellite' ? '🗺️' : '🛰️';
        });
      }

      const detectAndPinCurrentLocation = () => {
        const statusEl = document.getElementById('distance-calc-status');
        if (statusEl) {
          statusEl.innerHTML = `⌛ Detecting your current GPS location...`;
          statusEl.style.color = '#c8860a';
        }

        if (!navigator.geolocation) {
          showToast('Geolocation is not supported by your browser.', 'error');
          if (statusEl) statusEl.innerHTML = `❌ Geolocation not supported`;
          return;
        }

        navigator.geolocation.getCurrentPosition(
          async (position) => {
            const latlng = { lat: position.coords.latitude, lng: position.coords.longitude };
            dualDeliveryMapCtrl?.setPin?.(latlng.lat, latlng.lng, 16, false);
            await updatePinnedLocation(latlng);
          },
          (error) => {
            console.warn('GPS detection failed:', error);
            showToast('Could not detect your current location. Please check permissions or tap the map.', 'warning');
            if (statusEl) {
              statusEl.innerHTML = `❌ Detection failed`;
              statusEl.style.color = '#dc2626';
            }
          },
          { enableHighAccuracy: true, timeout: 10000 }
        );
      };

      // UI Overlays - Locate Self & Prominent Header CTA
      document.getElementById('map-locate-self-btn')?.addEventListener('click', detectAndPinCurrentLocation);
      document.getElementById('map-use-current-location-bar-btn')?.addEventListener('click', detectAndPinCurrentLocation);

      // Search Autocomplete (Google Places + Zones + Nominatim via searchLocationSuggestions)
      const searchInput = document.getElementById('map-search-input');
      const suggestionsBox = document.getElementById('map-search-suggestions');
      const clearSearchBtn = document.getElementById('map-clear-search-btn');

      if (searchInput && suggestionsBox) {
        searchInput.addEventListener('input', () => {
          const val = searchInput.value.trim();
          if (clearSearchBtn) {
            if (val) clearSearchBtn.classList.remove('hidden');
            else clearSearchBtn.classList.add('hidden');
          }

          if (searchTimeout) clearTimeout(searchTimeout);
          if (!val) {
            suggestionsBox.innerHTML = '';
            suggestionsBox.classList.add('hidden');
            return;
          }

          searchTimeout = setTimeout(async () => {
            try {
              const items = await searchLocationSuggestions(val, {
                apiKey: getActiveGoogleMapsKey(),
                deliveryAreas: getAvailableDeliveryAreasList()
              });

              if (items && items.length > 0) {
                suggestionsBox.innerHTML = items.map((item, idx) => `
                  <div class="px-3 py-2 text-xs hover:bg-amber-50/70 cursor-pointer border-b border-stone-100 last:border-0 suggestion-item" data-sugg-idx="${idx}">
                    📍 <strong>${escapeHtml(item.title || '')}</strong>
                    <div class="text-[10px] text-stone-500 truncate">${escapeHtml(item.subtitle || item.address_line || '')}</div>
                  </div>
                `).join('');

                suggestionsBox.classList.remove('hidden');

                suggestionsBox.querySelectorAll('.suggestion-item').forEach(el => {
                  el.addEventListener('click', async () => {
                    const idx = Number(el.getAttribute('data-sugg-idx'));
                    const chosen = items[idx];
                    if (!chosen) return;
                    searchInput.value = chosen.address_line || chosen.title || '';
                    suggestionsBox.classList.add('hidden');

                    const resolved = await resolvePlaceCoordinates(chosen, {
                      apiKey: getActiveGoogleMapsKey(),
                      deliveryAreas: getAvailableDeliveryAreasList()
                    });
                    if (resolved && Number.isFinite(Number(resolved.latitude)) && Number.isFinite(Number(resolved.longitude))) {
                      const latlng = { lat: Number(resolved.latitude), lng: Number(resolved.longitude) };
                      dualDeliveryMapCtrl?.setPin?.(latlng.lat, latlng.lng, 16, false);
                      await updatePinnedLocation(latlng);
                    } else if (resolved?.address_line) {
                      mapSelectedAddress = resolved.address_line;
                      document.getElementById('map-selected-address').textContent = resolved.address_line;
                    }
                  });
                });
              } else {
                suggestionsBox.innerHTML = `<div class="px-3 py-2.5 text-xs text-slate-400 italic text-center">No locations found. Try manual pinning.</div>`;
                suggestionsBox.classList.remove('hidden');
              }
            } catch (err) {
              console.warn('Search geocode autocomplete failed:', err);
            }
          }, 300);
        });

        document.addEventListener('click', (e) => {
          if (!e.target.closest('#map-search-input') && !e.target.closest('#map-search-suggestions')) {
            suggestionsBox.classList.add('hidden');
          }
        });
      }

      if (clearSearchBtn && searchInput) {
        clearSearchBtn.addEventListener('click', () => {
          searchInput.value = '';
          clearSearchBtn.classList.add('hidden');
          suggestionsBox.innerHTML = '';
          suggestionsBox.classList.add('hidden');
        });
      }
    }

    // Prefill modal inputs if already confirmed
    const existingLandmark = document.getElementById('order-landmark')?.value;
    const existingNotes = document.getElementById('order-delivery-notes')?.value;

    if (existingLandmark) {
      document.getElementById('map-selected-landmark').value = existingLandmark;
    }
    if (existingNotes) {
      document.getElementById('map-selected-notes').value = existingNotes;
    }

    setTimeout(() => {
      if (dualDeliveryMapCtrl) {
        dualDeliveryMapCtrl.invalidateSize();
        if (hasExisting) {
          const latlng = { lat: existingLat, lng: existingLng };
          dualDeliveryMapCtrl.setPin(latlng.lat, latlng.lng, 16, false);
          updatePinnedLocation(latlng);
        } else {
          dualDeliveryMapCtrl.setView(limraCoords[0], limraCoords[1], 14);
        }
      }
    }, 150);
  }

  async function updatePinnedLocation(latlng) {
    const limraCoords = [LIMRA_COORDS.lat, LIMRA_COORDS.lng];
    dualDeliveryMapCtrl?.setPin?.(latlng.lat, latlng.lng, null, false);

    // Save selected coords in temporary state
    mapSelectedLat = latlng.lat;
    mapSelectedLng = latlng.lng;

    document.getElementById('map-selected-lat').textContent = latlng.lat.toFixed(6);
    document.getElementById('map-selected-lng').textContent = latlng.lng.toFixed(6);

    const dist = haversineDistance(limraCoords[0], limraCoords[1], latlng.lat, latlng.lng);
    deliveryKm = Math.min(50, Math.max(0.1, dist));

    const distInput = document.getElementById('order-distance');
    if (distInput) {
      distInput.value = deliveryKm.toFixed(1);
    }

    const statusEl = document.getElementById('distance-calc-status');
    if (statusEl) {
      statusEl.innerHTML = `⌛ Extracting address from GPS coordinates...`;
      statusEl.style.color = '#c8860a';
    }

    try {
      const geoData = await reverseGeocodeCoordinates(latlng.lat, latlng.lng, {
        apiKey: getActiveGoogleMapsKey(),
        deliveryAreas: getAvailableDeliveryAreasList()
      });
      if (geoData && (geoData.formattedAddress || geoData.display_name)) {
        mapSelectedAddress = geoData.formattedAddress || geoData.display_name;
        document.getElementById('map-selected-address').textContent = mapSelectedAddress;
        const fetchedInput = document.getElementById('map-fetched-address-input');
        if (fetchedInput) fetchedInput.value = mapSelectedAddress;
        document.getElementById('map-selected-area').textContent = geoData.area || '—';
        document.getElementById('map-selected-city').textContent = geoData.city || '—';
        document.getElementById('map-selected-state').textContent = geoData.state || '—';
        document.getElementById('map-selected-zip').textContent = geoData.zip || '—';

        const landmarkInput = document.getElementById('map-selected-landmark');
        if (landmarkInput && !landmarkInput.value.trim() && geoData.landmark) {
          landmarkInput.value = geoData.landmark;
        }
        if (geoData.delivery_area && geoData.delivery_area !== 'custom') {
          selectedDeliveryArea = geoData.delivery_area;
        }

        // Live Distance (₹10/km) + Late-Night Fee Breakdown inside Location Modal
        const mapFeeCalc = computeDistanceDeliveryFee({
          latitude: latlng.lat,
          longitude: latlng.lng,
          subtotal: getCartSubtotal(),
          config: liveDeliveryPricing
        });
        const mapFeeBox = document.getElementById('map-delivery-fee-breakdown');
        const mapFeeLbl = document.getElementById('map-fee-breakdown-label');
        const mapFeeTot = document.getElementById('map-fee-total-pill');
        const mapLatePill = document.getElementById('map-late-night-pill');
        const mapOutBox = document.getElementById('map-out-of-range-alert');
        const mapOutTxt = document.getElementById('map-out-of-range-text');
        const confirmBtn = document.getElementById('confirm-map-location-btn');

        if (mapFeeBox) {
          mapFeeBox.classList.remove('hidden');
          if (mapFeeLbl) mapFeeLbl.textContent = mapFeeCalc.breakdownLabel;
          if (mapFeeTot) mapFeeTot.textContent = mapFeeCalc.withinRange ? `Total: ₹${mapFeeCalc.totalDeliveryFee}` : 'Out of Range';
          if (mapLatePill) {
            mapLatePill.textContent = `🌙 Late-Night Surcharge: +₹${mapFeeCalc.lateNightFee}`;
            mapLatePill.classList.toggle('hidden', !mapFeeCalc.isLateNight || mapFeeCalc.lateNightFee <= 0);
          }
          if (mapOutBox && mapOutTxt) {
            mapOutBox.classList.toggle('hidden', mapFeeCalc.withinRange);
            mapOutTxt.textContent = `⚠️ ${mapFeeCalc.distanceKm.toFixed(1)} km exceeds max ${mapFeeCalc.maxDistanceKm} km range.`;
          }
          const mapMinEval = mapFeeCalc.withinRange && mapFeeCalc.distanceKm > 5
            ? evaluateCartDistanceMinOrder(mapFeeCalc.distanceKm, getCartSubtotal())
            : null;
          renderDistanceMinOrderBanner(
            document.getElementById('map-min-order-banner'),
            mapMinEval,
            { isDeliveryMode: true, withinRange: mapFeeCalc.withinRange }
          );
        }
        if (confirmBtn) {
          confirmBtn.disabled = !mapFeeCalc.withinRange;
          confirmBtn.style.opacity = mapFeeCalc.withinRange ? '' : '0.55';
        }

        if (statusEl) {
          const providerTag = geoData.provider === 'google_maps' ? 'Google Maps' : 'GPS Pin';
          statusEl.innerHTML = mapFeeCalc.withinRange
            ? `🟢 ${providerTag} verified (${mapFeeCalc.distanceKm.toFixed(1)} km · Delivery ₹${mapFeeCalc.totalDeliveryFee})`
            : `🔴 Out of delivery range (${mapFeeCalc.distanceKm.toFixed(1)} km > ${mapFeeCalc.maxDistanceKm} km)`;
          statusEl.style.color = mapFeeCalc.withinRange ? '#15803d' : '#dc2626';
        }
      }
    } catch (e) {
      console.warn('Reverse geocode failed:', e);
      if (statusEl) {
        statusEl.innerHTML = `⚠️ Geocoding failed, coordinates saved.`;
        statusEl.style.color = '#d97706';
      }
    }
  }

  async function locateAddress() {
    const addressVal = document.getElementById('order-address')?.value?.trim();
    openMapModal();
    if (!addressVal) return;

    // Prefill the search box inside the map and trigger search
    setTimeout(() => {
      const searchInput = document.getElementById('map-search-input');
      if (searchInput) {
        searchInput.value = addressVal;
        searchInput.dispatchEvent(new Event('input'));
      }
    }, 300);
  }

  function initCoupon() {
    const applyBtn = document.getElementById('cart-coupon-apply-btn');
    const couponInput = document.getElementById('cart-coupon-input');
    const couponStatus = document.getElementById('cart-coupon-status');

    function showCouponStatus(msg, type) {
      if (!couponStatus) return;
      couponStatus.textContent = msg;
      couponStatus.className = `text-[10px] font-bold mt-1 block ${type === 'success' ? 'text-emerald-600' : 'text-red-500'}`;
      couponStatus.classList.remove('hidden');
    }

    if (applyBtn && couponInput) {
      applyBtn.addEventListener('click', async () => {
        const code = couponInput.value.trim().toUpperCase();
        if (!code) {
          showCouponStatus('Please enter a coupon code.', 'error');
          return;
        }

        applyBtn.disabled = true;
        applyBtn.textContent = 'Applying...';

        try {
          const result = await insforge.database
            .from('coupons')
            .select('*')
            .eq('code', code)
            .single();

          if (result.error || !result.data) {
            showCouponStatus('Invalid coupon code.', 'error');
            appliedCoupon = null;
            updateCartUI();
            return;
          }

          const coupon = result.data;

          // Check if active
          if (!coupon.active) {
            showCouponStatus('This coupon is currently inactive.', 'error');
            appliedCoupon = null;
            updateCartUI();
            return;
          }

          // Validate expiry
          const expiryDate = new Date(coupon.expiry_date);
          const today = new Date();
          today.setHours(0,0,0,0);
          if (expiryDate < today) {
            showCouponStatus('This coupon has expired.', 'error');
            appliedCoupon = null;
            updateCartUI();
            return;
          }

          // Validate usage limit
          if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
            showCouponStatus('This coupon has reached its maximum usage limit.', 'error');
            appliedCoupon = null;
            updateCartUI();
            return;
          }

          // Validate minimum bill
          const subtotal = getCartSubtotal();
          if (subtotal < coupon.min_bill) {
            showCouponStatus(`Min order of ₹${coupon.min_bill} required for this coupon.`, 'error');
            appliedCoupon = null;
            updateCartUI();
            return;
          }

          // Apply coupon
          appliedCoupon = {
            code: coupon.code,
            discount_pct: parseFloat(coupon.discount_pct),
            min_bill: parseFloat(coupon.min_bill)
          };

          showCouponStatus(`Coupon Applied! Get ${coupon.discount_pct}% OFF`, 'success');
          updateCartUI();
        } catch (err) {
          showCouponStatus('Error validating coupon: ' + err.message, 'error');
          appliedCoupon = null;
          updateCartUI();
        } finally {
          applyBtn.disabled = false;
          applyBtn.textContent = 'Apply';
        }
      });
    }
  }

  // ── Delivery type toggle ────────────────
  function initDelivery() {
    const btnDeliver = document.getElementById('delivery-type-deliver');
    const btnPickup  = document.getElementById('delivery-type-pickup');
    const addrBlock  = document.getElementById('delivery-address-block');
    const openMapBtn = document.getElementById('open-map-btn');
    const closeMapBtn = document.getElementById('close-map-modal-btn');
    const confirmMapBtn = document.getElementById('confirm-map-location-btn');
    const mapModal = document.getElementById('delivery-map-modal');

    if (!btnDeliver || !btnPickup) return;

    // Sync initial UI state based on delivery availability
    const deliveryOpen = isDeliveryAvailable();
    setDeliveryMode(deliveryOpen);

    const hoursBadge = document.getElementById('delivery-hours-badge');
    if (hoursBadge) {
      if (deliveryOpen) {
        hoursBadge.textContent = liveDeliveryPricing?.late_night_enabled
          ? `10 AM – 11 PM · Late Night +₹${liveDeliveryPricing.late_night_surcharge}`
          : 'Hours: 10:00 AM - 11:00 PM';
        hoursBadge.className = 'text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded';
        hoursBadge.style.border = '1px solid rgba(16,185,129,0.15)';
      } else {
        hoursBadge.textContent = 'Closed (Pickup Only)';
        hoursBadge.className = 'text-[10px] font-semibold text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded';
        hoursBadge.style.border = '1px solid rgba(245,158,11,0.15)';
      }
    }

    btnDeliver.addEventListener('click', () => {
      if (!isDeliveryAvailable()) {
        showToast('Delivery is currently outside service hours. Please select Self Pickup.', 'warning');
        return;
      }
      setDeliveryMode(true);
    });
    btnPickup.addEventListener('click',  () => setDeliveryMode(false));

    if (openMapBtn) openMapBtn.addEventListener('click', () => openMapModal({ mandatory: false }));
    if (closeMapBtn) closeMapBtn.addEventListener('click', closeMapModal);

    // Readonly Map-fetched address field in Cart Drawer opens "Add Your Location" modal on tap
    document.getElementById('order-address')?.addEventListener('click', () => {
      if (isDelivery) openMapModal({ mandatory: false });
    });

    // Out-of-range "Switch to Self-Pickup" buttons in Cart Drawer & Location Modal
    document.getElementById('cart-switch-pickup-btn')?.addEventListener('click', () => {
      setDeliveryMode(false);
      showToast('Switched to Self-Pickup (₹0 Delivery Fee)!', 'success');
    });
    document.getElementById('map-switch-pickup-btn')?.addEventListener('click', () => {
      closeMapModal();
      setDeliveryMode(false);
      showToast('Switched to Self-Pickup (₹0 Delivery Fee)!', 'success');
    });
    document.getElementById('welcome-set-location-btn')?.addEventListener('click', () => {
      setDeliveryMode(true);
      openMapModal({ mandatory: false });
    });

    // 1-Tap Checkout "Use My Current Location" -> Auto-Extract Address & Save GPS Pin
    const checkoutUseGpsBtn = document.getElementById('checkout-use-gps-btn');
    if (checkoutUseGpsBtn) {
      checkoutUseGpsBtn.addEventListener('click', () => {
        if (!navigator.geolocation) {
          showToast('Geolocation is not supported on this browser.', 'error');
          return;
        }
        checkoutUseGpsBtn.disabled = true;
        checkoutUseGpsBtn.innerHTML = '<span>⏳</span> Detecting GPS &amp; extracting address...';
        navigator.geolocation.getCurrentPosition(
          async (position) => {
            try {
              const lat = position.coords.latitude;
              const lng = position.coords.longitude;
              const geo = await reverseGeocodeCoordinates(lat, lng, {
                apiKey: getActiveGoogleMapsKey(),
                deliveryAreas: getAvailableDeliveryAreasList()
              });
              const extractedAddr = geo.formattedAddress || geo.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
              const landmarkVal = geo.landmark || document.getElementById('order-landmark')?.value?.trim() || '';
              applyActiveCustomerLocation({
                address_line: extractedAddr,
                delivery_area: geo.delivery_area || 'custom',
                landmark: landmarkVal,
                latitude: lat,
                longitude: lng,
                distanceKm: geo.distanceKm,
                minOrder: geo.minOrder,
                estimatedTime: geo.estimatedTime,
                location_verified: true
              }, { closeModal: false });
              showToast('📍 Current location pinned & address auto-filled!', 'success');
            } catch (err) {
              showToast('GPS captured, please verify your street address.', 'info');
            } finally {
              checkoutUseGpsBtn.disabled = false;
              checkoutUseGpsBtn.innerHTML = '<span>📍</span> Use My Current Location (Auto-Fill Address)';
            }
          },
          () => {
            checkoutUseGpsBtn.disabled = false;
            checkoutUseGpsBtn.innerHTML = '<span>📍</span> Use My Current Location (Auto-Fill Address)';
            showToast('Location permission denied. Please pin on map or type your address.', 'warning');
          },
          { enableHighAccuracy: true, timeout: 10000 }
        );
      });
    }
    
    if (confirmMapBtn) {
      confirmMapBtn.addEventListener('click', async () => {
        if (!mapSelectedLat || !mapSelectedLng) {
          showToast('Please fetch your current location or tap the map to drop a pin first.', 'warning');
          return;
        }

        const feeCalc = computeDistanceDeliveryFee({
          latitude: mapSelectedLat,
          longitude: mapSelectedLng,
          subtotal: getCartSubtotal(),
          config: liveDeliveryPricing
        });
        if (!feeCalc.withinRange) {
          showToast(`Location is ${feeCalc.distanceKm.toFixed(1)} km away (max ${feeCalc.maxDistanceKm} km). Please switch to Self-Pickup.`, 'warning');
          return;
        }

        const resolvedAddr = mapSelectedAddress || document.getElementById('map-fetched-address-input')?.value?.trim() || `${mapSelectedLat.toFixed(5)}, ${mapSelectedLng.toFixed(5)}`;

        // Write values to readonly checkout inputs
        const addressInput = document.getElementById('order-address');
        if (addressInput) {
          addressInput.value = resolvedAddr;
          geocodeResolvedAddress = resolvedAddr;
        }

        const latInput = document.getElementById('order-latitude');
        if (latInput) latInput.value = mapSelectedLat;

        const lngInput = document.getElementById('order-longitude');
        if (lngInput) lngInput.value = mapSelectedLng;

        const landmarkInput = document.getElementById('order-landmark');
        const modalLandmark = document.getElementById('map-selected-landmark');
        if (landmarkInput && modalLandmark) {
          landmarkInput.value = modalLandmark.value.trim();
        }

        const notesInput = document.getElementById('order-delivery-notes');
        const modalNotes = document.getElementById('map-selected-notes');
        if (notesInput && modalNotes) {
          notesInput.value = modalNotes.value.trim();
        }

        const verifiedInput = document.getElementById('order-location-verified');
        if (verifiedInput) {
          verifiedInput.value = 'true';
        }

        const resolvedArea = selectedDeliveryArea || matchDeliveryAreaFromText(resolvedAddr, getAvailableDeliveryAreasList()).areaKey || 'custom';
        const verifiedEntry = {
          id: userProfile?.default_address_id || 'primary-address',
          label: 'Home',
          address_line: resolvedAddr,
          address: resolvedAddr,
          delivery_area: resolvedArea,
          landmark: landmarkInput?.value?.trim() || '',
          delivery_notes: notesInput?.value?.trim() || '',
          latitude: mapSelectedLat,
          longitude: mapSelectedLng,
          distanceKm: feeCalc.distanceKm,
          location_verified: true,
          is_default: true
        };

        updateLocationBadge(true);
        applyActiveCustomerLocation(verifiedEntry, { closeModal: false });
        updateCartUI();
        closeMapModal();

        // Auto-save verified GPS location as default in logged-in customer's Address Book
        if (currentUser && userProfile?.privacy_prefs?.save_addresses !== false) {
          try {
            const nextBook = upsertAddressInBook(userProfile?.addresses || [], verifiedEntry);
            const defAddr = nextBook.find((a) => a.is_default) || nextBook[0];
            userProfile = {
              ...userProfile,
              addresses: nextBook,
              default_address_id: defAddr?.id || null,
              address: defAddr?.address_line || resolvedAddr,
              delivery_area: defAddr?.delivery_area || resolvedArea,
              landmark: defAddr?.landmark || verifiedEntry.landmark,
              delivery_notes: defAddr?.delivery_notes || verifiedEntry.delivery_notes,
              latitude: mapSelectedLat,
              longitude: mapSelectedLng,
              location_verified: true
            };
            try { localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile)); } catch {}
            const token = await getSessionAccessToken();
            if (token) {
              void saveCustomerProfileToServer(token, {
                addresses: nextBook,
                default_address_id: defAddr?.id || null
              }).catch(() => {});
            }
            renderSavedAddressesList();
          } catch {}
        }

        if (pendingMandatoryCheckout) {
          pendingMandatoryCheckout = false;
          showToast(`📍 Location verified (${feeCalc.distanceKm.toFixed(1)} km · ₹${feeCalc.totalDeliveryFee} delivery)! Tap Place Order to confirm.`, 'success', 4200);
        } else {
          showToast(`📍 Verified location saved (${feeCalc.distanceKm.toFixed(1)} km · Delivery ₹${feeCalc.totalDeliveryFee})`, 'success');
        }
      });
    }

    if (mapModal) {
      mapModal.addEventListener('click', (e) => {
        if (e.target === mapModal) closeMapModal();
      });
    }

    const locateBtn = document.getElementById('locate-address-btn');
    if (locateBtn) {
      locateBtn.addEventListener('click', locateAddress);
    }

    const areaSelect = document.getElementById('order-delivery-area');
    if (areaSelect) {
      areaSelect.addEventListener('change', () => {
        selectedDeliveryArea = areaSelect.value;
        const addressInput = document.getElementById('order-address');
        
        if (selectedDeliveryArea && selectedDeliveryArea !== 'custom') {
          // If a specific area is chosen, auto-verify the location and prefill address
          updateLocationBadge(true);
          
          const areaLabel = areaSelect.options[areaSelect.selectedIndex].text.split(' (')[0];
          
          // Prefill or append the area to the address if not already mentioned
          if (addressInput) {
            const currentAddr = addressInput.value.trim();
            if (!currentAddr) {
              addressInput.value = areaLabel;
            } else if (!currentAddr.toLowerCase().includes(areaLabel.toLowerCase())) {
              addressInput.value = `${currentAddr}, ${areaLabel}`;
            }
          }
        } else {
          // If custom or empty is chosen
          updateLocationBadge(false);
        }
        updateCartUI();
      });
    }
  }

  function setDeliveryMode(delivery) {
    const btnDeliver = document.getElementById('delivery-type-deliver');
    const btnPickup  = document.getElementById('delivery-type-pickup');
    const addrBlock  = document.getElementById('delivery-address-block');
    
    isDelivery = delivery;
    if (delivery) {
      if (btnDeliver) btnDeliver.style.cssText = 'border-color:var(--color-accent); background:var(--color-accent); color:#fff';
      if (btnPickup) btnPickup.style.cssText  = 'border-color:var(--color-border); color:var(--color-text-muted); background:transparent';
      if (addrBlock) addrBlock.style.display  = '';
      // Restore distance from verified GPS coordinates if previously cleared by switching to Self-Pickup
      const coords = getCurrentDeliveryCoords();
      if (coords.latitude !== null && coords.longitude !== null) {
        const restored = computeDistanceDeliveryFee({
          latitude: coords.latitude,
          longitude: coords.longitude,
          subtotal: getCartSubtotal(),
          config: liveDeliveryPricing
        });
        deliveryKm = restored.distanceKm;
        const distInput = document.getElementById('order-distance');
        if (distInput) distInput.value = deliveryKm.toFixed(1);
      }
    } else {
      if (btnDeliver) {
        if (!isDeliveryAvailable()) {
          btnDeliver.style.cssText = 'border-color:var(--color-border); color:var(--color-text-muted); background:transparent; opacity:0.5; cursor:not-allowed';
        } else {
          btnDeliver.style.cssText = 'border-color:var(--color-border); color:var(--color-text-muted); background:transparent';
        }
      }
      if (btnPickup) btnPickup.style.cssText  = 'border-color:var(--color-accent); background:var(--color-accent); color:#fff';
      if (addrBlock) addrBlock.style.display  = 'none';
      deliveryKm = 0;
      const distInput = document.getElementById('order-distance');
      if (distInput) distInput.value = "0";
    }
    updateCartUI();
  }

  // ── Stepper Logic & Navigation ────────────────
  let currentStep = 1;
  let geocodeResolvedAddress = "";

  function showStep(stepNum) {
    // No-op: Removed wizard steps in favor of unified single-screen checkout
  }

  function validateStep2() {
    const name = document.getElementById('order-customer-name')?.value?.trim();
    const phone = document.getElementById('order-customer-phone')?.value?.trim();
    const email = document.getElementById('order-customer-email')?.value?.trim();
    const address = document.getElementById('order-address')?.value?.trim();

    if (!name) {
      alert('Please enter your name.');
      return false;
    }
    if (!phone || phone.length < 10) {
      alert('Please enter a valid 10-digit phone number.');
      return false;
    }
    if (email && !email.includes('@')) {
      alert('Please enter a valid email address.');
      return false;
    }
    if (isDelivery && !address) {
      alert('Please enter your delivery address.');
      return false;
    }
    return true;
  }

  async function triggerAddressGeocoding() {
    const loader = document.getElementById('delivery-calc-loading');
    const successBox = document.getElementById('delivery-calc-success');
    const failedBox = document.getElementById('delivery-calc-failed');
    const resolvedAddressLabel = document.getElementById('delivery-resolved-address');
    const resolvedKmLabel = document.getElementById('delivery-resolved-km');
    const distLabel = document.getElementById('delivery-dist-label');
    const kmUnit = document.getElementById('delivery-resolved-km-unit');

    if (!isDelivery) {
      if (loader) loader.classList.add('hidden');
      if (successBox) successBox.classList.remove('hidden');
      if (failedBox) failedBox.classList.add('hidden');
      if (resolvedAddressLabel) resolvedAddressLabel.textContent = "Self Pickup (Free)";
      if (resolvedKmLabel) resolvedKmLabel.textContent = "0.0";
      if (distLabel) distLabel.textContent = "Distance from Limra:";
      if (kmUnit) kmUnit.style.display = "";
      return;
    }

    if (selectedDeliveryArea && selectedDeliveryArea !== 'custom') {
      if (loader) loader.classList.add('hidden');
      if (successBox) successBox.classList.remove('hidden');
      if (failedBox) failedBox.classList.add('hidden');
      
      const areaSelect = document.getElementById('order-delivery-area');
      const areaLabel = areaSelect ? areaSelect.options[areaSelect.selectedIndex].text.split(' (')[0] : selectedDeliveryArea;
      
      const detailedAddress = document.getElementById('order-address')?.value?.trim() || "";
      if (resolvedAddressLabel) {
        resolvedAddressLabel.textContent = detailedAddress ? `${detailedAddress} (${areaLabel})` : areaLabel;
      }
      
      if (distLabel) distLabel.textContent = "Rate Type:";
      if (resolvedKmLabel) resolvedKmLabel.textContent = "Fixed Area Rate";
      if (kmUnit) kmUnit.style.display = "none";
      
      updateCartUI();
      return;
    }

    // Reset labels back to custom
    if (distLabel) distLabel.textContent = "Distance from Limra:";
    if (kmUnit) kmUnit.style.display = "";

    const addressVal = document.getElementById('order-address')?.value?.trim();
    if (!addressVal) {
      if (loader) loader.classList.add('hidden');
      if (successBox) successBox.classList.add('hidden');
      if (failedBox) failedBox.classList.remove('hidden');
      return;
    }

    // If already geocoded via map pin or previous manual entry
    if (deliveryKm > 0 && geocodeResolvedAddress === addressVal) {
      if (loader) loader.classList.add('hidden');
      if (successBox) successBox.classList.remove('hidden');
      if (failedBox) failedBox.classList.add('hidden');
      if (resolvedAddressLabel) resolvedAddressLabel.textContent = addressVal;
      if (resolvedKmLabel) resolvedKmLabel.textContent = deliveryKm.toFixed(1);
      return;
    }

    // Otherwise geocode manual text
    if (loader) loader.classList.remove('hidden');
    if (successBox) successBox.classList.add('hidden');
    if (failedBox) failedBox.classList.add('hidden');

    try {
      const query = `${addressVal}, Egra, Purba Medinipur, West Bengal, India`;
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`);
      const data = await res.json();

      let latlng = null;
      if (data && data.length > 0) {
        latlng = { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
      } else {
        const fallbackRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(addressVal)}`);
        const fallbackData = await fallbackRes.json();
        if (fallbackData && fallbackData.length > 0) {
          latlng = { lat: parseFloat(fallbackData[0].lat), lng: parseFloat(fallbackData[0].lon) };
        }
      }

      if (latlng) {
        const limraCoords = [21.8603074, 87.4793798];
        const dist = haversineDistance(limraCoords[0], limraCoords[1], latlng.lat, latlng.lng);
        deliveryKm = Math.min(50, Math.max(0.1, dist));
        
        const distInput = document.getElementById('order-distance');
        if (distInput) distInput.value = deliveryKm.toFixed(1);
        geocodeResolvedAddress = addressVal;

        if (resolvedAddressLabel) resolvedAddressLabel.textContent = addressVal;
        if (resolvedKmLabel) resolvedKmLabel.textContent = deliveryKm.toFixed(1);
        if (loader) loader.classList.add('hidden');
        if (successBox) successBox.classList.remove('hidden');

        if (deliveryMap) {
          deliveryMap.setView([latlng.lat, latlng.lng], 15);
          if (!deliveryMarker) {
            const clientIcon = L.icon({
              iconUrl: 'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png',
              shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/0.7.7/images/marker-shadow.png',
              iconSize: [25, 41],
              iconAnchor: [12, 41],
              popupAnchor: [1, -34],
              shadowSize: [41, 41]
            });
            deliveryMarker = L.marker(latlng, { icon: clientIcon, draggable: true }).addTo(deliveryMap);
            deliveryMarker.on('dragend', async () => {
              await updatePinnedLocation(deliveryMarker.getLatLng());
            });
          } else {
            deliveryMarker.setLatLng(latlng);
          }
        }
      } else {
        throw new Error("Nominatim returned empty results");
      }
    } catch (e) {
      console.warn("Manual address geocoding failed, using local fallback flat-fee:", e);
      deliveryKm = 3.0; // standard flat distance
      const distInput = document.getElementById('order-distance');
      if (distInput) distInput.value = "3.0";
      geocodeResolvedAddress = addressVal;

      if (resolvedAddressLabel) resolvedAddressLabel.textContent = addressVal + " (Manual)";
      if (resolvedKmLabel) resolvedKmLabel.textContent = "3.0 (Fallback)";
      if (loader) loader.classList.add('hidden');
      if (failedBox) failedBox.classList.remove('hidden');
    }
    
    updateCartUI();
  }

  function updateConfirmStepDetails() {
    const name = document.getElementById('order-customer-name')?.value?.trim() || "";
    const phone = document.getElementById('order-customer-phone')?.value?.trim() || "";
    const email = document.getElementById('order-customer-email')?.value?.trim() || "";
    const address = document.getElementById('order-address')?.value?.trim() || "";
    const payment = getSelectedPaymentMethod();

    const confName = document.getElementById('confirm-name');
    if (confName) confName.textContent = name;
    
    const confPhone = document.getElementById('confirm-phone');
    if (confPhone) confPhone.textContent = phone;
    
    const confEmail = document.getElementById('confirm-email');
    if (confEmail) confEmail.textContent = email;
    
    const confAddress = document.getElementById('confirm-address');
    if (confAddress) {
      confAddress.textContent = isDelivery ? address : 'Self Pickup at Restaurant';
    }
    
    const confDelType = document.getElementById('confirm-delivery-type');
    if (confDelType) {
      confDelType.textContent = isDelivery ? '🛵 Delivery' : '🥡 Self Pickup';
    }
    
    const confPay = document.getElementById('confirm-payment-mode');
    if (confPay) confPay.textContent = payment;
  }

  function initStepperNavigation() {
    // Step 1 buttons
    document.getElementById('step-1-next')?.addEventListener('click', () => {
      if (cart.length === 0) {
        alert('Your cart is empty! Add some dishes first.');
        return;
      }
      showStep(2);
    });

    // Step 2 buttons
    document.getElementById('step-2-back')?.addEventListener('click', () => showStep(1));
    document.getElementById('step-2-next')?.addEventListener('click', () => {
      if (validateStep2()) {
        showStep(3);
      }
    });

    // Step 3 buttons
    document.getElementById('step-3-back')?.addEventListener('click', () => showStep(2));
    document.getElementById('step-3-next')?.addEventListener('click', () => showStep(4));

    // Step 4 buttons
    document.getElementById('step-4-back')?.addEventListener('click', () => showStep(3));
    document.getElementById('step-4-next')?.addEventListener('click', () => showStep(5));

    // Step 5 buttons
    document.getElementById('step-5-back')?.addEventListener('click', () => showStep(4));

    // Trigger geocoding when address focus is lost
    document.getElementById('order-address')?.addEventListener('focusout', () => {
      if (isDelivery) {
        triggerAddressGeocoding();
      }
    });
  }

  function initSavedAddressLoading() {
    const savedBtn = document.getElementById('load-saved-details-btn');
    if (!savedBtn) return;
    
    const raw = localStorage.getItem('limra-customer-details');
    if (raw) {
      savedBtn.classList.remove('hidden');
      savedBtn.addEventListener('click', () => {
        try {
          const details = JSON.parse(raw);
          if (details.name) document.getElementById('order-customer-name').value = details.name;
          if (details.phone) document.getElementById('order-customer-phone').value = details.phone;
          if (details.email) document.getElementById('order-customer-email').value = details.email;
          if (details.address) document.getElementById('order-address').value = details.address;
          if (details.isDelivery !== undefined) {
            setDeliveryMode(details.isDelivery);
          }
          if (details.selectedDeliveryArea !== undefined) {
            selectedDeliveryArea = details.selectedDeliveryArea;
            const areaSelect = document.getElementById('order-delivery-area');
            if (areaSelect) {
              areaSelect.value = selectedDeliveryArea;
            }
          }
          if (details.distance !== undefined) {
            deliveryKm = details.distance;
            const distInput = document.getElementById('order-distance');
            if (distInput) distInput.value = Number(details.distance || 0).toFixed(1);
          }
          if (Number.isFinite(Number(details.latitude)) && Number.isFinite(Number(details.longitude))) {
            const latEl = document.getElementById('order-latitude');
            const lngEl = document.getElementById('order-longitude');
            const verEl = document.getElementById('order-location-verified');
            if (latEl) latEl.value = String(details.latitude);
            if (lngEl) lngEl.value = String(details.longitude);
            if (verEl) verEl.value = 'true';
            mapSelectedLat = Number(details.latitude);
            mapSelectedLng = Number(details.longitude);
            updateLocationBadge(true);
          }
          updateCartUI();
          alert('Saved details loaded successfully!');
        } catch (e) {
          console.warn('Failed to load saved details:', e);
        }
      });
    }
  }

  initDelivery();
  initCoupon();
  initStepperNavigation();

  // ── Antigravity UPI Verification & Order Tracking Stores ──────────────────
  const upiVerificationStore = new AntigravityStore({
    isVerifying: false,
    status: 'idle', // 'idle' | 'verifying' | 'success' | 'pending' | 'failed'
    message: ''
  });

  const orderTrackingStore = new AntigravityStore({
    activeOrderId: null,
    orderNumber: '',
    phone: '',
    status: 'pending',
    deliveryStatus: null,
    acceptedAt: null,
    updatedAt: null,
    isTracking: false,
    hasActiveOrder: false,
    barDismissed: false,
    orderData: null
  });

  let orderRealtimeChannel = null;
  let orderTrackingPollId = null;
  let orderRealtimeOff = null;
  let orderNotifRealtimeOff = null;
  let orderTrackingVisibilityBound = false;
  const lastAnnouncedStageByOrder = new Map();

  function saveActiveLiveOrderToStorage(state) {
    if (!state?.activeOrderId) return;
    try {
      const compactData = state.orderData
        ? {
            id: state.orderData.id || state.activeOrderId,
            order_number: state.orderData.order_number || state.orderNumber,
            customer_phone: state.orderData.customer_phone || state.phone || '',
            status: state.status || state.orderData.status || 'pending',
            delivery_status: state.deliveryStatus ?? state.orderData.delivery_status ?? null,
            payment_status: state.orderData.payment_status || 'unpaid',
            payment_method: state.orderData.payment_method || 'cash',
            order_type: state.orderData.order_type || 'delivery',
            delivery_address: state.orderData.delivery_address || '',
            total_amount: state.orderData.total_amount || 0,
            items: Array.isArray(state.orderData.items)
              ? state.orderData.items.slice(0, 20)
              : (Array.isArray(state.orderData.order_items) ? state.orderData.order_items.slice(0, 20) : []),
            accepted_at: state.acceptedAt || state.orderData.accepted_at || null,
            updated_at: state.updatedAt || state.orderData.updated_at || new Date().toISOString()
          }
        : null;
      localStorage.setItem(ACTIVE_LIVE_ORDER_STORAGE_KEY, JSON.stringify({
        id: state.activeOrderId,
        orderNumber: state.orderNumber || compactData?.order_number || 'N/A',
        phone: normalizeCleanPhone10(state.phone || compactData?.customer_phone || getActiveCustomerPhone()),
        status: state.status || 'pending',
        deliveryStatus: state.deliveryStatus ?? null,
        acceptedAt: state.acceptedAt || null,
        updatedAt: state.updatedAt || new Date().toISOString(),
        savedAt: Date.now(),
        orderData: compactData
      }));
    } catch (e) {}
  }

  function loadActiveLiveOrderFromStorage() {
    try {
      const raw = localStorage.getItem(ACTIVE_LIVE_ORDER_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.id) return null;
      const stage = resolveCanonicalTrackingStage(parsed.status, parsed.deliveryStatus);
      const ageMs = Date.now() - Number(parsed.savedAt || 0);
      // Drop stale terminal orders (> 20 min) or very old abandoned orders (> 12 hours)
      if ((stage === 'delivered' || stage === 'cancelled') && ageMs > 20 * 60 * 1000) {
        localStorage.removeItem(ACTIVE_LIVE_ORDER_STORAGE_KEY);
        return null;
      }
      if (ageMs > 12 * 60 * 60 * 1000) {
        localStorage.removeItem(ACTIVE_LIVE_ORDER_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function clearActiveLiveOrderStorage() {
    try {
      localStorage.removeItem(ACTIVE_LIVE_ORDER_STORAGE_KEY);
    } catch (e) {}
  }

  function resolveCanonicalTrackingStage(rawStatus, rawDeliveryStatus = null) {
    const st = String(rawStatus || 'pending').toLowerCase().replace(/\s+/g, '_').trim();
    const ds = String(rawDeliveryStatus || '').toLowerCase().replace(/\s+/g, '_').trim();
    if (st === 'cancelled' || st === 'rejected') return 'cancelled';
    if (st === 'delivered' || st === 'completed' || ds === 'delivered') return 'delivered';
    if (ds === 'out_for_delivery' || ds === 'picked_up' || st === 'out_for_delivery' || st === 'on_the_way') return 'out_for_delivery';
    if (st === 'ready') return 'ready';
    if (st === 'preparing' || st === 'cooking') return 'preparing';
    if (st === 'confirmed' || st === 'accepted') return 'confirmed';
    return 'pending';
  }

  function extractStatusFromNotificationPayload(payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.status) return payload.status;
    const nType = String(payload.type || '').toLowerCase();
    if (nType === 'order_confirmed' || nType === 'order_accepted') return 'confirmed';
    if (nType === 'order_preparing') return 'preparing';
    if (nType === 'order_ready') return 'ready';
    if (nType === 'out_for_delivery') return 'out_for_delivery';
    if (nType === 'delivered') return 'delivered';
    if (nType === 'order_rejected' || nType === 'order_cancelled') return 'cancelled';
    return null;
  }

  async function fetchTrackedOrderStatusSafe(orderId, cleanPhone) {
    const phone10 = normalizeCleanPhone10(cleanPhone);
    // 1. Primary RLS-safe guest & logged-in tracking endpoint
    if (orderId && phone10.length === 10) {
      try {
        const res = await fetch(
          resolveApiUrl(`/api/orders?trackId=${encodeURIComponent(orderId)}&phone=${encodeURIComponent(phone10)}`),
          { cache: 'no-store' }
        );
        if (res.ok) {
          const json = await res.json().catch(() => null);
          const tracked = json?.data || json?.order || null;
          if (tracked && tracked.id) {
            return tracked;
          }
        }
      } catch (e) {
        console.warn('[RealtimeTracking] RLS-safe track endpoint error:', e?.message || e);
      }
    }

    // 2. Fallback direct query only if phone is unavailable
    if (orderId) {
      try {
        const { data, error } = await insforge.database
          .from('orders')
          .select('id, order_number, status, delivery_status, payment_status, ticket_status, order_type, accepted_at, updated_at, created_at')
          .eq('id', orderId)
          .maybeSingle();
        if (!error && data) return data;
      } catch (e) {}
    }
    return null;
  }

  function applyLiveOrderStatusPatch(nextStatus, nextDeliveryStatus = null, extraPatch = null) {
    const prev = orderTrackingStore.state;
    if (!prev?.activeOrderId) return;

    const mergedData = extraPatch
      ? { ...(prev.orderData || {}), ...extraPatch }
      : prev.orderData;
    const effectiveStatus = nextStatus || mergedData?.status || prev.status || 'pending';
    const effectiveDeliveryStatus = nextDeliveryStatus !== undefined && nextDeliveryStatus !== null
      ? nextDeliveryStatus
      : (mergedData?.delivery_status ?? prev.deliveryStatus ?? null);
    const effectiveAcceptedAt = extraPatch?.accepted_at || mergedData?.accepted_at || prev.acceptedAt || null;
    const effectiveUpdatedAt = extraPatch?.updated_at || mergedData?.updated_at || new Date().toISOString();

    const prevStage = resolveCanonicalTrackingStage(prev.status, prev.deliveryStatus);
    const nextStage = resolveCanonicalTrackingStage(effectiveStatus, effectiveDeliveryStatus);
    const stageOrder = ['pending', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'delivered'];
    const prevIdx = stageOrder.indexOf(prevStage);
    const nextIdx = stageOrder.indexOf(nextStage);
    const orderNum = prev.orderNumber || mergedData?.order_number || 'N/A';

    const statusChanged =
      effectiveStatus !== prev.status ||
      effectiveDeliveryStatus !== prev.deliveryStatus ||
      nextStage !== prevStage;

    const nextState = {
      ...prev,
      status: effectiveStatus,
      deliveryStatus: effectiveDeliveryStatus,
      acceptedAt: effectiveAcceptedAt,
      updatedAt: effectiveUpdatedAt,
      hasActiveOrder: true,
      barDismissed: statusChanged && nextStage !== 'pending' ? false : prev.barDismissed,
      orderData: mergedData
    };

    orderTrackingStore.state = nextState;
    saveActiveLiveOrderToStorage(nextState);

    const lastAnnounced = lastAnnouncedStageByOrder.get(String(prev.activeOrderId)) || prevStage;
    const lastAnnouncedIdx = stageOrder.indexOf(lastAnnounced);
    let announced = false;

    // Trigger unmistakable live "Order Accepted!" alerts when transitioning from pending -> confirmed OR preparing
    if (nextStage !== lastAnnounced) {
      if ((nextStage === 'confirmed' || (nextStage === 'preparing' && lastAnnouncedIdx < 1)) && lastAnnouncedIdx < 1) {
        lastAnnouncedStageByOrder.set(String(prev.activeOrderId), nextStage);
        announced = true;
        playCustomerNotificationChime();
        showToast(`✅ Order #${orderNum} Accepted by LIMRA Restaurant!`, 'success', 6000);
        showCustomerNotificationToast(
          '✅ Order Accepted!',
          `✅ Order #${orderNum} Accepted by LIMRA Restaurant! Preparing your food...`
        );
      } else if (nextStage === 'preparing' && lastAnnouncedIdx < 2) {
        lastAnnouncedStageByOrder.set(String(prev.activeOrderId), nextStage);
        announced = true;
        playCustomerNotificationChime();
        showToast(`👨‍🍳 Order #${orderNum} is now being prepared in LIMRA Kitchen!`, 'success', 4500);
      } else if (nextStage === 'ready' && lastAnnouncedIdx < 3) {
        lastAnnouncedStageByOrder.set(String(prev.activeOrderId), nextStage);
        announced = true;
        playCustomerNotificationChime();
        showToast(`📦 Order #${orderNum} is freshly packed and ready!`, 'success', 4500);
      } else if (nextStage === 'out_for_delivery' && lastAnnouncedIdx < 4) {
        lastAnnouncedStageByOrder.set(String(prev.activeOrderId), nextStage);
        announced = true;
        playCustomerNotificationChime();
        showToast(`🛵 Order #${orderNum} is Out for Delivery!`, 'success', 5000);
      } else if (nextStage === 'delivered' && lastAnnounced !== 'delivered') {
        lastAnnouncedStageByOrder.set(String(prev.activeOrderId), nextStage);
        announced = true;
        playCustomerNotificationChime();
        showToast(`🎉 Order #${orderNum} Delivered! Enjoy your meal from LIMRA!`, 'success', 5500);
      } else if (nextStage === 'cancelled' && lastAnnounced !== 'cancelled') {
        lastAnnouncedStageByOrder.set(String(prev.activeOrderId), nextStage);
        announced = true;
        showToast(`❌ Order #${orderNum} was cancelled.`, 'error', 5500);
      } else if (nextIdx > lastAnnouncedIdx) {
        lastAnnouncedStageByOrder.set(String(prev.activeOrderId), nextStage);
      }
    }

    // Auto-refresh "My Orders" history list live on any transition
    if (statusChanged && typeof loadUserHistory === 'function' && (currentUser || prev.phone)) {
      loadUserHistory().catch(() => {});
    }

    // Stop polling cleanly once terminal (delivered or cancelled)
    if (nextStage === 'delivered' || nextStage === 'cancelled') {
      stopOrderTrackingStreams({ keepBar: true });
    }

    return { changed: statusChanged, announced };
  }

  function stopOrderTrackingStreams({ keepBar = true } = {}) {
    if (orderRealtimeOff) {
      try { orderRealtimeOff(); } catch (e) {}
      orderRealtimeOff = null;
    }
    if (orderNotifRealtimeOff) {
      try { orderNotifRealtimeOff(); } catch (e) {}
      orderNotifRealtimeOff = null;
    }
    if (orderRealtimeChannel) {
      const channelName = `order-updates:${orderRealtimeChannel}`;
      try {
        insforge.realtime.unsubscribe(channelName);
      } catch (e) {}
      orderRealtimeChannel = null;
    }
    if (orderTrackingPollId) {
      clearInterval(orderTrackingPollId);
      orderTrackingPollId = null;
    }
    if (!keepBar) {
      clearActiveLiveOrderStorage();
      orderTrackingStore.state = {
        ...orderTrackingStore.state,
        isTracking: false,
        hasActiveOrder: false,
        barDismissed: true
      };
    }
  }

  function openOrderTrackingModal() {
    const prev = orderTrackingStore.state;
    if (!prev?.activeOrderId) return;
    orderTrackingStore.state = {
      ...prev,
      isTracking: true
    };
  }

  function closeOrderTrackingModal() {
    const prev = orderTrackingStore.state;
    orderTrackingStore.state = {
      ...prev,
      isTracking: false
    };
  }

  function renderFloatingLiveOrderBar(state) {
    const bar = document.getElementById('live-order-status-bar');
    if (!bar) return;

    const shouldShow = Boolean(state?.hasActiveOrder && state?.activeOrderId && !state?.barDismissed);
    if (!shouldShow) {
      bar.classList.remove('visible');
      return;
    }

    const stage = resolveCanonicalTrackingStage(
      state.status,
      state.deliveryStatus || state.orderData?.delivery_status
    );
    const num = state.orderNumber || state.orderData?.order_number || 'Order';

    const iconEl = document.getElementById('live-order-bar-icon');
    const dotEl = document.getElementById('live-order-bar-dot');
    const titleEl = document.getElementById('live-order-bar-title');
    const subEl = document.getElementById('live-order-bar-sub');

    bar.classList.remove('state-accepted', 'state-preparing', 'state-out', 'state-cancelled');
    if (dotEl) {
      dotEl.className = 'w-2 h-2 rounded-full animate-ping shrink-0';
    }

    if (stage === 'confirmed') {
      bar.classList.add('state-accepted');
      if (iconEl) iconEl.textContent = '✅';
      if (dotEl) dotEl.classList.add('bg-emerald-200');
      if (titleEl) titleEl.textContent = `✅ Order #${num} Accepted!`;
      if (subEl) subEl.textContent = 'Accepted by LIMRA! Preparing your food...';
    } else if (stage === 'preparing') {
      bar.classList.add('state-accepted');
      if (iconEl) iconEl.textContent = '👨‍🍳';
      if (dotEl) dotEl.classList.add('bg-emerald-200');
      if (titleEl) titleEl.textContent = `✅ Order #${num} Accepted · Cooking Now!`;
      if (subEl) subEl.textContent = 'LIMRA chefs are preparing your dishes hot & fresh';
    } else if (stage === 'ready') {
      bar.classList.add('state-preparing');
      if (iconEl) iconEl.textContent = '📦';
      if (dotEl) dotEl.classList.add('bg-teal-200');
      if (titleEl) titleEl.textContent = `✅ Order #${num} Ready!`;
      if (subEl) subEl.textContent = 'Freshly packed & ready at LIMRA counter';
    } else if (stage === 'out_for_delivery') {
      bar.classList.add('state-out');
      if (iconEl) iconEl.textContent = '🛵';
      if (dotEl) dotEl.classList.add('bg-indigo-200');
      if (titleEl) titleEl.textContent = `🛵 Order #${num} Out for Delivery!`;
      if (subEl) subEl.textContent = 'Rider is on the way to your location';
    } else if (stage === 'delivered') {
      bar.classList.add('state-accepted');
      if (iconEl) iconEl.textContent = '🎉';
      if (dotEl) dotEl.className = 'w-2 h-2 rounded-full bg-emerald-200 shrink-0';
      if (titleEl) titleEl.textContent = `🎉 Order #${num} Delivered!`;
      if (subEl) subEl.textContent = 'Enjoy your delicious meal from LIMRA!';
    } else if (stage === 'cancelled') {
      bar.classList.add('state-cancelled');
      if (iconEl) iconEl.textContent = '❌';
      if (dotEl) dotEl.className = 'w-2 h-2 rounded-full bg-red-200 shrink-0';
      if (titleEl) titleEl.textContent = `❌ Order #${num} Cancelled`;
      if (subEl) subEl.textContent = 'Tap Track Live for support help';
    } else {
      if (iconEl) iconEl.textContent = '🕒';
      if (dotEl) dotEl.classList.add('bg-amber-300');
      if (titleEl) titleEl.textContent = `🕒 Order #${num} Sent to Kitchen`;
      if (subEl) subEl.textContent = 'Waiting for LIMRA to accept — live sync active';
    }

    const cartBar = document.getElementById('floating-cart-bar');
    bar.classList.toggle('above-cart-bar', Boolean(cartBar?.classList.contains('visible')));
    bar.classList.add('visible');
  }

  window.syncActiveOrderFromRealtime = function(payload) {
    if (!payload || typeof payload !== 'object') return { matched: false, announced: false };
    const cur = orderTrackingStore.state;
    if (!cur?.activeOrderId) return { matched: false, announced: false };
    const targetId = payload.orderId || payload.order_id || payload.id || '';
    const targetNum = payload.order_number || '';
    const matchesOrder =
      (targetId && String(targetId) === String(cur.activeOrderId)) ||
      (targetNum && cur.orderNumber && String(targetNum) === String(cur.orderNumber));
    const derivedStatus = extractStatusFromNotificationPayload(payload);
    if (matchesOrder && (derivedStatus || payload.delivery_status)) {
      const res = applyLiveOrderStatusPatch(derivedStatus, payload.delivery_status, payload);
      return { matched: true, announced: Boolean(res?.announced) };
    }
    return { matched: false, announced: false };
  };

  async function subscribeToOrderUpdates(orderId, orderNumber, orderData = null, options = {}) {
    // Gracefully handle null or placeholder IDs to prevent websocket failures
    if (!orderId || orderId === '#N/A' || orderId === 'null' || orderId === 'undefined') {
      console.warn('[RealtimeTracking] Invalid tracking reference ID:', orderId);
      orderTrackingStore.state = {
        ...orderTrackingStore.state,
        activeOrderId: null,
        orderNumber: orderNumber || 'N/A',
        isTracking: false,
        hasActiveOrder: false,
        status: 'pending',
        deliveryStatus: null,
        orderData: null
      };
      return;
    }

    const shouldOpenModal = options?.openModal !== false;
    const cleanPhone = normalizeCleanPhone10(
      options?.phone ||
      orderData?.customer_phone ||
      orderData?.phone ||
      getActiveCustomerPhone() ||
      document.getElementById('order-customer-phone')?.value
    );

    stopOrderTrackingStreams({ keepBar: true });

    orderRealtimeChannel = orderId;
    const channelName = `order-updates:${orderId}`;

    let resolvedOrderData = orderData ? { ...orderData } : null;
    if (!resolvedOrderData) {
      const fetched = await fetchTrackedOrderStatusSafe(orderId, cleanPhone);
      if (fetched) resolvedOrderData = fetched;
    }

    const initialStatus = resolvedOrderData?.status || 'pending';
    const initialDeliveryStatus = resolvedOrderData?.delivery_status || null;
    const initialStage = resolveCanonicalTrackingStage(initialStatus, initialDeliveryStatus);
    const resolvedOrderNum = orderNumber || resolvedOrderData?.order_number || 'N/A';

    if (!lastAnnouncedStageByOrder.has(String(orderId))) {
      lastAnnouncedStageByOrder.set(String(orderId), initialStage);
    }

    const nextState = {
      activeOrderId: orderId,
      orderNumber: resolvedOrderNum,
      phone: cleanPhone,
      status: initialStatus,
      deliveryStatus: initialDeliveryStatus,
      acceptedAt: resolvedOrderData?.accepted_at || null,
      updatedAt: resolvedOrderData?.updated_at || new Date().toISOString(),
      isTracking: shouldOpenModal,
      hasActiveOrder: true,
      barDismissed: false,
      orderData: resolvedOrderData
    };
    orderTrackingStore.state = nextState;
    saveActiveLiveOrderToStorage(nextState);

    // If order is already terminal, don't start sockets or polling
    if (initialStage === 'delivered' || initialStage === 'cancelled') {
      return;
    }

    // Immediate RLS-safe sync check so reload or reopen gets instant live status
    if (cleanPhone.length === 10) {
      fetchTrackedOrderStatusSafe(orderId, cleanPhone).then((fresh) => {
        if (fresh && String(orderTrackingStore.state?.activeOrderId) === String(orderId)) {
          applyLiveOrderStatusPatch(fresh.status, fresh.delivery_status, fresh);
        }
      }).catch(() => {});
    }

    // Ensure phone-scoped customer-notifications channel is also active
    if (cleanPhone.length === 10 && typeof startNotificationListening === 'function') {
      startNotificationListening(cleanPhone).catch(() => {});
    }

    try {
      await insforge.realtime.connect();
      const subRes = await insforge.realtime.subscribe(channelName, {
        postgresChanges: [
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'orders',
            filter: `id=eq.${orderId}`,
            callback: (pgPayload) => {
              const row = pgPayload?.new;
              if (row && String(row.id) === String(orderId)) {
                console.log('[RealtimeTracking] Postgres change:', row.status, row.delivery_status);
                applyLiveOrderStatusPatch(row.status, row.delivery_status, row);
              }
            }
          }
        ]
      });

      // Listen for broadcast on order-updates:${orderId} (matches orderId / order_id / id)
      orderRealtimeOff = insforge.realtime.on('order_status_updated', (payload) => {
        const pid = payload?.orderId || payload?.order_id || payload?.id;
        if (payload && String(pid) === String(orderId)) {
          console.log('[RealtimeTracking] Broadcast status transition:', payload.status, payload.delivery_status);
          applyLiveOrderStatusPatch(payload.status, payload.delivery_status, payload);
        }
      });

      // Listen for broadcast on customer-notifications:${cleanPhone}
      orderNotifRealtimeOff = insforge.realtime.on('notification_created', (payload) => {
        window.syncActiveOrderFromRealtime?.(payload);
      });

      if (!subRes.error) {
        console.log(`[RealtimeTracking] Subscribed to realtime (broadcast + postgres_changes): ${channelName}`);
      } else {
        console.warn('[RealtimeTracking] Realtime channel returned error, relying on 4s RLS-safe poller:', subRes.error);
      }
    } catch (err) {
      console.warn('[RealtimeTracking] Realtime subscription degraded, relying on 4s RLS-safe poller:', err);
    }

    // ALWAYS run resilient 4s RLS-safe polling fallback while order is active
    startOrderTrackingPolling(orderId, cleanPhone, 4000);
  }

  function startOrderTrackingPolling(orderId, cleanPhone = '', intervalMs = 4000) {
    if (orderTrackingPollId) clearInterval(orderTrackingPollId);

    const runSyncTick = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const cur = orderTrackingStore.state;
      if (!cur?.activeOrderId || String(cur.activeOrderId) !== String(orderId)) {
        if (orderTrackingPollId) {
          clearInterval(orderTrackingPollId);
          orderTrackingPollId = null;
        }
        return;
      }
      const phoneToUse = normalizeCleanPhone10(cleanPhone || cur.phone || getActiveCustomerPhone());
      try {
        const data = await fetchTrackedOrderStatusSafe(orderId, phoneToUse);
        if (data) {
          applyLiveOrderStatusPatch(data.status, data.delivery_status, data);
        }
      } catch (e) {
        console.warn('[RealtimeTracking] Poller error:', e);
      }
    };

    orderTrackingPollId = setInterval(runSyncTick, intervalMs);

    if (!orderTrackingVisibilityBound && typeof document !== 'undefined') {
      orderTrackingVisibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && orderTrackingStore.state?.activeOrderId) {
          const st = orderTrackingStore.state;
          const stage = resolveCanonicalTrackingStage(st.status, st.deliveryStatus);
          if (stage !== 'delivered' && stage !== 'cancelled') {
            fetchTrackedOrderStatusSafe(st.activeOrderId, st.phone).then((fresh) => {
              if (fresh && String(orderTrackingStore.state?.activeOrderId) === String(st.activeOrderId)) {
                applyLiveOrderStatusPatch(fresh.status, fresh.delivery_status, fresh);
              }
            }).catch(() => {});
          }
        }
      });
    }
  }

  function unsubscribeFromOrderUpdates() {
    stopOrderTrackingStreams({ keepBar: false });
  }

  function resumeActiveLiveOrderTracking() {
    const saved = loadActiveLiveOrderFromStorage();
    if (!saved || !saved.id) return;
    const stage = resolveCanonicalTrackingStage(saved.status, saved.deliveryStatus);
    if (stage === 'delivered' || stage === 'cancelled') {
      orderTrackingStore.state = {
        ...orderTrackingStore.state,
        activeOrderId: saved.id,
        orderNumber: saved.orderNumber || 'N/A',
        phone: saved.phone || '',
        status: saved.status || stage,
        deliveryStatus: saved.deliveryStatus || null,
        acceptedAt: saved.acceptedAt || null,
        updatedAt: saved.updatedAt || null,
        isTracking: false,
        hasActiveOrder: true,
        barDismissed: false,
        orderData: saved.orderData || null
      };
      return;
    }
    subscribeToOrderUpdates(saved.id, saved.orderNumber, saved.orderData || {
      id: saved.id,
      order_number: saved.orderNumber,
      customer_phone: saved.phone,
      status: saved.status,
      delivery_status: saved.deliveryStatus,
      accepted_at: saved.acceptedAt,
      updated_at: saved.updatedAt
    }, { openModal: false, phone: saved.phone });
  }

  window.subscribeToOrderUpdates = subscribeToOrderUpdates;
  window.openOrderTrackingModal = openOrderTrackingModal;
  window.closeOrderTrackingModal = closeOrderTrackingModal;

  // Subscribe reactive UIs
  upiVerificationStore.subscribe((state) => {
    const statusOverlay = document.getElementById('upi-status-overlay');
    const overlayLoader = document.getElementById('upi-overlay-loader');
    const overlaySuccess = document.getElementById('upi-overlay-success');
    const overlayPending = document.getElementById('upi-overlay-pending');
    const overlayFailed = document.getElementById('upi-overlay-failed');

    if (!statusOverlay) return;

    if (state.isVerifying) {
      statusOverlay.classList.remove('pointer-events-none', 'opacity-0');
    } else if (state.status === 'idle') {
      statusOverlay.classList.add('pointer-events-none', 'opacity-0');
    }

    if (overlayLoader) overlayLoader.classList.toggle('hidden', state.status !== 'verifying');
    if (overlaySuccess) overlaySuccess.classList.toggle('hidden', state.status !== 'success');
    if (overlayPending) overlayPending.classList.toggle('hidden', state.status !== 'pending');
    if (overlayFailed) overlayFailed.classList.toggle('hidden', state.status !== 'failed');

    if (state.status === 'failed') {
      const failedMsgEl = document.getElementById('upi-failed-message');
      if (failedMsgEl) failedMsgEl.textContent = state.message || 'Payment verification failed.';
    }
  });

  orderTrackingStore.subscribe((state) => {
    // Always keep the persistent Floating Live Order Status Bar synchronized
    renderFloatingLiveOrderBar(state);

    const modal = document.getElementById('order-tracking-modal');
    const numberEl = document.getElementById('track-order-number');
    const statusTextEl = document.getElementById('track-status-text');
    
    if (!modal) return;

    if (state.isTracking) {
      modal.classList.remove('pointer-events-none', 'opacity-0');
      modal.querySelector('#order-tracking-content').classList.remove('scale-95');
      modal.querySelector('#order-tracking-content').classList.add('scale-100');
    } else {
      modal.classList.add('pointer-events-none', 'opacity-0');
      modal.querySelector('#order-tracking-content').classList.add('scale-95');
      modal.querySelector('#order-tracking-content').classList.remove('scale-100');
      return;
    }

    if (numberEl) numberEl.textContent = `#${state.orderNumber}`;

    const statusHierarchy = ['pending', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'delivered'];
    const currentStatus = resolveCanonicalTrackingStage(
      state.status,
      state.deliveryStatus || state.orderData?.delivery_status
    );
    
    const currentIndex = statusHierarchy.indexOf(currentStatus);

    const statusHeadingEl = document.getElementById('track-status-heading');
    const statusIconEl = document.getElementById('track-status-icon');
    const acceptedBannerEl = document.getElementById('track-accepted-banner');
    const acceptedBannerTitleEl = document.getElementById('track-accepted-banner-title');
    const acceptedBannerSubEl = document.getElementById('track-accepted-banner-sub');

    if (currentStatus === 'cancelled') {
      if (statusHeadingEl) statusHeadingEl.textContent = 'Order Cancelled ❌';
      if (statusTextEl) statusTextEl.textContent = 'This order was cancelled by restaurant.';
      if (statusIconEl) statusIconEl.textContent = '❌';
      if (acceptedBannerEl) acceptedBannerEl.classList.add('hidden');
    } else if (currentStatus === 'pending') {
      if (statusHeadingEl) statusHeadingEl.textContent = 'Order Placed & Waiting Confirmation';
      if (statusTextEl) statusTextEl.textContent = 'We have forwarded your order to LIMRA kitchen.';
      if (statusIconEl) statusIconEl.textContent = '🕒';
      if (acceptedBannerEl) acceptedBannerEl.classList.add('hidden');
    } else if (currentStatus === 'confirmed') {
      if (statusHeadingEl) statusHeadingEl.textContent = '✅ Order Accepted!';
      if (statusTextEl) statusTextEl.textContent = '✅ Order Accepted by LIMRA! Preparing your food...';
      if (statusIconEl) statusIconEl.textContent = '✅';
      if (acceptedBannerEl) {
        acceptedBannerEl.classList.remove('hidden');
        if (acceptedBannerTitleEl) acceptedBannerTitleEl.textContent = '✅ Order Accepted by LIMRA! Preparing your food...';
        if (acceptedBannerSubEl) acceptedBannerSubEl.textContent = 'Restaurant confirmed your order and fired the kitchen ticket.';
      }
    } else if (currentStatus === 'preparing') {
      if (statusHeadingEl) statusHeadingEl.textContent = '✅ Order Accepted · Cooking in Kitchen 🍲';
      if (statusTextEl) statusTextEl.textContent = 'Master chefs are preparing your dishes fresh & hot.';
      if (statusIconEl) statusIconEl.textContent = '👨‍🍳';
      if (acceptedBannerEl) {
        acceptedBannerEl.classList.remove('hidden');
        if (acceptedBannerTitleEl) acceptedBannerTitleEl.textContent = '✅ Order Accepted by LIMRA! Your food is cooking now...';
        if (acceptedBannerSubEl) acceptedBannerSubEl.textContent = 'Chefs are preparing your dishes fresh from the handi & tandoor.';
      }
    } else if (currentStatus === 'ready') {
      if (statusHeadingEl) statusHeadingEl.textContent = 'Ready for Pickup / Dispatch 📦';
      if (statusTextEl) statusTextEl.textContent = 'Your order is freshly packed and ready at the counter.';
      if (statusIconEl) statusIconEl.textContent = '📦';
      if (acceptedBannerEl) {
        acceptedBannerEl.classList.remove('hidden');
        if (acceptedBannerTitleEl) acceptedBannerTitleEl.textContent = '✅ Order Accepted & Ready for Dispatch!';
        if (acceptedBannerSubEl) acceptedBannerSubEl.textContent = 'Your food is packed hot and waiting at the counter.';
      }
    } else if (currentStatus === 'out_for_delivery') {
      if (statusHeadingEl) statusHeadingEl.textContent = 'Out for Delivery! 🛵';
      if (statusTextEl) statusTextEl.textContent = 'Delivery partner is on the way to your destination.';
      if (statusIconEl) statusIconEl.textContent = '🛵';
      if (acceptedBannerEl) {
        acceptedBannerEl.classList.remove('hidden');
        if (acceptedBannerTitleEl) acceptedBannerTitleEl.textContent = '🛵 Order On The Way!';
        if (acceptedBannerSubEl) acceptedBannerSubEl.textContent = 'Your rider has picked up the order from LIMRA.';
      }
    } else if (currentStatus === 'delivered') {
      if (statusHeadingEl) statusHeadingEl.textContent = 'Order Delivered! 🎉';
      if (statusTextEl) statusTextEl.textContent = 'Enjoy your delicious meal! Bon appétit!';
      if (statusIconEl) statusIconEl.textContent = '🎉';
      if (acceptedBannerEl) {
        acceptedBannerEl.classList.remove('hidden');
        if (acceptedBannerTitleEl) acceptedBannerTitleEl.textContent = '🎉 Order Delivered Successfully!';
        if (acceptedBannerSubEl) acceptedBannerSubEl.textContent = 'Thank you for ordering from LIMRA Restaurant!';
      }
    } else {
      if (statusHeadingEl) statusHeadingEl.textContent = `Order Status: ${state.status}`;
      if (statusTextEl) statusTextEl.textContent = `Current status: ${state.status}`;
      if (acceptedBannerEl) acceptedBannerEl.classList.add('hidden');
    }

    statusHierarchy.forEach((status, idx) => {
      const stepEl = document.getElementById(`track-step-${status}`);
      if (!stepEl) return;
      
      const circle = stepEl.querySelector('.step-circle');
      const title = stepEl.querySelector('.step-title');

      if (!circle || !title) return;

      if (currentStatus === 'cancelled') {
        circle.className = 'absolute -left-6 w-6 h-6 rounded-full flex items-center justify-center border-2 border-red-500 bg-red-50 text-red-600 text-[10px] font-bold step-circle z-10';
        circle.innerHTML = '✕';
        title.className = 'text-xs font-bold text-red-600 step-title';
      } else if (idx < currentIndex) {
        circle.className = 'absolute -left-6 w-6 h-6 rounded-full flex items-center justify-center border-2 border-emerald-700 bg-emerald-700 text-white text-[10px] font-bold step-circle z-10';
        circle.innerHTML = '✓';
        title.className = 'text-xs font-bold text-emerald-800 step-title';
      } else if (idx === currentIndex) {
        if (status === 'confirmed') {
          circle.className = 'absolute -left-6 w-6 h-6 rounded-full flex items-center justify-center border-2 border-emerald-600 bg-emerald-600 text-white text-[10px] font-black step-circle active-step animate-pulse z-10';
          circle.innerHTML = '✓';
          title.className = 'text-xs font-extrabold text-emerald-700 step-title';
        } else {
          circle.className = 'absolute -left-6 w-6 h-6 rounded-full flex items-center justify-center border-2 border-amber-600 bg-amber-50 text-amber-800 text-[10px] font-black step-circle active-step animate-pulse z-10';
          circle.innerHTML = (idx + 1).toString();
          title.className = 'text-xs font-extrabold text-amber-800 step-title';
        }
      } else {
        circle.className = 'absolute -left-6 w-6 h-6 rounded-full flex items-center justify-center border-2 border-stone-300 bg-white text-stone-400 text-[10px] font-bold step-circle z-10';
        circle.innerHTML = (idx + 1).toString();
        title.className = 'text-xs font-bold text-stone-400 step-title';
      }
    });

    const progressLine = document.getElementById('track-progress-line');
    if (progressLine) {
      if (currentStatus === 'cancelled') {
        progressLine.style.background = '#fecaca';
      } else {
        const denom = Math.max(1, statusHierarchy.length - 1);
        const percent = currentIndex >= 0 ? (currentIndex / denom) * 100 : 0;
        progressLine.style.background = `linear-gradient(to bottom, #c8860a ${percent}%, #e7e0d6 ${percent}%)`;
      }
    }

    // Render Items Breakdown in Modal
    const itemsListEl = document.getElementById('track-items-list');
    if (itemsListEl && state.orderData) {
      const rawItems = state.orderData.items || state.orderData.order_items || [];
      if (rawItems.length > 0) {
        itemsListEl.innerHTML = rawItems.map(it => {
          const qty = Number(it.quantity || it.qty || 1);
          const price = Number(it.line_total || ((it.unit_price || it.price || 0) * qty) || 0);
          return `
            <div class="flex items-center justify-between py-1 text-slate-700">
              <span class="font-medium flex items-center gap-1.5">
                <span class="text-emerald-700 font-extrabold text-[11px]">${qty}x</span>
                <span class="text-slate-800">${escapeHtml(it.item_name || it.name || 'Dish')}</span>
              </span>
              <span class="font-bold text-slate-900">₹${price}</span>
            </div>
          `;
        }).join('');
      } else {
        itemsListEl.innerHTML = `<p class="text-[11px] text-slate-400 italic py-1">Dishes recorded in order ticket</p>`;
      }
    }

    // Total Bill in Tracking Modal
    const billTotalEl = document.getElementById('track-bill-total');
    if (billTotalEl) {
      const amt = state.orderData?.total_amount || 0;
      billTotalEl.textContent = '₹' + Number(amt).toLocaleString('en-IN');
    }

    // Payment Badge in Tracking Modal
    const payBadgeEl = document.getElementById('track-payment-badge');
    if (payBadgeEl) {
      const isPaid = (state.orderData?.payment_status === 'paid');
      payBadgeEl.className = isPaid
        ? 'text-[10px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200'
        : 'text-[10px] font-bold px-2 py-0.5 rounded-full border bg-slate-100 text-slate-700 border-slate-200';
      payBadgeEl.textContent = isPaid ? '✓ PAID ONLINE' : '💵 CASH ON DELIVERY';
    }

    // Delivery Address in Tracking Modal
    const addrEl = document.getElementById('track-delivery-address');
    if (addrEl) {
      let addr = state.orderData?.delivery_address || '';
      if (!addr && state.orderData?.notes) {
        const m = state.orderData.notes.match(/Address:\s*([^|]+)/i);
        if (m) addr = m[1].trim();
      }
      addrEl.textContent = addr || (state.orderData?.order_type === 'table' ? `Table ${state.orderData.table_number || ''}` : 'Self Pickup at Restaurant');
    }

    // Repeat Order button handler
    const repBtn = document.getElementById('track-repeat-btn');
    if (repBtn) {
      repBtn.onclick = () => {
        const itms = state.orderData?.items || state.orderData?.order_items || [];
        closeOrderTrackingModal();
        reorderItemsToCart(itms);
      };
    }

    // WhatsApp Help button handler
    const waBtn = document.getElementById('track-wa-btn');
    if (waBtn) {
      const waMsg = `Hi Limra Restaurant, I have a query regarding my Order #${state.orderNumber}.`;
      waBtn.href = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(waMsg)}`;
    }
  });

  // UTR Countdown timer & verification
  let countdownInterval = null;
  function startPendingCountdown(utr, grandTotal) {
    let count = 10;
    const countEl = document.getElementById('upi-pending-countdown');
    if (countEl) countEl.textContent = count;

    if (countdownInterval) clearInterval(countdownInterval);
    countdownInterval = setInterval(async () => {
      count--;
      if (countEl) countEl.textContent = count;

      if (count <= 0) {
        clearInterval(countdownInterval);
        await executeUpiVerification(utr, grandTotal);
      }
    }, 1000);
  }

  async function executeUpiVerification(utr, grandTotal) {
    upiVerificationStore.state = {
      isVerifying: true,
      status: 'verifying',
      message: ''
    };

    try {
      const res = await insforge.database.rpc('verify_upi_payment', {
        p_amount: grandTotal,
        p_payee: '7501299357@ybl',
        p_utr_or_txn: utr
      });

      if (res.error) throw new Error(res.error.message || 'Verification failed');

      const data = res.data;
      if (data.status === 'success') {
        upiVerificationStore.state = {
          isVerifying: true,
          status: 'success',
          message: ''
        };
        
        await new Promise(r => setTimeout(r, 1500));
        
        upiVerificationStore.state = {
          isVerifying: false,
          status: 'idle',
          message: ''
        };

        const modal = document.getElementById('upi-payment-modal');
        modal.classList.add('pointer-events-none', 'opacity-0');
        modal.querySelector('#upi-modal-content').classList.add('scale-95');

        await saveAndCompleteOrder(utr);
      } else if (data.status === 'pending') {
        upiVerificationStore.state = {
          isVerifying: true,
          status: 'pending',
          message: data.message
        };
        startPendingCountdown(utr, grandTotal);
      } else {
        upiVerificationStore.state = {
          isVerifying: true,
          status: 'failed',
          message: data.message || 'Payment verification failed.'
        };
      }
    } catch (err) {
      upiVerificationStore.state = {
        isVerifying: true,
        status: 'failed',
        message: err.message || 'Network error verifying payment.'
      };
    }
  }

  // Setup failed payment retry UI binding
  document.getElementById('upi-failed-retry-btn').addEventListener('click', () => {
    upiVerificationStore.state = { isVerifying: false, status: 'idle', message: '' };
  });

  // Setup close tracking modal binding (keeps live background sync + floating status bar active!)
  document.getElementById('track-close-btn')?.addEventListener('click', () => {
    closeOrderTrackingModal();
  });

  // Backdrop click listener to close order tracking modal while keeping live background sync running
  document.getElementById('order-tracking-modal')?.addEventListener('click', (e) => {
    if (e.target === document.getElementById('order-tracking-modal')) {
      closeOrderTrackingModal();
    }
  });

  // Persistent Floating Live Order Status Bar bindings
  document.getElementById('live-order-bar-track-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openOrderTrackingModal();
  });
  document.getElementById('live-order-bar-dismiss-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = orderTrackingStore.state;
    const stage = resolveCanonicalTrackingStage(cur?.status, cur?.deliveryStatus);
    if (stage === 'delivered' || stage === 'cancelled') {
      unsubscribeFromOrderUpdates();
    } else {
      orderTrackingStore.state = {
        ...cur,
        barDismissed: true
      };
    }
  });
  document.getElementById('live-order-status-bar')?.addEventListener('click', (e) => {
    if (e.target.closest('#live-order-bar-dismiss-btn')) return;
    openOrderTrackingModal();
  });

  // Place order (saved to admin dashboard)
  document.getElementById('place-order-btn').addEventListener('click', async () => {
    if (!storeAcceptingOnlineOrders) {
      showToast('LIMRA Kitchen is currently paused for online orders. Please check back soon or call 097390 83418.', 'warning', 4500);
      return;
    }
    if (cart.length === 0) { alert('Your cart is empty! Add some items first.'); return; }
    if (isDelivery && !isDeliveryAvailable()) {
      showToast('Delivery is currently outside service hours. Please select Self Pickup.', 'warning', 4500);
      return;
    }
    const name    = document.getElementById('order-customer-name').value.trim();
    const phone   = document.getElementById('order-customer-phone').value.trim();
    const email   = document.getElementById('order-customer-email').value.trim();
    const address = document.getElementById('order-address')?.value?.trim() || '';
    const notes   = document.getElementById('order-notes').value.trim();
    const km      = parseFloat(document.getElementById('order-distance')?.value) || 0;
    const subtotal = getCartSubtotal();
    const charge  = getDeliveryCharge();
    const taxes   = getTaxesAmount();
    const payment = getSelectedPaymentMethod();

    const lat     = parseFloat(document.getElementById('order-latitude')?.value) || null;
    const lng     = parseFloat(document.getElementById('order-longitude')?.value) || null;
    const landmark = document.getElementById('order-landmark')?.value?.trim() || null;
    const deliveryNotes = document.getElementById('order-delivery-notes')?.value?.trim() || null;
    const locationVerified = document.getElementById('order-location-verified')?.value === 'true';

    if (!name) {
      alert('Please enter your full name.');
      return;
    }

    // Strict Phone Number validation (exactly 10-digit format, digits only, starting with 6-9)
    const phoneRegex = /^[6-9]\d{9}$/;
    if (!phoneRegex.test(phone)) {
      alert('Please enter a valid 10-digit phone number (digits only, e.g. 9876543210).');
      return;
    }

    if (email && !email.includes('@')) {
      alert('Please enter a valid email address.');
      return;
    }
    
    // Mandatory Map-Fetched GPS Location Gate on Delivery Orders + Distance Range Validation
    let validatedLat = null;
    let validatedLng = null;
    let deliveryFeeBreakdown = getDeliveryFeeBreakdown({ latitude: lat, longitude: lng, distanceKm: km, subtotal });

    if (isDelivery) {
      const hasValidCoords = lat !== null && !isNaN(lat) && lng !== null && !isNaN(lng);
      if (!address || !hasValidCoords || !locationVerified) {
        showToast('📍 Please fetch your current GPS location or pin it on the map to verify your delivery address & fee.', 'warning', 4500);
        openMapModal({ mandatory: true });
        return;
      }
      if (lat < 21.0 || lat > 23.0 || lng < 86.5 || lng > 88.5) {
        showToast('Pinned location must be within the Egra service region. Please re-pin on the map.', 'error');
        openMapModal({ mandatory: true });
        return;
      }
      validatedLat = parseFloat(lat.toFixed(6));
      validatedLng = parseFloat(lng.toFixed(6));
      deliveryFeeBreakdown = computeDistanceDeliveryFee({
        latitude: validatedLat,
        longitude: validatedLng,
        subtotal,
        config: liveDeliveryPricing
      });
      if (!deliveryFeeBreakdown.withinRange) {
        showToast(`Sorry, your location is ${deliveryFeeBreakdown.distanceKm.toFixed(1)} km away (max ${deliveryFeeBreakdown.maxDistanceKm} km). Please switch to Self-Pickup!`, 'warning', 5000);
        return;
      }
      const distMinCheck = evaluateCartDistanceMinOrder(deliveryFeeBreakdown.distanceKm, subtotal);
      if (!distMinCheck.allowed) {
        const tierKm = Number(distMinCheck.thresholdKm || (deliveryFeeBreakdown.distanceKm > 10 ? 10 : 5));
        const msg = `Minimum ₹${Math.round(distMinCheck.requiredMin).toLocaleString('en-IN')} food order required (excluding delivery charge) for delivery beyond ${tierKm} km — Add ₹${Math.ceil(distMinCheck.shortfall).toLocaleString('en-IN')} more.`;
        showToast(msg, 'warning', 5500);
        const errStatusEl = document.getElementById('order-status-msg');
        if (errStatusEl) {
          errStatusEl.textContent = msg;
          errStatusEl.style.color = '#dc2626';
          errStatusEl.classList.remove('hidden');
        }
        updateCartUI();
        return;
      }
    }

    const effectiveKm = isDelivery ? deliveryFeeBreakdown.distanceKm : 0;
    const effectiveLateNightFee = isDelivery ? deliveryFeeBreakdown.lateNightFee : 0;
    const emailNote = email ? `[EMAIL: ${email}]` : '';
    const paymentNote = payment ? `[PAYMENT: ${payment}]` : '';
    const finalTaxes = getTaxesAmount();
    const finalCharge = isDelivery ? deliveryFeeBreakdown.totalDeliveryFee : 0;
    const finalDiscount = getCouponDiscountAmount();
    const deliveryNote = isDelivery
      ? `[DELIVERY] Address: ${address} | Selected Area: ${selectedDeliveryArea ? (selectedDeliveryArea.charAt(0).toUpperCase() + selectedDeliveryArea.slice(1)) : 'GPS Pin'} | Distance: ${effectiveKm.toFixed(1)} km | Delivery charge: ₹${finalCharge}${effectiveLateNightFee > 0 ? ` (incl. Late Night ₹${effectiveLateNightFee})` : ''}`
      : '[SELF PICKUP]';

    const taxNote = `[CGST: 2.5%] [SGST: 2.5%]`;
    const discountNote = finalDiscount > 0 ? `[DISCOUNT_PCT: ${appliedCoupon ? appliedCoupon.discount_pct : 0}%] [DISCOUNT_AMT: ${finalDiscount}]` : '';
    const feeNote = finalCharge > 0 ? `[DELIVERY_FEE: ${finalCharge}]` : '';
    const distTagNote = isDelivery && effectiveKm > 0 ? `[DISTANCE_KM: ${effectiveKm.toFixed(1)}]` : '';
    const lateTagNote = isDelivery && effectiveLateNightFee > 0 ? `[LATE_NIGHT_FEE: ${effectiveLateNightFee}]` : '';
    const gpsTagNote = isDelivery && validatedLat !== null && validatedLng !== null ? `[GPS: ${validatedLat},${validatedLng}]` : '';
    const combinedNotes = [deliveryNote, emailNote, paymentNote, taxNote, discountNote, feeNote, distTagNote, lateTagNote, gpsTagNote, notes].filter(Boolean).join(' | ');

    const btn = document.getElementById('place-order-btn');
    const statusEl = document.getElementById('order-status-msg');
    btn.disabled = true;
    btn.innerHTML = `
      <svg class="animate-spin -ml-1 mr-2 h-4 w-4 text-white inline-block" fill="none" viewBox="0 0 24 24">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
      </svg> Placing order...
    `;

    const cartSnapshot = [...cart];

    // Strictly food items and their base prices (no tax/fee/discount pseudo line items)
    const foodItems = cart.map(c => {
      const isCombo = typeof c.id === 'string' && c.id.startsWith('combo-');
      return {
        id: c.id,
        name: isCombo ? `🍱 [COMBO] ${c.name}` : c.name,
        price: Number(c.price),
        qty: Number(c.qty)
      };
    });

    const buildCheckoutOrderPayload = ({
      paymentMethodVal,
      paymentStatusVal,
      txnRefVal = null,
      paymentNoteVal
    }) => {
      const updatedCombinedNotes = [deliveryNote, emailNote, paymentNoteVal, taxNote, discountNote, feeNote, distTagNote, lateTagNote, gpsTagNote, notes].filter(Boolean).join(' | ');
      return {
        customerName: name,
        customerPhone: phone,
        items: foodItems,
        notes: updatedCombinedNotes,
        deliveryAddress: isDelivery ? address : null,
        delivery_address: isDelivery ? address : null,
        latitude: validatedLat,
        longitude: validatedLng,
        landmark: landmark,
        deliveryNotes: deliveryNotes,
        locationVerified: isDelivery ? true : locationVerified,
        distance_km: effectiveKm,
        delivery_fee: finalCharge,
        late_night_fee: effectiveLateNightFee,
        orderType: isDelivery ? 'delivery' : 'pickup',
        paymentMethod: paymentMethodVal,
        paymentStatus: paymentStatusVal,
        txnRef: txnRefVal
      };
    };

    const saveAndCompleteOrder = async (utrVal = null, preCreatedOrder = null) => {
      try {
        const isPaid = !!utrVal;
        const finalPaymentStatus = isPaid ? 'paid' : 'unpaid';
        const finalPaymentMethod = isPaid ? 'online' : (payment.toLowerCase().includes('card') ? 'card' : 'cash');
        const paymentNote = isPaid
          ? `[PAYMENT: Online (Razorpay) - PAID (Txn: ${utrVal})]`
          : `[PAYMENT: ${payment} - UNPAID]`;

        const payload = buildCheckoutOrderPayload({
          paymentMethodVal: finalPaymentMethod,
          paymentStatusVal: finalPaymentStatus,
          txnRefVal: utrVal,
          paymentNoteVal: paymentNote
        });
        const updatedCombinedNotes = payload.notes;

        const order = preCreatedOrder
          ? { ...preCreatedOrder, payment_status: finalPaymentStatus, payment_method: finalPaymentMethod, txn_ref: utrVal || preCreatedOrder.txn_ref }
          : await saveOrder(payload);

        // 1. Auto-save profile & multi-address book to server if user is logged in and privacy allows
        if (currentUser && userProfile?.privacy_prefs?.save_addresses !== false) {
          try {
            const addrLine = address || userProfile?.address || '';
            const addressObj = {
              id: userProfile?.default_address_id || 'primary-address',
              label: 'Home',
              address_line: addrLine,
              address: addrLine,
              delivery_area: selectedDeliveryArea || userProfile?.delivery_area || null,
              landmark: landmark || userProfile?.landmark || '',
              latitude: validatedLat || userProfile?.latitude || null,
              longitude: validatedLng || userProfile?.longitude || null,
              delivery_notes: deliveryNotes || userProfile?.delivery_notes || '',
              location_verified: locationVerified || userProfile?.location_verified || false,
              is_default: true
            };
            const updatedBook = (addrLine || addressObj.delivery_area)
              ? upsertAddressInBook(userProfile?.addresses || [], addressObj)
              : normalizeAddressBook(userProfile?.addresses || []);
            const defaultEntry = updatedBook.find((a) => a.is_default) || updatedBook[0] || addressObj;
            const token = await getSessionAccessToken();
            let syncedProfile = null;
            if (token) {
              syncedProfile = await saveCustomerProfileToServer(token, {
                name: name || userProfile?.name || currentUser.name || 'Customer',
                phone: phone || userProfile?.phone || undefined,
                email: (currentUser.email && currentUser.email.endsWith('@limraresturent.in')) ? undefined : (currentUser.email || email || undefined),
                addresses: updatedBook,
                default_address_id: defaultEntry?.id || null
              }).catch(() => null);
            }
            userProfile = {
              ...userProfile,
              ...(syncedProfile || {}),
              addresses: updatedBook,
              default_address_id: defaultEntry?.id || null,
              address: defaultEntry?.address || addressObj.address,
              delivery_area: defaultEntry?.delivery_area || addressObj.delivery_area,
              landmark: defaultEntry?.landmark || addressObj.landmark,
              latitude: defaultEntry?.latitude ?? addressObj.latitude,
              longitude: defaultEntry?.longitude ?? addressObj.longitude,
              location_verified: defaultEntry?.location_verified ?? addressObj.location_verified
            };
            try { localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile)); } catch (e) {}
            renderAuthUI();
            updateCheckoutAuthBanner();
            loadUserHistory();
          } catch (profErr) {
            console.warn('[Checkout] Failed to save profile for logged-in user:', profErr);
          }
        }

        if (appliedCoupon && appliedCoupon.code) {
          try {
            const { data: current } = await insforge.database
              .from('coupons')
              .select('used_count')
              .eq('code', appliedCoupon.code);
            const newCount = (current && current[0] ? Number(current[0].used_count) || 0 : 0) + 1;
            await insforge.database
              .from('coupons')
              .update({ used_count: newCount })
              .eq('code', appliedCoupon.code);
          } catch (couponErr) {
            console.warn('[Checkout] Failed to increment coupon usage count:', couponErr);
          }
        }
        const isPendingOffline = !!order?.isLocalPending;
        const orderLabel = isPendingOffline
          ? 'Offline Order Queued'
          : (order?.order_number ? `Order #${order.order_number}` : 'Your order');

        if (isPendingOffline) {
          statusEl.textContent = `Order Queued Offline (Sync Pending). We will confirm when connection returns.`;
          statusEl.style.color = '#f59e0b';
        } else {
          statusEl.textContent = `${orderLabel} placed! We will confirm soon.`;
          statusEl.style.color = 'var(--color-accent)';
        }
        statusEl.classList.remove('hidden');

        // Save customer details to localStorage for future orders (including verified GPS pin!)
        const savedDetails = {
          name,
          phone,
          email,
          address,
          landmark,
          delivery_notes: deliveryNotes,
          latitude: validatedLat,
          longitude: validatedLng,
          location_verified: Boolean(isDelivery && validatedLat !== null && validatedLng !== null),
          isDelivery,
          distance: effectiveKm,
          selectedDeliveryArea
        };
        localStorage.setItem('limra-customer-details', JSON.stringify(savedDetails));
        initSavedAddressLoading(); // Refresh loading state
        
        if (!isPendingOffline) {
          // Activate notifications listening immediately for checkout phone
          startNotificationListening();

          // Send Automatic HTML Email Receipt to Customer
          if (email) {
            try {
              const orderItemsMap = cartSnapshot.map(item => ({
                item_name: item.name,
                quantity: item.qty,
                unit_price: item.price,
                line_total: item.price * item.qty
              }));
              const emailHtml = generateOrderPlacedHtml(order, orderItemsMap);
              await sendEmailNotification(email, `🛒 Order #${order.order_number} Received - LIMRA Restaurant`, emailHtml);
            } catch (emailErr) {
              console.warn('[Checkout] Background automatic email notification failed:', emailErr);
            }
          }
        }

        // WhatsApp Confirmation Link
        let waMsg = `Hello! My order is placed successfully at SK Arif (Limra Restaurant).\n\n*Order Details:*\n• Name: ${name}\n• Phone: ${phone}\n• Email: ${email || 'None'}\n`;
        let orderItemsText = '';
        cartSnapshot.forEach(item => {
          const totalVal = item.price * item.qty;
          const formattedPrice = totalVal < 0 ? `-₹${Math.abs(totalVal)}` : `₹${totalVal}`;
          orderItemsText += `• ${item.name} x${item.qty} = ${formattedPrice}\n`;
        });
        orderItemsText += `\n*Subtotal: ₹${subtotal}*`;
        if (isDelivery) {
          if (selectedDeliveryArea && selectedDeliveryArea !== 'custom') {
            const areaLabel = selectedDeliveryArea.charAt(0).toUpperCase() + selectedDeliveryArea.slice(1);
            orderItemsText += `\n🛵 *Delivery Charge: ₹${charge}* (Area: ${areaLabel})`;
          } else {
            orderItemsText += `\n*Delivery Charge: ₹${charge}*`;
          }
          orderItemsText += `\n*Taxes (5% GST Incl.): ₹${(Number(taxes) || 0).toFixed(2)}*`;
          orderItemsText += `\n*Grand Total: ${formatBillAmount(getCartTotal())}*`;
          if (address) orderItemsText += `\n📍 *Deliver to:* ${address}`;
        } else {
          orderItemsText += `\n*Taxes (5% GST Incl.): ₹${(Number(taxes) || 0).toFixed(2)}*`;
          orderItemsText += `\n*Total: ${formatBillAmount(getCartTotal())}* (Self Pickup — Free)`;
        }
        orderItemsText += `\n💳 *Payment Mode:* ${payment}`;
        waMsg += orderItemsText + `\n\nMy order is successfully booked. Please confirm my order and contact me as soon as possible! Thank you! 🙏`;
        const waUrl = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(waMsg)}`;

        // Email (mailto) Link
        const emailSubject = `Order Confirmed successfully! - SK Arif (${orderLabel})`;
        let emailBody = `Dear Restaurant Management,\n\nI have successfully placed an order on your website.\n\nOrder Details:\n---------------------------------------------\nReference: ${orderLabel}\nName: ${name}\nPhone: ${phone}\nEmail: ${email || 'None'}\n`;
        if (isDelivery) {
          emailBody += `Delivery Address: ${address}\n`;
          emailBody += `Delivery Charge: Rs ${charge}\n`;
        } else {
          emailBody += `Delivery Option: Self Pickup (Free)\n`;
        }
        emailBody += `Payment Mode: ${payment}\n`;
        emailBody += `\nOrder Summary:\n`;
        cartSnapshot.forEach(item => {
          const totalVal = item.price * item.qty;
          const formattedPrice = totalVal < 0 ? `-Rs ${Math.abs(totalVal)}` : `Rs ${totalVal}`;
          emailBody += `• ${item.name} x${item.qty} = ${formattedPrice}\n`;
        });
        emailBody += `\nSubtotal: Rs ${subtotal}\nTaxes (5% GST Incl.): Rs ${(Number(taxes) || 0).toFixed(2)}\nGrand Total: Rs ${(Number(getCartTotal()) || 0).toFixed(2)}\n---------------------------------------------\n\nMy order is successfully booked. Please contact me as soon as possible to confirm and deliver.\n\nBest regards,\n${name}`;
        const emailUrl = `mailto:limrarestaurant99@gmail.com?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`;

        // Show Success Modal
        if (isPendingOffline) {
          showSuccessModal({
            title: `Order Queued (Offline)`,
            message: `You are currently offline. Your order is safely saved on this device and will automatically synchronize with the restaurant as soon as internet connection is restored.`,
            emailUrl: null
          });
        } else {
          showSuccessModal({
            title: `${orderLabel} Placed Successfully!`,
            message: `Your order has been successfully recorded in our system. You can get an email receipt or view your order status below.`,
            emailUrl
          });
        }

        // Trigger active tracking view only for confirmed online orders
        if (!isPendingOffline && order?.id) {
          subscribeToOrderUpdates(order.id, order.order_number, {
            ...order,
            customer_name: name,
            customer_phone: phone,
            items: cartSnapshot.map(item => ({ item_name: item.name, quantity: item.qty, line_total: item.price * item.qty, unit_price: item.price })),
            delivery_address: address,
            notes: updatedCombinedNotes,
            payment_status: finalPaymentStatus,
            payment_method: finalPaymentMethod,
            total_amount: getCartTotal(),
            created_at: new Date().toISOString()
          });
        }

        clearCart();
        document.getElementById('order-customer-name').value = '';
        document.getElementById('order-customer-phone').value = '';
        document.getElementById('order-customer-email').value = '';
        if (document.getElementById('order-address')) document.getElementById('order-address').value = '';
        if (document.getElementById('order-distance')) document.getElementById('order-distance').value = '';
        const areaSelect = document.getElementById('order-delivery-area');
        if (areaSelect) areaSelect.value = '';
        selectedDeliveryArea = '';
        document.getElementById('order-notes').value = '';
        deliveryKm = 0;
        showStep(1); // Reset to step 1
        setTimeout(() => statusEl.classList.add('hidden'), 5000);
      } catch (err) {
        console.error('Order error:', err);
        const detail = err?.message || 'Please try again.';
        statusEl.textContent = `Order failed: ${detail}`;
        statusEl.style.color = 'var(--color-red-badge)';
        statusEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        updateCartUI();
      }
    };

    function ensureRazorpayLoaded() {
      return new Promise((resolve, reject) => {
        if (typeof window !== 'undefined' && window.Razorpay) {
          return resolve(window.Razorpay);
        }
        const existingScript = document.querySelector('script[src*="checkout.razorpay.com"]');
        if (existingScript) {
          existingScript.addEventListener('load', () => resolve(window.Razorpay));
          existingScript.addEventListener('error', () => reject(new Error('Razorpay SDK failed to load')));
          if (window.Razorpay) return resolve(window.Razorpay);
          return;
        }
        const script = document.createElement('script');
        script.src = 'https://checkout.razorpay.com/v1/checkout.js';
        script.async = true;
        script.onload = () => resolve(window.Razorpay);
        script.onerror = () => reject(new Error('Failed to load Razorpay payment SDK'));
        document.head.appendChild(script);
      });
    }

    if (payment === 'Online Payment (Razorpay)' || payment === 'online' || payment.toLowerCase().includes('razorpay') || payment.toLowerCase().includes('online')) {
      try {
        const grandTotal = getCartTotal();
        const amountInPaise = Math.round(grandTotal * 100);

        if (amountInPaise < 100) {
          showToast('Minimum transaction amount is ₹1.00', 'error');
          btn.disabled = false;
          updateCartUI();
          return;
        }

        // 1. ALWAYS create the pending DB order FIRST so dropped browsers are safely recovered by Razorpay webhooks
        const pendingPayload = buildCheckoutOrderPayload({
          paymentMethodVal: 'online',
          paymentStatusVal: 'unpaid',
          txnRefVal: null,
          paymentNoteVal: `[PAYMENT: Online (Razorpay) - PENDING]`
        });
        const pendingOrder = await saveOrder(pendingPayload);
        const internalOrderId = pendingOrder?.id || null;
        if (!internalOrderId || pendingOrder?.isLocalPending) {
          throw new Error('Could not initialize your online order. Please retry or choose Cash on Delivery (COD).');
        }

        // 2. Create Razorpay gateway order bound to internalOrderId
        const orderRes = await fetch(resolveApiUrl('/api/create-order'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            order_id: internalOrderId,
            items: foodItems,
            customerPhone: phone,
            amount: amountInPaise,
            currency: 'INR',
            orderType: isDelivery ? 'delivery' : 'pickup',
            latitude: validatedLat,
            longitude: validatedLng,
            distanceKm: effectiveKm,
            deliveryFee: finalCharge,
            delivery_fee: finalCharge,
            lateNightFee: effectiveLateNightFee,
            late_night_fee: effectiveLateNightFee,
            couponCode: appliedCoupon?.code || null,
            receipt: pendingOrder.order_number ? `rec_${pendingOrder.order_number}` : ('rec_' + Date.now().toString().substring(5))
          })
        });

        const contentType = orderRes.headers.get('content-type') || '';
        const rzpOrder = contentType.includes('application/json') ? await orderRes.json() : null;

        if (!orderRes.ok || !rzpOrder || !rzpOrder.order_id || rzpOrder.is_simulated) {
          const errMsg = rzpOrder?.error || 'Online payment gateway is currently unavailable. Please retry or switch to Cash on Delivery (COD).';
          showToast(errMsg, 'error', 5000);
          statusEl.textContent = errMsg;
          statusEl.style.color = 'var(--color-red-badge)';
          statusEl.classList.remove('hidden');
          btn.disabled = false;
          updateCartUI();
          return;
        }

        // 3. Load live Razorpay SDK (never bypass to simulator in production)
        const RazorpaySDK = await ensureRazorpayLoaded();
        const rzpKey = rzpOrder.key_id || import.meta.env.VITE_RAZORPAY_KEY_ID || '';
        if (!rzpKey) {
          throw new Error('Online payment gateway key is not configured. Please choose Cash on Delivery (COD).');
        }

        const options = {
          key: rzpKey,
          amount: rzpOrder.amount,
          currency: rzpOrder.currency,
          name: 'LIMRA Restaurant',
          description: `Order #${pendingOrder.order_number || ''} — Secure Food Checkout`,
          order_id: rzpOrder.order_id,
          prefill: {
            name: name,
            contact: phone,
            email: email || ''
          },
          theme: {
            color: '#c8860a'
          },
          handler: async function (response) {
            try {
              btn.innerHTML = `
                <svg class="animate-spin -ml-1 mr-2 h-4 w-4 text-white inline-block" fill="none" viewBox="0 0 24 24">
                  <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                  <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg> Verifying payment...
              `;

              const verifyRes = await fetch(resolveApiUrl('/api/verify-payment'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  order_id: internalOrderId,
                  razorpay_order_id: response.razorpay_order_id,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_signature: response.razorpay_signature
                })
              });

              const verifyCt = verifyRes.headers.get('content-type') || '';
              const verifyData = verifyCt.includes('application/json') ? await verifyRes.json() : null;
              if (!verifyRes.ok || !verifyData?.success) {
                throw new Error(verifyData?.error || 'Payment signature verification failed. Please retry or choose Cash on Delivery.');
              }

              showToast('Payment verified! Confirming your order...', 'success');
              await saveAndCompleteOrder(response.razorpay_payment_id, pendingOrder);
            } catch (err) {
              showToast('Payment verification failed: ' + err.message, 'error', 5000);
              statusEl.textContent = 'Payment could not be verified. If money was debited, our webhook will settle your order automatically, or contact support.';
              statusEl.style.color = 'var(--color-red-badge)';
              statusEl.classList.remove('hidden');
              btn.disabled = false;
              updateCartUI();
            }
          },
          modal: {
            ondismiss: function () {
              showToast('Payment cancelled. You can retry online payment or choose Cash on Delivery.', 'info');
              btn.disabled = false;
              updateCartUI();
            }
          }
        };

        const rzp = new RazorpaySDK(options);
        rzp.on('payment.failed', function (resp) {
          showToast('Payment failed: ' + (resp?.error?.description || 'Please retry or use COD'), 'error', 5000);
          btn.disabled = false;
          updateCartUI();
        });

        rzp.open();
      } catch (err) {
        showToast('Online payment unavailable: ' + (err?.message || 'Please retry or choose Cash on Delivery (COD).'), 'error', 5000);
        statusEl.textContent = err?.message || 'Online payment failed. Please retry or select Cash on Delivery (COD).';
        statusEl.style.color = 'var(--color-red-badge)';
        statusEl.classList.remove('hidden');
        btn.disabled = false;
        updateCartUI();
      }
      return;
    }

    // Direct Cash/Card execution
    await saveAndCompleteOrder();
  });

  // Init all modules
  initLanguageSystem();
  initMenuTabs();
  initBookingTabs();
  initBookingForms();
  initCustomerBookingLookup();
  initSeatSelection();
  initGallery();
  initHeader();
  initMobileNav();
  initBottomNav();
  initPromoCarousel();
  initSearchDropdown();
  initStickyTabBar();
  initPaymentTiles();
  initSmoothScroll();
  initBackToTop();
  initSavedAddressLoading();
  initBlinkitLocationGate();
  initAuthPanel();
  initCustomerNotifications();
  resumeActiveLiveOrderTracking();

  // Sync Party Booking Budget Range Slider dynamically
  const slider = document.getElementById('party-budget-slider');
  const valSpan = document.getElementById('party-budget-val');
  const hiddenInput = document.getElementById('party-budget-hidden');
  if (slider && valSpan && hiddenInput) {
    const updateBudget = () => {
      const val = parseInt(slider.value);
      valSpan.textContent = val.toLocaleString('en-IN');
      hiddenInput.value = `₹${val.toLocaleString('en-IN')}`;
    };
    slider.addEventListener('input', updateBudget);
    updateBudget();
  }

  // Set min date for booking forms
  const today = new Date().toISOString().split('T')[0];
  document.querySelectorAll('input[type="date"]').forEach(input => {
    input.min = today;
  });

  // Offline/Online network status listeners
  function initNetworkListener() {
    const statusDiv = document.createElement('div');
    statusDiv.id = 'network-status-toast';
    statusDiv.style.cssText = `
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%) translateY(100px);
      background: #1f2937;
      color: #f3f4f6;
      padding: 12px 24px;
      border-radius: 12px;
      font-size: 14px;
      font-weight: 600;
      box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.3), 0 4px 6px -2px rgba(0, 0, 0, 0.1);
      display: flex;
      align-items: center;
      gap: 8px;
      z-index: 9999;
      transition: transform 0.3s cubic-bezier(0.16, 1, 0.3, 1), background 0.3s ease;
    `;
    document.body.appendChild(statusDiv);

    function updateNetworkStatus() {
      if (navigator.onLine) {
        statusDiv.style.background = '#10b981'; // Green
        statusDiv.innerHTML = '⚡ <span>Back online!</span>';
        setTimeout(() => {
          statusDiv.style.transform = 'translateX(-50%) translateY(100px)';
        }, 2000);
      } else {
        statusDiv.style.background = '#ef4444'; // Red
        statusDiv.innerHTML = '<span class="animate-spin mr-1">⏳</span> <span>Connection lost. Reconnecting...</span>';
        statusDiv.style.transform = 'translateX(-50%) translateY(0)';
      }
    }

    window.addEventListener('online', updateNetworkStatus);
    window.addEventListener('offline', updateNetworkStatus);

    if (!navigator.onLine) {
      updateNetworkStatus();
    }
  }
  initNetworkListener();
});
// ═══════════════════════════════════════
// MENU BOARD PHOTO LIGHTBOX
// ═══════════════════════════════════════
window.openMenuPhoto = function(src) {
  const lb = document.getElementById('menu-lightbox');
  const img = document.getElementById('menu-lightbox-img');
  if (!lb || !img) return;
  img.src = src;
  lb.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
};

window.closeMenuPhoto = function() {
  const lb = document.getElementById('menu-lightbox');
  if (!lb) return;
  lb.classList.add('hidden');
  document.body.style.overflow = '';
};

window.closeMenuLightbox = function(e) {
  if (e.target === document.getElementById('menu-lightbox')) window.closeMenuPhoto();
};

document.addEventListener('keydown', function(e) {
  if (e.key !== 'Escape') return;
  window.closeMenuPhoto();
  const blinkitModal = document.getElementById('blinkit-location-modal');
  if (blinkitModal && !blinkitModal.classList.contains('pointer-events-none')) {
    closeBlinkitLocationModal();
  }
  const authDrawer = document.getElementById('auth-drawer');
  if (authDrawer && authDrawer.classList.contains('open') && typeof closeAuthDrawer === 'function') {
    closeAuthDrawer();
  }
});

// ═══════════════════════════════════════
// BLINKIT-STYLE LOCATION GATE & GOOGLE MAPS API
// ═══════════════════════════════════════
let publicMapsConfig = {
  googleMapsEnabled: false,
  googleMapsApiKey: '',
  restaurantCoords: LIMRA_COORDS,
  deliveryAreas: []
};
let pendingBlinkitLocation = null;

function reorderItemsToCart(rawItems) {
  const orderItems = Array.isArray(rawItems) ? rawItems : [];
  if (orderItems.length === 0) {
    if (typeof closeAuthDrawer === 'function') closeAuthDrawer();
    openCart();
    return;
  }

  const combinedMenu = getAllCombinedMenuItems();
  const newCart = [];
  let unavailableCount = 0;

  orderItems.forEach((it) => {
    const qty = Math.max(1, Number(it.quantity || it.qty || 1));
    const rawId = it.menu_item_id || it.id || '';
    const rawName = String(it.item_name || it.name || '').replace(/^🍱\s*\[COMBO\]\s*/i, '').trim();
    const matched = combinedMenu.find((m) =>
      (rawId && String(m.id) === String(rawId)) ||
      (rawName && String(m.name || '').trim().toLowerCase() === rawName.toLowerCase())
    );

    if (matched) {
      if (matched.available === false) {
        unavailableCount++;
        return;
      }
      const existing = newCart.find((c) => String(c.id) === String(matched.id));
      if (existing) {
        existing.qty += qty;
      } else {
        newCart.push({
          id: matched.id,
          name: matched.name,
          price: Number(matched.price || 0),
          qty,
          gst_applicable: matched.gst_applicable !== false
        });
      }
    } else if (rawName) {
      const unitPrice = Number(it.unit_price ?? it.price ?? (it.line_total ? Number(it.line_total) / qty : 0)) || 0;
      newCart.push({
        id: rawId || `reorder-${rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: rawName,
        price: unitPrice,
        qty,
        gst_applicable: it.gst_applicable !== false
      });
    }
  });

  if (newCart.length === 0) {
    showToast('Those dishes are currently unavailable on the menu.', 'error');
    return;
  }

  antigravityCartStore.state = { items: newCart };
  updateCartUI();
  if (typeof closeAuthDrawer === 'function') closeAuthDrawer();
  openCart();
  if (unavailableCount > 0) {
    showToast(`Added ${newCart.length} item(s) to cart (${unavailableCount} unavailable skipped).`, 'info');
  } else {
    showToast(`Added ${newCart.length} item(s) to cart! Proceed to checkout.`, 'success');
  }
}

function getActiveGoogleMapsKey() {
  const envKey = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GOOGLE_MAPS_API_KEY) || '';
  return String(publicMapsConfig?.googleMapsApiKey || envKey || '').trim();
}

function getAvailableDeliveryAreasList() {
  if (Array.isArray(databaseDeliveryAreas) && databaseDeliveryAreas.length > 0) {
    return databaseDeliveryAreas;
  }
  if (Array.isArray(publicMapsConfig?.deliveryAreas) && publicMapsConfig.deliveryAreas.length > 0) {
    return publicMapsConfig.deliveryAreas;
  }
  return Object.entries(AREA_DELIVERY_CHARGES).map(([name, fee]) => ({
    name: name.replace(/\b\w/g, (c) => c.toUpperCase()),
    delivery_fee: fee,
    estimated_time: '20-35 min'
  }));
}

async function getSessionAccessToken() {
  try {
    const { data } = await insforge.auth.getSession();
    return data?.session?.access_token || null;
  } catch (e) {
    return null;
  }
}

function updateHeaderLocationDisplay(locationObj = null) {
  const labelEl = document.getElementById('header-location-label');
  const subEl = document.getElementById('header-location-sub');
  if (!labelEl || !subEl) return;

  let activeLoc = locationObj;
  if (!activeLoc) {
    try {
      activeLoc = JSON.parse(localStorage.getItem(ACTIVE_LOCATION_STORAGE_KEY) || 'null');
    } catch (e) {
      activeLoc = null;
    }
  }
  const summary = formatHeaderLocationSummary(activeLoc, getAvailableDeliveryAreasList());
  labelEl.textContent = summary.title;
  subEl.textContent = summary.subtitle;
}

function applyActiveCustomerLocation(locObj, options = {}) {
  if (!locObj || typeof locObj !== 'object') return;
  const zones = getAvailableDeliveryAreasList();
  const matched = locObj.delivery_area && locObj.delivery_area !== 'custom'
    ? matchDeliveryAreaFromText(locObj.delivery_area, zones)
    : matchDeliveryAreaFromText(locObj.address_line || locObj.address || '', zones);

  const validGps = parseValidGpsPair(locObj.latitude, locObj.longitude);
  const latNum = validGps ? validGps.latitude : null;
  const lngNum = validGps ? validGps.longitude : null;
  const computedDist = locObj.distanceKm || (validGps ? computeHaversineKmSafe(latNum, lngNum) : 0);

  const hasVerifiedGpsCoords = Boolean(validGps);
  const normalizedLoc = {
    id: locObj.id || null,
    label: locObj.label || 'Other',
    address_line: String(locObj.address_line || locObj.address || matched.areaLabel || '').trim(),
    address: String(locObj.address_line || locObj.address || matched.areaLabel || '').trim(),
    delivery_area: locObj.delivery_area || matched.areaKey || 'custom',
    landmark: String(locObj.landmark || '').trim(),
    delivery_notes: String(locObj.delivery_notes || '').trim(),
    latitude: latNum,
    longitude: lngNum,
    distanceKm: computedDist,
    minOrder: Number(locObj.minOrder ?? matched.minOrder ?? 0),
    estimatedTime: String(locObj.estimatedTime || matched.estimatedTime || '20-35 min'),
    location_verified: Boolean(hasVerifiedGpsCoords && locObj.location_verified !== false)
  };

  try {
    localStorage.setItem(ACTIVE_LOCATION_STORAGE_KEY, JSON.stringify(normalizedLoc));
  } catch (e) {}

  if (normalizedLoc.delivery_area) {
    selectedDeliveryArea = normalizedLoc.delivery_area;
    const areaSelect = document.getElementById('order-delivery-area');
    if (areaSelect) areaSelect.value = normalizedLoc.delivery_area;
    const profileArea = document.getElementById('profile-delivery-area');
    if (profileArea && !profileArea.value) {
      profileArea.value = normalizedLoc.delivery_area;
      updateProfileDeliveryFeeDisplay(normalizedLoc.delivery_area);
    }
  }

  const addrInput = document.getElementById('order-address');
  if (addrInput && normalizedLoc.address_line) {
    addrInput.value = normalizedLoc.address_line;
  }
  const landmarkEl = document.getElementById('order-landmark');
  if (landmarkEl) {
    landmarkEl.value = normalizedLoc.landmark || '';
  }
  const deliveryNotesEl = document.getElementById('order-delivery-notes');
  if (deliveryNotesEl && locObj.delivery_notes !== undefined) {
    deliveryNotesEl.value = String(locObj.delivery_notes || '').trim();
  }
  const latEl = document.getElementById('order-latitude');
  const lngEl = document.getElementById('order-longitude');
  if (latEl) {
    latEl.value = latNum !== null ? String(latNum) : '';
  }
  if (lngEl) {
    lngEl.value = lngNum !== null ? String(lngNum) : '';
  }
  mapSelectedLat = latNum;
  mapSelectedLng = lngNum;

  deliveryKm = normalizedLoc.distanceKm > 0 ? Number(normalizedLoc.distanceKm) : 0;
  const distInput = document.getElementById('order-distance');
  if (distInput) distInput.value = deliveryKm > 0 ? deliveryKm.toFixed(1) : '0';

  const verifiedEl = document.getElementById('order-location-verified');
  if (verifiedEl) verifiedEl.value = normalizedLoc.location_verified ? 'true' : 'false';

  updateLocationBadge(normalizedLoc.location_verified);
  updateHeaderLocationDisplay(normalizedLoc);
  updateCartUI();

  if (options.closeModal !== false) {
    closeBlinkitLocationModal();
  }
}

function computeHaversineKmSafe(lat, lng) {
  return Math.min(50, Math.max(0.1, haversineDistance(LIMRA_COORDS.lat, LIMRA_COORDS.lng, Number(lat), Number(lng))));
}

function renderBlinkitPreviewCard(locObj) {
  const card = document.getElementById('blinkit-preview-card');
  if (!card) return;
  if (!locObj || (!locObj.delivery_area && !locObj.address_line && !locObj.address)) {
    card.classList.add('hidden');
    return;
  }

  const zones = getAvailableDeliveryAreasList();
  const matched = locObj.delivery_area && locObj.delivery_area !== 'custom'
    ? matchDeliveryAreaFromText(locObj.delivery_area, zones)
    : matchDeliveryAreaFromText(locObj.address_line || locObj.address || '', zones);

  const areaEl = document.getElementById('blinkit-preview-area');
  const addrEl = document.getElementById('blinkit-preview-address');
  const coordsEl = document.getElementById('blinkit-preview-coords');
  const feeEl = document.getElementById('blinkit-preview-fee');
  const minEl = document.getElementById('blinkit-preview-min-order');
  const etaEl = document.getElementById('blinkit-preview-eta');
  const landmarkInput = document.getElementById('blinkit-preview-landmark');

  const isCustomZone = matched.isCustom || String(locObj.delivery_area || '').toLowerCase() === 'custom';
  const areaTitle = !isCustomZone ? matched.areaLabel : 'Custom / GPS Zone';
  const previewGps = parseValidGpsPair(locObj.latitude, locObj.longitude);
  const distKm = locObj.distanceKm || (previewGps ? computeHaversineKmSafe(previewGps.latitude, previewGps.longitude) : 0);
  const liveCalc = previewGps || distKm > 0
    ? computeDistanceDeliveryFee({
        latitude: previewGps ? previewGps.latitude : null,
        longitude: previewGps ? previewGps.longitude : null,
        distanceKm: distKm || null,
        subtotal: getCartSubtotal(),
        config: liveDeliveryPricing
      })
    : null;
  const feeValue = liveCalc
    ? (!liveCalc.withinRange
      ? `Out of Delivery Zone (Max ${liveCalc.maxDistanceKm} km)`
      : `₹${liveCalc.totalDeliveryFee}${liveCalc.distanceKm > 0 ? ` (${liveCalc.distanceKm.toFixed(1)} km${liveCalc.lateNightFee > 0 ? ' + 🌙' : ''})` : ''}`)
    : (!isCustomZone && matched.deliveryFee !== null
      ? `₹${matched.deliveryFee}`
      : `₹${liveDeliveryPricing.per_km_rate} / km`);
  const minOrderVal = Number(locObj.minOrder ?? matched.minOrder ?? 0);
  const effectiveDistKm = liveCalc ? liveCalc.distanceKm : distKm;
  const previewMinEval = (!liveCalc || liveCalc.withinRange) && effectiveDistKm > 5
    ? evaluateCartDistanceMinOrder(effectiveDistKm, getCartSubtotal())
    : null;
  const effectiveMinOrderVal = Math.max(minOrderVal, Number(previewMinEval?.requiredMin || 0));
  const etaVal = locObj.estimatedTime || matched.estimatedTime || '20-35 min';

  if (areaEl) areaEl.textContent = areaTitle;
  if (addrEl) addrEl.textContent = locObj.address_line || locObj.address || areaTitle;
  if (coordsEl) {
    if (locObj.latitude !== null && locObj.latitude !== undefined && locObj.longitude !== null && locObj.longitude !== undefined) {
      coordsEl.textContent = `📍 GPS ${Number(locObj.latitude).toFixed(4)}, ${Number(locObj.longitude).toFixed(4)}`;
      coordsEl.classList.remove('hidden');
    } else {
      coordsEl.classList.add('hidden');
    }
  }
  if (feeEl) feeEl.textContent = feeValue;
  if (minEl) {
    minEl.textContent = effectiveMinOrderVal > 0
      ? (previewMinEval?.requiredMin > 0 ? `₹${effectiveMinOrderVal} (Food)` : `₹${effectiveMinOrderVal}`)
      : 'No Min';
  }
  if (etaEl) etaEl.textContent = etaVal;
  if (landmarkInput) landmarkInput.value = locObj.landmark || '';

  renderDistanceMinOrderBanner(
    document.getElementById('blinkit-preview-min-order-banner'),
    previewMinEval,
    { isDeliveryMode: true, withinRange: !liveCalc || liveCalc.withinRange }
  );

  const zoneWarnEl = document.getElementById('blinkit-preview-zone-warning');
  if (zoneWarnEl) {
    if (liveCalc && !liveCalc.withinRange) {
      zoneWarnEl.textContent = `⚠️ ${liveCalc.distanceKm.toFixed(1)} km exceeds our max ${liveCalc.maxDistanceKm} km delivery radius. You can switch to Self-Pickup!`;
      zoneWarnEl.classList.remove('hidden');
    } else if (liveCalc && liveCalc.isLateNight && liveCalc.lateNightFee > 0) {
      zoneWarnEl.textContent = `🌙 ${liveCalc.breakdownLabel}`;
      zoneWarnEl.classList.remove('hidden');
    } else {
      const validation = validateDeliveryZoneSelection({ ...locObj, distanceKm: distKm }, zones, liveDeliveryPricing.max_delivery_distance_km);
      if (validation.outOfZone) {
        zoneWarnEl.textContent = `⚠️ ${validation.message}`;
        zoneWarnEl.classList.remove('hidden');
      } else {
        zoneWarnEl.textContent = '';
        zoneWarnEl.classList.add('hidden');
      }
    }
  }

  card.classList.remove('hidden');
}

function setPendingBlinkitLocation(locObj) {
  if (!locObj) return;
  const zones = getAvailableDeliveryAreasList();
  const matched = locObj.delivery_area && locObj.delivery_area !== 'custom'
    ? matchDeliveryAreaFromText(locObj.delivery_area, zones)
    : matchDeliveryAreaFromText(locObj.address_line || locObj.address || '', zones);

  pendingBlinkitLocation = {
    ...locObj,
    delivery_area: locObj.delivery_area || matched.areaKey || 'custom',
    minOrder: locObj.minOrder ?? matched.minOrder ?? 0,
    estimatedTime: locObj.estimatedTime || matched.estimatedTime || '20-35 min',
    location_verified: true
  };
  renderBlinkitPreviewCard(pendingBlinkitLocation);
}

function openBlinkitLocationModal() {
  const modal = document.getElementById('blinkit-location-modal');
  const card = document.getElementById('blinkit-location-card');
  if (!modal || !card) return;
  renderBlinkitLocationModalLists();

  let currentLoc = null;
  try {
    currentLoc = JSON.parse(localStorage.getItem(ACTIVE_LOCATION_STORAGE_KEY) || 'null');
  } catch (e) {}
  if (currentLoc) {
    pendingBlinkitLocation = currentLoc;
    renderBlinkitPreviewCard(currentLoc);
  } else {
    pendingBlinkitLocation = null;
    renderBlinkitPreviewCard(null);
  }

  const apiKey = getActiveGoogleMapsKey();
  if (apiKey) {
    loadGoogleMapsSdk(apiKey).catch(() => {});
  }
  modal.setAttribute('aria-hidden', 'false');
  modal.classList.remove('opacity-0', 'pointer-events-none');
  card.classList.remove('scale-95');
  card.classList.add('scale-100');
  setTimeout(() => document.getElementById('blinkit-location-search')?.focus(), 120);
}

function closeBlinkitLocationModal() {
  const modal = document.getElementById('blinkit-location-modal');
  const card = document.getElementById('blinkit-location-card');
  if (!modal || !card) return;
  modal.setAttribute('aria-hidden', 'true');
  modal.classList.add('opacity-0', 'pointer-events-none');
  card.classList.remove('scale-100');
  card.classList.add('scale-95');
}

function renderBlinkitLocationModalLists() {
  const badge = document.getElementById('blinkit-maps-provider-badge');
  const apiKey = getActiveGoogleMapsKey();
  if (badge) {
    if (apiKey) {
      badge.textContent = 'Google Maps Live';
      badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200';
    } else {
      badge.textContent = 'Smart Zone + OSM';
      badge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200';
    }
  }

  const savedWrap = document.getElementById('blinkit-saved-addresses-wrap');
  const savedList = document.getElementById('blinkit-saved-addresses-list');
  const book = normalizeAddressBook(userProfile);
  if (savedWrap && savedList) {
    if (book.length > 0) {
      savedWrap.classList.remove('hidden');
      savedList.innerHTML = book.map((addr) => {
        const icon = addr.label === 'Work' ? '🏢' : (addr.label === 'Home' ? '🏠' : '📍');
        const areaText = addr.delivery_area ? addr.delivery_area.toUpperCase() : 'GPS';
        return `
          <button type="button" class="blinkit-saved-addr-pick w-full text-left p-2.5 rounded-xl border border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40 transition-all flex items-start justify-between gap-2 cursor-pointer" data-addr-id="${escapeHtml(addr.id)}">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
                <span>${icon}</span>
                <span>${escapeHtml(addr.label)}</span>
                <span class="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">${escapeHtml(areaText)}</span>
                ${addr.is_default ? '<span class="text-[9px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">DEFAULT</span>' : ''}
              </div>
              <p class="text-[11px] text-slate-500 truncate mt-0.5">${escapeHtml(addr.address_line || addr.address || addr.delivery_area)}</p>
            </div>
            <span class="text-[11px] font-bold text-emerald-700 shrink-0">Preview ➔</span>
          </button>
        `;
      }).join('');

      savedList.querySelectorAll('.blinkit-saved-addr-pick').forEach((btn) => {
        btn.addEventListener('click', () => {
          const picked = book.find((a) => String(a.id) === String(btn.dataset.addrId));
          if (picked) {
            setPendingBlinkitLocation({ ...picked, location_verified: true });
          }
        });
      });
    } else {
      savedWrap.classList.add('hidden');
      savedList.innerHTML = '';
    }
  }

  const chipsEl = document.getElementById('blinkit-area-chips');
  if (chipsEl) {
    const zones = getAvailableDeliveryAreasList();
    chipsEl.innerHTML = zones.map((z) => {
      const zName = String(z.name || '').trim();
      const fee = Number(z.delivery_fee ?? z.charge ?? 0);
      const minOrder = Number(z.min_order ?? 0);
      const eta = z.estimated_time || '20-35 min';
      const isSelected = selectedDeliveryArea && selectedDeliveryArea.toLowerCase() === zName.toLowerCase();
      return `
        <button type="button" class="blinkit-zone-chip px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${isSelected ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs' : 'bg-slate-50 hover:bg-emerald-50 text-slate-700 border-slate-200'}" data-zone-name="${escapeHtml(zName)}" data-zone-fee="${fee}" data-zone-min="${minOrder}" data-zone-eta="${escapeHtml(eta)}">
          📍 ${escapeHtml(zName)} <span class="opacity-80">(₹${fee})</span>
        </button>
      `;
    }).join('');

    chipsEl.querySelectorAll('.blinkit-zone-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const zName = chip.dataset.zoneName || '';
        setPendingBlinkitLocation({
          label: 'Other',
          delivery_area: zName.toLowerCase(),
          address_line: `${zName}, Egra, Purba Medinipur`,
          minOrder: Number(chip.dataset.zoneMin || 0),
          estimatedTime: chip.dataset.zoneEta || '20-35 min',
          latitude: null,
          longitude: null,
          location_verified: true
        });
      });
    });
  }
}

async function initBlinkitLocationGate() {
  try {
    const savedLoc = JSON.parse(localStorage.getItem(ACTIVE_LOCATION_STORAGE_KEY) || 'null');
    if (savedLoc && (savedLoc.delivery_area || savedLoc.address_line || savedLoc.address)) {
      applyActiveCustomerLocation(savedLoc, { closeModal: false });
    } else {
      updateHeaderLocationDisplay();
    }
  } catch (e) {
    updateHeaderLocationDisplay();
  }

  fetchPublicMapsConfig().then((cfg) => {
    if (cfg && typeof cfg === 'object') {
      publicMapsConfig = cfg;
      if (cfg.deliveryPricing) {
        liveDeliveryPricing = normalizeDeliveryPricingConfig(cfg.deliveryPricing);
      }
      if (cfg.websiteMedia) {
        applyWebsiteMediaToDom(cfg.websiteMedia);
      }
      if (Array.isArray(cfg.deliveryAreas)) {
        cfg.deliveryAreas.forEach((item) => {
          if (item?.name) {
            AREA_DELIVERY_CHARGES[String(item.name).toLowerCase()] = Number(item.delivery_fee ?? item.charge ?? 0);
          }
        });
      }
      updateCustomerWelcomeStrip();
      updateHeaderLocationDisplay();
      renderBlinkitLocationModalLists();
      updateCartUI();
    }
  }).catch(() => {});

  const triggerBtn = document.getElementById('header-location-trigger');
  const modal = document.getElementById('blinkit-location-modal');
  const closeBtn = document.getElementById('blinkit-location-close-btn');
  const gpsBtn = document.getElementById('blinkit-use-gps-btn');
  const gpsStatus = document.getElementById('blinkit-gps-status');
  const mapPinBtn = document.getElementById('blinkit-open-map-pin-btn');
  const searchInput = document.getElementById('blinkit-location-search');
  const suggestionsBox = document.getElementById('blinkit-location-suggestions');
  const confirmLocBtn = document.getElementById('blinkit-confirm-location-btn');

  triggerBtn?.addEventListener('click', openBlinkitLocationModal);
  closeBtn?.addEventListener('click', closeBlinkitLocationModal);
  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeBlinkitLocationModal();
  });

  document.addEventListener('click', (e) => {
    if (suggestionsBox && searchInput && !suggestionsBox.contains(e.target) && e.target !== searchInput) {
      suggestionsBox.classList.add('hidden');
    }
  });

  confirmLocBtn?.addEventListener('click', () => {
    if (!pendingBlinkitLocation) return;
    const customLandmark = document.getElementById('blinkit-preview-landmark')?.value?.trim() || '';
    const finalLoc = {
      ...pendingBlinkitLocation,
      landmark: customLandmark || pendingBlinkitLocation.landmark || '',
      location_verified: true
    };
    applyActiveCustomerLocation(finalLoc);
    const matchedZone = matchDeliveryAreaFromText(finalLoc.delivery_area || finalLoc.address_line || '', getAvailableDeliveryAreasList());
    const areaDisplay = !matchedZone.isCustom ? matchedZone.areaLabel : (finalLoc.address_line || 'GPS Pin');
    showToast(`Delivering to ${areaDisplay}!`, 'success');
  });

  mapPinBtn?.addEventListener('click', () => {
    closeBlinkitLocationModal();
    setDeliveryMode(true);
    openMapModal();
  });

  gpsBtn?.addEventListener('click', () => {
    if (!navigator.geolocation) {
      if (gpsStatus) {
        gpsStatus.textContent = 'Geolocation is not supported on this browser.';
        gpsStatus.className = 'text-[11px] font-semibold text-red-600';
        gpsStatus.classList.remove('hidden');
      }
      return;
    }
    if (gpsStatus) {
      gpsStatus.textContent = 'Detecting your live GPS coordinates...';
      gpsStatus.className = 'text-[11px] font-semibold text-amber-700';
      gpsStatus.classList.remove('hidden');
    }
    gpsBtn.disabled = true;

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const lat = position.coords.latitude;
          const lng = position.coords.longitude;
          const geo = await reverseGeocodeCoordinates(lat, lng, {
            apiKey: getActiveGoogleMapsKey(),
            deliveryAreas: getAvailableDeliveryAreasList()
          });
          if (gpsStatus) {
            gpsStatus.textContent = `Pinned: ${geo.display_name}`;
            gpsStatus.className = 'text-[11px] font-semibold text-emerald-700';
          }
          setPendingBlinkitLocation({
            label: 'Home',
            address_line: geo.display_name,
            delivery_area: geo.delivery_area,
            latitude: lat,
            longitude: lng,
            distanceKm: geo.distanceKm,
            minOrder: geo.minOrder ?? 0,
            estimatedTime: geo.estimatedTime || '25-40 min',
            location_verified: true
          });
          showToast('GPS location detected! Review delivery zone below & confirm.', 'info');
        } catch (err) {
          if (gpsStatus) {
            gpsStatus.textContent = 'Could not resolve GPS address. Try selecting a zone below.';
            gpsStatus.className = 'text-[11px] font-semibold text-red-600';
          }
        } finally {
          gpsBtn.disabled = false;
        }
      },
      () => {
        gpsBtn.disabled = false;
        if (gpsStatus) {
          gpsStatus.textContent = 'Location permission denied. Search or choose a delivery zone below.';
          gpsStatus.className = 'text-[11px] font-semibold text-red-600';
          gpsStatus.classList.remove('hidden');
        }
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  });

  let blinkitSearchTimer = null;
  searchInput?.addEventListener('input', () => {
    const q = searchInput.value.trim();
    if (blinkitSearchTimer) clearTimeout(blinkitSearchTimer);
    if (!q || !suggestionsBox) {
      if (suggestionsBox) {
        suggestionsBox.innerHTML = '';
        suggestionsBox.classList.add('hidden');
      }
      return;
    }

    blinkitSearchTimer = setTimeout(async () => {
      const results = await searchLocationSuggestions(q, {
        apiKey: getActiveGoogleMapsKey(),
        deliveryAreas: getAvailableDeliveryAreasList()
      });

      if (!results.length) {
        suggestionsBox.innerHTML = '<div class="p-3 text-xs text-slate-400 italic text-center">No matching location found. Try pinning on map.</div>';
        suggestionsBox.classList.remove('hidden');
        return;
      }

      suggestionsBox.innerHTML = results.map((item, idx) => `
        <button type="button" class="blinkit-search-pick w-full text-left px-3 py-2.5 hover:bg-emerald-50/50 transition-colors flex flex-col gap-0.5 cursor-pointer" data-sugg-idx="${idx}">
          <span class="text-xs font-bold text-slate-800">${escapeHtml(item.title)}</span>
          <span class="text-[10px] text-slate-500 truncate">${escapeHtml(item.subtitle || item.address_line)}</span>
        </button>
      `).join('');
      suggestionsBox.classList.remove('hidden');

      suggestionsBox.querySelectorAll('.blinkit-search-pick').forEach((el) => {
        el.addEventListener('click', async () => {
          const picked = results[Number(el.dataset.suggIdx)];
          if (!picked) return;
          const resolved = await resolvePlaceCoordinates(picked, {
            apiKey: getActiveGoogleMapsKey(),
            deliveryAreas: getAvailableDeliveryAreasList()
          });
          suggestionsBox.classList.add('hidden');
          searchInput.value = '';
          setPendingBlinkitLocation({
            label: 'Other',
            address_line: resolved.address_line || resolved.title,
            delivery_area: resolved.delivery_area || 'custom',
            latitude: resolved.latitude ?? null,
            longitude: resolved.longitude ?? null,
            distanceKm: resolved.distanceKm || 0,
            minOrder: resolved.minOrder ?? 0,
            estimatedTime: resolved.estimatedTime || '20-35 min',
            location_verified: true
          });
        });
      });
    }, 280);
  });
}

// ═══════════════════════════════════════
// CUSTOMER AUTH & SAVED PROFILE MANAGEMENT
// ═══════════════════════════════════════
let currentUser = null;
let userProfile = null;
let switchAccountTabFn = null;

let isAuthHydrating = false;

function setInlineFeedback(elId, message = '', type = 'info') {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.className = 'hidden text-xs font-semibold px-3 py-2 rounded-xl border';
    return;
  }
  const styles = type === 'error'
    ? 'bg-red-50 border-red-200 text-red-700'
    : (type === 'success'
      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
      : 'bg-amber-50 border-amber-200 text-amber-800');
  el.textContent = message;
  el.className = `text-xs font-semibold px-3 py-2 rounded-xl border ${styles}`;
}

function updateProfileAddressGpsBadge(lat, lng) {
  const badge = document.getElementById('profile-address-gps-badge');
  const latInput = document.getElementById('profile-address-lat');
  const lngInput = document.getElementById('profile-address-lng');
  const hasCoords = lat !== null && lat !== undefined && lat !== '' && lng !== null && lng !== undefined && lng !== '' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
  if (latInput) latInput.value = hasCoords ? Number(lat).toFixed(7) : '';
  if (lngInput) lngInput.value = hasCoords ? Number(lng).toFixed(7) : '';
  if (!badge) return;
  if (hasCoords) {
    badge.className = 'text-[10px] font-bold px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center justify-between gap-2';
    badge.innerHTML = `<span>📍 GPS Pin Attached (${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)})</span><span class="text-[9px] uppercase tracking-wider bg-emerald-100 px-1.5 py-0.5 rounded">Verified</span>`;
  } else {
    badge.className = 'text-[10px] font-semibold px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-500 flex items-center justify-between gap-2';
    badge.innerHTML = `<span>📌 No GPS coordinates attached yet</span><span class="text-[9px] text-slate-400">Optional</span>`;
  }
}

function setActiveAddrTagPill(tag = 'Home') {
  const hiddenTag = document.getElementById('profile-address-tag');
  if (hiddenTag) hiddenTag.value = tag;
  document.querySelectorAll('.addr-tag-pill').forEach((pill) => {
    const active = pill.dataset.addrTag === tag;
    pill.className = active
      ? 'addr-tag-pill active py-1.5 px-2 rounded-lg text-[11px] font-bold border border-amber-600 bg-amber-50 text-amber-900'
      : 'addr-tag-pill py-1.5 px-2 rounded-lg text-[11px] font-bold border border-stone-200 bg-white text-stone-600';
  });
}

function renderSavedAddressesList() {
  const container = document.getElementById('profile-addresses-list');
  if (!container) return;
  const book = normalizeAddressBook(userProfile);

  if (book.length === 0) {
    container.innerHTML = '<p class="text-[11px] text-slate-400 italic text-center py-2">No saved addresses yet. Add your Home or Work address below.</p>';
    return;
  }

  container.innerHTML = book.map((addr) => {
    const icon = addr.label === 'Work' ? '🏢' : (addr.label === 'Home' ? '🏠' : '📍');
    const areaDisplay = addr.delivery_area ? addr.delivery_area.toUpperCase() : 'CUSTOM GPS';
    const hasGps = addr.latitude !== null && addr.latitude !== undefined && addr.longitude !== null && addr.longitude !== undefined;
    return `
      <div class="p-2.5 rounded-xl border ${addr.is_default ? 'border-amber-400 bg-amber-50/40' : 'border-stone-200 bg-white'} space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
            <span class="text-xs">${icon}</span>
            <span class="text-xs font-extrabold text-stone-900">${escapeHtml(addr.label)}</span>
            <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-stone-100 text-stone-700">${escapeHtml(areaDisplay)}</span>
            ${hasGps ? '<span class="text-[9px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded-full">📍 GPS</span>' : ''}
            ${addr.is_default ? '<span class="text-[9px] font-extrabold text-amber-900 bg-amber-100 px-1.5 py-0.5 rounded-full">★ DEFAULT</span>' : ''}
          </div>
          <button type="button" class="btn-addr-deliver text-[10px] font-extrabold text-amber-800 hover:underline shrink-0 cursor-pointer" data-addr-id="${escapeHtml(addr.id)}">Deliver Here</button>
        </div>
        <p class="text-[11px] text-stone-700 leading-snug">${escapeHtml(addr.address_line || addr.address || '—')}</p>
        ${addr.landmark ? `<p class="text-[10px] text-stone-500">Landmark: ${escapeHtml(addr.landmark)}</p>` : ''}
        ${addr.delivery_notes ? `<p class="text-[10px] text-stone-500">Notes: ${escapeHtml(addr.delivery_notes)}</p>` : ''}
        <div class="flex items-center gap-2 pt-1 border-t border-slate-100">
          ${!addr.is_default ? `<button type="button" class="btn-addr-default text-[10px] font-bold text-slate-600 hover:text-emerald-700 cursor-pointer" data-addr-id="${escapeHtml(addr.id)}">Set Default</button>` : ''}
          <button type="button" class="btn-addr-edit text-[10px] font-bold text-blue-600 hover:underline cursor-pointer" data-addr-id="${escapeHtml(addr.id)}">Edit</button>
          <button type="button" class="btn-addr-delete text-[10px] font-bold text-red-500 hover:underline ml-auto cursor-pointer" data-addr-id="${escapeHtml(addr.id)}">Delete</button>
        </div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.btn-addr-deliver').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = book.find((a) => String(a.id) === String(btn.dataset.addrId));
      if (target) {
        applyActiveCustomerLocation({ ...target, location_verified: true });
        if (typeof closeAuthDrawer === 'function') closeAuthDrawer();
        showToast(`Active location set to ${target.label}`, 'success');
      }
    });
  });

  container.querySelectorAll('.btn-addr-edit').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = book.find((a) => String(a.id) === String(btn.dataset.addrId));
      if (!target) return;
      setInlineFeedback('profile-address-feedback', '');
      if (document.getElementById('address-edit-id')) document.getElementById('address-edit-id').value = target.id;
      setActiveAddrTagPill(target.label || 'Home');
      if (document.getElementById('profile-delivery-area')) {
        document.getElementById('profile-delivery-area').value = target.delivery_area || '';
        updateProfileDeliveryFeeDisplay(target.delivery_area || '');
      }
      if (document.getElementById('profile-address')) document.getElementById('profile-address').value = target.address_line || target.address || '';
      if (document.getElementById('profile-landmark')) document.getElementById('profile-landmark').value = target.landmark || '';
      if (document.getElementById('profile-delivery-notes')) document.getElementById('profile-delivery-notes').value = target.delivery_notes || '';
      if (document.getElementById('profile-address-default')) document.getElementById('profile-address-default').checked = Boolean(target.is_default);
      updateProfileAddressGpsBadge(target.latitude, target.longitude);
      if (document.getElementById('address-form-heading')) document.getElementById('address-form-heading').textContent = `Editing: ${target.label}`;
      document.getElementById('profile-address')?.focus();
    });
  });

  container.querySelectorAll('.btn-addr-default').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextBook = setDefaultAddressInBook(userProfile?.addresses || [], btn.dataset.addrId);
      const defAddr = nextBook.find((a) => a.is_default) || nextBook[0];
      const token = await getSessionAccessToken();
      if (token) {
        await saveCustomerProfileToServer(token, {
          addresses: nextBook,
          default_address_id: defAddr?.id || null
        }).catch(() => {});
      }
      userProfile = {
        ...userProfile,
        addresses: nextBook,
        default_address_id: defAddr?.id || null,
        address: defAddr?.address_line || '',
        delivery_area: defAddr?.delivery_area || '',
        landmark: defAddr?.landmark || '',
        latitude: defAddr?.latitude ?? null,
        longitude: defAddr?.longitude ?? null
      };
      try { localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile)); } catch (e) {}
      renderSavedAddressesList();
      if (defAddr) applyActiveCustomerLocation({ ...defAddr, location_verified: true }, { closeModal: false });
      showToast('Default delivery address updated!', 'success');
    });
  });

  container.querySelectorAll('.btn-addr-delete').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Remove this saved address?')) return;
      const nextBook = deleteAddressFromBook(userProfile?.addresses || [], btn.dataset.addrId);
      const defAddr = nextBook.find((a) => a.is_default) || nextBook[0] || null;
      const token = await getSessionAccessToken();
      if (token) {
        await saveCustomerProfileToServer(token, {
          addresses: nextBook,
          default_address_id: defAddr?.id || null
        }).catch(() => {});
      }
      userProfile = {
        ...userProfile,
        addresses: nextBook,
        default_address_id: defAddr?.id || null,
        address: defAddr?.address_line || '',
        delivery_area: defAddr?.delivery_area || '',
        landmark: defAddr?.landmark || '',
        latitude: defAddr?.latitude ?? null,
        longitude: defAddr?.longitude ?? null
      };
      try { localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile)); } catch (e) {}
      renderSavedAddressesList();
      renderBlinkitLocationModalLists();
      showToast('Address removed.', 'info');
    });
  });
}

function renderPrivacyPrefsUI() {
  const prefs = normalizeCustomerPrivacyPrefs(userProfile?.privacy_prefs);
  const saveAddrEl = document.getElementById('privacy-save-addresses');
  const orderUpdEl = document.getElementById('privacy-order-updates');
  const promoEl = document.getElementById('privacy-promo-offers');
  const shareLocEl = document.getElementById('privacy-share-location');

  if (saveAddrEl) saveAddrEl.checked = prefs.save_addresses;
  if (orderUpdEl) orderUpdEl.checked = prefs.order_updates;
  if (promoEl) promoEl.checked = prefs.promo_offers;
  if (shareLocEl) shareLocEl.checked = prefs.share_live_location;
}

async function initAuthPanel() {
  const userBtn = document.getElementById('user-profile-btn');
  const mobileLink = document.getElementById('mobile-profile-link');
  const bottomAccountBtn = document.getElementById('bottom-nav-account-btn');
  const closeBtn = document.getElementById('auth-close-btn');
  const overlay = document.getElementById('auth-overlay');
  const drawer = document.getElementById('auth-drawer');

  if (!drawer) return;

  const openDrawer = () => {
    drawer.classList.remove('closed');
    drawer.classList.add('open');
    overlay.classList.remove('hidden');
    setTimeout(() => overlay.classList.remove('opacity-0'), 50);
    if (!currentUser) {
      setTimeout(() => {
        if (currentAuthMode === 'email') document.getElementById('auth-email-input')?.focus();
        else document.getElementById('auth-phone-input')?.focus();
      }, 150);
    }
  };

  const closeDrawer = () => {
    drawer.classList.remove('open');
    drawer.classList.add('closed');
    overlay.classList.add('opacity-0');
    setTimeout(() => overlay.classList.add('hidden'), 300);
  };

  openAuthDrawer = openDrawer;
  closeAuthDrawer = closeDrawer;

  userBtn?.addEventListener('click', openDrawer);
  mobileLink?.addEventListener('click', (e) => {
    e.preventDefault();
    openDrawer();
  });
  bottomAccountBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    openDrawer();
  });
  closeBtn?.addEventListener('click', closeDrawer);
  overlay?.addEventListener('click', closeDrawer);

  // 4-Tab switching in logged-in Customer Portal
  const tabsConfig = {
    orders: { tab: document.getElementById('auth-tab-orders'), panel: document.getElementById('auth-panel-orders') },
    profile: { tab: document.getElementById('auth-tab-profile'), panel: document.getElementById('auth-panel-profile') },
    addresses: { tab: document.getElementById('auth-tab-addresses'), panel: document.getElementById('auth-panel-addresses') },
    privacy: { tab: document.getElementById('auth-tab-privacy'), panel: document.getElementById('auth-panel-privacy') }
  };

  const activeTabCls = 'auth-portal-tab active py-1.5 px-1 rounded-lg text-[11px] font-bold transition-all bg-white text-slate-900 shadow-sm flex items-center justify-center gap-1';
  const inactiveTabCls = 'auth-portal-tab py-1.5 px-1 rounded-lg text-[11px] font-bold transition-all text-slate-500 hover:text-slate-800 flex items-center justify-center gap-1';

  const switchAccountTab = (targetKey) => {
    Object.entries(tabsConfig).forEach(([key, entry]) => {
      const isMatch = key === targetKey;
      if (entry.tab) {
        entry.tab.className = isMatch ? activeTabCls : inactiveTabCls;
        entry.tab.setAttribute('aria-selected', isMatch ? 'true' : 'false');
      }
      if (entry.panel) entry.panel.classList.toggle('hidden', !isMatch);
    });
    setInlineFeedback('profile-basic-feedback', '');
    setInlineFeedback('profile-address-feedback', '');
    setInlineFeedback('privacy-prefs-feedback', '');
    if (targetKey === 'orders') loadUserHistory();
    if (targetKey === 'addresses') renderSavedAddressesList();
    if (targetKey === 'privacy') renderPrivacyPrefsUI();
  };
  switchAccountTabFn = switchAccountTab;

  tabsConfig.orders.tab?.addEventListener('click', () => switchAccountTab('orders'));
  tabsConfig.profile.tab?.addEventListener('click', () => switchAccountTab('profile'));
  tabsConfig.addresses.tab?.addEventListener('click', () => switchAccountTab('addresses'));
  tabsConfig.privacy.tab?.addEventListener('click', () => switchAccountTab('privacy'));

  // ─────────────────────────────────────────────────────────────
  // SMART PHONE AUTH (6-DIGIT OTP + MOBILE/PASSWORD) + EMAIL OTP
  // ─────────────────────────────────────────────────────────────
  let currentAuthMode = 'phone'; // Default strictly to Mobile Login
  let currentPhoneSubMode = 'otp'; // 'otp' | 'password'
  let currentPwActionMode = 'login'; // 'login' | 'register'
  let currentAuthPhone = '';
  let currentAuthEmail = '';
  let currentAuthChannel = 'whatsapp';
  let currentVerifiedOtp = '';
  let currentDemoOtp = '';
  let isVerifyingOtp = false;
  let otpCountdownTimer = null;

  const viewPhone = document.getElementById('auth-view-phone');
  const viewOtp = document.getElementById('auth-view-otp');
  const viewName = document.getElementById('auth-view-name');
  const errorMsg = document.getElementById('auth-error-msg');
  const modePhoneBtn = document.getElementById('auth-mode-phone-btn');
  const modeEmailBtn = document.getElementById('auth-mode-email-btn');
  const phoneSubWrap = document.getElementById('auth-phone-sub-wrap');
  const phoneSubOtpBtn = document.getElementById('auth-phone-sub-otp');
  const phoneSubPwBtn = document.getElementById('auth-phone-sub-password');
  const formPhoneStep = document.getElementById('form-phone-step');
  const formPhonePwStep = document.getElementById('form-phone-password-step');
  const formEmailStep = document.getElementById('form-email-step');
  const pwModeLoginBtn = document.getElementById('auth-pw-mode-login');
  const pwModeRegBtn = document.getElementById('auth-pw-mode-register');
  const pwNameWrap = document.getElementById('auth-pw-name-wrap');
  const pwSubmitBtn = document.getElementById('btn-phone-password-submit');

  const displayError = (msg) => {
    if (errorMsg) {
      errorMsg.textContent = msg;
      errorMsg.classList.remove('hidden');
      setTimeout(() => errorMsg.classList.add('hidden'), 6000);
    } else {
      showToast(msg, 'error');
    }
  };

  function sanitizePhoneField(el) {
    if (!el) return;
    el.addEventListener('input', () => {
      const digits = el.value.replace(/\D/g, '');
      el.value = digits.length > 10 ? digits.slice(-10) : digits;
      if (errorMsg) errorMsg.classList.add('hidden');
    });
  }
  sanitizePhoneField(document.getElementById('auth-phone-input'));
  sanitizePhoneField(document.getElementById('auth-pw-phone-input'));
  sanitizePhoneField(document.getElementById('auth-new-phone-input'));
  sanitizePhoneField(document.getElementById('profile-phone'));
  document.getElementById('auth-email-input')?.addEventListener('input', () => {
    if (errorMsg) errorMsg.classList.add('hidden');
  });

  function setPhoneSubMode(subMode, { focusInput = false } = {}) {
    currentPhoneSubMode = subMode === 'password' ? 'password' : 'otp';
    const actCls = 'flex-1 py-1.5 px-2 rounded-lg text-[11px] font-extrabold bg-white text-amber-900 shadow-2xs transition-all cursor-pointer';
    const inactCls = 'flex-1 py-1.5 px-2 rounded-lg text-[11px] font-bold text-stone-600 hover:text-stone-900 transition-all cursor-pointer';
    if (phoneSubOtpBtn) phoneSubOtpBtn.className = currentPhoneSubMode === 'otp' ? actCls : inactCls;
    if (phoneSubPwBtn) phoneSubPwBtn.className = currentPhoneSubMode === 'password' ? actCls : inactCls;
    if (currentAuthMode === 'phone') {
      formPhoneStep?.classList.toggle('hidden', currentPhoneSubMode !== 'otp');
      formPhonePwStep?.classList.toggle('hidden', currentPhoneSubMode !== 'password');
    }
    if (errorMsg) errorMsg.classList.add('hidden');
    if (focusInput && currentAuthMode === 'phone') {
      setTimeout(() => {
        if (currentPhoneSubMode === 'password') document.getElementById('auth-pw-phone-input')?.focus();
        else document.getElementById('auth-phone-input')?.focus();
      }, 40);
    }
  }

  function setPwActionMode(mode) {
    currentPwActionMode = mode === 'register' ? 'register' : 'login';
    const actCls = 'py-1.5 rounded-lg text-[11px] font-extrabold bg-white text-stone-900 shadow-2xs cursor-pointer';
    const inactCls = 'py-1.5 rounded-lg text-[11px] font-bold text-stone-500 hover:text-stone-900 cursor-pointer';
    if (pwModeLoginBtn) pwModeLoginBtn.className = currentPwActionMode === 'login' ? actCls : inactCls;
    if (pwModeRegBtn) pwModeRegBtn.className = currentPwActionMode === 'register' ? actCls : inactCls;
    pwNameWrap?.classList.toggle('hidden', currentPwActionMode !== 'register');
    const nameInp = document.getElementById('auth-pw-name-input');
    if (nameInp) nameInp.required = currentPwActionMode === 'register';
    const pwInp = document.getElementById('auth-pw-password-input');
    if (pwInp) pwInp.autocomplete = currentPwActionMode === 'register' ? 'new-password' : 'current-password';
    if (pwSubmitBtn) {
      pwSubmitBtn.innerHTML = currentPwActionMode === 'register'
        ? '<span>✨</span> Create Account with Mobile &amp; Password ➔'
        : '<span>🔑</span> Sign In with Mobile &amp; Password ➔';
    }
  }

  function setAuthMode(mode, { focusInput = false } = {}) {
    currentAuthMode = normalizeAuthMethod(mode);
    const activeCls = 'py-2 px-2.5 rounded-lg text-xs font-extrabold transition-all bg-white text-amber-800 shadow-sm flex items-center justify-center gap-1.5';
    const inactiveCls = 'py-2 px-2.5 rounded-lg text-xs font-bold transition-all text-stone-500 hover:text-stone-900 flex items-center justify-center gap-1.5';
    if (modePhoneBtn) {
      modePhoneBtn.className = currentAuthMode === 'phone' ? activeCls : inactiveCls;
      modePhoneBtn.setAttribute('aria-selected', currentAuthMode === 'phone' ? 'true' : 'false');
    }
    if (modeEmailBtn) {
      modeEmailBtn.className = currentAuthMode === 'email' ? activeCls : inactiveCls;
      modeEmailBtn.setAttribute('aria-selected', currentAuthMode === 'email' ? 'true' : 'false');
    }
    phoneSubWrap?.classList.toggle('hidden', currentAuthMode !== 'phone');
    if (currentAuthMode === 'phone') {
      formPhoneStep?.classList.toggle('hidden', currentPhoneSubMode !== 'otp');
      formPhonePwStep?.classList.toggle('hidden', currentPhoneSubMode !== 'password');
    } else {
      formPhoneStep?.classList.add('hidden');
      formPhonePwStep?.classList.add('hidden');
    }
    if (formEmailStep) formEmailStep.classList.toggle('hidden', currentAuthMode !== 'email');
    if (errorMsg) errorMsg.classList.add('hidden');
    if (focusInput) {
      setTimeout(() => {
        if (currentAuthMode === 'email') document.getElementById('auth-email-input')?.focus();
        else if (currentPhoneSubMode === 'password') document.getElementById('auth-pw-phone-input')?.focus();
        else document.getElementById('auth-phone-input')?.focus();
      }, 40);
    }
  }

  modePhoneBtn?.addEventListener('click', () => setAuthMode('phone', { focusInput: true }));
  modeEmailBtn?.addEventListener('click', () => setAuthMode('email', { focusInput: true }));
  phoneSubOtpBtn?.addEventListener('click', () => setPhoneSubMode('otp', { focusInput: true }));
  phoneSubPwBtn?.addEventListener('click', () => setPhoneSubMode('password', { focusInput: true }));
  pwModeLoginBtn?.addEventListener('click', () => setPwActionMode('login'));
  pwModeRegBtn?.addEventListener('click', () => setPwActionMode('register'));
  setPwActionMode('login');
  setPhoneSubMode('otp');
  setAuthMode('phone');

  function switchAuthStep(step) {
    if (errorMsg) errorMsg.classList.add('hidden');
    viewPhone?.classList.add('hidden');
    viewOtp?.classList.add('hidden');
    viewName?.classList.add('hidden');

    if (step === 'phone') {
      viewPhone?.classList.remove('hidden');
      setTimeout(() => {
        if (currentAuthMode === 'email') document.getElementById('auth-email-input')?.focus();
        else document.getElementById('auth-phone-input')?.focus();
      }, 100);
    } else if (step === 'otp') {
      viewOtp?.classList.remove('hidden');
      setTimeout(() => document.getElementById('auth-otp-input')?.focus(), 100);
    } else if (step === 'name') {
      const emailWrap = document.getElementById('auth-new-email-wrap');
      const phoneWrap = document.getElementById('auth-new-phone-wrap');
      if (currentAuthMode === 'email') {
        emailWrap?.classList.add('hidden');
        phoneWrap?.classList.remove('hidden');
      } else {
        emailWrap?.classList.remove('hidden');
        phoneWrap?.classList.add('hidden');
      }
      viewName?.classList.remove('hidden');
      setTimeout(() => document.getElementById('auth-new-name-input')?.focus(), 100);
    }
  }

  function getResendButtonLabel() {
    if (currentAuthMode === 'email') return "Didn't receive code? Resend to Email";
    if (currentAuthChannel === 'sms') return "Didn't receive code? Resend via SMS";
    return "Didn't receive code? Resend via WhatsApp";
  }

  function startOtpCountdown(seconds = 25) {
    if (otpCountdownTimer) clearInterval(otpCountdownTimer);
    const container = document.getElementById('otp-timer-container');
    const counter = document.getElementById('otp-timer-count');
    const resendBtn = document.getElementById('btn-resend-phone-otp');

    container?.classList.remove('hidden');
    if (resendBtn) {
      resendBtn.classList.add('hidden');
      resendBtn.disabled = false;
      resendBtn.textContent = getResendButtonLabel();
    }
    let remaining = seconds;
    if (counter) counter.textContent = remaining;

    otpCountdownTimer = setInterval(() => {
      remaining--;
      if (counter) counter.textContent = remaining;
      if (remaining <= 0) {
        clearInterval(otpCountdownTimer);
        otpCountdownTimer = null;
        container?.classList.add('hidden');
        if (resendBtn) {
          resendBtn.disabled = false;
          resendBtn.textContent = getResendButtonLabel();
          resendBtn.classList.remove('hidden');
        }
      }
    }, 1000);
  }

  function syncDemoOtpToast(data) {
    const demoToast = document.getElementById('auth-demo-sms-toast');
    const demoTitleEl = document.getElementById('auth-demo-toast-title');
    const demoOtpEl = document.getElementById('auth-demo-otp-number');
    const otpInput = document.getElementById('auth-otp-input');
    const openWaChat = document.getElementById('btn-open-wa-chat');
    const autofillBtn = document.getElementById('btn-demo-autofill');

    if (demoTitleEl) {
      if (currentAuthMode === 'email') {
        demoTitleEl.innerHTML = data?.fallbackMode
          ? '<span class="text-base">✉️</span> Instant Email OTP • LIMRA'
          : '<span class="text-base">✉️</span> Email Test OTP • LIMRA';
      } else if (currentAuthChannel === 'sms') {
        demoTitleEl.innerHTML = data?.fallbackMode
          ? '<span class="text-base">📱</span> Instant SMS OTP • LIMRA'
          : '<span class="text-base">📱</span> SMS Test OTP • LIMRA';
      } else {
        demoTitleEl.innerHTML = data?.fallbackMode
          ? '<span class="text-base">💬</span> Instant WhatsApp OTP • LIMRA'
          : '<span class="text-base">💬</span> WhatsApp Test OTP • LIMRA';
      }
    }

    if (data?.waLink && openWaChat) {
      openWaChat.href = data.waLink;
      openWaChat.classList.remove('hidden');
    } else if (openWaChat) {
      openWaChat.classList.add('hidden');
    }

    currentDemoOtp = data?.otp ? String(data.otp).trim() : '';
    if (currentDemoOtp) {
      if (demoOtpEl) demoOtpEl.textContent = currentDemoOtp;
      demoToast?.classList.remove('hidden');
      if (autofillBtn) {
        autofillBtn.onclick = () => {
          if (otpInput && currentDemoOtp) {
            otpInput.value = currentDemoOtp;
            otpInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        };
      }
    } else {
      demoToast?.classList.add('hidden');
    }
  }

  function populateOtpStepUi(data, { prefixText, targetText, badgeHtml, badgeClass }) {
    const prefixEl = document.getElementById('auth-otp-target-prefix');
    const displayEl = document.getElementById('auth-display-target-phone');
    const channelBadge = document.getElementById('auth-channel-badge');
    const otpInput = document.getElementById('auth-otp-input');

    if (prefixEl) prefixEl.textContent = prefixText;
    if (displayEl) displayEl.textContent = targetText;
    if (channelBadge) {
      channelBadge.innerHTML = badgeHtml;
      channelBadge.className = badgeClass;
    }
    if (otpInput) otpInput.value = '';
    syncDemoOtpToast(data);
  }

  // Helper to send Phone OTP (via WhatsApp default or SMS)
  async function triggerSendOtp(channel = 'whatsapp') {
    const phoneInput = document.getElementById('auth-phone-input');
    const validation = validateCustomerLoginInput({ method: 'phone', phone: phoneInput?.value || '' });
    if (!validation.valid) {
      displayError(validation.error);
      phoneInput?.focus();
      return;
    }

    currentAuthMode = 'phone';
    currentAuthPhone = validation.cleanPhone;
    currentAuthChannel = channel;

    const submitBtn = document.getElementById('btn-send-phone-otp');
    const smsBtn = document.getElementById('btn-send-sms-fallback');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = channel === 'whatsapp' ? 'Sending WhatsApp OTP...' : 'Sending SMS OTP...';
    }
    if (smsBtn) {
      smsBtn.disabled = true;
      if (channel === 'sms') smsBtn.textContent = 'Sending SMS OTP...';
    }

    try {
      const res = await fetch(resolveApiUrl('/api/auth'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send-otp',
          phone: currentAuthPhone,
          channel: currentAuthChannel
        })
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to send OTP.');
      }

      populateOtpStepUi(data, {
        prefixText: '+91 ',
        targetText: `${currentAuthPhone.slice(0, 5)} ${currentAuthPhone.slice(5)}`,
        badgeHtml: channel === 'whatsapp' ? '<span>💬</span> WhatsApp' : '<span>📱</span> SMS',
        badgeClass: channel === 'whatsapp'
          ? 'text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 flex items-center gap-1'
          : 'text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 flex items-center gap-1'
      });

      switchAuthStep('otp');
      startOtpCountdown(25);
    } catch (err) {
      displayError(err.message || 'Unable to send OTP. Please check your connection.');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>💬</span> Get OTP on WhatsApp ➔';
      }
      if (smsBtn) {
        smsBtn.disabled = false;
        smsBtn.innerHTML = '<span>📱</span> Or receive OTP via SMS';
      }
    }
  }

  // Helper to send Email OTP
  async function triggerSendEmailOtp() {
    const emailInput = document.getElementById('auth-email-input');
    const validation = validateCustomerLoginInput({ method: 'email', email: emailInput?.value || '' });
    if (!validation.valid) {
      displayError(validation.error);
      emailInput?.focus();
      return;
    }

    currentAuthMode = 'email';
    currentAuthEmail = validation.cleanEmail;
    currentAuthChannel = 'email';

    const submitBtn = document.getElementById('btn-send-email-otp');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending Email OTP...';
    }

    try {
      const res = await fetch(resolveApiUrl('/api/auth'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send-email-otp',
          email: currentAuthEmail
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to send Email OTP.');
      }

      populateOtpStepUi(data, {
        prefixText: '',
        targetText: currentAuthEmail,
        badgeHtml: '<span>✉️</span> Email OTP',
        badgeClass: 'text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 flex items-center gap-1'
      });

      switchAuthStep('otp');
      startOtpCountdown(25);
    } catch (err) {
      displayError(err.message || 'Unable to send Email OTP.');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>✉️</span> Send OTP to Email ➔';
      }
    }
  }

  // 1. Submit Phone Number -> WhatsApp OTP
  formPhoneStep?.addEventListener('submit', (e) => {
    e.preventDefault();
    triggerSendOtp('whatsapp');
  });

  // Secondary SMS Fallback button
  document.getElementById('btn-send-sms-fallback')?.addEventListener('click', (e) => {
    e.preventDefault();
    triggerSendOtp('sms');
  });

  // 1b. Submit Mobile + Password Login / Sign Up
  formPhonePwStep?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const phoneEl = document.getElementById('auth-pw-phone-input');
    const pwEl = document.getElementById('auth-pw-password-input');
    const nameEl = document.getElementById('auth-pw-name-input');
    const validation = validateCustomerLoginInput({ method: 'phone', phone: phoneEl?.value || '' });
    if (!validation.valid) {
      displayError(validation.error);
      phoneEl?.focus();
      return;
    }
    const password = String(pwEl?.value || '');
    if (password.length < 6) {
      displayError('Password must be at least 6 characters.');
      pwEl?.focus();
      return;
    }
    const name = String(nameEl?.value || '').trim();
    if (currentPwActionMode === 'register' && !name) {
      displayError('Please enter your full name to create an account.');
      nameEl?.focus();
      return;
    }

    if (pwSubmitBtn) {
      pwSubmitBtn.disabled = true;
      pwSubmitBtn.textContent = currentPwActionMode === 'register' ? 'Creating Account...' : 'Signing In...';
    }

    try {
      const action = currentPwActionMode === 'register' ? 'phone-password-register' : 'phone-password-login';
      const res = await fetch(resolveApiUrl('/api/auth'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          phone: validation.cleanPhone,
          password,
          ...(currentPwActionMode === 'register' ? { name } : {})
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (res.status === 404 || data.code === 'ACCOUNT_NOT_FOUND') {
          throw new Error('No password account found for this mobile number. Switch to "New Account" above to create one in seconds!');
        }
        if (res.status === 409 || data.code === 'ACCOUNT_EXISTS') {
          throw new Error('This mobile number already has a password account. Switch to "Sign In" above!');
        }
        throw new Error(data.message || 'Mobile login failed. Please check your credentials.');
      }

      await completeSupabaseSessionFromAuthResponse(data);
      await checkAuthStatus({ forceSync: true });
      switchAccountTab('orders');
      showToast(data.message || 'Signed in successfully!', 'success');
      if (pwEl) pwEl.value = '';
      closeDrawer();
      promptLocationGateIfNeeded();
    } catch (err) {
      displayError(err.message || 'Unable to sign in with mobile & password.');
    } finally {
      if (pwSubmitBtn) {
        pwSubmitBtn.disabled = false;
        setPwActionMode(currentPwActionMode);
      }
    }
  });

  // Email Login Form submit
  formEmailStep?.addEventListener('submit', (e) => {
    e.preventDefault();
    triggerSendEmailOtp();
  });

  // Back to Step 1
  document.getElementById('btn-back-to-phone')?.addEventListener('click', () => {
    switchAuthStep('phone');
  });

  // Resend OTP button
  document.getElementById('btn-resend-phone-otp')?.addEventListener('click', async () => {
    const resendBtn = document.getElementById('btn-resend-phone-otp');
    if (resendBtn) {
      resendBtn.disabled = true;
      resendBtn.textContent = 'Resending...';
    }

    try {
      const payload = currentAuthMode === 'email'
        ? { action: 'resend-email-otp', email: currentAuthEmail }
        : { action: 'resend-otp', phone: currentAuthPhone, channel: currentAuthChannel };

      const res = await fetch(resolveApiUrl('/api/auth'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Failed to resend code');

      syncDemoOtpToast(data);
      startOtpCountdown(25);
      showToast('New OTP sent!', 'info');
    } catch (err) {
      displayError(err.message || 'Failed to resend OTP.');
      if (resendBtn) {
        resendBtn.disabled = false;
        resendBtn.textContent = getResendButtonLabel();
      }
    }
  });

  // Auto-submit OTP when 6 digits are typed
  const otpInputEl = document.getElementById('auth-otp-input');
  otpInputEl?.addEventListener('input', () => {
    const val = otpInputEl.value.replace(/\D/g, '');
    otpInputEl.value = val;
    if (errorMsg) errorMsg.classList.add('hidden');
    if (val.length === 6 && !isVerifyingOtp) {
      document.getElementById('form-verify-otp')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  });

  async function completeSupabaseSessionFromAuthResponse(data) {
    let lastErr = null;

    // 1. Prefer credentials signInWithPassword when provided, with automatic magicLinkTokenHash fallback
    if (data?.credentials?.email && (data.credentials.token || data.credentials.password)) {
      const { error: signInErr } = await insforge.auth.signInWithPassword({
        email: data.credentials.email,
        password: data.credentials.token || data.credentials.password
      });
      if (!signInErr) return;
      lastErr = signInErr;
    }

    // 2. Fallback (or primary when credentials is null, e.g. staff-safe email OTP) via verifyOtp magiclink
    if (data?.magicLinkTokenHash && typeof insforge.auth.verifyOtp === 'function') {
      const { error: magicErr } = await insforge.auth.verifyOtp({
        token_hash: data.magicLinkTokenHash,
        type: 'magiclink'
      });
      if (!magicErr) return;
      lastErr = magicErr;
    }

    if (lastErr) throw lastErr;
  }

  function promptLocationGateIfNeeded() {
    let existingLoc = null;
    try { existingLoc = JSON.parse(localStorage.getItem(ACTIVE_LOCATION_STORAGE_KEY) || 'null'); } catch (e) {}
    if (!existingLoc && !userProfile?.delivery_area && !userProfile?.address) {
      setTimeout(() => openBlinkitLocationModal(), 200);
    }
  }

  // 2. Submit OTP -> Verify (Phone or Email)
  document.getElementById('form-verify-otp')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isVerifyingOtp) return;
    const otpInput = document.getElementById('auth-otp-input');
    const otpVal = otpInput?.value.trim() || '';

    if (otpVal.length !== 6) {
      displayError('Please enter the full 6-digit OTP code.');
      return;
    }

    isVerifyingOtp = true;
    const submitBtn = document.getElementById('btn-verify-otp-action');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Verifying...';
    }

    try {
      const bodyPayload = currentAuthMode === 'email'
        ? { action: 'verify-email-otp', email: currentAuthEmail, otp: otpVal }
        : { action: 'verify-otp', phone: currentAuthPhone, otp: otpVal, channel: currentAuthChannel };

      const res = await fetch(resolveApiUrl('/api/auth'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload)
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Invalid verification code.');
      }

      if (data.requiresName) {
        currentVerifiedOtp = otpVal;
        switchAuthStep('name');
        return;
      }

      await completeSupabaseSessionFromAuthResponse(data);
      await checkAuthStatus({ forceSync: true });
      switchAccountTab('orders');
      showToast(data.message || 'Signed in successfully!', 'success');
      closeDrawer();
      promptLocationGateIfNeeded();
    } catch (err) {
      displayError(err.message || 'Verification failed.');
    } finally {
      isVerifyingOtp = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Verify & Proceed ➔';
      }
    }
  });

  // 3. Complete Name Registration (For New Users — Phone or Email)
  document.getElementById('form-complete-name')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('auth-new-name-input');
    const emailInput = document.getElementById('auth-new-email-input');
    const newPhoneInput = document.getElementById('auth-new-phone-input');
    const nameVal = nameInput?.value.trim();

    if (!nameVal) {
      displayError('Please enter your name.');
      nameInput?.focus();
      return;
    }

    const submitBtn = document.getElementById('btn-complete-name-action');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating Account...';

    try {
      const payload = currentAuthMode === 'email'
        ? {
            action: 'complete-email-registration',
            email: currentAuthEmail,
            otp: currentVerifiedOtp,
            name: nameVal,
            phone: newPhoneInput?.value?.trim() || undefined
          }
        : {
            action: 'complete-registration',
            phone: currentAuthPhone,
            otp: currentVerifiedOtp,
            name: nameVal,
            email: emailInput?.value.trim() || null,
            channel: currentAuthChannel
          };

      const res = await fetch(resolveApiUrl('/api/auth'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to complete registration.');
      }

      await completeSupabaseSessionFromAuthResponse(data);
      await checkAuthStatus({ forceSync: true });
      switchAccountTab('orders');
      showToast(data.message || `Welcome to LIMRA, ${nameVal}!`, 'success');
      closeDrawer();
      promptLocationGateIfNeeded();
    } catch (err) {
      displayError(err.message || 'Registration failed.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Start Ordering ➔';
    }
  });

  // 3b. Google OAuth Handler + Auth State Listener for OAuth redirect hydration
  document.getElementById('oauth-google-btn')?.addEventListener('click', async () => {
    try {
      await insforge.auth.signInWithOAuth({
        provider: 'google',
        redirectTo: window.location.origin
      });
    } catch (err) {
      displayError(err.message || 'Google Auth redirection failed.');
    }
  });

  if (typeof insforge.auth.onAuthStateChange === 'function') {
    insforge.auth.onAuthStateChange(async (event, session) => {
      if (event === 'SIGNED_IN' && session?.user && !isAuthHydrating) {
        await checkAuthStatus({ forceSync: true });
        promptLocationGateIfNeeded();
      }
    });
  }

  // 4. Log Out Handler
  document.getElementById('auth-logout-btn')?.addEventListener('click', async () => {
    if (!confirm('Are you sure you want to sign out?')) return;
    await insforge.auth.signOut();
    currentUser = null;
    userProfile = null;

    try {
      offlineSync.clearSensitiveUserData();
      localStorage.removeItem(ACTIVE_LOCATION_STORAGE_KEY);
      localStorage.removeItem(USER_PROFILE_CACHE_KEY);
    } catch (e) {}

    if (realtimeSubscribedPhone) {
      try {
        insforge.realtime.unsubscribe(`customer-notifications:${realtimeSubscribedPhone}`);
      } catch (err) {}
      realtimeSubscribedPhone = null;
    }
    if (pollingIntervalId) {
      clearInterval(pollingIntervalId);
      pollingIntervalId = null;
    }

    const badgeEl = document.getElementById('customer-notif-badge');
    const countEl = document.getElementById('customer-notif-count');
    const listEl = document.getElementById('customer-notif-items');
    if (badgeEl) badgeEl.classList.add('hidden');
    if (countEl) countEl.textContent = '';
    if (listEl) listEl.innerHTML = `<p class="p-6 text-center text-xs text-slate-400 italic">No notifications yet</p>`;

    renderAuthUI();
    updateCheckoutAuthBanner();
    updateHeaderLocationDisplay(null);

    if (document.getElementById('order-customer-name')) document.getElementById('order-customer-name').value = '';
    if (document.getElementById('order-customer-phone')) document.getElementById('order-customer-phone').value = '';
    if (document.getElementById('order-customer-email')) document.getElementById('order-customer-email').value = '';
    if (document.getElementById('order-address')) document.getElementById('order-address').value = '';
    updateCartUI();

    showToast('Signed out successfully.', 'info');
    closeDrawer();
  });

  // 5a. Profile Basic Info Save (Name, Phone, Email)
  document.getElementById('form-profile-basic')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentUser) return;
    setInlineFeedback('profile-basic-feedback', '');

    const name = document.getElementById('profile-name')?.value?.trim() || '';
    const phone = document.getElementById('profile-phone')?.value?.trim() || '';
    const email = document.getElementById('profile-email')?.value?.trim().toLowerCase() || '';

    if (!name) {
      setInlineFeedback('profile-basic-feedback', 'Please enter your full name.', 'error');
      document.getElementById('profile-name')?.focus();
      return;
    }
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    if (!cleanPhone || cleanPhone.length < 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
      setInlineFeedback('profile-basic-feedback', 'Please enter a valid 10-digit Indian mobile number.', 'error');
      document.getElementById('profile-phone')?.focus();
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setInlineFeedback('profile-basic-feedback', 'Please enter a valid email address.', 'error');
      document.getElementById('profile-email')?.focus();
      return;
    }

    const btn = document.getElementById('profile-basic-save-btn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>⏳</span> Saving...';
    }

    try {
      const token = await getSessionAccessToken();
      let updatedProfile = null;
      if (token) {
        updatedProfile = await saveCustomerProfileToServer(token, {
          name,
          phone: cleanPhone,
          email: email || undefined
        });
      }

      userProfile = {
        ...userProfile,
        ...(updatedProfile || {}),
        name,
        phone: cleanPhone,
        email: email || userProfile?.email || null
      };
      try { localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile)); } catch (e) {}
      localStorage.setItem('limra-customer-details', JSON.stringify({
        name: userProfile.name,
        phone: userProfile.phone,
        email: userProfile.email || '',
        address: userProfile.address || '',
        delivery_area: userProfile.delivery_area || '',
        landmark: userProfile.landmark || ''
      }));

      if (document.getElementById('order-customer-name')) document.getElementById('order-customer-name').value = userProfile.name;
      if (document.getElementById('order-customer-phone')) document.getElementById('order-customer-phone').value = userProfile.phone;
      if (document.getElementById('order-customer-email')) document.getElementById('order-customer-email').value = userProfile.email || '';

      renderAuthUI();
      updateCheckoutAuthBanner();
      setInlineFeedback('profile-basic-feedback', '✅ Profile details saved & synced to server!', 'success');
      showCartToast('✅ Personal profile updated & synced!');
      await loadUserHistory();
    } catch (err) {
      const isDuplicatePhone = err?.code === 'PHONE_ALREADY_IN_USE' || err?.status === 409;
      const errMsg = isDuplicatePhone
        ? '⚠️ This mobile number is already linked to another customer account. Please use a different number.'
        : (err.message || 'Failed to save profile info.');
      setInlineFeedback('profile-basic-feedback', errMsg, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>💾</span> Save Profile Info';
      }
    }
  });

  // 5b. Address Tag Pills, New Address Reset & GPS Pin in Address Tab
  document.querySelectorAll('.addr-tag-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      setActiveAddrTagPill(pill.dataset.addrTag || 'Home');
    });
  });

  document.getElementById('btn-open-new-address-form')?.addEventListener('click', () => {
    setInlineFeedback('profile-address-feedback', '');
    if (document.getElementById('address-edit-id')) document.getElementById('address-edit-id').value = '';
    setActiveAddrTagPill('Home');
    if (document.getElementById('address-form-heading')) document.getElementById('address-form-heading').textContent = 'Add New Address';
    if (document.getElementById('profile-delivery-area')) {
      document.getElementById('profile-delivery-area').value = '';
      updateProfileDeliveryFeeDisplay('');
    }
    if (document.getElementById('profile-address')) document.getElementById('profile-address').value = '';
    if (document.getElementById('profile-landmark')) document.getElementById('profile-landmark').value = '';
    if (document.getElementById('profile-address-default')) document.getElementById('profile-address-default').checked = true;
    updateProfileAddressGpsBadge(null, null);
    document.getElementById('profile-address')?.focus();
  });

  let profileMiniMapCtrl = null;

  async function applyProfileGpsCoordinates(lat, lng) {
    updateProfileAddressGpsBadge(lat, lng);
    const geo = await reverseGeocodeCoordinates(lat, lng, {
      apiKey: getActiveGoogleMapsKey(),
      deliveryAreas: getAvailableDeliveryAreasList()
    });
    const areaEl = document.getElementById('profile-delivery-area');
    if (areaEl && geo.delivery_area) {
      areaEl.value = geo.delivery_area;
      updateProfileDeliveryFeeDisplay(geo.delivery_area);
    }
    const addrEl = document.getElementById('profile-address');
    if (addrEl && (geo.formattedAddress || geo.display_name)) {
      addrEl.value = geo.formattedAddress || geo.display_name;
    }
    const landmarkEl = document.getElementById('profile-landmark');
    if (landmarkEl && !landmarkEl.value.trim() && geo.landmark) {
      landmarkEl.value = geo.landmark;
    }
    const zonePill = document.getElementById('profile-zone-validation-pill');
    if (zonePill) {
      const v = validateDeliveryZoneSelection(
        { delivery_area: geo.delivery_area, address_line: geo.display_name, latitude: lat, longitude: lng, distanceKm: geo.distanceKm },
        getAvailableDeliveryAreasList()
      );
      zonePill.textContent = v.outOfZone ? `⚠️ ${v.message}` : `✅ ${v.message}`;
      zonePill.className = v.outOfZone
        ? 'text-[11px] font-bold px-3 py-2 rounded-xl border border-red-200 bg-red-50 text-red-700'
        : 'text-[11px] font-bold px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800';
    }
    return geo;
  }

  async function showProfileMiniMap(lat, lng) {
    const wrap = document.getElementById('profile-address-map-wrap');
    const container = document.getElementById('profile-address-map');
    const badge = document.getElementById('profile-map-engine-badge');
    if (!wrap || !container) return;
    wrap.classList.remove('hidden');

    if (!profileMiniMapCtrl) {
      profileMiniMapCtrl = await mountInteractivePinMap(container, {
        lat,
        lng,
        zoom: 16,
        apiKey: getActiveGoogleMapsKey(),
        hasInitialPin: true,
        onPinChange: async (pos) => {
          try {
            await applyProfileGpsCoordinates(pos.lat, pos.lng);
            setInlineFeedback('profile-address-feedback', '📍 Pin moved — address updated automatically!', 'success');
          } catch {}
        }
      });
      if (badge && profileMiniMapCtrl) {
        badge.textContent = profileMiniMapCtrl.engine === 'google_maps' ? 'Google Maps' : 'Leaflet Map';
      }
    } else {
      profileMiniMapCtrl.setPin(lat, lng, 16, false);
    }
    setTimeout(() => profileMiniMapCtrl?.invalidateSize?.(), 120);
  }

  document.getElementById('profile-use-current-gps-btn')?.addEventListener('click', () => {
    const gpsBtn = document.getElementById('profile-use-current-gps-btn');
    setInlineFeedback('profile-address-feedback', '');
    if (!navigator.geolocation) {
      setInlineFeedback('profile-address-feedback', 'Geolocation is not supported on this browser.', 'error');
      return;
    }
    if (gpsBtn) {
      gpsBtn.disabled = true;
      gpsBtn.textContent = '⏳ Detecting GPS...';
    }
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const lat = position.coords.latitude;
          const lng = position.coords.longitude;
          await showProfileMiniMap(lat, lng);
          await applyProfileGpsCoordinates(lat, lng);
          setInlineFeedback('profile-address-feedback', '📍 Current location pinned & address extracted! Click Save below.', 'success');
        } catch (err) {
          setInlineFeedback('profile-address-feedback', 'GPS coordinates captured, please verify your street address below.', 'info');
        } finally {
          if (gpsBtn) {
            gpsBtn.disabled = false;
            gpsBtn.textContent = '📍 Use My Current Location';
          }
        }
      },
      () => {
        if (gpsBtn) {
          gpsBtn.disabled = false;
          gpsBtn.textContent = '📍 Use My Current Location';
        }
        setInlineFeedback('profile-address-feedback', 'Location permission denied. You can still select an area & type your address.', 'error');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  document.getElementById('profile-pin-gps-btn')?.addEventListener('click', () => {
    closeDrawer();
    openBlinkitLocationModal();
  });

  // 5c. Profile Delivery Area Change Listener
  const profileAreaEl = document.getElementById('profile-delivery-area');
  if (profileAreaEl) {
    profileAreaEl.addEventListener('change', () => {
      const selectedArea = profileAreaEl.value;
      updateProfileDeliveryFeeDisplay(selectedArea);
      const zonePill = document.getElementById('profile-zone-validation-pill');
      if (zonePill) {
        if (selectedArea) {
          const v = validateDeliveryZoneSelection(
            {
              delivery_area: selectedArea,
              latitude: document.getElementById('profile-address-lat')?.value || null,
              longitude: document.getElementById('profile-address-lng')?.value || null
            },
            getAvailableDeliveryAreasList()
          );
          zonePill.textContent = v.outOfZone ? `⚠️ ${v.message}` : `✅ ${v.message}`;
          zonePill.className = v.outOfZone
            ? 'text-[11px] font-bold px-3 py-2 rounded-xl border border-red-200 bg-red-50 text-red-700'
            : 'text-[11px] font-bold px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800';
        } else {
          zonePill.classList.add('hidden');
        }
      }
      if (selectedArea && selectedArea !== 'custom') {
        selectedDeliveryArea = selectedArea;
        const orderAreaSelect = document.getElementById('order-delivery-area');
        if (orderAreaSelect) orderAreaSelect.value = selectedArea;
        updateLocationBadge(true);
        updateCartUI();
      }
    });
  }

  // 6. Save Address Book Entry & Sync Location
  document.getElementById('form-profile-details')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentUser) return;
    setInlineFeedback('profile-address-feedback', '');

    const editId = document.getElementById('address-edit-id')?.value?.trim() || '';
    const label = document.getElementById('profile-address-tag')?.value || 'Home';
    const deliveryArea = document.getElementById('profile-delivery-area')?.value || '';
    const address = document.getElementById('profile-address')?.value?.trim() || '';
    const landmark = document.getElementById('profile-landmark')?.value?.trim() || '';
    const isDefault = document.getElementById('profile-address-default')?.checked !== false;
    const rawLat = document.getElementById('profile-address-lat')?.value?.trim();
    const rawLng = document.getElementById('profile-address-lng')?.value?.trim();
    const parsedLat = rawLat && Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
    const parsedLng = rawLng && Number.isFinite(Number(rawLng)) ? Number(rawLng) : null;

    if (!address) {
      setInlineFeedback('profile-address-feedback', 'Please enter your detailed delivery address.', 'error');
      document.getElementById('profile-address')?.focus();
      return;
    }

    const saveBtn = document.getElementById('profile-save-btn');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span>⏳</span> Saving address...';
    }

    try {
      const addressObj = {
        id: editId || undefined,
        label,
        address_line: address,
        address,
        delivery_area: deliveryArea || null,
        landmark: landmark || '',
        latitude: parsedLat,
        longitude: parsedLng,
        delivery_notes: document.getElementById('profile-delivery-notes')?.value?.trim() || document.getElementById('order-delivery-notes')?.value || userProfile?.delivery_notes || '',
        location_verified: Boolean(deliveryArea) || (parsedLat !== null && parsedLng !== null) || (document.getElementById('order-location-verified')?.value === 'true'),
        is_default: isDefault
      };

      const nextBook = upsertAddressInBook(userProfile?.addresses || [], addressObj);
      const defaultEntry = nextBook.find((a) => a.is_default) || nextBook[0];
      const token = await getSessionAccessToken();
      let updatedProfile = null;
      if (token) {
        updatedProfile = await saveCustomerProfileToServer(token, {
          addresses: nextBook,
          default_address_id: defaultEntry?.id || null
        });
      } else {
        await insforge.database
          .from('customer_profiles')
          .update({ addresses: nextBook, default_address_id: defaultEntry?.id || null })
          .eq('id', currentUser.id);
      }

      userProfile = {
        ...userProfile,
        ...(updatedProfile || {}),
        addresses: nextBook,
        default_address_id: defaultEntry?.id || null,
        address: defaultEntry?.address_line || address,
        delivery_area: defaultEntry?.delivery_area || deliveryArea,
        landmark: defaultEntry?.landmark || landmark,
        latitude: defaultEntry?.latitude ?? addressObj.latitude,
        longitude: defaultEntry?.longitude ?? addressObj.longitude,
        location_verified: defaultEntry?.location_verified ?? addressObj.location_verified
      };

      try { localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile)); } catch (e) {}
      if (document.getElementById('address-edit-id')) document.getElementById('address-edit-id').value = '';
      if (document.getElementById('profile-delivery-notes')) document.getElementById('profile-delivery-notes').value = '';
      if (document.getElementById('address-form-heading')) document.getElementById('address-form-heading').textContent = 'Add / Edit Address';
      setActiveAddrTagPill('Home');
      updateProfileAddressGpsBadge(null, null);

      if (defaultEntry) {
        applyActiveCustomerLocation({ ...defaultEntry, location_verified: true }, { closeModal: false });
      }
      renderSavedAddressesList();
      renderBlinkitLocationModalLists();
      renderAuthUI();

      const deliveryFee = deliveryArea && deliveryArea !== 'custom'
        ? (AREA_DELIVERY_CHARGES[deliveryArea.toLowerCase()] ?? 0)
        : null;
      const feeText = deliveryFee !== null ? ` (Delivery Fee: ₹${deliveryFee})` : '';
      setInlineFeedback('profile-address-feedback', `✅ ${label} address saved & synced!${feeText}`, 'success');
      showCartToast(`✅ Address saved & synced!${feeText}`);
    } catch (err) {
      setInlineFeedback('profile-address-feedback', 'Failed to save address: ' + (err.message || err), 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<span>💾</span> Save Address &amp; Delivery Location';
      }
    }
  });

  // 7. Save Privacy Settings & Clear Local Cache
  document.getElementById('btn-save-privacy-prefs')?.addEventListener('click', async () => {
    if (!currentUser) return;
    setInlineFeedback('privacy-prefs-feedback', '');
    const prefs = normalizeCustomerPrivacyPrefs({
      save_addresses: document.getElementById('privacy-save-addresses')?.checked !== false,
      order_updates: document.getElementById('privacy-order-updates')?.checked !== false,
      promo_offers: Boolean(document.getElementById('privacy-promo-offers')?.checked),
      share_live_location: document.getElementById('privacy-share-location')?.checked !== false
    });

    const btn = document.getElementById('btn-save-privacy-prefs');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Saving Preferences...';
    }

    try {
      const token = await getSessionAccessToken();
      let updatedProfile = null;
      if (token) {
        updatedProfile = await saveCustomerProfileToServer(token, { privacy_prefs: prefs });
      }
      userProfile = {
        ...userProfile,
        ...(updatedProfile || {}),
        privacy_prefs: prefs
      };
      try { localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile)); } catch (e) {}
      renderPrivacyPrefsUI();
      setInlineFeedback('privacy-prefs-feedback', '🔒 Privacy preferences saved to your account!', 'success');
      showCartToast('🔒 Privacy preferences saved!');
    } catch (err) {
      setInlineFeedback('privacy-prefs-feedback', err.message || 'Failed to update privacy preferences.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>🔒</span> Save Privacy Settings';
      }
    }
  });

  document.getElementById('btn-clear-local-cache')?.addEventListener('click', () => {
    try {
      offlineSync.clearSensitiveUserData();
      localStorage.removeItem(ACTIVE_LOCATION_STORAGE_KEY);
      localStorage.removeItem(USER_PROFILE_CACHE_KEY);
      updateHeaderLocationDisplay(null);
      setInlineFeedback('privacy-prefs-feedback', '🧹 Local cached details cleared from this device.', 'info');
      showCartToast('🧹 Local cached details cleared from this device.');
    } catch (e) {}
  });

  // Initialize checks
  await checkAuthStatus();
}

async function checkAuthStatus() {
  if (isAuthHydrating) return;
  isAuthHydrating = true;
  try {
    const { data } = await insforge.auth.getCurrentUser();
    const user = data?.user || null;
    currentUser = user;

    if (user) {
      const token = await getSessionAccessToken();
      let synced = null;
      if (token) {
        synced = await syncCustomerSessionOnServer(token, {
          name: user.user_metadata?.full_name || user.user_metadata?.name || undefined
        });
        if (!synced) {
          synced = await fetchCustomerProfileFromServer(token);
        }
      }

      if (!synced) {
        try {
          const { data: profiles } = await insforge.database
            .from('customer_profiles')
            .select('*')
            .or(`auth_user_id.eq.${user.id},id.eq.${user.id}`)
            .limit(1);
          synced = profiles?.[0] || null;
        } catch (e) {}
      }

      const isMockEmail = user.email && user.email.endsWith('@limraresturent.in');
      const fallbackPhone = isMockEmail ? user.email.split('@')[0] : (user.user_metadata?.phone || '');
      const baseProfile = synced || {
        id: user.id,
        auth_user_id: user.id,
        name: user.user_metadata?.full_name || user.user_metadata?.name || user.name || 'Customer',
        phone: fallbackPhone,
        email: isMockEmail ? null : (user.email || null),
        addresses: []
      };

      const book = normalizeAddressBook(baseProfile);
      const primaryAddr = book.find((a) => a.is_default) || book[0] || null;
      const privacyPrefs = normalizeCustomerPrivacyPrefs(baseProfile.privacy_prefs);

      userProfile = {
        ...baseProfile,
        email: (baseProfile.email && baseProfile.email.endsWith('@limraresturent.in')) ? null : (baseProfile.email || null),
        phone: baseProfile.phone || fallbackPhone || '',
        addresses: book,
        default_address_id: baseProfile.default_address_id || primaryAddr?.id || null,
        privacy_prefs: privacyPrefs,
        address: primaryAddr?.address_line || baseProfile.address || '',
        delivery_area: primaryAddr?.delivery_area || baseProfile.delivery_area || '',
        landmark: primaryAddr?.landmark || baseProfile.landmark || '',
        latitude: primaryAddr?.latitude ?? baseProfile.latitude ?? null,
        longitude: primaryAddr?.longitude ?? baseProfile.longitude ?? null,
        delivery_notes: primaryAddr?.delivery_notes || baseProfile.delivery_notes || null,
        location_verified: primaryAddr?.location_verified ?? baseProfile.location_verified ?? false
      };

      try {
        localStorage.setItem(USER_PROFILE_CACHE_KEY, JSON.stringify(userProfile));
      } catch (e) {}

      // Auto-fill checkout fields & sync Blinkit header location pill
      if (userProfile.name && document.getElementById('order-customer-name')) {
        document.getElementById('order-customer-name').value = userProfile.name;
      }
      if (userProfile.phone && document.getElementById('order-customer-phone')) {
        document.getElementById('order-customer-phone').value = userProfile.phone;
      }
      if (document.getElementById('order-customer-email')) {
        document.getElementById('order-customer-email').value = userProfile.email || '';
      }

      if (primaryAddr) {
        applyActiveCustomerLocation({ ...primaryAddr, location_verified: true }, { closeModal: false });
      } else {
        updateHeaderLocationDisplay();
      }
      updateCustomerWelcomeStrip();

      await loadUserHistory();
    }

    renderAuthUI();
    updateCheckoutAuthBanner();
    startNotificationListening();
  } catch (err) {
    console.warn('Auth check failed:', err);
  } finally {
    isAuthHydrating = false;
  }
}

function renderAuthUI() {
  const loggedOutView = document.getElementById('auth-logged-out-view');
  const loggedInView = document.getElementById('auth-logged-in-view');
  const loggedInDot = document.getElementById('user-logged-in-dot');

  if (currentUser) {
    loggedOutView?.classList.add('hidden');
    loggedInView?.classList.remove('hidden');
    loggedInDot?.classList.remove('hidden');

    const avatarEl = document.getElementById('profile-avatar-initials');
    const displayName = document.getElementById('profile-display-name');
    const displayEmail = document.getElementById('profile-display-email');
    const profileNameInput = document.getElementById('profile-name');
    const profilePhone = document.getElementById('profile-phone');
    const profileEmailInput = document.getElementById('profile-email');
    const profileVerifiedBadge = document.getElementById('profile-verified-badge');
    const profileLastLogin = document.getElementById('profile-last-login');
    const profileArea = document.getElementById('profile-delivery-area');
    const profileAddress = document.getElementById('profile-address');
    const profileLandmark = document.getElementById('profile-landmark');

    const customerName = userProfile?.name || currentUser.name || 'Valued Client';
    if (avatarEl) {
      const initials = customerName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
      avatarEl.textContent = initials || '👤';
    }
    if (displayName) displayName.textContent = customerName;
    if (profileNameInput) profileNameInput.value = customerName;

    const cleanEmailDisplay = (userProfile?.email && !userProfile.email.endsWith('@limraresturent.in'))
      ? userProfile.email
      : ((currentUser.email && !currentUser.email.endsWith('@limraresturent.in')) ? currentUser.email : '');

    if (displayEmail) {
      displayEmail.textContent = [userProfile?.phone, cleanEmailDisplay].filter(Boolean).join(' · ') || 'LIMRA Account';
    }
    if (profilePhone) profilePhone.value = userProfile?.phone || '';
    if (profileEmailInput) profileEmailInput.value = cleanEmailDisplay;
    if (profileVerifiedBadge) {
      if (userProfile?.phone_verified) {
        profileVerifiedBadge.textContent = '✓ Phone Verified';
        profileVerifiedBadge.className = 'text-[10px] text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200';
      } else {
        profileVerifiedBadge.textContent = '○ Phone Unverified';
        profileVerifiedBadge.className = 'text-[10px] text-amber-700 font-bold bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200';
      }
    }
    if (profileLastLogin) {
      const dt = userProfile?.last_login_at ? new Date(userProfile.last_login_at) : null;
      profileLastLogin.textContent = (dt && !isNaN(dt.getTime()))
        ? dt.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
        : 'Active Session';
    }
    if (profileArea) {
      const currentArea = userProfile?.delivery_area || selectedDeliveryArea || '';
      profileArea.value = currentArea;
      updateProfileDeliveryFeeDisplay(currentArea);
    }
    if (profileAddress) profileAddress.value = userProfile?.address || '';
    if (profileLandmark) profileLandmark.value = userProfile?.landmark || '';

    renderSavedAddressesList();
    renderPrivacyPrefsUI();
    renderBlinkitLocationModalLists();
  } else {
    loggedOutView?.classList.remove('hidden');
    loggedInView?.classList.add('hidden');
    loggedInDot?.classList.add('hidden');
  }
}

async function loadUserHistory() {
  const listEl = document.getElementById('profile-orders-list');
  const countLabel = document.getElementById('profile-orders-count-label');
  if (!listEl) return;

  try {
    const phone = userProfile?.phone || '';
    if (!phone) {
      if (countLabel) countLabel.textContent = 'Sign in / set phone';
      listEl.innerHTML = `
        <div class="text-center py-8 px-4 space-y-2.5">
          <div class="w-12 h-12 mx-auto rounded-2xl bg-amber-50 border border-amber-100 flex items-center justify-center text-xl shadow-inner">📱</div>
          <p class="text-xs font-bold text-slate-700">Phone Number Needed</p>
          <p class="text-[11px] text-slate-400">Save your phone number in the Profile tab to sync your order history!</p>
          <button type="button" id="orders-goto-profile-btn" class="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] transition-all cursor-pointer">
            Add Phone Number ➔
          </button>
        </div>
      `;
      document.getElementById('orders-goto-profile-btn')?.addEventListener('click', () => {
        if (typeof switchAccountTabFn === 'function') switchAccountTabFn('profile');
        setTimeout(() => document.getElementById('profile-phone')?.focus(), 80);
      });
      return;
    }

    const orders = await getCustomerOrders(phone);

    if (!orders || orders.length === 0) {
      if (countLabel) countLabel.textContent = '0 orders';
      listEl.innerHTML = `
        <div class="text-center py-10 px-4 space-y-3">
          <div class="w-16 h-16 mx-auto rounded-2xl bg-amber-50 border border-amber-100 flex items-center justify-center text-3xl shadow-inner">
            🛵
          </div>
          <div class="space-y-1">
            <h5 class="text-xs font-black text-slate-800">No orders placed yet</h5>
            <p class="text-[11px] text-slate-400 max-w-[210px] mx-auto">Hungry? Explore our royal menu and place your first order!</p>
          </div>
          <button id="browse-menu-from-orders-btn" type="button" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-white font-bold text-[11px] shadow-sm transition-all cursor-pointer">
            🍽️ Browse Royal Menu
          </button>
        </div>
      `;
      const browseBtn = document.getElementById('browse-menu-from-orders-btn');
      if (browseBtn) {
        browseBtn.addEventListener('click', () => {
          if (typeof closeAuthDrawer === 'function') closeAuthDrawer();
          const menuEl = document.getElementById('menu') || document.getElementById('menu-section');
          if (menuEl) menuEl.scrollIntoView({ behavior: 'smooth' });
        });
      }
      return;
    }

    if (countLabel) {
      countLabel.textContent = `${orders.length} order${orders.length === 1 ? '' : 's'}`;
    }

    const orderMap = new Map();
    orders.forEach(o => orderMap.set(String(o.id), o));

    listEl.innerHTML = orders.map(o => {
      // Canonical DB status + delivery_status mapping (never regress 'ready' or 'out_for_delivery' to Pending)
      const st = String(o.status || 'pending').toLowerCase().replace(/\s+/g, '_').trim();
      const ds = String(o.delivery_status || '').toLowerCase().replace(/\s+/g, '_').trim();
      let statusStep = 0;
      let statusBadge = { text: 'Placed', icon: '🕒', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
      if (st === 'cancelled' || st === 'rejected') {
        statusStep = -1;
        statusBadge = { text: 'Cancelled', icon: '✕', cls: 'bg-red-50 text-red-600 border-red-200' };
      } else if (st === 'delivered' || st === 'completed' || ds === 'delivered') {
        statusStep = 5;
        statusBadge = { text: 'Delivered', icon: '✓', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 font-bold' };
      } else if (ds === 'out_for_delivery' || ds === 'picked_up' || st === 'out_for_delivery' || st === 'on_the_way') {
        statusStep = 4;
        statusBadge = { text: 'Out for Delivery', icon: '🛵', cls: 'bg-purple-50 text-purple-700 border-purple-200 font-bold' };
      } else if (st === 'ready') {
        statusStep = 3;
        statusBadge = { text: 'Ready for Pickup/Dispatch', icon: '📦', cls: 'bg-teal-50 text-teal-700 border-teal-200 font-bold' };
      } else if (st === 'preparing' || st === 'cooking') {
        statusStep = 2;
        statusBadge = { text: 'Preparing', icon: '👨‍🍳', cls: 'bg-orange-50 text-orange-700 border-orange-200' };
      } else if (st === 'confirmed' || st === 'accepted') {
        statusStep = 1;
        statusBadge = { text: 'Order Accepted', icon: '✅', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 font-bold' };
      }

      const trackerStages = ['Placed', 'Accepted', 'Preparing', 'Ready', 'On Way', 'Delivered'];
      const trackerBarHtml = statusStep >= 0
        ? `
          <div class="grid grid-cols-6 gap-1 pt-1">
            ${trackerStages.map((stageLabel, idx) => {
              const done = idx <= statusStep;
              return `
                <div class="space-y-1">
                  <div class="h-1 rounded-full ${done ? 'bg-emerald-500' : 'bg-slate-200'}"></div>
                  <span class="block text-[8px] font-bold truncate ${done ? 'text-emerald-700' : 'text-slate-400'}">${stageLabel}</span>
                </div>
              `;
            }).join('')}
          </div>
        `
        : '';

      // Payment badge
      const isPaid = (String(o.payment_status).toLowerCase() === 'paid');
      const payBadgeCls = isPaid 
        ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
        : 'bg-slate-50 text-slate-600 border-slate-200';
      const payBadgeText = isPaid ? '✓ PAID' : (o.payment_method?.toLowerCase().includes('online') ? '⏳ PENDING' : '💵 COD');

      // Date format
      const createdDate = new Date(o.created_at);
      const formattedDate = isNaN(createdDate.getTime()) 
        ? '' 
        : createdDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

      // Items parse
      let orderItems = [];
      if (Array.isArray(o.items)) orderItems = o.items;
      else if (typeof o.items === 'string') {
        try { orderItems = JSON.parse(o.items); } catch(e) { orderItems = []; }
      } else if (Array.isArray(o.order_items)) orderItems = o.order_items;

      let itemsHtml = '';
      if (orderItems.length > 0) {
        itemsHtml = `
          <div class="flex flex-wrap gap-1.5 pt-0.5">
            ${orderItems.map(it => {
              const qty = Number(it.quantity || it.qty || 1);
              const name = escapeHtml(it.item_name || it.name || 'Special Dish');
              return `<span class="inline-flex items-center gap-1 text-[11px] bg-slate-50 border border-slate-200/80 px-2 py-0.5 rounded-md text-slate-700 font-medium">
                <strong class="text-slate-900 font-black">${qty}×</strong> <span class="truncate max-w-[130px]">${name}</span>
              </span>`;
            }).join('')}
          </div>
        `;
      } else {
        itemsHtml = `<p class="text-[11px] text-slate-500 font-medium truncate">1x Limra Royal Special</p>`;
      }

      // Address or table
      const addrText = o.delivery_address || (o.order_type === 'table' ? `Table ${o.table_number || ''}` : '');
      const addrHtml = addrText 
        ? `<div class="flex items-center gap-1.5 text-[10px] text-slate-500 pt-0.5">
             <span class="text-slate-400 shrink-0">${o.order_type === 'table' ? '🪑' : '📍'}</span>
             <span class="truncate max-w-[260px]">${escapeHtml(addrText)}</span>
           </div>` 
        : '';

      return `
        <div class="blinkit-order-card bg-white rounded-2xl border border-slate-200/90 shadow-sm p-3.5 space-y-2.5 transition-all relative overflow-hidden cursor-pointer" 
             data-order-id="${escapeHtml(o.id)}">
          <!-- Card Header -->
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-center gap-2">
              <div class="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-500 to-amber-600 flex items-center justify-center text-white text-sm shadow-sm shrink-0 font-bold">
                🍲
              </div>
              <div>
                <h5 class="text-xs font-black text-slate-800">Order #${escapeHtml(o.order_number)}</h5>
                <p class="text-[10px] text-slate-400 font-medium">${escapeHtml(formattedDate)}</p>
              </div>
            </div>

            <!-- Badges -->
            <div class="flex flex-col items-end gap-1 shrink-0">
              <span class="inline-flex items-center gap-1 border px-2 py-0.5 rounded-full text-[9px] font-bold ${statusBadge.cls}">
                <span>${statusBadge.icon}</span> ${statusBadge.text}
              </span>
              <span class="inline-flex items-center border px-2 py-0.5 rounded-full text-[9px] font-bold ${payBadgeCls}">
                ${payBadgeText}
              </span>
            </div>
          </div>

          <!-- Items list -->
          ${itemsHtml}

          <!-- Delivery address / Dine-in -->
          ${addrHtml}

          <!-- Live 4-step Delivery Tracker Bar -->
          ${trackerBarHtml}

          <!-- Card Footer -->
          <div class="border-t border-dashed border-slate-100 pt-2 flex items-center justify-between gap-2">
            <div>
              <span class="text-[9px] uppercase tracking-wider text-slate-400 font-bold block leading-none">Total Bill</span>
              <span class="text-xs font-black text-slate-900">₹${Number(o.total_amount).toLocaleString('en-IN')}</span>
            </div>

            <div class="flex items-center gap-1.5">
              <button type="button" class="btn-order-reorder px-2.5 py-1 rounded-lg text-[10px] font-bold bg-slate-100 hover:bg-slate-200 active:scale-95 text-slate-700 transition-all flex items-center gap-1 cursor-pointer" data-order-id="${escapeHtml(o.id)}">
                <span>🔁</span> Reorder
              </button>
              <button type="button" class="btn-order-track px-2.5 py-1 rounded-lg text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white shadow-sm shadow-emerald-500/20 transition-all flex items-center gap-1 cursor-pointer" data-order-id="${escapeHtml(o.id)}">
                <span>🔍</span> Track
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    // Attach listeners
    listEl.querySelectorAll('.blinkit-order-card').forEach(card => {
      const orderId = card.getAttribute('data-order-id');
      const orderObj = orderMap.get(String(orderId));
      if (!orderObj) return;

      // Track button & card body click
      card.addEventListener('click', (e) => {
        if (e.target.closest('.btn-order-reorder')) return;
        if (typeof window.subscribeToOrderUpdates === 'function') {
          window.subscribeToOrderUpdates(orderObj.id, orderObj.order_number, orderObj);
          if (typeof closeAuthDrawer === 'function') closeAuthDrawer();
        }
      });

      // Reorder button click
      const reorderBtn = card.querySelector('.btn-order-reorder');
      if (reorderBtn) {
        reorderBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          let orderItems = [];
          if (Array.isArray(orderObj.items)) orderItems = orderObj.items;
          else if (typeof orderObj.items === 'string') {
            try { orderItems = JSON.parse(orderObj.items); } catch(err) { orderItems = []; }
          } else if (Array.isArray(orderObj.order_items)) orderItems = orderObj.order_items;

          reorderItemsToCart(orderItems);
        });
      }
    });

  } catch (err) {
    console.warn('Failed to load user history:', err);
    listEl.innerHTML = `<p class="text-xs text-slate-400 italic text-center py-6">Could not load history details.</p>`;
  }
}

// ==========================================
// CUSTOMER NOTIFICATIONS SYSTEM
// ==========================================
let customerNotifAudioCtx = null;
let realtimeSubscribedPhone = null;
let pollingIntervalId = null;

function getCustomerAudioCtx() {
  if (!customerNotifAudioCtx) {
    customerNotifAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (customerNotifAudioCtx && customerNotifAudioCtx.state === 'suspended') {
    customerNotifAudioCtx.resume();
  }
  return customerNotifAudioCtx;
}

function playCustomerNotificationChime() {
  try {
    const ctx = getCustomerAudioCtx();
    if (!ctx) return;
    
    const playTone = (freq, startTime, duration) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startTime);
      gain.gain.setValueAtTime(0.3, startTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startTime);
      osc.stop(startTime + duration);
    };
    
    const now = ctx.currentTime;
    playTone(880, now, 0.25);         // A5
    playTone(1109.73, now + 0.08, 0.45); // C#6
  } catch (err) {
    console.warn('Audio chime playback failed:', err);
  }
}

// Show a floating premium screen toast for notifications
function showCustomerNotificationToast(title, message) {
  const container = document.getElementById('customer-toast-container') || initCustomerToastContainer();
  const toast = document.createElement('div');
  toast.className = 'flex items-start gap-3 p-4 rounded-2xl shadow-xl border translate-y-2 opacity-0 transition-all duration-300 pointer-events-auto max-w-sm w-full';
  toast.style.cssText = 'background: rgba(255,255,255,0.95); backdrop-filter: blur(10px); border-color: var(--color-border); box-shadow: 0 10px 30px rgba(0,0,0,0.08); margin-left: auto;';
  
  // Custom colors based on notification type/status
  const accentColor = 'var(--color-accent)';
  
  toast.innerHTML = `
    <div class="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-sm" style="background: rgba(0, 176, 116, 0.1); color: ${accentColor}">
      🔔
    </div>
    <div class="flex-1 space-y-0.5">
      <h4 class="text-xs font-bold text-slate-800">${title}</h4>
      <p class="text-[11px] text-slate-500 font-semibold leading-normal">${message}</p>
    </div>
    <button class="text-slate-400 hover:text-slate-600 transition-colors text-lg font-normal leading-none">&times;</button>
  `;
  
  toast.querySelector('button').addEventListener('click', () => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  });
  
  container.appendChild(toast);
  
  // Trigger animation
  setTimeout(() => {
    toast.classList.remove('opacity-0', 'translate-y-2');
  }, 50);
  
  // Auto dismiss after 6 seconds
  setTimeout(() => {
    if (toast.parentNode) {
      toast.classList.add('opacity-0', 'translate-y-2');
      setTimeout(() => toast.remove(), 300);
    }
  }, 6000);
}

function initCustomerToastContainer() {
  let container = document.getElementById('customer-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'customer-toast-container';
    container.className = 'fixed bottom-6 right-6 z-50 flex flex-col gap-3 pointer-events-none w-full max-w-sm px-4 md:px-0';
    document.body.appendChild(container);
  }
  return container;
}

// Render dynamic notifications dropdown list
let customerNotifications = [];

async function refreshCustomerNotifications(phone) {
  try {
    const listEl = document.getElementById('customer-notif-items');
    const badgeEl = document.getElementById('customer-notif-badge');
    const countEl = document.getElementById('customer-notif-count');
    if (!listEl) return;
    
    const notifs = await NotificationService.getUserNotifications(phone);
    customerNotifications = notifs;
    
    const unreadCount = notifs.filter(n => !n.is_read).length;
    
    // Update Badge
    if (badgeEl) {
      if (unreadCount > 0) {
        badgeEl.textContent = unreadCount;
        badgeEl.classList.remove('hidden');
      } else {
        badgeEl.classList.add('hidden');
      }
    }
    
    if (countEl) {
      countEl.textContent = unreadCount > 0 ? `(${unreadCount})` : '';
    }
    
    if (notifs.length === 0) {
      listEl.innerHTML = `<p class="p-6 text-center text-xs text-slate-400 italic">No notifications yet</p>`;
      return;
    }
    
    listEl.innerHTML = notifs.map(n => {
      const isUnread = !n.is_read;
      const bgStyle = isUnread ? 'background: #f8fafc;' : 'background: #ffffff;';
      const indicator = isUnread ? `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 absolute top-4 right-4"></span>` : '';
      
      let typeIcon = '🔔';
      let iconBg = 'rgba(100, 116, 139, 0.1)';
      let iconColor = '#64748b';
      
      switch (n.type) {
        case 'order_confirmed':
          typeIcon = '✅';
          iconBg = 'rgba(16, 185, 129, 0.1)';
          iconColor = '#10b981';
          break;
        case 'order_preparing':
          typeIcon = '🍳';
          iconBg = 'rgba(245, 158, 11, 0.1)';
          iconColor = '#f59e0b';
          break;
        case 'out_for_delivery':
          typeIcon = '🛵';
          iconBg = 'rgba(59, 130, 246, 0.1)';
          iconColor = '#3b82f6';
          break;
        case 'delivered':
          typeIcon = '🎁';
          iconBg = 'rgba(16, 185, 129, 0.1)';
          iconColor = '#10b981';
          break;
        case 'order_rejected':
          typeIcon = '❌';
          iconBg = 'rgba(239, 68, 68, 0.1)';
          iconColor = '#ef4444';
          break;
      }
      
      const timeStr = formatNotifTime(n.created_at);
      
      return `
        <div class="p-4 flex gap-3 relative cursor-pointer hover:bg-slate-50 transition-colors" data-notif-id="${n.id}" style="${bgStyle}">
          <div class="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-sm" style="background: ${iconBg}; color: ${iconColor};">
            ${typeIcon}
          </div>
          <div class="flex-1 pr-4 space-y-0.5">
            <h4 class="text-xs font-bold text-slate-800 leading-snug">${n.title}</h4>
            <p class="text-[11px] text-slate-500 font-semibold leading-normal">${n.message || n.description}</p>
            <span class="text-[9px] text-slate-400 block pt-1 font-semibold">${timeStr}</span>
          </div>
          ${indicator}
        </div>
      `;
    }).join('');
    
    // Bind click events on notification items
    listEl.querySelectorAll('[data-notif-id]').forEach(el => {
      el.addEventListener('click', async (e) => {
        const id = el.dataset.notifId;
        const match = customerNotifications.find(x => x.id === id);
        if (match && !match.is_read) {
          try {
            const phone = getActiveCustomerPhone();
            if (phone) {
              await NotificationService.markAsRead(id, phone);
              await refreshCustomerNotifications(phone);
            }
          } catch (err) {
            console.warn('Failed to mark read:', err);
          }
        }
      });
    });
    
  } catch (err) {
    console.warn('Failed to refresh customer notifications:', err);
  }
}

function formatNotifTime(timestamp) {
  try {
    const diffMs = new Date() - new Date(timestamp);
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHrs = Math.floor(diffMins / 60);
    if (diffHrs < 24) return `${diffHrs}h ago`;
    return new Date(timestamp).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  } catch (e) {
    return 'Just now';
  }
}

async function initCustomerNotifications() {
  const bellBtn = document.getElementById('customer-notif-btn');
  const dropdown = document.getElementById('customer-notif-dropdown');
  const wrapper = document.getElementById('customer-notif-wrapper');
  const markAllBtn = document.getElementById('customer-notif-mark-all');
  const clearReadBtn = document.getElementById('customer-notif-view-history');
  
  if (!bellBtn || !dropdown) return;
  
  // Warm up audio on first click
  bellBtn.addEventListener('click', () => {
    getCustomerAudioCtx();
  });

  // Toggle dropdown
  bellBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = dropdown.classList.contains('hidden');
    if (isHidden) {
      dropdown.classList.remove('hidden');
      setTimeout(() => {
        dropdown.classList.remove('opacity-0', 'scale-95');
      }, 10);
      
      // Fetch latest notifications when opening
      const phone = getActiveCustomerPhone();
      if (phone) refreshCustomerNotifications(phone);
    } else {
      dropdown.classList.add('opacity-0', 'scale-95');
      setTimeout(() => dropdown.classList.add('hidden'), 200);
    }
  });

  // Close when clicking outside
  document.addEventListener('click', (e) => {
    if (wrapper && !wrapper.contains(e.target)) {
      dropdown.classList.add('opacity-0', 'scale-95');
      setTimeout(() => dropdown.classList.add('hidden'), 200);
    }
  });

  // Mark all read action
  markAllBtn?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const phone = getActiveCustomerPhone();
    if (!phone) return;
    try {
      await NotificationService.markAllAsRead(phone);
      await refreshCustomerNotifications(phone);
    } catch (err) {
      console.warn('Failed to mark all read:', err);
    }
  });

  // Clear read notifications action
  clearReadBtn?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const phone = getActiveCustomerPhone();
    if (!phone) return;
    try {
      if (!confirm('Are you sure you want to dismiss all read notifications?')) return;
      await NotificationService.markAllAsRead(phone);
      await refreshCustomerNotifications(phone);
    } catch (err) {
       console.warn('Failed to dismiss read notifications:', err);
    }
  });
  
  // Start Listening based on resolved customer profile or details
  startNotificationListening();
}

function getActiveCustomerPhone() {
  // 1. Check logged in profile
  if (userProfile && userProfile.phone) {
    return userProfile.phone.trim();
  }
  // 2. Check guest local storage details
  try {
    const raw = localStorage.getItem('limra-customer-details');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.phone) return parsed.phone.trim();
    }
  } catch (e) {}
  
  return null;
}

async function startNotificationListening(explicitPhone = null) {
  const phone = explicitPhone || getActiveCustomerPhone();
  if (!phone) {
    console.log('[NotificationCenter] No phone number identified. Waiting for checkout or login...');
    return;
  }
  
  const cleanPhone = String(phone).replace(/\D/g, '').slice(-10);
  if (cleanPhone.length < 10) return;
  
  // Avoid duplicate sockets for same phone
  if (realtimeSubscribedPhone === cleanPhone) return;
  
  // Unsubscribe old if different
  if (realtimeSubscribedPhone) {
    try {
      insforge.realtime.unsubscribe(`customer-notifications:${realtimeSubscribedPhone}`);
    } catch (err) {}
  }
  
  realtimeSubscribedPhone = cleanPhone;
  console.log(`[NotificationCenter] Initializing listeners for clean phone number: +91 ${cleanPhone}`);
  
  // Fetch initial notifications
  await refreshCustomerNotifications(phone);
  
  // Subscribe to Realtime Pub/Sub channel
  try {
    const channelName = `customer-notifications:${cleanPhone}`;
    insforge.realtime.on('connect', () => {
      console.log(`[NotificationCenter] Realtime WebSocket connected!`);
    });
    
    insforge.realtime.on('connect_error', (err) => {
      console.warn(`[NotificationCenter] Realtime connection error:`, err);
      startPollingFallback(phone);
    });

    insforge.realtime.on('disconnect', () => {
      console.log(`[NotificationCenter] Realtime disconnected.`);
      startPollingFallback(phone);
    });

    await insforge.realtime.connect();
    const pgListeners = [
      {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
        callback: () => {
          refreshCustomerNotifications(phone);
          loadUserHistory();
        }
      }
    ];
    if (currentUser?.id) {
      pgListeners.push({
        event: 'UPDATE',
        schema: 'public',
        table: 'orders',
        filter: `user_id=eq.${currentUser.id}`,
        callback: () => {
          loadUserHistory();
        }
      });
    }
    const subRes = await insforge.realtime.subscribe(channelName, {
      postgresChanges: pgListeners
    });
    
    if (subRes.error) {
      console.warn(`[NotificationCenter] Subscription failed:`, subRes.error);
      startPollingFallback(phone, 12000);
    } else {
      console.log(`[NotificationCenter] Subscribed successfully to channel: ${channelName}`);
      
      // Listen to notification_created and order_status_updated broadcast events
      insforge.realtime.on('notification_created', (payload) => {
        console.log(`[NotificationCenter] Received realtime notification:`, payload);
        const syncRes = typeof window.syncActiveOrderFromRealtime === 'function'
          ? window.syncActiveOrderFromRealtime(payload)
          : { matched: false, announced: false };
        if (!syncRes?.announced) {
          playCustomerNotificationChime();
          showCustomerNotificationToast(payload.title || 'Order Update', payload.message || '');
        }
        refreshCustomerNotifications(phone);
        loadUserHistory();
      });

      // Keep a lightweight resilient 15s heartbeat fallback in case socket drops silently
      startPollingFallback(phone, 15000);
    }
  } catch (err) {
    console.warn(`[NotificationCenter] Realtime initialization failed:`, err);
    startPollingFallback(phone, 12000);
  }
}

function startPollingFallback(phone, intervalMs = 12000) {
  if (pollingIntervalId) {
    clearInterval(pollingIntervalId);
    pollingIntervalId = null;
  }
  
  console.log(`[NotificationCenter] Active resilient heartbeat polling (${Math.round(intervalMs / 1000)}s)...`);
  pollingIntervalId = setInterval(async () => {
    if (typeof document !== 'undefined' && document.hidden) return; // Skip polling when tab is not active
    const activePhone = getActiveCustomerPhone();
    if (!activePhone) {
      clearInterval(pollingIntervalId);
      pollingIntervalId = null;
      return;
    }
    
    try {
      const count = await NotificationService.getUnreadCount(activePhone);
      const currentUnread = customerNotifications.filter(n => !n.is_read).length;
      
      // If server unread count differs from local, refresh list and alert
      if (count !== currentUnread) {
        console.log(`[NotificationCenter] Poller detected count mismatch (${count} vs ${currentUnread}). Refreshing...`);
        const oldNotifs = [...customerNotifications];
        await refreshCustomerNotifications(activePhone);
        loadUserHistory();
        
        // Find newly added unread notification
        const newNotifs = customerNotifications.filter(n => !n.is_read && !oldNotifs.some(o => o.id === n.id));
        if (newNotifs.length > 0) {
          playCustomerNotificationChime();
          newNotifs.forEach(n => {
            showCustomerNotificationToast(n.title, n.message || n.description);
          });
        }
      }
    } catch (e) {
      console.warn('[NotificationCenter] Polling error:', e);
    }
  }, Math.max(4000, Number(intervalMs) || 15000));
}

// ═══════════════════════════════════════
// PRODUCT DETAILS & RECOMMENDATIONS ENGINE
// ═══════════════════════════════════════

// Fetch dynamic recommendations for a menu item
function getRecommendations(item) {
  if (!item) return [];

  const nameLower = (item.name || '').toLowerCase();
  const category = item.category || '';

  let recommendedCategories = [];
  
  // Rule 1: If they select Naan or Breads -> recommend Gravies/Curries
  if (category === 'bread' || nameLower.includes('naan') || nameLower.includes('roti') || nameLower.includes('kulcha')) {
    recommendedCategories = ['veg-curry', 'nonveg-curry'];
  }
  // Rule 2: If they select Biryani -> suggest Cold Drinks/Beverages
  else if (category === 'biryani' || nameLower.includes('biryani') || nameLower.includes('khuska')) {
    recommendedCategories = ['beverages', 'lassi', 'milkshakes', 'mocktails'];
  }
  // Rule 3: If they select Chicken/Mutton dishes -> suggest Roti or Rice
  else if (
    category === 'nonveg-curry' || 
    category === 'nonveg-starters' || 
    category === 'tandoor-kabab' || 
    category === 'chinese-nonveg' ||
    nameLower.includes('chicken') || 
    nameLower.includes('mutton') || 
    nameLower.includes('fish') || 
    nameLower.includes('prawns') || 
    nameLower.includes('tikka') || 
    nameLower.includes('kabab')
  ) {
    recommendedCategories = ['bread', 'veg-rice', 'nonveg-rice'];
  }
  // Fallback: suggest popular Desserts, Momos/Chaat or Mocktails
  else {
    recommendedCategories = ['desserts', 'momos-chaat', 'mocktails'];
  }

  // Filter recommendations matching the target categories (excluding the current item itself)
  let list = menuItems.filter(m => m.id !== item.id && recommendedCategories.includes(m.category) && m.available !== false);

  // Shuffle list and return up to 2 items for display
  return list.sort(() => 0.5 - Math.random()).slice(0, 2);
}

// Open product detail modal
window.openProductDetailModal = function(itemId) {
  const item = getAllCombinedMenuItems().find(m => String(m.id) === String(itemId));
  if (!item) return;

  const modal = document.getElementById('product-detail-modal');
  const innerCard = modal?.querySelector('.relative.w-full.max-w-lg');
  if (!modal || !innerCard) return;

  // Set standard info
  const nameEl = document.getElementById('product-modal-name');
  const emojiEl = document.getElementById('product-modal-emoji');
  const priceEl = document.getElementById('product-modal-price');
  const mrpEl = document.getElementById('product-modal-mrp');
  const descEl = document.getElementById('product-modal-desc');
  const imgEl = document.getElementById('product-modal-image');
  const discountEl = document.getElementById('product-modal-discount');

  if (nameEl) nameEl.textContent = item.name;
  if (emojiEl) emojiEl.textContent = item.emoji || '🍽️';
  if (priceEl) priceEl.textContent = `₹${item.price}`;
  if (descEl) descEl.textContent = item.description || `Fresh and authentic ${item.name} prepared with traditional methods at LIMRA Restaurant Egra.`;
  
  if (imgEl) imgEl.src = item.image || categoryImages[item.category] || '/images/food_biryani.png';
  
  if (mrpEl) {
    if (item.mrp) {
      mrpEl.textContent = `₹${item.mrp}`;
      mrpEl.classList.remove('hidden');
    } else {
      mrpEl.classList.add('hidden');
    }
  }

  if (discountEl) {
    if (item.discount) {
      discountEl.textContent = `${item.discount}% OFF`;
      discountEl.classList.remove('hidden');
    } else {
      discountEl.classList.add('hidden');
    }
  }

  // Bind Add to Order button
  const addBtn = document.getElementById('product-modal-add-btn');
  if (addBtn) {
    if (item.available === false) {
      addBtn.innerHTML = `<span>❌ Currently Sold Out</span>`;
      addBtn.disabled = true;
      addBtn.style.opacity = '0.5';
      addBtn.style.cursor = 'not-allowed';
    } else {
      addBtn.disabled = false;
      addBtn.style.opacity = '';
      addBtn.style.cursor = '';
      const cartItem = cart.find(c => String(c.id) === String(item.id));
      const currentQty = cartItem ? cartItem.qty : 0;
      if (currentQty > 0) {
        addBtn.innerHTML = `<span>🛍️ Add More (${currentQty} in cart)</span>`;
      } else {
        addBtn.innerHTML = `<span>🛍️ Add to Order</span>`;
      }
    }

    // Recreate button to strip previous event listeners
    const newAddBtn = addBtn.cloneNode(true);
    addBtn.parentNode.replaceChild(newAddBtn, addBtn);
    
    if (item.available !== false) {
      newAddBtn.addEventListener('click', () => {
        addToCart(item.id);
        closeProductDetailModal();
      });
    }
  }

  // Render cross-selling pairings
  const recGrid = document.getElementById('product-modal-recommendations-grid');
  const recSection = document.getElementById('product-modal-recommendations-section');
  const recommendations = getRecommendations(item);

  if (recGrid && recSection) {
    if (recommendations.length > 0) {
      recGrid.innerHTML = '';
      recommendations.forEach(rec => {
        const recCard = document.createElement('div');
        recCard.className = 'flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-800 border dark:border-slate-800 rounded-2xl hover:border-emerald-500 transition-colors cursor-pointer';
        
        const recImg = rec.image || categoryImages[rec.category] || '/images/food_biryani.png';
        const isRecSoldOut = rec.available === false;
        
        recCard.innerHTML = `
          <img src="${recImg}" alt="${rec.name}" class="w-12 h-12 rounded-xl object-cover shrink-0">
          <div class="flex-1 min-h-0 text-left">
            <h5 class="text-xs font-bold text-slate-800 dark:text-white truncate">${rec.emoji || ''} ${rec.name}</h5>
            <span class="text-[10px] font-black text-emerald-600 dark:text-emerald-400">₹${rec.price}</span>
          </div>
          <button class="rec-add-btn shrink-0 w-7 h-7 flex items-center justify-center rounded-full ${isRecSoldOut ? 'bg-slate-300 dark:bg-slate-600 cursor-not-allowed text-slate-500' : 'bg-emerald-500 hover:bg-emerald-600 active:scale-90 text-white shadow-md shadow-emerald-500/10'} font-bold text-sm transition-all" ${isRecSoldOut ? 'disabled' : ''}>
            ${isRecSoldOut ? '✕' : '+'}
          </button>
        `;

        // Allow opening the recommendation item detail if the card is clicked (excluding '+' button click)
        recCard.addEventListener('click', (e) => {
          if (!e.target.closest('.rec-add-btn')) {
            openProductDetailModal(rec.id);
          }
        });

        // Bind '+' button inside recommendation card
        if (!isRecSoldOut) {
          recCard.querySelector('.rec-add-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            addToCart(rec.id);
            
            // Show subtle micro-interaction check on the button
            const btn = e.currentTarget;
            btn.textContent = '✓';
            btn.classList.replace('bg-emerald-500', 'bg-slate-400');
            setTimeout(() => {
              btn.textContent = '+';
              btn.classList.replace('bg-slate-400', 'bg-emerald-500');
            }, 1200);
          });
        }

        recGrid.appendChild(recCard);
      });
      recSection.classList.remove('hidden');
    } else {
      recSection.classList.add('hidden');
    }
  }

  // Show Modal
  modal.classList.remove('hidden');
  void modal.offsetWidth; // trigger reflow
  modal.classList.remove('opacity-0');
  innerCard.classList.remove('scale-95');
  innerCard.classList.add('scale-100');
};

// Close product detail modal
window.closeProductDetailModal = function() {
  const modal = document.getElementById('product-detail-modal');
  const innerCard = modal?.querySelector('.relative.w-full.max-w-lg');
  if (!modal) return;

  modal.classList.add('opacity-0');
  if (innerCard) {
    innerCard.classList.remove('scale-100');
    innerCard.classList.add('scale-95');
  }
  
  setTimeout(() => {
    modal.classList.add('hidden');
  }, 300);
};

// Setup close listeners for the modal on load
function setupProductDetailModalListeners() {
  const modal = document.getElementById('product-detail-modal');
  const closeBtn = document.getElementById('product-modal-close');
  if (closeBtn) closeBtn.addEventListener('click', closeProductDetailModal);
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeProductDetailModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (modal && !modal.classList.contains('hidden') && e.key === 'Escape') {
      closeProductDetailModal();
    }
  });
}

// Execute setup
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    setupProductDetailModalListeners();
    initPwaInstall({
      buttonId: 'install-btn',
      onAppInstalled: () => showCartToast('LIMRA App installed!', 'success')
    });
  });
} else {
  setupProductDetailModalListeners();
  initPwaInstall({
    buttonId: 'install-btn',
    onAppInstalled: () => showCartToast('LIMRA App installed!', 'success')
  });
}
