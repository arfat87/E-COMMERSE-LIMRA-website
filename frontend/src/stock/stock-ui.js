// ═════════════════════════════════════════════════════════════════════
// STOCK UI CONTROLLER — Streamlined, English-first, High Readability
// ═════════════════════════════════════════════════════════════════════

import { stockStore, triggerLowStockAlertCheck } from './stock-data.js';
import {
  CATEGORIES,
  CATEGORY_ICONS,
  getWeekInfo,
  shiftWeek,
  computePeriod,
  computeNow,
  previewOut,
  getItemLots,
  inr,
  fmtQty,
  dayKey,
  todayKey,
  dayName,
  shortDate,
  startOfDay,
  endOfDay,
  parseEntryDate,
  safeNum
} from './stock-engine.js';

let currentWeek = getWeekInfo(new Date());
let activeTab = 'weekly'; // 'weekly' | 'daily' | 'items' | 'reports'
let selectedDailyDate = todayKey();
let itemSearchQuery = '';
let categoryFilter = 'all';
let movementOnlyFilter = false;
let lowStockOnlyFilter = false;
let showArchivedItems = false;
let weeklyMovementFilter = 'all'; // 'all' | 'in' | 'out'
let moreMenuOpen = false;
const STK_PAGE_SIZE = 25;
let weeklyPage = 1;
let dailyPage = 1;
let itemsPage = 1;

function paginateRows(rows, page, pageSize = STK_PAGE_SIZE) {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page || 1), totalPages);
  const start = (safePage - 1) * pageSize;
  return { slice: rows.slice(start, start + pageSize), page: safePage, totalPages, total, start };
}

