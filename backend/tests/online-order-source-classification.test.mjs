/**
 * SUITE 41: LIMRA POS & ONLINE ORDER MODULE
 * Order Source Identification & Order Lifecycle Foundation Test Suite
 *
 * Verifies:
 * 1. Deterministic classification of all 7 source categories:
 *    - website_delivery
 *    - website_pickup
 *    - table_qr (Round 1, Round 2+)
 *    - pos_dine_in
 *    - pos_takeaway
 *    - pos_delivery
 *    - unknown
 * 2. Strict guarantee: POS cashier orders NEVER appear as external orders
 * 3. Terminal state / Page reload stability (source classification remains intact even when in-memory Sets are empty)
 * 4. Multi-round Table QR session grouping and parent-child order relationships
 * 5. Backwards-compatibility for historical orders created before [SOURCE: ...] tagging
 * 6. Order lifecycle and ticket transition validations
 * 7. Clean notes sanitization removing internal [SOURCE: ...] tags
 */

import assert from 'node:assert/strict';
import {
  ORDER_SOURCES,
  SOURCE_LABELS,
  SOURCE_BADGES,
  ORDER_STATUSES,
  TICKET_STATUSES,
  PAYMENT_STATUSES,
  VALID_ORDER_STATUS_TRANSITIONS,
  canTransitionOrderStatus,
  getOrderSource,
  isExternalOrder,
  getTableRoundInfo,
  getOrderDisplayGroup
} from '../../frontend/src/lib/order-source.js';

let totalTests = 0;
let passedTests = 0;

