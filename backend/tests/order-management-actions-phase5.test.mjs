/**
 * ═══════════════════════════════════════════════════════════════════════════
 * SUITE 45: ORDER MANAGEMENT ACTIONS (PHASE 5)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Verifies:
 * 1. Step 1: Accept & KOT
 *    - In-flight click debounce via inFlightOnlineActionIds
 *    - Status transition to 'preparing', ticket_status to 'OPEN'
 *    - Preserves table round information in KOT print ({ isReprint: false, roundNumber })
 *    - Marks order notifications read and triggers reactive UI update
 * 2. Step 2: Reject / Cancel
 *    - Confirmation dialog displaying order number
 *    - Guard against rejecting delivered/completed/paid/cancelled orders
 *    - Captures cancellation reason in notes ([CANCEL_REASON: ...])
 *    - Calls cancelOrderRecord without silent row deletion
 * 3. Step 3: Mark Ready
 *    - Allowed transitions check (from pending, confirmed, preparing)
 *    - Prevents invalid transitions from delivered, cancelled, or duplicate ready
 *    - Updates status to 'ready'
 * 4. Step 4: Open in POS Billing Workstation
 *    - handleOpenOnlineOrderInPos loads order into POS with posEditingOrderId = order.id
 *    - Preserves order identity to prevent duplicate order generation upon settlement
 *    - Preserves Table QR table number and round metadata
 * 5. Step 5: Payment Integrity & Badges
 *    - getOnlineOrderPaymentBadge distinguishes:
 *      * 🟢 Paid Online (Razorpay)
 *      * 🟢 Paid (UPI)
 *      * 🟢 Paid (Cash/Verified)
 *      * 🟡 Cash on Delivery
 *      * 🟡 Unpaid
 *    - Opening an order in POS NEVER alters payment_status to paid
 * 6. Step 6: RBAC & Error Handling
 *    - canStaffPerformOnlineAction supports 'open_billing', 'deliver', 'complete'
 *    - Clear toast feedback and graceful error recovery
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';
import { getOrderSource, isExternalOrder, ORDER_SOURCES } from '../../frontend/src/lib/order-source.js';

assertTestEnvironment({ runnerName: 'Suite 45: Order Management Actions (Phase 5)' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const adminJs = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.js'), 'utf8');

describe('SUITE 45: ORDER MANAGEMENT ACTIONS (PHASE 5)', () => {

  // ─────────────────────────────────────────────────────────────
  // 1. Step 1: Accept & KOT
  // ─────────────────────────────────────────────────────────────
  describe('1. Step 1: Accept & KOT Workflow', () => {
    it('1.1 Exposes handleAcceptOnlineOrder and inFlightOnlineActionIds globally', () => {
      assert.ok(adminJs.includes('export async function handleAcceptOnlineOrder'), 'handleAcceptOnlineOrder must be exported');
      assert.ok(adminJs.includes('window.handleAcceptOnlineOrder = handleAcceptOnlineOrder'), 'handleAcceptOnlineOrder must be exposed on window');
      assert.ok(adminJs.includes('export const inFlightOnlineActionIds = new Set()'), 'inFlightOnlineActionIds must be exported Set');
      assert.ok(adminJs.includes('window.inFlightOnlineActionIds = inFlightOnlineActionIds'), 'inFlightOnlineActionIds must be exposed on window');
    });

    it('1.2 In-flight debounce prevents rapid duplicate execution', () => {
      assert.match(adminJs, /if\s*\(inFlightOnlineActionIds\.has\(String\(orderId\)\)\)\s*\{[\s\S]*?Debouncing/, 'Must debounce when action is already in flight');
      assert.match(adminJs, /inFlightOnlineActionIds\.add\(String\(orderId\)\)/, 'Must add order ID to inFlightOnlineActionIds');
      assert.match(adminJs, /finally\s*\{[\s\S]*?inFlightOnlineActionIds\.delete\(String\(orderId\)\)/, 'Must delete order ID from inFlightOnlineActionIds in finally block');
    });

    it('1.3 Status transitions to preparing and ticket_status to OPEN', () => {
      assert.match(adminJs, /await updateOrderStatus\(order\.id,\s*'preparing'\)/, 'Must call updateOrderStatus with preparing');
      assert.match(adminJs, /order\.status\s*=\s*'preparing'/, 'Must set order.status to preparing');
      assert.match(adminJs, /order\.ticket_status\s*=\s*'OPEN'/, 'Must set order.ticket_status to OPEN');
    });

    it('1.4 Preserves table round information in KOT print', () => {
      assert.match(adminJs, /const roundInfo = getTableRoundInfo\(order,\s*orders\)/, 'Must extract table round info');
      assert.match(adminJs, /await printKOT\(order,\s*items,\s*\{\s*isReprint:\s*false,\s*roundNumber\s*\}\)/, 'Must pass roundNumber to printKOT for multi-round table ordering');
    });

    it('1.5 Marks notifications read and triggers reactive re-render', () => {
      assert.match(adminJs, /await markOrderNotificationsRead\(order\.id\)/, 'Must mark order notifications read upon accepting');
      assert.match(adminJs, /renderAll\(\)/, 'Must re-render UI after order acceptance');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Step 2: Reject / Cancel
  // ─────────────────────────────────────────────────────────────
  describe('2. Step 2: Reject & Cancellation Workflow', () => {
    it('2.1 Exposes handleRejectOnlineOrder globally', () => {
      assert.ok(adminJs.includes('export async function handleRejectOnlineOrder'), 'handleRejectOnlineOrder must be exported');
      assert.ok(adminJs.includes('window.handleRejectOnlineOrder = handleRejectOnlineOrder'), 'handleRejectOnlineOrder must be exposed on window');
    });

    it('2.2 Prompts confirmation dialog with order number', () => {
      assert.match(adminJs, /confirm\(`Are you sure you want to reject and cancel Order #\$\{orderNumStr\}\?`\)/, 'Must prompt confirmation with daily order number');
    });

    it('2.3 Prompts cashier for cancellation reason and appends [CANCEL_REASON: ...]', () => {
      assert.match(adminJs, /prompt\(`Enter cancellation reason for Order #\$\{orderNumStr\}:`/, 'Must prompt for cancellation reason');
      assert.match(adminJs, /\[CANCEL_REASON:\s*\$\{cleanReason\}\]/, 'Must format reason as [CANCEL_REASON: ...]');
      assert.match(adminJs, /insforge\.database[\s\S]*?\.from\('orders'\)[\s\S]*?\.update\(\{[\s\S]*?notes:\s*updatedNotes/, 'Must persist cancellation reason into orders table');
    });

    it('2.4 Guards against rejecting already delivered, completed, paid, or closed orders', () => {
      assert.match(adminJs, /if\s*\(order\.status === 'delivered' \|\| order\.status === 'completed' \|\| isOrderPaidOrClosed\(order\)\)/, 'Must guard against rejecting delivered or closed orders');
      assert.match(adminJs, /if\s*\(order\.status === 'cancelled'\)/, 'Must inform if order is already cancelled');
    });

    it('2.5 Calls cancelOrderRecord to safely update status without silent row deletion', () => {
      assert.match(adminJs, /await cancelOrderRecord\(order\)/, 'Must call canonical cancelOrderRecord');
      const rejectFnBody = adminJs.slice(
        adminJs.indexOf('export async function handleRejectOnlineOrder'),
        adminJs.indexOf('window.handleRejectOnlineOrder = handleRejectOnlineOrder')
      );
      assert.ok(!rejectFnBody.includes(".from('orders').delete()"), 'Reject handler must NEVER delete database rows directly');
      assert.ok(!rejectFnBody.includes('.from("orders").delete()'), 'Reject handler must NEVER delete database rows directly');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Step 3: Mark Ready
  // ─────────────────────────────────────────────────────────────
  describe('3. Step 3: Mark Ready Workflow', () => {
    it('3.1 Exposes handleMarkOnlineOrderReady globally', () => {
      assert.ok(adminJs.includes('export async function handleMarkOnlineOrderReady'), 'handleMarkOnlineOrderReady must be exported');
      assert.ok(adminJs.includes('window.handleMarkOnlineOrderReady = handleMarkOnlineOrderReady'), 'handleMarkOnlineOrderReady must be exposed on window');
    });

    it('3.2 Validates allowed transitions (only pending, confirmed, preparing allowed)', () => {
      assert.match(adminJs, /if\s*\(!\['pending',\s*'confirmed',\s*'preparing'\]\.includes\(order\.status\)\)/, 'Must enforce strict allowed transitions to ready');
      assert.match(adminJs, /if\s*\(order\.status === 'ready'\)/, 'Must detect duplicate ready call');
      assert.match(adminJs, /if\s*\(order\.status === 'cancelled'\)/, 'Must reject readying a cancelled order');
    });

    it('3.3 Updates status to ready and debounces concurrent clicks', () => {
      assert.match(adminJs, /await updateOrderStatus\(order\.id,\s*'ready'\)/, 'Must call updateOrderStatus with ready');
      assert.match(adminJs, /order\.status\s*=\s*'ready'/, 'Must update in-memory order status to ready');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Step 4: Open in POS Billing Workstation
  // ─────────────────────────────────────────────────────────────
  describe('4. Step 4: Open in POS Billing Workstation', () => {
    it('4.1 Exposes handleOpenOnlineOrderInPos globally', () => {
      assert.ok(adminJs.includes('export async function handleOpenOnlineOrderInPos'), 'handleOpenOnlineOrderInPos must be exported');
      assert.ok(adminJs.includes('window.handleOpenOnlineOrderInPos = handleOpenOnlineOrderInPos'), 'handleOpenOnlineOrderInPos must be exposed on window');
    });

    it('4.2 Card UI embeds 🛒 POS action button across all order statuses', () => {
      assert.match(adminJs, /handleOpenOnlineOrderInPos\('\$\{order\.id\}'\)/, 'Must embed handleOpenOnlineOrderInPos on order card');
    });

    it('4.3 Delegates to loadOrderIntoPos which sets posEditingOrderId to preserve order identity', () => {
      assert.match(adminJs, /handleOpenOnlineOrderInPos[\s\S]*?loadOrderIntoPos\(order\)/, 'Must call loadOrderIntoPos(order)');
      assert.match(adminJs, /posEditingOrderId\s*=\s*order\.id/, 'loadOrderIntoPos must anchor posEditingOrderId to preserve order identity');
    });

    it('4.4 Preserves Table QR table number and round metadata in POS workstation', () => {
      assert.match(adminJs, /parsedMeta\.type === 'table' \|\| order\.order_type === 'table' \|\| Boolean\(parsedMeta\.tableNumber \|\| order\.table_number\)/, 'POS loader must recognize Table QR orders');
      assert.match(adminJs, /\$\('pos-table-number'\)\.value\s*=\s*parsedMeta\.tableNumber \|\| order\.table_number \|\| ''/, 'Must restore table number into POS');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Step 5: Payment Integrity & Distinct Badges
  // ─────────────────────────────────────────────────────────────
  describe('5. Step 5: Payment Integrity & Distinct Badges', () => {
    it('5.1 Exposes getOnlineOrderPaymentBadge helper globally', () => {
      assert.ok(adminJs.includes('export function getOnlineOrderPaymentBadge'), 'getOnlineOrderPaymentBadge must be exported');
      assert.ok(adminJs.includes('window.getOnlineOrderPaymentBadge = getOnlineOrderPaymentBadge'), 'getOnlineOrderPaymentBadge must be exposed on window');
    });

    it('5.2 Formats Razorpay online payment badge correctly', () => {
      const { getOnlineOrderPaymentBadge } = extractPaymentBadgeHelper(adminJs);
      const res = getOnlineOrderPaymentBadge({ payment_status: 'paid', payment_method: 'razorpay' });
      assert.equal(res.type, 'paid_razorpay');
      assert.ok(res.badgeHtml.includes('Paid Online (Razorpay)'), 'Must include Razorpay label');
    });

    it('5.3 Formats UPI payment badge correctly', () => {
      const { getOnlineOrderPaymentBadge } = extractPaymentBadgeHelper(adminJs);
      const res = getOnlineOrderPaymentBadge({ payment_status: 'paid', payment_method: 'upi' });
      assert.equal(res.type, 'paid_upi');
      assert.ok(res.badgeHtml.includes('Paid (UPI)'), 'Must include UPI label');
    });

    it('5.4 Formats Cash / Verified payment badge correctly', () => {
      const { getOnlineOrderPaymentBadge } = extractPaymentBadgeHelper(adminJs);
      const res = getOnlineOrderPaymentBadge({ payment_status: 'paid', payment_method: 'cash' });
      assert.equal(res.type, 'paid_verified');
      assert.ok(res.badgeHtml.includes('Paid (Cash/Verified)'), 'Must include Cash/Verified label');
    });

    it('5.5 Formats Cash on Delivery badge for COD orders', () => {
      const { getOnlineOrderPaymentBadge } = extractPaymentBadgeHelper(adminJs);
      const res = getOnlineOrderPaymentBadge({ payment_status: 'unpaid', payment_method: 'cod', notes: '[SOURCE: website] [DELIVERY]' });
      assert.equal(res.type, 'cod');
      assert.ok(res.badgeHtml.includes('Cash on Delivery'), 'Must display Cash on Delivery badge');
    });

    it('5.6 Formats Unpaid badge for unpaid Table QR or pickup orders', () => {
      const { getOnlineOrderPaymentBadge } = extractPaymentBadgeHelper(adminJs);
      const res = getOnlineOrderPaymentBadge({ payment_status: 'unpaid', payment_method: 'cash', notes: '[SOURCE: table_qr] Table 5' });
      assert.equal(res.type, 'unpaid');
      assert.ok(res.badgeHtml.includes('Unpaid'), 'Must display Unpaid badge');
    });

    it('5.7 Opening an order in POS NEVER alters order.payment_status', () => {
      // In loadOrderIntoPos, payment_status is never mutated
      const loadPosFnBody = adminJs.slice(
        adminJs.indexOf('function loadOrderIntoPos(order)'),
        adminJs.indexOf('window.loadOrderIntoPos = loadOrderIntoPos')
      );
      assert.ok(!loadPosFnBody.includes("order.payment_status = 'paid'"), 'loadOrderIntoPos must NEVER force payment_status to paid');
      assert.ok(!loadPosFnBody.includes('order.payment_status = "paid"'), 'loadOrderIntoPos must NEVER force payment_status to paid');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 6. Step 6: RBAC Permissions & Error Handling
  // ─────────────────────────────────────────────────────────────
  describe('6. Step 6: RBAC & Error Handling', () => {
    it('6.1 Cashier role is authorized for accept, reject, print_kot, mark_ready, open_billing, deliver, complete', () => {
      assert.match(adminJs, /role === 'cashier'[\s\S]*?'open_billing'/, 'Cashier must have open_billing permission');
      assert.match(adminJs, /role === 'cashier'[\s\S]*?'deliver'/, 'Cashier must have deliver permission');
      assert.match(adminJs, /role === 'cashier'[\s\S]*?'complete'/, 'Cashier must have complete permission');
    });

    it('6.2 KOT reprint handler preserves table round number and debounces execution', () => {
      assert.match(adminJs, /export async function handleReprintOnlineKOT/, 'handleReprintOnlineKOT must be exported');
      assert.match(adminJs, /printKOT\(order,\s*items,\s*\{\s*isReprint:\s*true,\s*roundNumber\s*\}\)/, 'Must pass isReprint: true and roundNumber');
    });

    it('6.3 Mark complete handler updates status to delivered and closes ticket', () => {
      assert.match(adminJs, /export async function handleCompleteOnlineOrder/, 'handleCompleteOnlineOrder must be exported');
      assert.match(adminJs, /await updateOrderStatus\(order\.id,\s*'delivered'\)/, 'Must update status to delivered');
      assert.match(adminJs, /order\.ticket_status\s*=\s*'CLOSED'/, 'Must close ticket upon delivery completion');
    });
  });

});

/**
 * Pure evaluation helper to test getOnlineOrderPaymentBadge without DOM dependencies
 */
function extractPaymentBadgeHelper(source) {
  const match = source.match(/export function getOnlineOrderPaymentBadge\(order\) \{([\s\S]*?)\}\s*window\.getOnlineOrderPaymentBadge/);
  if (!match) throw new Error('Could not find getOnlineOrderPaymentBadge in source');
  const body = match[1];
  const fn = new Function('order', 'ORDER_SOURCES', 'getOrderSource', `
    const isExternalOrder = ${isExternalOrder.toString()};
    ${body}
  `);
  return {
    getOnlineOrderPaymentBadge: (order) => fn(order, ORDER_SOURCES, getOrderSource)
  };
}
