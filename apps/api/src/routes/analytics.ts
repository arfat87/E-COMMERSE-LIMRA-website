/**
 * /api/analytics — IST-accurate daily/range analytics, Cashier guardrails & System Health Telemetry
 */

import { createRoute, createRouter, StandardErrorSchema, z } from "../lib/openapi.js";
import { hasRequiredRole, hasSectionAccess, requireAuth } from "../lib/auth.js";
import { getAllCircuitBreakerStates } from "../lib/circuit-breaker.js";
import { getRecentLogs } from "../lib/logger.js";
import { cacheGet, cacheSet, getRedisStats } from "../lib/redis.js";
import { jsonError } from "../lib/responses.js";
import { supabase } from "../lib/supabase.js";
import { getTelemetrySnapshot } from "../lib/telemetry.js";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getTodayIstStartIso(): string {
  const istDate = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
  return `${istDate}T00:00:00.000+05:30`;
}

function getDaysAgoIstStartIso(days: number): string {
  const cleanDays = Math.max(1, Math.floor(days));
  const targetMs = Date.now() - (cleanDays - 1) * 24 * 3600 * 1000 + IST_OFFSET_MS;
  const istDate = new Date(targetMs).toISOString().slice(0, 10);
  return `${istDate}T00:00:00.000+05:30`;
}

function getIstHour(isoTimestamp: string): number | null {
  const ms = new Date(isoTimestamp).getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + IST_OFFSET_MS).getUTCHours();
}

const app = createRouter();

const analyticsRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Analytics"],
  summary: "IST-accurate sales & inventory analytics or System Health telemetry (?scope=health)",
  responses: {
    200: { description: "Analytics or health data", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: StandardErrorSchema } } },
    403: { description: "Forbidden", content: { "application/json": { schema: StandardErrorSchema } } },
  },
});

