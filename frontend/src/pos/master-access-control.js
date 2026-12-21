/**
 * =============================================================================
 * LIMRA — MASTER ACCESS CONTROL (Admin → Employees → Master Access & Fleet)
 * =============================================================================
 * 1. Create Staff User (Admin / Cashier / Waiter / Delivery Partner / Kitchen / Data User)
 *    + Auto-generate password, Copy Credentials & optional 4-digit POS PIN (set_staff_pin RPC)
 * 2. Default Delivery Partner & Live Rider COD Cash Handover Ledger (#ma-fleet-section)
 * 3. Live ON/OFF Access Matrix per role (persisted to roles.section_toggles)
 * 4. Per-Staff Custom Section Override Editor (persisted to admin_users.section_overrides & is_active)
 */
import { escapeHtml, fmtMoney, getLocalDateString } from './pos-utils.js';
import {
  fetchFullRbac,
  patchRoleToggles,
  patchStaffOverrides,
  createStaffUser,
  fetchDelivery,
  deliveryAction,
  portalPathForRole,
  staffFetch
} from '../lib/staff-api.js';

/** Human labels for every toggle key, grouped by role. `locked` toggles can never be turned OFF. */
export const TOGGLE_CATALOG = {
  cashier: [
    { key: 'cashier.pos_billing', label: 'POS Billing Workstation', hint: 'Always ON — core menu grid, cart, settle & print station', locked: true, group: 'Billing & Counter' },
    { key: 'cashier.hold_orders', label: 'Hold Bill (F1) & Recall', hint: 'Pause unpaid bills to Hold queue and resume later', group: 'Billing & Counter' },
    { key: 'cashier.kot_print', label: 'Send & Reprint KOT', hint: 'Fire standalone Kitchen Order Tickets from POS counter', group: 'Billing & Counter' },
    { key: 'cashier.reprint_bill', label: 'Reprint Past Customer Receipts', hint: 'Allow reprinting closed bills (OFF prevents duplicate-bill fraud)', group: 'Billing & Counter' },
    { key: 'cashier.edit_item_price', label: 'Custom Item Price Override', hint: 'Allow editing unit price of cart items (OFF locks to menu master)', group: 'Billing & Counter' },
    { key: 'cashier.customer_lookup', label: 'Customer Phone Auto-Fill', hint: 'Auto-fill guest name/address by phone (CSV export always hidden)', group: 'Billing & Counter' },
    { key: 'cashier.online_orders', label: 'Online Orders Queue & Alarm', hint: 'View, accept/reject Website orders with audio chime', group: 'Operations Tabs' },
    { key: 'cashier.tables', label: 'Dine-In Tables (1–19)', hint: 'Floor plan view, load table rounds & settle bills', group: 'Operations Tabs' },
    { key: 'cashier.delivery_dispatch', label: 'Delivery Dispatch & Rider COD', hint: 'Assign riders and confirm COD cash handovers', group: 'Operations Tabs' },
    { key: 'cashier.daily_data_only', label: "Today's Shift Summary (Daily Only)", hint: "Show only today's IST Cash/UPI/Card totals & expected drawer cash", group: 'Sales & Shifts' },
    { key: 'cashier.full_sales', label: 'Historical Sales & Past Reports', hint: 'View past dates within allowed day limit (OFF locks cashier to today only)', group: 'Sales & Shifts' },
    { key: 'cashier.item_report', label: 'Daily Category-Wise Item Report', hint: 'Night closing item quantity & category breakdown sheet (print/copy)', group: 'Sales & Shifts' },
    { key: 'cashier.show_total_sales', label: 'Show Total Sales Amount (₹)', hint: 'OFF hides revenue/cash/UPI ₹ totals on Cashier while keeping counts & qty visible', group: 'Sales & Shifts' },
    { key: 'cashier.shift_management', label: 'Open / Close Cash Shift', hint: 'Manage cash drawer float open/close (OFF restricts to Manager/Admin)', group: 'Sales & Shifts' },
    { key: 'cashier.stock_view', label: 'Godown Stock Quick View (Read-Only)', hint: 'See current quantities & Low-Stock badges (cost/profit hidden)', group: 'Inventory & Security' },
    { key: 'cashier.stock_in_out', label: 'Stock-In / Stock-Out Entry', hint: 'Record quick +In / −Out stock entries (triggers Low-Stock Email alerts)', group: 'Inventory & Security' },
    { key: 'cashier.void_discount', label: 'Apply Manual Discount / Void Bill', hint: 'OFF requires 4-digit Manager PIN to apply manual discounts or void', group: 'Inventory & Security' },
    { key: 'cashier.refund_closed', label: 'Cancel / Refund Closed Paid Bill', hint: 'OFF strictly locks paid bills behind Manager PIN + reason', group: 'Inventory & Security' }
  ],
  waiter: [
    { key: 'waiter.floor_plan', label: 'Live Floor Plan (Tables 1–19)' },
    { key: 'waiter.take_order', label: 'Take Table Orders' },
    { key: 'waiter.alerts', label: 'KOT / Ready Alerts' },
    { key: 'waiter.bill_request', label: 'Request Bill' },
    { key: 'waiter.table_transfer', label: 'Transfer / Swap Tables' }
  ],
  delivery: [
    { key: 'delivery.order_queue', label: 'My Delivery Queue' },
    { key: 'delivery.live_map', label: 'Google Maps Navigation' },
    { key: 'delivery.payment_collect', label: 'Collect Cash / UPI' },
    { key: 'delivery.history_handover', label: 'History & Cash Handover' }
  ],
  kitchen: [
    { key: 'kitchen.kds_queue', label: 'Kitchen Display Queue' },
    { key: 'kitchen.oos_toggle', label: 'Mark Items Out-of-Stock' }
  ],
  data_user: [
    { key: 'data_user.inventory', label: 'Inventory / Stock' },
    { key: 'data_user.menu_edit', label: 'Menu Editing' },
    { key: 'data_user.finance', label: 'Finance Data' }
  ]
};

