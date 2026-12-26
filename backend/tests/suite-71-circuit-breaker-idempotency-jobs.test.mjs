import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #71: Circuit Breaker, Idempotency, Job Queue & Delivery Controls" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app } from "../../apps/api/dist/app.js";
import { CircuitBreaker, CircuitOpenError } from "../../apps/api/dist/lib/circuit-breaker.js";
import {
  acquireIdempotencyLock,
  clearMemoryIdempotencyLocks,
  completeIdempotencyLock,
  releaseIdempotencyLock,
} from "../../apps/api/dist/lib/idempotency.js";
import {
  clearMemoryBackgroundJobs,
  enqueueBackgroundJob,
  processPendingBackgroundJobs,
} from "../../apps/api/dist/lib/job-queue.js";
import { cacheInvalidate } from "../../apps/api/dist/lib/redis.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

const RIDER_TOKEN = "limra_test_rider_suite71_token";
const RIDER_TOKEN_HASH = crypto.createHash("sha256").update(RIDER_TOKEN).digest("hex");
const ADMIN_TOKEN = "limra_test_admin_suite71_token";
const ADMIN_TOKEN_HASH = crypto.createHash("sha256").update(ADMIN_TOKEN).digest("hex");

describe("Suite #71 — Circuit Breaker, Route-Scoped Idempotency, Job Queue, Delivery Controls & Infra", () => {
  let prevCronSecret;

  beforeEach(async () => {
    prevCronSecret = process.env.CRON_SECRET;
    clearMemoryIdempotencyLocks();
    clearMemoryBackgroundJobs();
    await cacheInvalidate("cms:");
  });

  afterEach(async () => {
    if (prevCronSecret !== undefined) process.env.CRON_SECRET = prevCronSecret;
    else delete process.env.CRON_SECRET;

    clearMemoryIdempotencyLocks();
    clearMemoryBackgroundJobs();
    await cacheInvalidate("cms:");
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. CircuitBreaker transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED and runs fallback when OPEN", async () => {
    const breaker = new CircuitBreaker("suite71-test", {
      failureThreshold: 2,
      resetTimeoutMs: 120,
    });
    assert.equal(breaker.getState(), "CLOSED");

    await assert.rejects(() =>
      breaker.execute(async () => {
        throw new Error("boom 1");
      })
    );
    assert.equal(breaker.getState(), "CLOSED");

    await assert.rejects(() =>
      breaker.execute(async () => {
        throw new Error("boom 2");
      })
    );
    assert.equal(breaker.getState(), "OPEN");

    // Fast-fail without fallback
    await assert.rejects(
      () => breaker.execute(async () => "unreachable"),
      (err) => err instanceof CircuitOpenError && err.code === "CIRCUIT_OPEN"
    );

    // Fallback when OPEN
    const fb = await breaker.execute(
      async () => "unreachable",
      () => "degraded-ok"
    );
    assert.equal(fb, "degraded-ok");

    // Wait past resetTimeoutMs -> HALF_OPEN -> CLOSED on success
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(breaker.getState(), "HALF_OPEN");

    const ok = await breaker.execute(async () => "recovered");
    assert.equal(ok, "recovered");
    assert.equal(breaker.getState(), "CLOSED");
  });

  it("2. Route-scoped idempotency prevents cross-route collision, rejects payload mismatch with 409, and releases lock on errors", async () => {
    const sandbox = createTestDatabaseSandbox({
      idempotency_keys: [],
      orders: [],
      order_items: [],
    });
    setSupabaseClientForTesting(sandbox, true);

    // Unit lock checks: route scoping + payload mismatch + release
    const acqA = await acquireIdempotencyLock({ key: "k-shared", route: "/api/orders", requestHash: "h1" });
    const acqB = await acquireIdempotencyLock({ key: "k-shared", route: "/api/create-order", requestHash: "h2" });
    assert.equal(acqA.status, "acquired");
    assert.equal(acqB.status, "acquired");

    const inFlight = await acquireIdempotencyLock({ key: "k-shared", route: "/api/orders", requestHash: "h1" });
    assert.equal(inFlight.status, "conflict");
    assert.equal(inFlight.code, "IDEMPOTENCY_CONFLICT");

    await completeIdempotencyLock({
      key: "k-shared",
      route: "/api/orders",
      statusCode: 201,
      responseBody: { success: true, data: { id: "ord-1" } },
      requestHash: "h1",
    });

    const mismatch = await acquireIdempotencyLock({ key: "k-shared", route: "/api/orders", requestHash: "h-diff" });
    assert.equal(mismatch.status, "conflict");
    assert.equal(mismatch.code, "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD");

    const replay = await acquireIdempotencyLock({ key: "k-shared", route: "/api/orders", requestHash: "h1" });
    assert.equal(replay.status, "replay");
    assert.equal(replay.statusCode, 201);

    await releaseIdempotencyLock({ key: "k-shared", route: "/api/orders" });
    const reacquired = await acquireIdempotencyLock({ key: "k-shared", route: "/api/orders", requestHash: "h-diff" });
    assert.equal(reacquired.status, "acquired");
    await releaseIdempotencyLock({ key: "k-shared", route: "/api/orders" });
    await releaseIdempotencyLock({ key: "k-shared", route: "/api/create-order" });

    // End-to-end POST /api/orders: validation error releases lock so retry succeeds without wedge
    const failKey = `idem-fail-${Date.now()}`;
    const badRes = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Idempotency-Key": failKey },
      body: JSON.stringify({ customerName: "Test", customerPhone: "9876543210", items: [] }),
    });
    assert.equal(badRes.status, 400);

    const retryPayload = {
      customerName: "Aarav Roy",
      customerPhone: "9876543210",
      orderType: "pickup",
      paymentMethod: "cod",
      items: [{ id: 1, name: "Chicken Dum Biryani", quantity: 1, price: 220 }],
    };
    const okRes = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Idempotency-Key": failKey },
      body: JSON.stringify(retryPayload),
    });
    assert.equal(okRes.status, 201);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);

    // Replay with same key & payload returns 200 idempotent_replay without double-inserting
    const replayRes = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Idempotency-Key": failKey },
      body: JSON.stringify(retryPayload),
    });
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.idempotent_replay, true);
    assert.equal(replayJson.data.id, okJson.data.id);

    // Mismatched payload on same key returns 409
    const mismatchRes = await app.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Idempotency-Key": failKey },
      body: JSON.stringify({ ...retryPayload, customerName: "Changed Name" }),
    });
    assert.equal(mismatchRes.status, 409);
    const mismatchJson = await mismatchRes.json();
    assert.equal(mismatchJson.code, "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD");
  });

  it("3. enqueueBackgroundJob, processPendingBackgroundJobs & /api/cron-watchdog?mode=jobs process jobs cleanly", async () => {
    const sandbox = createTestDatabaseSandbox({
      background_jobs: [],
      api_tokens: [
        {
          id: "tok-admin-71",
          name: "Admin 71",
          token_hash: ADMIN_TOKEN_HASH,
          scopes: ["admin"],
          revoked: false,
          expires_at: null,
          created_by: "admin-71",
        },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);

    // Unauthenticated cron call rejected with 401
    delete process.env.CRON_SECRET;
    const unauthCron = await app.request("/api/cron-watchdog?mode=jobs");
    assert.equal(unauthCron.status, 401);

    const job1 = await enqueueBackgroundJob({
      jobType: "email_alert",
      payload: { to: "owner@example.test", subject: "Test Alert", html: "<p>Ok</p>" },
    });
    assert.ok(job1.id);

    const stats = await processPendingBackgroundJobs({ limit: 10 });
    assert.equal(stats.processed, 1);
    assert.equal(stats.completed, 1);
    assert.equal(stats.failed, 0);

    // Enqueue another job and trigger via /api/cron-watchdog?mode=jobs with CRON_SECRET
    process.env.CRON_SECRET = "suite71_cron_secret_value";
    await enqueueBackgroundJob({
      jobType: "sheets_sync",
      payload: { data: { orderNumber: 123456 } },
    });

    const cronRes = await app.request("/api/cron-watchdog?mode=jobs", {
      headers: { "x-cron-secret": "suite71_cron_secret_value" },
    });
    assert.equal(cronRes.status, 200);
    const cronJson = await cronRes.json();
    assert.equal(cronJson.success, true);
    assert.equal(cronJson.mode, "jobs");
    assert.equal(cronJson.authorizedVia, "cron_secret");
    assert.equal(cronJson.data.processed, 1);
    assert.equal(cronJson.data.completed, 1);
  });

  it("4. delivery_controls enforces mask_customer_phone, allow_cod_collection, max_cash_in_hand & require_gps_on_milestone server-side", async () => {
    const orderCodId = "71717171-1111-4111-8111-111111111111";
    const orderGpsId = "71717171-2222-4222-8222-222222222222";

    const sandbox = createTestDatabaseSandbox({
      api_tokens: [
        {
          id: "tok-rider-71",
          name: "Rider 71",
          token_hash: RIDER_TOKEN_HASH,
          scopes: ["delivery"],
          revoked: false,
          expires_at: null,
          created_by: "rider-staff-71",
        },
      ],
      site_cms_config: [
        {
          id: "default",
          config: {
            delivery_controls: {
              mask_customer_phone: true,
              require_gps_on_milestone: true,
              allow_cod_collection: false,
              allow_upi_collection: true,
              max_cash_in_hand: 500,
              auto_assign_default_partner: false,
            },
          },
          updated_at: new Date().toISOString(),
        },
      ],
      orders: [
        {
          id: orderCodId,
          order_number: 7101,
          customer_name: "Guest One",
          customer_phone: "9876543210",
          order_type: "delivery",
          status: "confirmed",
          payment_status: "unpaid",
          delivery_status: "accepted",
          assigned_delivery_partner_id: "rider-staff-71",
          total_amount: 600,
          created_at: new Date().toISOString(),
        },
        {
          id: orderGpsId,
          order_number: 7102,
          customer_name: "Guest Two",
          customer_phone: "9123456789",
          order_type: "delivery",
          status: "confirmed",
          payment_status: "paid",
          delivery_status: "accepted",
          assigned_delivery_partner_id: "rider-staff-71",
          total_amount: 350,
          created_at: new Date().toISOString(),
        },
      ],
      order_items: [],
      rider_locations: [],
      sync_queue: [],
    });
    setSupabaseClientForTesting(sandbox, true);

    const riderHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${RIDER_TOKEN}`,
    };

    // 1. mask_customer_phone masks digits on GET /api/delivery
    const getDel = await app.request("/api/delivery", { headers: riderHeaders });
    assert.equal(getDel.status, 200);
    const getDelJson = await getDel.json();
    assert.equal(getDelJson.data.deliveryControls.mask_customer_phone, true);
    const maskedOrder = getDelJson.data.orders.find((o) => o.id === orderCodId);
    assert.equal(maskedOrder.customer_phone, "******3210");

    // 2. allow_cod_collection: false -> 403 PAYMENT_MODE_DISABLED
    const codDisabled = await app.request("/api/delivery", {
      method: "POST",
      headers: riderHeaders,
      body: JSON.stringify({ action: "collect_payment", orderId: orderCodId, paymentMode: "cash", amount: 600 }),
    });
    assert.equal(codDisabled.status, 403);
    assert.equal((await codDisabled.json()).code, "PAYMENT_MODE_DISABLED");

    // 3. Enable COD, test max_cash_in_hand (500) exceeded by 600 -> 400 MAX_CASH_IN_HAND_EXCEEDED
    await sandbox
      .from("site_cms_config")
      .update({
        config: {
          delivery_controls: {
            mask_customer_phone: true,
            require_gps_on_milestone: true,
            allow_cod_collection: true,
            allow_upi_collection: true,
            max_cash_in_hand: 500,
            auto_assign_default_partner: false,
          },
        },
      })
      .eq("id", "default");
    await cacheInvalidate("cms:");

    const maxCashRes = await app.request("/api/delivery", {
      method: "POST",
      headers: riderHeaders,
      body: JSON.stringify({ action: "collect_payment", orderId: orderCodId, paymentMode: "cash", amount: 600 }),
    });
    assert.equal(maxCashRes.status, 400);
    assert.equal((await maxCashRes.json()).code, "MAX_CASH_IN_HAND_EXCEEDED");

    // 4. require_gps_on_milestone: true without GPS -> 400 GPS_REQUIRED
    const gpsReqRes = await app.request("/api/delivery", {
      method: "POST",
      headers: riderHeaders,
      body: JSON.stringify({ action: "update_status", orderId: orderGpsId, status: "picked_up" }),
    });
    assert.equal(gpsReqRes.status, 400);
    assert.equal((await gpsReqRes.json()).code, "GPS_REQUIRED");
  });

  it("5. M3 SQL migration and GitHub backup & auto-rollback workflows exist with secret safety", () => {
    const sqlPath = path.join(
      ROOT_DIR,
      "database/migrations/20261225020000_enterprise_resilience_idempotency_jobs_controls.sql"
    );
    assert.ok(fs.existsSync(sqlPath));
    const sql = fs.readFileSync(sqlPath, "utf8");
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.idempotency_keys/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.background_jobs/i);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS pin_hash_v2/i);
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);

    const backupYml = fs.readFileSync(
      path.join(ROOT_DIR, ".github/workflows/supabase-daily-backup.yml"),
      "utf8"
    );
    assert.match(backupYml, /cron:\s*"0 2 \* \* \*"/);
    assert.match(backupYml, /\$\{\{\s*secrets\.SUPABASE_DB_URL\s*\}\}/);
    assert.match(backupYml, /pg_dump/);
    assert.doesNotMatch(backupYml, /ynrtlcasbndkrqeotgzt/);

    const rollbackYml = fs.readFileSync(
      path.join(ROOT_DIR, ".github/workflows/post-deploy-verify-rollback.yml"),
      "utf8"
    );
    assert.match(rollbackYml, /deployment_status/);
    assert.match(rollbackYml, /vercel rollback/);
    assert.match(rollbackYml, /\$\{\{\s*secrets\.VERCEL_TOKEN\s*\}\}/);
    assert.doesNotMatch(rollbackYml, /ynrtlcasbndkrqeotgzt/);
  });
});
