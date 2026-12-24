import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #64: Stock Godown RBAC Masking & Phase-2 / DB Proxy Gate" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeNow,
  detectLowStockItems,
  getItemLots,
  maskStockRowsForRole,
  PHASE2_KITCHEN_WAITER_ENABLED,
  previewOut,
  todayKey,
} from "../../packages/shared/dist/index.js";
import { app } from "../../apps/api/dist/app.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

const TOKEN_OWNER = "limra_test_owner_stock_token";
const TOKEN_DATA_USER = "limra_test_data_user_stock_token";
const TOKEN_CASHIER = "limra_test_cashier_stock_token";

function sha256(val) {
  return crypto.createHash("sha256").update(val).digest("hex");
}

function collectSourceFiles(dirPath) {
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("Suite #64: M3 Stock Godown Ledger, FIFO, RBAC Cost Masking & Phase-2 / DB Proxy Isolation", () => {
  let sandbox;

  beforeEach(() => {
    const today = todayKey();
    const nowIso = new Date().toISOString();
    sandbox = createTestDatabaseSandbox({
      api_tokens: [
        {
          id: "tok-admin-stock",
          name: "Admin Token",
          token_hash: sha256(TOKEN_OWNER),
          scopes: ["admin"],
          revoked: false,
          expires_at: null,
          created_by: "admin-1",
        },
        {
          id: "tok-data-user-stock",
          name: "Data User Token",
          token_hash: sha256(TOKEN_DATA_USER),
          scopes: ["data_user"],
          revoked: false,
          expires_at: null,
          created_by: "data-user-1",
        },
        {
          id: "tok-cashier-stock",
          name: "Cashier Token",
          token_hash: sha256(TOKEN_CASHIER),
          scopes: ["cashier"],
          revoked: false,
          expires_at: null,
          created_by: "cashier-1",
        },
      ],
      stock_items: [
        {
          id: "stk-basmati",
          sku: "RICE-BASMATI",
          name: "Basmati Rice",
          category: "Bhusimal & Spices",
          unit: "kg",
          min: 10,
          cost: 90,
          qty: 15,
        },
        {
          id: "stk-oil",
          sku: "OIL-MUSTARD",
          name: "Mustard Oil",
          category: "Bhusimal & Spices",
          unit: "ltr",
          min: 10,
          cost: 150,
          qty: 6,
        },
      ],
      stock_in_entries: [
        {
          id: "in-1",
          sku: "RICE-BASMATI",
          date: today,
          qty: 10,
          costPrice: 80,
          supplier: "Egra Agro",
          createdAt: nowIso,
          created_at: nowIso,
        },
        {
          id: "in-2",
          sku: "RICE-BASMATI",
          date: today,
          qty: 10,
          costPrice: 100,
          supplier: "Bengal Grains",
          createdAt: nowIso,
          created_at: nowIso,
        },
        {
          id: "in-3",
          sku: "OIL-MUSTARD",
          date: today,
          qty: 6,
          costPrice: 150,
          supplier: "Local Mill",
          createdAt: nowIso,
          created_at: nowIso,
        },
      ],
      stock_out_entries: [
        {
          id: "out-1",
          sku: "RICE-BASMATI",
          date: today,
          qty: 5,
          usedBy: "Kitchen Prep",
          createdAt: nowIso,
          created_at: nowIso,
        },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);
  });

  afterEach(() => {
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. @limra/shared FIFO lot depletion, previewOut, deficit variance & detectLowStockItems compute accurately", () => {
    const today = todayKey();
    const dataset = {
      items: [
        { id: "1", sku: "RICE", name: "Basmati Rice", unit: "kg", min: 8, cost: 80 },
        { id: "2", sku: "GHEE", name: "Cow Ghee", unit: "kg", min: 5, cost: 500 },
      ],
      ins: [
        { id: "in1", sku: "RICE", date: "2026-12-20", qty: 10, costPrice: 80, createdAt: "2026-12-20T09:00:00.000Z" },
        { id: "in2", sku: "RICE", date: "2026-12-21", qty: 10, costPrice: 110, createdAt: "2026-12-21T09:00:00.000Z" },
        // Deficit recovery IN for GHEE at higher rate (550 vs 500) -> deficit variance = 2 * (550 - 500) = +100
        { id: "in3", sku: "GHEE", date: today, qty: 5, costPrice: 550, createdAt: `${today}T10:00:00.000Z` },
      ],
      outs: [
        // Consumes all 10 @ ₹80 + 2 @ ₹110 = ₹1020
        { id: "out1", sku: "RICE", date: "2026-12-22", qty: 12, usedBy: "Kitchen", createdAt: "2026-12-22T12:00:00.000Z" },
        // GHEE OUT before IN today -> creates 2 kg deficit at fallback cost 500
        { id: "out2", sku: "GHEE", date: "2026-12-22", qty: 2, usedBy: "Kitchen", createdAt: "2026-12-22T12:00:00.000Z" },
      ],
    };

    const lots = getItemLots(dataset, "RICE");
    assert.equal(lots.totalQty, 8);
    assert.equal(lots.activeLots.length, 1);
    assert.equal(lots.activeLots[0].cost, 110);
    assert.equal(lots.totalValue, 880);

    // previewOut of 10 kg when 8 @ ₹110 remain -> 8*110 + 2*80 (fallback item cost) = 1040, last lot flagged deficit
    const pv = previewOut(dataset, "RICE", 10);
    assert.equal(pv.available, 8);
    assert.equal(pv.lotsUsed.length, 2);
    assert.equal(pv.lotsUsed[0].qty, 8);
    assert.equal(pv.lotsUsed[0].cost, 110);
    assert.equal(pv.lotsUsed[1].isDeficit, true);

    const nowSnap = computeNow(dataset);
    const gheeRow = nowSnap.rows.find((r) => r.sku === "GHEE");
    assert.ok(gheeRow);
    assert.equal(gheeRow.closeQty, 3);
    assert.equal(gheeRow.deficitCoveredQty, 2);
    assert.equal(gheeRow.deficitVariance, 100);
    assert.equal(gheeRow.status, "Low");

    const lowItems = detectLowStockItems(nowSnap.rows);
    assert.equal(lowItems.length, 2);
    assert.ok(lowItems.some((r) => r.sku === "RICE" && r.status === "Low"));
    assert.ok(lowItems.some((r) => r.sku === "GHEE" && r.status === "Low"));
  });

  it("2. maskStockRowsForRole and GET/POST /api/stock enforce strict RBAC cost/profit masking for data_user and cashier, unmasked for owner/admin", async () => {
    const sampleRows = [
      {
        id: "1",
        sku: "RICE-BASMATI",
        name: "Basmati Rice",
        closeQty: 15,
        qty: 15,
        min: 10,
        status: "OK",
        unit_cost: 90,
        total_value: 1350,
        profit_margin: 35,
      },
      {
        id: "2",
        sku: "OIL-MUSTARD",
        name: "Mustard Oil",
        closeQty: 6,
        qty: 6,
        min: 10,
        status: "Low",
        unit_cost: 150,
        total_value: 900,
        profit_margin: 28,
      },
    ];

    // Direct maskStockRowsForRole checks
    const maskedDataUser = maskStockRowsForRole(sampleRows, {
      role: "data_user",
      sectionToggles: { "data_user.inventory": true, "data_user.finance": false },
    });
    assert.equal(maskedDataUser[0].costMasked, true);
    assert.equal(maskedDataUser[0].unit_cost, null);
    assert.equal(maskedDataUser[0].total_value, null);
    assert.equal(maskedDataUser[0].profit_margin, null);
    assert.equal(maskedDataUser[0].closeQty, 15);
    assert.equal(maskedDataUser[1].status, "Low");

    const maskedCashier = maskStockRowsForRole(sampleRows, {
      role: "cashier",
      sectionToggles: { "cashier.stock_view": true, "cashier.full_sales": false },
    });
    assert.equal(maskedCashier[0].costMasked, true);
    assert.equal(maskedCashier[0].unit_cost, null);
    assert.equal(maskedCashier[0].total_value, null);
    assert.equal(maskedCashier[0].profit_margin, null);
    assert.equal(maskedCashier[1].closeQty, 6);
    assert.equal(maskedCashier[1].status, "Low");

    const unmaskedOwner = maskStockRowsForRole(sampleRows, { role: "owner" });
    assert.equal(unmaskedOwner[0].costMasked, false);
    assert.equal(unmaskedOwner[0].unit_cost, 90);
    assert.equal(unmaskedOwner[0].total_value, 1350);
    assert.equal(unmaskedOwner[0].profit_margin, 35);

    // Record a stock IN entry as data_user via POST /api/stock
    const postIn = await app.request("/api/stock", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_DATA_USER}`,
      },
      body: JSON.stringify({
        type: "IN",
        sku: "RICE-BASMATI",
        qty: 5,
        costPrice: 105,
        supplier: "Egra Agro",
      }),
    });
    assert.equal(postIn.status, 201);
    const postInBody = await postIn.json();
    assert.equal(postInBody.success, true);
    assert.equal(postInBody.data.costMasked, true);
    assert.equal(postInBody.data.canEditFinance, false);

    // GET /api/stock as data_user -> masked financials, quantities & low-stock preserved
    const getDataUser = await app.request("/api/stock", {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN_DATA_USER}` },
    });
    assert.equal(getDataUser.status, 200);
    const duBody = await getDataUser.json();
    assert.equal(duBody.data.costMasked, true);
    assert.equal(duBody.data.valuation.totalCostValue, null);
    assert.equal(duBody.data.valuation.totalPotentialProfit, null);
    assert.equal(duBody.data.totals.inValue, null);
    assert.equal(duBody.data.lowStockCount, 1);
    const duRice = duBody.data.rows.find((r) => r.sku === "RICE-BASMATI");
    assert.equal(duRice.closeQty, 20);
    assert.equal(duRice.unitCost, null);
    assert.equal(duRice.costValue, null);
    assert.equal(duRice.potentialProfit, null);

    // GET /api/stock as cashier -> masked financials, quantities & low-stock preserved
    const getCashier = await app.request("/api/stock", {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN_CASHIER}` },
    });
    assert.equal(getCashier.status, 200);
    const cashBody = await getCashier.json();
    assert.equal(cashBody.data.costMasked, true);
    assert.equal(cashBody.data.valuation.totalCostValue, null);
    assert.equal(cashBody.data.lowStockCount, 1);

    // GET /api/stock as admin/owner -> full financials visible
    const getAdmin = await app.request("/api/stock", {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN_OWNER}` },
    });
    assert.equal(getAdmin.status, 200);
    const adminBody = await getAdmin.json();
    assert.equal(adminBody.data.costMasked, false);
    assert.ok(adminBody.data.valuation.totalCostValue > 0);
    assert.ok(adminBody.data.valuation.totalPotentialProfit > 0);
    const adminRice = adminBody.data.rows.find((r) => r.sku === "RICE-BASMATI");
    assert.equal(adminRice.closeQty, 20);
    assert.ok(adminRice.costValue > 0);
  });

  it("3. PHASE2_KITCHEN_WAITER_ENABLED is false in @limra/shared and apps/web/src/core/feature-flags.ts", () => {
    assert.equal(PHASE2_KITCHEN_WAITER_ENABLED, false);
    const ffSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/core/feature-flags.ts"),
      "utf8"
    );
    assert.match(ffSrc, /export const PHASE2_KITCHEN_WAITER_ENABLED\s*=\s*false\s*;/);
  });

  it("4. Zero /api/db generic proxy writes in apps/web/src/ and Hono POST /api/db returns 410 GENERIC_DB_PROXY_RETIRED on table writes", async () => {
    const webSrcFiles = collectSourceFiles(path.join(ROOT_DIR, "apps/web/src"));
    assert.ok(webSrcFiles.length > 0, "Expected apps/web/src files to exist");
    for (const file of webSrcFiles) {
      const content = fs.readFileSync(file, "utf8");
      assert.equal(
        content.includes("/api/db"),
        false,
        `Found forbidden /api/db call in ${path.relative(ROOT_DIR, file)}`
      );
    }

    for (const action of ["insert", "update", "upsert", "delete"]) {
      const res = await app.request("/api/db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, table: "orders", data: { status: "paid" } }),
      });
      assert.equal(res.status, 410, `POST /api/db action=${action} must return 410`);
      const body = await res.json();
      assert.equal(body.code, "GENERIC_DB_PROXY_RETIRED");
    }

    // Allowlisted public RPC still works cleanly
    const rpcRes = await app.request("/api/db", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "rpc",
        rpc: "place_table_round",
        params: { p_table_number: 3, p_items: [] },
      }),
    });
    assert.equal(rpcRes.status, 200);
    const rpcBody = await rpcRes.json();
    assert.equal(rpcBody.data.success, true);
  });

  it("5. POST /api/stock as masked data_user masks item cost/cost_price to null, has NO '0' array key, and does NOT overwrite master stock_items cost", async () => {
    const beforeCost = sandbox._sandboxStore.stock_items.find((r) => r.sku === "RICE-BASMATI")?.cost;
    assert.equal(beforeCost, 90);

    const postIn = await app.request("/api/stock", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN_DATA_USER}`,
      },
      body: JSON.stringify({
        type: "IN",
        sku: "RICE-BASMATI",
        qty: 3,
        costPrice: 999,
        supplier: "Attempted Cost Override",
      }),
    });
    assert.equal(postIn.status, 201);
    const body = await postIn.json();
    assert.equal(body.success, true);
    assert.equal(body.data.costMasked, true);
    assert.ok(body.data.item && typeof body.data.item === "object");
    assert.equal(Object.prototype.hasOwnProperty.call(body.data.item, "0"), false, "data.item must not have array key '0'");
    assert.equal(body.data.item.costMasked, true);
    assert.equal(body.data.item.cost, null);
    if ("cost_price" in body.data.item) {
      assert.equal(body.data.item.cost_price, null);
    }

    // Master stock_items cost must NOT be overwritten by masked data_user
    const afterItem = sandbox._sandboxStore.stock_items.find((r) => r.sku === "RICE-BASMATI");
    assert.equal(afterItem.cost, 90);
    assert.equal(afterItem.cost_price, undefined);
    assert.equal(afterItem.qty, 18);
  });

  it("6. GET /api/stock works against canonical snake_case stock_items (cost_price, min_qty), stock_in (item_id, item_sku, cost_price) & stock_out (item_id, item_sku, used_by)", async () => {
    const today = todayKey();
    const nowIso = new Date().toISOString();
    const snakeSandbox = createTestDatabaseSandbox({
      api_tokens: sandbox._sandboxStore.api_tokens,
      stock_items: [
        {
          id: "stk-snake-1",
          sku: "SNAKE-GHEE",
          name: "Desi Ghee",
          category: "Dairy",
          unit: "kg",
          min_qty: 8,
          cost_price: 600,
          qty: 5,
        },
      ],
      stock_in: [
        {
          id: "sin-snake-1",
          item_id: "stk-snake-1",
          item_sku: "SNAKE-GHEE",
          item_name: "Desi Ghee",
          date: today,
          qty: 10,
          cost_price: 600,
          supplier: "Dairy Co",
          unit: "kg",
          created_at: nowIso,
        },
      ],
      stock_out: [
        {
          id: "sout-snake-1",
          item_id: "stk-snake-1",
          item_sku: "SNAKE-GHEE",
          item_name: "Desi Ghee",
          date: today,
          qty: 5,
          used_by: "Biryani Kitchen",
          unit: "kg",
          created_at: nowIso,
        },
      ],
    });
    setSupabaseClientForTesting(snakeSandbox, true);

    const resAdmin = await app.request("/api/stock", {
      method: "GET",
      headers: { Authorization: `Bearer ${TOKEN_OWNER}` },
    });
    assert.equal(resAdmin.status, 200);
    const adminBody = await resAdmin.json();
    assert.equal(adminBody.data.costMasked, false);
    assert.equal(adminBody.data.lowStockCount, 1);
    const gheeRow = adminBody.data.rows.find((r) => r.sku === "SNAKE-GHEE");
    assert.ok(gheeRow);
    assert.equal(gheeRow.min, 8);
    assert.equal(gheeRow.closeQty, 5);
    assert.equal(gheeRow.unitCost, 600);
    assert.equal(gheeRow.costValue, 3000);
    assert.equal(gheeRow.status, "Low");
    assert.equal(adminBody.data.ins[0].sku, "SNAKE-GHEE");
    assert.equal(adminBody.data.ins[0].costPrice, 600);
    assert.equal(adminBody.data.outs[0].sku, "SNAKE-GHEE");
    assert.equal(adminBody.data.outs[0].usedBy, "Biryani Kitchen");
  });

  it("7. apps/web/src/core/offline-db.ts defaultOutboxExecutor attaches Authorization: Bearer header when session token exists", () => {
    const offlineDbSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/core/offline-db.ts"),
      "utf8"
    );
    assert.match(offlineDbSrc, /async function defaultOutboxExecutor/);
    assert.match(offlineDbSrc, /supabase\?\.auth\?\.getSession\?\.\(\)/);
    assert.match(offlineDbSrc, /sessionRes\?\.data\?\.session\?\.access_token/);
    assert.match(offlineDbSrc, /headers\['Authorization'\]\s*=\s*`Bearer \$\{token\.trim\(\)\}`/);
  });
});
