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
import { stockStore, triggerLowStockAlertCheck } from './stock-data.js';
import { computePeriod, computeInventoryValuation, fmtQty } from './stock-engine.js';

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
    window.showToast(msg, type);
  } else {
    showAdminToast(msg, type);
  }
}

function getStockMap() {
  const data = typeof stockStore.getData === 'function'
    ? stockStore.getData()
    : { items: stockStore.items || [], ins: stockStore.ins || [], outs: stockStore.outs || [] };
  const period = computePeriod(
    { items: data.items || [], ins: data.ins || [], outs: data.outs || [] },
    new Date('1970-01-01T00:00:00Z'),
    new Date('2099-12-31T23:59:59Z')
  );
  const map = new Map();
  const skuMap = new Map();
  for (const r of period.rows || []) {
    map.set(r.id, r);
    if (r.sku) skuMap.set(r.sku, r);
  }
  return { rows: period.rows || [], map, skuMap };
}

function getStockRowByIdOrSku(idOrSku) {
  const { map, skuMap } = getStockMap();
  return map.get(idOrSku) || skuMap.get(idOrSku) || (stockStore.items || []).find(i => i.id === idOrSku || i.sku === idOrSku) || null;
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

function getActiveStoreUuid() {
  const s = posState.getActiveStoreId?.();
  return s && s !== 'all' ? s : null;
}

function openStockEntModal(title, bodyHtml) {
  const modal = document.getElementById('ent-generic-modal');
  const titleEl = document.getElementById('ent-generic-modal-title');
  const bodyEl = document.getElementById('ent-generic-modal-body');
  const closeBtn = document.getElementById('ent-generic-modal-close');
  if (!modal || !titleEl || !bodyEl) return null;
  titleEl.textContent = title;
  bodyEl.innerHTML = bodyHtml;
  modal.style.display = 'flex';
  const close = () => { modal.style.display = 'none'; };
  if (closeBtn) closeBtn.onclick = close;
  return { modal, bodyEl, close };
}

// 1. PURCHASE ORDERS
async function renderPurchaseOrders(host, topBar) {
  let q = insforge.from('purchase_orders').select('*').order('created_at', { ascending: false }).limit(50);
  const activeStore = getActiveStoreUuid();
  if (activeStore) q = q.or(`store_id.eq.${activeStore},store_id.is.null`);
  const { data } = await q;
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
          <thead><tr><th>PO #</th><th>Supplier</th><th>Order Date</th><th>Expected</th><th>Total</th><th>Status</th><th style="text-align:right;">Actions</th></tr></thead>
          <tbody>
            ${pos.length === 0 ? `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--adm-muted);">No purchase orders yet.</td></tr>` : pos.map(po => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(po.po_number)}</td>
                <td>${escapeHtml(po.supplier || po.supplier_name || '—')}</td>
                <td>${escapeHtml(po.order_date || '—')}</td>
                <td>${escapeHtml(po.expected_date || '—')}</td>
                <td>${fmtMoney(po.total_cost || 0)}</td>
                <td><span class="adm-badge ${po.status === 'received' ? 'adm-badge-success' : po.status === 'cancelled' ? 'adm-badge-danger' : 'adm-badge-info'}">${escapeHtml(po.status)}</span></td>
                <td style="text-align:right;">
                  ${po.status !== 'received' && po.status !== 'cancelled' ? `<button class="adm-btn adm-btn-primary adm-btn-sm po-receive-btn" data-id="${escapeHtml(po.id)}">Receive Stock</button>` : 'Completed'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('po-create-btn')?.addEventListener('click', () => {
    const today = new Date().toISOString().slice(0, 10);
    const itemOpts = stockRows.map(r => `<option value="${escapeHtml(r.id)}" data-cost="${Number(r.rate || r.cost || 0)}" data-unit="${escapeHtml(r.unit || 'pcs')}">${escapeHtml(r.name)} (${escapeHtml(r.sku)})</option>`).join('');
    const rowTpl = () => `
      <div class="po-item-row" style="display:grid;grid-template-columns:2fr 1fr 1fr auto;gap:8px;align-items:center;margin-bottom:8px;">
        <select class="adm-input po-row-item">${itemOpts}</select>
        <input type="number" step="0.001" min="0.001" class="adm-input po-row-qty" placeholder="Qty" value="10" />
        <input type="number" step="0.01" min="0.01" class="adm-input po-row-cost" placeholder="Unit ₹" value="${Number(stockRows[0]?.rate || stockRows[0]?.cost || 100)}" />
        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm po-row-del">✕</button>
      </div>`;

    const mdl = openStockEntModal('Create Purchase Order', `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
        <div><label class="adm-label">Supplier *</label><input id="po-supplier" class="adm-input" value="Fresh Foods Wholesale" /></div>
        <div><label class="adm-label">Expected Date</label><input id="po-expected" type="date" class="adm-input" value="${today}" /></div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong>Order Items</strong>
        <button type="button" class="adm-btn adm-btn-outline adm-btn-sm" id="po-add-row-btn">+ Add Item Line</button>
      </div>
      <div id="po-rows-wrap">${rowTpl()}</div>
      <div style="margin-top:12px;"><label class="adm-label">Notes</label><input id="po-notes" class="adm-input" placeholder="Optional PO notes" /></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
        <button type="button" class="adm-btn adm-btn-outline" id="po-cancel-btn">Cancel</button>
        <button type="button" class="adm-btn adm-btn-primary" id="po-save-btn">Create Purchase Order</button>
      </div>
    `);
    if (!mdl) return;
    const bindDel = () => {
      mdl.bodyEl.querySelectorAll('.po-row-del').forEach(btn => {
        btn.onclick = () => {
          if (mdl.bodyEl.querySelectorAll('.po-item-row').length > 1) btn.closest('.po-item-row')?.remove();
        };
      });
      mdl.bodyEl.querySelectorAll('.po-row-item').forEach(sel => {
        sel.onchange = () => {
          const opt = sel.selectedOptions[0];
          const costInp = sel.closest('.po-item-row')?.querySelector('.po-row-cost');
          if (opt && costInp && Number(opt.dataset.cost) > 0) costInp.value = opt.dataset.cost;
        };
      });
    };
    bindDel();
    mdl.bodyEl.querySelector('#po-add-row-btn').onclick = () => {
      mdl.bodyEl.querySelector('#po-rows-wrap').insertAdjacentHTML('beforeend', rowTpl());
      bindDel();
    };
    mdl.bodyEl.querySelector('#po-cancel-btn').onclick = mdl.close;
    mdl.bodyEl.querySelector('#po-save-btn').onclick = async () => {
      const supplier = mdl.bodyEl.querySelector('#po-supplier')?.value?.trim();
      if (!supplier) return notify('Supplier is required.', 'warning');
      const expectedDate = mdl.bodyEl.querySelector('#po-expected')?.value || null;
      const notes = mdl.bodyEl.querySelector('#po-notes')?.value?.trim() || null;
      const lineItems = [];
      let totalCost = 0;
      mdl.bodyEl.querySelectorAll('.po-item-row').forEach(row => {
        const sel = row.querySelector('.po-row-item');
        const stockId = sel?.value;
        const qty = Number(row.querySelector('.po-row-qty')?.value || 0);
        const unitCost = Number(row.querySelector('.po-row-cost')?.value || 0);
        const unit = sel?.selectedOptions?.[0]?.dataset?.unit || 'pcs';
        if (stockId && qty > 0) {
          totalCost += qty * unitCost;
          lineItems.push({ stock_item_id: stockId, qty_ordered: qty, unit_cost: unitCost, unit });
        }
      });
      if (lineItems.length === 0) return notify('Add at least one valid item line.', 'warning');
      const poNo = 'PO-' + Date.now().toString().slice(-6);
      const { data: created, error } = await insforge.from('purchase_orders').insert({
        po_number: poNo,
        store_id: getActiveStoreUuid(),
        supplier,
        status: 'ordered',
        order_date: today,
        expected_date: expectedDate,
        total_cost: Math.round(totalCost * 100) / 100,
        notes
      }).select().single();
      if (error) return notify(error.message, 'error');
      if (created?.id) {
        const rowsPayload = lineItems.map(li => ({ po_id: created.id, ...li }));
        const { error: itemErr } = await insforge.from('purchase_order_items').insert(rowsPayload);
        if (itemErr) notify('PO header created, item error: ' + itemErr.message, 'warning');
      }
      mdl.close();
      notify(`Purchase Order ${poNo} created.`, 'success');
      await renderPurchaseOrders(host, topBar);
    };
  });

  host.querySelectorAll('.po-receive-btn').forEach(b => b.addEventListener('click', async () => {
    const poId = b.dataset.id;
    const po = pos.find(p => p.id === poId);
    const { data: items } = await insforge.from('purchase_order_items').select('*').eq('po_id', poId);
    const today = new Date().toISOString().slice(0, 10);
    for (const it of items || []) {
      const stk = getStockRowByIdOrSku(it.stock_item_id);
      if (stk?.sku) {
        const rate = Math.max(0.01, Number(it.unit_cost || stk.rate || stk.cost || 1));
        await stockStore.recordIn({
          sku: stk.sku,
          date: today,
          qty: Number(it.qty_ordered || 0),
          costPrice: rate,
          supplier: po?.supplier || po?.supplier_name || '',
          notes: `PO Receive (${po?.po_number || poId.slice(0, 6)})`
        });
      }
      await insforge.from('purchase_order_items').update({ qty_received: it.qty_ordered }).eq('id', it.id);
    }
    await insforge.from('purchase_orders').update({ status: 'received', updated_at: new Date().toISOString() }).eq('id', poId);
    notify('Purchase Order received into stock_in ledger.', 'success');
    await renderPurchaseOrders(host, topBar);
  }));
}

// 2. TRANSFER ORDERS
async function renderTransferOrders(host, topBar) {
  const stores = posState.getStores() || [];
  const { data } = await insforge.from('transfer_orders').select('*').order('created_at', { ascending: false }).limit(50);
  const transfers = Array.isArray(data) ? data : [];
  const { rows: stockRows } = getStockMap();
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
                <td>${escapeHtml(storeName(t.source_store_id || t.from_store_id))}</td>
                <td>${escapeHtml(storeName(t.destination_store_id || t.to_store_id))}</td>
                <td><span class="adm-badge ${t.status === 'transferred' ? 'adm-badge-success' : t.status === 'cancelled' ? 'adm-badge-danger' : 'adm-badge-info'}">${escapeHtml(t.status)}</span></td>
                <td>${t.created_at ? new Date(t.created_at).toLocaleDateString() : '—'}</td>
                <td style="text-align:right;">
                  ${t.status === 'in_transit' ? `<button class="adm-btn adm-btn-primary adm-btn-sm tr-complete-btn" data-id="${escapeHtml(t.id)}">Mark Transferred</button>` : 'Completed'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('tr-create-btn')?.addEventListener('click', () => {
    const activeId = getActiveStoreUuid() || stores[0]?.id || '';
    const storeOpts = stores.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
    const itemOpts = stockRows.map(r => `<option value="${escapeHtml(r.id)}" data-unit="${escapeHtml(r.unit || 'pcs')}">${escapeHtml(r.name)} (${fmtQty(r.closeQty)} ${escapeHtml(r.unit || '')})</option>`).join('');

    const mdl = openStockEntModal('Create Inter-Store Transfer', `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
        <div><label class="adm-label">Source Store</label><select id="tr-src" class="adm-input">${storeOpts}</select></div>
        <div><label class="adm-label">Destination Store</label><select id="tr-dst" class="adm-input">${storeOpts}</select></div>
      </div>
      <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px;margin-bottom:12px;">
        <div><label class="adm-label">Stock Item</label><select id="tr-item" class="adm-input">${itemOpts}</select></div>
        <div><label class="adm-label">Transfer Qty</label><input id="tr-qty" type="number" step="0.001" min="0.001" class="adm-input" value="5" /></div>
      </div>
      <div><label class="adm-label">Notes</label><input id="tr-notes" class="adm-input" placeholder="Transfer reason / carrier" /></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">
        <button type="button" class="adm-btn adm-btn-outline" id="tr-cancel-btn">Cancel</button>
        <button type="button" class="adm-btn adm-btn-primary" id="tr-save-btn">Create Transfer</button>
      </div>
    `);
    if (!mdl) return;
    if (activeId) mdl.bodyEl.querySelector('#tr-src').value = activeId;
    const altStore = stores.find(s => s.id !== activeId);
    if (altStore) mdl.bodyEl.querySelector('#tr-dst').value = altStore.id;
    mdl.bodyEl.querySelector('#tr-cancel-btn').onclick = mdl.close;
    mdl.bodyEl.querySelector('#tr-save-btn').onclick = async () => {
      const srcId = mdl.bodyEl.querySelector('#tr-src')?.value || null;
      const dstId = mdl.bodyEl.querySelector('#tr-dst')?.value || null;
      const itemSel = mdl.bodyEl.querySelector('#tr-item');
      const stockItemId = itemSel?.value;
      const qty = Number(mdl.bodyEl.querySelector('#tr-qty')?.value || 0);
      const unit = itemSel?.selectedOptions?.[0]?.dataset?.unit || 'pcs';
      const notes = mdl.bodyEl.querySelector('#tr-notes')?.value?.trim() || null;
      if (!stockItemId || qty <= 0) return notify('Select item and positive quantity.', 'warning');
      const trNo = 'TR-' + Date.now().toString().slice(-6);
      const { data: created, error } = await insforge.from('transfer_orders').insert({
        transfer_number: trNo,
        source_store_id: srcId,
        destination_store_id: dstId,
        status: 'in_transit',
        notes
      }).select().single();
      if (error) return notify(error.message, 'error');
      if (created?.id) {
        await insforge.from('transfer_order_items').insert({
          transfer_id: created.id,
          stock_item_id: stockItemId,
          qty,
          unit
        });
      }
      mdl.close();
      notify(`Transfer ${trNo} initiated.`, 'success');
      await renderTransferOrders(host, topBar);
    };
  });

  host.querySelectorAll('.tr-complete-btn').forEach(b => b.addEventListener('click', async () => {
    const trId = b.dataset.id;
    const tr = transfers.find(t => t.id === trId);
    const { data: items } = await insforge.from('transfer_order_items').select('*').eq('transfer_id', trId);
    const today = new Date().toISOString().slice(0, 10);
    const fromLabel = storeName(tr?.source_store_id);
    const toLabel = storeName(tr?.destination_store_id);
    for (const it of items || []) {
      const stk = getStockRowByIdOrSku(it.stock_item_id);
      const qty = Number(it.qty || 0);
      if (stk?.sku && qty > 0) {
        const rate = Math.max(0.01, Number(stk.rate || stk.cost || 1));
        await stockStore.recordOut({
          sku: stk.sku,
          date: today,
          qty,
          reason: 'Inter-Store Transfer OUT',
          notes: `Transfer ${tr?.transfer_number || trId.slice(0, 6)}: ${fromLabel} -> ${toLabel}`,
          allowNegative: true
        });
        await stockStore.recordIn({
          sku: stk.sku,
          date: today,
          qty,
          costPrice: rate,
          supplier: `Transfer from ${fromLabel}`,
          notes: `Transfer ${tr?.transfer_number || trId.slice(0, 6)}: ${fromLabel} -> ${toLabel}`
        });
      }
    }
    await insforge.from('transfer_orders').update({ status: 'transferred', transferred_at: new Date().toISOString() }).eq('id', trId);
    notify('Transfer completed and stock movements posted.', 'success');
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
          <h3 class="ent-card-title">Inventory Count / Stocktake (${stockRows.length} items)</h3>
          <div style="font-size:0.8rem;color:var(--adm-muted);">Enter physical counted quantities; variances post to stocktake records &amp; stock_in / stock_out.</div>
        </div>
        <button class="adm-btn adm-btn-primary adm-btn-sm" id="st-apply-btn">Complete Stocktake & Adjust</button>
      </div>
      <div class="ent-card-body" style="padding:0;overflow-x:auto;max-height:540px;overflow-y:auto;">
        <table class="adm-table" style="width:100%;">
          <thead><tr><th>Ingredient / Item</th><th>SKU</th><th>Expected Stock</th><th>Counted Stock</th><th>Variance</th></tr></thead>
          <tbody>
            ${stockRows.map(r => `
              <tr>
                <td style="font-weight:700;">${escapeHtml(r.name)} (${escapeHtml(r.unit || 'unit')})</td>
                <td><code>${escapeHtml(r.sku || '')}</code></td>
                <td>${Number(r.closeQty || 0).toFixed(2)}</td>
                <td><input type="number" step="0.001" class="adm-input st-count-inp" data-id="${escapeHtml(r.id)}" data-sku="${escapeHtml(r.sku || '')}" data-exp="${Number(r.closeQty || 0)}" data-rate="${Number(r.rate || r.cost || 0)}" value="${Number(r.closeQty || 0).toFixed(2)}" style="width:110px;" /></td>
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
    const nowIso = new Date().toISOString();
    const countNo = 'ST-' + Date.now().toString().slice(-6);
    const { data: stHeader } = await insforge.from('stocktakes').insert({
      count_number: countNo,
      store_id: getActiveStoreUuid(),
      status: 'completed',
      completed_at: nowIso
    }).select().single();

    let adjusted = 0;
    const stItemsPayload = [];
    const deficitItemIds = [];
    for (const inp of host.querySelectorAll('.st-count-inp')) {
      const expected = Number(inp.dataset.exp || 0);
      const counted = Number(inp.value) || 0;
      const rate = Math.max(0.01, Number(inp.dataset.rate || 1));
      const diff = Number((counted - expected).toFixed(3));
      const sku = inp.dataset.sku || getStockRowByIdOrSku(inp.dataset.id)?.sku;
      stItemsPayload.push({
        stocktake_id: stHeader?.id,
        stock_item_id: inp.dataset.id,
        expected_qty: expected,
        counted_qty: counted,
        variance_qty: diff,
        variance_cost: Math.round(diff * rate * 100) / 100
      });
      if (Math.abs(diff) < 0.001 || !sku) continue;
      adjusted++;
      if (diff > 0) {
        await stockStore.recordIn({ sku, date: today, qty: diff, costPrice: rate, supplier: 'Stocktake Adjustment', notes: `Stocktake ${countNo} surplus` });
      } else {
        deficitItemIds.push(inp.dataset.id);
        await stockStore.recordOut({ sku, date: today, qty: Math.abs(diff), reason: 'Stocktake loss/variance', notes: `Stocktake ${countNo} deficit`, allowNegative: true });
      }
    }
    if (stHeader?.id && stItemsPayload.length > 0) {
      await insforge.from('stocktake_items').insert(stItemsPayload);
    }
    if (deficitItemIds.length > 0) {
      triggerLowStockAlertCheck(deficitItemIds);
    }
    notify(`Stocktake ${countNo} completed (${adjusted} variance adjustment(s) posted).`, 'success');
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
    let deducted = 0;
    const deductedItemIds = [];
    for (const r of recipes || []) {
      const stk = getStockRowByIdOrSku(r.stock_item_id);
      const reqQty = Number(r.qty_required ?? r.quantity ?? 0) * qty;
      if (stk?.sku && reqQty > 0) {
        deducted++;
        deductedItemIds.push(stk.id || r.stock_item_id);
        await stockStore.recordOut({
          sku: stk.sku,
          date: today,
          qty: reqQty,
          reason: `Production: ${b.dataset.name} x${qty}`,
          notes: 'Composite BOM batch deduction',
          allowNegative: true
        });
      }
    }
    if (deductedItemIds.length > 0) {
      triggerLowStockAlertCheck(deductedItemIds);
    }
    notify(`Produced ${qty} × ${b.dataset.name} and deducted ${deducted} recipe ingredient(s).`, 'success');
  }));
}

// 5. INVENTORY VALUATION REPORT
async function renderValuation(host, topBar) {
  const { rows } = getStockMap();
  const [{ data: catalogItems }, { data: recipes }] = await Promise.all([
    insforge.from('items').select('id,name,sku,price,cost').limit(500),
    insforge.from('item_recipes').select('item_id,stock_item_id,qty_required').limit(1000)
  ]);
  const retailPriceMap = {};
  const catList = Array.isArray(catalogItems) ? catalogItems : [];
  const recList = Array.isArray(recipes) ? recipes : [];
  const itemById = new Map(catList.map(c => [c.id, c]));

  for (const r of rows) {
    const direct = catList.find(c => (c.sku && r.sku && c.sku.toLowerCase() === r.sku.toLowerCase()) || (c.name && r.name && c.name.toLowerCase() === r.name.toLowerCase()));
    if (direct && Number(direct.price) > 0) {
      retailPriceMap[r.id] = Number(direct.price);
      if (r.sku) retailPriceMap[r.sku] = Number(direct.price);
    } else if (Number(r.salePrice) > 0) {
      retailPriceMap[r.id] = Number(r.salePrice);
      if (r.sku) retailPriceMap[r.sku] = Number(r.salePrice);
    } else {
      const linkedRecipe = recList.find(rc => rc.stock_item_id === r.id && Number(rc.qty_required) > 0);
      const parentItem = linkedRecipe ? itemById.get(linkedRecipe.item_id) : null;
      if (parentItem && Number(parentItem.price) > 0) {
        const unitRetail = Math.round((Number(parentItem.price) / Number(linkedRecipe.qty_required)) * 100) / 100;
        retailPriceMap[r.id] = unitRetail;
        if (r.sku) retailPriceMap[r.sku] = unitRetail;
      }
    }
  }

  const val = computeInventoryValuation(rows, retailPriceMap);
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

// 6. LABEL PRINTING (STANDARD CODE128B SVG BARCODE)
const CODE128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112'
];

function renderBarcodeSvg(codeText) {
  const raw = String(codeText || '000000').replace(/[^\x20-\x7e]/g, '') || '000000';
  const codes = [104]; // Start Code B
  let checksum = 104;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i) - 32;
    codes.push(c);
    checksum += c * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const moduleW = 1.4;
  let x = 8;
  const bars = [];
  for (const code of codes) {
    const pat = CODE128_PATTERNS[code] || CODE128_PATTERNS[0];
    for (let j = 0; j < pat.length; j++) {
      const w = Number(pat[j]) * moduleW;
      if (j % 2 === 0) bars.push(`<rect x="${x.toFixed(1)}" y="2" width="${w.toFixed(1)}" height="36" fill="#000"/>`);
      x += w;
    }
  }
  const totalW = Math.ceil(x + 8);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="40" viewBox="0 0 ${totalW} 40">${bars.join('')}</svg>`;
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
              <div style="font-size:12px;">${escapeHtml(it.barcode || it.sku || '')} — <strong>${fmtMoney(it.price)}</strong></div>
            </div>
          `).join('')}
          <script>window.print();</script>
        </body></html>
      `);
      win.document.close();
    }
  });
}
