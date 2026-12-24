/**
 * /api/db-status — Minimal unauthenticated health ping; full counts for owner/admin only
 */

import { createRoute, createRouter, StandardErrorSchema, z } from "../lib/openapi.js";
import { authenticateRequest, normalizeBackendRole } from "../lib/auth.js";
import { jsonError } from "../lib/responses.js";
import { pingDatabase, supabase, SUPABASE_URL } from "../lib/supabase.js";

const TABLES = [
  "admin_users",
  "bookings",
  "combos",
  "coupon_usage",
  "coupons",
  "customer_profiles",
  "delivery_areas",
  "invoice_sequences",
  "menu_items",
  "menu_overrides",
  "notifications",
  "order_items",
  "orders",
  "payment_history",
  "phone_verifications",
  "printer_settings",
  "reviews",
  "rider_locations",
  "security_audit_logs",
  "stock_in",
  "stock_in_entries",
  "stock_items",
  "stock_logs",
  "stock_out",
  "stock_out_entries",
  "verified_payments",
] as const;

const app = createRouter();

const dbStatusRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["System"],
  summary: "Database health check & owner/admin table diagnostics",
  responses: {
    200: {
      description: "Health status",
      content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
    },
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: StandardErrorSchema } },
    },
  },
});

app.openapi(dbStatusRoute, async (c) => {
  const auth = await authenticateRequest(c);

  if (!auth.user) {
    return c.json(
      {
        ok: true,
        status: "ok",
        database: "Supabase PostgreSQL (BaaS)",
        serverTime: new Date().toISOString(),
        tables: {},
      },
      200
    );
  }

  const role = normalizeBackendRole(auth.role);
  if (role !== "owner" && role !== "admin") {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: "Forbidden. Owner or Admin authentication required for detailed database diagnostics.",
    });
  }

  const pingRes = await pingDatabase();
  const tableCounts: Record<string, number> = {};

  if (pingRes.status !== "pending_credentials") {
    const results = await Promise.allSettled(
      TABLES.map(async (t) => {
        const { count, error } = await supabase
          .from(t)
          .select("*", { count: "exact", head: true });
        return { table: t, count: error ? 0 : Number(count || 0) };
      })
    );
    for (const r of results) {
      if (r.status === "fulfilled") {
        tableCounts[r.value.table] = r.value.count;
      }
    }
  } else {
    for (const t of TABLES) {
      tableCounts[t] = 0;
    }
  }

  return c.json(
    {
      ok: true,
      status: pingRes.status || "connected",
      database: "Supabase PostgreSQL (BaaS)",
      url: SUPABASE_URL,
      latencyMs: pingRes.latencyMs || 0,
      serverTime: pingRes.serverTime || new Date().toISOString(),
      collections: tableCounts,
      tables: tableCounts,
      ping: pingRes,
    },
    200
  );
});

export default app;
