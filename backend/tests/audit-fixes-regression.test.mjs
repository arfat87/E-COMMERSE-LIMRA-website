/**
 * Regression test suite for the 4-batch audit fixes (Batches 1-4).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';
import { getItemLots } from '../../frontend/src/stock/stock-engine.js';
import uploadHandler from '../api/upload.js';
import dbHandler from '../api/db.js';
import ordersHandler from '../api/orders.js';
import authHandler from '../api/auth.js';
import { supabase } from '../api/lib/supabase.js';

assertTestEnvironment({ runnerName: 'Audit Fixes Regression Suite' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

function createMockReqRes({ method = 'GET', url = '/', headers = {}, body = {}, query = {}, user = null, role = null, ip = '10.20.30.40' } = {}) {
  const req = {
    method,
    url,
    headers: { ...headers },
    body,
    query,
    user,
    role,
    socket: { remoteAddress: ip }
  };
  const resData = { statusCode: 200, headers: {}, body: null };
  const res = {
    status(code) { resData.statusCode = code; return this; },
    setHeader(k, v) { resData.headers[k.toLowerCase()] = v; return this; },
    json(data) { resData.body = data; return this; },
    send(data) { resData.body = data; return this; },
    end(data) { if (data && !resData.body) resData.body = data; return this; }
  };
  return { req, res, resData };
}

describe('Audit Fixes Regression Suite (Batches 1-4)', () => {
  it('1. stock-engine getItemLots computes non-zero deficitVariance on deficit recovery at new rate', () => {
    const item = { sku: 'RICE1', cost: 40, storedQty: 7 };
    const ins = [
      { id: 'in-1', sku: 'RICE1', date: '2026-10-01', qty: 2, costPrice: 40, createdAt: '2026-10-01T08:00:00Z' },
      { id: 'in-2', sku: 'RICE1', date: '2026-10-03', qty: 10, costPrice: 55, createdAt: '2026-10-03T08:00:00Z' }
    ];
    const outs = [
      { id: 'out-1', sku: 'RICE1', date: '2026-10-02', qty: 5, createdAt: '2026-10-02T10:00:00Z' }
    ];
    const res = getItemLots({ items: [item], ins, outs }, 'RICE1');
    const recoveryEv = res.timeline.find(e => e.id === 'in-2');
    assert.ok(recoveryEv, 'Recovery IN event should exist in timeline');
    assert.equal(recoveryEv.deficitCoveredQty, 3, 'Should settle 3 units of deficit');
    assert.equal(recoveryEv.deficitVariance, 45, 'Deficit variance should be 3 * (55 - 40) = 45, not 0');
  });

  it('2. /api/upload-image rejects unauthenticated requests with 401', async () => {
    const { req, res, resData } = createMockReqRes({
      method: 'POST',
      body: { image: 'data:image/webp;base64,AAAA', filename: 'test' }
    });
    await uploadHandler(req, res);
    assert.equal(resData.statusCode, 401);
    assert.equal(resData.body.success, false);
  });

  it('3. /api/db blocks kitchen POST REST fallback on payment_history with 403', async () => {
    const { req, res, resData } = createMockReqRes({
      method: 'POST',
      query: { table: 'payment_history' },
      body: { data: { order_id: 'o1', new_status: 'paid' } },
      user: { id: 'kitchen-1', email: 'chef@limra.local' },
      role: 'kitchen'
    });
    await dbHandler(req, res);
    assert.equal(resData.statusCode, 403);
    assert.match(resData.body.error.message, /Kitchen staff cannot create or delete/i);
  });

  it('4. PATCH /api/orders does NOT fall through to non-atomic update when settle_order_atomic errors', async () => {
    const origFrom = supabase.from;
    const origRpc = supabase.rpc;
    let directUpdateCalled = false;

    try {
      supabase.from = (tbl) => {
        if (tbl === 'orders') {
          return {
            select: () => ({
              eq: () => ({
                limit: async () => ({
                  data: [{ id: '11111111-1111-4111-8111-111111111111', order_number: 101, ticket_status: 'BILLED', payment_status: 'unpaid', status: 'confirmed' }],
                  error: null
                })
              })
            }),
            update: () => {
              directUpdateCalled = true;
              return { eq: () => ({ neq: () => ({ select: async () => ({ data: [], error: null }) }) }) };
            }
          };
        }
        return origFrom.call(supabase, tbl);
      };
      supabase.rpc = async (fn) => {
        if (fn === 'settle_order_atomic') {
          return { data: null, error: new Error('DB_DEADLOCK_ERROR') };
        }
        return origRpc.call(supabase, fn);
      };

      const { req, res, resData } = createMockReqRes({
        method: 'PATCH',
        user: { id: 'cashier-1', email: 'cashier@limra.local' },
        role: 'cashier',
        body: { id: '11111111-1111-4111-8111-111111111111', payment_status: 'paid', ticket_status: 'CLOSED', payment_method: 'cash' }
      });
      await ordersHandler(req, res);
      assert.equal(resData.statusCode, 500);
      assert.equal(resData.body.code, 'SETTLEMENT_FAILED');
      assert.equal(directUpdateCalled, false, 'Must NOT fall through to non-atomic orders.update');
    } finally {
      supabase.from = origFrom;
      supabase.rpc = origRpc;
    }
  });

  it('5. /api/auth verify-otp enforces IP rate limit (429 after threshold)', async () => {
    const origFrom = supabase.from;
    try {
      supabase.from = () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null })
          })
        })
      });

      let lastRes = null;
      for (let i = 0; i < 16; i++) {
        const { req, res, resData } = createMockReqRes({
          method: 'POST',
          ip: '203.0.113.99',
          body: { action: 'verify-otp', phone: '9876543210', otp: '123456' }
        });
        await authHandler(req, res);
        lastRes = resData;
      }
      assert.equal(lastRes.statusCode, 429);
      assert.match(lastRes.body.message, /Too many verification attempts/i);
    } finally {
      supabase.from = origFrom;
    }
  });

  it('6. Static & structural invariants for Batch 2-4 fixes', () => {
    const adminJs = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.js'), 'utf8');
    const serverJs = fs.readFileSync(path.join(rootDir, 'backend/server.js'), 'utf8');
    const ordersJs = fs.readFileSync(path.join(rootDir, 'backend/api/orders.js'), 'utf8');
    const createOrderJs = fs.readFileSync(path.join(rootDir, 'backend/api/create-order.js'), 'utf8');
    const stockDataJs = fs.readFileSync(path.join(rootDir, 'frontend/src/stock/stock-data.js'), 'utf8');
    const offlineSyncJs = fs.readFileSync(path.join(rootDir, 'frontend/src/lib/offline-sync.js'), 'utf8');

    assert.ok(!adminJs.includes('.uploadAuto('), 'admin.js must not call non-existent .uploadAuto()');
    assert.ok(!adminJs.includes('class="closed-action-btn edit closed-edit-btn" data-id="${o.id}" onclick='), 'closed-edit-btn must not be double-bound with inline onclick');
    assert.ok(!serverJs.includes('print-silent.js?t='), 'server.js must not cache-bust print-silent.js');
    assert.ok(ordersJs.includes('cData.max_uses'), 'orders.js must enforce coupon max_uses');
    assert.ok(createOrderJs.includes('cData.max_uses'), 'create-order.js must enforce coupon max_uses');
    assert.ok(!stockDataJs.includes('item_sku, action, change_qty'), 'stock-data.js must only select valid stock_logs columns');
    assert.ok(!offlineSyncJs.includes('cloudOrder.ticket_status === job.payload.updateData.ticket_status'), 'offline-sync ORDER_UPDATE must not skip edits when ticket_status is unchanged');
  });
});
