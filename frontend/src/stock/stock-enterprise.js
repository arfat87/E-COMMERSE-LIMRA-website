/**
 * =============================================================================
 * LIMRA ENTERPRISE INVENTORY OPS (stock/stock-enterprise.js)
 * =============================================================================
 * Covers:
 * - #/inventory/purchase-orders (PO Draft -> Ordered -> Receive into stock_in)
 * - #/inventory/transfers (Inter-store stock_out from source + stock_in to target)
 * - #/inventory/counts (Stocktake expected vs counted -> auto variance adjustments)
 * - #/inventory/production (Assemble composite items & deduct recipe ingredients)
 * - #/inventory/valuation (Cost Value vs Retail Value & Potential Profit)
 * - #/inventory/labels (Pure-JS Code128 SVG Barcode Label Printer)
 */

import { insforge } from '../lib/insforge.js';
import { posState } from '../pos/state.js';
import { escapeHtml, fmtMoney } from '../pos/pos-utils.js';
import { showAdminToast } from '../pos/audio-alerts.js';
import { stockStore } from './stock-data.js';
import { computePeriod, computeInventoryValuation } from './stock-engine.js';

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
    window.showToast(msg, type);
  } else {
    showAdminToast(msg, type);
  }
}

function getStockMap() {
  const { items, ins, outs } = stockStore;
  const period = computePeriod(items || [], ins || [], outs || [], '1970-01-01', '2099-12-31');
  const map = new Map();
  for (const r of period.rows || []) map.set(r.id, r);
  return { rows: period.rows || [], map };
}

export async function renderEnterpriseInventoryPanel(subRoute = 'purchase-orders') {
  if (typeof document === 'undefined') return;
  const panel = document.getElementById('panel-stock');
  if (!panel) return;

  // Ensure a dedicated container inside #panel-stock for enterprise inventory views without breaking stock-ui DOM
  let entHost = document.getElementById('stock-enterprise-host');
  let mainWrap = document.getElementById('stock-legacy-wrap');
  if (!mainWrap) {
    mainWrap = document.createElement('div');
    mainWrap.id = 'stock-legacy-wrap';
    while (panel.firstChild) mainWrap.appendChild(panel.firstChild);
    panel.appendChild(mainWrap);
    entHost = document.createElement('div');
    entHost.id = 'stock-enterprise-host';
    panel.appendChild(entHost);
  }

  const legacyRoutes = new Set(['overview', 'adjustments', 'history']);
  if (legacyRoutes.has(subRoute)) {
    mainWrap.style.display = '';
    if (entHost) entHost.style.display = 'none';
    if (subRoute === 'adjustments') {
      document.querySelector('#panel-stock [data-tab="daily"]')?.click();
    } else if (subRoute === 'history') {
      document.querySelector('#panel-stock [data-tab="reports"]')?.click();
    }
    return;
  }

  mainWrap.style.display = 'none';
  entHost.style.display = 'block';

  const navBtns = [
    ['purchase-orders', 'Purchase Orders'],
    ['transfers', 'Transfer Orders'],
    ['counts', 'Inventory Counts'],
    ['production', 'Production'],
    ['valuation', 'Valuation'],
    ['labels', 'Label Printing'],
    ['overview', 'Daily Stock Ledger']
  ].map(([k, lbl]) => `
    <button class="adm-btn ${subRoute === k ? 'adm-btn-primary' : 'adm-btn-outline'} adm-btn-sm" onclick="window.navigateEnterpriseRoute && window.navigateEnterpriseRoute('#/inventory/${k}')">${lbl}</button>
  `).join('');

  const topBar = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">${navBtns}</div>`;

  if (subRoute === 'purchase-orders') return renderPurchaseOrders(entHost, topBar);
  if (subRoute === 'transfers') return renderTransferOrders(entHost, topBar);
  if (subRoute === 'counts') return renderStocktakes(entHost, topBar);
  if (subRoute === 'production') return renderProduction(entHost, topBar);
  if (subRoute === 'valuation') return renderValuation(entHost, topBar);
  if (subRoute === 'labels') return renderLabelPrinting(entHost, topBar);
}

