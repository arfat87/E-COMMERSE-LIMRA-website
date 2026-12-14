import "./test-env-guard.mjs";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { supabase } from "../api/lib/supabase.js";
import rbacHandler from "../api/rbac.js";
import {
  DEFAULT_ROLE_SECTION_TOGGLES,
  DEFAULT_CASHIER_GUARDRAILS,
  resolveEffectiveSectionToggles,
  resolveCashierGuardrails,
  clampDiscountPct,
  clampSalesDaysLimit,
  isMissingSchemaError,
  lookupStaffRecord,
  lookupRoleRecord
} from "../api/lib/auth-middleware.js";
import {
  TOGGLE_CATALOG,
  extractCashierGuardrails
} from "../../frontend/src/pos/master-access-control.js";
import {
  DEFAULT_CASHIER_TOGGLES,
  CASHIER_HEARTBEAT_INTERVAL_MS,
  mergeLiveCashierAccess,
  computeFlexibleDiscountPct,
  evaluateCashierDiscountPolicy,
  resolveCashierStockAccess,
  clampDateRangeToDayLimit,
  buildCategoryItemReport,
  resolveDishImageUrls,
  filterCashierCatalog,
  buildPrintableThermalHtml
} from "../../frontend/src/portals/cashier-portal.js";
import {
  extractOrderCoords,
  computeDistanceAndEtaKm,
  resolveOrderDeliveryBreakdown,
  summarizeRiderLedger
} from "../../frontend/src/portals/delivery-portal.js";
import {
  simulateDeliveryPricing,
  WEBSITE_MEDIA_SLOTS
} from "../../frontend/src/pos/website-delivery-settings.js";
import {
  POS_HEARTBEAT_INTERVAL_MS,
  parseAlertEmailsInput,
  formatHeartbeatStatus
} from "../../frontend/src/pos/alerts-center.js";

const EXPECTED_18_CASHIER_TOGGLES = [
  "cashier.pos_billing",
  "cashier.hold_orders",
  "cashier.kot_print",
  "cashier.online_orders",
  "cashier.tables",
  "cashier.delivery_dispatch",
  "cashier.daily_data_only",
  "cashier.full_sales",
  "cashier.item_report",
  "cashier.show_total_sales",
  "cashier.shift_management",
  "cashier.stock_view",
  "cashier.stock_in_out",
  "cashier.void_discount",
  "cashier.refund_closed",
  "cashier.reprint_bill",
  "cashier.edit_item_price",
  "cashier.customer_lookup"
];

function mockReqRes({ method = "GET", body = {}, query = {}, user = null, role = null, staffId = null, posPermissions = {}, sectionOverrides = {} } = {}) {
  const req = {
    method,
    headers: {},
    body,
    query,
    ...(user ? { user } : {}),
    ...(role ? { role } : {}),
    ...(staffId ? { staffId } : {}),
    posPermissions,
    sectionOverrides,
    socket: { remoteAddress: "127.0.0.1" }
  };
  const out = { statusCode: 200, body: null };
  const res = {
    status(c) { out.statusCode = c; return this; },
    setHeader() { return this; },
    json(d) { out.body = d; return this; }
  };
  return { req, res, out };
}

const read = (p) => fs.readFileSync(path.resolve(p), "utf8");

