import crypto from "crypto";
import { supabase } from "./supabase.js";
import { sendError } from "./api-response.js";

/**
 * Canonical role section toggle defaults (Admin-controlled live ON/OFF switches).
 */
export const DEFAULT_ROLE_SECTION_TOGGLES = {
  owner: {
    "admin.full_control": true,
    "cashier.pos_billing": true,
    "cashier.daily_data_only": false,
    "cashier.full_sales": true,
    "cashier.online_orders": true,
    "cashier.tables": true,
    "cashier.delivery_dispatch": true,
    "cashier.stock_view": true,
    "cashier.void_discount": true
  },
  admin: {
    "admin.full_control": true,
    "cashier.pos_billing": true,
    "cashier.daily_data_only": false,
    "cashier.full_sales": true,
    "cashier.online_orders": true,
    "cashier.tables": true,
    "cashier.delivery_dispatch": true,
    "cashier.stock_view": true,
    "cashier.void_discount": true
  },
  manager: {
    "admin.full_control": true,
    "cashier.pos_billing": true,
    "cashier.daily_data_only": false,
    "cashier.full_sales": true,
    "cashier.online_orders": true,
    "cashier.tables": true,
    "cashier.delivery_dispatch": true,
    "cashier.stock_view": true,
    "cashier.void_discount": true
  },
  cashier: {
    "cashier.pos_billing": true,
    "cashier.daily_data_only": true,
    "cashier.full_sales": false,
    "cashier.online_orders": true,
    "cashier.tables": true,
    "cashier.delivery_dispatch": true,
    "cashier.stock_view": false,
    "cashier.void_discount": false
  },
  waiter: {
    "waiter.floor_plan": true,
    "waiter.take_order": true,
    "waiter.alerts": true,
    "waiter.bill_request": true,
    "waiter.table_transfer": false
  },
  delivery: {
    "delivery.order_queue": true,
    "delivery.live_map": true,
    "delivery.payment_collect": true,
    "delivery.history_handover": true
  },
  kitchen: {
    "kitchen.kds_queue": true,
    "kitchen.oos_toggle": false
  },
  data_user: {
    "data_user.inventory": true,
    "data_user.menu_edit": true,
    "data_user.finance": false
  }
};

export const STAFF_BACKEND_ROLES = [
  "owner",
  "admin",
  "manager",
  "cashier",
  "waiter",
  "delivery",
  "kitchen",
  "data_user"
];

/**
 * Normalizes staff/customer designation strings into canonical system role keys.
 */
export function normalizeBackendRole(role) {
  if (!role || typeof role !== "string") return "";
  const r = role.toLowerCase().trim();
  if (!r) return "";
  if (r === "owner" || r.includes("owner")) return "owner";
  if (r === "admin" || r === "administrator" || r.includes("admin")) return "admin";
  if (r === "manager" || r.includes("manager")) return "manager";
  if (r === "cashier" || r.includes("cashier") || r.includes("billing")) return "cashier";
  if (r === "waiter" || r === "captain" || r.includes("waiter") || r.includes("captain")) return "waiter";
  if (r === "delivery" || r.includes("delivery") || r.includes("rider")) return "delivery";
  if (r === "kitchen" || r.includes("kitchen") || r.includes("chef") || r.includes("cook")) return "kitchen";
  if (r === "data_user" || r === "stock_user" || r.includes("data / stock") || r.includes("stock user")) return "data_user";
  return r;
}

export function isStaffBackendRole(role) {
  return STAFF_BACKEND_ROLES.includes(normalizeBackendRole(role));
}

/**
 * Computes effective ON/OFF section toggles by merging role defaults,
 * DB role JSONB, and per-user overrides while enforcing core billing invariants.
 */
export function resolveEffectiveSectionToggles(role, roleToggles = {}, userOverrides = {}) {
  const normRole = normalizeBackendRole(role);
  const defaults = DEFAULT_ROLE_SECTION_TOGGLES[normRole] || {};
  const merged = {
    ...defaults,
    ...(roleToggles && typeof roleToggles === "object" ? roleToggles : {}),
    ...(userOverrides && typeof userOverrides === "object" ? userOverrides : {})
  };

  if (["owner", "admin", "manager", "cashier"].includes(normRole)) {
    merged["cashier.pos_billing"] = true;
  }
  return merged;
}

/**
 * Checks whether an authenticated user has live ON access to a given section key.
 */
export function hasSectionAccess(auth, toggleKey) {
  if (!auth || !auth.user) return false;
  const normRole = normalizeBackendRole(auth.role);
  if (["owner", "admin", "manager"].includes(normRole)) return true;
  if (!toggleKey) return isStaffBackendRole(normRole);
  const toggles =
    auth.sectionToggles ||
    resolveEffectiveSectionToggles(normRole, auth.roleSectionToggles, auth.sectionOverrides);
  return toggles[toggleKey] === true;
}

