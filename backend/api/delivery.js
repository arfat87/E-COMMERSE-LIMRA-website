import Razorpay from "razorpay";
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
  "txn_ref"
];

const getRazorpayKeyId = () => process.env.RAZORPAY_KEY_ID || process.env.VITE_RAZORPAY_KEY_ID || "";
const getRazorpayKeySecret = () => process.env.RAZORPAY_KEY_SECRET || "";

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

/**
 * Persists latest rider GPS coordinates to DB (sync_queue entity_type='rider_gps')
 * with graceful fallback to in-memory store if schema/table is absent.
 */
async function persistRiderLocationToDb(riderKey, riderLocation) {
  try {
    const sq = supabase.from("sync_queue");
    if (!sq || typeof sq.select !== "function") return;
    const { data: existingRows, error: selErr } = await sq
      .select("id")
      .eq("entity_type", "rider_gps")
      .eq("entity_id", String(riderKey))
      .limit(1);
    if (selErr) return;
    const nowIso = riderLocation.updatedAt || new Date().toISOString();
    if (Array.isArray(existingRows) && existingRows.length > 0 && typeof sq.update === "function") {
      await sq
        .update({ payload: riderLocation, status: "synced", updated_at: nowIso })
        .eq("id", existingRows[0].id);
    } else if (typeof sq.insert === "function") {
      await sq.insert({
        entity_type: "rider_gps",
        entity_id: String(riderKey),
        payload: riderLocation,
        status: "synced",
        created_at: nowIso,
        updated_at: nowIso
      });
    }
  } catch {
    // Graceful fallback to in-memory riderLocationStore
  }
}

async function loadRiderLocationWithDbFallback(riderKey) {
  const mem = getStoredRiderLocation(riderKey);
  if (mem) return mem;
  if (!riderKey) return null;
  try {
    const sq = supabase.from("sync_queue");
    if (!sq || typeof sq.select !== "function") return null;
    const { data, error } = await sq
      .select("payload, updated_at")
      .eq("entity_type", "rider_gps")
      .eq("entity_id", String(riderKey))
      .limit(1);
    if (!error && Array.isArray(data) && data.length > 0 && data[0]?.payload) {
      const loc = { ...data[0].payload, updatedAt: data[0].payload.updatedAt || data[0].updated_at };
      riderLocationStore.set(String(riderKey), loc);
      return loc;
    }
  } catch {
    // Fallback to null
  }
  return null;
}

async function loadAllRiderLocationsWithDbFallback() {
  const merged = getAllStoredRiderLocations();
  try {
    const sq = supabase.from("sync_queue");
    if (!sq || typeof sq.select !== "function") return merged;
    const { data, error } = await sq
      .select("entity_id, payload, updated_at")
      .eq("entity_type", "rider_gps")
      .limit(50);
    if (!error && Array.isArray(data)) {
      for (const row of data) {
        if (!row?.entity_id || !row?.payload) continue;
        const key = String(row.entity_id);
        const dbLoc = { ...row.payload, updatedAt: row.payload.updatedAt || row.updated_at };
        const memLoc = merged[key];
        if (!memLoc || new Date(dbLoc.updatedAt || 0).getTime() > new Date(memLoc.updatedAt || 0).getTime()) {
          merged[key] = dbLoc;
        }
      }
    }
  } catch {
    // Fallback to in-memory map
  }
  return merged;
}

async function fetchDeliveryRidersSafe() {
  try {
    const base = supabase
      .from("admin_users")
      .select("id, name, phone, email, role, shift, status, is_active");
    if (base && typeof base.or === "function") {
      const { data, error } = await base
        .or("role.eq.delivery,role.ilike.%deliver%,role.ilike.%rider%")
        .order("name", { ascending: true });
      if (!error) return { data: data || [], error: null };
    }
    if (base && typeof base.ilike === "function") {
      const { data, error } = await base
        .ilike("role", "%deliver%")
        .order("name", { ascending: true });
      if (!error) return { data: data || [], error: null };
    }
  } catch {
    // Fallback below
  }
  return { data: [], error: null };
}

async function fetchSafePaymentConfig() {
  const razorpayEnabled = Boolean(getRazorpayKeyId() && getRazorpayKeySecret());
  try {
    const ps = supabase.from("printer_settings");
    if (ps && typeof ps.select === "function") {
      const q = ps.select("bill_upi_id, restaurant_name");
      const res = typeof q?.limit === "function" ? await q.limit(1) : null;
      const row = Array.isArray(res?.data) ? res.data[0] : null;
      if (row) {
        return {
          upiId: String(row.bill_upi_id || "").trim(),
          merchantName: String(row.restaurant_name || "LIMRA Restaurant").trim(),
          razorpayEnabled
        };
      }
    }
  } catch {
    // Safe fallback
  }
  return {
    upiId: "",
    merchantName: "LIMRA Restaurant",
    razorpayEnabled
  };
}

