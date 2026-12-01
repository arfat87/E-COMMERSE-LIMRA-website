/**
 * =============================================================================
 * LIMRA STAFF PORTAL — dedicated role pages
 *   /cashier    POS billing workstation (always ON) + admin-controlled sections
 *   /waiter     Live floor plan (Tables 1–19) + Take Order + Bill Request + Transfer/Swap
 *   /delivery   Auto-assigned queue (NO accept / decline), Maps navigation, COD/UPI, cash handover
 *   /kitchen    Kitchen display queue + Out-of-Stock quick toggle
 *   /stock-user Inventory & menu shortcuts
 * Access is enforced twice: here (UI) and server-side (/api/rbac, /api/delivery, /api/orders, /api/menu, /api/db).
 * =============================================================================
 */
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
  TABLE_COUNT,
  KITCHEN_NEXT,
  resolvePortalKey,
  buildTableStates,
  mergeMenuWithOverrides,
  buildBillRequestNote,
  mapsLink,
  nextDeliveryStep
} from './lib/portal-helpers.js';

const POLL_MS = 10000;
const FULL_ACCESS_ROLES = new Set(['owner', 'admin', 'manager']);

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => `₹${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN')}`;

const root = document.getElementById('portal-root');
let me = null;
let pollTimer = null;
let cachedMenu = null;

