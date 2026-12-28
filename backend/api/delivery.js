import { supabase } from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import {
  authenticateUser,
  hasRequiredRole,
  hasSectionAccess,
  normalizeBackendRole
} from "./lib/auth-middleware.js";
import { sendSuccess, sendError, applyCorsAndHandleOptions } from "./lib/api-response.js";
import { getDeliveryPricingAndMedia, computeDistanceDeliveryFee } from "./lib/delivery-pricing.js";

const ALLOWED_MILESTONES = new Set(["accepted", "picked_up", "out_for_delivery", "delivered"]);
const FORBIDDEN_REJECT_STATUSES = new Set(["reject", "rejected", "decline", "declined"]);

const DELIVERY_ORDER_SELECT =
  "id, order_number, customer_name, customer_phone, total_amount, subtotal_amount, delivery_fee, status, payment_status, payment_method, notes, latitude, longitude, landmark, delivery_notes, location_verified, order_type, assigned_delivery_partner_id, delivery_status, delivery_assigned_at, delivery_picked_up_at, delivery_delivered_at, delivery_collected_amount, delivery_payment_mode, delivery_settled_at, accepted_at, created_at, updated_at, items:order_items(*)";

const OPTIONAL_ORDER_DELIVERY_COLUMNS = [
  "accepted_at",
  "assigned_delivery_partner_id",
  "delivery_status",
  "delivery_assigned_at",
  "delivery_picked_up_at",
  "delivery_delivered_at",
  "delivery_collected_amount",
  "delivery_payment_mode",
  "delivery_settled_at",
  "delivery_settled_by",
  "settled_at"
];

// Live Rider GPS coordinate store (keyed by riderId)
const riderLocationStore = new Map();

export function getStoredRiderLocation(riderId) {
  if (!riderId) return null;
  const entry = riderLocationStore.get(String(riderId));
  return entry ? { ...entry } : null;
}

export function getAllStoredRiderLocations() {
  const out = {};
  for (const [k, v] of riderLocationStore.entries()) {
    out[k] = { ...v };
  }
  return out;
}

export function clearStoredRiderLocations() {
  riderLocationStore.clear();
}

function isMissingSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.message || "");
  return (
    code === "PGRST204" ||
    code === "PGRST205" ||
    code === "42P01" ||
    code === "42703" ||
    /schema cache|does not exist|Could not find the/i.test(msg)
  );
}

/**
 * Schema-safe orders.update helper: strips unmigrated optional columns on PGRST204/42703 and retries.
 */
