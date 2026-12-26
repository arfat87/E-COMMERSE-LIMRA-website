/**
 * /api/delivery — Rider IDOR, Accept Order, Live GPS (public.rider_locations + sync_queue),
 * COD Payment Gate (400 COD_PAYMENT_REQUIRED), rider_notes Isolation, Cash/UPI Collect & Handover
 */

import type { Context } from "hono";
import Razorpay from "razorpay";
import {
  computeDistanceDeliveryFee,
  DEFAULT_DELIVERY_PARTNER_CONTROLS,
  DeliveryActionDto,
  UTR_12_DIGIT_REGEX,
  type DeliveryPartnerControls,
} from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import {
  hasRequiredRole,
  hasSectionAccess,
  normalizeBackendRole,
  requireAuth,
} from "../lib/auth.js";
import { getCircuitBreaker } from "../lib/circuit-breaker.js";
import { getDeliveryPricingAndMedia } from "../lib/delivery-pricing.js";
import { cacheGet, cacheSet } from "../lib/redis.js";
import { checkRateLimitDistributed } from "../lib/rate-limit.js";
import { jsonError, jsonSuccess } from "../lib/responses.js";
import { isMissingSchemaError, supabase } from "../lib/supabase.js";
import type { AppEnv, AuthContext } from "../lib/types.js";
import { loadLiveSiteCmsConfig } from "./cms.js";

function withTimeout<T>(promise: Promise<T>, ms = 8000, label = "External request"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

function maskCustomerPhone(raw: unknown): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length >= 4) {
    return `******${digits.slice(-4)}`;
  }
  return "******";
}

async function loadDeliveryControlsSafe(): Promise<DeliveryPartnerControls> {
  try {
    const { config } = await loadLiveSiteCmsConfig();
    if (config?.delivery_controls) {
      return config.delivery_controls;
    }
  } catch {
    // Fallback to defaults
  }
  return { ...DEFAULT_DELIVERY_PARTNER_CONTROLS };
}

async function getCachedDeliveryPricingAndMedia() {
  const cacheKey = "delivery:pricing_media";
  const cached = await cacheGet<Awaited<ReturnType<typeof getDeliveryPricingAndMedia>>>(cacheKey);
  if (cached) return cached;
  const fresh = await getDeliveryPricingAndMedia(supabase);
  await cacheSet(cacheKey, fresh, 30);
  return fresh;
}

const ALLOWED_MILESTONES = new Set(["accepted", "picked_up", "out_for_delivery", "delivered"]);
const FORBIDDEN_REJECT_STATUSES = new Set(["reject", "rejected", "decline", "declined"]);

const DELIVERY_ORDER_SELECT =
  "id, order_number, customer_name, customer_phone, user_id, total_amount, subtotal_amount, delivery_fee, late_night_fee, distance_km, status, payment_status, payment_method, txn_ref, notes, delivery_address, rider_notes, latitude, longitude, landmark, delivery_notes, location_verified, order_type, assigned_delivery_partner_id, delivery_status, delivery_assigned_at, delivery_picked_up_at, delivery_delivered_at, delivery_collected_amount, delivery_payment_mode, delivery_settled_at, accepted_at, created_at, updated_at, items:order_items(*)";

const OPTIONAL_ORDER_DELIVERY_COLUMNS = [
  "accepted_at",
  "delivery_address",
  "rider_notes",
  "distance_km",
  "late_night_fee",
  "assigned_delivery_partner_id",
  "delivery_status",
  "delivery_assigned_at",
  "delivery_picked_up_at",
  "delivery_delivered_at",
  "delivery_collected_amount",
  "delivery_payment_mode",
  "delivery_settled_at",
  "delivery_settled_by",
  "settled_at",
  "txn_ref",
];

interface StoredRiderLocation {
  riderId: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  heading: number | null;
  speed: number | null;
  orderId: string | null;
  updatedAt: string;
}

const riderLocationStore = new Map<string, StoredRiderLocation>();

async function persistRiderLocationToDb(
  riderKey: string,
  staffId: string | null | undefined,
  riderLocation: StoredRiderLocation
): Promise<void> {
  const nowIso = riderLocation.updatedAt || new Date().toISOString();

  // 1. Canonical public.rider_locations upsert
  try {
    const rlTable = supabase.from("rider_locations");
    if (rlTable && typeof rlTable.upsert === "function") {
      await rlTable.upsert(
        {
          rider_id: String(riderKey),
          staff_id: staffId || null,
          order_id: riderLocation.orderId || null,
          latitude: riderLocation.latitude,
          longitude: riderLocation.longitude,
          accuracy: riderLocation.accuracy,
          heading: riderLocation.heading,
          speed: riderLocation.speed,
          updated_at: nowIso,
        },
        { onConflict: "rider_id" }
      );
    }
  } catch {
    // Fall through to sync_queue
  }

  // 2. sync_queue entity_type='rider_gps' compatibility fallback
  try {
    const sq = supabase.from("sync_queue");
    if (!sq || typeof sq.select !== "function") return;
    const { data: existingRows, error: selErr } = await sq
      .select("id")
      .eq("entity_type", "rider_gps")
      .eq("entity_id", String(riderKey))
      .limit(1);
    if (selErr) return;
    if (Array.isArray(existingRows) && existingRows.length > 0 && existingRows[0]?.id) {
      await sq
        .update({ payload: riderLocation, status: "synced", updated_at: nowIso })
        .eq("id", existingRows[0].id);
    } else {
      await sq.insert({
        entity_type: "rider_gps",
        entity_id: String(riderKey),
        payload: riderLocation,
        status: "synced",
        created_at: nowIso,
        updated_at: nowIso,
      });
    }
  } catch {
    // Memory fallback
  }
}