/**
 * Extract Bearer token from request headers or query params
 */
export function extractBearerToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization;
  if (authHeader && typeof authHeader === "string") {
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length === 2 && /^Bearer$/i.test(parts[0])) {
      return parts[1];
    }
    if (parts.length === 1 && parts[0].length > 20) {
      return parts[0];
    }
  }

  if (req.headers?.["x-access-token"]) {
    return String(req.headers["x-access-token"]).trim();
  }

  if (req.query?.access_token) {
    return String(req.query.access_token).trim();
  }

  return null;
}

/**
 * Authenticate request via Supabase Auth token (or API token) and resolve role + section toggles.
 *
 * Supported staff roles:
 * - 'owner': Full administrative and system control
 * - 'admin' / 'manager': Operations, inventory, pricing, analytics, orders, RBAC
 * - 'cashier': POS, billing, orders, tables, payments (with live Admin section toggles)
 * - 'waiter': Floor plan, multi-round KOTs, alerts, bill requests
 * - 'delivery': Assigned delivery orders, Google Maps drop routing, COD payment collection
 * - 'kitchen': Kitchen KDS queue & optional out-of-stock toggle
 * - 'data_user': Stock/inventory operations & catalog entry (financial totals hidden)
 * - 'customer': Authenticated end customer
 */
export async function authenticateUser(req) {
  if (req.user) {
    const role = normalizeBackendRole(req.role || req.userRole || req.user.role || "customer") || "customer";
    const sectionToggles =
      req.sectionToggles ||
      resolveEffectiveSectionToggles(role, req.roleSectionToggles, req.sectionOverrides);
    return {
      user: req.user,
      staffId: req.staffId || req.user.staffId || req.user.id || null,
      role,
      roleId: req.roleId || null,
      storeId: req.storeId || null,
      posPermissions: req.posPermissions || {},
      backofficePermissions: req.backofficePermissions || {},
      sectionOverrides: req.sectionOverrides || {},
      sectionToggles,
      error: null
    };
  }

  const token = extractBearerToken(req);
  if (!token) {
    return { user: null, role: null, error: "Missing authorization token" };
  }

  try {
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    if (token.startsWith("limra_")) {
      try {
        const { data: apiTok, error: tokErr } = await supabase
          .from("api_tokens")
          .select("id, name, scopes, expires_at, revoked, created_by")
          .eq("token_hash", tokenHash)
          .eq("revoked", false)
          .maybeSingle();

        if (!tokErr && apiTok) {
          const notExpired = !apiTok.expires_at || new Date(apiTok.expires_at) > new Date();
          if (notExpired) {
            supabase
              .from("api_tokens")
              .update({ last_used_at: new Date().toISOString() })
              .eq("id", apiTok.id)
              .then(() => {})
              .catch(() => {});
            return {
              user: {
                id: apiTok.created_by || apiTok.id,
                email: "api-token@limra.local",
                apiTokenId: apiTok.id,
                apiTokenName: apiTok.name
              },
              staffId: apiTok.created_by || apiTok.id,
              role: "admin",
              scopes: Array.isArray(apiTok.scopes) ? apiTok.scopes : [],
              sectionToggles: resolveEffectiveSectionToggles("admin"),
              isApiToken: true,
              error: null
            };
          }
        }
      } catch (apiTokEx) {
        console.warn("[Auth Middleware API Token Notice]:", apiTokEx.message);
      }
      return { user: null, role: null, error: "Invalid or revoked API token" };
    }

    const { data: authData, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !authData?.user) {
      try {
        const { data: apiTok, error: tokErr } = await supabase
          .from("api_tokens")
          .select("id, name, scopes, expires_at, revoked, created_by")
          .eq("token_hash", tokenHash)
          .eq("revoked", false)
          .maybeSingle();

        if (!tokErr && apiTok && (!apiTok.expires_at || new Date(apiTok.expires_at) > new Date())) {
          supabase
            .from("api_tokens")
            .update({ last_used_at: new Date().toISOString() })
            .eq("id", apiTok.id)
            .then(() => {})
            .catch(() => {});
          return {
            user: {
              id: apiTok.created_by || apiTok.id,
              email: "api-token@limra.local",
              apiTokenId: apiTok.id,
              apiTokenName: apiTok.name
            },
            staffId: apiTok.created_by || apiTok.id,
            role: "admin",
            scopes: Array.isArray(apiTok.scopes) ? apiTok.scopes : [],
            sectionToggles: resolveEffectiveSectionToggles("admin"),
            isApiToken: true,
            error: null
          };
        }
      } catch {}
      return { user: null, role: null, error: authErr?.message || "Invalid or expired token" };
    }

    const user = authData.user;
    const cleanEmail = (user.email || "").toLowerCase().trim();

    let role = "customer";
    let staffId = null;
    let roleId = null;
    let posPermissions = {};
    let backofficePermissions = {};
    let roleSectionToggles = {};
    let sectionOverrides = {};
    let storeId = null;

    try {
      const { data: adminRows } = await supabase
        .from("admin_users")
        .select("id, role, role_id, store_id, email, user_id, is_active, section_overrides")
        .or(`user_id.eq.${user.id},email.eq.${cleanEmail}`)
        .limit(1);

      if (adminRows && adminRows.length > 0) {
        if (adminRows[0].is_active === false) {
          return { user: null, role: null, error: "Staff account is deactivated." };
        }
        staffId = adminRows[0].id || null;
        role = normalizeBackendRole(adminRows[0].role || "admin") || "admin";
        roleId = adminRows[0].role_id || null;
        storeId = adminRows[0].store_id || null;
        sectionOverrides = adminRows[0].section_overrides || {};

        if (roleId) {
          const { data: roleRow } = await supabase
            .from("roles")
            .select("pos_permissions, backoffice_permissions, section_toggles")
            .eq("id", roleId)
            .maybeSingle();
          if (roleRow) {
            posPermissions = roleRow.pos_permissions || {};
            backofficePermissions = roleRow.backoffice_permissions || {};
            roleSectionToggles = roleRow.section_toggles || {};
          }
        }
      }
    } catch (dbErr) {
      console.warn("[Auth Middleware Role Lookup Notice]:", dbErr.message);
    }

    const sectionToggles = resolveEffectiveSectionToggles(role, roleSectionToggles, sectionOverrides);
    return {
      user,
      staffId,
      role,
      roleId,
      storeId,
      posPermissions,
      backofficePermissions,
      roleSectionToggles,
      sectionOverrides,
      sectionToggles,
      error: null
    };
  } catch (err) {
    return { user: null, role: null, error: err.message || "Authentication error" };
  }
}