app.openapi(analyticsRoute, async (c) => {
  const { auth, response } = await requireAuth(c);
  if (!auth) return response;

  const requestedScope = String(c.req.query("scope") || "full").toLowerCase().trim();

  // Check scope === "health" FIRST before cashier / sales checks
  if (requestedScope === "health") {
    if (!hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${auth.role}' is not authorized to access system health telemetry.`,
      });
    }

    c.header("Cache-Control", "no-store");
    return c.json(
      {
        success: true,
        data: {
          telemetry: getTelemetrySnapshot(),
          redis: getRedisStats(),
          circuitBreakers: getAllCircuitBreakerStates(),
          recentLogs: getRecentLogs(50),
          uptimeSec: Math.round(process.uptime()),
          timestamp: new Date().toISOString(),
        },
      },
      200
    );
  }

  const hasFullSales =
    hasRequiredRole(auth.role, ["owner", "manager", "admin"]) ||
    (auth.role === "cashier" && hasSectionAccess(auth, "cashier.full_sales"));
  const hasDailyOnly =
    requestedScope === "daily" &&
    auth.role === "cashier" &&
    hasSectionAccess(auth, "cashier.daily_data_only");

  if (!hasFullSales && !hasDailyOnly) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${auth.role}' is not authorized to access ${requestedScope} analytics.`,
    });
  }

  const reqFrom = c.req.query("from") || "";
  const reqTo = c.req.query("to") || "";
  const daysLimit = auth.cashierGuardrails?.sales_days_limit ?? 0;
  const showFinancialTotals =
    auth.role !== "cashier" || hasSectionAccess(auth, "cashier.show_total_sales");

  const cacheKey = `analytics:${requestedScope}:${reqFrom}:${reqTo}:${auth.role || ""}:${daysLimit}:${showFinancialTotals ? "1" : "0"}`;
  const cached = await cacheGet<Record<string, unknown>>(cacheKey);
  if (cached) {
    return c.json({ success: true, data: cached, cached: true }, 200);
  }

  let ordersQuery = supabase
    .from("orders")
    .select("id, total_amount, status, payment_status, order_type, created_at");

  if (!hasFullSales && hasDailyOnly) {
    ordersQuery = ordersQuery.gte("created_at", getTodayIstStartIso());
  } else if (requestedScope === "daily") {
    ordersQuery = ordersQuery.gte("created_at", getTodayIstStartIso());
  } else {
    let effectiveFrom = reqFrom ? String(reqFrom) : null;
    if (auth.role === "cashier" && auth.cashierGuardrails && auth.cashierGuardrails.sales_days_limit > 0) {
      const minAllowedIso = getDaysAgoIstStartIso(auth.cashierGuardrails.sales_days_limit);
      if (!effectiveFrom || new Date(effectiveFrom).getTime() < new Date(minAllowedIso).getTime()) {
        effectiveFrom = minAllowedIso;
      }
    }
    if (effectiveFrom) ordersQuery = ordersQuery.gte("created_at", effectiveFrom);
    if (reqTo) ordersQuery = ordersQuery.lte("created_at", String(reqTo));
  }

  const { data: allOrders, error: ordErr } = await ordersQuery.limit(5000);
  if (ordErr) throw ordErr;

  const orders = (allOrders || []) as Array<Record<string, unknown>>;
  const totalOrders = orders.length;

  let completedOrders = 0;
  let pendingOrders = 0;
  let cancelledOrders = 0;
  let grossRevenue = 0;

  const orderTypeMap: Record<string, { _id: string; count: number; revenue: number }> = {};
  const paymentMap: Record<string, { _id: string; count: number; revenue: number }> = {};
  const hourlyMap: Record<number, { _id: number; orderCount: number; revenue: number }> = {};
  const activeOrderIds: string[] = [];

  for (const o of orders) {
    const amt = Number(o["total_amount"]) || 0;
    const status = String(o["status"] || "pending").toLowerCase();
    const type = String(o["order_type"] || "delivery");
    const payStatus = String(o["payment_status"] || "unpaid");

    if (status === "delivered" || status === "confirmed") {
      completedOrders++;
    } else if (status === "cancelled") {
      cancelledOrders++;
    } else {
      pendingOrders++;
    }

    if (status !== "cancelled") {
      grossRevenue += amt;
      if (o["id"]) activeOrderIds.push(String(o["id"]));

      const ot = (orderTypeMap[type] ??= { _id: type, count: 0, revenue: 0 });
      ot.count++;
      ot.revenue += amt;

      const pm = (paymentMap[payStatus] ??= { _id: payStatus, count: 0, revenue: 0 });
      pm.count++;
      pm.revenue += amt;

      if (o["created_at"]) {
        const hour = getIstHour(String(o["created_at"]));
        if (hour !== null) {
          const hm = (hourlyMap[hour] ??= { _id: hour, orderCount: 0, revenue: 0 });
          hm.orderCount++;
          hm.revenue += amt;
        }
      }
    }
  }

  const nonCancelledCount = totalOrders - cancelledOrders;
  const avgOrderValue =
    nonCancelledCount > 0 ? Math.round((grossRevenue / nonCancelledCount) * 100) / 100 : 0;
  grossRevenue = Math.round(grossRevenue * 100) / 100;

  const orderTypeBreakdown = Object.values(orderTypeMap).sort((a, b) => b.count - a.count);
  const paymentBreakdown = Object.values(paymentMap).sort((a, b) => b.count - a.count);
  const hourlyHeatmap = Object.values(hourlyMap).sort((a, b) => a._id - b._id);

  const dishMap: Record<string, { _id: string; totalQuantity: number; totalRevenue: number }> = {};
  if (activeOrderIds.length > 0) {
    const chunkSize = 250;
    for (let i = 0; i < activeOrderIds.length; i += chunkSize) {
      const idChunk = activeOrderIds.slice(i, i + chunkSize);
      const { data: orderItems } = await supabase
        .from("order_items")
        .select("item_name, quantity, line_total")
        .in("order_id", idChunk);

      for (const it of (orderItems || []) as Array<Record<string, unknown>>) {
        const name = String(it["item_name"] || "Item");
        const entry = (dishMap[name] ??= { _id: name, totalQuantity: 0, totalRevenue: 0 });
        entry.totalQuantity += Number(it["quantity"]) || 1;
        entry.totalRevenue += Number(it["line_total"]) || 0;
      }
    }
  }
  const topDishes = Object.values(dishMap)
    .sort((a, b) => b.totalQuantity - a.totalQuantity)
    .slice(0, 10);

  const { data: stockItems } = await supabase
    .from("stock_items")
    .select("id, name, category, qty, min_qty, unit");

  const allStock = (stockItems || []) as Array<Record<string, unknown>>;
  const lowStockAlerts = allStock
    .filter((s) => (Number(s["qty"]) || 0) <= (Number(s["min_qty"]) || 5))
    .map((s) => ({
      id: s["id"],
      name: s["name"],
      category: s["category"],
      current_stock: s["qty"],
      min_threshold: s["min_qty"],
      unit: s["unit"],
    }))
    .slice(0, 20);

  const payload = {
    summary: {
      totalOrders,
      completedOrders,
      pendingOrders,
      cancelledOrders,
      grossRevenue: showFinancialTotals ? grossRevenue : null,
      avgOrderValue: showFinancialTotals ? avgOrderValue : null,
      financialsMasked: !showFinancialTotals,
    },
    orderTypeBreakdown,
    paymentBreakdown: showFinancialTotals ? paymentBreakdown : [],
    hourlyHeatmap,
    topDishes,
    inventory: {
      totalTrackedItems: allStock.length,
      lowStockCount: lowStockAlerts.length,
      lowStockAlerts,
    },
  };

  await cacheSet(cacheKey, payload, 30);

  return c.json({ success: true, data: payload }, 200);
});

export default app;
