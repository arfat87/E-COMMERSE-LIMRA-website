import { supabase, IS_DATABASE_SANDBOX_ACTIVE } from "./lib/supabase.js";
import { authenticateUser, isStaffBackendRole, normalizeBackendRole } from "./lib/auth-middleware.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import crypto from "crypto";
import {
  calculateOrderBilling,
  parseNotesBillingMetadata,
  isValidPaymentTransition,
  isValidFulfillmentTransition,
  isValidTicketTransition,
  safeNum
} from "./lib/billing-engine.js";
import {
  sendNewOrderOwnerAlert,
  checkAndTriggerLowStockAlerts
} from "./lib/alert-engine.js";
import {
  DEFAULT_DELIVERY_PRICING,
  getDeliveryPricingAndMedia,
  computeDistanceDeliveryFee,
  evaluateDistanceMinimumOrder
} from "./lib/delivery-pricing.js";
import { menuItems as legacyMenuItems } from "../../frontend/src/data/menu.js";

const BASE_MENU_PRICE_MAP = new Map();
if (Array.isArray(legacyMenuItems)) {
  for (const item of legacyMenuItems) {
    if (item && item.id !== undefined && item.price !== undefined) {
      BASE_MENU_PRICE_MAP.set(Number(item.id), Number(item.price));
    }
  }
}

const BILLING_SETTLE_ROLES = new Set(["owner", "admin", "manager", "cashier"]);
const VALID_DELIVERY_STATUSES = new Set(["assigned", "accepted", "picked_up", "out_for_delivery", "delivered"]);
const HOLD_SETTLE_PAYMENT_METHODS = new Set(["cash", "upi", "card", "mixed"]);
const SAC_RESTAURANT_SERVICE = "996331";
let legacyInvoiceSeq = 0;

function formatLegacyFyInvoiceNumber(date = new Date()) {
  const ist = new Date(date.getTime() + 330 * 60 * 1000);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const fyStart = month >= 4 ? year : year - 1;
  const fy = `${String(fyStart % 100).padStart(2, "0")}-${String((fyStart + 1) % 100).padStart(2, "0")}`;
  legacyInvoiceSeq += 1;
  return `LIM/${fy}/${String(legacyInvoiceSeq).padStart(4, "0")}`;
}

function generateOrderNumber() {
  return Math.floor(100000 + Math.random() * 900000);
}

async function getAuthoritativeStoreTaxRates() {
  try {
    const query = supabase.from("printer_settings").select("cgst_rate, sgst_rate, gst_enabled");
    const res = typeof query?.limit === "function" ? await query.limit(1) : await query;
    const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
    if (row) {
      if (row.gst_enabled === false) {
        return { cgstRate: 0, sgstRate: 0, isInterstate: false };
      }
      const cgst = Number(row.cgst_rate);
      const sgst = Number(row.sgst_rate);
      return {
        cgstRate: Number.isFinite(cgst) && cgst >= 0 && cgst <= 28 ? cgst : 2.5,
        sgstRate: Number.isFinite(sgst) && sgst >= 0 && sgst <= 28 ? sgst : 2.5,
        isInterstate: false
      };
    }
  } catch {}
  return { cgstRate: 2.5, sgstRate: 2.5, isInterstate: false };
}

async function insertCustomerOrderNotification(order, { prevStatus, prevTicketStatus, prevDeliveryStatus } = {}) {
  if (!order || !order.id) return;
  const nextStatus = String(order.status || "").toLowerCase();
  const nextTicket = String(order.ticket_status || "").toUpperCase();
  const nextDelivery = String(order.delivery_status || "").toLowerCase();

  const statusChanged = nextStatus && nextStatus !== String(prevStatus || "").toLowerCase();
  const ticketChanged = nextTicket && nextTicket !== String(prevTicketStatus || "").toUpperCase();
  const deliveryChanged = nextDelivery && nextDelivery !== String(prevDeliveryStatus || "").toLowerCase();

  if (!statusChanged && !ticketChanged && !deliveryChanged) return;

  const orderNum = order.order_number || String(order.id).slice(0, 6);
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
    const payload = {
      id: crypto.randomUUID(),
      type: notifType,
      title,
      message,
      description: message,
      is_read: false,
      user_id: order.user_id || null,
      customer_phone: order.customer_phone || null,
      order_id: order.id
    };
    const { error } = await supabase.from("notifications").insert([payload]);
    if (error && (error.code === "PGRST204" || String(error.message || "").includes("user_id"))) {
      delete payload.user_id;
      await supabase.from("notifications").insert([payload]);
    }
  } catch (notifErr) {
    console.warn("[Customer Order Notification Warning]:", notifErr.message);
  }
}

function sanitizeOrderStatus(status) {
  const s = String(status || "pending").toLowerCase().trim();
  const valid = ["pending", "confirmed", "preparing", "ready", "delivered", "cancelled", "hold"];
  if (valid.includes(s)) return s;
  if (s === "completed" || s === "closed" || s === "paid") return "delivered";
  if (s === "accepted") return "confirmed";
  return "pending";
}

function sanitizePaymentStatus(status) {
  const s = String(status || "unpaid").toLowerCase().trim();
  if (s === "paid" || s === "success" || s === "completed") return "paid";
  if (s === "refunded") return "refunded";
  if (s === "failed") return "failed";
  return "unpaid";
}

function isStaffRole(role) {
  return isStaffBackendRole(role);
}

/**
 * Deduct inventory items in Supabase stock_items
 */
