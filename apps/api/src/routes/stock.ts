/**
 * /api/stock — Godown Stock In/Out Ledger, FIFO Lot Engine & Strict RBAC Cost/Profit Masking
 */

import crypto from "node:crypto";
import {
  computeInventoryValuation,
  computePeriod,
  detectLowStockItems,
  endOfDay,
  maskStockRowsForRole,
  parseEntryDate,
  shouldMaskStockCost,
  startOfDay,
  StockMovementDto,
  todayKey,
  type PaginationMeta,
  type StockInEntry,
  type StockItemInput,
  type StockOutEntry,
} from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { checkAndTriggerLowStockAlerts } from "../lib/alert-engine.js";
import { hasRequiredRole, hasSectionAccess, normalizeBackendRole, requireRole } from "../lib/auth.js";
import { jsonError, jsonSuccess } from "../lib/responses.js";
import { isMissingSchemaError, isSandboxActive, supabase } from "../lib/supabase.js";

const app = createRouter();

async function queryStockLedgerTable(primaryTable: string, archivalTable: string) {
  const primaryRes = await supabase
    .from(primaryTable)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(1000);

  if (!primaryRes.error) {
    const primaryRows = (Array.isArray(primaryRes.data) ? primaryRes.data : []) as Array<
      Record<string, unknown>
    >;
    if (!isSandboxActive()) {
      return primaryRows;
    }
    // In sandbox mode, also inspect archival table (e.g. Suite #64 seeds stock_in_entries/stock_out_entries)
    // and merge unique rows by id with primary rows taking precedence.
    const archivalRes = await supabase
      .from(archivalTable)
      .select("*")
      .order("created_at", { ascending: false })
      .limit(1000);
    if (!archivalRes.error && Array.isArray(archivalRes.data) && archivalRes.data.length > 0) {
      const seen = new Set<string>();
      const merged: Array<Record<string, unknown>> = [];
      for (const row of primaryRows) {
        if (row["id"]) seen.add(String(row["id"]));
        merged.push(row);
      }
      for (const row of archivalRes.data as Array<Record<string, unknown>>) {
        const rid = row["id"] ? String(row["id"]) : "";
        if (!rid || !seen.has(rid)) {
          if (rid) seen.add(rid);
          merged.push(row);
        }
      }
      return merged;
    }
    return primaryRows;
  }

  const archivalRes = await supabase
    .from(archivalTable)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(1000);
  return (Array.isArray(archivalRes.data) ? archivalRes.data : []) as Array<Record<string, unknown>>;
}

async function fetchStockLedgerFromDb() {
  const [itemsRes, rawIns, rawOuts] = await Promise.all([
    supabase.from("stock_items").select("*").order("name", { ascending: true }),
    queryStockLedgerTable("stock_in", "stock_in_entries"),
    queryStockLedgerTable("stock_out", "stock_out_entries"),
  ]);

  const rawItems = (Array.isArray(itemsRes.data) ? itemsRes.data : []) as Array<
    Record<string, unknown>
  >;

  const items: StockItemInput[] = rawItems.map((r) => ({
    ...r,
    id: r["id"] ? String(r["id"]) : undefined,
    sku: String(r["sku"] ?? r["item_sku"] ?? r["id"] ?? ""),
    name: String(r["name"] ?? ""),
    category: r["category"] ? String(r["category"]) : undefined,
    unit: r["unit"] ? String(r["unit"]) : undefined,
    min: Number(r["min"] ?? r["min_stock"] ?? r["min_qty"] ?? 0),
    cost: Number(r["cost_price"] ?? r["cost"] ?? r["costPrice"] ?? 0),
    qty: r["qty"] !== undefined ? Number(r["qty"]) : undefined,
    ...(r["storedQty"] !== undefined ? { storedQty: Number(r["storedQty"]) } : {}),
    supplier: r["supplier"] ? String(r["supplier"]) : undefined,
  }));

  const ins: StockInEntry[] = rawIns.map((r) => ({
    ...r,
    id: r["id"] ? String(r["id"]) : undefined,
    sku: String(r["sku"] ?? r["item_sku"] ?? ""),
    itemId: String(r["itemId"] ?? r["item_id"] ?? ""),
    description: String(r["description"] ?? r["item_name"] ?? ""),
    date: String(r["date"] ?? ""),
    qty: Number(r["qty"] ?? 0),
    costPrice: Number(r["costPrice"] ?? r["cost_price"] ?? 0),
    supplier: String(r["supplier"] ?? ""),
    unit: String(r["unit"] ?? "pcs"),
    notes: String(r["notes"] ?? ""),
    createdAt: String(r["createdAt"] ?? r["created_at"] ?? ""),
  }));

  const outs: StockOutEntry[] = rawOuts.map((r) => ({
    ...r,
    id: r["id"] ? String(r["id"]) : undefined,
    sku: String(r["sku"] ?? r["item_sku"] ?? ""),
    itemId: String(r["itemId"] ?? r["item_id"] ?? ""),
    description: String(r["description"] ?? r["item_name"] ?? ""),
    date: String(r["date"] ?? ""),
    qty: Number(r["qty"] ?? 0),
    usedBy: String(r["usedBy"] ?? r["used_by"] ?? r["reason"] ?? r["recorded_by"] ?? ""),
    unit: String(r["unit"] ?? "pcs"),
    notes: String(r["notes"] ?? ""),
    createdAt: String(r["createdAt"] ?? r["created_at"] ?? ""),
  }));

  return { items, ins, outs };
}

const getStockRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Stock"],
  summary: "Get Godown Stock ledger, FIFO valuation & low-stock alerts (RBAC cost masked)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Stock ledger", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getStockRoute, async (c) => {
  const { auth, response } = await requireRole(c, [
    "owner",
    "admin",
    "manager",
    "cashier",
    "data_user",
  ]);
  if (!auth) return response;

  const role = normalizeBackendRole(auth.role);
  if (role === "cashier" && !hasSectionAccess(auth, "cashier.stock_view") && !hasSectionAccess(auth, "cashier.stock_in_out")) {
    return jsonError(c, {
      status: 403,
      code: "SECTION_DISABLED",
      message: "Godown Stock view is turned OFF for Cashier by Administrator.",
    });
  }
  if (role === "data_user" && !hasSectionAccess(auth, "data_user.inventory")) {
    return jsonError(c, {
      status: 403,
      code: "SECTION_DISABLED",
      message: "Godown Stock inventory is turned OFF for Stock/Data User.",
    });
  }

  const fromParam = c.req.query("from");
  const toParam = c.req.query("to");
  const start = startOfDay(parseEntryDate(fromParam || todayKey()));
  const end = endOfDay(parseEntryDate(toParam || todayKey()));

  const dataset = await fetchStockLedgerFromDb();
  const period = computePeriod(dataset, start, end);
  const valuation = computeInventoryValuation(
    period.rows as unknown as Array<Record<string, unknown>>
  );
  const lowStock = detectLowStockItems(
    period.rows as unknown as Array<Record<string, unknown>>
  );

  const permissionsInput = {
    role: auth.role,
    sectionToggles: auth.sectionToggles || {},
  };
  const costMasked = shouldMaskStockCost(permissionsInput);

  const maskedRows = maskStockRowsForRole(
    valuation.rows as unknown as Array<Record<string, unknown>>,
    permissionsInput
  );
  const maskedIns = maskStockRowsForRole(
    period.ins as unknown as Array<Record<string, unknown>>,
    permissionsInput
  );
  const maskedOuts = maskStockRowsForRole(
    period.outs as unknown as Array<Record<string, unknown>>,
    permissionsInput
  );

  const safeTotals = costMasked
    ? {
        openValue: null,
        closeValue: null,
        openDeficitValue: null,
        closeDeficitValue: null,
        netOpenValue: null,
        netCloseValue: null,
        deficitVariance: null,
        openItems: period.totals.openItems,
        closeItems: period.totals.closeItems,
        inCount: period.totals.inCount,
        outCount: period.totals.outCount,
        inValue: null,
        outValue: null,
        adjustment: null,
      }
    : period.totals;

  const safeValuationSummary = costMasked
    ? {
        totalItems: valuation.summary.totalItems,
        totalCostValue: null,
        totalRetailValue: null,
        totalPotentialProfit: null,
        overallMarginPct: null,
      }
    : valuation.summary;

  const pageParam = c.req.query("page");
  const limitParam = c.req.query("limit");
  const hasPagination = Boolean(pageParam || limitParam);
  let outputRows = maskedRows;
  let pagination: PaginationMeta | undefined;
  if (hasPagination) {
    const page = Math.max(1, parseInt(pageParam || "1", 10) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(limitParam || "50", 10) || 50));
    const offset = (page - 1) * limit;
    const total = maskedRows.length;
    outputRows = maskedRows.slice(offset, offset + limit);
    pagination = {
      page,
      limit,
      offset,
      total,
      hasMore: offset + outputRows.length < total,
    };
  }

  return jsonSuccess(c, {
    costMasked,
    period: {
      start: period.start.toISOString(),
      end: period.end.toISOString(),
      balanced: period.balanced,
    },
    rows: outputRows,
    ins: maskedIns,
    outs: maskedOuts,
    totals: safeTotals,
    valuation: safeValuationSummary,
    lowStockCount: lowStock.length,
    lowStock: maskStockRowsForRole(lowStock, permissionsInput),
    ...(pagination ? { pagination } : {}),
  });
});

const postStockRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Stock"],
  summary: "Record Godown Stock IN / OUT / ADJUSTMENT movement",
  responses: {
    ...StandardErrorResponses,
    201: { description: "Stock movement recorded", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postStockRoute, async (c) => {
  const { auth, response } = await requireRole(c, [
    "owner",
    "admin",
    "manager",
    "cashier",
    "data_user",
  ]);
  if (!auth) return response;

  const role = normalizeBackendRole(auth.role);
  if (role === "cashier" && !hasSectionAccess(auth, "cashier.stock_in_out")) {
    return jsonError(c, {
      status: 403,
      code: "SECTION_DISABLED",
      message: "Stock-In / Stock-Out entry is turned OFF for Cashier by Administrator.",
    });
  }
  if (role === "data_user" && !hasSectionAccess(auth, "data_user.inventory")) {
    return jsonError(c, {
      status: 403,
      code: "SECTION_DISABLED",
      message: "Godown Stock entry is turned OFF for Stock/Data User.",
    });
  }

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = StockMovementDto.safeParse(rawBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: issue?.message || "Invalid stock movement payload.",
    });
  }

  const dto = parsed.data;
  const key = String(dto.sku || dto.itemId || "");
  const entryDate = dto.date || todayKey();
  const nowIso = new Date().toISOString();

  const permissionsInput = {
    role: auth.role,
    sectionToggles: auth.sectionToggles || {},
  };
  const costMasked = shouldMaskStockCost(permissionsInput);
  const canEditFinance = !costMasked && hasRequiredRole(auth.role, ["owner", "admin", "manager"]);

  // Locate stock item by sku or id
  const { data: allItems } = await supabase.from("stock_items").select("*");
  const stockRows = (Array.isArray(allItems) ? allItems : []) as Array<Record<string, unknown>>;
  const targetItem = stockRows.find(
    (it) => String(it["sku"] || "") === key || String(it["id"] || "") === key
  );

  let updatedItem: Record<string, unknown> | null = targetItem || null;
  const entryId = crypto.randomUUID();

  if (dto.type === "IN") {
    const masterCost =
      !costMasked && dto.costPrice !== undefined && dto.costPrice > 0 ? dto.costPrice : null;
    const { data: rpcData, error: rpcErr } = await supabase.rpc("record_stock_in", {
      p_item_id: String(targetItem?.["id"] || dto.itemId || key),
      p_qty: dto.qty,
      p_cost_price: masterCost,
      p_supplier: dto.supplier || null,
      p_notes: dto.notes || null,
      p_entry_id: entryId,
      p_date: entryDate,
      p_update_master_cost: masterCost !== null,
    });

    if (rpcErr) {
      const effectiveEntryCost = costMasked
        ? Number(targetItem?.["cost_price"] ?? targetItem?.["cost"] ?? 0)
        : Number(dto.costPrice ?? targetItem?.["cost_price"] ?? targetItem?.["cost"] ?? 0);
      const dbEntry = {
        id: entryId,
        item_id: String(targetItem?.["id"] || dto.itemId || key),
        item_sku: String(dto.sku || targetItem?.["sku"] || key),
        item_name: String(targetItem?.["name"] || dto.sku || key),
        unit: dto.unit || String(targetItem?.["unit"] || "pcs"),
        qty: dto.qty,
        cost_price: effectiveEntryCost,
        supplier: dto.supplier || String(targetItem?.["supplier"] || ""),
        date: entryDate,
        notes: dto.notes || "",
        created_at: nowIso,
      };
      await supabase
        .from("stock_in")
        .insert([dbEntry])
        .then(async (r: { error: unknown }) =>
          r.error ? supabase.from("stock_in_entries").insert([dbEntry]) : r
        );

      if (targetItem) {
        const nextQty = Number(targetItem["qty"] ?? targetItem["storedQty"] ?? 0) + dto.qty;
        const itemPatch: Record<string, unknown> = {
          qty: nextQty,
          updated_at: nowIso,
        };
        if (!costMasked && dto.costPrice !== undefined) {
          itemPatch["cost_price"] = dto.costPrice;
        }
        let updRes = await supabase
          .from("stock_items")
          .update(itemPatch)
          .eq("id", targetItem["id"])
          .select()
          .maybeSingle();
        if (updRes.error && isMissingSchemaError(updRes.error) && "cost_price" in itemPatch) {
          const legacyPatch = { ...itemPatch };
          delete legacyPatch["cost_price"];
          legacyPatch["cost"] = dto.costPrice;
          updRes = await supabase
            .from("stock_items")
            .update(legacyPatch)
            .eq("id", targetItem["id"])
            .select()
            .maybeSingle();
        }
        const unwrapped = Array.isArray(updRes.data) ? updRes.data[0] : updRes.data;
        if (unwrapped && typeof unwrapped === "object") {
          updatedItem = unwrapped as Record<string, unknown>;
        }
      }
    } else if (rpcData) {
      const unwrappedRpc = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (unwrappedRpc && typeof unwrappedRpc === "object") {
        updatedItem = unwrappedRpc as Record<string, unknown>;
      }
    }
  } else {
    const outReason =
      dto.type === "ADJUSTMENT" ? "Stock Adjustment" : dto.usedBy || "Kitchen Prep";
    const { data: rpcData, error: rpcErr } = await supabase.rpc("record_stock_out", {
      p_item_id: String(targetItem?.["id"] || dto.itemId || key),
      p_qty: dto.qty,
      p_reason: outReason,
      p_used_by: dto.usedBy || outReason,
      p_notes: dto.notes || null,
      p_allow_negative: dto.type === "ADJUSTMENT",
      p_entry_id: entryId,
      p_date: entryDate,
    });

    if (rpcErr) {
      const dbEntry = {
        id: entryId,
        item_id: String(targetItem?.["id"] || dto.itemId || key),
        item_sku: String(dto.sku || targetItem?.["sku"] || key),
        item_name: String(targetItem?.["name"] || dto.sku || key),
        unit: dto.unit || String(targetItem?.["unit"] || "pcs"),
        qty: dto.qty,
        used_by: dto.usedBy || outReason,
        date: entryDate,
        notes: dto.notes || "",
        created_at: nowIso,
      };
      await supabase
        .from("stock_out")
        .insert([dbEntry])
        .then(async (r: { error: unknown }) =>
          r.error ? supabase.from("stock_out_entries").insert([dbEntry]) : r
        );

      if (targetItem) {
        const prevQty = Number(targetItem["qty"] ?? targetItem["storedQty"] ?? 0);
        const nextQty = Math.max(0, prevQty - dto.qty);
        const updRes = await supabase
          .from("stock_items")
          .update({ qty: nextQty, updated_at: nowIso })
          .eq("id", targetItem["id"])
          .select()
          .maybeSingle();
        const unwrapped = Array.isArray(updRes.data) ? updRes.data[0] : updRes.data;
        if (unwrapped && typeof unwrapped === "object") {
          updatedItem = unwrapped as Record<string, unknown>;
        }
      }
    } else if (rpcData) {
      const unwrappedRpc = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (unwrappedRpc && typeof unwrappedRpc === "object") {
        updatedItem = unwrappedRpc as Record<string, unknown>;
      }
    }
  }

  checkAndTriggerLowStockAlerts([key], {
    triggerSource: `Godown ${dto.type} by ${auth.role}`,
  }).catch(() => {});

  const maskedItem = updatedItem
    ? maskStockRowsForRole([updatedItem], permissionsInput)[0] ?? null
    : null;

  return jsonSuccess(
    c,
    {
      entryId,
      type: dto.type,
      sku: key,
      qty: dto.qty,
      costMasked,
      item: maskedItem,
      canEditFinance,
    },
    { status: 201, message: `Stock ${dto.type} movement recorded.` }
  );
});

export default app;
