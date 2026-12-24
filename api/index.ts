/**
 * Sole Vercel Node.js Serverless Function (1/12 Hobby Plan Limit)
 *
 * Uses `@hono/node-server` `getRequestListener(app.fetch)` so raw request
 * bytes remain untouched for Razorpay HMAC-SHA256 webhook verification.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { getRequestListener } from "@hono/node-server";
import app from "../apps/api/src/app.js";

const honoListener = getRequestListener(app.fetch);

/**
 * Normalizes Vercel's rewrite URL (`/api/index?__route=orders&foo=bar`)
 * back to `/api/orders?foo=bar` before handing off to Hono.
 */
export function normalizeVercelRewriteUrl(rawUrl: string | undefined): string {
  const input = String(rawUrl || "/");
  try {
    const parsed = new URL(input, "http://127.0.0.1");
    if (parsed.pathname === "/api/index" || parsed.pathname === "/api/index/") {
      const routeParam = parsed.searchParams.get("__route");
      parsed.searchParams.delete("__route");
      if (routeParam) {
        const cleanRoute = routeParam.replace(/^\/+|\/+$/g, "");
        parsed.pathname = cleanRoute ? `/api/${cleanRoute}` : "/api";
      } else {
        parsed.pathname = "/api";
      }
      const qs = parsed.searchParams.toString();
      return qs ? `${parsed.pathname}?${qs}` : parsed.pathname;
    }
  } catch {
    // Preserve original URL on parse failure
  }
  return input;
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  req.url = normalizeVercelRewriteUrl(req.url);
  await honoListener(req, res);
}
