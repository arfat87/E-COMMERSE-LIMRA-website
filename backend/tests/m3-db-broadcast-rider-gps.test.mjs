import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #65: DB Broadcast, Rider GPS, IDOR, Auth OTP, Webhook & Egra Pricing" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app } from "../../apps/api/dist/app.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

const TOKEN_RIDER_A = "limra_test_rider_a_token";
const TOKEN_RIDER_B = "limra_test_rider_b_token";
const TOKEN_CASHIER = "limra_test_cashier_delivery_token";
const TOKEN_ADMIN = "limra_test_admin_tables_token";

function sha256(val) {
  return crypto.createHash("sha256").update(val).digest("hex");
}

describe("Suite #65: M3 DB Broadcast Migration, Rider GPS/IDOR, Staff OTP Block, Webhook HMAC & Egra Distance Tiers", () => {
  let sandbox;

  beforeEach(() => {
    sandbox = createTestDatabaseSandbox({
      api_tokens: [
        {
          id: "tok-admin-tables",
          name: "Admin",
          token_hash: sha256(TOKEN_ADMIN),
          scopes: ["admin"],
          revoked: false,
          expires_at: null,
          created_by: "staff-admin-1",
        },
        {
          id: "tok-rider-a",
          name: "Rider A",
          token_hash: sha256(TOKEN_RIDER_A),
          scopes: ["delivery"],
          revoked: false,
          expires_at: null,
          created_by: "rider-A",
        },
        {
          id: "tok-rider-b",
          name: "Rider B",
          token_hash: sha256(TOKEN_RIDER_B),
          scopes: ["delivery"],
          revoked: false,
          expires_at: null,
          created_by: "rider-B",
        },
        {
          id: "tok-cashier-del",
          name: "Cashier",
          token_hash: sha256(TOKEN_CASHIER),
          scopes: ["cashier"],
          revoked: false,
          expires_at: null,
          created_by: "cashier-1",
        },
      ],
      admin_users: [
        {
          id: "staff-admin-1",
          name: "Owner Admin",
          email: "owner@limra.in",
          phone: "9876543299",
          role: "owner",
          is_active: true,
        },
      ],
      orders: [
        {
          id: "aaaa1111-1111-4111-8111-111111111111",
          order_number: 6501,
          customer_name: "Arunava Sen",
          customer_phone: "9876543210",
          order_type: "delivery",
          status: "pending",
          ticket_status: "OPEN",
          payment_status: "unpaid",
          payment_method: "cod",
          total_amount: 450,
          subtotal_amount: 400,
          delivery_fee: 30,
          delivery_address: "Station Road, Egra",
          delivery_notes: "Ring doorbell twice",
          rider_notes: null,
          assigned_delivery_partner_id: null,
          delivery_status: null,
          delivery_settled_at: null,
          created_at: new Date().toISOString(),
        },
        {
          id: "bbbb2222-2222-4222-8222-222222222222",
          order_number: 6502,
          customer_name: "Bipasha Das",
          customer_phone: "9876543211",
          order_type: "delivery",
          status: "confirmed",
          ticket_status: "OPEN",
          payment_status: "unpaid",
          payment_method: "cod",
          total_amount: 320,
          subtotal_amount: 300,
          delivery_notes: "Leave at gate",
          rider_notes: null,
          assigned_delivery_partner_id: "rider-A",
          delivery_status: "out_for_delivery",
          delivery_settled_at: null,
          created_at: new Date().toISOString(),
        },
        {
          id: "cccc3333-3333-4333-8333-333333333333",
          order_number: 6503,
          customer_name: "Cash Delivered",
          customer_phone: "9876543212",
          order_type: "delivery",
          status: "delivered",
          ticket_status: "CLOSED",
          payment_status: "paid",
          payment_method: "cash",
          delivery_payment_mode: "cash",
          delivery_collected_amount: 550,
          total_amount: 550,
          assigned_delivery_partner_id: "rider-A",
          delivery_status: "delivered",
          delivery_settled_at: null,
          created_at: new Date().toISOString(),
        },
        {
          id: "dddd4444-4444-4444-8444-444444444444",
          order_number: 6504,
          customer_name: "UPI Delivered",
          customer_phone: "9876543213",
          order_type: "delivery",
          status: "delivered",
          ticket_status: "CLOSED",
          payment_status: "paid",
          payment_method: "cash",
          delivery_payment_mode: "upi",
          delivery_collected_amount: 700,
          total_amount: 700,
          assigned_delivery_partner_id: "rider-A",
          delivery_status: "delivered",
          delivery_settled_at: null,
          created_at: new Date().toISOString(),
        },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);
  });

  afterEach(() => {
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. M1 SQL migration defines public.menu_items, public.rider_locations, realtime.send() triggers, hardened RPCs & anon revocations", () => {
    const sqlPath = path.join(
      ROOT_DIR,
      "database/migrations/20261224010000_m1_monorepo_canonical_schema_gst_broadcast.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.menu_items/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.rider_locations/i);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.tr_broadcast_order_change/i);
    assert.match(sql, /CREATE TRIGGER trg_orders_broadcast_change/i);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.tr_broadcast_rider_location/i);
    assert.match(sql, /CREATE TRIGGER trg_rider_locations_broadcast/i);
    assert.match(sql, /PERFORM realtime\.send\(/i);

    // settle_rider_handover_atomic strictly filters delivery_payment_mode = 'cash' (never OR payment_method = 'cash')
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.settle_rider_handover_atomic/i);
    assert.match(sql, /AND delivery_payment_mode = 'cash'/i);
    assert.doesNotMatch(sql, /OR payment_method = 'cash'/i);

    // update_delivery_order_progress supports 'accepted', rider_notes isolation & COD_PAYMENT_REQUIRED
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.update_delivery_order_progress/i);
    assert.match(sql, /'accepted'/);
    assert.match(sql, /rider_notes = CASE/i);
    assert.match(sql, /COD_PAYMENT_REQUIRED/);

    // Revokes anon on SECURITY DEFINER RPCs
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.next_fy_invoice_number\(timestamptz\) FROM PUBLIC, anon, authenticated/i);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.settle_order_atomic\(uuid, text, text, text\) FROM PUBLIC, anon/i);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.settle_rider_handover_atomic\(uuid, uuid, text\) FROM PUBLIC, anon/i);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.update_delivery_order_progress\(uuid, text, text\) FROM PUBLIC, anon/i);
  });

  it("2. Hono /api/delivery enforces accept_order, rider_locations GPS, rider IDOR, 400 COD_PAYMENT_REQUIRED & cash-only handover", async () => {
    const orderUnassigned = "aaaa1111-1111-4111-8111-111111111111";
    const orderAssignedA = "bbbb2222-2222-4222-8222-222222222222";

    // Rider A tries update_status on unassigned order BEFORE accept_order -> 403 FORBIDDEN
    const preAcceptRes = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_RIDER_A}`,
      },
      body: JSON.stringify({
        action: "update_status",
        orderId: orderUnassigned,
        status: "picked_up",
      }),
    });
    assert.equal(preAcceptRes.status, 403);
    const preAcceptBody = await preAcceptRes.json();
    assert.equal(preAcceptBody.code, "FORBIDDEN");

    // Rider A accepts unassigned order -> delivery_status: 'accepted'
    const acceptRes = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_RIDER_A}`,
      },
      body: JSON.stringify({ action: "accept_order", orderId: orderUnassigned }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptBody = await acceptRes.json();
    assert.equal(acceptBody.data.delivery_status, "accepted");
    assert.equal(acceptBody.data.assigned_delivery_partner_id, "rider-A");

    // Rider B tries to steal Rider A's accepted order -> 409 ALREADY_ASSIGNED
    const stealRes = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_RIDER_B}`,
      },
      body: JSON.stringify({ action: "accept_order", orderId: orderUnassigned }),
    });
    assert.equal(stealRes.status, 409);

    // Rider B tries update_status on Rider A's order -> 403 FORBIDDEN (IDOR blocked)
    const idorRes = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_RIDER_B}`,
      },
      body: JSON.stringify({
        action: "update_status",
        orderId: orderAssignedA,
        status: "picked_up",
      }),
    });
    assert.equal(idorRes.status, 403);
    const idorBody = await idorRes.json();
    assert.equal(idorBody.code, "FORBIDDEN");

    // Rider A updates live GPS -> persisted to public.rider_locations
    const gpsRes = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_RIDER_A}`,
      },
      body: JSON.stringify({
        action: "update_rider_location",
        latitude: 21.871234,
        longitude: 87.482345,
        accuracy: 8,
        orderId: orderAssignedA,
      }),
    });
    assert.equal(gpsRes.status, 200);
    assert.equal(sandbox._sandboxStore.rider_locations.length, 1);
    assert.equal(sandbox._sandboxStore.rider_locations[0].rider_id, "rider-A");
    assert.equal(sandbox._sandboxStore.rider_locations[0].latitude, 21.871234);

    // Rider A tries update_status('delivered') before collecting payment -> 400 COD_PAYMENT_REQUIRED
    const codBlocked = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_RIDER_A}`,
      },
      body: JSON.stringify({
        action: "update_status",
        orderId: orderAssignedA,
        status: "delivered",
      }),
    });
    assert.equal(codBlocked.status, 400);
    const codBlockedBody = await codBlocked.json();
    assert.equal(codBlockedBody.code, "COD_PAYMENT_REQUIRED");

    // Rider A marks out_for_delivery with rider note -> writes rider_notes, preserves customer delivery_notes
    const outRes = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_RIDER_A}`,
      },
      body: JSON.stringify({
        action: "update_status",
        orderId: orderAssignedA,
        status: "out_for_delivery",
        notes: "Reached main gate",
      }),
    });
    assert.equal(outRes.status, 200);
    const updatedB = sandbox._sandboxStore.orders.find((o) => o.id === orderAssignedA);
    assert.equal(updatedB.rider_notes, "Reached main gate");
    assert.equal(updatedB.delivery_notes, "Leave at gate");

    // Cashier settles rider handover -> filters strictly delivery_payment_mode = 'cash' (₹550 only, excludes ₹700 UPI order)
    const handoverRes = await app.request("/api/delivery", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_CASHIER}`,
      },
      body: JSON.stringify({ action: "settle_handover", riderId: "rider-A" }),
    });
    assert.equal(handoverRes.status, 200);
    const handoverBody = await handoverRes.json();
    assert.equal(handoverBody.data.settled_orders_count, 1);
    assert.equal(handoverBody.data.settled_amount, 550);
  });

  it("3. Hono /api/auth blocks staff email OTP with 403 STAFF_OTP_LOGIN_FORBIDDEN, /api/webhook verifies raw-body HMAC fail-closed & /api/orders enforces Egra 5km/10km minimums", async () => {
    // 1. Staff email OTP login forbidden
    const staffOtpRes = await app.request("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "send-email-otp",
        email: "owner@limra.in",
      }),
    });
    assert.equal(staffOtpRes.status, 403);
    const staffOtpBody = await staffOtpRes.json();
    assert.equal(staffOtpBody.code, "STAFF_OTP_LOGIN_FORBIDDEN");

    // 2. Razorpay webhook fail-closed raw-body HMAC-SHA256
    const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;
    try {
      delete process.env.RAZORPAY_WEBHOOK_SECRET;
      delete process.env.RAZORPAY_KEY_SECRET;

      const unconfiguredRes = await app.request("/api/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-razorpay-signature": "abc" },
        body: "{}",
      });
      assert.equal(unconfiguredRes.status, 500);

      process.env.RAZORPAY_WEBHOOK_SECRET = "test_rzp_webhook_secret_123";

      const badSigRes = await app.request("/api/razorpay-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-razorpay-signature": "0".repeat(64) },
        body: '{"event":"payment.captured"}',
      });
      assert.equal(badSigRes.status, 400);
      const badSigBody = await badSigRes.json();
      assert.equal(badSigBody.code, "INVALID_SIGNATURE");

      const rawPayload = JSON.stringify({
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: "pay_test123456",
              order_id: "order_rzp_1",
              amount: 45000,
              currency: "INR",
              notes: { order_id: "aaaa1111-1111-4111-8111-111111111111" },
            },
          },
        },
      });
      const validSig = crypto
        .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
        .update(rawPayload)
        .digest("hex");

      const okWebhookRes = await app.request("/api/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-razorpay-signature": validSig },
        body: rawPayload,
      });
      assert.equal(okWebhookRes.status, 200);
      const paidOrder = sandbox._sandboxStore.orders.find(
        (o) => o.id === "aaaa1111-1111-4111-8111-111111111111"
      );
      assert.equal(paidOrder.payment_status, "paid");
    } finally {
      if (prevWebhookSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
      if (prevKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
    }

    // 3. Egra >5km (₹500) and >10km (₹1,500) minimum food order checks
    const midBlocked = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.65" },
      body: JSON.stringify({
        customerName: "Distance Tester",
        customerPhone: "9876500001",
        orderType: "delivery",
        latitude: 21.9233074, // ~7 km from Egra origin
        longitude: 87.4793798,
        items: [{ name: "Chicken Roll", quantity: 3, price: 150 }], // ₹450 < ₹500
      }),
    });
    assert.equal(midBlocked.status, 400);
    const midBlockedBody = await midBlocked.json();
    assert.equal(midBlockedBody.code, "MIN_ORDER_DISTANCE_NOT_MET");
    assert.equal(midBlockedBody.error.details.requiredMin, 500);

    const farBlocked = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.66" },
      body: JSON.stringify({
        customerName: "Distance Tester",
        customerPhone: "9876500002",
        orderType: "delivery",
        latitude: 21.9683074, // ~12 km from Egra origin
        longitude: 87.4793798,
        items: [{ name: "Family Pack", quantity: 2, price: 600 }], // ₹1,200 < ₹1,500
      }),
    });
    assert.equal(farBlocked.status, 400);
    const farBlockedBody = await farBlocked.json();
    assert.equal(farBlockedBody.code, "MIN_ORDER_DISTANCE_NOT_MET");
    assert.equal(farBlockedBody.error.details.requiredMin, 1500);
  });

  it("4. Staff phone send-otp returns 403 STAFF_OTP_LOGIN_FORBIDDEN, GET /api/tables?qrConfig=true splits indoor (1..9) vs outdoor (10..19), and exact 5.01/10.01/15.01 km gates fail closed", async () => {
    // 1. Staff phone OTP login forbidden
    const phoneOtpRes = await app.request("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.70" },
      body: JSON.stringify({
        action: "send-otp",
        phone: "9876543299",
      }),
    });
    assert.equal(phoneOtpRes.status, 403);
    const phoneOtpBody = await phoneOtpRes.json();
    assert.equal(phoneOtpBody.code, "STAFF_OTP_LOGIN_FORBIDDEN");

    // 2. GET /api/tables?qrConfig=true returns zone 'indoor' for Table 9 and 'outdoor' for Table 10
    const qrRes = await app.request("/api/tables?qrConfig=true", {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN_ADMIN}` },
    });
    assert.equal(qrRes.status, 200);
    const qrBody = await qrRes.json();
    assert.equal(qrBody.success, true);
    const table9 = qrBody.data.tables.find((t) => t.tableNumber === 9);
    const table10 = qrBody.data.tables.find((t) => t.tableNumber === 10);
    assert.equal(table9.zone, "indoor");
    assert.equal(table10.zone, "outdoor");

    // 3. Exact distance threshold checks: 5.01 km @ ₹499, 10.01 km @ ₹1,499, and 15.01 km out-of-range
    const edge5 = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.71" },
      body: JSON.stringify({
        customerName: "Boundary Tester",
        customerPhone: "9876500011",
        orderType: "delivery",
        distance_km: 5.01,
        items: [{ name: "Biryani Bowl", price: 499, quantity: 1 }],
      }),
    });
    assert.equal(edge5.status, 400);
    const edge5Body = await edge5.json();
    assert.equal(edge5Body.code, "MIN_ORDER_DISTANCE_NOT_MET");
    assert.equal(edge5Body.error.details.requiredMin, 500);

    const edge10 = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.72" },
      body: JSON.stringify({
        customerName: "Boundary Tester",
        customerPhone: "9876500012",
        orderType: "delivery",
        distance_km: 10.01,
        items: [{ name: "Party Platter", price: 1499, quantity: 1 }],
      }),
    });
    assert.equal(edge10.status, 400);
    const edge10Body = await edge10.json();
    assert.equal(edge10Body.code, "MIN_ORDER_DISTANCE_NOT_MET");
    assert.equal(edge10Body.error.details.requiredMin, 1500);

    const edge15 = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.73" },
      body: JSON.stringify({
        customerName: "Boundary Tester",
        customerPhone: "9876500013",
        orderType: "delivery",
        distance_km: 15.01,
        items: [{ name: "Mega Feast", price: 2000, quantity: 1 }],
      }),
    });
    assert.equal(edge15.status, 400);
    const edge15Body = await edge15.json();
    assert.equal(edge15Body.code, "DELIVERY_OUT_OF_RANGE");
  });
});
