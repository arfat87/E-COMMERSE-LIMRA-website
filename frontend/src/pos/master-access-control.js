/**
 * =============================================================================
 * LIMRA — MASTER ACCESS CONTROL (Admin → Employees → Master Access)
 * =============================================================================
 * 1. Create Staff User (Admin / Cashier / Waiter / Delivery Partner / Kitchen / Data User)
 * 2. Live ON/OFF Access Matrix per role (persisted to roles.section_toggles)
 * 3. Default Delivery Partner selector (orders auto-route, no accept/reject)
 */
import { escapeHtml } from './pos-utils.js';
import {
  fetchFullRbac,
  patchRoleToggles,
  createStaffUser,
  fetchDelivery,
  deliveryAction,
  portalPathForRole
} from '../lib/staff-api.js';

/** Human labels for every toggle key, grouped by role. `locked` toggles can never be turned OFF. */
export const TOGGLE_CATALOG = {
  cashier: [
    { key: 'cashier.pos_billing', label: 'POS Billing Workstation', hint: 'Always ON — core billing station', locked: true },
    { key: 'cashier.daily_data_only', label: 'Daily Data Only', hint: "Show only today's sales" },
    { key: 'cashier.full_sales', label: 'Full Sales & Reports', hint: 'All-time sales history' },
    { key: 'cashier.online_orders', label: 'Online Orders', hint: 'Website / app orders queue' },
    { key: 'cashier.tables', label: 'Dine-In Tables', hint: 'Floor plan & table bills' },
    { key: 'cashier.delivery_dispatch', label: 'Delivery Dispatch', hint: 'Assign / re-assign delivery partner' },
    { key: 'cashier.stock_view', label: 'Stock View', hint: 'See inventory levels' },
    { key: 'cashier.void_discount', label: 'Void & Discount', hint: 'Cancel bills / apply discounts' }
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

const CREATABLE_ROLES = [
  ['cashier', 'Cashier'],
  ['waiter', 'Waiter'],
  ['delivery', 'Delivery Partner'],
  ['kitchen', 'Kitchen'],
  ['data_user', 'Data User (Stock / Menu)'],
  ['manager', 'Manager'],
  ['admin', 'Admin']
];

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast(msg, type);
}

function roleKey(role) {
  const n = String(role?.name || '').toLowerCase().trim().replace(/\s+/g, '_');
  if (n.includes('deliver')) return 'delivery';
  if (n.includes('data')) return 'data_user';
  return n;
}

export function effectiveToggleValue(roleRow, defaults, key) {
  const stored = roleRow?.section_toggles || {};
  if (Object.prototype.hasOwnProperty.call(stored, key)) return Boolean(stored[key]);
  const def = defaults?.[roleKey(roleRow)] || {};
  return Boolean(def[key]);
}

function renderMatrix(roles, defaults) {
  const rows = roles.filter((r) => TOGGLE_CATALOG[roleKey(r)]);
  if (!rows.length) {
    return `<div style="padding:16px;color:var(--adm-muted);">No staff roles found. Run the Phase 1 database migration first.</div>`;
  }
  return rows
    .map((role) => {
      const key = roleKey(role);
      const items = TOGGLE_CATALOG[key]
        .map((t) => {
          const on = t.locked ? true : effectiveToggleValue(role, defaults, t.key);
          return `
          <label class="ma-toggle-row" style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--adm-border);${t.locked ? 'opacity:.75;' : 'cursor:pointer;'}">
            <span>
              <span style="font-weight:600;">${escapeHtml(t.label)}</span>
              ${t.hint ? `<span style="display:block;font-size:.75rem;color:var(--adm-muted);">${escapeHtml(t.hint)}</span>` : ''}
            </span>
            <input type="checkbox" class="ma-toggle" data-role-id="${escapeHtml(role.id)}" data-key="${escapeHtml(t.key)}" ${on ? 'checked' : ''} ${t.locked ? 'disabled' : ''} />
          </label>`;
        })
        .join('');
      const portal = portalPathForRole(key);
      return `
      <div class="ent-card" style="margin-bottom:14px;" data-role-card="${escapeHtml(role.id)}">
        <div class="ent-card-header">
          <h3 class="ent-card-title">${escapeHtml(role.name)}</h3>
          ${portal ? `<a class="adm-btn adm-btn-outline adm-btn-sm" href="${portal}" target="_blank" rel="noopener">Open ${escapeHtml(portal)}</a>` : ''}
        </div>
        <div class="ent-card-body">${items}</div>
      </div>`;
    })
    .join('');
}

function renderCreateForm() {
  return `
  <form id="ma-create-form" class="ent-card" autocomplete="off">
    <div class="ent-card-header"><h3 class="ent-card-title">Create Staff User</h3></div>
    <div class="ent-card-body" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">
      <input class="adm-input" name="name" placeholder="Full name" required maxlength="120" />
      <input class="adm-input" name="email" type="email" placeholder="Login email" required />
      <input class="adm-input" name="phone" inputmode="numeric" placeholder="Phone (10 digits)" maxlength="14" />
      <select class="adm-input" name="role" required>
        ${CREATABLE_ROLES.map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join('')}
      </select>
      <input class="adm-input" name="password" type="text" placeholder="Password (blank = auto-generate)" minlength="8" />
      <input class="adm-input" name="shift" placeholder="Shift e.g. 10:00 AM - 08:00 PM" maxlength="80" />
      <button class="adm-btn adm-btn-primary" type="submit" id="ma-create-btn">Create User</button>
    </div>
    <div id="ma-create-result" style="padding:0 16px 16px;font-size:.85rem;"></div>
  </form>`;
}

function renderDeliveryCard(delivery) {
  const riders = (delivery?.riders || []).filter((r) => r.is_active !== false);
  const current = delivery?.defaultDeliveryPartnerId || '';
  return `
  <div class="ent-card" style="margin-bottom:14px;">
    <div class="ent-card-header"><h3 class="ent-card-title">Default Delivery Partner</h3></div>
    <div class="ent-card-body">
      <p style="margin:0 0 10px;color:var(--adm-muted);font-size:.85rem;">Every new delivery order is auto-assigned to this partner — no Accept / Reject step.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <select class="adm-input" id="ma-default-partner" style="max-width:320px;">
          <option value="">— None (assign manually) —</option>
          ${riders.map((r) => `<option value="${escapeHtml(r.id)}" ${r.id === current ? 'selected' : ''}>${escapeHtml(r.name || r.email)}${r.phone ? ` · ${escapeHtml(r.phone)}` : ''}</option>`).join('')}
        </select>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ma-save-partner">Save</button>
      </div>
      ${riders.length === 0 ? `<p style="margin:10px 0 0;font-size:.8rem;color:var(--adm-muted);">No delivery partners yet — create one above with role "Delivery Partner".</p>` : ''}
    </div>
  </div>`;
}

export async function renderMasterAccessView(host, tabsHtml = '') {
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

  const roles = rbac?.roles || [];
  const defaults = rbac?.defaultToggles || {};
  host.innerHTML = `
    ${tabsHtml}
    ${renderCreateForm()}
    <div style="height:14px"></div>
    ${renderDeliveryCard(delivery)}
    <h3 style="margin:18px 0 10px;">Live Access Toggles</h3>
    <div id="ma-matrix">${renderMatrix(roles, defaults)}</div>`;

  host.querySelector('#ma-create-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = host.querySelector('#ma-create-btn');
    const out = host.querySelector('#ma-create-result');
    btn.disabled = true;
    out.textContent = '';
    try {
      const res = await createStaffUser({
        name: fd.get('name'),
        email: fd.get('email'),
        phone: fd.get('phone'),
        role: fd.get('role'),
        password: fd.get('password') || undefined,
        shift: fd.get('shift') || undefined
      });
      const pw = res?.temporaryPassword;
      out.innerHTML = `✅ Created <b>${escapeHtml(res?.staff?.name || '')}</b> (${escapeHtml(res?.staff?.role || '')}).${pw ? ` Temporary password: <code>${escapeHtml(pw)}</code> — share it now, it is not shown again.` : ''}`;
      notify('Staff user created.', 'success');
      e.target.reset();
    } catch (err) {
      out.innerHTML = `<span style="color:#b91c1c;">${escapeHtml(err.message)}</span>`;
    } finally {
      btn.disabled = false;
    }
  });

  host.querySelector('#ma-save-partner')?.addEventListener('click', async () => {
    const id = host.querySelector('#ma-default-partner').value || null;
    try {
      await deliveryAction('set_default_partner', { partnerId: id });
      notify('Default Delivery Partner updated.', 'success');
    } catch (err) {
      notify(err.message, 'error');
    }
  });

  host.querySelectorAll('.ma-toggle').forEach((box) => {
    box.addEventListener('change', async () => {
      const roleId = box.dataset.roleId;
      const role = roles.find((r) => String(r.id) === String(roleId));
      const key = roleKey(role);
      // Persist the full map for this role so one PATCH is atomic.
      const next = {};
      TOGGLE_CATALOG[key].forEach((t) => {
        const el = host.querySelector(`.ma-toggle[data-role-id="${CSS.escape(String(roleId))}"][data-key="${CSS.escape(t.key)}"]`);
        next[t.key] = t.locked ? true : Boolean(el?.checked);
      });
      box.disabled = true;
      try {
        const res = await patchRoleToggles(roleId, next);
        if (res?.role) role.section_toggles = res.role.section_toggles;
        notify(`${role.name}: access updated live.`, 'success');
      } catch (err) {
        box.checked = !box.checked;
        notify(err.message, 'error');
      } finally {
        box.disabled = false;
      }
    });
  });
}
