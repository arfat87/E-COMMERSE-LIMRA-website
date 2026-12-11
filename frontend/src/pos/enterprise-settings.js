/**
 * =============================================================================
 * LIMRA ENTERPRISE POS — SETTINGS SUITE, INTEGRATIONS, HELP & CUSTOMER DISPLAY
 * =============================================================================
 * Covers:
 * - #/settings/features (9 Loyverse feature toggles synced to store_settings & printer_settings)
 * - #/settings/billing (Plan, active stores & POS terminals overview placeholder)
 * - #/settings/payments (Default & custom payment types mapped per store)
 * - #/settings/loyalty (Cashback/points earning % & redemption rules)
 * - #/settings/taxes (Custom tax rates: Included vs Added, store mapping)
 * - #/settings/receipt (Printed vs Emailed logos, header/footer, customer/comment toggles, en/bn, 80mm/58mm/A4)
 * - #/settings/stores (Multi-store management + header store switcher refresh)
 * - #/settings/pos-devices (POS terminals, activation code, device binding)
 * - #/integrations/apps & #/integrations/tokens (Apps marketplace + hashed API keys)
 * - #/help/center, #/help/community, #/help/chat
 * - #/customer-display (Live second-screen order viewer via BroadcastChannel + localStorage)
 */

import { insforge } from '../lib/insforge.js';
import { posState } from './state.js';
import { escapeHtml, fmtMoney } from './pos-utils.js';
import { showAdminToast } from './audio-alerts.js';
import { printerSettings, savePrinterSettings } from './thermal-printer.js';
import { renderAlertsCenterPanel, syncHeaderStoreOnlinePill } from './alerts-center.js';

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
    window.showToast(msg, type);
  } else {
    showAdminToast(msg, type);
  }
}

export async function bootstrapEnterpriseContext() {
  try {
    const [storesRes, paymentsRes, taxesRes, devicesRes, loyaltyRes] = await Promise.all([
      insforge.from('stores').select('*').order('created_at'),
      insforge.from('payment_types').select('*').order('sort_order'),
      insforge.from('taxes').select('*').order('name'),
      insforge.from('pos_devices').select('*').order('created_at'),
      insforge.from('loyalty_config').select('*').limit(1)
    ]);

    const stores = Array.isArray(storesRes.data) ? storesRes.data : [];
    posState.setStores(stores);

    let activeStoreId = posState.getActiveStoreId();
    if ((!activeStoreId || !stores.some(s => s.id === activeStoreId)) && stores.length > 0) {
      activeStoreId = stores[0].id;
      posState.setActiveStoreId(activeStoreId);
    }

    if (Array.isArray(paymentsRes.data)) posState.setPaymentTypes(paymentsRes.data);
    if (Array.isArray(taxesRes.data)) posState.setTaxes(taxesRes.data);
    if (Array.isArray(devicesRes.data)) posState.setPosDevices(devicesRes.data);
    if (Array.isArray(loyaltyRes.data) && loyaltyRes.data[0]) {
      const storeLoy = loyaltyRes.data.find(l => l.store_id === activeStoreId) || loyaltyRes.data[0];
      posState.setLoyaltyConfig(storeLoy);
    }

    if (activeStoreId) {
      await loadStoreSettingsForActiveStore(activeStoreId);
    }

    if ((stores.length > 0 || Array.isArray(paymentsRes.data)) && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('limra_cached_enterprise_context', JSON.stringify({
          stores: posState.getStores(),
          paymentTypes: posState.getPaymentTypes(),
          taxes: posState.getTaxes(),
          loyaltyConfig: posState.getLoyaltyConfig(),
          storeSettings: posState.getStoreSettings(),
          cachedAt: Date.now()
        }));
      } catch (e) {}
    } else if (stores.length === 0 && typeof localStorage !== 'undefined') {
      try {
        const cachedCtx = JSON.parse(localStorage.getItem('limra_cached_enterprise_context') || 'null');
        if (cachedCtx && typeof cachedCtx === 'object') {
          if (Array.isArray(cachedCtx.stores)) posState.setStores(cachedCtx.stores);
          if (Array.isArray(cachedCtx.paymentTypes)) posState.setPaymentTypes(cachedCtx.paymentTypes);
          if (Array.isArray(cachedCtx.taxes)) posState.setTaxes(cachedCtx.taxes);
          if (cachedCtx.loyaltyConfig) posState.setLoyaltyConfig(cachedCtx.loyaltyConfig);
          if (cachedCtx.storeSettings) posState.setStoreSettings(cachedCtx.storeSettings);
          activeStoreId = posState.getActiveStoreId() || cachedCtx.stores?.[0]?.id || activeStoreId;
        }
      } catch (e) {}
    }

    populateHeaderStoreSelect(posState.getStores() || stores, activeStoreId);
  } catch (err) {
    console.warn('[Enterprise Context Bootstrap Notice]:', err?.message || err);
    if (typeof localStorage !== 'undefined') {
      try {
        const cachedCtx = JSON.parse(localStorage.getItem('limra_cached_enterprise_context') || 'null');
        if (cachedCtx && typeof cachedCtx === 'object') {
          if (Array.isArray(cachedCtx.stores)) posState.setStores(cachedCtx.stores);
          if (Array.isArray(cachedCtx.paymentTypes)) posState.setPaymentTypes(cachedCtx.paymentTypes);
          if (Array.isArray(cachedCtx.taxes)) posState.setTaxes(cachedCtx.taxes);
          if (cachedCtx.loyaltyConfig) posState.setLoyaltyConfig(cachedCtx.loyaltyConfig);
          if (cachedCtx.storeSettings) posState.setStoreSettings(cachedCtx.storeSettings);
          populateHeaderStoreSelect(cachedCtx.stores || [], posState.getActiveStoreId());
        }
      } catch (e) {}
    }
  }
}