function renderStkPagination(target, page, totalPages, total, label = 'items') {
  if (totalPages <= 1) return '';
  return `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:0.65rem 1rem;border-top:1px solid #e2e8f0;background:#f8fafc;font-size:0.78rem;color:#475569;flex-wrap:wrap;gap:0.5rem;">
      <span>Page <strong>${page}</strong> of <strong>${totalPages}</strong> (${total} ${escapeHtml(label)})</span>
      <div style="display:flex;gap:0.4rem;">
        <button type="button" class="stk-btn-icon" data-stk-page-target="${escapeHtml(target)}" data-stk-page="${page - 1}" ${page <= 1 ? 'disabled style="opacity:0.45;cursor:not-allowed;"' : ''}>◀ Prev</button>
        <button type="button" class="stk-btn-icon" data-stk-page-target="${escapeHtml(target)}" data-stk-page="${page + 1}" ${page >= totalPages ? 'disabled style="opacity:0.45;cursor:not-allowed;"' : ''}>Next ▶</button>
      </div>
    </div>
  `;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAllCategories(data, period = null) {
  const set = new Set(CATEGORIES);
  (data?.items || []).forEach(i => {
    if (i.category && String(i.category).trim()) set.add(String(i.category).trim());
  });
  if (period?.byCategory) {
    Object.keys(period.byCategory).forEach(cat => {
      if (cat && String(cat).trim()) set.add(String(cat).trim());
    });
  }
  return Array.from(set);
}

function formatMovementDateTime(dateVal, createdVal) {
  if (!dateVal && !createdVal) return '—';
  const d = dateVal ? parseEntryDate(dateVal, createdVal) : new Date(createdVal);
  const dateStr = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  if (createdVal) {
    const timeStr = new Date(createdVal).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    return `${escapeHtml(dateStr)} <span style="font-size:0.75rem;color:#64748b;display:block;">${escapeHtml(timeStr)}</span>`;
  }
  return escapeHtml(dateStr);
}

let _stockUiInitialized = false;
let _globalClickBound = false;
let _lastStockSyncTime = 0;

// ───────────── Mount / Initialization ─────────────
export function initStockUI() {
  const panel = document.getElementById('panel-stock');
  if (!panel) return;

  if (!_globalClickBound && typeof document !== 'undefined') {
    _globalClickBound = true;
    document.addEventListener('click', (e) => {
      if (moreMenuOpen && !e.target?.closest?.('.stk-dropdown')) {
        moreMenuOpen = false;
        const menu = document.getElementById('stk-more-menu');
        if (menu) menu.style.display = 'none';
      }
    });
  }

  if (!_stockUiInitialized) {
    _stockUiInitialized = true;
    // Initial load from cache
    stockStore.loadCache();
    // Render initial frame
    render();
    // Subscribe to data updates (single persistent subscription)
    stockStore.subscribe(() => {
      render();
    });
    // Background fetch from database
    stockStore.syncDB();
    _lastStockSyncTime = Date.now();
    return;
  }

  // Already initialized: render cached stock data immediately (0ms latency, zero re-subscription)
  render();

  // Background refresh only if cache is older than 60 seconds
  const now = Date.now();
  if (now - _lastStockSyncTime > 60000) {
    _lastStockSyncTime = now;
    stockStore.syncDB();
  }
}

// ───────────── Main Render ─────────────
function render() {
  const panel = document.getElementById('panel-stock');
  if (!panel) return;

  const prevSearch = document.getElementById('stk-search-input');
  const hadSearchFocus = typeof document !== 'undefined' && document.activeElement === prevSearch;
  const selStart = hadSearchFocus ? prevSearch.selectionStart : null;
  const selEnd = hadSearchFocus ? prevSearch.selectionEnd : null;

  const data = stockStore.getData();
  const period = computePeriod(data, currentWeek.start, currentWeek.end);
  const nowData = computeNow(data);
  const liveValuation = nowData.totals.closeValue;
  const activeItems = data.items.filter(i => i.isAvailable !== false);
  const activeItemsCount = activeItems.length;
  const outOfStockItems = activeItems.filter(i => safeNum(i.storedQty, 0) <= 0);
  const lowStockItems = activeItems.filter(i => {
    const q = safeNum(i.storedQty, 0);
    const m = safeNum(i.min, 0);
    return q > 0 && m > 0 && q <= m;
  });
  const alertItems = [...outOfStockItems, ...lowStockItems];
  const mostUrgentSku = alertItems[0]?.sku || null;

  panel.innerHTML = `
    <div class="stk-wrap">
      <!-- 1. Top Header -->
      <div class="stk-header">
        <div class="stk-title-group">
          <h1 class="stk-title">Stock</h1>
          <span class="stk-badge ${data.dbStatus}">
            <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:currentColor;"></span>
            ${data.dbStatus === 'connected' ? 'Connected' : data.dbStatus === 'syncing' ? 'Syncing...' : 'Cached'}
          </span>
        </div>

        <!-- Week Navigator -->
        <div class="stk-week-nav">
          <button type="button" class="stk-btn-icon" id="stk-prev-week" title="Previous Week">◀</button>
          <span class="stk-week-label">
            ${escapeHtml(currentWeek.title)} (${escapeHtml(currentWeek.rangeLabel)})
          </span>
          <button type="button" class="stk-btn-icon" id="stk-next-week" title="Next Week">▶</button>
          <button type="button" class="stk-btn-icon" id="stk-current-week" style="margin-left:0.25rem;">This Week</button>
        </div>

        <!-- Action Buttons -->
        <div class="stk-actions">
          <button type="button" class="stk-btn-in" id="stk-btn-open-in">
            <span>+</span> Stock IN
          </button>
          <button type="button" class="stk-btn-out" id="stk-btn-open-out">
            <span>−</span> Stock OUT
          </button>

          <!-- More Options Dropdown -->
          <div class="stk-dropdown">
            <button type="button" class="stk-btn-subtle" id="stk-btn-more">
              <span>More ▾</span>
            </button>
            <div class="stk-dropdown-menu" id="stk-more-menu" style="display:${moreMenuOpen ? 'flex' : 'none'};">
              <button type="button" class="stk-dropdown-item" id="stk-act-add-item">
                <span>➕</span> Add New Item
              </button>
              <button type="button" class="stk-dropdown-item" id="stk-act-export-excel">
                <span>📊</span> Export Excel (.xlsx)
              </button>
              <button type="button" class="stk-dropdown-item" id="stk-act-export-pdf">
                <span>📄</span> Export PDF
              </button>
              <button type="button" class="stk-dropdown-item" id="stk-act-resync">
                <span>🔄</span> Re-Sync Database
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 1b. Prominent Low Stock / Out of Stock Alert Strip -->
      ${alertItems.length > 0 ? `
        <div id="stk-low-stock-strip" style="margin-bottom:0.9rem;padding:0.8rem 1rem;border-radius:12px;border:1px solid ${outOfStockItems.length > 0 ? '#fecaca' : '#fde68a'};background:${outOfStockItems.length > 0 ? 'linear-gradient(135deg,#fff1f2 0%,#fffbeb 100%)' : '#fffbeb'};display:flex;flex-direction:column;gap:0.65rem;box-shadow:0 1px 3px rgba(28,25,23,0.06);">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.65rem;">
            <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
              <span style="font-size:0.85rem;font-weight:800;color:${outOfStockItems.length > 0 ? '#b91c1c' : '#92400e'};">
                ${outOfStockItems.length > 0 ? '🔴' : '⚠️'} Inventory Alert:
              </span>
              ${outOfStockItems.length > 0 ? `<span class="stk-pill out" style="font-size:0.75rem;font-weight:800;">${outOfStockItems.length} Out of Stock</span>` : ''}
              ${lowStockItems.length > 0 ? `<span class="stk-pill low" style="font-size:0.75rem;font-weight:800;">${lowStockItems.length} Low Stock (≤ Min)</span>` : ''}
              <span style="font-size:0.75rem;color:#57534e;">Auto-email triggers when Stock OUT crosses Min Stock threshold.</span>
            </div>
            <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
              <button type="button" id="stk-btn-filter-low-stock" class="stk-btn-subtle" style="font-size:0.78rem;font-weight:800;padding:0.38rem 0.75rem;border-color:${lowStockOnlyFilter ? '#c8860a' : '#d6d3d1'};background:${lowStockOnlyFilter ? '#c8860a' : '#ffffff'};color:${lowStockOnlyFilter ? '#ffffff' : '#1c1917'};">
                ${lowStockOnlyFilter ? '✓ Showing Low/Out Only (Clear)' : `🔍 Filter Low / Out (${alertItems.length})`}
              </button>
              <button type="button" id="stk-strip-quick-in" data-quick-in="${escapeHtml(mostUrgentSku || '')}" class="stk-btn-in" style="font-size:0.78rem;padding:0.38rem 0.85rem;">
                + Stock IN${alertItems[0] ? ` (${escapeHtml(alertItems[0].name.slice(0, 18))})` : ''}
              </button>
              <button type="button" id="stk-strip-check-email" class="stk-btn-subtle" style="font-size:0.75rem;font-weight:700;padding:0.38rem 0.65rem;" title="Run server-side low-stock email check now">
                ✉️ Send Alert Check
              </button>
            </div>
          </div>
          <div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">
            ${alertItems.slice(0, 6).map(it => {
              const isOut = safeNum(it.storedQty, 0) <= 0;
              return `
                <div style="display:inline-flex;align-items:center;gap:0.4rem;padding:0.25rem 0.55rem;border-radius:8px;background:#ffffff;border:1px solid ${isOut ? '#fca5a5' : '#fcd34d'};font-size:0.75rem;">
                  <span style="font-weight:800;color:#1c1917;">${escapeHtml(it.name)}</span>
                  <span style="font-family:ui-monospace,monospace;font-weight:800;color:${isOut ? '#dc2626' : '#b45309'};">${fmtQty(it.storedQty)}/${fmtQty(it.min)} ${escapeHtml(it.unit)}</span>
                  <button type="button" class="stk-btn-quick-in" data-quick-in="${escapeHtml(it.sku)}" style="padding:0.12rem 0.42rem;font-size:0.75rem;" title="Restock ${escapeHtml(it.name)}">+IN</button>
                </div>
              `;
            }).join('')}
            ${alertItems.length > 6 ? `<span style="font-size:0.75rem;font-weight:700;color:#78716c;">+${alertItems.length - 6} more</span>` : ''}
          </div>
        </div>
      ` : ''}

      <!-- 2. Equation Cards Strip (Opening + Purchases − Usage = Closing) -->
      <div class="stk-eq-strip">
        <!-- Card 1: Opening -->
        <div class="stk-card-kpi open">
          <div class="stk-kpi-sub">
            <span class="stk-kpi-badge open">📦 Starting Stock</span>
            <span>Week Start</span>
          </div>
          <div class="stk-kpi-val">${inr(period.totals.openValue)}</div>
          <div class="stk-kpi-foot"><strong>${period.totals.openItems}</strong> items on hand</div>
        </div>

        <!-- Card 2: Inward Purchases -->
        <div class="stk-card-kpi in">
          <div class="stk-kpi-sub">
            <span class="stk-kpi-badge in">➕ Purchases (+ IN)</span>
            <span>+ ${period.totals.inCount} bills</span>
          </div>
          <div class="stk-kpi-val in">+ ${inr(period.totals.inValue)}</div>
          <div class="stk-kpi-foot">Added to inventory this week</div>
        </div>

        <!-- Card 3: Outward Usage -->
        <div class="stk-card-kpi out">
          <div class="stk-kpi-sub">
            <span class="stk-kpi-badge out">➖ Kitchen Usage (− OUT)</span>
            <span>− ${period.totals.outCount} issues</span>
          </div>
          <div class="stk-kpi-val out">− ${inr(period.totals.outValue)}</div>
          <div class="stk-kpi-foot">Consumed (FIFO food costing)</div>
        </div>

        <!-- Card 4: Closing Balance -->
        <div class="stk-card-kpi close">
          <div class="stk-kpi-sub">
            <span class="stk-kpi-badge close">🏁 Closing Balance (=)</span>
            <span>Week End</span>
          </div>
          <div class="stk-kpi-val close">${inr(period.totals.closeValue)}</div>
          <div class="stk-kpi-foot">
            <strong>${period.totals.closeItems}</strong> items remaining
            ${period.totals.closeDeficitQty > 0 ? `<span style="color:#dc2626;font-weight:700;"> (${fmtQty(period.totals.closeDeficitQty)} in deficit)</span>` : ''}
          </div>
        </div>

        <!-- Card 5: Current Live Stock -->
        <div class="stk-card-kpi current">
          <div class="stk-kpi-sub">
            <span class="stk-kpi-badge current">⚡ Live Stock Today</span>
            <span>Real-time</span>
          </div>
          <div class="stk-kpi-val current">${inr(liveValuation)}</div>
          <div class="stk-kpi-foot">Physical on-shelf valuation</div>
        </div>
      </div>

      <!-- 3. Balance Check Verification Bar -->
      <div class="stk-status-banner ${period.balanced ? 'balanced' : 'discrepancy'}">
        <div class="stk-formula-wrap">
          <span class="stk-formula-tag ${period.balanced ? 'ok' : 'warn'}">
            ${period.balanced ? '✅ Hisab Balanced' : '⚠️ Variance Detected'}
          </span>
          <div class="stk-formula-chips">
            <span class="stk-eq-chip open">Opening ${inr(period.totals.openValue)}</span>
            <span class="stk-eq-math-sign">+</span>
            <span class="stk-eq-chip in">Purchases +${inr(period.totals.inValue)}</span>
            <span class="stk-eq-math-sign">−</span>
            <span class="stk-eq-chip out">Usage −${inr(period.totals.outValue)}</span>
            ${period.totals.deficitVariance ? `
              <span class="stk-eq-math-sign">${period.totals.deficitVariance > 0 ? '−' : '+'}</span>
              <span class="stk-eq-chip out" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;" title="Variance between deficit estimate and actual purchase cost">Price Var ${inr(Math.abs(period.totals.deficitVariance))}</span>
            ` : ''}
            <span class="stk-eq-math-sign">=</span>
            <span class="stk-eq-chip close">Closing ${inr(period.totals.closeValue)}</span>
            ${period.totals.closeDeficitValue > 0 ? `
              <span class="stk-eq-chip out" style="background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;" title="Unsettled negative stock liability">Deficit Liab −${inr(period.totals.closeDeficitValue)}</span>
            ` : ''}
          </div>
        </div>
        <div class="stk-formula-date-tag">
          🗓️ ${escapeHtml(currentWeek.title)} (${escapeHtml(currentWeek.rangeLabel)})
        </div>
      </div>

      <!-- 4. 7-Day Movement Strip (with explicit IN / OUT / CLOSE labels) -->
      <div class="stk-days-strip">
        ${period.days.map(d => {
          const isToday = d.key === todayKey();
          return `
            <div class="stk-day-card ${isToday ? 'today' : ''}" data-day="${d.key}">
              <div class="stk-day-head">
                <div class="stk-day-head-left">
                  <span class="stk-day-name">${dayName(d.date)}</span>
                  <span class="stk-day-date">${shortDate(d.date)}</span>
                </div>
                ${isToday ? '<span class="stk-day-today-pill">TODAY</span>' : ''}
              </div>
              <div class="stk-day-body">
                <div class="stk-day-row in">
                  <span class="stk-day-lbl in">IN</span>
                  <span class="stk-day-val in">${d.inValue > 0 ? '+ ' + inr(d.inValue) : '—'}</span>
                </div>
                <div class="stk-day-row out">
                  <span class="stk-day-lbl out">OUT</span>
                  <span class="stk-day-val out">${d.outValue > 0 ? '− ' + inr(d.outValue) : '—'}</span>
                </div>
                <div class="stk-day-row close">
                  <span class="stk-day-lbl close">CLOSE</span>
                  <span class="stk-day-val close">${inr(d.closeValue)}</span>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <!-- 5. Tabs Navigation Bar -->
      <div class="stk-tabs-bar">
        <div class="stk-tab-group">
          <button type="button" class="stk-tab-btn ${activeTab === 'weekly' ? 'active' : ''}" data-tab="weekly">
            🗓️ Weekly Summary
          </button>
          <button type="button" class="stk-tab-btn ${activeTab === 'daily' ? 'active' : ''}" data-tab="daily">
            📅 Daily Log
          </button>
          <button type="button" class="stk-tab-btn ${activeTab === 'items' ? 'active' : ''}" data-tab="items">
            📦 All Items (${activeItemsCount})
          </button>
          <button type="button" class="stk-tab-btn ${activeTab === 'reports' ? 'active' : ''}" data-tab="reports">
            📊 Reports &amp; Alerts
          </button>
        </div>

        <!-- Search Bar -->
        <div class="stk-search-wrap">
          <span>🔍</span>
          <input type="text" id="stk-search-input" class="stk-search-input" placeholder="Search item or SKU..." value="${escapeHtml(itemSearchQuery)}" />
        </div>
      </div>

      <!-- 6. Tab Content -->
      <div id="stk-tab-container">
        ${renderTabContent(period, data, nowData)}
      </div>
    </div>

    <!-- Modals Container -->
    <div id="stk-modal-root"></div>
  `;

  bindEvents();

  if (hadSearchFocus) {
    const nextSearch = document.getElementById('stk-search-input');
    if (nextSearch) {
      nextSearch.focus();
      if (selStart !== null && selEnd !== null) {
        try { nextSearch.setSelectionRange(selStart, selEnd); } catch (e) {}
      }
    }
  }
}

function renderActiveTabOnly() {
  const container = document.getElementById('stk-tab-container');
  if (!container) return render();
  const data = stockStore.getData();
  const period = computePeriod(data, currentWeek.start, currentWeek.end);
  const nowData = computeNow(data);
  container.innerHTML = renderTabContent(period, data, nowData);
  bindTabEvents(container);
}

// ───────────── Tab Content Renderers ─────────────
function renderTabContent(period, data, nowData = null) {
  const liveNow = nowData || computeNow(data);
  if (activeTab === 'weekly') return renderWeeklyTab(period, data);
  if (activeTab === 'daily') return renderDailyTab(period, data);
  if (activeTab === 'items') return renderItemsTab(data);
  if (activeTab === 'reports') return renderReportsTab(period, data, liveNow);
  return '';
}

function renderWeeklyTab(period, data) {
  const q = itemSearchQuery.toLowerCase().trim();
  const allCats = getAllCategories(data, period);
  const filtered = period.rows.filter(r => {
    if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
    if (movementOnlyFilter && !r.hasMovement) return false;
    if (lowStockOnlyFilter && !(r.closeQty <= 0 || (r.min > 0 && r.closeQty <= r.min))) return false;
    if (q) {
      const match = (r.name || '').toLowerCase().includes(q) || (r.sku || '').toLowerCase().includes(q) || (r.category || '').toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  const pagedWeekly = paginateRows(filtered, weeklyPage);
  weeklyPage = pagedWeekly.page;

  // Collect all movements in this week chronologically
  const allWeeklyMovements = [
    ...period.ins.map(e => ({
      id: e.id,
      type: 'IN',
      displayType: '📥 Stock IN',
      date: e.entryDate || e.date,
      createdAt: e.createdAt,
      sku: e.sku,
      name: e.name || e.description,
      unit: e.unit || 'pcs',
      qty: e.qty,
      rate: e.rate || e.costPrice,
      amount: e.amount,
      party: e.supplier || 'Vendor Purchase',
      notes: e.notes || ''
    })),
    ...period.outs.map(e => ({
      id: e.id,
      type: 'OUT',
      displayType: '📤 Stock OUT',
      date: e.entryDate || e.date,
      createdAt: e.createdAt,
      sku: e.sku,
      name: e.name || e.description,
      unit: e.unit || 'pcs',
      qty: e.qty,
      rate: e.rate,
      amount: e.amount,
      party: e.usedBy || 'Kitchen Prep',
      notes: e.notes || ''
    }))
  ].sort((a, b) => new Date(b.date || b.createdAt) - new Date(a.date || a.createdAt));

  const filteredMovements = allWeeklyMovements.filter(m => {
    if (weeklyMovementFilter === 'in' && m.type !== 'IN') return false;
    if (weeklyMovementFilter === 'out' && m.type !== 'OUT') return false;
    if (q) {
      const match = (m.name || '').toLowerCase().includes(q) || (m.sku || '').toLowerCase().includes(q) || (m.party || '').toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });

  const pagedMovements = paginateRows(filteredMovements, weeklyPage);

  return `
    <!-- Category Filter Chips -->
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.6rem;margin-bottom:0.85rem;">
      <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
        <button type="button" class="stk-cat-pill ${categoryFilter === 'all' ? 'active' : ''}" data-cat="all">All Categories</button>
        ${allCats.map(c => `
          <button type="button" class="stk-cat-pill ${categoryFilter === c ? 'active' : ''}" data-cat="${escapeHtml(c)}">
            <span>${CATEGORY_ICONS[c] || '📦'}</span> <span>${escapeHtml(c)}</span>
          </button>
        `).join('')}
      </div>

      <label style="font-size:0.8rem;font-weight:700;color:#334155;display:flex;align-items:center;gap:0.4rem;cursor:pointer;">
        <input type="checkbox" id="stk-chk-movement" ${movementOnlyFilter ? 'checked' : ''} style="cursor:pointer;" />
        Show only items with activity
      </label>
    </div>

    <!-- Grouped Two-Tier Weekly Matrix Table -->
    <div class="stk-table-card">
      <div class="stk-table-scroll">
        <table class="stk-table">
          <thead>
            <!-- Tier 1: High-Contrast Functional Group Headers -->
            <tr class="stk-th-tier1">
              <th colspan="4" class="stk-th-grp item">📦 Item Details</th>
              <th colspan="2" class="stk-th-grp open">Starting Stock</th>
              <th colspan="2" class="stk-th-grp in">📥 Purchases (+ IN)</th>
              <th colspan="2" class="stk-th-grp out">📤 Kitchen Usage (− OUT)</th>
              <th colspan="2" class="stk-th-grp close">🏁 Closing Balance (=)</th>
              <th colspan="2" class="stk-th-grp action">Status &amp; Action</th>
            </tr>
            <!-- Tier 2: Column Sub-Headers -->
            <tr class="stk-th-tier2">
              <th style="min-width:180px;">Item &amp; SKU</th>
              <th>Category</th>
              <th>Unit</th>
              <th class="num">Rate (₹)</th>
              
              <!-- Opening -->
              <th class="num stk-subth-open">Qty</th>
              <th class="num stk-subth-open">Value (₹)</th>
              
              <!-- IN -->
              <th class="num stk-subth-in">+ Qty</th>
              <th class="num stk-subth-in">+ Value (₹)</th>
              
              <!-- OUT -->
              <th class="num stk-subth-out">− Qty</th>
              <th class="num stk-subth-out">− Value (₹)</th>
              
              <!-- Closing -->
              <th class="num stk-subth-close">Net Qty</th>
              <th class="num stk-subth-close">Net Value (₹)</th>
              
              <!-- Status & Actions -->
              <th style="text-align:center;">Status</th>
              <th style="text-align:center;min-width:110px;">Quick Action</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.length === 0
              ? `<tr><td colspan="14" style="text-align:center;padding:2.8rem;color:#94a3b8;font-weight:700;">No items found matching the selected filters.</td></tr>`
              : pagedWeekly.slice.map(r => `
                <tr class="stk-row">
                  <!-- Item Details -->
                  <td>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;">
                      <div>
                        <div class="stk-item-name">
                          ${escapeHtml(r.name)}
                          ${r.hasDiscrepancy ? `<span class="stk-pill warn" style="font-size:0.75rem;padding:0.1rem 0.35rem;margin-left:4px;" title="Physical stock differs from movement ledger">⚠️ Discrepancy</span>` : ''}
                          ${r.missingRate ? `<span class="stk-pill warn" style="font-size:0.75rem;padding:0.1rem 0.35rem;margin-left:4px;background:#fef3c7;color:#92400e;" title="Zero purchase rate on record">⚠️ Missing Rate</span>` : ''}
                        </div>
                        <div class="stk-item-sku">${escapeHtml(r.sku)}</div>
                      </div>
                      <button type="button" class="stk-btn-view-batch" data-view-batch="${escapeHtml(r.sku)}" title="View FIFO Batches &amp; History">📦 Batches</button>
                    </div>
                  </td>
                  <td><span class="stk-pill-cat">${escapeHtml(r.category)}</span></td>
                  <td class="stk-cell-unit">${escapeHtml(r.unit)}</td>
                  <td class="num stk-cell-rate">₹ ${r.rate.toFixed(2)}</td>

                  <!-- Opening Stock -->
                  <td class="num font-mono stk-cell-open-qty">${fmtQty(r.openQty)}</td>
                  <td class="num font-mono stk-cell-open-val">${inr(r.openValue)}</td>

                  <!-- Inward Purchases (IN) -->
                  <td class="num font-mono stk-cell-in-qty">${r.inQty > 0 ? '+' + fmtQty(r.inQty) : '—'}</td>
                  <td class="num font-mono stk-cell-in-val">${r.inValue > 0 ? inr(r.inValue) : '—'}</td>

                  <!-- Kitchen Usage (OUT) -->
                  <td class="num font-mono stk-cell-out-qty">${r.outQty > 0 ? '−' + fmtQty(r.outQty) : '—'}</td>
                  <td class="num font-mono stk-cell-out-val">${r.outValue > 0 ? inr(r.outValue) : '—'}</td>

                  <!-- Closing Balance -->
                  <td class="num font-mono stk-cell-close-qty">
                    ${fmtQty(r.closeQty)}
                    ${r.closeDeficitQty > 0 ? `<div style="font-size:0.75rem;color:#dc2626;font-weight:700;">Deficit: -${fmtQty(r.closeDeficitQty)}</div>` : ''}
                  </td>
                  <td class="num font-mono stk-cell-close-val">
                    ${inr(r.closeValue)}
                    ${r.closeDeficitValue > 0 ? `<div style="font-size:0.75rem;color:#dc2626;font-weight:700;">-${inr(r.closeDeficitValue)}</div>` : ''}
                  </td>

                  <!-- Status -->
                  <td style="text-align:center;">
                    <span class="stk-pill ${r.status.toLowerCase()}">${escapeHtml(r.status)}</span>
                    <div style="font-size:0.75rem;color:#64748b;margin-top:2px;font-family:ui-monospace,monospace;">Min: ${fmtQty(r.min)} ${escapeHtml(r.unit)}</div>
                  </td>

                  <!-- Quick Actions -->
                  <td style="text-align:center;white-space:nowrap;">
                    <button type="button" class="stk-btn-quick-in" data-quick-in="${escapeHtml(r.sku)}" title="Quick Stock IN">+IN</button>
                    <button type="button" class="stk-btn-quick-out" data-quick-out="${escapeHtml(r.sku)}" title="Quick Stock OUT">−OUT</button>
                  </td>
                </tr>
              `).join('')
            }
          </tbody>
          <tfoot>
            <tr class="stk-tfoot-row">
              <td colspan="4" class="stk-tfoot-label">
                <span>WEEKLY TOTALS (${filtered.length} ITEMS)</span>
              </td>
              <td class="num"></td>
              <td class="num font-mono stk-tfoot-open">${inr(filtered.reduce((s, r) => s + r.openValue, 0))}</td>
              <td class="num"></td>
              <td class="num font-mono stk-tfoot-in">+ ${inr(filtered.reduce((s, r) => s + r.inValue, 0))}</td>
              <td class="num"></td>
              <td class="num font-mono stk-tfoot-out">− ${inr(filtered.reduce((s, r) => s + r.outValue, 0))}</td>
              <td class="num"></td>
              <td class="num font-mono stk-tfoot-close">${inr(filtered.reduce((s, r) => s + r.closeValue, 0))}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
      ${renderStkPagination('weekly', pagedWeekly.page, pagedWeekly.totalPages, pagedWeekly.total, 'items')}
    </div>

    <!-- 7. Weekly Movement Ledger ("Kab Kitna IN / OUT Hua") -->
    <div class="stk-movement-section">
      <div class="stk-movement-card">
        <div class="stk-movement-head">
          <div class="stk-movement-title">
            <span>📜</span>
            <span>This Week's Movement Log — Kab Kitna IN / OUT Hua (${allWeeklyMovements.length})</span>
          </div>
          <div class="stk-movement-pills">
            <button type="button" class="stk-mv-filter-btn ${weeklyMovementFilter === 'all' ? 'active' : ''}" data-mv-filter="all">
              All Movements (${allWeeklyMovements.length})
            </button>
            <button type="button" class="stk-mv-filter-btn in ${weeklyMovementFilter === 'in' ? 'active' : ''}" data-mv-filter="in">
              📥 Purchases (+IN: ${period.ins.length}) · + ${inr(period.totals.inValue)}
            </button>
            <button type="button" class="stk-mv-filter-btn out ${weeklyMovementFilter === 'out' ? 'active' : ''}" data-mv-filter="out">
              📤 Kitchen Usage (−OUT: ${period.outs.length}) · − ${inr(period.totals.outValue)}
            </button>
          </div>
        </div>

        <div class="stk-table-scroll" style="max-height:480px;">
          <table class="stk-table">
            <thead>
              <tr style="background:#f8fafc;">
                <th style="min-width:120px;">Date &amp; Time</th>
                <th style="min-width:110px;text-align:center;">Type</th>
                <th style="min-width:160px;">Item &amp; SKU</th>
                <th class="num" style="min-width:90px;">Quantity</th>
                <th class="num" style="min-width:110px;">Unit Rate (₹)</th>
                <th class="num" style="min-width:110px;">Total Amount (₹)</th>
                <th style="min-width:130px;">Party / Purpose</th>
                <th style="min-width:130px;">Notes</th>
                <th style="text-align:center;min-width:95px;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${filteredMovements.length === 0
                ? `<tr><td colspan="9" style="text-align:center;padding:2.5rem;color:#94a3b8;font-weight:700;">No movements recorded for ${escapeHtml(currentWeek.rangeLabel)}. Click "+ Stock IN" or "− Stock OUT" above to add.</td></tr>`
                : pagedMovements.slice.map(m => `
                  <tr>
                    <td>${formatMovementDateTime(m.date, m.createdAt)}</td>
                    <td style="text-align:center;">
                      <span class="stk-pill ${m.type === 'IN' ? 'ok' : 'low'}" style="font-size:0.75rem;padding:0.2rem 0.55rem;">
                        ${m.displayType}
                      </span>
                    </td>
                    <td>
                      <div style="font-weight:800;color:#0f172a;">${escapeHtml(m.name)}</div>
                      <div style="font-size:0.75rem;font-family:monospace;color:#4f46e5;">${escapeHtml(m.sku)}</div>
                    </td>
                    <td class="num font-mono" style="font-weight:800;color:${m.type === 'IN' ? '#047857' : '#d97706'};">
                      ${m.type === 'IN' ? '+' : '−'} ${fmtQty(m.qty)} ${escapeHtml(m.unit)}
                    </td>
                    <td class="num font-mono">
                      <div>₹ ${safeNum(m.rate).toFixed(2)}</div>
                      <div style="font-size:0.75rem;color:#64748b;">${m.type === 'IN' ? 'Purchase Rate' : 'FIFO Consumed'}</div>
                    </td>
                    <td class="num font-mono" style="font-weight:900;color:${m.type === 'IN' ? '#047857' : '#d97706'};">
                      ${m.type === 'IN' ? '+' : '−'} ${inr(m.amount)}
                    </td>
                    <td style="font-size:0.82rem;font-weight:600;color:#334155;">${escapeHtml(m.party || '—')}</td>
                    <td style="font-size:0.78rem;color:#64748b;">${escapeHtml(m.notes || '—')}</td>
                    <td style="text-align:center;white-space:nowrap;">
                      <button type="button" class="stk-btn-view-batch" data-view-batch="${escapeHtml(m.sku)}" title="Inspect FIFO Batches">📦 Batches</button>
                      <button type="button" class="stk-btn-icon" data-del-${m.type.toLowerCase()}="${escapeHtml(m.id)}" title="Delete entry" style="color:#e11d48;margin-left:0.25rem;">🗑️</button>
                    </td>
                  </tr>
                `).join('')
              }
            </tbody>
            <tfoot>
              <tr class="stk-tfoot-row">
                <td colspan="3" class="stk-tfoot-label">
                  <span>NET MOVEMENT IN CURRENT VIEW (${filteredMovements.length} TRANSACTIONS)</span>
                </td>
                <td class="num"></td>
                <td class="num"></td>
                <td class="num font-mono" style="font-weight:900;">
                  ${inr(filteredMovements.reduce((sum, m) => sum + (m.type === 'IN' ? m.amount : -m.amount), 0))}
                </td>
                <td colspan="3"></td>
              </tr>
            </tfoot>
          </table>
        </div>
        ${renderStkPagination('weekly', pagedMovements.page, pagedMovements.totalPages, pagedMovements.total, 'movements')}
      </div>
    </div>
  `;
}

function renderDailyTab(period, data) {
  const selDate = parseEntryDate(selectedDailyDate);
  const dayPeriod = computePeriod(data, startOfDay(selDate), endOfDay(selDate));
  const q = itemSearchQuery.toLowerCase().trim();
  const matchesQ = (e) => !q || (e.name || e.description || '').toLowerCase().includes(q) || (e.sku || '').toLowerCase().includes(q) || (e.supplier || e.usedBy || '').toLowerCase().includes(q);
  const dayIns = dayPeriod.ins.filter(e => dayKey(e.entryDate) === selectedDailyDate && matchesQ(e));
  const dayOuts = dayPeriod.outs.filter(e => dayKey(e.entryDate) === selectedDailyDate && matchesQ(e));
  const totalIn = dayIns.reduce((s, e) => s + e.amount, 0);
  const totalOut = dayOuts.reduce((s, e) => s + e.amount, 0);
  const pagedIn = paginateRows(dayIns, dailyPage);
  const pagedOut = paginateRows(dayOuts, dailyPage);
  dailyPage = Math.min(Math.max(1, dailyPage), Math.max(pagedIn.totalPages, pagedOut.totalPages));

  return `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.75rem;margin-bottom:1rem;">
      <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
        <label for="stk-daily-date-picker" style="font-size:0.85rem;font-weight:700;color:#334155;">Select Date:</label>
        <input type="date" id="stk-daily-date-picker" value="${escapeHtml(selectedDailyDate)}" class="stk-input" style="width:160px;font-family:monospace;" />
        <button type="button" class="stk-btn-subtle" id="stk-btn-daily-today">Today</button>
        <button type="button" class="stk-btn-quick-in" id="stk-btn-daily-in" style="padding:0.42rem 0.75rem;font-size:0.8rem;">+ Stock IN (${escapeHtml(selectedDailyDate)})</button>
        <button type="button" class="stk-btn-quick-out" id="stk-btn-daily-out" style="padding:0.42rem 0.75rem;font-size:0.8rem;">− Stock OUT (${escapeHtml(selectedDailyDate)})</button>
      </div>

      <div style="display:flex;gap:0.65rem;">
        <span class="stk-pill ok" style="font-size:0.84rem;padding:0.35rem 0.75rem;">Total IN: + ${inr(totalIn)}</span>
        <span class="stk-pill low" style="font-size:0.84rem;padding:0.35rem 0.75rem;">Total OUT: − ${inr(totalOut)}</span>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(420px, 1fr));gap:1rem;">
      <!-- Day IN Entries -->
      <div class="stk-table-card">
        <div style="padding:0.85rem 1.1rem;background:#ecfdf5;border-bottom:2px solid #a7f3d0;display:flex;align-items:center;justify-content:space-between;">
          <strong style="color:#065f46;font-size:0.92rem;">📥 Stock IN Entries (${dayIns.length})</strong>
          <span style="font-weight:900;font-family:ui-monospace,monospace;color:#047857;font-size:1.05rem;">+ ${inr(totalIn)}</span>
        </div>
        <div class="stk-table-scroll" style="max-height:400px;">
          <table class="stk-table">
            <thead>
              <tr style="background:#f0fdf4;">
                <th style="background:#f0fdf4;color:#065f46;">Item &amp; SKU</th>
                <th class="num" style="background:#f0fdf4;color:#065f46;">Qty</th>
                <th class="num" style="background:#f0fdf4;color:#065f46;">Rate</th>
                <th class="num" style="background:#f0fdf4;color:#065f46;">Total (₹)</th>
                <th style="text-align:center;background:#f0fdf4;color:#065f46;">Del</th>
              </tr>
            </thead>
            <tbody>
              ${dayIns.length === 0
                ? `<tr><td colspan="5" style="text-align:center;padding:2.5rem;color:#94a3b8;font-weight:600;">No purchase entries on ${escapeHtml(selectedDailyDate)}.</td></tr>`
                : pagedIn.slice.map(e => `
                  <tr>
                    <td>
                      <div style="font-weight:800;color:#0f172a;">${escapeHtml(e.name || e.description)}</div>
                      <div style="font-size:0.75rem;font-family:monospace;color:#4f46e5;">${escapeHtml(e.sku)} ${e.supplier ? '· ' + escapeHtml(e.supplier) : ''}</div>
                      ${e.notes ? `<div style="font-size:0.75rem;color:#64748b;margin-top:2px;">📝 ${escapeHtml(e.notes)}</div>` : ''}
                    </td>
                    <td class="num font-mono font-bold" style="color:#047857;">+${fmtQty(e.qty)} ${escapeHtml(e.unit || '')}</td>
                    <td class="num font-mono" style="color:#475569;">₹ ${safeNum(e.rate, 0).toFixed(2)}</td>
                    <td class="num font-mono font-bold" style="color:#047857;">${inr(e.amount)}</td>
                    <td style="text-align:center;">
                      <button type="button" class="stk-btn-icon" data-del-in="${escapeHtml(e.id)}" style="color:#be123c;" title="Delete">✕</button>
                    </td>
                  </tr>
                `).join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      <!-- Day OUT Entries -->
      <div class="stk-table-card">
        <div style="padding:0.85rem 1.1rem;background:#fffbeb;border-bottom:2px solid #fde68a;display:flex;align-items:center;justify-content:space-between;">
          <strong style="color:#92400e;font-size:0.92rem;">📤 Stock OUT Entries (${dayOuts.length})</strong>
          <span style="font-weight:900;font-family:ui-monospace,monospace;color:#b45309;font-size:1.05rem;">− ${inr(totalOut)}</span>
        </div>
        <div class="stk-table-scroll" style="max-height:400px;">
          <table class="stk-table">
            <thead>
              <tr style="background:#fffbeb;">
                <th style="background:#fffbeb;color:#92400e;">Item &amp; SKU</th>
                <th style="background:#fffbeb;color:#92400e;">Reason</th>
                <th class="num" style="background:#fffbeb;color:#92400e;">Qty</th>
                <th class="num" style="background:#fffbeb;color:#92400e;">FIFO Cost (₹)</th>
                <th style="text-align:center;background:#fffbeb;color:#92400e;">Del</th>
              </tr>
            </thead>
            <tbody>
              ${dayOuts.length === 0
                ? `<tr><td colspan="5" style="text-align:center;padding:2.5rem;color:#94a3b8;font-weight:600;">No usage entries on ${escapeHtml(selectedDailyDate)}.</td></tr>`
                : pagedOut.slice.map(e => `
                  <tr>
                    <td>
                      <div style="font-weight:800;color:#0f172a;">${escapeHtml(e.name || e.description)}</div>
                      <div style="font-size:0.75rem;font-family:monospace;color:#4f46e5;">${escapeHtml(e.sku)}</div>
                      ${e.notes ? `<div style="font-size:0.75rem;color:#64748b;margin-top:2px;">📝 ${escapeHtml(e.notes)}</div>` : ''}
                    </td>
                    <td style="font-size:0.78rem;font-weight:600;color:#64748b;">${escapeHtml(e.usedBy || 'Kitchen Prep')}</td>
                    <td class="num font-mono font-bold" style="color:#b45309;">−${fmtQty(e.qty)} ${escapeHtml(e.unit || '')}</td>
                    <td class="num font-mono font-bold" style="color:#b45309;">${inr(e.amount)}</td>
                    <td style="text-align:center;">
                      <button type="button" class="stk-btn-icon" data-del-out="${escapeHtml(e.id)}" style="color:#be123c;" title="Delete">✕</button>
                    </td>
                  </tr>
                `).join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
    ${renderStkPagination('daily', dailyPage, Math.max(pagedIn.totalPages, pagedOut.totalPages), dayIns.length + dayOuts.length, 'entries')}
  `;
}

function renderItemsTab(data) {
  const q = itemSearchQuery.toLowerCase().trim();
  const allCats = getAllCategories(data);
  const archivedCount = data.items.filter(i => i.isAvailable === false).length;
  const items = data.items.filter(i => {
    if (!showArchivedItems && i.isAvailable === false) return false;
    if (categoryFilter !== 'all' && i.category !== categoryFilter) return false;
    if (lowStockOnlyFilter && !(safeNum(i.storedQty, 0) <= 0 || (safeNum(i.min, 0) > 0 && safeNum(i.storedQty, 0) <= safeNum(i.min, 0)))) return false;
    if (q) {
      return (i.name || '').toLowerCase().includes(q) || (i.sku || '').toLowerCase().includes(q) || (i.category || '').toLowerCase().includes(q) || (i.supplier || '').toLowerCase().includes(q);
    }
    return true;
  });

  const totalCatalogValue = items.reduce((s, i) => s + (safeNum(i.storedQty, 0) * safeNum(i.cost, 0)), 0);
  const lowOrOutCount = items.filter(i => i.storedQty <= 0 || (i.min > 0 && i.storedQty <= i.min)).length;
  const pagedItems = paginateRows(items, itemsPage);
  itemsPage = pagedItems.page;

  return `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.65rem;margin-bottom:0.75rem;">
      <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
        <span style="font-size:0.85rem;font-weight:700;color:#334155;">Showing ${items.length} Catalog Items</span>
        <span class="stk-pill ok" style="font-size:0.75rem;">Valuation: ${inr(totalCatalogValue)}</span>
        ${lowOrOutCount > 0 ? `<span class="stk-pill low" style="font-size:0.75rem;">⚠️ ${lowOrOutCount} Low/Out</span>` : ''}
        ${archivedCount > 0 ? `
          <label style="font-size:0.8rem;font-weight:700;color:#475569;display:inline-flex;align-items:center;gap:0.35rem;cursor:pointer;">
            <input type="checkbox" id="stk-chk-archived" ${showArchivedItems ? 'checked' : ''} style="cursor:pointer;" />
            Show Archived (${archivedCount})
          </label>
        ` : ''}
      </div>
      <button type="button" class="stk-btn-in" id="stk-btn-add-item-tab" style="padding:0.45rem 0.95rem;font-size:0.82rem;">+ Add New Item</button>
    </div>

    <div style="display:flex;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.85rem;">
      <button type="button" class="stk-cat-pill ${categoryFilter === 'all' ? 'active' : ''}" data-cat="all">All Categories</button>
      ${allCats.map(c => `
        <button type="button" class="stk-cat-pill ${categoryFilter === c ? 'active' : ''}" data-cat="${escapeHtml(c)}">
          <span>${CATEGORY_ICONS[c] || '📦'}</span> <span>${escapeHtml(c)}</span>
        </button>
      `).join('')}
    </div>

    <div class="stk-table-card">
      <div class="stk-table-scroll">
        <table class="stk-table">
          <thead>
            <tr>
              <th>SKU</th>
              <th>Item Name</th>
              <th>Category</th>
              <th>Unit</th>
              <th class="num">Current Balance</th>
              <th class="num">Rate (₹)</th>
              <th class="num">Stock Value (₹)</th>
              <th class="num" style="min-width:115px;">Min Stock Alert</th>
              <th style="text-align:center;">Status</th>
              <th style="text-align:center;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${items.length === 0
              ? `<tr><td colspan="10" style="text-align:center;padding:2.5rem;color:#94a3b8;font-weight:700;">No catalog items match your filters.</td></tr>`
              : pagedItems.slice.map(i => {
                const val = safeNum(i.storedQty, 0) * safeNum(i.cost, 0);
                const isLow = i.min > 0 && i.storedQty <= i.min;
                const isOut = i.storedQty <= 0;
                const isNeg = i.storedQty < 0;
                const isArchived = i.isAvailable === false;
                return `
                  <tr style="${isArchived ? 'opacity:0.65;background:#f8fafc;' : ''}">
                    <td class="font-mono font-bold" style="color:#6366f1;">${escapeHtml(i.sku)}</td>
                    <td style="font-weight:700;">
                      ${escapeHtml(i.name)}
                      ${isArchived ? '<span class="stk-pill" style="background:#e2e8f0;color:#475569;margin-left:4px;">Archived</span>' : ''}
                    </td>
                    <td><span class="stk-pill" style="background:#f1f5f9;color:#334155;">${escapeHtml(i.category)}</span></td>
                    <td style="font-family:monospace;font-size:0.75rem;color:#64748b;">${escapeHtml(i.unit)}</td>
                    <td class="num font-mono font-bold" style="color:${isOut ? '#be123c' : isLow ? '#b45309' : '#0f172a'};">${fmtQty(i.storedQty)}</td>
                    <td class="num font-mono">₹ ${safeNum(i.cost, 0).toFixed(2)}</td>
                    <td class="num font-mono font-bold">${inr(val)}</td>
                    <td class="num font-mono" style="white-space:nowrap;">
                      <input
                        type="number"
                        step="any"
                        min="0"
                        class="stk-input stk-min-inline-input"
                        data-min-item-id="${escapeHtml(i.id)}"
                        value="${safeNum(i.min, 0)}"
                        title="Edit min_stock alert threshold (triggers email when stock drops to or below this level)"
                        style="width:74px;padding:0.22rem 0.4rem;text-align:right;font-family:ui-monospace,monospace;font-size:0.78rem;font-weight:700;"
                      />
                    </td>
                    <td style="text-align:center;">
                      <span class="stk-pill ${isNeg ? 'negative' : isOut ? 'out' : isLow ? 'low' : 'ok'}">${isNeg ? 'Negative' : isOut ? 'Out of Stock' : isLow ? 'Low Stock' : 'Good'}</span>
                    </td>
                    <td style="text-align:center;white-space:nowrap;">
                      <button type="button" class="stk-btn-quick-in" data-quick-in="${escapeHtml(i.sku)}" title="Quick Stock IN" style="margin-right:0.2rem;">+IN</button>
                      <button type="button" class="stk-btn-icon" data-edit-item="${escapeHtml(i.id)}" title="Edit item">✏️ Edit</button>
                      <button type="button" class="stk-btn-icon" data-toggle-avail="${escapeHtml(i.id)}" title="${isArchived ? 'Restore to active stock' : 'Archive / hide item'}" style="margin-left:0.2rem;">${isArchived ? '♻️' : '📦'}</button>
                      <button type="button" class="stk-btn-icon" data-delete-item="${escapeHtml(i.id)}" title="Delete catalog item" style="color:#e11d48;margin-left:0.2rem;">🗑️</button>
                    </td>
                  </tr>
                `;
              }).join('')}
          </tbody>
        </table>
      </div>
      ${renderStkPagination('items', pagedItems.page, pagedItems.totalPages, pagedItems.total, 'items')}
    </div>
  `;
}

function renderReportsTab(period, data, nowData) {
  const live = nowData || computeNow(data);
  const lowItems = live.rows.filter(r => r.min > 0 && r.closeQty <= r.min);
  const agingItems = live.rows
    .filter(r => r.closeQty > 0 && r.oldestLot)
    .map(r => {
      const lotDate = r.oldestLot instanceof Date ? r.oldestLot : new Date(r.oldestLot);
      const isValidDate = !Number.isNaN(lotDate.getTime()) && lotDate.getFullYear() > 1975;
      const ageDays = isValidDate ? Math.max(0, Math.floor((Date.now() - lotDate.getTime()) / 86400000)) : null;
      return { ...r, lotDate, isValidDate, ageDays };
    })
    .sort((a, b) => (b.ageDays ?? -1) - (a.ageDays ?? -1));
  const auditAnomalies = live.rows.filter(r => r.hasDiscrepancy || r.missingRate || r.closeDeficitQty > 0);
  const allCats = getAllCategories(data, period);
  const recentLogs = (data.logs || []).slice(0, 40);

  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(360px, 1fr));gap:1rem;">
      <!-- Live Reorder Alerts -->
      <div class="stk-table-card" style="padding:1rem;">
        <h3 style="margin:0 0 0.5rem;font-size:0.95rem;color:#b45309;display:flex;align-items:center;gap:0.4rem;">
          <span>🚨</span> Live Reorder Alerts (${lowItems.length})
        </h3>
        <p style="font-size:0.75rem;color:#64748b;margin:0 0 0.85rem;">Live items today that have reached or fallen below minimum stock thresholds.</p>
        <div style="display:flex;flex-direction:column;gap:0.4rem;max-height:300px;overflow-y:auto;">
          ${lowItems.length === 0
            ? `<div style="color:#047857;font-size:0.8rem;padding:1rem;text-align:center;background:#ecfdf5;border-radius:10px;">✅ All items are currently above minimum threshold!</div>`
            : lowItems.map(r => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.5rem 0.75rem;background:#fffbeb;border-radius:8px;font-size:0.82rem;">
                <span style="font-weight:700;">${escapeHtml(r.name)}</span>
                <div style="display:flex;align-items:center;gap:0.5rem;">
                  <span style="font-family:monospace;font-weight:800;color:#b45309;">${fmtQty(r.closeQty)} ${escapeHtml(r.unit)} (Min: ${r.min})</span>
                  <button type="button" class="stk-btn-quick-in" data-quick-in="${escapeHtml(r.sku)}" title="Restock item">+IN</button>
                </div>
              </div>
            `).join('')
          }
        </div>
      </div>

      <!-- Category Expense Breakdown -->
      <div class="stk-table-card" style="padding:1rem;">
        <h3 style="margin:0 0 0.5rem;font-size:0.95rem;color:#4338ca;display:flex;align-items:center;gap:0.4rem;">
          <span>🏷️</span> Category-Wise Spend &amp; Usage
        </h3>
        <p style="font-size:0.75rem;color:#64748b;margin:0 0 0.85rem;">Purchases (IN) and consumption (OUT) across all stock groups for ${escapeHtml(currentWeek.rangeLabel)}.</p>
        <div style="display:flex;flex-direction:column;gap:0.5rem;max-height:300px;overflow-y:auto;">
          ${allCats.map(cat => {
            const c = period.byCategory[cat] || { inValue: 0, outValue: 0, closeValue: 0 };
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;padding:0.5rem 0.75rem;border-bottom:1px solid #f1f5f9;font-size:0.82rem;gap:0.5rem;flex-wrap:wrap;">
                <span style="font-weight:700;color:#0f172a;">${CATEGORY_ICONS[cat] || '📦'} ${escapeHtml(cat)}</span>
                <div style="display:flex;gap:0.4rem;font-family:ui-monospace,monospace;align-items:center;flex-wrap:wrap;">
                  <span class="stk-pill ok" style="font-size:0.75rem;padding:0.18rem 0.5rem;">IN: + ${inr(c.inValue)}</span>
                  <span class="stk-pill low" style="font-size:0.75rem;padding:0.18rem 0.5rem;">OUT: − ${inr(c.outValue)}</span>
                  <span class="stk-pill" style="background:#e0e7ff;color:#3730a3;font-size:0.75rem;padding:0.18rem 0.5rem;border:1px solid #c7d2fe;">Close: ${inr(c.closeValue)}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- Stock Aging Report -->
      <div class="stk-table-card" style="padding:1rem;">
        <h3 style="margin:0 0 0.5rem;font-size:0.95rem;color:#0f766e;display:flex;align-items:center;gap:0.4rem;">
          <span>⏳</span> FIFO Stock Aging Report (${agingItems.length})
        </h3>
        <p style="font-size:0.75rem;color:#64748b;margin:0 0 0.85rem;">Oldest remaining unconsumed FIFO purchase batch per item.</p>
        <div style="display:flex;flex-direction:column;gap:0.4rem;max-height:300px;overflow-y:auto;">
          ${agingItems.length === 0
            ? `<div style="color:#64748b;font-size:0.8rem;padding:1rem;text-align:center;background:#f8fafc;border-radius:10px;">No aged stock batches on hand.</div>`
            : agingItems.slice(0, 30).map(r => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.5rem 0.75rem;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:0.8rem;">
                <div>
                  <div style="font-weight:700;color:#0f172a;">${escapeHtml(r.name)}</div>
                  <div style="font-size:0.75rem;color:#64748b;">Oldest batch: ${r.isValidDate ? escapeHtml(r.lotDate.toLocaleDateString('en-GB')) : 'Opening Base'}</div>
                </div>
                <div style="display:flex;align-items:center;gap:0.5rem;">
                  <span class="stk-pill ${r.ageDays !== null && r.ageDays >= 14 ? 'low' : 'ok'}" style="font-size:0.75rem;">
                    ${r.ageDays !== null ? `${r.ageDays}d old` : 'Base'} · ${inr(r.closeValue)}
                  </span>
                  <button type="button" class="stk-btn-view-batch" data-view-batch="${escapeHtml(r.sku)}">📦 Batches</button>
                </div>
              </div>
            `).join('')
          }
        </div>
      </div>

      <!-- Ledger Discrepancy & Missing Rate Audit -->
      <div class="stk-table-card" style="padding:1rem;">
        <h3 style="margin:0 0 0.5rem;font-size:0.95rem;color:#be123c;display:flex;align-items:center;gap:0.4rem;">
          <span>🛡️</span> Discrepancy &amp; Missing Rate Audit (${auditAnomalies.length})
        </h3>
        <p style="font-size:0.75rem;color:#64748b;margin:0 0 0.85rem;">Items with ₹0 purchase rate, ledger variance, or negative stock deficit.</p>
        <div style="display:flex;flex-direction:column;gap:0.4rem;max-height:300px;overflow-y:auto;">
          ${auditAnomalies.length === 0
            ? `<div style="color:#047857;font-size:0.8rem;padding:1rem;text-align:center;background:#ecfdf5;border-radius:10px;">✅ No ledger discrepancies or missing rates detected!</div>`
            : auditAnomalies.map(r => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.5rem 0.75rem;background:#fff1f2;border:1px solid #fecdd3;border-radius:8px;font-size:0.8rem;">
                <div>
                  <div style="font-weight:700;color:#0f172a;">${escapeHtml(r.name)} (${escapeHtml(r.sku)})</div>
                  <div style="font-size:0.75rem;color:#9f1239;">
                    ${r.missingRate ? '₹0 Cost Rate' : ''}
                    ${r.hasDiscrepancy ? ` · Ledger Variance: ${fmtQty(r.ledgerVariance)} ${escapeHtml(r.unit)}` : ''}
                    ${r.closeDeficitQty > 0 ? ` · Deficit: −${fmtQty(r.closeDeficitQty)} ${escapeHtml(r.unit)}` : ''}
                  </div>
                </div>
                <div style="display:flex;gap:0.35rem;">
                  <button type="button" class="stk-btn-icon" data-edit-item="${escapeHtml(r.id)}" title="Edit item & fix rate">✏️ Fix</button>
                  <button type="button" class="stk-btn-view-batch" data-view-batch="${escapeHtml(r.sku)}">📦</button>
                </div>
              </div>
            `).join('')
          }
        </div>
      </div>
    </div>

    <!-- Activity & Audit Log Feed (stock_logs) -->
    <div class="stk-table-card" style="padding:1rem;margin-top:1rem;">
      <h3 style="margin:0 0 0.5rem;font-size:0.95rem;color:#0f172a;display:flex;align-items:center;gap:0.4rem;">
        <span>🧾</span> System Stock Activity &amp; Audit Log (${recentLogs.length})
      </h3>
      <p style="font-size:0.75rem;color:#64748b;margin:0 0 0.85rem;">Audit trail of POS order deductions, stock overrides, catalog updates, and manual reversals.</p>
      <div class="stk-table-scroll" style="max-height:280px;">
        <table class="stk-table">
          <thead>
            <tr style="background:#f8fafc;">
              <th style="min-width:130px;">Date &amp; Time</th>
              <th style="min-width:150px;">Action</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            ${recentLogs.length === 0
              ? `<tr><td colspan="3" style="text-align:center;padding:1.75rem;color:#94a3b8;font-weight:600;">No audit logs recorded yet.</td></tr>`
              : recentLogs.map(log => `
                <tr>
                  <td style="font-family:monospace;font-size:0.78rem;color:#475569;">${escapeHtml(log.date || '—')}</td>
                  <td><span class="stk-pill" style="background:#f1f5f9;color:#1e293b;">${escapeHtml(log.type || log.itemName || 'LOG')}</span></td>
                  <td style="font-size:0.8rem;color:#334155;">${escapeHtml(log.notes || '—')}</td>
                </tr>
              `).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// ───────────── Event Handlers ─────────────
function bindTabEvents(scopeEl) {
  const scope = scopeEl || document.getElementById('panel-stock');
  if (!scope) return;

  // Category filter pills
  scope.querySelectorAll('[data-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      categoryFilter = btn.dataset.cat;
      weeklyPage = 1;
      itemsPage = 1;
      renderActiveTabOnly();
    });
  });

  // Pagination controls
  scope.querySelectorAll('[data-stk-page-target]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.stkPageTarget;
      const nextP = Math.max(1, Number(btn.dataset.stkPage) || 1);
      if (target === 'weekly') weeklyPage = nextP;
      else if (target === 'daily') dailyPage = nextP;
      else if (target === 'items') itemsPage = nextP;
      renderActiveTabOnly();
    });
  });

  // Movement filter checkbox
  scope.querySelector('#stk-chk-movement')?.addEventListener('change', (e) => {
    movementOnlyFilter = e.target.checked;
    weeklyPage = 1;
    renderActiveTabOnly();
  });

  // Archived items checkbox
  scope.querySelector('#stk-chk-archived')?.addEventListener('change', (e) => {
    showArchivedItems = e.target.checked;
    itemsPage = 1;
    renderActiveTabOnly();
  });

  // Daily date picker & quick actions
  const dp = scope.querySelector('#stk-daily-date-picker');
  dp?.addEventListener('change', (e) => {
    if (e.target.value) {
      selectedDailyDate = e.target.value;
      dailyPage = 1;
      renderActiveTabOnly();
    }
  });
  scope.querySelector('#stk-btn-daily-today')?.addEventListener('click', () => {
    selectedDailyDate = todayKey();
    dailyPage = 1;
    renderActiveTabOnly();
  });
  scope.querySelector('#stk-btn-daily-in')?.addEventListener('click', () => openEntryModal('IN', null, selectedDailyDate));
  scope.querySelector('#stk-btn-daily-out')?.addEventListener('click', () => openEntryModal('OUT', null, selectedDailyDate));

  // Add item button inside Items tab
  scope.querySelector('#stk-btn-add-item-tab')?.addEventListener('click', () => openItemModal());

  // Quick IN / OUT buttons on table rows & alerts
  scope.querySelectorAll('[data-quick-in]').forEach(b => {
    b.addEventListener('click', () => openEntryModal('IN', b.dataset.quickIn));
  });
  scope.querySelectorAll('[data-quick-out]').forEach(b => {
    b.addEventListener('click', () => openEntryModal('OUT', b.dataset.quickOut));
  });

  // Inline min_stock threshold editor
  scope.querySelectorAll('.stk-min-inline-input').forEach(inp => {
    inp.addEventListener('change', async () => {
      const itemId = inp.dataset.minItemId;
      const val = Math.max(0, safeNum(inp.value, 0));
      inp.disabled = true;
      try {
        await stockStore.updateMinStock(itemId, val);
      } catch (err) {
        alert('Failed to update min stock threshold: ' + (err?.message || err));
      } finally {
        inp.disabled = false;
      }
    });
  });

  // Edit, toggle availability & delete item
  scope.querySelectorAll('[data-edit-item]').forEach(b => {
    b.addEventListener('click', () => openItemModal(b.dataset.editItem));
  });
  scope.querySelectorAll('[data-toggle-avail]').forEach(b => {
    b.addEventListener('click', async () => {
      try {
        await stockStore.toggleItemAvailability(b.dataset.toggleAvail);
      } catch (err) {
        alert('Failed to update item availability: ' + (err?.message || err));
      }
    });
  });
  scope.querySelectorAll('[data-delete-item]').forEach(b => {
    b.addEventListener('click', async () => {
      const itm = stockStore.getData().items.find(x => x.id === b.dataset.deleteItem);
      const label = itm ? `${itm.name} (${itm.sku})` : 'this catalog item';
      if (!confirm(`Delete ${label} from catalog? Past movement records are preserved, or you can Archive instead.`)) return;
      try {
        await stockStore.deleteItem(b.dataset.deleteItem);
      } catch (err) {
        alert('Failed to delete item: ' + (err?.message || err));
      }
    });
  });

  // Delete entries (daily & weekly)
  scope.querySelectorAll('[data-del-in]').forEach(b => {
    b.addEventListener('click', async () => {
      if (confirm('Delete this Stock IN entry?')) {
        try {
          await stockStore.deleteEntry('IN', b.dataset.delIn);
        } catch (err) {
          alert('Failed to delete entry: ' + (err?.message || err));
        }
      }
    });
  });
  scope.querySelectorAll('[data-del-out]').forEach(b => {
    b.addEventListener('click', async () => {
      if (confirm('Delete this Stock OUT entry?')) {
        try {
          await stockStore.deleteEntry('OUT', b.dataset.delOut);
        } catch (err) {
          alert('Failed to delete entry: ' + (err?.message || err));
        }
      }
    });
  });

  // Inspect active FIFO batches
  scope.querySelectorAll('[data-view-batch]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      openItemBatchModal(b.dataset.viewBatch);
    });
  });

  // Weekly movement filter pills
  scope.querySelectorAll('[data-mv-filter]').forEach(b => {
    b.addEventListener('click', () => {
      weeklyMovementFilter = b.dataset.mvFilter;
      renderActiveTabOnly();
    });
  });
}

