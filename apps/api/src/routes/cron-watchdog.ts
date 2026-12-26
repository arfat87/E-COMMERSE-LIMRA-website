/**
 * /api/cron-watchdog — Timing-safe CRON_SECRET or owner/admin/manager watchdog, digest & job queue
 */

import crypto from "node:crypto";
import type { Context } from "hono";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { authenticateRequest, hasRequiredRole } from "../lib/auth.js";
import { runDailyLowStockDigest, runOrderWatchdog } from "../lib/alert-engine.js";
import { processPendingBackgroundJobs } from "../lib/job-queue.js";
import { jsonError } from "../lib/responses.js";
import type { AppEnv } from "../lib/types.js";

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function authorizeCronRequest(
  c: Context<AppEnv>
): Promise<{ authorized: true; via: string } | { authorized: false; reason: string }> {
  const configuredSecret = String(process.env["CRON_SECRET"] || "").trim();
  const authHeader = String(c.req.header("authorization") || "").trim();
  const bearerToken = /^Bearer\s+(.+)$/i.test(authHeader)
    ? authHeader.replace(/^Bearer\s+/i, "").trim()
    : "";
  const headerSecret = String(c.req.header("x-cron-secret") || "").trim();
  const querySecret = String(c.req.query("secret") || "").trim();
  const providedSecret = headerSecret || querySecret || bearerToken;

  if (configuredSecret && providedSecret && timingSafeEquals(configuredSecret, providedSecret)) {
    return { authorized: true, via: "cron_secret" };
  }

  const auth = await authenticateRequest(c);
  if (auth.user && hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
    return { authorized: true, via: "staff_auth" };
  }

  return {
    authorized: false,
    reason: configuredSecret
      ? "Invalid or missing CRON_SECRET credentials."
      : "CRON_SECRET is not configured and no Owner/Admin/Manager session was provided.",
  };
}

async function handleCron(c: Context<AppEnv>) {
  const authCheck = await authorizeCronRequest(c);
  if (!authCheck.authorized) {
    return jsonError(c, {
      status: 401,
      code: "UNAUTHORIZED",
      message: authCheck.reason,
    });
  }

  const body =
    c.req.method === "POST"
      ? ((await c.req.json().catch(() => ({}))) as Record<string, unknown>)
      : {};
  const mode = String(c.req.query("mode") || body["mode"] || "watchdog")
    .toLowerCase()
    .trim();
  const force = c.req.query("force") === "true" || body["force"] === true;

  if (mode === "watchdog") {
    const result = await runOrderWatchdog();
    return c.json(
      {
        success: Boolean(result.success),
        mode: "watchdog",
        authorizedVia: authCheck.via,
        timestamp: new Date().toISOString(),
        data: result,
      },
      200
    );
  }

  if (mode === "digest") {
    const result = await runDailyLowStockDigest({ force });
    return c.json(
      {
        success: Boolean(result.success),
        mode: "digest",
        authorizedVia: authCheck.via,
        timestamp: new Date().toISOString(),
        data: result,
      },
      200
    );
  }

  if (mode === "jobs") {
    const jobs = await processPendingBackgroundJobs({ limit: 25 });
    return c.json(
      {
        success: true,
        mode: "jobs",
        authorizedVia: authCheck.via,
        timestamp: new Date().toISOString(),
        data: jobs,
      },
      200
    );
  }

  if (mode === "all") {
    const [watchdog, digest, jobs] = await Promise.all([
      runOrderWatchdog(),
      runDailyLowStockDigest({ force }),
      processPendingBackgroundJobs({ limit: 25 }),
    ]);
    return c.json(
      {
        success: Boolean(watchdog.success && digest.success),
        mode: "all",
        authorizedVia: authCheck.via,
        timestamp: new Date().toISOString(),
        data: { watchdog, digest, jobs },
      },
      200
    );
  }

  return jsonError(c, {
    status: 400,
    code: "INVALID_CRON_MODE",
    message: `Unsupported cron mode '${mode}'. Use mode=watchdog, mode=digest, mode=jobs, or mode=all.`,
  });
}

const app = createRouter();

const getCronRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Alerts"],
  summary: "Run cron watchdog, daily digest, or background jobs",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Cron executed", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

const postCronRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Alerts"],
  summary: "Run cron watchdog, daily digest, or background jobs (POST)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Cron executed", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getCronRoute, handleCron);
app.openapi(postCronRoute, handleCron);

export default app;
