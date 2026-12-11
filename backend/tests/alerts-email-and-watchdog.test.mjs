import "./test-env-guard.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";
import {
  LIMRA_EMAIL_THEME,
  normalizeRecipientList,
  buildNewOnlineOrderEmail,
  buildUnacceptedOrderEscalationEmail,
  buildLowStockAlertEmail,
  buildDailyDigestEmail,
  sendEmail
} from "../api/lib/mailer.js";
import {
  DEFAULT_ALERT_SETTINGS,
  sanitizeAlertSettings,
  getAlertSettings,
  saveAlertSettings,
  recordPosHeartbeat,
  getPosHeartbeatStatus,
  evaluatePosHeartbeat,
  evaluateUnacceptedOrders,
  isAlertableOnlineOrder,
  sendNewOrderOwnerAlert,
  runOrderWatchdog
} from "../api/lib/alert-engine.js";
import alertsHandler from "../api/alerts.js";
import cronWatchdogHandler from "../api/cron-watchdog.js";
import ordersHandler from "../api/orders.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

function createMockReqRes({
  method = "GET",
  url = "/",
  headers = {},
  body = {},
  query = {},
  user = null,
  role = null,
  staffId = null
} = {}) {
  const req = {
    method,
    url,
    headers: { ...headers },
    body,
    query,
    ...(user ? { user } : {}),
    ...(role ? { role } : {}),
    ...(staffId ? { staffId } : {})
  };

  let statusCode = 200;
  let jsonBody = null;
  const resHeaders = {};
  const res = {
    setHeader(k, v) {
      resHeaders[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return resHeaders[String(k).toLowerCase()];
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      jsonBody = data;
      return this;
    },
    send(data) {
      jsonBody = data;
      return this;
    },
    end() {
      return this;
    }
  };

  return {
    req,
    res,
    getResult: () => ({ status: statusCode, body: jsonBody, headers: resHeaders })
  };
}

describe("Phase 2: Migration, Resend Email Engine, Watchdog & /api/alerts", () => {
  it("1. Migration 20261215000000 includes alert columns, logs/push tables & 16 granular Cashier toggles", () => {
    const migPath = path.join(
      ROOT_DIR,
      "database/migrations/20261215000000_alerts_watchdog_and_granular_rbac.sql"
    );
    assert.ok(fs.existsSync(migPath), "Migration file must exist");
    const sql = fs.readFileSync(migPath, "utf8");

    const requiredSnippets = [
      "admin_alert_emails",
      "notify_on_new_online_order",
      "unaccepted_order_alert_minutes",
      "unaccepted_order_critical_minutes",
      "notify_on_low_stock",
      "low_stock_alert_cooldown_hours",
      "daily_digest_enabled",
      "daily_digest_time",
      "store_accepting_online_orders",
      "accepted_at",
      "alert_sent_count",
      "last_alert_sent_at",
      "min_stock",
      "last_low_stock_alert_at",
      "CREATE TABLE IF NOT EXISTS public.notification_logs",
      "CREATE TABLE IF NOT EXISTS public.push_subscriptions",
      "max_discount_pct",
      "cashier.hold_orders",
      "cashier.kot_print",
      "cashier.shift_management",
      "cashier.stock_in_out",
      "cashier.refund_closed",
      "cashier.reprint_bill",
      "cashier.edit_item_price",
      "cashier.customer_lookup"
    ];

    for (const token of requiredSnippets) {
      assert.ok(sql.includes(token), `Migration must include '${token}'`);
    }
  });

  it("2. Mailer templates render LIMRA Royal Amber HTML, escape XSS, and include action links", () => {
    const newOrderMail = buildNewOnlineOrderEmail({
      id: "ord-1",
      order_number: 1042,
      customer_name: "Rahim <script>alert(1)</script>",
      customer_phone: "+91 9876543210",
      order_type: "delivery",
      payment_method: "razorpay",
      payment_status: "paid",
      total_amount: 640,
      latitude: 21.899,
      longitude: 87.537,
      landmark: "Near Bus Stand",
      items: [{ item_name: "Chicken Biryani", quantity: 2, unit_price: 320, line_total: 640 }]
    });

    assert.ok(newOrderMail.subject.includes("#1042"));
    assert.ok(newOrderMail.html.includes(LIMRA_EMAIL_THEME.brandPrimary));
    assert.ok(!newOrderMail.html.includes("<script>"), "Must escape HTML injection");
    assert.ok(newOrderMail.html.includes("tel:+919876543210"), "Must include click-to-call link");
    assert.ok(newOrderMail.html.includes("maps.google.com/?q=21.899,87.537"), "Must include Maps pin");

    const escMail = buildUnacceptedOrderEscalationEmail(
      { id: "ord-2", order_number: 1043, customer_name: "Suman", customer_phone: "9876500000", total_amount: 320 },
      { waitMinutes: 4, severity: "urgent", posOffline: true }
    );
    assert.ok(escMail.subject.includes("[URGENT]") && escMail.subject.includes("POS OFFLINE"));
    assert.ok(escMail.html.includes("POS OFFLINE"));

    const lowMail = buildLowStockAlertEmail([
      { name: "Paneer", category: "Dairy", qty: 2, min_stock: 5, unit: "kg", supplier: "Local Dairy" }
    ]);
    assert.ok(lowMail.subject.includes("LOW STOCK"));
    assert.ok(lowMail.html.includes("Paneer"));

    const digestMail = buildDailyDigestEmail({
      lowStockItems: [{ name: "Oil", qty: 0, min_stock: 10, unit: "ltr" }],
      yesterdaySales: { totalOrders: 25, grossRevenue: 12500 }
    });
    assert.ok(digestMail.subject.includes("Daily Morning Digest"));
    assert.ok(digestMail.html.includes("12500.00"));
  });

  it("3. sendEmail calls Resend HTTP API when apiKey is set and logs delivery in notification_logs", async () => {
    const sandbox = createTestDatabaseSandbox();
    let capturedReq = null;

    const mockFetch = async (url, init) => {
      capturedReq = { url, init, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: "re_test_12345" })
      };
    };

    const res = await sendEmail({
      to: "owner@limra.in, manager@limra.in, invalid-email",
      subject: "Test Resend Alert",
      html: "<p>Hello</p>",
      eventType: "new_order",
      referenceId: "ord-100",
      dbClient: sandbox,
      fetchImpl: mockFetch,
      apiKey: "re_live_test_key",
      fromEmail: "LIMRA <alerts@limra.in>"
    });

    assert.equal(res.success, true);
    assert.equal(res.mode, "resend");
    assert.equal(res.messageId, "re_test_12345");
    assert.equal(capturedReq.url, "https://api.resend.com/emails");
    assert.deepEqual(capturedReq.body.to, ["owner@limra.in", "manager@limra.in"]);

    const logs = sandbox._sandboxStore.notification_logs;
    assert.equal(logs.length, 1);
    assert.equal(logs[0].status, "sent");
    assert.equal(logs[0].event_type, "new_order");
    assert.equal(logs[0].provider, "resend");
  });

  it("4. sendEmail falls back safely when RESEND_API_KEY is unset and records simulated log", async () => {
    const sandbox = createTestDatabaseSandbox();
    const res = await sendEmail({
      to: ["owner@limra.in"],
      subject: "Simulated Alert",
      html: "<p>Fallback</p>",
      eventType: "test",
      dbClient: sandbox,
      apiKey: ""
    });

    assert.equal(res.success, true);
    assert.equal(res.simulated, true);
    assert.equal(res.mode, "console_fallback");
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1);
    assert.equal(sandbox._sandboxStore.notification_logs[0].status, "simulated");
  });

  it("5. evaluatePosHeartbeat detects online vs stale POS terminals", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");

    const online = evaluatePosHeartbeat(
      [{ id: "d1", device_name: "Cashier Counter 1", last_seen_at: "2026-12-10T11:59:15Z" }],
      now
    );
    assert.equal(online.isOnline, true);
    assert.equal(online.activeDeviceCount, 1);
    assert.equal(online.secondsSinceLastSeen, 45);

    const offline = evaluatePosHeartbeat(
      [{ id: "d1", device_name: "Cashier Counter 1", last_seen_at: "2026-12-10T11:50:00Z" }],
      now
    );
    assert.equal(offline.isOnline, false);
    assert.equal(offline.activeDeviceCount, 0);

    const empty = evaluatePosHeartbeat([], now);
    assert.equal(empty.isOnline, false);
    assert.equal(empty.latestLastSeenAt, null);
  });

  it("6. evaluateUnacceptedOrders enforces 3m Urgent, 7m Critical, POS offline check, and anti-spam cap", () => {
    const now = Date.parse("2026-12-10T12:15:00Z");
    const stalePos = "2026-12-10T12:00:00Z"; // 15 min stale -> POS OFFLINE

    const orders = [
      // 1m old website order -> too fresh
      {
        id: "o-fresh",
        order_number: 2001,
        status: "pending",
        order_type: "delivery",
        notes: "[SOURCE: website]",
        created_at: new Date(now - 1 * 60 * 1000).toISOString(),
        alert_sent_count: 0
      },
      // 4m old website order, count 0 -> 1st URGENT escalation
      {
        id: "o-urgent",
        order_number: 2002,
        status: "pending",
        order_type: "delivery",
        notes: "[SOURCE: website]",
        created_at: new Date(now - 4 * 60 * 1000).toISOString(),
        alert_sent_count: 0
      },
      // 5m old website order, count 1 -> already alerted urgent, wait until 7m
      {
        id: "o-waiting-crit",
        order_number: 2003,
        status: "pending",
        order_type: "delivery",
        notes: "[SOURCE: website]",
        created_at: new Date(now - 5 * 60 * 1000).toISOString(),
        alert_sent_count: 1
      },
      // 8m old website order, count 1 -> 2nd CRITICAL escalation
      {
        id: "o-critical",
        order_number: 2004,
        status: "pending",
        order_type: "pickup",
        notes: "[SOURCE: website]",
        created_at: new Date(now - 8 * 60 * 1000).toISOString(),
        alert_sent_count: 1
      },
      // 12m old website order, count 2 -> capped (anti-spam)
      {
        id: "o-capped",
        order_number: 2005,
        status: "pending",
        order_type: "delivery",
        notes: "[SOURCE: website]",
        created_at: new Date(now - 12 * 60 * 1000).toISOString(),
        alert_sent_count: 2
      },
      // Confirmed/accepted order -> skipped
      {
        id: "o-accepted",
        order_number: 2006,
        status: "pending",
        accepted_at: new Date(now - 3 * 60 * 1000).toISOString(),
        order_type: "delivery",
        notes: "[SOURCE: website]",
        created_at: new Date(now - 9 * 60 * 1000).toISOString(),
        alert_sent_count: 0
      },
      // Local POS counter order -> skipped
      {
        id: "o-pos",
        order_number: 2007,
        status: "pending",
        order_type: "takeaway",
        notes: "[SOURCE: pos]",
        created_at: new Date(now - 10 * 60 * 1000).toISOString(),
        alert_sent_count: 0
      }
    ];

    const result = evaluateUnacceptedOrders(orders, stalePos, DEFAULT_ALERT_SETTINGS, now);
    assert.equal(result.posOffline, true);
    assert.equal(result.escalations.length, 2);

    const urgentEsc = result.escalations.find((e) => e.order.id === "o-urgent");
    const critEsc = result.escalations.find((e) => e.order.id === "o-critical");
    assert.ok(urgentEsc, "4m unaccepted order must trigger urgent escalation");
    assert.equal(urgentEsc.severity, "urgent");
    assert.equal(urgentEsc.nextAlertCount, 1);

    assert.ok(critEsc, "8m unaccepted order must trigger critical escalation");
    assert.equal(critEsc.severity, "critical");
    assert.equal(critEsc.nextAlertCount, 2);
  });

  it("7. runOrderWatchdog updates alert_sent_count and prevents duplicate alerts on immediate re-run", async () => {
    const now = Date.parse("2026-12-10T13:00:00Z");
    const sandbox = createTestDatabaseSandbox({
      store_settings: [{ store_id: "s1", ...DEFAULT_ALERT_SETTINGS }],
      pos_devices: [],
      orders: [
        {
          id: "ord-wd-1",
          order_number: 3055,
          customer_name: "Ananya",
          customer_phone: "9876543210",
          order_type: "delivery",
          total_amount: 450,
          status: "pending",
          notes: "[SOURCE: website] Selected Area: Egra",
          created_at: new Date(now - 4 * 60 * 1000).toISOString(),
          alert_sent_count: 0
        }
      ],
      notification_logs: []
    });

    const firstRun = await runOrderWatchdog({ dbClient: sandbox, nowMs: now, apiKey: "" });
    assert.equal(firstRun.success, true);
    assert.equal(firstRun.posOffline, true);
    assert.equal(firstRun.escalatedCount, 1);
    assert.equal(sandbox._sandboxStore.orders[0].alert_sent_count, 1);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1);
    assert.equal(sandbox._sandboxStore.notification_logs[0].event_type, "unaccepted_escalation");

    // Immediate re-run 30 seconds later must NOT send another alert
    const secondRun = await runOrderWatchdog({ dbClient: sandbox, nowMs: now + 30000, apiKey: "" });
    assert.equal(secondRun.escalatedCount, 0);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1);

    // Run at 8 minutes -> triggers 2nd CRITICAL escalation
    const thirdRun = await runOrderWatchdog({ dbClient: sandbox, nowMs: now + 4 * 60 * 1000, apiKey: "" });
    assert.equal(thirdRun.escalatedCount, 1);
    assert.equal(thirdRun.escalations[0].severity, "critical");
    assert.equal(sandbox._sandboxStore.orders[0].alert_sent_count, 2);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 2);
    assert.equal(sandbox._sandboxStore.notification_logs[1].event_type, "unaccepted_critical");
  });

  it("8. sendNewOrderOwnerAlert sends for website orders and skips local POS counter orders", async () => {
    const sandbox = createTestDatabaseSandbox({
      store_settings: [{ store_id: "s1", ...DEFAULT_ALERT_SETTINGS }],
      notification_logs: []
    });

    const webRes = await sendNewOrderOwnerAlert(
      {
        id: "web-1",
        order_number: 4001,
        customer_name: "Priya",
        customer_phone: "9876543210",
        order_type: "delivery",
        notes: "[SOURCE: website]",
        total_amount: 520,
        items: [{ item_name: "Paneer Butter Masala", quantity: 1, unit_price: 260, line_total: 260 }]
      },
      { dbClient: sandbox, apiKey: "" }
    );
    assert.equal(webRes.triggered, true);
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1);
    assert.equal(sandbox._sandboxStore.notification_logs[0].event_type, "new_order");

    const posRes = await sendNewOrderOwnerAlert(
      {
        id: "pos-1",
        order_number: 4002,
        customer_name: "Walk-in Guest",
        order_type: "takeaway",
        notes: "[SOURCE: pos]",
        total_amount: 150
      },
      { dbClient: sandbox, apiKey: "" }
    );
    assert.equal(posRes.triggered, false);
    assert.equal(posRes.reason, "NOT_EXTERNAL_ONLINE_ORDER");
    assert.equal(sandbox._sandboxStore.notification_logs.length, 1);
  });

  it("9. /api/alerts handles public store status, RBAC, settings update, heartbeat & test_email", async () => {
    // Public lightweight store open/closed check requires NO auth
    const pub1 = createMockReqRes({ method: "GET", query: { publicStatus: "store" } });
    await alertsHandler(pub1.req, pub1.res);
    assert.equal(pub1.getResult().status, 200);
    assert.equal(pub1.getResult().body.success, true);
    assert.equal(typeof pub1.getResult().body.store_accepting_online_orders, "boolean");

    // Unauthenticated GET /api/alerts must return 401
    const unauth = createMockReqRes({ method: "GET" });
    await alertsHandler(unauth.req, unauth.res);
    assert.equal(unauth.getResult().status, 401);

    // Cashier cannot PUT settings -> 403
    const cashierPut = createMockReqRes({
      method: "PUT",
      user: { id: "c1", email: "cashier@limra.in" },
      role: "cashier",
      body: { store_accepting_online_orders: false }
    });
    await alertsHandler(cashierPut.req, cashierPut.res);
    assert.equal(cashierPut.getResult().status, 403);

    // Owner updates alert settings & pauses online orders
    const ownerPut = createMockReqRes({
      method: "PUT",
      user: { id: "o1", email: "owner@limra.in" },
      role: "owner",
      body: {
        admin_alert_emails: ["owner@limra.in", "manager@limra.in"],
        unaccepted_order_alert_minutes: 4,
        unaccepted_order_critical_minutes: 9,
        store_accepting_online_orders: false
      }
    });
    await alertsHandler(ownerPut.req, ownerPut.res);
    assert.equal(ownerPut.getResult().status, 200);
    assert.deepEqual(ownerPut.getResult().body.data.settings.admin_alert_emails, [
      "owner@limra.in",
      "manager@limra.in"
    ]);
    assert.equal(ownerPut.getResult().body.data.settings.store_accepting_online_orders, false);

    // Public status now reflects paused store
    const pub2 = createMockReqRes({ method: "GET", query: { publicStatus: "store" } });
    await alertsHandler(pub2.req, pub2.res);
    assert.equal(pub2.getResult().body.store_accepting_online_orders, false);

    // Cashier sends POS Heartbeat
    const hb = createMockReqRes({
      method: "POST",
      user: { id: "c1", email: "cashier@limra.in" },
      role: "cashier",
      body: { action: "pos_heartbeat", portal: "cashier", deviceName: "Counter-POS-1" }
    });
    await alertsHandler(hb.req, hb.res);
    assert.equal(hb.getResult().status, 200);
    assert.equal(hb.getResult().body.data.posHeartbeat.isOnline, true);

    // Owner sends test email
    const testMail = createMockReqRes({
      method: "POST",
      user: { id: "o1", email: "owner@limra.in" },
      role: "owner",
      body: { action: "test_email", template: "new_order" }
    });
    await alertsHandler(testMail.req, testMail.res);
    assert.equal(testMail.getResult().status, 200);
    assert.equal(testMail.getResult().body.success, true);

    // Restore store_accepting_online_orders to true
    const restorePut = createMockReqRes({
      method: "PUT",
      user: { id: "o1", email: "owner@limra.in" },
      role: "owner",
      body: { store_accepting_online_orders: true }
    });
    await alertsHandler(restorePut.req, restorePut.res);
    assert.equal(restorePut.getResult().status, 200);
  });

  it("10. /api/cron-watchdog enforces CRON_SECRET and executes watchdog & digest modes", async () => {
    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "limra-test-cron-secret-999";

    try {
      const badReq = createMockReqRes({
        method: "GET",
        query: { mode: "watchdog" },
        headers: { authorization: "Bearer wrong-secret" }
      });
      await cronWatchdogHandler(badReq.req, badReq.res);
      assert.equal(badReq.getResult().status, 401);

      const goodWatchdog = createMockReqRes({
        method: "GET",
        query: { mode: "watchdog" },
        headers: { authorization: "Bearer limra-test-cron-secret-999" }
      });
      await cronWatchdogHandler(goodWatchdog.req, goodWatchdog.res);
      assert.equal(goodWatchdog.getResult().status, 200);
      assert.equal(goodWatchdog.getResult().body.mode, "watchdog");
      assert.equal(goodWatchdog.getResult().body.authorizedVia, "cron_secret");

      const goodDigest = createMockReqRes({
        method: "GET",
        query: { mode: "digest", secret: "limra-test-cron-secret-999" }
      });
      await cronWatchdogHandler(goodDigest.req, goodDigest.res);
      assert.equal(goodDigest.getResult().status, 200);
      assert.equal(goodDigest.getResult().body.mode, "digest");
    } finally {
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  });

  it("11. orders.js stamps accepted_at when confirming an order and server/vercel mount alert routes", async () => {
    // Create order via ordersHandler
    const createCall = createMockReqRes({
      method: "POST",
      body: {
        customerName: "Rohan",
        customerPhone: "9876543210",
        orderType: "delivery",
        notes: "[SOURCE: website] Selected Area: Egra",
        items: [{ name: "Chicken Biryani", quantity: 1, price: 240 }]
      }
    });
    await ordersHandler(createCall.req, createCall.res);
    assert.equal(createCall.getResult().status, 201);
    const createdId = createCall.getResult().body.data.id;

    // Confirm order as staff -> must stamp accepted_at
    const confirmCall = createMockReqRes({
      method: "PATCH",
      user: { id: "staff-1", email: "cashier@limra.in" },
      role: "cashier",
      body: { id: createdId, status: "confirmed" }
    });
    await ordersHandler(confirmCall.req, confirmCall.res);
    assert.equal(confirmCall.getResult().status, 200);
    assert.equal(confirmCall.getResult().body.data.status, "confirmed");
    assert.ok(confirmCall.getResult().body.data.accepted_at, "Confirming an order must stamp accepted_at");

    // Verify vercel.json & server.js wiring
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "vercel.json"), "utf8"));
    assert.ok(Array.isArray(vercelCfg.crons) && vercelCfg.crons.length >= 2, "vercel.json must define crons");
    assert.ok(
      vercelCfg.crons.some((c) => c.path.includes("/api/cron-watchdog?mode=watchdog")),
      "vercel.json must schedule watchdog cron"
    );
    assert.ok(
      vercelCfg.crons.some((c) => c.path.includes("/api/cron-watchdog?mode=digest")),
      "vercel.json must schedule daily digest cron"
    );

    const serverSrc = fs.readFileSync(path.join(ROOT_DIR, "backend/server.js"), "utf8");
    assert.ok(serverSrc.includes('"/api/alerts"'), "server.js must mount /api/alerts");
    assert.ok(serverSrc.includes('"/api/cron-watchdog"'), "server.js must mount /api/cron-watchdog");

    // Verify utility sanity
    assert.deepEqual(normalizeRecipientList(" A@B.com, a@b.com ; bad "), ["a@b.com"]);
    assert.equal(sanitizeAlertSettings({ unaccepted_order_alert_minutes: 5, unaccepted_order_critical_minutes: 3 }).unaccepted_order_critical_minutes, 6);
    assert.equal(isAlertableOnlineOrder({ order_type: "delivery", notes: "[SOURCE: website]" }), true);
    assert.equal(isAlertableOnlineOrder({ order_type: "takeaway", notes: "[SOURCE: pos]" }), false);
  });

  it("12. Gracefully degrades when live Supabase has not yet applied 20261215000000 migration (PGRST205/PGRST204)", async () => {
    const missingSchemaDb = {
      from(table) {
        const err = {
          code: table === "printer_settings" ? "PGRST204" : "PGRST205",
          message: `Could not find '${table}' or alert column in the schema cache`
        };
        const chain = {
          select() { return chain; },
          insert() { return chain; },
          update() { return chain; },
          upsert() { return chain; },
          eq() { return chain; },
          order() { return chain; },
          limit() { return chain; },
          then(resolve) {
            return resolve({ data: null, error: err });
          }
        };
        return chain;
      }
    };

    const settings = await getAlertSettings(missingSchemaDb);
    assert.equal(settings.store_accepting_online_orders, true);
    assert.equal(settings.unaccepted_order_alert_minutes, 3);
    assert.equal(settings._schemaReady, false);

    const saved = await saveAlertSettings({ unaccepted_order_alert_minutes: 5, store_accepting_online_orders: false }, missingSchemaDb);
    assert.equal(saved.persisted, false);
    assert.equal(saved.schemaPending, true);
    assert.ok(saved.warning && saved.warning.includes("20261215000000"));
    assert.equal(saved.unaccepted_order_alert_minutes, 5);
    assert.equal(saved.store_accepting_online_orders, false);

    const hb = await recordPosHeartbeat({ portal: "admin", role: "owner" }, missingSchemaDb);
    assert.equal(hb.recorded, true);
    assert.equal(hb.schemaPending, true);

    const hbStatus = await getPosHeartbeatStatus(missingSchemaDb);
    assert.equal(hbStatus.schemaPending, true);

    const mailRes = await sendEmail({
      to: ["owner@limra.in"],
      subject: "Pre-migration test",
      html: "<p>OK</p>",
      eventType: "test",
      dbClient: missingSchemaDb,
      apiKey: ""
    });
    assert.equal(mailRes.success, true);
    assert.equal(mailRes.simulated, true);
  });
});
