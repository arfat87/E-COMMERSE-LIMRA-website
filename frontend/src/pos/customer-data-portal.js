/**
 * =============================================================================
 * LIMRA — IN-ADMIN CUSTOMER CRM PORTAL (WEBSITE REGISTERED + POS WALK-IN)
 * =============================================================================
 * Features:
 * - Clean Split Tabs: "Registered Website Customers" vs "POS Walk-in & Loyalty"
 * - Live search (name, phone, email, area, landmark, tag), tag filters (VIP / Regular / COD Risk), CSV export
 * - Interactive Customer Detail Drawer:
 *   • Verified Phone (+91 call & WhatsApp), Email, Auth Provider badge, Last Login
 *   • ALL Saved Addresses (Home/Work/Other, Landmark, Delivery Notes, ★ Default) + "📍 Open in Google Maps" links
 *   • Live Past Order History fetched for that customer (items, amount, payment mode, status)
 *   • Admin CRM Tags (VIP / Regular / COD Risk) & custom notes
 */
import { escapeHtml, fmtDate, fmtMoney } from './pos-utils.js';
import { staffFetch } from '../lib/staff-api.js';
import { insforge } from '../lib/insforge.js';

const CRM_META_STORAGE_KEY = 'limra_crm_customer_meta_v1';
const VALID_CRM_TAGS = ['VIP', 'Regular', 'COD-Risk'];

let cachedProfiles = null;
let lastQuery = '';
let activeTab = 'website'; // 'website' | 'pos'
let activeTagFilter = 'all'; // 'all' | 'VIP' | 'Regular' | 'COD-Risk'
let activeRequest = null;

function loadCrmMetaMap() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(CRM_META_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveCrmMetaMap(map) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CRM_META_STORAGE_KEY, JSON.stringify(map || {}));
  } catch {}
}

function getProfileMetaKey(profile) {
  const digits = String(profile?.phone || '').replace(/\D/g, '').slice(-10);
  if (digits) return `p:${digits}`;
  if (profile?.id) return `id:${profile.id}`;
  if (profile?.email) return `e:${String(profile.email).toLowerCase()}`;
  return '';
}

export function getCustomerCrmMeta(profile) {
  const key = getProfileMetaKey(profile);
  const all = loadCrmMetaMap();
  const saved = (key && all[key]) ? all[key] : {};

  // Auto-derive baseline tag if admin hasn't explicitly overridden tags
  let tags = Array.isArray(saved.tags) ? saved.tags.filter((t) => VALID_CRM_TAGS.includes(t)) : null;
  if (!tags) {
    tags = [];
    const orders = Number(profile?.total_orders || 0);
    const spent = Number(profile?.total_spent || 0);
    if (spent >= 2000 || orders >= 5) {
      tags.push('VIP');
    } else if (orders >= 2) {
      tags.push('Regular');
    }
  }
  return {
    tags,
    note: String(saved.note || '')
  };
}

function setCustomerCrmMeta(profile, patch) {
  const key = getProfileMetaKey(profile);
  if (!key) return;
  const all = loadCrmMetaMap();
  const current = getCustomerCrmMeta(profile);
  all[key] = {
    tags: Array.isArray(patch.tags) ? patch.tags.filter((t) => VALID_CRM_TAGS.includes(t)) : current.tags,
    note: patch.note !== undefined ? String(patch.note || '').slice(0, 500) : current.note,
    updatedAt: new Date().toISOString()
  };
  saveCrmMetaMap(all);
}

function normalizeAddresses(profile) {
  const raw = profile?.addresses;
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      list = Array.isArray(parsed) ? parsed : [];
    } catch {
      list = [];
    }
  }
  if (list.length === 0 && (profile?.address || profile?.delivery_area)) {
    list = [{
      id: profile?.default_address_id || 'primary',
      label: 'Home',
      address_line: profile.address || '',
      delivery_area: profile.delivery_area || '',
      landmark: profile.landmark || '',
      delivery_notes: profile.delivery_notes || '',
      latitude: profile.latitude ?? null,
      longitude: profile.longitude ?? null,
      is_default: true
    }];
  }
  return list;
}

