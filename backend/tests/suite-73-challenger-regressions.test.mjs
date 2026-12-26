import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #73: Gate 2 Challenger Regression Tests" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { app } from "../../apps/api/dist/app.js";
import {
  acquireIdempotencyLock,
  clearMemoryIdempotencyLocks,
} from "../../apps/api/dist/lib/idempotency.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";

describe("Suite #73 — Gate 2 Challenger Regression Tests", () => {
  beforeEach(() => {
    clearMemoryIdempotencyLocks();
  });

  afterEach(() => {
    clearMemoryIdempotencyLocks();
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. Concurrent acquireIdempotencyLock calls with same route+key allow exactly 1 acquirer", async () => {
    const sandbox = createTestDatabaseSandbox({ idempotency_keys: [] });
    setSupabaseClientForTesting(sandbox, true);

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        acquireIdempotencyLock({
          key: "concurrent-unit-key",
          route: "/api/orders",
          requestHash: "hash-1",
        })
      )
    );

    const acquired = results.filter((r) => r.status === "acquired").length;
    const conflicts = results.filter((r) => r.status === "conflict").length;
    assert.equal(acquired, 1, `Expected exactly 1 lock acquisition, got ${acquired}`);
    assert.equal(conflicts, 9, `Expected 9 in-flight conflicts, got ${conflicts}`);
  });

  it("2. Concurrent POST /api/orders with identical X-Idempotency-Key creates at most 1 order", async () => {
    const sandbox = createTestDatabaseSandbox({
      idempotency_keys: [],
      orders: [],
      order_items: [],
    });
    setSupabaseClientForTesting(sandbox, true);

    const payload = {
      customerName: "Concurrent Guest",
      customerPhone: "9876543210",
      orderType: "pickup",
      paymentMethod: "cod",
      items: [{ id: 1, name: "Chicken Dum Biryani", quantity: 1, price: 220 }],
    };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.request("/api/orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Idempotency-Key": "concurrent-order-key",
            "x-forwarded-for": "127.0.0.42",
          },
          body: JSON.stringify(payload),
        })
      )
    );

    const createdCount = responses.filter((r) => r.status === 201).length;
    const { data: orderRows } = await sandbox.from("orders").select("id");
    assert.equal(createdCount, 1, `Expected exactly 1 HTTP 201 response, got ${createdCount}`);
    assert.equal(orderRows.length, 1, `Expected exactly 1 order row in DB, got ${orderRows.length}`);
  });
});