async function loadRiderLocationWithDbFallback(
  riderKey: string
): Promise<StoredRiderLocation | null> {
  const mem = riderLocationStore.get(String(riderKey));
  if (mem) return { ...mem };
  if (!riderKey) return null;

  try {
    const { data: rlRow, error: rlErr } = await supabase
      .from("rider_locations")
      .select("*")
      .eq("rider_id", String(riderKey))
      .maybeSingle();
    if (!rlErr && rlRow) {
      const loc: StoredRiderLocation = {
        riderId: String(rlRow.rider_id || riderKey),
        latitude: Number(rlRow.latitude),
        longitude: Number(rlRow.longitude),
        accuracy: rlRow.accuracy != null ? Number(rlRow.accuracy) : null,
        heading: rlRow.heading != null ? Number(rlRow.heading) : null,
        speed: rlRow.speed != null ? Number(rlRow.speed) : null,
        orderId: rlRow.order_id ? String(rlRow.order_id) : null,
        updatedAt: String(rlRow.updated_at || new Date().toISOString()),
      };
      riderLocationStore.set(String(riderKey), loc);
      return loc;
    }
  } catch {
    // Fallback
  }

  try {
    const { data, error } = await supabase
      .from("sync_queue")
      .select("payload, updated_at")
      .eq("entity_type", "rider_gps")
      .eq("entity_id", String(riderKey))
      .limit(1);
    if (!error && Array.isArray(data) && data[0]?.payload) {
      const p = data[0].payload as StoredRiderLocation;
      const loc = { ...p, updatedAt: p.updatedAt || String(data[0].updated_at) };
      riderLocationStore.set(String(riderKey), loc);
      return loc;
    }
  } catch {
    // Fallback
  }

  return null;
}

async function loadAllRiderLocationsWithDbFallback(): Promise<Record<string, StoredRiderLocation>> {
  const merged: Record<string, StoredRiderLocation> = {};
  for (const [k, v] of riderLocationStore.entries()) {
    merged[k] = { ...v };
  }

  try {
    const { data, error } = await supabase.from("rider_locations").select("*").limit(50);
    if (!error && Array.isArray(data)) {
      for (const row of data) {
        if (!row?.rider_id) continue;
        const key = String(row.rider_id);
        merged[key] = {
          riderId: key,
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          accuracy: row.accuracy != null ? Number(row.accuracy) : null,
          heading: row.heading != null ? Number(row.heading) : null,
          speed: row.speed != null ? Number(row.speed) : null,
          orderId: row.order_id ? String(row.order_id) : null,
          updatedAt: String(row.updated_at || new Date().toISOString()),
        };
      }
      return merged;
    }
  } catch {
    // Fallback
  }

  try {
    const { data, error } = await supabase
      .from("sync_queue")
      .select("entity_id, payload, updated_at")
      .eq("entity_type", "rider_gps")
      .limit(50);
    if (!error && Array.isArray(data)) {
      for (const row of data) {
        if (!row?.entity_id || !row?.payload) continue;
        const key = String(row.entity_id);
        const p = row.payload as StoredRiderLocation;
        merged[key] = { ...p, updatedAt: p.updatedAt || String(row.updated_at) };
      }
    }
  } catch {
    // Ignore
  }
  return merged;
}

async function safeUpdateOrder(orderId: string, patch: Record<string, unknown>) {
  const payload = { ...patch };
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data, error } = await supabase
      .from("orders")
      .update(payload)
      .eq("id", orderId)
      .select()
      .maybeSingle();

    if (!error) return { data, error: null };
    if (!isMissingSchemaError(error)) return { data: null, error };

    const msg = String(error.message || "").toLowerCase();
    let stripped = false;
    for (const col of OPTIONAL_ORDER_DELIVERY_COLUMNS) {
      if (col in payload && msg.includes(col)) {
        delete payload[col];
        stripped = true;
      }
    }
    if (!stripped) {
      for (const col of OPTIONAL_ORDER_DELIVERY_COLUMNS) {
        if (col in payload) {
          delete payload[col];
          stripped = true;
        }
      }
    }
    if (!stripped) return { data: null, error };
  }
  return { data: null, error: null };
}

async function fetchDeliveryOrdersSafe() {
  const { data, error } = await supabase
    .from("orders")
    .select(DELIVERY_ORDER_SELECT)
    .eq("order_type", "delivery")
    .order("created_at", { ascending: false })
    .limit(150);

  if (!error) return { data: data || [], error: null };
  if (!isMissingSchemaError(error)) return { data: null, error };

  const minimal = await supabase
    .from("orders")
    .select("*")
    .eq("order_type", "delivery")
    .order("created_at", { ascending: false })
    .limit(150);
  return { data: minimal.data || [], error: minimal.error || null };
}

async function fetchSafePaymentConfig() {
  const razorpayEnabled = Boolean(
    (process.env["RAZORPAY_KEY_ID"] || process.env["VITE_RAZORPAY_KEY_ID"]) &&
      process.env["RAZORPAY_KEY_SECRET"]
  );
  try {
    const { data } = await supabase
      .from("printer_settings")
      .select("bill_upi_id, restaurant_name")
      .limit(1);
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown>) : null;
    if (row) {
      return {
        upiId: String(row["bill_upi_id"] || "").trim(),
        merchantName: String(row["restaurant_name"] || "LIMRA Restaurant").trim(),
        razorpayEnabled,
      };
    }
  } catch {
    // Fallback
  }
  return { upiId: "", merchantName: "LIMRA Restaurant", razorpayEnabled };
}

