import { supabase } from "./lib/supabase.js";
import { authenticateUser, isStaffBackendRole, normalizeBackendRole } from "./lib/auth-middleware.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import crypto from "crypto";

async function parseRequestBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch (e) {
      return {};
    }
  }
  return new Promise((resolve) => {
    let chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

// ─────────────────────────────────────────────────────────────
// PERMISSIONS AND ALLOWLIST DEFINITIONS
// ─────────────────────────────────────────────────────────────

// RPCs permitted for public (unauthenticated / guest) callers
const PUBLIC_PERMITTED_RPCS = new Set([
  "place_order",
  "place_table_round",
  "place_booking",
  "request_table_service",
  "get_customer_orders",
  "get_customer_bookings",
  "get_customer_notifications",
  "get_customer_unread_count",
  "mark_notification_as_read",
  "mark_all_notifications_as_read"
]);

// Customer PII / account RPCs that require either staff auth or an authenticated customer matching phone/user_id
const CUSTOMER_AUTH_GUARDED_RPCS = new Set([
  "get_customer_orders",
  "get_customer_bookings",
  "get_customer_notifications",
  "get_customer_unread_count",
  "mark_notification_as_read",
  "mark_all_notifications_as_read"
]);

// RPCs requiring staff authorization with minimum required roles
const STAFF_RESTRICTED_RPCS = {
  record_stock_in: ["owner", "manager", "admin", "data_user"],
  record_stock_out: ["owner", "manager", "cashier", "kitchen", "admin", "data_user"],
  reverse_stock_entry: ["owner", "manager", "admin"],
  get_stock_daily_summary: ["owner", "manager", "cashier", "admin", "data_user"],
  update_order_payment_status: ["owner", "manager", "cashier", "admin", "delivery"],
  settle_order_atomic: ["owner", "manager", "cashier", "admin", "delivery"],
  deduct_order_inventory_atomic: ["owner", "manager", "cashier", "kitchen", "admin", "data_user"],
  void_closed_order_atomic: ["owner", "manager", "admin"],
  amend_closed_order_atomic: ["owner", "manager", "admin"],
  transfer_table_session_atomic: ["owner", "manager", "cashier", "admin"],
  swap_table_sessions_atomic: ["owner", "manager", "cashier", "admin"],
  update_delivery_order_progress: ["owner", "manager", "admin", "cashier", "delivery"],
  settle_rider_handover_atomic: ["owner", "manager", "admin", "cashier"],
  set_staff_pin: ["owner", "admin"]
};

// Tables accessible for public SELECT
const PUBLIC_READ_TABLES = new Set([
  "menu_overrides",
  "combos",
  "delivery_areas",
  "coupons",
  "reviews"
]);

// Tables that must NEVER be accessed or manipulated via generic db.js dispatcher
const FORBIDDEN_TABLES = new Set([
  "phone_verifications",
  "security_audit_logs",
  "verified_payments"
]);

function isStaffRole(role) {
  return isStaffBackendRole(role);
}

function roleCanAccessRpc(role, rpcName, authState = null) {
  if (!role) return false;
  const r = normalizeBackendRole(role);
  if (r === "owner") return true;

  if (r === "waiter" && ["transfer_table_session_atomic", "swap_table_sessions_atomic"].includes(rpcName)) {
    return Boolean(authState?.sectionToggles?.["waiter.table_transfer"]);
  }

  const allowedRoles = STAFF_RESTRICTED_RPCS[rpcName];
  if (!allowedRoles) return false;

  return allowedRoles.includes(r);
}

async function resolveAuthenticatedCustomerPhones(currentUser) {
  const phones = new Set();
  if (!currentUser) return phones;

  const rawEmail = String(currentUser.email || "").toLowerCase().trim();
  if (rawEmail.endsWith("@limraresturent.in")) {
    const p = rawEmail.split("@")[0].replace(/\D/g, "").slice(-10);
    if (p.length === 10) phones.add(p);
  }
  const metaPhone = String(currentUser.user_metadata?.phone || currentUser.phone || "")
    .replace(/\D/g, "")
    .slice(-10);
  if (metaPhone.length === 10) phones.add(metaPhone);

  if (currentUser.id) {
    try {
      const { data: profByAuth } = await supabase
        .from("customer_profiles")
        .select("phone")
        .eq("auth_user_id", currentUser.id)
        .maybeSingle();
      const p1 = String(profByAuth?.phone || "").replace(/\D/g, "").slice(-10);
      if (p1.length === 10) phones.add(p1);
    } catch {}
    try {
      const { data: profById } = await supabase
        .from("customer_profiles")
        .select("phone")
        .eq("id", currentUser.id)
        .maybeSingle();
      const p2 = String(profById?.phone || "").replace(/\D/g, "").slice(-10);
      if (p2.length === 10) phones.add(p2);
    } catch {}
  }

  return phones;
}

export default async function handler(req, res) {
  try {
    // 1. Rate Limiting Check
    const rateCheck = checkRateLimit(req, { windowMs: 60000, maxRequests: 120, keyPrefix: "db-api" });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        data: null,
        error: { message: `Rate limit exceeded. Try again in ${rateCheck.resetInSeconds} seconds.` }
      });
    }

    const parsedBody = await parseRequestBody(req);
    const { action, table, collection, filter, data, updates, options, rpc, params, auth } = parsedBody || {};
    const targetTable = table || collection || req.query?.table || req.query?.collection;

    // Resolve caller identity and role
    const authState = await authenticateUser(req);
    const currentUser = authState.user;
    const userRole = authState.role || "anonymous";

    // ─────────────────────────────────────────────────────────────
    // 2. RPC DISPATCHER
    // ─────────────────────────────────────────────────────────────
    if (action === "rpc" || rpc) {
      const rpcName = String(rpc || parsedBody.name || "").trim();
      const rpcParams = params || parsedBody.params || {};

      if (!rpcName) {
        return res.status(400).json({ data: null, error: { message: "RPC function name is required" } });
      }

      // Check if public RPC
      const isPublicRpc = PUBLIC_PERMITTED_RPCS.has(rpcName);

      if (!isPublicRpc) {
        // Must be authenticated staff member
        if (!currentUser) {
          return res.status(401).json({
            data: null,
            error: { message: `Unauthorized. Authentication required to execute RPC '${rpcName}'.` }
          });
        }

        if (!roleCanAccessRpc(userRole, rpcName, authState)) {
          return res.status(403).json({
            data: null,
            error: { message: `Forbidden. Role '${userRole}' is not authorized to call RPC '${rpcName}'.` }
          });
        }

        // Server-side mandatory reason & payload validation for destructive closed-order RPCs
        if (rpcName === "void_closed_order_atomic" || rpcName === "amend_closed_order_atomic") {
          const orderId = String(rpcParams.p_order_id || "").trim();
          const reason = String(rpcParams.p_reason || "").trim();
          if (!orderId) {
            return res.status(400).json({
              data: null,
              error: { message: "ORDER_ID_REQUIRED: Order ID is required." }
            });
          }
          if (rpcName === "void_closed_order_atomic") {
            // For voiding, default reason to standard audit entry if left blank
            if (reason.length < 3) {
              rpcParams.p_reason = reason ? `Order voided: ${reason}` : "Order voided by authorized staff";
            }
          } else if (rpcName === "amend_closed_order_atomic") {
            // For editing/amending, reason is optional. Default to standard reason if missing or short.
            if (reason.length < 3) {
              rpcParams.p_reason = reason ? `Order edited: ${reason}` : "Order edited by authorized staff";
            }
            const items = rpcParams.p_updated_items;
            if (!Array.isArray(items) || items.length === 0) {
              return res.status(400).json({
                data: null,
                error: { message: "ITEMS_REQUIRED: An amended invoice must contain at least one item. Use void_closed_order_atomic to void the entire invoice." }
              });
            }
          }
        }
      }

      // Guard customer PII RPCs against unauthenticated phone-number enumeration
      if (CUSTOMER_AUTH_GUARDED_RPCS.has(rpcName)) {
        if (!currentUser) {
          return res.status(401).json({
            data: null,
            error: { message: `Unauthorized. Authentication required to execute '${rpcName}'.` }
          });
        }
        if (!isStaffRole(userRole)) {
          const requestedUserId = rpcParams.p_user_id || rpcParams.user_id || null;
          if (requestedUserId && String(requestedUserId) !== String(currentUser.id)) {
            return res.status(403).json({
              data: null,
              error: { message: "Forbidden. You can only access your own customer records." }
            });
          }
          const rawReqPhone = rpcParams.p_phone || rpcParams.phone;
          if (rawReqPhone !== undefined && rawReqPhone !== null && String(rawReqPhone).trim() !== "") {
            const cleanReqPhone = String(rawReqPhone).replace(/\D/g, "").slice(-10);
            if (cleanReqPhone.length < 10) {
              return res.status(200).json({ data: [], error: null });
            }
            const ownPhones = await resolveAuthenticatedCustomerPhones(currentUser);
            if (!ownPhones.has(cleanReqPhone)) {
              return res.status(403).json({
                data: null,
                error: { message: "Forbidden. Phone number does not match your authenticated account." }
              });
            }
          }
        }
      }

      // Input validation for customer lookups
      if (["get_customer_orders", "get_customer_bookings", "get_customer_notifications"].includes(rpcName)) {
        const phone = rpcParams.p_phone || rpcParams.phone;
        const cleanPhone = String(phone || "").replace(/\D/g, "");
        if (cleanPhone.length < 10) {
          return res.status(200).json({ data: [], error: null });
        }
      }

      // Execute RPC
      const { data: rpcData, error: rpcError } = await supabase.rpc(rpcName, rpcParams);
      if (!rpcError) {
        return res.status(200).json({ data: rpcData, error: null });
      }

      // Fallback for custom update_order_payment_status (Staff Only)
      if (rpcName === "update_order_payment_status" && isStaffRole(userRole)) {
        const orderId = rpcParams.p_order_id;
        const rawStatus = String(rpcParams.p_payment_status || "unpaid").toLowerCase();
        const status = rawStatus === "paid" || rawStatus === "success" ? "paid" : "unpaid";
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(orderId);

        let q = supabase.from("orders").update({ payment_status: status, updated_at: new Date().toISOString() });
        if (isUuid) q = q.eq("id", orderId);
        else q = q.eq("order_number", Number(orderId) || 0);

        const { data: updData, error: updErr } = await q.select();
        if (!updErr) return res.status(200).json({ data: true, error: null });
      }

      // Fallback for Waiter / Cashier Table Transfer
      if (rpcName === "transfer_table_session_atomic") {
        const src = Number(rpcParams.p_source_table);
        const tgt = Number(rpcParams.p_target_table);
        if (!Number.isInteger(src) || !Number.isInteger(tgt) || src < 1 || src > 50 || tgt < 1 || tgt > 50 || src === tgt) {
          return res.status(400).json({ data: null, error: { message: "Valid different source and target tables (1-50) required." } });
        }
        const { data: tgtActive, error: tgtErr } = await supabase
          .from("orders")
          .select("id, status, payment_status, ticket_status")
          .eq("table_number", tgt)
          .in("status", ["pending", "confirmed", "preparing", "ready", "hold"]);
        if (tgtErr) throw tgtErr;
        const occupied = (tgtActive || []).some(
          (o) => o.payment_status !== "paid" && String(o.ticket_status || "").toUpperCase() !== "CLOSED"
        );
        if (occupied) {
          return res.status(400).json({ data: null, error: { message: "TARGET_TABLE_OCCUPIED: Target table already has active orders." } });
        }
        const { error: moveErr } = await supabase
          .from("orders")
          .update({ table_number: tgt, updated_at: new Date().toISOString() })
          .eq("table_number", src)
          .in("status", ["pending", "confirmed", "preparing", "ready", "hold"]);
        if (moveErr) throw moveErr;
        return res.status(200).json({ data: { success: true, source_table: src, target_table: tgt }, error: null });
      }

      // Fallback for Waiter / Cashier Table Swap
      if (rpcName === "swap_table_sessions_atomic") {
        const a = Number(rpcParams.p_table_a);
        const b = Number(rpcParams.p_table_b);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || a > 50 || b < 1 || b > 50 || a === b) {
          return res.status(400).json({ data: null, error: { message: "Valid different tables (1-50) required." } });
        }
        const [resA, resB] = await Promise.all([
          supabase.from("orders").select("id").eq("table_number", a).in("status", ["pending", "confirmed", "preparing", "ready", "hold"]),
          supabase.from("orders").select("id").eq("table_number", b).in("status", ["pending", "confirmed", "preparing", "ready", "hold"])
        ]);
        if (resA.error) throw resA.error;
        if (resB.error) throw resB.error;
        const idsA = (resA.data || []).map((r) => r.id);
        const idsB = (resB.data || []).map((r) => r.id);
        const nowIso = new Date().toISOString();
        if (idsA.length) {
          const { error: eA } = await supabase.from("orders").update({ table_number: b, updated_at: nowIso }).in("id", idsA);
          if (eA) throw eA;
        }
        if (idsB.length) {
          const { error: eB } = await supabase.from("orders").update({ table_number: a, updated_at: nowIso }).in("id", idsB);
          if (eB) throw eB;
        }
        return res.status(200).json({ data: { success: true, table_a: a, table_b: b }, error: null });
      }

      return res.status(400).json({ data: null, error: { message: rpcError.message } });
    }

    // ─────────────────────────────────────────────────────────────
    // 3. AUTH & SECURITY DISPATCHER
    // ─────────────────────────────────────────────────────────────
    if (action === "auth" || auth) {
      const authType = (auth && auth.type) || parsedBody.authType;

      // 3.1 Check Admin: strictly authenticate via Bearer token
      if (authType === "checkAdmin") {
        if (!currentUser) {
          return res.status(401).json({
            data: null,
            error: { message: "Unauthorized. Valid administrator session token required." }
          });
        }

        if (isStaffRole(userRole)) {
          return res.status(200).json({
            data: {
              user_id: currentUser.id,
              email: currentUser.email,
              role: userRole
            },
            error: null
          });
        }

        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Account is not an authorized administrator." }
        });
      }

      // 3.2 Sign In With Password
      if (authType === "signInWithPassword" || authType === "login") {
        const cleanEmail = String(parsedBody.email || "").trim().toLowerCase();
        const { password } = parsedBody;

        if (!cleanEmail || !password) {
          return res.status(400).json({ data: null, error: { message: "Email and password are required" } });
        }

        const loginRate = checkRateLimit(req, { windowMs: 60000, maxRequests: 10, keyPrefix: "login-brute-guard" });
        if (!loginRate.allowed) {
          return res.status(429).json({
            data: null,
            error: { message: `Too many login attempts. Please wait ${loginRate.resetInSeconds} seconds.` }
          });
        }

        try {
          const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password
          });
          if (!authErr && authData?.user) {
            return res.status(200).json({ data: authData, error: null });
          }
          if (authErr) {
            return res.status(401).json({ data: null, error: { message: authErr.message || "Invalid credentials" } });
          }
        } catch (e) {
          return res.status(401).json({ data: null, error: { message: e.message || "Authentication failed" } });
        }

        return res.status(401).json({ data: null, error: { message: "Invalid email or password" } });
      }

      // 3.3 Sign Out
      if (authType === "signOut" || authType === "logout") {
        return res.status(200).json({ data: { success: true }, error: null });
      }

      return res.status(400).json({ data: null, error: { message: `Unsupported auth action: '${authType}'` } });
    }

    // ─────────────────────────────────────────────────────────────
    // 4. STANDARD CRUD DISPATCHER
    // ─────────────────────────────────────────────────────────────
    if (!targetTable) {
      return res.status(400).json({ error: "Table name is required" });
    }

    const cleanTable = String(targetTable).trim().toLowerCase();

    // 4.0 Completely blocked tables
    if (FORBIDDEN_TABLES.has(cleanTable)) {
      return res.status(403).json({
        data: null,
        error: { message: `Direct access to table '${cleanTable}' is strictly forbidden.` }
      });
    }

    // 4.1 Check Table Access Authorization
    const isStaff = isStaffRole(userRole);

    // If caller is NOT staff:
    if (!isStaff) {
      // Non-staff can only SELECT safe public catalog tables
      if (req.method !== "GET" && action !== "select") {
        // Exception: allow inserting reviews
        if (cleanTable === "reviews" && (action === "insert" || req.method === "POST")) {
          // Public review insertion handled below
        } else {
          return res.status(401).json({
            data: null,
            error: { message: `Unauthorized. Writing to table '${cleanTable}' requires staff authorization.` }
          });
        }
      } else {
        // Non-staff SELECT
        if (!PUBLIC_READ_TABLES.has(cleanTable)) {
          // Check if customer is selecting their own records
          if (cleanTable === "orders" && currentUser) {
            // Customer can only view own orders; enforced in filter
          } else if (cleanTable === "customer_profiles" && currentUser) {
            // Customer can only view own profile; enforced in filter
          } else {
            return res.status(401).json({
              data: null,
              error: { message: `Unauthorized. Reading from table '${cleanTable}' requires staff credentials.` }
            });
          }
        }
      }
    }

    // Strictly lock api_tokens to owner/admin only (blocks cashier, kitchen, waiter, delivery, data_user, manager)
    if (cleanTable === "api_tokens" && !["owner", "admin"].includes(userRole)) {
      return res.status(403).json({
        data: null,
        error: { message: "Forbidden. Only Owner or Administrator can access 'api_tokens'." }
      });
    }

    // Staff role restrictions:
    // Kitchen staff can only read orders, order_items, stock_items and update order status
    if (userRole === "kitchen") {
      const isKitchenWrite = ["delete", "insert"].includes(action) || (!action && ["DELETE", "POST"].includes(req.method));
      if (isKitchenWrite && ["orders", "order_items", "payment_history"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Kitchen staff cannot create or delete orders or financial records." }
        });
      }
      if (["printer_settings", "admin_users", "api_tokens"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: `Forbidden. Kitchen staff cannot access table '${cleanTable}'.` }
        });
      }
    }

    // Cashier role restrictions:
    if (userRole === "cashier") {
      if ((action === "delete" || (!action && req.method === "DELETE")) && ["orders", "order_items", "payment_history"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Cashiers cannot delete orders or financial records. Manager authorization required." }
        });
      }
      if (["admin_users", "roles", "api_tokens"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Cashiers cannot manage administrator users, roles, or API tokens." }
        });
      }
    }

    // Delivery Partner role restrictions:
    if (userRole === "delivery") {
      if (["admin_users", "roles", "printer_settings", "store_settings", "cash_shifts", "cash_drawer_movements", "api_tokens"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: `Forbidden. Delivery Partners cannot access table '${cleanTable}'.` }
        });
      }
      const isDelivWrite = ["delete", "insert"].includes(action) || (!action && ["DELETE", "POST"].includes(req.method));
      if (isDelivWrite && ["orders", "order_items", "payment_history"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Delivery Partners cannot create or delete orders or payment history." }
        });
      }
    }

    // Waiter role restrictions:
    if (userRole === "waiter") {
      if (["admin_users", "roles", "printer_settings", "store_settings", "cash_shifts", "cash_drawer_movements", "api_tokens"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: `Forbidden. Waiter role cannot access table '${cleanTable}'.` }
        });
      }
      if ((action === "delete" || (!action && req.method === "DELETE")) && ["orders", "order_items", "payment_history"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Waiters cannot delete orders or financial records." }
        });
      }
    }

    // Data / Stock User role restrictions (no financial/admin settings):
    if (userRole === "data_user") {
      if (["admin_users", "roles", "printer_settings", "store_settings", "cash_shifts", "cash_drawer_movements", "payment_history", "api_tokens"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: `Forbidden. Stock/Data User cannot access table '${cleanTable}'.` }
        });
      }
      const isDataOrderMutation = action !== "select" && !(!action && req.method === "GET");
      if (isDataOrderMutation && ["orders", "order_items"].includes(cleanTable)) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Stock/Data User cannot modify customer orders." }
        });
      }
    }

    // Only 'owner' can modify admin_users table
    const isReadAction = action === "select" || (!action && req.method === "GET");
    if (cleanTable === "admin_users" && !isReadAction) {
      if (userRole !== "owner") {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Only restaurant owners can modify administrative staff users." }
        });
      }
    }

    // ─────────────────────────────────────────────────────────────
    // 4.2 CRUD OPERATIONS
    // ─────────────────────────────────────────────────────────────

    // 4.2.1 SELECT
    if (action === "select" || (!action && req.method === "GET")) {
      let query = supabase.from(cleanTable).select((options && options.select) || "*");

      // Enforce customer ownership for non-staff
      if (!isStaff && currentUser) {
        if (cleanTable === "orders") {
          query = query.eq("user_id", currentUser.id);
        } else if (cleanTable === "customer_profiles") {
          query = query.eq("id", currentUser.id);
        }
      } else if (userRole === "delivery" && cleanTable === "orders" && authState.staffId) {
        query = query.eq("assigned_delivery_partner_id", authState.staffId);
      }

      if (filter && typeof filter === "object") {
        for (const [key, val] of Object.entries(filter)) {
          if (val === null) {
            query = query.is(key, null);
          } else {
            query = query.eq(key, val);
          }
        }
      }

      const limit = Math.min((options && options.limit) || 1000, 2000);
      query = query.limit(limit);

      if (options && options.sort) {
        const sortCol = Object.keys(options.sort)[0];
        const ascending = options.sort[sortCol] === 1;
        query = query.order(sortCol, { ascending });
      }

      const { data: rows, error: selectErr } = await query;
      if (selectErr) {
        return res.status(400).json({ data: null, error: { message: selectErr.message } });
      }
      return res.status(200).json({ data: rows || [], error: null });
    }

    // 4.2.2 INSERT
    if (action === "insert" || (!action && req.method === "POST")) {
      let records = Array.isArray(data) ? data : [data || {}];
      if (records.length === 0) return res.status(200).json({ data: [], error: null });

      // Sanitize review insertion
      if (cleanTable === "reviews" && !isStaff) {
        records = records.map((r) => ({
          customer_name: String(r.customer_name || "Guest").trim().slice(0, 50),
          customer_phone: String(r.customer_phone || "").replace(/\D/g, "").slice(0, 15),
          rating: Math.max(1, Math.min(5, parseInt(r.rating, 10) || 5)),
          comment: String(r.comment || "").trim().slice(0, 500),
          order_number: r.order_number ? String(r.order_number).slice(0, 20) : null,
          approved: false, // Reviews require staff approval before public display
          created_at: new Date().toISOString()
        }));
      }

      // Prevent mass assignment of privileged fields on orders if inserted through db.js
      if (cleanTable === "orders" && !["owner", "manager", "admin"].includes(userRole)) {
        records = records.map((r) => {
          const sanitized = { ...r };
          delete sanitized.id;
          if (sanitized.payment_status === "paid" && userRole !== "cashier") {
            sanitized.payment_status = "unpaid";
          }
          return sanitized;
        });
      }

      const { data: inserted, error: insertErr } = await supabase
        .from(cleanTable)
        .insert(records)
        .select();

      if (insertErr) {
        return res.status(400).json({ data: null, error: { message: insertErr.message } });
      }
      return res.status(201).json({ data: inserted || [], error: null });
    }

    // 4.2.3 UPDATE
    if (action === "update" || (!action && (req.method === "PATCH" || req.method === "PUT"))) {
      if (!filter || typeof filter !== "object" || Object.keys(filter).length === 0) {
        return res.status(400).json({
          data: null,
          error: { message: "Filter criteria required to prevent accidental mass updates." }
        });
      }

      const rawUpdate = updates || data || {};
      const safeUpdate = { ...rawUpdate };

      // Prevent mutating primary immutable fields
      delete safeUpdate.id;
      delete safeUpdate.created_at;

      // Role-specific field protection on orders
      if (cleanTable === "orders") {
        if (userRole === "kitchen") {
          // Kitchen can only update preparation status
          const allowedKitchenKeys = ["status", "updated_at"];
          for (const key of Object.keys(safeUpdate)) {
            if (!allowedKitchenKeys.includes(key)) {
              delete safeUpdate[key];
            }
          }
        } else if (userRole === "delivery") {
          const requestedDeliveryStatus = String(safeUpdate.delivery_status || "").toLowerCase().trim();
          if (["accept", "accepted", "reject", "rejected"].includes(requestedDeliveryStatus)) {
            return res.status(400).json({
              data: null,
              error: { message: "ACCEPT_REJECT_NOT_SUPPORTED: In-house Delivery Partners receive auto-assigned orders without Accept/Reject actions." }
            });
          }
          const allowedDeliveryKeys = [
            "delivery_status",
            "delivery_notes",
            "delivery_picked_up_at",
            "delivery_delivered_at",
            "delivery_collected_amount",
            "delivery_payment_mode",
            "status",
            "payment_status",
            "payment_method",
            "updated_at"
          ];
          for (const key of Object.keys(safeUpdate)) {
            if (!allowedDeliveryKeys.includes(key)) {
              delete safeUpdate[key];
            }
          }
        }
        // Only manager/owner/admin may mark an order refunded/voided, and only through void_closed_order_atomic
        if (
          (String(safeUpdate.payment_status || "").toLowerCase() === "refunded" ||
            String(safeUpdate.notes || "").includes("[VOIDED]")) &&
          !["owner", "manager", "admin"].includes(userRole)
        ) {
          return res.status(403).json({
            data: null,
            error: { message: "Forbidden. Voiding or refunding closed orders requires manager authorization." }
          });
        }
      }

      // Enforce delivery partner ownership on UPDATE queries to prevent cross-order IDOR
      if (userRole === "delivery" && cleanTable === "orders" && !authState.staffId) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Delivery partner staff identity is required to update assigned orders." }
        });
      }

      let query = supabase.from(cleanTable).update({
        ...safeUpdate,
        updated_at: new Date().toISOString()
      });

      for (const [key, val] of Object.entries(filter)) {
        if (userRole === "delivery" && cleanTable === "orders" && key === "assigned_delivery_partner_id") {
          continue;
        }
        query = query.eq(key, val);
      }

      if (userRole === "delivery" && cleanTable === "orders") {
        query = query.eq("assigned_delivery_partner_id", authState.staffId);
      }

      const { data: updated, error: updateErr } = await query.select();
      if (updateErr) {
        return res.status(400).json({ data: null, error: { message: updateErr.message } });
      }
      return res.status(200).json({ data: updated || [], error: null });
    }

    // 4.2.4 DELETE
    if (action === "delete" || (!action && req.method === "DELETE")) {
      if (!filter || typeof filter !== "object" || Object.keys(filter).length === 0) {
        return res.status(400).json({
          data: null,
          error: { message: "Specific filter criteria required to prevent accidental mass deletion." }
        });
      }

      // Financial payment history is strictly append-only
      if (cleanTable === "payment_history") {
        return res.status(403).json({
          data: null,
          error: { message: "HARD_DELETE_FORBIDDEN: Financial payment_history records are immutable and cannot be deleted." }
        });
      }

      // Restrict deletion of orders and order_items to owners, managers, and admins only
      if (["orders", "order_items"].includes(cleanTable) && !["owner", "manager", "admin"].includes(userRole)) {
        return res.status(403).json({
          data: null,
          error: { message: "Forbidden. Order deletion requires owner or manager authorization." }
        });
      }

      // Prevent hard deletion of closed/settled/refunded financial invoices regardless of filter keys (id, order_number, etc.)
      if (cleanTable === "orders" || cleanTable === "order_items") {
        const isClosedOrderRow = (o) =>
          Boolean(
            o &&
              (String(o.ticket_status || "").toUpperCase() === "CLOSED" ||
                ["paid", "refunded"].includes(String(o.payment_status || "").toLowerCase()) ||
                String(o.status || "").toLowerCase() === "delivered" ||
                String(o.notes || "").includes("[VOIDED]"))
          );

        if (cleanTable === "orders") {
          let checkQuery = supabase
            .from("orders")
            .select("id, order_number, status, payment_status, ticket_status, notes");
          for (const [key, val] of Object.entries(filter)) {
            checkQuery = val === null ? checkQuery.is(key, null) : checkQuery.eq(key, val);
          }
          const { data: matchedOrders } = await checkQuery.limit(50);
          const protectedOrder = (matchedOrders || []).find(isClosedOrderRow);
          if (protectedOrder) {
            return res.status(403).json({
              data: null,
              error: {
                message: `HARD_DELETE_FORBIDDEN: Closed or settled financial invoice #${protectedOrder.order_number || protectedOrder.id} cannot be permanently deleted. Use void_closed_order_atomic or amend_closed_order_atomic instead.`
              }
            });
          }
        } else {
          const orderIdsToCheck = new Set();
          if (filter.order_id) {
            orderIdsToCheck.add(filter.order_id);
          } else {
            let itemCheckQuery = supabase.from("order_items").select("order_id");
            for (const [key, val] of Object.entries(filter)) {
              itemCheckQuery = val === null ? itemCheckQuery.is(key, null) : itemCheckQuery.eq(key, val);
            }
            const { data: matchedItems } = await itemCheckQuery.limit(50);
            for (const row of matchedItems || []) {
              if (row?.order_id) orderIdsToCheck.add(row.order_id);
            }
          }
          for (const oid of orderIdsToCheck) {
            const { data: targetOrder } = await supabase
              .from("orders")
              .select("id, order_number, status, payment_status, ticket_status, notes")
              .eq("id", oid)
              .maybeSingle();
            if (isClosedOrderRow(targetOrder)) {
              return res.status(403).json({
                data: null,
                error: {
                  message: `HARD_DELETE_FORBIDDEN: Closed or settled financial invoice #${targetOrder.order_number || targetOrder.id} cannot be permanently deleted. Use void_closed_order_atomic or amend_closed_order_atomic instead.`
                }
              });
            }
          }
        }
      }

      let query = supabase.from(cleanTable).delete();

      for (const [key, val] of Object.entries(filter)) {
        query = query.eq(key, val);
      }

      const { data: deleted, error: deleteErr } = await query.select();
      if (deleteErr) {
        return res.status(400).json({ data: null, error: { message: deleteErr.message } });
      }
      return res.status(200).json({ data: { deletedCount: deleted ? deleted.length : 1 }, error: null });
    }

    return res.status(400).json({ error: "Unsupported action: " + action });
  } catch (error) {
    console.error("[Supabase API Dispatcher Error]:", error);
    return res.status(500).json({
      data: null,
      error: { message: error.message || "Internal server error" }
    });
  }
}