function bindEvents() {
  const panel = document.getElementById('panel-stock');
  if (!panel) return;

  // Week navigation
  panel.querySelector('#stk-prev-week')?.addEventListener('click', () => {
    currentWeek = shiftWeek(currentWeek, -1);
    render();
  });
  panel.querySelector('#stk-next-week')?.addEventListener('click', () => {
    currentWeek = shiftWeek(currentWeek, +1);
    render();
  });
  panel.querySelector('#stk-current-week')?.addEventListener('click', () => {
    currentWeek = getWeekInfo(new Date());
    render();
  });

  // Action buttons
  panel.querySelector('#stk-btn-open-in')?.addEventListener('click', () => openEntryModal('IN'));
  panel.querySelector('#stk-btn-open-out')?.addEventListener('click', () => openEntryModal('OUT'));

  // Low-Stock Alert Strip controls
  panel.querySelector('#stk-btn-filter-low-stock')?.addEventListener('click', () => {
    lowStockOnlyFilter = !lowStockOnlyFilter;
    if (lowStockOnlyFilter && activeTab !== 'items' && activeTab !== 'weekly') {
      activeTab = 'items';
    }
    weeklyPage = 1;
    itemsPage = 1;
    render();
  });
  panel.querySelectorAll('#stk-low-stock-strip [data-quick-in]').forEach(btn => {
    btn.addEventListener('click', () => openEntryModal('IN', btn.dataset.quickIn || null));
  });
  panel.querySelector('#stk-strip-check-email')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const data = stockStore.getData();
    const lowIds = data.items
      .filter(i => i.isAvailable !== false && (safeNum(i.storedQty, 0) <= 0 || (safeNum(i.min, 0) > 0 && safeNum(i.storedQty, 0) <= safeNum(i.min, 0))))
      .map(i => i.id);
    if (lowIds.length === 0) return;
    triggerLowStockAlertCheck(lowIds);
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = '✅ Check Sent';
      btn.disabled = true;
      setTimeout(() => {
        btn.textContent = orig;
        btn.disabled = false;
      }, 2500);
    }
  });

  // More dropdown toggle
  const moreBtn = panel.querySelector('#stk-btn-more');
  moreBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    moreMenuOpen = !moreMenuOpen;
    const menu = panel.querySelector('#stk-more-menu');
    if (menu) menu.style.display = moreMenuOpen ? 'flex' : 'none';
  });

  // Dropdown items
  panel.querySelector('#stk-act-add-item')?.addEventListener('click', () => { moreMenuOpen = false; openItemModal(); });
  panel.querySelector('#stk-act-resync')?.addEventListener('click', () => { moreMenuOpen = false; stockStore.syncDB(); });
  panel.querySelector('#stk-act-export-excel')?.addEventListener('click', () => { moreMenuOpen = false; exportExcel(); });
  panel.querySelector('#stk-act-export-pdf')?.addEventListener('click', () => { moreMenuOpen = false; exportPDF(); });

  // Tabs
  panel.querySelectorAll('.stk-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      render();
    });
  });

  // Day cards click
  panel.querySelectorAll('.stk-day-card').forEach(card => {
    card.addEventListener('click', () => {
      selectedDailyDate = card.dataset.day;
      activeTab = 'daily';
      render();
    });
  });

  // Search input — update tab container only so cursor/selection never jumps
  const searchInput = panel.querySelector('#stk-search-input');
  searchInput?.addEventListener('input', (e) => {
    itemSearchQuery = e.target.value;
    weeklyPage = 1;
    dailyPage = 1;
    itemsPage = 1;
    renderActiveTabOnly();
  });

  bindTabEvents(panel.querySelector('#stk-tab-container'));
}

