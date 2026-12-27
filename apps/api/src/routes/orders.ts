/**
 * /api/orders — Authoritative Order Creation, GST SAC 996331, Egra Distance Pricing,
 * Hold-Bill Cash vs Online/UPI Gate, settle_order_atomic + FY invoice_number,
 * Manager PIN Void/Amend & Non-PII Guest Live Tracking
 */

import crypto from "node:crypto";
import type { Context } from "hono";
import {
  calculateOrderBilling,
  computeDistanceDeliveryFee,
  DEFAULT_DELIVERY_PRICING,
  evaluateDistanceMinimumOrder,
  formatFyInvoiceNumber,
  HoldBillSettleSchema,
  isValidFulfillmentTransition,
  isValidPaymentTransition,
  isValidTicketTransition,
  parseNotesBillingMetadata,
  SAC_RESTAURANT_SERVICE,
  safeNum,
  type PaginationMeta,
} from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { checkAndTriggerLowStockAlerts, sendNewOrderOwnerAlert } from "../lib/alert-engine.js";
import { authenticateRequest, isStaffBackendRole, normalizeBackendRole } from "../lib/auth.js";
import { getDeliveryPricingAndMedia } from "../lib/delivery-pricing.js";
import {
  acquireIdempotencyLock,
  completeIdempotencyLock,
  hashIdempotencyPayload,
  releaseIdempotencyLock,
} from "../lib/idempotency.js";
import { getBaseMenuPriceMap } from "../lib/menu-catalog.js";
import { verifyStaffPinWithArgon2Fallback } from "../lib/password-hash.js";
import { checkRateLimitDistributed } from "../lib/rate-limit.js";
import { jsonError } from "../lib/responses.js";
import { isSandboxActive, supabase } from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";
import { loadLiveSiteCmsConfig } from "./cms.js";

const BILLING_SETTLE_ROLES = new Set(["owner", "admin", "manager", "cashier"]);
const VALID_DELIVERY_STATUSES = new Set([
  "assigned",
  "accepted",
  "picked_up",
  "out_for_delivery",
  "delivered",
]);

let sandboxInvoiceSeq = 0;

function generateOrderNumber(): number {
  return Math.floor(100000 + Math.random() * 900000);
}

function sanitizeOrderStatus(status: unknown): string {
  const s = String(status || "pending").toLowerCase().trim();
  const valid = ["pending", "confirmed", "preparing", "ready", "delivered", "cancelled", "hold"];
  if (valid.includes(s)) return s;
  if (s === "completed" || s === "closed" || s === "paid") return "delivered";
  if (s === "accepted") return "confirmed";
  return "pending";
}

function sanitizePaymentStatus(status: unknown): "paid" | "unpaid" | "refunded" | "failed" {
  const s = String(status || "unpaid").toLowerCase().trim();
  if (s === "paid" || s === "success" || s === "completed") return "paid";
  if (s === "refunded") return "refunded";
  if (s === "failed") return "failed";
  return "unpaid";
}

async function getAuthoritativeStoreTaxRates() {
  try {
    const { data } = await supabase
      .from("printer_settings")
      .select("cgst_rate, sgst_rate, gst_enabled, gstin, fssai")
      .limit(1);
    const row = Array.isArray(data) ? (data[0] as Record<string, unknown>) : null;
    if (row) {
      if (row["gst_enabled"] === false) {
        return {
          cgstRate: 0,
          sgstRate: 0,
          isInterstate: false,
          gstin: String(row["gstin"] || ""),
          fssai: String(row["fssai"] || ""),
        };
      }
      const cgst = Number(row["cgst_rate"]);
      const sgst = Number(row["sgst_rate"]);
      return {
        cgstRate: Number.isFinite(cgst) && cgst >= 0 && cgst <= 28 ? cgst : 2.5,
        sgstRate: Number.isFinite(sgst) && sgst >= 0 && sgst <= 28 ? sgst : 2.5,
        isInterstate: false,
        gstin: String(row["gstin"] || ""),
        fssai: String(row["fssai"] || ""),
      };
    }
  } catch {
    // Default
  }
  return { cgstRate: 2.5, sgstRate: 2.5, isInterstate: false, gstin: "", fssai: "" };
}

async function insertCustomerOrderNotification(
  order: Record<string, unknown>,
  prev: { prevStatus?: unknown; prevTicketStatus?: unknown; prevDeliveryStatus?: unknown } = {}
) {
  if (!order?.["id"]) return;
  const nextStatus = String(order["status"] || "").toLowerCase();
  const nextTicket = String(order["ticket_status"] || "").toUpperCase();
  const nextDelivery = String(order["delivery_status"] || "").toLowerCase();

  const statusChanged = nextStatus && nextStatus !== String(prev.prevStatus || "").toLowerCase();
  const ticketChanged = nextTicket && nextTicket !== String(prev.prevTicketStatus || "").toUpperCase();
  const deliveryChanged =
    nextDelivery && nextDelivery !== String(prev.prevDeliveryStatus || "").toLowerCase();

  if (!statusChanged && !ticketChanged && !deliveryChanged) return;

  const orderNum = String(order["order_number"] || String(order["id"]).slice(0, 6));
  let title = `Order #${orderNum} Updated`;
  let message = `Your order #${orderNum} status is now ${nextStatus || nextTicket}.`;
  let notifType = "order_status";

  if (deliveryChanged && nextDelivery) {
    if (nextDelivery === "assigned" || nextDelivery === "accepted") {
      title = `Rider Assigned — #${orderNum}`;
      message = `A delivery partner has been assigned to your order #${orderNum}.`;
    } else if (nextDelivery === "picked_up" || nextDelivery === "out_for_delivery") {
      title = `Out for Delivery — #${orderNum}`;
      message = `Your order #${orderNum} is on the way!`;
    } else if (nextDelivery === "delivered") {
      title = `Order Delivered — #${orderNum}`;
      message = `Your order #${orderNum} has been delivered. Enjoy your meal!`;
    }
  } else if (statusChanged) {
    switch (nextStatus) {
      case "confirmed":
        title = `Order Confirmed — #${orderNum}`;
        message = `Your order #${orderNum} has been confirmed by the restaurant.`;
        notifType = "order_confirmed";
        break;
      case "preparing":
        title = `Preparing Your Order — #${orderNum}`;
        message = `The kitchen is now preparing your order #${orderNum}.`;
        notifType = "order_preparing";
        break;
      case "ready":
        title = `Order Ready — #${orderNum}`;
        message = `Your order #${orderNum} is ready!`;
        notifType = "order_ready";
        break;
      case "delivered":
        title = `Order Completed — #${orderNum}`;
        message = `Your order #${orderNum} has been completed.`;
        notifType = "order_delivered";
        break;
      case "cancelled":
        title = `Order Cancelled — #${orderNum}`;
        message = `Your order #${orderNum} has been cancelled.`;
        notifType = "order_rejected";
        break;
    }
  } else if (ticketChanged && nextTicket === "CLOSED") {
    title = `Bill Settled — #${orderNum}`;
    message = `Your bill for order #${orderNum} has been settled. Thank you!`;
  }

  try {
    await supabase.from("notifications").insert([
      {
        id: crypto.randomUUID(),
        type: notifType,
        title,
        message,
        description: message,
        is_read: false,
        user_id: order["user_id"] || null,
        customer_phone: order["customer_phone"] || null,
        order_id: order["id"],
      },
    ]);
  } catch {
    // Non-blocking
  }
}

async function processOrderInventoryDeduction(order: Record<string, unknown>) {
  const items = Array.isArray(order["items"]) ? (order["items"] as Array<Record<string, unknown>>) : [];
  if (!order?.["id"] || items.length === 0) return;
  try {
    await supabase.rpc("deduct_order_inventory_atomic", {
      p_order_id: order["id"],
      p_order_number: Number(order["order_number"]) || 0,
      p_items: items,
    });
  } catch {
    // Non-blocking
  }
}

const app = createRouter();

const postOrderRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Orders"],
  summary: "Create order with server-authoritative pricing, GST SAC 996331 & Egra delivery pricing",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Idempotent replay", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
    201: { description: "Order created", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postOrderRoute, async (c) => {
  const authState = await authenticateRequest(c);
  const currentUser = authState.user;
  const userRole = authState.role || "anonymous";
  const isStaff = isStaffBackendRole(userRole);

  const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 30, keyPrefix: "order-create" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many order attempts. Please wait ${rl.resetInSeconds} seconds.`,
    });
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const idempotencyKey =
    String(
      c.req.header("x-idempotency-key") ||
        body["idempotency_key"] ||
        body["idempotencyKey"] ||
        ""
    ).trim() || null;
  const requestHash = idempotencyKey ? hashIdempotencyPayload(body) : null;

  if (idempotencyKey) {
    const lock = await acquireIdempotencyLock({
      key: idempotencyKey,
      route: "/api/orders",
      requestHash,
    });
    if (lock.status === "replay") {
      const replayBody = (lock.responseBody || {}) as Record<string, unknown>;
      return c.json(
        {
          ...replayBody,
          success: true,
          idempotent_replay: true,
        },
        200
      );
    }
    if (lock.status === "conflict") {
      return jsonError(c, {
        status: 409,
        code: lock.code,
        message: lock.message,
      });
    }
  }

  let idemCompleted = false;
  try {
    if (idempotencyKey) {
      try {
        const { data: existingOrders } = await supabase
          .from("orders")
          .select("*, items:order_items(*)")
          .eq("idempotency_key", idempotencyKey)
          .limit(1);

        if (Array.isArray(existingOrders) && existingOrders[0]) {
          const existing = existingOrders[0] as Record<string, unknown>;
          const replayData = {
            id: existing["id"],
            order_number: existing["order_number"],
            invoice_number: existing["invoice_number"] || null,
            sac_code: existing["sac_code"] || SAC_RESTAURANT_SERVICE,
            customer_name: existing["customer_name"],
            customer_phone: existing["customer_phone"],
            order_type: existing["order_type"],
            table_number: existing["table_number"],
            round_number: 1,
            total_amount: existing["total_amount"],
            items: existing["items"] || [],
            status: existing["status"],
            payment_status: existing["payment_status"],
            payment_method: existing["payment_method"],
            ticket_status: existing["ticket_status"],
            txn_ref: existing["txn_ref"] || null,
            idempotency_key: existing["idempotency_key"],
            created_at: existing["created_at"],
          };
          await completeIdempotencyLock({
            key: idempotencyKey,
            route: "/api/orders",
            statusCode: 200,
            responseBody: { success: true, idempotent_replay: true, data: replayData },
            requestHash,
          });
          idemCompleted = true;
          return c.json(
            {
              success: true,
              idempotent_replay: true,
              data: replayData,
            },
            200
          );
        }
      } catch {
        // Ignore
      }
    }

  const customerName = String(body["customerName"] ?? body["customer_name"] ?? "").trim();
  const customerPhone = String(body["customerPhone"] ?? body["customer_phone"] ?? "").trim();
  const items = Array.isArray(body["items"])
    ? (body["items"] as Array<Record<string, unknown>>)
    : [];
  const notes = String(body["notes"] || "");
  const latitude = body["latitude"] ?? null;
  const longitude = body["longitude"] ?? null;
  const landmark = body["landmark"] ? String(body["landmark"]) : null;
  const resolvedDeliveryNotes = (body["deliveryNotes"] ?? body["delivery_notes"] ?? null) as
    | string
    | null;
  const resolvedDeliveryAddress = (body["delivery_address"] ?? body["deliveryAddress"] ?? null) as
    | string
    | null;
  const cleanDeliveryAddress = resolvedDeliveryAddress
    ? String(resolvedDeliveryAddress).trim().slice(0, 400)
    : null;
  const locationVerifiedRaw = body["location_verified"] ?? body["locationVerified"];
  const orderTypeRaw = (body["orderType"] ?? body["order_type"] ?? null) as string | null;
  const tableNumberRaw = body["tableNumber"] ?? body["table_number"] ?? null;
  const tableZoneRaw = (body["tableZone"] ?? body["table_zone"] ?? null) as string | null;
  const paymentMethodRaw = body["paymentMethod"] ?? body["payment_method"] ?? "cod";
  const paymentStatusRaw = body["paymentStatus"] ?? body["payment_status"] ?? "unpaid";
  const txnRef = (body["txnRef"] ?? body["txn_ref"] ?? null) as string | null;

  const gpsTagMatch = notes.match(/\[GPS:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\]/i);
  const resolvedLat =
    latitude !== null && latitude !== undefined && Number.isFinite(Number(latitude))
      ? Number(latitude)
      : gpsTagMatch?.[1] && Number.isFinite(Number(gpsTagMatch[1]))
        ? Number(gpsTagMatch[1])
        : null;
  const resolvedLng =
    longitude !== null && longitude !== undefined && Number.isFinite(Number(longitude))
      ? Number(longitude)
      : gpsTagMatch?.[2] && Number.isFinite(Number(gpsTagMatch[2]))
        ? Number(gpsTagMatch[2])
        : null;
  const resolvedLocationVerified =
    locationVerifiedRaw !== undefined
      ? Boolean(locationVerifiedRaw)
      : resolvedLat !== null && resolvedLng !== null;

  if (items.length === 0) {
    return jsonError(c, {
      status: 400,
      code: "ITEMS_REQUIRED",
      message: "Order must contain at least one item.",
    });
  }

  const numTable = tableNumberRaw ? parseInt(String(tableNumberRaw), 10) : null;
  const cleanType = orderTypeRaw || (numTable ? "table" : "delivery");
  let finalCustomerName = customerName;
  let finalCustomerPhone = customerPhone;

  if (cleanType === "delivery") {
    if (!finalCustomerName || !finalCustomerPhone) {
      return jsonError(c, {
        status: 400,
        code: "CUSTOMER_INFO_REQUIRED",
        message: "Customer name and phone are required for delivery orders.",
      });
    }
  } else {
    if (!finalCustomerName) {
      finalCustomerName = cleanType === "table" ? `Table ${numTable || "Dine-in"}` : "Walk-in Guest";
    }
    if (!finalCustomerPhone) {
      finalCustomerPhone = "9999999999";
    }
  }

  const basePriceMap = await getBaseMenuPriceMap();
  const menuItemIds = items
    .map((it) =>
      it["menu_item_id"]
        ? Number(it["menu_item_id"])
        : it["id"] && !Number.isNaN(Number(it["id"])) && Number(it["id"]) < 9000
          ? Number(it["id"])
          : null
    )
    .filter((n): n is number => Boolean(n));

  const comboIds = items
    .map((it) => {
      if (it["combo_id"]) return Number(it["combo_id"]);
      if (
        typeof it["id"] === "string" &&
        (it["id"].startsWith("combo-") || it["id"].startsWith("custom_"))
      ) {
        const parsed = parseInt(it["id"].replace(/^(combo-|custom_)/, ""), 10);
        return !Number.isNaN(parsed) ? parsed : null;
      }
      return null;
    })
    .filter((n): n is number => Boolean(n));

  const menuItemsMap = new Map<number, { price: number; available: boolean }>();
  const overridesMap = new Map<number, { price: number; available: boolean }>();
  const combosMap = new Map<number, { price: number; available: boolean }>();

  if (menuItemIds.length > 0) {
    try {
      const { data: dbMenu } = await supabase
        .from("menu_items")
        .select("id, price, available")
        .in("id", menuItemIds);
      if (Array.isArray(dbMenu)) {
        for (const m of dbMenu) {
          menuItemsMap.set(Number(m.id), {
            price: Number(m.price),
            available: m.available !== false,
          });
        }
      }
    } catch {
      // Fallback
    }
    try {
      const { data: dbOverrides } = await supabase
        .from("menu_overrides")
        .select("id, price, available")
        .in("id", menuItemIds);
      if (Array.isArray(dbOverrides)) {
        for (const ov of dbOverrides) {
          overridesMap.set(Number(ov.id), {
            price: Number(ov.price),
            available: ov.available !== false,
          });
        }
      }
    } catch {
      // Fallback
    }
  }

  if (comboIds.length > 0) {
    try {
      const { data: dbCombos } = await supabase
        .from("combos")
        .select("id, price, available")
        .in("id", comboIds);
      if (Array.isArray(dbCombos)) {
        for (const cb of dbCombos) {
          combosMap.set(Number(cb.id), {
            price: Number(cb.price),
            available: cb.available !== false,
          });
        }
      }
    } catch {
      // Fallback
    }
  }

  const orderUuid = crypto.randomUUID();
  const orderNumber = generateOrderNumber();
  const cleanZone = tableZoneRaw || (numTable ? "indoor" : null);

  const orderItems: Array<{
    id: string;
    order_id: string;
    menu_item_id: number | null;
    item_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    gst_applicable?: boolean;
  }> = [];

  for (const item of items) {
    const rawQty = parseFloat(String(item["quantity"] ?? item["qty"] ?? ""));
    const qty =
      Number.isFinite(rawQty) && rawQty > 0
        ? Math.max(0.001, Math.round(rawQty * 1000) / 1000)
        : 1;
    let price = Math.max(0, Number(item["price"] || item["unit_price"]) || 0);
    const mId = item["menu_item_id"]
      ? Number(item["menu_item_id"])
      : item["id"] && !Number.isNaN(Number(item["id"])) && Number(item["id"]) < 9000
        ? Number(item["id"])
        : null;
    const cId = item["combo_id"]
      ? Number(item["combo_id"])
      : typeof item["id"] === "string" &&
          (item["id"].startsWith("combo-") || item["id"].startsWith("custom_"))
        ? parseInt(item["id"].replace(/^(combo-|custom_)/, ""), 10)
        : null;
    const itemName = String(item["name"] || item["item_name"] || "Item").slice(0, 100);

    if (mId && menuItemsMap.has(mId)) {
      const mi = menuItemsMap.get(mId)!;
      if (!mi.available) {
        return jsonError(c, {
          status: 400,
          code: "ITEM_UNAVAILABLE",
          message: `Item '${itemName}' is currently unavailable or sold out.`,
        });
      }
      price = mi.price;
    } else if (mId && overridesMap.has(mId)) {
      const ov = overridesMap.get(mId)!;
      if (!ov.available) {
        return jsonError(c, {
          status: 400,
          code: "ITEM_UNAVAILABLE",
          message: `Item '${itemName}' is currently unavailable or sold out.`,
        });
      }
      if (Number.isFinite(ov.price)) price = ov.price;
      else if (basePriceMap.has(mId)) price = basePriceMap.get(mId)!;
    } else if (mId && basePriceMap.has(mId)) {
      if (!isStaff || price <= 0) {
        price = basePriceMap.get(mId)!;
      }
    }

    if (cId && combosMap.has(cId)) {
      const cb = combosMap.get(cId)!;
      if (!cb.available) {
        return jsonError(c, {
          status: 400,
          code: "COMBO_UNAVAILABLE",
          message: `Combo deal '${itemName}' is currently unavailable.`,
        });
      }
      if (Number.isFinite(cb.price)) price = cb.price;
    }

    orderItems.push({
      id: crypto.randomUUID(),
      order_id: orderUuid,
      menu_item_id: mId,
      item_name: itemName,
      quantity: qty,
      unit_price: price,
      line_total: Math.round(qty * price * 100) / 100,
      gst_applicable: item["gst_applicable"] !== false,
    });
  }

  const parsedMeta = parseNotesBillingMetadata(notes);
  let verifiedCoupon = null;
  const couponCode = String(
    body["coupon_code"] || body["couponCode"] || parsedMeta.couponCode || ""
  )
    .trim()
    .toUpperCase();
  if (couponCode) {
    try {
      const { data: cData } = await supabase
        .from("coupons")
        .select("*")
        .eq("code", couponCode)
        .eq("active", true)
        .maybeSingle();
      if (
        cData &&
        (!cData.expiry_date || new Date(cData.expiry_date) > new Date()) &&
        (!cData.max_uses || (cData.used_count || 0) < cData.max_uses)
      ) {
        verifiedCoupon = cData;
      }
    } catch {
      // Ignore
    }
  }

  let computedDistanceKm: number | null = null;
  let computedLateNightFee = 0;
  let reqDeliveryFee = 0;
  let activeDeliveryPricing = DEFAULT_DELIVERY_PRICING;
  const authoritativeItemsSubtotal =
    Math.round(orderItems.reduce((s, i) => s + (Number(i.line_total) || 0), 0) * 100) / 100;

  if (cleanType === "delivery") {
    const explicitBodyFee = body["delivery_fee"] ?? body["deliveryFee"];
    const staffExplicitFee =
      isStaff &&
      ((explicitBodyFee !== undefined && explicitBodyFee !== null && explicitBodyFee !== "") ||
        Number(parsedMeta.deliveryFee) > 0);
    const parsedClientFee = safeNum(explicitBodyFee ?? parsedMeta.deliveryFee, 0);
    const rawClientDist = body["distance_km"] ?? body["distanceKm"];
    const hasCoords =
      resolvedLat !== null &&
      resolvedLng !== null &&
      Number.isFinite(resolvedLat) &&
      Number.isFinite(resolvedLng);
    const hasClientDist =
      rawClientDist !== undefined &&
      rawClientDist !== null &&
      rawClientDist !== "" &&
      Number.isFinite(Number(rawClientDist)) &&
      Number(rawClientDist) >= 0;

    if (hasCoords || hasClientDist) {
      try {
        const { deliveryPricing } = await getDeliveryPricingAndMedia(supabase);
        if (deliveryPricing) activeDeliveryPricing = deliveryPricing;
      } catch {
        // Default
      }

      const feeBreakdown = computeDistanceDeliveryFee({
        latitude: hasCoords ? resolvedLat : null,
        longitude: hasCoords ? resolvedLng : null,
        distanceKm: hasCoords ? null : Number(rawClientDist),
        subtotal: authoritativeItemsSubtotal,
        config: activeDeliveryPricing,
      });
      if (feeBreakdown.withinRange === false) {
        return jsonError(c, {
          status: 400,
          code: "DELIVERY_OUT_OF_RANGE",
          message: `Delivery is only available within ${feeBreakdown.maxDistanceKm} km of our restaurant (your location is ${feeBreakdown.distanceKm ?? feeBreakdown.rawDistanceKm} km away).`,
          details: {
            distanceKm: feeBreakdown.distanceKm,
            rawDistanceKm: feeBreakdown.rawDistanceKm,
            maxDistanceKm: feeBreakdown.maxDistanceKm,
          },
        });
      }
      computedDistanceKm = feeBreakdown.distanceKm;
      computedLateNightFee = feeBreakdown.lateNightFee;
      reqDeliveryFee = staffExplicitFee ? parsedClientFee : feeBreakdown.totalDeliveryFee;

      const rawDistKm = feeBreakdown.rawDistanceKm ?? feeBreakdown.distanceKm;
      if (rawDistKm !== null && rawDistKm > 5) {
        const minOrderCheck = evaluateDistanceMinimumOrder({
          distanceKm: rawDistKm,
          foodSubtotal: authoritativeItemsSubtotal,
          config: activeDeliveryPricing,
        });
        if (!minOrderCheck.allowed) {
          return jsonError(c, {
            status: 400,
            code: "MIN_ORDER_DISTANCE_NOT_MET",
            message: minOrderCheck.message,
            details: {
              distanceKm: minOrderCheck.distanceKm,
              requiredMin: minOrderCheck.requiredMin,
              currentSubtotal: minOrderCheck.foodSubtotal,
              shortfall: minOrderCheck.shortfall,
            },
          });
        }
      }
    } else {
      reqDeliveryFee = Math.max(0, parsedClientFee);
    }
  }

  const storeTax = await getAuthoritativeStoreTaxRates();
  const billing = calculateOrderBilling({
    items: orderItems,
    deliveryFee: reqDeliveryFee,
    coupon: verifiedCoupon,
    discountPct: verifiedCoupon
      ? verifiedCoupon.discount_pct
      : isStaff
        ? parsedMeta.discountPct
        : 0,
    discountAmt: isStaff && !verifiedCoupon ? parsedMeta.discountAmt : 0,
    cgstRate: isStaff ? (parsedMeta.cgstRate ?? storeTax.cgstRate) : storeTax.cgstRate,
    sgstRate: isStaff ? (parsedMeta.sgstRate ?? storeTax.sgstRate) : storeTax.sgstRate,
    isInterstate: isStaff ? parsedMeta.isInterstate : storeTax.isInterstate,
  });

  const serverCalculatedSubtotal = billing.subtotal;
  const serverCalculatedGrandTotal = billing.grandTotal;

  let cleanPayStatus: "paid" | "unpaid" | "refunded" | "failed" = "unpaid";
  if (isStaff) {
    cleanPayStatus = sanitizePaymentStatus(paymentStatusRaw);
  } else if (txnRef && String(txnRef).trim()) {
    const cleanRef = String(txnRef).trim();
    const { data: verPayment } = await supabase
      .from("verified_payments")
      .select("*")
      .eq("utr", cleanRef)
      .eq("status", "success")
      .limit(1);

    if (
      Array.isArray(verPayment) &&
      verPayment[0] &&
      (verPayment[0].amount >= serverCalculatedGrandTotal ||
        verPayment[0].amount >= serverCalculatedSubtotal)
    ) {
      if (!verPayment[0].order_id || verPayment[0].order_id === orderUuid) {
        cleanPayStatus = "paid";
      }
    }
  }

  const cleanPayMethod = paymentMethodRaw
    ? String(paymentMethodRaw).toLowerCase()
    : cleanPayStatus === "paid"
      ? "online"
      : "cash";

  let computedRound = 1;
  let isSubsequentRound = false;
  let activeParentOrder: Record<string, unknown> | null = null;

  if (numTable) {
    try {
      const { data: activeTickets } = await supabase
        .from("orders")
        .select("id, order_number, notes")
        .eq("table_number", numTable)
        .eq("order_type", "table")
        .in("ticket_status", ["OPEN", "HOLD"])
        .gte("created_at", new Date(Date.now() - 12 * 3600 * 1000).toISOString())
        .order("created_at", { ascending: true })
        .limit(1);

      if (Array.isArray(activeTickets) && activeTickets[0]) {
        activeParentOrder = activeTickets[0] as Record<string, unknown>;
        isSubsequentRound = true;

        const { data: sessionOrders } = await supabase
          .from("orders")
          .select("notes")
          .eq("table_number", numTable)
          .eq("order_type", "table")
          .gte("created_at", new Date(Date.now() - 12 * 3600 * 1000).toISOString());

        let maxRound = 1;
        for (const ord of (sessionOrders || []) as Array<Record<string, unknown>>) {
          const match = ord["notes"] ? String(ord["notes"]).match(/\[ROUND:\s*(\d+)\]/i) : null;
          if (match?.[1] && parseInt(match[1], 10) > maxRound) {
            maxRound = parseInt(match[1], 10);
          }
        }
        computedRound = maxRound + 1;
      }
    } catch {
      computedRound = 1;
    }
  }

  let rawNotes = notes.trim();
  if (numTable) {
    rawNotes = rawNotes.replace(/\[ROUND:\s*\d+\]/gi, "").trim();
    if (isSubsequentRound && activeParentOrder) {
      rawNotes = `[ROUND: ${computedRound}] [PARENT_ORDER_ID: ${String(activeParentOrder["id"])}] [TABLE: ${numTable}] ${rawNotes}`.trim();
    } else {
      rawNotes = `[ROUND: 1] [TABLE: ${numTable}] ${rawNotes}`.trim();
    }
  }

  const assignedOrderNumber =
    isSubsequentRound && activeParentOrder
      ? Number(activeParentOrder["order_number"])
      : orderNumber;

  const isHoldStatus = String(body["status"] || "").toLowerCase() === "hold" ||
    String(body["ticket_status"] || "").toUpperCase() === "HOLD";
  if (isHoldStatus && !rawNotes.includes("[HOLD_ORDER]")) {
    rawNotes = `${rawNotes} [HOLD_ORDER]`.trim();
  }
  const initialTicketStatus = isHoldStatus ? "HOLD" : cleanPayStatus === "paid" ? "CLOSED" : "OPEN";
  const initialInvoiceNumber =
    cleanPayStatus === "paid" && isSandboxActive()
      ? formatFyInvoiceNumber(++sandboxInvoiceSeq)
      : null;

  const cleanOrderItemsDb = orderItems.map(({ gst_applicable: _g, ...rest }) => rest);

  let autoAssignedPartnerId: string | null = null;
  if (cleanType === "delivery") {
    try {
      const cmsRes = await loadLiveSiteCmsConfig();
      if (cmsRes.config?.delivery_controls?.auto_assign_default_partner === true) {
        const { data: ssRows } = await supabase
          .from("store_settings")
          .select("default_delivery_partner_id")
          .limit(1);
        const defaultPartnerId =
          Array.isArray(ssRows) && ssRows[0]?.default_delivery_partner_id
            ? String(ssRows[0].default_delivery_partner_id)
            : null;
        if (defaultPartnerId) {
          const { data: riderRow } = await supabase
            .from("admin_users")
            .select("id, is_active")
            .eq("id", defaultPartnerId)
            .maybeSingle();
          if (riderRow && riderRow.is_active !== false) {
            autoAssignedPartnerId = defaultPartnerId;
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  const orderInsertPayload: Record<string, unknown> = {
    id: orderUuid,
    order_number: assignedOrderNumber,
    customer_name: finalCustomerName,
    customer_phone: finalCustomerPhone,
    total_amount: serverCalculatedGrandTotal,
    subtotal_amount: billing.subtotal,
    discount_pct: billing.discountPct,
    discount_amount: billing.discountAmt,
    taxable_amount: billing.taxableAmount,
    cgst_amount: billing.cgstAmt,
    sgst_amount: billing.sgstAmt,
    sac_code: SAC_RESTAURANT_SERVICE,
    ...(initialInvoiceNumber ? { invoice_number: initialInvoiceNumber } : {}),
    ...(storeTax.gstin ? { gstin: storeTax.gstin } : {}),
    ...(storeTax.fssai ? { fssai: storeTax.fssai } : {}),
    delivery_fee: billing.deliveryFee,
    distance_km: computedDistanceKm,
    late_night_fee: computedLateNightFee,
    packaging_fee: 0,
    round_off_amount: billing.roundOff,
    status: isHoldStatus ? "hold" : "pending",
    ticket_status: initialTicketStatus,
    notes: rawNotes || null,
    order_type: cleanType,
    table_number: numTable,
    table_zone: cleanZone,
    payment_status: cleanPayStatus,
    payment_method: cleanPayMethod,
    latitude: resolvedLat,
    longitude: resolvedLng,
    location_verified: resolvedLocationVerified,
    landmark: landmark ? landmark.slice(0, 100) : null,
    delivery_address: cleanDeliveryAddress,
    delivery_notes: resolvedDeliveryNotes ? String(resolvedDeliveryNotes).slice(0, 200) : null,
    txn_ref: txnRef || null,
    user_id: currentUser ? currentUser.id : null,
    settled_at: cleanPayStatus === "paid" ? new Date().toISOString() : null,
    consolidated_into_order_id:
      isSubsequentRound && activeParentOrder ? activeParentOrder["id"] : null,
    idempotency_key: idempotencyKey,
    ...(autoAssignedPartnerId
      ? {
          assigned_delivery_partner_id: autoAssignedPartnerId,
          delivery_status: "assigned",
          delivery_assigned_at: new Date().toISOString(),
        }
      : {}),
  };

  let initialInsert = await supabase.from("orders").insert([orderInsertPayload]).select();
  const fallbackOptionalCols = [
    "sac_code",
    "invoice_number",
    "gstin",
    "fssai",
    "idempotency_key",
    "distance_km",
    "late_night_fee",
    "delivery_address",
    "location_verified",
    "assigned_delivery_partner_id",
    "delivery_status",
    "delivery_assigned_at",
    "subtotal_amount",
    "discount_pct",
    "discount_amount",
    "taxable_amount",
    "cgst_amount",
    "sgst_amount",
    "packaging_fee",
    "round_off_amount",
    "consolidated_into_order_id",
    "settled_at",
    "ticket_status",
  ];
  for (let attempt = 0; attempt < 16 && initialInsert.error; attempt++) {
    const errCode = String(initialInsert.error.code || "");
    const errMsg = String(initialInsert.error.message || "");
    let mutated = false;

    // 1. Live DB orders_status_check may not include 'hold' yet — fall back to 'pending' while preserving ticket_status='HOLD' & [HOLD_ORDER]
    if (
      (errCode === "23514" || /orders_status_check|check constraint/i.test(errMsg)) &&
      /status/i.test(errMsg) &&
      orderInsertPayload["status"] === "hold"
    ) {
      orderInsertPayload["status"] = "pending";
      mutated = true;
    } else if (
      (errCode === "23514" || /check constraint/i.test(errMsg)) &&
      /payment_method/i.test(errMsg) &&
      orderInsertPayload["payment_method"] === "pay_later"
    ) {
      orderInsertPayload["payment_method"] = "cod";
      mutated = true;
    } else if (errCode === "PGRST204" || /schema cache|does not exist/i.test(errMsg)) {
      const colMatch =
        errMsg.match(/'([a-zA-Z0-9_]+)'\s+column/i) ||
        errMsg.match(/column\s+"?([a-zA-Z0-9_]+)"?/i);
      const missingCol = colMatch?.[1];
      if (missingCol && Object.prototype.hasOwnProperty.call(orderInsertPayload, missingCol)) {
        delete orderInsertPayload[missingCol];
        mutated = true;
      } else {
        for (const optCol of fallbackOptionalCols) {
          if (Object.prototype.hasOwnProperty.call(orderInsertPayload, optCol)) {
            delete orderInsertPayload[optCol];
            mutated = true;
          }
        }
      }
    }

    if (!mutated) break;
    initialInsert = await supabase.from("orders").insert([orderInsertPayload]).select();
  }
  if (initialInsert.error) {
    throw new Error(initialInsert.error.message);
  }

  const insertedRow = (Array.isArray(initialInsert.data) && initialInsert.data[0]
    ? initialInsert.data[0]
    : orderInsertPayload) as Record<string, unknown>;

  if (cleanOrderItemsDb.length > 0) {
    const { error: itemErr } = await supabase.from("order_items").insert(cleanOrderItemsDb);
    if (itemErr) {
      await supabase.from("orders").delete().eq("id", orderUuid);
      return jsonError(c, {
        status: 500,
        code: "ORDER_ITEMS_INSERT_FAILED",
        message: `Failed to insert order items: ${itemErr.message}. Order creation aborted.`,
      });
    }
  }

  if (cleanPayStatus === "paid" && txnRef) {
    try {
      await supabase
        .from("verified_payments")
        .update({ order_id: orderUuid })
        .eq("utr", String(txnRef).trim())
        .is("order_id", null);

      await supabase.from("payment_history").insert([
        {
          order_id: orderUuid,
          previous_status: "unpaid",
          new_status: "paid",
          change_reason: `Order created with verified transaction reference (${txnRef})`,
          changed_by: currentUser ? currentUser.id : "system_order_creation",
          created_at: new Date().toISOString(),
        },
      ]);
    } catch {
      // Non-blocking
    }
  }

  try {
    await supabase.from("notifications").insert([
      {
        id: crypto.randomUUID(),
        type: "order",
        title: numTable
          ? isSubsequentRound
            ? `🍽️ Table ${numTable} - Round ${computedRound}`
            : `🍽️ Table ${numTable} - New Order`
          : `🛒 New Order #${assignedOrderNumber}`,
        message: numTable
          ? `New Dine-In Order received for ₹${serverCalculatedGrandTotal} at Table ${numTable}`
          : `New Order #${assignedOrderNumber} from ${finalCustomerName}`,
        is_read: false,
        customer_phone: finalCustomerPhone,
        order_id: orderUuid,
      },
    ]);
  } catch {
    // Non-blocking
  }

  sendNewOrderOwnerAlert({
    ...orderInsertPayload,
    items: cleanOrderItemsDb,
    _createdByStaff: isStaff,
  }).catch(() => {});

    const createdResponse = {
      success: true,
      data: {
        id: orderUuid,
        order_number: assignedOrderNumber,
        invoice_number: insertedRow["invoice_number"] || initialInvoiceNumber,
        sac_code: SAC_RESTAURANT_SERVICE,
        customer_name: finalCustomerName,
        customer_phone: finalCustomerPhone,
        order_type: cleanType,
        table_number: numTable,
        round_number: computedRound,
        is_subsequent_round: computedRound > 1,
        total_amount: serverCalculatedGrandTotal,
        subtotal_amount: serverCalculatedSubtotal,
        cgst_amount: billing.cgstAmt,
        sgst_amount: billing.sgstAmt,
        delivery_fee: billing.deliveryFee,
        distance_km: computedDistanceKm,
        late_night_fee: computedLateNightFee,
        latitude: resolvedLat,
        longitude: resolvedLng,
        location_verified: resolvedLocationVerified,
        landmark: landmark ? landmark.slice(0, 100) : null,
        delivery_address: cleanDeliveryAddress,
        delivery_notes: resolvedDeliveryNotes ? String(resolvedDeliveryNotes).slice(0, 200) : null,
        assigned_delivery_partner_id: autoAssignedPartnerId,
        delivery_status: autoAssignedPartnerId ? "assigned" : null,
        user_id: currentUser ? currentUser.id : null,
        items: cleanOrderItemsDb,
        status: orderInsertPayload["status"],
        ticket_status: initialTicketStatus,
        payment_status: cleanPayStatus,
        payment_method: cleanPayMethod,
        txn_ref: txnRef || null,
      },
    };

    if (idempotencyKey) {
      await completeIdempotencyLock({
        key: idempotencyKey,
        route: "/api/orders",
        statusCode: 201,
        responseBody: createdResponse,
        requestHash,
      });
      idemCompleted = true;
    }

    return c.json(createdResponse, 201);
  } finally {
    if (idempotencyKey && !idemCompleted) {
      await releaseIdempotencyLock({ key: idempotencyKey, route: "/api/orders" });
    }
  }
});

const getOrdersRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Orders"],
  summary: "Guest live order tracking (?trackId=&phone=) or authenticated order listing",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Orders or guest track payload", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getOrdersRoute, async (c) => {
  const rawTrackId = String(c.req.query("trackId") || "").trim();
  const rawTrackPhone = String(c.req.query("phone") || "").trim();

  if (rawTrackId && rawTrackPhone) {
    const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 60, keyPrefix: "order-track" });
    if (!rl.allowed) {
      return jsonError(c, {
        status: 429,
        code: "RATE_LIMIT_EXCEEDED",
        message: `Too many tracking requests. Please wait ${rl.resetInSeconds} seconds.`,
      });
    }

    const cleanTrack = rawTrackId.replace(/^#/, "").trim();
    const isValidTrackUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      cleanTrack
    );
    const isNumericOrderNumber = /^\d{1,10}$/.test(cleanTrack);
    const cleanReqPhone = rawTrackPhone.replace(/\D/g, "").slice(-10);
    if ((!isValidTrackUuid && !isNumericOrderNumber) || !/^\d{10}$/.test(cleanReqPhone)) {
      return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
    }

    let trackQuery = supabase
      .from("orders")
      .select(
        "id, order_number, status, delivery_status, payment_status, ticket_status, order_type, accepted_at, updated_at, created_at, customer_phone"
      );
    trackQuery = isValidTrackUuid
      ? trackQuery.eq("id", cleanTrack)
      : trackQuery.eq("order_number", Number(cleanTrack)).order("created_at", { ascending: false });

    const fullTrackRes = await trackQuery.limit(1);

    const trackedOrder =
      Array.isArray(fullTrackRes.data) && fullTrackRes.data[0]
        ? (fullTrackRes.data[0] as Record<string, unknown>)
        : null;
    const orderPhone10 = trackedOrder
      ? String(trackedOrder["customer_phone"] || "").replace(/\D/g, "").slice(-10)
      : "";

    if (!trackedOrder || orderPhone10.length !== 10 || orderPhone10 !== cleanReqPhone) {
      return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
    }

    c.header("Cache-Control", "no-store");
    return c.json(
      {
        success: true,
        data: {
          id: trackedOrder["id"],
          order_number: trackedOrder["order_number"],
          status: trackedOrder["status"],
          delivery_status: trackedOrder["delivery_status"] ?? null,
          payment_status: trackedOrder["payment_status"] ?? null,
          ticket_status: trackedOrder["ticket_status"] ?? null,
          order_type: trackedOrder["order_type"] ?? null,
          accepted_at: trackedOrder["accepted_at"] ?? null,
          updated_at: trackedOrder["updated_at"] ?? null,
          created_at: trackedOrder["created_at"] ?? null,
        },
      },
      200
    );
  }

  const authState = await authenticateRequest(c);
  if (!authState.user) {
    return jsonError(c, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized. Authentication required to retrieve orders.",
    });
  }

  const userRole = authState.role || "customer";
  const isStaff = isStaffBackendRole(userRole);
  const status = c.req.query("status");
  const orderType = c.req.query("orderType");
  const tableNumber = c.req.query("tableNumber");
  const limit = c.req.query("limit");
  const pageSize = c.req.query("pageSize");
  const page = c.req.query("page");
  const offset = c.req.query("offset");
  const startFilter = c.req.query("startDate") || c.req.query("from");
  const endFilter = c.req.query("endDate") || c.req.query("to");

  let query = supabase.from("orders").select("*, items:order_items(*)", { count: "exact" });
  if (!isStaff) {
    query = query.eq("user_id", authState.user.id);
  } else {
    if (normalizeBackendRole(userRole) === "delivery" && authState.staffId) {
      query = query.eq("assigned_delivery_partner_id", authState.staffId);
    }
    if (status) {
      const s = String(status).toLowerCase().trim();
      if (s === "closed" || s === "settled") {
        query = query.or("status.in.(delivered,completed,closed,cancelled),payment_status.eq.paid");
      } else if (s === "hold") {
        query = query.or("status.eq.hold,ticket_status.eq.HOLD,notes.ilike.%[HOLD_ORDER]%");
      } else {
        query = query.eq("status", sanitizeOrderStatus(s));
      }
    }
    if (orderType) query = query.eq("order_type", orderType);
    if (tableNumber) query = query.eq("table_number", parseInt(tableNumber, 10));
  }

  if (startFilter) query = query.gte("created_at", startFilter);
  if (endFilter) query = query.lte("created_at", endFilter);
  query = query.order("created_at", { ascending: false });

  const parsedPage = Math.max(1, parseInt(page || "1", 10) || 1);
  const rawLimit = parseInt(pageSize || limit || "100", 10);
  const resolvedSize = Math.min(Math.max(1, Number.isNaN(rawLimit) ? 100 : rawLimit), 1000);
  const startOffset =
    offset !== undefined && !Number.isNaN(parseInt(offset, 10))
      ? parseInt(offset, 10)
      : (parsedPage - 1) * resolvedSize;

  query = query.range(startOffset, startOffset + resolvedSize - 1);
  const { data: orders, error: getErr, count } = await query;
  if (getErr) throw new Error(getErr.message);

  const list = orders || [];
  const total = typeof count === "number" ? count : list.length;
  const pagination: PaginationMeta = {
    page: parsedPage,
    limit: resolvedSize,
    offset: startOffset,
    total,
    hasMore: startOffset + list.length < total,
  };

  return c.json(
    {
      success: true,
      count: list.length,
      totalCount: total,
      page: parsedPage,
      pageSize: resolvedSize,
      pagination,
      data: list,
    },
    200
  );
});