function normalizePrivacyPrefs(profile) {
  const raw = profile?.privacy_prefs;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function getAddressSearchBlob(profile) {
  const parts = [
    profile?.area,
    profile?.delivery_area,
    profile?.address,
    profile?.city
  ];
  for (const addr of normalizeAddresses(profile)) {
    parts.push(
      addr?.label,
      addr?.delivery_area,
      addr?.address_line,
      addr?.address,
      addr?.landmark,
      addr?.delivery_notes
    );
  }
  return parts.filter(Boolean).join(' ').toLowerCase();
}

/**
 * Pure filter helper for Registered Web Customers.
 * Matches name, phone, email, or any saved address area/landmark/line.
 */
export function filterRegisteredCustomers(profiles, query) {
  if (!Array.isArray(profiles)) return [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return profiles;

  return profiles.filter((p) => {
    const name = String(p?.name || '').toLowerCase();
    const phone = String(p?.phone || '').toLowerCase();
    const email = String(p?.email || '').toLowerCase();
    const areaBlob = getAddressSearchBlob(p);
    return (
      name.includes(q) ||
      phone.includes(q) ||
      email.includes(q) ||
      areaBlob.includes(q)
    );
  });
}

function buildGoogleMapsUrl(addr) {
  const lat = addr?.latitude !== undefined && addr?.latitude !== null && addr?.latitude !== '' ? Number(addr.latitude) : NaN;
  const lng = addr?.longitude !== undefined && addr?.longitude !== null && addr?.longitude !== '' ? Number(addr.longitude) : NaN;
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    return {
      url: `https://maps.google.com/?q=${encodeURIComponent(`${lat},${lng}`)}`,
      hasCoords: true,
      coordsText: `${lat.toFixed(5)}, ${lng.toFixed(5)}`
    };
  }
  const text = [addr?.address_line || addr?.address, addr?.landmark, addr?.delivery_area, 'Egra, West Bengal']
    .filter(Boolean)
    .join(', ');
  if (text) {
    return {
      url: `https://maps.google.com/?q=${encodeURIComponent(text)}`,
      hasCoords: false,
      coordsText: ''
    };
  }
  return { url: '', hasCoords: false, coordsText: '' };
}

function renderProviderPill(providerRaw) {
  const p = String(providerRaw || 'phone').trim().toLowerCase();
  const styles = {
    whatsapp: { bg: '#dcfce7', color: '#15803d', border: '#bbf7d0', label: 'WhatsApp OTP' },
    whatsapp_otp: { bg: '#dcfce7', color: '#15803d', border: '#bbf7d0', label: 'WhatsApp OTP' },
    sms: { bg: '#e0f2fe', color: '#0369a1', border: '#bae6fd', label: 'SMS OTP' },
    sms_otp: { bg: '#e0f2fe', color: '#0369a1', border: '#bae6fd', label: 'SMS OTP' },
    email: { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe', label: 'Email OTP' },
    email_otp: { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe', label: 'Email OTP' },
    google: { bg: '#fef3c7', color: '#92400e', border: '#fde68a', label: 'Google' }
  };
  const cfg = styles[p] || { bg: '#f5f5f4', color: '#44403c', border: '#d6d3d1', label: p || 'Phone' };
  return `<span style="display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;font-size:0.75rem;font-weight:700;background:${cfg.bg};color:${cfg.color};border:1px solid ${cfg.border};">${escapeHtml(cfg.label)}</span>`;
}

function renderTagBadge(tag) {
  if (tag === 'VIP') {
    return `<span style="display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:800;background:#fef3c7;color:#92400e;border:1px solid #fcd34d;">👑 VIP</span>`;
  }
  if (tag === 'COD-Risk') {
    return `<span style="display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:800;background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;">⚠️ COD Risk</span>`;
  }
  return `<span style="display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:700;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;">⭐ Regular</span>`;
}

function renderAddressesPreview(profile) {
  const list = normalizeAddresses(profile);
  if (!list.length) {
    return `<span style="font-size:0.75rem;color:var(--adm-muted);">No saved addresses</span>`;
  }
  const defaultId = profile?.default_address_id ? String(profile.default_address_id) : '';
  const shown = list.slice(0, 2);

  return `<div style="display:flex;flex-direction:column;gap:6px;">${shown
    .map((addr) => {
      const label = addr?.label || 'Other';
      const line = addr?.address_line || addr?.address || addr?.delivery_area || 'Saved location';
      const area = addr?.delivery_area && !line.toLowerCase().includes(String(addr.delivery_area).toLowerCase()) ? ` · ${addr.delivery_area}` : '';
      const landmark = addr?.landmark ? ` (Landmark: ${addr.landmark})` : '';
      const isDef = Boolean(addr?.is_default) || (defaultId && String(addr?.id || '') === defaultId);
      const mapInfo = buildGoogleMapsUrl(addr);

      return `
        <div style="font-size:0.75rem;line-height:1.4;padding:6px 8px;border-radius:8px;background:#faf8f5;border:1px solid #e7e5e4;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
            <span style="font-weight:700;color:#1c1917;">
              ${escapeHtml(label)}
              ${isDef ? '<span style="margin-left:4px;color:#c8860a;font-weight:800;">★ Default</span>' : ''}
            </span>
            ${mapInfo.url ? `<a href="${mapInfo.url}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" style="color:#a16207;font-weight:700;text-decoration:none;">📍 Open in Google Maps</a>` : ''}
          </div>
          <div style="color:#44403c;margin-top:2px;">${escapeHtml(line)}${escapeHtml(area)}${escapeHtml(landmark)}</div>
        </div>`;
    })
    .join('')}${list.length > 2 ? `<span style="font-size:0.75rem;font-weight:700;color:#a16207;">+${list.length - 2} more saved address(es) — click to view all</span>` : ''}</div>`;
}

function csvEscape(val) {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function exportRegisteredCustomersCsv(profiles) {
  const headers = [
    'Name',
    'Phone',
    'Phone Verified',
    'Email',
    'Auth Provider',
    'CRM Tags',
    'Admin Note',
    'Last Login',
    'Saved Addresses',
    'Orders Count',
    'Total Spent',
    'Loyalty Balance',
    'Location Sharing',
    'Promo Offers'
  ];

  const rows = (profiles || []).map((p) => {
    const prefs = normalizePrivacyPrefs(p);
    const crm = getCustomerCrmMeta(p);
    const addrs = normalizeAddresses(p)
      .map((a) => {
        const coords = Number.isFinite(Number(a?.latitude)) && Number.isFinite(Number(a?.longitude))
          ? ` [${a.latitude},${a.longitude}]`
          : '';
        return `${a?.label || 'Other'}: ${a?.address_line || a?.address || ''}${a?.landmark ? ` (${a.landmark})` : ''}${a?.delivery_notes ? ` [Note: ${a.delivery_notes}]` : ''}${coords}`;
      })
      .join(' | ');
    const loyalty = Number(p?.loyalty_points ?? p?.points_balance ?? p?.loyalty_balance ?? 0);

    return [
      p?.name || 'Web Customer',
      p?.phone || '',
      p?.phone_verified ? 'Yes' : 'No',
      p?.email || '',
      p?.auth_provider || '',
      crm.tags.join('; '),
      crm.note,
      p?.last_login_at || p?.updated_at || '',
      addrs,
      Number(p?.total_orders || 0),
      Number(p?.total_spent || 0).toFixed(2),
      loyalty,
      prefs.share_live_location !== false ? 'ON' : 'OFF',
      prefs.promo_offers ? 'ON' : 'OFF'
    ].map(csvEscape).join(',');
  });

  const csv = [headers.map(csvEscape).join(','), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const today = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `registered-web-customers-${today}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Toggle visibility of the sibling POS Walk-in & Loyalty directory (#customers-list & #customers-pagination)
 * based on the selected CRM split tab without modifying admin.html or admin.js.
 */
function syncSiblingPosDirectoryVisibility() {
  if (typeof document === 'undefined') return;
  const posList = document.getElementById('customers-list');
  const posPager = document.getElementById('customers-pagination');
  const showPos = activeTab === 'pos';
  if (posList) posList.style.display = showPos ? 'grid' : 'none';
  if (posPager) posPager.style.display = showPos ? '' : 'none';
}

async function fetchCustomerPastOrders(profile) {
  const digits = String(profile?.phone || '').replace(/\D/g, '').slice(-10);
  if (!digits) return [];

  try {
    const { data, error } = await insforge.database
      .from('orders')
      .select('id, order_number, created_at, status, order_type, payment_method, payment_status, total_amount, notes, order_items(item_name, quantity, unit_price)')
      .ilike('customer_phone', `%${digits}%`)
      .order('created_at', { ascending: false })
      .limit(25);
    if (!error && Array.isArray(data)) {
      return data;
    }
  } catch {}

  // Fallback without order_items join for pre-migration / restricted FK schemas
  try {
    const { data, error } = await insforge.database
      .from('orders')
      .select('id, order_number, created_at, status, order_type, payment_method, payment_status, total_amount, notes')
      .ilike('customer_phone', `%${digits}%`)
      .order('created_at', { ascending: false })
      .limit(25);
    if (!error && Array.isArray(data)) {
      return data;
    }
  } catch {}

  try {
    const res = await staffFetch('/api/orders', { query: { limit: 100 } });
    const list = Array.isArray(res?.orders) ? res.orders : (Array.isArray(res) ? res : []);
    return list
      .filter((o) => String(o?.customer_phone || '').replace(/\D/g, '').endsWith(digits))
      .slice(0, 25);
  } catch {
    return [];
  }
}

function closeCustomerDetailDrawer() {
  const existing = document.getElementById('rcp-customer-drawer-backdrop');
  if (existing) existing.remove();
}

function getOrderStatusStyle(status) {
  const s = String(status || 'pending').toLowerCase();
  if (s === 'delivered' || s === 'completed') return 'background:#dcfce7;color:#15803d;border:1px solid #bbf7d0;';
  if (s === 'cancelled' || s === 'voided') return 'background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;';
  if (s === 'out_for_delivery' || s === 'ready') return 'background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;';
  return 'background:#fef3c7;color:#92400e;border:1px solid #fde68a;';
}

async function openCustomerDetailDrawer(profile, hostEl) {
  if (typeof document === 'undefined' || !profile) return;
  closeCustomerDetailDrawer();

  const addresses = normalizeAddresses(profile);
  const defaultId = profile?.default_address_id ? String(profile.default_address_id) : '';
  const crm = getCustomerCrmMeta(profile);
  const cleanPhone = String(profile?.phone || '').replace(/\D/g, '').slice(-10);
  const initials = String(profile?.name || 'WC')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('') || 'WC';
  const loyalty = Number(profile?.loyalty_points ?? profile?.points_balance ?? profile?.loyalty_balance ?? 0);

  const backdrop = document.createElement('div');
  backdrop.id = 'rcp-customer-drawer-backdrop';
  backdrop.style.cssText = 'position:fixed;inset:0;z-index:9500;background:rgba(28,25,23,0.52);backdrop-filter:blur(2px);display:flex;justify-content:flex-end;';

  backdrop.innerHTML = `
    <aside id="rcp-customer-drawer" role="dialog" aria-modal="true" aria-label="Customer Detail Drawer"
      style="width:100%;max-width:560px;height:100%;background:#ffffff;box-shadow:-12px 0 36px rgba(28,25,23,0.22);display:flex;flex-direction:column;overflow:hidden;border-left:1px solid #e7e5e4;">
      <!-- Drawer Header -->
      <div style="padding:1.1rem 1.25rem;background:#1c1917;color:#faf8f5;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0;">
        <div style="display:flex;align-items:center;gap:12px;min-width:0;">
          <div style="width:44px;height:44px;border-radius:12px;background:#c8860a;color:#ffffff;font-weight:800;font-size:1rem;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            ${escapeHtml(initials)}
          </div>
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 style="margin:0;font-size:1.05rem;font-weight:800;color:#ffffff;">${escapeHtml(profile?.name || 'Web Customer')}</h3>
              ${renderProviderPill(profile?.auth_provider)}
            </div>
            <div style="font-size:0.78rem;color:#d6d3d1;margin-top:3px;">
              Last Login: <strong style="color:#ffffff;">${escapeHtml(fmtDate(profile?.last_login_at || profile?.updated_at))}</strong>
            </div>
          </div>
        </div>
        <button type="button" id="rcp-drawer-close" aria-label="Close customer drawer"
          style="width:36px;height:36px;border-radius:10px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#ffffff;font-size:1.1rem;font-weight:700;cursor:pointer;flex-shrink:0;">
          ✕
        </button>
      </div>

      <!-- Drawer Body -->
      <div style="flex:1;overflow-y:auto;padding:1.15rem 1.25rem;display:flex;flex-direction:column;gap:1.1rem;background:#faf8f5;">
        <!-- Contact & Verification Card -->
        <div style="background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:0.95rem 1rem;display:flex;flex-direction:column;gap:0.75rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <div>
              <div style="font-size:0.75rem;color:#78716c;font-weight:700;text-transform:uppercase;">Verified Phone</div>
              <div style="display:flex;align-items:center;gap:8px;margin-top:2px;flex-wrap:wrap;">
                <span style="font-size:0.95rem;font-weight:800;color:#1c1917;font-variant-numeric:tabular-nums;">${escapeHtml(profile?.phone ? `+91 ${cleanPhone || profile.phone}` : 'No phone')}</span>
                ${profile?.phone_verified
                  ? '<span style="background:#dcfce7;color:#15803d;border:1px solid #bbf7d0;border-radius:999px;padding:2px 8px;font-size:0.75rem;font-weight:800;">✅ Verified</span>'
                  : '<span style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;border-radius:999px;padding:2px 8px;font-size:0.75rem;font-weight:700;">Unverified</span>'}
              </div>
            </div>
            ${cleanPhone ? `
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <a href="tel:+91${escapeHtml(cleanPhone)}" class="adm-btn adm-btn-outline adm-btn-sm" style="text-decoration:none;font-size:0.75rem;font-weight:700;">📞 Call</a>
                <a href="https://wa.me/91${escapeHtml(cleanPhone)}" target="_blank" rel="noopener noreferrer" class="adm-btn adm-btn-outline adm-btn-sm" style="text-decoration:none;font-size:0.75rem;font-weight:700;color:#15803d;border-color:#bbf7d0;background:#f0fdf4;">💬 WhatsApp</a>
              </div>
            ` : ''}
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;padding-top:8px;border-top:1px solid #f5f5f4;">
            <div>
              <div style="font-size:0.75rem;color:#78716c;">Email</div>
              <div style="font-size:0.82rem;font-weight:700;color:#1c1917;word-break:break-all;">${escapeHtml(profile?.email || '—')}</div>
            </div>
            <div>
              <div style="font-size:0.75rem;color:#78716c;">Total Spend</div>
              <div style="font-size:0.9rem;font-weight:800;color:#15803d;font-variant-numeric:tabular-nums;">${escapeHtml(fmtMoney(profile?.total_spent || 0))}</div>
            </div>
            <div>
              <div style="font-size:0.75rem;color:#78716c;">Orders &amp; Points</div>
              <div style="font-size:0.85rem;font-weight:800;color:#c8860a;font-variant-numeric:tabular-nums;">${Number(profile?.total_orders || 0)} ord · 🪙 ${Number.isFinite(loyalty) ? loyalty.toFixed(0) : '0'} pts</div>
            </div>
          </div>
        </div>

        <!-- CRM Tags & Notes -->
        <div style="background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:0.95rem 1rem;display:flex;flex-direction:column;gap:0.65rem;">
          <div style="font-size:0.8rem;font-weight:800;color:#1c1917;">🏷️ Customer CRM Tags &amp; Notes</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;" id="rcp-drawer-tags-wrap">
            ${VALID_CRM_TAGS.map((tag) => {
              const active = crm.tags.includes(tag);
              return `
                <button type="button" class="rcp-tag-toggle-btn" data-crm-tag="${escapeHtml(tag)}"
                  style="padding:5px 12px;border-radius:999px;font-size:0.78rem;font-weight:800;cursor:pointer;border:1px solid ${active ? '#c8860a' : '#d6d3d1'};background:${active ? '#fef3c7' : '#ffffff'};color:${active ? '#92400e' : '#57534e'};">
                  ${active ? '✓ ' : '+ '}${escapeHtml(tag)}
                </button>
              `;
            }).join('')}
          </div>
          <div style="display:flex;gap:8px;align-items:flex-start;">
            <textarea id="rcp-drawer-note-input" rows="2" class="adm-input" placeholder="Add internal admin note (e.g. prefers less spicy, gate code, COD caution)..." style="flex:1;font-size:0.8rem;resize:vertical;">${escapeHtml(crm.note)}</textarea>
            <button type="button" id="rcp-drawer-save-note" class="adm-btn adm-btn-primary adm-btn-sm" style="font-size:0.78rem;font-weight:700;white-space:nowrap;">Save Note</button>
          </div>
          <div id="rcp-drawer-note-status" style="font-size:0.75rem;color:#15803d;font-weight:700;display:none;"></div>
        </div>

        <!-- ALL Saved Delivery Addresses -->
        <div style="background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:0.95rem 1rem;display:flex;flex-direction:column;gap:0.65rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span style="font-size:0.82rem;font-weight:800;color:#1c1917;">📍 Saved Delivery Addresses (${addresses.length})</span>
          </div>
          ${addresses.length === 0 ? `
            <div style="padding:0.9rem;text-align:center;color:#78716c;font-size:0.8rem;background:#faf8f5;border-radius:8px;border:1px dashed #d6d3d1;">
              No saved delivery addresses yet.
            </div>
          ` : addresses.map((addr) => {
            const label = addr?.label || 'Other';
            const icon = label === 'Work' ? '🏢' : (label === 'Home' ? '🏠' : '📍');
            const isDef = Boolean(addr?.is_default) || (defaultId && String(addr?.id || '') === defaultId);
            const line = addr?.address_line || addr?.address || '—';
            const mapInfo = buildGoogleMapsUrl(addr);
            return `
              <div style="padding:0.75rem 0.85rem;border-radius:10px;border:1px solid ${isDef ? '#f59e0b' : '#e7e5e4'};background:${isDef ? '#fffbeb' : '#faf8f5'};display:flex;flex-direction:column;gap:4px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span style="font-weight:800;color:#1c1917;font-size:0.82rem;">${icon} ${escapeHtml(label)}</span>
                    ${addr?.delivery_area ? `<span style="padding:1px 7px;border-radius:6px;background:#ffffff;border:1px solid #d6d3d1;font-size:0.75rem;font-weight:700;color:#44403c;">${escapeHtml(addr.delivery_area)}</span>` : ''}
                    ${isDef ? '<span style="padding:1px 7px;border-radius:999px;background:#fef3c7;color:#92400e;border:1px solid #fcd34d;font-size:0.75rem;font-weight:800;">★ Default</span>' : ''}
                  </div>
                  ${mapInfo.url ? `
                    <a href="${mapInfo.url}" target="_blank" rel="noopener noreferrer"
                      style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:8px;background:#1c1917;color:#ffffff;font-size:0.75rem;font-weight:700;text-decoration:none;">
                      📍 Open in Google Maps
                    </a>
                  ` : ''}
                </div>
                <div style="font-size:0.82rem;color:#292524;line-height:1.4;">${escapeHtml(line)}</div>
                ${addr?.landmark ? `<div style="font-size:0.76rem;color:#57534e;"><strong>Landmark:</strong> ${escapeHtml(addr.landmark)}</div>` : ''}
                ${addr?.delivery_notes ? `<div style="font-size:0.76rem;color:#57534e;"><strong>Delivery Notes:</strong> ${escapeHtml(addr.delivery_notes)}</div>` : ''}
                ${mapInfo.hasCoords ? `<div style="font-size:0.75rem;color:#78716c;font-family:ui-monospace,monospace;">GPS: ${escapeHtml(mapInfo.coordsText)}</div>` : ''}
              </div>
            `;
          }).join('')}
        </div>

        <!-- Past Order History (Fetched Live) -->
        <div style="background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:0.95rem 1rem;display:flex;flex-direction:column;gap:0.65rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span style="font-size:0.82rem;font-weight:800;color:#1c1917;">🧾 Past Order History</span>
            <span id="rcp-drawer-orders-count" style="font-size:0.75rem;font-weight:700;color:#78716c;">Loading…</span>
          </div>
          <div id="rcp-drawer-orders-body" style="display:flex;flex-direction:column;gap:8px;">
            <div style="padding:1rem;text-align:center;color:#78716c;font-size:0.8rem;">Fetching customer order history…</div>
          </div>
        </div>
      </div>
    </aside>
  `;

  document.body.appendChild(backdrop);

  const onEsc = (e) => {
    if (e.key === 'Escape') {
      closeCustomerDetailDrawer();
      document.removeEventListener('keydown', onEsc);
    }
  };
  document.addEventListener('keydown', onEsc);

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      closeCustomerDetailDrawer();
      document.removeEventListener('keydown', onEsc);
    }
  });
  backdrop.querySelector('#rcp-drawer-close')?.addEventListener('click', () => {
    closeCustomerDetailDrawer();
    document.removeEventListener('keydown', onEsc);
  });

  // Tag toggles
  backdrop.querySelectorAll('.rcp-tag-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.crmTag;
      const cur = getCustomerCrmMeta(profile);
      const nextTags = cur.tags.includes(tag)
        ? cur.tags.filter((t) => t !== tag)
        : [...cur.tags, tag];
      setCustomerCrmMeta(profile, { tags: nextTags });
      const active = nextTags.includes(tag);
      btn.textContent = `${active ? '✓ ' : '+ '}${tag}`;
      btn.style.borderColor = active ? '#c8860a' : '#d6d3d1';
      btn.style.background = active ? '#fef3c7' : '#ffffff';
      btn.style.color = active ? '#92400e' : '#57534e';
      if (hostEl && Array.isArray(cachedProfiles)) {
        renderPortalMarkup(hostEl, cachedProfiles, lastQuery);
      }
    });
  });

  // Save Note
  backdrop.querySelector('#rcp-drawer-save-note')?.addEventListener('click', () => {
    const noteVal = backdrop.querySelector('#rcp-drawer-note-input')?.value || '';
    setCustomerCrmMeta(profile, { note: noteVal });
    const statusEl = backdrop.querySelector('#rcp-drawer-note-status');
    if (statusEl) {
      statusEl.textContent = '✓ Admin note saved.';
      statusEl.style.display = 'block';
      setTimeout(() => { statusEl.style.display = 'none'; }, 2500);
    }
    if (hostEl && Array.isArray(cachedProfiles)) {
      renderPortalMarkup(hostEl, cachedProfiles, lastQuery);
    }
  });

  // Load Past Orders
  const orders = await fetchCustomerPastOrders(profile);
  const countEl = backdrop.querySelector('#rcp-drawer-orders-count');
  const bodyEl = backdrop.querySelector('#rcp-drawer-orders-body');
  if (!bodyEl) return;
  if (countEl) countEl.textContent = `${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`;

  if (orders.length === 0) {
    bodyEl.innerHTML = `
      <div style="padding:1rem;text-align:center;color:#78716c;font-size:0.8rem;background:#faf8f5;border-radius:8px;border:1px dashed #d6d3d1;">
        No orders found for this phone number yet.
      </div>
    `;
    return;
  }

  const cancelledCod = orders.filter(
    (o) => String(o?.status || '').toLowerCase() === 'cancelled' && String(o?.payment_method || '').toLowerCase() !== 'online'
  ).length;

  bodyEl.innerHTML = `
    ${cancelledCod >= 2 ? `
      <div style="padding:0.6rem 0.8rem;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:0.78rem;font-weight:700;">
        ⚠️ COD Risk Signal: ${cancelledCod} cancelled COD orders detected for this customer.
      </div>
    ` : ''}
    ${orders.map((ord) => {
      const items = Array.isArray(ord?.order_items) ? ord.order_items : [];
      const itemsText = items.length > 0
        ? items.map((it) => `${it.quantity ?? it.qty ?? 1}× ${it.item_name || it.name || 'Item'}`).join(', ')
        : '';
      const ordNum = ord?.order_number ? `#${ord.order_number}` : `#${String(ord?.id || '').slice(0, 6)}`;
      const payMode = String(ord?.payment_method || 'cod').toUpperCase();
      const payStatus = String(ord?.payment_status || 'unpaid').toUpperCase();

      return `
        <div style="padding:0.7rem 0.85rem;border-radius:10px;border:1px solid #e7e5e4;background:#faf8f5;display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="font-size:0.84rem;color:#1c1917;font-variant-numeric:tabular-nums;">${escapeHtml(ordNum)}</strong>
              <span style="padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:700;${getOrderStatusStyle(ord?.status)}">${escapeHtml(ord?.status || 'pending')}</span>
              <span style="font-size:0.75rem;color:#57534e;font-weight:600;">${escapeHtml(payMode)} · ${escapeHtml(payStatus)}</span>
            </div>
            <strong style="font-size:0.88rem;color:#15803d;font-variant-numeric:tabular-nums;">${escapeHtml(fmtMoney(ord?.total_amount || 0))}</strong>
          </div>
          <div style="font-size:0.75rem;color:#78716c;">${escapeHtml(fmtDate(ord?.created_at))} · ${escapeHtml(String(ord?.order_type || 'delivery').toUpperCase())}</div>
          ${itemsText ? `<div style="font-size:0.78rem;color:#292524;margin-top:2px;">${escapeHtml(itemsText)}</div>` : ''}
        </div>
      `;
    }).join('')}
  `;
}

function renderPortalMarkup(hostEl, profiles, query) {
  const searched = filterRegisteredCustomers(profiles, query);
  const filtered = activeTagFilter === 'all'
    ? searched
    : searched.filter((p) => getCustomerCrmMeta(p).tags.includes(activeTagFilter));
  const totalCount = profiles.length;

  const posCountLabel = typeof document !== 'undefined'
    ? (document.getElementById('customers-count-label')?.textContent || '')
    : '';

  hostEl.innerHTML = `
    <div class="ent-card" style="padding:1.1rem 1.25rem;border:1px solid #e7e5e4;background:#ffffff;border-radius:14px;">
      <!-- Split CRM Tab Switcher -->
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding-bottom:12px;margin-bottom:14px;border-bottom:1px solid #e7e5e4;">
        <div style="display:inline-flex;background:#faf8f5;padding:4px;border-radius:12px;border:1px solid #e7e5e4;gap:4px;flex-wrap:wrap;" role="tablist" aria-label="Customer CRM tabs">
          <button type="button" id="rcp-tab-website" role="tab" aria-selected="${activeTab === 'website' ? 'true' : 'false'}"
            style="padding:8px 14px;border-radius:9px;border:none;font-size:0.82rem;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:6px;background:${activeTab === 'website' ? '#c8860a' : 'transparent'};color:${activeTab === 'website' ? '#ffffff' : '#44403c'};">
            <span>🌐 Registered Website Customers</span>
            <span style="padding:1px 7px;border-radius:999px;font-size:0.75rem;background:${activeTab === 'website' ? 'rgba(255,255,255,0.22)' : '#e7e5e4'};color:${activeTab === 'website' ? '#ffffff' : '#1c1917'};">${totalCount}</span>
          </button>
          <button type="button" id="rcp-tab-pos" role="tab" aria-selected="${activeTab === 'pos' ? 'true' : 'false'}"
            style="padding:8px 14px;border-radius:9px;border:none;font-size:0.82rem;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:6px;background:${activeTab === 'pos' ? '#1c1917' : 'transparent'};color:${activeTab === 'pos' ? '#ffffff' : '#44403c'};">
            <span>🏪 POS Walk-in &amp; Loyalty</span>
            ${posCountLabel ? `<span style="padding:1px 7px;border-radius:999px;font-size:0.75rem;background:${activeTab === 'pos' ? 'rgba(255,255,255,0.2)' : '#e7e5e4'};color:${activeTab === 'pos' ? '#ffffff' : '#1c1917'};">${escapeHtml(posCountLabel)}</span>` : ''}
          </button>
        </div>

        ${activeTab === 'website' ? `
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input
              type="search"
              id="rcp-search-input"
              class="adm-input"
              placeholder="Search name, phone, email, area..."
              value="${escapeHtml(query)}"
              style="min-width:230px;font-size:0.84rem;"
            />
            <button type="button" id="rcp-refresh-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="font-size:0.8rem;font-weight:700;">
              ↻ Refresh
            </button>
            <button type="button" id="rcp-export-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="font-size:0.8rem;font-weight:700;color:#15803d;border-color:#bbf7d0;background:#f0fdf4;">
              📥 Export CSV
            </button>
          </div>
        ` : `
          <div style="font-size:0.8rem;color:#57534e;font-weight:600;">
            Showing walk-in POS &amp; loyalty directory below. Use filters above to sort by tier or spend.
          </div>
        `}
      </div>

      ${activeTab === 'pos' ? `
        <div style="padding:0.6rem 0.85rem;border-radius:10px;background:#faf8f5;border:1px solid #e7e5e4;font-size:0.8rem;color:#44403c;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <span><strong>POS Walk-in &amp; Loyalty Directory Active:</strong> Counter guests, visit counts &amp; loyalty balances are listed directly below.</span>
          <button type="button" id="rcp-switch-back-web" class="adm-btn adm-btn-outline adm-btn-sm" style="font-size:0.78rem;font-weight:700;">View Website Customers →</button>
        </div>
      ` : `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span id="rcp-count-badge" style="display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;font-size:0.75rem;font-weight:800;background:#fef3c7;color:#92400e;border:1px solid #fde68a;">
              ${filtered.length}${(query || activeTagFilter !== 'all') ? ` / ${totalCount}` : ''} Registered
            </span>
            <span style="font-size:0.78rem;color:#78716c;">Click any customer row to open full Address Book, Google Maps Pins &amp; Order History drawer.</span>
          </div>

          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${['all', ...VALID_CRM_TAGS].map((tag) => {
              const isAct = activeTagFilter === tag;
              const label = tag === 'all' ? 'All Tags' : (tag === 'VIP' ? '👑 VIP' : tag === 'COD-Risk' ? '⚠️ COD Risk' : '⭐ Regular');
              return `
                <button type="button" class="rcp-tag-filter-btn" data-tag-filter="${escapeHtml(tag)}"
                  style="padding:4px 10px;border-radius:999px;font-size:0.75rem;font-weight:700;cursor:pointer;border:1px solid ${isAct ? '#c8860a' : '#d6d3d1'};background:${isAct ? '#c8860a' : '#ffffff'};color:${isAct ? '#ffffff' : '#44403c'};">
                  ${label}
                </button>
              `;
            }).join('')}
          </div>
        </div>

        ${filtered.length === 0 ? `
          <div style="padding:1.5rem;text-align:center;color:var(--adm-muted);background:#faf8f5;border-radius:10px;border:1px dashed #d6d3d1;font-size:0.85rem;">
            ${totalCount === 0
              ? 'No registered web/app customer profiles found yet.'
              : 'No registered customers match your search or tag filter.'}
          </div>
        ` : `
          <div style="overflow-x:auto;">
            <table class="adm-table" style="width:100%;font-size:0.82rem;border-collapse:collapse;">
              <thead>
                <tr>
                  <th>Customer &amp; Tags</th>
                  <th>Auth &amp; Last Login</th>
                  <th style="min-width:250px;">Saved Delivery Addresses</th>
                  <th>Orders &amp; Spend</th>
                  <th>Loyalty</th>
                  <th style="text-align:right;">Details</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((p, idx) => {
                  const crm = getCustomerCrmMeta(p);
                  const loyalty = Number(p?.loyalty_points ?? p?.points_balance ?? p?.loyalty_balance ?? 0);
                  const ordersCount = Number(p?.total_orders || 0);
                  const totalSpent = Number(p?.total_spent || 0);

                  return `
                    <tr class="rcp-customer-row" data-profile-idx="${idx}" style="cursor:pointer;transition:background 0.15s;">
                      <td style="vertical-align:top;">
                        <div style="font-weight:800;color:#1c1917;font-size:0.88rem;">${escapeHtml(p?.name || 'Web Customer')}</div>
                        <div style="margin-top:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <span style="font-weight:700;color:#a16207;font-size:0.8rem;font-variant-numeric:tabular-nums;">${escapeHtml(p?.phone || '—')}</span>
                          ${p?.phone_verified
                            ? '<span style="background:#dcfce7;color:#15803d;border:1px solid #bbf7d0;border-radius:999px;padding:1px 7px;font-size:0.75rem;font-weight:700;">✅ Verified</span>'
                            : '<span style="background:#fef9c3;color:#854d0e;border:1px solid #fde047;border-radius:999px;padding:1px 7px;font-size:0.75rem;font-weight:600;">Unverified</span>'}
                        </div>
                        <div style="margin-top:3px;font-size:0.78rem;color:#57534e;">${escapeHtml(p?.email || 'No email')}</div>
                        ${crm.tags.length > 0 ? `<div style="margin-top:5px;display:flex;gap:4px;flex-wrap:wrap;">${crm.tags.map(renderTagBadge).join('')}</div>` : ''}
                        ${crm.note ? `<div style="margin-top:4px;font-size:0.75rem;color:#78716c;font-style:italic;">📝 ${escapeHtml(crm.note.slice(0, 70))}${crm.note.length > 70 ? '…' : ''}</div>` : ''}
                      </td>
                      <td style="vertical-align:top;">
                        <div>${renderProviderPill(p?.auth_provider)}</div>
                        <div style="margin-top:6px;font-size:0.75rem;color:var(--adm-muted);">
                          Last login:<br/>
                          <strong style="color:#44403c;">${escapeHtml(fmtDate(p?.last_login_at || p?.updated_at))}</strong>
                        </div>
                      </td>
                      <td style="vertical-align:top;">
                        ${renderAddressesPreview(p)}
                      </td>
                      <td style="vertical-align:top;">
                        <div style="font-weight:800;color:#15803d;font-size:0.9rem;font-variant-numeric:tabular-nums;">${escapeHtml(fmtMoney(totalSpent))}</div>
                        <div style="font-size:0.75rem;color:#44403c;margin-top:2px;">${ordersCount} ${ordersCount === 1 ? 'order' : 'orders'}</div>
                      </td>
                      <td style="vertical-align:top;">
                        <span style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;background:#fffbeb;color:#92400e;border:1px solid #fde68a;font-size:0.75rem;font-weight:800;font-variant-numeric:tabular-nums;">
                          🪙 ${Number.isFinite(loyalty) ? loyalty.toFixed(0) : '0'} pts
                        </span>
                      </td>
                      <td style="vertical-align:top;text-align:right;white-space:nowrap;">
                        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm rcp-open-drawer-btn" data-profile-idx="${idx}" style="font-size:0.78rem;font-weight:700;">
                          View Drawer →
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      `}
    </div>
  `;

  syncSiblingPosDirectoryVisibility();

  // Tab switching
  hostEl.querySelector('#rcp-tab-website')?.addEventListener('click', () => {
    activeTab = 'website';
    renderPortalMarkup(hostEl, profiles, lastQuery);
  });
  hostEl.querySelector('#rcp-tab-pos')?.addEventListener('click', () => {
    activeTab = 'pos';
    renderPortalMarkup(hostEl, profiles, lastQuery);
  });
  hostEl.querySelector('#rcp-switch-back-web')?.addEventListener('click', () => {
    activeTab = 'website';
    renderPortalMarkup(hostEl, profiles, lastQuery);
  });

  // Search input
  const searchInput = hostEl.querySelector('#rcp-search-input');
  searchInput?.addEventListener('input', (e) => {
    const val = e.target.value;
    const caret = e.target.selectionStart;
    lastQuery = val;
    renderPortalMarkup(hostEl, profiles, lastQuery);
    const nextInput = hostEl.querySelector('#rcp-search-input');
    if (nextInput) {
      nextInput.focus();
      if (typeof caret === 'number') {
        try { nextInput.setSelectionRange(caret, caret); } catch {}
      }
    }
  });

  // Tag filters
  hostEl.querySelectorAll('.rcp-tag-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTagFilter = btn.dataset.tagFilter || 'all';
      renderPortalMarkup(hostEl, profiles, lastQuery);
    });
  });

  // Refresh & Export
  hostEl.querySelector('#rcp-refresh-btn')?.addEventListener('click', () => {
    renderRegisteredCustomersPortal(hostEl, { forceRefresh: true });
  });

  hostEl.querySelector('#rcp-export-btn')?.addEventListener('click', () => {
    exportRegisteredCustomersCsv(filtered);
  });

  // Row & Drawer open handlers
  hostEl.querySelectorAll('.rcp-customer-row').forEach((row) => {
    row.addEventListener('click', () => {
      const idx = Number(row.dataset.profileIdx);
      if (Number.isFinite(idx) && filtered[idx]) {
        openCustomerDetailDrawer(filtered[idx], hostEl);
      }
    });
  });
  hostEl.querySelectorAll('.rcp-open-drawer-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.profileIdx);
      if (Number.isFinite(idx) && filtered[idx]) {
        openCustomerDetailDrawer(filtered[idx], hostEl);
      }
    });
  });
}

/**
 * Fetches `/api/customer-profile?all=true` and renders the Admin Customer CRM Portal.
 */
export async function renderRegisteredCustomersPortal(hostEl, { forceRefresh = false } = {}) {
  if (!hostEl) return;

  if (!forceRefresh && Array.isArray(cachedProfiles)) {
    renderPortalMarkup(hostEl, cachedProfiles, lastQuery);
    return;
  }

  hostEl.innerHTML = `
    <div class="ent-card" style="padding:1rem 1.25rem;border:1px solid #e7e5e4;background:#ffffff;font-size:0.85rem;color:var(--adm-muted);">
      Loading Registered Web &amp; App Customers…
    </div>
  `;

  try {
    if (!activeRequest || forceRefresh) {
      activeRequest = staffFetch('/api/customer-profile', { query: { all: 'true' } });
    }
    const res = await activeRequest;
    const profiles = Array.isArray(res?.profiles)
      ? res.profiles
      : Array.isArray(res)
        ? res
        : [];
    cachedProfiles = profiles;
    renderPortalMarkup(hostEl, cachedProfiles, lastQuery);
  } catch (err) {
    hostEl.innerHTML = `
      <div class="ent-card" style="padding:1rem 1.25rem;border:1px solid #fecaca;background:#fef2f2;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div style="font-size:0.85rem;color:#b91c1c;">
          Could not load registered web customer profiles: ${escapeHtml(err?.message || 'Unknown error')}
        </div>
        <button type="button" id="rcp-retry-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="font-size:0.8rem;">
          Retry
        </button>
      </div>
    `;
    hostEl.querySelector('#rcp-retry-btn')?.addEventListener('click', () => {
      renderRegisteredCustomersPortal(hostEl, { forceRefresh: true });
    });
  } finally {
    activeRequest = null;
  }
}
