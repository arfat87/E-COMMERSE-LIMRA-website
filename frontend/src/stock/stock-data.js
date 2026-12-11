// ═════════════════════════════════════════════════════════════════════
// STOCK DATA LAYER — Supabase / InsForge persistence with local cache
// ═════════════════════════════════════════════════════════════════════

import { insforge } from '../lib/insforge.js';
import { staffFetch } from '../lib/staff-api.js';
import { INITIAL_STOCK_ITEMS } from './initial-stock-data.js';
import { safeNum, roundQty } from './stock-engine.js';
import { posState } from '../pos/state.js';

/**
 * Non-blocking, offline-safe trigger to invoke server-side Low-Stock Email Alert evaluation.
 * Uses `staffFetch('/api/alerts')` (no bare fetch) and silently swallows errors so stock
 * deductions never fail when offline, unauthenticated, or during headless unit tests.
 */
export function triggerLowStockAlertCheck(itemIds = []) {
  try {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const cleanIds = Array.from(
      new Set((Array.isArray(itemIds) ? itemIds : [itemIds]).map((v) => String(v || '').trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) return;

    void staffFetch('/api/alerts', {
      method: 'POST',
      body: { action: 'check_stock', itemIds: cleanIds }
    }).catch((err) => {
      if (err && err.status !== 401 && err.status !== 403) {
        console.warn('[StockStore] Low-stock alert trigger skipped:', err?.message || err);
      }
    });
  } catch {
    // Non-blocking fail-safe
  }
}

const STORAGE_KEY_ITEMS = 'limra_stock_items_v3';
const STORAGE_KEY_IN = 'limra_stock_in_entries_v3';
const STORAGE_KEY_OUT = 'limra_stock_out_entries_v3';
const STORAGE_KEY_LOGS = 'limra_stock_logs_v3';

class StockStore {
  constructor() {
    this.items = [];
    this.ins = [];
    this.outs = [];
    this.logs = [];
    this.listeners = new Set();
    this.isSyncing = false;
    this.dbStatus = 'offline'; // 'offline' | 'syncing' | 'connected'
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    this.saveCache();
    this.listeners.forEach(fn => {
      try { fn(this.getData()); } catch (e) { console.error('[StockStore] listener error:', e); }
    });
  }

  getData() {
    return {
      items: this.items,
      ins: this.ins,
      outs: this.outs,
      logs: this.logs,
      dbStatus: this.dbStatus,
      isSyncing: this.isSyncing
    };
  }

  loadCache() {
    try {
      const rawItems = localStorage.getItem(STORAGE_KEY_ITEMS);
      this.items = rawItems ? JSON.parse(rawItems) : JSON.parse(JSON.stringify(INITIAL_STOCK_ITEMS));
    } catch {
      this.items = JSON.parse(JSON.stringify(INITIAL_STOCK_ITEMS));
    }

    try {
      const rawIn = localStorage.getItem(STORAGE_KEY_IN);
      this.ins = rawIn ? JSON.parse(rawIn) : [];
    } catch {
      this.ins = [];
    }

    try {
      const rawOut = localStorage.getItem(STORAGE_KEY_OUT);
      this.outs = rawOut ? JSON.parse(rawOut) : [];
    } catch {
      this.outs = [];
    }

    try {
      const rawLogs = localStorage.getItem(STORAGE_KEY_LOGS);
      this.logs = rawLogs ? JSON.parse(rawLogs) : [];
    } catch {
      this.logs = [];
    }

    // Standardize item model
    this.items = this.items.map(i => ({
      id: i.id || `stk_${i.sku}`,
      sku: i.sku || '',
      name: i.name || '',
      category: i.category || 'Bhusimal & Spices',
      unit: i.unit || 'pcs',
      min: safeNum(i.min_stock ?? i.min_qty ?? i.min, 5),
      cost: safeNum(i.cost_price ?? i.cost, 0),
      salePrice: safeNum(i.sale_price ?? i.salePrice, 0),
      supplier: i.supplier || '',
      storedQty: safeNum(i.qty ?? i.storedQty, 0),
      isAvailable: i.is_available ?? i.isAvailable ?? true
    }));
  }

  saveCache() {
    try {
      localStorage.setItem(STORAGE_KEY_ITEMS, JSON.stringify(this.items));
      localStorage.setItem(STORAGE_KEY_IN, JSON.stringify(this.ins));
      localStorage.setItem(STORAGE_KEY_OUT, JSON.stringify(this.outs));
      localStorage.setItem(STORAGE_KEY_LOGS, JSON.stringify(this.logs));
    } catch (e) {
      console.warn('[StockStore] Failed to save local cache:', e);
    }
  }

  async syncDB() {
    this.isSyncing = true;
    this.dbStatus = 'syncing';
    this.notify();

    try {
      const activeStoreId = posState.getActiveStoreId?.();
      const applyStoreScope = (query) => {
        if (activeStoreId && activeStoreId !== 'all') {
          return query.or(`store_id.eq.${activeStoreId},store_id.is.null`);
        }
        return query;
      };

      let [itemsRes, inRes, outRes, logsRes] = await Promise.all([
        applyStoreScope(insforge.database.from('stock_items').select('id, sku, name, category, unit, min_qty, min_stock, cost_price, sale_price, supplier, is_available, qty, updated_at')).order('sku', { ascending: true }),
        applyStoreScope(insforge.database.from('stock_in').select('id, date, item_sku, item_name, unit, qty, cost_price, supplier, notes, created_at')).order('created_at', { ascending: false }),
        applyStoreScope(insforge.database.from('stock_out').select('id, date, item_sku, item_name, unit, qty, used_by, notes, created_at')).order('created_at', { ascending: false }),
        insforge.database.from('stock_logs').select('id, action, details, created_at').order('created_at', { ascending: false }).limit(100)
      ]);

      // Fallback if store_id or min_stock columns are not yet present in older schemas
      if (itemsRes.error && /store_id|min_stock/i.test(String(itemsRes.error.code || itemsRes.error.message || ''))) {
        [itemsRes, inRes, outRes] = await Promise.all([
          insforge.database.from('stock_items').select('id, sku, name, category, unit, min_qty, cost_price, sale_price, supplier, is_available, qty, updated_at').order('sku', { ascending: true }),
          insforge.database.from('stock_in').select('id, date, item_sku, item_name, unit, qty, cost_price, supplier, notes, created_at').order('created_at', { ascending: false }),
          insforge.database.from('stock_out').select('id, date, item_sku, item_name, unit, qty, used_by, notes, created_at').order('created_at', { ascending: false })
        ]);
      }

      if (!itemsRes.error && Array.isArray(itemsRes.data)) {
        this.items = itemsRes.data.map(item => ({
          id: item.id,
          sku: item.sku,
          name: item.name,
          category: item.category || 'Bhusimal & Spices',
          unit: item.unit || 'pcs',
          min: safeNum(item.min_stock ?? item.min_qty, 5),
          cost: safeNum(item.cost_price, 0),
          salePrice: safeNum(item.sale_price, 0),
          supplier: item.supplier || '',
          isAvailable: item.is_available ?? true,
          storedQty: safeNum(item.qty, 0),
          updatedAt: item.updated_at
        }));
      }

      if (!inRes.error && Array.isArray(inRes.data)) {
        this.ins = inRes.data.map(entry => ({
          id: entry.id,
          date: entry.date || new Date(entry.created_at || Date.now()).toISOString().slice(0, 10),
          sku: entry.item_sku || entry.sku || '',
          description: entry.item_name || entry.description || 'Stock IN',
          unit: entry.unit || 'pcs',
          qty: safeNum(entry.qty, 0),
          costPrice: safeNum(entry.cost_price, 0),
          supplier: entry.supplier || '',
          notes: entry.notes || '',
          createdAt: entry.created_at
        }));
      }

      if (!outRes.error && Array.isArray(outRes.data)) {
        this.outs = outRes.data.map(entry => ({
          id: entry.id,
          date: entry.date || new Date(entry.created_at || Date.now()).toISOString().slice(0, 10),
          sku: entry.item_sku || entry.sku || '',
          description: entry.item_name || entry.description || 'Stock OUT',
          unit: entry.unit || 'pcs',
          qty: safeNum(entry.qty, 0),
          usedBy: entry.used_by || 'Kitchen Prep',
          notes: entry.notes || '',
          createdAt: entry.created_at
        }));
      }

      if (!logsRes.error && Array.isArray(logsRes.data)) {
        this.logs = logsRes.data.map(log => ({
          id: log.id,
          date: new Date(log.created_at).toLocaleDateString('en-GB') + ' ' + new Date(log.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
          itemName: log.action ? log.action.split('(')[0].trim() : 'Stock Action',
          type: log.action || 'Movement',
          qtyText: log.details ? (log.details.split('|')[0] || '').trim() : '',
          notes: log.details || '',
          createdAt: log.created_at
        }));
      }

      this.saveCache();
      this.dbStatus = 'connected';
    } catch (err) {
      console.warn('[StockStore] DB fetch fallback to cache:', err);
      this.dbStatus = 'offline';
    } finally {
      this.isSyncing = false;
      this.notify();
    }
  }

  _isOfflineOrNetworkErr(err) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const msg = String(err?.message || err || '').toLowerCase();
    return msg.includes('failed to fetch') || msg.includes('network') || msg.includes('fetch') || msg.includes('timeout') || msg.includes('econnrefused');
  }

  async recordIn({ sku, date, qty, costPrice, supplier, notes, updateMasterCost = true }) {
    const item = this.items.find(i => i.sku === sku);
    if (!item) throw new Error(`Item with SKU "${sku}" not found`);
    const q = safeNum(qty);
    const cost = safeNum(costPrice, item.cost);
    if (q <= 0) throw new Error('Quantity must be greater than 0');
    if (cost <= 0) throw new Error('Purchase rate / cost price per unit is required and must be greater than 0.');

    const entryId = 'in_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
    const nowIso = new Date().toISOString();
    const entryDate = date || nowIso.slice(0, 10);
    const cleanSupplier = (supplier || '').trim();
    const shouldUpdateMaster = Boolean(updateMasterCost || safeNum(item.cost, 0) <= 0);
    const prevQty = safeNum(item.storedQty, 0);
    const prevCost = item.cost;
    const prevSupplier = item.supplier;

    const entry = {
      id: entryId,
      date: entryDate,
      sku: item.sku,
      description: item.name,
      unit: item.unit,
      qty: q,
      costPrice: cost,
      supplier: cleanSupplier || item.supplier || '',
      notes: notes || '',
      createdAt: nowIso
    };

    // Optimistic local add
    this.ins.unshift(entry);
    item.storedQty = roundQty(prevQty + q);
    if (shouldUpdateMaster) {
      if (cost > 0) item.cost = cost;
      if (cleanSupplier) item.supplier = cleanSupplier;
    }
    this.saveCache();
    this.notify();

    // Call RPC or DB insert
    try {
      const { error: rpcErr } = await insforge.rpc('record_stock_in', {
        p_entry_id: entryId,
        p_item_id: item.id,
        p_qty: q,
        p_cost_price: cost || null,
        p_supplier: cleanSupplier || item.supplier || null,
        p_notes: notes || null,
        p_date: entryDate,
        p_update_master_cost: shouldUpdateMaster
      });

      if (rpcErr) {
        console.warn('[StockStore] record_stock_in RPC fallback:', rpcErr);
        const { error: inErr } = await insforge.database.from('stock_in').insert([{
          id: entryId,
          date: entryDate,
          item_id: item.id,
          item_sku: item.sku,
          item_name: item.name,
          qty: q,
          unit: item.unit,
          cost_price: cost,
          supplier: cleanSupplier || item.supplier || '',
          notes: notes || '',
          created_at: nowIso
        }]);
        if (inErr) throw inErr;

        const masterPatch = { qty: item.storedQty, updated_at: nowIso };
        if (shouldUpdateMaster) {
          if (cost > 0) masterPatch.cost_price = cost;
          if (cleanSupplier) masterPatch.supplier = cleanSupplier;
        }
        const { error: updErr } = await insforge.database.from('stock_items').update(masterPatch).eq('id', item.id);
        if (updErr) throw updErr;

        await insforge.database.from('stock_logs').insert([{
          id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          action: 'STOCK_IN',
          details: `Added ${q} ${item.unit} of ${item.name} @ ₹${cost} (New Balance: ${item.storedQty}, Entry: ${entryId})`,
          created_at: nowIso
        }]);
      }
    } catch (e) {
      if (this._isOfflineOrNetworkErr(e)) {
        console.warn('[StockStore] sync IN offline/network fallback:', e);
      } else {
        // Rollback optimistic add on hard DB rejection
        const idx = this.ins.findIndex(x => x.id === entryId);
        if (idx !== -1) this.ins.splice(idx, 1);
        item.storedQty = prevQty;
        item.cost = prevCost;
        item.supplier = prevSupplier;
        this.saveCache();
        this.notify();
        throw e;
      }
    }

    return entry;
  }

  async recordOut({ sku, date, qty, reason, notes, allowNegative = false }) {
    const item = this.items.find(i => i.sku === sku);
    if (!item) throw new Error(`Item with SKU "${sku}" not found`);
    const q = safeNum(qty);
    if (q <= 0) throw new Error('Quantity must be greater than 0');

    const prevQty = safeNum(item.storedQty, 0);
    if (!allowNegative && prevQty - q < 0) {
      throw new Error(`Insufficient stock: Available ${prevQty} ${item.unit}, cannot deduct ${q} ${item.unit}.`);
    }

    const entryId = 'out_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
    const nowIso = new Date().toISOString();
    const entryDate = date || nowIso.slice(0, 10);

    const entry = {
      id: entryId,
      date: entryDate,
      sku: item.sku,
      description: item.name,
      unit: item.unit,
      qty: q,
      usedBy: reason || 'Kitchen Prep',
      notes: notes || '',
      createdAt: nowIso
    };

    // Optimistic local add — never clamp when allowNegative is true so FIFO ledger stays consistent
    this.outs.unshift(entry);
    item.storedQty = allowNegative ? roundQty(prevQty - q) : Math.max(0, roundQty(prevQty - q));
    this.saveCache();
    this.notify();

    // Call RPC or DB insert
    try {
      const { error: rpcErr } = await insforge.rpc('record_stock_out', {
        p_entry_id: entryId,
        p_item_id: item.id,
        p_qty: q,
        p_reason: reason || 'Kitchen Prep',
        p_used_by: reason || 'Kitchen Staff',
        p_notes: notes || null,
        p_allow_negative: Boolean(allowNegative),
        p_date: entryDate
      });

      if (rpcErr) {
        if (String(rpcErr.message || '').includes('INSUFFICIENT_STOCK')) {
          throw rpcErr;
        }
        console.warn('[StockStore] record_stock_out RPC fallback:', rpcErr);
        const { error: outErr } = await insforge.database.from('stock_out').insert([{
          id: entryId,
          date: entryDate,
          item_id: item.id,
          item_sku: item.sku,
          item_name: item.name,
          qty: q,
          unit: item.unit,
          used_by: reason || 'Kitchen Prep',
          notes: notes || '',
          created_at: nowIso
        }]);
        if (outErr) throw outErr;

        const { error: updErr } = await insforge.database.from('stock_items').update({
          qty: item.storedQty,
          updated_at: nowIso
        }).eq('id', item.id);
        if (updErr) throw updErr;

        await insforge.database.from('stock_logs').insert([{
          id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          action: prevQty - q < 0 ? 'STOCK_OUT_OVERRIDE' : 'STOCK_OUT',
          details: `Deducted ${q} ${item.unit} of ${item.name} (Reason: ${reason || 'Kitchen Prep'}, Balance: ${item.storedQty}, Entry: ${entryId})`,
          created_at: nowIso
        }]);
      }
    } catch (e) {
      if (this._isOfflineOrNetworkErr(e)) {
        console.warn('[StockStore] sync OUT offline/network fallback:', e);
      } else {
        const idx = this.outs.findIndex(x => x.id === entryId);
        if (idx !== -1) this.outs.splice(idx, 1);
        item.storedQty = prevQty;
        this.saveCache();
        this.notify();
        throw e;
      }
    }

    // Fire non-blocking server-side low-stock email evaluation immediately after Stock OUT
    triggerLowStockAlertCheck([item.id]);

    return entry;
  }

  async deleteEntry(type, entryId, reason = 'User manual reversal') {
    const isEntryIn = type === 'IN';
    const arr = isEntryIn ? this.ins : this.outs;
    const idx = arr.findIndex(e => e.id === entryId);
    let removed = null;
    let item = null;
    let prevQty = 0;

    if (idx !== -1) {
      removed = arr.splice(idx, 1)[0];
      item = this.items.find(i => i.sku === removed.sku);
      if (item) {
        prevQty = safeNum(item.storedQty, 0);
        if (isEntryIn) {
          item.storedQty = roundQty(prevQty - safeNum(removed.qty, 0));
        } else {
          item.storedQty = roundQty(prevQty + safeNum(removed.qty, 0));
        }
      }
      this.saveCache();
      this.notify();
    }

    try {
      const { error: rpcErr } = await insforge.rpc('reverse_stock_entry', {
        p_type: type,
        p_entry_id: entryId,
        p_reason: reason
      });

      if (rpcErr) {
        console.warn('[StockStore] reverse_stock_entry RPC fallback:', rpcErr);
        const tbl = isEntryIn ? 'stock_in' : 'stock_out';
        const { error: delErr } = await insforge.database.from(tbl).delete().eq('id', entryId);
        if (delErr) throw delErr;

        if (item && removed) {
          const { error: updErr } = await insforge.database.from('stock_items').update({
            qty: item.storedQty,
            updated_at: new Date().toISOString()
          }).eq('id', item.id);
          if (updErr) throw updErr;

          await insforge.database.from('stock_logs').insert([{
            id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            action: `${item.name} (${type} REVERSED)`,
            details: `Manual reversal of entry ${entryId} | Qty: ${removed.qty} ${item.unit} | Reason: ${reason}`,
            created_at: new Date().toISOString()
          }]);
        }
      }
    } catch (e) {
      if (this._isOfflineOrNetworkErr(e)) {
        console.warn(`[StockStore] delete ${type} offline/network fallback:`, e);
      } else {
        if (removed) {
          arr.splice(idx, 0, removed);
          if (item) item.storedQty = prevQty;
          this.saveCache();
          this.notify();
        }
        throw e;
      }
    }

    // If reversing an IN entry dropped stock at or below threshold, evaluate low-stock email alert
    if (isEntryIn && item && (item.storedQty <= 0 || (item.min > 0 && item.storedQty <= item.min))) {
      triggerLowStockAlertCheck([item.id]);
    }
  }

  async saveItem(itemData) {
    const isNew = !itemData.id;
    const nowIso = new Date().toISOString();
    const existing = !isNew ? this.items.find(i => i.id === itemData.id) : null;
    const id = itemData.id || `stk_${Date.now()}`;
    const rawSku = existing ? existing.sku : (itemData.sku || `J${String(this.items.length + 1).padStart(3, '0')}`);
    const sku = String(rawSku || '').trim();
    const cleanName = String(itemData.name || '').trim();

    if (!sku) throw new Error('SKU is required.');
    if (!cleanName) throw new Error('Item name is required.');

    const dupSku = this.items.find(i => i.sku.toLowerCase() === sku.toLowerCase() && i.id !== id);
    if (dupSku) {
      throw new Error(`SKU "${sku}" is already used by "${dupSku.name}".`);
    }

    const initialQty = safeNum(itemData.storedQty, 0);
    const cost = safeNum(itemData.cost, 0);

    if (isNew && initialQty > 0 && cost <= 0) {
      throw new Error('Please enter purchase rate (price) for initial stock.');
    }

    const prevQty = existing ? safeNum(existing.storedQty, 0) : 0;
    const targetQty = isNew ? 0 : (itemData.storedQty !== undefined ? safeNum(itemData.storedQty, prevQty) : prevQty);
    const qtyDelta = isNew ? 0 : roundQty(targetQty - prevQty);
    const useReconciliation = !isNew && Math.abs(qtyDelta) > 1e-6 && (qtyDelta < 0 || cost > 0);

    const formatted = {
      id,
      sku,
      name: cleanName,
      category: itemData.category || existing?.category || 'Bhusimal & Spices',
      unit: itemData.unit || existing?.unit || 'pcs',
      min: safeNum(itemData.min, existing?.min ?? 5),
      cost: cost,
      salePrice: itemData.salePrice !== undefined ? safeNum(itemData.salePrice, 0) : (existing?.salePrice ?? 0),
      supplier: itemData.supplier !== undefined ? String(itemData.supplier || '').trim() : (existing?.supplier || ''),
      storedQty: isNew ? 0 : (useReconciliation ? prevQty : targetQty),
      isAvailable: itemData.isAvailable ?? existing?.isAvailable ?? true
    };

    const dbPayload = {
      id: formatted.id,
      sku: formatted.sku,
      name: formatted.name,
      category: formatted.category,
      unit: formatted.unit,
      min_qty: formatted.min,
      cost_price: formatted.cost,
      sale_price: formatted.salePrice,
      supplier: formatted.supplier,
      is_available: formatted.isAvailable,
      updated_at: nowIso
    };

    if (isNew) {
      this.items.unshift(formatted);
      this.saveCache();
      this.notify();

      // Insert parent stock_items row first (qty: 0) so initial recordIn/FKs succeed without double-counting
      try {
        let { error: insItemErr } = await insforge.database.from('stock_items').insert([{ ...dbPayload, min_stock: formatted.min, qty: 0 }]);
        if (insItemErr && /min_stock/i.test(String(insItemErr.code || insItemErr.message || ''))) {
          ({ error: insItemErr } = await insforge.database.from('stock_items').insert([{ ...dbPayload, qty: 0 }]));
        }
        if (insItemErr && !this._isOfflineOrNetworkErr(insItemErr)) {
          throw insItemErr;
        }
      } catch (e) {
        if (!this._isOfflineOrNetworkErr(e)) throw e;
        console.warn('[StockStore] insert new stock item offline fallback:', e);
      }

      if (initialQty > 0) {
        await this.recordIn({
          sku: formatted.sku,
          qty: initialQty,
          costPrice: formatted.cost,
          supplier: formatted.supplier,
          notes: 'Initial opening stock balance',
          updateMasterCost: true
        });
      }
    } else {
      const idx = this.items.findIndex(i => i.id === id);
      if (idx !== -1) {
        this.items[idx] = { ...this.items[idx], ...formatted };
      }
      this.saveCache();
      this.notify();

      try {
        const updateRow = useReconciliation ? dbPayload : { ...dbPayload, qty: targetQty };
        let { error: updErr } = await insforge.database
          .from('stock_items')
          .update({ ...updateRow, min_stock: formatted.min })
          .eq('id', formatted.id);
        if (updErr && /min_stock/i.test(String(updErr.code || updErr.message || ''))) {
          ({ error: updErr } = await insforge.database.from('stock_items').update(updateRow).eq('id', formatted.id));
        }
        if (updErr && !this._isOfflineOrNetworkErr(updErr)) {
          throw updErr;
        }
      } catch (e) {
        if (!this._isOfflineOrNetworkErr(e)) throw e;
        console.warn('[StockStore] save item offline fallback:', e);
      }

      if (useReconciliation) {
        if (qtyDelta > 0) {
          await this.recordIn({
            sku: formatted.sku,
            qty: qtyDelta,
            costPrice: formatted.cost,
            supplier: formatted.supplier,
            notes: 'Audit stock adjustment (+IN via Edit Item)',
            updateMasterCost: false
          });
        } else if (qtyDelta < 0) {
          await this.recordOut({
            sku: formatted.sku,
            qty: Math.abs(qtyDelta),
            reason: 'Audit Adjustment',
            notes: 'Audit stock adjustment (−OUT via Edit Item)',
            allowNegative: true
          });
        }
      } else if (targetQty < prevQty || (formatted.min > 0 && targetQty <= formatted.min)) {
        triggerLowStockAlertCheck([formatted.id]);
      }
    }
  }

  async updateMinStock(itemId, newMinStock) {
    const item = this.items.find(i => i.id === itemId);
    if (!item) throw new Error('Stock item not found.');
    const nextMin = Math.max(0, roundQty(safeNum(newMinStock, 0)));
    const prevMin = item.min;
    item.min = nextMin;
    this.saveCache();
    this.notify();

    try {
      const nowIso = new Date().toISOString();
      let { error } = await insforge.database
        .from('stock_items')
        .update({ min_qty: nextMin, min_stock: nextMin, updated_at: nowIso })
        .eq('id', item.id);
      if (error && /min_stock/i.test(String(error.code || error.message || ''))) {
        ({ error } = await insforge.database
          .from('stock_items')
          .update({ min_qty: nextMin, updated_at: nowIso })
          .eq('id', item.id));
      }
      if (error && !this._isOfflineOrNetworkErr(error)) throw error;

      await insforge.database.from('stock_logs').insert([{
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        action: 'MIN_STOCK_UPDATED',
        details: `${item.name} (${item.sku}) min_stock threshold updated from ${prevMin} to ${nextMin} ${item.unit}`,
        created_at: nowIso
      }]);
    } catch (e) {
      if (!this._isOfflineOrNetworkErr(e)) {
        item.min = prevMin;
        this.saveCache();
        this.notify();
        throw e;
      }
    }

    if (item.storedQty <= 0 || (nextMin > 0 && item.storedQty <= nextMin)) {
      triggerLowStockAlertCheck([item.id]);
    }
    return nextMin;
  }

  async toggleItemAvailability(itemId) {
    const item = this.items.find(i => i.id === itemId);
    if (!item) throw new Error('Stock item not found.');
    const nextVal = !(item.isAvailable !== false);
    const prevVal = item.isAvailable;
    item.isAvailable = nextVal;
    this.saveCache();
    this.notify();

    try {
      const nowIso = new Date().toISOString();
      const { error } = await insforge.database
        .from('stock_items')
        .update({ is_available: nextVal, updated_at: nowIso })
        .eq('id', item.id);
      if (error && !this._isOfflineOrNetworkErr(error)) throw error;

      await insforge.database.from('stock_logs').insert([{
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        action: nextVal ? 'ITEM_ACTIVATED' : 'ITEM_ARCHIVED',
        details: `${item.name} (${item.sku}) marked as ${nextVal ? 'Active' : 'Archived'}`,
        created_at: nowIso
      }]);
    } catch (e) {
      if (!this._isOfflineOrNetworkErr(e)) {
        item.isAvailable = prevVal;
        this.saveCache();
        this.notify();
        throw e;
      }
    }
    return nextVal;
  }

  async deleteItem(itemId) {
    const idx = this.items.findIndex(i => i.id === itemId);
    if (idx === -1) throw new Error('Stock item not found.');
    const [removed] = this.items.splice(idx, 1);
    this.saveCache();
    this.notify();

    try {
      const { error } = await insforge.database.from('stock_items').delete().eq('id', itemId);
      if (error && !this._isOfflineOrNetworkErr(error)) throw error;

      await insforge.database.from('stock_logs').insert([{
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        action: 'ITEM_DELETED',
        details: `Deleted stock item ${removed.name} (${removed.sku})`,
        created_at: new Date().toISOString()
      }]);
    } catch (e) {
      if (!this._isOfflineOrNetworkErr(e)) {
        this.items.splice(idx, 0, removed);
        this.saveCache();
        this.notify();
        throw e;
      }
    }
  }
}

export const stockStore = new StockStore();
