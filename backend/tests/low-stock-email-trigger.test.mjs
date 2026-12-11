import "./test-env-guard.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";
import {
  DEFAULT_ALERT_SETTINGS,
  evaluateLowStockCandidates,
  checkAndTriggerLowStockAlerts,
  runDailyLowStockDigest
} from "../api/lib/alert-engine.js";
import alertsHandler from "../api/alerts.js";

function createMockReqRes({
  method = "POST",
  headers = {},
  body = {},
  query = {},
  user = null,
  role = null
} = {}) {
  const req = {
    method,
    url: "/api/alerts",
    headers: { ...headers },
    body,
    query,
    ...(user ? { user } : {}),
    ...(role ? { role } : {})
  };
  let statusCode = 200;
  let jsonBody = null;
  const res = {
    setHeader() {},
    getHeader() {},
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      jsonBody = data;
      return this;
    },
    end() {
      return this;
    }
  };
  return { req, res, getResult: () => ({ status: statusCode, body: jsonBody }) };
}

describe("Phase 2: Low-Stock Email Trigger, Anti-Spam Cooldown & Daily Digest", () => {
  it("1. evaluateLowStockCandidates classifies low_stock, out_of_stock, healthy, and cooldown items", () => {
    const now = Date.parse("2026-12-10T15:00:00Z");
    const items = [
      { id: "s1", name: "Fresh Paneer", category: "Dairy", qty: 4, min_stock: 5, unit: "kg" },
      { id: "s2", name: "Refined Oil", category: "Spices", qty: 0, min_qty: 10, unit: "ltr" },
      { id: "s3", name: "Basmati Rice", category: "Grains", qty: 25, min_stock: 10, unit: "kg" },
      {
        id: "s4",
        name: "Butter",
        category: "Dairy",
        qty: 2,
        min_stock: 5,
        unit: "kg",
        last_low_stock_alert_at: new Date(now - 2 * 3600 * 1000).toISOString() // 2h ago < 12h cooldown
      },
      {
        id: "s5",
        name: "Biryani Masala",
        category: "Spices",
        qty: 1,
        min_stock: 3,
        unit: "pkt",
        last_low_stock_alert_at: new Date(now - 14 * 3600 * 1000).toISOString() // 14h ago > 12h cooldown
      }
    ];

    const result = evaluateLowStockCandidates(items, now, 12);
    assert.equal(result.healthyCount, 1);
    assert.equal(result.skippedCooldown.length, 1);
    assert.equal(result.skippedCooldown[0].id, "s4");

    assert.equal(result.candidates.length, 3);
    const byId = Object.fromEntries(result.candidates.map((c) => [c.id, c]));
    assert.equal(byId.s1.severity, "low_stock");
    assert.equal(byId.s2.severity, "out_of_stock");
    assert.equal(byId.s2.min_stock, 10, "Must fall back to legacy min_qty column");
    assert.equal(byId.s5.severity, "low_stock");
  });

  it("2. checkAndTriggerLowStockAlerts fires once on threshold breach and enforces 12h anti-spam cooldown", async () => {
    const t0 = Date.parse("2026-12-10T10:00:00Z");
    const sandbox = createTestDatabaseSandbox({
      store_settings: [{ store_id: "s1", ...DEFAULT_ALERT_SETTINGS, low_stock_alert_cooldown_hours: 12 }],
      stock_items: [
        {
          id: "stk-paneer",
          sku: "DAI-001",
          name: "Fresh Paneer",
          category: "Dairy",
          qty: 4,
          min_stock: 5,
          unit: "kg",
          supplier: "Egra Dairy",
          last_low_stock_alert_at: null
        }
      ],
      notification_logs: []
    });

    // 1st deduction brings Paneer to 4 kg (<= 5 kg min_stock) -> MUST send alert & stamp last_low_stock_alert_at
    const first = await checkAndTriggerLowStockAlerts(["stk-paneer"], {
      dbClient: sandbox,
      nowMs: t0,
      apiKey: ""
    });
    assert.equal(first.triggered, true);
    assert.equal(first.alertedCount, 1);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1);
    assert.equal(sandbox._sandboxStore.notification_logs[0].event_type, "low_stock");
    assert.ok(sandbox._sandboxStore.stock_items[0].last_low_stock_alert_at);

    // 2nd deduction 1 hour later brings Paneer to 3.5 kg -> MUST skip due to 12h cooldown
    sandbox._sandboxStore.stock_items[0].qty = 3.5;
    const second = await checkAndTriggerLowStockAlerts(["stk-paneer"], {
      dbClient: sandbox,
      nowMs: t0 + 1 * 3600 * 1000,
      apiKey: ""
    });
    assert.equal(second.triggered, false);
    assert.equal(second.alertedCount, 0);
    assert.equal(second.skippedCooldown.length, 1);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1, "No duplicate spam email allowed within cooldown");

    // 3rd check 13 hours later with qty = 0 -> cooldown expired, fires out_of_stock alert!
    sandbox._sandboxStore.stock_items[0].qty = 0;
    const third = await checkAndTriggerLowStockAlerts(["stk-paneer"], {
      dbClient: sandbox,
      nowMs: t0 + 13 * 3600 * 1000,
      apiKey: ""
    });
    assert.equal(third.triggered, true);
    assert.equal(third.alertedCount, 1);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 2);
    assert.equal(sandbox._sandboxStore.notification_logs[1].event_type, "out_of_stock");
  });

  it("3. checkAndTriggerLowStockAlerts respects notify_on_low_stock=false unless force=true", async () => {
    const sandbox = createTestDatabaseSandbox({
      store_settings: [{ store_id: "s1", ...DEFAULT_ALERT_SETTINGS, notify_on_low_stock: false }],
      stock_items: [{ id: "stk-1", name: "Chicken", qty: 1, min_stock: 10, unit: "kg" }],
      notification_logs: []
    });

    const skipped = await checkAndTriggerLowStockAlerts(null, { dbClient: sandbox, apiKey: "" });
    assert.equal(skipped.triggered, false);
    assert.equal(skipped.reason, "LOW_STOCK_ALERTS_DISABLED");

    const forced = await checkAndTriggerLowStockAlerts(null, { dbClient: sandbox, force: true, apiKey: "" });
    assert.equal(forced.triggered, true);
    assert.equal(forced.alertedCount, 1);
  });

  it("4. runDailyLowStockDigest consolidates all low-stock items and 24h sales regardless of cooldown", async () => {
    const now = Date.parse("2026-12-10T03:30:00Z");
    const sandbox = createTestDatabaseSandbox({
      store_settings: [{ store_id: "s1", ...DEFAULT_ALERT_SETTINGS, daily_digest_enabled: true }],
      stock_items: [
        {
          id: "stk-1",
          name: "Paneer",
          qty: 2,
          min_stock: 5,
          unit: "kg",
          last_low_stock_alert_at: new Date(now - 3600 * 1000).toISOString() // recently alerted, still included in daily digest!
        },
        { id: "stk-2", name: "Cold Drink", qty: 0, min_stock: 20, unit: "pcs" },
        { id: "stk-3", name: "Salt", qty: 50, min_stock: 5, unit: "kg" }
      ],
      orders: [
        { id: "o1", total_amount: 1200, status: "delivered", payment_method: "cash", created_at: new Date(now - 5 * 3600 * 1000).toISOString() },
        { id: "o2", total_amount: 800, status: "delivered", payment_method: "upi", created_at: new Date(now - 4 * 3600 * 1000).toISOString() },
        { id: "o3", total_amount: 500, status: "cancelled", payment_method: "cash", created_at: new Date(now - 3 * 3600 * 1000).toISOString() }
      ],
      notification_logs: []
    });

    const digest = await runDailyLowStockDigest({ dbClient: sandbox, nowMs: now, apiKey: "" });
    assert.equal(digest.success, true);
    assert.equal(digest.lowStockCount, 2);
    assert.equal(digest.outOfStockCount, 1);
    assert.equal(digest.yesterdaySales.totalOrders, 2);
    assert.equal(digest.yesterdaySales.grossRevenue, 2000);
    assert.equal(digest.yesterdaySales.cashRevenue, 1200);
    assert.equal(digest.yesterdaySales.onlineRevenue, 800);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1);
    assert.equal(sandbox._sandboxStore.notification_logs[0].event_type, "daily_digest");
  });

  it("5. POST /api/alerts { action: 'check_stock' } authorizes Staff and rejects Customer", async () => {
    const custCall = createMockReqRes({
      method: "POST",
      user: { id: "u-cust", email: "cust@example.com" },
      role: "customer",
      body: { action: "check_stock" }
    });
    await alertsHandler(custCall.req, custCall.res);
    assert.equal(custCall.getResult().status, 403);

    const cashierCall = createMockReqRes({
      method: "POST",
      user: { id: "u-cash", email: "cashier@limra.in" },
      role: "cashier",
      body: { action: "check_stock", itemIds: ["stk-paneer"] }
    });
    await alertsHandler(cashierCall.req, cashierCall.res);
    assert.equal(cashierCall.getResult().status, 200);
    assert.equal(cashierCall.getResult().body.success, true);
  });
});