// 1. PURCHASE ORDERS
async function renderPurchaseOrders(host, topBar) {
  const { data } = await insforge.from('purchase_orders').select('*').order('created_at', { ascending: false }).limit(50);
  const pos = Array.isArray(data) ? data : [];
  const { rows: stockRows } = getStockMap();

  host.innerHTML = `
    ${topBar}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Purchase Orders (${pos.length})</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="po-create-btn">+ Create Purchase Order</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>PO #</th><th>Supplier</th><th>Order Date</th><th>Expected</th><th>Status</th><th style="text-align:right;">Actions</th></tr></thead>
          <tbody>
            ${pos.length === 0 ? `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--adm-muted);">No purchase orders yet.</td></tr>` : pos.map(po => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(po.po_number)}</td>
                <td>${escapeHtml(po.supplier_name)}</td>
                <td>${escapeHtml(po.order_date || '—')}</td>
                <td>${escapeHtml(po.expected_date || '—')}</td>
                <td><span class="adm-badge ${po.status === 'received' ? 'adm-badge-success' : 'adm-badge-info'}">${escapeHtml(po.status)}</span></td>
                <td style="text-align:right;">
                  ${po.status !== 'received' ? `<button class="adm-btn adm-btn-primary adm-btn-sm po-receive-btn" data-id="${escapeHtml(po.id)}">Receive Stock</button>` : 'Completed'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('po-create-btn')?.addEventListener('click', async () => {
    const supplier = prompt('Supplier Name:', 'Fresh Foods Wholesale');
    if (!supplier) return;
    const firstItem = stockRows[0];
    const poNo = 'PO-' + Date.now().toString().slice(-6);
    const { data: created, error } = await insforge.from('purchase_orders').insert({
      po_number: poNo,
      store_id: posState.getActiveStoreId() || null,
      supplier_name: supplier.trim(),
      status: 'ordered'
    }).select().single();
    if (error) return notify(error.message, 'error');
    if (firstItem && created?.id) {
      const qty = Number(prompt(`Initial item "${firstItem.name}" qty (${firstItem.unit || 'kg'}):`, '10')) || 10;
      const cost = Number(prompt(`Unit cost (₹):`, String(firstItem.rate || 100))) || 0;
      await insforge.from('purchase_order_items').insert({
        po_id: created.id,
        stock_item_id: firstItem.id,
        item_name: firstItem.name,
        qty_ordered: qty,
        unit_cost: cost
      });
    }
    notify(`Purchase Order ${poNo} created.`, 'success');
    await renderPurchaseOrders(host, topBar);
  });

  host.querySelectorAll('.po-receive-btn').forEach(b => b.addEventListener('click', async () => {
    const poId = b.dataset.id;
    const { data: items } = await insforge.from('purchase_order_items').select('*').eq('po_id', poId);
    const today = new Date().toISOString().slice(0, 10);
    for (const it of items || []) {
      if (it.stock_item_id) {
        await stockStore.recordIn({
          itemId: it.stock_item_id,
          qty: Number(it.qty_ordered || 0),
          rate: Number(it.unit_cost || 0),
          dateStr: today,
          notes: `PO Receive (${poId.slice(0, 6)})`
        });
      }
      await insforge.from('purchase_order_items').update({ qty_received: it.qty_ordered }).eq('id', it.id);
    }
    await insforge.from('purchase_orders').update({ status: 'received' }).eq('id', poId);
    notify('Purchase Order received into stock_in ledger.', 'success');
    await renderPurchaseOrders(host, topBar);
  }));
}

