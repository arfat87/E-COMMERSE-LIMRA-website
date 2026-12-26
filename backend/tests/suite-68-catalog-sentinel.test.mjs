import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #68: Catalog Sentinel, Placeholder Asset & Table Preservation" });

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";

import {
  computeDistanceDeliveryFee,
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_SITE_CMS_CONFIG,
  DEFAULT_WEBSITE_MEDIA,
  MISSING_ITEM_PLACEHOLDER_URL,
} from "../../packages/shared/dist/index.js";
import { app } from "../../apps/api/dist/app.js";
import { cacheDel } from "../../apps/api/dist/lib/redis.js";
import { setSupabaseClientForTesting } from "../../apps/api/dist/lib/supabase.js";
import { createTestDatabaseSandbox } from "../api/lib/test-guard.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

async function loadTsModule(relPath) {
  const entry = path.join(ROOT_DIR, relPath);
  const result = await esbuild({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    alias: {
      "@limra/shared": path.join(ROOT_DIR, "packages/shared/dist/index.js"),
    },
  });
  const code = result.outputFiles[0]?.text || "";
  const url = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return await import(url);
}

describe("Suite #68 — Catalog Sentinel Guard, Missing-Item Canva Asset & Table-QR Preservation", () => {
  let storefrontCatalog;
  let tableCatalog;

  beforeEach(async () => {
    if (!storefrontCatalog) {
      storefrontCatalog = await loadTsModule("apps/web/src/modules/storefront/catalog.ts");
    }
    if (!tableCatalog) {
      tableCatalog = await loadTsModule("apps/web/src/modules/table-qr/catalog.ts");
    }
    await cacheDel("menu:public");
  });

  afterEach(async () => {
    await cacheDel("menu:public");
    setSupabaseClientForTesting(createTestDatabaseSandbox(), true);
  });

  it("1. mergeMenuCatalog in storefront & table-qr rejects Dish #N, General, and placeholder_food.jpg against BASE_MENU_ITEMS", () => {
    for (const [label, catMod] of [
      ["storefront", storefrontCatalog],
      ["table-qr", tableCatalog],
    ]) {
      const sampleBase = catMod.BASE_MENU_ITEMS.find((m) => Number(m.id) === 25) || catMod.BASE_MENU_ITEMS[0];
      assert.ok(sampleBase, `${label} BASE_MENU_ITEMS must be non-empty`);

      const merged = catMod.mergeMenuCatalog([
        {
          id: sampleBase.id,
          name: `Dish #${sampleBase.id}`,
          category: "General",
          image: "/images/placeholder_food.jpg",
          price: 250.01,
          available: true,
        },
      ]);

      const healed = merged.find((m) => String(m.id) === String(sampleBase.id));
      assert.ok(healed, `${label} merged catalog must include item ${sampleBase.id}`);
      assert.equal(healed.name, sampleBase.name, `${label} must reject Dish #N sentinel name`);
      assert.equal(healed.category, sampleBase.category, `${label} must reject General sentinel category`);
      assert.notEqual(
        healed.image,
        "/images/placeholder_food.jpg",
        `${label} must reject placeholder_food.jpg override`
      );
      assert.equal(healed.price, 250, `${label} must snap 250.01 -> 250`);
    }
  });

  it("2. Price normalization (250.01 -> 250), mandi/coldring tabs, biriyani alias & veg/non-veg inference work across storefront & table-qr", () => {
    for (const [label, catMod] of [
      ["storefront", storefrontCatalog],
      ["table-qr", tableCatalog],
    ]) {
      assert.equal(catMod.normalizeMenuPrice(250.01), 250);
      assert.equal(catMod.normalizeMenuPrice(249.99), 250);
      assert.equal(catMod.normalizeMenuPrice(149.5), 149.5);

      assert.ok(catMod.CATEGORY_TAB_ORDER.includes("mandi"), `${label} CATEGORY_TAB_ORDER must include mandi`);
      assert.ok(catMod.CATEGORY_TAB_ORDER.includes("coldring"), `${label} CATEGORY_TAB_ORDER must include coldring`);
      assert.equal(catMod.CATEGORY_LABELS.mandi, "Mandi");
      assert.equal(catMod.CATEGORY_LABELS.coldring, "Cold Drinks");

      assert.equal(catMod.normalizeSearchToken("Chicken Biriyani"), "chicken biryani");
      const biryaniItem = {
        id: 9991,
        name: "Chicken Dum Biryani",
        price: 250,
        category: "biryani",
        emoji: "🍚",
        image: "/media/items/chicken_biryani.jpg",
      };
      assert.equal(catMod.matchesMenuSearch(biryaniItem, "biriyani"), true);

      assert.equal(catMod.inferItemDiet({ name: "Chicken Tikka", category: "tandoor-kabab" }), "non-veg");
      assert.equal(catMod.inferItemDiet({ name: "Paneer Tikka", category: "tandoor-kabab" }), "veg");
      assert.equal(catMod.inferItemDiet({ name: "Egg Fried Rice", category: "nonveg-rice" }), "egg");
      assert.equal(catMod.inferItemDiet({ name: "Mutton Mandi", category: "mandi" }), "non-veg");
    }
  });

  it("3. GET /api/menu heals DB sentinel rows against base catalog and normalizes 250.01 -> 250", async () => {
    const sandbox = createTestDatabaseSandbox({
      menu_items: [
        {
          id: 25,
          name: "Dish #25",
          category: "General",
          image: "/images/placeholder_food.jpg",
          price: 250.01,
          available: true,
          is_deleted: false,
          sort_order: 1,
        },
        {
          id: 9001,
          name: "Special Mutton Mandi",
          category: "mandi",
          image: "",
          price: 420.01,
          available: true,
          is_deleted: false,
          sort_order: 2,
        },
      ],
    });
    setSupabaseClientForTesting(sandbox, true);

    const res = await app.request("/api/menu");
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.ok(Array.isArray(json.data));

    const item25 = json.data.find((r) => Number(r.id) === 25);
    assert.ok(item25);
    assert.doesNotMatch(String(item25.name), /^Dish\s*#25$/i);
    assert.notEqual(String(item25.category).toLowerCase(), "general");
    assert.notEqual(item25.image, "/images/placeholder_food.jpg");
    assert.equal(item25.price, 250);

    const item9001 = json.data.find((r) => Number(r.id) === 9001);
    assert.ok(item9001);
    assert.equal(item9001.image, MISSING_ITEM_PLACEHOLDER_URL);
    assert.equal(item9001.price, 420);
  });

  it("4. MISSING_ITEM_PLACEHOLDER_URL exists on disk in public & dist, is used for missing-item cards, and is excluded from Hero", () => {
    assert.equal(MISSING_ITEM_PLACEHOLDER_URL, "/images/missing-item-placeholder.webp");

    const publicAsset = path.join(ROOT_DIR, "apps/web/public/images/missing-item-placeholder.webp");
    const distAsset = path.join(ROOT_DIR, "dist/images/missing-item-placeholder.webp");
    assert.ok(fs.existsSync(publicAsset), "missing-item-placeholder.webp must exist in apps/web/public/images/");
    assert.ok(fs.existsSync(distAsset), "missing-item-placeholder.webp must exist in dist/images/");
    assert.ok(fs.statSync(publicAsset).size > 1000, "placeholder webp must be non-empty");

    assert.equal(storefrontCatalog.getCategoryPlaceholder("biryani"), MISSING_ITEM_PLACEHOLDER_URL);
    assert.equal(storefrontCatalog.sanitizeItemImage(""), MISSING_ITEM_PLACEHOLDER_URL);
    assert.equal(
      storefrontCatalog.sanitizeItemImage("/images/placeholder_food.jpg"),
      MISSING_ITEM_PLACEHOLDER_URL
    );

    // Hero must NOT use Canva missing-item placeholder
    assert.notEqual(DEFAULT_SITE_CMS_CONFIG.hero_bg_url, MISSING_ITEM_PLACEHOLDER_URL);
    assert.notEqual(DEFAULT_WEBSITE_MEDIA.hero_bg_url, MISSING_ITEM_PLACEHOLDER_URL);
    assert.equal(DEFAULT_SITE_CMS_CONFIG.hero_bg_url, "/images/hero_bg.png");

    const cmsSrc = fs.readFileSync(path.join(ROOT_DIR, "apps/api/src/routes/cms.ts"), "utf8");
    const presetLine = cmsSrc
      .split(/\r?\n/)
      .find((line) => line.includes("preset-missing-placeholder"));
    assert.ok(presetLine, "BUILTIN_MEDIA_PRESETS must register missing-item-placeholder.webp");
    assert.match(presetLine, /folder:\s*"menu"/);
    assert.doesNotMatch(presetLine, /folder:\s*"hero"/);

    const storefrontSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/storefront/index.tsx"),
      "utf8"
    );
    assert.match(storefrontSrc, /sanitizeHeroImageSrc/);
    assert.match(storefrontSrc, /missing-item-placeholder/);
    assert.match(storefrontSrc, /getCategoryPlaceholder/);
  });

  it("5. .agents/AGENTS.md table cross-selling & [ROUND: N] preserved, QR Admin hidden in /table diner header, LocationPicker modal accessible", () => {
    const sampleItems = tableCatalog.mergeMenuCatalog([]);
    const target = sampleItems.find((m) => m.category === "biryani") || sampleItems[0];
    const recs = tableCatalog.getTableRecommendations(target, sampleItems, new Set(), 3);
    assert.ok(Array.isArray(recs) && recs.length > 0, "getTableRecommendations must return cross-sell items");

    const cartRecs = tableCatalog.getCartCrossSellRecommendations(
      [{ item: target, quantity: 1 }],
      sampleItems,
      4
    );
    assert.ok(Array.isArray(cartRecs) && cartRecs.length > 0, "getCartCrossSellRecommendations must return cross-sell items");

    const tableViewSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/table-qr/TableOrderingView.tsx"),
      "utf8"
    );
    assert.match(tableViewSrc, /table-drawer-recommendations/);
    assert.match(tableViewSrc, /table-cart-cross-sell/);
    assert.match(tableViewSrc, /\[ROUND:/);
    assert.match(tableViewSrc, /View Table Tray/);
    assert.doesNotMatch(tableViewSrc, />\s*QR Admin\s*</, "/table diner header must hide QR Admin button");

    const tableIndexSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/table-qr/index.tsx"),
      "utf8"
    );
    assert.match(tableIndexSrc, /qr-admin/);

    const locModalSrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/storefront/LocationPickerModal.tsx"),
      "utf8"
    );
    assert.match(locModalSrc, /role="dialog"/);
    assert.match(locModalSrc, /aria-modal="true"/);
    assert.match(locModalSrc, /Advanced GPS/);

    const feeRes = computeDistanceDeliveryFee({
      distanceKm: 0.6,
      subtotal: 250,
      nowDate: new Date("2026-12-25T14:00:00+05:30"),
      config: DEFAULT_DELIVERY_PRICING,
    });
    assert.equal(feeRes.totalDeliveryFee, 10);
    assert.match(feeRes.breakdownLabel, /^Min\. local delivery fee ₹10 \(0–1 km\)/);
  });
});
