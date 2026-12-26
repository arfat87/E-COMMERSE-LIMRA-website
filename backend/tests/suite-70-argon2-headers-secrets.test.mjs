import { assertTestEnvironment } from "./test-env-guard.mjs";
assertTestEnvironment({ runnerName: "Suite #70: Argon2id Hashing, Security Headers & Secret Audit" });

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app } from "../../apps/api/dist/app.js";
import { hashPassword, verifyPassword } from "../../apps/api/dist/lib/password-hash.js";
import { setSecureCookie } from "../../apps/api/dist/lib/responses.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../");

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("Suite #70 — Argon2id Password/PIN Hashing, Security Headers & Frontend Secret Isolation", () => {
  it("1. hashPassword emits $argon2id$ on Node 24 and verifyPassword validates timing-safely and rejects wrong PINs", async () => {
    const hash = await hashPassword("482910");
    if (typeof crypto.argon2 === "function") {
      assert.match(hash, /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    } else {
      assert.match(hash, /^\$scrypt\$/);
    }

    assert.equal(await verifyPassword("482910", hash), true);
    assert.equal(await verifyPassword("482911", hash), false);
    assert.equal(await verifyPassword("", hash), false);
    assert.equal(await verifyPassword("482910", ""), false);
    assert.equal(await verifyPassword("482910", "$argon2id$malformed"), false);

    // Verify scrypt fallback format also passes verifyPassword
    const salt = crypto.randomBytes(16);
    const derived = crypto.scryptSync("991122", salt, 32, { N: 16384, r: 8, p: 1 });
    const scryptHash = `$scrypt$n=16384,r=8,p=1$${salt.toString("base64").replace(/=+$/g, "")}$${derived.toString("base64").replace(/=+$/g, "")}`;
    assert.equal(await verifyPassword("991122", scryptHash), true);
    assert.equal(await verifyPassword("000000", scryptHash), false);
  });

  it("2. vercel.json defines hardened security headers & CSP while preserving crons, rewrites & CORS", () => {
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "vercel.json"), "utf8"));
    const rootHeadersBlock = (vercelCfg.headers || []).find((h) => h.source === "/(.*)");
    assert.ok(rootHeadersBlock, "vercel.json must define /(.*) security headers");

    const map = Object.fromEntries(rootHeadersBlock.headers.map((h) => [h.key, h.value]));
    assert.match(map["Strict-Transport-Security"] || "", /max-age=31536000/);
    assert.equal(map["X-Content-Type-Options"], "nosniff");
    assert.equal(map["X-Frame-Options"], "DENY");
    assert.equal(map["Referrer-Policy"], "strict-origin-when-cross-origin");
    assert.match(map["Permissions-Policy"] || "", /camera=\(\)/);
    assert.match(map["Content-Security-Policy"] || "", /default-src 'self'/);
    assert.match(map["Content-Security-Policy"] || "", /frame-ancestors 'none'/);
    assert.match(map["Content-Security-Policy"] || "", /checkout\.razorpay\.com/);

    const apiHeadersBlock = (vercelCfg.headers || []).find((h) => h.source === "/api/(.*)");
    assert.ok(apiHeadersBlock, "vercel.json must preserve /api/(.*) CORS headers");
    assert.ok(Array.isArray(vercelCfg.crons) && vercelCfg.crons.length >= 2);
    assert.ok(Array.isArray(vercelCfg.rewrites) && vercelCfg.rewrites.length >= 10);
  });

  it("3. responses.ts setSecureCookie & Hono app security headers enforce secure defaults", async () => {
    const setCookiesHttps = [];
    const mockHttpsCtx = {
      req: {
        url: "https://preview.limra.vercel.app/api/auth",
        header(name) {
          const k = String(name).toLowerCase();
          if (k === "host") return "preview.limra.vercel.app";
          if (k === "x-forwarded-proto") return "https";
          return undefined;
        },
      },
      header(name, val) {
        if (name === "Set-Cookie") setCookiesHttps.push(val);
      },
    };

    setSecureCookie(mockHttpsCtx, "limra_session", "tok_123", { maxAgeSec: 3600 });
    assert.equal(setCookiesHttps.length, 1);
    assert.match(setCookiesHttps[0], /HttpOnly/);
    assert.match(setCookiesHttps[0], /Secure/);
    assert.match(setCookiesHttps[0], /SameSite=Lax/);
    assert.match(setCookiesHttps[0], /Path=\//);
    assert.match(setCookiesHttps[0], /Max-Age=3600/);

    const setCookiesLocal = [];
    const mockLocalCtx = {
      req: {
        url: "http://127.0.0.1:3001/api/auth",
        header(name) {
          const k = String(name).toLowerCase();
          if (k === "host") return "127.0.0.1:3001";
          return undefined;
        },
      },
      header(name, val) {
        if (name === "Set-Cookie") setCookiesLocal.push(val);
      },
    };
    setSecureCookie(mockLocalCtx, "limra_session", "tok_local");
    assert.match(setCookiesLocal[0], /HttpOnly/);
    assert.doesNotMatch(setCookiesLocal[0], /\bSecure\b/);

    const res = await app.request("/api/openapi.json");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  });

  it("4. fetchMyAccess() checks getSession() before /api/rbac and delivery/index.tsx gates /api/customer-profile behind auth", () => {
    const authSrc = fs.readFileSync(path.join(ROOT_DIR, "apps/web/src/core/auth.ts"), "utf8");
    const fetchIdx = authSrc.indexOf("export async function fetchMyAccess");
    assert.ok(fetchIdx >= 0);
    const fnBody = authSrc.slice(fetchIdx, fetchIdx + 900);
    const getSessionIdx = fnBody.indexOf("await getSession()");
    const rbacIdx = fnBody.indexOf("'/api/rbac'");
    assert.ok(getSessionIdx >= 0 && rbacIdx > getSessionIdx, "fetchMyAccess must call getSession() before /api/rbac");
    assert.match(fnBody, /if \(!session\?\.access_token\)/);
    assert.match(fnBody, /UNAUTHENTICATED_ACCESS_PROFILE/);

    const deliverySrc = fs.readFileSync(
      path.join(ROOT_DIR, "apps/web/src/modules/delivery/index.tsx"),
      "utf8"
    );
    const effectMatch = deliverySrc.match(/useEffect\(\(\)\s*=>\s*\{\s*if\s*\(!roleAllowed\)\s*return;[\s\S]*?loadPublicMapsConfig\(\)/);
    assert.ok(effectMatch, "delivery/index.tsx must gate loadPublicMapsConfig() inside `if (!roleAllowed) return;`");

    for (const staffFile of [
      "apps/web/src/modules/admin/AdminLoginView.tsx",
      "apps/web/src/modules/cashier/index.tsx",
      "apps/web/src/modules/stock/index.tsx",
    ]) {
      const src = fs.readFileSync(path.join(ROOT_DIR, staffFile), "utf8");
      assert.doesNotMatch(src, /\/api\/customer-profile/, `${staffFile} must not fetch /api/customer-profile`);
    }
  });

  it("5. apps/web/src/ leaks zero server-only secrets", () => {
    const webSrcDir = path.join(ROOT_DIR, "apps/web/src");
    const files = walkFiles(webSrcDir);
    assert.ok(files.length > 10);

    const forbiddenPatterns = [
      /RAZORPAY_KEY_SECRET/,
      /SUPABASE_SERVICE_ROLE_KEY/,
      /UPSTASH_REDIS_REST_TOKEN/,
      /CRON_SECRET/,
      /RESEND_API_KEY/,
      /rzp_live_[A-Za-z0-9]{6,}/,
      /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{10,}/,
    ];

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const re of forbiddenPatterns) {
        assert.doesNotMatch(content, re, `Server-only secret pattern ${re} leaked in ${path.relative(ROOT_DIR, file)}`);
      }
    }
  });
});
