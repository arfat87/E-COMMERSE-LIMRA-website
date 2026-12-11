/**
 * LIMRA Restaurant — Dedicated Waiter Floor Service Portal (/waiter)
 * Pillar 3: Live 19-Table Floor Plan, Zone/Status Filters, Kitchen Ready & Guest Call-Waiter Alerts,
 * Multi-Round KOT Builder, Running Table Bill Summary & Bill Request, and Admin-Gated Table Transfer/Swap.
 */
import {
  TABLE_COUNT,
  buildTableStates,
  mergeMenuWithOverrides,
  buildBillRequestNote
} from '../lib/portal-helpers.js';
import { resolveApiUrl } from '../lib/api-base.js';
import { menuItems, categoryLabels, categoryTabOrder } from '../data/menu.js';

const POLL_MS = 10000;
const FULL_ACCESS_ROLES = new Set(['owner', 'admin', 'manager']);
const AUDIO_STORAGE_KEY = 'limra_waiter_audio';

const ZONE_META = {
  indoor: { key: 'indoor', label: 'Indoor', range: '1–10' },
  ac: { key: 'ac', label: 'AC Hall', range: '11–15' },
  garden: { key: 'garden', label: 'Garden', range: '16–19' }
};

const PORTION_OPTIONS = ['Standard', 'Half', 'Full'];
const SPICE_CHIPS = ['Less Spicy', 'Medium', 'Extra Spicy', 'No Onion/Garlic'];

const NONVEG_CATEGORY_SET = new Set(['nonveg-starters', 'nonveg-curry', 'nonveg-rice', 'chinese-nonveg']);
const NONVEG_NAME_RE = /\b(chicken|mutton|egg|fish|prawn|prawns|keema|seekh|tangdi|reshmi|pahadi|non-?veg|meat|lamb)\b/i;

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const inr = (n) => `₹${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN')}`;

// ─────────────────────────────────────────────────────────────────────────────
// Pure Unit-Testable DOM-Free Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Maps table number (1–19) to floor zone: 1–10 indoor, 11–15 ac, 16–19 garden. */
export function getTableZone(tableNum) {
  const n = Number(tableNum);
  if (n >= 11 && n <= 15) return 'ac';
  if (n >= 16 && n <= 19) return 'garden';
  return 'indoor';
}

