import alertsHandler from "../backend/api/alerts.js";
import analyticsHandler from "../backend/api/analytics.js";
import authHandler from "../backend/api/auth.js";
import createOrderHandler from "../backend/api/create-order.js";
import cronWatchdogHandler from "../backend/api/cron-watchdog.js";
import customerProfileHandler from "../backend/api/customer-profile.js";
import dbHandler from "../backend/api/db.js";
import dbStatusHandler from "../backend/api/db-status.js";
import deliveryHandler from "../backend/api/delivery.js";
import menuHandler from "../backend/api/menu.js";
import ordersHandler from "../backend/api/orders.js";
import rbacHandler from "../backend/api/rbac.js";
import uploadHandler from "../backend/api/upload.js";
import verifyPaymentHandler from "../backend/api/verify-payment.js";
import webhookHandler from "../backend/api/webhook.js";

/**
 * Unified Vercel Serverless API Router (1/12 functions on Vercel Hobby plan).
 * All routes are statically imported so @vercel/nft bundles every backend module cleanly.
 */
export const API_ROUTES = {
  alerts: alertsHandler,
  analytics: analyticsHandler,
  auth: authHandler,
  "create-order": createOrderHandler,
  "cron-watchdog": cronWatchdogHandler,
  "customer-profile": customerProfileHandler,
  db: dbHandler,
  "db-status": dbStatusHandler,
  delivery: deliveryHandler,
  menu: menuHandler,
  orders: ordersHandler,
  "print-silent": (req, res) => {
    return res.status(501).json({
      success: false,
      error: {
        code: "LOCAL_ONLY_ENDPOINT",
        message: "Silent thermal printing (/api/print-silent) is only available on the local restaurant POS bridge (localhost:3000) or Electron desktop app."
      }
    });
  },
  "razorpay-webhook": webhookHandler,
  rbac: rbacHandler,
  upload: uploadHandler,
  "upload-image": uploadHandler,
  "verify-payment": verifyPaymentHandler,
  webhook: webhookHandler
};

function resolveRouteKey(req) {
  const fromQuery = req?.query?.__route;
  if (fromQuery) {
    const raw = Array.isArray(fromQuery) ? fromQuery.join("/") : String(fromQuery);
    const key = raw.replace(/^\/+|\/+$/g, "").split("/")[0].trim().toLowerCase();
    if (key && key !== "index") return key;
  }

  try {
    const parsed = new URL(String(req?.url || "/"), "http://localhost");
    const routeParam = parsed.searchParams.get("__route");
    if (routeParam) {
      const key = routeParam.replace(/^\/+|\/+$/g, "").split("/")[0].trim().toLowerCase();
      if (key && key !== "index") return key;
    }
    const stripped = parsed.pathname.replace(/^\/api\/?/i, "").replace(/^\/+|\/+$/g, "");
    const seg = stripped.split("/")[0].trim().toLowerCase();
    if (seg && seg !== "index") return seg;
  } catch {
    // Fallback below
  }

  return "";
}

export default async function handler(req, res) {
  const routeKey = resolveRouteKey(req);

  // Strip internal rewrite routing param before invoking downstream handler
  if (req?.query && Object.prototype.hasOwnProperty.call(req.query, "__route")) {
    delete req.query.__route;
  }

  const target = API_ROUTES[routeKey];
  if (!target) {
    return res.status(404).json({
      success: false,
      error: {
        code: "API_ROUTE_NOT_FOUND",
        message: routeKey ? `Unknown API route '/api/${routeKey}'.` : "API route not specified."
      }
    });
  }

  return await target(req, res);
}
