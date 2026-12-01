import { supabase } from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import {
  authenticateUser,
  hasRequiredRole,
  hasSectionAccess,
  normalizeBackendRole
} from "./lib/auth-middleware.js";
import { sendSuccess, sendError, applyCorsAndHandleOptions } from "./lib/api-response.js";

const ALLOWED_MILESTONES = new Set(["picked_up", "out_for_delivery", "delivered"]);
const FORBIDDEN_ACCEPT_REJECT = new Set(["accept", "accepted", "reject", "rejected"]);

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

    if (req.method === "GET") {
      if (role === "delivery" && !hasSectionAccess(auth, "delivery.order_queue")) {
        return sendError(req, res, {
          status: 403,
          code: "SECTION_DISABLED",
          message: "Delivery Partner queue is turned OFF by Administrator."
        });
      }

      let ordersQuery = supabase
        .from("orders")
        .select(
          "id, order_number, customer_name, customer_phone, total_amount, subtotal_amount, delivery_fee, status, payment_status, payment_method, notes, latitude, longitude, landmark, delivery_notes, location_verified, order_type, assigned_delivery_partner_id, delivery_status, delivery_assigned_at, delivery_picked_up_at, delivery_delivered_at, delivery_collected_amount, delivery_payment_mode, delivery_settled_at, created_at, updated_at, items:order_items(*)"
        )
        .eq("order_type", "delivery")
        .order("created_at", { ascending: false })
        .limit(150);

      if (role === "delivery" && auth.staffId) {
        ordersQuery = ordersQuery.eq("assigned_delivery_partner_id", auth.staffId);
      }

      const { data: orders, error: ordErr } = await ordersQuery;
      if (ordErr) throw ordErr;

      const list = orders || [];
      if (role === "delivery") {
        const unsettledCashAmount = list.reduce((sum, o) => {
          if (o.status === "delivered" && !o.delivery_settled_at && (Number(o.delivery_collected_amount) > 0 || o.delivery_payment_mode === "cash")) {
            return sum + (Number(o.delivery_collected_amount) || Number(o.total_amount) || 0);
          }
          return sum;
        }, 0);

        return sendSuccess(req, res, {
          orders: list,
          summary: {
            activeCount: list.filter((o) => !["delivered", "cancelled"].includes(o.status)).length,
            deliveredCount: list.filter((o) => o.status === "delivered").length,
            unsettledCashAmount: Math.round(unsettledCashAmount * 100) / 100
          }
        });
      }

      const [ridersRes, settingsRes] = await Promise.all([
        supabase
          .from("admin_users")
          .select("id, name, phone, email, role, shift, status, is_active")
          .ilike("role", "%deliver%")
          .order("name", { ascending: true }),
        supabase
          .from("store_settings")
          .select("store_id, default_delivery_partner_id, google_maps_enabled")
          .limit(1)
      ]);

      const riders = ridersRes.data || [];
      const defaultDeliveryPartnerId = settingsRes.data?.[0]?.default_delivery_partner_id || null;

      return sendSuccess(req, res, {
        orders: list,
        riders,
        defaultDeliveryPartnerId,
        googleMapsEnabled: Boolean(settingsRes.data?.[0]?.google_maps_enabled)
      });
    }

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

      // 1. Set Default Delivery Partner (Admin/Manager/Owner only)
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
        const [storeUpd] = await Promise.all([
          supabase.from("store_settings").update({ default_delivery_partner_id: partnerId, updated_at: nowIso }).neq("store_id", "00000000-0000-0000-0000-000000000000"),
          supabase.from("printer_settings").update({ default_delivery_partner_id: partnerId, updated_at: nowIso }).eq("id", "default")
        ]);
        if (storeUpd.error) throw storeUpd.error;

        return sendSuccess(req, res, { defaultDeliveryPartnerId: partnerId }, { message: "Default Delivery Partner updated." });
      }

      // 2. Assign / Reassign Partner to an Order (Admin/Manager/Owner or authorized Cashier)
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

        const { data: updated, error: updErr } = await supabase
          .from("orders")
          .update({
            assigned_delivery_partner_id: partnerId,
            delivery_status: "assigned",
            delivery_assigned_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          })
          .eq("id", orderId)
          .select()
          .maybeSingle();

        if (updErr) throw updErr;
        if (!updated) {
          return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
        }
        return sendSuccess(req, res, { order: updated }, { message: "Delivery partner assigned." });
      }

      // 3. Update Delivery Progress (NO Accept/Reject allowed — strictly picked_up -> out_for_delivery -> delivered)
      if (action === "update_status") {
        const { orderId, status, notes } = body;
        const cleanStatus = String(status || "").trim().toLowerCase();

        if (FORBIDDEN_ACCEPT_REJECT.has(cleanStatus)) {
          return sendError(req, res, {
            status: 400,
            code: "ACCEPT_REJECT_NOT_SUPPORTED",
            message: "In-house Delivery Partners receive auto-assigned orders without Accept/Reject actions. Use 'picked_up', 'out_for_delivery', or 'delivered'."
          });
        }

        if (!orderId || !ALLOWED_MILESTONES.has(cleanStatus)) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_DELIVERY_STATUS",
            message: "Valid orderId and status ('picked_up', 'out_for_delivery', or 'delivered') are required."
          });
        }

        if (role === "delivery" && auth.staffId) {
          const { data: ordCheck } = await supabase
            .from("orders")
            .select("id, assigned_delivery_partner_id")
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
        if (cleanStatus === "picked_up") fallbackPatch.delivery_picked_up_at = nowIso;
        if (cleanStatus === "delivered") {
          fallbackPatch.delivery_delivered_at = nowIso;
          fallbackPatch.status = "delivered";
        }
        if (notes) fallbackPatch.delivery_notes = String(notes).trim().slice(0, 500);

        const { data: fallbackRow, error: fbErr } = await supabase
          .from("orders")
          .update(fallbackPatch)
          .eq("id", orderId)
          .select()
          .maybeSingle();

        if (fbErr) throw fbErr;
        if (!fallbackRow) {
          return sendError(req, res, { status: 404, code: "ORDER_NOT_FOUND", message: "Order not found." });
        }
        return sendSuccess(req, res, { order: fallbackRow }, { message: `Delivery status updated to '${cleanStatus}'.` });
      }

      // 4. Doorstep COD Cash / UPI Collection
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
          .select("id, total_amount, payment_status, assigned_delivery_partner_id")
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

        const { data: settled, error: setErr } = await supabase
          .from("orders")
          .update({
            delivery_collected_amount: collected,
            delivery_payment_mode: cleanMode,
            payment_status: "paid",
            payment_method: cleanMode,
            ...(txnRef ? { txn_ref: String(txnRef).trim().slice(0, 100) } : {}),
            settled_at: nowIso,
            updated_at: nowIso
          })
          .eq("id", orderId)
          .select()
          .maybeSingle();

        if (setErr) throw setErr;
        return sendSuccess(req, res, { order: settled }, { message: `Collected ₹${collected} via ${cleanMode.toUpperCase()}.` });
      }

      // 5. Rider Cash Handover Settlement (Admin / Cashier)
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
