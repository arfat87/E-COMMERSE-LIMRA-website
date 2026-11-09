/**
 * ═══════════════════════════════════════════════════════════════════════════
 * SUITE 46: ORDER DETAIL DRAWER & ADVANCED MANAGEMENT (PHASE 6)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Verifies:
 * 1. Step 1: Order Detail Drawer Architecture & DOM Overlay
 *    - Independent slide-over drawer (#billing-detail-view) placed at top-level overlay
 *    - Backdrop (#billing-detail-drawer-backdrop) and close controls (#billing-detail-close-btn, #billing-detail-back-btn)
 *    - Global helpers: openOrderDetailDrawer, closeOrderDetailDrawer, isOrderDetailDrawerOpen
 *    - Delegated click on .online-order-card in #online-orders-grid opens drawer
 *    - Drawer overlay does not destroy or navigate away from active POS billing
 * 2. Step 1.1: Customer Info Presentation
 *    - Customer name displayed (escaped)
 *    - Clickable tel: link for instant dialing
 *    - Delivery details: address, area, landmark, and delivery instructions
 *    - Customer notes box with distinct visual styling
 * 3. Step 1.2: Order Info & Unique Identifiers
 *    - Daily order number (#ORD-...)
 *    - Order UUID with 1-click copy button
 *    - Source badge (Website Delivery / Website Takeaway / Table QR)
 *    - Order type (Dine-In Table QR / Website Delivery / Website Pickup)
 *    - Created timestamp + human relative time (timeSince)
 *    - Color-coded status badge & authoritative payment badge
 * 4. Step 1.3: Table QR Session & Multi-Round Inspection
 *    - Table number, zone, round number, parent order reference
 *    - Groups all rounds in session sharing table and parent order
 *    - Interactive 1-click inspection buttons for linked rounds
 * 5. Step 1.4: Authoritative Billing Breakdown
 *    - Stored authoritative values displayed without recalculation or DB mutation
 *    - Breakdown: Subtotal, Discount, Taxable, CGST (2.5%), SGST (2.5%), Packaging fee, Delivery fee, Round-off, Grand total
 *    - Line items rendered with quantities, unit prices, line totals, and item notes
 * 6. Step 2: KOT Reprint Workflow
 *    - handleReprintOnlineKOT exposed globally
 *    - In-flight debounce prevents duplicate execution
 *    - Staff permission check (print_kot)
 *    - Passes { isReprint: true, roundNumber } to printKOT
 *    - Never creates new order or alters payment status
 * 7. Step 3: Multi-Conjunction Search and Filters
 *    - Filter by Source: All, Website, Table QR
 *    - Filter by Status: All, Pending, Preparing, Ready, Completed, Cancelled
 *    - Filter by Date: All, Today, Yesterday
 *    - Realtime Search across order number, customer name, phone, table number, notes
 *    - Filter persistence during realtime updates
 * 8. Step 4: Completed Order History & On-Demand Item Fetching
 *    - Safe access to view completed and delivered online orders
 *    - Calls ensureOrderItemsLoaded for on-demand line item loading
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTestEnvironment } from './test-env-guard.mjs';
import { getOrderSource, isExternalOrder, ORDER_SOURCES } from '../../frontend/src/lib/order-source.js';

assertTestEnvironment({ runnerName: 'Suite 46: Order Detail Drawer & Advanced Management (Phase 6)' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');

const adminHtml = fs.readFileSync(path.join(rootDir, 'frontend/admin.html'), 'utf8');
const adminJs = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.js'), 'utf8');
const adminCss = fs.readFileSync(path.join(rootDir, 'frontend/src/admin.css'), 'utf8');

describe('SUITE 46: ORDER DETAIL DRAWER & ADVANCED MANAGEMENT (PHASE 6)', () => {

  // ─────────────────────────────────────────────────────────────
  // 1. Drawer Architecture & Overlay Structure
  // ─────────────────────────────────────────────────────────────
  describe('1. Order Detail Drawer Architecture & DOM Overlay', () => {
    it('1.1 Drawer exists as top-level overlay elements in admin.html', () => {
      assert.ok(adminHtml.includes('id="billing-detail-view"'), 'Must have #billing-detail-view in admin.html');
      assert.ok(adminHtml.includes('id="billing-detail-drawer-backdrop"'), 'Must have #billing-detail-drawer-backdrop in admin.html');
      assert.ok(adminHtml.includes('id="order-detail-title"'), 'Must have #order-detail-title');
      assert.ok(adminHtml.includes('id="order-detail-content"'), 'Must have #order-detail-content');
    });

    it('1.2 Drawer is placed at global level, not nested inside display:none panel-order-detail', () => {
      const panelOrderDetailIdx = adminHtml.indexOf('id="panel-order-detail"');
      const drawerIdx = adminHtml.indexOf('id="billing-detail-view"');
      // Must be outside or after panel-order-detail near end of body
      assert.ok(drawerIdx > panelOrderDetailIdx, 'Drawer must be outside panel-order-detail at global overlay level');
    });

    it('1.3 Exposes openOrderDetailDrawer, closeOrderDetailDrawer and isOrderDetailDrawerOpen globally', () => {
      assert.ok(adminJs.includes('window.openOrderDetailDrawer = openOrderDetailDrawer'), 'openOrderDetailDrawer must be on window');
      assert.ok(adminJs.includes('window.closeOrderDetailDrawer = closeOrderDetailDrawer'), 'closeOrderDetailDrawer must be on window');
      assert.ok(adminJs.includes('window.isOrderDetailDrawerOpen = isOrderDetailDrawerOpen'), 'isOrderDetailDrawerOpen must be on window');
    });

    it('1.4 Close buttons and backdrop click dismiss drawer cleanly', () => {
      assert.match(adminJs, /\$\('billing-detail-back-btn'\)\?\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?closeOrderDetailDrawer/, 'Back button must close drawer');
      assert.match(adminJs, /\$\('billing-detail-close-btn'\)\?\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?closeOrderDetailDrawer/, 'Close button must close drawer');
      assert.match(adminJs, /\$\('billing-detail-drawer-backdrop'\)\?\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?closeOrderDetailDrawer/, 'Backdrop click must close drawer');
    });

    it('1.5 Online order cards trigger drawer via delegated click listener with pointer cursor', () => {
      assert.match(adminJs, /grid\.addEventListener\('click',\s*\(e\)\s*=>\s*\{[\s\S]*?openOrderDetailDrawer\(card\.dataset\.orderId\)/, 'Must have delegated click on online-orders-grid to open drawer');
      assert.match(adminCss, /\.online-order-card\s*\{[\s\S]*?cursor:\s*pointer/, '.online-order-card must have cursor: pointer in admin.css');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Customer Information Presentation
  // ─────────────────────────────────────────────────────────────
  describe('2. Customer Information Presentation', () => {
    it('2.1 Displays customer name with fallback and XSS escaping', () => {
      assert.match(adminJs, /order\.customer_name\s*\|\|\s*\(isTable\s*\?\s*`Table \$\{roundInfo\.tableNumber \|\| 'Guest'\}`\s*:\s*'Online Customer'\)/, 'Must display customer name or Table guest fallback');
      assert.match(adminJs, /escapeHtml\(order\.customer_name/, 'Must escape customer name');
    });

    it('2.2 Renders customer phone with clickable tel: link', () => {
      assert.match(adminJs, /<a\s+href="tel:\$\{order\.customer_phone\s*\|\|\s*''\}"/, 'Must render clickable tel: anchor for phone number');
    });

    it('2.3 Displays delivery address, area, landmark, and delivery instructions for delivery orders', () => {
      assert.match(adminJs, /escapeHtml\(parsedMeta\.address\s*\|\|\s*'Not specified'\)/, 'Must display delivery address');
      assert.match(adminJs, /escapeHtml\(parsedMeta\.area\)/, 'Must display delivery area when present');
      assert.match(adminJs, /escapeHtml\(order\.landmark\s*\|\|\s*'—'\)/, 'Must display landmark');
      assert.match(adminJs, /escapeHtml\(order\.delivery_notes\s*\|\|\s*'No delivery notes'\)/, 'Must display delivery notes');
    });

    it('2.4 Displays customer instructions box when customNote is present', () => {
      assert.match(adminJs, /Customer Instructions/, 'Must have customer instructions section');
      assert.match(adminJs, /escapeHtml\(parsedMeta\.customNote\)/, 'Must render custom customer instructions note');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Order Information & Unique Identifiers
  // ─────────────────────────────────────────────────────────────
  describe('3. Order Information & Unique Identifiers', () => {
    it('3.1 Formats daily order number with #ORD- prefix', () => {
      assert.match(adminJs, /#ORD-\$\{formatDailyOrderNumber\(order\)\}/, 'Must format order number with #ORD-');
    });

    it('3.2 Displays Order UUID with 1-click clipboard copy button', () => {
      assert.match(adminJs, /navigator\.clipboard\.writeText\('\$\{order\.id\}'\)/, 'Must include copy button for Order UUID');
      assert.match(adminJs, /Order UUID copied to clipboard!/, 'Must notify user when UUID is copied');
    });

    it('3.3 Displays source badge, order type, and relative elapsed time', () => {
      assert.match(adminJs, /\$\{badgeMeta\.icon\}\s*\$\{badgeMeta\.label\}/, 'Must display source badge icon and label');
      assert.match(adminJs, /isTable\s*\?\s*'Dine-In Table QR'\s*:\s*\(isDelivery\s*\?\s*'Website Delivery'\s*:\s*'Website Pickup'\)/, 'Must display clear human-readable order type');
      assert.match(adminJs, /timeSince\(order\.created_at\)/, 'Must display relative time elapsed since order was created');
    });

    it('3.4 Renders payment badge via getOnlineOrderPaymentBadge', () => {
      assert.match(adminJs, /const payBadgeObj = getOnlineOrderPaymentBadge\(order\)/, 'Must call getOnlineOrderPaymentBadge in renderOrderDetail');
      assert.match(adminJs, /\$\{payBadgeObj\.badgeHtml\}/, 'Must render payment badge HTML in order info');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Table QR Session & Multi-Round Inspection
  // ─────────────────────────────────────────────────────────────
  describe('4. Table QR Session & Multi-Round Inspection', () => {
    it('4.1 Extracts table number, zone, round number, and parent order', () => {
      assert.match(adminJs, /const roundInfo = getTableRoundInfo\(order,\s*orders\)/, 'Must extract table round info');
      assert.match(adminJs, /Round \$\{roundInfo\.roundNumber\s*\|\|\s*1\}/, 'Must display round number');
      assert.match(adminJs, /roundInfo\.tableZone\s*\|\|\s*order\.table_zone\s*\|\|\s*'INDOOR'/, 'Must display table zone');
      assert.match(adminJs, /roundInfo\.parentOrderId\s*\?\s*`#ORD-\$\{roundInfo\.parentOrderId\}`\s*:\s*'Round 1 \(Initial\)'/, 'Must display parent order reference');
    });

    it('4.2 Groups session rounds and renders interactive 1-click inspect buttons', () => {
      assert.match(adminJs, /All Rounds in this Session/, 'Must render all rounds in session container');
      assert.match(adminJs, /renderOrderDetail\('\$\{sr\.id\}'\)/, 'Must allow 1-click inspection of any round in the session');
      assert.match(adminJs, /CURRENT/, 'Must highlight the current active round in the session rounds list');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Authoritative Billing Breakdown
  // ─────────────────────────────────────────────────────────────
  describe('5. Authoritative Billing Breakdown', () => {
    it('5.1 Reads stored authoritative financial values without recalculating from scratch', () => {
      assert.match(adminJs, /const sub = Number\(order\.subtotal \?\? itemsSubtotal \?\? 0\)/, 'Must read stored subtotal');
      assert.match(adminJs, /const disc = Number\(order\.discount_amount \?\? parsedMeta\.discountAmt \?\? 0\)/, 'Must read stored discount');
      assert.match(adminJs, /const cgst = Number\(order\.cgst \?\? \(taxable \* 0\.025\)\)/, 'Must read stored CGST');
      assert.match(adminJs, /const sgst = Number\(order\.sgst \?\? \(taxable \* 0\.025\)\)/, 'Must read stored SGST');
      assert.match(adminJs, /const pkg = Number\(order\.packaging_fee \?\? 0\)/, 'Must read stored packaging fee');
      assert.match(adminJs, /const del = Number\(order\.delivery_fee \?\? parsedMeta\.deliveryFee \?\? 0\)/, 'Must read stored delivery fee');
      assert.match(adminJs, /const round = Number\(order\.round_off \?\? 0\)/, 'Must read stored round off');
      assert.match(adminJs, /const grand = Number\(order\.total_amount/, 'Must read stored grand total');
    });

    it('5.2 Zero database mutation or overwrite of stored financial columns', () => {
      // Find renderOrderDetail function body
      const fnStart = adminJs.indexOf('async function renderOrderDetail(');
      assert.ok(fnStart > 0, 'renderOrderDetail function must exist');
      const fnEnd = adminJs.indexOf('function renderOrderDetailPicker(', fnStart);
      const fnBody = adminJs.substring(fnStart, fnEnd > 0 ? fnEnd : fnStart + 5000);
      assert.ok(!fnBody.includes(".from('orders').update"), 'renderOrderDetail must never write or update orders table');
    });

    it('5.3 Renders line items with item name, quantity, unit price, and line total', () => {
      assert.match(adminJs, /<th>Item<\/th>\s*<th>Qty<\/th>\s*<th>Unit Price<\/th>\s*<th>Line Total<\/th>/, 'Must have items table header');
      assert.match(adminJs, /parseItemNameAndNotes\(i\.item_name \|\| i\.name\)/, 'Must parse item name and item-specific notes');
      assert.match(adminJs, /📝 \$\{escapeHtml\(notes\)\}/, 'Must render item-level notes when present');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 6. KOT Reprint Workflow
  // ─────────────────────────────────────────────────────────────
  describe('6. KOT Reprint Workflow', () => {
    it('6.1 Exposes handleReprintOnlineKOT globally', () => {
      assert.ok(adminJs.includes('export async function handleReprintOnlineKOT'), 'handleReprintOnlineKOT must be exported');
      assert.ok(adminJs.includes('window.handleReprintOnlineKOT = handleReprintOnlineKOT'), 'handleReprintOnlineKOT must be on window');
    });

    it('6.2 Enforces staff authorization check for print_kot', () => {
      assert.match(adminJs, /if\s*\(!canStaffPerformOnlineAction\('print_kot'\)\)\s*\{[\s\S]*?Permission Denied/, 'Must check staff permission for print_kot');
    });

    it('6.3 In-flight debounce prevents duplicate simultaneous clicks', () => {
      assert.match(adminJs, /const actionKey = `kot:\$\{orderId\}`/, 'Must use actionKey for KOT debounce');
      assert.match(adminJs, /if\s*\(inFlightOnlineActionIds\.has\(actionKey\)\)\s*\{[\s\S]*?Debouncing/, 'Must debounce in-flight KOT reprint');
    });

    it('6.4 Calls printKOT with isReprint: true and roundNumber', () => {
      assert.match(adminJs, /await printKOT\(order,\s*items,\s*\{\s*isReprint:\s*true,\s*roundNumber\s*\}\)/, 'Must pass isReprint: true and roundNumber to printKOT');
    });

    it('6.5 Never creates a new order in database or alters payment status', () => {
      const fnStart = adminJs.indexOf('export async function handleReprintOnlineKOT(');
      assert.ok(fnStart > 0, 'handleReprintOnlineKOT function must exist');
      const fnEnd = adminJs.indexOf('export async function handleOpenOnlineOrderInPos(', fnStart);
      const fnBody = adminJs.substring(fnStart, fnEnd > 0 ? fnEnd : fnStart + 1500);
      assert.ok(!fnBody.includes(".from('orders').insert"), 'handleReprintOnlineKOT must never insert orders');
      assert.ok(!fnBody.includes("payment_status = 'paid'"), 'handleReprintOnlineKOT must never alter payment_status');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 7. Multi-Conjunction Search & Filters
  // ─────────────────────────────────────────────────────────────
  describe('7. Multi-Conjunction Search & Filters', () => {
    it('7.1 Supports Source filter (all, website, table_qr)', () => {
      assert.ok(adminJs.includes("if (onlineSourceFilter === 'website')"), 'Must filter website orders');
      assert.ok(adminJs.includes("else if (onlineSourceFilter === 'table_qr')"), 'Must filter table_qr orders');
    });

    it('7.2 Supports Status filter (all, pending, preparing, ready, completed, cancelled)', () => {
      assert.ok(adminJs.includes("if (onlineStatusFilter === 'pending')"), 'Must filter pending orders');
      assert.ok(adminJs.includes("else if (onlineStatusFilter === 'preparing')"), 'Must filter preparing orders');
      assert.ok(adminJs.includes("else if (onlineStatusFilter === 'ready')"), 'Must filter ready orders');
      assert.ok(adminJs.includes("else if (onlineStatusFilter === 'completed')"), 'Must filter completed/delivered orders');
      assert.ok(adminJs.includes("else if (onlineStatusFilter === 'cancelled')"), 'Must filter cancelled orders');
    });

    it('7.3 Supports Date filter (all, today, yesterday)', () => {
      assert.ok(adminJs.includes("export let onlineDateFilter = 'all'"), 'onlineDateFilter must be exported');
      assert.ok(adminJs.includes('export function setOnlineDateFilter(filter)'), 'setOnlineDateFilter must be exported');
      assert.ok(adminJs.includes("if (onlineDateFilter === 'today')"), 'Must filter today orders');
      assert.ok(adminJs.includes("else if (onlineDateFilter === 'yesterday')"), 'Must filter yesterday orders');
    });

    it('7.4 Date filter pills rendered in admin.html with data-date attributes', () => {
      assert.ok(adminHtml.includes('id="online-date-filter-pills"'), 'Must have #online-date-filter-pills container');
      assert.ok(adminHtml.includes('data-date="all"'), 'Must have data-date="all"');
      assert.ok(adminHtml.includes('data-date="today"'), 'Must have data-date="today"');
      assert.ok(adminHtml.includes('data-date="yesterday"'), 'Must have data-date="yesterday"');
    });

    it('7.5 Realtime Search query checks order number, customer name, phone, table number, notes', () => {
      assert.match(adminJs, /orderNum\.includes\(q\)\s*\|\|\s*custName\.includes\(q\)\s*\|\|\s*custPhone\.includes\(q\)\s*\|\|\s*tableNum === q\s*\|\|\s*notes\.includes\(q\)/, 'Realtime search must match orderNum, custName, custPhone, tableNum, and notes');
    });

    it('7.6 Filters remain active during realtime updates', () => {
      assert.match(adminJs, /handleRealtimeOrderEvent[\s\S]*?renderOnlineOrdersPanel\(\)/, 'Must re-render online orders panel on realtime order event preserving filters');
      assert.match(adminJs, /handleRealtimeOrderItemEvent[\s\S]*?renderOnlineOrdersPanel\(\)/, 'Must re-render online orders panel on realtime item event preserving filters');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 8. Completed Order History & On-Demand Item Fetching
  // ─────────────────────────────────────────────────────────────
  describe('8. Completed Order History & On-Demand Item Fetching', () => {
    it('8.1 Completed filter surfaces delivered and completed orders', () => {
      assert.match(adminJs, /list = list\.filter\(o => o\.status === 'delivered' \|\| o\.status === 'completed'\)/, 'Completed filter must include both delivered and completed orders');
    });

    it('8.2 Loads line items on-demand before rendering detail', () => {
      assert.match(adminJs, /await ensureOrderItemsLoaded\(\[order\.id\]\)/, 'Must call ensureOrderItemsLoaded before reading items in renderOrderDetail');
    });

    it('8.3 Allows loading historical order into POS workstation for review without modifying payment', () => {
      assert.match(adminJs, /handleOpenOnlineOrderInPos\('\$\{order\.id\}'\)/, 'Must provide handleOpenOnlineOrderInPos button in drawer');
    });
  });
});

