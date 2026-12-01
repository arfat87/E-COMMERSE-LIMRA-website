import "./test-env-guard.mjs";
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { supabase } from "../api/lib/supabase.js";
import rbacHandler from "../api/rbac.js";
import deliveryHandler from "../api/delivery.js";
import customerProfileHandler from "../api/customer-profile.js";
import authHandler from "../api/auth.js";
import menuHandler from "../api/menu.js";
import ordersHandler from "../api/orders.js";
import dbHandler from "../api/db.js";
import { resolveApiUrl } from "../../frontend/src/lib/api-base.js";
import {
  buildTableStates,
  mergeMenuWithOverrides,
  buildBillRequestNote,
  hasBillRequested
} from "../../frontend/src/lib/portal-helpers.js";
import { normalizeStaffRole, ROLE_WORKSPACE_PERMISSIONS } from "../../frontend/src/pos/settings-staff.js";

const ROOT = path.resolve(".");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

function mockReqRes({
  method = "GET",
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
    headers: { ...headers },
    body,
    query,
    ...(user ? { user } : {}),
    ...(role ? { role } : {}),
    ...(staffId ? { staffId } : {}),
    ...(sectionToggles ? { sectionToggles } : {}),
    socket: { remoteAddress: "127.0.0.1" }
  };
  const out = { statusCode: 200, headers: {}, body: null, ended: false };
  const res = {
    status(c) { out.statusCode = c; return this; },
    setHeader(k, v) { out.headers[String(k).toLowerCase()] = v; return this; },
    json(d) { out.body = d; return this; },
    end() { out.ended = true; return this; }
  };
  return { req, res, out };
}

