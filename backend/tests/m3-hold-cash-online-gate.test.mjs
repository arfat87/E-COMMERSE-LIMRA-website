import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #63: Hold-Bill Cash vs Online/UPI Gate" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HoldBillSettleSchema, SAC_RESTAURANT_SERVICE } from "../../packages/shared/dist/index.js";
import { app } from "../../apps/api/dist/app.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";
import legacyOrdersHandler from "../api/orders.js";
import { supabase as legacySupabase } from "../api/lib/supabase.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

const CASHIER_TOKEN = "limra_test_cashier_hold_gate_token";
const CASHIER_TOKEN_HASH = crypto.createHash("sha256").update(CASHIER_TOKEN).digest("hex");

function createHoldOrder(id, orderNumber) {
  return {
    id,
    order_number: orderNumber,
    customer_name: "Walk-in Guest",
    customer_phone: "9999999999",
    order_type: "dine_in",
    table_number: 4,
    status: "hold",
    ticket_status: "HOLD",
    payment_status: "unpaid",
    payment_method: "pay_later",
    payment_confirmed_by_cashier: false,
    total_amount: 420,
    subtotal_amount: 400,
    cgst_amount: 10,
    sgst_amount: 10,
    sac_code: SAC_RESTAURANT_SERVICE,
    invoice_number: null,
    notes: "[HOLD_ORDER] [TABLE: 4]",
    created_at: new Date().toISOString(),
  };
}

function createLegacyMockReqRes({ method = "PATCH", body = {}, user, role, staffId } = {}) {
  const resData = { statusCode: 200, headers: {}, body: null };
  const req = {
    method,
    url: "/api/orders",
    headers: {},
    body,
    query: {},
    user,
    role,
    staffId,
  };
  const res = {
    setHeader(k, v) {
      resData.headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return resData.headers[String(k).toLowerCase()];
    },
    status(code) {
      resData.statusCode = code;
      return this;
    },
    json(data) {
      resData.body = data;
      return this;
    },
    send(data) {
      resData.body = data;
      return this;
    },
    end() {
      return this;
    },
  };
  return { req, res, resData };
}

