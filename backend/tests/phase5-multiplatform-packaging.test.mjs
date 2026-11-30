import "./test-env-guard.mjs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const ROOT = path.resolve(".");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PORTAL_PATHS = ["/cashier", "/waiter", "/delivery", "/kitchen", "/stock-user"];

describe("PHASE 5: MULTI-PLATFORM PACKAGING & PRINTER SYNC", () => {
  it("1. Service Worker precaches /portal.html, bumps cache to v2.4 and falls back offline to the portal (not admin) for role paths", () => {
    const sw = read("frontend/public/sw.js");
    assert.match(sw, /CACHE_NAME = 'limra-pwa-v2\.4'/);
    const precache = sw.slice(sw.indexOf("STATIC_PRECACHE"), sw.indexOf("];", sw.indexOf("STATIC_PRECACHE")));
    assert.ok(precache.includes("'/portal.html'"));

    const portalIdx = sw.indexOf("caches.match('/portal.html')");
    const adminIdx = sw.indexOf("url.pathname.includes('/admin')) {");
    assert.ok(portalIdx > 0 && adminIdx > 0 && portalIdx < adminIdx, "portal fallback must come before admin fallback");
    for (const p of PORTAL_PATHS) assert.ok(sw.includes(`'${p}'`), `sw handles ${p}`);

    const vite = read("frontend/vite.config.js");
    assert.match(vite, /cacheVersion: 'limra-pwa-v2\.4'/);
    assert.match(vite, /'\/portal\.html'/);
  });

  it("2. Electron desktop server maps every role portal to portal.html and proxies /api/* to LIMRA_API_ORIGIN", () => {
    const main = read("electron/main.cjs");
    for (const p of PORTAL_PATHS) assert.ok(main.includes(`'${p}'`), `electron maps ${p}`);
    assert.match(main, /reqPath = '\/portal\.html'/);
    assert.match(main, /function proxyApiRequest/);
    assert.match(main, /LIMRA_API_ORIGIN/);
    assert.match(main, /startsWith\('\/api\/'\)/);
    // The syntax must stay loadable
    const require = createRequire(import.meta.url);
    assert.doesNotThrow(() => new (require("node:vm").Script)(main.replace(/^#!.*/, ""), { filename: "main.cjs" }));
  });

  it("3. Staff API honours VITE_API_BASE_URL for packaged shells and stays same-origin by default", () => {
    const src = read("frontend/src/lib/staff-api.js");
    assert.match(src, /VITE_API_BASE_URL/);
    assert.match(src, /fetch\(`\$\{apiUrl\(url\)\}\$\{qs\}`/);
  });

  it("4. Production build ships the portal, and the Android (Capacitor) web assets are in sync with dist", () => {
    const dist = path.join(ROOT, "dist");
    assert.ok(fs.existsSync(path.join(dist, "portal.html")), "dist/portal.html missing — run npm run build");
    const manifest = JSON.parse(fs.readFileSync(path.join(dist, "sw-assets.json"), "utf8"));
    assert.ok(manifest.assets.includes("/portal.html"));
    assert.equal(manifest.cacheVersion, "limra-pwa-v2.4");

    const androidPublic = path.join(ROOT, "android/app/src/main/assets/public");
    if (fs.existsSync(androidPublic)) {
      assert.ok(fs.existsSync(path.join(androidPublic, "portal.html")), "android assets missing portal.html — run npm run cap:sync");
      assert.equal(
        read("dist/portal.html").length,
        fs.readFileSync(path.join(androidPublic, "portal.html"), "utf8").length,
        "android portal.html differs from dist"
      );
    }
  });

  it("5. Default Delivery Partner is mirrored into store_settings AND printer_settings (single source for printer/KOT sync)", () => {
    const delivery = read("backend/api/delivery.js");
    assert.match(delivery, /from\("store_settings"\)\.update\(\{ default_delivery_partner_id/);
    assert.match(delivery, /from\("printer_settings"\)\.update\(\{ default_delivery_partner_id/);
  });

  it("6. Vercel + Node server + Vite dev all route the five portals to portal.html", () => {
    const vercel = JSON.parse(read("vercel.json"));
    const server = read("backend/server.js");
    const vite = read("frontend/vite.config.js");
    for (const p of PORTAL_PATHS) {
      assert.equal(vercel.rewrites.find((r) => r.source === p)?.destination, "/portal.html");
      assert.ok(server.includes(`"${p}"`));
      assert.ok(vite.includes(`'${p}'`));
    }
  });
});
