import "./test-env-guard.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { sendSuccess, sendError } from "../api/lib/api-response.js";
import {
  normalizeBackendRole,
  isStaffBackendRole,
  resolveEffectiveSectionToggles,
  hasSectionAccess,
  hasRequiredRole
} from "../api/lib/auth-middleware.js";
import rbacHandler from "../api/rbac.js";
import deliveryHandler from "../api/delivery.js";
import customerProfileHandler, {
  sanitizeCustomerAddresses,
  sanitizePrivacyPrefs
} from "../api/customer-profile.js";
import analyticsHandler from "../api/analytics.js";
import menuHandler from "../api/menu.js";
import dbHandler from "../api/db.js";

function createMockReqRes({
  method = "GET",
  url = "/",
  headers = {},
  body = {},
  query = {},
  user = null,
  role = null,
  staffId = null,
  sectionToggles = null
} = {}) {
  const req = {
    method,
    url,
    headers: { ...headers },
    body,
    query,
    ...(user ? { user } : {}),
    ...(role ? { role } : {}),
    ...(staffId ? { staffId } : {}),
    ...(sectionToggles ? { sectionToggles } : {}),
    socket: { remoteAddress: "127.0.0.1" }
  };

  const resData = {
    statusCode: 200,
    headers: {},
    body: null
  };

  const res = {
    status(code) {
      resData.statusCode = code;
      return this;
    },
    setHeader(k, v) {
      resData.headers[String(k).toLowerCase()] = v;
      return this;
    },
    json(data) {
      resData.body = data;
      return this;
    }
  };

  return { req, res, resData };
}

describe("Phase 1: Database Migration & Schema Sync", () => {
  const migPath = path.resolve("database/migrations/20261130010000_phase1_rbac_delivery_customer_foundation.sql");
  const schemaPath = path.resolve("database/schema.sql");
  const migSql = fs.readFileSync(migPath, "utf8");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");

  it("1. Migration defines section_toggles, default_delivery_partner_id, delivery tracking & privacy_prefs", () => {
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS section_toggles/i);
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS section_overrides/i);
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS default_delivery_partner_id/i);
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS assigned_delivery_partner_id/i);
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS delivery_status/i);
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS delivery_collected_amount/i);
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS privacy_prefs/i);
    assert.match(migSql, /ADD COLUMN IF NOT EXISTS last_login_at/i);
  });

  it("2. Migration seeds Kitchen & Data/Stock User roles and creates atomic delivery RPCs & auto-assign trigger", () => {
    assert.match(migSql, /'Kitchen'/);
    assert.match(migSql, /'Data \/ Stock User'/);
    assert.match(migSql, /tr_auto_assign_default_delivery_partner/i);
    assert.match(migSql, /CREATE OR REPLACE FUNCTION public\.update_delivery_order_progress/i);
    assert.match(migSql, /CREATE OR REPLACE FUNCTION public\.settle_rider_handover_atomic/i);
    assert.match(migSql, /INVALID_DELIVERY_STATUS/);
  });

  it("3. Master schema.sql stays synchronized with orders delivery fields, admin_users overrides & customer_profiles", () => {
    assert.match(schemaSql, /assigned_delivery_partner_id/i);
    assert.match(schemaSql, /section_overrides/i);
    assert.match(schemaSql, /privacy_prefs/i);
    assert.match(schemaSql, /'delivery partner'/i);
  });
});