/** Formats elapsed minutes since createdAtIso relative to nowMs (e.g. "14m", "1h 5m"). */
export function formatElapsedMinutes(createdAtIso, nowMs = Date.now()) {
  if (createdAtIso === null || createdAtIso === undefined || createdAtIso === '') return '';
  const ts = typeof createdAtIso === 'number' ? createdAtIso : Date.parse(String(createdAtIso));
  if (!Number.isFinite(ts)) return '';
  const mins = Math.max(0, Math.floor((Number(nowMs) - ts) / 60000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
}

/** Builds structured KOT notes with round number, spice/dietary preference, and free-text note. */
export function buildWaiterKotNotes({ spiceLevel = '', baseNotes = '', roundNum = 1 } = {}) {
  const parts = ['[WAITER]'];
  const r = Number(roundNum);
  if (Number.isFinite(r) && r > 0) parts.push(`[R${Math.floor(r)}]`);
  const cleanSpice = String(spiceLevel || '').trim();
  if (cleanSpice) parts.push(`[${cleanSpice}]`);
  const cleanBase = String(baseNotes || '').trim();
  if (cleanBase) parts.push(cleanBase);
  else if (!cleanSpice) parts.push('KOT');
  return parts.join(' ');
}

function isVegDish(item) {
  if (!item) return true;
  if (NONVEG_CATEGORY_SET.has(String(item.category || '').toLowerCase())) return false;
  return !NONVEG_NAME_RE.test(String(item.name || ''));
}

function isWaiterCallNotification(n) {
  if (!n || n.is_read) return false;
  const type = String(n.type || '').toLowerCase();
  if (type === 'call_waiter' || type === 'request_table_service' || type === 'table_service') return true;
  const text = `${n.type || ''} ${n.title || ''} ${n.message || ''} ${n.description || ''}`;
  return /call.?waiter|table.?service|water|cutlery|bill.?request/i.test(text);
}

function extractTableNumberFromNotif(n) {
  if (n?.table_number) return Number(n.table_number);
  const text = `${n?.title || ''} ${n?.message || ''} ${n?.description || ''}`;
  const m = text.match(/table\s*#?\s*(\d{1,2})/i);
  return m ? Number(m[1]) : null;
}

function getEarliestOrderTime(orders = []) {
  let minTs = Infinity;
  for (const o of orders) {
    const ts = Date.parse(o?.created_at || '');
    if (Number.isFinite(ts) && ts < minTs) minTs = ts;
  }
  return Number.isFinite(minTs) ? minTs : null;
}

function computeTableFinancials(orders = []) {
  let subtotal = 0;
  let serverTax = 0;
  let grandTotal = 0;
  for (const o of orders) {
    const totalAmt = Number(o?.total_amount) || 0;
    grandTotal += totalAmt;
    const subAmt = Number(o?.subtotal_amount);
    if (Number.isFinite(subAmt) && subAmt > 0) {
      subtotal += subAmt;
    } else {
      const itemsSum = (o?.items || []).reduce(
        (s, it) => s + (Number(it.line_total) || (Number(it.unit_price ?? it.price) || 0) * (Number(it.quantity ?? it.qty) || 1)),
        0
      );
      subtotal += itemsSum > 0 ? itemsSum : totalAmt;
    }
    const taxAmt = (Number(o?.tax_amount) || 0) + (Number(o?.cgst_amount) || 0) + (Number(o?.sgst_amount) || 0);
    if (taxAmt > 0) serverTax += taxAmt;
  }
  const hasServerTax = serverTax > 0;
  const gstAmount = hasServerTax ? serverTax : Math.round(subtotal * 0.05 * 100) / 100;
  const displayTotal = grandTotal > 0 ? grandTotal : Math.round((subtotal + gstAmount) * 100) / 100;
  return {
    subtotal: Math.round(subtotal * 100) / 100,
    gstAmount: Math.round(gstAmount * 100) / 100,
    isEstimatedGst: !hasServerTax,
    displayTotal: Math.round(displayTotal * 100) / 100
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Portal Mount
// ─────────────────────────────────────────────────────────────────────────────

export function mountWaiterPortal({ root, me, allowed, toast, staffFetch, onLogout }) {
  if (typeof document !== 'undefined') {
    import('./portal-base.css').catch(() => {});
    import('./waiter-portal.css').catch(() => {});
  }

  const can = typeof allowed === 'function' ? allowed : () => false;
  const notify = typeof toast === 'function' ? toast : () => {};

  const renderBlocked = () => {
    root.innerHTML = `
      <div class="lp-shell">
        <header class="lp-header" style="background:linear-gradient(135deg,#0F766E 0%,#115E59 100%);">
          <div class="lp-header-top">
            <div class="lp-brand">
              <img class="lp-brand-logo" src="/images/logo.png" alt="LIMRA Logo" />
              <div>
                <div class="lp-brand-title">LIMRA · Waiter Floor Service</div>
                <span class="lp-brand-sub">${esc(me?.name || me?.email || '')} · ${esc(me?.role || 'waiter')}</span>
              </div>
            </div>
            <div class="lp-user-bar">
              <button type="button" class="lp-btn ghost" id="wp-logout-btn">Logout</button>
            </div>
          </div>
        </header>
        <main class="lp-main">
          <div class="lp-card" style="max-width:560px;margin:24px auto;text-align:center;padding:28px 22px;">
            <div style="font-size:2.4rem;margin-bottom:8px;">🔒</div>
            <h2 style="margin:0 0 8px;">Floor Plan Access Disabled</h2>
            <p class="lp-muted" style="margin:0;">
              Your Administrator has currently turned OFF the <b>Waiter Floor Plan</b> (<code>waiter.floor_plan</code>) permission for this role. Please contact your Manager or Admin to enable it.
            </p>
          </div>
        </main>
      </div>`;
    root.querySelector('#wp-logout-btn')?.addEventListener('click', () => onLogout?.());
  };

  if (!can('waiter.floor_plan')) {
    renderBlocked();
    return { destroy() {} };
  }

  // ── Audio Bell Chime (WebAudio) ──
  let audioEnabled = true;
  try {
    const saved = localStorage.getItem(AUDIO_STORAGE_KEY);
    if (saved === '0') audioEnabled = false;
  } catch {}
  let audioCtx = null;

  const ensureAudioCtx = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return audioCtx;
    } catch {
      return null;
    }
  };

  const playChime = (tone = 'ready') => {
    if (!audioEnabled) return;
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const notes = tone === 'call' ? [784, 1046.5] : [659.25, 880];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.26);
      });
    } catch {}
  };

  // ── Portal State ──
  let latestStates = buildTableStates([], TABLE_COUNT);
  let guestCallAlerts = [];
  let cachedMenu = null;
  let selectedTable = null;
  let zoneFilter = 'all';
  let statusFilter = 'all';

  // KOT Builder state (preserved across 10s background polls)
  let menuCategory = 'all';
  let menuSearch = '';
  let dietFilter = 'all'; // 'all' | 'veg' | 'nonveg'
  let activePortion = 'Standard';
  const activeSpiceTags = new Set();
  let orderNotes = '';
  const waiterCart = new Map(); // `${item.id}::${portion}` -> { item, qty, portion }

  // Alert tracking
  let firstPollDone = false;
  const seenReadyTokens = new Set();
  const ackedReadyTokens = new Set(); // Local "Mark Served" ack without closing unpaid bill
  const seenNotifIds = new Set();

  // ── Shell Render ──
  root.innerHTML = `
    <div class="lp-shell">
      <header class="lp-header" style="background:linear-gradient(135deg,#0F766E 0%,#115E59 100%);">
        <div class="lp-header-top">
          <div class="lp-brand">
            <img class="lp-brand-logo" src="/images/logo.png" alt="LIMRA Logo" />
            <div>
              <div class="lp-brand-title">LIMRA · Waiter Floor Service</div>
              <span class="lp-brand-sub">${esc(me?.name || me?.email || 'Staff')} · ${esc(me?.role || 'waiter')}</span>
            </div>
          </div>
          <div class="lp-user-bar">
            <button type="button" class="lp-btn ghost" id="wp-audio-btn" title="Toggle Audio Alerts"></button>
            <button type="button" class="lp-btn ghost" id="wp-refresh-btn" title="Refresh Now">↻ Sync</button>
            <button type="button" class="lp-btn ghost" id="wp-logout-btn">Logout</button>
          </div>
        </div>
        <div class="wp-summary-bar">
          <div class="wp-summary-pills" id="wp-summary-pills"></div>
          <span class="lp-badge brand" id="wp-sync-stamp">Live 10s sync</span>
        </div>
      </header>

      <main class="lp-main">
        <div id="pt-alerts" class="wp-alerts"></div>
        <div id="wp-workspace" class="wp-workspace">
          <section class="wp-floor-col">
            <div class="wp-toolbar lp-card" style="padding:12px 14px;">
              <div class="wp-filter-row">
                <div class="wp-chip-group" id="wp-zone-tabs" role="tablist" aria-label="Floor Zones">
                  <button type="button" class="wp-chip active" data-zone="all">All (1–19)</button>
                  <button type="button" class="wp-chip" data-zone="indoor">Indoor (1–10)</button>
                  <button type="button" class="wp-chip" data-zone="ac">AC Hall (11–15)</button>
                  <button type="button" class="wp-chip" data-zone="garden">Garden (16–19)</button>
                </div>
                <div class="wp-chip-group" id="wp-status-tabs" role="tablist" aria-label="Table Status Filter">
                  <button type="button" class="wp-chip sm active" data-status="all">All</button>
                  <button type="button" class="wp-chip sm" data-status="free">Free</button>
                  <button type="button" class="wp-chip sm" data-status="occupied">Occupied</button>
                  <button type="button" class="wp-chip sm" data-status="ready">Kitchen Ready</button>
                  <button type="button" class="wp-chip sm" data-status="bill_due">🧾 Bill Requested</button>
                </div>
              </div>
            </div>
            <div id="pt-tables" class="wp-tables-grid">
              <div class="lp-card wp-empty">Loading 19-table floor plan…</div>
            </div>
          </section>
          <aside id="pt-waiter-panel" class="wp-panel-wrap"></aside>
        </div>
      </main>
    </div>`;

  const audioBtn = root.querySelector('#wp-audio-btn');
  const syncAudioButton = () => {
    if (!audioBtn) return;
    audioBtn.textContent = audioEnabled ? '🔔 Bell ON' : '🔕 Bell Muted';
  };
  syncAudioButton();

  audioBtn?.addEventListener('click', () => {
    audioEnabled = !audioEnabled;
    try {
      localStorage.setItem(AUDIO_STORAGE_KEY, audioEnabled ? '1' : '0');
    } catch {}
    syncAudioButton();
    if (audioEnabled) {
      ensureAudioCtx();
      playChime('ready');
      notify('Audio alerts enabled');
    } else {
      notify('Audio alerts muted');
    }
  });

  root.querySelector('#wp-logout-btn')?.addEventListener('click', () => onLogout?.());
  root.querySelector('#wp-refresh-btn')?.addEventListener('click', () => refresh(true));

  root.querySelector('#wp-zone-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-zone]');
    if (!btn) return;
    zoneFilter = btn.dataset.zone || 'all';
    root.querySelectorAll('#wp-zone-tabs [data-zone]').forEach((b) => b.classList.toggle('active', b === btn));
    renderTiles();
  });

  root.querySelector('#wp-status-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-status]');
    if (!btn) return;
    statusFilter = btn.dataset.status || 'all';
    root.querySelectorAll('#wp-status-tabs [data-status]').forEach((b) => b.classList.toggle('active', b === btn));
    renderTiles();
  });

  // ── Data Loaders ──
  const loadLiveMenu = async (force = false) => {
    if (cachedMenu && !force) return cachedMenu;
    try {
      const res = await fetch(resolveApiUrl('/api/menu'));
      const json = await res.json().catch(() => ({}));
      cachedMenu = mergeMenuWithOverrides(menuItems, json?.data || []);
    } catch {
      cachedMenu = cachedMenu || mergeMenuWithOverrides(menuItems, []);
    }
    return cachedMenu;
  };

  const loadTableOrders = async () => {
    const rows = await staffFetch('/api/orders', { query: { orderType: 'table', limit: '200' } });
    return Array.isArray(rows) ? rows : [];
  };

  const loadGuestCallNotifications = async () => {
    try {
      const rows = await staffFetch('/api/db', {
        method: 'POST',
        body: {
          action: 'select',
          table: 'notifications',
          options: { sort: { created_at: -1 }, limit: 20 }
        }
      });
      const list = Array.isArray(rows) ? rows : [];
      return list.filter(isWaiterCallNotification);
    } catch {
      return guestCallAlerts;
    }
  };

  const setStatusFilter = (nextStatus) => {
    statusFilter = nextStatus || 'all';
    root.querySelectorAll('#wp-status-tabs [data-status]').forEach((b) =>
      b.classList.toggle('active', b.dataset.status === statusFilter)
    );
    renderTiles();
  };

  // ── Summary Pills (Interactive KPI Pills) ──
  const renderSummaryPills = () => {
    const host = root.querySelector('#wp-summary-pills');
    if (!host) return;
    const freeCount = latestStates.filter((t) => t.state === 'free').length;
    const occCount = latestStates.filter((t) => t.state === 'occupied').length;
    const readyCount = latestStates.filter((t) => t.state === 'ready').length;
    const billCount = latestStates.filter((t) => t.billRequested).length;
    host.innerHTML = `
      <button type="button" class="wp-sum-pill free" data-kpi-status="free" style="border:none;cursor:pointer;">Free: ${freeCount}</button>
      <button type="button" class="wp-sum-pill occ" data-kpi-status="occupied" style="border:none;cursor:pointer;">Occupied: ${occCount}</button>
      <button type="button" class="wp-sum-pill ready" data-kpi-status="ready" style="border:none;cursor:pointer;">🍲 Kitchen Ready: ${readyCount}</button>
      <button type="button" class="wp-sum-pill bill" data-kpi-status="bill_due" style="border:none;cursor:pointer;">🧾 Bill Requested: ${billCount}</button>`;
    host.querySelectorAll('[data-kpi-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.kpiStatus;
        setStatusFilter(statusFilter === next ? 'all' : next);
      });
    });
  };

  // ── Mark Served Helper (clears Kitchen Ready banner while keeping unpaid table bill open) ──
  const markTableReadyOrdersServed = async (tbl) => {
    if (!tbl) return;
    const tok = readyTokenForTable(tbl);
    if (tok) ackedReadyTokens.add(tok);
    const readyOrders = (tbl.orders || []).filter(
      (o) => o.status === 'ready' && !String(o.notes || '').includes('[SERVED]')
    );
    for (const ord of readyOrders) {
      const nextNotes = `${String(ord.notes || '').trim()} [SERVED]`.trim();
      ord.notes = nextNotes;
      staffFetch('/api/orders', {
        method: 'PATCH',
        body: { id: ord.id, notes: nextNotes }
      }).catch(() => {});
    }
    notify(`Table ${tbl.table} marked Served (bill remains open until settled at counter)`);
    renderAlerts();
    renderTiles();
    if (selectedTable === tbl.table) await renderSelectedPanel();
  };

  // ── Live Alerts Strip (#pt-alerts) ──
  const readyTokenForTable = (tbl) =>
    tbl.orders
      .filter((o) => o.status === 'ready' && !String(o.notes || '').includes('[SERVED]'))
      .map((o) => `${o.id}:${o.updated_at || o.created_at || ''}`)
      .sort()
      .join('|');

  const renderAlerts = () => {
    const alertsHost = root.querySelector('#pt-alerts');
    if (!alertsHost) return;
    if (!can('waiter.alerts')) {
      alertsHost.innerHTML = '';
      return;
    }

    const readyTables = latestStates.filter((t) => {
      if (t.state !== 'ready') return false;
      const tok = readyTokenForTable(t);
      return tok && !ackedReadyTokens.has(tok);
    });

    const cards = [];
    for (const t of readyTables) {
      const tok = readyTokenForTable(t);
      const readyCount = t.orders.filter((o) => o.status === 'ready').length;
      const zoneLabel = ZONE_META[getTableZone(t.table)].label;
      cards.push(`
        <div class="wp-alert-card ready">
          <div class="wp-alert-main">
            <span class="wp-alert-icon">🍲</span>
            <div>
              <div style="font-weight:800;">Food Ready · Table ${t.table} (${esc(zoneLabel)})</div>
              <div style="font-size:0.82rem;opacity:0.9;">${readyCount} ready round${readyCount > 1 ? 's' : ''} waiting at Kitchen pass</div>
            </div>
          </div>
          <div class="wp-alert-actions">
            <button type="button" class="lp-btn ghost sm" data-open-table="${t.table}" style="border-color:#15803d;color:#14532d;background:#fff;">Open T${t.table}</button>
            <button type="button" class="lp-btn success sm" data-ack-ready="${esc(tok)}" data-ready-table="${t.table}">✓ Mark Served</button>
          </div>
        </div>`);
    }

    for (const n of guestCallAlerts) {
      const tblNum = extractTableNumberFromNotif(n);
      const ago = formatElapsedMinutes(n.created_at);
      cards.push(`
        <div class="wp-alert-card call">
          <div class="wp-alert-main">
            <span class="wp-alert-icon">🔔</span>
            <div>
              <div style="font-weight:800;">${esc(n.title || (tblNum ? `Table ${tblNum} Call` : 'Guest Call'))}${ago ? ` · <span style="font-weight:600;">${esc(ago)} ago</span>` : ''}</div>
              <div style="font-size:0.82rem;opacity:0.9;">${esc(n.message || n.description || 'Guest requested waiter assistance')}</div>
            </div>
          </div>
          <div class="wp-alert-actions">
            ${tblNum ? `<button type="button" class="lp-btn ghost sm" data-open-table="${tblNum}" style="border-color:#b45309;color:#78350f;background:#fff;">Open T${tblNum}</button>` : ''}
            <button type="button" class="lp-btn warn sm" data-ack-notif="${esc(n.id)}">✓ Acknowledge</button>
          </div>
        </div>`);
    }

    alertsHost.innerHTML = cards.join('');

    alertsHost.querySelectorAll('[data-open-table]').forEach((b) => {
      b.addEventListener('click', () => {
        selectedTable = Number(b.dataset.openTable);
        renderTiles();
        renderSelectedPanel();
      });
    });

    alertsHost.querySelectorAll('[data-ack-ready]').forEach((b) => {
      b.addEventListener('click', () => {
        const tblNum = Number(b.dataset.readyTable);
        const tbl = latestStates.find((t) => t.table === tblNum);
        if (tbl) {
          markTableReadyOrdersServed(tbl);
        } else {
          const tok = b.dataset.ackReady;
          if (tok) ackedReadyTokens.add(tok);
          notify(`Table ${tblNum} marked Served`);
          renderAlerts();
        }
      });
    });

    alertsHost.querySelectorAll('[data-ack-notif]').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.dataset.ackNotif;
        if (!id) return;
        b.disabled = true;
        try {
          await staffFetch('/api/db', {
            method: 'POST',
            body: {
              action: 'update',
              table: 'notifications',
              filter: { id },
              updates: { is_read: true }
            }
          });
          guestCallAlerts = guestCallAlerts.filter((item) => String(item.id) !== String(id));
          notify('Guest request acknowledged');
          renderAlerts();
        } catch (err) {
          notify(err.message || 'Could not acknowledge alert', true);
          b.disabled = false;
        }
      });
    });
  };

  // ── 19-Table Floor Plan Grid (#pt-tables) ──
  const renderTiles = () => {
    const grid = root.querySelector('#pt-tables');
    const workspace = root.querySelector('#wp-workspace');
    if (workspace) workspace.classList.toggle('has-selection', Boolean(selectedTable));
    if (!grid) return;

    const nowMs = Date.now();
    const visible = latestStates.filter((t) => {
      if (zoneFilter !== 'all' && getTableZone(t.table) !== zoneFilter) return false;
      if (statusFilter === 'free' && t.state !== 'free') return false;
      if (statusFilter === 'occupied' && t.state !== 'occupied') return false;
      if (statusFilter === 'ready' && t.state !== 'ready') return false;
      if (statusFilter === 'bill_due' && !t.billRequested) return false;
      return true;
    });

    if (!visible.length) {
      grid.innerHTML = `<div class="lp-card wp-empty" style="grid-column:1/-1;">No tables match the current zone/status filter.</div>`;
      return;
    }

    grid.innerHTML = visible
      .map((t) => {
        const zone = ZONE_META[getTableZone(t.table)];
        const total = t.orders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
        const earliest = getEarliestOrderTime(t.orders);
        const elapsed = earliest ? formatElapsedMinutes(earliest, nowMs) : '';
        const sel = t.table === selectedTable ? ' selected' : '';
        const billCls = t.billRequested ? ' bill-requested' : '';
        return `
          <button type="button" class="pt-table-tile ${t.state}${billCls}${sel}" data-table="${t.table}">
            <div class="wp-tile-top">
              <span class="wp-tile-num">T${t.table}</span>
              <span class="wp-tile-zone">${esc(zone.label)}</span>
            </div>
            <div class="wp-tile-mid">
              ${
                t.orders.length
                  ? `<span class="wp-round-badge">R${t.orders.length}</span><span>${elapsed ? `⏱ ${esc(elapsed)}` : 'Active'}</span>`
                  : `<span class="lp-muted">Free</span><span></span>`
              }
            </div>
            <div class="wp-tile-bottom">
              <span>${t.state === 'ready' ? '🍲 Ready' : t.state === 'occupied' ? 'Seated' : 'Available'}</span>
              <span>${t.orders.length ? inr(total) : '—'}</span>
            </div>
            ${t.billRequested ? `<span class="wp-bill-pill">🧾 Bill Due</span>` : ''}
          </button>`;
      })
      .join('');

    grid.querySelectorAll('[data-table]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedTable = Number(btn.dataset.table);
        renderTiles();
        renderSelectedPanel();
        if (window.innerWidth <= 980) {
          root.querySelector('#pt-waiter-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  };

  // ── Menu & KOT Cart Renderer ──
  const buildTicketsHtml = (tbl) => {
    if (!tbl.orders.length) {
      return '<p class="lp-muted" style="margin:4px 0;font-size:0.86rem;">Table is currently free. Add dishes below to fire Round 1 KOT.</p>';
    }
    const sorted = [...tbl.orders].sort((a, b) => Date.parse(a.created_at || 0) - Date.parse(b.created_at || 0));
    const fin = computeTableFinancials(sorted);
    const roundsHtml = sorted
      .map((o, idx) => {
        const itemsHtml = (o.items || []).length
          ? (o.items || [])
              .map(
                (it) => `<li>
                  <span>${esc(it.quantity ?? it.qty ?? 1)} × ${esc(it.item_name || it.name || 'Item')}</span>
                  <span>${inr(it.line_total || (Number(it.unit_price ?? it.price) || 0) * (Number(it.quantity ?? it.qty) || 1))}</span>
                </li>`
              )
              .join('')
          : `<li><span class="lp-muted">Items synced</span><span>${inr(o.total_amount)}</span></li>`;
        const statusCls = o.status === 'ready' ? 'ok' : o.status === 'preparing' ? 'warn' : '';
        return `
          <div class="wp-round-card">
            <div class="wp-round-top">
              <span><b>Round ${idx + 1}</b> · #${esc(o.order_number || String(o.id).slice(0, 6))}</span>
              <span style="display:flex;align-items:center;gap:6px;">
                <span class="lp-muted">${esc(formatElapsedMinutes(o.created_at) || 'now')}</span>
                <span class="lp-badge ${statusCls}">${esc(String(o.status || 'pending').toUpperCase())}</span>
              </span>
            </div>
            <ul class="wp-round-items">${itemsHtml}</ul>
          </div>`;
      })
      .join('');

    return `
      ${roundsHtml}
      <div class="wp-totals-box">
        <div class="wp-totals-row"><span>Subtotal (${sorted.length} round${sorted.length > 1 ? 's' : ''})</span><span>${inr(fin.subtotal)}</span></div>
        <div class="wp-totals-row"><span>${fin.isEstimatedGst ? 'Est. GST (5%)' : 'GST'}</span><span>${inr(fin.gstAmount)}</span></div>
        <div class="wp-totals-row grand"><span>Running Total</span><span>${inr(fin.displayTotal)}</span></div>
      </div>`;
  };

  const drawMenuAndCart = (panel, tbl) => {
    const items = cachedMenu || [];
    const term = menuSearch.trim().toLowerCase();

    // Category tabs
    const catHost = panel.querySelector('#wp-menu-cats');
    if (catHost) {
      const availableCats = new Set(items.map((i) => i.category));
      const orderedCats = categoryTabOrder.filter((c) => availableCats.has(c));
      catHost.innerHTML = [
        `<button type="button" class="wp-chip sm ${menuCategory === 'all' ? 'active' : ''}" data-cat="all">All</button>`,
        ...orderedCats.map(
          (c) => `<button type="button" class="wp-chip sm ${menuCategory === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(categoryLabels[c] || c)}</button>`
        )
      ].join('');
      catHost.querySelectorAll('[data-cat]').forEach((b) => {
        b.addEventListener('click', () => {
          menuCategory = b.dataset.cat || 'all';
          drawMenuAndCart(panel, tbl);
        });
      });
    }

    // Menu items list
    const visible = items
      .filter((i) => {
        if (menuCategory !== 'all' && i.category !== menuCategory) return false;
        if (dietFilter === 'veg' && !isVegDish(i)) return false;
        if (dietFilter === 'nonveg' && isVegDish(i)) return false;
        if (term && !i.name.toLowerCase().includes(term) && !String(categoryLabels[i.category] || i.category).toLowerCase().includes(term)) {
          return false;
        }
        return true;
      })
      .slice(0, 40);

    const menuHost = panel.querySelector('#pt-waiter-menu');
    if (menuHost) {
      menuHost.innerHTML = visible.length
        ? visible
            .map((i) => {
              const veg = isVegDish(i);
              return `
                <div class="wp-dish-row ${i.available ? '' : 'sold-out'}">
                  <div class="wp-dish-info">
                    <div class="wp-dish-name">
                      <span class="wp-veg-dot ${veg ? '' : 'nonveg'}" title="${veg ? 'Veg' : 'Non-Veg'}"></span>
                      <span>${esc(i.emoji)} ${esc(i.name)}</span>
                      ${!i.available ? `<span class="lp-badge bad">Sold Out</span>` : ''}
                    </div>
                    <div class="lp-muted" style="font-size:0.78rem;margin-top:2px;">
                      ${esc(categoryLabels[i.category] || i.category)} · <b>${inr(i.price)}</b>
                    </div>
                  </div>
                  <button type="button" class="lp-btn sm" data-add-id="${i.id}" ${i.available ? '' : 'disabled'} style="background:var(--wp-accent);">
                    ${i.available ? '+ Add' : 'Out'}
                  </button>
                </div>`;
            })
            .join('')
        : '<div class="wp-empty">No matching dishes found.</div>';

      menuHost.querySelectorAll('[data-add-id]').forEach((b) => {
        b.addEventListener('click', () => {
          const item = items.find((m) => m.id === Number(b.dataset.addId));
          if (!item || !item.available) return;
          const cartKey = `${item.id}::${activePortion}`;
          const prev = waiterCart.get(cartKey);
          waiterCart.set(cartKey, { item, qty: (prev?.qty || 0) + 1, portion: activePortion });
          drawMenuAndCart(panel, tbl);
        });
      });
    }

    // Cart list
    const cartHost = panel.querySelector('#pt-waiter-cart');
    if (cartHost) {
      const entries = [...waiterCart.entries()];
      const roundSubtotal = entries.reduce((sum, [, e]) => sum + e.item.price * e.qty, 0);
      const nextRound = (tbl?.orders?.length || 0) + 1;

      cartHost.innerHTML = entries.length
        ? `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <b style="font-size:0.84rem;color:#115e59;">Round ${nextRound} Cart (${entries.reduce((s, [, e]) => s + e.qty, 0)} items)</b>
              <button type="button" id="wp-clear-cart-btn" class="lp-btn ghost sm" style="min-height:28px;padding:0 8px;font-size:0.74rem;">Clear</button>
           </div>` +
          entries
            .map(
              ([key, { item, qty, portion }]) => `
              <div class="wp-cart-row">
                <div style="min-width:0;flex:1;">
                  <b>${esc(item.name)}${portion && portion !== 'Standard' ? ` (${esc(portion)})` : ''}</b>
                  <div class="lp-muted" style="font-size:0.76rem;">${inr(item.price)} × ${qty} = <b>${inr(item.price * qty)}</b></div>
                </div>
                <div class="wp-qty-ctrl">
                  <button type="button" class="wp-qty-btn" data-dec-key="${esc(key)}" aria-label="Decrease">−</button>
                  <span style="min-width:18px;text-align:center;font-weight:800;">${qty}</span>
                  <button type="button" class="wp-qty-btn plus" data-inc-key="${esc(key)}" aria-label="Increase">+</button>
                </div>
              </div>`
            )
            .join('') +
          `<div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-weight:800;font-size:0.9rem;">
            <span>Round ${nextRound} Subtotal</span>
            <span>${inr(roundSubtotal)}</span>
          </div>`
        : `<p class="lp-muted" style="margin:0;font-size:0.82rem;">Tap dishes above to build Round ${nextRound} KOT.</p>`;

      cartHost.querySelector('#wp-clear-cart-btn')?.addEventListener('click', () => {
        waiterCart.clear();
        drawMenuAndCart(panel, tbl);
      });

      cartHost.querySelectorAll('[data-dec-key]').forEach((b) => {
        b.addEventListener('click', () => {
          const key = b.dataset.decKey;
          const cur = waiterCart.get(key);
          if (!cur) return;
          if (cur.qty <= 1) waiterCart.delete(key);
          else waiterCart.set(key, { ...cur, qty: cur.qty - 1 });
          drawMenuAndCart(panel, tbl);
        });
      });

      cartHost.querySelectorAll('[data-inc-key]').forEach((b) => {
        b.addEventListener('click', () => {
          const key = b.dataset.incKey;
          const cur = waiterCart.get(key);
          if (!cur) return;
          waiterCart.set(key, { ...cur, qty: cur.qty + 1 });
          drawMenuAndCart(panel, tbl);
        });
      });

      const sendBtn = panel.querySelector('#pt-send-kot-btn');
      if (sendBtn) {
        const totalQty = entries.reduce((s, [, e]) => s + e.qty, 0);
        sendBtn.disabled = entries.length === 0;
        sendBtn.textContent = entries.length
          ? `🍲 Send Round ${nextRound} KOT (${totalQty} items · ${inr(roundSubtotal)})`
          : '🍲 Send KOT to Kitchen';
      }
    }
  };

  // ── Table Service Drawer (#pt-waiter-panel) ──
  const renderSelectedPanel = async () => {
    const panel = root.querySelector('#pt-waiter-panel');
    if (!panel) return;
    if (!selectedTable) {
      panel.innerHTML = '';
      return;
    }

    const tbl = latestStates.find((t) => t.table === selectedTable) || {
      table: selectedTable,
      state: 'free',
      orders: [],
      billRequested: false
    };
    const zone = ZONE_META[getTableZone(tbl.table)];
    const otherTables = latestStates.filter((t) => t.table !== selectedTable);

    panel.innerHTML = `
      <div class="wp-drawer">
        <div class="wp-drawer-head">
          <div>
            <h3 class="wp-drawer-title" id="wp-drawer-title">
              <span>Table ${tbl.table}</span>
              <span class="lp-badge brand">${esc(zone.label)}</span>
              <span class="lp-badge ${tbl.state === 'ready' ? 'ok' : tbl.state === 'occupied' ? 'warn' : ''}">${esc(tbl.state.toUpperCase())}</span>
              ${tbl.orders.length ? `<span class="lp-badge brand">R${tbl.orders.length}</span>` : ''}
              ${tbl.billRequested ? `<span class="lp-badge bad">🧾 BILL DUE</span>` : ''}
            </h3>
          </div>
          <button type="button" class="lp-btn ghost sm" id="pt-waiter-close" style="color:#fff;border-color:rgba(255,255,255,0.45);">✕ Close</button>
        </div>

        <div class="wp-drawer-body">
          <div class="wp-section">
            <div class="wp-section-head">
              <h4>Running Table Summary</h4>
              ${tbl.orders.length ? `<span class="lp-badge">${tbl.orders.length} Round${tbl.orders.length > 1 ? 's' : ''}</span>` : ''}
            </div>
            <div id="pt-waiter-tickets">${buildTicketsHtml(tbl)}</div>
            ${
              tbl.orders.length
                ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
                    ${
                      readyTokenForTable(tbl)
                        ? `<button type="button" class="lp-btn success" id="wp-mark-served-btn" style="flex:1;min-width:140px;">✓ Mark Served</button>`
                        : ''
                    }
                    ${
                      can('waiter.bill_request')
                        ? `<button type="button" class="lp-btn warn" id="pt-bill-req-btn" style="flex:1;min-width:160px;">
                            ${tbl.billRequested ? '🧾 Resend Bill Request' : '🧾 Request Bill'}
                          </button>`
                        : ''
                    }
                  </div>`
                : ''
            }
          </div>

          ${
            can('waiter.take_order')
              ? `<div class="wp-section" id="pt-take-order-wrap">
                  <div class="wp-section-head">
                    <h4>Quick KOT · Round ${tbl.orders.length + 1}</h4>
                    <div class="wp-chip-group" id="wp-diet-chips" aria-label="Diet Filter">
                      <button type="button" class="wp-chip sm ${dietFilter === 'all' ? 'active' : ''}" data-diet="all">All</button>
                      <button type="button" class="wp-chip sm ${dietFilter === 'veg' ? 'active' : ''}" data-diet="veg">🟢 Veg</button>
                      <button type="button" class="wp-chip sm ${dietFilter === 'nonveg' ? 'active' : ''}" data-diet="nonveg">🔴 Non-Veg</button>
                    </div>
                  </div>
                  <div class="wp-menu-controls">
                    <div class="wp-chip-group" id="wp-menu-cats"></div>
                    <div class="wp-search-row">
                      <input id="pt-menu-search" class="lp-input" type="search" placeholder="Search dishes (biryani, soup, naan)..." value="${esc(menuSearch)}" />
                    </div>
                    <div style="display:flex;flex-direction:column;gap:6px;">
                      <div class="wp-chip-group" id="wp-portion-chips" aria-label="Portion">
                        ${PORTION_OPTIONS.map(
                          (p) => `<button type="button" class="wp-chip sm ${activePortion === p ? 'active' : ''}" data-portion="${esc(p)}">${esc(p)}</button>`
                        ).join('')}
                      </div>
                      <div class="wp-chip-group" id="wp-spice-chips" aria-label="Spice & Dietary">
                        ${SPICE_CHIPS.map(
                          (s) => `<button type="button" class="wp-chip sm ${activeSpiceTags.has(s) ? 'active' : ''}" data-spice="${esc(s)}">${esc(s)}</button>`
                        ).join('')}
                      </div>
                    </div>
                  </div>
                  <div id="pt-waiter-menu" class="wp-menu-list">Loading menu…</div>
                  <div id="pt-waiter-cart" class="wp-cart-box"></div>
                  <input id="pt-order-notes" class="lp-input" style="margin-top:10px;" placeholder="Kitchen instructions (e.g. serve starters first)..." value="${esc(orderNotes)}" />
                  <button type="button" class="lp-btn success" id="pt-send-kot-btn" style="width:100%;margin-top:10px;" disabled>🍲 Send KOT to Kitchen</button>
                </div>`
              : ''
          }

          ${
            can('waiter.table_transfer') && tbl.orders.length
              ? `<div class="wp-section" id="pt-transfer-wrap">
                  <div class="wp-section-head">
                    <h4>Table Transfer / Swap</h4>
                    <span class="lp-badge warn">Admin Enabled</span>
                  </div>
                  <div class="wp-transfer-grid">
                    <select id="pt-transfer-target" class="lp-select">
                      ${otherTables
                        .map((t) => {
                          const z = ZONE_META[getTableZone(t.table)].label;
                          return `<option value="${t.table}" data-free="${t.state === 'free'}">Table ${t.table} · ${esc(z)} (${t.state === 'free' ? 'Free → Transfer' : 'Occupied → Swap'})</option>`;
                        })
                        .join('')}
                    </select>
                    <input id="pt-transfer-reason" class="lp-input" placeholder="Reason (optional, e.g. guest wants AC Hall)" />
                    <button type="button" class="lp-btn" id="pt-transfer-btn" style="background:var(--wp-accent);">⇄ Move / Swap Table</button>
                  </div>
                </div>`
              : ''
          }
        </div>
      </div>`;

    panel.querySelector('#pt-waiter-close')?.addEventListener('click', () => {
      selectedTable = null;
      renderTiles();
      renderSelectedPanel();
    });

    panel.querySelector('#wp-mark-served-btn')?.addEventListener('click', () => {
      markTableReadyOrdersServed(tbl);
    });

    const billBtn = panel.querySelector('#pt-bill-req-btn');
    if (billBtn) {
      billBtn.addEventListener('click', async () => {
        const latestOrder = tbl.orders[tbl.orders.length - 1] || tbl.orders[0];
        if (!latestOrder) return;
        billBtn.disabled = true;
        try {
          await staffFetch('/api/orders', {
            method: 'PATCH',
            body: {
              id: latestOrder.id,
              ticket_status: 'HOLD',
              notes: buildBillRequestNote(latestOrder.notes, me?.email || me?.name || 'Waiter')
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
                p_notes: `Bill requested by ${me?.email || me?.name || 'Waiter'}`
              }
            }
          }).catch(() => {});
          notify(`Bill requested at Counter for Table ${tbl.table}`);
          await refresh(true);
        } catch (err) {
          notify(err.message || 'Bill request failed', true);
          billBtn.disabled = false;
        }
      });
    }

    const transferBtn = panel.querySelector('#pt-transfer-btn');
    if (transferBtn) {
      transferBtn.addEventListener('click', async () => {
        const sel = panel.querySelector('#pt-transfer-target');
        const targetNum = Number(sel?.value);
        const targetIsFree = sel?.selectedOptions?.[0]?.dataset?.free === 'true';
        const reason = panel.querySelector('#pt-transfer-reason')?.value?.trim() || 'Waiter floor transfer';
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
          notify(targetIsFree ? `Moved Table ${tbl.table} → Table ${targetNum}` : `Swapped Table ${tbl.table} ⇄ Table ${targetNum}`);
          selectedTable = targetNum;
          await refresh(true);
        } catch (err) {
          notify(err.message || 'Table transfer failed', true);
          transferBtn.disabled = false;
        }
      });
    }

    if (can('waiter.take_order')) {
      await loadLiveMenu();
      drawMenuAndCart(panel, tbl);

      panel.querySelector('#wp-diet-chips')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-diet]');
        if (!b) return;
        dietFilter = b.dataset.diet || 'all';
        panel.querySelectorAll('#wp-diet-chips [data-diet]').forEach((el) => el.classList.toggle('active', el === b));
        drawMenuAndCart(panel, tbl);
      });

      panel.querySelector('#pt-menu-search')?.addEventListener('input', (e) => {
        menuSearch = e.target.value;
        drawMenuAndCart(panel, tbl);
      });

      panel.querySelector('#wp-portion-chips')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-portion]');
        if (!b) return;
        activePortion = b.dataset.portion || 'Standard';
        panel.querySelectorAll('#wp-portion-chips [data-portion]').forEach((el) => el.classList.toggle('active', el === b));
      });

      panel.querySelector('#wp-spice-chips')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-spice]');
        if (!b) return;
        const val = b.dataset.spice;
        if (!val) return;
        if (activeSpiceTags.has(val)) activeSpiceTags.delete(val);
        else activeSpiceTags.add(val);
        b.classList.toggle('active', activeSpiceTags.has(val));
      });

      panel.querySelector('#pt-order-notes')?.addEventListener('input', (e) => {
        orderNotes = e.target.value;
      });

      panel.querySelector('#pt-send-kot-btn')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const entries = [...waiterCart.values()];
        if (!entries.length) return;
        const nextRound = tbl.orders.length + 1;
        btn.disabled = true;
        try {
          await staffFetch('/api/orders', {
            method: 'POST',
            body: {
              orderType: 'table',
              tableNumber: tbl.table,
              tableZone: getTableZone(tbl.table),
              customerName: `Table ${tbl.table}`,
              items: entries.map(({ item, qty, portion }) => ({
                id: item.id,
                name: portion && portion !== 'Standard' ? `${item.name} (${portion})` : item.name,
                price: item.price,
                quantity: qty
              })),
              notes: buildWaiterKotNotes({
                spiceLevel: [...activeSpiceTags].join(', '),
                baseNotes: orderNotes,
                roundNum: nextRound
              })
            }
          });
          waiterCart.clear();
          orderNotes = '';
          activeSpiceTags.clear();
          activePortion = 'Standard';
          notify(`KOT sent to Kitchen for Table ${tbl.table} (Round ${nextRound})`);
          await refresh(true);
        } catch (err) {
          notify(err.message || 'Failed to send KOT', true);
          btn.disabled = false;
        }
      });
    }
  };

  // ── Background Refresh & Polling (10s) ──
  const refresh = async (forceMenu = false) => {
    try {
      const [orders, notifs] = await Promise.all([
        loadTableOrders(),
        can('waiter.alerts') ? loadGuestCallNotifications() : Promise.resolve([])
      ]);
      if (forceMenu) await loadLiveMenu(true);

      latestStates = buildTableStates(orders, TABLE_COUNT);
      guestCallAlerts = notifs;

      // Detect newly ready tables / new guest calls for gentle WebAudio chime
      let shouldChimeReady = false;
      let shouldChimeCall = false;
      for (const t of latestStates) {
        if (t.state === 'ready') {
          const tok = readyTokenForTable(t);
          if (tok && !seenReadyTokens.has(tok)) {
            seenReadyTokens.add(tok);
            if (firstPollDone) shouldChimeReady = true;
          }
        }
      }
      for (const n of guestCallAlerts) {
        if (n?.id && !seenNotifIds.has(n.id)) {
          seenNotifIds.add(n.id);
          if (firstPollDone) shouldChimeCall = true;
        }
      }
      firstPollDone = true;

      if (can('waiter.alerts')) {
        if (shouldChimeCall) playChime('call');
        else if (shouldChimeReady) playChime('ready');
      }

      renderSummaryPills();
      renderAlerts();
      renderTiles();

      const stampEl = root.querySelector('#wp-sync-stamp');
      if (stampEl) {
        const d = new Date();
        stampEl.textContent = `Synced ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
      }

      // Preserve active cart & focused inputs on 10s background poll
      if (selectedTable) {
        const panel = root.querySelector('#pt-waiter-panel');
        const activeFocused = panel && panel.contains(document.activeElement);
        if (waiterCart.size === 0 && !activeFocused) {
          await renderSelectedPanel();
        } else if (panel) {
          const tbl = latestStates.find((t) => t.table === selectedTable);
          const ticketsEl = panel.querySelector('#pt-waiter-tickets');
          if (tbl && ticketsEl) ticketsEl.innerHTML = buildTicketsHtml(tbl);
        }
      }
    } catch (err) {
      const grid = root.querySelector('#pt-tables');
      if (grid) {
        grid.innerHTML = `<div class="lp-card" style="grid-column:1/-1;color:var(--lp-red);font-weight:700;">${esc(err.message || 'Failed to load floor plan')}</div>`;
      }
    }
  };

  refresh();
  const pollTimer = setInterval(() => {
    if (!document.hidden) refresh();
  }, POLL_MS);

  const onVisibilityChange = () => {
    if (!document.hidden) refresh();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    destroy() {
      clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}