describe("PHASE 3: 16 GRANULAR CASHIER TOGGLES, GUARDRAILS, REALTIME SYNC & ALERTS CENTER", () => {
  let origFrom;

  beforeEach(() => {
    origFrom = supabase.from;
  });

  afterEach(() => {
    supabase.from = origFrom;
  });

  it("1. All 18 granular Cashier toggles match 1-to-1 across backend defaults, Master Access UI, and Cashier Portal", () => {
    const backendKeys = Object.keys(DEFAULT_ROLE_SECTION_TOGGLES.cashier);
    const uiKeys = TOGGLE_CATALOG.cashier.map((t) => t.key);
    const portalKeys = Object.keys(DEFAULT_CASHIER_TOGGLES);

    assert.equal(backendKeys.length, 18, `Expected 18 backend cashier toggles, got ${backendKeys.length}`);
    assert.equal(uiKeys.length, 18, `Expected 18 Master Access UI cashier toggles, got ${uiKeys.length}`);
    assert.equal(portalKeys.length, 18, `Expected 18 Cashier Portal default toggles, got ${portalKeys.length}`);

    for (const key of EXPECTED_18_CASHIER_TOGGLES) {
      assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_ROLE_SECTION_TOGGLES.cashier, key), `Missing backend default: ${key}`);
      assert.ok(uiKeys.includes(key), `Missing TOGGLE_CATALOG.cashier entry: ${key}`);
      assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_CASHIER_TOGGLES, key), `Missing portal default: ${key}`);
    }

    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.pos_billing"], true);
    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.item_report"], true);
    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.show_total_sales"], true);
    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.stock_view"], true);
    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.stock_in_out"], false);
    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.void_discount"], false);
    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.refund_closed"], false);
    assert.equal(DEFAULT_ROLE_SECTION_TOGGLES.cashier["cashier.edit_item_price"], false);
    assert.equal(TOGGLE_CATALOG.cashier.find((t) => t.key === "cashier.pos_billing")?.locked, true);
  });

  it("2. resolveEffectiveSectionToggles & resolveCashierGuardrails clamp limits and enforce invariants", () => {
    const toggles = resolveEffectiveSectionToggles(
      "cashier",
      { "cashier.hold_orders": false, "cashier.kot_print": false, "cashier.stock_in_out": true },
      { "cashier.pos_billing": false, "cashier.reprint_bill": false }
    );
    assert.equal(toggles["cashier.pos_billing"], true);
    assert.equal(toggles["cashier.hold_orders"], false);
    assert.equal(toggles["cashier.kot_print"], false);
    assert.equal(toggles["cashier.stock_in_out"], true);
    assert.equal(toggles["cashier.reprint_bill"], false);
    assert.equal(toggles["cashier.customer_lookup"], true);

    assert.equal(clampDiscountPct(-15), 0);
    assert.equal(clampDiscountPct(150), 100);
    assert.equal(clampDiscountPct(7.5), 7.5);

    const gDefault = resolveCashierGuardrails("cashier", {}, {}, {});
    assert.deepEqual(gDefault, DEFAULT_CASHIER_GUARDRAILS);

    const gRole = resolveCashierGuardrails("cashier", { max_discount_pct: 5, require_pin_for_void_refund: true }, {}, {});
    assert.equal(gRole.max_discount_pct, 5);
    assert.equal(gRole.require_pin_for_void_refund, true);

    const gOverride = resolveCashierGuardrails("cashier", { max_discount_pct: 5 }, {}, { max_discount_pct: 12, require_pin_for_void_refund: false });
    assert.equal(gOverride.max_discount_pct, 12);
    assert.equal(gOverride.require_pin_for_void_refund, false);

    const gAdmin = resolveCashierGuardrails("admin", { max_discount_pct: 2 }, {}, {});
    assert.equal(gAdmin.max_discount_pct, 100);
    assert.equal(gAdmin.require_pin_for_void_refund, false);

    const uiExtracted = extractCashierGuardrails({ pos_permissions: { max_discount_pct: 8, require_pin_for_void_refund: true } });
    assert.equal(uiExtracted.max_discount_pct, 8);
    assert.equal(uiExtracted.require_pin_for_void_refund, true);
  });

  it("3. /api/rbac GET returns cashierGuardrails and PATCH saves guardrails + 16 toggles cleanly", async () => {
    const getSelf = mockReqRes({
      method: "GET",
      user: { id: "u-cash", email: "cashier@limra.com" },
      role: "cashier",
      staffId: "s-cash",
      posPermissions: { max_discount_pct: 5, require_pin_for_void_refund: true }
    });
    await rbacHandler(getSelf.req, getSelf.res);
    assert.equal(getSelf.out.statusCode, 200);
    assert.equal(getSelf.out.body.data.cashierGuardrails.max_discount_pct, 5);
    assert.equal(getSelf.out.body.data.cashierGuardrails.require_pin_for_void_refund, true);
    assert.equal(getSelf.out.body.data.cashierGuardrails.sales_days_limit, 1);
    assert.equal(Object.keys(getSelf.out.body.data.sectionToggles).length, 18);

    let savedPayload = null;
    supabase.from = () => ({
      update(payload) {
        savedPayload = payload;
        return {
          eq: () => ({
            select: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "r-cashier",
                  section_toggles: payload.section_toggles,
                  pos_permissions: payload.pos_permissions
                },
                error: null
              })
            })
          })
        };
      }
    });

    const patchRes = mockReqRes({
      method: "PATCH",
      user: { id: "u-own", email: "owner@limra.com" },
      role: "owner",
      staffId: "s-own",
      body: {
        roleId: "r-cashier",
        sectionToggles: {
          "cashier.pos_billing": false,
          "cashier.stock_view": true,
          "cashier.stock_in_out": false,
          "cashier.reprint_bill": false
        },
        cashierGuardrails: {
          max_discount_pct: 10,
          require_pin_for_void_refund: true
        }
      }
    });
    await rbacHandler(patchRes.req, patchRes.res);
    assert.equal(patchRes.out.statusCode, 200);
    assert.equal(savedPayload.section_toggles["cashier.pos_billing"], true);
    assert.equal(savedPayload.section_toggles["cashier.reprint_bill"], false);
    assert.equal(savedPayload.pos_permissions.max_discount_pct, 10);
    assert.equal(savedPayload.pos_permissions.require_pin_for_void_refund, true);
  });

  it("4. Stock read-only vs stock_in_out gating strictly separates view from adjustment and hides cost/profit", () => {
    const readOnly = resolveCashierStockAccess("cashier", { "cashier.stock_view": true, "cashier.stock_in_out": false });
    assert.equal(readOnly.canView, true);
    assert.equal(readOnly.canAdjust, false);
    assert.equal(readOnly.readOnly, true);
    assert.equal(readOnly.showCostOrProfit, false);

    const canWrite = resolveCashierStockAccess("cashier", { "cashier.stock_view": true, "cashier.stock_in_out": true });
    assert.equal(canWrite.canView, true);
    assert.equal(canWrite.canAdjust, true);
    assert.equal(canWrite.readOnly, false);
    assert.equal(canWrite.showCostOrProfit, false);

    const hidden = resolveCashierStockAccess("cashier", { "cashier.stock_view": false, "cashier.stock_in_out": true });
    assert.equal(hidden.canView, false);
    assert.equal(hidden.canAdjust, false);
    assert.equal(hidden.showCostOrProfit, false);
  });

  it("5. Discount cap & Manager 4-digit PIN rules enforce max_discount_pct cleanly", () => {
    // Default locked (void_discount OFF, max_discount_pct 0) -> requires PIN
    const locked = evaluateCashierDiscountPolicy({
      role: "cashier",
      toggles: { "cashier.void_discount": false },
      guardrails: { max_discount_pct: 0, require_pin_for_void_refund: true },
      requestedPct: 5,
      subtotal: 1000
    });
    assert.equal(locked.requiresPin, true);

    // Within 5% cap without PIN -> allowed
    const withinCap = evaluateCashierDiscountPolicy({
      role: "cashier",
      toggles: { "cashier.void_discount": false },
      guardrails: { max_discount_pct: 5, require_pin_for_void_refund: true },
      requestedPct: 5,
      subtotal: 1000
    });
    assert.equal(withinCap.requiresPin, false);
    assert.equal(withinCap.allowedWithoutPin, true);

    // Exceeds 5% cap (₹100 on ₹1000 = 10%) -> requires PIN
    const overCapAmt = evaluateCashierDiscountPolicy({
      role: "cashier",
      toggles: { "cashier.void_discount": false },
      guardrails: { max_discount_pct: 5, require_pin_for_void_refund: true },
      requestedAmt: 100,
      subtotal: 1000
    });
    assert.equal(overCapAmt.requiresPin, true);
    assert.equal(overCapAmt.effectivePct, 10);

    // Unlocked by Manager PIN -> allowed
    const pinOk = evaluateCashierDiscountPolicy({
      role: "cashier",
      toggles: { "cashier.void_discount": false },
      guardrails: { max_discount_pct: 0, require_pin_for_void_refund: true },
      requestedPct: 25,
      subtotal: 1000,
      pinUnlocked: true
    });
    assert.equal(pinOk.requiresPin, false);
    assert.equal(pinOk.allowedWithoutPin, true);
  });

  it("6. mergeLiveCashierAccess merges Realtime roles & admin_users payloads while locking pos_billing ON", () => {
    const initialMe = {
      staffId: "s-1",
      role: "cashier",
      sectionToggles: { ...DEFAULT_CASHIER_TOGGLES },
      cashierGuardrails: { max_discount_pct: 0, require_pin_for_void_refund: true }
    };

    const afterRoleUpdate = mergeLiveCashierAccess(initialMe, {
      roleRow: {
        section_toggles: {
          "cashier.pos_billing": false,
          "cashier.online_orders": false,
          "cashier.stock_in_out": true
        },
        pos_permissions: { max_discount_pct: 7, require_pin_for_void_refund: true }
      }
    });

    assert.equal(afterRoleUpdate.sectionToggles["cashier.pos_billing"], true);
    assert.equal(afterRoleUpdate.sectionToggles["cashier.online_orders"], false);
    assert.equal(afterRoleUpdate.sectionToggles["cashier.stock_in_out"], true);
    assert.equal(afterRoleUpdate.cashierGuardrails.max_discount_pct, 7);

    const afterStaffOverride = mergeLiveCashierAccess(afterRoleUpdate, {
      staffRow: {
        role: "cashier",
        section_overrides: {
          "cashier.online_orders": true,
          "cashier.reprint_bill": false,
          max_discount_pct: 15
        }
      }
    });

    assert.equal(afterStaffOverride.sectionToggles["cashier.online_orders"], true);
    assert.equal(afterStaffOverride.sectionToggles["cashier.reprint_bill"], false);
    assert.equal(afterStaffOverride.cashierGuardrails.max_discount_pct, 15);
  });

  it("7. Alerts Center helpers & wiring: email parsing, heartbeat status, Realtime & 60s heartbeat hooks", () => {
    assert.deepEqual(
      parseAlertEmailsInput("Owner@Limra.com, manager@limra.com; invalid-email, owner@limra.com"),
      ["owner@limra.com", "manager@limra.com"]
    );

    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    const liveHb = formatHeartbeatStatus({ isOnline: true, latestLastSeenAt: new Date(now - 25_000).toISOString(), activeDeviceCount: 2 }, now);
    assert.equal(liveHb.online, true);
    assert.match(liveHb.label, /POS Online/);

    const staleHb = formatHeartbeatStatus({ isOnline: false, latestLastSeenAt: new Date(now - 600_000).toISOString(), activeDeviceCount: 0 }, now);
    assert.equal(staleHb.online, false);
    assert.match(staleHb.label, /POS Offline/);

    assert.equal(POS_HEARTBEAT_INTERVAL_MS, 60_000);
    assert.equal(CASHIER_HEARTBEAT_INTERVAL_MS, 60_000);

    const cashierSrc = read("frontend/src/portals/cashier-portal.js");
    const portalSrc = read("frontend/src/portal.js");
    const adminSrc = read("frontend/src/admin.js");
    const alertsUiSrc = read("frontend/src/pos/alerts-center.js");

    assert.match(cashierSrc, /postgres_changes/);
    assert.match(cashierSrc, /table:\s*'roles'/);
    assert.match(cashierSrc, /table:\s*'admin_users'/);
    assert.match(cashierSrc, /action:\s*'pos_heartbeat'/);
    assert.match(cashierSrc, /action:\s*'check_stock'/);
    assert.doesNotMatch(cashierSrc, /cp-stk-cost/, "Cashier Stock must never expose unit cost input");
    assert.match(portalSrc, /supabaseClient:\s*supabase/);
    assert.match(adminSrc, /renderAlertsCenterPanel/);
    assert.match(adminSrc, /initHeaderStoreOnlineToggle/);
    assert.match(adminSrc, /startAdminPosHeartbeat/);
    assert.match(alertsUiSrc, /header-store-online-toggle/);
    assert.match(alertsUiSrc, /alerts-center-root/);
    assert.doesNotMatch(alertsUiSrc, /\bfetch\(\s*['"`]\/api\//);
  });

  it("8. Schema-resilient auth lookup & /api/rbac?scope=all degrade gracefully when roles table or admin_users.role_id is not yet migrated", async () => {
    assert.equal(isMissingSchemaError({ code: "42703", message: "column admin_users.role_id does not exist" }), true);
    assert.equal(isMissingSchemaError({ code: "PGRST205", message: "Could not find the table 'public.roles' in the schema cache" }), true);

    const legacyDb = {
      from(table) {
        if (table === "admin_users") {
          return {
            select(cols) {
              assert.equal(cols, "*", "lookupStaffRecord must use select('*') to survive unmigrated columns");
              return {
                or: () => ({
                  limit: async () => ({
                    data: [{ id: "adm-1", user_id: "u-adm-1", email: "Admin@Limra.com", role: "admin", is_active: true }],
                    error: null
                  })
                })
              };
            }
          };
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: null,
                error: { code: "PGRST205", message: "Could not find the table 'public.roles' in the schema cache" }
              })
            }),
            ilike: () => ({
              maybeSingle: async () => ({
                data: null,
                error: { code: "PGRST205", message: "Could not find the table 'public.roles' in the schema cache" }
              })
            })
          })
        };
      }
    };

    const staff = await lookupStaffRecord(legacyDb, { id: "u-adm-1", email: "admin@limra.com" });
    assert.ok(staff && staff.role === "admin");
    const roleRow = await lookupRoleRecord(legacyDb, { roleId: "r-1", roleName: "admin" });
    assert.equal(roleRow, null);

    // Verify GET /api/rbac?scope=all gracefully falls back on PGRST205 (roles) & 42703 (admin_users)
    supabase.from = (table) => {
      if (table === "roles") {
        return {
          select: () => ({
            order: async () => ({
              data: null,
              error: { code: "PGRST205", message: "Could not find the table 'public.roles' in the schema cache" }
            })
          })
        };
      }
      if (table === "admin_users") {
        return {
          select(cols) {
            return {
              order: async () => {
                if (cols !== "*") {
                  return { data: null, error: { code: "42703", message: "column admin_users.role_id does not exist" } };
                }
                return {
                  data: [{ id: "adm-1", email: "admin@limra.com", role: "admin", is_active: true }],
                  error: null
                };
              }
            };
          }
        };
      }
      throw new Error(`Unexpected table ${table}`);
    };

    const scopeAll = mockReqRes({
      method: "GET",
      query: { scope: "all" },
      user: { id: "u-adm-1", email: "admin@limra.com" },
      role: "admin",
      staffId: "adm-1"
    });
    await rbacHandler(scopeAll.req, scopeAll.res);
    assert.equal(scopeAll.out.statusCode, 200, JSON.stringify(scopeAll.out.body));
    assert.equal(scopeAll.out.body.data.schemaPending, true);
    assert.ok(scopeAll.out.body.data.roles.some((r) => r.name === "cashier"));
    assert.equal(scopeAll.out.body.data.staff.length, 1);
  });

  it("9. Category-Wise Daily Item Sales Report, sales_days_limit clamping & 2-col layout invariant", () => {
    // 9a. clampSalesDaysLimit & resolveCashierGuardrails sales_days_limit
    assert.equal(clampSalesDaysLimit(0), 0);
    assert.equal(clampSalesDaysLimit(-5), 0);
    assert.equal(clampSalesDaysLimit(7), 7);
    assert.equal(clampSalesDaysLimit(999), 365);
    assert.equal(resolveCashierGuardrails("cashier", {}, {}, {}).sales_days_limit, 1);
    assert.equal(resolveCashierGuardrails("admin", { sales_days_limit: 1 }, {}, {}).sales_days_limit, 0);
    assert.equal(resolveCashierGuardrails("cashier", { sales_days_limit: 15 }, {}, {}).sales_days_limit, 15);
    assert.equal(resolveCashierGuardrails("cashier", { sales_days_limit: 15 }, {}, { "cashier.sales_days_limit": 7 }).sales_days_limit, 7);
    assert.equal(extractCashierGuardrails({ pos_permissions: { sales_days_limit: 30 } }).sales_days_limit, 30);

    // 9b. clampDateRangeToDayLimit
    const todayOnly = clampDateRangeToDayLimit("2026-12-01", "2026-12-10", 1, "2026-12-10");
    assert.equal(todayOnly.from, "2026-12-10");
    assert.equal(todayOnly.to, "2026-12-10");
    assert.equal(todayOnly.clamped, true);

    const last7 = clampDateRangeToDayLimit("2026-11-01", "2026-12-12", 7, "2026-12-10");
    assert.equal(last7.from, "2026-12-04");
    assert.equal(last7.to, "2026-12-10");
    assert.equal(last7.minDate, "2026-12-04");
    assert.equal(last7.clamped, true);

    const unlimited = clampDateRangeToDayLimit("2026-01-15", "2026-12-10", 0, "2026-12-10");
    assert.equal(unlimited.from, "2026-01-15");
    assert.equal(unlimited.to, "2026-12-10");
    assert.equal(unlimited.minDate, null);
    assert.equal(unlimited.clamped, false);

    // 9c. buildCategoryItemReport aggregates valid orders by category & excludes cancelled/voided/refunded
    const sampleCatalog = [
      { id: 10, name: "Chicken Biryani", category: "biryani" },
      { id: 20, name: "Paneer Tikka", category: "veg-starters" },
      { id: 30, name: "Butter Naan", category: "bread" }
    ];
    const sampleOrders = [
      {
        id: "o1",
        status: "delivered",
        payment_status: "paid",
        items: [
          { menu_item_id: 10, item_name: "Chicken Biryani", quantity: 2, unit_price: 220, line_total: 440 },
          { menu_item_id: 30, item_name: "Butter Naan", quantity: 4, unit_price: 45, line_total: 180 }
        ]
      },
      {
        id: "o2",
        status: "confirmed",
        payment_status: "unpaid",
        items: [
          { item_name: "Chicken Biryani (Half)", quantity: 1, unit_price: 130, line_total: 130 },
          { menu_item_id: 20, item_name: "Paneer Tikka", quantity: 3, unit_price: 210, line_total: 630 },
          { item_name: "Special Chef Dish", quantity: 1, unit_price: 150, line_total: 150 }
        ]
      },
      {
        id: "o3-cancelled",
        status: "cancelled",
        items: [{ menu_item_id: 10, item_name: "Chicken Biryani", quantity: 99, unit_price: 220 }]
      },
      {
        id: "o4-void",
        status: "delivered",
        notes: "[VOIDED] mistake",
        items: [{ menu_item_id: 20, item_name: "Paneer Tikka", quantity: 50, unit_price: 210 }]
      }
    ];

    const rep = buildCategoryItemReport(
      sampleOrders,
      sampleCatalog,
      { biryani: "Biryani", "veg-starters": "Veg Starters", bread: "Breads" },
      ["biryani", "veg-starters", "bread"]
    );
    assert.equal(rep.totalOrders, 2);
    assert.equal(rep.excludedOrders, 2);
    assert.equal(rep.totalQty, 11);
    assert.equal(rep.totalAmount, 1530);
    assert.equal(rep.categories[0].id, "biryani");
    assert.equal(rep.categories[0].totalQty, 3);
    assert.equal(rep.categories[0].totalAmount, 570);
    assert.equal(rep.categories[1].id, "veg-starters");
    assert.equal(rep.categories[1].totalQty, 3);
    assert.equal(rep.categories.find((c) => c.id === "other")?.totalQty, 1);

    // 9d. Realtime merge propagates show_total_sales & sales_days_limit live
    const merged = mergeLiveCashierAccess(
      { role: "cashier", sectionToggles: { ...DEFAULT_CASHIER_TOGGLES } },
      {
        roleRow: {
          section_toggles: { "cashier.show_total_sales": false, "cashier.sales_days_limit": 7 },
          pos_permissions: { sales_days_limit: 7 }
        }
      }
    );
    assert.equal(merged.sectionToggles["cashier.show_total_sales"], false);
    assert.equal(merged.cashierGuardrails.sales_days_limit, 7);

    // 9e. Layout & Admin wiring invariants
    const cashierSrc = read("frontend/src/portals/cashier-portal.js");
    const gridBlockMatch = cashierSrc.match(/<div class="cp-pos-grid">([\s\S]*?)<\/div>\s*<div id="cp-mobile-bill-backdrop"/);
    assert.ok(gridBlockMatch, "#cp-mobile-bill-backdrop must be placed OUTSIDE .cp-pos-grid");
    assert.doesNotMatch(gridBlockMatch[1], /cp-mobile-bill-backdrop/, ".cp-pos-grid must only contain left catalog pane & right bill pane");

    const adminSrc = read("frontend/src/admin.js");
    assert.match(adminSrc, /limra_admin_sales_visibility/);
    assert.match(adminSrc, /adm-toggle-show-total-sale/);
    assert.match(adminSrc, /adm-sales-days-limit/);
    assert.match(adminSrc, /adm-sale-masked/);
  });

  it("10. Sprint #63 Audit: GPS notes fallback, delivery fee breakdown, UUID guards, zero portal admin leaks & race-free subroutes", async () => {
    // 10a. extractOrderCoords supports DB columns, [GPS: lat,lng] notes, Google Maps URLs & rejects invalid coords
    const c1 = extractOrderCoords({ latitude: 21.8721, longitude: 87.4892 });
    assert.deepEqual(c1, { lat: 21.8721, lng: 87.4892, source: "column" });

    const c2 = extractOrderCoords({ notes: "[DELIVERY] Flat 4B [GPS: 21.875500, 87.491200]" });
    assert.deepEqual(c2, { lat: 21.8755, lng: 87.4912, source: "notes" });

    const c3 = extractOrderCoords({ delivery_notes: "Near Station https://maps.google.com/?q=21.8801,87.4955" });
    assert.deepEqual(c3, { lat: 21.8801, lng: 87.4955, source: "notes" });

    assert.equal(extractOrderCoords({ latitude: 0, longitude: 0 }), null);
    assert.equal(extractOrderCoords({ notes: "No GPS here" }), null);

    // 10b. computeDistanceAndEtaKm works on notes-only GPS orders & calculates from Rider live GPS origin
    const distFromRider = computeDistanceAndEtaKm(
      { notes: "[GPS: 21.8755, 87.4912]" },
      { lat: 21.8603, lng: 87.4794 }
    );
    assert.ok(distFromRider && distFromRider.distanceKm > 1.5 && distFromRider.distanceKm < 3.0);

    // 10c. Delivery breakdown & rider ledger totalDeliveryCharges
    const bd = resolveOrderDeliveryBreakdown({
      id: "ord-1",
      delivery_pricing_breakdown: {
        distanceKm: 3.5,
        perKmRate: 10,
        distanceFee: 35,
        isLateNight: true,
        lateNightFee: 25,
        totalDeliveryFee: 60
      }
    });
    assert.equal(bd.distanceKm, 3.5);
    assert.equal(bd.totalDeliveryFee, 60);
    assert.equal(bd.lateNightFee, 25);

    const ledger = summarizeRiderLedger([
      { id: "1", status: "delivered", delivery_status: "delivered", total_amount: 360, delivery_fee: 60, delivery_payment_mode: "cash" },
      { id: "2", status: "out_for_delivery", delivery_status: "out_for_delivery", total_amount: 240, delivery_pricing_breakdown: { totalDeliveryFee: 35 } },
      { id: "3", status: "cancelled", total_amount: 200, delivery_fee: 40 }
    ]);
    assert.equal(ledger.totalDeliveryCharges, 95);
    assert.equal(ledger.deliveredDeliveryCharges, 60);

    // 10d. Admin Website Media & Delivery Pricing simulator + Cashier Dish Photo fallback
    assert.equal(WEBSITE_MEDIA_SLOTS.length, 5);
    const sim = simulateDeliveryPricing(3.5);
    assert.equal(sim.daytimeFee, 35);
    assert.equal(sim.lateNightFee, 60);
    assert.equal(sim.withinRange, true);
    assert.equal(simulateDeliveryPricing(20, { max_delivery_distance_km: 15 }).withinRange, false);

    const dishImg = resolveDishImageUrls({ id: 42, category: "biryani", image: "" });
    assert.equal(dishImg.primary, "/media/items/42.jpg");
    assert.equal(dishImg.fallback, "/images/food_biryani.png");

    // 10e. UUID guard: lookupStaffRecord NEVER passes non-UUID dev IDs like 'dev-admin-local' to user_id filter
    const orFiltersSeen = [];
    const eqCallsSeen = [];
    const guardedDb = {
      from() {
        return {
          select() {
            return {
              or(expr) {
                orFiltersSeen.push(expr);
                return {
                  limit: async () => ({
                    data: [{ id: "adm-9", email: "owner@limra.com", role: "owner", is_active: true }],
                    error: null
                  })
                };
              },
              eq(col, val) {
                eqCallsSeen.push([col, val]);
                return { limit: async () => ({ data: [], error: null }) };
              }
            };
          }
        };
      }
    };
    const devStaff = await lookupStaffRecord(guardedDb, { id: "dev-admin-local", email: "owner@limra.com" });
    assert.equal(devStaff?.role, "owner");
    assert.equal(orFiltersSeen.some((expr) => expr.includes("dev-admin-local")), false, "Non-UUID id must not enter user_id.eq filter");
    assert.equal(eqCallsSeen.some(([col]) => col === "user_id"), false, "Non-UUID id must not query user_id column");

    // 10f. Zero /admin.html or /admin-login.html leaks in staff portals & race-free subroutes in admin.js
    for (const rel of [
      "frontend/src/portal.js",
      "frontend/src/portals/portal-auth.js",
      "frontend/src/portals/cashier-portal.js",
      "frontend/src/portals/waiter-portal.js",
      "frontend/src/portals/delivery-portal.js"
    ]) {
      const src = read(rel);
      assert.doesNotMatch(src, /admin\.html|admin-login\.html/, `${rel} must not contain admin panel links`);
    }

    const adminSrc = read("frontend/src/admin.js");
    assert.match(adminSrc, /skipEnterpriseAutoRender/, "admin.js switchPanel must prevent double-render race conditions");
    assert.match(adminSrc, /const isUuid = \/\^\[0-9a-f\]\{8\}-/, "admin.js checkAdminAccess must UUID-guard admin_users.user_id query");
  });

  it("11. Sprint #78 Cashier POS: strict Combos filter, Hold Orders tab, compact Right Cart & 80mm thermal KOT/Bill HTML", () => {
    // 11a. Combos & Deals filter strictly returns ONLY combo items (never non-combo dishes!)
    const catalog = [
      { id: 1, name: "Chicken Biryani", category: "biryani", price: 190 },
      { id: 2, name: "Paneer Tikka", category: "veg-starters", price: 210 },
      { id: "combo-10", name: "Family Biryani Feast", category: "combo", price: 499, isCombo: true },
      { id: "combo-11", name: "Tandoor Duo", category: "combos", price: 349, isCombo: true }
    ];
    const combosOnly1 = filterCashierCatalog(catalog, { category: "combos" });
    const combosOnly2 = filterCashierCatalog(catalog, { category: "combo" });
    assert.equal(combosOnly1.length, 2);
    assert.equal(combosOnly2.length, 2);
    assert.equal(combosOnly1.every((it) => it.isCombo === true), true);

    const noCombos = filterCashierCatalog(catalog.slice(0, 2), { category: "combos" });
    assert.equal(noCombos.length, 0, "Combos filter must return [] when no combos exist");

    // 11b. 80mm thermal HTML builder renders KOT, BILL, and combined KOT_AND_BILL with page-break
    const sampleOrder = {
      id: "ord-78",
      order_number: "7801",
      order_type: "table",
      table_number: 5,
      customer_name: "Arjun",
      payment_method: "upi",
      payment_status: "paid",
      discount_pct: 10,
      notes: "[DISC_PCT: 10] Extra raita"
    };
    const sampleItems = [
      { item_name: "Chicken Biryani", quantity: 2, unit_price: 200, notes: "Less spicy" },
      { item_name: "Butter Naan", quantity: 3, unit_price: 40 }
    ];

    const kotHtml = buildPrintableThermalHtml({ order: sampleOrder, items: sampleItems, type: "KOT" });
    assert.match(kotHtml, /@page\s*\{\s*size:\s*80mm auto;/);
    assert.match(kotHtml, /272px/);
    assert.match(kotHtml, /-webkit-print-color-adjust:\s*exact/i);
    assert.match(kotHtml, /\*\* KOT - KITCHEN ORDER \*\*/);
    assert.match(kotHtml, /TABLE: 5/);
    assert.match(kotHtml, /font-weight:\s*900|font-weight:900/);
    assert.match(kotHtml, /Chicken Biryani/);
    assert.match(kotHtml, /Less spicy/);
    assert.match(kotHtml, /— KITCHEN COPY —/);
    assert.doesNotMatch(kotHtml, /TAX INVOICE —/);

    const billHtml = buildPrintableThermalHtml({
      order: sampleOrder,
      items: sampleItems,
      type: "BILL",
      printerSettings: {
        restaurant_name: "LIMRA RESTAURANT",
        restaurant_gstin: "19ABCDE1234F1Z5",
        bill_upi_id: "limra@upi",
        bill_review_url: "https://g.page/r/limra/review"
      },
      qrDataUrl: "data:image/png;base64,UPIQR",
      reviewQrDataUrl: "data:image/png;base64,REVQR"
    });
    assert.match(billHtml, /272px/);
    assert.match(billHtml, /font-weight:\s*800|font-weight:800/);
    assert.match(billHtml, /font-weight:\s*900|font-weight:900/);
    assert.match(billHtml, /grayscale\(100%\) contrast\(200%\)/);
    assert.match(billHtml, /TAX INVOICE — TABLE 5/);
    assert.match(billHtml, /Subtotal:/);
    assert.match(billHtml, /Discount \(10%\):/);
    assert.match(billHtml, /Net Taxable:/);
    assert.match(billHtml, /CGST @2\.5%:/);
    assert.match(billHtml, /SGST @2\.5%:/);
    assert.match(billHtml, /GRAND TOTAL:/);
    assert.match(billHtml, /SCAN &amp; PAY VIA UPI/);
    assert.match(billHtml, /Google Review QR/);
    assert.doesNotMatch(billHtml, /\*\* KOT - KITCHEN ORDER \*\*/);

    // Paper width calibration check (58mm = 220px, A4 = 595px)
    const bill58 = buildPrintableThermalHtml({ order: sampleOrder, items: sampleItems, type: "BILL", printerSettings: { bill_paper_width: 58 } });
    assert.match(bill58, /220px/);
    const billA4 = buildPrintableThermalHtml({ order: sampleOrder, items: sampleItems, type: "BILL", printerSettings: { bill_paper_width: "A4" } });
    assert.match(billA4, /595px/);

    const combinedHtml = buildPrintableThermalHtml({ order: sampleOrder, items: sampleItems, type: "KOT_AND_BILL" });
    assert.match(combinedHtml, /\*\* KOT - KITCHEN ORDER \*\*/);
    assert.match(combinedHtml, /page-break-after:\s*always/);
    assert.match(combinedHtml, /TAX INVOICE — TABLE 5/);

    // 11c. Dedicated Hold Orders tab, Pro POS Right Cart markup & print triggers in cashier-portal.js
    const cashierSrc = read("frontend/src/portals/cashier-portal.js");
    assert.match(cashierSrc, /\{\s*id:\s*'hold',\s*label:\s*'Hold Orders'[\s\S]*?toggle:\s*'cashier\.hold_orders'\s*\}/);
    assert.match(cashierSrc, /renderHoldOrdersTab/);
    assert.match(cashierSrc, /cp-hold-grid/);
    assert.match(cashierSrc, /cp-hold-discount-row/);
    assert.match(cashierSrc, /cp-hold-confirm-btn/);
    assert.match(cashierSrc, /cp-bill-topbar/);
    assert.match(cashierSrc, /cp-cart-ledger/);
    assert.match(cashierSrc, /cp-ledger-row/);
    assert.match(cashierSrc, /cp-footer-totals-strip/);
    assert.match(cashierSrc, /cp-bill-actions/);
    assert.match(cashierSrc, /cp-autoprint-pill/);
    assert.match(cashierSrc, /type:\s*'KOT_AND_BILL'/);
  });

  it("12. Sprint #84 Pro POS Cart Ledger, Zero POS Clutter & Full Hold Order Editor (% and ₹ flat discounts)", () => {
    // 12a. computeFlexibleDiscountPct supports % (2%) and flat ₹ (₹2, ₹5, ₹50) + caps safely at subtotal
    const dPct = computeFlexibleDiscountPct({ mode: "pct", value: 2, subtotal: 500 });
    assert.equal(dPct.mode, "pct");
    assert.equal(dPct.discountPct, 2);
    assert.equal(dPct.discountAmount, 10);
    assert.equal(dPct.effectivePct, 2);

    const dFlat2 = computeFlexibleDiscountPct({ mode: "flat", value: 2, subtotal: 100 });
    assert.equal(dFlat2.mode, "flat");
    assert.equal(dFlat2.discountPct, 0);
    assert.equal(dFlat2.discountAmount, 2);
    assert.equal(dFlat2.effectivePct, 2);

    const dFlat5 = computeFlexibleDiscountPct({ mode: "flat", value: 5, subtotal: 250 });
    assert.equal(dFlat5.discountAmount, 5);
    assert.equal(dFlat5.effectivePct, 2);

    const dCapped = computeFlexibleDiscountPct({ mode: "flat", value: 500, subtotal: 150 });
    assert.equal(dCapped.discountAmount, 150);
    assert.equal(dCapped.effectivePct, 100);

    // 12b. Guardrail enforcement for flat ₹ discount via evaluateCashierDiscountPolicy
    const okFlat = evaluateCashierDiscountPolicy({
      role: "cashier",
      toggles: { "cashier.void_discount": false },
      guardrails: { max_discount_pct: 10 },
      requestedPct: 0,
      requestedAmt: dFlat5.discountAmount,
      subtotal: 250
    });
    assert.equal(okFlat.allowedWithoutPin, true);
    assert.equal(okFlat.requiresPin, false);

    const pinFlat = evaluateCashierDiscountPolicy({
      role: "cashier",
      toggles: { "cashier.void_discount": false },
      guardrails: { max_discount_pct: 10 },
      requestedPct: 0,
      requestedAmt: 50,
      subtotal: 200
    });
    assert.equal(pinFlat.allowedWithoutPin, false);
    assert.equal(pinFlat.requiresPin, true);

    // 12c. renderPosTab contains ZERO .cp-held-bar or .cp-draft-banner / Offline Draft Restored clutter
    const cashierSrc = read("frontend/src/portals/cashier-portal.js");
    assert.doesNotMatch(cashierSrc, /cp-held-bar/, "POS Billing must not render .cp-held-bar clutter above menu");
    assert.doesNotMatch(cashierSrc, /cp-draft-banner|Offline Draft Restored/, "POS Billing must not render draft restore banner above menu");

    // 12d. Pro POS collapsible drawer + tabular ledger + full Hold Order Editor modal present
    for (const marker of [
      "cp-bill-topbar",
      "cp-inline-table-sel",
      "cp-cust-pill-btn",
      "cp-cust-drawer",
      "cp-deliv-mini-bar",
      "cp-cart-ledger",
      "cp-ledger-head",
      "cp-ledger-row",
      "cp-qty-pill",
      "cp-disc-mode-seg",
      "openHoldOrderEditorModal",
      "cp-hold-editor-modal",
      "cp-hold-add-search",
      "cp-hold-edit-items",
      "persistHoldOrderMutation",
      "cp-he-print-bill",
      "cp-he-settle"
    ]) {
      assert.ok(cashierSrc.includes(marker), `cashier-portal.js missing Sprint #84 marker: ${marker}`);
    }
  });
});