async function handlePatchOrder(c: Context<AppEnv>) {
  const authState = await authenticateRequest(c);
  if (!authState.user) {
    return jsonError(c, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized. Staff authentication required to update orders.",
    });
  }

  const userRole = authState.role || "customer";
  if (!isStaffBackendRole(userRole)) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${userRole}' is not authorized to modify orders.`,
    });
  }

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = body["id"] as string | number | undefined;
  const order_number = body["order_number"] as string | number | undefined;
  const status = body["status"] as string | undefined;
  const payment_status = body["payment_status"] as string | undefined;
  const delivery_status = body["delivery_status"] as string | undefined;
  const notes = body["notes"] as string | undefined;
  const ticket_status = body["ticket_status"] as string | undefined;
  const patchAction = body["action"] as string | undefined;
  const rawReason = body["reason"] as string | undefined;
  const rawManagerPin = body["manager_pin"] as string | undefined;
  const updated_items = body["updated_items"];
  const updated_fields = body["updated_fields"];

  if (!id && !order_number) {
    return jsonError(c, {
      status: 400,
      code: "ORDER_ID_REQUIRED",
      message: "Order id or order_number is required for update.",
    });
  }

  const normalizedRole = normalizeBackendRole(userRole);
  const normalizedPatchAction = String(patchAction || "").toLowerCase().trim();
  const isVoidRequest =
    normalizedPatchAction === "void" ||
    String(payment_status || "").toLowerCase().trim() === "refunded";
  const isAmendRequest = normalizedPatchAction === "amend";

  let verifiedPinAuthorizer: Record<string, unknown> | null = null;
  if (isVoidRequest || isAmendRequest) {
    let authorizedForVoidAmend = ["owner", "manager", "admin"].includes(normalizedRole);

    if (!authorizedForVoidAmend && normalizedRole === "cashier") {
      const candidatePin = String(
        rawManagerPin || body["pin"] || body["override_pin"] || ""
      ).trim();
      if (candidatePin.length >= 4) {
        const pinVerification = await verifyStaffPinWithArgon2Fallback(supabase, candidatePin);
        if (pinVerification.verified && pinVerification.staff) {
          authorizedForVoidAmend = true;
          verifiedPinAuthorizer = pinVerification.staff;
        }
      }
    }

    if (!authorizedForVoidAmend) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${userRole}' is not authorized to ${isVoidRequest ? "void" : "amend"} closed financial invoices. Manager authorization or valid Manager PIN required.`,
      });
    }

    const cleanReason = String(rawReason || "").trim();
    if (cleanReason.length < 3) {
      return jsonError(c, {
        status: 400,
        code: "REASON_REQUIRED",
        message: `REASON_REQUIRED: A recorded reason (minimum 3 characters) is required to ${isVoidRequest ? "void" : "amend"} a closed financial invoice.`,
      });
    }

    if (isAmendRequest && (!Array.isArray(updated_items) || updated_items.length === 0)) {
      return jsonError(c, {
        status: 400,
        code: "ITEMS_REQUIRED",
        message:
          "ITEMS_REQUIRED: An amended invoice must contain at least one item. Use void_closed_order_atomic to void the entire invoice.",
      });
    }
  }

  const isUuidLookup = Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(String(id)));
  let checkQ = supabase
    .from("orders")
    .select(
      "id, order_number, payment_status, status, ticket_status, delivery_status, payment_method, invoice_number, sac_code, notes, delivery_fee, discount_pct, discount_amount, subtotal_amount, total_amount, idempotency_key, user_id, customer_name, customer_phone"
    );
  if (id) {
    checkQ = isUuidLookup ? checkQ.eq("id", id) : checkQ.eq("order_number", Number(id) || 0);
  } else {
    checkQ = checkQ.eq("order_number", Number(order_number) || 0);
  }
  if (!isUuidLookup && typeof checkQ.order === "function") {
    checkQ = checkQ.order("created_at", { ascending: false });
  }

  const { data: currentOrders } = await checkQ.limit(1);
  const currentOrder =
    Array.isArray(currentOrders) && currentOrders[0]
      ? (currentOrders[0] as Record<string, unknown>)
      : null;

  if (!currentOrder) {
    return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
  }

  const reqIdempotencyKey =
    String(
      c.req.header("x-idempotency-key") ||
        body["idempotency_key"] ||
        body["idempotencyKey"] ||
        ""
    ).trim() || null;

  if (isVoidRequest) {
    const cleanReason = String(rawReason || "").trim();
    const alreadyVoided =
      String(currentOrder["payment_status"] || "").toLowerCase() === "refunded" ||
      String(currentOrder["notes"] || "").includes("[VOIDED]");

    if (alreadyVoided) {
      if (
        reqIdempotencyKey &&
        String(currentOrder["idempotency_key"] || "") === reqIdempotencyKey
      ) {
        return c.json(
          {
            success: true,
            idempotent_replay: true,
            data: currentOrder,
            message: "Order already voided (idempotent replay)",
          },
          200
        );
      }
      return jsonError(c, {
        status: 409,
        code: "ORDER_ALREADY_VOIDED",
        message: `ORDER_ALREADY_VOIDED: Order #${String(currentOrder["order_number"])} has already been voided.`,
      });
    }

    const auditReason = verifiedPinAuthorizer
      ? `${cleanReason} [PIN_AUTH: ${String(verifiedPinAuthorizer["name"] || verifiedPinAuthorizer["id"])}]`
      : cleanReason;

    const { data: voidRes, error: voidErr } = await supabase.rpc("void_closed_order_atomic", {
      p_order_id: currentOrder["id"],
      p_reason: auditReason,
      p_idempotency_key: reqIdempotencyKey,
    });

    if (voidErr) {
      const msg = voidErr.message || "";
      if (msg.includes("ORDER_ALREADY_VOIDED")) {
        return jsonError(c, { status: 409, code: "ORDER_ALREADY_VOIDED", message: msg });
      }
      if (msg.includes("FORBIDDEN")) {
        return jsonError(c, { status: 403, code: "FORBIDDEN", message: msg });
      }
      return jsonError(c, { status: 400, code: "VOID_FAILED", message: msg });
    }

    return c.json(
      {
        success: true,
        idempotent_replay: Boolean(voidRes?.idempotent_replay),
        data: voidRes,
        message: voidRes?.message || "Invoice voided and recorded in financial audit log",
      },
      200
    );
  }

  if (isAmendRequest) {
    const cleanReason = String(rawReason || "").trim();
    const { data: amendRes, error: amendErr } = await supabase.rpc("amend_closed_order_atomic", {
      p_order_id: currentOrder["id"],
      p_updated_items: updated_items,
      p_updated_fields: updated_fields || {},
      p_reason: cleanReason,
      p_idempotency_key: reqIdempotencyKey,
    });

    if (amendErr) {
      const msg = amendErr.message || "";
      if (msg.includes("ORDER_ALREADY_VOIDED")) {
        return jsonError(c, { status: 409, code: "ORDER_ALREADY_VOIDED", message: msg });
      }
      if (msg.includes("FORBIDDEN")) {
        return jsonError(c, { status: 403, code: "FORBIDDEN", message: msg });
      }
      return jsonError(c, { status: 400, code: "AMEND_FAILED", message: msg });
    }

    return c.json(
      {
        success: true,
        idempotent_replay: Boolean(amendRes?.idempotent_replay),
        data: amendRes,
        message: amendRes?.message || "Closed invoice amended and recorded in financial audit log",
      },
      200
    );
  }

  if (!BILLING_SETTLE_ROLES.has(normalizedRole)) {
    const targetPay = payment_status ? sanitizePaymentStatus(payment_status) : "";
    const targetTicket = ticket_status ? String(ticket_status).toUpperCase().trim() : "";

    if (normalizedRole === "kitchen") {
      if (payment_status || ticket_status) {
        return jsonError(c, {
          status: 403,
          code: "FORBIDDEN",
          message: "Forbidden. Kitchen staff cannot alter payment or ticket billing status.",
        });
      }
      if (status && !["preparing", "ready", "delivered"].includes(sanitizeOrderStatus(status))) {
        return jsonError(c, {
          status: 403,
          code: "FORBIDDEN",
          message:
            "Forbidden. Kitchen staff can only transition orders to preparing, ready, or delivered.",
        });
      }
    } else if (
      normalizedRole === "data_user" ||
      ["paid", "refunded"].includes(targetPay) ||
      ["CLOSED", "PAID"].includes(targetTicket)
    ) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${normalizedRole}' is not authorized to mark orders paid or close bills.`,
      });
    }
  }

  if (payment_status && userRole !== "kitchen") {
    const targetPayStatus = sanitizePaymentStatus(payment_status);
    const currPayStatus = String(currentOrder["payment_status"] || "unpaid");
    if (!isValidPaymentTransition(currPayStatus, targetPayStatus)) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_PAYMENT_TRANSITION",
        message: `Invalid payment state transition from '${currPayStatus}' to '${targetPayStatus}'.`,
      });
    }
  }

  if (status) {
    const targetFulfillStatus = sanitizeOrderStatus(status);
    const currFulfillStatus = String(currentOrder["status"] || "pending");
    if (
      targetFulfillStatus === "cancelled" &&
      (currentOrder["payment_status"] === "paid" ||
        currentOrder["ticket_status"] === "CLOSED" ||
        currFulfillStatus === "delivered")
    ) {
      return jsonError(c, {
        status: 400,
        code: "CANNOT_CANCEL_SETTLED",
        message: `Cannot cancel Order #${String(currentOrder["order_number"])} because it is already paid or closed.`,
      });
    }
    if (!isValidFulfillmentTransition(currFulfillStatus, targetFulfillStatus, userRole)) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_FULFILLMENT_TRANSITION",
        message: `Invalid fulfillment state transition from '${currFulfillStatus}' to '${targetFulfillStatus}'.`,
      });
    }
  }

  if (ticket_status && userRole !== "kitchen") {
    const targetTicketStatus = String(ticket_status).toUpperCase().trim();
    const currTicketStatus = String(currentOrder["ticket_status"] || "OPEN").toUpperCase().trim();
    if (
      targetTicketStatus === "CANCELLED" &&
      (currentOrder["payment_status"] === "paid" ||
        currTicketStatus === "CLOSED" ||
        currentOrder["status"] === "delivered")
    ) {
      return jsonError(c, {
        status: 400,
        code: "CANNOT_CANCEL_SETTLED",
        message: `Cannot cancel Order #${String(currentOrder["order_number"])} because it is already paid or closed.`,
      });
    }
    if (!isValidTicketTransition(currTicketStatus, targetTicketStatus)) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_TICKET_TRANSITION",
        message: `Invalid ticket lifecycle state transition from '${currTicketStatus}' to '${targetTicketStatus}'.`,
      });
    }
  }

  // Mandatory Hold-Bill Cash vs Online/UPI Gate:
  // HOLD -> CLOSED/PAID MUST include payment_method in ['cash','upi','card','mixed'] AND payment_confirmed_by_cashier === true
  const currentIsHold =
    String(currentOrder["ticket_status"] || "").toUpperCase() === "HOLD" ||
    String(currentOrder["status"] || "").toLowerCase() === "hold" ||
    (String(currentOrder["payment_status"] || "").toLowerCase() !== "paid" &&
      String(currentOrder["notes"] || "").includes("[HOLD_ORDER]"));
  const targetTicketUpper = String(ticket_status || "").toUpperCase().trim();
  const targetPaySanitized = payment_status ? sanitizePaymentStatus(payment_status) : "";
  const isHoldSettlement =
    currentIsHold &&
    (targetTicketUpper === "CLOSED" ||
      targetTicketUpper === "PAID" ||
      targetPaySanitized === "paid");

  if (isHoldSettlement) {
    const rawMethodNorm =
      String(body["payment_method"] || "").toLowerCase().trim() === "online"
        ? "upi"
        : String(body["payment_method"] || "").toLowerCase().trim();
    const holdGate = HoldBillSettleSchema.safeParse({
      payment_method: rawMethodNorm,
      payment_confirmed_by_cashier: body["payment_confirmed_by_cashier"],
      txn_ref: body["txn_ref"],
      notes: body["notes"],
      idempotency_key: reqIdempotencyKey,
    });
    if (!holdGate.success) {
      return jsonError(c, {
        status: 400,
        code: "PAYMENT_CONFIRMATION_REQUIRED",
        message:
          "Cashier must explicitly select payment_method (cash, upi, card, or mixed) and set payment_confirmed_by_cashier: true to settle a held order.",
      });
    }
  }

  const isSettling =
    (targetTicketUpper === "CLOSED" ||
      targetTicketUpper === "PAID" ||
      targetPaySanitized === "paid") &&
    (status === "delivered" ||
      currentOrder["status"] === "delivered" ||
      targetTicketUpper === "CLOSED" ||
      targetTicketUpper === "PAID");

  if (isSettling) {
    if (currentOrder["status"] === "cancelled" || currentOrder["ticket_status"] === "CANCELLED") {
      return jsonError(c, {
        status: 400,
        code: "ORDER_CANCELLED",
        message: `Order #${String(currentOrder["order_number"])} is cancelled and cannot be settled.`,
      });
    }

    if (currentOrder["ticket_status"] === "CLOSED" && currentOrder["payment_status"] === "paid") {
      if (reqIdempotencyKey && currentOrder["idempotency_key"] === reqIdempotencyKey) {
        return c.json(
          {
            success: true,
            idempotent_replay: true,
            message: "Order already settled",
            data: currentOrder,
          },
          200
        );
      }
      return jsonError(c, {
        status: 409,
        code: "ORDER_ALREADY_SETTLED",
        message: `Order #${String(currentOrder["order_number"])} has already been settled and closed by another cashier.`,
      });
    }
  }

  let recomputedTotalsPatch: Record<string, unknown> | null = null;
  const rawPatchedItems = Array.isArray(body["items"])
    ? (body["items"] as Array<Record<string, unknown>>)
    : null;

  if (rawPatchedItems && rawPatchedItems.length > 0) {
    const currTicketUpper = String(currentOrder["ticket_status"] || "OPEN").toUpperCase().trim();
    const currPayLower = String(currentOrder["payment_status"] || "unpaid").toLowerCase().trim();
    const currStatusLower = String(currentOrder["status"] || "pending").toLowerCase().trim();
    const canEditActiveItems =
      ["HOLD", "OPEN"].includes(currTicketUpper) &&
      currPayLower !== "paid" &&
      currStatusLower !== "cancelled";

    if (!canEditActiveItems) {
      return jsonError(c, {
        status: 400,
        code: "ORDER_NOT_EDITABLE",
        message: "Items can only be edited on active OPEN or HOLD orders.",
      });
    }

    const basePriceMap = await getBaseMenuPriceMap();
    const menuItemIds = rawPatchedItems
      .map((it) =>
        it["menu_item_id"]
          ? Number(it["menu_item_id"])
          : it["id"] && !Number.isNaN(Number(it["id"])) && Number(it["id"]) < 9000
            ? Number(it["id"])
            : null
      )
      .filter((n): n is number => Boolean(n));

    const comboIds = rawPatchedItems
      .map((it) => {
        if (it["combo_id"]) return Number(it["combo_id"]);
        if (
          typeof it["id"] === "string" &&
          (it["id"].startsWith("combo-") || it["id"].startsWith("custom_"))
        ) {
          const parsed = parseInt(it["id"].replace(/^(combo-|custom_)/, ""), 10);
          return !Number.isNaN(parsed) ? parsed : null;
        }
        return null;
      })
      .filter((n): n is number => Boolean(n));

    const menuItemsMap = new Map<number, { price: number; available: boolean }>();
    const overridesMap = new Map<number, { price: number; available: boolean }>();
    const combosMap = new Map<number, { price: number; available: boolean }>();

    if (menuItemIds.length > 0) {
      try {
        const { data: dbMenu } = await supabase
          .from("menu_items")
          .select("id, price, available")
          .in("id", menuItemIds);
        if (Array.isArray(dbMenu)) {
          for (const m of dbMenu) {
            menuItemsMap.set(Number(m.id), {
              price: Number(m.price),
              available: m.available !== false,
            });
          }
        }
      } catch {
        // Fallback
      }
      try {
        const { data: dbOverrides } = await supabase
          .from("menu_overrides")
          .select("id, price, available")
          .in("id", menuItemIds);
        if (Array.isArray(dbOverrides)) {
          for (const ov of dbOverrides) {
            overridesMap.set(Number(ov.id), {
              price: Number(ov.price),
              available: ov.available !== false,
            });
          }
        }
      } catch {
        // Fallback
      }
    }

    if (comboIds.length > 0) {
      try {
        const { data: dbCombos } = await supabase
          .from("combos")
          .select("id, price, available")
          .in("id", comboIds);
        if (Array.isArray(dbCombos)) {
          for (const cb of dbCombos) {
            combosMap.set(Number(cb.id), {
              price: Number(cb.price),
              available: cb.available !== false,
            });
          }
        }
      } catch {
        // Fallback
      }
    }

    const patchedOrderItems: Array<{
      id: string;
      order_id: unknown;
      menu_item_id: number | null;
      item_name: string;
      quantity: number;
      unit_price: number;
      line_total: number;
      gst_applicable: boolean;
    }> = [];

    for (const item of rawPatchedItems) {
      const rawQty = parseFloat(String(item["quantity"] ?? item["qty"] ?? ""));
      const qty =
        Number.isFinite(rawQty) && rawQty > 0
          ? Math.max(0.001, Math.round(rawQty * 1000) / 1000)
          : 1;
      let price = Math.max(0, Number(item["price"] || item["unit_price"]) || 0);
      const mId = item["menu_item_id"]
        ? Number(item["menu_item_id"])
        : item["id"] && !Number.isNaN(Number(item["id"])) && Number(item["id"]) < 9000
          ? Number(item["id"])
          : null;
      const cId = item["combo_id"]
        ? Number(item["combo_id"])
        : typeof item["id"] === "string" &&
            (item["id"].startsWith("combo-") || item["id"].startsWith("custom_"))
          ? parseInt(item["id"].replace(/^(combo-|custom_)/, ""), 10)
          : null;
      const itemName = String(item["name"] || item["item_name"] || "Item").slice(0, 100);

      if (mId && menuItemsMap.has(mId)) {
        const mi = menuItemsMap.get(mId)!;
        if (!mi.available) {
          return jsonError(c, {
            status: 400,
            code: "ITEM_UNAVAILABLE",
            message: `Item '${itemName}' is currently unavailable or sold out.`,
          });
        }
        price = mi.price;
      } else if (mId && overridesMap.has(mId)) {
        const ov = overridesMap.get(mId)!;
        if (!ov.available) {
          return jsonError(c, {
            status: 400,
            code: "ITEM_UNAVAILABLE",
            message: `Item '${itemName}' is currently unavailable or sold out.`,
          });
        }
        if (Number.isFinite(ov.price)) price = ov.price;
        else if (basePriceMap.has(mId)) price = basePriceMap.get(mId)!;
      } else if (mId && basePriceMap.has(mId) && price <= 0) {
        price = basePriceMap.get(mId)!;
      }

      if (cId && combosMap.has(cId)) {
        const cb = combosMap.get(cId)!;
        if (!cb.available) {
          return jsonError(c, {
            status: 400,
            code: "COMBO_UNAVAILABLE",
            message: `Combo deal '${itemName}' is currently unavailable.`,
          });
        }
        if (Number.isFinite(cb.price)) price = cb.price;
      }

      patchedOrderItems.push({
        id: crypto.randomUUID(),
        order_id: currentOrder["id"],
        menu_item_id: mId,
        item_name: itemName,
        quantity: qty,
        unit_price: price,
        line_total: Math.round(qty * price * 100) / 100,
        gst_applicable: item["gst_applicable"] !== false,
      });
    }

    const effectiveNotes = notes !== undefined ? notes : currentOrder["notes"];
    const parsedMeta = parseNotesBillingMetadata(effectiveNotes);
    const hasExplicitDiscPct =
      body["discount_pct"] !== undefined && Number.isFinite(Number(body["discount_pct"]));
    const hasExplicitDiscAmt =
      body["discount_amount"] !== undefined && Number.isFinite(Number(body["discount_amount"]));
    const reqDiscountPct = hasExplicitDiscPct
      ? Math.max(0, Math.min(100, Number(body["discount_pct"])))
      : parsedMeta.discountPct || Number(currentOrder["discount_pct"] || 0) || 0;
    const reqDiscountAmt = hasExplicitDiscAmt
      ? Math.max(0, Number(body["discount_amount"]))
      : hasExplicitDiscPct
        ? 0
        : parsedMeta.discountAmt || 0;
    const storeTax = await getAuthoritativeStoreTaxRates();
    const orderDeliveryFee =
      Number(currentOrder["delivery_fee"] || 0) || parsedMeta.deliveryFee || 0;

    const patchedBilling = calculateOrderBilling({
      items: patchedOrderItems,
      deliveryFee: orderDeliveryFee,
      discountPct: reqDiscountPct,
      discountAmt: reqDiscountAmt,
      cgstRate: parsedMeta.cgstRate ?? storeTax.cgstRate,
      sgstRate: parsedMeta.sgstRate ?? storeTax.sgstRate,
      isInterstate: parsedMeta.isInterstate ?? storeTax.isInterstate,
    });

    const cleanPatchedItems = patchedOrderItems.map(({ gst_applicable: _g, ...rest }) => rest);
    const { error: delItemsErr } = await supabase
      .from("order_items")
      .delete()
      .eq("order_id", currentOrder["id"]);
    if (delItemsErr) {
      return jsonError(c, {
        status: 500,
        code: "ORDER_ITEMS_UPDATE_FAILED",
        message: `Failed to replace order items: ${delItemsErr.message}`,
      });
    }
    const { error: insItemsErr } = await supabase.from("order_items").insert(cleanPatchedItems);
    if (insItemsErr) {
      return jsonError(c, {
        status: 500,
        code: "ORDER_ITEMS_UPDATE_FAILED",
        message: `Failed to insert updated order items: ${insItemsErr.message}`,
      });
    }

    recomputedTotalsPatch = {
      subtotal_amount: patchedBilling.subtotal,
      taxable_amount: patchedBilling.taxableAmount,
      cgst_amount: patchedBilling.cgstAmt,
      sgst_amount: patchedBilling.sgstAmt,
      discount_pct: patchedBilling.discountPct,
      discount_amount: patchedBilling.discountAmt,
      round_off_amount: patchedBilling.roundOff,
      total_amount: patchedBilling.grandTotal,
    };

    if (isSettling) {
      const { error: totalsUpdErr } = await supabase
        .from("orders")
        .update({
          ...recomputedTotalsPatch,
          updated_at: new Date().toISOString(),
        })
        .eq("id", currentOrder["id"]);
      if (totalsUpdErr) {
        return jsonError(c, {
          status: 500,
          code: "ORDER_TOTALS_UPDATE_FAILED",
          message: `Failed to update order totals before settlement: ${totalsUpdErr.message}`,
        });
      }
    }
  }

  if (isSettling) {

    const rawSettleMethod = String(
      body["payment_method"] || currentOrder["payment_method"] || "cash"
    )
      .toLowerCase()
      .trim();
    const effectiveSettleMethod = rawSettleMethod === "online" ? "upi" : rawSettleMethod;

    const { data: settleRes, error: settleErr } = await supabase.rpc("settle_order_atomic", {
      p_order_id: currentOrder["id"],
      p_payment_method: effectiveSettleMethod,
      p_notes: notes || currentOrder["notes"] || null,
      p_idempotency_key: reqIdempotencyKey,
    });

    if (!settleErr && settleRes && settleRes.success) {
      const { data: refreshed } = await supabase
        .from("orders")
        .select("*, items:order_items(*)")
        .eq("id", currentOrder["id"])
        .limit(1);

      const settledRecord = (
        Array.isArray(refreshed) && refreshed[0] ? refreshed[0] : currentOrder
      ) as Record<string, unknown>;
      if (!settledRecord["invoice_number"] && settleRes.invoice_number) {
        settledRecord["invoice_number"] = settleRes.invoice_number;
      }
      if (!settledRecord["sac_code"]) {
        settledRecord["sac_code"] = settleRes.sac_code || SAC_RESTAURANT_SERVICE;
      }

      await insertCustomerOrderNotification(settledRecord, {
        prevStatus: currentOrder["status"],
        prevTicketStatus: currentOrder["ticket_status"],
        prevDeliveryStatus: currentOrder["delivery_status"],
      });

      const settledItemNames = Array.isArray(settledRecord["items"])
        ? (settledRecord["items"] as Array<Record<string, unknown>>)
            .map((it) => String(it["item_name"] || it["name"] || ""))
            .filter(Boolean)
        : [];
      if (settledItemNames.length > 0) {
        checkAndTriggerLowStockAlerts(settledItemNames, {
          triggerSource: `Order #${String(settledRecord["order_number"] || settledRecord["id"])} settlement`,
        }).catch(() => {});
      }

      return c.json(
        {
          success: true,
          idempotent_replay: Boolean(settleRes.idempotent_replay),
          data: settledRecord,
          message: "Order settled and closed successfully",
        },
        200
      );
    }

    if (settleErr) {
      const errMsg = settleErr.message || "";
      if (errMsg.includes("ORDER_ALREADY_SETTLED")) {
        return jsonError(c, {
          status: 409,
          code: "ORDER_ALREADY_SETTLED",
          message: `Order #${String(currentOrder["order_number"])} has already been settled and closed by another cashier.`,
        });
      }
      if (errMsg.includes("ORDER_CANCELLED")) {
        return jsonError(c, { status: 400, code: "ORDER_CANCELLED", message: errMsg });
      }
      if (errMsg.includes("FORBIDDEN")) {
        return jsonError(c, { status: 403, code: "FORBIDDEN", message: errMsg });
      }
      if (errMsg.includes("ORDER_NOT_FOUND")) {
        return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: errMsg });
      }
      return jsonError(c, {
        status: 500,
        code: "SETTLEMENT_FAILED",
        message: errMsg || "Atomic settlement RPC failed.",
      });
    }

    return jsonError(c, {
      status: 400,
      code: String(settleRes?.code || "SETTLEMENT_FAILED"),
      message: String(settleRes?.error || "Atomic settlement was rejected."),
    });
  }

  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
    ...(recomputedTotalsPatch || {}),
  };
  if (status) {
    updatePayload["status"] = sanitizeOrderStatus(status);
    if (updatePayload["status"] === "confirmed" && currentOrder["status"] !== "confirmed") {
      updatePayload["accepted_at"] = new Date().toISOString();
    }
    if (updatePayload["status"] === "cancelled") {
      updatePayload["ticket_status"] = "CANCELLED";
    }
  }
  if (payment_status && userRole !== "kitchen") {
    updatePayload["payment_status"] = sanitizePaymentStatus(payment_status);
  }
  if (body["payment_method"] && userRole !== "kitchen") {
    const pm = String(body["payment_method"]).toLowerCase().trim();
    if (["cash", "upi", "card", "pay_later", "mixed"].includes(pm)) {
      updatePayload["payment_method"] = pm;
    }
  }
  if (body["payment_confirmed_by_cashier"] === true && userRole !== "kitchen") {
    updatePayload["payment_confirmed_by_cashier"] = true;
  }
  if (body["txn_ref"]) {
    updatePayload["txn_ref"] = String(body["txn_ref"]).trim();
  }
  if (notes !== undefined) updatePayload["notes"] = notes;
  if (
    (updatePayload["status"] === "hold" || targetTicketUpper === "HOLD") &&
    !String(updatePayload["notes"] ?? currentOrder["notes"] ?? "").includes("[HOLD_ORDER]")
  ) {
    updatePayload["notes"] = `${String(updatePayload["notes"] ?? currentOrder["notes"] ?? "").trim()} [HOLD_ORDER]`.trim();
  }
  if (body["table_number"] !== undefined && userRole !== "kitchen") {
    const parsedTbl = body["table_number"] === null || body["table_number"] === ""
      ? null
      : parseInt(String(body["table_number"]), 10);
    if (parsedTbl === null || (Number.isInteger(parsedTbl) && parsedTbl >= 1 && parsedTbl <= 19)) {
      updatePayload["table_number"] = parsedTbl;
    }
  }
  if (ticket_status && userRole !== "kitchen") {
    updatePayload["ticket_status"] = targetTicketUpper;
    if (targetTicketUpper === "BILLED" && !currentOrder["invoice_number"]) {
      if (isSandboxActive()) {
        updatePayload["invoice_number"] = formatFyInvoiceNumber(++sandboxInvoiceSeq);
      }
      updatePayload["sac_code"] = SAC_RESTAURANT_SERVICE;
    }
    if (targetTicketUpper === "CANCELLED") {
      updatePayload["status"] = "cancelled";
    }
  }
  if (delivery_status) {
    const cleanDelStatus = String(delivery_status).toLowerCase().trim();
    if (VALID_DELIVERY_STATUSES.has(cleanDelStatus)) {
      updatePayload["delivery_status"] = cleanDelStatus;
    }
  }
  if (reqIdempotencyKey) updatePayload["idempotency_key"] = reqIdempotencyKey;

  const runOrderPatch = async () => {
    let q = supabase.from("orders").update(updatePayload);
    if (id) {
      q = isUuidLookup ? q.eq("id", id) : q.eq("order_number", Number(id) || 0);
    } else {
      q = q.eq("order_number", Number(order_number) || 0);
    }
    return q.select("*, items:order_items(*)");
  };

  let patchRes = await runOrderPatch();
  for (let attempt = 0; attempt < 12 && patchRes.error; attempt++) {
    const errCode = String(patchRes.error.code || "");
    const errMsg = String(patchRes.error.message || "");
    let mutated = false;

    if (
      (errCode === "23514" || /orders_status_check|check constraint/i.test(errMsg)) &&
      /status/i.test(errMsg) &&
      updatePayload["status"] === "hold"
    ) {
      updatePayload["status"] =
        String(currentOrder["status"] || "pending").toLowerCase() === "hold"
          ? "pending"
          : String(currentOrder["status"] || "pending").toLowerCase();
      mutated = true;
    } else if (errCode === "PGRST204" || /schema cache|does not exist/i.test(errMsg)) {
      const colMatch =
        errMsg.match(/'([a-zA-Z0-9_]+)'\s+column/i) ||
        errMsg.match(/column\s+"?([a-zA-Z0-9_]+)"?/i);
      const missingCol = colMatch?.[1];
      if (missingCol && Object.prototype.hasOwnProperty.call(updatePayload, missingCol)) {
        delete updatePayload[missingCol];
        mutated = true;
      }
    }

    if (!mutated) break;
    patchRes = await runOrderPatch();
  }

  const { data: updated, error: updErr } = patchRes;

  if (updErr) {
    return jsonError(c, {
      status: 500,
      code: "ORDER_UPDATE_FAILED",
      message: updErr.message || "Failed to update order.",
    });
  }

  if (!Array.isArray(updated) || !updated[0]) {
    return jsonError(c, {
      status: 404,
      code: "ORDER_NOT_FOUND",
      message: "Order not found or update failed.",
    });
  }

  const updatedOrder = updated[0] as Record<string, unknown>;
  await insertCustomerOrderNotification(updatedOrder, {
    prevStatus: currentOrder["status"],
    prevTicketStatus: currentOrder["ticket_status"],
    prevDeliveryStatus: currentOrder["delivery_status"],
  });

  if (updatedOrder["status"] === "delivered" || updatedOrder["status"] === "confirmed") {
    await processOrderInventoryDeduction(updatedOrder);
  }

  return c.json({ success: true, data: updatedOrder }, 200);
}

