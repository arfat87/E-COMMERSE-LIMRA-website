import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #72: Telemetry, Redacting Logger, Timeouts & Health P95" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app } from "../../apps/api/dist/app.js";
import {
  clearRecentLogs,
  getRecentLogs,
  logInfo,
  redactSecrets,
} from "../../apps/api/dist/lib/logger.js";
import {
  getTelemetrySnapshot,
  parseOrCreateTraceparent,
  recordRequestTelemetry,
  resetTelemetryStats,
} from "../../apps/api/dist/lib/telemetry.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

const ADMIN_TOKEN = "limra_test_admin_suite72_token";
const ADMIN_TOKEN_HASH = crypto.createHash("sha256").update(ADMIN_TOKEN).digest("hex");
const CASHIER_TOKEN = "limra_test_cashier_suite72_token";
const CASHIER_TOKEN_HASH = crypto.createHash("sha256").update(CASHIER_TOKEN).digest("hex");

describe("Suite #72 — Redacting Logger, W3C Traceparent, AbortSignal Timeouts & /api/analytics?scope=health", () => {
  beforeEach(() => {
    clearRecentLogs();
    resetTelemetryStats();
  });

  afterEach(() => {
    clearRecentLogs();
    resetTelemetryStats();
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. logger.ts recursively redacts secrets, JWTs, Razorpay live keys & Bearer tokens", () => {
    const sampleJwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYWRtaW4ifQ.signaturePartHere";
    const redacted = redactSecrets({
      nested: {
        token: "secret-tok-123",
        password: "my-password",
        key_secret: "rzp_secret",
        service_role: "srk_123",
        supabase_key: "sb_key",
        authorization: "Bearer supersecrettokenvalue",
        note: `Attempt with rzp_live_AbCdEf123456 and ${sampleJwt}`,
      },
      safeField: "Chicken Biryani",
    });

    assert.equal(redacted.nested.token, "[REDACTED]");
    assert.equal(redacted.nested.password, "[REDACTED]");
    assert.equal(redacted.nested.key_secret, "[REDACTED]");
    assert.equal(redacted.nested.service_role, "[REDACTED]");
    assert.equal(redacted.nested.supabase_key, "[REDACTED]");
    assert.equal(redacted.nested.authorization, "[REDACTED]");
    assert.doesNotMatch(redacted.nested.note, /rzp_live_AbCdEf123456/);
    assert.doesNotMatch(redacted.nested.note, /signaturePartHere/);
    assert.match(redacted.nested.note, /\[REDACTED_RZP_KEY\]/);
    assert.match(redacted.nested.note, /\[REDACTED_JWT\]/);
    assert.equal(redacted.safeField, "Chicken Biryani");

    logInfo("Audit log with Bearer topsecret123456", {
      meta: { api_key: "leak-me-not", ok: true },
    });
    const logs = getRecentLogs(5);
    assert.equal(logs.length, 1);
    assert.match(logs[0].message, /Bearer \[REDACTED\]/);
    assert.equal(logs[0].meta.api_key, "[REDACTED]");
    assert.equal(logs[0].meta.ok, true);
  });

  it("2. telemetry.ts generates/propagates W3C traceparent and computes rolling P50/P95/P99 latency", () => {
    const generated = parseOrCreateTraceparent(null);
    assert.match(generated.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    assert.equal(generated.parentSpanId, null);

    const incomingTraceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const incomingSpanId = "00f067aa0ba902b7";
    const propagated = parseOrCreateTraceparent(`00-${incomingTraceId}-${incomingSpanId}-01`);
    assert.equal(propagated.traceId, incomingTraceId);
    assert.equal(propagated.parentSpanId, incomingSpanId);
    assert.notEqual(propagated.spanId, incomingSpanId);
    assert.match(propagated.traceparent, new RegExp(`^00-${incomingTraceId}-[0-9a-f]{16}-01$`));

    for (let i = 1; i <= 20; i++) {
      recordRequestTelemetry({
        method: "GET",
        path: "/api/menu",
        status: i === 20 ? 500 : 200,
        durationMs: i * 10,
      });
    }

    const snap = getTelemetrySnapshot();
    assert.equal(snap.global.count, 20);
    assert.equal(snap.global.errors, 1);
    assert.equal(snap.global.p50Ms, 100);
    assert.equal(snap.global.p95Ms, 190);
    assert.equal(snap.global.p99Ms, 200);
    assert.ok(snap.routes["GET /api/menu"]);
  });

  it("3. GET /api/analytics?scope=health enforces RBAC (401 unauth, 403 cashier) and returns P95 + Redis + circuit breakers for admin", async () => {
    const sandbox = createTestDatabaseSandbox({
      api_tokens: [
        {
          id: "tok-admin-72",
          name: "Admin 72",
          token_hash: ADMIN_TOKEN_HASH,
          scopes: ["admin"],
          revoked: false,
          expires_at: null,
          created_by: "admin-72",
        },
        {
          id: "tok-cashier-72",
          name: "Cashier 72",
          token_hash: CASHIER_TOKEN_HASH,
          scopes: ["cashier"],
          revoked: false,
          expires_at: null,
          created_by: "cashier-72",
        },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);

    const incomingTp = "00-11112222333344445555666677778888-9999aaaabbbbcccc-01";
    const unauthRes = await app.request("/api/analytics?scope=health", {
      headers: { traceparent: incomingTp },
    });
    assert.equal(unauthRes.status, 401);
    assert.match(
      unauthRes.headers.get("traceparent") || "",
      /^00-11112222333344445555666677778888-[0-9a-f]{16}-01$/
    );

    const cashierRes = await app.request("/api/analytics?scope=health", {
      headers: { Authorization: `Bearer ${CASHIER_TOKEN}` },
    });
    assert.equal(cashierRes.status, 403);

    const adminRes = await app.request("/api/analytics?scope=health", {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.headers.get("cache-control"), "no-store");

    const json = await adminRes.json();
    assert.equal(json.success, true);
    assert.ok(json.data.telemetry && typeof json.data.telemetry.global.p95Ms === "number");
    assert.ok(json.data.redis && ["upstash", "memory_lru"].includes(json.data.redis.mode));
    assert.ok(json.data.circuitBreakers && typeof json.data.circuitBreakers === "object");
    assert.ok(Array.isArray(json.data.recentLogs));
    assert.equal(typeof json.data.uptimeSec, "number");
  });

  it("4. AbortSignal.timeout is enforced in apps/web/src/core/api-client.ts and backend external fetchers", () => {
    const apiClientSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/core/api-client.ts"),
      "utf8"
    );
    assert.match(apiClientSrc, /DEFAULT_API_TIMEOUT_MS\s*=\s*15000/);
    assert.match(apiClientSrc, /AbortSignal\.timeout\(/);

    const redisSrc = fs.readFileSync(path.join(ROOT_DIR, "apps/api/src/lib/redis.ts"), "utf8");
    assert.match(redisSrc, /AbortSignal\.timeout\(REDIS_TIMEOUT_MS\)/);

    const telemetrySrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/api/src/lib/telemetry.ts"),
      "utf8"
    );
    assert.match(telemetrySrc, /AbortSignal\.timeout\(3000\)/);

    const jobQueueSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/api/src/lib/job-queue.ts"),
      "utf8"
    );
    assert.match(jobQueueSrc, /AbortSignal\.timeout\(8000\)/);
  });
});