async function insertCustomerNotificationSafe(
  order: Record<string, unknown>,
  opts: { title: string; message: string; type?: string }
) {
  if (!order?.["id"]) return;
  try {
    await supabase.from("notifications").insert({
      user_id: order["user_id"] || null,
      order_id: order["id"],
      title: opts.title,
      message: opts.message,
      type: opts.type || "order_update",
      is_read: false,
      created_at: new Date().toISOString(),
    });
  } catch {
    // Non-blocking
  }
}

async function insertPaymentHistorySafe(opts: {
  orderId: unknown;
  previousStatus: string;
  newStatus: string;
  reason: string;
  changedBy: string;
}) {
  try {
    const nowIso = new Date().toISOString();
    const { error } = await supabase.from("payment_history").insert({
      order_id: opts.orderId,
      previous_status: opts.previousStatus || "unpaid",
      new_status: opts.newStatus || "paid",
      change_reason: opts.reason,
      changed_by: opts.changedBy || "delivery_partner",
      created_at: nowIso,
    });
    if (error && isMissingSchemaError(error)) {
      await supabase.from("payment_history").insert({
        order_id: opts.orderId,
        previous_status: opts.previousStatus || "unpaid",
        new_status: opts.newStatus || "paid",
        reason: opts.reason,
        notes: opts.reason,
        changed_by: opts.changedBy || "delivery_partner",
        created_at: nowIso,
      });
    }
  } catch {
    // Non-blocking
  }
}

async function executeAcceptOrder(
  c: Context<AppEnv>,
  opts: { auth: AuthContext; role: string; orderId: string; partnerId?: string | null }
) {
  if (!opts.orderId) {
    return jsonError(c, {
      status: 400,
      code: "ORDER_ID_REQUIRED",
      message: "orderId is required to accept a delivery order.",
    });
  }

  const { data: existing, error: fetchErr } = await supabase
    .from("orders")
    .select("*")
    .eq("id", opts.orderId)
    .maybeSingle();

  if (fetchErr) throw fetchErr;
  if (!existing) {
    return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
  }

  const currentStatus = String(existing.status || "pending").toLowerCase();
  if (currentStatus === "cancelled" || currentStatus === "delivered") {
    return jsonError(c, {
      status: 400,
      code: "ORDER_NOT_ACCEPTABLE",
      message: `Cannot accept order because it is already '${currentStatus}'.`,
    });
  }

  const assignedRiderId = existing.assigned_delivery_partner_id;
  if (
    opts.role === "delivery" &&
    opts.auth.staffId &&
    assignedRiderId &&
    String(assignedRiderId) !== String(opts.auth.staffId)
  ) {
    return jsonError(c, {
      status: 409,
      code: "ALREADY_ASSIGNED",
      message: "This order has already been accepted by another delivery partner.",
    });
  }

  const nowIso = new Date().toISOString();
  const resolvedPartnerId = opts.partnerId || opts.auth.staffId || assignedRiderId || null;

  const patch = {
    status: currentStatus === "pending" ? "confirmed" : existing.status,
    delivery_status: "accepted",
    accepted_at: existing.accepted_at || nowIso,
    assigned_delivery_partner_id: resolvedPartnerId,
    delivery_assigned_at: existing.delivery_assigned_at || nowIso,
    updated_at: nowIso,
  };

  const { data: updated, error: updErr } = await safeUpdateOrder(opts.orderId, patch);
  if (updErr) throw updErr;

  await insertCustomerNotificationSafe(existing, {
    title: `Order #${String(existing.order_number || "")} Accepted by Delivery Partner`,
    message:
      "Your delivery partner has accepted your order and is heading to the restaurant for pickup.",
    type: "delivery_accepted",
  });

  return jsonSuccess(
    c,
    {
      order: updated || { ...existing, ...patch },
      accepted_at: patch.accepted_at,
      delivery_status: "accepted",
      assigned_delivery_partner_id: resolvedPartnerId,
    },
    { message: "Order accepted! Ready for pickup." }
  );
}

const app = createRouter();