export function extractCashierGuardrails(
  roleRow,
  defaultGuardrails = { max_discount_pct: 0, require_pin_for_void_refund: true, sales_days_limit: 1 }
) {
  const posPerms = roleRow?.pos_permissions && typeof roleRow.pos_permissions === 'object' ? roleRow.pos_permissions : {};
  const toggles = roleRow?.section_toggles && typeof roleRow.section_toggles === 'object' ? roleRow.section_toggles : {};
  const rawMax =
    posPerms.max_discount_pct ??
    toggles.max_discount_pct ??
    toggles['cashier.max_discount_pct'] ??
    defaultGuardrails.max_discount_pct ??
    0;
  const maxPct = Number.isFinite(Number(rawMax)) ? Math.max(0, Math.min(100, Number(rawMax))) : 0;
  const requirePin =
    typeof posPerms.require_pin_for_void_refund === 'boolean'
      ? posPerms.require_pin_for_void_refund
      : typeof toggles.require_pin_for_void_refund === 'boolean'
      ? toggles.require_pin_for_void_refund
      : defaultGuardrails.require_pin_for_void_refund !== false;
  const rawDays =
    posPerms.sales_days_limit ??
    toggles.sales_days_limit ??
    toggles['cashier.sales_days_limit'] ??
    defaultGuardrails.sales_days_limit ??
    1;
  const parsedDays = Math.floor(Number(rawDays));
  const salesDaysLimit = Number.isFinite(parsedDays) ? (parsedDays <= 0 ? 0 : Math.min(365, parsedDays)) : 1;
  return { max_discount_pct: maxPct, require_pin_for_void_refund: requirePin, sales_days_limit: salesDaysLimit };
}

const CREATABLE_ROLES = [
  ['cashier', 'Cashier'],
  ['waiter', 'Waiter'],
  ['delivery', 'Delivery Partner'],
  ['kitchen', 'Kitchen'],
  ['data_user', 'Data User (Stock / Menu)'],
  ['manager', 'Manager'],
  ['admin', 'Admin']
];

const QUICK_PORTALS = [
  { path: '/cashier', label: 'Cashier POS' },
  { path: '/waiter', label: 'Waiter Portal' },
  { path: '/delivery', label: 'Delivery App' },
  { path: '/kitchen', label: 'Kitchen KDS' },
  { path: '/stock-user', label: 'Stock & Data' }
];

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
    window.showToast(msg, type);
  }
}

function roleKey(roleOrName) {
  const raw = typeof roleOrName === 'string' ? roleOrName : roleOrName?.name || roleOrName?.role || '';
  const n = String(raw).toLowerCase().trim().replace(/\s+/g, '_');
  if (n.includes('deliver') || n.includes('rider')) return 'delivery';
  if (n.includes('data') || n.includes('stock')) return 'data_user';
  return n;
}

function generateClientPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 10; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${out}#7`;
}

export function effectiveToggleValue(roleRow, defaults, key) {
  const stored = roleRow?.section_toggles || {};
  if (Object.prototype.hasOwnProperty.call(stored, key)) return Boolean(stored[key]);
  const def = defaults?.[roleKey(roleRow)] || {};
  return Boolean(def[key]);
}

function renderQuickPortalsBar() {
  return `
  <div class="ent-card" style="margin-bottom:14px;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;background:#f8fafc;">
    <div style="font-size:0.85rem;font-weight:700;color:#0f172a;">Quick-Launch Staff Portals</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      ${QUICK_PORTALS.map((p) => `
        <a href="${p.path}" target="_blank" rel="noopener" class="adm-btn adm-btn-outline adm-btn-sm" style="font-size:0.75rem;font-weight:700;text-decoration:none;">
          ${escapeHtml(p.label)} (${escapeHtml(p.path)}) ↗
        </a>
      `).join('')}
    </div>
  </div>`;
}

function renderCreateForm(actorRole = 'admin') {
  const assignableRoles = CREATABLE_ROLES.filter(([v]) => {
    if (actorRole === 'owner') return true;
    return v !== 'admin' && v !== 'owner';
  });
  return `
  <form id="ma-create-form" class="ent-card" autocomplete="off" style="margin-bottom:14px;">
    <div class="ent-card-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
      <h3 class="ent-card-title" style="margin:0;">Create Staff User</h3>
      <span style="font-size:0.75rem;color:var(--adm-muted);">Creates Supabase login + staff profile + optional 4-digit POS PIN</span>
    </div>
    <div class="ent-card-body" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">
      <input class="adm-input" name="name" placeholder="Full name" required maxlength="120" />
      <input class="adm-input" name="email" type="email" placeholder="Login email" required />
      <input class="adm-input" name="phone" inputmode="numeric" placeholder="Phone (10 digits)" maxlength="14" />
      <select class="adm-input" name="role" required>
        ${assignableRoles.map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join('')}
      </select>
      <div style="display:flex;gap:6px;align-items:center;">
        <input class="adm-input" id="ma-create-password" name="password" type="text" placeholder="Password (blank = auto)" minlength="8" style="flex:1;min-width:0;" />
        <button type="button" id="ma-gen-pw-btn" class="adm-btn adm-btn-outline adm-btn-sm" title="Auto-generate strong password" style="white-space:nowrap;font-size:0.75rem;">Auto</button>
      </div>
      <input class="adm-input" name="shift" placeholder="Shift e.g. 10:00 AM - 08:00 PM" maxlength="80" />
      <input class="adm-input" name="pin" inputmode="numeric" pattern="\\d{4}" maxlength="4" placeholder="POS PIN (4 digits, optional)" />
      <button class="adm-btn adm-btn-primary" type="submit" id="ma-create-btn">Create User</button>
    </div>
    <div id="ma-create-result" style="padding:10px 0 0;font-size:0.85rem;"></div>
  </form>`;
}

