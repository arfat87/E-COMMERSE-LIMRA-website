/**
 * /api/tables — Floor Plan Status, Table Transfer/Swap RPCs, Guest Table Rounds & /table/qr-admin Config
 */

import crypto from "node:crypto";
import type { Context } from "hono";
import {
  calculateOrderBilling,
  TABLE_COUNT,
  TableActionDto,
} from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import {
  hasRequiredRole,
  hasSectionAccess,
  normalizeBackendRole,
  requireAuth,
  requireRole,
} from "../lib/auth.js";
import { getBaseMenuPriceMap } from "../lib/menu-catalog.js";
import { jsonError, jsonSuccess } from "../lib/responses.js";
import { supabase } from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";

const app = createRouter();

const getTablesRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Tables"],
  summary: "Get dine-in floor plan (1..19) or /table/qr-admin QR configuration",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Tables or QR config", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getTablesRoute, async (c) => {
  const wantsQrConfig = String(c.req.query("qrConfig") || "").toLowerCase() === "true";

  if (wantsQrConfig) {
    const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
    if (!auth) return response;

    let qrTables = Array.from({ length: TABLE_COUNT }, (_, idx) => ({
      tableNumber: idx + 1,
      zone: idx + 1 <= 9 ? "indoor" : "outdoor",
      label: `Table ${idx + 1}`,
      enabled: true,
    }));

    try {
      const { data } = await supabase
        .from("store_settings")
        .select("table_qr_config")
        .limit(1)
        .maybeSingle();
      if (data?.table_qr_config && Array.isArray(data.table_qr_config)) {
        qrTables = data.table_qr_config;
      }
    } catch {
      // Default 19 tables
    }

    return jsonSuccess(c, {
      tableCount: TABLE_COUNT,
      tables: qrTables,
    });
  }

  const { auth, response } = await requireAuth(c);
  if (!auth) return response;

  const { data: activeOrders, error } = await supabase
    .from("orders")
    .select("id, order_number, table_number, table_zone, status, ticket_status, payment_status, total_amount, notes, created_at, items:order_items(*)")
    .in("order_type", ["table", "dine_in"])
    .in("status", ["pending", "confirmed", "preparing", "ready", "hold"])
    .order("created_at", { ascending: true });

  if (error) throw error;

  const floor: Array<{
    tableNumber: number;
    occupied: boolean;
    orders: Array<Record<string, unknown>>;
    runningTotal: number;
  }> = [];

  const list = (Array.isArray(activeOrders) ? activeOrders : []) as Array<Record<string, unknown>>;
  for (let t = 1; t <= TABLE_COUNT; t++) {
    const tableOrders = list.filter((o) => {
      if (Number(o["table_number"]) !== t) return false;
      const tk = String(o["ticket_status"] || "").toUpperCase();
      if (tk === "BILLED" || tk === "CLOSED" || tk === "CANCELLED") return false;
      const ps = String(o["payment_status"] || "").toLowerCase();
      if (ps === "paid" && tk !== "HOLD") return false;
      return true;
    });
    const runningTotal = tableOrders.reduce(
      (sum, o) => sum + (Number(o["total_amount"]) || 0),
      0
    );
    floor.push({
      tableNumber: t,
      occupied: tableOrders.length > 0,
      orders: tableOrders,
      runningTotal: Math.round(runningTotal * 100) / 100,
    });
  }

  return jsonSuccess(c, { tableCount: TABLE_COUNT, tables: floor });
});

const postTablesRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Tables"],
  summary: "Execute table transfer, swap, service request, or dine-in multi-round order",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Table action completed", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postTablesRoute, async (c) => {
  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = TableActionDto.safeParse(rawBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: issue?.message || "Invalid table action payload.",
    });
  }

  const dto = parsed.data;

  if (dto.action === "transfer" || dto.action === "swap") {
    const { auth, response } = await requireAuth(c);
    if (!auth) return response;

    const role = normalizeBackendRole(auth.role);
    const canManageTables =
      hasRequiredRole(role, ["owner", "admin", "manager", "cashier"]) ||
      (role === "waiter" && hasSectionAccess(auth, "waiter.table_transfer"));

    if (!canManageTables) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${role}' is not authorized to ${dto.action} tables.`,
      });
    }

    const staffName = String(auth.user?.email || role || "Staff");

    if (dto.action === "transfer") {
      const { data, error } = await supabase.rpc("transfer_table_session_atomic", {
        p_source_table: dto.from_table,
        p_target_table: dto.to_table,
        p_staff_name: staffName,
        p_reason: "POS table transfer",
      });
      if (error) {
        return jsonError(c, {
          status: 400,
          code: "TABLE_TRANSFER_FAILED",
          message: error.message || "Table transfer failed.",
        });
      }
      return jsonSuccess(c, data, {
        message: `Table ${dto.from_table} transferred to Table ${dto.to_table}.`,
      });
    }

    const { data, error } = await supabase.rpc("swap_table_sessions_atomic", {
      p_table_a: dto.table_a,
      p_table_b: dto.table_b,
      p_staff_name: staffName,
      p_reason: "POS table swap",
    });
    if (error) {
      return jsonError(c, {
        status: 400,
        code: "TABLE_SWAP_FAILED",
        message: error.message || "Table swap failed.",
      });
    }
    return jsonSuccess(c, data, {
      message: `Table ${dto.table_a} and Table ${dto.table_b} swapped.`,
    });
  }

  if (dto.action === "request_service") {
    const { data, error } = await supabase.rpc("request_table_service", {
      p_table_number: dto.table_number,
      p_service_type: dto.service_type,
      p_notes: dto.notes || null,
    });
    if (!error && data) {
      return jsonSuccess(c, data, { message: "Table service request sent." });
    }
    await supabase.from("notifications").insert([
      {
        id: crypto.randomUUID(),
        type: "table_service",
        title: `Table ${dto.table_number} — ${dto.service_type.toUpperCase()}`,
        message: dto.notes || `Guest at Table ${dto.table_number} requested ${dto.service_type}.`,
        is_read: false,
        created_at: new Date().toISOString(),
      },
    ]);
    return jsonSuccess(
      c,
      {
        success: true,
        table_number: dto.table_number,
        service_type: dto.service_type,
      },
      { message: "Table service request sent." }
    );
  }

  // dto.action === "place_round"
  const basePriceMap = await getBaseMenuPriceMap();
  const billingItems = dto.items.map((it) => {
    const mId = it.menu_item_id ? Number(it.menu_item_id) : null;
    const basePrice = mId && basePriceMap.has(mId) ? basePriceMap.get(mId)! : 0;
    const price = basePrice > 0 ? basePrice : Number(it.price ?? it.unit_price ?? 0);
    return {
      name: String(it.name || it.item_name || "Item"),
      quantity: Number(it.quantity ?? it.qty ?? 1) || 1,
      unit_price: price,
      gst_applicable: it.gst_applicable !== false,
    };
  });
  const billing = calculateOrderBilling({ items: billingItems, cgstRate: 2.5, sgstRate: 2.5 });
  const rpcItems = dto.items.map((it, idx) => {
    const bItem = billing.items[idx];
    return {
      menu_item_id: it.menu_item_id ?? null,
      name: bItem?.name || String(it.name || it.item_name || "Item"),
      item_name: bItem?.name || String(it.item_name || it.name || "Item"),
      quantity: bItem?.quantity || Number(it.quantity ?? it.qty ?? 1) || 1,
      unit_price: bItem?.unit_price ?? 0,
    };
  });
  const rawCustomerName = String(rawBody["customer_name"] ?? rawBody["customerName"] ?? "").trim();
  const rawCustomerPhone = String(rawBody["customer_phone"] ?? rawBody["customerPhone"] ?? "").trim();
  const tableZone = dto.table_zone || (dto.table_number <= 9 ? "indoor" : "outdoor");

  const { data: rpcData, error: rpcErr } = await supabase.rpc("place_table_round", {
    p_table_number: dto.table_number,
    p_table_zone: tableZone,
    p_customer_name: rawCustomerName || "Dine-in Guest",
    p_customer_phone: rawCustomerPhone || "0000000000",
    p_items: rpcItems,
    p_notes: dto.notes || null,
  });

  if (!rpcErr && rpcData) {
    return jsonSuccess(c, rpcData, { message: "Table order round placed." });
  }

  return jsonError(c, {
    status: 400,
    code: "PLACE_ROUND_FAILED",
    message: rpcErr?.message || "Failed to place table round.",
  });
});

async function handlePatchTableQrConfig(c: Context<AppEnv>) {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const tables = Array.isArray(body["tables"]) ? body["tables"] : null;
  if (!tables) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_TABLES",
      message: "tables array is required to update QR configuration.",
    });
  }

  const nowIso = new Date().toISOString();
  const { data: existing } = await supabase
    .from("store_settings")
    .select("store_id")
    .limit(1)
    .maybeSingle();

  if (existing?.store_id) {
    await supabase
      .from("store_settings")
      .update({ table_qr_config: tables, updated_at: nowIso })
      .eq("store_id", existing.store_id);
  }

  return jsonSuccess(c, { tables }, { message: "Table QR configuration updated." });
}

app.put("/", handlePatchTableQrConfig);
app.patch("/", handlePatchTableQrConfig);

export default app;
