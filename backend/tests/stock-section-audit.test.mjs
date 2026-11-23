/**
 * Regression & Feature Test Suite for the Stock Section Deep Audit:
 * 1. StockStore cache hydration (storedQty preserved across reload/offline)
 * 2. StockStore recordIn (conditional updateMasterCost, p_date, DB fallback & error surfacing)
 * 3. StockStore recordOut (unclamped negative stock when allowNegative=true, DB fallback)
 * 4. StockStore deleteEntry (unclamped IN reversal, DB fallback & rollback on DB rejection)
 * 5. StockStore saveItem (unique SKU, immutable SKU on edit, salePrice preservation, balanced FIFO qty reconciliation)
 * 6. StockStore toggleItemAvailability & deleteItem
 * 7. stock-ui.js modal/tab behavior & XSS/listener/PDF/Daily/Reports invariants
 * 8. database/schema.sql & migration SQL RPC signature & security verification
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';
import { computePeriod, getWeekInfo } from '../../frontend/src/stock/stock-engine.js';

// Set up mock localStorage before importing stockStore
const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear()
};

const { insforge } = await import('../../frontend/src/lib/insforge.js');
const { stockStore } = await import('../../frontend/src/stock/stock-data.js');

assertTestEnvironment({ runnerName: 'Stock Section Deep Audit Suite' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

describe('Stock Section Deep Audit — Data Layer (stock-data.js)', () => {
  let origRpc;
  let origFrom;
  let origDbFrom;

  beforeEach(() => {
    memStorage.clear();
    origRpc = insforge.rpc;
    origFrom = insforge.from;
    origDbFrom = insforge.database.from;
    stockStore.items = [];
    stockStore.ins = [];
    stockStore.outs = [];
    stockStore.logs = [];
  });

  afterEach(() => {
    insforge.rpc = origRpc;
    insforge.from = origFrom;
    insforge.database.from = origDbFrom;
  });

  it('1. loadCache preserves storedQty on cached items without resetting to 0', () => {
    stockStore.items = [
      { id: 'stk_1', sku: 'J001', name: 'Basmati Rice', category: 'Bhusimal & Spices', unit: 'kg', min: 5, cost: 90, salePrice: 120, supplier: 'Royal', storedQty: 24.5, isAvailable: true }
    ];
    stockStore.saveCache();

    stockStore.items = [];
    stockStore.loadCache();

    assert.equal(stockStore.items.length, 1);
    assert.equal(stockStore.items[0].storedQty, 24.5);
    assert.equal(stockStore.items[0].salePrice, 120);
  });

  it('2. recordIn respects updateMasterCost=false, passes p_date, and updates fallback qty', async () => {
    const rpcCalls = [];
    insforge.rpc = async (fn, params) => {
      rpcCalls.push({ fn, params });
      return { data: { success: true }, error: null };
    };

    stockStore.items = [
      { id: 'stk_rice', sku: 'R1', name: 'Rice', category: 'Bhusimal & Spices', unit: 'kg', min: 5, cost: 80, salePrice: 0, supplier: 'OrigSup', storedQty: 10, isAvailable: true }
    ];

    await stockStore.recordIn({
      sku: 'R1',
      date: '2026-10-05',
      qty: 5,
      costPrice: 110,
      supplier: 'TempSup',
      notes: 'Backdated batch',
      updateMasterCost: false
    });

    assert.equal(stockStore.items[0].storedQty, 15);
    assert.equal(stockStore.items[0].cost, 80, 'Master cost must NOT be overwritten when updateMasterCost=false');
    assert.equal(stockStore.items[0].supplier, 'OrigSup', 'Master supplier must NOT be overwritten when updateMasterCost=false');
    assert.equal(rpcCalls[0].fn, 'record_stock_in');
    assert.equal(rpcCalls[0].params.p_date, '2026-10-05');
    assert.equal(rpcCalls[0].params.p_update_master_cost, false);
  });

  it('3. recordOut does not clamp negative storedQty when allowNegative=true (prevents phantom opening stock)', async () => {
    const updatedRows = [];
    insforge.rpc = async () => ({ data: null, error: new Error('RPC missing') });
    insforge.database.from = (tbl) => ({
      insert: async () => ({ data: [], error: null }),
      update: (payload) => ({
        eq: async () => {
          if (tbl === 'stock_items') updatedRows.push(payload);
          return { data: [], error: null };
        }
      })
    });

    stockStore.items = [
      { id: 'stk_oil', sku: 'OIL', name: 'Oil', category: 'Bhusimal & Spices', unit: 'L', min: 2, cost: 150, salePrice: 0, supplier: '', storedQty: 2, isAvailable: true }
    ];

    await stockStore.recordOut({
      sku: 'OIL',
      date: '2026-10-02',
      qty: 5,
      reason: 'Kitchen Prep',
      allowNegative: true
    });

    assert.equal(stockStore.items[0].storedQty, -3, 'storedQty must be -3, not clamped to 0');
    assert.equal(updatedRows[0].qty, -3, 'DB fallback must persist -3 to stock_items.qty');

    const wk = getWeekInfo(new Date(2026, 9, 2));
    const period = computePeriod(stockStore.getData(), wk.start, wk.end);
    assert.equal(period.rows[0].openQty, 2, 'Opening balance must remain 2, without phantom +3');
    assert.equal(period.rows[0].closeQty, -3, 'Closing balance must reflect -3 negative stock');
    assert.equal(period.rows[0].hasDiscrepancy, false);
  });

  it('4. deleteEntry does not clamp IN reversal and rolls back on non-network DB error', async () => {
    insforge.rpc = async () => ({ data: null, error: new Error('RPC unavailable') });
    insforge.database.from = () => ({
      delete: () => ({
        eq: async () => ({ error: new Error('RLS permission denied') })
      })
    });

    stockStore.items = [
      { id: 'stk_1', sku: 'S1', name: 'Sugar', category: 'Bhusimal & Spices', unit: 'kg', min: 1, cost: 45, storedQty: 10 }
    ];
    stockStore.ins = [
      { id: 'in_1', sku: 'S1', date: '2026-10-01', qty: 4, costPrice: 45 }
    ];

    await assert.rejects(
      () => stockStore.deleteEntry('IN', 'in_1'),
      /RLS permission denied/
    );
    assert.equal(stockStore.ins.length, 1, 'Entry must be rolled back on DB error');
    assert.equal(stockStore.items[0].storedQty, 10, 'storedQty must be rolled back on DB error');
  });

  it('5. saveItem enforces unique SKU, locks SKU on edit, preserves salePrice, and reconciles qty cleanly', async () => {
    insforge.rpc = async () => ({ data: { success: true }, error: null });
    const dbUpdates = [];
    insforge.database.from = () => ({
      insert: async () => ({ error: null }),
      update: (payload) => ({
        eq: async () => { dbUpdates.push(payload); return { error: null }; }
      })
    });

    stockStore.items = [
      { id: 'stk_1', sku: 'J001', name: 'Paneer', category: 'Dairy Items', unit: 'kg', min: 2, cost: 300, salePrice: 420, supplier: 'Amul', storedQty: 10, isAvailable: true },
      { id: 'stk_2', sku: 'J002', name: 'Milk', category: 'Dairy Items', unit: 'L', min: 5, cost: 60, salePrice: 0, supplier: 'Amul', storedQty: 5, isAvailable: true }
    ];
    stockStore.ins = [
      { id: 'in_init', sku: 'J001', date: '2026-10-01', qty: 10, costPrice: 300, createdAt: '2026-10-01T08:00:00Z' }
    ];

    // Duplicate SKU rejected on create
    await assert.rejects(
      () => stockStore.saveItem({ sku: 'j001', name: 'Dup Item', cost: 50, storedQty: 1 }),
      /already used/i
    );

    // Edit existing item: change storedQty from 10 to 14 (should record balanced +4 IN), omit salePrice
    await stockStore.saveItem({
      id: 'stk_1',
      sku: 'CHANGED_SKU_IGNORED',
      name: 'Fresh Paneer',
      category: 'Dairy Items',
      unit: 'kg',
      cost: 300,
      min: 3,
      storedQty: 14,
      supplier: 'Amul'
    });

    assert.equal(stockStore.items[0].sku, 'J001', 'Existing SKU must remain locked');
    assert.equal(stockStore.items[0].salePrice, 420, 'salePrice must be preserved when omitted');
    assert.equal(stockStore.items[0].storedQty, 14);
    assert.equal(stockStore.ins.length, 2, 'Should record +4 IN adjustment entry');
    assert.equal(stockStore.ins[0].qty, 4);

    const wk = getWeekInfo(new Date());
    const period = computePeriod(stockStore.getData(), wk.start, wk.end);
    const paneerRow = period.rows.find(r => r.sku === 'J001');
    assert.equal(paneerRow.hasDiscrepancy, false);
    assert.equal(paneerRow.closeQty, 14);
  });

  it('6. toggleItemAvailability & deleteItem update state and DB cleanly', async () => {
    const dbCalls = [];
    insforge.database.from = (tbl) => ({
      update: (p) => ({
        eq: async (col, val) => { dbCalls.push({ op: 'update', tbl, p, val }); return { error: null }; }
      }),
      delete: () => ({
        eq: async (col, val) => { dbCalls.push({ op: 'delete', tbl, val }); return { error: null }; }
      }),
      insert: async (rows) => { dbCalls.push({ op: 'insert', tbl, rows }); return { error: null }; }
    });

    stockStore.items = [
      { id: 'stk_9', sku: 'J009', name: 'Test Herb', category: 'Other', unit: 'kg', min: 1, cost: 100, storedQty: 2, isAvailable: true }
    ];

    const afterToggle = await stockStore.toggleItemAvailability('stk_9');
    assert.equal(afterToggle, false);
    assert.equal(stockStore.items[0].isAvailable, false);

    await stockStore.deleteItem('stk_9');
    assert.equal(stockStore.items.length, 0);
    assert.ok(dbCalls.some(c => c.op === 'delete' && c.tbl === 'stock_items' && c.val === 'stk_9'));
  });
});

describe('Stock Section Deep Audit — UI, Schema & Security Invariants', () => {
  it('7. stock-ui.js fixes hidden required cost input, XSS escaping, listener leak, PDF export, aging & audit log', () => {
    const uiJs = fs.readFileSync(path.join(rootDir, 'frontend/src/stock/stock-ui.js'), 'utf8');

    assert.ok(uiJs.includes('function escapeHtml('), 'stock-ui.js must define escapeHtml');
    assert.ok(uiJs.includes('costInput.required = (curMode === \'IN\')'), 'updateModalState must toggle costInput.required');
    assert.ok(uiJs.includes('costInput.disabled = (curMode !== \'IN\')'), 'updateModalState must toggle costInput.disabled');
    assert.ok(!uiJs.includes('document.addEventListener(\'click\', () => {\n    if (moreMenuOpen)'), 'Must not leak once:true document listener inside bindEvents()');
    assert.ok(!uiJs.includes('window.print()'), 'PDF export must not use raw window.print()');
    assert.ok(uiJs.includes('window.jspdf'), 'PDF export must use window.jspdf');
    assert.ok(uiJs.includes('renderActiveTabOnly()'), 'Search input must update #stk-tab-container without losing cursor');
    assert.ok(uiJs.includes('FIFO Stock Aging Report'), 'Reports tab must render Stock Aging Report');
    assert.ok(uiJs.includes('System Stock Activity &amp; Audit Log'), 'Reports tab must render stock_logs Activity & Audit Log');
    assert.ok(uiJs.includes('getAllCategories('), 'UI must dynamically include Other and custom categories');
    assert.ok(uiJs.includes('parseEntryDate(selectedDailyDate)'), 'Daily Log must compute movements for any selectedDailyDate');
  });

  it('8. database/schema.sql and migration align stock RPCs to TEXT IDs, p_date, reverse_stock_entry, and revoke anon', () => {
    const schemaSql = fs.readFileSync(path.join(rootDir, 'database/schema.sql'), 'utf8');
    const migSql = fs.readFileSync(path.join(rootDir, 'database/migrations/20261103050000_stock_rpc_text_and_date_fix.sql'), 'utf8');

    for (const sql of [schemaSql, migSql]) {
      assert.match(sql, /CREATE OR REPLACE FUNCTION public\.record_stock_in\(\s*p_item_id text/i);
      assert.match(sql, /CREATE OR REPLACE FUNCTION public\.record_stock_out\(\s*p_item_id text/i);
      assert.match(sql, /CREATE OR REPLACE FUNCTION public\.reverse_stock_entry\(\s*p_type text,\s*p_entry_id text/i);
      assert.ok(sql.includes('p_date text DEFAULT NULL'), 'Stock RPCs must accept optional p_date');
      assert.ok(sql.includes('REVOKE EXECUTE ON FUNCTION public.record_stock_in(text,'), 'Anon execute must be revoked on record_stock_in');
      assert.ok(sql.includes('REVOKE EXECUTE ON FUNCTION public.record_stock_out(text,'), 'Anon execute must be revoked on record_stock_out');
      assert.ok(sql.includes('REVOKE EXECUTE ON FUNCTION public.reverse_stock_entry(text, text, text) FROM anon'), 'Anon execute must be revoked on reverse_stock_entry');
    }
  });
});