describe("Suite #63: M3 Hold-Bill Cash vs Online/UPI Gate", () => {
  let sandbox;

  beforeEach(() => {
    sandbox = createTestDatabaseSandbox({
      api_tokens: [
        {
          id: "tok-cashier-1",
          name: "Test Cashier Token",
          token_hash: CASHIER_TOKEN_HASH,
          scopes: ["cashier"],
          revoked: false,
          expires_at: null,
          created_by: "cashier-staff-1",
        },
      ],
      orders: [
        createHoldOrder("11111111-1111-4111-8111-111111111111", 6301),
        createHoldOrder("22222222-2222-4222-8222-222222222222", 6302),
      ],
      order_items: [
        {
          id: "oi-6301",
          order_id: "11111111-1111-4111-8111-111111111111",
          item_name: "Chicken Biryani",
          quantity: 1,
          unit_price: 400,
          line_total: 400,
        },
        {
          id: "oi-6302",
          order_id: "22222222-2222-4222-8222-222222222222",
          item_name: "Paneer Tikka",
          quantity: 2,
          unit_price: 200,
          line_total: 400,
        },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);
  });

  afterEach(() => {
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. HoldBillSettleSchema rejects missing/default payment_method & unconfirmed confirmation, accepts explicit modes", () => {
    // Missing payment_method (no default allowed)
    const missingMethod = HoldBillSettleSchema.safeParse({
      payment_confirmed_by_cashier: true,
    });
    assert.equal(missingMethod.success, false, "HoldBillSettleSchema must not default payment_method");

    // Empty / invalid payment_method
    const emptyMethod = HoldBillSettleSchema.safeParse({
      payment_method: "",
      payment_confirmed_by_cashier: true,
    });
    assert.equal(emptyMethod.success, false);

    // payment_confirmed_by_cashier: false rejected
    const unconfirmed = HoldBillSettleSchema.safeParse({
      payment_method: "cash",
      payment_confirmed_by_cashier: false,
    });
    assert.equal(unconfirmed.success, false);

    // Missing payment_confirmed_by_cashier rejected
    const missingConfirm = HoldBillSettleSchema.safeParse({
      payment_method: "upi",
    });
    assert.equal(missingConfirm.success, false);

    // Valid explicit methods accepted
    for (const method of ["cash", "upi", "card", "mixed"]) {
      const ok = HoldBillSettleSchema.safeParse({
        payment_method: method,
        payment_confirmed_by_cashier: true,
      });
      assert.equal(ok.success, true, `Expected ${method} with confirmed=true to pass`);
      assert.equal(ok.data.payment_method, method);
      assert.equal(ok.data.payment_confirmed_by_cashier, true);
    }
  });

  it("2. Hono PATCH /api/orders rejects unconfirmed HOLD -> CLOSED/PAID with 400 PAYMENT_CONFIRMATION_REQUIRED and succeeds on explicit Cash or Online/UPI", async () => {
    const orderIdCash = "11111111-1111-4111-8111-111111111111";
    const orderIdUpi = "22222222-2222-4222-8222-222222222222";

    // Reject missing payment_method
    const noMethodRes = await app.request("/api/orders", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CASHIER_TOKEN}`,
      },
      body: JSON.stringify({
        id: orderIdCash,
        ticket_status: "CLOSED",
        payment_status: "paid",
        payment_confirmed_by_cashier: true,
      }),
    });
    assert.equal(noMethodRes.status, 400);
    const noMethodBody = await noMethodRes.json();
    assert.equal(noMethodBody.code, "PAYMENT_CONFIRMATION_REQUIRED");

    // Reject payment_confirmed_by_cashier: false
    const unconfirmedRes = await app.request("/api/orders", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CASHIER_TOKEN}`,
      },
      body: JSON.stringify({
        id: orderIdCash,
        ticket_status: "PAID",
        payment_status: "paid",
        payment_method: "cash",
        payment_confirmed_by_cashier: false,
      }),
    });
    assert.equal(unconfirmedRes.status, 400);
    const unconfirmedBody = await unconfirmedRes.json();
    assert.equal(unconfirmedBody.code, "PAYMENT_CONFIRMATION_REQUIRED");

    // Confirm with explicit Cash
    const cashOkRes = await app.request("/api/orders", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CASHIER_TOKEN}`,
      },
      body: JSON.stringify({
        id: orderIdCash,
        status: "delivered",
        ticket_status: "CLOSED",
        payment_status: "paid",
        payment_method: "cash",
        payment_confirmed_by_cashier: true,
      }),
    });
    assert.equal(cashOkRes.status, 200);
    const cashOkBody = await cashOkRes.json();
    assert.equal(cashOkBody.success, true);
    assert.equal(cashOkBody.data.ticket_status, "CLOSED");
    assert.equal(cashOkBody.data.payment_status, "paid");
    assert.equal(cashOkBody.data.payment_method, "cash");
    assert.equal(cashOkBody.data.sac_code, "996331");
    assert.match(String(cashOkBody.data.invoice_number || ""), /^LIM\/\d{2}-\d{2}\/\d{4,}$/);

    // Confirm with explicit Online/UPI ('online' normalizes to 'upi')
    const upiOkRes = await app.request("/api/orders", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CASHIER_TOKEN}`,
      },
      body: JSON.stringify({
        id: orderIdUpi,
        status: "delivered",
        ticket_status: "CLOSED",
        payment_status: "paid",
        payment_method: "online",
        payment_confirmed_by_cashier: true,
      }),
    });
    assert.equal(upiOkRes.status, 200);
    const upiOkBody = await upiOkRes.json();
    assert.equal(upiOkBody.success, true);
    assert.equal(upiOkBody.data.ticket_status, "CLOSED");
    assert.equal(upiOkBody.data.payment_status, "paid");
    assert.equal(upiOkBody.data.payment_method, "upi");
    assert.equal(upiOkBody.data.sac_code, "996331");
    assert.match(String(upiOkBody.data.invoice_number || ""), /^LIM\/\d{2}-\d{2}\/\d{4,}$/);
  });

  it("3. Legacy backend/api/orders.js PATCH enforces Hold-Bill Cash vs Online/UPI gate & issues FY invoice_number", async () => {
    const legacyIdCash = "33333333-3333-4333-8333-333333333333";
    const legacyIdUpi = "44444444-4444-4444-8444-444444444444";
    legacySupabase._sandboxStore.orders.push(
      createHoldOrder(legacyIdCash, 6303),
      createHoldOrder(legacyIdUpi, 6304)
    );

    const cashierIdentity = {
      user: { id: "cashier-legacy-1", email: "cashier@limra.local" },
      role: "cashier",
      staffId: "cashier-legacy-1",
    };

    // Reject missing confirmation
    const missingConf = createLegacyMockReqRes({
      ...cashierIdentity,
      body: {
        id: legacyIdCash,
        ticket_status: "CLOSED",
        payment_status: "paid",
        payment_method: "cash",
      },
    });
    await legacyOrdersHandler(missingConf.req, missingConf.res);
    assert.equal(missingConf.resData.statusCode, 400);
    assert.equal(missingConf.resData.body.code, "PAYMENT_CONFIRMATION_REQUIRED");

    // Reject missing payment_method
    const missingPm = createLegacyMockReqRes({
      ...cashierIdentity,
      body: {
        id: legacyIdCash,
        ticket_status: "PAID",
        payment_status: "paid",
        payment_confirmed_by_cashier: true,
      },
    });
    await legacyOrdersHandler(missingPm.req, missingPm.res);
    assert.equal(missingPm.resData.statusCode, 400);
    assert.equal(missingPm.resData.body.code, "PAYMENT_CONFIRMATION_REQUIRED");

    // Succeed on explicit Cash confirmation
    const cashOk = createLegacyMockReqRes({
      ...cashierIdentity,
      body: {
        id: legacyIdCash,
        status: "delivered",
        ticket_status: "CLOSED",
        payment_status: "paid",
        payment_method: "cash",
        payment_confirmed_by_cashier: true,
      },
    });
    await legacyOrdersHandler(cashOk.req, cashOk.res);
    assert.equal(cashOk.resData.statusCode, 200);
    assert.equal(cashOk.resData.body.success, true);
    assert.equal(cashOk.resData.body.data.sac_code, "996331");
    assert.match(String(cashOk.resData.body.data.invoice_number || ""), /^LIM\/\d{2}-\d{2}\/\d{4,}$/);

    // Succeed on explicit UPI confirmation
    const upiOk = createLegacyMockReqRes({
      ...cashierIdentity,
      body: {
        id: legacyIdUpi,
        status: "delivered",
        ticket_status: "CLOSED",
        payment_status: "paid",
        payment_method: "upi",
        payment_confirmed_by_cashier: true,
      },
    });
    await legacyOrdersHandler(upiOk.req, upiOk.res);
    assert.equal(upiOk.resData.statusCode, 200);
    assert.equal(upiOk.resData.body.success, true);
    assert.equal(upiOk.resData.body.data.payment_method, "upi");
    assert.equal(upiOk.resData.body.data.sac_code, "996331");
    assert.match(String(upiOk.resData.body.data.invoice_number || ""), /^LIM\/\d{2}-\d{2}\/\d{4,}$/);
  });

  it("4. HoldSettleModal.tsx initializes selectedMethod to null (no default Cash) and disables Confirm & Settle until chosen", () => {
    const modalPath = path.join(ROOT_DIR, "apps/web/src/modules/cashier/HoldSettleModal.tsx");
    const src = fs.readFileSync(modalPath, "utf8");

    assert.match(
      src,
      /useState<HoldSettlePaymentMethod\s*\|\s*null>\(null\)/,
      "selectedMethod state must initialize to null"
    );
    assert.match(
      src,
      /if\s*\(open\)\s*\{\s*setSelectedMethod\(null\)/,
      "selectedMethod must reset to null when modal opens"
    );
    assert.doesNotMatch(
      src,
      /useState<[^>]*>\(\s*['"]cash['"]\s*\)/,
      "HoldSettleModal must NEVER default selectedMethod to 'cash'"
    );
    assert.match(
      src,
      /disabled=\{!selectedMethod\s*\|\|\s*submitting\}/,
      "Confirm & Settle button must stay disabled until selectedMethod is chosen"
    );
    assert.match(
      src,
      /payment_confirmed_by_cashier:\s*true/,
      "Payload must explicitly send payment_confirmed_by_cashier: true"
    );
  });

  it("5. Hono PATCH /api/orders transitions HOLD -> PAID atomically and recomputes totals accurately when items are updated", async () => {
    const orderIdHoldPaid = "55555555-5555-4555-8555-555555555555";
    const orderIdHoldEdit = "66666666-6666-4666-8666-666666666666";
    sandbox._sandboxStore.orders.push(
      createHoldOrder(orderIdHoldPaid, 6305),
      createHoldOrder(orderIdHoldEdit, 6306)
    );

    // 5a. Update items while keeping order on HOLD -> totals recomputed accurately
    const updateHoldRes = await app.request("/api/orders", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CASHIER_TOKEN}`,
      },
      body: JSON.stringify({
        id: orderIdHoldEdit,
        ticket_status: "HOLD",
        items: [
          { name: "Mutton Biryani", price: 300, quantity: 2 }, // ₹600
          { name: "Firni", price: 100, quantity: 1 },          // ₹100 -> subtotal ₹700, 5% GST ₹35 -> ₹735
        ],
      }),
    });
    assert.equal(updateHoldRes.status, 200);
    const updateHoldBody = await updateHoldRes.json();
    assert.equal(updateHoldBody.success, true);
    assert.equal(updateHoldBody.data.ticket_status, "HOLD");
    assert.equal(updateHoldBody.data.subtotal_amount, 700);
    assert.equal(updateHoldBody.data.cgst_amount, 17.5);
    assert.equal(updateHoldBody.data.sgst_amount, 17.5);
    assert.equal(updateHoldBody.data.total_amount, 735);

    // 5b. Transition HOLD -> PAID with updated items + explicit UPI confirmation -> settles atomically with recomputed totals & FY invoice_number
    const holdToPaidRes = await app.request("/api/orders", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CASHIER_TOKEN}`,
      },
      body: JSON.stringify({
        id: orderIdHoldPaid,
        ticket_status: "PAID",
        payment_method: "upi",
        payment_confirmed_by_cashier: true,
        items: [
          { name: "Chicken Tandoori", price: 250, quantity: 2 }, // ₹500 -> 5% GST ₹25 -> ₹525
        ],
      }),
    });
    assert.equal(holdToPaidRes.status, 200);
    const holdToPaidBody = await holdToPaidRes.json();
    assert.equal(holdToPaidBody.success, true);
    assert.equal(holdToPaidBody.data.payment_status, "paid");
    assert.equal(holdToPaidBody.data.ticket_status, "CLOSED");
    assert.equal(holdToPaidBody.data.payment_method, "upi");
    assert.equal(holdToPaidBody.data.subtotal_amount, 500);
    assert.equal(holdToPaidBody.data.total_amount, 525);
    assert.match(String(holdToPaidBody.data.invoice_number || ""), /^LIM\/\d{2}-\d{2}\/\d{4,}$/);
  });

  it("6. orders.ts & backend/api/orders.js never assign sandboxInvoiceSeq when isSandboxActive() is false", async () => {
    const honoOrdersSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/api/src/routes/orders.ts"),
      "utf8"
    );
    const legacyOrdersSrc = fs.readFileSync(
      path.join(ROOT_DIR, "backend/api/orders.js"),
      "utf8"
    );

    // Every sandboxInvoiceSeq increment in orders.ts must be gated by isSandboxActive()
    const honoMatches = [...honoOrdersSrc.matchAll(/sandboxInvoiceSeq/g)];
    assert.ok(honoMatches.length >= 2);
    assert.match(honoOrdersSrc, /cleanPayStatus === "paid" && isSandboxActive\(\)\s*\?\s*formatFyInvoiceNumber\(\+\+sandboxInvoiceSeq\)/);
    assert.match(honoOrdersSrc, /if\s*\(isSandboxActive\(\)\)\s*\{\s*updatePayload\["invoice_number"\]\s*=\s*formatFyInvoiceNumber\(\+\+sandboxInvoiceSeq\)/);

    // Legacy backend/api/orders.js must gate formatLegacyFyInvoiceNumber() behind IS_DATABASE_SANDBOX_ACTIVE
    assert.match(
      legacyOrdersSrc,
      /cleanPayStatus === "paid" && IS_DATABASE_SANDBOX_ACTIVE\s*\?\s*formatLegacyFyInvoiceNumber\(\)\s*:\s*null/
    );

    // Runtime check with isSandboxActive() === false
    const nonSandboxClient = createTestDatabaseSandbox({
      api_tokens: sandbox._sandboxStore.api_tokens,
      orders: [createHoldOrder("77777777-7777-4777-8777-777777777777", 6307)],
    });
    setSupabaseClientForTesting(nonSandboxClient, false);

    const billedRes = await app.request("/api/orders", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CASHIER_TOKEN}`,
      },
      body: JSON.stringify({
        id: "77777777-7777-4777-8777-777777777777",
        ticket_status: "BILLED",
      }),
    });
    assert.equal(billedRes.status, 200);
    const billedBody = await billedRes.json();
    assert.equal(
      billedBody.data.invoice_number ?? null,
      null,
      "Non-sandbox mode must NOT assign synthetic sandboxInvoiceSeq invoice_number"
    );
  });
});