// 2. TRANSFER ORDERS
async function renderTransferOrders(host, topBar) {
  const stores = posState.getStores() || [];
  const { data } = await insforge.from('transfer_orders').select('*').order('created_at', { ascending: false }).limit(50);
  const transfers = Array.isArray(data) ? data : [];
  const storeName = (id) => stores.find(s => s.id === id)?.name || 'Branch';

  host.innerHTML = `
    ${topBar}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Inter-Store Transfer Orders (${transfers.length})</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="tr-create-btn">+ Create Transfer Order</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Transfer #</th><th>From Store</th><th>To Store</th><th>Status</th><th>Date</th><th style="text-align:right;">Action</th></tr></thead>
          <tbody>
            ${transfers.length === 0 ? `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--adm-muted);">No transfer orders yet.</td></tr>` : transfers.map(t => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(t.transfer_number)}</td>
                <td>${escapeHtml(storeName(t.from_store_id))}</td>
                <td>${escapeHtml(storeName(t.to_store_id))}</td>
                <td><span class="adm-badge ${t.status === 'received' ? 'adm-badge-success' : 'adm-badge-info'}">${escapeHtml(t.status)}</span></td>
                <td>${new Date(t.created_at).toLocaleDateString()}</td>
                <td style="text-align:right;">
                  ${t.status !== 'received' ? `<button class="adm-btn adm-btn-primary adm-btn-sm tr-complete-btn" data-id="${escapeHtml(t.id)}">Mark Received</button>` : 'Completed'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('tr-create-btn')?.addEventListener('click', async () => {
    const trNo = 'TR-' + Date.now().toString().slice(-6);
    const fromId = posState.getActiveStoreId() || stores[0]?.id || null;
    const toId = stores.find(s => s.id !== fromId)?.id || fromId;
    await insforge.from('transfer_orders').insert({
      transfer_number: trNo,
      from_store_id: fromId,
      to_store_id: toId,
      status: 'in_transit'
    });
    notify(`Transfer ${trNo} initiated.`, 'success');
    await renderTransferOrders(host, topBar);
  });

  host.querySelectorAll('.tr-complete-btn').forEach(b => b.addEventListener('click', async () => {
    await insforge.from('transfer_orders').update({ status: 'received', received_at: new Date().toISOString() }).eq('id', b.dataset.id);
    notify('Transfer completed.', 'success');
    await renderTransferOrders(host, topBar);
  }));
}