async function insertCustomerNotificationSafe(order, { title, message, type = "order_update" }) {
  if (!order?.id) return;
  try {
    const notifTable = supabase.from("notifications");
    if (!notifTable || typeof notifTable.insert !== "function") return;
    await notifTable.insert({
      user_id: order.user_id || null,
      order_id: order.id,
      title,
      message,
      type,
      is_read: false,
      created_at: new Date().toISOString()
    });
  } catch {
    // Non-blocking notification insert
  }
}

async function insertPaymentHistorySafe({ orderId, previousStatus, newStatus, reason, changedBy }) {
  try {
    const histTable = supabase.from("payment_history");
    if (!histTable || typeof histTable.insert !== "function") return;
    const nowIso = new Date().toISOString();
    const { error } = await histTable.insert({
      order_id: orderId,
      previous_status: previousStatus || "unpaid",
      new_status: newStatus || "paid",
      change_reason: reason,
      changed_by: changedBy || "delivery_partner",
      created_at: nowIso
    });
    if (error && isMissingSchemaError(error)) {
      await histTable.insert({
        order_id: orderId,
        previous_status: previousStatus || "unpaid",
        new_status: newStatus || "paid",
        reason,
        notes: reason,
        changed_by: changedBy || "delivery_partner",
        created_at: nowIso
      });
    }
  } catch {
    // Non-blocking audit trail
  }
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

  await insertCustomerNotificationSafe(existing, {
    title: `Order #${existing.order_number || ""} Accepted by Delivery Partner`,
    message: "Your delivery partner has accepted your order and is heading to the restaurant for pickup.",
    type: "delivery_accepted"
  });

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
          const isCashMode = String(o.delivery_payment_mode || "").toLowerCase() === "cash";
          if (
            o.status === "delivered" &&
            !o.delivery_settled_at &&
            isCashMode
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

        const [riderLocation, paymentConfig] = await Promise.all([
          loadRiderLocationWithDbFallback(riderKey),
          fetchSafePaymentConfig()
        ]);

        return sendSuccess(req, res, {
          orders: visibleOrders,
          riderLocation,
          deliveryPricing,
          paymentConfig,
          summary: {
            activeCount: visibleOrders.filter((o) => !["delivered", "cancelled"].includes(o.status)).length,
            pendingAcceptCount,
            deliveredCount: visibleOrders.filter((o) => o.status === "delivered").length,
            unsettledCashAmount: Math.round(unsettledCashAmount * 100) / 100
          }
        });
      }

      const [ridersRes, deliverySettings, riderLocations, paymentConfig] = await Promise.all([
        fetchDeliveryRidersSafe(),
        fetchDeliverySettingsSafe(),
        loadAllRiderLocationsWithDbFallback(),
        fetchSafePaymentConfig()
      ]);

      return sendSuccess(req, res, {
        orders: allList,
        riders: ridersRes?.data || [],
        defaultDeliveryPartnerId: deliverySettings.defaultDeliveryPartnerId,
        googleMapsEnabled: deliverySettings.googleMapsEnabled,
        deliveryPricing,
        paymentConfig,
        riderLocations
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
        await persistRiderLocationToDb(riderKey, riderLocation);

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

        const { data: ordCheck, error: ordCheckErr } = await supabase
          .from("orders")
          .select("*")
          .eq("id", orderId)
          .maybeSingle();
        if (ordCheckErr) throw ordCheckErr;
        if (!ordCheck) {
          return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
        }
        if (
          role === "delivery" &&
          auth.staffId &&
          ordCheck.assigned_delivery_partner_id &&
          String(ordCheck.assigned_delivery_partner_id) !== String(auth.staffId)
        ) {
          return sendError(req, res, { status: 403, code: "FORBIDDEN", message: "Order is not assigned to you." });
        }

        // Strict COD guard: block marking an unpaid order as 'delivered' until payment is collected
        if (cleanStatus === "delivered" && String(ordCheck.payment_status || "unpaid").toLowerCase() !== "paid") {
          return sendError(req, res, {
            status: 400,
            code: "COD_PAYMENT_REQUIRED",
            message: "Cannot mark order as delivered before payment is collected. Please collect Cash or UPI payment first."
          });
        }

        const cleanRiderRemark = notes ? String(notes).trim().slice(0, 500) : "";
        const nowIso = new Date().toISOString();

        // Pass p_notes: null so legacy RPC NEVER overwrites customer orders.delivery_notes
        const { data: rpcData, error: rpcErr } = await supabase.rpc("update_delivery_order_progress", {
          p_order_id: orderId,
          p_delivery_status: cleanStatus,
          p_notes: null
        });

        if (!rpcErr && rpcData) {
          if (cleanRiderRemark) {
            await safeUpdateOrder(orderId, { rider_notes: cleanRiderRemark, updated_at: nowIso });
          }
          if (cleanStatus === "picked_up" || cleanStatus === "out_for_delivery" || cleanStatus === "delivered") {
            const labelMap = {
              picked_up: "Order Picked Up",
              out_for_delivery: "Out for Delivery",
              delivered: "Order Delivered"
            };
            await insertCustomerNotificationSafe(ordCheck, {
              title: `Order #${ordCheck.order_number || ""} — ${labelMap[cleanStatus]}`,
              message: `Your delivery order status is now: ${labelMap[cleanStatus]}.`,
              type: `delivery_${cleanStatus}`
            });
          }
          return sendSuccess(req, res, rpcData, { message: `Delivery status updated to '${cleanStatus}'.` });
        }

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
        // Write rider remarks ONLY to rider_notes — NEVER overwrite customer delivery_notes
        if (cleanRiderRemark) fallbackPatch.rider_notes = cleanRiderRemark;

        const { data: fallbackRow, error: fbErr } = await safeUpdateOrder(orderId, fallbackPatch);

        if (fbErr) throw fbErr;
        if (!fallbackRow) {
          return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
        }
        if (cleanStatus === "picked_up" || cleanStatus === "out_for_delivery" || cleanStatus === "delivered") {
          const labelMap = {
            picked_up: "Order Picked Up",
            out_for_delivery: "Out for Delivery",
            delivered: "Order Delivered"
          };
          await insertCustomerNotificationSafe(ordCheck, {
            title: `Order #${ordCheck.order_number || ""} — ${labelMap[cleanStatus]}`,
            message: `Your delivery order status is now: ${labelMap[cleanStatus]}.`,
            type: `delivery_${cleanStatus}`
          });
        }
        return sendSuccess(req, res, { order: fallbackRow }, { message: `Delivery status updated to '${cleanStatus}'.` });
      }

      // 5b. Create Razorpay Doorstep Payment Link / Dynamic QR (when Razorpay keys configured)
      if (action === "create_doorstep_payment_link") {
        if (role === "delivery" && !hasSectionAccess(auth, "delivery.payment_collect")) {
          return sendError(req, res, {
            status: 403,
            code: "SECTION_DISABLED",
            message: "Doorstep payment collection is turned OFF by Administrator."
          });
        }
        const { orderId } = body;
        if (!orderId) {
          return sendError(req, res, { status: 400, code: "ORDER_ID_REQUIRED", message: "orderId is required." });
        }
        const keyId = getRazorpayKeyId();
        const keySecret = getRazorpayKeySecret();
        if (!keyId || !keySecret) {
          return sendError(req, res, {
            status: 503,
            code: "RAZORPAY_NOT_CONFIGURED",
            message: "Razorpay gateway is not configured on the server. Use Direct Restaurant UPI QR instead."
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
        if (
          role === "delivery" &&
          auth.staffId &&
          orderRow.assigned_delivery_partner_id &&
          String(orderRow.assigned_delivery_partner_id) !== String(auth.staffId)
        ) {
          return sendError(req, res, { status: 403, code: "FORBIDDEN", message: "Order is not assigned to you." });
        }
        if (String(orderRow.payment_status || "").toLowerCase() === "paid") {
          return sendError(req, res, { status: 409, code: "ALREADY_PAID", message: "Order is already paid." });
        }

        const amountPaise = Math.round(Number(orderRow.total_amount || 0) * 100);
        if (amountPaise < 100) {
          return sendError(req, res, { status: 400, code: "INVALID_AMOUNT", message: "Order amount must be at least ₹1." });
        }

        const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const phoneDigits = String(orderRow.customer_phone || "").replace(/\D/g, "").slice(-10);
        const linkPayload = {
          amount: amountPaise,
          currency: "INR",
          description: `LIMRA Order #${orderRow.order_number || String(orderRow.id).slice(0, 8)}`,
          customer: {
            name: String(orderRow.customer_name || "Customer").slice(0, 60),
            ...(phoneDigits.length === 10 ? { contact: `+91${phoneDigits}` } : {})
          },
          notify: { sms: false, email: false },
          notes: {
            order_id: String(orderRow.id),
            order_number: String(orderRow.order_number || ""),
            source: "delivery_doorstep"
          }
        };

        const linkRes = await razorpay.paymentLink.create(linkPayload);
        return sendSuccess(
          req,
          res,
          {
            paymentLinkUrl: linkRes.short_url,
            paymentLinkId: linkRes.id,
            amount: Number(orderRow.total_amount || 0),
            orderId: orderRow.id
          },
          { message: "Razorpay doorstep payment link created." }
        );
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
        if (
          role === "delivery" &&
          auth.staffId &&
          orderRow.assigned_delivery_partner_id &&
          String(orderRow.assigned_delivery_partner_id) !== String(auth.staffId)
        ) {
          return sendError(req, res, { status: 403, code: "FORBIDDEN", message: "Order is not assigned to you." });
        }

        // Reject if already paid
        if (String(orderRow.payment_status || "").toLowerCase() === "paid") {
          return sendError(req, res, {
            status: 409,
            code: "ALREADY_PAID",
            message: "This order has already been marked as paid."
          });
        }

        const expectedAmount = Math.round(Number(orderRow.total_amount || 0) * 100) / 100;
        const collected =
          amount !== undefined && amount !== null && amount !== ""
            ? Math.round(Number(amount) * 100) / 100
            : expectedAmount;

        if (!Number.isFinite(collected) || Math.abs(collected - expectedAmount) > 0.05) {
          return sendError(req, res, {
            status: 400,
            code: "AMOUNT_MISMATCH",
            message: `Collected amount (₹${collected}) must match authoritative order total (₹${expectedAmount}).`
          });
        }

        const cleanTxnRef = String(txnRef || "").trim().slice(0, 100);
        if (cleanMode === "upi") {
          const isValidUtr = /^\d{12}$/.test(cleanTxnRef) || /^pay_[A-Za-z0-9]{6,}$/.test(cleanTxnRef);
          if (!isValidUtr) {
            return sendError(req, res, {
              status: 400,
              code: "INVALID_UTR",
              message: "A valid 12-digit UPI UTR / Transaction Reference is required to verify UPI payment."
            });
          }

          // Check replay in verified_payments
          try {
            const vp = supabase.from("verified_payments");
            if (vp && typeof vp.select === "function") {
              const { data: dupRows } = await vp.select("utr, order_id").eq("utr", cleanTxnRef).limit(1);
              if (Array.isArray(dupRows) && dupRows.length > 0 && dupRows[0].order_id && String(dupRows[0].order_id) !== String(orderId)) {
                return sendError(req, res, {
                  status: 409,
                  code: "UTR_ALREADY_USED",
                  message: "This UPI UTR reference has already been used for another order."
                });
              }
            }
          } catch {
            // Non-blocking if table absent in minimal mock
          }
        }

        const nowIso = new Date().toISOString();
        const prevPayStatus = orderRow.payment_status || "unpaid";

        const { data: settled, error: setErr } = await safeUpdateOrder(orderId, {
          delivery_collected_amount: expectedAmount,
          delivery_payment_mode: cleanMode,
          payment_status: "paid",
          payment_method: cleanMode,
          ...(cleanTxnRef ? { txn_ref: cleanTxnRef } : {}),
          settled_at: nowIso,
          updated_at: nowIso
        });

        if (setErr) throw setErr;

        if (cleanMode === "upi" && cleanTxnRef) {
          try {
            const vp = supabase.from("verified_payments");
            if (vp && typeof vp.upsert === "function") {
              await vp.upsert({
                utr: cleanTxnRef,
                amount: expectedAmount,
                status: "success",
                order_id: orderRow.id,
                created_at: nowIso
              });
            }
          } catch {
            // Non-blocking audit log
          }
        }

        await insertPaymentHistorySafe({
          orderId: orderRow.id,
          previousStatus: prevPayStatus,
          newStatus: "paid",
          reason: `Doorstep ${cleanMode.toUpperCase()} collected (₹${expectedAmount})${cleanTxnRef ? ` · Ref: ${cleanTxnRef}` : ""}`,
          changedBy: String(auth.staffId || auth.user?.id || "delivery_partner")
        });

        return sendSuccess(req, res, { order: settled }, { message: `Collected ₹${expectedAmount} via ${cleanMode.toUpperCase()}.` });
      }

      // 7. Rider Cash Handover Settlement (Admin / Cashier) — strictly filters delivery_payment_mode = 'cash'
      if (action === "settle_handover") {
        if (!hasRequiredRole(role, ["owner", "admin", "manager", "cashier"])) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: "Only Admin, Manager, or Cashier can confirm rider cash handover."
          });
        }

        const { riderId } = body;
        if (!riderId) {
          return sendError(req, res, { status: 400, code: "RIDER_ID_REQUIRED", message: "riderId is required." });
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
          .eq("delivery_payment_mode", "cash")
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