async function ensureDeliveryAccess(c: Context<AppEnv>) {
  const { auth, response } = await requireAuth(c);
  if (!auth) return { auth: null, role: "", response };

  const role = normalizeBackendRole(auth.role);
  if (!hasRequiredRole(role, ["owner", "admin", "manager", "cashier", "delivery"])) {
    return {
      auth: null,
      role,
      response: jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Role '${role || "anonymous"}' cannot access delivery operations.`,
      }),
    };
  }

  if (role === "cashier" && !hasSectionAccess(auth, "cashier.delivery_dispatch")) {
    return {
      auth: null,
      role,
      response: jsonError(c, {
        status: 403,
        code: "SECTION_DISABLED",
        message: "Delivery Partner Dispatch section is turned OFF for Cashier by Administrator.",
      }),
    };
  }

  return { auth, role, response: null };
}

const getDeliveryRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Delivery"],
  summary: "Get delivery orders, rider GPS locations, pricing & UPI payment config",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Delivery dashboard payload", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getDeliveryRoute, async (c) => {
  const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 120, keyPrefix: "delivery-api" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rl.resetInSeconds}s.`,
    });
  }

  const { auth, role, response } = await ensureDeliveryAccess(c);
  if (!auth) return response!;

  if (role === "delivery" && !hasSectionAccess(auth, "delivery.order_queue")) {
    return jsonError(c, {
      status: 403,
      code: "SECTION_DISABLED",
      message: "Delivery Partner queue is turned OFF by Administrator.",
    });
  }

  const [{ data: allDeliveryOrders, error: ordErr }, { deliveryPricing }, deliveryControls] =
    await Promise.all([
      fetchDeliveryOrdersSafe(),
      getCachedDeliveryPricingAndMedia(),
      loadDeliveryControlsSafe(),
    ]);
  if (ordErr) throw ordErr;

  const enrichOrderWithPricing = (o: Record<string, unknown>) => {
    const gpsMatch = String(o["notes"] || "").match(
      /\[GPS:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\]/i
    );
    const effLat =
      o["latitude"] != null && Number.isFinite(Number(o["latitude"]))
        ? Number(o["latitude"])
        : gpsMatch?.[1] && Number.isFinite(Number(gpsMatch[1]))
          ? Number(gpsMatch[1])
          : null;
    const effLng =
      o["longitude"] != null && Number.isFinite(Number(o["longitude"]))
        ? Number(o["longitude"])
        : gpsMatch?.[2] && Number.isFinite(Number(gpsMatch[2]))
          ? Number(gpsMatch[2])
          : null;
    const hasCoords = effLat !== null && effLng !== null;
    const hasDist = o["distance_km"] != null && Number.isFinite(Number(o["distance_km"]));
    const breakdown = computeDistanceDeliveryFee({
      latitude: hasCoords ? effLat : null,
      longitude: hasCoords ? effLng : null,
      distanceKm: hasDist ? Number(o["distance_km"]) : null,
      subtotal: Number(o["subtotal_amount"] ?? o["total_amount"] ?? 0),
      nowDate: o["created_at"] ? new Date(String(o["created_at"])) : new Date(),
      config: deliveryPricing,
    });
    return {
      ...o,
      latitude: effLat,
      longitude: effLng,
      delivery_pricing_breakdown: breakdown,
    };
  };

  const allList = (allDeliveryOrders || []).map((row: Record<string, unknown>) =>
    enrichOrderWithPricing(row)
  );

  if (role === "delivery") {
    const riderKey = String(auth.staffId || auth.user?.id || "");
    const visibleOrders = allList.filter((o: Record<string, unknown>) => {
      const assignedTo = o["assigned_delivery_partner_id"]
        ? String(o["assigned_delivery_partner_id"])
        : null;
      if (assignedTo && riderKey && assignedTo === riderKey) return true;
      if (
        !assignedTo &&
        !["delivered", "cancelled"].includes(String(o["status"] || "").toLowerCase())
      ) {
        return true;
      }
      return false;
    });

    const unsettledCashAmount = visibleOrders.reduce((sum: number, o: Record<string, unknown>) => {
      const isCashMode = String(o["delivery_payment_mode"] || "").toLowerCase() === "cash";
      if (o["status"] === "delivered" && !o["delivery_settled_at"] && isCashMode) {
        return sum + (Number(o["delivery_collected_amount"]) || Number(o["total_amount"]) || 0);
      }
      return sum;
    }, 0);

    const pendingAcceptCount = visibleOrders.filter((o: Record<string, unknown>) => {
      const st = String(o["status"] || "").toLowerCase();
      const ds = String(o["delivery_status"] || "").toLowerCase();
      return (
        !["delivered", "cancelled"].includes(st) &&
        (!o["assigned_delivery_partner_id"] || st === "pending" || !ds || ds === "assigned")
      );
    }).length;

    const [riderLocation, paymentConfig] = await Promise.all([
      loadRiderLocationWithDbFallback(riderKey),
      fetchSafePaymentConfig(),
    ]);

    const maskedOrders = deliveryControls.mask_customer_phone
      ? visibleOrders.map((o: Record<string, unknown>) => ({
          ...o,
          customer_phone: maskCustomerPhone(o["customer_phone"]),
          customer_phone_masked: true,
        }))
      : visibleOrders;

    return jsonSuccess(c, {
      orders: maskedOrders,
      riderLocation,
      deliveryPricing,
      deliveryControls,
      paymentConfig,
      summary: {
        activeCount: visibleOrders.filter(
          (o: Record<string, unknown>) =>
            !["delivered", "cancelled"].includes(String(o["status"] || ""))
        ).length,
        pendingAcceptCount,
        deliveredCount: visibleOrders.filter(
          (o: Record<string, unknown>) => o["status"] === "delivered"
        ).length,
        unsettledCashAmount: Math.round(unsettledCashAmount * 100) / 100,
      },
    });
  }

  let riders: unknown[] = [];
  try {
    const base = supabase
      .from("admin_users")
      .select("id, name, phone, email, role, shift, status, is_active");
    if (typeof base.or === "function") {
      const { data } = await base
        .or("role.eq.delivery,role.ilike.%deliver%,role.ilike.%rider%")
        .order("name", { ascending: true });
      riders = data || [];
    }
  } catch {
    riders = [];
  }

  let defaultDeliveryPartnerId: string | null = null;
  let googleMapsEnabled = false;
  try {
    const { data } = await supabase
      .from("store_settings")
      .select("default_delivery_partner_id, google_maps_enabled")
      .limit(1);
    if (Array.isArray(data) && data[0]) {
      defaultDeliveryPartnerId = (data[0].default_delivery_partner_id as string) || null;
      googleMapsEnabled = Boolean(data[0].google_maps_enabled);
    }
  } catch {
    // Default
  }

  const [riderLocations, paymentConfig] = await Promise.all([
    loadAllRiderLocationsWithDbFallback(),
    fetchSafePaymentConfig(),
  ]);

  return jsonSuccess(c, {
    orders: allList,
    riders,
    defaultDeliveryPartnerId,
    googleMapsEnabled,
    deliveryPricing,
    deliveryControls,
    paymentConfig,
    riderLocations,
  });
});

