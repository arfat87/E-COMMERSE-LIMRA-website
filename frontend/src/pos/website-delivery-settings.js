/**
 * =============================================================================
 * LIMRA — ADMIN WEBSITE PHOTOS & DELIVERY PRICING SETTINGS
 * =============================================================================
 * Mounts into `#website-delivery-root` (fallback `#panel-website-delivery`) and
 * persists via `GET/PUT /api/alerts` (`website_media` & `delivery_pricing`) and
 * `POST /api/upload` (client-compressed WebP/JPEG uploads).
 */
import { staffFetch } from '../lib/staff-api.js';
import { compressDishImage, formatFileSize } from '../lib/image-optimizer.js';
import { escapeHtml } from './pos-utils.js';
import { posState } from './state.js';

export const DEFAULT_WEBSITE_MEDIA = Object.freeze({
  hero_bg_url: '/images/hero_bg.png',
  profile_photo_url: '/images/logo.png',
  about_photo_url: '/images/about.jpg',
  exterior_photo_url: '/images/restaurant_exterior.png',
  promo_banner_url: '/images/food_biryani.png',
  hero_headline: '',
  hero_tagline: ''
});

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

export const WEBSITE_MEDIA_SLOTS = [
  {
    key: 'hero_bg_url',
    title: 'Home Hero Banner Photo',
    hint: 'Full-bleed banner behind the main homepage headline (16:9 widescreen recommended).',
    defaultUrl: DEFAULT_WEBSITE_MEDIA.hero_bg_url
  },
  {
    key: 'profile_photo_url',
    title: 'Website Profile / Brand Logo',
    hint: 'Displayed in the storefront navbar, footer, and customer account card.',
    defaultUrl: DEFAULT_WEBSITE_MEDIA.profile_photo_url
  },
  {
    key: 'about_photo_url',
    title: 'About Section Photo',
    hint: 'Featured culinary story photo inside the About LIMRA section.',
    defaultUrl: DEFAULT_WEBSITE_MEDIA.about_photo_url
  },
  {
    key: 'exterior_photo_url',
    title: 'Restaurant Exterior Photo',
    hint: 'Front facade & dining ambiance preview on the storefront.',
    defaultUrl: DEFAULT_WEBSITE_MEDIA.exterior_photo_url
  },
  {
    key: 'promo_banner_url',
    title: 'Featured Promo / Dish Spotlight',
    hint: 'Appetizing highlight banner for signature biryani, combos, and seasonal offers.',
    defaultUrl: DEFAULT_WEBSITE_MEDIA.promo_banner_url
  }
];

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined') {
    if (typeof window.showAdminToast === 'function') {
      window.showAdminToast(msg, type);
      return;
    }
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type);
    }
  }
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

