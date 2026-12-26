/**
 * /api/create-order — Authoritative Razorpay Order Creation (INR Only)
 */

import Razorpay from "razorpay";
import {
  calculateOrderBilling,
  computeDistanceDeliveryFee,
  DEFAULT_DELIVERY_PRICING,
  evaluateDistanceMinimumOrder,
  safeNum,
} from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { getCircuitBreaker } from "../lib/circuit-breaker.js";
import { getDeliveryPricingAndMedia } from "../lib/delivery-pricing.js";
import {
  acquireIdempotencyLock,
  completeIdempotencyLock,
  hashIdempotencyPayload,
  releaseIdempotencyLock,
} from "../lib/idempotency.js";
import { getBaseMenuPriceMap } from "../lib/menu-catalog.js";
import { checkRateLimitDistributed } from "../lib/rate-limit.js";
import { jsonError } from "../lib/responses.js";
import { supabase } from "../lib/supabase.js";

function getKeyId(): string {
  return (process.env["RAZORPAY_KEY_ID"] || process.env["VITE_RAZORPAY_KEY_ID"] || "").trim();
}

function getKeySecret(): string {
  return (process.env["RAZORPAY_KEY_SECRET"] || "").trim();
}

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

const app = createRouter();

const createOrderRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Payments"],
  summary: "Create Razorpay payment order with authoritative total & Egra distance rules",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Razorpay order created", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(createOrderRoute, async (c) => {
  const rl = await checkRateLimitDistributed(c, {
    windowMs: 60000,
    maxRequests: 30,
    keyPrefix: "rzp-create",
  });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many payment initialization requests. Please wait ${rl.resetInSeconds} seconds.`,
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
      route: "/api/create-order",
      requestHash,
    });
    if (lock.status === "replay") {
      return c.json(
        {
          ...(lock.responseBody as Record<string, unknown>),
          idempotent_replay: true,
        },
        (lock.statusCode as 200) || 200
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
    const amount = body["amount"];
    const currency = String(body["currency"] || "INR").trim().toUpperCase();
    const receipt = String(body["receipt"] || "receipt_1");
    const orderId =
      body["order_id"] || body["internalOrderId"] || body["internal_order_id"] || null;
    const items = Array.isArray(body["items"]) ? (body["items"] as Array<Record<string, unknown>>) : null;
    const customerPhone = body["customerPhone"] ? String(body["customerPhone"]) : null;

    if (currency !== "INR") {
      return jsonError(c, {
        status: 400,
        code: "UNSUPPORTED_CURRENCY",
        message: "Only INR currency is supported for payments.",
      });
    }

    let trustedAmountInPaise = 0;
    let internalOrder: Record<string, unknown> | null = null;

    if (orderId) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(String(orderId));
      let query = supabase
        .from("orders")
        .select("id, order_number, total_amount, payment_status, status");
      query = isUuid
        ? query.eq("id", orderId)
        : query.eq("order_number", Number(orderId) || 0);

      const { data: orderData, error: orderErr } = await query.maybeSingle();
      if (orderErr || !orderData) {
        return jsonError(c, {
          status: 404,
          code: "ORDER_NOT_FOUND",
          message: "Referenced order not found.",
        });
      }
      if (orderData.payment_status === "paid") {
        return jsonError(c, {
          status: 400,
          code: "ALREADY_PAID",
          message: "This order has already been paid and settled.",
        });
      }
      if (orderData.status === "cancelled") {
        return jsonError(c, {
          status: 400,
          code: "ORDER_CANCELLED",
          message: "Cannot initialize payment for a cancelled order.",
        });
      }

      internalOrder = orderData as Record<string, unknown>;
      trustedAmountInPaise = Math.round(Number(orderData.total_amount) * 100);
      if (amount !== undefined && amount !== null) {
        const clientPaise = Math.round(Number(amount));
        if (Math.abs(trustedAmountInPaise - clientPaise) > 100) {
          return jsonError(c, {
            status: 400,
            code: "AMOUNT_MISMATCH",
            message: "Payment amount does not match authoritative order total.",
          });
        }
      }
    } else if (items && items.length > 0) {
      const basePriceMap = await getBaseMenuPriceMap();
      const menuItemIds = items
        .map((it) => (it["menu_item_id"] ? Number(it["menu_item_id"]) : null))
        .filter((n): n is number => Boolean(n));
      const comboIds = items
        .map((it) => {
          if (it["combo_id"]) return Number(it["combo_id"]);
          if (typeof it["id"] === "string" && it["id"].startsWith("combo-")) {
            const parsed = parseInt(it["id"].replace("combo-", ""), 10);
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

      const validatedItems: Array<{
        name: string;
        quantity: number;
        unit_price: number;
        gst_applicable: boolean;
      }> = [];

      for (const item of items) {
        const qty = Math.max(1, parseInt(String(item["quantity"] || item["qty"] || "1"), 10) || 1);
        let price = Math.max(0, Number(item["price"] || item["unit_price"]) || 0);
        const mId = item["menu_item_id"] ? Number(item["menu_item_id"]) : null;
        const cId = item["combo_id"]
          ? Number(item["combo_id"])
          : typeof item["id"] === "string" && item["id"].startsWith("combo-")
            ? parseInt(item["id"].replace("combo-", ""), 10)
            : null;

        if (mId && menuItemsMap.has(mId)) {
          const mi = menuItemsMap.get(mId)!;
          if (!mi.available) {
            return jsonError(c, {
              status: 400,
              code: "ITEM_UNAVAILABLE",
              message: `Item '${String(item["name"] || "Item")}' is sold out.`,
            });
          }
          price = mi.price;
        } else if (mId && overridesMap.has(mId)) {
          const ov = overridesMap.get(mId)!;
          if (!ov.available) {
            return jsonError(c, {
              status: 400,
              code: "ITEM_UNAVAILABLE",
              message: `Item '${String(item["name"] || "Item")}' is sold out.`,
            });
          }
          if (Number.isFinite(ov.price)) price = ov.price;
        } else if (mId && basePriceMap.has(mId)) {
          price = basePriceMap.get(mId)!;
        }

        if (cId && combosMap.has(cId)) {
          const cb = combosMap.get(cId)!;
          if (!cb.available) {
            return jsonError(c, {
              status: 400,
              code: "COMBO_UNAVAILABLE",
              message: `Combo '${String(item["name"] || "Combo")}' is sold out.`,
            });
          }
          if (Number.isFinite(cb.price)) price = cb.price;
        }

        validatedItems.push({
          name: String(item["name"] || item["item_name"] || "Item"),
          quantity: qty,
          unit_price: price,
          gst_applicable: item["gst_applicable"] !== false,
        });
      }

      let verifiedCoupon = null;
      const couponCode = String(body["coupon_code"] || body["couponCode"] || "")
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

      const explicitDeliveryFee = body["deliveryFee"] ?? body["delivery_fee"];
      const explicitLateNightFee = safeNum(body["lateNightFee"] ?? body["late_night_fee"], 0);
      const gpsTagMatch = String(body["notes"] || "").match(
        /\[GPS:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\]/i
      );
      const rawLat = body["latitude"] ?? (gpsTagMatch?.[1] || null);
      const rawLng = body["longitude"] ?? (gpsTagMatch?.[2] || null);
      const rawDist = body["distance_km"] ?? body["distanceKm"];
      const orderType = String(body["orderType"] || body["order_type"] || "delivery").toLowerCase();

      let deliveryFee = safeNum(explicitDeliveryFee, 0);
      const hasExplicitDeliveryFee =
        explicitDeliveryFee !== undefined && explicitDeliveryFee !== null && explicitDeliveryFee !== "";

      const hasCoords =
        rawLat != null &&
        rawLng != null &&
        rawLat !== "" &&
        rawLng !== "" &&
        Number.isFinite(Number(rawLat)) &&
        Number.isFinite(Number(rawLng));
      const hasRawDist =
        rawDist != null &&
        rawDist !== "" &&
        Number.isFinite(Number(rawDist)) &&
        Number(rawDist) >= 0;

      if (orderType === "delivery" && (hasCoords || hasRawDist)) {
        let activeDeliveryPricing = DEFAULT_DELIVERY_PRICING;
        try {
          const { deliveryPricing } = await getDeliveryPricingAndMedia(supabase);
          if (deliveryPricing) activeDeliveryPricing = deliveryPricing;
        } catch {
          // Default
        }

        const preSub =
          Math.round(
            validatedItems.reduce((s, it) => s + it.quantity * it.unit_price, 0) * 100
          ) / 100;
        const calc = computeDistanceDeliveryFee({
          latitude: hasCoords ? Number(rawLat) : null,
          longitude: hasCoords ? Number(rawLng) : null,
          distanceKm: hasCoords ? null : Number(rawDist),
          subtotal: preSub,
          config: activeDeliveryPricing,
        });

        if (calc.withinRange === false) {
          return jsonError(c, {
            status: 400,
            code: "DELIVERY_OUT_OF_RANGE",
            message: `Delivery is only available within ${calc.maxDistanceKm} km of our restaurant (your location is ${calc.distanceKm ?? calc.rawDistanceKm} km away).`,
            details: {
              distanceKm: calc.distanceKm,
              rawDistanceKm: calc.rawDistanceKm,
              maxDistanceKm: calc.maxDistanceKm,
            },
          });
        }

        const rawDistKm = calc.rawDistanceKm ?? calc.distanceKm;
        if (rawDistKm !== null && rawDistKm > 5) {
          const minOrderCheck = evaluateDistanceMinimumOrder({
            distanceKm: rawDistKm,
            foodSubtotal: preSub,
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

        if (!hasExplicitDeliveryFee) {
          deliveryFee = calc.totalDeliveryFee;
        }
      }

      const hasTax = Boolean(
        body["include_tax"] ||
          body["tax"] ||
          body["cgstRate"] !== undefined ||
          (typeof body["notes"] === "string" && body["notes"].includes("GST")) ||
          Boolean(orderId)
      );

      const billingWithTax = calculateOrderBilling({
        items: validatedItems,
        deliveryFee,
        coupon: verifiedCoupon,
        cgstRate: 2.5,
        sgstRate: 2.5,
      });
      const billingBase = calculateOrderBilling({
        items: validatedItems,
        deliveryFee,
        coupon: verifiedCoupon,
        cgstRate: 0,
        sgstRate: 0,
      });

      const billingWithLateNightTax =
        explicitLateNightFee > 0 && hasExplicitDeliveryFee
          ? calculateOrderBilling({
              items: validatedItems,
              deliveryFee: deliveryFee + explicitLateNightFee,
              coupon: verifiedCoupon,
              cgstRate: 2.5,
              sgstRate: 2.5,
            })
          : null;
      const billingWithLateNightBase =
        explicitLateNightFee > 0 && hasExplicitDeliveryFee
          ? calculateOrderBilling({
              items: validatedItems,
              deliveryFee: deliveryFee + explicitLateNightFee,
              coupon: verifiedCoupon,
              cgstRate: 0,
              sgstRate: 0,
            })
          : null;

      const clientPaise = amount !== undefined && amount !== null ? Math.round(Number(amount)) : null;

      if (
        billingWithLateNightTax &&
        clientPaise !== null &&
        Math.abs(Math.round(billingWithLateNightTax.grandTotal * 100) - clientPaise) <= 100
      ) {
        trustedAmountInPaise = Math.round(billingWithLateNightTax.grandTotal * 100);
      } else if (
        billingWithLateNightBase &&
        clientPaise !== null &&
        Math.abs(Math.round(billingWithLateNightBase.grandTotal * 100) - clientPaise) <= 100
      ) {
        trustedAmountInPaise = Math.round(billingWithLateNightBase.grandTotal * 100);
      } else if (
        hasTax ||
        (clientPaise !== null &&
          Math.abs(Math.round(billingWithTax.grandTotal * 100) - clientPaise) <= 100)
      ) {
        trustedAmountInPaise = Math.round(billingWithTax.grandTotal * 100);
      } else {
        trustedAmountInPaise = Math.round(billingBase.grandTotal * 100);
      }
    } else if (amount !== undefined && amount !== null) {
      const numAmount = Number(amount);
      if (Number.isNaN(numAmount) || numAmount < 100) {
        return jsonError(c, {
          status: 400,
          code: "INVALID_AMOUNT",
          message: "Amount must be at least 100 paise (₹1.00).",
        });
      }
      if (numAmount > 5000000) {
        return jsonError(c, {
          status: 400,
          code: "AMOUNT_LIMIT_EXCEEDED",
          message: "Amount exceeds maximum permitted transaction limit.",
        });
      }
      trustedAmountInPaise = Math.round(numAmount);
    } else {
      return jsonError(c, {
        status: 400,
        code: "MISSING_ORDER_OR_ITEMS",
        message: "Valid order_id, items, or amount is required.",
      });
    }

    if (trustedAmountInPaise < 100) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_AMOUNT",
        message: "Payment amount must be at least 100 paise (₹1.00).",
      });
    }

    const keyId = getKeyId();
    const keySecret = getKeySecret();
    const isProduction = process.env["NODE_ENV"] === "production";

    if (!keyId || !keySecret) {
      if (isProduction || process.env["ALLOW_PAYMENT_SIMULATION"] !== "true") {
        return jsonError(c, {
          status: 500,
          code: "RAZORPAY_NOT_CONFIGURED",
          message: "Payment gateway credentials are not configured on the server.",
        });
      }
      const simResponse = {
        success: true,
        order_id: `order_test_sim_${Date.now()}`,
        amount: trustedAmountInPaise,
        currency: "INR",
        key_id: "rzp_test_simulated",
        is_simulated: true,
        message: "Razorpay running in Dev Test Simulator Mode.",
      };
      if (idempotencyKey) {
        await completeIdempotencyLock({
          key: idempotencyKey,
          route: "/api/create-order",
          statusCode: 200,
          responseBody: simResponse,
          requestHash,
        });
        idemCompleted = true;
      }
      return c.json(simResponse, 200);
    }

    try {
      const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
      const cleanReceipt = String(
        receipt ||
          (internalOrder
            ? `rec_${String(internalOrder["order_number"])}`
            : `rec_${Date.now().toString().slice(-8)}`)
      ).slice(0, 40);

      const notes: Record<string, string> = {};
      if (internalOrder) {
        notes["order_id"] = String(internalOrder["id"]);
        if (internalOrder["order_number"]) {
          notes["order_number"] = String(internalOrder["order_number"]);
        }
      }
      if (customerPhone) notes["customer_phone"] = String(customerPhone).slice(0, 15);

      const breaker = getCircuitBreaker("razorpay", {
        failureThreshold: 5,
        resetTimeoutMs: 30_000,
      });
      const rzpOrder = await breaker.execute(() =>
        withTimeout(
          razorpay.orders.create({
            amount: trustedAmountInPaise,
            currency: "INR",
            receipt: cleanReceipt,
            notes,
          }),
          8000,
          "Razorpay orders.create"
        )
      );

      const okResponse = {
        success: true,
        order_id: rzpOrder.id,
        internal_order_id: internalOrder ? internalOrder["id"] : null,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency,
        key_id: keyId,
        is_simulated: false,
      };
      if (idempotencyKey) {
        await completeIdempotencyLock({
          key: idempotencyKey,
          route: "/api/create-order",
          statusCode: 200,
          responseBody: okResponse,
          requestHash,
        });
        idemCompleted = true;
      }
      return c.json(okResponse, 200);
    } catch (rzpErr) {
      if (!isProduction && process.env["ALLOW_PAYMENT_SIMULATION"] === "true") {
        const simResponse = {
          success: true,
          order_id: `order_test_sim_${Date.now()}`,
          amount: trustedAmountInPaise,
          currency: "INR",
          key_id: keyId || "rzp_test_simulated",
          is_simulated: true,
          message: "Razorpay keys inactive; running in Dev Test Simulator Mode.",
        };
        if (idempotencyKey) {
          await completeIdempotencyLock({
            key: idempotencyKey,
            route: "/api/create-order",
            statusCode: 200,
            responseBody: simResponse,
            requestHash,
          });
          idemCompleted = true;
        }
        return c.json(simResponse, 200);
      }
      const errObj = rzpErr as { error?: { description?: string }; description?: string; message?: string };
      return jsonError(c, {
        status: 502,
        code: "RAZORPAY_ERROR",
        message:
          errObj?.error?.description ||
          errObj?.description ||
          errObj?.message ||
          "Razorpay order creation failed at gateway.",
      });
    }
  } finally {
    if (idempotencyKey && !idemCompleted) {
      await releaseIdempotencyLock({ key: idempotencyKey, route: "/api/create-order" });
    }
  }
});

export default app;