function buildRiderLedgerRows(delivery, rbacStaff) {
  const riders = Array.isArray(delivery?.riders) ? delivery.riders : [];
  const orders = Array.isArray(delivery?.orders) ? delivery.orders : [];
  const defaultId = delivery?.defaultDeliveryPartnerId ? String(delivery.defaultDeliveryPartnerId) : '';
  const todayStr = getLocalDateString();

  const byId = new Map();
  const ensureRider = (id, seed = {}) => {
    const key = String(id);
    if (!byId.has(key)) {
      byId.set(key, {
        id: key,
        name: seed.name || 'Delivery Partner',
        phone: seed.phone || '',
        email: seed.email || '',
        is_active: seed.is_active !== false,
        activeDrops: 0,
        deliveredToday: 0,
        unsettledCash: 0,
        unsettledCount: 0
      });
    } else if (seed.name && byId.get(key).name === 'Delivery Partner') {
      const cur = byId.get(key);
      cur.name = seed.name;
      cur.phone = seed.phone || cur.phone;
      cur.email = seed.email || cur.email;
      cur.is_active = seed.is_active !== false;
    }
    return byId.get(key);
  };

  for (const r of riders) {
    if (r?.id) ensureRider(r.id, r);
  }
  for (const s of rbacStaff || []) {
    if (s?.id && roleKey(s.role) === 'delivery') {
      ensureRider(s.id, s);
    }
  }

  for (const o of orders) {
    if (!o?.assigned_delivery_partner_id) continue;
    const row = ensureRider(o.assigned_delivery_partner_id);
    const st = String(o.status || '').toLowerCase();
    if (!['delivered', 'cancelled'].includes(st)) {
      row.activeDrops += 1;
    }
    if (st === 'delivered') {
      const ts = o.delivery_delivered_at || o.updated_at || o.created_at;
      if (ts) {
        const d = new Date(ts);
        if (!Number.isNaN(d.getTime()) && getLocalDateString(d) === todayStr) {
          row.deliveredToday += 1;
        }
      }
      const mode = String(o.delivery_payment_mode || o.payment_method || '').toLowerCase();
      const collectedAmt = Number(o.delivery_collected_amount);
      const isCashCollected = collectedAmt > 0 || mode === 'cash';
      if (!o.delivery_settled_at && isCashCollected) {
        row.unsettledCash += collectedAmt > 0 ? collectedAmt : (Number(o.total_amount) || 0);
        row.unsettledCount += 1;
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.id === defaultId) return -1;
    if (b.id === defaultId) return 1;
    if (b.unsettledCash !== a.unsettledCash) return b.unsettledCash - a.unsettledCash;
    return String(a.name).localeCompare(String(b.name));
  });
}

