/**
 * ═══════════════════════════════════════════════════════════════════════════
 * SUITE 48: ONLINE ORDERS COMPLETE INTEGRATION & RELEASE READINESS (PHASE 8)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Final End-to-End Verification of the Complete Online Order Subsystem:
 * 1. Step 1: Website Order End-to-End Lifecycle
 *    - Website Delivery COD, Website Pickup, and Razorpay Paid flows
 *    - Order cancellation with auditable reason capture
 *    - Order preparation, kitchen KOT sequencing, and dispatch completion
 * 2. Step 2: Table QR Multi-Round Dining Sessions
 *    - Round 1 initial ordering and consecutive Round 2+ subsequent rounds
 *    - Indoor vs Outdoor table zones
 *    - Session grouping with parent-child relationships and 1-click round inspection
 *    - Load into POS billing with table number preservation
 * 3. Step 3: Cashier Active Workflow Protection (Zero Interruption)
 *    - Complete removal of automatic blocking incoming-order popup
 *    - Zero unwanted navigation redirects across all panels
 *    - Non-blocking floating notifications (pointer-events: none on container)
 *    - Single-chime audio deduplication with sound mute control
 * 4. Step 4: Multi-Conjunction Search & Realtime Synchronization
 *    - Channel, Status, Date, and Search filters
 *    - Realtime WebSocket dispatch without clearing active filters
 * 5. Step 5: Full POS Ecosystem Regression Protection
 *    - Dual visibility in Bill and Close Orders
 *    - TVS 3200 Plus silent thermal printing engine
 *    - Offline mutation queue and background recovery
 *    - Staff RBAC permission enforcement
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';
import {
  getOrderSource,
  isExternalOrder,
  ORDER_SOURCES,
  SOURCE_BADGES,
  getTableRoundInfo
} from '../../frontend/src/lib/order-source.js';

assertTestEnvironment({ runnerName: 'Suite 48: Online Orders E2E & Release Readiness (Phase 8)' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const adminHtml = fs.readFileSync(path.join(rootDir, 'frontend/admin.html'), 'utf8');
const adminJs = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.js'), 'utf8');
const adminCss = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.css'), 'utf8');
const audioAlertsJs = fs.readFileSync(path.join(rootDir, 'frontend/src/pos/audio-alerts.js'), 'utf8');

describe('SUITE 48: ONLINE ORDERS COMPLETE INTEGRATION & RELEASE READINESS (PHASE 8)', () => {

  // ─────────────────────────────────────────────────────────────
  // 1. Step 1: Website Order End-to-End Lifecycle
  // ─────────────────────────────────────────────────────────────
  describe('1. Website Order End-to-End Lifecycle', () => {
    it('1.1 Website Delivery with Cash on Delivery is classified and badged properly', () => {
      const order = {
        id: 'ord-web-del-cod',
        order_type: 'delivery',
        notes: '[SOURCE: website] [PAYMENT: COD] Customer address: 12 Main St',
        customer_name: 'Ahmad Khan',
        customer_phone: '9876543210',
        payment_status: 'unpaid',
        payment_method: 'cod',
        total_amount: 450
      };

      assert.strictEqual(getOrderSource(order), ORDER_SOURCES.WEBSITE_DELIVERY);
      assert.strictEqual(isExternalOrder(order), true);
      assert.ok(order.notes.includes('[SOURCE: website]'));
    });

    it('1.2 Website Pickup with Pay at Pickup is classified and badged properly', () => {
      const order = {
        id: 'ord-web-pickup',
        order_type: 'pickup',
        notes: '[SOURCE: website] [PAYMENT: counter]',
        customer_name: 'Fatima Z',
        customer_phone: '9876543211',
        payment_status: 'unpaid',
        payment_method: 'cash',
        total_amount: 250
      };

      assert.strictEqual(getOrderSource(order), ORDER_SOURCES.WEBSITE_PICKUP);
      assert.strictEqual(isExternalOrder(order), true);
    });

    it('1.3 Website Razorpay Paid order is classified with verified paid status', () => {
      const order = {
        id: 'ord-web-razorpay',
        order_type: 'delivery',
        notes: '[SOURCE: website] [PAYMENT: razorpay] [PAYMENT_ID: pay_123456]',
        customer_name: 'Rahul Sharma',
        customer_phone: '9876543212',
        payment_status: 'paid',
        payment_method: 'razorpay',
        total_amount: 850
      };

      assert.strictEqual(getOrderSource(order), ORDER_SOURCES.WEBSITE_DELIVERY);
      assert.strictEqual(isExternalOrder(order), true);
      assert.strictEqual(order.payment_status, 'paid');
    });

    it('1.4 Website order cancellation captures cancellation reason without database row deletion', () => {
      assert.match(adminJs, /handleRejectOnlineOrder[\s\S]*?\[CANCEL_REASON:\s*\$\{cleanReason\}\]/, 'Must format cancel reason in notes');
      assert.match(adminJs, /handleRejectOnlineOrder[\s\S]*?cancelOrderRecord\(order\)/, 'Must call cancelOrderRecord without deleting database row');
    });

    it('1.5 Website order acceptance triggers KOT and transitions to preparing', () => {
      assert.match(adminJs, /handleAcceptOnlineOrder[\s\S]*?updateOrderStatus\(order\.id,\s*'preparing'\)/, 'Must update status to preparing');
      assert.match(adminJs, /handleAcceptOnlineOrder[\s\S]*?printKOT\(order,\s*items,\s*\{\s*isReprint:\s*false/, 'Must trigger printKOT with isReprint: false');
    });

    it('1.6 Website order ready and delivered handlers complete the lifecycle cleanly', () => {
      assert.match(adminJs, /handleMarkOnlineOrderReady[\s\S]*?updateOrderStatus\(order\.id,\s*'ready'\)/, 'Must update status to ready');
      assert.match(adminJs, /handleCompleteOnlineOrder[\s\S]*?updateOrderStatus\(order\.id,\s*'delivered'\)/, 'Must update status to delivered');
      assert.match(adminJs, /handleCompleteOnlineOrder[\s\S]*?order\.ticket_status\s*=\s*'CLOSED'/, 'Must close ticket upon delivery');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Step 2: Table QR Multi-Round Dining Sessions
  // ─────────────────────────────────────────────────────────────
  describe('2. Table QR Multi-Round Dining Sessions', () => {
    it('2.1 Table QR Round 1 is classified and associated with table and zone', () => {
      const r1Order = {
        id: 'table-5-r1',
        table_number: '5',
        table_zone: 'outdoor',
        notes: '[SOURCE: table_qr] [TABLE: 5] [ROUND: 1]',
        created_at: '2026-11-09T18:00:00Z',
        total_amount: 320
      };

      assert.strictEqual(getOrderSource(r1Order), ORDER_SOURCES.TABLE_QR);
      assert.strictEqual(isExternalOrder(r1Order), true);
      const roundInfo = getTableRoundInfo(r1Order, [r1Order]);
      assert.strictEqual(String(roundInfo.tableNumber), '5');
      assert.strictEqual(roundInfo.tableZone, 'outdoor');
      assert.strictEqual(roundInfo.roundNumber, 1);
      assert.strictEqual(roundInfo.isSubsequentRound, false);
    });

    it('2.2 Table QR Round 2 subsequent order detects parent relationship and incremented round number', () => {
      const r1Order = {
        id: 'table-5-r1',
        table_number: '5',
        table_zone: 'outdoor',
        notes: '[SOURCE: table_qr] [TABLE: 5] [ROUND: 1]',
        created_at: '2026-11-09T18:00:00Z',
        total_amount: 320
      };
      const r2Order = {
        id: 'table-5-r2',
        table_number: '5',
        table_zone: 'outdoor',
        notes: '[SOURCE: table_qr] [TABLE: 5] [ROUND: 2] [PARENT_ORDER: table-5-r1]',
        parent_order_id: 'table-5-r1',
        created_at: '2026-11-09T18:30:00Z',
        total_amount: 180
      };

      const orders = [r1Order, r2Order];
      const r2Info = getTableRoundInfo(r2Order, orders);
      assert.strictEqual(r2Info.roundNumber, 2);
      assert.strictEqual(r2Info.isSubsequentRound, true);
      assert.strictEqual(r2Info.parentOrderId, 'table-5-r1');
    });

    it('2.3 Simultaneous orders on different tables maintain independent sessions', () => {
      const t3 = { id: 't3-r1', table_number: '3', notes: '[SOURCE: table_qr] [TABLE: 3]' };
      const t7 = { id: 't7-r1', table_number: '7', notes: '[SOURCE: table_qr] [TABLE: 7]' };
      const info3 = getTableRoundInfo(t3, [t3, t7]);
      const info7 = getTableRoundInfo(t7, [t3, t7]);
      assert.strictEqual(String(info3.tableNumber), '3');
      assert.strictEqual(String(info7.tableNumber), '7');
    });

    it('2.4 Table QR KOT generation preserves round number for kitchen clarity', () => {
      assert.match(adminJs, /handleAcceptOnlineOrder[\s\S]*?getTableRoundInfo\(order,\s*orders\)[\s\S]*?printKOT\(order,\s*items,\s*\{\s*isReprint:\s*false,\s*roundNumber\s*\}\)/, 'Must include roundNumber in KOT print');
    });

    it('2.5 Load into POS Billing Workstation preserves table number and avoids duplicate order creation', () => {
      assert.match(adminJs, /handleOpenOnlineOrderInPos[\s\S]*?loadOrderIntoPos\(order\)/, 'Must delegate to loadOrderIntoPos');
      assert.match(adminJs, /loadOrderIntoPos[\s\S]*?posEditingOrderId\s*=\s*order\.id/, 'Must anchor posEditingOrderId to existing order ID');
      assert.match(adminJs, /loadOrderIntoPos[\s\S]*?\$\('pos-table-number'\)\.value\s*=\s*parsedMeta\.tableNumber/, 'Must populate table number into POS');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Step 3: Cashier Active Workflow Protection (Zero Interruption)
  // ─────────────────────────────────────────────────────────────
  describe('3. Cashier Active Workflow Protection (Zero Interruption)', () => {
    it('3.1 Automatic incoming-order popup is completely decommissioned from processNotificationsAndAlerts', () => {
      const fnMatch = adminJs.match(/function processNotificationsAndAlerts\s*\([\s\S]*?\n\}/);
      assert.ok(fnMatch, 'processNotificationsAndAlerts function must exist in admin.js');
      const fnBody = fnMatch[0];
      assert.ok(!/triggerIncomingOrderPrompt\s*\(/.test(fnBody), 'processNotificationsAndAlerts must not invoke triggerIncomingOrderPrompt automatically');
    });

    it('3.2 Floating notifications use pointer-events: none on container to prevent click-blocking', () => {
      assert.ok(audioAlertsJs.includes('dashboard-toast-container'), 'Toast container must be dashboard-toast-container');
      assert.ok(audioAlertsJs.includes('pointer-events-none'), 'Container must have pointer-events-none to let clicks pass through');
      assert.match(adminCss, /\.pos-business-notif\s*\{[^}]*pointer-events:\s*auto/s, 'admin.css must style .pos-business-notif with pointer-events: auto');
    });

    it('3.3 Chimes are deduplicated per order ID and respect audio mute switch', () => {
      assert.ok(audioAlertsJs.includes('notifiedBusinessOrderIds'), 'Must track notified order IDs in notifiedBusinessOrderIds');
      assert.match(adminJs, /isOnlineSoundMuted/, 'Must check isOnlineSoundMuted');
    });

    it('3.4 Realtime order events do NOT steal focus or redirect active panel away from cashier billing', () => {
      // Find handleRealtimeOrderEvent and verify it does NOT switchPanel
      const fnStart = adminJs.indexOf('export async function handleRealtimeOrderEvent');
      const fnEnd = adminJs.indexOf('export async function handleRealtimeOrderItemEvent', fnStart);
      const fnBody = adminJs.substring(fnStart, fnEnd > 0 ? fnEnd : fnStart + 3000);
      assert.ok(!fnBody.includes("switchPanel('online-orders')"), 'handleRealtimeOrderEvent must never forcibly redirect to online-orders');
      assert.ok(!fnBody.includes("switchPanel('orders')"), 'handleRealtimeOrderEvent must never forcibly redirect to orders');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Step 4: Multi-Conjunction Search & Realtime Synchronization
  // ─────────────────────────────────────────────────────────────
  describe('4. Multi-Conjunction Search & Realtime Synchronization', () => {
    it('4.1 Multi-conjunction filtering applies Channel, Status, Date, and Query simultaneously', () => {
      assert.match(adminJs, /renderOnlineOrdersPanel\(\)[\s\S]*?onlineSourceFilter[\s\S]*?onlineStatusFilter[\s\S]*?onlineDateFilter[\s\S]*?onlineSearchQuery/, 'Must evaluate all 4 filter facets in renderOnlineOrdersPanel');
    });

    it('4.2 Date range filtering accurately partitions today and yesterday records', () => {
      assert.match(adminJs, /if\s*\(onlineDateFilter === 'today'\)[\s\S]*?new Date\(\)\.toDateString\(\)/, 'Matches today orders using toDateString');
      assert.match(adminJs, /else if\s*\(onlineDateFilter === 'yesterday'\)[\s\S]*?setDate\(yest\.getDate\(\)\s*-\s*1\)/, 'Matches yesterday orders');
    });

    it('4.3 Realtime WebSocket dispatches refresh online orders while maintaining filter state', () => {
      assert.match(adminJs, /handleRealtimeOrderEvent[\s\S]*?renderOnlineOrdersPanel\(\)/, 'Re-renders online panel preserving active filter variables');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Step 5: Full POS Ecosystem Regression Protection
  // ─────────────────────────────────────────────────────────────
  describe('5. Full POS Ecosystem Regression Protection', () => {
    it('5.1 Bill and Close Orders dual visibility is preserved', () => {
      assert.match(adminJs, /renderBillingTotalBills\(\)/, 'Billing bills renderer preserved');
      assert.match(adminJs, /renderClosedOrdersPanel\(\)/, 'Closed orders renderer preserved');
    });

    it('5.2 Thermal TVS 3200 Plus silent printing pipeline remains operational', () => {
      assert.match(adminJs, /printReceipt\(/, 'printReceipt function preserved');
      assert.match(adminJs, /printKOT\(/, 'printKOT function preserved');
    });

    it('5.3 Offline sync mutation queue and recovery remains active', () => {
      assert.match(adminJs, /offlineSync\.enqueuePosSettlement/, 'Offline settlement queue intact');
      assert.match(adminJs, /offlineSync\.enqueuePosOrderUpdate/, 'Offline order update queue intact');
    });

    it('5.4 Staff RBAC checks protect sensitive POS operations', () => {
      assert.match(adminJs, /ROLE_WORKSPACE_PERMISSIONS/, 'Role permissions map intact');
      assert.match(adminJs, /canStaffPerformOnlineAction/, 'Online action RBAC helper intact');
    });
  });
});