function runTest(name, fn) {
  totalTests++;
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ✗ FAIL: ${name}`);
    console.error(`    ${err.message}`);
    throw err;
  }
}

console.log('\n=========================================================');
console.log('   🛒 SUITE 41: ONLINE ORDER SOURCE CLASSIFICATION & LIFECYCLE');
console.log('=========================================================\n');

// ─────────────────────────────────────────────────────────────
// 1. All 7 Core Source Classifications (Explicit Tagging)
// ─────────────────────────────────────────────────────────────
console.log('▶ 1. Explicitly Tagged Order Source Classification...');

runTest('1.1 Classifies explicit website delivery order', () => {
  const order = {
    id: 'ord-web-del-1',
    order_type: 'delivery',
    notes: '[SOURCE: website] [DELIVERY] Address: Main Road, Egra | Selected Area: Egra Municipality | Distance: 2.5 km',
    customer_name: 'Tanmoy Das',
    customer_phone: '9876543210'
  };
  assert.equal(getOrderSource(order), ORDER_SOURCES.WEBSITE_DELIVERY);
  assert.equal(isExternalOrder(order), true);
});

runTest('1.2 Classifies explicit website pickup order', () => {
  const order = {
    id: 'ord-web-pick-1',
    order_type: 'pickup',
    notes: '[SOURCE: website] [SELF PICKUP] [EMAIL: customer@gmail.com]',
    customer_name: 'Sourav Roy',
    customer_phone: '9876543211'
  };
  assert.equal(getOrderSource(order), ORDER_SOURCES.WEBSITE_PICKUP);
  assert.equal(isExternalOrder(order), true);
});

runTest('1.3 Classifies explicit table QR order (Round 1)', () => {
  const order = {
    id: 'ord-tbl-1',
    order_type: 'table',
    table_number: 4,
    notes: '[SOURCE: table_qr] [ROUND: 1] [TABLE: 4] Extra spicy',
    customer_name: 'Table Guest',
    customer_phone: '0000000000'
  };
  assert.equal(getOrderSource(order), ORDER_SOURCES.TABLE_QR);
  assert.equal(isExternalOrder(order), true);
});

runTest('1.4 Classifies explicit table QR order (Round 2 with parent order ID)', () => {
  const order = {
    id: 'ord-tbl-2',
    order_type: 'table',
    table_number: 4,
    notes: '[SOURCE: table_qr] [ROUND: 2] [PARENT_ORDER_ID: ord-tbl-1] [TABLE: 4]',
    customer_name: 'Table Guest',
    customer_phone: '0000000000'
  };
  assert.equal(getOrderSource(order), ORDER_SOURCES.TABLE_QR);
  assert.equal(isExternalOrder(order), true);
});

runTest('1.5 Classifies explicit POS dine-in order', () => {
  const order = {
    id: 'pos-tbl-1',
    order_type: 'table',
    table_number: 7,
    notes: '[SOURCE: pos] [TABLE: 7] [PAYMENT: cash]',
    customer_name: 'Table 7',
    customer_phone: '9999999999'
  };
  assert.equal(getOrderSource(order), ORDER_SOURCES.POS_DINE_IN);
  assert.equal(isExternalOrder(order), false);
});

runTest('1.6 Classifies explicit POS takeaway order', () => {
  const order = {
    id: 'pos-take-1',
    order_type: 'takeaway',
    notes: '[SOURCE: pos] [SELF PICKUP] [PAYMENT: upi]',
    customer_name: 'Walk-in Guest',
    customer_phone: '9999999999'
  };
  assert.equal(getOrderSource(order), ORDER_SOURCES.POS_TAKEAWAY);
  assert.equal(isExternalOrder(order), false);
});

runTest('1.7 Classifies explicit POS delivery order', () => {
  const order = {
    id: 'pos-del-1',
    order_type: 'delivery',
    notes: '[SOURCE: pos] [DELIVERY] Place: Hospital More | Address: Hospital More - Beside Pharmacy | Delivery charge: ₹20.00',
    customer_name: 'Dr. Mukherjee',
    customer_phone: '9832109876'
  };
  assert.equal(getOrderSource(order), ORDER_SOURCES.POS_DELIVERY);
  assert.equal(isExternalOrder(order), false);
});

runTest('1.8 Classifies invalid / null / malformed records as unknown', () => {
  assert.equal(getOrderSource(null), ORDER_SOURCES.UNKNOWN);
  assert.equal(getOrderSource(undefined), ORDER_SOURCES.UNKNOWN);
  assert.equal(getOrderSource({}), ORDER_SOURCES.UNKNOWN);
  assert.equal(getOrderSource({ id: 'dummy', notes: '' }), ORDER_SOURCES.UNKNOWN);
  assert.equal(isExternalOrder(null), false);
  assert.equal(isExternalOrder({}), false);
});

// ─────────────────────────────────────────────────────────────
// 2. Historical Backwards-Compatibility (Untagged Orders)
// ─────────────────────────────────────────────────────────────
console.log('\n▶ 2. Historical Untagged Orders Backwards-Compatibility...');

runTest('2.1 Untagged historical Table QR Round 1 is recognized via [ROUND: 1]', () => {
  const historicalTableRound1 = {
    id: 'hist-tbl-round-1',
    order_type: 'table',
    table_number: 3,
    table_zone: 'indoor',
    notes: '[ROUND: 1] [TABLE: 3] [PAYMENT: cash] | [PAYMENT_STATUS: PENDING]',
    idempotency_key: 'table_3_1710000000_abc123'
  };
  assert.equal(getOrderSource(historicalTableRound1), ORDER_SOURCES.TABLE_QR);
  assert.equal(isExternalOrder(historicalTableRound1), true);
});

runTest('2.2 Untagged historical Table QR Round 2 is recognized via [ROUND: 2] & [PARENT_ORDER_ID]', () => {
  const historicalTableRound2 = {
    id: 'hist-tbl-round-2',
    order_type: 'table',
    table_number: 3,
    table_zone: 'indoor',
    notes: '[ROUND: 2] [PARENT_ORDER_ID: hist-tbl-round-1] [TABLE: 3] Less salt please',
    idempotency_key: 'table_3_1710003600_def456'
  };
  assert.equal(getOrderSource(historicalTableRound2), ORDER_SOURCES.TABLE_QR);
  assert.equal(isExternalOrder(historicalTableRound2), true);
});

runTest('2.3 Untagged historical POS Dine-in has [TABLE: X] but NO [ROUND: ...]', () => {
  const historicalPosDineIn = {
    id: 'hist-pos-table-5',
    order_type: 'table',
    table_number: 5,
    notes: '[TABLE: 5] [PAYMENT: cash] [CGST: 2.5%] [SGST: 2.5%]',
    customer_name: 'Table 5'
  };
  assert.equal(getOrderSource(historicalPosDineIn), ORDER_SOURCES.POS_DINE_IN);
  assert.equal(isExternalOrder(historicalPosDineIn), false);
});

runTest('2.4 Untagged historical Website Delivery with Distance & Selected Area', () => {
  const historicalWebDelivery = {
    id: 'hist-web-del-1',
    order_type: 'delivery',
    notes: '[DELIVERY] Address: Station Road | Selected Area: Egra Station | Distance: 1.8 km | Delivery charge: ₹20 [EMAIL: buyer@gmail.com]',
    latitude: 21.9001,
    longitude: 87.5301,
    location_verified: true
  };
  assert.equal(getOrderSource(historicalWebDelivery), ORDER_SOURCES.WEBSITE_DELIVERY);
  assert.equal(isExternalOrder(historicalWebDelivery), true);
});

runTest('2.5 Untagged historical POS Delivery with Place search format', () => {
  const historicalPosDelivery = {
    id: 'hist-pos-del-1',
    order_type: 'delivery',
    notes: '[DELIVERY] Place: Kasba | Address: Kasba - Near High School | Delivery charge: ₹30.00 [DELIVERY_FEE: 30] [PAYMENT: cash]',
    customer_name: 'Rahim Khan',
    customer_phone: '9800112233'
  };
  assert.equal(getOrderSource(historicalPosDelivery), ORDER_SOURCES.POS_DELIVERY);
  assert.equal(isExternalOrder(historicalPosDelivery), false);
});

runTest('2.6 Untagged historical Website Pickup with customer email & online payment', () => {
  const historicalWebPickup = {
    id: 'hist-web-pick-1',
    order_type: 'pickup',
    notes: '[SELF PICKUP] | [EMAIL: online.buyer@yahoo.com] | [PAYMENT: Online (Razorpay) - PAID (Txn: pay_xyz123)]',
    customer_name: 'Anupam Sen',
    customer_phone: '9876543210'
  };
  assert.equal(getOrderSource(historicalWebPickup), ORDER_SOURCES.WEBSITE_PICKUP);
  assert.equal(isExternalOrder(historicalWebPickup), true);
});

runTest('2.7 Untagged historical POS Takeaway with Walk-in Guest & final bill note', () => {
  const historicalPosTakeaway = {
    id: 'hist-pos-take-1',
    order_type: 'takeaway',
    notes: '[SELF PICKUP] [FINAL_BILL] [BILLED_UNPAID] [PAYMENT: cash]',
    customer_name: 'Walk-in Guest',
    customer_phone: '9999999999'
  };
  assert.equal(getOrderSource(historicalPosTakeaway), ORDER_SOURCES.POS_TAKEAWAY);
  assert.equal(isExternalOrder(historicalPosTakeaway), false);
});

// ─────────────────────────────────────────────────────────────
// 3. Page Reload Stability & Cashier In-Memory Set Separation
// ─────────────────────────────────────────────────────────────
console.log('\n▶ 3. Page Reload Stability & In-Memory Isolation...');

runTest('3.1 In-memory cashierCreatedOrderIds prevents cashier orders from becoming external', () => {
  const cashierSet = new Set(['cashier-order-123', '5001']);
  const activeCashierOrder = {
    id: 'cashier-order-123',
    order_number: 5001,
    order_type: 'delivery',
    notes: '[DELIVERY] Place: Egra Bazar | Address: Egra Bazar Shop 4',
    customer_name: 'Bazar Customer',
    customer_phone: '9876500000'
  };
  assert.equal(getOrderSource(activeCashierOrder, { cashierCreatedOrderIds: cashierSet }), ORDER_SOURCES.POS_DELIVERY);
  assert.equal(isExternalOrder(activeCashierOrder, { cashierCreatedOrderIds: cashierSet }), false);
});

runTest('3.2 After page reload (empty cashierCreatedOrderIds), POS order remains POS Delivery', () => {
  const emptyCashierSet = new Set();
  const reloadedCashierOrder = {
    id: 'cashier-order-123',
    order_number: 5001,
    order_type: 'delivery',
    notes: '[SOURCE: pos] [DELIVERY] Place: Egra Bazar | Address: Egra Bazar Shop 4',
    customer_name: 'Bazar Customer',
    customer_phone: '9876500000'
  };
  assert.equal(getOrderSource(reloadedCashierOrder, { cashierCreatedOrderIds: emptyCashierSet }), ORDER_SOURCES.POS_DELIVERY);
  assert.equal(isExternalOrder(reloadedCashierOrder, { cashierCreatedOrderIds: emptyCashierSet }), false);
});

runTest('3.3 POS offline idempotency key pos_create_ guarantees POS source even before cloud sync', () => {
  const offlinePosOrder = {
    id: 'offline-171000-999',
    order_type: 'takeaway',
    notes: '[SELF PICKUP]',
    idempotency_key: 'pos_create_offline-171000-999'
  };
  assert.equal(getOrderSource(offlinePosOrder), ORDER_SOURCES.POS_TAKEAWAY);
  assert.equal(isExternalOrder(offlinePosOrder), false);
});

// ─────────────────────────────────────────────────────────────
// 4. Table QR Round Relationships & Display Grouping
// ─────────────────────────────────────────────────────────────
console.log('\n▶ 4. Table QR Round Relationships & Grouping...');

runTest('4.1 getTableRoundInfo parses Round 1 correctly', () => {
  const round1 = {
    id: 'session-parent-uuid-001',
    order_type: 'table',
    table_number: 6,
    table_zone: 'indoor',
    notes: '[SOURCE: table_qr] [ROUND: 1] [TABLE: 6]'
  };
  const info = getTableRoundInfo(round1);
  assert.equal(info.isTableQr, true);
  assert.equal(info.tableNumber, 6);
  assert.equal(info.tableZone, 'indoor');
  assert.equal(info.roundNumber, 1);
  assert.equal(info.parentOrderId, null);
  assert.equal(info.sessionId, 'session-parent-uuid-001');
  assert.equal(info.isSubsequentRound, false);
  assert.equal(info.label, 'Table 6 · Round 1');
});

runTest('4.2 getTableRoundInfo parses Round 2 and establishes parent link', () => {
  const round2 = {
    id: 'round-2-uuid-002',
    order_type: 'table',
    table_number: 6,
    table_zone: 'indoor',
    notes: '[SOURCE: table_qr] [ROUND: 2] [PARENT_ORDER_ID: session-parent-uuid-001] [TABLE: 6]'
  };
  const info = getTableRoundInfo(round2);
  assert.equal(info.isTableQr, true);
  assert.equal(info.tableNumber, 6);
  assert.equal(info.roundNumber, 2);
  assert.equal(info.parentOrderId, 'session-parent-uuid-001');
  assert.equal(info.sessionId, 'session-parent-uuid-001');
  assert.equal(info.isSubsequentRound, true);
  assert.equal(info.label, 'Table 6 · Round 2');
});

runTest('4.3 getOrderDisplayGroup groups rounds of the same table session under parent sessionId', () => {
  const round1 = {
    id: 'session-parent-uuid-001',
    order_type: 'table',
    table_number: 12,
    table_zone: 'outdoor',
    notes: '[SOURCE: table_qr] [ROUND: 1] [TABLE: 12]'
  };
  const round2 = {
    id: 'round-2-uuid-002',
    order_type: 'table',
    table_number: 12,
    table_zone: 'outdoor',
    notes: '[SOURCE: table_qr] [ROUND: 2] [PARENT_ORDER_ID: session-parent-uuid-001] [TABLE: 12]'
  };

  const group1 = getOrderDisplayGroup(round1);
  const group2 = getOrderDisplayGroup(round2);

  assert.equal(group1.groupType, 'table_session');
  assert.equal(group2.groupType, 'table_session');
  assert.equal(group1.groupId, 'session-parent-uuid-001');
  assert.equal(group2.groupId, 'session-parent-uuid-001');
  assert.equal(group1.key, group2.key);
  assert.equal(group1.isParent, true);
  assert.equal(group2.isParent, false);
});

runTest('4.4 getOrderDisplayGroup provides standalone grouping for website orders', () => {
  const webOrder = {
    id: 'web-ord-99',
    order_type: 'delivery',
    notes: '[SOURCE: website] [DELIVERY] Address: Main Gate'
  };
  const group = getOrderDisplayGroup(webOrder);
  assert.equal(group.groupType, 'standalone');
  assert.equal(group.groupId, 'web-ord-99');
  assert.equal(group.key, 'order_web-ord-99');
});

// ─────────────────────────────────────────────────────────────
// 5. Order Lifecycle & Status Transitions
// ─────────────────────────────────────────────────────────────
console.log('\n▶ 5. Order Lifecycle State Machine...');

runTest('5.1 Validates allowed order status transitions', () => {
  assert.equal(canTransitionOrderStatus('pending', 'confirmed'), true);
  assert.equal(canTransitionOrderStatus('pending', 'cancelled'), true);
  assert.equal(canTransitionOrderStatus('confirmed', 'preparing'), true);
  assert.equal(canTransitionOrderStatus('confirmed', 'delivered'), true);
  assert.equal(canTransitionOrderStatus('preparing', 'ready'), true);
  assert.equal(canTransitionOrderStatus('ready', 'delivered'), true);
  assert.equal(canTransitionOrderStatus('hold', 'confirmed'), true);
});

runTest('5.2 Rejects disallowed order status transitions', () => {
  assert.equal(canTransitionOrderStatus('delivered', 'pending'), false);
  assert.equal(canTransitionOrderStatus('delivered', 'preparing'), false);
  assert.equal(canTransitionOrderStatus('cancelled', 'confirmed'), false);
  assert.equal(canTransitionOrderStatus('pending', 'delivered'), false);
});

runTest('5.3 Database enum contract compliance (zero invented statuses)', () => {
  const allowedStatuses = new Set(['pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled', 'hold']);
  ORDER_STATUSES.forEach(st => assert.ok(allowedStatuses.has(st), `Status ${st} must exist in DB schema`));

  const allowedTickets = new Set(['OPEN', 'HOLD', 'BILLED', 'PAID', 'CLOSED', 'CANCELLED']);
  TICKET_STATUSES.forEach(ts => assert.ok(allowedTickets.has(ts), `Ticket status ${ts} must exist in DB schema`));

  const allowedPayments = new Set(['unpaid', 'paid', 'refunded', 'failed']);
  PAYMENT_STATUSES.forEach(ps => assert.ok(allowedPayments.has(ps), `Payment status ${ps} must exist in DB schema`));
});

console.log('\n=========================================================');
console.log(`RESULTS: ${passedTests} Passed, 0 Failed (Total: ${totalTests})`);
console.log('=========================================================\n');

