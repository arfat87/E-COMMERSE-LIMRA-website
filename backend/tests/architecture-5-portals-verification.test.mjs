import "./test-env-guard.mjs";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";

import {
  CASHIER_DRAFT_KEY,
  computeCashierDailyMetrics,
  filterCashierCatalog,
  saveCashierDraft,
  loadCashierDraft
} from "../../frontend/src/portals/cashier-portal.js";
import {
  getTableZone,
  formatElapsedMinutes,
  buildWaiterKotNotes
} from "../../frontend/src/portals/waiter-portal.js";
import {
  computeDistanceAndEtaKm,
  buildUpiPaymentUri,
  summarizeRiderLedger
} from "../../frontend/src/portals/delivery-portal.js";
import { filterRegisteredCustomers } from "../../frontend/src/pos/customer-data-portal.js";
import { TOGGLE_CATALOG } from "../../frontend/src/pos/master-access-control.js";
import { DEFAULT_ROLE_SECTION_TOGGLES } from "../api/lib/auth-middleware.js";
import { PORTAL_META } from "../../frontend/src/portals/portal-auth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../..");
const read = (relPath) => fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8");

function listJsFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsFilesRecursive(full));
    } else if (entry.isFile() && /\.(js|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("QA ARCHITECTURE VERIFICATION — 5 PORTALS & CUSTOMER WEBSITE", () => {
  let origLocalStorageDescriptor;

  beforeEach(() => {
    origLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  });

  afterEach(() => {
    if (origLocalStorageDescriptor) {
      Object.defineProperty(globalThis, "localStorage", origLocalStorageDescriptor);
    } else {
      delete globalThis.localStorage;
    }
  });

  // ── 1. Cashier Portal ────────────────────────────────────────────────────────
  describe("1. Cashier Portal (/cashier)", () => {
    it("computeCashierDailyMetrics aggregates Cash/UPI/Card/Split sales, excludes cancelled/voided, and computes expectedCash", () => {
      const orders = [
        { id: "1", order_type: "takeaway", payment_status: "paid", payment_method: "cash", total_amount: 300, status: "delivered" },
        { id: "2", order_type: "delivery", payment_status: "paid", payment_method: "upi", total_amount: 450, status: "delivered" },
        { id: "3", order_type: "table", payment_status: "paid", payment_method: "card", total_amount: 250, status: "delivered" },
        {
          id: "4",
          order_type: "takeaway",
          payment_status: "paid",
          payment_method: "mixed",
          total_amount: 500,
          notes: "[SPLIT_CASH: 200] [SPLIT_UPI: 200] [SPLIT_CARD: 100]",
          status: "delivered"
        },
        { id: "5", order_type: "table", payment_status: "unpaid", total_amount: 180, status: "preparing" },
        { id: "6", order_type: "takeaway", payment_status: "paid", payment_method: "cash", total_amount: 999, status: "cancelled" },
        { id: "7", order_type: "takeaway", payment_status: "paid", payment_method: "cash", total_amount: 888, notes: "[VOIDED] mistake" }
      ];

      const metrics = computeCashierDailyMetrics(orders, 1000);
      assert.equal(metrics.totalOrders, 5);
      assert.equal(metrics.cancelledOrders, 2);
      assert.equal(metrics.paidOrders, 4);
      assert.equal(metrics.unpaidOrders, 1);
      assert.equal(metrics.totalSales, 1680);
      assert.equal(metrics.cashSales, 500);
      assert.equal(metrics.upiSales, 650);
      assert.equal(metrics.cardSales, 350);
      assert.equal(metrics.openingCash, 1000);
      assert.equal(metrics.expectedCash, 1500);
      assert.equal(metrics.byChannel.table.count, 2);
      assert.equal(metrics.byChannel.takeaway.count, 2);
      assert.equal(metrics.byChannel.delivery.count, 1);
    });

    it("filterCashierCatalog filters by query, category (including noodles alias), and veg/nonveg diet", () => {
      const sample = [
        { id: 1, name: "Chicken Biryani", category: "nonveg-rice", sku: "CB01" },
        { id: 2, name: "Paneer Butter Masala", category: "veg-curry", sku: "PB02" },
        { id: 3, name: "Veg Hakka Noodles", category: "chinese-noodles", sku: "VN03" }
      ];

      assert.equal(filterCashierCatalog(sample, { query: "biryani" }).length, 1);
      assert.equal(filterCashierCatalog(sample, { query: "PB02" })[0].id, 2);
      assert.equal(filterCashierCatalog(sample, { category: "noodles" })[0].id, 3);
      assert.equal(filterCashierCatalog(sample, { diet: "veg" }).length, 2);
      assert.equal(filterCashierCatalog(sample, { diet: "nonveg" }).length, 1);
    });

    it("saveCashierDraft / loadCashierDraft persists and clears limra_pos_cart_draft safely", () => {
      const store = new Map();
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => store.set(k, String(v)),
          removeItem: (k) => store.delete(k)
        }
      });

      assert.equal(CASHIER_DRAFT_KEY, "limra_pos_cart_draft");
      assert.equal(loadCashierDraft(), null);

      const ok = saveCashierDraft({ orderType: "table", tableNumber: 4, cart: [{ id: 1, name: "Naan", qty: 2, price: 40 }] });
      assert.equal(ok, true);
      const loaded = loadCashierDraft();
      assert.equal(loaded.orderType, "table");
      assert.equal(loaded.tableNumber, 4);
      assert.equal(loaded.cart.length, 1);
      assert.ok(loaded.savedAt);

      assert.equal(saveCashierDraft(null), true);
      assert.equal(loadCashierDraft(), null);
    });

    it("cashier-portal.js & .css enforce CORE POS billing, F1/KOT/F2, Manager PIN override, and all 7 Admin toggle keys", () => {
      const cashierJs = read("frontend/src/portals/cashier-portal.js");
      const cashierCss = read("frontend/src/portals/cashier-portal.css");

      assert.match(cashierJs, /id:\s*'pos',\s*label:\s*'POS Billing'.*always:\s*true/);
      assert.match(cashierJs, /calculateOrderBilling/);
      assert.match(cashierJs, /cp-hold-btn/);
      assert.match(cashierJs, /cp-settle-btn/);
      assert.match(cashierJs, /e\.key === 'F1'/);
      assert.match(cashierJs, /e\.key === 'F2'/);
      assert.match(cashierJs, /triggerFireKot/);
      assert.match(cashierJs, /verify_staff_pin/);
      assert.match(cashierJs, /cashier\.void_discount/);
      assert.match(cashierJs, /settle_handover/);

      for (const toggleKey of [
        "cashier.daily_data_only",
        "cashier.full_sales",
        "cashier.online_orders",
        "cashier.tables",
        "cashier.delivery_dispatch",
        "cashier.stock_view"
      ]) {
        assert.ok(cashierJs.includes(`'${toggleKey}'`), `Missing cashier toggle gating for ${toggleKey}`);
      }
      assert.ok(cashierCss.includes(".cp-pos-grid"));
    });
  });

  // ── 2. Waiter Portal ─────────────────────────────────────────────────────────
  describe("2. Waiter Portal (/waiter)", () => {
    it("getTableZone maps Tables 1–10 indoor, 11–15 ac, 16–19 garden", () => {
      assert.equal(getTableZone(1), "indoor");
      assert.equal(getTableZone(10), "indoor");
      assert.equal(getTableZone(11), "ac");
      assert.equal(getTableZone(15), "ac");
      assert.equal(getTableZone(16), "garden");
      assert.equal(getTableZone(19), "garden");
    });

    it("formatElapsedMinutes formats minutes and hours cleanly", () => {
      const base = Date.UTC(2026, 10, 1, 12, 0, 0);
      assert.equal(formatElapsedMinutes(base - 14 * 60000, base), "14m");
      assert.equal(formatElapsedMinutes(base - 65 * 60000, base), "1h 5m");
      assert.equal(formatElapsedMinutes(base - 120 * 60000, base), "2h");
      assert.equal(formatElapsedMinutes("", base), "");
    });

    it("buildWaiterKotNotes formats round, spice preference, and notes", () => {
      assert.equal(
        buildWaiterKotNotes({ spiceLevel: "Extra Spicy", baseNotes: "Serve hot", roundNum: 2 }),
        "[WAITER] [R2] [Extra Spicy] Serve hot"
      );
      assert.equal(buildWaiterKotNotes({ roundNum: 1 }), "[WAITER] [R1] KOT");
    });

    it("waiter-portal.js & .css expose 19-table floor plan, zone filters, alerts, KOT, bill request & transfer endpoints", () => {
      const waiterJs = read("frontend/src/portals/waiter-portal.js");
      const waiterCss = read("frontend/src/portals/waiter-portal.css");

      assert.match(waiterJs, /TABLE_COUNT/);
      assert.match(waiterJs, /data-zone="indoor"/);
      assert.match(waiterJs, /data-zone="ac"/);
      assert.match(waiterJs, /data-zone="garden"/);
      assert.match(waiterJs, /waiter\.alerts/);
      assert.match(waiterJs, /id="pt-waiter-panel"/);
      assert.match(waiterJs, /waiter\.take_order/);
      assert.match(waiterJs, /id="pt-send-kot-btn"/);
      assert.match(waiterJs, /waiter\.bill_request/);
      assert.match(waiterJs, /id="pt-bill-req-btn"/);
      assert.match(waiterJs, /waiter\.table_transfer/);
      assert.match(waiterJs, /id="pt-transfer-btn"/);
      assert.match(waiterJs, /staffFetch\('\/api\/orders'/);
      assert.match(waiterJs, /staffFetch\('\/api\/db'/);
      assert.match(waiterJs, /transfer_table_session_atomic/);
      assert.match(waiterJs, /swap_table_sessions_atomic/);
      assert.ok(waiterCss.includes(".wp-tables-grid"));
    });
  });

  // ── 3. Delivery Partner Portal ───────────────────────────────────────────────
  describe("3. Delivery Partner Portal (/delivery)", () => {
    it("computeDistanceAndEtaKm calculates Haversine km & ETA and guards invalid coords", () => {
      assert.equal(computeDistanceAndEtaKm(null), null);
      assert.equal(computeDistanceAndEtaKm({ latitude: 0, longitude: 0 }), null);
      assert.equal(computeDistanceAndEtaKm({ latitude: 120, longitude: 87 }), null);

      const res = computeDistanceAndEtaKm(
        { latitude: 21.9, longitude: 87.52 },
        { lat: 21.8603074, lng: 87.4793798 }
      );
      assert.ok(res && res.distanceKm > 0 && res.distanceKm < 20);
      assert.ok(res.etaMinutes >= 2);
    });

    it("buildUpiPaymentUri builds valid UPI URI and QRCode.toDataURL produces a data:image/png;base64, URI", async () => {
      const uri = buildUpiPaymentUri({
        pa: "limra@upi",
        pn: "LIMRA Restaurant",
        am: 420.5,
        tn: "LIMRA Order #108"
      });
      assert.match(uri, /^upi:\/\/pay\?/);
      assert.match(uri, /pa=limra%40upi/);
      assert.match(uri, /am=420\.50/);
      assert.match(uri, /cu=INR/);

      const qrDataUrl = await QRCode.toDataURL(uri, { width: 200, margin: 1 });
      assert.ok(qrDataUrl.startsWith("data:image/png;base64,"), `Unexpected QR URI prefix: ${qrDataUrl.slice(0, 40)}`);
    });

    it("summarizeRiderLedger tracks active/delivered drops, Cash/UPI collected, settled vs owed cash", () => {
      const ledger = summarizeRiderLedger([
        { id: "1", status: "out_for_delivery", payment_method: "cash", total_amount: 300 },
        { id: "2", status: "delivered", delivery_status: "delivered", delivery_payment_mode: "cash", delivery_collected_amount: 450, delivery_settled_at: null },
        { id: "3", status: "delivered", delivery_status: "delivered", delivery_payment_mode: "cash", delivery_collected_amount: 250, delivery_settled_at: "2026-12-01T10:00:00Z" },
        { id: "4", status: "delivered", delivery_status: "delivered", delivery_payment_mode: "upi", delivery_collected_amount: 600 },
        { id: "5", status: "cancelled", total_amount: 999 }
      ]);

      assert.equal(ledger.activeCount, 1);
      assert.equal(ledger.deliveredCount, 3);
      assert.equal(ledger.cashCollected, 700);
      assert.equal(ledger.upiCollected, 600);
      assert.equal(ledger.cashInHandOwed, 450);
      assert.equal(ledger.settledCash, 250);
    });

    it("delivery-portal.js & .css contain ZERO Reject/Decline buttons, support Accept Order, milestones & Duty toggle", () => {
      const delJs = read("frontend/src/portals/delivery-portal.js");
      const delCss = read("frontend/src/portals/delivery-portal.css");

      assert.equal(/\bReject\b/.test(delJs), false, "Capitalized 'Reject' must not exist in delivery-portal.js");
      assert.equal(/\bDecline\b/.test(delJs), false, "Capitalized 'Decline' must not exist in delivery-portal.js");
      assert.doesNotMatch(delJs, /data-act=["']reject["']/i);

      assert.match(delJs, /Picked Up/);
      assert.match(delJs, /Out for Delivery/);
      assert.match(delJs, /Delivered/);
      assert.match(delJs, /PREPAID/);
      assert.match(delJs, /COD DUE/);
      assert.match(delJs, /QRCode\.toDataURL/);
      assert.match(delJs, /id="dp-duty-btn"/);
      assert.match(delJs, /mapsLink/);
      assert.ok(delCss.includes(".dp-duty-pill"));
    });
  });

  // ── 4. Admin Panel ───────────────────────────────────────────────────────────
  describe("4. Admin Panel (/admin & /admin-login)", () => {
    it("filterRegisteredCustomers filters by name, phone, email, and saved address area/landmark", () => {
      const profiles = [
        {
          name: "Aarav Roy",
          phone: "9876543210",
          email: "aarav@example.com",
          addresses: [{ label: "Home", delivery_area: "jerthan", landmark: "Near Kali Mandir" }]
        },
        {
          name: "Meera Sen",
          phone: "9123456789",
          email: "meera@example.com",
          addresses: [{ label: "Work", delivery_area: "egra", address_line: "College Road" }]
        }
      ];

      assert.equal(filterRegisteredCustomers(profiles, "").length, 2);
      assert.equal(filterRegisteredCustomers(profiles, "98765")[0].name, "Aarav Roy");
      assert.equal(filterRegisteredCustomers(profiles, "meera@")[0].name, "Meera Sen");
      assert.equal(filterRegisteredCustomers(profiles, "kali mandir")[0].name, "Aarav Roy");
      assert.equal(filterRegisteredCustomers(profiles, "college road")[0].name, "Meera Sen");
    });

    it("TOGGLE_CATALOG matches DEFAULT_ROLE_SECTION_TOGGLES across all 5 portal roles with cashier.pos_billing locked", () => {
      for (const role of ["cashier", "waiter", "delivery", "kitchen", "data_user"]) {
        const uiKeys = new Set(TOGGLE_CATALOG[role].map((t) => t.key));
        for (const key of Object.keys(DEFAULT_ROLE_SECTION_TOGGLES[role])) {
          assert.ok(uiKeys.has(key), `Toggle ${key} missing in TOGGLE_CATALOG.${role}`);
        }
      }
      assert.equal(TOGGLE_CATALOG.cashier.find((t) => t.key === "cashier.pos_billing")?.locked, true);
    });

    it("Admin wiring: customer-data-portal in renderCustomers, Rider COD Handover in master-access, role-aware admin-login, routes & >=12px UI fonts", () => {
      const adminHtml = read("frontend/admin.html");
      const adminJs = read("frontend/src/admin.js");
      const adminLoginHtml = read("frontend/admin-login.html");
      const adminLoginJs = read("frontend/src/admin-login.js");
      const masterAccessJs = read("frontend/src/pos/master-access-control.js");

      assert.match(adminJs, /renderRegisteredCustomersPortal\(portalHost\)/);
      assert.match(masterAccessJs, /id="ma-fleet-section"/);
      assert.match(masterAccessJs, /ma-settle-handover-btn/);
      assert.match(masterAccessJs, /settle_handover/);
      assert.match(masterAccessJs, /ma-staff-override-box/);
      assert.match(masterAccessJs, /ma-staff-active-toggle/);

      assert.match(adminHtml, /data-route="#\/employees\/master-access"/);
      assert.match(adminHtml, /data-route="#\/employees\/fleet"/);

      assert.match(adminLoginHtml, /id="login-role-badge"/);
      assert.match(adminLoginHtml, /id="login-role-subtitle"/);
      assert.match(adminLoginJs, /PORTAL_LOGIN_META/);
      assert.match(adminLoginJs, /applyRoleLoginBranding/);

      // Check zero sub-0.75rem inline fonts in admin.html & admin.js
      assert.equal(adminHtml.match(/font-size:\s*(?:0?\.(?:[0-6]\d*|7[0-4]\d*|7))rem/g), null);
      assert.equal(adminJs.match(/font-size:\s*(?:0?\.(?:[0-6]\d*|7[0-4]\d*|7))rem/g), null);
      assert.equal(adminHtml.match(/font-size:\s*(?:[0-9]|1[01])px/g), null);
    });
  });

  // ── 5. Portal Auth, Customer Website & Global Invariants ─────────────────────
  describe("5. Portal Auth, Customer Website & Global Invariants", () => {
    it("PORTAL_META defines all 5 dedicated portals and portal.html registers /sw.js inside #portal-root shell", () => {
      for (const key of ["cashier", "waiter", "delivery", "kitchen", "data_user"]) {
        const meta = PORTAL_META[key];
        assert.ok(meta, `Missing PORTAL_META.${key}`);
        assert.ok(meta.title && meta.path && meta.roleLabel && meta.accent);
      }

      const portalHtml = read("frontend/portal.html");
      const portalAuthJs = read("frontend/src/portals/portal-auth.js");
      const portalBaseCss = read("frontend/src/portals/portal-base.css");

      assert.match(portalHtml, /id="portal-root"/);
      assert.match(portalHtml, /serviceWorker\.register\('\/sw\.js'\)/);
      assert.match(portalAuthJs, /renderPortalLoginGate/);
      assert.match(portalAuthJs, /renderPortalRoleMismatch/);
      assert.match(portalBaseCss, /\.lp-login-card/);
    });

    it("Customer Website includes Phone-default/Email OTP, Fill Test OTP, Blinkit Preview, GPS pin, 4-tab Account & Re-Order", () => {
      const indexHtml = read("frontend/index.html");
      const mainJs = read("frontend/src/main.js");
      const custLocJs = read("frontend/src/lib/customer-account-location.js");

      assert.match(indexHtml, /id="blinkit-preview-card"/);
      assert.match(indexHtml, /id="profile-use-current-gps-btn"/);
      assert.match(indexHtml, /id="btn-demo-autofill"/);
      assert.match(indexHtml, /Fill Test OTP/);
      assert.match(indexHtml, /id="auth-tab-orders"/);
      assert.match(indexHtml, /id="auth-tab-profile"/);
      assert.match(indexHtml, /id="auth-tab-addresses"/);
      assert.match(indexHtml, /id="auth-tab-privacy"/);

      assert.match(mainJs, /btn-order-reorder/);
      assert.match(mainJs, /reorderItemsToCart/);
      assert.match(custLocJs, /syncCustomerSessionOnServer/);
    });

    it("Zero bare fetch('/api/...') exists anywhere in frontend/src/ outside frontend/src/table/", () => {
      const srcDir = path.join(ROOT_DIR, "frontend/src");
      const tableDirPrefix = path.join(srcDir, "table") + path.sep;
      const files = listJsFilesRecursive(srcDir).filter((f) => !f.startsWith(tableDirPrefix));

      const violations = [];
      for (const file of files) {
        const content = fs.readFileSync(file, "utf8");
        if (/\bfetch\(\s*['"`]\/api\//.test(content)) {
          violations.push(path.relative(ROOT_DIR, file));
        }
      }
      assert.deepEqual(violations, [], `Found bare fetch('/api/...') calls: ${violations.join(", ")}`);
    });
  });
});