async function handleDeliveryAction(c: Context<AppEnv>) {
  const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 120, keyPrefix: "delivery-api" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rl.resetInSeconds}s.`,
    });
  }

  const { auth, role, response } = await ensureDeliveryAccess(c);
  if (!auth) return response!;

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(rawBody["action"] || "").trim().toLowerCase();

  if (!action) {
    return jsonError(c, {
      status: 400,
      code: "ACTION_REQUIRED",
      message: "Delivery action is required.",
    });
  }

  // Handle forbidden reject status early before strict Zod enum rejects it generically
  if (action === "update_status") {
    const rawStatus = String(rawBody["status"] || "").trim().toLowerCase();
    if (FORBIDDEN_REJECT_STATUSES.has(rawStatus)) {
      return jsonError(c, {
        status: 400,
        code: "REJECT_NOT_SUPPORTED",
        message:
          "Delivery partners cannot reject orders directly. Contact Admin/Cashier if an order must be reassigned.",
      });
    }
    if (rawStatus === "accept" || rawStatus === "accepted") {
      return executeAcceptOrder(c, {
        auth,
        role,
        orderId: String(rawBody["orderId"] || ""),
        partnerId: rawBody["partnerId"] ? String(rawBody["partnerId"]) : null,
      });
    }
  }

  const parsed = DeliveryActionDto.safeParse(rawBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: issue?.message || "Invalid delivery action payload.",
    });
  }

  const dto = parsed.data;

  if (dto.action === "accept_order") {
    return executeAcceptOrder(c, {
      auth,
      role,
      orderId: dto.orderId,
      partnerId: dto.partnerId || null,
    });
  }

  if (dto.action === "update_rider_location") {
    const riderKey = String(auth.staffId || auth.user?.id || "rider");
    const nowIso = new Date().toISOString();
    const riderLocation: StoredRiderLocation = {
      riderId: riderKey,
      latitude: Math.round(dto.latitude * 1e6) / 1e6,
      longitude: Math.round(dto.longitude * 1e6) / 1e6,
      accuracy:
        dto.accuracy !== undefined && dto.accuracy !== null ? Math.round(dto.accuracy) : null,
      heading: dto.heading ?? null,
      speed: dto.speed ?? null,
      orderId: dto.orderId ? String(dto.orderId) : null,
      updatedAt: nowIso,
    };
    riderLocationStore.set(riderKey, riderLocation);
    await persistRiderLocationToDb(riderKey, auth.staffId, riderLocation);
    return jsonSuccess(c, { riderLocation }, { message: "Rider GPS location updated." });
  }

  if (dto.action === "set_default_partner") {
    if (!hasRequiredRole(role, ["owner", "admin", "manager"])) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: "Only Administrator or Manager can change the Default Delivery Partner.",
      });
    }
    if (dto.partnerId) {
      const { data: riderRow, error: riderErr } = await supabase
        .from("admin_users")
        .select("id, is_active")
        .eq("id", dto.partnerId)
        .maybeSingle();
      if (riderErr) throw riderErr;
      if (!riderRow || riderRow.is_active === false) {
        return jsonError(c, {
          status: 404,
          code: "PARTNER_NOT_FOUND",
          message: "Active delivery partner account not found.",
        });
      }
    }
    const nowIso = new Date().toISOString();
    await Promise.allSettled([
      supabase
        .from("store_settings")
        .update({ default_delivery_partner_id: dto.partnerId, updated_at: nowIso })
        .neq("store_id", "00000000-0000-0000-0000-000000000000"),
      supabase
        .from("printer_settings")
        .update({ default_delivery_partner_id: dto.partnerId, updated_at: nowIso })
        .eq("id", "default"),
    ]);
    return jsonSuccess(
      c,
      { defaultDeliveryPartnerId: dto.partnerId },
      { message: "Default Delivery Partner updated." }
    );
  }

  if (dto.action === "assign_partner") {
    if (!hasRequiredRole(role, ["owner", "admin", "manager", "cashier"])) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: "Unauthorized to assign delivery partners.",
      });
    }
    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await safeUpdateOrder(dto.orderId, {
      assigned_delivery_partner_id: dto.partnerId,
      delivery_status: "assigned",
      delivery_assigned_at: nowIso,
      updated_at: nowIso,
    });
    if (updErr) throw updErr;
    if (!updated) {
      return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
    }
    return jsonSuccess(c, { order: updated }, { message: "Delivery partner assigned." });
  }

  if (dto.action === "update_status") {
    const cleanStatus = dto.status;
    if (!ALLOWED_MILESTONES.has(cleanStatus)) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_DELIVERY_STATUS",
        message: "Valid status ('accepted', 'picked_up', 'out_for_delivery', or 'delivered') required.",
      });
    }

    const { data: ordCheck, error: ordCheckErr } = await supabase
      .from("orders")
      .select("*")
      .eq("id", dto.orderId)
      .maybeSingle();
    if (ordCheckErr) throw ordCheckErr;
    if (!ordCheck) {
      return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
    }

    // Rider IDOR & Acceptance Check (matching update_delivery_order_progress SQL RPC)
    if (role === "delivery") {
      if (!auth.staffId) {
        return jsonError(c, {
          status: 403,
          code: "FORBIDDEN",
          message: "Active delivery partner profile not found.",
        });
      }
      if (!ordCheck.assigned_delivery_partner_id) {
        return jsonError(c, {
          status: 403,
          code: "FORBIDDEN",
          message: "Order must be accepted before updating delivery milestone.",
        });
      }
      if (String(ordCheck.assigned_delivery_partner_id) !== String(auth.staffId)) {
        return jsonError(c, {
          status: 403,
          code: "FORBIDDEN",
          message: "Order is not assigned to you.",
        });
      }
    }

    // COD Payment Gate
    if (
      cleanStatus === "delivered" &&
      String(ordCheck.payment_status || "unpaid").toLowerCase() !== "paid"
    ) {
      return jsonError(c, {
        status: 400,
        code: "COD_PAYMENT_REQUIRED",
        message:
          "Cannot mark order as delivered before payment is collected. Please collect Cash or UPI payment first.",
      });
    }

    // GPS Milestone Enforcement
    const deliveryControls = await loadDeliveryControlsSafe();
    if (
      role === "delivery" &&
      deliveryControls.require_gps_on_milestone === true &&
      ["picked_up", "out_for_delivery", "delivered"].includes(cleanStatus)
    ) {
      const inlineLat = rawBody["latitude"];
      const inlineLng = rawBody["longitude"];
      const hasInlineGps =
        inlineLat !== undefined &&
        inlineLat !== null &&
        inlineLng !== undefined &&
        inlineLng !== null &&
        Number.isFinite(Number(inlineLat)) &&
        Number.isFinite(Number(inlineLng));

      if (!hasInlineGps) {
        const riderKey = String(auth.staffId || auth.user?.id || "");
        const recentLoc = await loadRiderLocationWithDbFallback(riderKey);
        const locTimeMs = recentLoc?.updatedAt ? new Date(recentLoc.updatedAt).getTime() : NaN;
        const isFresh =
          Boolean(recentLoc) &&
          Number.isFinite(recentLoc!.latitude) &&
          Number.isFinite(recentLoc!.longitude) &&
          (!Number.isFinite(locTimeMs) || Date.now() - locTimeMs <= 30 * 60 * 1000);

        if (!isFresh) {
          return jsonError(c, {
            status: 400,
            code: "GPS_REQUIRED",
            message:
              "Live GPS location is required before advancing delivery milestone. Please enable location sharing.",
          });
        }
      }
    }

    const cleanRiderRemark = dto.notes ? String(dto.notes).trim().slice(0, 500) : "";
    const nowIso = new Date().toISOString();

    const { data: rpcData, error: rpcErr } = await supabase.rpc("update_delivery_order_progress", {
      p_order_id: dto.orderId,
      p_delivery_status: cleanStatus,
      p_notes: null,
    });

    if (!rpcErr && rpcData) {
      if (cleanRiderRemark) {
        await safeUpdateOrder(dto.orderId, { rider_notes: cleanRiderRemark, updated_at: nowIso });
      }
      if (
        cleanStatus === "picked_up" ||
        cleanStatus === "out_for_delivery" ||
        cleanStatus === "delivered"
      ) {
        const labelMap: Record<string, string> = {
          picked_up: "Order Picked Up",
          out_for_delivery: "Out for Delivery",
          delivered: "Order Delivered",
        };
        const label = labelMap[cleanStatus] || cleanStatus;
        await insertCustomerNotificationSafe(ordCheck, {
          title: `Order #${String(ordCheck.order_number || "")} — ${label}`,
          message: `Your delivery order status is now: ${label}.`,
          type: `delivery_${cleanStatus}`,
        });
      }
      return jsonSuccess(c, rpcData, { message: `Delivery status updated to '${cleanStatus}'.` });
    }

    if (
      role === "delivery" &&
      (!ordCheck.assigned_delivery_partner_id ||
        !auth.staffId ||
        String(ordCheck.assigned_delivery_partner_id) !== String(auth.staffId))
    ) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: !ordCheck.assigned_delivery_partner_id
          ? "Order must be accepted before updating delivery milestone."
          : "Order is not assigned to you.",
      });
    }

    const fallbackPatch: Record<string, unknown> = {
      delivery_status: cleanStatus,
      updated_at: nowIso,
    };
    if (cleanStatus === "picked_up") fallbackPatch["delivery_picked_up_at"] = nowIso;
    if (cleanStatus === "delivered") {
      fallbackPatch["delivery_delivered_at"] = nowIso;
      fallbackPatch["status"] = "delivered";
    }
    if (cleanRiderRemark) fallbackPatch["rider_notes"] = cleanRiderRemark;

    const { data: fallbackRow, error: fbErr } = await safeUpdateOrder(dto.orderId, fallbackPatch);
    if (fbErr) throw fbErr;
    if (!fallbackRow) {
      return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
    }

    return jsonSuccess(
      c,
      { order: fallbackRow },
      { message: `Delivery status updated to '${cleanStatus}'.` }
    );
  }

  if (dto.action === "create_doorstep_payment_link") {
    if (role === "delivery" && !hasSectionAccess(auth, "delivery.payment_collect")) {
      return jsonError(c, {
        status: 403,
        code: "SECTION_DISABLED",
        message: "Doorstep payment collection is turned OFF by Administrator.",
      });
    }
    const keyId = (
      process.env["RAZORPAY_KEY_ID"] ||
      process.env["VITE_RAZORPAY_KEY_ID"] ||
      ""
    ).trim();
    const keySecret = (process.env["RAZORPAY_KEY_SECRET"] || "").trim();
    if (!keyId || !keySecret) {
      return jsonError(c, {
        status: 503,
        code: "RAZORPAY_NOT_CONFIGURED",
        message: "Razorpay gateway is not configured on the server. Use Direct Restaurant UPI QR instead.",
      });
    }

    const { data: orderRow, error: ordErr } = await supabase
      .from("orders")
      .select("*")
      .eq("id", dto.orderId)
      .maybeSingle();
    if (ordErr) throw ordErr;
    if (!orderRow) {
      return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
    }
    if (
      role === "delivery" &&
      auth.staffId &&
      orderRow.assigned_delivery_partner_id &&
      String(orderRow.assigned_delivery_partner_id) !== String(auth.staffId)
    ) {
      return jsonError(c, { status: 403, code: "FORBIDDEN", message: "Order is not assigned to you." });
    }
    if (String(orderRow.payment_status || "").toLowerCase() === "paid") {
      return jsonError(c, { status: 409, code: "ALREADY_PAID", message: "Order is already paid." });
    }

    const amountPaise = Math.round(Number(orderRow.total_amount || 0) * 100);
    if (amountPaise < 100) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_AMOUNT",
        message: "Order amount must be at least ₹1.",
      });
    }

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const phoneDigits = String(orderRow.customer_phone || "").replace(/\D/g, "").slice(-10);
    const breaker = getCircuitBreaker("razorpay", {
      failureThreshold: 5,
      resetTimeoutMs: 30_000,
    });
    const linkRes = await breaker.execute(() =>
      withTimeout(
        razorpay.paymentLink.create({
          amount: amountPaise,
          currency: "INR",
          description: `LIMRA Order #${String(orderRow.order_number || String(orderRow.id).slice(0, 8))}`,
          customer: {
            name: String(orderRow.customer_name || "Customer").slice(0, 60),
            ...(phoneDigits.length === 10 ? { contact: `+91${phoneDigits}` } : {}),
          },
          notify: { sms: false, email: false },
          notes: {
            order_id: String(orderRow.id),
            order_number: String(orderRow.order_number || ""),
            source: "delivery_doorstep",
          },
        }),
        8000,
        "Razorpay paymentLink.create"
      )
    );

    return jsonSuccess(
      c,
      {
        paymentLinkUrl: linkRes.short_url,
        paymentLinkId: linkRes.id,
        amount: Number(orderRow.total_amount || 0),
        orderId: orderRow.id,
      },
      { message: "Razorpay doorstep payment link created." }
    );
  }

  if (dto.action === "collect_payment") {
    if (role === "delivery" && !hasSectionAccess(auth, "delivery.payment_collect")) {
      return jsonError(c, {
        status: 403,
        code: "SECTION_DISABLED",
        message: "Doorstep payment collection is turned OFF by Administrator.",
      });
    }

    const deliveryControls = await loadDeliveryControlsSafe();
    if (dto.paymentMode === "cash" && !deliveryControls.allow_cod_collection) {
      return jsonError(c, {
        status: 403,
        code: "PAYMENT_MODE_DISABLED",
        message: "Doorstep Cash (COD) collection is disabled by Administrator.",
      });
    }
    if (dto.paymentMode === "upi" && !deliveryControls.allow_upi_collection) {
      return jsonError(c, {
        status: 403,
        code: "PAYMENT_MODE_DISABLED",
        message: "Doorstep UPI collection is disabled by Administrator.",
      });
    }

    const { data: orderRow, error: ordErr } = await supabase
      .from("orders")
      .select("*")
      .eq("id", dto.orderId)
      .maybeSingle();
    if (ordErr) throw ordErr;
    if (!orderRow) {
      return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
    }

    if (
      role === "delivery" &&
      auth.staffId &&
      orderRow.assigned_delivery_partner_id &&
      String(orderRow.assigned_delivery_partner_id) !== String(auth.staffId)
    ) {
      return jsonError(c, { status: 403, code: "FORBIDDEN", message: "Order is not assigned to you." });
    }

    if (String(orderRow.payment_status || "").toLowerCase() === "paid") {
      return jsonError(c, {
        status: 409,
        code: "ALREADY_PAID",
        message: "This order has already been marked as paid.",
      });
    }

    const expectedAmount = Math.round(Number(orderRow.total_amount || 0) * 100) / 100;
    const collected =
      dto.amount !== undefined ? Math.round(Number(dto.amount) * 100) / 100 : expectedAmount;

    if (!Number.isFinite(collected) || Math.abs(collected - expectedAmount) > 0.05) {
      return jsonError(c, {
        status: 400,
        code: "AMOUNT_MISMATCH",
        message: `Collected amount (₹${collected}) must match authoritative order total (₹${expectedAmount}).`,
      });
    }

    if (dto.paymentMode === "cash" && deliveryControls.max_cash_in_hand > 0) {
      const riderKey = String(
        orderRow.assigned_delivery_partner_id || auth.staffId || auth.user?.id || ""
      );
      if (riderKey) {
        try {
          const { data: cashRows } = await supabase
            .from("orders")
            .select("id, delivery_collected_amount, total_amount")
            .eq("assigned_delivery_partner_id", riderKey)
            .eq("delivery_payment_mode", "cash")
            .is("delivery_settled_at", null);
          const unsettledCash = ((cashRows || []) as Array<Record<string, unknown>>).reduce(
            (sum, r) => sum + (Number(r["delivery_collected_amount"]) || Number(r["total_amount"]) || 0),
            0
          );
          if (unsettledCash + expectedAmount > deliveryControls.max_cash_in_hand) {
            return jsonError(c, {
              status: 400,
              code: "MAX_CASH_IN_HAND_EXCEEDED",
              message: `Cash-in-hand limit (₹${deliveryControls.max_cash_in_hand}) exceeded. Unsettled cash is ₹${Math.round(unsettledCash * 100) / 100}. Settle handover first.`,
            });
          }
        } catch {
          // Non-fatal
        }
      }
    }

    const cleanTxnRef = String(dto.txnRef || "").trim().slice(0, 100);
    if (dto.paymentMode === "upi") {
      const isValidUtr =
        UTR_12_DIGIT_REGEX.test(cleanTxnRef) || /^pay_[A-Za-z0-9]{6,}$/.test(cleanTxnRef);
      if (!isValidUtr) {
        return jsonError(c, {
          status: 400,
          code: "INVALID_UTR",
          message:
            "A valid 12-digit UPI UTR / Transaction Reference is required to verify UPI payment.",
        });
      }

      try {
        const { data: dupRows } = await supabase
          .from("verified_payments")
          .select("utr, order_id")
          .eq("utr", cleanTxnRef)
          .limit(1);
        if (
          Array.isArray(dupRows) &&
          dupRows[0]?.order_id &&
          String(dupRows[0].order_id) !== String(dto.orderId)
        ) {
          return jsonError(c, {
            status: 409,
            code: "UTR_ALREADY_USED",
            message: "This UPI UTR reference has already been used for another order.",
          });
        }
      } catch {
        // Non-blocking
      }
    }

    const nowIso = new Date().toISOString();
    const prevPayStatus = String(orderRow.payment_status || "unpaid");

    const { data: settled, error: setErr } = await safeUpdateOrder(dto.orderId, {
      delivery_collected_amount: expectedAmount,
      delivery_payment_mode: dto.paymentMode,
      payment_status: "paid",
      payment_method: dto.paymentMode,
      ...(cleanTxnRef ? { txn_ref: cleanTxnRef } : {}),
      settled_at: nowIso,
      updated_at: nowIso,
    });
    if (setErr) throw setErr;

    if (dto.paymentMode === "upi" && cleanTxnRef) {
      try {
        await supabase.from("verified_payments").upsert({
          utr: cleanTxnRef,
          amount: expectedAmount,
          status: "success",
          order_id: orderRow.id,
          created_at: nowIso,
        });
      } catch {
        // Non-blocking
      }
    }

    await insertPaymentHistorySafe({
      orderId: orderRow.id,
      previousStatus: prevPayStatus,
      newStatus: "paid",
      reason: `Doorstep ${dto.paymentMode.toUpperCase()} collected (₹${expectedAmount})${cleanTxnRef ? ` · Ref: ${cleanTxnRef}` : ""}`,
      changedBy: String(auth.staffId || auth.user?.id || "delivery_partner"),
    });

    return jsonSuccess(
      c,
      { order: settled },
      { message: `Collected ₹${expectedAmount} via ${dto.paymentMode.toUpperCase()}.` }
    );
  }

  // dto.action === "settle_handover"
  if (!hasRequiredRole(role, ["owner", "admin", "manager", "cashier"])) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: "Only Admin, Manager, or Cashier can confirm rider cash handover.",
    });
  }

  const { data: rpcRes, error: rpcErr } = await supabase.rpc("settle_rider_handover_atomic", {
    p_rider_id: dto.riderId,
    p_settled_by: auth.staffId || null,
    p_notes: "Rider cash handover settled",
  });

  if (!rpcErr && rpcRes) {
    return jsonSuccess(c, rpcRes, { message: "Rider cash handover settled." });
  }

  const nowIso = new Date().toISOString();
  const { data: settledRows, error: fbErr } = await supabase
    .from("orders")
    .update({
      delivery_settled_at: nowIso,
      delivery_settled_by: auth.staffId || null,
      updated_at: nowIso,
    })
    .eq("assigned_delivery_partner_id", dto.riderId)
    .eq("delivery_payment_mode", "cash")
    .is("delivery_settled_at", null)
    .eq("status", "delivered")
    .select("id, delivery_collected_amount, total_amount");

  if (fbErr) throw fbErr;
  const settledAmount = ((settledRows || []) as Array<Record<string, unknown>>).reduce(
    (sum, r) => sum + (Number(r["delivery_collected_amount"]) || Number(r["total_amount"]) || 0),
    0
  );

  return jsonSuccess(
    c,
    {
      success: true,
      rider_id: dto.riderId,
      settled_orders_count: (settledRows || []).length,
      settled_amount: Math.round(settledAmount * 100) / 100,
      settled_at: nowIso,
    },
    { message: "Rider cash handover settled." }
  );
}

const postDeliveryRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Delivery"],
  summary: "Execute delivery action (accept_order, update_status, update_rider_location, collect_payment, settle_handover)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Delivery action completed", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postDeliveryRoute, handleDeliveryAction);
app.patch("/", handleDeliveryAction);

export default app;
