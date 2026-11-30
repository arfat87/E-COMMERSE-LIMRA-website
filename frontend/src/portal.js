/**
 * =============================================================================
 * LIMRA STAFF PORTAL — dedicated role pages
 *   /cashier    POS billing workstation (always ON) + admin-controlled sections
 *   /waiter     Live floor plan (Tables 1–19) + ready/KOT alerts
 *   /delivery   Auto-assigned queue (NO accept / reject), Maps navigation, COD/UPI, cash handover
 *   /kitchen    Kitchen display queue
 *   /stock-user Inventory & menu shortcuts
 * Access is enforced twice: here (UI) and server-side (/api/rbac, /api/delivery, /api/orders).
 * =============================================================================
 */
import './portal.css';
import { supabase } from './lib/supabase.js';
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
  isActiveOrder,
  buildTableStates,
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

// ───────────────────────── CASHIER ─────────────────────────
function viewCashier() {
  const cards = [
    { key: 'cashier.pos_billing', title: 'POS Billing', desc: 'Open the billing workstation', href: '/admin.html', always: true },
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
     <div class="pt-tables" id="pt-tables">Loading…</div>`
  );
  startPolling(async () => {
    try {
      const states = buildTableStates(await loadOrders({ orderType: 'table' }));
      document.getElementById('pt-tables').innerHTML = states
        .map((t) => {
          const total = t.orders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
          return `<div class="pt-table-tile ${t.state}"><b>T${t.table}</b><small>${t.state === 'free' ? 'Free' : `${t.orders.length} ticket${t.orders.length > 1 ? 's' : ''} · ${inr(total)}`}</small></div>`;
        })
        .join('');
      const ready = states.filter((t) => t.state === 'ready');
      document.getElementById('pt-alerts').innerHTML =
        allowed('waiter.alerts') && ready.length
          ? `<div class="pt-alert">🔔 Food ready for: ${ready.map((t) => `Table ${t.table}`).join(', ')}</div>`
          : '';
    } catch (e) {
      document.getElementById('pt-tables').innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  });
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
  shell('Kitchen Display', `<div class="pt-grid" id="pt-kds">Loading…</div>`);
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