function toast(msg, bad = false) {
  const el = document.createElement('div');
  el.className = `pt-toast${bad ? ' bad' : ''}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function allowed(key) {
  if (FULL_ACCESS_ROLES.has(me?.role)) return true;
  return Boolean(me?.sectionToggles?.[key]);
}

function shell(title, bodyHtml) {
  root.innerHTML = `
    <header class="pt-head">
      <div><b>LIMRA</b> · ${esc(title)}</div>
      <div class="pt-user">
        <span>${esc(me?.email || '')} (${esc(me?.role || '')})</span>
        ${FULL_ACCESS_ROLES.has(me?.role) ? `<a class="pt-btn ghost" href="/admin.html">Admin</a>` : ''}
        <button class="pt-btn ghost" id="pt-logout">Logout</button>
      </div>
    </header>
    <main class="pt-main">${bodyHtml}</main>`;
  document.getElementById('pt-logout').onclick = async () => {
    await supabase.auth.signOut();
    location.href = '/admin-login.html';
  };
}

function blocked(message) {
  shell('Access', `<div class="pt-card"><h2>Access not available</h2><p>${esc(message)}</p></div>`);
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

// ───────────────────────── CASHIER ─────────────────────────
function viewCashier() {
  const cards = [
    { key: 'cashier.pos_billing', title: 'POS Billing', desc: 'Open the billing workstation', href: '/admin.html#/pos', always: true },
    { key: 'cashier.online_orders', title: 'Online Orders', desc: 'Website & app orders', href: '/admin.html#/orders' },
    { key: 'cashier.tables', title: 'Dine-In Tables', desc: 'Floor plan & table bills', href: '/admin.html#/tables' },
    { key: 'cashier.full_sales', title: 'Full Sales', desc: 'All sales & reports', href: '/admin.html#/reports' },
    { key: 'cashier.stock_view', title: 'Stock View', desc: 'Inventory levels', href: '/admin.html#/inventory' }
  ].filter((c) => c.always || allowed(c.key));

  shell(
    'Cashier',
    `<div class="pt-grid">${cards
      .map((c) => `<a class="pt-card link" href="${c.href}"><h3>${esc(c.title)}</h3><p>${esc(c.desc)}</p></a>`)
      .join('')}</div>
     <div class="pt-card"><h3>${allowed('cashier.full_sales') ? 'Recent Orders' : "Today's Orders"}</h3><div id="pt-cash-list">Loading…</div></div>
     ${allowed('cashier.delivery_dispatch') ? `<div class="pt-card"><h3>Delivery Dispatch</h3><div id="pt-dispatch">Loading…</div></div>` : ''}`
  );

  startPolling(async () => {
    try {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const query = allowed('cashier.full_sales') ? {} : { startDate: start.toISOString() };
      const orders = (await loadOrders(query)).slice(0, 40);
      document.getElementById('pt-cash-list').innerHTML = orders.length
        ? `<table class="pt-table"><tr><th>#</th><th>Type</th><th>Customer</th><th>Status</th><th>Total</th></tr>${orders
            .map((o) => `<tr><td>${esc(o.order_number || String(o.id).slice(0, 6))}</td><td>${esc(o.order_type)}</td><td>${esc(o.customer_name)}</td><td>${esc(o.status)}</td><td>${inr(o.total_amount)}</td></tr>`)
            .join('')}</table>`
        : '<p class="muted">No orders yet.</p>';

      if (allowed('cashier.delivery_dispatch')) {
        const d = await fetchDelivery();
        const open = (d.orders || []).filter((o) => !['delivered', 'cancelled'].includes(o.status));
        document.getElementById('pt-dispatch').innerHTML = open.length
          ? open
              .map(
                (o) => `<div class="pt-row"><span>#${esc(o.order_number)} · ${esc(o.customer_name)}</span>
                <select data-order="${esc(o.id)}" class="pt-sel">${(d.riders || [])
                  .map((r) => `<option value="${esc(r.id)}" ${r.id === o.assigned_delivery_partner_id ? 'selected' : ''}>${esc(r.name)}</option>`)
                  .join('')}</select></div>`
              )
              .join('')
          : '<p class="muted">No open delivery orders.</p>';
        document.querySelectorAll('#pt-dispatch .pt-sel').forEach((s) => {
          s.onchange = async () => {
            try {
              await deliveryAction('assign_partner', { orderId: s.dataset.order, partnerId: s.value });
              toast('Partner assigned');
            } catch (e) {
              toast(e.message, true);
            }
          };
        });
      }
    } catch (e) {
      document.getElementById('pt-cash-list').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  });
}

// ───────────────────────── WAITER ─────────────────────────
function viewWaiter() {
  if (!allowed('waiter.floor_plan')) return blocked('Floor plan is turned OFF for your role by the Administrator.');
  shell(
    'Waiter · Floor Plan',
    `<div id="pt-alerts"></div>
     <div class="pt-legend"><span class="dot free"></span>Free <span class="dot occupied"></span>Occupied <span class="dot ready"></span>Food ready</div>
     <div class="pt-tables" id="pt-tables">Loading…</div>
     <div id="pt-waiter-panel"></div>`
  );

  let latestStates = [];
  let selectedTable = null;
  let menuSearch = '';
  let orderNotes = '';
  const waiterCart = new Map(); // id -> { item, qty }

  const drawMenuAndCart = (panel) => {
    const items = cachedMenu || [];
    const term = menuSearch.trim().toLowerCase();
    const visible = items
      .filter((i) => i.available && (!term || i.name.toLowerCase().includes(term) || i.category.toLowerCase().includes(term)))
      .slice(0, 30);

    const menuHost = panel.querySelector('#pt-waiter-menu');
    if (menuHost) {
      menuHost.innerHTML = visible.length
        ? visible
            .map(
              (i) => `<div class="pt-oos-row">
                <div><b>${esc(i.emoji)} ${esc(i.name)}</b><div class="muted" style="font-size:.78rem;">${inr(i.price)}</div></div>
                <button type="button" class="pt-btn sm" data-add-id="${i.id}">+ Add</button>
              </div>`
            )
            .join('')
        : '<p class="muted">No matching available dishes.</p>';
      menuHost.querySelectorAll('[data-add-id]').forEach((b) => {
        b.onclick = () => {
          const item = items.find((m) => m.id === Number(b.dataset.addId));
          if (!item) return;
          const prev = waiterCart.get(item.id);
          waiterCart.set(item.id, { item, qty: (prev?.qty || 0) + 1 });
          drawMenuAndCart(panel);
        };
      });
    }

    const cartHost = panel.querySelector('#pt-waiter-cart');
    if (cartHost) {
      const entries = [...waiterCart.values()];
      const subtotal = entries.reduce((sum, e) => sum + e.item.price * e.qty, 0);
      cartHost.innerHTML = entries.length
        ? entries
            .map(
              ({ item, qty }) => `<div class="pt-row">
                <span>${esc(item.name)} × ${qty} (${inr(item.price * qty)})</span>
                <span style="display:flex;gap:6px;">
                  <button type="button" class="pt-btn ghost sm" data-dec-id="${item.id}">−</button>
                  <button type="button" class="pt-btn sm" data-inc-id="${item.id}">+</button>
                </span>
              </div>`
            )
            .join('') + `<div class="pt-row" style="margin-top:6px;"><b>Round Total</b><b>${inr(subtotal)}</b></div>`
        : '<p class="muted">Tap dishes above to start this round.</p>';
      cartHost.querySelectorAll('[data-dec-id]').forEach((b) => {
        b.onclick = () => {
          const id = Number(b.dataset.decId);
          const cur = waiterCart.get(id);
          if (!cur) return;
          if (cur.qty <= 1) waiterCart.delete(id);
          else waiterCart.set(id, { ...cur, qty: cur.qty - 1 });
          drawMenuAndCart(panel);
        };
      });
      cartHost.querySelectorAll('[data-inc-id]').forEach((b) => {
        b.onclick = () => {
          const id = Number(b.dataset.incId);
          const cur = waiterCart.get(id);
          if (!cur) return;
          waiterCart.set(id, { ...cur, qty: cur.qty + 1 });
          drawMenuAndCart(panel);
        };
      });
      const sendBtn = panel.querySelector('#pt-send-kot-btn');
      if (sendBtn) sendBtn.disabled = entries.length === 0;
    }
  };

  const renderSelectedPanel = async () => {
    const panel = document.getElementById('pt-waiter-panel');
    if (!panel) return;
    if (!selectedTable) {
      panel.innerHTML = '';
      return;
    }
    const tbl = latestStates.find((t) => t.table === selectedTable) || { table: selectedTable, state: 'free', orders: [], billRequested: false };
    const total = tbl.orders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
    const otherTables = latestStates.filter((t) => t.table !== selectedTable);

    panel.innerHTML = `
      <div class="pt-card" style="margin-top:14px;">
        <div class="pt-row">
          <h3>Table ${tbl.table} <span class="pt-badge ${tbl.state === 'ready' ? 'ok' : ''}">${esc(tbl.state.toUpperCase())}</span> ${tbl.billRequested ? '<span class="pt-badge">🧾 BILL REQUESTED</span>' : ''}</h3>
          <button type="button" class="pt-btn ghost sm" id="pt-waiter-close">Close</button>
        </div>
        <div id="pt-waiter-tickets">
          ${tbl.orders.length
            ? `<p class="muted">${tbl.orders.length} active ticket${tbl.orders.length > 1 ? 's' : ''} · Running total <b>${inr(total)}</b></p>
               <table class="pt-table">${tbl.orders
                 .map((o) => `<tr><td>#${esc(o.order_number)}</td><td>${(o.items || []).map((i) => `${esc(i.quantity)}×${esc(i.item_name || i.name)}`).join(', ') || 'Items'}</td><td>${esc(o.status)}</td><td>${inr(o.total_amount)}</td></tr>`)
                 .join('')}</table>`
            : '<p class="muted">Table is currently free.</p>'}
        </div>
        <div class="pt-actions">
          ${allowed('waiter.bill_request') && tbl.orders.length
            ? `<button type="button" class="pt-btn warn" id="pt-bill-req-btn">${tbl.billRequested ? '🧾 Bill Already Requested' : '🧾 Request Bill'}</button>`
            : ''}
        </div>
        ${allowed('waiter.table_transfer') && tbl.orders.length
          ? `<div id="pt-transfer-wrap" style="margin-top:12px;padding-top:12px;border-top:1px solid #eee;">
              <div class="pt-row" style="flex-wrap:wrap;">
                <select id="pt-transfer-target" class="pt-sel" style="flex:1;min-width:160px;">
                  ${otherTables.map((t) => `<option value="${t.table}" data-free="${t.state === 'free'}">Table ${t.table} (${t.state === 'free' ? 'Free → Transfer' : 'Occupied → Swap'})</option>`).join('')}
                </select>
                <input id="pt-transfer-reason" class="pt-inp" style="flex:1;min-width:150px;" placeholder="Reason (optional)" />
                <button type="button" class="pt-btn sm" id="pt-transfer-btn">Move / Swap</button>
              </div>
            </div>`
          : ''}
        ${allowed('waiter.take_order')
          ? `<div id="pt-take-order-wrap" style="margin-top:12px;padding-top:12px;border-top:1px solid #eee;">
              <h4 style="margin:0 0 8px;">Take Table Order</h4>
              <input id="pt-menu-search" class="pt-inp" type="search" placeholder="Search dishes (e.g. biryani, soup, naan)..." value="${esc(menuSearch)}" />
              <div id="pt-waiter-menu" class="pt-menu-list">Loading menu…</div>
              <div id="pt-waiter-cart" style="margin-top:10px;padding-top:8px;border-top:1px dashed #ddd;"></div>
              <input id="pt-order-notes" class="pt-inp" style="margin-top:8px;" placeholder="Kitchen instructions (spicy, less oil...)" value="${esc(orderNotes)}" />
              <div class="pt-actions">
                <button type="button" class="pt-btn ok" id="pt-send-kot-btn" disabled>🍲 Send KOT to Kitchen</button>
              </div>
            </div>`
          : ''}
      </div>`;

    panel.querySelector('#pt-waiter-close').onclick = () => {
      selectedTable = null;
      renderTiles();
      renderSelectedPanel();
    };

    const billBtn = panel.querySelector('#pt-bill-req-btn');
    if (billBtn) {
      billBtn.onclick = async () => {
        const latestOrder = tbl.orders[0];
        if (!latestOrder) return;
        billBtn.disabled = true;
        try {
          await staffFetch('/api/orders', {
            method: 'PATCH',
            body: {
              id: latestOrder.id,
              ticket_status: 'HOLD',
              notes: buildBillRequestNote(latestOrder.notes, me?.email)
            }
          });
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'rpc',
              rpc: 'request_table_service',
              params: {
                p_table_number: tbl.table,
                p_service_type: 'request_bill',
                p_customer_name: latestOrder.customer_name || `Table ${tbl.table}`,
                p_notes: `Bill requested by ${me?.email || 'Waiter'}`
              }
            }
          }).catch(() => {});
          toast(`Bill requested for Table ${tbl.table}`);
          await refresh();
        } catch (e) {
          toast(e.message, true);
          billBtn.disabled = false;
        }
      };
    }

    const transferBtn = panel.querySelector('#pt-transfer-btn');
    if (transferBtn) {
      transferBtn.onclick = async () => {
        const sel = panel.querySelector('#pt-transfer-target');
        const targetNum = Number(sel?.value);
        const targetIsFree = sel?.selectedOptions?.[0]?.dataset?.free === 'true';
        const reason = panel.querySelector('#pt-transfer-reason')?.value?.trim() || 'Waiter move';
        if (!targetNum) return;
        transferBtn.disabled = true;
        try {
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'rpc',
              rpc: targetIsFree ? 'transfer_table_session_atomic' : 'swap_table_sessions_atomic',
              params: targetIsFree
                ? { p_source_table: tbl.table, p_target_table: targetNum, p_staff_name: me?.email || 'Waiter', p_reason: reason }
                : { p_table_a: tbl.table, p_table_b: targetNum, p_staff_name: me?.email || 'Waiter', p_reason: reason }
            }
          });
          toast(targetIsFree ? `Moved Table ${tbl.table} → Table ${targetNum}` : `Swapped Table ${tbl.table} ⇄ Table ${targetNum}`);
          selectedTable = targetNum;
          await refresh();
        } catch (e) {
          toast(e.message, true);
          transferBtn.disabled = false;
        }
      };
    }

    if (allowed('waiter.take_order')) {
      await loadLiveMenu();
      drawMenuAndCart(panel);
      panel.querySelector('#pt-menu-search')?.addEventListener('input', (e) => {
        menuSearch = e.target.value;
        drawMenuAndCart(panel);
      });
      panel.querySelector('#pt-order-notes')?.addEventListener('input', (e) => {
        orderNotes = e.target.value;
      });
      panel.querySelector('#pt-send-kot-btn')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const entries = [...waiterCart.values()];
        if (!entries.length) return;
        btn.disabled = true;
        try {
          await staffFetch('/api/orders', {
            method: 'POST',
            body: {
              orderType: 'table',
              tableNumber: tbl.table,
              customerName: `Table ${tbl.table}`,
              items: entries.map(({ item, qty }) => ({ id: item.id, name: item.name, price: item.price, quantity: qty })),
              notes: orderNotes ? `[WAITER] ${orderNotes}` : '[WAITER] KOT'
            }
          });
          waiterCart.clear();
          orderNotes = '';
          toast(`KOT sent for Table ${tbl.table}`);
          await refresh();
        } catch (e) {
          toast(e.message, true);
          btn.disabled = false;
        }
      });
    }
  };

  const renderTiles = () => {
    const grid = document.getElementById('pt-tables');
    if (!grid) return;
    grid.innerHTML = latestStates
      .map((t) => {
        const total = t.orders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
        const sel = t.table === selectedTable ? ' selected' : '';
        return `<button type="button" class="pt-table-tile ${t.state}${sel}" data-table="${t.table}">
          <b>T${t.table}</b>
          <small>${t.state === 'free' ? 'Free' : `${t.orders.length} ticket${t.orders.length > 1 ? 's' : ''} · ${inr(total)}`}${t.billRequested ? ' · 🧾' : ''}</small>
        </button>`;
      })
      .join('');
    grid.querySelectorAll('[data-table]').forEach((btn) => {
      btn.onclick = () => {
        selectedTable = Number(btn.dataset.table);
        renderTiles();
        renderSelectedPanel();
      };
    });
  };

  const refresh = async () => {
    try {
      latestStates = buildTableStates(await loadOrders({ orderType: 'table' }));
      renderTiles();
      const ready = latestStates.filter((t) => t.state === 'ready');
      document.getElementById('pt-alerts').innerHTML =
        allowed('waiter.alerts') && ready.length
          ? `<div class="pt-alert">🔔 Food ready for: ${ready.map((t) => `Table ${t.table}`).join(', ')}</div>`
          : '';
      // Avoid blowing away active cart/input typing on background 10s poll
      const panel = document.getElementById('pt-waiter-panel');
      const activeFocused = panel && panel.contains(document.activeElement);
      if (selectedTable && waiterCart.size === 0 && !activeFocused) {
        await renderSelectedPanel();
      }
    } catch (e) {
      document.getElementById('pt-tables').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  };
  startPolling(refresh);
}

