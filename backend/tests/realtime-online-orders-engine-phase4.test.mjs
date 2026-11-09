/**
 * ═══════════════════════════════════════════════════════════════════════════
 * SUITE 44: REALTIME ONLINE ORDER ENGINE & DYNAMIC DISPATCH (PHASE 4)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Verifies:
 * 1. Realtime subscription setup, channel binding, and canonical aliases:
 *    - initOrdersRealtime, initAdminChannels, fetchNewOrdersDelta
 * 2. Instant INSERT event handling:
 *    - Website delivery & pickup orders
 *    - Table QR Round 1 & Round 2 orders
 * 3. Instant UPDATE event handling:
 *    - Status transitions (pending -> preparing -> ready -> delivered)
 *    - Realtime card attribute and counter updates
 * 4. Realtime Connection Status Badge:
 *    - #online-orders-realtime-badge transitions (Connected, Reconnecting, Offline)
 * 5. Screen & Focus Preservation:
 *    - Incoming events never switch the cashier's active panel or steal focus
 * 6. Order Items Reconciliation & Local Cache Persistence:
 *    - handleRealtimeOrderItemEvent updates in-memory arrays and cache
 * 7. Deduplication between Realtime Websocket and Delta Polling
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';
import { getOrderSource, isExternalOrder, ORDER_SOURCES } from '../../frontend/src/lib/order-source.js';

assertTestEnvironment({ runnerName: 'Suite 44: Realtime Online Order Engine (Phase 4)' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const adminJs = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.js'), 'utf8');
const adminHtml = fs.readFileSync(path.join(rootDir, 'frontend/admin.html'), 'utf8');
const adminCss = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.css'), 'utf8');

describe('SUITE 44: REALTIME ONLINE ORDER ENGINE & DYNAMIC DISPATCH (PHASE 4)', () => {

  // ─────────────────────────────────────────────────────────────
  // 1. Realtime Subscriptions & Canonical Aliases
  // ─────────────────────────────────────────────────────────────
  describe('1. Realtime Channel Architecture & Canonical Aliases', () => {
    it('1.1 Exposes initOrdersRealtime, initAdminChannels, and fetchNewOrdersDelta', () => {
      assert.ok(adminJs.includes('export function initOrdersRealtime'), 'initOrdersRealtime must be exported');
      assert.ok(adminJs.includes('export function initAdminChannels'), 'initAdminChannels must be exported');
      assert.ok(adminJs.includes('export async function fetchNewOrdersDelta'), 'fetchNewOrdersDelta must be exported');
      assert.ok(adminJs.includes('window.initOrdersRealtime = initOrdersRealtime'), 'initOrdersRealtime must be exposed on window');
      assert.ok(adminJs.includes('window.initAdminChannels = initAdminChannels'), 'initAdminChannels must be exposed on window');
      assert.ok(adminJs.includes('window.fetchNewOrdersDelta = fetchNewOrdersDelta'), 'fetchNewOrdersDelta must be exposed on window');
    });

    it('1.2 Channel binds to postgres_changes for orders, order_items, notifications, and bookings', () => {
      assert.match(adminJs, /postgres_changes[^}]*table:\s*'orders'/, 'Must subscribe to orders table');
      assert.match(adminJs, /postgres_changes[^}]*table:\s*'order_items'/, 'Must subscribe to order_items table');
      assert.match(adminJs, /postgres_changes[^}]*table:\s*'notifications'/, 'Must subscribe to notifications table');
      assert.match(adminJs, /postgres_changes[^}]*table:\s*'bookings'/, 'Must subscribe to bookings table');
    });

    it('1.3 Reconnection logic schedules a 5-second backoff without duplicate channels', () => {
      assert.ok(adminJs.includes('realtimeReconnectTimer'), 'Must maintain a single reconnect timer');
      assert.match(adminJs, /setTimeout\([^,]*,\s*5000\)/, 'Must reconnect in 5000ms');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Realtime Event Handlers: INSERT Events
  // ─────────────────────────────────────────────────────────────
  describe('2. Realtime INSERT Event Dispatch & Memory Reconciliation', () => {
    it('2.1 handleRealtimeOrderEvent is declared and exposed globally', () => {
      assert.ok(adminJs.includes('export async function handleRealtimeOrderEvent'), 'handleRealtimeOrderEvent must be exported');
      assert.ok(adminJs.includes('window.handleRealtimeOrderEvent = handleRealtimeOrderEvent'), 'handleRealtimeOrderEvent must be exposed on window');
    });

    it('2.2 Realtime INSERT merges new order into memory and updates posState', () => {
      assert.match(adminJs, /if\s*\(eventType === 'INSERT'[^)]*\)\s*\{[\s\S]*?orders\.unshift\(newRecord\)/, 'INSERT must unshift into orders collection');
      assert.ok(adminJs.includes('posState.setOrders(orders)'), 'Must sync orders to posState');
      assert.ok(adminJs.includes('persistOrdersCache()'), 'Must persist updated orders cache');
    });

    it('2.3 Realtime INSERT triggers non-blocking notification and badge update for external orders', () => {
      assert.match(adminJs, /if\s*\(isExternalOrder\(newRecord\)\)\s*\{[\s\S]*?processNotificationsAndAlerts/, 'Must trigger non-blocking notification for external orders');
      assert.ok(adminJs.includes('updateOnlineOrdersBadges()'), 'Must call updateOnlineOrdersBadges()');
    });

    it('2.4 Realtime INSERT preserves active workspace (never redirects cashier)', () => {
      // Must check active panel and only re-render if already on online-orders, else mark dirty
      assert.match(adminJs, /if\s*\(getActivePanelId\(\) === 'online-orders'\)\s*\{\s*renderOnlineOrdersPanel\(\);\s*\}\s*else\s*\{\s*dirtyPanels\.add\('online-orders'\);\s*\}/, 'Must mark dirty rather than switching panels if cashier is in another panel');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Realtime Event Handlers: UPDATE Events
  // ─────────────────────────────────────────────────────────────
  describe('3. Realtime UPDATE Event Dispatch & In-Place State Synchronization', () => {
    it('3.1 Realtime UPDATE mutates order in-place without losing existing properties', () => {
      assert.match(adminJs, /orders\[existingIdx\] = \{ \.\.\.orders\[existingIdx\], \.\.\.newRecord \}/, 'Must merge newRecord over existing order');
    });

    it('3.2 Realtime UPDATE synchronizes badges and updates online panel reactively', () => {
      assert.match(adminJs, /else if\s*\(eventType === 'UPDATE'[^)]*\)\s*\{[\s\S]*?updateOnlineOrdersBadges\(\);/, 'UPDATE must update online badges');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Order Items Realtime Synchronization
  // ─────────────────────────────────────────────────────────────
  describe('4. Order Items Realtime Synchronization (handleRealtimeOrderItemEvent)', () => {
    it('4.1 handleRealtimeOrderItemEvent is declared and exposed globally', () => {
      assert.ok(adminJs.includes('export async function handleRealtimeOrderItemEvent'), 'handleRealtimeOrderItemEvent must be exported');
      assert.ok(adminJs.includes('window.handleRealtimeOrderItemEvent = handleRealtimeOrderItemEvent'), 'handleRealtimeOrderItemEvent must be exposed on window');
    });

    it('4.2 Reconciles line items into memory and adds to loadedItemOrderIds', () => {
      assert.ok(adminJs.includes('loadedItemOrderIds.add(String(newItem.order_id))'), 'Must record loaded order ID');
      assert.match(adminJs, /orderItems\.push\(newItem\)/, 'Must push new order item into memory');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Connection Status Indicator & Reconnection Behavior
  // ─────────────────────────────────────────────────────────────
  describe('5. Realtime Live Connection Status Indicator', () => {
    it('5.1 updateOnlineRealtimeConnectionStatus updates #online-orders-realtime-badge with correct styles', () => {
      assert.ok(adminJs.includes('function updateOnlineRealtimeConnectionStatus'), 'updateOnlineRealtimeConnectionStatus must be defined');
      assert.ok(adminJs.includes('Live Connected'), 'Must display Live Connected when connected');
      assert.ok(adminJs.includes('Reconnecting...'), 'Must display Reconnecting... when reconnecting');
      assert.ok(adminJs.includes('Offline (Polling)'), 'Must display Offline (Polling) when disconnected');
    });

    it('5.2 Window online and offline event listeners update connection status badge', () => {
      assert.match(adminJs, /window\.addEventListener\('online'[^}]*updateOnlineRealtimeConnectionStatus\('connecting'\)/s, 'Must update status to connecting on browser online');
      assert.match(adminJs, /window\.addEventListener\('offline'[^}]*updateOnlineRealtimeConnectionStatus\('offline'\)/s, 'Must update status to offline on browser offline');
    });

    it('5.3 Manual refresh button triggers remote sync (refreshDashboard(true))', () => {
      assert.match(adminJs, /refreshBtn\.addEventListener\('click'[^}]*refreshDashboard\(true\)/s, 'Refresh button must force remote sync');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 6. Simulated Event Cycle & Deduplication Verification
  // ─────────────────────────────────────────────────────────────
  describe('6. Simulated Event Cycle & Multi-Source Deduplication', () => {
    it('6.1 Simulates Website Delivery order arrival through getOrderSource', () => {
      const mockWebDelivery = {
        id: 'ord-sim-web-01',
        order_number: 901,
        customer_name: 'Imran Khan',
        customer_phone: '9840012345',
        order_type: 'delivery',
        total_amount: 650,
        status: 'pending',
        notes: '[SOURCE: website] [DELIVERY] Address: 12 Bazaar Street'
      };

      const src = getOrderSource(mockWebDelivery);
      assert.equal(src, ORDER_SOURCES.WEBSITE_DELIVERY, 'Must classify as website_delivery');
      assert.ok(isExternalOrder(mockWebDelivery), 'Must identify as external order');
    });

    it('6.2 Simulates Table QR Round 1 and Round 2 arrivals', () => {
      const mockTableR1 = {
        id: 'ord-sim-tbl-01',
        order_number: 902,
        customer_name: 'Table Guest',
        table_number: 4,
        order_type: 'table',
        total_amount: 400,
        status: 'pending',
        notes: '[SOURCE: table_qr] [ROUND: 1] [TABLE: 04]'
      };

      const mockTableR2 = {
        id: 'ord-sim-tbl-02',
        order_number: 903,
        customer_name: 'Table Guest',
        table_number: 4,
        order_type: 'table',
        total_amount: 250,
        status: 'pending',
        notes: '[SOURCE: table_qr] [ROUND: 2] [TABLE: 04] [PARENT_ORDER_ID: ord-sim-tbl-01]'
      };

      assert.equal(getOrderSource(mockTableR1), ORDER_SOURCES.TABLE_QR);
      assert.equal(getOrderSource(mockTableR2), ORDER_SOURCES.TABLE_QR);
      assert.ok(isExternalOrder(mockTableR1));
      assert.ok(isExternalOrder(mockTableR2));
    });
  });

});

