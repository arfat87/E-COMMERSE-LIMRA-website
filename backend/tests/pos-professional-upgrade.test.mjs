/**
 * LIMRA POS PROFESSIONAL UPGRADE — VERIFICATION TEST SUITE
 *
 * Covers the 9 upgrade requirements:
 * 1. POS Billing minimal redesign + Dine-In Waiter attribution & analytics
 * 2. Bill print MRP vs Actual discount breakdown (thermal ESC/POS + HTML receipts)
 * 3. Dedicated editable Customer List section + profile tap-to-view history
 * 4. Hold section editable table number reassignment
 * 5. Hold section fast/quick item add UX
 * 6. Online Order section strict Website + Table QR filtering
 * 7. Orders Hub visual redesign with 100% preserved IDs/logic hooks
 * 8. Menu & Catalog professional redesign with preserved card controls
 * 9. Top global search removal & clean header bar
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getOrderSource,
  isExternalOrder,
  ORDER_SOURCES
} from '../../frontend/src/lib/order-source.js';
import { buildEscPosBill } from '../../frontend/src/lib/escpos.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../../');

const adminHtml = fs.readFileSync(path.join(ROOT_DIR, 'frontend/admin.html'), 'utf8');
const adminJs = fs.readFileSync(path.join(ROOT_DIR, 'frontend/src/admin.js'), 'utf8');
const adminCss = fs.readFileSync(path.join(ROOT_DIR, 'frontend/src/admin.css'), 'utf8');

describe('LIMRA POS Professional Upgrade Suite (9 Requirements)', () => {
  it('Req #9: Removes top global search input and renders clean workspace header', () => {
    assert.ok(!adminHtml.includes('id="global-search"'), 'Global search input #global-search must be removed from admin.html');
    assert.ok(adminHtml.includes('class="adm-header-brand-bar"'), 'Clean header brand bar must exist');
    assert.ok(adminHtml.includes('id="adm-header-title"'), 'Workspace title element #adm-header-title must exist');
  });

  it('Req #6: Strict Online Orders filtering blocks POS/Waiter/Hold orders and keeps Website & Table QR orders', () => {
    const posWaiterDineIn = {
      id: 'ord-pos-1',
      order_type: 'table',
      notes: '[WAITER: Waiter-1] [TABLE: 4] | Walk-in guest',
      idempotency_key: 'pos_hold_123456'
    };
    const posUnmarkedDelivery = {
      id: 'ord-pos-2',
      order_type: 'delivery',
      notes: 'Delivery charge: ₹30 | Regular guest'
    };
    const posBillOrder = {
      id: 'ord-pos-3',
      order_type: 'pickup',
      notes: '[FINAL_BILL] Counter takeaway',
      idempotency_key: 'pos_bill_abc'
    };
    const websiteOrder = {
      id: 'ord-web-1',
      order_type: 'delivery',
      source: 'website',
      notes: '[WEBSITE_ORDER] Distance: 3km | Area: Sector 2'
    };
    const tableQrOrder = {
      id: 'ord-qr-1',
      order_type: 'table',
      source: 'table_qr',
      notes: '[TABLE_QR] [TABLE: 6] [ROUND: 1]'
    };

    assert.equal(getOrderSource(posWaiterDineIn), ORDER_SOURCES.POS_DINE_IN);
    assert.equal(isExternalOrder(posWaiterDineIn), false);
    assert.equal(isExternalOrder(posUnmarkedDelivery), false);
    assert.equal(isExternalOrder(posBillOrder), false);

    assert.equal(isExternalOrder(websiteOrder), true);
    assert.equal(isExternalOrder(tableQrOrder), true);
    assert.equal(
      isExternalOrder(websiteOrder, { cashierCreatedOrderIds: new Set(['ord-web-1']) }),
      false,
      'Cashier-created order IDs must always be excluded from external online orders'
    );

    assert.ok(
      adminJs.includes('isExternalOrder(o, { cashierCreatedOrderIds })'),
      'admin.js must pass { cashierCreatedOrderIds } when filtering online orders'
    );
  });

  it('Req #1: POS Billing includes Dine-In Waiter attribution and filterable Waiter Performance modal', () => {
    for (const id of [
      'pos-waiter-select',
      'pos-waiter-quick-pills',
      'adm-waiter-report-modal',
      'waiter-report-period-pills',
      'waiter-filter-date',
      'waiter-filter-from',
      'waiter-filter-to',
      'waiter-filter-month',
      'waiter-filter-year',
      'waiter-report-waiter-filter'
    ]) {
      assert.ok(adminHtml.includes(`id="${id}"`), `Missing Waiter attribution/report element #${id}`);
    }
    assert.ok(adminJs.includes('[WAITER:'), 'admin.js must tag orders with [WAITER: ...] metadata');
    assert.ok(adminJs.includes('renderWaiterReport'), 'admin.js must implement renderWaiterReport');
  });

  it('Req #2: Bill print prints MRP vs Actual discount while keeping Actual selling rate as billed amount', () => {
    const raw = buildEscPosBill(
      {
        order_number: '101',
        order_type: 'table',
        table_number: '5',
        total_amount: 714
      },
      [
        { item_name: 'Special Mutton Biryani', quantity: 1, unit_price: 680, mrp: 700, gst_rate: 5 }
      ]
    );
    assert.ok(raw.includes('680.00'), 'Receipt must bill actual price 680.00');
    assert.ok(raw.includes('MRP:700') && raw.includes('Disc:-20') && raw.includes('Net:680'), 'Thermal ESC/POS receipt must print MRP:700 Disc:-20 Net:680 breakdown');
    assert.ok(raw.includes('YOU SAVED (MRP)'), 'Thermal ESC/POS receipt must display total MRP savings');

    assert.ok(adminJs.includes('resolveItemMrpPricing'), 'admin.js must define resolveItemMrpPricing');
    assert.ok(adminJs.includes('YOU SAVED ON MRP'), 'HTML receipt/bill preview must display YOU SAVED ON MRP');
  });

  it('Req #3: Dedicated editable Customer List section and tap-to-view history modal exist', () => {
    assert.ok(adminHtml.includes('data-panel="customers"'), 'Sidebar must include Customers nav link');
    assert.ok(adminHtml.includes('id="customers-add-btn"'), 'Customers panel must include Add Customer button');
    assert.ok(adminHtml.includes('id="adm-customer-edit-modal"'), 'Customer edit modal must exist');
    assert.ok(adminHtml.includes('id="adm-customer-history-modal"'), 'Customer history modal must exist');
    assert.ok(adminJs.includes('limra_customer_profiles_v1'), 'Customer overrides/manual profiles must persist cleanly');
    assert.ok(adminJs.includes('openCustomerHistoryModal'), 'Tapping customer card opens customer history modal');
    assert.ok(adminJs.includes('openCustomerEditModal'), 'Customer edit modal handler must exist');
  });

  it('Req #4 & #5: Hold orders support table switching while on Hold and rapid item quick-add UX', () => {
    assert.ok(adminHtml.includes('id="hold-modal-table-switcher"'), 'Hold edit modal must have table switcher select');
    assert.ok(adminHtml.includes('id="hold-modal-veg-btn"'), 'Hold quick-add must include Veg Only toggle');
    assert.ok(adminJs.includes('reassignHoldTableInline'), 'Hold panels must wire inline table reassignment');
    assert.ok(adminJs.includes('hold-table-reassign-select'), 'Hold orders card must include table reassignment dropdown');
    assert.ok(adminJs.includes('hold-fast-inc') && adminJs.includes('hold-fast-dec'), 'Hold quick-add grid must support inline fast +/- steppers');
  });

  it('Req #7: Orders Hub redesign preserves all functional IDs, subnav links, and table targets', () => {
    assert.ok(adminHtml.includes('orders-hub-redesign'), 'Orders Hub panels must use .orders-hub-redesign');
    for (const id of [
      'orders-export-csv-btn',
      'orders-kpi-total',
      'orders-kpi-online',
      'orders-kpi-table',
      'orders-kpi-active',
      'tab-orders-live',
      'tab-orders-bills',
      'orders-bills-count-badge',
      'order-type-pills',
      'orders-status-filter',
      'orders-payment-filter',
      'orders-date-filter',
      'orders-search',
      'orders-summary-count',
      'orders-bulk-delete-btn',
      'orders-summary-amount',
      'orders-select-all',
      'orders-table-body',
      'orders-pagination',
      'hold-stat-count',
      'hold-stat-value',
      'hold-stat-oldest',
      'hold-orders-search',
      'hold-orders-container',
      'closed-orders-table-body'
    ]) {
      assert.ok(adminHtml.includes(`id="${id}"`), `Orders Hub preserved ID #${id} must exist`);
    }
  });

  it('Req #8: Menu & Catalog panels use professional catalog styling with intact dish card controls', () => {
    assert.ok(adminHtml.includes('catalog-hub-redesign'), 'Catalog panels must use .catalog-hub-redesign');
    for (const id of ['foods-grid', 'combos-grid', 'coupons-grid', 'places-table-body']) {
      assert.ok(adminHtml.includes(`id="${id}"`), `Catalog container #${id} must exist`);
    }
    assert.ok(adminJs.includes('adm-toggle-available') && adminJs.includes('adm-food-btn-edit'), 'Dish card interactive controls must stay intact');
    assert.ok(adminCss.includes('.catalog-hub-redesign .adm-food-card'), 'Catalog CSS must style dish cards cleanly');
  });

  it('Phase 2 Req #1: Dedicated Staff Manager section manages staff duties, waiters, and waiter history', () => {
    assert.ok(adminHtml.includes('data-panel="staff-manager"'), 'Sidebar must expose Staff Manager button');
    assert.ok(adminHtml.includes('id="panel-staff-manager"'), 'Staff Manager panel must exist in admin.html');
    for (const id of [
      'sm-add-staff-btn',
      'sm-quick-add-waiter-btn',
      'sm-waiter-chips-bar',
      'sm-cards-grid',
      'sm-table-body',
      'sm-history-period-pills',
      'sm-history-waiter-filter',
      'sm-history-cards',
      'sm-history-tbody'
    ]) {
      assert.ok(adminHtml.includes(`id="${id}"`), `Staff Manager element #${id} must exist`);
    }
    assert.ok(adminHtml.includes('<option value="Waiter">Waiter</option>'), 'Staff modal role dropdown must include Waiter');
    assert.ok(adminJs.includes("'staff-manager'"), 'RBAC & switchPanel must wire staff-manager workspace');
    assert.ok(adminJs.includes('renderStaffManagerPanel') && adminJs.includes('renderSmWaiterHistory'), 'Staff Manager render & history functions must exist');
  });

  it('Phase 2 Req #2: POS Billing customer, table, waiter, and delivery meta bar is cleanly rearranged', () => {
    assert.ok(adminHtml.includes('id="pos-customer-strip"'), 'Customer strip #pos-customer-strip must exist');
    assert.ok(adminHtml.includes('class="pos-cust-section-tag"'), 'Rearranged customer section label must exist');
    assert.ok(adminHtml.includes('class="pos-cust-field-label"'), 'Explicit Name / Mobile field labels must exist');
    assert.ok(adminCss.includes('grid-template-columns: auto minmax(180px, 1.15fr) minmax(170px, 1fr) auto;'), 'Customer strip uses crisp responsive grid layout');
    for (const id of ['pos-customer-name', 'pos-customer-phone', 'pos-cust-hint', 'pos-customer-suggestions', 'pos-table-number', 'pos-waiter-select']) {
      assert.ok(adminHtml.includes(`id="${id}"`), `POS meta bar preserved ID #${id} must exist`);
    }
  });

  it('Phase 2 Req #3: Top header removes Printer Off, Adjust Bill Size, and Daily Bill & Report clutter buttons', () => {
    assert.ok(!adminHtml.includes('id="printer-status"'), 'Removed #printer-status button from top header');
    assert.ok(!adminHtml.includes('id="btn-quick-bill-adjust"'), 'Removed #btn-quick-bill-adjust button from top header');
    assert.ok(!adminHtml.includes('id="btn-admin-header-sales-report"'), 'Removed #btn-admin-header-sales-report button from top header');
  });

  it('Phase 3 Req #1: POS Billing topbar removes duplicate branding and redundant quick-link clutter', () => {
    const topbarMatch = adminHtml.match(/<header class="pos-canva-topbar">([\s\S]*?)<\/header>/);
    assert.ok(topbarMatch, '.pos-canva-topbar header must exist');
    const topbarHtml = topbarMatch[1];
    assert.ok(!topbarHtml.includes('LIMRA Restaurant'), 'Duplicate LIMRA brand title must be removed from POS topbar');
    assert.ok(!topbarHtml.includes('id="pos-quick-held-btn"'), 'Redundant Held Orders button must be removed from POS topbar');
    assert.ok(!topbarHtml.includes('id="pos-quick-history-btn"'), 'Redundant Orders List button must be removed from POS topbar');
    assert.ok(!topbarHtml.includes('id="pos-waiter-report-btn"'), 'Duplicate Waiter Report button must be removed from POS topbar');
    assert.ok(!topbarHtml.includes('id="pos-quick-refresh-btn"'), 'Refresh icon button must be removed from POS topbar');
    assert.ok(!topbarHtml.includes('id="pos-close-btn"'), 'Close POS button must be removed from POS topbar');
    assert.ok(!adminHtml.includes('id="pos-add-waiter-btn"') && !adminHtml.includes('id="pos-waiter-report-btn"'), '+ Waiter and Waiter Stats buttons must be removed from POS Billing');
    assert.ok(topbarHtml.includes('id="pos-type-selector"'), 'Order type switcher remains in slim topbar');
    assert.ok(adminCss.includes('height: 40px;') && adminCss.includes('flex: 0 0 40px;'), 'POS topbar uses compact 40px height to maximize menu area');
  });

  it('Phase 3 Req #2: Menu & Catalog has Add Category support, top subnav bar, and compact KPIs', () => {
    assert.ok(adminHtml.includes('id="foods-add-category-btn"'), 'Menu & Catalog header must expose + Add Category button');
    assert.ok(adminHtml.includes('id="adm-add-category-modal"'), 'Custom Menu Category modal must exist');
    assert.ok(adminHtml.includes('catalog-top-subnav') && adminHtml.includes('data-subnav-panel="foods"'), 'Catalog panels must have consolidated subnav at top');
    assert.ok(adminHtml.includes('catalog-kpi-compact'), 'Menu KPI cards must use compact .catalog-kpi-compact layout');
    assert.ok(adminJs.includes('hydrateCustomMenuCategories') && adminJs.includes('limra_custom_menu_categories_v1'), 'Custom menu categories persist and sync with filters/modals');
  });

  it('Phase 4: POS dish tiles are compact and Delivery bar uses slim single-row layout', () => {
    assert.ok(adminCss.includes('height: 158px !important;') && adminCss.includes('height: 74px !important;'), 'POS dish tiles use compact 158px card and 74px image height');
    assert.ok(adminHtml.includes('pos-delivery-input-wrap') && adminHtml.includes('pos-quick-places-strip'), 'Delivery area and address use compact inline strip layout');
    assert.ok(adminCss.includes('.pos-quick-places-strip') && adminCss.includes('flex-wrap: nowrap;'), 'Delivery quick places strip stays single-line scrollable');
  });

  it('Phase 5: Global .adm-header is hidden in POS Billing so Dine-In/Takeaway/Delivery starts at the top', () => {
    const headerPosMatch = adminCss.match(/body\.pos-mode-active\s+\.adm-header\s*\{([^}]*)\}/);
    assert.ok(headerPosMatch && headerPosMatch[1].includes('display: none !important'), 'POS Billing must hide global .adm-header above order types');
    const contentPosMatch = adminCss.match(/body\.pos-mode-active\s+\.adm-content\s*\{([^}]*)\}/);
    assert.ok(contentPosMatch && contentPosMatch[1].includes('100vh !important'), 'POS content must expand to full 100vh height');
  });

  it('Phase 6: Hold Add Items modal includes Compact ON/OFF toggle and photo dish tiles', () => {
    assert.ok(adminHtml.includes('id="hold-modal-tile-mode-btn"'), 'Hold Add Items modal must have Compact toggle button');
    assert.ok(adminJs.includes('setHoldModalTileMode') && adminJs.includes('limra_hold_tile_mode'), 'Hold Add Items modal persists and toggles compact/photo dish mode');
    assert.ok(adminJs.includes('hold-dish-photo-tile') && adminJs.includes('hold-dish-img-box'), 'Normal mode in Hold Add Items renders photo dish cards');
  });

  it('Phase 7: Printed bills, Hold edit, and Closed edit preserve Cold Coffee / Coffee items (no unanchored fee regex)', () => {
    assert.ok(!adminJs.includes('!/delivery|discount|tax|fee/i.test'), 'Must not use unanchored /delivery|discount|tax|fee/i regex that drops Cold Coffee');
    assert.ok(adminJs.includes('(allItems || []).filter(isFoodDishItem)'), 'generateBillWithTaxHtml uses anchored isFoodDishItem filter');
    assert.ok(adminJs.includes('(items || []).filter(isFoodDishItem)'), 'printOrderReceiptWithTax filters ESC/POS & HTML items consistently with isFoodDishItem');
  });
});