function renderDeliveryCard(delivery, rbacStaff = [], focusSection = 'all') {
  const riders = (delivery?.riders || []).filter((r) => r.is_active !== false);
  const current = delivery?.defaultDeliveryPartnerId || '';
  const ledgerRows = buildRiderLedgerRows(delivery, rbacStaff);
  const isHighlighted = focusSection === 'fleet';

  return `
  <div id="ma-fleet-section" class="ent-card" style="margin-bottom:14px;${isHighlighted ? 'border:2px solid #0f766e;box-shadow:0 0 0 3px rgba(15,118,110,0.12);' : ''}">
    <div class="ent-card-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
      <h3 class="ent-card-title" style="margin:0;">Default Delivery Partner &amp; Rider COD Cash Handover</h3>
      <a class="adm-btn adm-btn-outline adm-btn-sm" href="/delivery" target="_blank" rel="noopener" style="font-size:0.75rem;">Open /delivery</a>
    </div>
    <div class="ent-card-body">
      <p style="margin:0 0 10px;color:var(--adm-muted);font-size:0.85rem;">Every new delivery order is auto-assigned to the Default Partner — no Accept / Reject step.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
        <select class="adm-input" id="ma-default-partner" style="max-width:340px;">
          <option value="">— None (assign manually) —</option>
          ${riders.map((r) => `<option value="${escapeHtml(r.id)}" ${String(r.id) === String(current) ? 'selected' : ''}>${escapeHtml(r.name || r.email)}${r.phone ? ` · ${escapeHtml(r.phone)}` : ''}</option>`).join('')}
        </select>
        <button type="button" class="adm-btn adm-btn-primary adm-btn-sm" id="ma-save-partner">Save Default Partner</button>
      </div>
      ${riders.length === 0 ? `<p style="margin:10px 0 0;font-size:0.8rem;color:var(--adm-muted);">No active delivery partners yet — create one above with role "Delivery Partner".</p>` : ''}

      <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--adm-border);">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
          <h4 style="margin:0;font-size:0.92rem;font-weight:800;color:#0f172a;">Rider COD Cash Handover Ledger</h4>
          <span style="font-size:0.75rem;color:var(--adm-muted);">Calculated live from delivery orders</span>
        </div>
        ${ledgerRows.length === 0 ? `
          <div style="padding:12px;border-radius:8px;background:#f8fafc;color:var(--adm-muted);font-size:0.8rem;">
            No rider delivery ledger entries yet.
          </div>
        ` : `
          <div style="overflow-x:auto;">
            <table class="adm-table" style="width:100%;font-size:0.82rem;">
              <thead>
                <tr>
                  <th>Rider</th>
                  <th>Active Drops</th>
                  <th>Delivered Today</th>
                  <th>Unsettled Cash-in-Hand</th>
                  <th style="text-align:right;">Handover</th>
                </tr>
              </thead>
              <tbody>
                ${ledgerRows.map((row) => {
                  const isDef = current && String(row.id) === String(current);
                  const hasUnsettled = row.unsettledCash > 0 || row.unsettledCount > 0;
                  return `
                    <tr>
                      <td>
                        <div style="font-weight:700;color:#0f172a;">
                          ${escapeHtml(row.name)}
                          ${isDef ? '<span style="margin-left:6px;padding:1px 7px;border-radius:999px;font-size:0.75rem;font-weight:700;background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;">Default</span>' : ''}
                          ${row.is_active === false ? '<span style="margin-left:6px;padding:1px 7px;border-radius:999px;font-size:0.75rem;background:#fee2e2;color:#b91c1c;">Inactive</span>' : ''}
                        </div>
                        ${row.phone ? `<div style="font-size:0.75rem;color:var(--adm-muted);">${escapeHtml(row.phone)}</div>` : ''}
                      </td>
                      <td><strong>${row.activeDrops}</strong></td>
                      <td><strong>${row.deliveredToday}</strong></td>
                      <td>
                        <strong style="color:${row.unsettledCash > 0 ? '#b45309' : '#059669'};font-size:0.9rem;">
                          ${escapeHtml(fmtMoney(row.unsettledCash))}
                        </strong>
                        ${row.unsettledCount > 0 ? `<span style="display:block;font-size:0.75rem;color:var(--adm-muted);">${row.unsettledCount} order(s)</span>` : ''}
                      </td>
                      <td style="text-align:right;">
                        <button
                          type="button"
                          class="adm-btn ${hasUnsettled ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm ma-settle-handover-btn"
                          data-rider-id="${escapeHtml(row.id)}"
                          data-rider-name="${escapeHtml(row.name)}"
                          ${hasUnsettled ? '' : 'disabled'}
                          style="font-size:0.75rem;font-weight:700;"
                        >
                          ${hasUnsettled ? '✅ Confirm Cash Handover' : 'Settled ✓'}
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>
  </div>`;
}

function renderCashierGuardrailsBox(role, defaults, defaultGuardrails) {
  const g = extractCashierGuardrails(role, defaultGuardrails);
  const showTotalOn = effectiveToggleValue(role, defaults, 'cashier.show_total_sales');
  const presetValues = [1, 3, 7, 15, 30, 0];
  const isCustomDays = !presetValues.includes(g.sales_days_limit);
  return `
    <div id="ma-cashier-guardrails" style="margin-top:14px;padding:14px;border-radius:12px;background:#faf8f5;border:1px solid #e7e5e4;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <div>
          <div style="font-weight:800;font-size:0.88rem;color:#1c1917;">Cashier Guardrails, Sales Visibility &amp; Day Limits</div>
          <div style="font-size:0.75rem;color:var(--adm-muted);">Changes sync live to active Cashier POS terminals via Supabase Realtime.</div>
        </div>
        <button type="button" id="ma-save-guardrails-btn" class="adm-btn adm-btn-primary adm-btn-sm" data-role-id="${escapeHtml(role.id)}">Save Guardrails</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;align-items:center;">
        <div>
          <label class="adm-label" for="ma-max-discount-pct" style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px;">Max Manual Discount % Without Manager PIN (0–100)</label>
          <div style="display:flex;align-items:center;gap:8px;">
            <input type="number" id="ma-max-discount-pct" class="adm-input" min="0" max="100" step="1" value="${escapeHtml(g.max_discount_pct)}" style="max-width:110px;" />
            <span style="font-size:0.75rem;color:var(--adm-muted);">0% = always requires PIN if Void &amp; Discount is OFF</span>
          </div>
        </div>
        <label style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:10px;background:#ffffff;border:1px solid #e2e8f0;cursor:pointer;">
          <span>
            <span style="font-weight:700;font-size:0.82rem;color:#1c1917;display:block;">Require 4-Digit Manager PIN for Void / Refund</span>
            <span style="font-size:0.75rem;color:var(--adm-muted);">Enforce Manager PIN modal on loaded bill void &amp; paid bill refunds</span>
          </span>
          <input type="checkbox" id="ma-require-pin-void-refund" ${g.require_pin_for_void_refund ? 'checked' : ''} style="width:18px;height:18px;flex-shrink:0;" />
        </label>
        <label style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:10px;background:#ffffff;border:1px solid #e2e8f0;cursor:pointer;">
          <span>
            <span style="font-weight:700;font-size:0.82rem;color:#1c1917;display:block;">Show Total Sales (₹) on Cashier</span>
            <span style="font-size:0.75rem;color:var(--adm-muted);">OFF masks revenue/cash/UPI ₹ totals on Cashier while keeping item counts visible</span>
          </span>
          <input type="checkbox" id="ma-show-total-sales" ${showTotalOn ? 'checked' : ''} style="width:18px;height:18px;flex-shrink:0;" />
        </label>
        <div>
          <label class="adm-label" for="ma-sales-days-limit" style="font-size:0.78rem;font-weight:700;display:block;margin-bottom:4px;">Cashier Sales History Day Limit</label>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <select id="ma-sales-days-limit" class="adm-input" style="flex:1;min-width:170px;">
              <option value="1" ${g.sales_days_limit === 1 ? 'selected' : ''}>1 Day (Today Only)</option>
              <option value="3" ${g.sales_days_limit === 3 ? 'selected' : ''}>Last 3 Days</option>
              <option value="7" ${g.sales_days_limit === 7 ? 'selected' : ''}>Last 7 Days</option>
              <option value="15" ${g.sales_days_limit === 15 ? 'selected' : ''}>Last 15 Days</option>
              <option value="30" ${g.sales_days_limit === 30 ? 'selected' : ''}>Last 30 Days</option>
              <option value="custom" ${isCustomDays ? 'selected' : ''}>Custom N Days…</option>
              <option value="0" ${g.sales_days_limit === 0 ? 'selected' : ''}>Unlimited (All Days)</option>
            </select>
            <input type="number" id="ma-sales-days-custom" class="adm-input" min="1" max="365" step="1" placeholder="Days" value="${isCustomDays ? escapeHtml(g.sales_days_limit) : ''}" style="max-width:90px;${isCustomDays ? '' : 'display:none;'}" />
          </div>
        </div>
      </div>
    </div>`;
}

function renderMatrix(roles, defaults, defaultGuardrails) {
  const rows = roles.filter((r) => TOGGLE_CATALOG[roleKey(r)]);
  if (!rows.length) {
    return `<div style="padding:16px;color:var(--adm-muted);font-size:0.85rem;">No staff roles found. Run the Phase 1 database migration first.</div>`;
  }
  return rows
    .map((role) => {
      const key = roleKey(role);
      const isCashier = key === 'cashier';
      const items = TOGGLE_CATALOG[key]
        .map((t) => {
          const on = t.locked ? true : effectiveToggleValue(role, defaults, t.key);
          return `
          <div class="ma-toggle-row" style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px 10px;border:1px solid var(--adm-border);border-radius:10px;background:#ffffff;${t.locked ? 'opacity:.85;' : ''}">
            <span>
              <span style="font-weight:600;font-size:0.84rem;color:#1c1917;">${escapeHtml(t.label)}</span>
              ${t.group ? `<span style="margin-left:6px;padding:1px 6px;border-radius:999px;font-size:0.75rem;background:#fef3c7;color:#92400e;font-weight:600;">${escapeHtml(t.group)}</span>` : ''}
              ${t.hint ? `<span style="display:block;font-size:0.75rem;color:var(--adm-muted);margin-top:2px;">${escapeHtml(t.hint)}</span>` : ''}
            </span>
            <label class="adm-toggle-label" style="flex-shrink:0;${t.locked ? 'cursor:not-allowed;' : ''}">
              <input type="checkbox" class="ma-toggle" data-role-id="${escapeHtml(role.id)}" data-key="${escapeHtml(t.key)}" ${on ? 'checked' : ''} ${t.locked ? 'disabled' : ''} />
              <span class="adm-toggle-slider"></span>
            </label>
          </div>`;
        })
        .join('');
      const portal = portalPathForRole(key);
      return `
      <div class="ent-card" style="margin-bottom:14px;" data-role-card="${escapeHtml(role.id)}">
        <div class="ent-card-header" style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;">
          <div>
            <h3 class="ent-card-title" style="margin:0;">${escapeHtml(role.name)}${isCashier ? ' (18 Granular Controls)' : ''}</h3>
            ${isCashier ? `<div style="font-size:0.75rem;color:var(--adm-muted);">Toggles push instantly to open Cashier portals without page reload.</div>` : ''}
          </div>
          ${portal ? `<a class="adm-btn adm-btn-outline adm-btn-sm" href="${portal}" target="_blank" rel="noopener" style="font-size:0.75rem;">Open ${escapeHtml(portal)}</a>` : ''}
        </div>
        <div class="ent-card-body">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px;">
            ${items}
          </div>
          ${isCashier ? renderCashierGuardrailsBox(role, defaults, defaultGuardrails) : ''}
        </div>
      </div>`;
    })
    .join('');
}

function getCatalogForStaffRole(roleName) {
  const rk = roleKey(roleName);
  if (TOGGLE_CATALOG[rk]) return TOGGLE_CATALOG[rk];
  return Object.values(TOGGLE_CATALOG).flat();
}

function renderStaffOverridesSection(staffList, roles, defaults, selectedStaffId) {
  const list = Array.isArray(staffList) ? staffList : [];
  if (!list.length) {
    return `
    <div id="ma-staff-overrides-section" class="ent-card" style="margin-top:16px;">
      <div class="ent-card-header"><h3 class="ent-card-title" style="margin:0;">Per-Staff Custom Section Overrides</h3></div>
      <div class="ent-card-body" style="font-size:0.85rem;color:var(--adm-muted);">No staff members found yet.</div>
    </div>`;
  }

  const chosen = list.find((s) => String(s.id) === String(selectedStaffId)) || list[0];
  const rKey = roleKey(chosen.role);
  const roleRow = (roles || []).find((r) => roleKey(r) === rKey);
  const catalog = getCatalogForStaffRole(chosen.role);
  const overrides = chosen?.section_overrides && typeof chosen.section_overrides === 'object' ? chosen.section_overrides : {};
  const isStaffActive = chosen.is_active !== false;

  return `
  <div id="ma-staff-overrides-section" class="ent-card" style="margin-top:16px;">
    <div class="ent-card-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
      <div>
        <h3 class="ent-card-title" style="margin:0;">Per-Staff Custom Section Override Editor</h3>
        <p style="margin:4px 0 0;font-size:0.75rem;color:var(--adm-muted);">Override role defaults or disable a specific employee account without affecting other staff.</p>
      </div>
      <select id="ma-staff-override-select" class="adm-input" style="max-width:320px;">
        ${list.map((s) => `<option value="${escapeHtml(s.id)}" ${String(s.id) === String(chosen.id) ? 'selected' : ''}>${escapeHtml(s.name || s.email)} (${escapeHtml(s.role || 'staff')})</option>`).join('')}
      </select>
    </div>

    <div class="ent-card-body">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;padding:10px 12px;background:#f8fafc;border-radius:10px;border:1px solid #e2e8f0;margin-bottom:12px;">
        <div style="font-size:0.85rem;">
          <strong style="color:#0f172a;">${escapeHtml(chosen.name || chosen.email)}</strong>
          <span style="margin-left:8px;color:var(--adm-muted);font-size:0.75rem;">${escapeHtml(chosen.email || '')} · Role: <b>${escapeHtml(chosen.role || '')}</b></span>
        </div>
        <label class="adm-toggle-label" style="font-size:0.8rem;">
          <span>Account Active</span>
          <input type="checkbox" id="ma-staff-active-toggle" data-staff-id="${escapeHtml(chosen.id)}" ${isStaffActive ? 'checked' : ''} />
          <span class="adm-toggle-slider"></span>
        </label>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;">
        ${catalog.map((t) => {
          const hasCustom = Object.prototype.hasOwnProperty.call(overrides, t.key);
          const inherited = roleRow ? effectiveToggleValue(roleRow, defaults, t.key) : Boolean(defaults?.[rKey]?.[t.key]);
          const val = t.locked ? true : (hasCustom ? Boolean(overrides[t.key]) : inherited);
          return `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;border:1px solid #e2e8f0;border-radius:10px;background:#ffffff;">
              <div>
                <div style="font-weight:600;font-size:0.82rem;color:#0f172a;">${escapeHtml(t.label)}</div>
                <div style="font-size:0.75rem;color:${hasCustom ? '#4338ca' : 'var(--adm-muted)'};">
                  ${t.locked ? 'Core locked ON' : (hasCustom ? 'Custom override' : `Inherited (${inherited ? 'ON' : 'OFF'})`)}
                </div>
              </div>
              <label class="adm-toggle-label" style="flex-shrink:0;">
                <input type="checkbox" class="ma-staff-override-box" data-key="${escapeHtml(t.key)}" ${val ? 'checked' : ''} ${t.locked ? 'disabled' : ''} />
                <span class="adm-toggle-slider"></span>
              </label>
            </div>
          `;
        }).join('')}
      </div>

      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;">
        <button type="button" id="ma-save-staff-overrides-btn" class="adm-btn adm-btn-primary adm-btn-sm" data-staff-id="${escapeHtml(chosen.id)}">Save Staff Overrides</button>
        <button type="button" id="ma-reset-staff-overrides-btn" class="adm-btn adm-btn-outline adm-btn-sm" data-staff-id="${escapeHtml(chosen.id)}">Reset to Role Defaults</button>
      </div>
    </div>
  </div>`;
}

export async function renderMasterAccessView(host, tabsHtml = '', focusSection = 'all') {
  const effectiveFocus =
    focusSection !== 'all'
      ? focusSection
      : (typeof window !== 'undefined' && window.location.hash.includes('/employees/fleet') ? 'fleet' : 'all');

  host.innerHTML = `${tabsHtml}<div class="ent-card"><div class="ent-card-body">Loading Master Access…</div></div>`;

  let rbac;
  let delivery = null;
  try {
    [rbac, delivery] = await Promise.all([
      fetchFullRbac(),
      fetchDelivery().catch(() => null)
    ]);
  } catch (err) {
    host.innerHTML = `${tabsHtml}<div class="ent-card"><div class="ent-card-body" style="color:#b91c1c;">${escapeHtml(err.message || 'Could not load access matrix.')}</div></div>`;
    return;
  }

  let roles = rbac?.roles || [];
  let staffList = rbac?.staff || [];
  let defaults = rbac?.defaultToggles || {};
  let defaultGuardrails = rbac?.defaultGuardrails || { max_discount_pct: 0, require_pin_for_void_refund: true };
  let selectedStaffId = staffList[0]?.id || '';
  const actorRole = roleKey(rbac?.me?.role || '');
  const canManageStaffAndRbac = actorRole === 'owner' || actorRole === 'admin';

  const readOnlyNotice = !canManageStaffAndRbac
    ? `<div class="ent-card" style="margin-bottom:14px;padding:12px 16px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:0.84rem;">
         <strong>View-Only Access:</strong> Only Owner or Administrator accounts can create staff users or modify RBAC permissions.
       </div>`
    : '';

  host.innerHTML = `
    ${tabsHtml}
    ${renderQuickPortalsBar()}
    ${canManageStaffAndRbac ? renderCreateForm(actorRole) : readOnlyNotice}
    <div id="ma-fleet-host">${renderDeliveryCard(delivery, staffList, effectiveFocus)}</div>
    <h3 style="margin:18px 0 10px;">Live Access Toggles</h3>
    <div id="ma-matrix">${renderMatrix(roles, defaults, defaultGuardrails)}</div>
    <div id="ma-staff-overrides-host">${renderStaffOverridesSection(staffList, roles, defaults, selectedStaffId)}</div>`;

  const applyReadOnlyLock = () => {
    if (canManageStaffAndRbac) return;
    host.querySelectorAll('.ma-toggle, #ma-save-guardrails-btn, #ma-max-discount-pct, #ma-require-pin-void-refund, #ma-show-total-sales, #ma-sales-days-limit, #ma-sales-days-custom, #ma-staff-active-toggle, .ma-staff-override-box, #ma-save-staff-overrides-btn, #ma-reset-staff-overrides-btn').forEach((el) => {
      el.disabled = true;
    });
  };
  applyReadOnlyLock();

  const refreshDataAndSections = async ({ refreshFleet = true, refreshStaffOverrides = true, refreshMatrix = false } = {}) => {
    const [nextRbac, nextDelivery] = await Promise.all([
      fetchFullRbac(),
      fetchDelivery().catch(() => null)
    ]);
    rbac = nextRbac;
    delivery = nextDelivery;
    roles = rbac?.roles || [];
    staffList = rbac?.staff || [];
    defaults = rbac?.defaultToggles || {};
    defaultGuardrails = rbac?.defaultGuardrails || defaultGuardrails;
    if (!staffList.some((s) => String(s.id) === String(selectedStaffId))) {
      selectedStaffId = staffList[0]?.id || '';
    }

    if (refreshFleet) {
      const fleetHost = host.querySelector('#ma-fleet-host');
      if (fleetHost) {
        fleetHost.innerHTML = renderDeliveryCard(delivery, staffList, effectiveFocus);
        wireFleetHandlers();
      }
    }
    if (refreshMatrix) {
      const matrixHost = host.querySelector('#ma-matrix');
      if (matrixHost) {
        matrixHost.innerHTML = renderMatrix(roles, defaults, defaultGuardrails);
        wireMatrixHandlers();
        applyReadOnlyLock();
      }
    }
    if (refreshStaffOverrides) {
      const ovHost = host.querySelector('#ma-staff-overrides-host');
      if (ovHost) {
        ovHost.innerHTML = renderStaffOverridesSection(staffList, roles, defaults, selectedStaffId);
        wireStaffOverrideHandlers();
        applyReadOnlyLock();
      }
    }
  };

  function wireFleetHandlers() {
    host.querySelector('#ma-save-partner')?.addEventListener('click', async () => {
      const id = host.querySelector('#ma-default-partner')?.value || null;
      try {
        await deliveryAction('set_default_partner', { partnerId: id });
        notify('Default Delivery Partner updated.', 'success');
        await refreshDataAndSections({ refreshFleet: true, refreshStaffOverrides: false });
      } catch (err) {
        notify(err.message, 'error');
      }
    });

    host.querySelectorAll('.ma-settle-handover-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const riderId = btn.dataset.riderId;
        const riderName = btn.dataset.riderName || 'Rider';
        if (!riderId) return;
        btn.disabled = true;
        try {
          await deliveryAction('settle_handover', { riderId });
          notify(`Cash handover confirmed for ${riderName}.`, 'success');
          await refreshDataAndSections({ refreshFleet: true, refreshStaffOverrides: false });
        } catch (err) {
          btn.disabled = false;
          notify(err.message || 'Handover settlement failed.', 'error');
        }
      });
    });
  }

  function wireMatrixHandlers() {
    host.querySelectorAll('.ma-toggle').forEach((box) => {
      box.addEventListener('change', async () => {
        const roleId = box.dataset.roleId;
        const role = roles.find((r) => String(r.id) === String(roleId));
        const key = roleKey(role);
        const next = {};
        TOGGLE_CATALOG[key].forEach((t) => {
          const el = host.querySelector(`.ma-toggle[data-role-id="${CSS.escape(String(roleId))}"][data-key="${CSS.escape(t.key)}"]`);
          next[t.key] = t.locked ? true : Boolean(el?.checked);
        });
        if (key === 'cashier') {
          const g = extractCashierGuardrails(role, defaultGuardrails);
          next['cashier.sales_days_limit'] = g.sales_days_limit;
          const showSalesChk = host.querySelector('#ma-show-total-sales');
          if (showSalesChk) showSalesChk.checked = Boolean(next['cashier.show_total_sales']);
        }
        box.disabled = true;
        try {
          const res = await patchRoleToggles(roleId, next);
          if (res?.role) role.section_toggles = res.role.section_toggles;
          notify(`${role.name}: access updated live.`, 'success');
          const ovHost = host.querySelector('#ma-staff-overrides-host');
          if (ovHost) {
            ovHost.innerHTML = renderStaffOverridesSection(staffList, roles, defaults, selectedStaffId);
            wireStaffOverrideHandlers();
          }
        } catch (err) {
          box.checked = !box.checked;
          notify(err.message, 'error');
        } finally {
          box.disabled = false;
        }
      });
    });

    const daysSel = host.querySelector('#ma-sales-days-limit');
    const daysCustom = host.querySelector('#ma-sales-days-custom');
    daysSel?.addEventListener('change', () => {
      if (daysCustom) {
        daysCustom.style.display = daysSel.value === 'custom' ? '' : 'none';
        if (daysSel.value === 'custom' && !daysCustom.value) daysCustom.value = '10';
      }
    });

    const saveGuardBtn = host.querySelector('#ma-save-guardrails-btn');
    saveGuardBtn?.addEventListener('click', async () => {
      const roleId = saveGuardBtn.dataset.roleId;
      const role = roles.find((r) => String(r.id) === String(roleId));
      const maxInput = host.querySelector('#ma-max-discount-pct');
      const pinChk = host.querySelector('#ma-require-pin-void-refund');
      const showSalesChk = host.querySelector('#ma-show-total-sales');
      const maxPct = Math.max(0, Math.min(100, Number(maxInput?.value ?? 0) || 0));
      const requirePin = Boolean(pinChk?.checked);
      const showTotalSales = showSalesChk ? Boolean(showSalesChk.checked) : true;
      let salesDaysLimit = 1;
      if (daysSel) {
        if (daysSel.value === 'custom') {
          salesDaysLimit = Math.max(1, Math.min(365, Math.floor(Number(daysCustom?.value || 7) || 7)));
        } else {
          const parsed = Math.floor(Number(daysSel.value));
          salesDaysLimit = Number.isFinite(parsed) ? (parsed <= 0 ? 0 : Math.min(365, parsed)) : 1;
        }
      }

      saveGuardBtn.disabled = true;
      try {
        const existingPosPerms =
          role?.pos_permissions && typeof role.pos_permissions === 'object' ? { ...role.pos_permissions } : {};
        const nextPosPerms = {
          ...existingPosPerms,
          max_discount_pct: maxPct,
          require_pin_for_void_refund: requirePin,
          sales_days_limit: salesDaysLimit
        };
        // Collect current 18 toggles and keep cashier.show_total_sales + cashier.sales_days_limit synced
        const nextToggles = {};
        TOGGLE_CATALOG.cashier.forEach((t) => {
          const el = host.querySelector(`.ma-toggle[data-role-id="${CSS.escape(String(roleId))}"][data-key="${CSS.escape(t.key)}"]`);
          nextToggles[t.key] = t.locked ? true : Boolean(el?.checked);
        });
        nextToggles['cashier.show_total_sales'] = showTotalSales;
        nextToggles['cashier.sales_days_limit'] = salesDaysLimit;

        // Keep top toggle checkbox in sync with guardrail switch
        const showSalesMatrixEl = host.querySelector(
          `.ma-toggle[data-role-id="${CSS.escape(String(roleId))}"][data-key="${CSS.escape('cashier.show_total_sales')}"]`
        );
        if (showSalesMatrixEl) showSalesMatrixEl.checked = showTotalSales;

        const res = await staffFetch('/api/rbac', {
          method: 'PATCH',
          body: {
            roleId,
            sectionToggles: nextToggles,
            posPermissions: nextPosPerms,
            cashierGuardrails: {
              max_discount_pct: maxPct,
              require_pin_for_void_refund: requirePin,
              sales_days_limit: salesDaysLimit
            }
          }
        });
        if (role && res?.role) {
          role.pos_permissions = res.role.pos_permissions || nextPosPerms;
          role.section_toggles = res.role.section_toggles || nextToggles;
        } else if (role) {
          role.pos_permissions = nextPosPerms;
          role.section_toggles = nextToggles;
        }
        if (maxInput) maxInput.value = String(maxPct);
        const dayText = salesDaysLimit === 0 ? 'Unlimited' : salesDaysLimit === 1 ? 'Today Only' : `Last ${salesDaysLimit}d`;
        notify(`Cashier guardrails saved (Max Disc ${maxPct}%, Sales: ${showTotalSales ? 'Visible' : 'Hidden'}, Limit: ${dayText}).`, 'success');
      } catch (err) {
        notify(err.message || 'Failed to save Cashier guardrails.', 'error');
      } finally {
        saveGuardBtn.disabled = false;
      }
    });
  }

  function wireStaffOverrideHandlers() {
    const sel = host.querySelector('#ma-staff-override-select');
    sel?.addEventListener('change', () => {
      selectedStaffId = sel.value;
      const ovHost = host.querySelector('#ma-staff-overrides-host');
      if (ovHost) {
        ovHost.innerHTML = renderStaffOverridesSection(staffList, roles, defaults, selectedStaffId);
        wireStaffOverrideHandlers();
        applyReadOnlyLock();
      }
    });

    const activeBox = host.querySelector('#ma-staff-active-toggle');
    activeBox?.addEventListener('change', async () => {
      const staffId = activeBox.dataset.staffId;
      const nextActive = Boolean(activeBox.checked);
      activeBox.disabled = true;
      try {
        const res = await staffFetch('/api/rbac', {
          method: 'PATCH',
          body: { staffId, isActive: nextActive }
        });
        const target = staffList.find((s) => String(s.id) === String(staffId));
        if (target) target.is_active = res?.staff?.is_active ?? nextActive;
        notify(`Staff account ${nextActive ? 'activated' : 'disabled'}.`, 'success');
        await refreshDataAndSections({ refreshFleet: true, refreshStaffOverrides: false });
      } catch (err) {
        activeBox.checked = !nextActive;
        notify(err.message || 'Could not update staff status.', 'error');
      } finally {
        activeBox.disabled = false;
      }
    });

    host.querySelector('#ma-save-staff-overrides-btn')?.addEventListener('click', async (e) => {
      const staffId = e.currentTarget.dataset.staffId;
      const btn = e.currentTarget;
      const overrides = {};
      host.querySelectorAll('.ma-staff-override-box').forEach((box) => {
        const key = box.dataset.key;
        if (!key) return;
        overrides[key] = key === 'cashier.pos_billing' ? true : Boolean(box.checked);
      });
      btn.disabled = true;
      try {
        const res = await patchStaffOverrides(staffId, overrides);
        const target = staffList.find((s) => String(s.id) === String(staffId));
        if (target) target.section_overrides = res?.staff?.section_overrides || overrides;
        notify('Staff section overrides saved.', 'success');
        const ovHost = host.querySelector('#ma-staff-overrides-host');
        if (ovHost) {
          ovHost.innerHTML = renderStaffOverridesSection(staffList, roles, defaults, selectedStaffId);
          wireStaffOverrideHandlers();
        }
      } catch (err) {
        notify(err.message || 'Failed to save staff overrides.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    host.querySelector('#ma-reset-staff-overrides-btn')?.addEventListener('click', async (e) => {
      const staffId = e.currentTarget.dataset.staffId;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await patchStaffOverrides(staffId, {});
        const target = staffList.find((s) => String(s.id) === String(staffId));
        if (target) target.section_overrides = {};
        notify('Staff overrides reset to role defaults.', 'success');
        const ovHost = host.querySelector('#ma-staff-overrides-host');
        if (ovHost) {
          ovHost.innerHTML = renderStaffOverridesSection(staffList, roles, defaults, selectedStaffId);
          wireStaffOverrideHandlers();
        }
      } catch (err) {
        notify(err.message || 'Failed to reset overrides.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  host.querySelector('#ma-gen-pw-btn')?.addEventListener('click', () => {
    const pwInput = host.querySelector('#ma-create-password');
    if (pwInput) pwInput.value = generateClientPassword();
  });

  host.querySelector('#ma-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = host.querySelector('#ma-create-btn');
    const out = host.querySelector('#ma-create-result');
    const rawPin = String(fd.get('pin') || '').trim();
    const enteredPw = String(fd.get('password') || '').trim();

    if (rawPin && !/^\d{4}$/.test(rawPin)) {
      out.innerHTML = `<span style="color:#b91c1c;">POS PIN must be exactly 4 digits (or leave blank).</span>`;
      return;
    }

    btn.disabled = true;
    out.textContent = '';
    try {
      const res = await createStaffUser({
        name: fd.get('name'),
        email: fd.get('email'),
        phone: fd.get('phone'),
        role: fd.get('role'),
        password: enteredPw || undefined,
        shift: fd.get('shift') || undefined
      });

      const createdStaff = res?.staff || {};
      let pinMsg = '';
      if (rawPin && createdStaff.id) {
        try {
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'rpc',
              rpc: 'set_staff_pin',
              params: { p_staff_id: createdStaff.id, p_pin: rawPin }
            }
          });
          pinMsg = ` · POS PIN: <code>${escapeHtml(rawPin)}</code>`;
        } catch {
          pinMsg = ` · POS PIN could not be set via RPC (can be set in Employee List).`;
        }
      }

      const finalPw = res?.temporaryPassword || enteredPw;
      const staffRole = createdStaff.role || String(fd.get('role') || '');
      const portal = portalPathForRole(staffRole) || '/admin.html';
      const credsText = [
        `LIMRA Staff Credentials`,
        `Name: ${createdStaff.name || fd.get('name')}`,
        `Role: ${staffRole}`,
        `Portal: ${typeof window !== 'undefined' ? window.location.origin : ''}${portal}`,
        `Email: ${createdStaff.email || fd.get('email')}`,
        finalPw ? `Password: ${finalPw}` : null,
        rawPin ? `POS PIN: ${rawPin}` : null
      ].filter(Boolean).join('\n');

      out.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:10px 12px;border-radius:10px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;">
          <div>
            ✅ Created <b>${escapeHtml(createdStaff.name || '')}</b> (${escapeHtml(staffRole)}).
            ${res?.temporaryPassword ? ` Temporary password: <code>${escapeHtml(res.temporaryPassword)}</code>` : ''}
            ${pinMsg}
          </div>
          <button type="button" id="ma-copy-creds-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="font-size:0.75rem;font-weight:700;">
            📋 Copy Credentials
          </button>
        </div>
      `;

      out.querySelector('#ma-copy-creds-btn')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(credsText);
          notify('Credentials copied to clipboard.', 'success');
        } catch {
          notify('Could not copy automatically — please copy from screen.', 'warning');
        }
      });

      notify('Staff user created.', 'success');
      e.target.reset();
      if (createdStaff.id) selectedStaffId = createdStaff.id;
      await refreshDataAndSections({ refreshFleet: true, refreshStaffOverrides: true });
    } catch (err) {
      out.innerHTML = `<span style="color:#b91c1c;">${escapeHtml(err.message)}</span>`;
    } finally {
      btn.disabled = false;
    }
  });

  wireFleetHandlers();
  wireMatrixHandlers();
  wireStaffOverrideHandlers();

  if (effectiveFocus === 'fleet') {
    setTimeout(() => {
      host.querySelector('#ma-fleet-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }
}