async function processOrderInventoryDeduction(order) {
  if (!order || !order.items || !Array.isArray(order.items) || order.items.length === 0) return;

  try {
    const orderUuid = order.id;
    const orderNum = order.order_number;

    // 1. Attempt atomic stored procedure (handles row locking FOR UPDATE and duplicate log check)
    if (orderUuid) {
      try {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc("deduct_order_inventory_atomic", {
          p_order_id: orderUuid,
          p_order_number: Number(orderNum) || 0,
          p_items: order.items
        });
        if (!rpcErr && rpcRes && rpcRes.success) {
          return rpcRes;
        }
      } catch (rpcEx) {
        // Fallback below if RPC is missing
      }
    }

    // 2. Fallback: Idempotent stock deduction check against stock_logs
    if (orderNum) {
      const { data: existingLogs } = await supabase
        .from("stock_logs")
        .select("id")
        .eq("action", "ORDER_DEDUCT")
        .ilike("details", `%Order #${orderNum}%`)
        .limit(1);

      if (existingLogs && existingLogs.length > 0) {
        return;
      }
    }

    for (const item of order.items) {
      const qty = Number(item.quantity || item.qty) || 1;
      const itemName = String(item.name || item.item_name || "").trim();

      const { data: stockList } = await supabase
        .from("stock_items")
        .select("*")
        .eq("name", itemName)
        .limit(1);

      if (stockList && stockList.length > 0) {
        const stk = stockList[0];
        const newQty = Math.max(0, (Number(stk.qty) || 0) - qty);

        await supabase
          .from("stock_items")
          .update({ qty: newQty, updated_at: new Date().toISOString() })
          .eq("id", stk.id);

        await supabase.from("stock_logs").insert([
          {
            id: crypto.randomUUID(),
            action: "ORDER_DEDUCT",
            details: `${stk.name} deducted ${qty} ${stk.unit || "pcs"} for Order #${order.order_number || ""}`,
            created_at: new Date().toISOString()
          }
        ]);
      }
    }
  } catch (err) {
    console.warn("[Inventory Decrement Notice]:", err.message);
  }
}

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  try {
    const authState = await authenticateUser(req);
    const currentUser = authState.user;
    const userRole = authState.role || "anonymous";
    const isStaff = isStaffRole(userRole);

    // ─────────────────────────────────────────────────────────────
    // 1. POST: Create Order (Customer or Staff)
    // ─────────────────────────────────────────────────────────────
    if (req.method === "POST") {
      const rateCheck = checkRateLimit(req, { windowMs: 60000, maxRequests: 30, keyPrefix: "order-create" });
      if (!rateCheck.allowed) {
        return res.status(429).json({
          success: false,
          error: `Too many order attempts. Please wait ${rateCheck.resetInSeconds} seconds.`
        });
      }

      const idempotencyKey = (
        req.headers["x-idempotency-key"] ||
        req.body?.idempotency_key ||
        req.body?.idempotencyKey ||
        ""
      ).trim() || null;

      // Idempotency Replay Protection: If identical key is sent, return existing committed order
      if (idempotencyKey) {
        try {
          const { data: existingOrders } = await supabase
            .from("orders")
            .select("*, items:order_items(*)")
            .eq("idempotency_key", idempotencyKey)
            .limit(1);

          if (existingOrders && existingOrders.length > 0) {
            const existing = existingOrders[0];
            return res.status(200).json({
              success: true,
              idempotent_replay: true,
              data: {
                id: existing.id,
                order_number: existing.order_number,
                customer_name: existing.customer_name,
                customer_phone: existing.customer_phone,
                order_type: existing.order_type,
                table_number: existing.table_number,
                round_number: 1,
                total_amount: existing.total_amount,
                items: existing.items || [],
                status: existing.status,
                payment_status: existing.payment_status,
                payment_method: existing.payment_method,
                ticket_status: existing.ticket_status,
                txn_ref: existing.txn_ref || null,
                idempotency_key: existing.idempotency_key,
                created_at: existing.created_at
              }
            });
          }
        } catch (idempErr) {
          console.warn("[Idempotency Check Warning]:", idempErr.message);
        }
      }

      const {
        customerName,
        customerPhone,
        items,
        notes = "",
        latitude = null,
        longitude = null,
        landmark = null,
        deliveryNotes = null,
        delivery_notes = null,
        deliveryAddress = null,
        delivery_address = null,
        locationVerified = undefined,
        location_verified = undefined,
        orderType = "delivery",
        tableNumber = null,
        tableZone = null,
        paymentMethod = "cod",
        paymentStatus = "unpaid",
        txnRef = null
      } = req.body || {};

      // Parse GPS coordinates from payload or fallback [GPS: lat,lng] tag in notes
      const gpsTagMatch = String(notes || "").match(/\[GPS:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\]/i);
      const resolvedLat =
        latitude !== null && latitude !== undefined && Number.isFinite(Number(latitude))
          ? Number(latitude)
          : gpsTagMatch && Number.isFinite(Number(gpsTagMatch[1]))
            ? Number(gpsTagMatch[1])
            : null;
      const resolvedLng =
        longitude !== null && longitude !== undefined && Number.isFinite(Number(longitude))
          ? Number(longitude)
          : gpsTagMatch && Number.isFinite(Number(gpsTagMatch[2]))
            ? Number(gpsTagMatch[2])
            : null;
      const resolvedDeliveryNotes = deliveryNotes ?? delivery_notes ?? null;
      const resolvedDeliveryAddress = (delivery_address ?? deliveryAddress ?? null);
      const cleanDeliveryAddress = resolvedDeliveryAddress ? String(resolvedDeliveryAddress).trim().slice(0, 400) : null;
      const resolvedLocationVerified =
        location_verified !== undefined
          ? Boolean(location_verified)
          : locationVerified !== undefined
            ? Boolean(locationVerified)
            : resolvedLat !== null && resolvedLng !== null;

      if (!items || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ success: false, error: "Order must contain at least one item." });
      }

      const numTable = tableNumber ? parseInt(tableNumber, 10) : null;
      const cleanType = orderType || (numTable ? "table" : "delivery");
      let finalCustomerName = (customerName || "").trim();
      let finalCustomerPhone = (customerPhone || "").trim();

      if (cleanType === "delivery") {
        if (!finalCustomerName || !finalCustomerPhone) {
          return res.status(400).json({ success: false, error: "Customer name and phone are required for delivery orders." });
        }
      } else {
        if (!finalCustomerName) {
          finalCustomerName = cleanType === "table" ? `Table ${numTable || "Dine-in"}` : "Walk-in Guest";
        }
        if (!finalCustomerPhone) {
          finalCustomerPhone = "9999999999";
        }
      }

      // 1. Server-authoritative price and availability validation
      const menuItemIds = items
        .map(it => it.menu_item_id ? Number(it.menu_item_id) : (it.id && !isNaN(Number(it.id)) && Number(it.id) < 9000 ? Number(it.id) : null))
        .filter(Boolean);

      const comboIds = items
        .map(it => {
          if (it.combo_id) return Number(it.combo_id);
          if (typeof it.id === 'string' && (it.id.startsWith('combo-') || it.id.startsWith('custom_'))) {
            const parsed = parseInt(it.id.replace(/^(combo-|custom_)/, ''), 10);
            return !isNaN(parsed) ? parsed : null;
          }
          return null;
        })
        .filter(Boolean);

      const overridesMap = new Map();
      if (menuItemIds.length > 0) {
        try {
          const { data: dbOverrides } = await supabase
            .from("menu_overrides")
            .select("id, price, available")
            .in("id", menuItemIds);
          if (dbOverrides) {
            dbOverrides.forEach(ov => overridesMap.set(Number(ov.id), ov));
          }
        } catch (ovErr) {
          console.warn("[Menu Override Lookup Warning]:", ovErr.message);
        }
      }

      const combosMap = new Map();
      if (comboIds.length > 0) {
        try {
          const { data: dbCombos } = await supabase
            .from("combos")
            .select("id, price, available")
            .in("id", comboIds);
          if (dbCombos) {
            dbCombos.forEach(c => combosMap.set(Number(c.id), c));
          }
        } catch (cErr) {
          console.warn("[Combo Lookup Warning]:", cErr.message);
        }
      }

      // Calculate server-side total and validate all items
      const orderUuid = crypto.randomUUID();
      const orderNumber = generateOrderNumber();
      const cleanZone = tableZone || (numTable ? "indoor" : null);

      const orderItems = [];
      for (const item of items) {
        const rawQty = parseFloat(item.quantity ?? item.qty);
        const qty = (Number.isFinite(rawQty) && rawQty > 0)
          ? Math.max(0.001, Math.round(rawQty * 1000) / 1000)
          : 1;
        let price = Math.max(0, Number(item.price || item.unit_price) || 0);
        const mId = item.menu_item_id ? Number(item.menu_item_id) : (item.id && !isNaN(Number(item.id)) && Number(item.id) < 9000 ? Number(item.id) : null);
        const cId = item.combo_id ? Number(item.combo_id) : (typeof item.id === 'string' && (item.id.startsWith('combo-') || item.id.startsWith('custom_')) ? parseInt(item.id.replace(/^(combo-|custom_)/, ''), 10) : null);
        const itemName = String(item.name || item.item_name || "Item").slice(0, 100);

        // Server-side authoritative catalog price & availability enforcement
        if (mId && overridesMap.has(mId)) {
          const ov = overridesMap.get(mId);
          if (ov.available === false) {
            return res.status(400).json({ success: false, error: `Item '${itemName}' is currently unavailable or sold out.` });
          }
          if (ov.price !== undefined && ov.price !== null) {
            price = Number(ov.price);
          } else if (BASE_MENU_PRICE_MAP.has(mId)) {
            price = BASE_MENU_PRICE_MAP.get(mId);
          }
        } else if (mId && BASE_MENU_PRICE_MAP.has(mId)) {
          // Enforce authoritative base catalog price even when no menu_overrides row exists
          if (!isStaff) {
            price = BASE_MENU_PRICE_MAP.get(mId);
          } else if (price <= 0) {
            price = BASE_MENU_PRICE_MAP.get(mId);
          }
        }

        // Check combo / custom dish availability and authoritative price
        if (cId && combosMap.has(cId)) {
          const cb = combosMap.get(cId);
          if (cb.available === false) {
            return res.status(400).json({ success: false, error: `Combo deal '${itemName}' is currently unavailable.` });
          }
          if (cb.price !== undefined && cb.price !== null) {
            price = Number(cb.price);
          }
        }

        orderItems.push({
          id: crypto.randomUUID(),
          order_id: orderUuid,
          menu_item_id: mId,
          item_name: itemName,
          quantity: qty,
          unit_price: price,
          line_total: Math.round(qty * price * 100) / 100
        });
      }

      // Authoritative Billing & GST Tax Calculation
      const parsedMeta = parseNotesBillingMetadata(notes);
      let verifiedCoupon = null;
      const couponCode = (req.body?.coupon_code || req.body?.couponCode || parsedMeta.couponCode || "").trim().toUpperCase();
      if (couponCode) {
        try {
          const { data: cData } = await supabase
            .from("coupons")
            .select("*")
            .eq("code", couponCode)
            .eq("active", true)
            .maybeSingle();
          if (cData && (!cData.expiry_date || new Date(cData.expiry_date) > new Date()) && (!cData.max_uses || (cData.used_count || 0) < cData.max_uses)) {
            verifiedCoupon = cData;
          }
        } catch (cErr) {
          console.warn("[Coupon Lookup Warning]:", cErr.message);
        }
      }

      let computedDistanceKm = null;
      let computedLateNightFee = 0;
      let reqDeliveryFee = 0;
      let activeDeliveryPricing = DEFAULT_DELIVERY_PRICING;
      const authoritativeItemsSubtotal = Math.round(
        orderItems.reduce((s, i) => s + (Number(i.line_total) || 0), 0) * 100
      ) / 100;

      if (cleanType === "delivery") {
        const explicitBodyFee = req.body?.delivery_fee ?? req.body?.deliveryFee;
        const staffExplicitFee =
          isStaff &&
          ((explicitBodyFee !== undefined && explicitBodyFee !== null && explicitBodyFee !== "") ||
            Number(parsedMeta.deliveryFee) > 0);
        const parsedClientFee = safeNum(explicitBodyFee ?? parsedMeta.deliveryFee, 0);
        const rawClientDist = req.body?.distance_km ?? req.body?.distanceKm;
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

        const hasDistanceInput = hasCoords || hasClientDist;

        if (hasDistanceInput) {
          try {
            const { deliveryPricing } = await getDeliveryPricingAndMedia(supabase);
            if (deliveryPricing) activeDeliveryPricing = deliveryPricing;
          } catch {}

          const feeBreakdown = computeDistanceDeliveryFee({
            latitude: hasCoords ? resolvedLat : null,
            longitude: hasCoords ? resolvedLng : null,
            distanceKm: hasCoords ? null : Number(rawClientDist),
            subtotal: authoritativeItemsSubtotal,
            config: activeDeliveryPricing
          });
          computedDistanceKm = feeBreakdown.distanceKm;
          computedLateNightFee = feeBreakdown.lateNightFee;
          // Server-side delivery fee authority: never let customers spoof delivery_fee: 0
          reqDeliveryFee = staffExplicitFee ? parsedClientFee : feeBreakdown.totalDeliveryFee;

          if (computedDistanceKm !== null && computedDistanceKm > 5) {
            const minOrderCheck = evaluateDistanceMinimumOrder({
              distanceKm: computedDistanceKm,
              foodSubtotal: authoritativeItemsSubtotal,
              config: activeDeliveryPricing
            });
            if (!minOrderCheck.allowed) {
              return res.status(400).json({
                success: false,
                code: "MIN_ORDER_DISTANCE_NOT_MET",
                error: `Minimum food order of ₹${minOrderCheck.requiredMin} (excluding delivery charge) is required for delivery beyond ${minOrderCheck.distanceKm > 10 ? 10 : 5} km. Add ₹${minOrderCheck.shortfall} more.`,
                details: {
                  distanceKm: minOrderCheck.distanceKm,
                  requiredMin: minOrderCheck.requiredMin,
                  currentSubtotal: minOrderCheck.foodSubtotal,
                  shortfall: minOrderCheck.shortfall
                }
              });
            }
          }
        } else {
          reqDeliveryFee = Math.max(0, parsedClientFee);
        }
      }

      // Server-side GST authority: ignore customer-supplied GST strings inside notes
      const storeTax = await getAuthoritativeStoreTaxRates();
      const billing = calculateOrderBilling({
        items: orderItems,
        deliveryFee: reqDeliveryFee,
        coupon: verifiedCoupon,
        discountPct: verifiedCoupon ? verifiedCoupon.discount_pct : (isStaff ? parsedMeta.discountPct : 0),
        discountAmt: isStaff && !verifiedCoupon ? parsedMeta.discountAmt : 0,
        cgstRate: isStaff ? (parsedMeta.cgstRate ?? storeTax.cgstRate) : storeTax.cgstRate,
        sgstRate: isStaff ? (parsedMeta.sgstRate ?? storeTax.sgstRate) : storeTax.sgstRate,
        isInterstate: isStaff ? parsedMeta.isInterstate : storeTax.isInterstate
      });

      const serverCalculatedSubtotal = billing.subtotal;
      const serverCalculatedGrandTotal = billing.grandTotal;

      // Secure Payment Status Enforcement:
      // Prevent untrusted customers from marking orders as "paid"
      let cleanPayStatus = "unpaid";
      if (isStaff) {
        // Staff members can specify payment status
        cleanPayStatus = sanitizePaymentStatus(paymentStatus);
      } else if (txnRef && String(txnRef).trim()) {
        // Check if transaction was verified through verified_payments table
        const cleanRef = String(txnRef).trim();
        const { data: verPayment } = await supabase
          .from("verified_payments")
          .select("*")
          .eq("utr", cleanRef)
          .eq("status", "success")
          .limit(1);

        if (verPayment && verPayment.length > 0 && (verPayment[0].amount >= serverCalculatedGrandTotal || verPayment[0].amount >= serverCalculatedSubtotal)) {
          // Replay protection: only permit if unclaimed or already associated with this order
          if (!verPayment[0].order_id || verPayment[0].order_id === orderUuid) {
            cleanPayStatus = "paid";
          } else {
            console.warn(`[Payment Replay Prevented]: Payment UTR ${cleanRef} was already claimed by order ${verPayment[0].order_id}`);
            cleanPayStatus = "unpaid";
          }
        } else {
          cleanPayStatus = "unpaid";
        }
      } else {
        cleanPayStatus = "unpaid";
      }

      const cleanPayMethod = paymentMethod ? String(paymentMethod).toLowerCase() : (cleanPayStatus === "paid" ? "online" : "cash");

      // Handle Dine-in Table Active Tickets
      let computedRound = 1;
      let isSubsequentRound = false;
      let activeParentOrder = null;

      if (numTable) {
        try {
          let activeTickets = null;
          try {
            const ticketRes = await supabase
              .from("orders")
              .select("id, order_number, notes")
              .eq("table_number", numTable)
              .eq("order_type", "table")
              .in("ticket_status", ["OPEN", "HOLD"])
              .gte("created_at", new Date(Date.now() - 12 * 3600 * 1000).toISOString())
              .order("created_at", { ascending: true })
              .limit(1);
            if (!ticketRes.error && ticketRes.data) activeTickets = ticketRes.data;
          } catch (e) {}

          if (!activeTickets || activeTickets.length === 0) {
            const fallbackRes = await supabase
              .from("orders")
              .select("id, order_number, notes")
              .eq("table_number", numTable)
              .eq("order_type", "table")
              .in("status", ["pending", "confirmed", "preparing", "ready", "hold"])
              .gte("created_at", new Date(Date.now() - 12 * 3600 * 1000).toISOString())
              .order("created_at", { ascending: true })
              .limit(1);
            if (!fallbackRes.error && fallbackRes.data) activeTickets = fallbackRes.data;
          }

          if (activeTickets && activeTickets.length > 0) {
            activeParentOrder = activeTickets[0];
            isSubsequentRound = true;

            const { data: sessionOrders } = await supabase
              .from("orders")
              .select("notes")
              .eq("table_number", numTable)
              .eq("order_type", "table")
              .gte("created_at", new Date(Date.now() - 12 * 3600 * 1000).toISOString());

            let maxRound = 1;
            if (sessionOrders) {
              for (const ord of sessionOrders) {
                const match = ord.notes && ord.notes.match(/\[ROUND:\s*(\d+)\]/i);
                if (match && parseInt(match[1], 10) > maxRound) {
                  maxRound = parseInt(match[1], 10);
                }
              }
            }
            computedRound = maxRound + 1;
          }
        } catch (e) {
          computedRound = 1;
        }
      }

      let rawNotes = notes ? notes.trim() : "";
      if (numTable) {
        rawNotes = rawNotes.replace(/\[ROUND:\s*\d+\]/gi, "").trim();
        if (isSubsequentRound && activeParentOrder) {
          rawNotes = `[ROUND: ${computedRound}] [PARENT_ORDER_ID: ${activeParentOrder.id}] [TABLE: ${numTable}] ${rawNotes}`.trim();
        } else {
          rawNotes = `[ROUND: 1] [TABLE: ${numTable}] ${rawNotes}`.trim();
        }
      }

      const assignedOrderNumber = (isSubsequentRound && activeParentOrder) ? activeParentOrder.order_number : orderNumber;

      const initialInvoiceNumber =
        cleanPayStatus === "paid" && IS_DATABASE_SANDBOX_ACTIVE ? formatLegacyFyInvoiceNumber() : null;

      const orderInsertPayload = {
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
        delivery_fee: billing.deliveryFee,
        distance_km: computedDistanceKm,
        late_night_fee: computedLateNightFee,
        packaging_fee: 0,
        round_off_amount: billing.roundOff,
        status: "pending",
        ticket_status: "OPEN",
        notes: rawNotes || null,
        order_type: cleanType,
        table_number: numTable,
        table_zone: cleanZone,
        payment_status: cleanPayStatus,
        payment_method: cleanPayMethod,
        latitude: resolvedLat,
        longitude: resolvedLng,
        location_verified: resolvedLocationVerified,
        landmark: landmark ? String(landmark).slice(0, 100) : null,
        delivery_address: cleanDeliveryAddress,
        delivery_notes: resolvedDeliveryNotes ? String(resolvedDeliveryNotes).slice(0, 200) : null,
        txn_ref: txnRef || null,
        user_id: currentUser ? currentUser.id : null,
        settled_at: cleanPayStatus === "paid" ? new Date().toISOString() : null,
        consolidated_into_order_id: (isSubsequentRound && activeParentOrder) ? activeParentOrder.id : null,
        idempotency_key: idempotencyKey
      };

      let ordData = null;
      let ordErr = null;
      const initialInsert = await supabase.from("orders").insert([orderInsertPayload]).select();
      ordData = initialInsert.data;
      ordErr = initialInsert.error;

      if (
        ordErr &&
        ordErr.message &&
        (ordErr.message.includes("ticket_status") ||
          ordErr.message.includes("idempotency_key") ||
          ordErr.message.includes("distance_km") ||
          ordErr.message.includes("late_night_fee") ||
          ordErr.message.includes("delivery_address") ||
          ordErr.message.includes("location_verified") ||
          ordErr.message.includes("sac_code") ||
          ordErr.message.includes("invoice_number") ||
          ordErr.code === "PGRST204")
      ) {
        if (ordErr.message.includes("ticket_status")) delete orderInsertPayload.ticket_status;
        if (ordErr.message.includes("idempotency_key")) delete orderInsertPayload.idempotency_key;
        if (ordErr.message.includes("distance_km") || ordErr.code === "PGRST204") delete orderInsertPayload.distance_km;
        if (ordErr.message.includes("late_night_fee") || ordErr.code === "PGRST204") delete orderInsertPayload.late_night_fee;
        if (ordErr.message.includes("delivery_address") || ordErr.code === "PGRST204") delete orderInsertPayload.delivery_address;
        if (ordErr.message.includes("sac_code") || ordErr.code === "PGRST204") delete orderInsertPayload.sac_code;
        if (ordErr.message.includes("invoice_number") || ordErr.code === "PGRST204") delete orderInsertPayload.invoice_number;
        if (ordErr.message.includes("location_verified")) delete orderInsertPayload.location_verified;
        const retryInsert = await supabase.from("orders").insert([orderInsertPayload]).select();
        ordData = retryInsert.data;
        ordErr = retryInsert.error;
      }

      if (ordErr) {
        throw new Error(ordErr.message);
      }

      // Atomic Line Item Insertion: If item insert fails, roll back order to prevent orphan records
      if (orderItems.length > 0) {
        const { error: itemErr } = await supabase.from("order_items").insert(orderItems);
        if (itemErr) {
          console.error("[Order Items Insert Failure - Atomic Rollback]:", itemErr.message);
          await supabase.from("orders").delete().eq("id", orderUuid);
          return res.status(500).json({
            success: false,
            error: `Failed to insert order items: ${itemErr.message}. Order creation aborted.`
          });
        }
      }

      // Atomically claim verified payment record and write audit log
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
              created_at: new Date().toISOString()
            }
          ]);
        } catch (claimErr) {
          console.warn("[Payment Claim Warning]:", claimErr.message);
        }
      }

      // Automatic staff notification
      try {
        const notifTitle = tableNumber
          ? isSubsequentRound
            ? `🍽️ Table ${tableNumber} - Round ${computedRound}`
            : `🍽️ Table ${tableNumber} - New Order`
          : `🛒 New Order #${assignedOrderNumber}`;
        const notifMsg = tableNumber
          ? isSubsequentRound
            ? `Table ${tableNumber} placed Round ${computedRound} (${orderItems.length} items · ₹${serverCalculatedGrandTotal})`
            : `New Dine-In Order received for ₹${serverCalculatedGrandTotal} at Table ${tableNumber}`
          : `New Order #${assignedOrderNumber} from ${finalCustomerName}`;

        await supabase.from("notifications").insert([
          {
            id: crypto.randomUUID(),
            type: "order",
            title: notifTitle,
            message: notifMsg,
            description: notifMsg,
            is_read: false,
            customer_phone: finalCustomerPhone,
            order_id: orderUuid
          }
        ]);
      } catch (e) {}

      // Non-blocking server-side Owner Email Alert for external website/online orders
      const alertOrderSnapshot = {
        id: orderUuid,
        order_number: assignedOrderNumber,
        customer_name: finalCustomerName,
        customer_phone: finalCustomerPhone,
        order_type: cleanType,
        table_number: numTable,
        total_amount: serverCalculatedGrandTotal,
        subtotal_amount: serverCalculatedSubtotal,
        items: orderItems,
        status: "pending",
        payment_status: cleanPayStatus,
        payment_method: cleanPayMethod,
        notes: rawNotes || null,
        latitude: resolvedLat,
        longitude: resolvedLng,
        location_verified: resolvedLocationVerified,
        landmark: landmark ? String(landmark).slice(0, 100) : null,
        delivery_notes: resolvedDeliveryNotes ? String(resolvedDeliveryNotes).slice(0, 200) : null,
        user_id: currentUser ? currentUser.id : null,
        idempotency_key: idempotencyKey,
        _createdByStaff: isStaff
      };
      const ownerAlertPromise = sendNewOrderOwnerAlert(alertOrderSnapshot).catch((alertErr) => {
        console.warn("[Owner Order Alert Notice]:", alertErr.message);
      });
      if (process.env.VERCEL && !isStaff) {
        await Promise.race([ownerAlertPromise, new Promise((resolve) => setTimeout(resolve, 1500))]);
      }

      return res.status(201).json({
        success: true,
        data: {
          id: orderUuid,
          order_number: assignedOrderNumber,
          invoice_number: (Array.isArray(ordData) && ordData[0]?.invoice_number) || initialInvoiceNumber,
          sac_code: SAC_RESTAURANT_SERVICE,
          customer_name: finalCustomerName,
          customer_phone: finalCustomerPhone,
          order_type: cleanType,
          table_number: numTable,
          round_number: computedRound,
          is_subsequent_round: computedRound > 1,
          total_amount: serverCalculatedGrandTotal,
          subtotal_amount: serverCalculatedSubtotal,
          delivery_fee: billing.deliveryFee,
          distance_km: computedDistanceKm,
          late_night_fee: computedLateNightFee,
          latitude: resolvedLat,
          longitude: resolvedLng,
          location_verified: resolvedLocationVerified,
          landmark: landmark ? String(landmark).slice(0, 100) : null,
          delivery_address: cleanDeliveryAddress,
          delivery_notes: resolvedDeliveryNotes ? String(resolvedDeliveryNotes).slice(0, 200) : null,
          user_id: currentUser ? currentUser.id : null,
          items: orderItems,
          status: "pending",
          payment_status: cleanPayStatus,
          payment_method: cleanPayMethod,
          txn_ref: txnRef || null
        }
      });
    }

    // ─────────────────────────────────────────────────────────────
    // 2. GET: Retrieve Orders (Public RLS-Safe Live Tracking OR Authenticated Staff/Owner)
    // ─────────────────────────────────────────────────────────────
    if (req.method === "GET") {
      // 2a. Public / Guest-Safe Live Order Tracking (requires BOTH UUID trackId AND matching 10-digit phone)
      const rawTrackId = String(req.query?.trackId || "").trim();
      const rawTrackPhone = String(req.query?.phone || "").trim();
      if (rawTrackId && rawTrackPhone) {
        const trackRate = checkRateLimit(req, { windowMs: 60000, maxRequests: 60, keyPrefix: "order-track" });
        if (!trackRate.allowed) {
          return res.status(429).json({
            success: false,
            error: `Too many tracking requests. Please wait ${trackRate.resetInSeconds} seconds.`
          });
        }

        const isValidTrackUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawTrackId);
        const cleanReqPhone = rawTrackPhone.replace(/\D/g, "").slice(-10);
        if (!isValidTrackUuid || !/^\d{10}$/.test(cleanReqPhone)) {
          return res.status(404).json({ success: false, error: "Order not found." });
        }

        let trackRows = null;
        let trackErr = null;
        const fullTrackRes = await supabase
          .from("orders")
          .select("id, order_number, status, delivery_status, payment_status, ticket_status, order_type, accepted_at, updated_at, created_at, customer_phone")
          .eq("id", rawTrackId)
          .limit(1);
        trackRows = fullTrackRes.data;
        trackErr = fullTrackRes.error;

        if (
          trackErr &&
          (trackErr.code === "PGRST204" ||
            /delivery_status|ticket_status|accepted_at|schema cache|does not exist/i.test(String(trackErr.message || "")))
        ) {
          const fallbackRes = await supabase
            .from("orders")
            .select("id, order_number, status, payment_status, order_type, updated_at, created_at, customer_phone")
            .eq("id", rawTrackId)
            .limit(1);
          trackRows = fallbackRes.data;
          trackErr = fallbackRes.error;
        }

        if (trackErr) {
          throw new Error(trackErr.message);
        }

        const trackedOrder = Array.isArray(trackRows) && trackRows.length > 0 ? trackRows[0] : null;
        const orderPhone10 = trackedOrder
          ? String(trackedOrder.customer_phone || "").replace(/\D/g, "").slice(-10)
          : "";

        if (!trackedOrder || orderPhone10.length !== 10 || orderPhone10 !== cleanReqPhone) {
          return res.status(404).json({ success: false, error: "Order not found." });
        }

        res.setHeader("Cache-Control", "no-store");
        return res.status(200).json({
          success: true,
          data: {
            id: trackedOrder.id,
            order_number: trackedOrder.order_number,
            status: trackedOrder.status,
            delivery_status: trackedOrder.delivery_status ?? null,
            payment_status: trackedOrder.payment_status ?? null,
            ticket_status: trackedOrder.ticket_status ?? null,
            order_type: trackedOrder.order_type ?? null,
            accepted_at: trackedOrder.accepted_at ?? null,
            updated_at: trackedOrder.updated_at ?? null,
            created_at: trackedOrder.created_at ?? null
          }
        });
      }

      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: "Unauthorized. Authentication required to retrieve orders."
        });
      }

      const {
        status,
        orderType,
        tableNumber,
        limit,
        pageSize,
        page,
        offset,
        startDate,
        endDate,
        from,
        to
      } = req.query || {};

      let query = supabase.from("orders").select("*, items:order_items(*)", { count: "exact" });

      // If customer, only permit viewing own orders
      if (!isStaff) {
        query = query.eq("user_id", currentUser.id);
      } else {
        if (normalizeBackendRole(userRole) === "delivery" && authState.staffId) {
          query = query.eq("assigned_delivery_partner_id", authState.staffId);
        }
        if (status) {
          const s = String(status).toLowerCase().trim();
          if (s === "closed" || s === "settled") {
            query = query.or("status.in.(delivered,completed,closed,cancelled),payment_status.eq.paid");
          } else {
            query = query.eq("status", sanitizeOrderStatus(s));
          }
        }
        if (orderType) query = query.eq("order_type", orderType);
        if (tableNumber) query = query.eq("table_number", parseInt(tableNumber, 10));
      }

      // Date range filtering with timezone safety
      const startFilter = startDate || from;
      const endFilter = endDate || to;
      if (startFilter) query = query.gte("created_at", startFilter);
      if (endFilter) query = query.lte("created_at", endFilter);

      query = query.order("created_at", { ascending: false });

      // Pagination & offset resolution
      const parsedPage = Math.max(1, parseInt(page, 10) || 1);
      const rawLimit = parseInt(pageSize || limit, 10);
      const resolvedSize = Math.min(Math.max(1, isNaN(rawLimit) ? 100 : rawLimit), 1000);
      const startOffset = offset !== undefined && !isNaN(parseInt(offset, 10))
        ? parseInt(offset, 10)
        : (parsedPage - 1) * resolvedSize;

      query = query.range(startOffset, startOffset + resolvedSize - 1);

      const { data: orders, error: getErr, count } = await query;
      if (getErr) throw new Error(getErr.message);

      return res.status(200).json({
        success: true,
        count: orders ? orders.length : 0,
        totalCount: typeof count === "number" ? count : (orders ? orders.length : 0),
        page: parsedPage,
        pageSize: resolvedSize,
        data: orders || []
      });
    }

    // ─────────────────────────────────────────────────────────────
    // 3. PATCH / PUT: Update Order Status (Staff Only)
    // ─────────────────────────────────────────────────────────────
    if (req.method === "PATCH" || req.method === "PUT") {
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: "Unauthorized. Staff authentication required to update orders."
        });
      }

      if (!isStaff) {
        return res.status(403).json({
          success: false,
          error: `Forbidden. Role '${userRole}' is not authorized to modify orders.`
        });
      }

      const {
        id,
        order_number,
        status,
        payment_status,
        delivery_status,
        notes,
        ticket_status,
        action: patchAction,
        reason: rawReason,
        manager_pin: rawManagerPin,
        updated_items,
        updated_fields
      } = req.body || {};

      if (!id && !order_number) {
        return res.status(400).json({ success: false, error: "Order id or order_number is required for update." });
      }

      const normalizedRole = normalizeBackendRole(userRole);
      const normalizedPatchAction = String(patchAction || "").toLowerCase().trim();
      const isVoidRequest =
        normalizedPatchAction === "void" ||
        String(payment_status || "").toLowerCase().trim() === "refunded";
      const isAmendRequest = normalizedPatchAction === "amend";

      // Server-side Manager / Owner / Admin Authorization (or verified Manager PIN override for Cashier)
      let verifiedPinAuthorizer = null;
      if (isVoidRequest || isAmendRequest) {
        let authorizedForVoidAmend = ["owner", "manager", "admin"].includes(normalizedRole);

        if (!authorizedForVoidAmend && normalizedRole === "cashier") {
          const candidatePin = String(rawManagerPin || req.body?.pin || req.body?.override_pin || "").trim();
          if (candidatePin.length >= 4) {
            try {
              const { data: pinRes, error: pinErr } = await supabase.rpc("verify_staff_pin", {
                p_pin: candidatePin
              });
              if (!pinErr && pinRes?.success && pinRes?.staff) {
                const pinRole = normalizeBackendRole(pinRes.staff.role_name || pinRes.staff.role || "");
                const hasOverridePerm =
                  ["owner", "admin", "manager"].includes(pinRole) ||
                  Boolean(pinRes.pos_permissions?.void_discount) ||
                  Boolean(pinRes.backoffice_permissions?.void_discount);
                if (hasOverridePerm) {
                  authorizedForVoidAmend = true;
                  verifiedPinAuthorizer = pinRes.staff;
                }
              }
            } catch (pinCheckErr) {
              console.warn("[Orders Manager PIN Verification Warning]:", pinCheckErr.message);
            }
          }
        }

        if (!authorizedForVoidAmend) {
          return res.status(403).json({
            success: false,
            code: "FORBIDDEN",
            error: `Forbidden. Role '${userRole}' is not authorized to ${isVoidRequest ? "void" : "amend"} closed financial invoices. Manager authorization or valid Manager PIN required.`
          });
        }

        const cleanReason = String(rawReason || "").trim();
        if (cleanReason.length < 3) {
          return res.status(400).json({
            success: false,
            code: "REASON_REQUIRED",
            error: `REASON_REQUIRED: A recorded reason (minimum 3 characters) is required to ${isVoidRequest ? "void" : "amend"} a closed financial invoice.`
          });
        }

        if (isAmendRequest && (!Array.isArray(updated_items) || updated_items.length === 0)) {
          return res.status(400).json({
            success: false,
            code: "ITEMS_REQUIRED",
            error: "ITEMS_REQUIRED: An amended invoice must contain at least one item. Use void_closed_order_atomic to void the entire invoice."
          });
        }
      }

      // Fetch current order state (including idempotency_key & customer fields)
      const isUuidLookup = Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(id));
      const buildOrderCheckQuery = (columns) => {
        let q = supabase.from("orders").select(columns);
        if (id) {
          if (isUuidLookup) q = q.eq("id", id);
          else q = q.eq("order_number", Number(id) || 0);
        } else {
          q = q.eq("order_number", Number(order_number) || 0);
        }
        if (!isUuidLookup && typeof q.order === "function") {
          q = q.order("created_at", { ascending: false });
        }
        return q;
      };

      let checkQ = buildOrderCheckQuery(
        "id, order_number, payment_status, status, ticket_status, delivery_status, payment_method, notes, idempotency_key, user_id, customer_name, customer_phone"
      );
      let { data: currentOrders, error: checkErr } = await checkQ.limit(1);

      if (
        checkErr &&
        (checkErr.code === "PGRST204" ||
          (checkErr.message || "").includes("ticket_status") ||
          (checkErr.message || "").includes("idempotency_key") ||
          (checkErr.message || "").includes("delivery_status"))
      ) {
        const legacyQ = buildOrderCheckQuery(
          "id, order_number, payment_status, status, payment_method, notes, user_id, customer_name, customer_phone"
        );
        const legacyRes = await legacyQ.limit(1);
        currentOrders = legacyRes.data;
      }

      const currentOrder = currentOrders && currentOrders.length > 0 ? currentOrders[0] : null;

      if (!currentOrder) {
        return res.status(404).json({ success: false, error: "Order not found." });
      }

      // Check for Idempotency Key
      const reqIdempotencyKey = (
        req.headers["x-idempotency-key"] ||
        req.body?.idempotency_key ||
        req.body?.idempotencyKey ||
        ""
      ).trim() || null;

      // Auditable Void / Amendment Execution via Atomic Server-Side RPCs
      if (isVoidRequest) {
        const cleanReason = String(rawReason || "").trim();
        const alreadyVoided =
          String(currentOrder.payment_status || "").toLowerCase() === "refunded" ||
          String(currentOrder.notes || "").includes("[VOIDED]");

        if (alreadyVoided) {
          if (reqIdempotencyKey && String(currentOrder.idempotency_key || "") === reqIdempotencyKey) {
            return res.status(200).json({
              success: true,
              idempotent_replay: true,
              data: currentOrder,
              message: "Order already voided (idempotent replay)"
            });
          }
          return res.status(409).json({
            success: false,
            code: "ORDER_ALREADY_VOIDED",
            error: `ORDER_ALREADY_VOIDED: Order #${currentOrder.order_number} has already been voided.`
          });
        }

        const auditReason = verifiedPinAuthorizer
          ? `${cleanReason} [PIN_AUTH: ${verifiedPinAuthorizer.name || verifiedPinAuthorizer.id}]`
          : cleanReason;

        const { data: voidRes, error: voidErr } = await supabase.rpc("void_closed_order_atomic", {
          p_order_id: currentOrder.id,
          p_reason: auditReason,
          p_idempotency_key: reqIdempotencyKey
        });

        if (voidErr) {
          const msg = voidErr.message || "";
          if (msg.includes("ORDER_ALREADY_VOIDED")) {
            return res.status(409).json({ success: false, code: "ORDER_ALREADY_VOIDED", error: msg });
          }
          if (msg.includes("FORBIDDEN")) {
            return res.status(403).json({ success: false, code: "FORBIDDEN", error: msg });
          }
          if (msg.includes("REASON_REQUIRED")) {
            return res.status(400).json({ success: false, code: "REASON_REQUIRED", error: msg });
          }
          return res.status(400).json({ success: false, error: msg });
        }

        return res.status(200).json({
          success: true,
          idempotent_replay: Boolean(voidRes?.idempotent_replay),
          data: voidRes,
          message: voidRes?.message || "Invoice voided and recorded in financial audit log"
        });
      }

      if (isAmendRequest) {
        const cleanReason = String(rawReason || "").trim();
        const { data: amendRes, error: amendErr } = await supabase.rpc("amend_closed_order_atomic", {
          p_order_id: currentOrder.id,
          p_updated_items: updated_items,
          p_updated_fields: updated_fields || {},
          p_reason: cleanReason,
          p_idempotency_key: reqIdempotencyKey
        });

        if (amendErr) {
          const msg = amendErr.message || "";
          if (msg.includes("ORDER_ALREADY_VOIDED")) {
            return res.status(409).json({ success: false, code: "ORDER_ALREADY_VOIDED", error: msg });
          }
          if (msg.includes("FORBIDDEN")) {
            return res.status(403).json({ success: false, code: "FORBIDDEN", error: msg });
          }
          if (msg.includes("REASON_REQUIRED") || msg.includes("ITEMS_REQUIRED")) {
            return res.status(400).json({ success: false, code: "REASON_REQUIRED", error: msg });
          }
          return res.status(400).json({ success: false, error: msg });
        }

        return res.status(200).json({
          success: true,
          idempotent_replay: Boolean(amendRes?.idempotent_replay),
          data: amendRes,
          message: amendRes?.message || "Closed invoice amended and recorded in financial audit log"
        });
      }

      // Role enforcement on PATCH /api/orders:
      // Only owner, admin, manager, cashier can mark orders paid/refunded or CLOSED/PAID
      if (!BILLING_SETTLE_ROLES.has(normalizedRole)) {
        const targetPay = payment_status ? sanitizePaymentStatus(payment_status) : "";
        const targetTicket = ticket_status ? String(ticket_status).toUpperCase().trim() : "";

        if (normalizedRole === "kitchen") {
          if (payment_status || ticket_status) {
            return res.status(403).json({
              success: false,
              code: "FORBIDDEN",
              error: "Forbidden. Kitchen staff cannot alter payment or ticket billing status."
            });
          }
          if (status && !["preparing", "ready", "delivered"].includes(sanitizeOrderStatus(status))) {
            return res.status(403).json({
              success: false,
              code: "FORBIDDEN",
              error: "Forbidden. Kitchen staff can only transition orders to preparing, ready, or delivered."
            });
          }
        } else if (
          normalizedRole === "data_user" ||
          ["paid", "refunded"].includes(targetPay) ||
          ["CLOSED", "PAID"].includes(targetTicket)
        ) {
          return res.status(403).json({
            success: false,
            code: "FORBIDDEN",
            error: `Forbidden. Role '${normalizedRole}' is not authorized to mark orders paid or close bills.`
          });
        }
      }

      // Explicit Payment State Transition Enforcement:
      if (payment_status && userRole !== "kitchen") {
        const targetPayStatus = sanitizePaymentStatus(payment_status);
        const currPayStatus = currentOrder.payment_status || "unpaid";

        if (!isValidPaymentTransition(currPayStatus, targetPayStatus)) {
          return res.status(400).json({
            success: false,
            error: `Invalid payment state transition from '${currPayStatus}' to '${targetPayStatus}'. Settled 'paid' orders cannot be reverted to 'unpaid'. Use 'refunded' if reversing payment.`
          });
        }
      }

      // Explicit Fulfillment State Transition Enforcement:
      if (status) {
        const targetFulfillStatus = sanitizeOrderStatus(status);
        const currFulfillStatus = currentOrder.status || "pending";

        if (targetFulfillStatus === "cancelled" && (currentOrder.payment_status === "paid" || currentOrder.ticket_status === "CLOSED" || currFulfillStatus === "delivered")) {
          return res.status(400).json({
            success: false,
            error: `Cannot cancel Order #${currentOrder.order_number} because it is already paid or closed.`
          });
        }

        if (!isValidFulfillmentTransition(currFulfillStatus, targetFulfillStatus, userRole)) {
          return res.status(400).json({
            success: false,
            error: `Invalid fulfillment state transition from '${currFulfillStatus}' to '${targetFulfillStatus}'.`
          });
        }
      }

      // Explicit Ticket Lifecycle State Transition Enforcement:
      if (ticket_status && userRole !== "kitchen") {
        const targetTicketStatus = String(ticket_status).toUpperCase().trim();
        const currTicketStatus = String(currentOrder.ticket_status || "OPEN").toUpperCase().trim();

        if (targetTicketStatus === "CANCELLED" && (currentOrder.payment_status === "paid" || currTicketStatus === "CLOSED" || currentOrder.status === "delivered")) {
          return res.status(400).json({
            success: false,
            error: `Cannot cancel Order #${currentOrder.order_number} because it is already paid or closed.`
          });
        }

        if (!isValidTicketTransition(currTicketStatus, targetTicketStatus)) {
          return res.status(400).json({
            success: false,
            error: `Invalid ticket lifecycle state transition from '${currTicketStatus}' to '${targetTicketStatus}'.`
          });
        }
      }

      // Mandatory Hold-Bill Cash vs Online/UPI Gate:
      // HOLD -> CLOSED/PAID MUST explicitly provide payment_method in ['cash','upi','card','mixed'] AND payment_confirmed_by_cashier === true
      const currentIsHold =
        String(currentOrder.ticket_status || "").toUpperCase() === "HOLD" ||
        String(currentOrder.status || "").toLowerCase() === "hold";
      const targetTicketUpper = String(ticket_status || "").toUpperCase().trim();
      const targetPayClean = payment_status ? sanitizePaymentStatus(payment_status) : "";
      const isHoldSettlement =
        currentIsHold &&
        (targetTicketUpper === "CLOSED" || targetTicketUpper === "PAID" || targetPayClean === "paid");

      if (isHoldSettlement) {
        const rawPm = String(req.body?.payment_method || "").toLowerCase().trim();
        const normPm = rawPm === "online" ? "upi" : rawPm;
        if (!HOLD_SETTLE_PAYMENT_METHODS.has(normPm) || req.body?.payment_confirmed_by_cashier !== true) {
          return res.status(400).json({
            success: false,
            code: "PAYMENT_CONFIRMATION_REQUIRED",
            error:
              "Cashier must explicitly select payment_method (cash, upi, card, or mixed) and set payment_confirmed_by_cashier: true to settle a held order."
          });
        }
      }

      // Concurrency Control for Final Bill Settlement (Prevents two cashiers from settling the same order)
      const isSettling = (targetTicketUpper === "CLOSED" || targetTicketUpper === "PAID" || targetPayClean === "paid") &&
                         (status === "delivered" || currentOrder.status === "delivered" || targetTicketUpper === "CLOSED" || targetTicketUpper === "PAID");

      if (isSettling) {
        if (currentOrder.status === "cancelled" || currentOrder.ticket_status === "CANCELLED") {
          return res.status(400).json({
            success: false,
            code: "ORDER_CANCELLED",
            error: `Order #${currentOrder.order_number} is cancelled and cannot be settled.`
          });
        }

        if (currentOrder.ticket_status === "CLOSED" && currentOrder.payment_status === "paid") {
          // Idempotency check: if replaying with identical key, return existing settlement
          if (reqIdempotencyKey && currentOrder.idempotency_key === reqIdempotencyKey) {
            return res.status(200).json({
              success: true,
              idempotent_replay: true,
              message: "Order already settled",
              data: currentOrder
            });
          }
          return res.status(409).json({
            success: false,
            code: "ORDER_ALREADY_SETTLED",
            error: `Order #${currentOrder.order_number} has already been settled and closed by another cashier.`
          });
        }

        // Try atomic settle RPC with row-level locking (FOR UPDATE)
        try {
          const { data: settleRes, error: settleErr } = await supabase.rpc("settle_order_atomic", {
            p_order_id: currentOrder.id,
            p_payment_method: req.body.payment_method || currentOrder.payment_method || "cash",
            p_notes: notes || currentOrder.notes || null,
            p_idempotency_key: reqIdempotencyKey
          });

          if (!settleErr && settleRes && settleRes.success) {
            const { data: refreshed } = await supabase
              .from("orders")
              .select("*, items:order_items(*)")
              .eq("id", currentOrder.id)
              .limit(1);

            const settledRecord = refreshed && refreshed.length > 0 ? refreshed[0] : currentOrder;
            if (!settledRecord.invoice_number && settleRes.invoice_number) {
              settledRecord.invoice_number = settleRes.invoice_number;
            }
            if (!settledRecord.sac_code) {
              settledRecord.sac_code = settleRes.sac_code || SAC_RESTAURANT_SERVICE;
            }
            await insertCustomerOrderNotification(settledRecord, {
              prevStatus: currentOrder.status,
              prevTicketStatus: currentOrder.ticket_status,
              prevDeliveryStatus: currentOrder.delivery_status
            });
            const settledItemNames = Array.isArray(settledRecord?.items)
              ? settledRecord.items.map((it) => it.item_name || it.name).filter(Boolean)
              : [];
            if (settledItemNames.length > 0) {
              checkAndTriggerLowStockAlerts(settledItemNames, {
                triggerSource: `Order #${settledRecord.order_number || settledRecord.id} settlement`
              }).catch((alertErr) => {
                console.warn("[Low-Stock Alert Notice]:", alertErr.message);
              });
            }

            return res.status(200).json({
              success: true,
              idempotent_replay: Boolean(settleRes.idempotent_replay),
              data: settledRecord,
              message: "Order settled and closed successfully"
            });
          }

          if (settleErr) {
            const errMsg = settleErr.message || "";
            if (errMsg.includes("ORDER_ALREADY_SETTLED")) {
              return res.status(409).json({
                success: false,
                code: "ORDER_ALREADY_SETTLED",
                error: `Order #${currentOrder.order_number} has already been settled and closed by another cashier.`
              });
            }
            if (errMsg.includes("ORDER_CANCELLED")) {
              return res.status(400).json({
                success: false,
                code: "ORDER_CANCELLED",
                error: errMsg
              });
            }
            if (errMsg.includes("FORBIDDEN")) {
              return res.status(403).json({
                success: false,
                code: "FORBIDDEN",
                error: errMsg
              });
            }
            if (errMsg.includes("ORDER_NOT_FOUND")) {
              return res.status(404).json({
                success: false,
                code: "ORDER_NOT_FOUND",
                error: errMsg
              });
            }
            return res.status(500).json({
              success: false,
              code: "SETTLEMENT_FAILED",
              error: errMsg || "Atomic settlement RPC failed."
            });
          }

          return res.status(400).json({
            success: false,
            code: settleRes?.code || "SETTLEMENT_FAILED",
            error: settleRes?.error || "Atomic settlement was rejected."
          });
        } catch (rpcEx) {
          console.error("[settle_order_atomic RPC Error]:", rpcEx.message);
          return res.status(500).json({
            success: false,
            code: "SETTLEMENT_FAILED",
            error: rpcEx.message || "Atomic settlement error."
          });
        }
      }

      const updatePayload = { updated_at: new Date().toISOString() };
      if (status) {
        updatePayload.status = sanitizeOrderStatus(status);
        if (updatePayload.status === "confirmed" && currentOrder.status !== "confirmed") {
          updatePayload.accepted_at = new Date().toISOString();
        }
        if (updatePayload.status === "cancelled") {
          updatePayload.ticket_status = "CANCELLED";
        }
      }
      if (payment_status && userRole !== "kitchen") updatePayload.payment_status = sanitizePaymentStatus(payment_status);
      if (req.body.payment_method && userRole !== "kitchen") {
        const pm = String(req.body.payment_method).toLowerCase().trim();
        if (["cash", "upi", "card", "pay_later", "mixed"].includes(pm)) {
          updatePayload.payment_method = pm;
        }
      }
      if (req.body.txn_ref) {
        updatePayload.txn_ref = String(req.body.txn_ref).trim();
      }
      if (notes !== undefined) updatePayload.notes = notes;
      if (ticket_status && userRole !== "kitchen") {
        updatePayload.ticket_status = ticket_status;
        if (String(ticket_status).toUpperCase().trim() === "CANCELLED") {
          updatePayload.status = "cancelled";
        }
      }
      if (delivery_status) {
        const cleanDelStatus = String(delivery_status).toLowerCase().trim();
        if (VALID_DELIVERY_STATUSES.has(cleanDelStatus)) {
          updatePayload.delivery_status = cleanDelStatus;
        }
      }
      if (reqIdempotencyKey) updatePayload.idempotency_key = reqIdempotencyKey;

      const runUpdate = (payload) => {
        let q = supabase.from("orders").update(payload);
        if (id) {
          const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(id);
          if (isUuid) q = q.eq("id", id);
          else q = q.eq("order_number", Number(id) || 0);
        } else {
          q = q.eq("order_number", Number(order_number) || 0);
        }
        if (isSettling) {
          // Atomic concurrency guard: do not overwrite if already closed
          q = q.neq("ticket_status", "CLOSED");
        }
        return q.select("*, items:order_items(*)");
      };

      let { data: updated, error: updErr } = await runUpdate(updatePayload);

      if (updErr && updErr.message && (updErr.message.includes("ticket_status") || updErr.message.includes("idempotency_key") || updErr.message.includes("accepted_at"))) {
        if (updErr.message.includes("ticket_status")) delete updatePayload.ticket_status;
        if (updErr.message.includes("idempotency_key")) delete updatePayload.idempotency_key;
        if (updErr.message.includes("accepted_at")) delete updatePayload.accepted_at;
        const retry = await runUpdate(updatePayload);
        updated = retry.data;
        updErr = retry.error;
      }

      if (updErr || !updated || updated.length === 0) {
        if (isSettling) {
          const { data: conflictCheck } = await checkQ.limit(1);
          if (conflictCheck && conflictCheck.length > 0 && conflictCheck[0].ticket_status === "CLOSED") {
            return res.status(409).json({
              success: false,
              code: "ORDER_ALREADY_SETTLED",
              error: `Order #${currentOrder.order_number} was just settled and closed by another cashier.`
            });
          }
        }
        return res.status(404).json({ success: false, error: "Order not found or update failed." });
      }

      const updatedOrder = updated[0];

      // Insert customer notification whenever status, ticket_status, or delivery_status changes
      await insertCustomerOrderNotification(updatedOrder, {
        prevStatus: currentOrder.status,
        prevTicketStatus: currentOrder.ticket_status,
        prevDeliveryStatus: currentOrder.delivery_status
      });

      if (updatedOrder.status === "delivered" || updatedOrder.status === "confirmed") {
        await processOrderInventoryDeduction(updatedOrder);
        const deductedItemNames = Array.isArray(updatedOrder.items)
          ? updatedOrder.items.map((it) => it.item_name || it.name).filter(Boolean)
          : [];
        checkAndTriggerLowStockAlerts(deductedItemNames.length > 0 ? deductedItemNames : null, {
          triggerSource: `Order #${updatedOrder.order_number || updatedOrder.id} inventory deduction`
        }).catch((alertErr) => {
          console.warn("[Low-Stock Alert Notice]:", alertErr.message);
        });
      }

      // Enqueue external Google Sheets sync into Transactional Outbox (sync_queue)
      if (isSettling) {
        try {
          await supabase.from("sync_queue").insert([
            {
              entity_type: "google_sheet",
              entity_id: String(updatedOrder.id),
              payload: {
                order_id: updatedOrder.id,
                order_number: updatedOrder.order_number,
                total_amount: updatedOrder.total_amount,
                order_type: updatedOrder.order_type,
                payment_method: updatedOrder.payment_method,
                table_number: updatedOrder.table_number,
                customer_name: updatedOrder.customer_name,
                settled_at: new Date().toISOString()
              },
              status: "pending",
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            }
          ]);
        } catch (queueErr) {
          console.warn("[Sync Queue Notice]:", queueErr.message);
        }
      }

      // Record payment status audit history (guarded against duplicates)
      if (updatePayload.payment_status && updatePayload.payment_status !== currentOrder.payment_status) {
        try {
          const { data: existingPh } = await supabase
            .from("payment_history")
            .select("id")
            .eq("order_id", updatedOrder.id)
            .eq("new_status", updatePayload.payment_status)
            .limit(1);

          if (!existingPh || existingPh.length === 0) {
            await supabase.from("payment_history").insert([
              {
                order_id: updatedOrder.id,
                previous_status: currentOrder.payment_status || "unpaid",
                new_status: updatePayload.payment_status,
                notes: `Staff update by ${userRole} (${currentUser?.email || currentUser?.id})`,
                reason: "staff_status_update",
                changed_by: currentUser?.id || "staff_manual_update",
                created_at: new Date().toISOString()
              }
            ]);
          }
        } catch (phErr) {
          console.warn("[Payment History Audit Warning]:", phErr.message);
        }
      }

      return res.status(200).json({
        success: true,
        data: updatedOrder
      });
    }

    // ─────────────────────────────────────────────────────────────
    // 4. DELETE: Auditable Void for Financial Orders (Manager / Owner / Admin Only)
    // ─────────────────────────────────────────────────────────────
    if (req.method === "DELETE") {
      if (!currentUser) {
        return res.status(401).json({
          success: false,
          error: "Unauthorized. Staff credentials required to delete orders."
        });
      }

      if (!["owner", "manager", "admin"].includes(userRole)) {
        return res.status(403).json({
          success: false,
          code: "FORBIDDEN",
          error: `Forbidden. Role '${userRole}' lacks permission to delete or void orders. Manager authorization required.`
        });
      }

      const bodyData = req.body || {};
      const queryData = req.query || {};
      const targetId = bodyData.id || queryData.id;
      const targetNum = bodyData.order_number || queryData.order_number;
      const cleanReason = String(bodyData.reason || queryData.reason || "").trim();
      const idempotencyKey = (
        req.headers["x-idempotency-key"] ||
        bodyData.idempotency_key ||
        bodyData.idempotencyKey ||
        ""
      ).trim() || null;

      if (!targetId && !targetNum) {
        return res.status(400).json({ success: false, error: "Order id or order_number is required for deletion." });
      }

      if (cleanReason.length < 3) {
        return res.status(400).json({
          success: false,
          code: "REASON_REQUIRED",
          error: "REASON_REQUIRED: A recorded reason (minimum 3 characters) is required to void an order. Financial invoices cannot be deleted without a recorded void reason."
        });
      }

      // Inspect target order first to prevent hard deletion of closed/paid financial invoices
      const isDelUuid = Boolean(targetId && /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(targetId));
      let lookupQ = supabase.from("orders").select("id, order_number, status, payment_status, ticket_status, notes, idempotency_key");
      if (targetId) {
        if (isDelUuid) lookupQ = lookupQ.eq("id", targetId);
        else lookupQ = lookupQ.eq("order_number", Number(targetId) || 0);
      } else {
        lookupQ = lookupQ.eq("order_number", Number(targetNum) || 0);
      }
      if (!isDelUuid && typeof lookupQ.order === "function") {
        lookupQ = lookupQ.order("created_at", { ascending: false });
      }

      const { data: existingRows } = await lookupQ.limit(1);
      const existingOrder = existingRows && existingRows.length > 0 ? existingRows[0] : null;
      if (!existingOrder) {
        return res.status(404).json({ success: false, error: "Order not found." });
      }

      // Closed/settled/refunded financial invoices must NEVER be hard-deleted; execute auditable void RPC
      const isFinancialInvoice =
        String(existingOrder.ticket_status || "").toUpperCase() === "CLOSED" ||
        ["paid", "refunded"].includes(String(existingOrder.payment_status || "").toLowerCase()) ||
        String(existingOrder.status || "").toLowerCase() === "delivered" ||
        String(existingOrder.notes || "").includes("[VOIDED]");

      if (isFinancialInvoice) {
        const { data: voidRes, error: voidErr } = await supabase.rpc("void_closed_order_atomic", {
          p_order_id: existingOrder.id,
          p_reason: cleanReason,
          p_idempotency_key: idempotencyKey
        });

        if (voidErr) {
          const msg = voidErr.message || "";
          if (msg.includes("ORDER_ALREADY_VOIDED")) {
            return res.status(409).json({ success: false, code: "ORDER_ALREADY_VOIDED", error: msg });
          }
          if (msg.includes("FORBIDDEN")) {
            return res.status(403).json({ success: false, code: "FORBIDDEN", error: msg });
          }
          if (msg.includes("REASON_REQUIRED")) {
            return res.status(400).json({ success: false, code: "REASON_REQUIRED", error: msg });
          }
          return res.status(400).json({ success: false, error: msg });
        }

        return res.status(200).json({
          success: true,
          voided: true,
          idempotent_replay: Boolean(voidRes?.idempotent_replay),
          message: voidRes?.message || "Closed financial invoice voided and recorded in audit log (original invoice preserved)",
          data: voidRes
        });
      }

      // Non-settled open/draft order: cancel auditable state rather than destroying invoice trail
      const { data, error } = await supabase
        .from("orders")
        .update({
          status: "cancelled",
          ticket_status: "CANCELLED",
          notes: `${existingOrder.notes || ""} [CANCEL_REASON: ${cleanReason}]`.trim(),
          updated_at: new Date().toISOString()
        })
        .eq("id", existingOrder.id)
        .select();
      if (error) throw error;

      return res.status(200).json({
        success: true,
        message: "Order cancelled with recorded reason",
        data: data ? data[0] : null
      });
    }

    return res.status(405).json({ success: false, error: "Method not allowed" });
  } catch (error) {
    console.error("[Supabase Orders API Error]:", error);
    return res.status(500).json({
      success: false,
      error: error.message || "Internal server error"
    });
  }
}