function formatHourLabel(h) {
  const hour = clampInt(h, 0, 0, 23);
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(h12).padStart(2, '0')}:00 ${period} (${hour}:00 IST)`;
}

export function normalizeWebsiteMediaDraft(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    hero_bg_url: String(src.hero_bg_url || DEFAULT_WEBSITE_MEDIA.hero_bg_url).trim() || DEFAULT_WEBSITE_MEDIA.hero_bg_url,
    profile_photo_url: String(src.profile_photo_url || DEFAULT_WEBSITE_MEDIA.profile_photo_url).trim() || DEFAULT_WEBSITE_MEDIA.profile_photo_url,
    about_photo_url: String(src.about_photo_url || DEFAULT_WEBSITE_MEDIA.about_photo_url).trim() || DEFAULT_WEBSITE_MEDIA.about_photo_url,
    exterior_photo_url: String(src.exterior_photo_url || DEFAULT_WEBSITE_MEDIA.exterior_photo_url).trim() || DEFAULT_WEBSITE_MEDIA.exterior_photo_url,
    promo_banner_url: String(src.promo_banner_url || DEFAULT_WEBSITE_MEDIA.promo_banner_url).trim() || DEFAULT_WEBSITE_MEDIA.promo_banner_url,
    hero_headline: String(src.hero_headline ?? '').trim().slice(0, 140),
    hero_tagline: String(src.hero_tagline ?? '').trim().slice(0, 240)
  };
}

export function normalizeDeliveryPricingDraft(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    per_km_rate: Math.round(clampNum(src.per_km_rate, DEFAULT_DELIVERY_PRICING.per_km_rate, 0, 500) * 100) / 100,
    base_delivery_fee: Math.round(clampNum(src.base_delivery_fee, DEFAULT_DELIVERY_PRICING.base_delivery_fee, 0, 500) * 100) / 100,
    min_delivery_fee: Math.round(clampNum(src.min_delivery_fee, DEFAULT_DELIVERY_PRICING.min_delivery_fee, 0, 500) * 100) / 100,
    max_delivery_distance_km: Math.round(clampNum(src.max_delivery_distance_km, DEFAULT_DELIVERY_PRICING.max_delivery_distance_km, 1, 100) * 10) / 10,
    free_delivery_above: Math.round(clampNum(src.free_delivery_above, DEFAULT_DELIVERY_PRICING.free_delivery_above, 0, 100000) * 100) / 100,
    min_order_above_5km: Math.round(clampNum(src.min_order_above_5km, DEFAULT_DELIVERY_PRICING.min_order_above_5km, 0, 100000) * 100) / 100,
    min_order_above_10km: Math.round(clampNum(src.min_order_above_10km, DEFAULT_DELIVERY_PRICING.min_order_above_10km, 0, 100000) * 100) / 100,
    late_night_enabled: src.late_night_enabled !== undefined ? Boolean(src.late_night_enabled) : DEFAULT_DELIVERY_PRICING.late_night_enabled,
    late_night_start_hour: clampInt(src.late_night_start_hour, DEFAULT_DELIVERY_PRICING.late_night_start_hour, 0, 23),
    late_night_end_hour: clampInt(src.late_night_end_hour, DEFAULT_DELIVERY_PRICING.late_night_end_hour, 0, 23),
    late_night_surcharge: Math.round(clampNum(src.late_night_surcharge, DEFAULT_DELIVERY_PRICING.late_night_surcharge, 0, 500) * 100) / 100,
    origin_lat: clampNum(src.origin_lat, DEFAULT_DELIVERY_PRICING.origin_lat, -90, 90),
    origin_lng: clampNum(src.origin_lng, DEFAULT_DELIVERY_PRICING.origin_lng, -180, 180)
  };
}

/**
 * Pure live pricing simulator matching backend `computeDistanceDeliveryFee()`.
 */
export function simulateDeliveryPricing(distanceKm = 3.5, pricingConfig = DEFAULT_DELIVERY_PRICING, orderSubtotal = 0) {
  const cfg = normalizeDeliveryPricingDraft(pricingConfig);
  const dist = Math.max(0, Math.round((Number(distanceKm) || 0) * 10) / 10);
  const withinRange = dist <= cfg.max_delivery_distance_km;

  const baseFee = Math.round(cfg.base_delivery_fee);
  const rawDistFee = Math.round(dist * cfg.per_km_rate);
  const coreFee = Math.max(Math.round(cfg.min_delivery_fee), baseFee + rawDistFee);

  const sub = Math.max(0, Number(orderSubtotal) || 0);
  const freeDeliveryApplied = cfg.free_delivery_above > 0 && sub >= cfg.free_delivery_above;
  const daytimeFee = freeDeliveryApplied ? 0 : coreFee;
  const lateNightExtra = cfg.late_night_enabled ? Math.round(cfg.late_night_surcharge) : 0;
  const lateNightFee = daytimeFee + lateNightExtra;

  let requiredMinOrder = 0;
  if (dist > 10) requiredMinOrder = cfg.min_order_above_10km;
  else if (dist > 5) requiredMinOrder = cfg.min_order_above_5km;
  const minOrderMet = requiredMinOrder <= 0 || sub >= requiredMinOrder;
  const minOrderShortfall = Math.max(0, Math.round((requiredMinOrder - sub) * 100) / 100);

  const summaryText = withinRange
    ? `${dist.toFixed(1)} km → Daytime: ₹${daytimeFee} · Late Night: ₹${lateNightFee}`
    : `${dist.toFixed(1)} km exceeds max radius (${cfg.max_delivery_distance_km} km)`;

  return {
    distanceKm: dist,
    withinRange,
    maxDistanceKm: cfg.max_delivery_distance_km,
    perKmRate: cfg.per_km_rate,
    freeDeliveryApplied,
    daytimeFee,
    lateNightExtra,
    lateNightFee,
    requiredMinOrder,
    minOrderMet,
    minOrderShortfall,
    summaryText
  };
}

function buildHourOptions(selectedHour) {
  const sel = clampInt(selectedHour, 0, 0, 23);
  return Array.from({ length: 24 }, (_, h) => {
    return `<option value="${h}" ${h === sel ? 'selected' : ''}>${escapeHtml(formatHourLabel(h))}</option>`;
  }).join('');
}

export async function renderWebsiteDeliverySettingsPanel(containerOrId = 'website-delivery-root') {
  if (typeof document === 'undefined') return;
  const root =
    typeof containerOrId === 'string'
      ? document.getElementById(containerOrId) || document.getElementById('panel-website-delivery')
      : containerOrId;
  if (!root) return;

  root.innerHTML = `
    <div style="padding:1.5rem;text-align:center;color:var(--text-secondary,#64748b);font-size:0.9rem;">
      Loading Website Photos &amp; Delivery Pricing settings…
    </div>
  `;

  let mediaDraft = normalizeWebsiteMediaDraft();
  let pricingDraft = normalizeDeliveryPricingDraft();
  let schemaPending = false;
  let simDistanceKm = 3.5;
  let simSubtotal = 0;

  try {
    const res = await staffFetch('/api/alerts');
    const data = res?.data || res || {};
    const rawMedia = data.website_media || data.websiteMedia || data.settings?.website_media || {};
    const rawPricing = data.delivery_pricing || data.deliveryPricing || data.settings?.delivery_pricing || {};
    mediaDraft = normalizeWebsiteMediaDraft(rawMedia);
    pricingDraft = normalizeDeliveryPricingDraft(rawPricing);
    schemaPending = Boolean(data.schemaPending);
  } catch (err) {
    notify(err?.message || 'Loaded defaults (could not reach /api/alerts).', 'warning');
  }

  const readPricingFromDom = () => {
    const val = (id, fb) => {
      const el = root.querySelector(`#${id}`);
      return el ? el.value : fb;
    };
    const chk = (id, fb) => {
      const el = root.querySelector(`#${id}`);
      return el ? Boolean(el.checked) : fb;
    };
    return normalizeDeliveryPricingDraft({
      ...pricingDraft,
      per_km_rate: val('wd-per-km-rate', pricingDraft.per_km_rate),
      base_delivery_fee: val('wd-base-fee', pricingDraft.base_delivery_fee),
      min_delivery_fee: val('wd-min-fee', pricingDraft.min_delivery_fee),
      max_delivery_distance_km: val('wd-max-dist', pricingDraft.max_delivery_distance_km),
      free_delivery_above: val('wd-free-above', pricingDraft.free_delivery_above),
      min_order_above_5km: val('wd-min-order-5km', pricingDraft.min_order_above_5km),
      min_order_above_10km: val('wd-min-order-10km', pricingDraft.min_order_above_10km),
      late_night_enabled: chk('wd-ln-enabled', pricingDraft.late_night_enabled),
      late_night_start_hour: val('wd-ln-start', pricingDraft.late_night_start_hour),
      late_night_end_hour: val('wd-ln-end', pricingDraft.late_night_end_hour),
      late_night_surcharge: val('wd-ln-surcharge', pricingDraft.late_night_surcharge)
    });
  };

  const readMediaFromDom = () => {
    const next = { ...mediaDraft };
    for (const slot of WEBSITE_MEDIA_SLOTS) {
      const inp = root.querySelector(`[data-wd-url="${slot.key}"]`);
      if (inp) next[slot.key] = String(inp.value || '').trim() || slot.defaultUrl;
    }
    const headlineInp = root.querySelector('#wd-hero-headline');
    const taglineInp = root.querySelector('#wd-hero-tagline');
    if (headlineInp) next.hero_headline = headlineInp.value.trim();
    if (taglineInp) next.hero_tagline = taglineInp.value.trim();
    return normalizeWebsiteMediaDraft(next);
  };

  const updateSimulatorUi = () => {
    const simResultEl = root.querySelector('#wd-pricing-sim-result');
    if (!simResultEl) return;
    const cfg = readPricingFromDom();
    const sim = simulateDeliveryPricing(simDistanceKm, cfg, simSubtotal);
    const windowLabel = `${formatHourLabel(cfg.late_night_start_hour).split(' (')[0]} – ${formatHourLabel(cfg.late_night_end_hour).split(' (')[0]} IST`;

    if (!sim.withinRange) {
      simResultEl.innerHTML = `
        <span style="padding:4px 10px;border-radius:999px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;font-size:0.82rem;">
          ⚠️ Out of Range (${sim.distanceKm.toFixed(1)} km &gt; ${sim.maxDistanceKm} km max)
        </span>
      `;
      return;
    }

    const minOrderBadge =
      sim.requiredMinOrder > 0
        ? sim.minOrderMet
          ? `<span style="padding:4px 10px;border-radius:999px;background:#ECFDF5;color:#047857;border:1px solid #A7F3D0;font-size:0.82rem;">✅ Min Food Order ₹${sim.requiredMinOrder} Met</span>`
          : `<span style="padding:4px 10px;border-radius:999px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;font-size:0.82rem;">⚠️ Min Food Order ₹${sim.requiredMinOrder} (Add ₹${sim.minOrderShortfall} more)</span>`
        : '';

    simResultEl.innerHTML = `
      <span style="padding:4px 10px;border-radius:999px;background:#ECFDF5;color:#047857;border:1px solid #A7F3D0;font-size:0.84rem;">
        ☀️ Daytime: ₹${sim.daytimeFee}${sim.freeDeliveryApplied ? ' (FREE)' : ''}
      </span>
      <span style="padding:4px 10px;border-radius:999px;background:#1E1B4B;color:#FEF08A;border:1px solid rgba(254,240,138,0.35);font-size:0.84rem;">
        🌙 Late Night (${escapeHtml(windowLabel)}): ₹${sim.lateNightFee}${sim.lateNightExtra > 0 ? ` (+₹${sim.lateNightExtra})` : ' (Off)'}
      </span>
      ${minOrderBadge}
    `;
  };

  const renderMarkup = () => {
    root.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:1.25rem;padding:0.25rem 0 1.5rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;padding:1rem 1.25rem;background:var(--bg-surface,#FFFFFF);border:1px solid var(--border-subtle,#E7E0D6);border-radius:14px;">
          <div>
            <h2 style="margin:0;font-size:1.15rem;font-weight:800;color:var(--text-primary,#1C1917);">
              🖼️ Website Photos &amp; Distance Delivery Pricing
            </h2>
            <p style="margin:4px 0 0;font-size:0.84rem;color:var(--text-secondary,#57534E);">
              Customize homepage hero, logo &amp; showcase photos and configure live ₹/km + IST Late-Night delivery charges.
            </p>
            ${
              schemaPending
                ? `<div style="margin-top:6px;font-size:0.8rem;color:#B45309;font-weight:600;">
                     ℹ️ Database migration pending — changes apply live for this server session until the SQL migration runs.
                   </div>`
                : ''
            }
          </div>
          <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
            <button type="button" id="wd-reload-btn" class="adm-btn-secondary" style="min-height:38px;padding:0 14px;font-size:0.84rem;">
              ↻ Reload
            </button>
            <button type="button" id="wd-save-all-btn" class="adm-btn-primary" style="min-height:38px;padding:0 18px;font-size:0.86rem;font-weight:800;">
              💾 Save Website &amp; Delivery Settings
            </button>
          </div>
        </div>

        <!-- SECTION 1: WEBSITE PHOTOS & HERO COPY -->
        <section style="background:var(--bg-surface,#FFFFFF);border:1px solid var(--border-subtle,#E7E0D6);border-radius:14px;padding:1.25rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;margin-bottom:1rem;">
            <div>
              <h3 style="margin:0;font-size:1rem;font-weight:800;color:var(--text-primary,#1C1917);">
                📸 Storefront Photos &amp; Branding
              </h3>
              <p style="margin:3px 0 0;font-size:0.82rem;color:var(--text-secondary,#57534E);">
                Upload a photo (auto-compressed for fast loading) or paste an image URL, then click Save.
              </p>
            </div>
            <button type="button" id="wd-reset-all-media" class="adm-btn-secondary" style="font-size:0.8rem;min-height:34px;padding:0 12px;">
              ↺ Reset All Photos to Default
            </button>
          </div>

          <div class="wd-settings-grid">
            ${WEBSITE_MEDIA_SLOTS.map((slot) => {
              const currentUrl = mediaDraft[slot.key] || slot.defaultUrl;
              return `
                <article class="wd-media-card" data-wd-slot="${escapeHtml(slot.key)}">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;">
                    <strong style="font-size:0.9rem;color:var(--text-primary,#1C1917);">${escapeHtml(slot.title)}</strong>
                  </div>
                  <img
                    class="wd-media-preview"
                    id="wd-preview-${escapeHtml(slot.key)}"
                    src="${escapeHtml(currentUrl)}"
                    alt="${escapeHtml(slot.title)}"
                    onerror="this.onerror=null;this.src='${escapeHtml(slot.defaultUrl)}';"
                  />
                  <div style="font-size:0.78rem;color:var(--text-secondary,#57534E);line-height:1.35;">
                    ${escapeHtml(slot.hint)}
                  </div>
                  <input
                    type="text"
                    class="adm-input"
                    data-wd-url="${escapeHtml(slot.key)}"
                    value="${escapeHtml(currentUrl)}"
                    placeholder="${escapeHtml(slot.defaultUrl)}"
                    style="width:100%;font-size:0.8rem;"
                  />
                  <div class="wd-media-actions">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      data-wd-file="${escapeHtml(slot.key)}"
                      style="display:none;"
                    />
                    <button type="button" class="adm-btn-primary" data-wd-upload="${escapeHtml(slot.key)}" style="flex:1;min-height:36px;font-size:0.8rem;">
                      📤 Upload Photo
                    </button>
                    <button type="button" class="adm-btn-secondary" data-wd-reset="${escapeHtml(slot.key)}" style="min-height:36px;padding:0 10px;font-size:0.78rem;">
                      ↺ Default
                    </button>
                  </div>
                </article>
              `;
            }).join('')}
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1rem;padding-top:0.5rem;border-top:1px solid var(--border-subtle,#E7E0D6);">
            <div>
              <label for="wd-hero-headline" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;color:var(--text-primary,#1C1917);">
                Optional Hero Headline Override
              </label>
              <input
                id="wd-hero-headline"
                type="text"
                maxlength="140"
                class="adm-input"
                value="${escapeHtml(mediaDraft.hero_headline)}"
                placeholder="Leave blank for default LIMRA headline"
                style="width:100%;font-size:0.85rem;"
              />
            </div>
            <div>
              <label for="wd-hero-tagline" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;color:var(--text-primary,#1C1917);">
                Optional Hero Tagline Override
              </label>
              <input
                id="wd-hero-tagline"
                type="text"
                maxlength="240"
                class="adm-input"
                value="${escapeHtml(mediaDraft.hero_tagline)}"
                placeholder="Leave blank for default storefront tagline"
                style="width:100%;font-size:0.85rem;"
              />
            </div>
          </div>
        </section>

        <!-- SECTION 2: DELIVERY PRICING & LATE-NIGHT SURCHARGE -->
        <section style="background:var(--bg-surface,#FFFFFF);border:1px solid var(--border-subtle,#E7E0D6);border-radius:14px;padding:1.25rem;display:flex;flex-direction:column;gap:1rem;">
          <div>
            <h3 style="margin:0;font-size:1rem;font-weight:800;color:var(--text-primary,#1C1917);">
              🛵 Distance-Based Delivery Pricing &amp; Late-Night Surcharge
            </h3>
            <p style="margin:3px 0 0;font-size:0.82rem;color:var(--text-secondary,#57534E);">
              Automatically calculates exact delivery fees from customer map pin distance (default ₹10/km) and applies optional late-night charges in IST.
            </p>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0.9rem;">
            <div>
              <label for="wd-per-km-rate" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Rate per KM (₹/km)</label>
              <input id="wd-per-km-rate" type="number" min="0" max="500" step="1" class="adm-input" value="${pricingDraft.per_km_rate}" style="width:100%;" />
            </div>
            <div>
              <label for="wd-base-fee" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Base Delivery Fee (₹)</label>
              <input id="wd-base-fee" type="number" min="0" max="500" step="1" class="adm-input" value="${pricingDraft.base_delivery_fee}" style="width:100%;" />
            </div>
            <div>
              <label for="wd-min-fee" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Minimum Delivery Fee (₹)</label>
              <input id="wd-min-fee" type="number" min="0" max="500" step="1" class="adm-input" value="${pricingDraft.min_delivery_fee}" style="width:100%;" />
            </div>
            <div>
              <label for="wd-max-dist" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Max Delivery Radius (km)</label>
              <input id="wd-max-dist" type="number" min="1" max="100" step="0.5" class="adm-input" value="${pricingDraft.max_delivery_distance_km}" style="width:100%;" />
            </div>
            <div>
              <label for="wd-free-above" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Free Delivery Above (₹, 0 = Off)</label>
              <input id="wd-free-above" type="number" min="0" max="100000" step="50" class="adm-input" value="${pricingDraft.free_delivery_above}" style="width:100%;" />
            </div>
          </div>

          <div style="padding:1rem;border-radius:12px;background:#FFFBEB;border:1px solid #FDE68A;display:flex;flex-direction:column;gap:0.75rem;">
            <div>
              <strong style="font-size:0.9rem;color:#92400E;">📦 Distance-Based Minimum Food Order (Excludes Delivery Charge)</strong>
              <p style="margin:3px 0 0;font-size:0.78rem;color:#78350F;">
                Enforced on food item subtotal only (excluding delivery &amp; late-night fees) for long-distance deliveries. Set to 0 to disable a tier.
              </p>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0.85rem;">
              <div>
                <label for="wd-min-order-5km" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;color:#78350F;">Min Food Order Beyond 5 km (₹, 5–10 km)</label>
                <input id="wd-min-order-5km" type="number" min="0" max="100000" step="50" class="adm-input" value="${pricingDraft.min_order_above_5km}" style="width:100%;" />
              </div>
              <div>
                <label for="wd-min-order-10km" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;color:#78350F;">Min Food Order Beyond 10 km (₹, &gt; 10 km)</label>
                <input id="wd-min-order-10km" type="number" min="0" max="100000" step="50" class="adm-input" value="${pricingDraft.min_order_above_10km}" style="width:100%;" />
              </div>
            </div>
          </div>

          <div style="padding:1rem;border-radius:12px;background:#F8FAFC;border:1px solid #E2E8F0;display:flex;flex-direction:column;gap:0.85rem;">
            <label style="display:flex;align-items:center;gap:0.65rem;cursor:pointer;font-weight:800;font-size:0.9rem;color:#0F172A;">
              <input id="wd-ln-enabled" type="checkbox" ${pricingDraft.late_night_enabled ? 'checked' : ''} style="width:18px;height:18px;accent-color:#1E1B4B;" />
              <span>🌙 Enable Late-Night Delivery Surcharge (IST Window)</span>
            </label>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0.85rem;">
              <div>
                <label for="wd-ln-start" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Late-Night Start Hour</label>
                <select id="wd-ln-start" class="adm-input" style="width:100%;">
                  ${buildHourOptions(pricingDraft.late_night_start_hour)}
                </select>
              </div>
              <div>
                <label for="wd-ln-end" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Late-Night End Hour</label>
                <select id="wd-ln-end" class="adm-input" style="width:100%;">
                  ${buildHourOptions(pricingDraft.late_night_end_hour)}
                </select>
              </div>
              <div>
                <label for="wd-ln-surcharge" style="display:block;font-size:0.8rem;font-weight:700;margin-bottom:4px;">Late-Night Extra Charge (₹)</label>
                <input id="wd-ln-surcharge" type="number" min="0" max="500" step="5" class="adm-input" value="${pricingDraft.late_night_surcharge}" style="width:100%;" />
              </div>
            </div>
          </div>

          <!-- LIVE INTERACTIVE PREVIEW SIMULATOR -->
          <div class="wd-pricing-sim">
            <div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">
              <strong style="font-size:0.88rem;color:#92400E;">🧮 Live Fee Simulator:</strong>
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:700;">
                <span>Distance (km):</span>
                <input id="wd-sim-km" type="number" min="0" max="100" step="0.5" value="${simDistanceKm}" class="adm-input" style="width:76px;min-height:34px;text-align:center;" />
              </label>
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:700;">
                <span>Order ₹:</span>
                <input id="wd-sim-sub" type="number" min="0" step="50" value="${simSubtotal}" placeholder="0" class="adm-input" style="width:84px;min-height:34px;text-align:center;" />
              </label>
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                ${[1, 3.5, 7, 12]
                  .map(
                    (km) =>
                      `<button type="button" class="adm-btn-secondary" data-wd-sim-km="${km}" style="min-height:30px;padding:0 8px;font-size:0.78rem;">${km} km</button>`
                  )
                  .join('')}
              </div>
            </div>
            <div id="wd-pricing-sim-result" class="wd-pricing-sim-result"></div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;">
            <span id="wd-save-status" style="font-size:0.82rem;color:var(--text-secondary,#57534E);"></span>
            <button type="button" id="wd-save-footer-btn" class="adm-btn-primary" style="min-height:40px;padding:0 20px;font-size:0.88rem;font-weight:800;">
              💾 Save All Changes
            </button>
          </div>
        </section>
      </div>
    `;

    // Wire URL text input -> live image preview
    root.querySelectorAll('[data-wd-url]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.dataset.wdUrl;
        const slot = WEBSITE_MEDIA_SLOTS.find((s) => s.key === key);
        const img = root.querySelector(`#wd-preview-${key}`);
        const nextUrl = inp.value.trim() || slot?.defaultUrl || '';
        mediaDraft[key] = nextUrl;
        if (img && nextUrl) img.src = nextUrl;
      });
    });

    // Wire Upload buttons -> hidden file inputs -> compress + POST /api/upload
    root.querySelectorAll('[data-wd-upload]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.wdUpload;
        root.querySelector(`[data-wd-file="${key}"]`)?.click();
      });
    });

    root.querySelectorAll('[data-wd-file]').forEach((fileInput) => {
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const key = fileInput.dataset.wdFile;
        const uploadBtn = root.querySelector(`[data-wd-upload="${key}"]`);
        const urlInp = root.querySelector(`[data-wd-url="${key}"]`);
        const previewImg = root.querySelector(`#wd-preview-${key}`);

        if (uploadBtn) {
          uploadBtn.disabled = true;
          uploadBtn.textContent = 'Compressing…';
        }
        try {
          const isBanner = key === 'hero_bg_url' || key === 'exterior_photo_url' || key === 'promo_banner_url';
          const compressed = await compressDishImage(file, {
            maxWidth: isBanner ? 1280 : 800,
            maxHeight: isBanner ? 800 : 800,
            maxSizeKB: 180,
            targetSizeKB: 110
          });
          if (uploadBtn) uploadBtn.textContent = 'Uploading…';
          const res = await staffFetch('/api/upload', {
            method: 'POST',
            body: {
              image: compressed.dataUrl,
              filename: `website_${key}`
            }
          });
          const uploadedUrl = res?.url || res?.data?.url;
          if (!uploadedUrl) throw new Error(res?.error || 'Upload succeeded but no URL returned.');
          mediaDraft[key] = uploadedUrl;
          if (urlInp) urlInp.value = uploadedUrl;
          if (previewImg) previewImg.src = uploadedUrl;
          notify(`Uploaded ${key.replace(/_/g, ' ')} (${formatFileSize(compressed.blob?.size || compressed.sizeKB * 1024)}) — click Save to publish!`, 'success');
        } catch (err) {
          notify(err?.message || 'Image upload failed.', 'error');
        } finally {
          fileInput.value = '';
          if (uploadBtn) {
            uploadBtn.disabled = false;
            uploadBtn.textContent = '📤 Upload Photo';
          }
        }
      });
    });

    // Wire individual Reset Default buttons
    root.querySelectorAll('[data-wd-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.wdReset;
        const slot = WEBSITE_MEDIA_SLOTS.find((s) => s.key === key);
        if (!slot) return;
        mediaDraft[key] = slot.defaultUrl;
        const urlInp = root.querySelector(`[data-wd-url="${key}"]`);
        const img = root.querySelector(`#wd-preview-${key}`);
        if (urlInp) urlInp.value = slot.defaultUrl;
        if (img) img.src = slot.defaultUrl;
        notify(`Reset ${slot.title} to default photo (click Save to persist).`, 'info');
      });
    });

    root.querySelector('#wd-reset-all-media')?.addEventListener('click', () => {
      for (const slot of WEBSITE_MEDIA_SLOTS) {
        mediaDraft[slot.key] = slot.defaultUrl;
        const urlInp = root.querySelector(`[data-wd-url="${slot.key}"]`);
        const img = root.querySelector(`#wd-preview-${slot.key}`);
        if (urlInp) urlInp.value = slot.defaultUrl;
        if (img) img.src = slot.defaultUrl;
      }
      notify('All 5 storefront photos reset to defaults (click Save to apply).', 'info');
    });

    // Wire live pricing simulator updates on any pricing/sim input change
    [
      '#wd-per-km-rate',
      '#wd-base-fee',
      '#wd-min-fee',
      '#wd-max-dist',
      '#wd-free-above',
      '#wd-min-order-5km',
      '#wd-min-order-10km',
      '#wd-ln-enabled',
      '#wd-ln-start',
      '#wd-ln-end',
      '#wd-ln-surcharge'
    ].forEach((sel) => {
      const el = root.querySelector(sel);
      el?.addEventListener('input', updateSimulatorUi);
      el?.addEventListener('change', updateSimulatorUi);
    });

    root.querySelector('#wd-sim-km')?.addEventListener('input', (e) => {
      simDistanceKm = Math.max(0, Number(e.target.value) || 0);
      updateSimulatorUi();
    });
    root.querySelector('#wd-sim-sub')?.addEventListener('input', (e) => {
      simSubtotal = Math.max(0, Number(e.target.value) || 0);
      updateSimulatorUi();
    });
    root.querySelectorAll('[data-wd-sim-km]').forEach((btn) => {
      btn.addEventListener('click', () => {
        simDistanceKm = Number(btn.dataset.wdSimKm) || 3.5;
        const inp = root.querySelector('#wd-sim-km');
        if (inp) inp.value = String(simDistanceKm);
        updateSimulatorUi();
      });
    });

    const saveAll = async () => {
      const saveBtns = [root.querySelector('#wd-save-all-btn'), root.querySelector('#wd-save-footer-btn')].filter(Boolean);
      const statusEl = root.querySelector('#wd-save-status');
      const nextMedia = readMediaFromDom();
      const nextPricing = readPricingFromDom();

      saveBtns.forEach((b) => {
        b.disabled = true;
        b.dataset.origText = b.textContent;
        b.textContent = 'Saving…';
      });
      if (statusEl) statusEl.textContent = 'Saving settings…';

      try {
        const res = await staffFetch('/api/alerts', {
          method: 'PUT',
          body: {
            website_media: nextMedia,
            delivery_pricing: nextPricing,
            storeId: posState.getActiveStoreId?.() || undefined
          }
        });
        const savedData = res?.data || res || {};
        mediaDraft = normalizeWebsiteMediaDraft(savedData.website_media || nextMedia);
        pricingDraft = normalizeDeliveryPricingDraft(savedData.delivery_pricing || nextPricing);
        updateSimulatorUi();
        if (statusEl) {
          statusEl.textContent = savedData.schemaPending
            ? '✓ Applied live (DB migration pending for permanent storage).'
            : `✓ Saved at ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
        }
        notify('Website Photos & Delivery Pricing saved!', 'success');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('limra:website-delivery-updated', {
              detail: { website_media: mediaDraft, delivery_pricing: pricingDraft }
            })
          );
        }
      } catch (err) {
        if (statusEl) statusEl.textContent = `✕ ${err?.message || 'Save failed'}`;
        notify(err?.message || 'Could not save website & delivery settings.', 'error');
      } finally {
        saveBtns.forEach((b) => {
          b.disabled = false;
          if (b.dataset.origText) b.textContent = b.dataset.origText;
        });
      }
    };

    root.querySelector('#wd-save-all-btn')?.addEventListener('click', saveAll);
    root.querySelector('#wd-save-footer-btn')?.addEventListener('click', saveAll);
    root.querySelector('#wd-reload-btn')?.addEventListener('click', () => {
      renderWebsiteDeliverySettingsPanel(root);
    });

    updateSimulatorUi();
  };

  renderMarkup();
}
