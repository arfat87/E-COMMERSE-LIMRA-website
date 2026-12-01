/**
 * =============================================================================
 * LIMRA ENTERPRISE POS — CASH SHIFTS, Z-REPORT & 9-REPORT ANALYTICS SUITE
 * =============================================================================
 * Covers:
 * - #/reports/shifts + Header Shift Pill (Open Shift, Pay In / Pay Out, Close + Z-Report)
 * - 9 Enterprise Reports:
 *   1. #/reports/sales-summary
 *   2. #/reports/by-item
 *   3. #/reports/by-category
 *   4. #/reports/by-employee
 *   5. #/reports/by-payment
 *   6. #/reports/receipts (History, Print, Resend, Partial Item Refund + Stock Restore)
 *   7. #/reports/by-modifier
 *   8. #/reports/discounts
 *   9. #/reports/taxes
 */

import { insforge, isMissingColumnError } from '../lib/insforge.js';
import { posState } from './state.js';
import { escapeHtml, fmtMoney, consolidateOrderItems, parseItemNameAndNotes } from './pos-utils.js';
import { showAdminToast } from './audio-alerts.js';
import { createPagination } from './pagination.js';
import { openCashDrawerNoSale, generateEnterpriseReceiptHtml, getPrinterSettings } from './thermal-printer.js';
import { canPermission, openPinLockModal } from './rbac-pin-timecards.js';
import { sendEmailNotification } from '../lib/email-service.js';
import { getEnterpriseCatalogState, findEnterpriseItemMatch } from './enterprise-catalog.js';
import { stockStore } from '../stock/stock-data.js';

const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
const normalizeStoreId = (sid) => {
  const s = sid || posState.getActiveStoreId();
  return (s && s !== 'all' && isUuid(s)) ? s : null;
};

const repPager = createPagination({ pageSize: 25 });

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
    window.showToast(msg, type);
  } else {
    showAdminToast(msg, type);
  }
}

function defaultDateRange() {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 29);
  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10)
  };
}

let repFilter = defaultDateRange();

