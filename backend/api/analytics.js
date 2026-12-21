import { supabase } from "./lib/supabase.js";
import { authenticateUser, hasRequiredRole, hasSectionAccess } from "./lib/auth-middleware.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getTodayIstStartIso() {
  const istDate = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
  return `${istDate}T00:00:00.000+05:30`;
}

function getIstHour(isoTimestamp) {
  const ms = new Date(isoTimestamp).getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + IST_OFFSET_MS).getUTCHours();
}

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  if (req.method !== "GET") {
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  try {
    const auth = await authenticateUser(req);
    if (!auth.user) {
      return res.status(401).json({
        success: false,
        error: auth.error || "Unauthorized. Please log in to perform this action."
      });
    }

    const requestedScope = String(req.query?.scope || "full").toLowerCase().trim();
    const hasFullSales =
      hasRequiredRole(auth.role, ["owner", "manager", "admin"]) ||
      (auth.role === "cashier" && hasSectionAccess(auth, "cashier.full_sales"));
    const hasDailyOnly =
      requestedScope === "daily" &&
      auth.role === "cashier" &&
      hasSectionAccess(auth, "cashier.daily_data_only");

    if (!hasFullSales && !hasDailyOnly) {
      return res.status(403).json({
        success: false,
        error: `Forbidden. Role '${auth.role}' is not authorized to access ${requestedScope} analytics.`
      });
    }

    // 1. Fetch Orders for analytics (strictly scoped to Today IST for daily-only cashiers, or optional from/to date range)
    let ordersQuery = supabase
      .from("orders")
      .select("id, total_amount, status, payment_status, order_type, created_at");
    if (!hasFullSales && hasDailyOnly) {
      ordersQuery = ordersQuery.gte("created_at", getTodayIstStartIso());
    } else if (requestedScope === "daily") {
      ordersQuery = ordersQuery.gte("created_at", getTodayIstStartIso());
    } else {
      if (req.query?.from) ordersQuery = ordersQuery.gte("created_at", String(req.query.from));
      if (req.query?.to) ordersQuery = ordersQuery.lte("created_at", String(req.query.to));
    }
    const { data: allOrders, error: ordErr } = await ordersQuery.limit(5000);

    if (ordErr) throw ordErr;

    const orders = allOrders || [];
    const totalOrders = orders.length;

    let completedOrders = 0;
    let pendingOrders = 0;
    let cancelledOrders = 0;
    let grossRevenue = 0;

    const orderTypeMap = {};
    const paymentMap = {};
    const hourlyMap = {};
    const activeOrderIds = [];

    for (const o of orders) {
      const amt = Number(o.total_amount) || 0;
      const status = (o.status || "pending").toLowerCase();
      const type = o.order_type || "delivery";
      const payStatus = o.payment_status || "unpaid";

      if (status === "delivered" || status === "confirmed") {
        completedOrders++;
      } else if (status === "cancelled") {
        cancelledOrders++;
      } else {
        pendingOrders++;
      }

      if (status !== "cancelled") {
        grossRevenue += amt;
        if (o.id) activeOrderIds.push(o.id);

        orderTypeMap[type] = orderTypeMap[type] || { _id: type, count: 0, revenue: 0 };
        orderTypeMap[type].count++;
        orderTypeMap[type].revenue += amt;

        paymentMap[payStatus] = paymentMap[payStatus] || { _id: payStatus, count: 0, revenue: 0 };
        paymentMap[payStatus].count++;
        paymentMap[payStatus].revenue += amt;

        if (o.created_at) {
          const hour = getIstHour(o.created_at);
          if (hour !== null) {
            hourlyMap[hour] = hourlyMap[hour] || { _id: hour, orderCount: 0, revenue: 0 };
            hourlyMap[hour].orderCount++;
            hourlyMap[hour].revenue += amt;
          }
        }
      }
    }

    const nonCancelledCount = totalOrders - cancelledOrders;
    const avgOrderValue = nonCancelledCount > 0 ? Math.round((grossRevenue / nonCancelledCount) * 100) / 100 : 0;
    grossRevenue = Math.round(grossRevenue * 100) / 100;

    const orderTypeBreakdown = Object.values(orderTypeMap).sort((a, b) => b.count - a.count);
    const paymentBreakdown = Object.values(paymentMap).sort((a, b) => b.count - a.count);
    const hourlyHeatmap = Object.values(hourlyMap).sort((a, b) => a._id - b._id);

    // 2. Fetch Top Dishes strictly scoped to the fetched orders' date range
    const dishMap = {};
    if (activeOrderIds.length > 0) {
      const chunkSize = 250;
      for (let i = 0; i < activeOrderIds.length; i += chunkSize) {
        const idChunk = activeOrderIds.slice(i, i + chunkSize);
        const { data: orderItems } = await supabase
          .from("order_items")
          .select("item_name, quantity, line_total")
          .in("order_id", idChunk);

        for (const it of orderItems || []) {
          const name = it.item_name || "Item";
          dishMap[name] = dishMap[name] || { _id: name, totalQuantity: 0, totalRevenue: 0 };
          dishMap[name].totalQuantity += Number(it.quantity) || 1;
          dishMap[name].totalRevenue += Number(it.line_total) || 0;
        }
      }
    }
    const topDishes = Object.values(dishMap)
      .sort((a, b) => b.totalQuantity - a.totalQuantity)
      .slice(0, 10);

    // 3. Inventory Low Stock Alerts
    const { data: stockItems } = await supabase
      .from("stock_items")
      .select("id, name, category, qty, min_qty, unit");

    const allStock = stockItems || [];
    const lowStockAlerts = allStock
      .filter((s) => (Number(s.qty) || 0) <= (Number(s.min_qty) || 5))
      .map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        current_stock: s.qty,
        min_threshold: s.min_qty,
        unit: s.unit
      }))
      .slice(0, 20);

    return res.status(200).json({
      success: true,
      data: {
        summary: {
          totalOrders,
          completedOrders,
          pendingOrders,
          cancelledOrders,
          grossRevenue,
          avgOrderValue
        },
        orderTypeBreakdown,
        paymentBreakdown,
        hourlyHeatmap,
        topDishes,
        inventory: {
          totalTrackedItems: allStock.length,
          lowStockCount: lowStockAlerts.length,
          lowStockAlerts
        }
      }
    });
  } catch (error) {
    console.error("[Supabase Analytics Error]:", error);
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to generate analytics"
    });
  }
}
