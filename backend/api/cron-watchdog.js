import crypto from "crypto";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";
import { authenticateUser, hasRequiredRole } from "./lib/auth-middleware.js";
import { runOrderWatchdog, runDailyLowStockDigest } from "./lib/alert-engine.js";

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validates cron request authorization via CRON_SECRET (Bearer header, x-cron-secret header, or ?secret= query)
 * OR authenticated Owner/Admin/Manager staff token.
 */
export async function authorizeCronRequest(req) {
  const configuredSecret = String(process.env.CRON_SECRET || "").trim();

  const authHeader = String(req.headers?.authorization || req.headers?.Authorization || "").trim();
  const bearerToken = /^Bearer\s+(.+)$/i.test(authHeader)
    ? authHeader.replace(/^Bearer\s+/i, "").trim()
    : "";
  const headerSecret = String(req.headers?.["x-cron-secret"] || req.headers?.["X-Cron-Secret"] || "").trim();
  const querySecret = String(req.query?.secret || "").trim();
  const providedSecret = headerSecret || querySecret || bearerToken;

  if (configuredSecret && providedSecret && timingSafeEquals(configuredSecret, providedSecret)) {
    return { authorized: true, via: "cron_secret" };
  }

  // Fallback: allow authenticated Owner/Admin/Manager to invoke manually
  const auth = await authenticateUser(req);
  if (auth.user && hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
    return { authorized: true, via: "staff_auth", role: auth.role };
  }

  return {
    authorized: false,
    reason: configuredSecret
      ? "Invalid or missing CRON_SECRET credentials."
      : "CRON_SECRET is not configured and no Owner/Admin/Manager session was provided."
  };
}

/**
 * /api/cron-watchdog
 * Secured Vercel Cron endpoint:
 * - GET/POST /api/cron-watchdog?mode=watchdog -> Checks unaccepted pending orders & POS heartbeat
 * - GET/POST /api/cron-watchdog?mode=digest   -> Sends daily low-stock + 24h sales digest
 * - GET/POST /api/cron-watchdog?mode=all      -> Runs both watchdog and digest
 */
export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed. Use GET or POST." });
  }

  try {
    const authCheck = await authorizeCronRequest(req);
    if (!authCheck.authorized) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        error: authCheck.reason || "Unauthorized cron invocation."
      });
    }

    const mode = String(req.query?.mode || req.body?.mode || "watchdog").toLowerCase().trim();
    const force = req.query?.force === "true" || req.body?.force === true;

    if (mode === "watchdog") {
      const result = await runOrderWatchdog();
      return res.status(200).json({
        success: Boolean(result.success),
        mode: "watchdog",
        authorizedVia: authCheck.via,
        timestamp: new Date().toISOString(),
        data: result
      });
    }

    if (mode === "digest") {
      const result = await runDailyLowStockDigest({ force });
      return res.status(200).json({
        success: Boolean(result.success),
        mode: "digest",
        authorizedVia: authCheck.via,
        timestamp: new Date().toISOString(),
        data: result
      });
    }

    if (mode === "all") {
      const [watchdog, digest] = await Promise.all([
        runOrderWatchdog(),
        runDailyLowStockDigest({ force })
      ]);
      return res.status(200).json({
        success: Boolean(watchdog.success && digest.success),
        mode: "all",
        authorizedVia: authCheck.via,
        timestamp: new Date().toISOString(),
        data: { watchdog, digest }
      });
    }

    return res.status(400).json({
      success: false,
      error: `Unsupported cron mode '${mode}'. Use mode=watchdog, mode=digest, or mode=all.`
    });
  } catch (err) {
    console.error("[Cron Watchdog Error]:", err);
    return res.status(500).json({
      success: false,
      error: err.message || "Cron watchdog execution failed"
    });
  }
}
