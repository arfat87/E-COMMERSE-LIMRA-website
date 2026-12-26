import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #69: Redis LRU, Distributed Rate Limit, Compression & Pagination" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { app } from "../../apps/api/dist/app.js";
import {
  cacheDel,
  cacheGet,
  cacheInvalidate,
  cacheSet,
  getRedisStats,
} from "../../apps/api/dist/lib/redis.js";
import { checkRateLimitDistributed } from "../../apps/api/dist/lib/rate-limit.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";

const ADMIN_TOKEN = "limra_test_admin_suite69_token";
const ADMIN_TOKEN_HASH = crypto.createHash("sha256").update(ADMIN_TOKEN).digest("hex");

function createMockContext(ip = "198.51.100.10") {
  return {
    req: {
      header(name) {
        if (String(name).toLowerCase() === "x-forwarded-for") return ip;
        return undefined;
      },
    },
  };
}

describe("Suite #69 — Redis LRU Fallback, Write Invalidation, Rate Limit, Compression & Pagination", () => {
  let prevRedisUrl;
  let prevRedisToken;

  beforeEach(async () => {
    prevRedisUrl = process.env.UPSTASH_REDIS_REST_URL;
    prevRedisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    await cacheInvalidate("suite69:");
    await cacheDel("menu:public");
    await cacheInvalidate("cms:");
  });

  afterEach(async () => {
    if (prevRedisUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevRedisUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (prevRedisToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = prevRedisToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;

    await cacheInvalidate("suite69:");
    await cacheDel("menu:public");
    await cacheInvalidate("cms:");
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. redis.ts LRU fallback supports cacheGet, cacheSet, cacheInvalidate, and hit/miss stats", async () => {
    const before = getRedisStats();
    assert.equal(before.mode, "memory_lru");

    await cacheSet("suite69:alpha", { ok: 1 }, 60);
    await cacheSet("suite69:beta", { ok: 2 }, 60);
    await cacheSet("other69:keep", { ok: 3 }, 60);

    const hit = await cacheGet("suite69:alpha");
    assert.deepEqual(hit, { ok: 1 });

    const miss = await cacheGet("suite69:nonexistent");
    assert.equal(miss, null);

    await cacheInvalidate("suite69:");
    assert.equal(await cacheGet("suite69:alpha"), null);
    assert.equal(await cacheGet("suite69:beta"), null);
    assert.deepEqual(await cacheGet("other69:keep"), { ok: 3 });

    await cacheDel("other69:keep");
    const after = getRedisStats();
    assert.ok(after.hits >= before.hits + 2);
    assert.ok(after.misses >= before.misses + 3);
  });

  it("2. /api/menu & /api/cms cache responses, invalidate on writes, and honor includeDrafts=true Cache-Control: no-store", async () => {
    const sandbox = createTestDatabaseSandbox({
      api_tokens: [
        {
          id: "tok-admin-69",
          name: "Suite 69 Admin",
          token_hash: ADMIN_TOKEN_HASH,
          scopes: ["admin"],
          revoked: false,
          expires_at: null,
          created_by: "admin-69",
        },
      ],
      menu_items: [
        {
          id: 1,
          name: "Chicken Dum Biryani",
          category: "biryani",
          price: 220,
          image: "/media/items/chicken_biryani.jpg",
          available: true,
          is_deleted: false,
          sort_order: 1,
        },
      ],
      site_cms_config: [
        {
          id: "default",
          config: { brand_name: "LIMRA Test Kitchen" },
          updated_at: new Date().toISOString(),
        },
      ],
      blog_posts: [
        {
          id: "post-pub",
          title: "Published Post",
          content: "Public culinary story from LIMRA kitchen.",
          published: true,
          is_pinned: false,
          published_at: new Date().toISOString(),
        },
        {
          id: "post-draft",
          title: "Draft Post",
          content: "Internal draft culinary note.",
          published: false,
          is_pinned: false,
          published_at: new Date().toISOString(),
        },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);

    // Menu cache populate & hit
    const menu1 = await app.request("/api/menu");
    assert.equal(menu1.status, 200);
    assert.match(String(menu1.headers.get("cache-control") || ""), /s-maxage=60/);

    const cachedMenu = await cacheGet("menu:public");
    assert.ok(cachedMenu && Array.isArray(cachedMenu.data), "menu:public should be populated in cache");

    // Write invalidates menu:public
    const postMenu = await app.request("/api/menu", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({
        id: 1,
        name: "Chicken Dum Biryani",
        category: "biryani",
        price: 235,
      }),
    });
    assert.equal(postMenu.status, 200);
    assert.equal(await cacheGet("menu:public"), null, "POST /api/menu must invalidate menu:public cache");

    // CMS cache populate & hit
    const cms1 = await app.request("/api/cms");
    assert.equal(cms1.status, 200);
    assert.match(String(cms1.headers.get("cache-control") || ""), /s-maxage=60/);
    const cms1Json = await cms1.json();
    assert.equal(cms1Json.cached, undefined);

    const cms2 = await app.request("/api/cms");
    assert.equal(cms2.status, 200);
    const cms2Json = await cms2.json();
    assert.equal(cms2Json.cached, true);

    // includeDrafts=true for admin must bypass cache & set no-store
    const cmsDrafts = await app.request("/api/cms?includeDrafts=true", {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    assert.equal(cmsDrafts.status, 200);
    assert.equal(cmsDrafts.headers.get("cache-control"), "no-store");
    const draftsJson = await cmsDrafts.json();
    assert.ok(draftsJson.data.posts.some((p) => p.id === "post-draft"));

    // Write invalidates cms:public
    const patchCms = await app.request("/api/cms", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({ brand_name: "LIMRA Updated Kitchen" }),
    });
    assert.equal(patchCms.status, 200);
    assert.equal(await cacheGet("cms:public"), null, "PATCH /api/cms must invalidate cms:public cache");
  });

  it("3. checkRateLimitDistributed enforces window limits in memory fallback mode", async () => {
    const ctx = createMockContext(`198.51.100.${Math.floor(Math.random() * 200 + 20)}`);
    const opts = { windowMs: 60_000, maxRequests: 3, keyPrefix: `suite69-${Date.now()}` };

    const r1 = await checkRateLimitDistributed(ctx, opts);
    const r2 = await checkRateLimitDistributed(ctx, opts);
    const r3 = await checkRateLimitDistributed(ctx, opts);
    const r4 = await checkRateLimitDistributed(ctx, opts);

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 2);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, true);
    assert.equal(r3.remaining, 0);
    assert.equal(r4.allowed, false);
    assert.equal(r4.remaining, 0);
    assert.ok(r4.resetInSeconds >= 1);
  });

  it("4. hono/compress compresses when Accept-Encoding is present and skips when absent", async () => {
    const sandbox = createTestDatabaseSandbox();
    setSupabaseClientForTesting(sandbox, true);

    const plainRes = await app.request("/api/menu");
    assert.equal(plainRes.status, 200);
    assert.equal(plainRes.headers.get("content-encoding"), null);
    const plainJson = await plainRes.json();
    assert.equal(plainJson.success, true);

    const gzipRes = await app.request("/api/menu", {
      headers: { "Accept-Encoding": "gzip" },
    });
    assert.equal(gzipRes.status, 200);
    assert.equal(gzipRes.headers.get("content-encoding"), "gzip");
  });

  it("5. Pagination metadata (page, limit, offset, total, hasMore) works across /api/orders, /api/customer-profile?all=true, /api/stock & /api/cms/media", async () => {
    const now = new Date().toISOString();
    const sandbox = createTestDatabaseSandbox({
      api_tokens: [
        {
          id: "tok-admin-pag",
          name: "Pagination Admin",
          token_hash: ADMIN_TOKEN_HASH,
          scopes: ["admin"],
          revoked: false,
          expires_at: null,
          created_by: "admin-pag",
        },
      ],
      orders: [
        { id: "ord-1", order_number: 101, status: "pending", total_amount: 100, created_at: now },
        { id: "ord-2", order_number: 102, status: "pending", total_amount: 200, created_at: now },
        { id: "ord-3", order_number: 103, status: "pending", total_amount: 300, created_at: now },
      ],
      customer_profiles: [
        { id: "cp-1", name: "A", phone: "9000000001", updated_at: now },
        { id: "cp-2", name: "B", phone: "9000000002", updated_at: now },
        { id: "cp-3", name: "C", phone: "9000000003", updated_at: now },
      ],
      stock_items: [
        { id: "st-1", sku: "SKU1", name: "Basmati Rice", min: 5, cost_price: 80, qty: 20 },
        { id: "st-2", sku: "SKU2", name: "Cooking Oil", min: 5, cost_price: 120, qty: 15 },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);

    const authHeaders = { Authorization: `Bearer ${ADMIN_TOKEN}` };

    const ordersRes = await app.request("/api/orders?page=1&limit=2", { headers: authHeaders });
    assert.equal(ordersRes.status, 200);
    const ordersJson = await ordersRes.json();
    assert.ok(Array.isArray(ordersJson.data));
    assert.equal(ordersJson.data.length, 2);
    assert.equal(ordersJson.pagination.page, 1);
    assert.equal(ordersJson.pagination.limit, 2);
    assert.equal(ordersJson.pagination.offset, 0);
    assert.equal(typeof ordersJson.pagination.total, "number");
    assert.equal(typeof ordersJson.pagination.hasMore, "boolean");

    const profRes = await app.request("/api/customer-profile?all=true&page=1&limit=2", { headers: authHeaders });
    assert.equal(profRes.status, 200);
    const profJson = await profRes.json();
    assert.equal(profJson.data.profiles.length, 2);
    assert.equal(profJson.data.pagination.page, 1);
    assert.equal(profJson.data.pagination.limit, 2);
    assert.equal(profJson.data.pagination.offset, 0);
    assert.equal(typeof profJson.data.pagination.total, "number");
    assert.equal(typeof profJson.data.pagination.hasMore, "boolean");

    const stockRes = await app.request("/api/stock?page=1&limit=1", { headers: authHeaders });
    assert.equal(stockRes.status, 200);
    const stockJson = await stockRes.json();
    assert.equal(stockJson.data.rows.length, 1);
    assert.deepEqual(stockJson.data.pagination, {
      page: 1,
      limit: 1,
      offset: 0,
      total: 2,
      hasMore: true,
    });

    const mediaRes = await app.request("/api/cms/media?page=1&limit=2", { headers: authHeaders });
    assert.equal(mediaRes.status, 200);
    const mediaJson = await mediaRes.json();
    assert.equal(mediaJson.data.length, 2);
    assert.equal(mediaJson.pagination.page, 1);
    assert.equal(mediaJson.pagination.limit, 2);
    assert.equal(mediaJson.pagination.offset, 0);
    assert.ok(mediaJson.pagination.total >= 5);
    assert.equal(mediaJson.pagination.hasMore, true);
  });
});