function downloadCsv(filename, headers, rows) {
  const escCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [headers.map(escCsv).join(','), ...rows.map(r => r.map(escCsv).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

// ── SHIFT MANAGEMENT ──────────────────────────────────────────────────
export async function loadActiveShiftForStore(storeId = null) {
  const sid = normalizeStoreId(storeId);
  try {
    let q = insforge.from('cash_shifts').select('*').eq('status', 'open').order('opened_at', { ascending: false }).limit(1);
    if (sid) q = q.eq('store_id', sid);
    const { data, error } = await q;
    if (error) throw error;
    const active = Array.isArray(data) && data[0] ? data[0] : null;
    posState.setActiveShift(active);
    updateHeaderShiftPill(active);
    return active;
  } catch (err) {
    return posState.getActiveShift();
  }
}

export function updateHeaderShiftPill(shift = null) {
  if (typeof document === 'undefined') return;
  const lbl = document.getElementById('header-shift-label');
  const btn = document.getElementById('header-shift-btn');
  if (!lbl || !btn) return;
  if (shift && shift.status === 'open') {
    lbl.textContent = `Shift Open (${fmtMoney(shift.opening_cash || 0)})`;
    btn.style.borderColor = '#10b981';
  } else {
    lbl.textContent = 'Shift Closed';
    btn.style.borderColor = '';
  }
}

export async function renderEnterpriseShiftsPanel() {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('panel-enterprise-shifts') || document.getElementById('panel-enterprise-reports');
  if (!host) return;

  const storeId = normalizeStoreId();
  const activeShift = await loadActiveShiftForStore(storeId);
  let pastShifts = [];
  let movements = [];

  try {
    let sq = insforge.from('cash_shifts').select('*').order('opened_at', { ascending: false }).limit(40);
    if (storeId) sq = sq.eq('store_id', storeId);
    const { data } = await sq;
    pastShifts = Array.isArray(data) ? data : [];

    if (activeShift) {
      const { data: mv } = await insforge.from('cash_drawer_movements').select('*').eq('shift_id', activeShift.id).order('created_at', { ascending: false });
      movements = Array.isArray(mv) ? mv : [];
    }
  } catch (e) {}

  const getShiftStaffName = (sh) => {
    if (!sh) return 'Staff';
    if (sh.opened_by_name) return sh.opened_by_name;
    const m = String(sh.notes || '').match(/\[OPENED_BY:\s*([^\]]+)\]/i);
    if (m) return m[1].trim();
    return 'Staff';
  };

  let cashSalesTotal = 0;
  let cardUpiTotal = 0;
  let refundsCash = 0;
  if (activeShift) {
    try {
      let oq = insforge.from('orders').select('id,total_amount,payment_method,payment_status,payment_breakdown,created_at').gte('created_at', activeShift.opened_at);
      if (storeId) oq = oq.eq('store_id', storeId);
      let { data: ordRows, error: ordErr } = await oq;
      if (ordErr && isMissingColumnError(ordErr)) {
        const fbRes = await insforge.from('orders').select('id,total_amount,payment_method,payment_status,created_at').gte('created_at', activeShift.opened_at);
        ordRows = fbRes.data;
      }
      for (const o of ordRows || []) {
        if (o.payment_status === 'refunded') {
          refundsCash += Number(o.total_amount || 0);
          continue;
        }
        const pb = Array.isArray(o.payment_breakdown) && o.payment_breakdown.length > 0
          ? o.payment_breakdown
          : [{ method: o.payment_method || 'cash', amount: Number(o.total_amount || 0) }];
        for (const p of pb) {
          if (String(p.method || '').toLowerCase() === 'cash') cashSalesTotal += Number(p.amount || 0);
          else cardUpiTotal += Number(p.amount || 0);
        }
      }
    } catch (e) {}
  }

  const payIns = movements.filter(m => m.type === 'pay_in').reduce((s, m) => s + Number(m.amount || 0), 0);
  const payOuts = movements.filter(m => m.type === 'pay_out').reduce((s, m) => s + Number(m.amount || 0), 0);
  const expectedCash = activeShift ? Number(activeShift.opening_cash || 0) + cashSalesTotal + payIns - payOuts - refundsCash : 0;

  host.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
      <div>
        <h2 style="margin:0;font-size:1.2rem;">Cash Drawer Shifts & Z-Report</h2>
        <div style="font-size:0.82rem;color:var(--adm-muted);">Track opening float, Pay In / Pay Out, expected cash & closing variance.</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="adm-btn adm-btn-outline adm-btn-sm" id="shift-drawer-nosale-btn">Open Cash Drawer (No Sale)</button>
        ${activeShift
          ? `<button class="adm-btn adm-btn-outline adm-btn-sm" id="shift-payin-btn">+ Pay In</button>
             <button class="adm-btn adm-btn-outline adm-btn-sm" id="shift-payout-btn">- Pay Out</button>
             <button class="adm-btn adm-btn-danger adm-btn-sm" id="shift-close-btn">Close Shift & Z-Report</button>`
          : `<button class="adm-btn adm-btn-primary adm-btn-sm" id="shift-open-btn">Open New Shift</button>`
        }
      </div>
    </div>

    ${activeShift ? `
      <div class="ent-card">
        <div class="ent-card-header">
          <h3 class="ent-card-title">Current Open Shift (${escapeHtml(getShiftStaffName(activeShift))})</h3>
          <span class="adm-badge adm-badge-success">Opened ${new Date(activeShift.opened_at).toLocaleString()}</span>
        </div>
        <div class="ent-card-body">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px;">
            <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Starting Cash</div><div style="font-size:1.15rem;font-weight:800;">${fmtMoney(activeShift.opening_cash)}</div></div>
            <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Cash Sales</div><div style="font-size:1.15rem;font-weight:800;color:#10b981;">+${fmtMoney(cashSalesTotal)}</div></div>
            <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Card / UPI Sales</div><div style="font-size:1.15rem;font-weight:800;">${fmtMoney(cardUpiTotal)}</div></div>
            <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Pay In / Pay Out</div><div style="font-size:1.05rem;font-weight:700;">+${fmtMoney(payIns)} / -${fmtMoney(payOuts)}</div></div>
            <div class="ent-card" style="margin:0;padding:12px;border-color:#f59e0b;"><div style="font-size:0.75rem;color:var(--adm-muted);">Expected Cash</div><div style="font-size:1.2rem;font-weight:800;color:#f59e0b;">${fmtMoney(expectedCash)}</div></div>
          </div>
          ${movements.length > 0 ? `
            <h4 style="margin:8px 0;font-size:0.88rem;">Cash Drawer Movements</h4>
            <table class="adm-table" style="width:100%;">
              <thead><tr><th>Time</th><th>Type</th><th>Amount</th><th>Reason</th></tr></thead>
              <tbody>
                ${movements.map(m => `
                  <tr>
                    <td>${new Date(m.created_at).toLocaleTimeString()}</td>
                    <td><span class="adm-badge ${m.type === 'pay_in' ? 'adm-badge-success' : 'adm-badge-danger'}">${m.type.toUpperCase()}</span></td>
                    <td style="font-weight:700;">${fmtMoney(m.amount)}</td>
                    <td>${escapeHtml(m.reason || m.comment || '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          ` : ''}
        </div>
      </div>
    ` : `<div class="ent-card"><div class="ent-card-body">No cash shift is currently open for this store. Click <strong>Open New Shift</strong> to record starting float.</div></div>`}

    <div class="ent-card">
      <div class="ent-card-header"><h3 class="ent-card-title">Shift History & Z-Reports</h3></div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Opened By</th><th>Opened At</th><th>Closed At</th><th>Opening</th><th>Expected</th><th>Actual</th><th>Difference</th><th>Status</th></tr></thead>
          <tbody>
            ${pastShifts.length === 0 ? `<tr><td colspan="8" style="text-align:center;padding:20px;color:var(--adm-muted);">No shift records yet.</td></tr>` : pastShifts.map(sh => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(getShiftStaffName(sh))}</td>
                <td style="font-size:0.8rem;">${new Date(sh.opened_at).toLocaleString()}</td>
                <td style="font-size:0.8rem;">${sh.closed_at ? new Date(sh.closed_at).toLocaleString() : '—'}</td>
                <td>${fmtMoney(sh.opening_cash)}</td>
                <td>${sh.expected_cash != null ? fmtMoney(sh.expected_cash) : '—'}</td>
                <td>${sh.actual_cash != null ? fmtMoney(sh.actual_cash) : '—'}</td>
                <td style="font-weight:700;color:${Number(sh.difference || 0) < 0 ? '#ef4444' : '#10b981'};">${sh.difference != null ? fmtMoney(sh.difference) : '—'}</td>
                <td><span class="adm-badge ${sh.status === 'open' ? 'adm-badge-success' : 'adm-badge-secondary'}">${sh.status}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('shift-drawer-nosale-btn')?.addEventListener('click', async () => {
    const runKick = async () => {
      await openCashDrawerNoSale();
      const u = posState.getCurrentUser();
      const staffUuid = isUuid(u?.staff_id) ? u.staff_id : (isUuid(u?.id) ? u.id : null);
      if (activeShift) {
        await insforge.from('cash_drawer_movements').insert({ shift_id: activeShift.id, type: 'no_sale_open', amount: 0, reason: 'Drawer opened without sale', staff_id: staffUuid });
      }
      notify('Cash drawer kick signal triggered.', 'success');
    };
    if (!canPermission('pos', 'open_cash_drawer_no_sale')) {
      return openPinLockModal({ mode: 'override', requiredPermission: 'open_cash_drawer_no_sale', onVerified: runKick });
    }
    await runKick();
  });

  document.getElementById('shift-open-btn')?.addEventListener('click', async () => {
    const val = prompt('Enter Opening Cash Float (₹):', '1000');
    if (val === null) return;
    const cash = Math.max(0, Number(val) || 0);
    const u = posState.getCurrentUser();
    const staffUuid = isUuid(u?.staff_id) ? u.staff_id : (isUuid(u?.id) ? u.id : null);
    const { data, error } = await insforge.from('cash_shifts').insert({
      store_id: storeId || null,
      opened_by: staffUuid,
      opening_cash: cash,
      status: 'open',
      notes: `[OPENED_BY: ${u?.name || 'Admin'}]`
    }).select().single();
    if (error) return notify(error.message, 'error');
    posState.setActiveShift(data);
    updateHeaderShiftPill(data);
    notify(`Shift opened with float ${fmtMoney(cash)}`, 'success');
    await renderEnterpriseShiftsPanel();
  });

  const recordMovement = async (type) => {
    const amt = Number(prompt(`Enter ${type === 'pay_in' ? 'Pay In' : 'Pay Out'} amount (₹):`, '0'));
    if (!amt || amt <= 0) return;
    const reason = prompt('Reason / Comment (optional):', '') || '';
    const u = posState.getCurrentUser();
    const staffUuid = isUuid(u?.staff_id) ? u.staff_id : (isUuid(u?.id) ? u.id : null);
    const { error } = await insforge.from('cash_drawer_movements').insert({
      shift_id: activeShift.id,
      type,
      amount: amt,
      reason,
      staff_id: staffUuid
    });
    if (error) return notify(error.message, 'error');
    notify(`${type === 'pay_in' ? 'Pay In' : 'Pay Out'} recorded.`, 'success');
    await renderEnterpriseShiftsPanel();
  };

  document.getElementById('shift-payin-btn')?.addEventListener('click', () => recordMovement('pay_in'));
  document.getElementById('shift-payout-btn')?.addEventListener('click', () => recordMovement('pay_out'));

  document.getElementById('shift-close-btn')?.addEventListener('click', async () => {
    const countedStr = prompt(`Expected Cash is ${fmtMoney(expectedCash)}. Enter Actual Counted Cash (₹):`, String(expectedCash.toFixed(2)));
    if (countedStr === null) return;
    const actualCash = Math.max(0, Number(countedStr) || 0);
    const diff = Number((actualCash - expectedCash).toFixed(2));
    const u = posState.getCurrentUser();
    const staffUuid = isUuid(u?.staff_id) ? u.staff_id : (isUuid(u?.id) ? u.id : null);
    const { error } = await insforge.from('cash_shifts').update({
      closed_at: new Date().toISOString(),
      closed_by: staffUuid,
      cash_payments: Number(cashSalesTotal.toFixed(2)),
      cash_refunds: Number(refundsCash.toFixed(2)),
      paid_in: Number(payIns.toFixed(2)),
      paid_out: Number(payOuts.toFixed(2)),
      expected_cash: Number(expectedCash.toFixed(2)),
      actual_cash: actualCash,
      difference: diff,
      status: 'closed',
      notes: `${activeShift.notes ? activeShift.notes + ' ' : ''}[CLOSED_BY: ${u?.name || 'Admin'}]`.trim()
    }).eq('id', activeShift.id);
    if (error) return notify(error.message, 'error');
    posState.setActiveShift(null);
    updateHeaderShiftPill(null);

    // Print / preview Z-Report window
    const win = window.open('', '_blank', 'width=420,height=640');
    if (win) {
      win.document.write(`
        <html><body style="font-family:monospace;padding:16px;">
          <h3 style="text-align:center;margin:0;">Z-REPORT / SHIFT CLOSE</h3>
          <hr/>
          <div>Opened By: ${escapeHtml(getShiftStaffName(activeShift))}</div>
          <div>Opened: ${new Date(activeShift.opened_at).toLocaleString()}</div>
          <div>Closed: ${new Date().toLocaleString()}</div>
          <hr/>
          <div>Starting Cash: ${fmtMoney(activeShift.opening_cash)}</div>
          <div>Cash Sales: ${fmtMoney(cashSalesTotal)}</div>
          <div>Card/UPI Sales: ${fmtMoney(cardUpiTotal)}</div>
          <div>Pay Ins: +${fmtMoney(payIns)}</div>
          <div>Pay Outs: -${fmtMoney(payOuts)}</div>
          <div>Refunds: -${fmtMoney(refundsCash)}</div>
          <hr/>
          <div><strong>Expected Cash: ${fmtMoney(expectedCash)}</strong></div>
          <div><strong>Actual Cash: ${fmtMoney(actualCash)}</strong></div>
          <div><strong>Cash Variance: ${fmtMoney(diff)}</strong></div>
          <script>window.print();</script>
        </body></html>
      `);
      win.document.close();
    }
    notify('Shift closed & Z-Report generated.', 'success');
    await renderEnterpriseShiftsPanel();
  });
}

// ── 9-REPORT ANALYTICS SUITE ──────────────────────────────────────────
export async function renderEnterpriseReportsPanel(subRoute = 'sales-summary') {
  if (typeof document === 'undefined') return;
  if (subRoute === 'shifts') return renderEnterpriseShiftsPanel();

  const host = document.getElementById('panel-enterprise-reports');
  if (!host) return;
  host.innerHTML = `<div class="ent-card"><div class="ent-card-body">Loading report data...</div></div>`;

  const reportTabs = [
    ['sales-summary', 'Sales Summary'],
    ['by-item', 'Sales by Item'],
    ['by-category', 'Sales by Category'],
    ['by-employee', 'Sales by Employee'],
    ['by-payment', 'Sales by Payment Type'],
    ['receipts', 'Receipts & Refunds'],
    ['by-modifier', 'Sales by Modifier'],
    ['discounts', 'Discounts'],
    ['taxes', 'Taxes'],
    ['shifts', 'Shifts']
  ];

  const storeId = normalizeStoreId();
  const fromIso = new Date(`${repFilter.from}T00:00:00`).toISOString();
  const toIso = new Date(`${repFilter.to}T23:59:59`).toISOString();

  let orders = [];
  let orderItems = [];
  try {
    let oq = insforge
      .from('orders')
      .select('id,order_number,customer_name,customer_phone,total_amount,subtotal_amount,discount_pct,discount_amount,taxable_amount,cgst_amount,sgst_amount,delivery_fee,payment_method,payment_status,payment_breakdown,tax_breakdown,order_type,table_number,notes,created_at,store_id')
      .gte('created_at', fromIso)
      .lte('created_at', toIso)
      .order('created_at', { ascending: false })
      .limit(1000);
    if (storeId) oq = oq.eq('store_id', storeId);
    let { data: ordData, error: ordErr } = await oq;
    if (ordErr && isMissingColumnError(ordErr)) {
      const fbOrd = await insforge
        .from('orders')
        .select('id,order_number,customer_name,customer_phone,total_amount,subtotal_amount,discount_pct,discount_amount,taxable_amount,cgst_amount,sgst_amount,delivery_fee,payment_method,payment_status,order_type,table_number,notes,created_at')
        .gte('created_at', fromIso)
        .lte('created_at', toIso)
        .order('created_at', { ascending: false })
        .limit(1000);
      ordData = fbOrd.data;
    }
    orders = Array.isArray(ordData) ? ordData : [];

    if (orders.length > 0) {
      const ids = orders.slice(0, 300).map(o => o.id);
      let { data: oiData, error: oiErr } = await insforge.from('order_items').select('id,order_id,menu_item_id,item_name,quantity,unit_price,line_total,item_uuid,variant_id,modifier_selections,created_at').in('order_id', ids);
      if (oiErr && isMissingColumnError(oiErr)) {
        const fbOi = await insforge.from('order_items').select('id,order_id,menu_item_id,item_name,quantity,unit_price,line_total,created_at').in('order_id', ids);
        oiData = fbOi.data;
      }
      orderItems = Array.isArray(oiData) ? oiData : [];
    }
  } catch (err) {
    console.warn('[Reports Fetch Notice]:', err?.message || err);
  }

  const entCatState = getEnterpriseCatalogState();
  const catById = new Map((entCatState.categories || []).map(c => [String(c.id), c.name]));
  const itemById = new Map((entCatState.items || []).map(it => [String(it.id), it]));
  const getOrderSub = (o) => Number(o.subtotal_amount ?? o.subtotal ?? o.total_amount ?? 0);
  const getOrderGst = (o) => {
    const cgstSgst = Number(o.cgst_amount || 0) + Number(o.sgst_amount || 0);
    if (cgstSgst > 0) return cgstSgst;
    if (Array.isArray(o.tax_breakdown) && o.tax_breakdown.length > 0) {
      return o.tax_breakdown.reduce((s, t) => s + Number(t.amount || 0), 0);
    }
    return 0;
  };
  const getOrderEmployee = (o) => {
    const n = String(o.notes || '');
    const c = n.match(/\[CASHIER:\s*([^\]]+)\]/i)?.[1]?.trim();
    if (c) return c;
    const w = n.match(/\[WAITER:\s*([^\]]+)\]/i)?.[1]?.trim();
    if (w) return w;
    return o.cashier_name || 'Store Operator';
  };

  const headerHtml = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${reportTabs.map(([k, lbl]) => `
          <button class="adm-btn ${subRoute === k ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/reports/${k}')">${lbl}</button>
        `).join('')}
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <input type="date" id="rep-date-from" class="adm-input" value="${repFilter.from}" style="width:auto;" />
        <span>to</span>
        <input type="date" id="rep-date-to" class="adm-input" value="${repFilter.to}" style="width:auto;" />
        <button class="adm-btn adm-btn-outline adm-btn-sm" id="rep-apply-date-btn">Apply</button>
        <button class="adm-btn adm-btn-outline adm-btn-sm" id="rep-export-csv-btn">Export CSV</button>
      </div>
    </div>
  `;

  const itemsByOrder = new Map();
  for (const oi of orderItems) {
    if (!itemsByOrder.has(oi.order_id)) itemsByOrder.set(oi.order_id, []);
    itemsByOrder.get(oi.order_id).push(oi);
  }

  let tableHeaders = [];
  let tableRows = [];
  let summaryKpis = [];

  if (subRoute === 'sales-summary') {
    const gross = orders.reduce((s, o) => s + getOrderSub(o), 0);
    const refunds = orders.filter(o => o.payment_status === 'refunded').reduce((s, o) => s + Number(o.total_amount || 0), 0);
    const discounts = orders.reduce((s, o) => s + Number(o.discount_amount || 0), 0);
    const taxes = orders.reduce((s, o) => s + getOrderGst(o), 0);
    const net = gross - refunds - discounts;
    summaryKpis = [
      ['Gross Sales', fmtMoney(gross)],
      ['Refunds', fmtMoney(refunds)],
      ['Discounts', fmtMoney(discounts)],
      ['Net Sales', fmtMoney(net)],
      ['Taxes', fmtMoney(taxes)],
      ['Orders', String(orders.length)]
    ];
    const byDay = new Map();
    for (const o of orders) {
      const d = (o.created_at || '').slice(0, 10);
      if (!byDay.has(d)) byDay.set(d, { date: d, count: 0, gross: 0, discounts: 0, taxes: 0, net: 0 });
      const row = byDay.get(d);
      row.count += 1;
      const g = getOrderSub(o);
      row.gross += g;
      row.discounts += Number(o.discount_amount || 0);
      row.taxes += getOrderGst(o);
      row.net += o.payment_status === 'refunded' ? 0 : (g - Number(o.discount_amount || 0));
    }
    tableHeaders = ['Date', 'Receipts', 'Gross Sales', 'Discounts', 'Taxes', 'Net Sales'];
    tableRows = Array.from(byDay.values()).map(r => [r.date, r.count, fmtMoney(r.gross), fmtMoney(r.discounts), fmtMoney(r.taxes), fmtMoney(r.net)]);
  } else if (subRoute === 'by-item') {
    const map = new Map();
    for (const oi of orderItems) {
      const k = parseItemNameAndNotes(oi.item_name).name || oi.item_name || 'Item';
      if (!map.has(k)) map.set(k, { name: k, qty: 0, net: 0 });
      const cur = map.get(k);
      cur.qty += Number(oi.quantity || 1);
      cur.net += Number(oi.line_total ?? ((Number(oi.unit_price || 0)) * (Number(oi.quantity || 1))));
    }
    tableHeaders = ['Item Name', 'Quantity Sold', 'Net Sales'];
    tableRows = Array.from(map.values()).sort((a, b) => b.net - a.net).map(r => [r.name, r.qty, fmtMoney(r.net)]);
  } else if (subRoute === 'by-category') {
    const map = new Map();
    for (const oi of orderItems) {
      const cleanName = parseItemNameAndNotes(oi.item_name).name || oi.item_name || '';
      const ent = (oi.item_uuid && itemById.get(String(oi.item_uuid))) || findEnterpriseItemMatch({ id: oi.menu_item_id, name: cleanName });
      const k = (ent?.category_id && catById.get(String(ent.category_id))) || 'Menu Items';
      if (!map.has(k)) map.set(k, { cat: k, qty: 0, net: 0 });
      const cur = map.get(k);
      cur.qty += Number(oi.quantity || 1);
      cur.net += Number(oi.line_total ?? ((Number(oi.unit_price || 0)) * (Number(oi.quantity || 1))));
    }
    tableHeaders = ['Category', 'Items Sold', 'Net Sales'];
    tableRows = Array.from(map.values()).sort((a, b) => b.net - a.net).map(r => [r.cat, r.qty, fmtMoney(r.net)]);
  } else if (subRoute === 'by-employee') {
    const map = new Map();
    for (const o of orders) {
      const k = getOrderEmployee(o);
      if (!map.has(k)) map.set(k, { name: k, receipts: 0, refunds: 0, gross: 0 });
      const cur = map.get(k);
      cur.receipts += 1;
      if (o.payment_status === 'refunded') cur.refunds += Number(o.total_amount || 0);
      else cur.gross += Number(o.total_amount || 0);
    }
    tableHeaders = ['Employee', 'Receipts', 'Refunds', 'Net Collected'];
    tableRows = Array.from(map.values()).map(r => [r.name, r.receipts, fmtMoney(r.refunds), fmtMoney(r.gross)]);
  } else if (subRoute === 'by-payment') {
    const map = new Map();
    for (const o of orders) {
      const pb = Array.isArray(o.payment_breakdown) && o.payment_breakdown.length > 0
        ? o.payment_breakdown
        : [{ method: o.payment_method || 'cash', amount: Number(o.total_amount || 0) }];
      for (const p of pb) {
        const k = String(p.method || 'cash').toUpperCase();
        if (!map.has(k)) map.set(k, { method: k, txns: 0, total: 0, refunded: 0 });
        const cur = map.get(k);
        cur.txns += 1;
        if (o.payment_status === 'refunded') cur.refunded += Number(p.amount || 0);
        else cur.total += Number(p.amount || 0);
      }
    }
    tableHeaders = ['Payment Type', 'Transactions', 'Refunded', 'Net Amount'];
    tableRows = Array.from(map.values()).map(r => [r.method, r.txns, fmtMoney(r.refunded), fmtMoney(r.total)]);
  } else if (subRoute === 'by-modifier') {
    const map = new Map();
    for (const oi of orderItems) {
      const mods = Array.isArray(oi.modifier_selections) ? oi.modifier_selections : [];
      for (const m of mods) {
        const grpName = m.groupName || m.group_name || 'Option';
        const optName = m.optionName || m.name || 'Mod';
        const delta = Number(m.price_delta ?? m.price ?? 0);
        const k = `${grpName}: ${optName}`;
        if (!map.has(k)) map.set(k, { name: k, count: 0, rev: 0 });
        const cur = map.get(k);
        cur.count += Number(oi.quantity || 1);
        cur.rev += delta * Number(oi.quantity || 1);
      }
    }
    tableHeaders = ['Modifier Option', 'Qty Selected', 'Extra Revenue'];
    tableRows = Array.from(map.values()).map(r => [r.name, r.count, fmtMoney(r.rev)]);
  } else if (subRoute === 'discounts') {
    tableHeaders = ['Receipt #', 'Date', 'Customer', 'Subtotal', 'Discount Amount', 'Final Total'];
    tableRows = orders.filter(o => Number(o.discount_amount || 0) > 0).map(o => [
      o.order_number || o.id,
      new Date(o.created_at).toLocaleString(),
      o.customer_name || 'Walk-in',
      fmtMoney(getOrderSub(o)),
      fmtMoney(o.discount_amount),
      fmtMoney(o.total_amount)
    ]);
  } else if (subRoute === 'taxes') {
    const map = new Map();
    for (const o of orders) {
      const tb = Array.isArray(o.tax_breakdown) && o.tax_breakdown.length > 0
        ? o.tax_breakdown
        : [{ name: 'GST 5%', rate: 5, tax_type: 'added', amount: getOrderGst(o) }];
      for (const t of tb) {
        const k = `${t.name} (${t.rate}%)`;
        if (!map.has(k)) map.set(k, { name: k, type: t.tax_type || 'added', tax: 0 });
        map.get(k).tax += Number(t.amount || 0);
      }
    }
    tableHeaders = ['Tax Rate', 'Calculation Mode', 'Total Tax Collected'];
    tableRows = Array.from(map.values()).map(r => [r.name, r.type, fmtMoney(r.tax)]);
  } else {
    // 'receipts'
    tableHeaders = ['Receipt #', 'Date', 'Type / Customer', 'Payment', 'Total', 'Status', 'Actions'];
    tableRows = orders.map(o => o);
  }

  const paint = () => {
    repPager.setTotal(tableRows.length);
    const slice = repPager.slice(tableRows);

    host.innerHTML = `
      ${headerHtml}
      ${summaryKpis.length > 0 ? `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin-bottom:14px;">
          ${summaryKpis.map(([lbl, val]) => `
            <div class="ent-card" style="margin:0;padding:12px;">
              <div style="font-size:0.75rem;color:var(--adm-muted);">${lbl}</div>
              <div style="font-size:1.15rem;font-weight:800;">${val}</div>
            </div>
          `).join('')}
        </div>
      ` : ''}
      <div class="ent-card">
        <div class="ent-card-body" style="padding:0;overflow-x:auto;">
          <table class="adm-table" style="width:100%;">
            <thead><tr>${tableHeaders.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
            <tbody>
              ${slice.length === 0 ? `<tr><td colspan="${tableHeaders.length}" style="text-align:center;padding:24px;color:var(--adm-muted);">No records found for this date range.</td></tr>` : (
                subRoute === 'receipts'
                  ? slice.map(o => `
                    <tr>
                      <td style="font-weight:700;">#${escapeHtml(o.order_number || String(o.id).slice(0, 8))}</td>
                      <td style="font-size:0.8rem;">${new Date(o.created_at).toLocaleString()}</td>
                      <td><div>${escapeHtml(o.order_type || 'POS')}</div><div style="font-size:0.76rem;color:var(--adm-muted);">${escapeHtml(o.customer_name || 'Walk-in')}</div></td>
                      <td>${escapeHtml(String(o.payment_method || 'cash').toUpperCase())}</td>
                      <td style="font-weight:700;">${fmtMoney(o.total_amount)}</td>
                      <td><span class="adm-badge ${o.payment_status === 'refunded' ? 'adm-badge-danger' : 'adm-badge-success'}">${escapeHtml(o.payment_status || 'paid')}</span></td>
                      <td style="white-space:nowrap;">
                        <button class="adm-btn adm-btn-outline adm-btn-sm rep-reprint-btn" data-id="${escapeHtml(o.id)}">Reprint</button>
                        <button class="adm-btn adm-btn-outline adm-btn-sm rep-resend-btn" data-id="${escapeHtml(o.id)}">Email</button>
                        ${o.payment_status !== 'refunded' ? `<button class="adm-btn adm-btn-danger adm-btn-sm rep-refund-btn" data-id="${escapeHtml(o.id)}">Refund</button>` : ''}
                      </td>
                    </tr>
                  `).join('')
                  : slice.map(row => `<tr>${row.map(c => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')
              )}
            </tbody>
          </table>
        </div>
        <div id="rep-pager" style="padding:12px 16px;"></div>
      </div>
    `;

    repPager.renderControls(document.getElementById('rep-pager'), () => paint());

    document.getElementById('rep-apply-date-btn')?.addEventListener('click', () => {
      repFilter.from = document.getElementById('rep-date-from').value || repFilter.from;
      repFilter.to = document.getElementById('rep-date-to').value || repFilter.to;
      repPager.setPage(1);
      renderEnterpriseReportsPanel(subRoute);
    });

    document.getElementById('rep-export-csv-btn')?.addEventListener('click', () => {
      const exportRows = subRoute === 'receipts'
        ? tableRows.map(o => [o.order_number || o.id, o.created_at, o.customer_name || 'Walk-in', o.payment_method, o.total_amount, o.payment_status])
        : tableRows;
      downloadCsv(`limra-report-${subRoute}-${repFilter.from}.csv`, tableHeaders, exportRows);
    });

    host.querySelectorAll('.rep-reprint-btn').forEach(b => b.addEventListener('click', () => {
      const ord = orders.find(x => x.id === b.dataset.id);
      if (!ord) return;
      const runPrint = () => {
        const html = generateEnterpriseReceiptHtml(ord, itemsByOrder.get(ord.id) || []);
        const w = window.open('', '_blank', 'width=420,height=640');
        if (w) { w.document.write(`<html><body>${html}<script>window.print();</script></body></html>`); w.document.close(); }
      };
      if (!canPermission('pos', 'reprint_resend_receipts')) {
        return openPinLockModal({ mode: 'override', requiredPermission: 'reprint_resend_receipts', onVerified: runPrint });
      }
      runPrint();
    }));

    host.querySelectorAll('.rep-resend-btn').forEach(b => b.addEventListener('click', async () => {
      const ord = orders.find(x => x.id === b.dataset.id);
      if (!ord) return;
      const runEmail = async () => {
        const knownEmail = String(ord.notes || '').match(/\[EMAIL:\s*([^\]]+)\]/i)?.[1]?.trim() || '';
        const email = prompt('Customer email address for receipt:', knownEmail);
        if (!email) return;
        const pSettings = getPrinterSettings();
        const storeSettings = posState.getStoreSettings() || {};
        const activeStore = (posState.getStores() || []).find(s => s.id === (ord.store_id || posState.getActiveStoreId()));
        const html = generateEnterpriseReceiptHtml(ord, itemsByOrder.get(ord.id) || [], {
          ...pSettings,
          printed_logo_url: storeSettings.emailed_logo_url || pSettings.emailed_logo_url || pSettings.printed_logo_url || '',
          restaurantName: activeStore?.name || pSettings.restaurantName || 'LIMRA RESTAURANT',
          headerText: storeSettings.receipt_header || pSettings.headerText || ''
        });
        const res = await sendEmailNotification(
          email.trim(),
          `${activeStore?.name || 'LIMRA Restaurant'} — Receipt #${ord.order_number || String(ord.id).slice(0, 8)}`,
          html,
          { order_number: ord.order_number || ord.id, customer_name: ord.customer_name || 'Guest', total_amount: ord.total_amount }
        );
        if (res?.success) {
          notify(`Receipt #${ord.order_number || ''} sent to ${email} (${res.provider || 'ok'})`, 'success');
        } else {
          notify(`Email failed: ${res?.reason || 'Invalid email'}`, 'error');
        }
      };
      if (!canPermission('pos', 'reprint_resend_receipts')) {
        return openPinLockModal({ mode: 'override', requiredPermission: 'reprint_resend_receipts', onVerified: runEmail });
      }
      await runEmail();
    }));

    host.querySelectorAll('.rep-refund-btn').forEach(b => b.addEventListener('click', () => {
      const ord = orders.find(x => x.id === b.dataset.id);
      const items = itemsByOrder.get(b.dataset.id) || [];
      if (!ord) return;
      const runRefund = () => openPartialRefundModal(ord, items, () => renderEnterpriseReportsPanel('receipts'));
      if (!canPermission('pos', 'perform_refunds')) {
        return openPinLockModal({ mode: 'override', requiredPermission: 'perform_refunds', onVerified: runRefund });
      }
      runRefund();
    }));
  };

  paint();
}