export async function loadStoreSettingsForActiveStore(storeId = null) {
  const rawSid = storeId || posState.getActiveStoreId();
  const sid = rawSid && rawSid !== 'all' ? rawSid : (posState.getStores()?.[0]?.id || null);
  if (!sid) return null;
  try {
    const { data } = await insforge.from('store_settings').select('*').eq('store_id', sid).maybeSingle();
    if (data) {
      posState.setStoreSettings(data);
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(`limra_cached_store_settings_${sid}`, JSON.stringify(data));
        }
      } catch (e) {}
      if (typeof document !== 'undefined') {
        if (typeof data.store_accepting_online_orders === 'boolean') {
          syncHeaderStoreOnlinePill(data.store_accepting_online_orders);
        }
      }
      savePrinterSettings({
        headerText: data.receipt_header || printerSettings.headerText,
        footerText: data.receipt_footer || printerSettings.footerText,
        receipt_language: data.receipt_language || 'en',
        show_customer_info: data.show_customer_info !== false,
        show_comments: data.show_comments !== false,
        printed_logo_url: data.printed_logo_url || '',
        emailed_logo_url: data.emailed_logo_url || '',
        bill_format: data.bill_format || '80mm',
        kitchen_printers_enabled: data.kitchen_printers_enabled !== false
      });
      return data;
    }
  } catch (err) {
    console.warn('[Store Settings Load Notice]:', err?.message || err);
  }
  if (!posState.getStoreSettings() && typeof localStorage !== 'undefined') {
    try {
      const cached = JSON.parse(localStorage.getItem(`limra_cached_store_settings_${sid}`) || 'null');
      if (cached && typeof cached === 'object') {
        posState.setStoreSettings(cached);
      }
    } catch (e) {}
  }
  return posState.getStoreSettings();
}

export function populateHeaderStoreSelect(storesList = null, activeId = null) {
  if (typeof document === 'undefined') return;
  const sel = document.getElementById('header-store-select');
  if (!sel) return;
  const stores = storesList || posState.getStores() || [];
  const activeStores = stores.filter((st) => st.is_active !== false);
  const current = activeId || posState.getActiveStoreId() || '';

  // Keep multi-store dropdown hidden for single-store operation; unhide only if >1 active stores
  const storeWrap = sel.closest('.ent-header-store-wrap') || document.querySelector('.ent-header-store-wrap');
  if (storeWrap) {
    const showMulti = activeStores.length > 1;
    storeWrap.classList.toggle('adm-hidden', !showMulti);
    storeWrap.setAttribute('aria-hidden', showMulti ? 'false' : 'true');
  }

  if (stores.length === 0) {
    sel.innerHTML = `<option value="">Main Branch - LIMRA</option>`;
    return;
  }
  sel.innerHTML = stores.map(st => `
    <option value="${escapeHtml(st.id)}" ${st.id === current ? 'selected' : ''}>${escapeHtml(st.name)}${st.city ? ` (${escapeHtml(st.city)})` : ''}</option>
  `).join('');
}

// ── ENTERPRISE SETTINGS ROUTER ────────────────────────────────────────
export async function renderEnterpriseSettingsPanel(subRoute = 'features') {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('panel-enterprise-settings');
  if (!host) return;

  const navItems = [
    ['features', 'Features'],
    ['alerts', 'Alerts & Watchdog'],
    ['billing', 'Billing & Subscriptions'],
    ['payments', 'Payment Types'],
    ['loyalty', 'Loyalty'],
    ['taxes', 'Taxes'],
    ['receipt', 'Receipt'],
    ['stores', 'Stores'],
    ['pos-devices', 'POS Devices']
  ];

  const subNavHtml = `
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
      ${navItems.map(([key, label]) => `
        <button class="adm-btn ${subRoute === key ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/settings/${key}')">${label}</button>
      `).join('')}
    </div>
  `;

  if (subRoute === 'alerts') {
    host.innerHTML = `${subNavHtml}<div id="ent-alerts-embed-root"></div>`;
    return renderAlertsCenterPanel(host.querySelector('#ent-alerts-embed-root'));
  }
  if (subRoute === 'billing') return renderBillingSettings(host, subNavHtml);
  if (subRoute === 'payments') return renderPaymentTypesSettings(host, subNavHtml);
  if (subRoute === 'loyalty') return renderLoyaltySettings(host, subNavHtml);
  if (subRoute === 'taxes') return renderTaxesSettings(host, subNavHtml);
  if (subRoute === 'receipt') return renderReceiptSettings(host, subNavHtml);
  if (subRoute === 'stores') return renderStoresSettings(host, subNavHtml);
  if (subRoute === 'pos-devices') return renderPosDevicesSettings(host, subNavHtml);
  return renderFeaturesSettings(host, subNavHtml);
}

