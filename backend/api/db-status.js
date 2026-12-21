import { pingDatabase, supabase, SUPABASE_URL } from "./lib/supabase.js";
import { authenticateUser, normalizeBackendRole } from "./lib/auth-middleware.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";

const TABLES = [
  "admin_users",
  "bookings",
  "combos",
  "coupon_usage",
  "coupons",
  "customer_profiles",
  "delivery_areas",
  "menu_overrides",
  "notifications",
  "order_items",
  "orders",
  "payment_history",
  "phone_verifications",
  "printer_settings",
  "reviews",
  "security_audit_logs",
  "stock_in",
  "stock_in_entries",
  "stock_items",
  "stock_logs",
  "stock_out",
  "stock_out_entries",
  "verified_payments"
];

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;

  try {
    const auth = await authenticateUser(req);
    if (!auth?.user) {
      return res.status(200).json({
        ok: true,
        status: "ok",
        database: "Supabase PostgreSQL (BaaS)",
        serverTime: new Date().toISOString(),
        tables: {}
      });
    }

    const role = normalizeBackendRole(auth.role);
    if (role !== "owner" && role !== "admin") {
      return res.status(403).json({
        ok: false,
        success: false,
        error: "Forbidden. Owner or Admin authentication required for detailed database diagnostics."
      });
    }

    const pingRes = await pingDatabase();

    const tableCounts = {};
    if (pingRes.status !== "pending_credentials") {
      const results = await Promise.allSettled(
        TABLES.map(async (t) => {
          const { count, error } = await supabase.from(t).select("*", { count: "exact", head: true });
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

    return res.status(200).json({
      ok: true,
      status: pingRes.status || "connected",
      database: "Supabase PostgreSQL (BaaS)",
      url: SUPABASE_URL,
      latencyMs: pingRes.latencyMs || 0,
      serverTime: pingRes.serverTime || new Date().toISOString(),
      collections: tableCounts,
      tables: tableCounts,
      ping: pingRes
    });
  } catch (error) {
    console.error("[Supabase Status Error]:", error);
    return res.status(500).json({
      ok: false,
      status: "error",
      error: error.message || "Failed to connect to Supabase BaaS"
    });
  }
}