describe("Phase 1: Standardized JSON Envelope & Auth Middleware", () => {
  it("4. sendSuccess & sendError emit standardized { success, data, error, meta } envelopes and X-Request-Id", () => {
    const ok = createMockReqRes({ headers: { "x-request-id": "req-123" } });
    sendSuccess(ok.req, ok.res, { hello: "world" });
    assert.equal(ok.resData.statusCode, 200);
    assert.equal(ok.resData.body.success, true);
    assert.deepEqual(ok.resData.body.data, { hello: "world" });
    assert.equal(ok.resData.body.error, null);
    assert.equal(ok.resData.body.meta.requestId, "req-123");
    assert.equal(ok.resData.headers["x-request-id"], "req-123");

    const bad = createMockReqRes();
    sendError(bad.req, bad.res, { status: 403, code: "SECTION_DISABLED", message: "Turned OFF" });
    assert.equal(bad.resData.statusCode, 403);
    assert.equal(bad.resData.body.success, false);
    assert.equal(bad.resData.body.data, null);
    assert.equal(bad.resData.body.error.code, "SECTION_DISABLED");
    assert.equal(bad.resData.body.error.message, "Turned OFF");
    assert.ok(bad.resData.body.meta.requestId);
  });

  it("5. normalizeBackendRole, isStaffBackendRole & hasRequiredRole support all 8 roles", () => {
    assert.equal(normalizeBackendRole("Delivery Rider"), "delivery");
    assert.equal(normalizeBackendRole("Data / Stock User"), "data_user");
    assert.equal(normalizeBackendRole("Service Captain"), "waiter");
    assert.equal(isStaffBackendRole("delivery"), true);
    assert.equal(isStaffBackendRole("data_user"), true);
    assert.equal(isStaffBackendRole("customer"), false);

    assert.equal(hasRequiredRole("admin", ["delivery"]), true);
    assert.equal(hasRequiredRole("delivery", ["delivery"]), true);
    assert.equal(hasRequiredRole("delivery", ["cashier"]), false);
    assert.equal(hasRequiredRole("data_user", ["data_user"]), true);
    assert.equal(hasRequiredRole("data_user", ["admin"]), false);
  });

  it("6. resolveEffectiveSectionToggles merges defaults + overrides while locking cashier.pos_billing = true", () => {
    const resolved = resolveEffectiveSectionToggles(
      "cashier",
      { "cashier.stock_view": true },
      { "cashier.pos_billing": false, "cashier.delivery_dispatch": false }
    );
    assert.equal(resolved["cashier.pos_billing"], true, "Core POS billing must remain locked ON");
    assert.equal(resolved["cashier.stock_view"], true);
    assert.equal(resolved["cashier.delivery_dispatch"], false);
    assert.equal(resolved["cashier.daily_data_only"], true);
    assert.equal(resolved["cashier.full_sales"], false);

    assert.equal(hasSectionAccess({ user: { id: "u1" }, role: "cashier", sectionToggles: resolved }, "cashier.delivery_dispatch"), false);
    assert.equal(hasSectionAccess({ user: { id: "u2" }, role: "admin" }, "cashier.delivery_dispatch"), true);
  });
});