// 1. FEATURES (9 LOYVERSE TOGGLES)
async function renderFeaturesSettings(host, subNavHtml) {
  const storeId = posState.getActiveStoreId();
  const s = (await loadStoreSettingsForActiveStore(storeId)) || {};
  const toggles = [
    ['shifts_enabled', 'Shifts & Cash Drawer Tracking', 'Require cash float open/close & Pay In / Pay Out logs', true],
    ['time_clock_enabled', 'Time Clock', 'Allow employees to Clock In / Clock Out with worked-hours tracking', true],
    ['open_tickets_enabled', 'Open Tickets (Running Table Orders)', 'Save, recall, transfer, and edit open dine-in tickets', true],
    ['kitchen_printers_enabled', 'Kitchen Printers & KOT Routing', 'Automatically print/route KOT tickets on order creation', true],
    ['customer_display_enabled', 'Customer Facing Display (CFD)', 'Mirror live cart & totals to secondary customer display', false],
    ['dining_options_enabled', 'Dining Options (Dine-in, Takeout, Delivery)', 'Prompt & tag order fulfillment channels at checkout', true],
    ['low_stock_alerts', 'Low Stock Notifications', 'Highlight inventory items below reorder threshold', true],
    ['negative_stock_alerts', 'Negative Stock Alerts', 'Warn or block when tracked item stock drops below zero', true],
    ['weight_barcodes_enabled', 'Weight-Embedded Barcodes', 'Parse EAN-13 scale barcodes starting with prefix 20–29', false]
  ];

  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header">
        <div>
          <h3 class="ent-card-title">System Features (${escapeHtml(posState.getStores().find(x => x.id === storeId)?.name || 'Active Store')})</h3>
          <p style="font-size:0.8rem;color:var(--adm-muted);margin:2px 0 0;">Toggle POS capabilities per store.</p>
        </div>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-save-features-btn">Save Feature Settings</button>
      </div>
      <div class="ent-card-body">
        ${toggles.map(([key, title, desc, def]) => {
          const checked = typeof s[key] === 'boolean' ? s[key] : def;
          return `
            <label style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid var(--adm-border);gap:14px;cursor:pointer;">
              <div>
                <div style="font-weight:700;font-size:0.9rem;">${title}</div>
                <div style="font-size:0.78rem;color:var(--adm-muted);">${desc}</div>
              </div>
              <input type="checkbox" class="ent-feat-chk" data-key="${key}" ${checked ? 'checked' : ''} style="width:18px;height:18px;" />
            </label>
          `;
        }).join('')}
      </div>
    </div>
  `;

  document.getElementById('ent-save-features-btn')?.addEventListener('click', async () => {
    const payload = { store_id: storeId, updated_at: new Date().toISOString() };
    host.querySelectorAll('.ent-feat-chk').forEach(chk => {
      payload[chk.dataset.key] = chk.checked;
    });
    try {
      const { data, error } = await insforge.from('store_settings').upsert(payload, { onConflict: 'store_id' }).select().single();
      if (error) throw error;
      posState.setStoreSettings(data || payload);
      savePrinterSettings({ kitchen_printers_enabled: payload.kitchen_printers_enabled });
      notify('Feature toggles saved.', 'success');
    } catch (err) {
      notify(err?.message || 'Failed to save features.', 'error');
    }
  });
}

// 2. BILLING & SUBSCRIPTIONS PLACEHOLDER
async function renderBillingSettings(host, subNavHtml) {
  const stores = posState.getStores() || [];
  const devices = posState.getPosDevices() || [];
  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header"><h3 class="ent-card-title">Billing & Subscriptions</h3></div>
      <div class="ent-card-body">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-bottom:18px;">
          <div class="ent-card" style="margin:0;padding:14px;"><div style="font-size:0.78rem;color:var(--adm-muted);">Current Tier</div><div style="font-size:1.15rem;font-weight:800;color:#10b981;">Self-Hosted Enterprise</div></div>
          <div class="ent-card" style="margin:0;padding:14px;"><div style="font-size:0.78rem;color:var(--adm-muted);">Active Stores</div><div style="font-size:1.15rem;font-weight:800;">${stores.filter(s => s.is_active !== false).length} / ${stores.length}</div></div>
          <div class="ent-card" style="margin:0;padding:14px;"><div style="font-size:0.78rem;color:var(--adm-muted);">POS Terminals</div><div style="font-size:1.15rem;font-weight:800;">${devices.length}</div></div>
        </div>
        <p style="font-size:0.86rem;color:var(--adm-muted);margin-bottom:12px;">Your LIMRA Restaurant POS runs on your dedicated Supabase infrastructure with unlimited items, staff PINs, and multi-store support. Subscription add-on billing & invoice history will appear here if commercial SaaS licensing is enabled.</p>
        <button class="adm-btn adm-btn-outline adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/settings/stores')">Manage Stores & Terminals →</button>
      </div>
    </div>
  `;
}