describe("PHASE 6: FULL E2E QA, WAITER/KITCHEN ACTIONS, PACKAGED API BASE & REGRESSION", () => {
  let origFrom;
  let origRpc;

  beforeEach(() => {
    origFrom = supabase.from;
    origRpc = supabase.rpc;
  });

  afterEach(() => {
    supabase.from = origFrom;
    supabase.rpc = origRpc;
    delete globalThis.__LIMRA_API_BASE_URL__;
  });

  it("1. Shared resolveApiUrl covers all packaged-shell /api calls & APIs handle CORS OPTIONS preflight cleanly", async () => {
    assert.equal(resolveApiUrl("/api/orders"), "/api/orders");
    globalThis.__LIMRA_API_BASE_URL__ = "https://limra-pos.vercel.app/";
    try {
      assert.equal(resolveApiUrl("/api/orders"), "https://limra-pos.vercel.app/api/orders");
      assert.equal(resolveApiUrl("https://other.example/x"), "https://other.example/x");
    } finally {
      delete globalThis.__LIMRA_API_BASE_URL__;
    }

    const targets = [
      "frontend/src/main.js",
      "frontend/src/lib/customer-account-location.js",
      "frontend/src/lib/offline-sync.js",
      "frontend/src/lib/supabase.js",
      "frontend/src/lib/staff-api.js"
    ];
    for (const file of targets) {
      const src = read(file);
      assert.doesNotMatch(src, /fetch\(\s*['"`]\/api\//, `${file} must not hardcode relative fetch('/api/...')`);
    }

    const handlers = [
      ["rbac", rbacHandler],
      ["delivery", deliveryHandler],
      ["customer-profile", customerProfileHandler],
      ["auth", authHandler],
      ["menu", menuHandler],
      ["orders", ordersHandler]
    ];
    for (const [name, fn] of handlers) {
      const { req, res, out } = mockReqRes({
        method: "OPTIONS",
        headers: { origin: "https://localhost" }
      });
      await fn(req, res);
      assert.equal(out.statusCode, 204, `${name} OPTIONS preflight must return 204`);
      assert.equal(out.headers["access-control-allow-origin"], "https://localhost");
      assert.ok(out.headers["access-control-allow-methods"]?.includes("PATCH"));
      assert.ok(out.headers["access-control-allow-headers"]?.includes("Authorization"));
    }

    const vercel = JSON.parse(read("vercel.json"));
    const apiHeaderRule = vercel.headers?.find((h) => h.source === "/api/(.*)");
    assert.ok(apiHeaderRule, "vercel.json must configure CORS headers for /api/(.*)");
  });

  it("2. Admin deep-link hash routes (/pos, /orders, /tables, /reports, /inventory, /items) & data_user permissions", () => {
    const adminJs = read("frontend/src/admin.js");
    for (const modName of ["'pos'", "'orders'", "'tables'", "'reports'", "'items'", "'inventory'", "'employees'"]) {
      assert.ok(adminJs.includes(`mod === ${modName}`), `admin.js navigateEnterpriseRoute must support mod === ${modName}`);
    }
    assert.ok(adminJs.includes("liveStaffSectionToggles"));
    assert.ok(adminJs.includes("fetchMyAccess()"));

    assert.equal(normalizeStaffRole("Data / Stock User"), "data_user");
    assert.equal(normalizeStaffRole("Stock User"), "data_user");
    assert.equal(normalizeStaffRole("POS Cashier"), "cashier");
    assert.equal(normalizeStaffRole(null), "cashier");
    assert.deepEqual(ROLE_WORKSPACE_PERMISSIONS.data_user, ["foods", "stock", "daily-sales-report"]);
  });

  it("3. Waiter helpers (menu merge, bill request, table states) & /api/db Waiter Transfer/Swap fallback", async () => {
    const merged = mergeMenuWithOverrides(
      [{ id: 1, name: "Soup", price: 75, category: "soup" }, { id: 2, name: "Biryani", price: 180 }],
      [{ id: 1, price: 85, available: false }]
    );
    assert.equal(merged[0].price, 85);
    assert.equal(merged[0].available, false);
    assert.equal(merged[1].available, true);

    const n1 = buildBillRequestNote("Less spicy", "waiter@limra.com");
    assert.match(n1, /\[BILL REQUESTED\] by waiter@limra\.com/);
    assert.equal(buildBillRequestNote(n1, "waiter@limra.com"), n1);

    const states = buildTableStates([
      { id: "o1", table_number: 4, status: "preparing", ticket_status: "HOLD", payment_status: "unpaid", notes: "" },
      { id: "o2", table_number: 5, status: "ready", payment_status: "unpaid", notes: "[BILL REQUESTED]" }
    ]);
    assert.equal(states[3].billRequested, true);
    assert.equal(states[4].billRequested, true);
    assert.equal(states[4].state, "ready");
    assert.equal(hasBillRequested(states[0].orders), false);

    // Waiter DB fallback: forbidden when waiter.table_transfer is false
    const denied = mockReqRes({
      method: "POST",
      user: { id: "u-waiter", email: "w@limra.com" },
      role: "waiter",
      sectionToggles: { "waiter.table_transfer": false },
      body: { action: "rpc", rpc: "transfer_table_session_atomic", params: { p_source_table: 2, p_target_table: 3 } }
    });
    await dbHandler(denied.req, denied.res);
    assert.equal(denied.out.statusCode, 403);

    // Waiter DB fallback when RPC missing in schema: rejects occupied target & moves free target
    let updatedTables = [];
    supabase.rpc = async () => ({ data: null, error: { message: "function does not exist" } });
    supabase.from = (table) => {
      assert.equal(table, "orders");
      return {
        select() {
          const filters = {};
          const q = {
            eq(k, v) { filters[k] = v; return q; },
            in() {
              const rows = filters.table_number === 9
                ? [{ id: "occ-9", status: "preparing", payment_status: "unpaid", ticket_status: "OPEN" }]
                : filters.table_number === 2
                  ? [{ id: "ord-2", status: "preparing", payment_status: "unpaid", ticket_status: "OPEN" }]
                  : [];
              return Promise.resolve({ data: rows, error: null });
            }
          };
          return q;
        },
        update(payload) {
          const ops = { payload };
          const q = {
            eq(k, v) { ops[k] = v; return q; },
            in(k, v) {
              ops[k] = v;
              updatedTables.push(ops);
              return Promise.resolve({ data: [], error: null });
            }
          };
          return q;
        }
      };
    };

    const occupiedAttempt = mockReqRes({
      method: "POST",
      user: { id: "u-waiter", email: "w@limra.com" },
      role: "waiter",
      sectionToggles: { "waiter.table_transfer": true },
      body: { action: "rpc", rpc: "transfer_table_session_atomic", params: { p_source_table: 2, p_target_table: 9 } }
    });
    await dbHandler(occupiedAttempt.req, occupiedAttempt.res);
    assert.equal(occupiedAttempt.out.statusCode, 400);
    assert.match(occupiedAttempt.out.body.error.message, /TARGET_TABLE_OCCUPIED/);

    const freeAttempt = mockReqRes({
      method: "POST",
      user: { id: "u-waiter", email: "w@limra.com" },
      role: "waiter",
      sectionToggles: { "waiter.table_transfer": true },
      body: { action: "rpc", rpc: "transfer_table_session_atomic", params: { p_source_table: 2, p_target_table: 10 } }
    });
    await dbHandler(freeAttempt.req, freeAttempt.res);
    assert.equal(freeAttempt.out.statusCode, 200);
    assert.equal(freeAttempt.out.body.data.success, true);
    assert.equal(updatedTables[0].payload.table_number, 10);

    updatedTables = [];
    const swapAttempt = mockReqRes({
      method: "POST",
      user: { id: "u-waiter", email: "w@limra.com" },
      role: "waiter",
      sectionToggles: { "waiter.table_transfer": true },
      body: { action: "rpc", rpc: "swap_table_sessions_atomic", params: { p_table_a: 2, p_table_b: 9 } }
    });
    await dbHandler(swapAttempt.req, swapAttempt.res);
    assert.equal(swapAttempt.out.statusCode, 200);
    assert.equal(swapAttempt.out.body.data.success, true);
    assert.equal(updatedTables.length, 2);
  });

  it("4. Kitchen Out-of-Stock (kitchen.oos_toggle): PATCH /api/menu upserts base price & POST /api/orders blocks sold-out dish", async () => {
    const overridesStore = new Map();

    // Denied when kitchen.oos_toggle is OFF
    const oosOff = mockReqRes({
      method: "PATCH",
      user: { id: "u-kds", email: "k@limra.com" },
      role: "kitchen",
      sectionToggles: { "kitchen.oos_toggle": false },
      body: { id: 1, available: false }
    });
    await menuHandler(oosOff.req, oosOff.res);
    assert.equal(oosOff.out.statusCode, 403);

    // Denied if kitchen tries to tamper with price
    const priceTamper = mockReqRes({
      method: "PATCH",
      user: { id: "u-kds", email: "k@limra.com" },
      role: "kitchen",
      sectionToggles: { "kitchen.oos_toggle": true },
      body: { id: 1, available: false, price: 10 }
    });
    await menuHandler(priceTamper.req, priceTamper.res);
    assert.equal(priceTamper.out.statusCode, 403);

    // Kitchen marks item #1 unavailable even with empty menu_overrides -> upserts with base price 75
    supabase.from = (table) => {
      if (table === "menu_overrides") {
        return {
          update(patch) {
            return {
              eq(_col, idVal) {
                return {
                  select: async () => {
                    const existing = overridesStore.get(Number(idVal));
                    if (!existing) return { data: [], error: null };
                    const next = { ...existing, ...patch };
                    overridesStore.set(Number(idVal), next);
                    return { data: [next], error: null };
                  }
                };
              }
            };
          },
          upsert(row) {
            return {
              select: async () => {
                overridesStore.set(Number(row.id), row);
                return { data: [row], error: null };
              }
            };
          },
          select() {
            return {
              in(_col, ids) {
                const list = ids.map((id) => overridesStore.get(Number(id))).filter(Boolean);
                return Promise.resolve({ data: list, error: null });
              }
            };
          }
        };
      }
      return {
        select: () => ({ in: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) })
      };
    };

    const oosOn = mockReqRes({
      method: "PATCH",
      user: { id: "u-kds", email: "k@limra.com" },
      role: "kitchen",
      sectionToggles: { "kitchen.oos_toggle": true },
      body: { id: 1, available: false }
    });
    await menuHandler(oosOn.req, oosOn.res);
    assert.equal(oosOn.out.statusCode, 200);
    assert.equal(overridesStore.get(1).available, false);
    assert.equal(overridesStore.get(1).price, 75);

    // Order containing dish #1 is rejected as sold out!
    const soldOutOrder = mockReqRes({
      method: "POST",
      user: { id: "u-waiter", email: "w@limra.com" },
      role: "waiter",
      body: {
        orderType: "table",
        tableNumber: 3,
        customerName: "Table 3",
        items: [{ id: 1, name: "Hot & Sour Veg Soup", quantity: 1, price: 75 }]
      }
    });
    await ordersHandler(soldOutOrder.req, soldOutOrder.res);
    assert.equal(soldOutOrder.out.statusCode, 400);
    assert.match(soldOutOrder.out.body.error, /unavailable or sold out/i);
  });

  it("5. Portal interactive actions, Dine-In table preservation & Android/dist sync parity", () => {
    const portal = read("frontend/src/portal.js");
    for (const marker of ["pt-waiter-panel", "#pt-bill-req-btn", "#pt-transfer-btn", "#pt-send-kot-btn", "pt-kds-oos"]) {
      assert.ok(portal.includes(marker), `portal.js missing ${marker}`);
    }

    assert.ok(fs.existsSync(path.join(ROOT, "dist/portal.html")), "dist/portal.html must exist");
    assert.ok(fs.existsSync(path.join(ROOT, "dist/table/index.html")), "dist/table/index.html must exist");
    assert.ok(fs.existsSync(path.join(ROOT, "dist/table/qr-admin.html")), "dist/table/qr-admin.html must exist");
    assert.ok(fs.existsSync(path.join(ROOT, "dist/sw-assets.json")), "dist/sw-assets.json must exist");

    const androidPortal = path.join(ROOT, "android/app/src/main/assets/public/portal.html");
    assert.ok(fs.existsSync(androidPortal), "Android portal.html must be synced");
    assert.equal(
      fs.readFileSync(path.join(ROOT, "dist/portal.html"), "utf8"),
      fs.readFileSync(androidPortal, "utf8"),
      "Android portal.html must match dist/portal.html"
    );
  });
});
