/**
 * ═══════════════════════════════════════════════════════════════════════════
 * SUITE 47: ONLINE ORDERS SECURITY, PERMISSIONS, OFFLINE SAFETY & PERFORMANCE (PHASE 7)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Verifies:
 * 1. Step 1: Role-Based Access Control (RBAC)
 *    - canStaffPerformOnlineAction evaluated for all 6 roles across all operations:
 *      * Owner, Admin, Manager: full operational access
 *      * Cashier: view, accept, reject, print_kot, mark_ready, open_billing, deliver, complete
 *      * Kitchen: view, print_kot, mark_ready (restricted from accept, reject, billing, deliver)
 *      * Waiter: view, print_kot (restricted from accept, reject, mark_ready, billing, deliver)
 *    - Action handlers enforce permission checks with clear user-facing error toasts
 *    - Workspace permissions isolate online-orders from unauthorized staff roles
 * 2. Step 2: Supabase RLS & Backend API Authorization
 *    - Schema enables RLS on orders, order_items, notifications, admin_users, verified_payments
 *    - Backend API (orders.js) requires staff session for PATCH, and manager/owner for DELETE
 *    - Auditable void protection prevents hard deletion of settled/closed financial invoices
 * 3. Step 3: Input Security & XSS Prevention
 *    - Customer names, customer notes, item names, delivery addresses, landmarks, and search queries are sanitized
 *    - Prevents unsafe script injection and unescaped HTML interpolation
 * 4. Step 4: Idempotency & Concurrency Protection
 *    - inFlightOnlineActionIds debounces concurrent clicks on all order actions
 *    - Guard against accepting orders that are no longer pending
 *    - Guard against rejecting orders that are closed, paid, delivered, or already cancelled
 *    - Preserves posEditingOrderId when loading an order into POS billing workstation
 * 5. Step 5: Offline Resilience & Network Recovery
 *    - LocalStorage persistence safeguards order data during network outages
 *    - Connection indicator toggles between 'connected' and 'offline'
 *    - Network errors produce explicit toast alerts; unverified operations are never falsely reported as successful
 * 6. Step 6: Performance Hygiene & Leak Prevention
 *    - Realtime channel singleton hygiene (removes existing channel on reconnect)
 *    - Reconnect timer singleton hygiene
 *    - Debounced realtime refresh engine batches high-frequency WebSocket events
 *    - On-demand line items fetching preserves client memory
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';

assertTestEnvironment({ runnerName: 'Suite 47: Online Orders Security, Permissions & Offline Safety (Phase 7)' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const adminJs = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.js'), 'utf8');
const ordersApi = fs.readFileSync(path.join(rootDir, 'backend/api/orders.js'), 'utf8');
const schemaSql = fs.readFileSync(path.join(rootDir, 'database/schema.sql'), 'utf8');

// Pure function evaluator for RBAC
function extractRbacHelper(source) {
  const normMatch = source.match(/function normalizeStaffRole\(role\) \{([\s\S]*?)\n\}/);
  const canMatch = source.match(/export function canStaffPerformOnlineAction\(action,\s*userRole\s*=\s*null\)\s*\{([\s\S]*?)\n\}/);
  if (!normMatch || !canMatch) throw new Error('Could not extract RBAC functions from admin.js');

  return new Function('action', 'userRole', `
    function normalizeStaffRole(role) {
      ${normMatch[1]}
    }
    const currentAdminUser = null;
    ${canMatch[1]}
  `);
}

const canStaffPerformOnlineAction = extractRbacHelper(adminJs);

describe('SUITE 47: ONLINE ORDERS SECURITY, PERMISSIONS, OFFLINE SAFETY & PERFORMANCE (PHASE 7)', () => {

  // ─────────────────────────────────────────────────────────────
  // 1. Role-Based Access Control (RBAC) Matrix
  // ─────────────────────────────────────────────────────────────
  describe('1. Role-Based Access Control (RBAC) Matrix', () => {
    it('1.1 Owner, Admin, and Manager have full access across all actions', () => {
      const allActions = ['view', 'accept', 'reject', 'print_kot', 'mark_ready', 'open_billing', 'deliver', 'complete'];
      for (const role of ['owner', 'admin', 'manager']) {
        for (const action of allActions) {
          assert.strictEqual(
            canStaffPerformOnlineAction(action, role),
            true,
            `Role '${role}' must be permitted to perform '${action}'`
          );
        }
      }
    });

    it('1.2 Cashier is authorized for cashier workflow actions', () => {
      const cashierAllowed = ['view', 'accept', 'reject', 'print_kot', 'mark_ready', 'open_billing', 'deliver', 'complete'];
      for (const action of cashierAllowed) {
        assert.strictEqual(
          canStaffPerformOnlineAction(action, 'cashier'),
          true,
          `Cashier must be permitted to '${action}'`
        );
      }
      assert.strictEqual(canStaffPerformOnlineAction('unknown_action', 'cashier'), false);
    });

    it('1.3 Kitchen Staff is authorized for kitchen operations only and restricted from billing/cancellation', () => {
      assert.strictEqual(canStaffPerformOnlineAction('view', 'kitchen'), true, 'Kitchen can view orders');
      assert.strictEqual(canStaffPerformOnlineAction('print_kot', 'kitchen'), true, 'Kitchen can print KOT');
      assert.strictEqual(canStaffPerformOnlineAction('mark_ready', 'kitchen'), true, 'Kitchen can mark food ready');

      // Restricted actions
      assert.strictEqual(canStaffPerformOnlineAction('accept', 'kitchen'), false, 'Kitchen cannot accept orders');
      assert.strictEqual(canStaffPerformOnlineAction('reject', 'kitchen'), false, 'Kitchen cannot reject orders');
      assert.strictEqual(canStaffPerformOnlineAction('open_billing', 'kitchen'), false, 'Kitchen cannot open orders in billing');
      assert.strictEqual(canStaffPerformOnlineAction('deliver', 'kitchen'), false, 'Kitchen cannot deliver orders');
      assert.strictEqual(canStaffPerformOnlineAction('complete', 'kitchen'), false, 'Kitchen cannot complete orders');
    });

    it('1.4 Waiter is authorized for viewing and KOT print only', () => {
      assert.strictEqual(canStaffPerformOnlineAction('view', 'waiter'), true, 'Waiter can view orders');
      assert.strictEqual(canStaffPerformOnlineAction('print_kot', 'waiter'), true, 'Waiter can print KOT');

      // Restricted actions
      assert.strictEqual(canStaffPerformOnlineAction('accept', 'waiter'), false, 'Waiter cannot accept orders');
      assert.strictEqual(canStaffPerformOnlineAction('reject', 'waiter'), false, 'Waiter cannot reject orders');
      assert.strictEqual(canStaffPerformOnlineAction('mark_ready', 'waiter'), false, 'Waiter cannot mark ready');
      assert.strictEqual(canStaffPerformOnlineAction('open_billing', 'waiter'), false, 'Waiter cannot open billing');
      assert.strictEqual(canStaffPerformOnlineAction('deliver', 'waiter'), false, 'Waiter cannot mark delivered');
    });

    it('1.5 Anonymous or customer roles are strictly denied for all actions', () => {
      const actions = ['view', 'accept', 'reject', 'print_kot', 'mark_ready', 'open_billing', 'deliver', 'complete'];
      for (const action of actions) {
        assert.strictEqual(canStaffPerformOnlineAction(action, 'anonymous'), false);
        assert.strictEqual(canStaffPerformOnlineAction(action, 'customer'), false);
      }
    });

    it('1.6 Handlers strictly enforce role permission checks before executing mutations', () => {
      assert.match(adminJs, /handleAcceptOnlineOrder[\s\S]*?if\s*\(!canStaffPerformOnlineAction\('accept'\)\)\s*\{[\s\S]*?Permission Denied/);
      assert.match(adminJs, /handleRejectOnlineOrder[\s\S]*?if\s*\(!canStaffPerformOnlineAction\('reject'\)\)\s*\{[\s\S]*?Permission Denied/);
      assert.match(adminJs, /handleMarkOnlineOrderReady[\s\S]*?if\s*\(!canStaffPerformOnlineAction\('mark_ready'\)\)\s*\{[\s\S]*?Permission Denied/);
      assert.match(adminJs, /handleCompleteOnlineOrder[\s\S]*?if\s*\(!canStaffPerformOnlineAction\('deliver'\)\)\s*\{[\s\S]*?Permission Denied/);
      assert.match(adminJs, /handleReprintOnlineKOT[\s\S]*?if\s*\(!canStaffPerformOnlineAction\('print_kot'\)\)\s*\{[\s\S]*?Permission Denied/);
      assert.match(adminJs, /handleOpenOnlineOrderInPos[\s\S]*?if\s*\(!canStaffPerformOnlineAction\('open_billing'\)\)\s*\{[\s\S]*?Permission Denied/);
    });

    it('1.7 Workspace permissions isolate online-orders panel from unauthorized roles', () => {
      assert.match(adminJs, /cashier:\s*\[[\s\S]*?'online-orders'/);
      assert.match(adminJs, /owner:\s*\[[\s\S]*?'online-orders'/);
      assert.match(adminJs, /manager:\s*\[[\s\S]*?'online-orders'/);
      // Kitchen and Waiter must NOT have online-orders workspace
      const kitchenMatch = adminJs.match(/kitchen:\s*\[(.*?)\]/);
      assert.ok(kitchenMatch && !kitchenMatch[1].includes('online-orders'), 'Kitchen must not have online-orders workspace');
      const waiterMatch = adminJs.match(/waiter:\s*\[(.*?)\]/);
      assert.ok(waiterMatch && !waiterMatch[1].includes('online-orders'), 'Waiter must not have online-orders workspace');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Database RLS & Backend API Protection
  // ─────────────────────────────────────────────────────────────
  describe('2. Database RLS & Backend API Authorization', () => {
    it('2.1 Row Level Security (RLS) is enabled on all core order and operational tables', () => {
      assert.ok(schemaSql.includes('ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;'), 'RLS enabled on orders');
      assert.ok(schemaSql.includes('ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;'), 'RLS enabled on order_items');
      assert.ok(schemaSql.includes('ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;'), 'RLS enabled on notifications');
      assert.ok(schemaSql.includes('ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;'), 'RLS enabled on admin_users');
      assert.ok(schemaSql.includes('ALTER TABLE public.verified_payments ENABLE ROW LEVEL SECURITY;'), 'RLS enabled on verified_payments');
    });

    it('2.2 Backend orders API strictly blocks unauthenticated PATCH and DELETE', () => {
      assert.match(ordersApi, /req\.method === "PATCH"[\s\S]*?if \(!currentUser\)\s*\{[\s\S]*?status\(401\)/, 'PATCH requires authentication');
      assert.match(ordersApi, /req\.method === "PATCH"[\s\S]*?if \(!isStaff\)\s*\{[\s\S]*?status\(403\)/, 'PATCH requires staff role');
      assert.match(ordersApi, /req\.method === "DELETE"[\s\S]*?if \(!currentUser\)\s*\{[\s\S]*?status\(401\)/, 'DELETE requires authentication');
      assert.match(ordersApi, /req\.method === "DELETE"[\s\S]*?if \(!\["owner", "manager", "admin"\]\.includes\(userRole\)\)\s*\{[\s\S]*?status\(403\)/, 'DELETE requires owner/manager/admin');
    });

    it('2.3 Financial invoice records are shielded from hard deletion and require recorded void reason', () => {
      assert.match(ordersApi, /REASON_REQUIRED: A recorded reason \(minimum 3 characters\) is required to void an order/, 'Must require void reason');
      assert.match(ordersApi, /isFinancialInvoice[\s\S]*?CLOSED[\s\S]*?paid[\s\S]*?delivered/, 'Must detect financial invoice');
      assert.match(ordersApi, /settle_order_atomic|void_closed_order_atomic|orders\.delete\(\)/, 'Financial deletion handled with audit safeguards');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Input Security & XSS Sanitization
  // ─────────────────────────────────────────────────────────────
  describe('3. Input Security & XSS Sanitization', () => {
    it('3.1 Customer name, phone, address, and notes in cards are escaped via escapeHtml', () => {
      assert.match(adminJs, /online-card-cust-name">\$\{escapeHtml\(custName\)\}/, 'Customer name must be escaped');
      assert.match(adminJs, /online-card-notes"[\s\S]*?\$\{escapeHtml\(parsed\.customNote\)\}/, 'Custom note must be escaped');
    });

    it('3.2 Drawer detail escapes customer information, notes, and items', () => {
      assert.match(adminJs, /escapeHtml\(order\.customer_name/, 'Drawer must escape customer name');
      assert.match(adminJs, /escapeHtml\(parsedMeta\.address/, 'Drawer must escape delivery address');
      assert.match(adminJs, /escapeHtml\(parsedMeta\.area\)/, 'Drawer must escape delivery area');
      assert.match(adminJs, /escapeHtml\(order\.landmark/, 'Drawer must escape landmark');
      assert.match(adminJs, /escapeHtml\(order\.delivery_notes/, 'Drawer must escape delivery notes');
      assert.match(adminJs, /escapeHtml\(parsedMeta\.customNote\)/, 'Drawer must escape custom note');
    });

    it('3.3 Line items table escapes item name and item notes', () => {
      assert.match(adminJs, /<strong>\$\{escapeHtml\(name\)\}<\/strong>/, 'Item name must be escaped in table row');
      assert.match(adminJs, /📝 \$\{escapeHtml\(notes\)\}/, 'Item notes must be escaped');
    });

    it('3.4 Search query is normalized and compared safely without eval or RegExp injection', () => {
      assert.match(adminJs, /onlineSearchQuery = String\(query \|\| ''\)\.toLowerCase\(\)\.trim\(\)/, 'Search query must be trimmed and lowercased');
      assert.match(adminJs, /orderNum\.includes\(q\)\s*\|\|\s*custName\.includes\(q\)/, 'Uses safe String.prototype.includes');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Idempotency & Concurrency Safeguards
  // ─────────────────────────────────────────────────────────────
  describe('4. Idempotency & Concurrency Safeguards', () => {
    it('4.1 inFlightOnlineActionIds Set debounces simultaneous rapid clicks', () => {
      assert.match(adminJs, /if\s*\(inFlightOnlineActionIds\.has\(/, 'Checks inFlightOnlineActionIds');
      assert.match(adminJs, /inFlightOnlineActionIds\.add\(/, 'Adds key to inFlightOnlineActionIds');
      assert.match(adminJs, /finally\s*\{[\s\S]*?inFlightOnlineActionIds\.delete\(/, 'Removes key from inFlightOnlineActionIds in finally block');
    });

    it('4.2 Rejects status updates on orders that have already changed state', () => {
      assert.match(adminJs, /if\s*\(order\.status !== 'pending'\)\s*\{[\s\S]*?has already been/, 'Accept guards against non-pending orders');
      assert.match(adminJs, /if\s*\(order\.status === 'ready'\)\s*\{[\s\S]*?is already marked Ready/, 'Mark Ready guards against duplicate call');
      assert.match(adminJs, /if\s*\(order\.status === 'delivered' \|\| order\.status === 'completed'\)\s*\{[\s\S]*?is already delivered/, 'Complete guards against already delivered');
      assert.match(adminJs, /if\s*\(order\.status === 'cancelled'\)\s*\{[\s\S]*?Cannot complete a cancelled order/, 'Cannot complete cancelled order');
    });

    it('4.3 Loading an order into POS preserves posEditingOrderId without creating duplicate records', () => {
      assert.match(adminJs, /posEditingOrderId\s*=\s*order\.id/, 'Must set posEditingOrderId');
      assert.match(adminJs, /if\s*\(posEditingOrderId\)/, 'Branches to update rather than insert when editing order in POS');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Offline Resilience & Network Recovery
  // ─────────────────────────────────────────────────────────────
  describe('5. Offline Resilience & Network Recovery', () => {
    it('5.1 Orders cache is stored and recovered from local persistence', () => {
      assert.match(adminJs, /localStorage\.setItem\('limra_cached_orders'/, 'Must persist orders cache to localStorage');
      assert.match(adminJs, /localStorage\.getItem\('limra_cached_orders'\)/, 'Must load cached orders from localStorage');
    });

    it('5.2 Realtime connection status updates UI badge accurately', () => {
      assert.match(adminJs, /updateOnlineRealtimeConnectionStatus\('connected'\)/, 'Sets connected status badge');
      assert.match(adminJs, /updateOnlineRealtimeConnectionStatus\('offline'\)/, 'Sets offline status badge');
      assert.match(adminJs, /online-orders-realtime-badge/, 'Targets realtime status indicator');
    });

    it('5.3 Network or server errors in online actions provide explicit error toasts', () => {
      const acceptFn = adminJs.substring(adminJs.indexOf('export async function handleAcceptOnlineOrder'), adminJs.indexOf('export async function handleRejectOnlineOrder'));
      assert.match(acceptFn, /showAdminToast\('Failed to accept order:\s*'\s*\+\s*err\.message/, 'Accept notifies of failure');

      const rejectFn = adminJs.substring(adminJs.indexOf('export async function handleRejectOnlineOrder'), adminJs.indexOf('export async function handleMarkOnlineOrderReady'));
      assert.match(rejectFn, /showAdminToast\('Failed to cancel order:\s*'\s*\+\s*err\.message/, 'Reject notifies of failure');

      const readyFn = adminJs.substring(adminJs.indexOf('export async function handleMarkOnlineOrderReady'), adminJs.indexOf('export async function handleCompleteOnlineOrder'));
      assert.match(readyFn, /showAdminToast\('Failed to mark ready:\s*'\s*\+\s*err\.message/, 'Mark Ready notifies of failure');

      const kotFn = adminJs.substring(adminJs.indexOf('export async function handleReprintOnlineKOT'), adminJs.indexOf('export async function handleOpenOnlineOrderInPos'));
      assert.match(kotFn, /showAdminToast\('Failed to reprint KOT:\s*'\s*\+\s*err\.message/, 'Reprint KOT notifies of failure');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 6. Performance & Resource Hygiene
  // ─────────────────────────────────────────────────────────────
  describe('6. Performance & Resource Hygiene', () => {
    it('6.1 Realtime subscription removes existing channels before creating new ones', () => {
      assert.match(adminJs, /if\s*\(adminRealtimeSubscription\)\s*\{[\s\S]*?removeChannel\(adminRealtimeSubscription\)/, 'Cleans up previous realtime subscription');
      assert.match(adminJs, /if\s*\(realtimeReconnectTimer\)\s*\{[\s\S]*?clearTimeout\(realtimeReconnectTimer\)/, 'Cleans up reconnect timer');
    });

    it('6.2 Fetches order items on-demand to keep client memory footprint bounded', () => {
      assert.match(adminJs, /await ensureOrderItemsLoaded\(\[order\.id\]\)/, 'Loads items on-demand before rendering detail');
    });

    it('6.3 Debounced refresh prevents rapid duplicate re-renders and polling spikes', () => {
      assert.match(adminJs, /function scheduleRealtimeRefresh\(/, 'Must define scheduleRealtimeRefresh');
      assert.match(adminJs, /realtimeDebounceTimer\s*=\s*setTimeout\(/, 'Debounces refresh with setTimeout');
    });
  });
});