// ───────────── Entry Modal (IN / OUT) ─────────────
function openEntryModal(mode = 'IN', presetSku = null, presetDate = null) {
  const root = document.getElementById('stk-modal-root');
  if (!root) return;

  const data = stockStore.getData();
  const activePool = data.items.filter(i => i.isAvailable !== false || i.sku === presetSku);
  const sortedItems = [...(activePool.length > 0 ? activePool : data.items)].sort((a, b) => a.name.localeCompare(b.name));
  const defaultSku = presetSku || (sortedItems[0] ? sortedItems[0].sku : '');
  const selectedItem = sortedItems.find(i => i.sku === defaultSku) || sortedItems[0];
  const initialDate = presetDate || todayKey();

  root.innerHTML = `
    <div class="stk-modal-backdrop" id="stk-entry-modal">
      <div class="stk-modal-card">
        <div class="stk-modal-head ${mode.toLowerCase()}" id="stk-entry-modal-head">
          <h3 class="stk-modal-title" id="stk-entry-modal-title">
            ${mode === 'IN' ? '📥 Record Stock IN (Purchase)' : '📤 Record Stock OUT (Kitchen Usage)'}
          </h3>
          <button type="button" class="stk-modal-close" id="stk-modal-close-btn">&times;</button>
        </div>

        <form id="stk-entry-form">
          <div class="stk-modal-body">
            <!-- Mode switch -->
            <div style="display:flex;background:#f1f5f9;padding:0.25rem;border-radius:10px;gap:0.25rem;">
              <button type="button" id="stk-switch-in" style="flex:1;padding:0.4rem;border:none;border-radius:8px;font-weight:800;font-size:0.8rem;cursor:pointer;background:${mode === 'IN' ? '#059669' : 'transparent'};color:${mode === 'IN' ? '#fff' : '#475569'};">
                + Stock IN
              </button>
              <button type="button" id="stk-switch-out" style="flex:1;padding:0.4rem;border:none;border-radius:8px;font-weight:800;font-size:0.8rem;cursor:pointer;background:${mode === 'OUT' ? '#d97706' : 'transparent'};color:${mode === 'OUT' ? '#fff' : '#475569'};">
                − Stock OUT
              </button>
            </div>

            <div id="stk-entry-error" style="display:none;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:0.55rem 0.75rem;border-radius:8px;font-size:0.8rem;font-weight:700;"></div>

            <!-- Item Selector -->
            <div>
              <label class="stk-label">Select Item *</label>
              <select id="stk-form-item" class="stk-select" required>
                ${sortedItems.map(i => `
                  <option value="${escapeHtml(i.sku)}" ${i.sku === defaultSku ? 'selected' : ''}>
                    ${escapeHtml(i.name)} (${escapeHtml(i.sku)}) · Bal: ${fmtQty(i.storedQty)} ${escapeHtml(i.unit)}
                  </option>
                `).join('')}
              </select>
            </div>

            <!-- Date & Quantity -->
            <div class="stk-form-row">
              <div>
                <label class="stk-label">Date *</label>
                <input type="date" id="stk-form-date" class="stk-input" value="${escapeHtml(initialDate)}" required />
              </div>
              <div>
                <label class="stk-label">Quantity (<span id="stk-form-unit">${escapeHtml(selectedItem?.unit || 'pcs')}</span>) *</label>
                <input type="number" step="any" min="0.001" id="stk-form-qty" class="stk-input" placeholder="e.g. 10" required />
              </div>
            </div>

            <!-- IN specific: Rate & Total -->
            <div id="stk-in-fields" style="display:${mode === 'IN' ? 'flex' : 'none'};flex-direction:column;gap:0.75rem;">
              <div class="stk-form-row">
                <div>
                  <label class="stk-label">Purchase Rate (₹ / unit) *</label>
                  <input type="number" step="any" min="0.01" id="stk-form-cost" class="stk-input" value="${selectedItem?.cost > 0 ? selectedItem.cost : ''}" placeholder="0.00 (Required)" ${mode === 'IN' ? 'required' : 'disabled'} />
                  <span style="font-size:0.75rem;color:#059669;display:block;margin-top:2px;">💡 Required: FIFO uses this price to value inventory &amp; usage</span>
                </div>
                <div>
                  <label class="stk-label">Total Cost (₹)</label>
                  <input type="number" step="any" min="0.01" id="stk-form-total" class="stk-input" placeholder="0.00" ${mode !== 'IN' ? 'disabled' : ''} />
                  <span style="font-size:0.75rem;color:#64748b;display:block;margin-top:2px;">Rate × Qty (Auto-calculated)</span>
                </div>
              </div>

              <div>
                <label class="stk-label">Supplier / Vendor</label>
                <input type="text" id="stk-form-supplier" class="stk-input" placeholder="e.g. Royal Traders" value="${escapeHtml(selectedItem?.supplier || '')}" />
              </div>

              <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.78rem;font-weight:600;color:#334155;cursor:pointer;">
                <input type="checkbox" id="stk-form-update-master" checked />
                Update default item purchase rate
              </label>
            </div>

            <!-- OUT specific: Reason & FIFO Impact Preview -->
            <div id="stk-out-fields" style="display:${mode === 'OUT' ? 'flex' : 'none'};flex-direction:column;gap:0.75rem;">
              <div>
                <label class="stk-label">Reason *</label>
                <select id="stk-form-reason" class="stk-select">
                  <option value="Kitchen Prep">👨‍🍳 Kitchen Prep (Daily Cooking)</option>
                  <option value="Waste / Spoilage">🗑️ Waste / Spoilage</option>
                  <option value="Staff Meal">🍲 Staff Meal</option>
                  <option value="Damaged / Expired">⚠️ Damaged / Expired</option>
                  <option value="Other">📝 Other</option>
                </select>
              </div>

              <div class="stk-preview-box" id="stk-out-preview-box">
                <span style="font-weight:700;">Live FIFO Impact:</span>
                <span id="stk-out-preview-text">Enter quantity to calculate FIFO valuation...</span>
              </div>
            </div>

            <!-- Notes -->
            <div>
              <label class="stk-label">Notes (Optional)</label>
              <input type="text" id="stk-form-notes" class="stk-input" placeholder="e.g. Morning delivery, invoice #124" />
            </div>
          </div>

          <div class="stk-modal-foot">
            <button type="button" class="stk-btn-subtle" id="stk-modal-cancel">Cancel</button>
            <button type="submit" class="stk-btn-in" id="stk-modal-submit" style="background:${mode === 'IN' ? '#059669' : '#d97706'};">
              Save Entry
            </button>
          </div>
        </form>
      </div>
    </div>
  `;

  // Bind modal interactive events
  let curMode = mode;
  let isSubmitting = false;
  const itemSelect = document.getElementById('stk-form-item');
  const qtyInput = document.getElementById('stk-form-qty');
  const costInput = document.getElementById('stk-form-cost');
  const totalInput = document.getElementById('stk-form-total');
  const supplierInput = document.getElementById('stk-form-supplier');
  const unitSpan = document.getElementById('stk-form-unit');
  const inFields = document.getElementById('stk-in-fields');
  const outFields = document.getElementById('stk-out-fields');
  const submitBtn = document.getElementById('stk-modal-submit');
  const previewText = document.getElementById('stk-out-preview-text');
  const modalHead = document.getElementById('stk-entry-modal-head');
  const modalTitle = document.getElementById('stk-entry-modal-title');
  const switchInBtn = document.getElementById('stk-switch-in');
  const switchOutBtn = document.getElementById('stk-switch-out');
  const errBox = document.getElementById('stk-entry-error');

  const showEntryError = (msg) => {
    if (!errBox) return alert(msg);
    errBox.textContent = msg;
    errBox.style.display = 'block';
  };

  const updateModalState = (newMode) => {
    curMode = newMode;
    inFields.style.display = curMode === 'IN' ? 'flex' : 'none';
    outFields.style.display = curMode === 'OUT' ? 'flex' : 'none';
    if (costInput) {
      costInput.required = (curMode === 'IN');
      costInput.disabled = (curMode !== 'IN');
    }
    if (totalInput) {
      totalInput.disabled = (curMode !== 'IN');
    }
    if (modalHead) modalHead.className = `stk-modal-head ${curMode.toLowerCase()}`;
    if (modalTitle) {
      modalTitle.textContent = curMode === 'IN' ? '📥 Record Stock IN (Purchase)' : '📤 Record Stock OUT (Kitchen Usage)';
    }
    if (switchInBtn) {
      switchInBtn.style.background = curMode === 'IN' ? '#059669' : 'transparent';
      switchInBtn.style.color = curMode === 'IN' ? '#fff' : '#475569';
    }
    if (switchOutBtn) {
      switchOutBtn.style.background = curMode === 'OUT' ? '#d97706' : 'transparent';
      switchOutBtn.style.color = curMode === 'OUT' ? '#fff' : '#475569';
    }
    if (submitBtn) submitBtn.style.background = curMode === 'IN' ? '#059669' : '#d97706';
    if (errBox) errBox.style.display = 'none';
    updatePreview();
  };

  const updatePreview = () => {
    const sku = itemSelect.value;
    const itm = data.items.find(i => i.sku === sku);
    if (!itm) return;
    unitSpan.textContent = itm.unit;

    if (curMode === 'IN') {
      const q = safeNum(qtyInput.value, 0);
      const c = safeNum(costInput.value, 0);
      if (q > 0 && c > 0) totalInput.value = (q * c).toFixed(2);
    } else {
      const q = safeNum(qtyInput.value, 0);
      if (q > 0) {
        const pv = previewOut(data, sku, q);
        const rem = pv.available - q;
        const lotsHtml = pv.lotsUsed && pv.lotsUsed.length > 0
          ? `<div style="margin-top:6px;padding:6px 10px;background:#fef3c7;border:1px solid #fde68a;border-radius:8px;font-size:0.76rem;color:#92400e;">
               <strong style="display:block;margin-bottom:3px;">📦 FIFO Batches Consumed (Oldest First):</strong>
               ${pv.lotsUsed.map((l, i) => `• Batch #${i + 1} (${escapeHtml(l.dateStr)}): <strong>${fmtQty(l.qty)} ${escapeHtml(itm.unit)}</strong> @ ₹${l.cost.toFixed(2)} = ₹${l.amount.toFixed(2)}`).join('<br/>')}
             </div>`
          : '';
        previewText.innerHTML = `
          Deducting <strong>${fmtQty(q)} ${escapeHtml(itm.unit)}</strong>: Total FIFO cost will be <strong>${inr(pv.cost)}</strong> (Avg ₹${pv.effectiveRate.toFixed(2)}/${escapeHtml(itm.unit)}).<br/>
          New Stock Balance will be <strong style="color:${rem < 0 ? '#be123c' : '#047857'};">${fmtQty(rem)} ${escapeHtml(itm.unit)}</strong>.
          ${lotsHtml}
          ${rem < 0 ? '<span style="color:#be123c;display:block;margin-top:3px;font-weight:700;">⚠️ Insufficient balance! Negative stock will be logged.</span>' : ''}
        `;
      } else {
        previewText.textContent = `Available Balance: ${fmtQty(itm.storedQty)} ${itm.unit}. (Cost is auto-calculated using FIFO)`;
      }
    }
  };

  itemSelect.addEventListener('change', () => {
    const itm = data.items.find(i => i.sku === itemSelect.value);
    if (itm) {
      if (costInput) costInput.value = itm.cost > 0 ? itm.cost : '';
      if (supplierInput) supplierInput.value = itm.supplier || '';
      if (totalInput) totalInput.value = '';
    }
    updatePreview();
  });
  qtyInput.addEventListener('input', updatePreview);
  costInput?.addEventListener('input', () => {
    const q = safeNum(qtyInput.value, 0);
    const c = safeNum(costInput.value, 0);
    if (q > 0 && c > 0) totalInput.value = (q * c).toFixed(2);
    else if (totalInput) totalInput.value = '';
  });
  totalInput?.addEventListener('input', () => {
    const q = safeNum(qtyInput.value, 0);
    const tot = safeNum(totalInput.value, 0);
    if (q > 0 && tot > 0) costInput.value = (tot / q).toFixed(2);
  });

  switchInBtn?.addEventListener('click', () => updateModalState('IN'));
  switchOutBtn?.addEventListener('click', () => updateModalState('OUT'));

  const closeModal = () => { root.innerHTML = ''; };
  document.getElementById('stk-modal-close-btn')?.addEventListener('click', closeModal);
  document.getElementById('stk-modal-cancel')?.addEventListener('click', closeModal);

  // Initialize exact input constraints
  updateModalState(mode);

  // Form submit
  document.getElementById('stk-entry-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (errBox) errBox.style.display = 'none';

    const sku = itemSelect.value;
    const date = document.getElementById('stk-form-date').value;
    const qty = safeNum(qtyInput.value);
    const notes = document.getElementById('stk-form-notes')?.value;

    if (qty <= 0) return showEntryError('Please enter a valid quantity greater than 0.');

    try {
      isSubmitting = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';
      }

      if (curMode === 'IN') {
        const costPrice = safeNum(costInput.value);
        if (costPrice <= 0) {
          throw new Error('Purchase Rate / Price (₹) per unit is required for Stock IN.');
        }
        const supplier = supplierInput?.value;
        const updateMasterCost = document.getElementById('stk-form-update-master')?.checked;
        await stockStore.recordIn({ sku, date, qty, costPrice, supplier, notes, updateMasterCost });
      } else {
        const reason = document.getElementById('stk-form-reason')?.value;
        await stockStore.recordOut({ sku, date, qty, reason, notes, allowNegative: true });
      }
      closeModal();
    } catch (err) {
      showEntryError(err?.message || 'Failed to save stock entry.');
    } finally {
      isSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Entry';
      }
    }
  });
}

// ───────────── FIFO Batch Inspector & Item History Modal ─────────────
function openItemBatchModal(sku) {
  const root = document.getElementById('stk-modal-root');
  if (!root) return;

  const data = stockStore.getData();
  const info = getItemLots(data, sku);
  const itm = data.items.find(i => i.sku === sku);

  root.innerHTML = `
    <div class="stk-modal-backdrop" id="stk-batch-modal">
      <div class="stk-modal-card" style="max-width:780px;width:95%;">
        <div class="stk-modal-head" style="background:#0f172a;color:#fff;">
          <div>
            <h3 class="stk-modal-title" style="color:#fff;">📦 FIFO Inventory Batches &amp; Movement Log</h3>
            <div style="font-size:0.8rem;color:#94a3b8;margin-top:2px;">
              ${escapeHtml(info.name)} (${escapeHtml(info.sku)}) · Category: ${escapeHtml(itm?.category || 'General')}
            </div>
          </div>
          <button type="button" class="stk-modal-close" id="stk-batch-modal-close" style="color:#fff;">&times;</button>
        </div>

        <div class="stk-modal-body" style="display:flex;flex-direction:column;gap:1.25rem;max-height:75vh;overflow-y:auto;">
          <!-- Summary Strip -->
          <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(160px, 1fr));gap:0.75rem;">
            <div style="background:#f8fafc;padding:0.75rem;border-radius:12px;border:1px solid #e2e8f0;">
              <div style="font-size:0.75rem;color:#64748b;font-weight:700;text-transform:uppercase;">Current Stock</div>
              <div style="font-size:1.2rem;font-weight:900;color:#0f172a;font-family:monospace;">${fmtQty(info.totalQty)} ${escapeHtml(info.unit)}</div>
            </div>
            <div style="background:#f8fafc;padding:0.75rem;border-radius:12px;border:1px solid #e2e8f0;">
              <div style="font-size:0.75rem;color:#64748b;font-weight:700;text-transform:uppercase;">Total Inventory Value</div>
              <div style="font-size:1.2rem;font-weight:900;color:#047857;font-family:monospace;">${inr(info.totalValue)}</div>
            </div>
            <div style="background:#f8fafc;padding:0.75rem;border-radius:12px;border:1px solid #e2e8f0;">
              <div style="font-size:0.75rem;color:#64748b;font-weight:700;text-transform:uppercase;">FIFO Avg Valuation</div>
              <div style="font-size:1.2rem;font-weight:900;color:#3b82f6;font-family:monospace;">₹ ${info.avgRate.toFixed(2)} / ${escapeHtml(info.unit)}</div>
            </div>
            <div style="background:#f8fafc;padding:0.75rem;border-radius:12px;border:1px solid #e2e8f0;">
              <div style="font-size:0.75rem;color:#64748b;font-weight:700;text-transform:uppercase;">Active Batches</div>
              <div style="font-size:1.2rem;font-weight:900;color:#7c3aed;font-family:monospace;">${info.activeLots.length} lot(s)</div>
            </div>
          </div>

          <!-- FIFO Explanation Banner -->
          <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:0.75rem 1rem;font-size:0.82rem;color:#166534;display:flex;align-items:flex-start;gap:0.6rem;">
            <span style="font-size:1.2rem;line-height:1;">ℹ️</span>
            <div>
              <strong>FIFO (First In, First Out) Rule:</strong>
              Oldest purchase batches are consumed first on Stock OUT at their original purchase rate before newer batches are used.
            </div>
          </div>

          ${info.deficitQty > 0 ? `
            <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:0.75rem 1rem;font-size:0.82rem;color:#991b1b;display:flex;align-items:flex-start;gap:0.6rem;">
              <span style="font-size:1.2rem;line-height:1;">⚠️</span>
              <div>
                <strong>Active Inventory Deficit (Negative Balance):</strong>
                This item has an unsettled deficit of <strong>${fmtQty(info.deficitQty)} ${escapeHtml(info.unit)}</strong> (estimated liability ₹ ${info.deficitValue.toFixed(2)}). An incoming stock entry will settle this liability and reconcile any price variance.
              </div>
            </div>
          ` : ''}

          ${info.hasDiscrepancy ? `
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:0.75rem 1rem;font-size:0.82rem;color:#92400e;display:flex;align-items:flex-start;gap:0.6rem;">
              <span style="font-size:1.2rem;line-height:1;">⚠️</span>
              <div>
                <strong>Physical Stock vs Ledger Discrepancy:</strong>
                Item master stock (${fmtQty(itm?.storedQty || 0)} ${escapeHtml(info.unit)}) has a variance of ${fmtQty(Math.abs(info.ledgerVariance))} ${escapeHtml(info.unit)} against the movement ledger (${fmtQty((itm?.storedQty || 0) - (info.ledgerVariance || 0))} ${escapeHtml(info.unit)}).
              </div>
            </div>
          ` : ''}

          <!-- Section 1: Active Batches Remaining On Hand -->
          <div>
            <h4 style="margin:0 0 0.5rem;font-size:0.95rem;font-weight:800;color:#0f172a;display:flex;align-items:center;gap:0.4rem;">
              <span>📦</span> Active FIFO Batches on Shelf (${info.activeLots.length})
            </h4>
            ${info.activeLots.length === 0
              ? `<div style="padding:1.5rem;text-align:center;background:#f8fafc;border-radius:10px;color:#94a3b8;font-weight:600;">No active stock batches in hand. Stock is 0 or negative.</div>`
              : `
                <div class="stk-table-scroll" style="border:1px solid #e2e8f0;border-radius:10px;">
                  <table class="stk-table">
                    <thead>
                      <tr style="background:#f8fafc;">
                        <th style="font-size:0.75rem;">Batch Queue</th>
                        <th style="font-size:0.75rem;">Received Date</th>
                        <th class="num" style="font-size:0.75rem;">Remaining Qty</th>
                        <th class="num" style="font-size:0.75rem;">Purchase Rate (₹)</th>
                        <th class="num" style="font-size:0.75rem;">Batch Value (₹)</th>
                        <th style="font-size:0.75rem;">Supplier / Source</th>
                        <th style="font-size:0.75rem;text-align:center;">Priority</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${info.activeLots.map((lot, idx) => `
                        <tr style="${idx === 0 ? 'background:#ecfdf5;' : ''}">
                          <td><strong>Batch #${idx + 1}</strong></td>
                          <td style="font-family:monospace;font-size:0.8rem;">${escapeHtml(lot.dateStr)}</td>
                          <td class="num font-mono" style="font-weight:800;">${fmtQty(lot.qty)} ${escapeHtml(info.unit)}</td>
                          <td class="num font-mono" style="font-weight:800;color:#047857;">₹ ${lot.cost.toFixed(2)}</td>
                          <td class="num font-mono" style="font-weight:800;">${inr(lot.total)}</td>
                          <td style="font-size:0.8rem;color:#475569;">${escapeHtml(lot.supplier || '—')}</td>
                          <td style="text-align:center;">
                            ${idx === 0
                              ? `<span class="stk-pill ok" style="font-size:0.75rem;padding:0.2rem 0.5rem;">⚡ 1st In Line (Next OUT)</span>`
                              : `<span class="stk-pill" style="font-size:0.75rem;padding:0.2rem 0.5rem;background:#e0e7ff;color:#4338ca;">Queue #${idx + 1}</span>`
                            }
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `
            }
          </div>

          <!-- Section 2: Complete Movement Activity Timeline -->
          <div>
            <h4 style="margin:0 0 0.5rem;font-size:0.95rem;font-weight:800;color:#0f172a;display:flex;align-items:center;gap:0.4rem;">
              <span>📜</span> Complete Activity History (IN &amp; OUT Timeline)
            </h4>
            ${info.timeline.length === 0
              ? `<div style="padding:1.5rem;text-align:center;background:#f8fafc;border-radius:10px;color:#94a3b8;font-weight:600;">No movement history recorded yet.</div>`
              : `
                <div class="stk-table-scroll" style="border:1px solid #e2e8f0;border-radius:10px;max-height:280px;">
                  <table class="stk-table">
                    <thead>
                      <tr style="background:#f8fafc;">
                        <th style="font-size:0.75rem;">Date</th>
                        <th style="font-size:0.75rem;">Type</th>
                        <th class="num" style="font-size:0.75rem;">Qty</th>
                        <th class="num" style="font-size:0.75rem;">Rate (₹)</th>
                        <th class="num" style="font-size:0.75rem;">Total (₹)</th>
                        <th style="font-size:0.75rem;">Party / Purpose</th>
                        <th style="font-size:0.75rem;">Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${info.timeline.map(m => `
                        <tr>
                          <td style="font-family:monospace;font-size:0.8rem;">${escapeHtml(m.date instanceof Date ? m.date.toLocaleDateString('en-GB') : m.date)}</td>
                          <td>
                            <span class="stk-pill ${m.type === 'IN' ? 'ok' : 'low'}" style="font-size:0.75rem;padding:0.2rem 0.45rem;">
                              ${m.type === 'IN' ? '📥 IN (Purchase)' : '📤 OUT (Usage)'}
                            </span>
                          </td>
                          <td class="num font-mono" style="font-weight:800;color:${m.type === 'IN' ? '#047857' : '#d97706'};">
                            ${m.type === 'IN' ? '+' : '−'} ${fmtQty(m.qty)} ${escapeHtml(info.unit)}
                          </td>
                          <td class="num font-mono">₹ ${safeNum(m.rate).toFixed(2)}</td>
                          <td class="num font-mono" style="font-weight:800;color:${m.type === 'IN' ? '#047857' : '#d97706'};">
                            ${m.type === 'IN' ? '+' : '−'} ${inr(m.amount)}
                          </td>
                          <td style="font-size:0.8rem;color:#334155;">${escapeHtml(m.party || '—')}</td>
                          <td style="font-size:0.75rem;color:#64748b;">${escapeHtml(m.notes || '—')}</td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `
            }
          </div>
        </div>

        <div class="stk-modal-foot">
          <button type="button" class="stk-btn-subtle" id="stk-batch-modal-ok">Close</button>
        </div>
      </div>
    </div>
  `;

  const close = () => { root.innerHTML = ''; };
  document.getElementById('stk-batch-modal-close')?.addEventListener('click', close);
  document.getElementById('stk-batch-modal-ok')?.addEventListener('click', close);
}

// ───────────── Add / Edit Item Modal ─────────────
function openItemModal(itemId = null) {
  const root = document.getElementById('stk-modal-root');
  if (!root) return;

  const data = stockStore.getData();
  const item = itemId ? data.items.find(i => i.id === itemId) : null;
  const catOptions = Array.from(new Set([...getAllCategories(data), 'Other']));

  root.innerHTML = `
    <div class="stk-modal-backdrop" id="stk-item-modal">
      <div class="stk-modal-card">
        <div class="stk-modal-head" style="background:#4f46e5;color:#fff;">
          <h3 class="stk-modal-title">${item ? '✏️ Edit Catalog Item' : '📦 Add New Item'}</h3>
          <button type="button" class="stk-modal-close" id="stk-item-modal-close">&times;</button>
        </div>

        <form id="stk-item-form">
          <div class="stk-modal-body">
            <div id="stk-item-error" style="display:none;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:0.55rem 0.75rem;border-radius:8px;font-size:0.8rem;font-weight:700;"></div>

            <div class="stk-form-row">
              <div>
                <label class="stk-label">SKU *</label>
                <input type="text" id="stk-item-sku" class="stk-input" value="${escapeHtml(item ? item.sku : `J${String(data.items.length + 1).padStart(3, '0')}`)}" ${item ? 'readonly style="background:#f8fafc;color:#64748b;"' : ''} required />
                ${item ? '<span style="font-size:0.75rem;color:#64748b;display:block;margin-top:2px;">SKU is locked to preserve FIFO history</span>' : ''}
              </div>
              <div>
                <label class="stk-label">Category *</label>
                <select id="stk-item-cat" class="stk-select">
                  ${catOptions.map(c => `
                    <option value="${escapeHtml(c)}" ${item && item.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>
                  `).join('')}
                </select>
              </div>
            </div>

            <div>
              <label class="stk-label">Item Name *</label>
              <input type="text" id="stk-item-name" class="stk-input" value="${escapeHtml(item ? item.name : '')}" required placeholder="e.g. Basmati Rice" />
            </div>

            <div class="stk-form-row">
              <div>
                <label class="stk-label">Unit of Measure *</label>
                <select id="stk-item-unit" class="stk-select">
                  ${['kg', 'g', 'L', 'ml', 'pcs', 'packet', 'box'].map(u => `
                    <option value="${escapeHtml(u)}" ${item && item.unit === u ? 'selected' : ''}>${escapeHtml(u)}</option>
                  `).join('')}
                </select>
              </div>
              <div>
                <label class="stk-label">Default Purchase Rate (₹) *</label>
                <input type="number" step="any" min="0.01" id="stk-item-cost" class="stk-input" value="${item && item.cost > 0 ? item.cost : ''}" required placeholder="0.00 (Required)" />
                <span style="font-size:0.75rem;color:#059669;display:block;margin-top:2px;">💡 Required for FIFO valuation &amp; food costing</span>
              </div>
            </div>

            <div class="stk-form-row">
              <div>
                <label class="stk-label">Min Stock Alert Threshold (min_stock)</label>
                <input type="number" step="any" min="0" id="stk-item-min" class="stk-input" value="${item ? item.min : 5}" />
                <span style="font-size:0.75rem;color:#b45309;display:block;margin-top:2px;">📧 Triggers Low-Stock Email Alert when balance ≤ this limit</span>
              </div>
              <div>
                <label class="stk-label">${item ? 'Current Stock Qty' : 'Initial Stock Qty'}</label>
                <input type="number" step="any" id="stk-item-qty" class="stk-input" value="${item ? item.storedQty : 0}" />
                ${item ? '<span style="font-size:0.75rem;color:#64748b;display:block;margin-top:2px;">Changes record a balanced FIFO audit adjustment</span>' : ''}
              </div>
            </div>

            <div>
              <label class="stk-label">Preferred Supplier</label>
              <input type="text" id="stk-item-supplier" class="stk-input" value="${escapeHtml(item ? item.supplier : '')}" placeholder="e.g. Royal Traders" />
            </div>

            <label style="display:flex;align-items:center;gap:0.45rem;font-size:0.8rem;font-weight:700;color:#334155;cursor:pointer;">
              <input type="checkbox" id="stk-item-available" ${!item || item.isAvailable !== false ? 'checked' : ''} />
              Active in Stock Catalog (uncheck to archive)
            </label>
          </div>

          <div class="stk-modal-foot">
            <button type="button" class="stk-btn-subtle" id="stk-item-cancel">Cancel</button>
            <button type="submit" class="stk-btn-in" id="stk-item-submit">Save Item</button>
          </div>
        </form>
      </div>
    </div>
  `;

  const closeModal = () => { root.innerHTML = ''; };
  document.getElementById('stk-item-modal-close')?.addEventListener('click', closeModal);
  document.getElementById('stk-item-cancel')?.addEventListener('click', closeModal);

  let isSubmitting = false;
  const submitBtn = document.getElementById('stk-item-submit');
  const errBox = document.getElementById('stk-item-error');

  document.getElementById('stk-item-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (errBox) errBox.style.display = 'none';

    const cost = safeNum(document.getElementById('stk-item-cost').value);
    const storedQty = safeNum(document.getElementById('stk-item-qty').value);
    if (cost <= 0) {
      if (errBox) {
        errBox.textContent = 'Default Purchase Rate (₹) is required and must be greater than 0.';
        errBox.style.display = 'block';
      }
      return;
    }

    try {
      isSubmitting = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';
      }

      await stockStore.saveItem({
        id: item?.id,
        sku: document.getElementById('stk-item-sku').value,
        name: document.getElementById('stk-item-name').value,
        category: document.getElementById('stk-item-cat').value,
        unit: document.getElementById('stk-item-unit').value,
        cost,
        min: safeNum(document.getElementById('stk-item-min').value),
        storedQty,
        supplier: document.getElementById('stk-item-supplier').value,
        isAvailable: document.getElementById('stk-item-available')?.checked ?? true
      });
      closeModal();
    } catch (err) {
      if (errBox) {
        errBox.textContent = err?.message || 'Failed to save catalog item.';
        errBox.style.display = 'block';
      } else {
        alert(err?.message || 'Failed to save catalog item.');
      }
    } finally {
      isSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Save Item';
      }
    }
  });
}

// ───────────── Export Engine ─────────────
function exportExcel() {
  if (typeof XLSX === 'undefined') {
    alert('Excel engine (SheetJS) is loading. Please try again in a moment.');
    return;
  }

  const data = stockStore.getData();
  const period = computePeriod(data, currentWeek.start, currentWeek.end);

  const rows = period.rows.map(r => ({
    'SKU': r.sku,
    'Item Name': r.name,
    'Category': r.category,
    'Unit': r.unit,
    'Rate (INR)': r.rate,
    'Opening Qty': r.openQty,
    'Opening (INR)': r.openValue,
    'Inward Qty (+)': r.inQty,
    'Inward (INR)': r.inValue,
    'Usage Qty (-)': r.outQty,
    'Usage (INR)': r.outValue,
    'Closing Qty': r.closeQty,
    'Closing (INR)': r.closeValue,
    'Status': r.status
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `Week_${currentWeek.index}`);
  XLSX.writeFile(wb, `LIMRA_Stock_${currentWeek.key}.xlsx`);
}

function exportPDF() {
  if (typeof window === 'undefined' || !window.jspdf || !window.jspdf.jsPDF) {
    alert('PDF generator (jsPDF) is still loading. Please try again in a moment.');
    return;
  }

  const data = stockStore.getData();
  const period = computePeriod(data, currentWeek.start, currentWeek.end);
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const fmtRs = (v) => `Rs. ${safeNum(v, 0).toFixed(2)}`;

  doc.setFontSize(16);
  doc.text('LIMRA RESTAURANT - FIFO STOCK SUMMARY', 40, 40);
  doc.setFontSize(10);
  doc.text(`Period: ${currentWeek.title} (${currentWeek.rangeLabel})  |  Generated: ${new Date().toLocaleString('en-IN')}`, 40, 58);
  doc.text(
    `Opening: ${fmtRs(period.totals.openValue)}   |   Purchases (+IN): ${fmtRs(period.totals.inValue)}   |   Usage (-OUT): ${fmtRs(period.totals.outValue)}   |   Closing: ${fmtRs(period.totals.closeValue)}`,
    40,
    74
  );

  const body = period.rows.map(r => [
    r.sku,
    r.name,
    r.category,
    r.unit,
    fmtQty(r.openQty),
    fmtRs(r.openValue),
    r.inQty > 0 ? `+${fmtQty(r.inQty)}` : '0',
    fmtRs(r.inValue),
    r.outQty > 0 ? `-${fmtQty(r.outQty)}` : '0',
    fmtRs(r.outValue),
    fmtQty(r.closeQty),
    fmtRs(r.closeValue),
    r.status
  ]);

  if (typeof doc.autoTable === 'function') {
    doc.autoTable({
      startY: 90,
      head: [['SKU', 'Item', 'Category', 'Unit', 'Open Qty', 'Open Val', '+IN Qty', '+IN Val', '-OUT Qty', '-OUT Val', 'Close Qty', 'Close Val', 'Status']],
      body,
      styles: { fontSize: 7.5, cellPadding: 3 },
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] }
    });
  }

  doc.save(`LIMRA_Stock_${currentWeek.key}.pdf`);
}
