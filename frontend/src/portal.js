/**
 * =============================================================================
 * LIMRA UNIFIED STAFF PORTALS ENTRY
 *   /cashier    Dedicated Cashier Counter POS + Toggle-Gated Sections
 *   /waiter     Dedicated Waiter Floor Service (Tables 1–19, KOT, Alerts, Bill, Transfer)
 *   /delivery   Dedicated In-House Delivery Partner (Auto-routed, Maps, COD/UPI QR, Handover)
 *   /kitchen    Kitchen Display Queue + Out-of-Stock Quick Toggle
 *   /stock-user Stock & Data Operator Shortcuts
 *
 * Includes branded inline role login gate (`renderPortalLoginGate`) + Role Mismatch UI.
 * Strict Role Isolation: staff portals never expose Admin login or cross-role links.
 * =============================================================================
 */
import './portals/portal-base.css';
import './portal.css';
import { supabase } from './lib/supabase.js';
import { resolveApiUrl } from './lib/api-base.js';
import { menuItems } from './data/menu.js';
import {
  staffFetch,
  fetchMyAccess,
  fetchDelivery,
  deliveryAction,
  portalPathForRole
} from './lib/staff-api.js';
import {
  KITCHEN_NEXT,
  resolvePortalKey,
  mergeMenuWithOverrides
} from './lib/portal-helpers.js';
import {
  PORTAL_META,
  renderPortalLoginGate,
  renderPortalRoleMismatch
} from './portals/portal-auth.js';
import { mountCashierPortal } from './portals/cashier-portal.js';
import { mountWaiterPortal } from './portals/waiter-portal.js';
import { mountDeliveryPortal } from './portals/delivery-portal.js';

const POLL_MS = 10000;
const FULL_ACCESS_ROLES = new Set(['owner', 'admin', 'manager']);
const PHASE_2_PORTALS = new Set(['waiter', 'kitchen', 'data_user']);

function renderPhase2BannerHtml(portalKey) {
  if (!PHASE_2_PORTALS.has(portalKey)) return '';
  const meta = PORTAL_META[portalKey];
  return `<div data-phase2-banner="${esc(portalKey)}" style="background:#fffbeb;border-bottom:1px solid #fde68a;color:#92400e;padding:6px 16px;font-size:0.78rem;font-weight:600;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
    <span>⚡ Phase 2 Operational Module · ${esc(meta?.title || portalKey)}</span>
    <span style="font-weight:500;opacity:0.9;">Isolated modular workspace</span>
  </div>`;
}

function attachPhase2GuardBanner(portalKey) {
  if (!PHASE_2_PORTALS.has(portalKey) || !root) return;
  if (root.querySelector(`[data-phase2-banner="${portalKey}"]`)) return;
  const wrapper = document.createElement('div');
  wrapper.innerHTML = renderPhase2BannerHtml(portalKey);
  const banner = wrapper.firstElementChild;
  if (banner) root.prepend(banner);
}

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const root = document.getElementById('portal-root');
let me = null;
let pollTimer = null;
let cachedMenu = null;
let activeCleanup = null;
let booting = false;