export function hasGranularPermission(auth, scope, key) {
  if (!auth) return false;
  if (normalizeBackendRole(auth.role) === "owner") return true;
  const map = scope === "pos" ? auth.posPermissions : auth.backofficePermissions;
  if (map && typeof map[key] === "boolean") return map[key];
  return hasRequiredRole(auth.role, ["owner", "admin", "manager"]);
}

/**
 * Require valid authenticated user. Responds with 401 if unauthenticated.
 */
export async function requireAuth(req, res) {
  const auth = await authenticateUser(req);
  if (!auth.user) {
    res.status(401).json({
      success: false,
      error: auth.error || "Unauthorized. Valid authentication credentials required."
    });
    return null;
  }
  return auth;
}

/**
 * Role hierarchy evaluation across all 8 canonical roles.
 */
export function hasRequiredRole(userRole, allowedRoles) {
  if (!userRole || !allowedRoles || allowedRoles.length === 0) return false;
  const role = normalizeBackendRole(userRole);
  const normalizedAllowed = allowedRoles.map((r) => normalizeBackendRole(r));

  if (role === "owner") return true;

  if (role === "admin" || role === "manager") {
    return normalizedAllowed.some((r) =>
      ["admin", "manager", "cashier", "kitchen", "waiter", "delivery", "data_user"].includes(r)
    );
  }

  if (["cashier", "kitchen", "waiter", "delivery", "data_user"].includes(role)) {
    return normalizedAllowed.includes(role);
  }

  return normalizedAllowed.includes(role);
}

/**
 * Require user to possess one of the allowed roles.
 */
export async function requireRole(req, res, allowedRoles = []) {
  const auth = await authenticateUser(req);
  if (!auth.user) {
    res.status(401).json({
      success: false,
      error: auth.error || "Unauthorized. Please log in to perform this action."
    });
    return null;
  }

  if (allowedRoles.length > 0 && !hasRequiredRole(auth.role, allowedRoles)) {
    res.status(403).json({
      success: false,
      error: `Forbidden. Role '${auth.role}' is not authorized to access this resource. Allowed roles: [${allowedRoles.join(", ")}]`
    });
    return null;
  }

  return auth;
}

/**
 * Require both an allowed role AND an active Admin section toggle for non-admin roles.
 */
export async function requireSectionAccess(req, res, allowedRoles = [], toggleKey = null) {
  const auth = await authenticateUser(req);
  if (!auth.user) {
    sendError(req, res, {
      status: 401,
      code: "UNAUTHORIZED",
      message: auth.error || "Unauthorized. Please log in to perform this action."
    });
    return null;
  }

  if (allowedRoles.length > 0 && !hasRequiredRole(auth.role, allowedRoles)) {
    sendError(req, res, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${auth.role}' is not authorized to access this resource.`
    });
    return null;
  }

  if (toggleKey && !hasSectionAccess(auth, toggleKey)) {
    sendError(req, res, {
      status: 403,
      code: "SECTION_DISABLED",
      message: `Access denied: Section '${toggleKey}' is currently turned OFF by Administrator.`
    });
    return null;
  }

  return auth;
}