// ───────────────────────── DELIVERY ─────────────────────────
function viewDelivery() {
  if (!allowed('delivery.order_queue')) return blocked('Delivery queue is turned OFF for your role by the Administrator.');
  shell('Delivery Partner', `<div id="pt-summary"></div><div id="pt-queue">Loading…</div>`);
  const refresh = async () => {
    try {
      const d = await fetchDelivery();
      const orders = d.orders || [];
      const active = orders.filter((o) => !['delivered', 'cancelled'].includes(o.status));
      const done = orders.filter((o) => o.status === 'delivered');
      const s = d.summary || {};
      document.getElementById('pt-summary').innerHTML = `<div class="pt-grid">
        <div class="pt-card"><h3>${s.activeCount ?? active.length}</h3><p>Active</p></div>
        <div class="pt-card"><h3>${s.deliveredCount ?? done.length}</h3><p>Delivered</p></div>
        ${allowed('delivery.history_handover') ? `<div class="pt-card"><h3>${inr(s.unsettledCashAmount)}</h3><p>Cash to hand over</p></div>` : ''}</div>`;

      document.getElementById('pt-queue').innerHTML =
        (active.length
          ? active
              .map((o) => {
                const step = nextDeliveryStep(o);
                const link = allowed('delivery.live_map') ? mapsLink(o) : null;
                const paid = o.payment_status === 'paid';
                return `<div class="pt-card" data-id="${esc(o.id)}">
                  <div class="pt-row"><b>#${esc(o.order_number)} · ${esc(o.customer_name)}</b><span>${inr(o.total_amount)} ${paid ? '· PAID' : '· COD'}</span></div>
                  <p>${esc(o.landmark || o.delivery_notes || o.notes || 'No address note')}</p>
                  <div class="pt-actions">
                    ${o.customer_phone ? `<a class="pt-btn ghost" href="tel:${esc(o.customer_phone)}">📞 Call</a>` : ''}
                    ${link ? `<a class="pt-btn ghost" target="_blank" rel="noopener" href="${link}">🗺 Navigate</a>` : ''}
                    ${step ? `<button class="pt-btn" data-act="step" data-status="${step.status}">${step.label}</button>` : ''}
                    ${!paid && allowed('delivery.payment_collect') ? `<button class="pt-btn warn" data-act="pay" data-mode="cash">💵 Cash</button><button class="pt-btn warn" data-act="pay" data-mode="upi">📲 UPI</button>` : ''}
                  </div></div>`;
              })
              .join('')
          : '<div class="pt-card"><p class="muted">No active deliveries. New orders appear here automatically.</p></div>') +
        (allowed('delivery.history_handover') && done.length
          ? `<div class="pt-card"><h3>History</h3><table class="pt-table">${done
              .slice(0, 25)
              .map((o) => `<tr><td>#${esc(o.order_number)}</td><td>${esc(o.customer_name)}</td><td>${inr(o.delivery_collected_amount || o.total_amount)}</td><td>${o.delivery_settled_at ? 'Settled' : 'With rider'}</td></tr>`)
              .join('')}</table></div>`
          : '');

      document.querySelectorAll('#pt-queue [data-act]').forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.closest('[data-id]').dataset.id;
          btn.disabled = true;
          try {
            if (btn.dataset.act === 'step') await deliveryAction('update_status', { orderId: id, status: btn.dataset.status });
            else await deliveryAction('collect_payment', { orderId: id, paymentMode: btn.dataset.mode });
            toast('Updated');
            refresh();
          } catch (e) {
            toast(e.message, true);
            btn.disabled = false;
          }
        };
      });
    } catch (e) {
      document.getElementById('pt-queue').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  };
  startPolling(refresh);
}

// ───────────────────────── KITCHEN ─────────────────────────
function viewKitchen() {
  if (!allowed('kitchen.kds_queue')) return blocked('Kitchen display is turned OFF for your role by the Administrator.');
  const canOos = allowed('kitchen.oos_toggle');
  shell(
    'Kitchen Display',
    `<div class="pt-grid" id="pt-kds">Loading…</div>
     ${canOos
       ? `<div class="pt-card" id="pt-kds-oos">
            <div class="pt-row" style="flex-wrap:wrap;">
              <h3>Out-of-Stock Quick Toggle</h3>
              <label style="font-size:.82rem;display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" id="pt-oos-only" /> Out-of-stock only
              </label>
            </div>
            <input id="pt-oos-search" class="pt-inp" type="search" placeholder="Search dish to mark Sold Out / In Stock..." />
            <div id="pt-oos-list" class="pt-menu-list">Loading menu…</div>
          </div>`
       : ''}`
  );

  const refresh = async () => {
    try {
      const orders = (await loadOrders({}))
        .filter((o) => ['pending', 'confirmed', 'preparing'].includes(o.status))
        .reverse();
      const host = document.getElementById('pt-kds');
      host.innerHTML = orders.length
        ? orders
            .map(
              (o) => `<div class="pt-card kds ${esc(o.status)}" data-id="${esc(o.id)}">
              <div class="pt-row"><b>#${esc(o.order_number)}</b><span>${o.table_number ? `Table ${esc(o.table_number)}` : esc(o.order_type)}</span></div>
              <ul>${(o.items || []).map((i) => `<li>${esc(i.quantity)} × ${esc(i.item_name || i.name)}</li>`).join('')}</ul>
              ${o.notes ? `<p class="muted">📝 ${esc(o.notes)}</p>` : ''}
              <button class="pt-btn" data-next="${KITCHEN_NEXT[o.status]}">${o.status === 'preparing' ? '✅ Mark Ready' : '🔥 Start Preparing'}</button></div>`
            )
            .join('')
        : '<div class="pt-card"><p class="muted">Kitchen is clear 🎉</p></div>';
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
      document.getElementById('pt-kds').innerHTML = `<p class="err">${esc(e.message)}</p>`;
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
                <div><b>${esc(i.name)}</b> <span class="pt-badge ${i.available ? 'ok' : 'bad'}">${i.available ? 'In Stock' : 'Sold Out'}</span></div>
                <button type="button" class="pt-btn sm ${i.available ? 'warn' : 'ok'}" data-oos-id="${i.id}" data-avail="${i.available}">${i.available ? 'Mark OOS' : 'Restock'}</button>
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

// ───────────────────────── STOCK / DATA USER ─────────────────────────
function viewDataUser() {
  const cards = [
    { key: 'data_user.inventory', title: 'Inventory & Stock', desc: 'Stock in / out and levels', href: '/admin.html#/inventory' },
    { key: 'data_user.menu_edit', title: 'Menu Editing', desc: 'Items, prices & availability', href: '/admin.html#/items' },
    { key: 'data_user.finance', title: 'Finance Data', desc: 'Sales & expense reports', href: '/admin.html#/reports' }
  ].filter((c) => allowed(c.key));
  shell(
    'Stock & Data',
    cards.length
      ? `<div class="pt-grid">${cards.map((c) => `<a class="pt-card link" href="${c.href}"><h3>${esc(c.title)}</h3><p>${esc(c.desc)}</p></a>`).join('')}</div>`
      : '<div class="pt-card"><p>No sections are enabled for your role. Ask the Administrator.</p></div>'
  );
}

const VIEWS = { cashier: viewCashier, waiter: viewWaiter, delivery: viewDelivery, kitchen: viewKitchen, data_user: viewDataUser };

async function init() {
  const key = resolvePortalKey(location.pathname, location.search);
  if (!key) {
    root.innerHTML = '<p style="font-family:system-ui;padding:24px;">Unknown portal.</p>';
    return;
  }
  const { data } = await supabase.auth.getSession();
  if (!data?.session) {
    location.replace(`/admin-login.html?redirect=${encodeURIComponent(portalPathForRole(key))}`);
    return;
  }
  try {
    me = await fetchMyAccess();
  } catch (e) {
    root.innerHTML = `<p style="font-family:system-ui;padding:24px;">${esc(e.message)} <a href="/admin-login.html">Sign in</a></p>`;
    return;
  }
  const role = me.role;
  if (!FULL_ACCESS_ROLES.has(role) && role !== key) {
    const own = portalPathForRole(role);
    if (own) return location.replace(own);
    return blocked('Your account does not have a staff portal.');
  }
  VIEWS[key]();
}

if (root) init();