function toast(msg, bad = false) {
  const el = document.createElement('div');
  el.className = `lp-toast pt-toast${bad ? ' bad' : ''}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function allowed(key) {
  if (FULL_ACCESS_ROLES.has(me?.role)) return true;
  return Boolean(me?.sectionToggles?.[key]);
}

function teardownCurrentView() {
  clearInterval(pollTimer);
  pollTimer = null;
  if (typeof activeCleanup === 'function') {
    try { activeCleanup(); } catch {}
    activeCleanup = null;
  }
}

async function handleLogout(portalKey) {
  teardownCurrentView();
  me = null;
  try { await supabase.auth.signOut(); } catch {}
  renderPortalLoginGate({ root, portalKey, onSignedIn: () => init() });
}

function shell(title, bodyHtml, portalKey) {
  root.innerHTML = `
    <div class="lp-shell">
      <header class="lp-header pt-head">
        <div class="lp-header-top">
          <div class="lp-brand">
            <img class="lp-brand-logo" src="/images/logo.png" alt="LIMRA" />
            <div>
              <div class="lp-brand-title">LIMRA · ${esc(title)}</div>
              <span class="lp-brand-sub">${esc(me?.email || '')} (${esc(me?.role || '')})</span>
            </div>
          </div>
          <div class="lp-user-bar">
            <button class="lp-btn ghost" id="pt-logout">Logout</button>
          </div>
        </div>
      </header>
      <main class="lp-main pt-main">${bodyHtml}</main>
    </div>`;
  document.getElementById('pt-logout').onclick = () => handleLogout(portalKey);
}

function blocked(message, portalKey) {
  shell('Access Restricted', `<div class="lp-card pt-card"><h2>Access not available</h2><p>${esc(message)}</p></div>`, portalKey);
}

function startPolling(fn) {
  clearInterval(pollTimer);
  fn();
  pollTimer = setInterval(() => {
    if (!document.hidden) fn();
  }, POLL_MS);
}

async function loadOrders(query) {
  const rows = await staffFetch('/api/orders', { query: { limit: '200', ...query } });
  return Array.isArray(rows) ? rows : [];
}

async function loadLiveMenu(force = false) {
  if (cachedMenu && !force) return cachedMenu;
  try {
    const res = await fetch(resolveApiUrl('/api/menu'));
    const json = await res.json().catch(() => ({}));
    cachedMenu = mergeMenuWithOverrides(menuItems, json?.data || []);
  } catch {
    cachedMenu = cachedMenu || mergeMenuWithOverrides(menuItems, []);
  }
  return cachedMenu;
}

// ───────────────────────── KITCHEN ─────────────────────────
function viewKitchen() {
  if (!allowed('kitchen.kds_queue')) return blocked('Kitchen display is turned OFF for your role by the Administrator.', 'kitchen');
  const canOos = allowed('kitchen.oos_toggle');
  shell(
    'Kitchen Display',
    `<div class="pt-grid" id="pt-kds">Loading…</div>
     ${canOos
       ? `<div class="lp-card pt-card" id="pt-kds-oos">
            <div class="pt-row" style="flex-wrap:wrap;">
              <h3>Out-of-Stock Quick Toggle</h3>
              <label style="font-size:.82rem;display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="pt-oos-only" /> Out-of-stock only
              </label>
            </div>
            <input id="pt-oos-search" class="lp-input pt-inp" type="search" placeholder="Search dish to mark Sold Out / In Stock..." />
            <div id="pt-oos-list" class="pt-menu-list">Loading menu…</div>
          </div>`
       : ''}`,
    'kitchen'
  );

  const refresh = async () => {
    try {
      const orders = (await loadOrders({}))
        .filter((o) => ['pending', 'confirmed', 'preparing'].includes(o.status) && String(o.ticket_status || '').toUpperCase() !== 'HOLD')
        .reverse();
      const host = document.getElementById('pt-kds');
      if (!host) return;
      host.innerHTML = orders.length
        ? orders
            .map(
              (o) => `<div class="lp-card pt-card kds ${esc(o.status)}" data-id="${esc(o.id)}">
              <div class="pt-row"><b>#${esc(o.order_number)}</b><span>${o.table_number ? `Table ${esc(o.table_number)}` : esc(o.order_type)}</span></div>
              <ul>${(o.items || []).map((i) => `<li>${esc(i.quantity)} × ${esc(i.item_name || i.name)}</li>`).join('')}</ul>
              ${o.notes ? `<p class="muted">📝 ${esc(o.notes)}</p>` : ''}
              <button class="lp-btn pt-btn" data-next="${KITCHEN_NEXT[o.status]}">${o.status === 'preparing' ? '✅ Mark Ready' : '🔥 Start Preparing'}</button></div>`
            )
            .join('')
        : '<div class="lp-card pt-card"><p class="muted">Kitchen is clear 🎉</p></div>';
      host.querySelectorAll('[data-next]').forEach((b) => {
        b.onclick = async () => {
          b.disabled = true;
          try {
            await staffFetch('/api/orders', { method: 'PATCH', body: { id: b.closest('[data-id]').dataset.id, status: b.dataset.next } });
            toast('Order updated');
            refresh();
          } catch (e) {
            toast(e.message, true);
            b.disabled = false;
          }
        };
      });
    } catch (e) {
      const host = document.getElementById('pt-kds');
      if (host) host.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  };
  startPolling(refresh);

  if (canOos) {
    let oosTerm = '';
    let oosOnly = false;
    const renderOosList = () => {
      const listEl = document.getElementById('pt-oos-list');
      if (!listEl) return;
      const items = cachedMenu || [];
      const q = oosTerm.trim().toLowerCase();
      const visible = items
        .filter((i) => (!oosOnly || !i.available) && (!q || i.name.toLowerCase().includes(q) || i.category.toLowerCase().includes(q)))
        .slice(0, 40);
      listEl.innerHTML = visible.length
        ? visible
            .map(
              (i) => `<div class="pt-oos-row">
                <div><b>${esc(i.name)}</b> <span class="lp-badge ${i.available ? 'ok' : 'bad'}">${i.available ? 'In Stock' : 'Sold Out'}</span></div>
                <button type="button" class="lp-btn sm ${i.available ? 'warn' : 'success'}" data-oos-id="${i.id}" data-avail="${i.available}">${i.available ? 'Mark OOS' : 'Restock'}</button>
              </div>`
            )
            .join('')
        : '<p class="muted">No dishes match filter.</p>';
      listEl.querySelectorAll('[data-oos-id]').forEach((btn) => {
        btn.onclick = async () => {
          const itemId = Number(btn.dataset.oosId);
          const nextAvail = btn.dataset.avail !== 'true';
          btn.disabled = true;
          try {
            await staffFetch('/api/menu', { method: 'PATCH', body: { id: itemId, available: nextAvail } });
            const target = (cachedMenu || []).find((m) => m.id === itemId);
            if (target) target.available = nextAvail;
            toast(nextAvail ? 'Dish marked In Stock' : 'Dish marked Out of Stock');
            renderOosList();
          } catch (e) {
            toast(e.message, true);
            btn.disabled = false;
          }
        };
      });
    };

    loadLiveMenu(true).then(renderOosList);
    document.getElementById('pt-oos-search')?.addEventListener('input', (e) => {
      oosTerm = e.target.value;
      renderOosList();
    });
    document.getElementById('pt-oos-only')?.addEventListener('change', (e) => {
      oosOnly = e.target.checked;
      renderOosList();
    });
  }
}

// ───────────────────────── STOCK / DATA USER (Self-Contained Portal) ─────────────────────────
function viewDataUser() {
  const tabs = [
    { id: 'inventory', key: 'data_user.inventory', label: '📦 Inventory & Stock' },
    { id: 'menu_edit', key: 'data_user.menu_edit', label: '🍽️ Menu Editing' },
    { id: 'finance', key: 'data_user.finance', label: '📊 Sales Summary' }
  ].filter((t) => allowed(t.key));

  if (!tabs.length) {
    return blocked('No sections are enabled for your role. Ask the Administrator.', 'data_user');
  }

  let activeTab = tabs[0].id;
  let stockRows = [];
  let stockSearch = '';
  let stockLowOnly = false;
  let menuSearch = '';
  let financeDays = 7;

  shell(
    'Stock & Data Operator',
    `<div style="display:flex;flex-direction:column;gap:14px;">
       <nav class="lp-nav-tabs" id="du-tabs" style="padding:0;">
         ${tabs
           .map(
             (t, idx) =>
               `<button type="button" class="lp-tab ${idx === 0 ? 'active' : ''}" data-du-tab="${esc(t.id)}">${esc(t.label)}</button>`
           )
           .join('')}
       </nav>
       <section id="du-body"></section>
     </div>`,
    'data_user'
  );

  const renderInventory = async (host) => {
    host.innerHTML = `<div class="lp-card pt-card"><p class="lp-muted">Loading godown stock…</p></div>`;
    try {
      const rows = await staffFetch('/api/db', {
        method: 'POST',
        body: { action: 'select', table: 'stock_items', options: { limit: 300 } }
      });
      stockRows = Array.isArray(rows) ? rows : [];
    } catch (e) {
      host.innerHTML = `<div class="lp-card pt-card"><p class="err">${esc(e.message || 'Failed to load stock items.')}</p></div>`;
      return;
    }

    const drawStock = () => {
      const q = stockSearch.trim().toLowerCase();
      const filtered = stockRows
        .filter((s) => {
          const qty = Number(s.qty || 0);
          const minQty = Number(s.min_stock ?? s.min_qty ?? 0);
          if (stockLowOnly && qty > minQty) return false;
          if (q && ![s.name, s.sku, s.category].join(' ').toLowerCase().includes(q)) return false;
          return true;
        })
        .sort((a, b) => Number(a.qty || 0) - Number(b.qty || 0));

      host.innerHTML = `
        <div class="lp-card pt-card" style="display:flex;flex-direction:column;gap:12px;">
          <div class="pt-row" style="flex-wrap:wrap;gap:8px;">
            <h3 style="margin:0;">📦 Godown Stock (${filtered.length})</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <input id="du-stk-search" class="lp-input" style="max-width:210px;" placeholder="Search SKU / item…" value="${esc(stockSearch)}" />
              <button type="button" id="du-stk-low" class="lp-btn sm ${stockLowOnly ? 'danger' : 'ghost'}">⚠️ Low Stock Only</button>
              <button type="button" id="du-stk-refresh" class="lp-btn sm ghost">↻ Refresh</button>
            </div>
          </div>
          ${
            filtered.length
              ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px;">
                  ${filtered
                    .map((s) => {
                      const qty = Number(s.qty || 0);
                      const minQty = Number(s.min_stock ?? s.min_qty ?? 0);
                      const isLow = qty <= minQty;
                      return `
                        <div class="lp-card" style="padding:12px;display:flex;flex-direction:column;gap:8px;border-color:${qty <= 0 ? '#FECACA' : isLow ? '#FDE68A' : 'var(--lp-border)'};">
                          <div class="pt-row">
                            <div><b>${esc(s.name)}</b><div class="lp-muted" style="font-size:0.76rem;">${esc(s.category || 'General')}${s.sku ? ` · ${esc(s.sku)}` : ''}</div></div>
                            <span class="lp-badge ${qty <= 0 ? 'bad' : isLow ? 'warn' : 'ok'}">${qty} ${esc(s.unit || 'pcs')}</span>
                          </div>
                          <div style="display:flex;gap:6px;align-items:center;">
                            <input type="number" class="lp-input" data-du-qty="${esc(s.id)}" value="1" min="0.01" step="any" style="width:74px;text-align:center;" />
                            <button type="button" class="lp-btn sm success" data-du-in="${esc(s.id)}" style="flex:1;">+ IN</button>
                            <button type="button" class="lp-btn sm warn" data-du-out="${esc(s.id)}" style="flex:1;">− OUT</button>
                          </div>
                        </div>`;
                    })
                    .join('')}
                </div>`
              : '<p class="lp-muted">No stock items match your filter.</p>'
          }
        </div>`;

      host.querySelector('#du-stk-search')?.addEventListener('input', (e) => {
        stockSearch = e.target.value;
        drawStock();
      });
      host.querySelector('#du-stk-low')?.addEventListener('click', () => {
        stockLowOnly = !stockLowOnly;
        drawStock();
      });
      host.querySelector('#du-stk-refresh')?.addEventListener('click', () => renderInventory(host));

      const adjust = async (idStr, dir) => {
        const item = stockRows.find((r) => String(r.id) === idStr);
        const qtyInp = host.querySelector(`[data-du-qty="${idStr}"]`);
        const qty = Number(qtyInp?.value || 0);
        if (!item || !Number.isFinite(qty) || qty <= 0) return toast('Enter a valid positive quantity.', true);
        const today = new Date().toISOString().slice(0, 10);
        try {
          if (dir === 'in') {
            await staffFetch('/api/db', {
              method: 'POST',
              body: {
                action: 'rpc',
                rpc: 'record_stock_in',
                params: {
                  p_entry_id: `in_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  p_item_id: item.id,
                  p_qty: qty,
                  p_cost_price: null,
                  p_supplier: item.supplier || null,
                  p_notes: `[Stock User: ${me?.email || 'staff'}]`,
                  p_date: today,
                  p_update_master_cost: false
                }
              }
            });
          } else {
            await staffFetch('/api/db', {
              method: 'POST',
              body: {
                action: 'rpc',
                rpc: 'record_stock_out',
                params: {
                  p_entry_id: `out_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  p_item_id: item.id,
                  p_qty: qty,
                  p_reason: 'Stock Operator Issue',
                  p_used_by: me?.email || 'Stock User',
                  p_notes: 'Recorded from Stock Portal',
                  p_allow_negative: false,
                  p_date: today
                }
              }
            });
            staffFetch('/api/alerts', {
              method: 'POST',
              body: { action: 'check_stock', itemIds: [String(item.id)], itemNames: [String(item.name)], triggerSource: 'stock_portal_out' }
            }).catch(() => {});
          }
          toast(`${dir === 'in' ? '+' : '−'}${qty} ${item.unit || 'pcs'} ${item.name} saved!`);
          await renderInventory(host);
        } catch (err) {
          toast(err?.message || 'Stock update failed.', true);
        }
      };

      host.querySelectorAll('[data-du-in]').forEach((b) => b.addEventListener('click', () => adjust(String(b.dataset.duIn), 'in')));
      host.querySelectorAll('[data-du-out]').forEach((b) => b.addEventListener('click', () => adjust(String(b.dataset.duOut), 'out')));
    };

    drawStock();
  };

  const renderMenuEdit = async (host) => {
    host.innerHTML = `<div class="lp-card pt-card"><p class="lp-muted">Loading live menu…</p></div>`;
    await loadLiveMenu(true);

    const drawMenu = () => {
      const q = menuSearch.trim().toLowerCase();
      const visible = (cachedMenu || [])
        .filter((i) => !q || i.name.toLowerCase().includes(q) || String(i.category || '').toLowerCase().includes(q))
        .slice(0, 80);

      host.innerHTML = `
        <div class="lp-card pt-card" style="display:flex;flex-direction:column;gap:12px;">
          <div class="pt-row" style="flex-wrap:wrap;gap:8px;">
            <h3 style="margin:0;">🍽️ Menu Availability &amp; Pricing</h3>
            <input id="du-menu-search" class="lp-input" style="max-width:240px;" placeholder="Search dish or category…" value="${esc(menuSearch)}" />
          </div>
          <div class="pt-menu-list">
            ${visible
              .map(
                (i) => `
              <div class="pt-oos-row" style="gap:8px;flex-wrap:wrap;">
                <div style="min-width:180px;flex:1;">
                  <b>${esc(i.name)}</b>
                  <span class="lp-badge ${i.available ? 'ok' : 'bad'}">${i.available ? 'In Stock' : 'Sold Out'}</span>
                </div>
                <div style="display:flex;gap:6px;align-items:center;">
                  <input type="number" class="lp-input" data-du-price="${i.id}" value="${Number(i.price || 0)}" min="0" step="1" style="width:86px;" />
                  <button type="button" class="lp-btn sm ghost" data-du-save-price="${i.id}">Save ₹</button>
                  <button type="button" class="lp-btn sm ${i.available ? 'warn' : 'success'}" data-du-avail="${i.id}" data-curr="${i.available}">${i.available ? 'Mark OOS' : 'Restock'}</button>
                </div>
              </div>`
              )
              .join('')}
          </div>
        </div>`;

      host.querySelector('#du-menu-search')?.addEventListener('input', (e) => {
        menuSearch = e.target.value;
        drawMenu();
      });
      host.querySelectorAll('[data-du-avail]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.duAvail);
          const nextAvail = btn.dataset.curr !== 'true';
          btn.disabled = true;
          try {
            await staffFetch('/api/menu', { method: 'PATCH', body: { id, available: nextAvail } });
            const hit = (cachedMenu || []).find((m) => m.id === id);
            if (hit) hit.available = nextAvail;
            toast(nextAvail ? 'Marked In Stock' : 'Marked Sold Out');
            drawMenu();
          } catch (e) {
            toast(e?.message || 'Update failed', true);
            btn.disabled = false;
          }
        });
      });
      host.querySelectorAll('[data-du-save-price]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.duSavePrice);
          const nextPrice = Number(host.querySelector(`[data-du-price="${id}"]`)?.value);
          if (!Number.isFinite(nextPrice) || nextPrice < 0) return toast('Enter a valid price.', true);
          btn.disabled = true;
          try {
            await staffFetch('/api/menu', { method: 'PATCH', body: { id, price: nextPrice } });
            const hit = (cachedMenu || []).find((m) => m.id === id);
            if (hit) hit.price = nextPrice;
            toast(`Updated price to ₹${nextPrice}`);
          } catch (e) {
            toast(e?.message || 'Price update failed', true);
          } finally {
            btn.disabled = false;
          }
        });
      });
    };

    drawMenu();
  };

  const renderFinance = async (host) => {
    host.innerHTML = `<div class="lp-card pt-card"><p class="lp-muted">Loading sales summary…</p></div>`;
    try {
      const startIso = new Date(Date.now() - financeDays * 86400000).toISOString();
      const rows = await loadOrders({ startDate: startIso, limit: '400' });
      const valid = rows.filter((o) => String(o.status || '').toLowerCase() !== 'cancelled');
      const totalRev = valid.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
      const paidRev = valid.filter((o) => o.payment_status === 'paid').reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
      host.innerHTML = `
        <div class="lp-card pt-card" style="display:flex;flex-direction:column;gap:12px;">
          <div class="pt-row" style="flex-wrap:wrap;gap:8px;">
            <h3 style="margin:0;">📊 Finance Summary (Last ${financeDays} Days)</h3>
            <div style="display:flex;gap:6px;">
              ${[1, 7, 30]
                .map(
                  (d) =>
                    `<button type="button" class="lp-btn sm ${financeDays === d ? '' : 'ghost'}" data-du-days="${d}">${d === 1 ? 'Today' : `${d}d`}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="lp-kpi-grid">
            <div class="lp-kpi"><div class="lp-kpi-label">Orders</div><div class="lp-kpi-val">${valid.length}</div></div>
            <div class="lp-kpi"><div class="lp-kpi-label">Gross Total</div><div class="lp-kpi-val">₹${Math.round(totalRev).toLocaleString('en-IN')}</div></div>
            <div class="lp-kpi"><div class="lp-kpi-label">Settled / Paid</div><div class="lp-kpi-val" style="color:var(--lp-green);">₹${Math.round(paidRev).toLocaleString('en-IN')}</div></div>
          </div>
        </div>`;
      host.querySelectorAll('[data-du-days]').forEach((b) => {
        b.addEventListener('click', () => {
          financeDays = Number(b.dataset.duDays) || 7;
          renderFinance(host);
        });
      });
    } catch (e) {
      host.innerHTML = `<div class="lp-card pt-card"><p class="err">${esc(e.message || 'Could not load sales summary.')}</p></div>`;
    }
  };

  const renderActive = () => {
    const host = document.getElementById('du-body');
    if (!host) return;
    if (activeTab === 'inventory') renderInventory(host);
    else if (activeTab === 'menu_edit') renderMenuEdit(host);
    else if (activeTab === 'finance') renderFinance(host);
  };

  document.querySelectorAll('#du-tabs [data-du-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.duTab;
      document.querySelectorAll('#du-tabs [data-du-tab]').forEach((x) => x.classList.toggle('active', x === btn));
      renderActive();
    });
  });

  renderActive();
}

const deliveryActionBridge = (actionOrObj, payload = {}) => {
  if (actionOrObj && typeof actionOrObj === 'object') {
    const { action, ...rest } = actionOrObj;
    return deliveryActionBridge(action, rest);
  }
  if (actionOrObj === 'update_status') return deliveryAction('update_status', payload);
  if (actionOrObj === 'collect_payment') return deliveryAction('collect_payment', payload);
  return deliveryAction(actionOrObj, payload);
};

async function init() {
  if (!root || booting) return;
  booting = true;
  try {
    teardownCurrentView();
    const key = resolvePortalKey(location.pathname, location.search);
    if (!key) {
      root.innerHTML = '<p style="font-family:system-ui;padding:24px;">Unknown portal route.</p>';
      return;
    }

    const meta = PORTAL_META[key];
    if (meta && typeof document !== 'undefined') {
      document.title = `LIMRA — ${meta.title}`;
    }

    const { data } = await supabase.auth.getSession();
    if (!data?.session) {
      renderPortalLoginGate({ root, portalKey: key, onSignedIn: () => init() });
      return;
    }

    try {
      me = await fetchMyAccess();
    } catch (e) {
      renderPortalLoginGate({
        root,
        portalKey: key,
        errorMessage: e?.message || 'Staff session invalid or expired. Please sign in again.',
        onSignedIn: () => init()
      });
      return;
    }

    const role = me.role;
    if (!FULL_ACCESS_ROLES.has(role) && role !== key) {
      const ownPortalPath = portalPathForRole(role);
      renderPortalRoleMismatch({
        root,
        currentRole: role,
        targetPortalKey: key,
        ownPortalPath,
        onLogout: () => handleLogout(key)
      });
      return;
    }

    const onLogout = () => handleLogout(key);

    if (key === 'cashier') {
      const handle = mountCashierPortal({
        root,
        me,
        allowed,
        toast,
        staffFetch,
        fetchDelivery,
        deliveryAction: deliveryActionBridge,
        supabaseClient: supabase,
        onAccessUpdated: (updatedMe) => {
          me = updatedMe;
        },
        onLogout
      });
      activeCleanup = typeof handle === 'function' ? handle : (handle?.destroy || null);
      return;
    }

    if (key === 'waiter') {
      const handle = mountWaiterPortal({
        root,
        me,
        allowed,
        toast,
        staffFetch,
        onLogout,
        selectors: {
          panel: 'pt-waiter-panel',
          billBtn: '#pt-bill-req-btn',
          transferBtn: '#pt-transfer-btn',
          sendKotBtn: '#pt-send-kot-btn'
        }
      });
      attachPhase2GuardBanner(key);
      activeCleanup = handle?.destroy || null;
      return;
    }

    if (key === 'delivery') {
      const handle = mountDeliveryPortal({
        root,
        me,
        allowed,
        toast,
        fetchDelivery,
        deliveryAction: deliveryActionBridge,
        onLogout
      });
      activeCleanup = handle?.destroy || null;
      return;
    }

    if (key === 'kitchen') {
      viewKitchen();
      attachPhase2GuardBanner(key);
      return;
    }

    if (key === 'data_user') {
      viewDataUser();
      attachPhase2GuardBanner(key);
    }
  } finally {
    booting = false;
  }
}

if (root) {
  init();
  if (supabase?.auth?.onAuthStateChange) {
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session?.user && !me) {
        init();
      }
    });
  }
}