async function safeUpdateOrder(orderId, patch) {
  let payload = { ...patch };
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

/**
 * Schema-safe GET of delivery orders (falls back to select('*') if delivery columns aren't migrated yet).
 */
async function fetchDeliveryOrdersSafe() {
  const { data, error } = await supabase
    .from("orders")
    .select(DELIVERY_ORDER_SELECT)
    .eq("order_type", "delivery")
    .order("created_at", { ascending: false })
    .limit(150);

  if (!error) return { data: data || [], error: null };
  if (!isMissingSchemaError(error)) return { data: null, error };

  const fallback = await supabase
    .from("orders")
    .select("*, items:order_items(*)")
    .eq("order_type", "delivery")
    .order("created_at", { ascending: false })
    .limit(150);
  if (!fallback.error) return { data: fallback.data || [], error: null };

  const minimal = await supabase
    .from("orders")
    .select("*")
    .eq("order_type", "delivery")
    .order("created_at", { ascending: false })
    .limit(150);
  return { data: minimal.data || [], error: minimal.error || null };
}

async function fetchDeliverySettingsSafe() {
  try {
    const { data, error } = await supabase
      .from("store_settings")
      .select("store_id, default_delivery_partner_id, google_maps_enabled")
      .limit(1);
    if (!error && Array.isArray(data) && data.length > 0) {
      return {
        defaultDeliveryPartnerId: data[0].default_delivery_partner_id || null,
        googleMapsEnabled: Boolean(data[0].google_maps_enabled)
      };
    }
  } catch {}

  try {
    const { data, error } = await supabase
      .from("printer_settings")
      .select("*")
      .limit(1);
    if (!error && Array.isArray(data) && data.length > 0) {
      return {
        defaultDeliveryPartnerId: data[0].default_delivery_partner_id || null,
        googleMapsEnabled: Boolean(data[0].google_maps_enabled)
      };
    }
  } catch {}

  return { defaultDeliveryPartnerId: null, googleMapsEnabled: false };
}

/**
 * Shared order-accept execution for Delivery Partner / Admin / Manager / Cashier.
 */
async function executeAcceptOrder(req, res, { auth, role, orderId, partnerId = null }) {
  if (!orderId) {
    return sendError(req, res, {
      status: 400,
      code: "ORDER_ID_REQUIRED",
      message: "orderId is required to accept a delivery order."
    });
  }

  const { data: existing, error: fetchErr } = await supabase
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .maybeSingle();

  if (fetchErr) throw fetchErr;
  if (!existing) {
    return sendError(req, res, {
      status: 404,
      code: "ORDER_NOT_FOUND",
      message: "Order not found."
    });
  }

  const currentStatus = String(existing.status || "pending").toLowerCase();
  if (currentStatus === "cancelled" || currentStatus === "delivered") {
    return sendError(req, res, {
      status: 400,
      code: "ORDER_NOT_ACCEPTABLE",
      message: `Cannot accept order because it is already '${currentStatus}'.`
    });
  }

  const assignedRiderId = existing.assigned_delivery_partner_id;
  if (
    role === "delivery" &&
    auth.staffId &&
    assignedRiderId &&
    String(assignedRiderId) !== String(auth.staffId)
  ) {
    return sendError(req, res, {
      status: 409,
      code: "ALREADY_ASSIGNED",
      message: "This order has already been accepted by another delivery partner."
    });
  }

  const nowIso = new Date().toISOString();
  const resolvedPartnerId = partnerId || auth.staffId || assignedRiderId || null;

  const patch = {
    status: currentStatus === "pending" ? "confirmed" : existing.status,
    delivery_status: "accepted",
    accepted_at: existing.accepted_at || nowIso,
    assigned_delivery_partner_id: resolvedPartnerId,
    delivery_assigned_at: existing.delivery_assigned_at || nowIso,
    updated_at: nowIso
  };

  const { data: updated, error: updErr } = await safeUpdateOrder(orderId, patch);
  if (updErr) throw updErr;

  return sendSuccess(
    req,
    res,
    {
      order: updated || { ...existing, ...patch },
      accepted_at: patch.accepted_at,
      delivery_status: "accepted",
      assigned_delivery_partner_id: resolvedPartnerId
    },
    { message: "Order accepted! Ready for pickup." }
  );
}

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  const rateCheck = checkRateLimit(req, { windowMs: 60000, maxRequests: 120, keyPrefix: "delivery-api" });
  if (!rateCheck.allowed) {
    return sendError(req, res, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rateCheck.resetInSeconds}s.`
    });
  }

  try {
    const auth = await authenticateUser(req);
    if (!auth.user) {
      return sendError(req, res, {
        status: 401,
        code: "UNAUTHORIZED",
        message: auth.error || "Authentication required."
      });
    }

    const role = normalizeBackendRole(auth.role);
    if (!hasRequiredRole(role, ["owner", "admin", "manager", "cashier", "delivery"])) {
      return sendError(req, res, {
        status: 403,
        code: "FORBIDDEN",
        message: `Role '${role || "anonymous"}' cannot access delivery operations.`
      });
    }

    if (role === "cashier" && !hasSectionAccess(auth, "cashier.delivery_dispatch")) {
      return sendError(req, res, {
        status: 403,
        code: "SECTION_DISABLED",
        message: "Delivery Partner Dispatch section is turned OFF for Cashier by Administrator."
      });
    }

    // ─────────────────────────────────────────────────────────────
    // GET /api/delivery
    // ─────────────────────────────────────────────────────────────
    if (req.method === "GET") {
      if (role === "delivery" && !hasSectionAccess(auth, "delivery.order_queue")) {
        return sendError(req, res, {
          status: 403,
          code: "SECTION_DISABLED",
          message: "Delivery Partner queue is turned OFF by Administrator."
        });
      }

      const [{ data: allDeliveryOrders, error: ordErr }, { deliveryPricing }] = await Promise.all([
        fetchDeliveryOrdersSafe(),
        getDeliveryPricingAndMedia(supabase)
      ]);
      if (ordErr) throw ordErr;

      const enrichOrderWithPricing = (o) => {
        const gpsMatch = String(o.notes || "").match(/\[GPS:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\]/i);
        const effLat =
          o.latitude != null && Number.isFinite(Number(o.latitude))
            ? Number(o.latitude)
            : gpsMatch && Number.isFinite(Number(gpsMatch[1]))
              ? Number(gpsMatch[1])
              : null;
        const effLng =
          o.longitude != null && Number.isFinite(Number(o.longitude))
            ? Number(o.longitude)
            : gpsMatch && Number.isFinite(Number(gpsMatch[2]))
              ? Number(gpsMatch[2])
              : null;
        const hasCoords = effLat !== null && effLng !== null;
        const hasDist = o.distance_km != null && Number.isFinite(Number(o.distance_km));
        const breakdown = computeDistanceDeliveryFee({
          latitude: hasCoords ? effLat : null,
          longitude: hasCoords ? effLng : null,
          distanceKm: hasDist ? Number(o.distance_km) : null,
          subtotal: Number(o.subtotal_amount ?? o.total_amount ?? 0),
          nowDate: o.created_at ? new Date(o.created_at) : new Date(),
          config: deliveryPricing
        });
        return {
          ...o,
          latitude: effLat,
          longitude: effLng,
          delivery_pricing_breakdown: breakdown
        };
      };

      const allList = (allDeliveryOrders || []).map(enrichOrderWithPricing);

      if (role === "delivery") {
        const riderKey = String(auth.staffId || auth.user?.id || "");
        // Show BOTH orders assigned to this rider AND unassigned active delivery orders ready to Accept!
        const visibleOrders = allList.filter((o) => {
          const assignedTo = o.assigned_delivery_partner_id ? String(o.assigned_delivery_partner_id) : null;
          if (assignedTo && riderKey && assignedTo === riderKey) return true;
          if (!assignedTo && !["delivered", "cancelled"].includes(String(o.status || "").toLowerCase())) {
            return true;
          }
          return false;
        });

        const unsettledCashAmount = visibleOrders.reduce((sum, o) => {
          if (
            o.status === "delivered" &&
            !o.delivery_settled_at &&
            (Number(o.delivery_collected_amount) > 0 || o.delivery_payment_mode === "cash")
          ) {
            return sum + (Number(o.delivery_collected_amount) || Number(o.total_amount) || 0);
          }
          return sum;
        }, 0);

        const pendingAcceptCount = visibleOrders.filter((o) => {
          const st = String(o.status || "").toLowerCase();
          const ds = String(o.delivery_status || "").toLowerCase();
          return (
            !["delivered", "cancelled"].includes(st) &&
            (!o.assigned_delivery_partner_id || st === "pending" || !ds || ds === "assigned")
          );
        }).length;

        return sendSuccess(req, res, {
          orders: visibleOrders,
          riderLocation: getStoredRiderLocation(riderKey),
          deliveryPricing,
          summary: {
            activeCount: visibleOrders.filter((o) => !["delivered", "cancelled"].includes(o.status)).length,
            pendingAcceptCount,
            deliveredCount: visibleOrders.filter((o) => o.status === "delivered").length,
            unsettledCashAmount: Math.round(unsettledCashAmount * 100) / 100
          }
        });
      }

      const [ridersRes, deliverySettings] = await Promise.all([
        supabase
          .from("admin_users")
          .select("id, name, phone, email, role, shift, status, is_active")
          .ilike("role", "%deliver%")
          .order("name", { ascending: true }),
        fetchDeliverySettingsSafe()
      ]);

      return sendSuccess(req, res, {
        orders: allList,
        riders: ridersRes?.data || [],
        defaultDeliveryPartnerId: deliverySettings.defaultDeliveryPartnerId,
        googleMapsEnabled: deliverySettings.googleMapsEnabled,
        deliveryPricing,
        riderLocations: getAllStoredRiderLocations()
      });
    }

    // ─────────────────────────────────────────────────────────────
    // POST / PATCH /api/delivery
    // ─────────────────────────────────────────────────────────────
    if (req.method === "PATCH" || req.method === "POST") {
      const body = req.body || {};
      const action = String(body.action || "").trim().toLowerCase();

      if (!action) {
        return sendError(req, res, {
          status: 400,
          code: "ACTION_REQUIRED",
          message: "Delivery action is required."
        });
      }

      // 1. Accept Delivery Order (Delivery Partner / Admin / Manager / Cashier)
      if (action === "accept_order") {
        return executeAcceptOrder(req, res, {
          auth,
          role,
          orderId: body.orderId,
          partnerId: body.partnerId || null
        });
      }

      // 2. Update Live Rider GPS Location
      if (action === "update_rider_location") {
        const lat = Number(body.latitude);
        const lng = Number(body.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_COORDINATES",
            message: "Valid latitude (-90..90) and longitude (-180..180) are required."
          });
        }

        const riderKey = String(auth.staffId || auth.user?.id || "rider");
        const nowIso = new Date().toISOString();
        const riderLocation = {
          riderId: riderKey,
          latitude: Math.round(lat * 1e6) / 1e6,
          longitude: Math.round(lng * 1e6) / 1e6,
          accuracy: Number.isFinite(Number(body.accuracy)) ? Math.round(Number(body.accuracy)) : null,
          heading: Number.isFinite(Number(body.heading)) ? Number(body.heading) : null,
          speed: Number.isFinite(Number(body.speed)) ? Number(body.speed) : null,
          orderId: body.orderId ? String(body.orderId) : null,
          updatedAt: nowIso
        };

        riderLocationStore.set(riderKey, riderLocation);

        return sendSuccess(req, res, { riderLocation }, { message: "Rider GPS location updated." });
      }

      // 3. Set Default Delivery Partner (Admin/Manager/Owner only)
      if (action === "set_default_partner") {
        if (!hasRequiredRole(role, ["owner", "admin", "manager"])) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: "Only Administrator or Manager can change the Default Delivery Partner."
          });
        }

        const partnerId = body.partnerId || null;
        if (partnerId) {
          const { data: riderRow, error: riderErr } = await supabase
            .from("admin_users")
            .select("id, is_active")
            .eq("id", partnerId)
            .maybeSingle();
          if (riderErr) throw riderErr;
          if (!riderRow || riderRow.is_active === false) {
            return sendError(req, res, {
              status: 404,
              code: "PARTNER_NOT_FOUND",
              message: "Active delivery partner account not found."
            });
          }
        }

        const nowIso = new Date().toISOString();
        const [storeUpd, printerUpd] = await Promise.all([
          supabase.from("store_settings").update({ default_delivery_partner_id: partnerId, updated_at: nowIso }).neq("store_id", "00000000-0000-0000-0000-000000000000"),
          supabase.from("printer_settings").update({ default_delivery_partner_id: partnerId, updated_at: nowIso }).eq("id", "default")
        ]);
        if (storeUpd.error && !isMissingSchemaError(storeUpd.error) && printerUpd.error && !isMissingSchemaError(printerUpd.error)) {
          throw storeUpd.error;
        }

        return sendSuccess(req, res, { defaultDeliveryPartnerId: partnerId }, { message: "Default Delivery Partner updated." });
      }

      // 4. Assign / Reassign Partner to an Order (Admin/Manager/Owner or authorized Cashier)
      if (action === "assign_partner") {
        if (!hasRequiredRole(role, ["owner", "admin", "manager", "cashier"])) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: "Unauthorized to assign delivery partners."
          });
        }
        const { orderId, partnerId } = body;
        if (!orderId || !partnerId) {
          return sendError(req, res, {
            status: 400,
            code: "MISSING_FIELDS",
            message: "orderId and partnerId are required."
          });
        }

        const nowIso = new Date().toISOString();
        const { data: updated, error: updErr } = await safeUpdateOrder(orderId, {
          assigned_delivery_partner_id: partnerId,
          delivery_status: "assigned",
          delivery_assigned_at: nowIso,
          updated_at: nowIso
        });

        if (updErr) throw updErr;
        if (!updated) {
          return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
        }
        return sendSuccess(req, res, { order: updated }, { message: "Delivery partner assigned." });
      }

      // 5. Update Delivery Progress (accepted -> picked_up -> out_for_delivery -> delivered; reject remains blocked)
      if (action === "update_status") {
        const { orderId, status, notes } = body;
        const cleanStatus = String(status || "").trim().toLowerCase();

        if (FORBIDDEN_REJECT_STATUSES.has(cleanStatus)) {
          return sendError(req, res, {
            status: 400,
            code: "REJECT_NOT_SUPPORTED",
            message: "Delivery partners cannot reject orders directly. Contact Admin/Cashier if an order must be reassigned."
          });
        }

        if (cleanStatus === "accept" || cleanStatus === "accepted") {
          return executeAcceptOrder(req, res, {
            auth,
            role,
            orderId,
            partnerId: body.partnerId || null
          });
        }

        if (!orderId || !ALLOWED_MILESTONES.has(cleanStatus)) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_DELIVERY_STATUS",
            message: "Valid orderId and status ('accepted', 'picked_up', 'out_for_delivery', or 'delivered') are required."
          });
        }

        if (role === "delivery" && auth.staffId) {
          const { data: ordCheck } = await supabase
            .from("orders")
            .select("*")
            .eq("id", orderId)
            .maybeSingle();
          if (!ordCheck) {
            return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
          }
          if (ordCheck.assigned_delivery_partner_id && String(ordCheck.assigned_delivery_partner_id) !== String(auth.staffId)) {
            return sendError(req, res, { status: 403, code: "FORBIDDEN", message: "Order is not assigned to you." });
          }
        }

        const { data: rpcData, error: rpcErr } = await supabase.rpc("update_delivery_order_progress", {
          p_order_id: orderId,
          p_delivery_status: cleanStatus,
          p_notes: notes || null
        });

        if (!rpcErr && rpcData) {
          return sendSuccess(req, res, rpcData, { message: `Delivery status updated to '${cleanStatus}'.` });
        }

        const nowIso = new Date().toISOString();
        const fallbackPatch = {
          delivery_status: cleanStatus,
          updated_at: nowIso
        };
        if (role === "delivery" && auth.staffId) {
          fallbackPatch.assigned_delivery_partner_id = auth.staffId;
        }
        if (cleanStatus === "picked_up") fallbackPatch.delivery_picked_up_at = nowIso;
        if (cleanStatus === "delivered") {
          fallbackPatch.delivery_delivered_at = nowIso;
          fallbackPatch.status = "delivered";
        }
        if (notes) fallbackPatch.delivery_notes = String(notes).trim().slice(0, 500);

        const { data: fallbackRow, error: fbErr } = await safeUpdateOrder(orderId, fallbackPatch);

        if (fbErr) throw fbErr;
        if (!fallbackRow) {
          return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
        }
        return sendSuccess(req, res, { order: fallbackRow }, { message: `Delivery status updated to '${cleanStatus}'.` });
      }

      // 6. Doorstep COD Cash / UPI Collection
      if (action === "collect_payment") {
        if (role === "delivery" && !hasSectionAccess(auth, "delivery.payment_collect")) {
          return sendError(req, res, {
            status: 403,
            code: "SECTION_DISABLED",
            message: "Doorstep payment collection is turned OFF by Administrator."
          });
        }

        const { orderId, paymentMode, amount, txnRef } = body;
        const cleanMode = String(paymentMode || "").trim().toLowerCase();
        if (!orderId || !["cash", "upi"].includes(cleanMode)) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_PAYMENT_MODE",
            message: "orderId and paymentMode ('cash' or 'upi') are required."
          });
        }

        const { data: orderRow, error: ordErr } = await supabase
          .from("orders")
          .select("*")
          .eq("id", orderId)
          .maybeSingle();

        if (ordErr) throw ordErr;
        if (!orderRow) {
          return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
        }
        if (role === "delivery" && auth.staffId && orderRow.assigned_delivery_partner_id && String(orderRow.assigned_delivery_partner_id) !== String(auth.staffId)) {
          return sendError(req, res, { status: 403, code: "FORBIDDEN", message: "Order is not assigned to you." });
        }

        const collected = amount !== undefined ? Math.max(0, Number(amount) || 0) : Number(orderRow.total_amount || 0);
        const nowIso = new Date().toISOString();

        const { data: settled, error: setErr } = await safeUpdateOrder(orderId, {
          delivery_collected_amount: collected,
          delivery_payment_mode: cleanMode,
          payment_status: "paid",
          payment_method: cleanMode,
          ...(txnRef ? { txn_ref: String(txnRef).trim().slice(0, 100) } : {}),
          settled_at: nowIso,
          updated_at: nowIso
        });

        if (setErr) throw setErr;
        return sendSuccess(req, res, { order: settled }, { message: `Collected ₹${collected} via ${cleanMode.toUpperCase()}.` });
      }

      // 7. Rider Cash Handover Settlement (Admin / Cashier)
      if (action === "settle_handover") {
        if (!hasRequiredRole(role, ["owner", "admin", "manager", "cashier"])) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: "Only Admin, Manager, or Cashier can confirm rider cash handover."
          });
        }

        const { riderId, notes } = body;
        if (!riderId) {
          return sendError(req, res, { status: 400, code: "RIDER_ID_REQUIRED", message: "riderId is required." });
        }

        const { data: rpcRes, error: rpcErr } = await supabase.rpc("settle_rider_handover_atomic", {
          p_rider_id: riderId,
          p_settled_by: auth.staffId || null,
          p_notes: notes || null
        });

        if (!rpcErr && rpcRes) {
          return sendSuccess(req, res, rpcRes, { message: "Rider cash handover settled." });
        }

        const nowIso = new Date().toISOString();
        const { data: settledRows, error: fbErr } = await supabase
          .from("orders")
          .update({
            delivery_settled_at: nowIso,
            delivery_settled_by: auth.staffId || null,
            updated_at: nowIso
          })
          .eq("assigned_delivery_partner_id", riderId)
          .is("delivery_settled_at", null)
          .eq("status", "delivered")
          .select("id, delivery_collected_amount, total_amount");

        if (fbErr) throw fbErr;
        const settledAmount = (settledRows || []).reduce(
          (sum, r) => sum + (Number(r.delivery_collected_amount) || Number(r.total_amount) || 0),
          0
        );
        return sendSuccess(
          req,
          res,
          {
            success: true,
            rider_id: riderId,
            settled_orders_count: (settledRows || []).length,
            settled_amount: Math.round(settledAmount * 100) / 100,
            settled_at: nowIso
          },
          { message: "Rider cash handover settled." }
        );
      }

      return sendError(req, res, {
        status: 400,
        code: "UNSUPPORTED_ACTION",
        message: `Unsupported delivery action '${action}'.`
      });
    }

    return sendError(req, res, { status: 405, code: "METHOD_NOT_ALLOWED", message: "Method not allowed." });
  } catch (err) {
    console.error("[Delivery API Error]:", err);
    return sendError(req, res, {
      status: 500,
      code: "INTERNAL_ERROR",
      message: err.message || "Delivery API failed."
    });
  }
}
