/**
 * /api/db — Generic Table Proxy Writes RETIRED (410 GENERIC_DB_PROXY_RETIRED)
 *
 * All arbitrary table insert/update/upsert/delete writes via /api/db are retired.
 * Permits ONLY strictly allowlisted non-privileged public RPCs (place_order,
 * place_table_round, place_booking, request_table_service) for legacy caller safety.
 */

import type { Context } from "hono";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { jsonError } from "../lib/responses.js";
import { supabase } from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";

const ALLOWLISTED_PUBLIC_RPCS = new Set([
  "place_order",
  "place_table_round",
  "place_booking",
  "request_table_service",
]);

const WRITE_ACTIONS = new Set(["insert", "update", "upsert", "delete"]);

async function handleDbProxy(c: Context<AppEnv>) {
  const rl = checkRateLimit(c, { windowMs: 60000, maxRequests: 120, keyPrefix: "db-api" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Rate limit exceeded. Try again in ${rl.resetInSeconds} seconds.`,
    });
  }

  const body =
    c.req.method === "GET"
      ? ({} as Record<string, unknown>)
      : ((await c.req.json().catch(() => ({}))) as Record<string, unknown>);

  const action = String(body["action"] || c.req.query("action") || "").toLowerCase().trim();
  const rpcName = String(body["rpc"] || (action === "rpc" ? body["name"] : "") || "").trim();

  // Strictly allow ONLY non-privileged public RPCs if invoked by legacy callers
  if ((action === "rpc" || Boolean(body["rpc"])) && rpcName) {
    if (!ALLOWLISTED_PUBLIC_RPCS.has(rpcName)) {
      return jsonError(c, {
        status: 410,
        code: "GENERIC_DB_PROXY_RETIRED",
        message: `Generic /api/db RPC '${rpcName}' is retired. Use the dedicated typed REST API endpoint instead.`,
      });
    }
    const rpcParams =
      body["params"] && typeof body["params"] === "object"
        ? (body["params"] as Record<string, unknown>)
        : {};
    const { data, error } = await supabase.rpc(rpcName, rpcParams);
    if (error) {
      return jsonError(c, {
        status: 400,
        code: "RPC_ERROR",
        message: error.message || "RPC execution failed.",
      });
    }
    return c.json({ data, error: null }, 200);
  }

  // Retire any table write (insert, update, upsert, delete) unconditionally
  if (
    WRITE_ACTIONS.has(action) ||
    ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method.toUpperCase())
  ) {
    return jsonError(c, {
      status: 410,
      code: "GENERIC_DB_PROXY_RETIRED",
      message:
        "Generic /api/db table proxy writes (insert, update, upsert, delete) are retired. Use dedicated /api/orders, /api/menu, /api/delivery, /api/stock, /api/tables, /api/rbac, or /api/customer-profile endpoints.",
    });
  }

  return jsonError(c, {
    status: 410,
    code: "GENERIC_DB_PROXY_RETIRED",
    message:
      "Generic /api/db proxy is retired. Use dedicated typed REST API endpoints.",
  });
}

const app = createRouter();

const postDbRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Legacy Proxy (Retired)"],
  summary: "Retired generic DB proxy (410 for writes, allowlisted public RPCs only)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Allowlisted public RPC result", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postDbRoute, handleDbProxy);
app.all("/", handleDbProxy);

export default app;
