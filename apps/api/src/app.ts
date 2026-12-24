/**
 * @limra/api — Unified Hono + @hono/zod-openapi Application
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { applyCorsHeaders, jsonError, resolveRequestId } from "./lib/responses.js";
import { ensureSupabaseReady } from "./lib/supabase.js";
import type { AppEnv } from "./lib/types.js";

import alertsRoutes from "./routes/alerts.js";
import analyticsRoutes from "./routes/analytics.js";
import authRoutes from "./routes/auth.js";
import createOrderRoutes from "./routes/create-order.js";
import cronWatchdogRoutes from "./routes/cron-watchdog.js";
import customerProfileRoutes from "./routes/customer-profile.js";
import dbStatusRoutes from "./routes/db-status.js";
import dbRoutes from "./routes/db.js";
import deliveryRoutes from "./routes/delivery.js";
import menuRoutes from "./routes/menu.js";
import ordersRoutes from "./routes/orders.js";
import printSilentRoutes from "./routes/print-silent.js";
import rbacRoutes from "./routes/rbac.js";
import stockRoutes from "./routes/stock.js";
import tablesRoutes from "./routes/tables.js";
import uploadRoutes from "./routes/upload.js";
import verifyPaymentRoutes from "./routes/verify-payment.js";
import webhookRoutes from "./routes/webhook.js";

export const app = new OpenAPIHono<AppEnv>();

// Global CORS, Request-ID & Test-Sandbox Initialization Middleware
app.use("*", async (c, next) => {
  resolveRequestId(c);
  applyCorsHeaders(c);

  if (c.req.method === "OPTIONS") {
    return c.body(null, 204);
  }

  await ensureSupabaseReady();
  await next();
  applyCorsHeaders(c);
  return undefined;
});

// OpenAPI 3.1 Document
app.doc("/api/openapi.json", {
  openapi: "3.1.0",
  info: {
    title: "LIMRA Restaurant Monorepo API",
    version: "1.0.0",
    description:
      "Unified Hono + Zod OpenAPI backend for LIMRA Restaurant POS, Storefront, Delivery, Godown Stock & Table QR.",
  },
});

// Mount all 18 consolidated API routes
app.route("/api/alerts", alertsRoutes);
app.route("/api/analytics", analyticsRoutes);
app.route("/api/auth", authRoutes);
app.route("/api/create-order", createOrderRoutes);
app.route("/api/cron-watchdog", cronWatchdogRoutes);
app.route("/api/customer-profile", customerProfileRoutes);
app.route("/api/db", dbRoutes);
app.route("/api/db-status", dbStatusRoutes);
app.route("/api/delivery", deliveryRoutes);
app.route("/api/menu", menuRoutes);
app.route("/api/orders", ordersRoutes);
app.route("/api/print-silent", printSilentRoutes);
app.route("/api/webhook", webhookRoutes);
app.route("/api/razorpay-webhook", webhookRoutes);
app.route("/api/rbac", rbacRoutes);
app.route("/api/upload", uploadRoutes);
app.route("/api/upload-image", uploadRoutes);
app.route("/api/verify-payment", verifyPaymentRoutes);
app.route("/api/stock", stockRoutes);
app.route("/api/tables", tablesRoutes);

// Global 404 Handler
app.notFound((c) => {
  return jsonError(c, {
    status: 404,
    code: "API_ROUTE_NOT_FOUND",
    message: `Unknown API route '${c.req.path}'.`,
  });
});

// Global Error Handler
app.onError((err, c) => {
  console.error("[LIMRA Hono API Error]:", err);
  const errObj = err as unknown as { status?: unknown; code?: unknown };
  const status =
    typeof errObj?.status === "number"
      ? (errObj.status as 400 | 401 | 403 | 404 | 409 | 500)
      : 500;
  return jsonError(c, {
    status,
    code: typeof errObj?.code === "string" ? errObj.code : "INTERNAL_ERROR",
    message: err instanceof Error ? err.message : "Internal server error",
  });
});

export default app;