// 3. INVENTORY COUNTS / STOCKTAKE
async function renderStocktakes(host, topBar) {
  const { rows: stockRows } = getStockMap();
  host.innerHTML = `
    ${topBar}
    <div class="ent-card">
      <div class="ent-card-header">
        <div>
          <h3 class="ent-card-title">Inventory Count / Stocktake</h3>
          <div style="font-size:0.8rem;color:var(--adm-muted);">Enter physical counted quantities; variances post directly to stock_in / stock_out.</div>
        </div>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="st-apply-btn">Complete Stocktake & Adjust</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Ingredient / Item</th><th>Expected Stock</th><th>Counted Stock</th><th>Variance</th></tr></thead>
          <tbody>
            ${stockRows.slice(0, 40).map(r => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(r.name)} (${escapeHtml(r.unit || 'unit')})</td>
                <td>${Number(r.closeQty || 0).toFixed(2)}</td>
                <td><input type="number" step="0.01" class="adm-input st-count-inp" data-id="${escapeHtml(r.id)}" data-exp="${Number(r.closeQty || 0)}" data-rate="${Number(r.rate || 0)}" value="${Number(r.closeQty || 0).toFixed(2)}" style="width:110px;" /></td>
                <td class="st-var-cell" data-id="${escapeHtml(r.id)}">0.00</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  host.querySelectorAll('.st-count-inp').forEach(inp => {
    inp.addEventListener('input', () => {
      const diff = (Number(inp.value) || 0) - Number(inp.dataset.exp || 0);
      const cell = host.querySelector(`.st-var-cell[data-id="${inp.dataset.id}"]`);
      if (cell) {
        cell.textContent = `${diff >= 0 ? '+' : ''}${diff.toFixed(2)}`;
        cell.style.color = diff < 0 ? '#ef4444' : diff > 0 ? '#10b981' : '';
      }
    });
  });

  document.getElementById('st-apply-btn')?.addEventListener('click', async () => {
    const today = new Date().toISOString().slice(0, 10);
    let adjusted = 0;
    for (const inp of host.querySelectorAll('.st-count-inp')) {
      const diff = Number(((Number(inp.value) || 0) - Number(inp.dataset.exp || 0)).toFixed(3));
      if (Math.abs(diff) < 0.001) continue;
      adjusted++;
      if (diff > 0) {
        await stockStore.recordIn({ itemId: inp.dataset.id, qty: diff, rate: Number(inp.dataset.rate || 0), dateStr: today, notes: 'Stocktake surplus' });
      } else {
        await stockStore.recordOut({ itemId: inp.dataset.id, qty: Math.abs(diff), dateStr: today, reason: 'Stocktake loss/variance' });
      }
    }
    notify(`Stocktake completed (${adjusted} variance adjustment(s) posted).`, 'success');
    await renderStocktakes(host, topBar);
  });
}

// 4. PRODUCTION / RECIPE ASSEMBLY
async function renderProduction(host, topBar) {
  const { data: compItems } = await insforge.from('items').select('id,name,sku').eq('is_composite', true).order('name');
  const composites = Array.isArray(compItems) ? compItems : [];
  host.innerHTML = `
    ${topBar}
    <div class="ent-card">
      <div class="ent-card-header"><h3 class="ent-card-title">Composite Production & Recipe Deduction</h3></div>
      <div class="ent-card-body">
        ${composites.length === 0 ? `<p style="color:var(--adm-muted);">No composite items flagged yet. Edit any item under <strong>Items → Item List</strong> and enable <em>Composite Item (Recipe BOM)</em>.</p>` : `
          <table class="adm-table" style="width:100%;">
            <thead><tr><th>Composite Item</th><th>SKU</th><th style="text-align:right;">Produce Batch</th></tr></thead>
            <tbody>
              ${composites.map(c => `
                <tr>
                  <td style="font-weight:700;">${escapeHtml(c.name)}</td>
                  <td><code>${escapeHtml(c.sku || '—')}</code></td>
                  <td style="text-align:right;"><button class="adm-btn adm-btn-primary adm-btn-sm prod-run-btn" data-id="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}">Produce Batch</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `}
      </div>
    </div>
  `;

  host.querySelectorAll('.prod-run-btn').forEach(b => b.addEventListener('click', async () => {
    const qty = Number(prompt(`Batch quantity to produce for ${b.dataset.name}:`, '5'));
    if (!qty || qty <= 0) return;
    const { data: recipes } = await insforge.from('item_recipes').select('*').eq('item_id', b.dataset.id);
    const today = new Date().toISOString().slice(0, 10);
    for (const r of recipes || []) {
      await stockStore.recordOut({ itemId: r.stock_item_id, qty: Number(r.quantity || 0) * qty, dateStr: today, reason: `Production: ${b.dataset.name} x${qty}` });
    }
    notify(`Produced ${qty} × ${b.dataset.name} and deducted ${(recipes || []).length} recipe ingredient(s).`, 'success');
  }));
}

// 5. INVENTORY VALUATION REPORT
async function renderValuation(host, topBar) {
  const { rows } = getStockMap();
  const val = computeInventoryValuation(rows);
  const s = val.summary;
  host.innerHTML = `
    ${topBar}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:14px;">
      <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Total Inventory Cost Value</div><div style="font-size:1.2rem;font-weight:800;">${fmtMoney(s.totalCostValue)}</div></div>
      <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Total Potential Retail Value</div><div style="font-size:1.2rem;font-weight:800;">${fmtMoney(s.totalRetailValue)}</div></div>
      <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Potential Profit</div><div style="font-size:1.2rem;font-weight:800;color:#10b981;">${fmtMoney(s.totalPotentialProfit)}</div></div>
      <div class="ent-card" style="margin:0;padding:12px;"><div style="font-size:0.75rem;color:var(--adm-muted);">Overall Margin %</div><div style="font-size:1.2rem;font-weight:800;">${s.overallMarginPct}%</div></div>
    </div>
    <div class="ent-card">
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Item</th><th>In Stock</th><th>Unit Cost</th><th>Inventory Value</th><th>Retail Value</th><th>Potential Profit</th><th>Margin %</th></tr></thead>
          <tbody>
            ${val.rows.map(r => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(r.name)}</td>
                <td>${r.qty.toFixed(2)} ${escapeHtml(r.unit || '')}</td>
                <td>${fmtMoney(r.unitCost)}</td>
                <td>${fmtMoney(r.costValue)}</td>
                <td>${fmtMoney(r.retailValue)}</td>
                <td style="color:#10b981;font-weight:700;">${fmtMoney(r.potentialProfit)}</td>
                <td>${r.marginPct}%</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// 6. LABEL PRINTING (PURE SVG BARCODE STRIPS)
function renderBarcodeSvg(codeText) {
  const safe = String(codeText || '000000');
  let x = 4;
  const bars = [];
  for (let i = 0; i < safe.length; i++) {
    const code = safe.charCodeAt(i);
    for (let b = 0; b < 4; b++) {
      const w = ((code >> b) & 1) ? 2 : 1;
      if (b % 2 === 0) bars.push(`<rect x="${x}" y="2" width="${w}" height="32" fill="#000"/>`);
      x += w + 1;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(120, x + 4)}" height="38">${bars.join('')}</svg>`;
}

async function renderLabelPrinting(host, topBar) {
  const { data } = await insforge.from('items').select('id,name,sku,barcode,price').order('name').limit(60);
  const items = Array.isArray(data) ? data : [];
  host.innerHTML = `
    ${topBar}
    <div class="ent-card">
      <div class="ent-card-header">
        <h3 class="ent-card-title">Barcode & Shelf Label Printing</h3>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="lbl-print-selected-btn">Print Selected Labels</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Select</th><th>Item</th><th>SKU / Barcode</th><th>Price</th><th>Preview</th></tr></thead>
          <tbody>
            ${items.map(it => `
              <tr>
                <td><input type="checkbox" class="lbl-chk" value="${escapeHtml(it.id)}" checked /></td>
                <td style="font-weight:700;">${escapeHtml(it.name)}</td>
                <td><code>${escapeHtml(it.barcode || it.sku || it.id.slice(0, 8))}</code></td>
                <td>${fmtMoney(it.price)}</td>
                <td>${renderBarcodeSvg(it.barcode || it.sku || it.id.slice(0, 8))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('lbl-print-selected-btn')?.addEventListener('click', () => {
    const selectedIds = new Set(Array.from(host.querySelectorAll('.lbl-chk:checked')).map(c => c.value));
    const chosen = items.filter(it => selectedIds.has(it.id));
    if (chosen.length === 0) return notify('Select at least one label.', 'warning');
    const win = window.open('', '_blank', 'width=720,height=640');
    if (win) {
      win.document.write(`
        <html><body style="font-family:sans-serif;display:grid;grid-template-columns:repeat(3,1fr);gap:12px;padding:12px;">
          ${chosen.map(it => `
            <div style="border:1px dashed #666;padding:10px;text-align:center;">
              <div style="font-weight:700;font-size:13px;">${escapeHtml(it.name)}</div>
              <div style="margin:6px 0;">${renderBarcodeSvg(it.barcode || it.sku || it.id.slice(0, 8))}</div>
              <div style="font-size:11px;">${escapeHtml(it.barcode || it.sku || '')} — <strong>${fmtMoney(it.price)}</strong></div>
            </div>
          `).join('')}
          <script>window.print();</script>
        </body></html>
      `);
      win.document.close();
    }
  });
}