// 3. PAYMENT TYPES
async function renderPaymentTypesSettings(host, subNavHtml) {
  const { data } = await insforge.from('payment_types').select('*').order('sort_order');
  const rows = Array.isArray(data) ? data : [];
  posState.setPaymentTypes(rows);
  const stores = posState.getStores() || [];

  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Payment Types (${rows.length})</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-payment-btn">+ ADD PAYMENT TYPE</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Name</th><th>Code</th><th>Type</th><th>Stores</th><th>Status</th><th style="text-align:right;">Actions</th></tr></thead>
          <tbody>
            ${rows.map(p => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(p.name)} ${p.is_default ? '<span class="adm-badge adm-badge-secondary">Default</span>' : ''}</td>
                <td><code>${escapeHtml(p.code)}</code></td>
                <td>${escapeHtml(p.type)}</td>
                <td style="font-size:0.8rem;">${!p.store_ids || p.store_ids.length === 0 ? 'All Stores' : `${p.store_ids.length} store(s)`}</td>
                <td><span class="adm-badge ${p.active ? 'adm-badge-success' : 'adm-badge-secondary'}">${p.active ? 'Active' : 'Disabled'}</span></td>
                <td style="text-align:right;">
                  <button class="adm-btn adm-btn-outline adm-btn-sm ent-edit-pay-btn" data-id="${escapeHtml(p.id)}">Edit</button>
                  ${!p.is_default ? `<button class="adm-btn adm-btn-danger adm-btn-sm ent-del-pay-btn" data-id="${escapeHtml(p.id)}">Delete</button>` : ''}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const openModal = (item = null) => {
    const modal = document.getElementById('ent-generic-modal');
    document.getElementById('ent-generic-modal-title').textContent = item ? `Edit Payment Type: ${item.name}` : 'Add Payment Type';
    document.getElementById('ent-generic-modal-body').innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div><label class="adm-label">Display Name *</label><input id="pay-f-name" class="adm-input" value="${escapeHtml(item?.name || '')}" placeholder="e.g. Swiggy / Zomato / Paytm" /></div>
        <div><label class="adm-label">Unique Code *</label><input id="pay-f-code" class="adm-input" value="${escapeHtml(item?.code || '')}" placeholder="e.g. swiggy_online" /></div>
        <div><label class="adm-label">Category Type</label>
          <select id="pay-f-type" class="adm-input">
            ${['cash', 'card', 'upi', 'online', 'pay_later', 'other'].map(t => `<option value="${t}" ${item?.type === t ? 'selected' : ''}>${t.toUpperCase()}</option>`).join('')}
          </select>
        </div>
        <div><label class="adm-label">Sort Order</label><input id="pay-f-sort" type="number" class="adm-input" value="${item?.sort_order ?? 10}" /></div>
        <div style="grid-column:span 2;">
          <label class="adm-label">Mapped Stores (leave all unchecked for All Stores)</label>
          <div style="display:flex;gap:12px;flex-wrap:wrap;">
            ${stores.map(st => `<label><input type="checkbox" class="pay-store-chk" value="${escapeHtml(st.id)}" ${(item?.store_ids || []).includes(st.id) ? 'checked' : ''} /> ${escapeHtml(st.name)}</label>`).join('')}
          </div>
        </div>
        <div style="grid-column:span 2;"><label><input type="checkbox" id="pay-f-active" ${item?.active !== false ? 'checked' : ''} /> Active at POS Checkout</label></div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
        <button class="adm-btn adm-btn-outline" id="pay-f-cancel">Cancel</button>
        <button class="adm-btn adm-btn-primary" id="pay-f-save">Save Payment Type</button>
      </div>
    `;
    modal.style.display = 'flex';
    document.getElementById('pay-f-cancel').onclick = () => { modal.style.display = 'none'; };
    document.getElementById('ent-generic-modal-close').onclick = () => { modal.style.display = 'none'; };
    document.getElementById('pay-f-save').onclick = async () => {
      const name = document.getElementById('pay-f-name').value.trim();
      const code = document.getElementById('pay-f-code').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const storeIds = Array.from(document.querySelectorAll('.pay-store-chk:checked')).map(c => c.value);
      if (!name || !code) return notify('Name and code required.', 'warning');
      const payload = {
        name, code,
        type: document.getElementById('pay-f-type').value,
        sort_order: Number(document.getElementById('pay-f-sort').value) || 0,
        store_ids: storeIds,
        active: document.getElementById('pay-f-active').checked
      };
      const q = item ? insforge.from('payment_types').update(payload).eq('id', item.id) : insforge.from('payment_types').insert(payload);
      const { error } = await q;
      if (error) return notify(error.message, 'error');
      modal.style.display = 'none';
      notify('Payment type saved.', 'success');
      await renderPaymentTypesSettings(host, subNavHtml);
    };
  };

  document.getElementById('ent-add-payment-btn')?.addEventListener('click', () => openModal(null));
  host.querySelectorAll('.ent-edit-pay-btn').forEach(b => b.addEventListener('click', () => openModal(rows.find(x => x.id === b.dataset.id))));
  host.querySelectorAll('.ent-del-pay-btn').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete payment type?')) return;
    await insforge.from('payment_types').delete().eq('id', b.dataset.id);
    await renderPaymentTypesSettings(host, subNavHtml);
  }));
}

// 4. LOYALTY
async function renderLoyaltySettings(host, subNavHtml) {
  const storeId = posState.getActiveStoreId();
  const validStoreId = storeId && storeId !== 'all' ? storeId : null;
  const { data } = await insforge.from('loyalty_config').select('*');
  const rows = Array.isArray(data) ? data : [];
  const cfg = (validStoreId && rows.find(r => r.store_id === validStoreId))
    || rows[0]
    || posState.getLoyaltyConfig()
    || { active: true, earn_percentage: 1.0, point_value_inr: 1.0 };
  posState.setLoyaltyConfig(cfg);

  const earnPct = cfg.earn_percentage ?? cfg.points_percentage ?? 1.0;
  const pointVal = cfg.point_value_inr ?? cfg.redeem_value_per_point ?? 1.0;
  const isActive = cfg.active !== undefined ? Boolean(cfg.active) : Boolean(cfg.enabled);

  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Customer Loyalty Program</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-save-loyalty-btn">Save Loyalty Config</button>
      </div>
      <div class="ent-card-body" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;">
        <div style="grid-column:1 / -1;">
          <label style="display:flex;align-items:center;gap:10px;font-weight:700;cursor:pointer;">
            <input type="checkbox" id="loy-enabled" ${isActive ? 'checked' : ''} style="width:18px;height:18px;" /> Enable Customer Loyalty Points
          </label>
        </div>
        <div><label class="adm-label">Points Earning % of Spend</label><input id="loy-pct" type="number" step="0.1" min="0" class="adm-input" value="${earnPct}" /></div>
        <div><label class="adm-label">Currency Value Per Point (₹)</label><input id="loy-val" type="number" step="0.01" min="0.01" class="adm-input" value="${pointVal}" /></div>
      </div>
    </div>
  `;

  document.getElementById('ent-save-loyalty-btn')?.addEventListener('click', async () => {
    const payload = {
      store_id: validStoreId || cfg.store_id || null,
      active: document.getElementById('loy-enabled').checked,
      earn_percentage: Math.max(0, Number(document.getElementById('loy-pct').value) || 0),
      point_value_inr: Math.max(0.01, Number(document.getElementById('loy-val').value) || 1),
      updated_at: new Date().toISOString()
    };
    const isStoreSpecificMatch = validStoreId ? cfg.store_id === validStoreId : Boolean(cfg.id);
    const q = (cfg.id && isStoreSpecificMatch)
      ? insforge.from('loyalty_config').update(payload).eq('id', cfg.id).select().single()
      : insforge.from('loyalty_config').insert(payload).select().single();
    const { data: saved, error } = await q;
    if (error) return notify(error.message, 'error');
    posState.setLoyaltyConfig(saved);
    notify('Loyalty settings updated.', 'success');
  });
}

// 5. TAXES
async function renderTaxesSettings(host, subNavHtml) {
  const { data } = await insforge.from('taxes').select('*').order('name');
  const rows = Array.isArray(data) ? data : [];
  posState.setTaxes(rows);

  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Tax Rates (${rows.length})</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-tax-btn">+ ADD TAX</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Tax Name</th><th>Rate %</th><th>Type</th><th>Scope</th><th>Status</th><th style="text-align:right;">Actions</th></tr></thead>
          <tbody>
            ${rows.map(t => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(t.name)}</td>
                <td>${Number(t.rate).toFixed(2)}%</td>
                <td><span class="adm-badge adm-badge-info">${t.tax_type === 'included' ? 'Included in Price' : 'Added to Price'}</span></td>
                <td>${t.apply_to_all ? 'All Items' : 'Mapped Items'}</td>
                <td><span class="adm-badge ${t.active ? 'adm-badge-success' : 'adm-badge-secondary'}">${t.active ? 'Active' : 'Inactive'}</span></td>
                <td style="text-align:right;">
                  <button class="adm-btn adm-btn-outline adm-btn-sm ent-edit-tax-btn" data-id="${escapeHtml(t.id)}">Edit</button>
                  <button class="adm-btn adm-btn-danger adm-btn-sm ent-del-tax-btn" data-id="${escapeHtml(t.id)}">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const openModal = (tax = null) => {
    const modal = document.getElementById('ent-generic-modal');
    document.getElementById('ent-generic-modal-title').textContent = tax ? `Edit Tax: ${tax.name}` : 'Create Tax';
    document.getElementById('ent-generic-modal-body').innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div><label class="adm-label">Tax Name *</label><input id="tax-f-name" class="adm-input" value="${escapeHtml(tax?.name || '')}" placeholder="e.g. Restaurant GST 5%" /></div>
        <div><label class="adm-label">Rate (%)</label><input id="tax-f-rate" type="number" step="0.01" class="adm-input" value="${tax?.rate ?? 5}" /></div>
        <div><label class="adm-label">Tax Type</label>
          <select id="tax-f-type" class="adm-input">
            <option value="added" ${tax?.tax_type !== 'included' ? 'selected' : ''}>Added to Price</option>
            <option value="included" ${tax?.tax_type === 'included' ? 'selected' : ''}>Included in Price</option>
          </select>
        </div>
        <div style="display:flex;align-items:end;gap:14px;padding-bottom:6px;">
          <label><input type="checkbox" id="tax-f-all" ${tax?.apply_to_all !== false ? 'checked' : ''} /> Apply to all items</label>
          <label><input type="checkbox" id="tax-f-active" ${tax?.active !== false ? 'checked' : ''} /> Active</label>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
        <button class="adm-btn adm-btn-outline" id="tax-f-cancel">Cancel</button>
        <button class="adm-btn adm-btn-primary" id="tax-f-save">Save Tax</button>
      </div>
    `;
    modal.style.display = 'flex';
    document.getElementById('tax-f-cancel').onclick = () => { modal.style.display = 'none'; };
    document.getElementById('ent-generic-modal-close').onclick = () => { modal.style.display = 'none'; };
    document.getElementById('tax-f-save').onclick = async () => {
      const name = document.getElementById('tax-f-name').value.trim();
      if (!name) return notify('Tax name required.', 'warning');
      const payload = {
        name,
        rate: Number(document.getElementById('tax-f-rate').value) || 0,
        tax_type: document.getElementById('tax-f-type').value,
        apply_to_all: document.getElementById('tax-f-all').checked,
        active: document.getElementById('tax-f-active').checked
      };
      const q = tax ? insforge.from('taxes').update(payload).eq('id', tax.id) : insforge.from('taxes').insert(payload);
      const { error } = await q;
      if (error) return notify(error.message, 'error');
      modal.style.display = 'none';
      notify('Tax saved.', 'success');
      await renderTaxesSettings(host, subNavHtml);
    };
  };

  document.getElementById('ent-add-tax-btn')?.addEventListener('click', () => openModal(null));
  host.querySelectorAll('.ent-edit-tax-btn').forEach(b => b.addEventListener('click', () => openModal(rows.find(x => x.id === b.dataset.id))));
  host.querySelectorAll('.ent-del-tax-btn').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Delete tax rule?')) return;
    await insforge.from('taxes').delete().eq('id', b.dataset.id);
    await renderTaxesSettings(host, subNavHtml);
  }));
}

// 6. RECEIPT CUSTOMIZATION
async function renderReceiptSettings(host, subNavHtml) {
  const storeId = posState.getActiveStoreId();
  const s = (await loadStoreSettingsForActiveStore(storeId)) || {};
  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Receipt Layout & Localization</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-save-receipt-btn">Save Receipt Settings</button>
      </div>
      <div class="ent-card-body" style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
        <div><label class="adm-label">Printed Receipt Logo URL</label><input id="rec-f-plogo" class="adm-input" value="${escapeHtml(s.printed_logo_url || '')}" placeholder="https://..." /></div>
        <div><label class="adm-label">Emailed Receipt Logo URL</label><input id="rec-f-elogo" class="adm-input" value="${escapeHtml(s.emailed_logo_url || '')}" placeholder="https://..." /></div>
        <div><label class="adm-label">Receipt Header (max 500 chars)</label><textarea id="rec-f-header" maxlength="500" rows="3" class="adm-input">${escapeHtml(s.receipt_header || printerSettings.headerText || '')}</textarea></div>
        <div><label class="adm-label">Receipt Footer (max 500 chars)</label><textarea id="rec-f-footer" maxlength="500" rows="3" class="adm-input">${escapeHtml(s.receipt_footer || printerSettings.footerText || '')}</textarea></div>
        <div><label class="adm-label">Receipt Language</label>
          <select id="rec-f-lang" class="adm-input">
            <option value="en" ${s.receipt_language !== 'bn' ? 'selected' : ''}>English (en)</option>
            <option value="bn" ${s.receipt_language === 'bn' ? 'selected' : ''}>Bengali / বাংলা (bn)</option>
          </select>
        </div>
        <div><label class="adm-label">Bill Print Format</label>
          <select id="rec-f-format" class="adm-input">
            <option value="80mm" ${s.bill_format === '80mm' || !s.bill_format ? 'selected' : ''}>80mm Thermal Roll</option>
            <option value="58mm" ${s.bill_format === '58mm' ? 'selected' : ''}>58mm Compact Thermal</option>
            <option value="A4" ${s.bill_format === 'A4' ? 'selected' : ''}>A4 Tax Invoice</option>
          </select>
        </div>
        <div style="grid-column:span 2;display:flex;gap:20px;flex-wrap:wrap;">
          <label><input type="checkbox" id="rec-f-cust" ${s.show_customer_info !== false ? 'checked' : ''} /> Show customer info on receipt</label>
          <label><input type="checkbox" id="rec-f-comm" ${s.show_comments !== false ? 'checked' : ''} /> Show order notes & comments</label>
        </div>
      </div>
    </div>
  `;

  document.getElementById('ent-save-receipt-btn')?.addEventListener('click', async () => {
    const payload = {
      store_id: storeId,
      printed_logo_url: document.getElementById('rec-f-plogo').value.trim() || null,
      emailed_logo_url: document.getElementById('rec-f-elogo').value.trim() || null,
      receipt_header: document.getElementById('rec-f-header').value.trim().slice(0, 500),
      receipt_footer: document.getElementById('rec-f-footer').value.trim().slice(0, 500),
      receipt_language: document.getElementById('rec-f-lang').value,
      bill_format: document.getElementById('rec-f-format').value,
      show_customer_info: document.getElementById('rec-f-cust').checked,
      show_comments: document.getElementById('rec-f-comm').checked,
      updated_at: new Date().toISOString()
    };
    const { data, error } = await insforge.from('store_settings').upsert(payload, { onConflict: 'store_id' }).select().single();
    if (error) return notify(error.message, 'error');
    posState.setStoreSettings(data || payload);
    savePrinterSettings({
      headerText: payload.receipt_header,
      footerText: payload.receipt_footer,
      receipt_language: payload.receipt_language,
      show_customer_info: payload.show_customer_info,
      show_comments: payload.show_comments,
      printed_logo_url: payload.printed_logo_url || '',
      emailed_logo_url: payload.emailed_logo_url || '',
      bill_format: payload.bill_format,
      paperWidth: payload.bill_format === '58mm' ? '58mm' : '80mm'
    });
    notify('Receipt customization saved.', 'success');
  });
}

// 7. STORES (MULTI-STORE MANAGEMENT)
async function renderStoresSettings(host, subNavHtml) {
  const { data } = await insforge.from('stores').select('*').order('created_at');
  const rows = Array.isArray(data) ? data : [];
  posState.setStores(rows);
  populateHeaderStoreSelect(rows);

  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Stores & Branches (${rows.length})</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-store-btn">+ ADD STORE</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Store Name</th><th>City / State</th><th>Phone</th><th>GSTIN / FSSAI</th><th>Status</th><th style="text-align:right;">Actions</th></tr></thead>
          <tbody>
            ${rows.map(st => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(st.name)}</td>
                <td>${escapeHtml([st.city, st.state, st.postal_code].filter(Boolean).join(', ') || st.address || '—')}</td>
                <td>${escapeHtml(st.phone || '—')}</td>
                <td style="font-size:0.78rem;">${escapeHtml(st.gstin || '—')} / ${escapeHtml(st.fssai || '—')}</td>
                <td><span class="adm-badge ${st.is_active !== false ? 'adm-badge-success' : 'adm-badge-secondary'}">${st.is_active !== false ? 'Active' : 'Inactive'}</span></td>
                <td style="text-align:right;">
                  <button class="adm-btn adm-btn-outline adm-btn-sm ent-edit-store-btn" data-id="${escapeHtml(st.id)}">Edit</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const openModal = (st = null) => {
    const modal = document.getElementById('ent-generic-modal');
    document.getElementById('ent-generic-modal-title').textContent = st ? `Edit Store: ${st.name}` : 'Add Store';
    document.getElementById('ent-generic-modal-body').innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div style="grid-column:span 2;"><label class="adm-label">Store Name *</label><input id="st-f-name" class="adm-input" value="${escapeHtml(st?.name || '')}" /></div>
        <div style="grid-column:span 2;"><label class="adm-label">Address</label><input id="st-f-addr" class="adm-input" value="${escapeHtml(st?.address || '')}" /></div>
        <div><label class="adm-label">City</label><input id="st-f-city" class="adm-input" value="${escapeHtml(st?.city || '')}" /></div>
        <div><label class="adm-label">State</label><input id="st-f-state" class="adm-input" value="${escapeHtml(st?.state || '')}" /></div>
        <div><label class="adm-label">Postal Code</label><input id="st-f-zip" class="adm-input" value="${escapeHtml(st?.postal_code || '')}" /></div>
        <div><label class="adm-label">Country</label><input id="st-f-country" class="adm-input" value="${escapeHtml(st?.country || 'India')}" /></div>
        <div><label class="adm-label">Phone</label><input id="st-f-phone" class="adm-input" value="${escapeHtml(st?.phone || '')}" /></div>
        <div><label class="adm-label">GSTIN</label><input id="st-f-gstin" class="adm-input" value="${escapeHtml(st?.gstin || '')}" /></div>
        <div><label class="adm-label">FSSAI License</label><input id="st-f-fssai" class="adm-input" value="${escapeHtml(st?.fssai || '')}" /></div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
        <button class="adm-btn adm-btn-outline" id="st-f-cancel">Cancel</button>
        <button class="adm-btn adm-btn-primary" id="st-f-save">Save Store</button>
      </div>
    `;
    modal.style.display = 'flex';
    document.getElementById('st-f-cancel').onclick = () => { modal.style.display = 'none'; };
    document.getElementById('ent-generic-modal-close').onclick = () => { modal.style.display = 'none'; };
    document.getElementById('st-f-save').onclick = async () => {
      const name = document.getElementById('st-f-name').value.trim();
      if (!name) return notify('Store name is required.', 'warning');
      const payload = {
        name,
        address: document.getElementById('st-f-addr').value.trim() || null,
        city: document.getElementById('st-f-city').value.trim() || null,
        state: document.getElementById('st-f-state').value.trim() || null,
        postal_code: document.getElementById('st-f-zip').value.trim() || null,
        country: document.getElementById('st-f-country').value.trim() || 'India',
        phone: document.getElementById('st-f-phone').value.trim() || null,
        gstin: document.getElementById('st-f-gstin').value.trim() || null,
        fssai: document.getElementById('st-f-fssai').value.trim() || null,
        is_active: true
      };
      const q = st ? insforge.from('stores').update(payload).eq('id', st.id) : insforge.from('stores').insert(payload);
      const { error } = await q;
      if (error) return notify(error.message, 'error');
      modal.style.display = 'none';
      notify('Store saved.', 'success');
      await renderStoresSettings(host, subNavHtml);
    };
  };

  document.getElementById('ent-add-store-btn')?.addEventListener('click', () => openModal(null));
  host.querySelectorAll('.ent-edit-store-btn').forEach(b => b.addEventListener('click', () => openModal(rows.find(x => x.id === b.dataset.id))));
}

// 8. POS DEVICES
async function renderPosDevicesSettings(host, subNavHtml) {
  const { data } = await insforge.from('pos_devices').select('*').order('created_at');
  const rows = Array.isArray(data) ? data : [];
  posState.setPosDevices(rows);
  const stores = posState.getStores() || [];
  const boundId = typeof localStorage !== 'undefined' ? localStorage.getItem('limra_pos_device_id') : null;

  host.innerHTML = `
    ${subNavHtml}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Connected POS Devices (${rows.length})</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-device-btn">+ ADD POS DEVICE</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Device Name</th><th>Store</th><th>Activation Code</th><th>Status</th><th>Last Seen</th><th style="text-align:right;">Actions</th></tr></thead>
          <tbody>
            ${rows.length === 0 ? `<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--adm-muted);">No POS terminals registered yet.</td></tr>` : rows.map(d => {
              const st = stores.find(s => s.id === d.store_id);
              const isThisBrowser = boundId && boundId === d.id;
              return `
                <tr>
                  <td style="font-weight:700;">${escapeHtml(d.device_name)} ${isThisBrowser ? '<span class="adm-badge adm-badge-info">This Terminal</span>' : ''}</td>
                  <td>${escapeHtml(st?.name || 'Default Store')}</td>
                  <td><code>${escapeHtml(d.activation_code)}</code></td>
                  <td><span class="adm-badge ${d.is_activated ? 'adm-badge-success' : 'adm-badge-secondary'}">${d.is_activated ? 'Activated' : 'Pending'}</span></td>
                  <td style="font-size:0.8rem;">${d.last_seen_at ? new Date(d.last_seen_at).toLocaleString() : 'Never'}</td>
                  <td style="text-align:right;">
                    <button class="adm-btn adm-btn-outline adm-btn-sm ent-bind-dev-btn" data-id="${escapeHtml(d.id)}">Activate Here</button>
                    <button class="adm-btn adm-btn-danger adm-btn-sm ent-del-dev-btn" data-id="${escapeHtml(d.id)}">Remove</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('ent-add-device-btn')?.addEventListener('click', async () => {
    const name = prompt('Enter POS Terminal Name (e.g. Counter 1 - Main Cash):');
    if (!name) return;
    const code = 'LIMRA-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const { error } = await insforge.from('pos_devices').insert({
      store_id: posState.getActiveStoreId() || stores[0]?.id || null,
      device_name: name.trim(),
      activation_code: code,
      is_activated: false
    });
    if (error) return notify(error.message, 'error');
    notify(`Device created (Code: ${code})`, 'success');
    await renderPosDevicesSettings(host, subNavHtml);
  });

  host.querySelectorAll('.ent-bind-dev-btn').forEach(b => b.addEventListener('click', async () => {
    await insforge.from('pos_devices').update({ is_activated: true, last_seen_at: new Date().toISOString() }).eq('id', b.dataset.id);
    try { localStorage.setItem('limra_pos_device_id', b.dataset.id); } catch (e) {}
    notify('Terminal activated & bound to this browser.', 'success');
    await renderPosDevicesSettings(host, subNavHtml);
  }));

  host.querySelectorAll('.ent-del-dev-btn').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('Remove POS device?')) return;
    await insforge.from('pos_devices').delete().eq('id', b.dataset.id);
    await renderPosDevicesSettings(host, subNavHtml);
  }));
}

// ── INTEGRATIONS (#/integrations/apps & #/integrations/tokens) ────────
export async function renderEnterpriseIntegrationsPanel(subRoute = 'apps') {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('panel-enterprise-integrations');
  if (!host) return;

  const tabs = `
    <div style="display:flex;gap:8px;margin-bottom:16px;">
      <button class="adm-btn ${subRoute === 'apps' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/integrations/apps')">Apps Marketplace</button>
      <button class="adm-btn ${subRoute === 'tokens' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/integrations/tokens')">Access Tokens</button>
    </div>
  `;

  if (subRoute === 'tokens') {
    const { data } = await insforge.from('api_tokens').select('*').order('created_at', { ascending: false });
    const rows = Array.isArray(data) ? data : [];
    host.innerHTML = `
      ${tabs}
      <div class="ent-card">
        <div class="ent-card-header">
          <h3 class="ent-card-title">API Access Tokens</h3>
          <button class="adm-btn adm-btn-primary adm-btn-sm" id="ent-add-token-btn">+ Generate Access Token</button>
        </div>
        <div class="ent-card-body" style="padding:0;overflow-x:auto;">
          <table class="adm-table" style="width:100%;">
            <thead><tr><th>Name</th><th>Prefix</th><th>Scopes</th><th>Status</th><th>Created</th><th style="text-align:right;">Action</th></tr></thead>
            <tbody>
              ${rows.length === 0 ? `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--adm-muted);">No API tokens created yet.</td></tr>` : rows.map(t => {
                const isActive = t.revoked !== true;
                return `
                <tr>
                  <td style="font-weight:700;">${escapeHtml(t.name)}</td>
                  <td><code>${escapeHtml(t.token_prefix)}...</code></td>
                  <td>${(t.scopes || []).join(', ')}</td>
                  <td><span class="adm-badge ${isActive ? 'adm-badge-success' : 'adm-badge-danger'}">${isActive ? 'Active' : 'Revoked'}</span></td>
                  <td style="font-size:0.8rem;">${new Date(t.created_at).toLocaleDateString()}</td>
                  <td style="text-align:right;">
                    ${isActive ? `<button class="adm-btn adm-btn-danger adm-btn-sm ent-revoke-tok-btn" data-id="${escapeHtml(t.id)}">Revoke</button>` : '—'}
                  </td>
                </tr>
              `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('ent-add-token-btn')?.addEventListener('click', async () => {
      const name = prompt('Token label (e.g. Zomato Menu Sync):');
      if (!name) return;
      const raw = 'limra_live_' + Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
      const prefix = raw.slice(0, 16);
      const digestBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      const hashHex = Array.from(new Uint8Array(digestBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
      const u = posState.getCurrentUser();
      const createdBy = (u?.staff_id && /^[0-9a-f-]{36}$/i.test(String(u.staff_id))) ? u.staff_id : null;
      const { error } = await insforge.from('api_tokens').insert({
        name: name.trim(),
        token_hash: hashHex,
        token_prefix: prefix,
        scopes: ['read:orders', 'read:items', 'write:inventory'],
        revoked: false,
        created_by: createdBy
      });
      if (error) return notify(error.message, 'error');
      prompt('Copy your new API token now (shown once):', raw);
      await renderEnterpriseIntegrationsPanel('tokens');
    });

    host.querySelectorAll('.ent-revoke-tok-btn').forEach(b => b.addEventListener('click', async () => {
      await insforge.from('api_tokens').update({ revoked: true }).eq('id', b.dataset.id);
      notify('Token revoked.', 'info');
      await renderEnterpriseIntegrationsPanel('tokens');
    }));
    return;
  }

  const apps = [
    { name: 'Google Sheets Two-Way Sync', status: 'Connected', desc: 'Sync daily orders, menu catalog, and CRM customer ledgers.' },
    { name: 'WhatsApp Business Alerts', status: 'Available', desc: 'Send automated order confirmations and bill receipts to customers.' },
    { name: 'Swiggy / Zomato Aggregator', status: 'Ready via Token', desc: 'Push webhook orders & custom payment tags via Access Tokens.' },
    { name: 'Tally / GST Export Bridge', status: 'Connected', desc: 'Export GSTR-1 / B2C tax summaries in one click.' }
  ];
  host.innerHTML = `
    ${tabs}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;">
      ${apps.map(a => `
        <div class="ent-card" style="margin:0;">
          <div class="ent-card-body">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <strong style="font-size:0.95rem;">${a.name}</strong>
              <span class="adm-badge ${a.status === 'Connected' ? 'adm-badge-success' : 'adm-badge-info'}">${a.status}</span>
            </div>
            <p style="font-size:0.82rem;color:var(--adm-muted);margin:0;">${a.desc}</p>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

// ── HELP CENTER (#/help/center | community | chat) ────────────────────
export function renderEnterpriseHelpPanel(subRoute = 'center') {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('panel-enterprise-help');
  if (!host) return;
  const titleMap = { center: 'Help Center & POS Guides', community: 'LIMRA Merchant Community', chat: 'Live Support Desk' };
  host.innerHTML = `
    <div style="display:flex;gap:8px;margin-bottom:16px;">
      <button class="adm-btn ${subRoute === 'center' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/help/center')">Help Center</button>
      <button class="adm-btn ${subRoute === 'community' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/help/community')">Community</button>
      <button class="adm-btn ${subRoute === 'chat' ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/help/chat')">Live Chat</button>
    </div>
    <div class="ent-card">
      <div class="ent-card-header"><h3 class="ent-card-title">${titleMap[subRoute] || 'Help & Documentation'}</h3></div>
      <div class="ent-card-body">
        <p style="font-size:0.9rem;color:var(--adm-muted);">Quick Keyboard Shortcuts & Operational Guides:</p>
        <ul style="font-size:0.85rem;line-height:1.7;">
          <li><strong>Cash Shifts:</strong> Open cash float via Header "Shift" pill before billing; track Pay In / Pay Out and print Z-Report on close.</li>
          <li><strong>PIN Switcher:</strong> Click Operator PIN in top bar to swap cashiers or authorize refunds/discounts with a Manager PIN.</li>
          <li><strong>Customer Display:</strong> Open Customer Facing Display (CFD) in a second monitor/tablet tab synced in real time.</li>
        </ul>
        <button class="adm-btn adm-btn-outline adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/customer-display')">Open Customer Facing Display Preview →</button>
      </div>
    </div>
  `;
}

// ── CUSTOMER FACING DISPLAY (#/customer-display) ──────────────────────
let cfdChannel = null;
export function broadcastCustomerDisplayCart(cartItems = [], totals = {}) {
  const payload = {
    updatedAt: Date.now(),
    items: cartItems,
    totals,
    storeName: posState.getStores().find(s => s.id === posState.getActiveStoreId())?.name || 'LIMRA Restaurant'
  };
  try {
    localStorage.setItem('limra_cfd_live_state', JSON.stringify(payload));
    if (typeof BroadcastChannel !== 'undefined') {
      if (!cfdChannel) cfdChannel = new BroadcastChannel('limra_customer_display');
      cfdChannel.postMessage(payload);
    }
  } catch (e) {}
}

export function renderCustomerDisplayPanel() {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('panel-customer-display');
  if (!host) return;

  const paint = (payload) => {
    const items = payload?.items || [];
    const t = payload?.totals || {};
    host.innerHTML = `
      <div class="ent-card" style="background:linear-gradient(135deg,#0f172a,#1e293b);color:#f8fafc;">
        <div class="ent-card-header" style="border-color:rgba(255,255,255,0.12);">
          <div>
            <h2 style="margin:0;color:#fbbf24;">${escapeHtml(payload?.storeName || 'LIMRA Restaurant')}</h2>
            <div style="font-size:0.82rem;color:#94a3b8;">Customer Facing Display (Live Order Screen)</div>
          </div>
          <span class="adm-badge adm-badge-success">Live Sync</span>
        </div>
        <div class="ent-card-body">
          ${items.length === 0 ? `<div style="text-align:center;padding:48px 16px;font-size:1.15rem;color:#94a3b8;">Welcome! Your items will appear here as they are scanned or added.</div>` : `
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:20px;">
              ${items.map(i => `
                <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.08);">
                  <span>${i.qty} x ${escapeHtml(i.name)}${i.variant_name ? ` (${escapeHtml(i.variant_name)})` : ''}</span>
                  <strong>${fmtMoney((Number(i.price) || 0) * (Number(i.qty) || 1))}</strong>
                </div>
              `).join('')}
            </div>
            <div style="border-top:2px solid rgba(255,255,255,0.2);padding-top:12px;display:flex;justify-content:space-between;font-size:1.4rem;font-weight:800;color:#fbbf24;">
              <span>Total Payable</span>
              <span>${fmtMoney(t.grandTotal ?? t.total ?? 0)}</span>
            </div>
          `}
        </div>
      </div>
    `;
  };

  let initial = null;
  try { initial = JSON.parse(localStorage.getItem('limra_cfd_live_state') || 'null'); } catch (e) {}
  paint(initial);

  if (typeof BroadcastChannel !== 'undefined') {
    if (!cfdChannel) cfdChannel = new BroadcastChannel('limra_customer_display');
    cfdChannel.onmessage = (e) => paint(e.data);
  }
}