describe("Phase 1: /api/rbac, /api/delivery & /api/customer-profile Security", () => {
  it("7. /api/rbac rejects unauthenticated callers, returns self toggles to staff, and blocks non-admins from PATCH or ?scope=all", async () => {
    const unauth = createMockReqRes({ method: "GET" });
    await rbacHandler(unauth.req, unauth.res);
    assert.equal(unauth.resData.statusCode, 401);

    const selfReq = createMockReqRes({
      method: "GET",
      user: { id: "u-cashier", email: "c@limra.com" },
      role: "cashier",
      staffId: "staff-cashier-1"
    });
    await rbacHandler(selfReq.req, selfReq.res);
    assert.equal(selfReq.resData.statusCode, 200);
    assert.equal(selfReq.resData.body.success, true);
    assert.equal(selfReq.resData.body.data.sectionToggles["cashier.pos_billing"], true);

    const forbiddenAll = createMockReqRes({
      method: "GET",
      query: { scope: "all" },
      user: { id: "u-cashier" },
      role: "cashier"
    });
    await rbacHandler(forbiddenAll.req, forbiddenAll.res);
    assert.equal(forbiddenAll.resData.statusCode, 403);

    const forbiddenPatch = createMockReqRes({
      method: "PATCH",
      body: { staffId: "s1", sectionOverrides: { "cashier.full_sales": true } },
      user: { id: "u-cashier" },
      role: "cashier"
    });
    await rbacHandler(forbiddenPatch.req, forbiddenPatch.res);
    assert.equal(forbiddenPatch.resData.statusCode, 403);
  });

  it("8. /api/delivery enforces Cashier section toggle and rejects Accept/Reject buttons", async () => {
    const unauth = createMockReqRes({ method: "GET" });
    await deliveryHandler(unauth.req, unauth.res);
    assert.equal(unauth.resData.statusCode, 401);

    const waiterDenied = createMockReqRes({
      method: "GET",
      user: { id: "u-waiter" },
      role: "waiter"
    });
    await deliveryHandler(waiterDenied.req, waiterDenied.res);
    assert.equal(waiterDenied.resData.statusCode, 403);

    const cashierDisabled = createMockReqRes({
      method: "GET",
      user: { id: "u-cashier" },
      role: "cashier",
      sectionToggles: { "cashier.delivery_dispatch": false }
    });
    await deliveryHandler(cashierDisabled.req, cashierDisabled.res);
    assert.equal(cashierDisabled.resData.statusCode, 403);
    assert.equal(cashierDisabled.resData.body.error.code, "SECTION_DISABLED");

    const acceptAttempt = createMockReqRes({
      method: "PATCH",
      user: { id: "u-rider" },
      role: "delivery",
      staffId: "rider-1",
      body: { action: "update_status", orderId: "ord-1", status: "accept" }
    });
    await deliveryHandler(acceptAttempt.req, acceptAttempt.res);
    assert.equal(acceptAttempt.resData.statusCode, 400);
    assert.equal(acceptAttempt.resData.body.error.code, "ACCEPT_REJECT_NOT_SUPPORTED");

    const badPay = createMockReqRes({
      method: "PATCH",
      user: { id: "u-rider" },
      role: "delivery",
      staffId: "rider-1",
      body: { action: "collect_payment", orderId: "ord-1", paymentMode: "crypto" }
    });
    await deliveryHandler(badPay.req, badPay.res);
    assert.equal(badPay.resData.statusCode, 400);
    assert.equal(badPay.resData.body.error.code, "INVALID_PAYMENT_MODE");
  });

  it("9. /api/customer-profile enforces owner-only directory access and validates editable fields", async () => {
    const unauth = createMockReqRes({ method: "GET" });
    await customerProfileHandler(unauth.req, unauth.res);
    assert.equal(unauth.resData.statusCode, 401);

    const cashierAll = createMockReqRes({
      method: "GET",
      query: { all: "true" },
      user: { id: "u-cashier" },
      role: "cashier"
    });
    await customerProfileHandler(cashierAll.req, cashierAll.res);
    assert.equal(cashierAll.resData.statusCode, 403);

    const badPhone = createMockReqRes({
      method: "PUT",
      user: { id: "cust-1" },
      role: "customer",
      body: { phone: "123" }
    });
    await customerProfileHandler(badPhone.req, badPhone.res);
    assert.equal(badPhone.resData.statusCode, 400);
    assert.equal(badPhone.resData.body.error.code, "INVALID_PHONE");

    const cleanAddrs = sanitizeCustomerAddresses([
      { label: "Home", address_line: "Near Bus Stand", landmark: "Main Road", latitude: 21.8603, longitude: 87.4768, is_default: true },
      { label: "InvalidTag", address_line: "Market", is_default: false }
    ]);
    assert.equal(cleanAddrs.length, 2);
    assert.equal(cleanAddrs[0].label, "Home");
    assert.equal(cleanAddrs[1].label, "Other");

    const cleanPrivacy = sanitizePrivacyPrefs({ save_addresses: true, promo_offers: false });
    assert.equal(cleanPrivacy.save_addresses, true);
    assert.equal(cleanPrivacy.order_updates, true);
    assert.equal(cleanPrivacy.promo_offers, false);
  });

  it("10. /api/analytics, /api/menu & /api/db enforce role boundaries and live section toggles", async () => {
    const cashierFullSalesDenied = createMockReqRes({
      method: "GET",
      query: { scope: "full" },
      user: { id: "u-cashier" },
      role: "cashier",
      sectionToggles: { "cashier.daily_data_only": true, "cashier.full_sales": false }
    });
    await analyticsHandler(cashierFullSalesDenied.req, cashierFullSalesDenied.res);
    assert.equal(cashierFullSalesDenied.resData.statusCode, 403);

    const kitchenPricePatchDenied = createMockReqRes({
      method: "PATCH",
      user: { id: "u-kitchen" },
      role: "kitchen",
      sectionToggles: { "kitchen.oos_toggle": true },
      body: { id: 101, price: 1 }
    });
    await menuHandler(kitchenPricePatchDenied.req, kitchenPricePatchDenied.res);
    assert.equal(kitchenPricePatchDenied.resData.statusCode, 403);

    const dataUserOrdersDenied = createMockReqRes({
      method: "POST",
      user: { id: "u-data" },
      role: "data_user",
      body: { action: "update", table: "orders", filter: { id: "o1" }, updates: { status: "delivered" } }
    });
    await dbHandler(dataUserOrdersDenied.req, dataUserOrdersDenied.res);
    assert.equal(dataUserOrdersDenied.resData.statusCode, 403);

    const deliveryAcceptDbDenied = createMockReqRes({
      method: "POST",
      user: { id: "u-rider" },
      role: "delivery",
      staffId: "rider-1",
      body: { action: "update", table: "orders", filter: { id: "o1" }, updates: { delivery_status: "accept" } }
    });
    await dbHandler(deliveryAcceptDbDenied.req, deliveryAcceptDbDenied.res);
    assert.equal(deliveryAcceptDbDenied.resData.statusCode, 400);
    assert.match(deliveryAcceptDbDenied.resData.body.error.message, /ACCEPT_REJECT_NOT_SUPPORTED/);
  });
});
