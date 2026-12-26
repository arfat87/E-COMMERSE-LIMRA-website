/**
 * Suite #67: M4 Admin Super CMS, Blog/Letters, Dynamic Categories,
 * Multi-Panel RBAC Catalogs & Store/Payment Switches
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTestEnvironment } from "../api/lib/test-guard.js";

assertTestEnvironment();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../..");

describe("Suite #67 — Admin Super CMS, Blog/Letters & Multi-Panel Controls", () => {
  it("1. Idempotent M4 SQL migration exists with site_cms_config, blog_posts, menu_categories, media_library & broadcast trigger", () => {
    const sqlPath = path.join(
      ROOT_DIR,
      "database/migrations/20261225010000_admin_super_cms_and_panel_controls.sql"
    );
    assert.ok(fs.existsSync(sqlPath), "M4 CMS SQL migration must exist");
    const sql = fs.readFileSync(sqlPath, "utf8");
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.site_cms_config/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.blog_posts/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.menu_categories/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.media_library/i);
    assert.match(sql, /realtime\.send\(/i);
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);
  });

  it("2. @limra/shared normalizes CMS config, sanitizes unsafe URLs/colors, and exports all 5 staff panel RBAC toggle catalogs", async () => {
    const shared = await import("../../packages/shared/dist/index.js");

    assert.equal(typeof shared.normalizeSiteCmsConfig, "function");
    const norm = shared.normalizeSiteCmsConfig({
      brand_name: "LIMRA Royal Kitchen",
      logo_url: "javascript:alert(1)",
      primary_color: "not-a-color",
      accent_color: "#991B1B",
      announcement_enabled: true,
      announcement_text: "Eid Mubarak — 10% Off Biryani!",
      cod_enabled: false,
      cod_max_amount: 1500,
      sections_visibility: { gallery: false, blog_posts: true },
      panel_switches: { waiter_enabled: false, cashier_enabled: true },
    });

    assert.equal(norm.brand_name, "LIMRA Royal Kitchen");
    assert.equal(norm.logo_url, shared.DEFAULT_SITE_CMS_CONFIG.logo_url);
    assert.equal(norm.primary_color, shared.DEFAULT_SITE_CMS_CONFIG.primary_color);
    assert.equal(norm.accent_color, "#991B1B");
    assert.equal(norm.announcement_enabled, true);
    assert.equal(norm.cod_enabled, false);
    assert.equal(norm.cod_max_amount, 1500);
    assert.equal(norm.sections_visibility.gallery, false);
    assert.equal(norm.sections_visibility.blog_posts, true);

    assert.ok(shared.ALL_ROLE_TOGGLE_CATALOGS.cashier.length === 18);
    assert.ok(shared.ALL_ROLE_TOGGLE_CATALOGS.delivery.length === 4);
    assert.ok(shared.ALL_ROLE_TOGGLE_CATALOGS.data_user.length === 3);
    assert.ok(shared.ALL_ROLE_TOGGLE_CATALOGS.waiter.length === 5);
    assert.ok(shared.ALL_ROLE_TOGGLE_CATALOGS.kitchen.length === 2);
  });

  it("3. Zod DTOs validate BlogPost and MenuCategory payloads strictly", async () => {
    const shared = await import("../../packages/shared/dist/index.js");

    const okPost = shared.BlogPostUpsertDto.safeParse({
      title: "Chef's Winter Biryani Letter",
      content: "Slow-cooked over charcoal with aged Basmati and saffron.",
      category: "letter",
    });
    assert.equal(okPost.success, true);

    const badPost = shared.BlogPostUpsertDto.safeParse({
      title: "A",
      content: "",
    });
    assert.equal(badPost.success, false);

    const okCat = shared.MenuCategoryUpsertDto.safeParse({
      slug: "royal-biryani",
      label: "Royal Dum Biryani",
      emoji: "🍲",
      sort_order: 10,
    });
    assert.equal(okCat.success, true);

    const badCat = shared.MenuCategoryUpsertDto.safeParse({
      slug: "bad slug with spaces!",
      label: "Broken",
    });
    assert.equal(badCat.success, false);
  });

  it("4. Unified Hono API mounts /api/cms inside sole Vercel function api/index.ts", () => {
    const appSrc = fs.readFileSync(path.join(ROOT_DIR, "apps/api/src/app.ts"), "utf8");
    assert.match(appSrc, /app\.route\("\/api\/cms",\s*cmsRoutes\)/);

    const apiFiles = fs
      .readdirSync(path.join(ROOT_DIR, "api"))
      .filter((f) => /\.(ts|js|mjs|cjs)$/.test(f));
    assert.deepEqual(apiFiles, ["index.ts"]);
  });

  it("5. Super Admin UI wires Website Studio, Blog/Letters CMS, Media Library, Categories, 5-Role RBAC & Storefront live hooks", () => {
    const adminPanel = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/admin/AdminPanel.tsx"),
      "utf8"
    );
    assert.match(adminPanel, /AdminWebsiteStudioSection/);
    assert.match(adminPanel, /AdminBlogSection/);

    const rbacSection = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/admin/AdminRbacSection.tsx"),
      "utf8"
    );
    assert.match(rbacSection, /ALL_ROLE_TOGGLE_CATALOGS/);
    assert.match(rbacSection, /handleSavePanelSwitches/);
    assert.match(rbacSection, /reset_staff_password/);

    const storefront = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/storefront/index.tsx"),
      "utf8"
    );
    assert.match(storefront, /useSiteConfig/);
    assert.match(storefront, /cms\.announcement_enabled/);
    assert.match(storefront, /cms\.about_body_letter/);
    assert.match(storefront, /cms\.cod_enabled/);
    assert.match(storefront, /cms\.maintenance_mode/);
  });
});