function openPartialRefundModal(order, orderItems, onDone) {
  const modal = document.getElementById('ent-generic-modal');
  const titleEl = document.getElementById('ent-generic-modal-title');
  const bodyEl = document.getElementById('ent-generic-modal-body');
  if (!modal || !bodyEl) return;

  titleEl.textContent = `Refund Receipt #${order.order_number || String(order.id).slice(0, 8)}`;
  bodyEl.innerHTML = `
    <p style="font-size:0.84rem;color:var(--adm-muted);">Select item quantities to refund. Restocking automatically reverses deductions.</p>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:260px;overflow-y:auto;margin-bottom:12px;">
      ${orderItems.length === 0 ? `<div>Full order refund: <strong>${fmtMoney(order.total_amount)}</strong></div>` : orderItems.map((it, idx) => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:8px;border:1px solid var(--adm-border);border-radius:8px;">
          <div>
            <strong>${escapeHtml(it.item_name)}</strong>
            <div style="font-size:0.78rem;color:var(--adm-muted);">Sold: ${it.quantity} × ${fmtMoney(it.unit_price)}</div>
          </div>
          <input type="number" min="0" max="${it.quantity}" value="${it.quantity}" class="adm-input ref-item-qty" data-idx="${idx}" style="width:84px;" />
        </div>
      `).join('')}
    </div>
    <label style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
      <input type="checkbox" id="ref-restore-stock" checked /> Return refunded items back to inventory (<code>stock_in</code>)
    </label>
    <input id="ref-reason" class="adm-input" placeholder="Refund reason (e.g. Customer cancelled / Wrong item)" />
    <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
      <button class="adm-btn adm-btn-outline" id="ref-cancel">Cancel</button>
      <button class="adm-btn adm-btn-danger" id="ref-confirm">Issue Refund</button>
    </div>
  `;

  modal.style.display = 'flex';
  document.getElementById('ref-cancel').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('ent-generic-modal-close').onclick = () => { modal.style.display = 'none'; };
  document.getElementById('ref-confirm').onclick = async () => {
    let refundTotal = 0;
    const refundedLineItems = [];
    if (orderItems.length === 0) {
      refundTotal = Number(order.total_amount || 0);
    } else {
      bodyEl.querySelectorAll('.ref-item-qty').forEach(inp => {
        const it = orderItems[inp.dataset.idx];
        const q = Math.min(Number(it.quantity), Math.max(0, Number(inp.value) || 0));
        refundTotal += q * Number(it.unit_price || 0);
        if (q > 0) refundedLineItems.push({ item: it, qty: q });
      });
    }
    const restoreStock = Boolean(document.getElementById('ref-restore-stock')?.checked);
    const reason = document.getElementById('ref-reason').value.trim() || 'POS Refund';
    const isFull = refundTotal >= Number(order.total_amount || 0) - 0.5;
    const { error } = await insforge.from('orders').update({
      payment_status: isFull ? 'refunded' : 'paid',
      notes: `${order.notes ? order.notes + ' | ' : ''}REFUND(${fmtMoney(refundTotal)}): ${reason}`
    }).eq('id', order.id);
    if (error) return notify(error.message, 'error');

    let restoredCount = 0;
    if (restoreStock && refundedLineItems.length > 0) {
      const catState = getEnterpriseCatalogState();
      const today = new Date().toISOString().slice(0, 10);
      for (const { item: oi, qty: refQty } of refundedLineItems) {
        const cleanName = parseItemNameAndNotes(oi.item_name).name || oi.item_name || '';
        const entItem = (oi.item_uuid && (catState.items || []).find(x => String(x.id) === String(oi.item_uuid)))
          || findEnterpriseItemMatch({ id: oi.menu_item_id, name: cleanName });
        const recipes = entItem ? (catState.recipes || []).filter(r => String(r.item_id) === String(entItem.id) && (!r.variant_id || String(r.variant_id) === String(oi.variant_id || ''))) : [];
        if (recipes.length > 0) {
          for (const r of recipes) {
            const stk = (stockStore.items || []).find(s => String(s.id) === String(r.stock_item_id));
            if (!stk) continue;
            const restoreQty = Number((Number(r.qty_required || 0) * refQty).toFixed(4));
            if (restoreQty <= 0) continue;
            try {
              await stockStore.recordIn({
                sku: stk.sku,
                date: today,
                qty: restoreQty,
                costPrice: stk.cost > 0 ? stk.cost : 1,
                supplier: 'Refund Stock Return',
                notes: `Refund #${order.order_number || String(order.id).slice(0, 6)} (${cleanName} x${refQty})`,
                updateMasterCost: false
              });
              restoredCount++;
            } catch (err) {
              console.warn('[Refund Stock Restore Notice]:', err?.message || err);
            }
          }
        } else {
          const directStk = (stockStore.items || []).find(s =>
            (entItem?.sku && s.sku === entItem.sku) ||
            String(s.name || '').trim().toLowerCase() === cleanName.trim().toLowerCase()
          );
          if (directStk) {
            try {
              await stockStore.recordIn({
                sku: directStk.sku,
                date: today,
                qty: refQty,
                costPrice: directStk.cost > 0 ? directStk.cost : 1,
                supplier: 'Refund Stock Return',
                notes: `Refund #${order.order_number || String(order.id).slice(0, 6)} (${cleanName})`,
                updateMasterCost: false
              });
              restoredCount++;
            } catch (err) {
              console.warn('[Refund Direct Stock Restore Notice]:', err?.message || err);
            }
          }
        }
      }
    }

    modal.style.display = 'none';
    notify(`Refunded ${fmtMoney(refundTotal)}${restoredCount > 0 ? ` & restored ${restoredCount} stock line(s)` : ''}.`, 'success');
    if (onDone) onDone();
  };
}