const patchOrderRoute = createRoute({
  method: "patch",
  path: "/",
  tags: ["Orders"],
  summary: "Update, settle (Hold Cash/Online gate), void, or amend order",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Order updated", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(patchOrderRoute, handlePatchOrder);
app.put("/", handlePatchOrder);

const deleteOrderRoute = createRoute({
  method: "delete",
  path: "/",
  tags: ["Orders"],
  summary: "Auditable void / cancellation for orders (Owner/Admin/Manager only)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Order voided or cancelled", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(deleteOrderRoute, async (c) => {
  const authState = await authenticateRequest(c);
  if (!authState.user) {
    return jsonError(c, {
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized. Staff credentials required to delete orders.",
    });
  }

  const userRole = normalizeBackendRole(authState.role);
  if (!["owner", "manager", "admin"].includes(userRole)) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${userRole}' lacks permission to delete or void orders. Manager authorization required.`,
    });
  }

  const bodyData = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const targetId = bodyData["id"] || c.req.query("id");
  const targetNum = bodyData["order_number"] || c.req.query("order_number");
  const cleanReason = String(bodyData["reason"] || c.req.query("reason") || "").trim();
  const idempotencyKey =
    String(
      c.req.header("x-idempotency-key") ||
        bodyData["idempotency_key"] ||
        bodyData["idempotencyKey"] ||
        ""
    ).trim() || null;

  if (!targetId && !targetNum) {
    return jsonError(c, {
      status: 400,
      code: "ORDER_ID_REQUIRED",
      message: "Order id or order_number is required for deletion.",
    });
  }

  if (cleanReason.length < 3) {
    return jsonError(c, {
      status: 400,
      code: "REASON_REQUIRED",
      message:
        "REASON_REQUIRED: A recorded reason (minimum 3 characters) is required to void an order.",
    });
  }

  const isDelUuid = Boolean(targetId && /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(String(targetId)));
  let lookupQ = supabase
    .from("orders")
    .select("id, order_number, status, payment_status, ticket_status, notes, idempotency_key");
  if (targetId) {
    lookupQ = isDelUuid
      ? lookupQ.eq("id", targetId)
      : lookupQ.eq("order_number", Number(targetId) || 0);
  } else {
    lookupQ = lookupQ.eq("order_number", Number(targetNum) || 0);
  }
  if (!isDelUuid && typeof lookupQ.order === "function") {
    lookupQ = lookupQ.order("created_at", { ascending: false });
  }

  const { data: existingRows } = await lookupQ.limit(1);
  const existingOrder =
    Array.isArray(existingRows) && existingRows[0]
      ? (existingRows[0] as Record<string, unknown>)
      : null;
  if (!existingOrder) {
    return jsonError(c, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
  }

  const isFinancialInvoice =
    String(existingOrder["ticket_status"] || "").toUpperCase() === "CLOSED" ||
    ["paid", "refunded"].includes(String(existingOrder["payment_status"] || "").toLowerCase()) ||
    String(existingOrder["status"] || "").toLowerCase() === "delivered" ||
    String(existingOrder["notes"] || "").includes("[VOIDED]");

  if (isFinancialInvoice) {
    const { data: voidRes, error: voidErr } = await supabase.rpc("void_closed_order_atomic", {
      p_order_id: existingOrder["id"],
      p_reason: cleanReason,
      p_idempotency_key: idempotencyKey,
    });
    if (voidErr) {
      const msg = voidErr.message || "";
      if (msg.includes("ORDER_ALREADY_VOIDED")) {
        return jsonError(c, { status: 409, code: "ORDER_ALREADY_VOIDED", message: msg });
      }
      return jsonError(c, { status: 400, code: "VOID_FAILED", message: msg });
    }
    return c.json(
      {
        success: true,
        voided: true,
        idempotent_replay: Boolean(voidRes?.idempotent_replay),
        message:
          voidRes?.message ||
          "Closed financial invoice voided and recorded in audit log (original invoice preserved)",
        data: voidRes,
      },
      200
    );
  }

  const { data, error } = await supabase
    .from("orders")
    .update({
      status: "cancelled",
      ticket_status: "CANCELLED",
      notes: `${String(existingOrder["notes"] || "")} [CANCEL_REASON: ${cleanReason}]`.trim(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", existingOrder["id"])
    .select();
  if (error) throw error;

  return c.json(
    {
      success: true,
      message: "Order cancelled with recorded reason",
      data: Array.isArray(data) ? data[0] : null,
    },
    200
  );
});

export default app;
