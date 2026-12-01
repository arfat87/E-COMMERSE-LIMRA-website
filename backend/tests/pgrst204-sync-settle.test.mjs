import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

// Minimal browser globals for importing offline-sync.js in Node
const memStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
  clear: () => memStorage.clear()
};
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true },
  writable: true,
  configurable: true
});
globalThis.window = {
  addEventListener: () => {},
  dispatchEvent: () => {},
  CustomEvent: class {}
};

const {
  offlineSync,
  QUEUE_KEYS,
  POS_MUTATION_TYPES,
  isMissingColumnError,
  isOrderStatusConstraintError,
  stripExtendedOrderColumns,
  stripExtendedOrderItemRows
} = await import('../../frontend/src/lib/offline-sync.js');

const { supabase } = await import('../../frontend/src/lib/supabase.js');

describe('PGRST204 Fallback, Sync-Before-Settle & Offline Queue Recovery', () => {
  it('1. Attaches window.supabase and window.insforge when window exists', () => {
    assert.equal(globalThis.window.supabase, supabase);
    assert.equal(globalThis.window.insforge, supabase);
  });

  it('2. isMissingColumnError matches both Postgres 42703 and PostgREST PGRST204 schema cache errors', () => {
    assert.equal(
      isMissingColumnError({ code: 'PGRST204', message: "Could not find the 'payment_breakdown' column of 'orders' in the schema cache" }),
      true
    );
    assert.equal(
      isMissingColumnError({ code: '42703', message: 'column orders.payment_breakdown does not exist' }),
      true
    );
    assert.equal(
      isMissingColumnError({ code: 'P0001', message: 'ORDER_NOT_FOUND: Order 123 does not exist' }),
      false
    );
    assert.equal(isMissingColumnError({ code: '42501', message: 'permission denied for table orders' }), false);
  });

  it('3. stripExtendedOrderColumns and stripExtendedOrderItemRows remove unmigrated fields cleanly', () => {
    const cleanOrd = stripExtendedOrderColumns({
      id: 'ord-1',
      total_amount: 450,
      payment_breakdown: [{ method: 'cash', amount: 450 }],
      tax_breakdown: [],
      store_id: 'store-1',
      cashier_name: 'Salim'
    });
    assert.equal(cleanOrd.total_amount, 450);
    assert.equal('payment_breakdown' in cleanOrd, false);
    assert.equal('tax_breakdown' in cleanOrd, false);
    assert.equal('store_id' in cleanOrd, false);
    assert.equal('cashier_name' in cleanOrd, false);

    const cleanItems = stripExtendedOrderItemRows([
      { order_id: 'ord-1', item_name: 'Biryani', quantity: 1, unit_price: 250, item_uuid: 'u1', variant_id: 'v1', modifier_selections: [] }
    ]);
    assert.equal(cleanItems[0].item_name, 'Biryani');
    assert.equal('item_uuid' in cleanItems[0], false);
    assert.equal('variant_id' in cleanItems[0], false);
    assert.equal('modifier_selections' in cleanItems[0], false);
  });

  it('4. hydrateFromIndexedDB resets PGRST204-failed ADMIN_MUTATIONS jobs back to pending', async () => {
    memStorage.clear();
    const stuckQueue = [
      {
        id: 'job-1',
        type: POS_MUTATION_TYPES.ORDER_CREATE,
        status: 'failed',
        attempts: 1,
        error: "Could not find the 'payment_breakdown' column of 'orders' in the schema cache",
        payload: { order: { id: 'local-1', order_number: 99 }, items: [] },
        createdAt: new Date().toISOString()
      }
    ];
    localStorage.setItem(QUEUE_KEYS.ADMIN_MUTATIONS, JSON.stringify(stuckQueue));

    const res = await offlineSync.hydrateFromIndexedDB();
    assert.equal(res.resetOrphansCount, 1);

    const updated = JSON.parse(localStorage.getItem(QUEUE_KEYS.ADMIN_MUTATIONS));
    assert.equal(updated[0].status, 'pending');
    assert.equal(updated[0].attempts, 0);
    assert.equal(updated[0].error, null);
  });

  it('5. syncAdminMutations recovers from PGRST204 on ORDER_CREATE and syncs baseline row to Supabase', async () => {
    memStorage.clear();
    const serverUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const localUuid = '11111111-2222-4333-8444-555555555555';

    let ordersInsertPayloads = [];
    let itemsInsertPayloads = [];

    const mockDb = {
      from(table) {
        if (table === 'orders') {
          return {
            select() {
              return {
                eq() {
                  return {
                    maybeSingle: async () => ({ data: null, error: null })
                  };
                }
              };
            },
            insert(rows) {
              const row = rows[0];
              ordersInsertPayloads.push(row);
              return {
                select() {
                  return {
                    single: async () => {
                      if ('payment_breakdown' in row || 'tax_breakdown' in row || 'store_id' in row) {
                        return {
                          data: null,
                          error: { code: 'PGRST204', message: "Could not find the 'payment_breakdown' column of 'orders' in the schema cache" }
                        };
                      }
                      return { data: { ...row, id: row.id || serverUuid }, error: null };
                    }
                  };
                }
              };
            }
          };
        }
        if (table === 'order_items') {
          return {
            insert: async (rows) => {
              itemsInsertPayloads.push(rows);
              if (rows.some(r => 'item_uuid' in r)) {
                return { error: { code: 'PGRST204', message: "Could not find the 'item_uuid' column of 'order_items' in the schema cache" } };
              }
              return { data: rows, error: null };
            }
          };
        }
        return {};
      }
    };

    const prevInsforge = globalThis.window.insforge;
    globalThis.window.insforge = { database: mockDb };

    try {
      offlineSync.enqueuePosOrderCreate({
        orderData: {
          id: localUuid,
          order_number: 88,
          customer_name: 'Table 3',
          customer_phone: '9999999999',
          order_type: 'table',
          table_number: 3,
          total_amount: 320,
          payment_method: 'cash',
          payment_breakdown: [{ method: 'cash', amount: 320 }],
          tax_breakdown: [],
          store_id: 's-1',
          status: 'confirmed',
          payment_status: 'unpaid',
          ticket_status: 'BILLED',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        },
        items: [{
          order_id: localUuid,
          item_name: 'Chicken Biryani',
          quantity: 1,
          unit_price: 320,
          line_total: 320,
          item_uuid: 'u-1',
          variant_id: null,
          modifier_selections: []
        }],
        idempotencyKey: 'pos_create_' + localUuid
      });

      const syncRes = await offlineSync.syncAdminMutations();
      assert.equal(syncRes.synced, 1);
      assert.equal(ordersInsertPayloads.length, 2);
      assert.equal('payment_breakdown' in ordersInsertPayloads[1], false);
      assert.equal(ordersInsertPayloads[1].id, localUuid);
      assert.equal(itemsInsertPayloads.length, 2);
      assert.equal('item_uuid' in itemsInsertPayloads[1][0], false);
    } finally {
      globalThis.window.insforge = prevInsforge;
    }
  });

  it('6. admin.js implements ensureOrderPersistedInCloud and sync-before-settle in settleBill & createFinalBillForTableSession', () => {
    const adminSrc = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'admin.js'), 'utf8');
    assert.match(adminSrc, /async function ensureOrderPersistedInCloud\(/);
    assert.match(adminSrc, /if \(bill\._isOfflineQueued \|\| String\(bill\.id \|\| ''\)\.startsWith\('offline-'\)\)/);
    assert.match(adminSrc, /if \(order\._isOfflineQueued \|\| String\(order\.id \|\| ''\)\.startsWith\('offline-'\)\)/);
    assert.match(adminSrc, /rpcError && String\(rpcError\.message \|\| ''\)\.includes\('ORDER_NOT_FOUND'\)/);
    assert.match(adminSrc, /isMissingColumnError\(insertRes\.error\)/);
    assert.match(adminSrc, /isOrderStatusConstraintError\(insertRes\.error\)/);
  });

  it('7. syncAdminMutations falls back to status=confirmed + ticket_status=HOLD when orders_status_check (23514) rejects status=hold', async () => {
    memStorage.clear();
    assert.equal(isOrderStatusConstraintError({ code: '23514', message: 'new row violates check constraint "orders_status_check"' }), true);
    assert.equal(isOrderStatusConstraintError({ code: '42501', message: 'forbidden' }), false);

    const holdUuid = '22222222-3333-4444-8555-666666666666';
    const seenStatuses = [];

    const mockDb = {
      from(table) {
        if (table === 'orders') {
          return {
            select() {
              return { eq() { return { maybeSingle: async () => ({ data: null, error: null }) }; } };
            },
            insert(rows) {
              const row = rows[0];
              seenStatuses.push(`${row.status}|${row.ticket_status}`);
              return {
                select() {
                  return {
                    single: async () => {
                      if ('payment_breakdown' in row) {
                        return { data: null, error: { code: 'PGRST204', message: "Could not find the 'payment_breakdown' column of 'orders' in the schema cache" } };
                      }
                      if (row.status === 'hold') {
                        return { data: null, error: { code: '23514', message: 'new row for relation "orders" violates check constraint "orders_status_check"' } };
                      }
                      return { data: { ...row, id: row.id || holdUuid }, error: null };
                    }
                  };
                }
              };
            }
          };
        }
        if (table === 'order_items') {
          return { insert: async (rows) => ({ data: rows, error: null }) };
        }
        return {};
      }
    };

    const prevInsforge = globalThis.window.insforge;
    globalThis.window.insforge = { database: mockDb };
    try {
      offlineSync.enqueuePosOrderCreate({
        orderData: {
          id: holdUuid,
          order_number: 91,
          customer_name: 'Table 5',
          customer_phone: '9999999999',
          order_type: 'table',
          table_number: 5,
          total_amount: 180,
          payment_method: 'cash',
          payment_breakdown: [{ method: 'cash', amount: 180 }],
          status: 'hold',
          payment_status: 'unpaid',
          ticket_status: 'HOLD',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        },
        items: [{ order_id: holdUuid, item_name: 'Roti', quantity: 2, unit_price: 20, line_total: 40 }],
        idempotencyKey: 'pos_create_' + holdUuid
      });

      const res = await offlineSync.syncAdminMutations();
      assert.equal(res.synced, 1);
      assert.deepEqual(seenStatuses, ['hold|HOLD', 'hold|HOLD', 'confirmed|HOLD']);
    } finally {
      globalThis.window.insforge = prevInsforge;
    }
  });
});
