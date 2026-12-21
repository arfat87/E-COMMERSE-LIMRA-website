import crypto from "crypto";
import { supabase } from "./supabase.js";
import { sendError } from "./api-response.js";

/**
 * Canonical role section toggle defaults (Admin-controlled live ON/OFF switches).
 * All 16 granular Cashier toggles are declared explicitly and mirrored in TOGGLE_CATALOG.cashier.
 */
const ADMIN_CASHIER_FULL_TOGGLES = {
  "admin.full_control": true,
  "cashier.pos_billing": true,
  "cashier.hold_orders": true,
  "cashier.kot_print": true,
  "cashier.online_orders": true,
  "cashier.tables": true,
  "cashier.delivery_dispatch": true,
  "cashier.daily_data_only": false,
  "cashier.full_sales": true,
  "cashier.item_report": true,
  "cashier.show_total_sales": true,
  "cashier.shift_management": true,
  "cashier.stock_view": true,
  "cashier.stock_in_out": true,
  "cashier.void_discount": true,
  "cashier.refund_closed": true,
  "cashier.reprint_bill": true,
  "cashier.edit_item_price": true,
  "cashier.customer_lookup": true
};

export const DEFAULT_ROLE_SECTION_TOGGLES = {
  owner: { ...ADMIN_CASHIER_FULL_TOGGLES },
  admin: { ...ADMIN_CASHIER_FULL_TOGGLES },
  manager: { ...ADMIN_CASHIER_FULL_TOGGLES },
  cashier: {
    "cashier.pos_billing": true,
    "cashier.hold_orders": true,
    "cashier.kot_print": true,
    "cashier.online_orders": true,
    "cashier.tables": true,
    "cashier.delivery_dispatch": true,
    "cashier.daily_data_only": true,
    "cashier.full_sales": false,
    "cashier.item_report": true,
    "cashier.show_total_sales": true,
    "cashier.shift_management": true,
    "cashier.stock_view": true,
    "cashier.stock_in_out": false,
    "cashier.void_discount": false,
    "cashier.refund_closed": false,
    "cashier.reprint_bill": true,
    "cashier.edit_item_price": false,
    "cashier.customer_lookup": true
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

export const DEFAULT_CASHIER_GUARDRAILS = {
  max_discount_pct: 0,
  require_pin_for_void_refund: true,
  sales_days_limit: 1
};

export function clampDiscountPct(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n * 100) / 100));
}

/**
 * Clamps sales history day-limit guardrail:
 *   0 = Unlimited (All Days), 1..365 = Last N IST days.
 */
export function clampSalesDaysLimit(value, fallback = 1) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  if (n <= 0) return 0;
  return Math.min(365, n);
}

/**
 * Resolves numeric/security guardrails for Cashier POS (e.g. max manual discount % without Manager PIN,
 * sales history day limit).
 * Precedence: per-user overrides -> role pos_permissions -> role section_toggles -> defaults.
 */
export function resolveCashierGuardrails(role, posPermissions = {}, roleToggles = {}, userOverrides = {}) {
  const normRole = normalizeBackendRole(role);
  if (["owner", "admin", "manager"].includes(normRole)) {
    return {
      max_discount_pct: 100,
      require_pin_for_void_refund: false,
      sales_days_limit: 0
    };
  }

  let maxDisc = DEFAULT_CASHIER_GUARDRAILS.max_discount_pct;
  let requirePin = DEFAULT_CASHIER_GUARDRAILS.require_pin_for_void_refund;
  let salesDaysLimit = DEFAULT_CASHIER_GUARDRAILS.sales_days_limit;

  const sources = [roleToggles, posPermissions, userOverrides];
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    if (src.max_discount_pct !== undefined && src.max_discount_pct !== null && src.max_discount_pct !== "") {
      maxDisc = clampDiscountPct(src.max_discount_pct, maxDisc);
    } else if (src["cashier.max_discount_pct"] !== undefined && src["cashier.max_discount_pct"] !== null && src["cashier.max_discount_pct"] !== "") {
      maxDisc = clampDiscountPct(src["cashier.max_discount_pct"], maxDisc);
    }
    if (typeof src.require_pin_for_void_refund === "boolean") {
      requirePin = src.require_pin_for_void_refund;
    } else if (typeof src["cashier.require_pin_for_void_refund"] === "boolean") {
      requirePin = src["cashier.require_pin_for_void_refund"];
    }
    if (src.sales_days_limit !== undefined && src.sales_days_limit !== null && src.sales_days_limit !== "") {
      salesDaysLimit = clampSalesDaysLimit(src.sales_days_limit, salesDaysLimit);
    } else if (src["cashier.sales_days_limit"] !== undefined && src["cashier.sales_days_limit"] !== null && src["cashier.sales_days_limit"] !== "") {
      salesDaysLimit = clampSalesDaysLimit(src["cashier.sales_days_limit"], salesDaysLimit);
    }
  }

  return {
    max_discount_pct: maxDisc,
    require_pin_for_void_refund: requirePin,
    sales_days_limit: salesDaysLimit
  };
}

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
 * Extract Bearer token from request headers only (never from URL query strings).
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

  return null;
}

export function isMissingSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.message || "");
  return (
    code === "42703" ||
    code === "42P01" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    /column .* does not exist|Could not find the .* in the schema cache|relation .* does not exist/i.test(msg)
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_POSTGREST_EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * Schema-resilient lookup of a staff record in `admin_users` (handles unmigrated
 * columns like `role_id`/`store_id`/`section_overrides` AND case-insensitive email match,
 * while guarding UUID `user_id` queries against non-UUID dev IDs like `dev-admin-local`).
 */
export async function lookupStaffRecord(dbClient, user) {
  if (!dbClient || !user) return null;
  const userId = user.id ? String(user.id).trim() : "";
  const hasValidUuid = Boolean(userId && UUID_RE.test(userId));
  const cleanEmail = String(user.email || "").toLowerCase().trim();
  const hasSafeOrEmail = Boolean(cleanEmail && SAFE_POSTGREST_EMAIL_RE.test(cleanEmail));
  if (!hasValidUuid && !cleanEmail) return null;

  // 1. Primary schema-safe lookup using `*` (never fails if optional columns are not yet migrated)
  try {
    const orParts = [];
    if (hasValidUuid) orParts.push(`user_id.eq.${userId}`);
    if (hasSafeOrEmail) orParts.push(`email.ilike.${cleanEmail}`);
    const q = dbClient.from("admin_users").select("*");
    if (typeof q.or === "function" && orParts.length > 0) {
      const { data, error } = await q.or(orParts.join(",")).limit(1);
      if (!error && Array.isArray(data) && data.length > 0) {
        return data[0];
      }
    }
  } catch {
    // Fall through to individual lookups
  }

  // 2. Fallback: direct user_id equality lookup (UUID-guarded)
  if (hasValidUuid) {
    try {
      const q = dbClient.from("admin_users").select("*");
      if (typeof q.eq === "function") {
        const step = q.eq("user_id", userId);
        const res = typeof step.limit === "function" ? await step.limit(1) : await step.maybeSingle();
        if (!res?.error) {
          const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
          if (row) return row;
        }
      }
    } catch {}
  }

  // 3. Fallback: case-insensitive email lookup (ilike -> eq fallback for minimal mocks)
  if (cleanEmail) {
    try {
      const q = dbClient.from("admin_users").select("*");
      if (typeof q.ilike === "function") {
        const step = q.ilike("email", cleanEmail);
        const res = typeof step.limit === "function" ? await step.limit(1) : await step.maybeSingle();
        if (!res?.error) {
          const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
          if (row) return row;
        }
      }
    } catch {}

    try {
      const q = dbClient.from("admin_users").select("*");
      if (typeof q.eq === "function") {
        const step = q.eq("email", cleanEmail);
        const res = typeof step.limit === "function" ? await step.limit(1) : await step.maybeSingle();
        if (!res?.error) {
          const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
          if (row) return row;
        }
      }
    } catch {}
  }

  return null;
}

/**
 * Schema-resilient lookup of a role row in `roles` (gracefully degrades when
 * `public.roles` table or `section_toggles` column has not been migrated yet).
 */
export async function lookupRoleRecord(dbClient, { roleId = null, roleName = null } = {}) {
  if (!dbClient || (!roleId && !roleName)) return null;
  try {
    if (roleId) {
      const { data, error } = await dbClient
        .from("roles")
        .select("*")
        .eq("id", roleId)
        .maybeSingle();
      if (!error && data) return data;
      if (error && isMissingSchemaError(error)) return null;
    }
    if (roleName) {
      const q = dbClient.from("roles").select("*");
      const runner = typeof q.ilike === "function" ? q.ilike("name", roleName) : q.eq("name", roleName);
      const { data, error } = await runner.maybeSingle();
      if (!error && data) return data;
    }
  } catch {}
  return null;
}

/**
 * Resolves an API token row into a least-privilege auth context governed strictly by `api_tokens.scopes`.
 * Never unconditionally grants `admin` unless explicitly scoped.
 */
export function resolveApiTokenAuth(apiTok) {
  const rawScopes = Array.isArray(apiTok?.scopes) ? apiTok.scopes : [];
  const scopes = rawScopes.map((s) => String(s || "").toLowerCase().trim()).filter(Boolean);

  let derivedRole = "api_readonly";
  if (scopes.includes("admin") || scopes.includes("admin:full") || scopes.includes("*")) {
    derivedRole = "admin";
  } else if (scopes.includes("manager")) {
    derivedRole = "manager";
  } else if (scopes.includes("cashier") || scopes.includes("pos:billing")) {
    derivedRole = "cashier";
  } else if (scopes.includes("delivery")) {
    derivedRole = "delivery";
  } else if (scopes.includes("kitchen")) {
    derivedRole = "kitchen";
  } else if (scopes.includes("waiter")) {
    derivedRole = "waiter";
  } else if (scopes.includes("data_user") || scopes.includes("inventory:write")) {
    derivedRole = "data_user";
  }

  return {
    user: {
      id: apiTok.created_by || apiTok.id,
      email: "api-token@limra.local",
      apiTokenId: apiTok.id,
      apiTokenName: apiTok.name
    },
    staffId: apiTok.created_by || apiTok.id,
    role: derivedRole,
    scopes,
    sectionToggles: derivedRole === "api_readonly" ? {} : resolveEffectiveSectionToggles(derivedRole),
    isApiToken: true,
    error: null
  };
}

export function hasApiTokenScope(auth, requiredScope) {
  if (!auth?.isApiToken) return true;
  const scopes = Array.isArray(auth.scopes) ? auth.scopes : [];
  if (scopes.includes("*") || scopes.includes("admin") || scopes.includes("admin:full")) return true;
  return scopes.includes(String(requiredScope || "").toLowerCase().trim());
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
    const cashierGuardrails =
      req.cashierGuardrails ||
      resolveCashierGuardrails(role, req.posPermissions, req.roleSectionToggles || sectionToggles, req.sectionOverrides);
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
      cashierGuardrails,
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
            return resolveApiTokenAuth(apiTok);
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
          return resolveApiTokenAuth(apiTok);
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
      const staffRow = await lookupStaffRecord(supabase, user);

      if (staffRow) {
        if (staffRow.is_active === false) {
          return { user: null, role: null, error: "Staff account is deactivated." };
        }
        staffId = staffRow.id || null;
        role = normalizeBackendRole(staffRow.role || "admin") || "admin";
        roleId = staffRow.role_id || null;
        storeId = staffRow.store_id || null;
        sectionOverrides =
          staffRow.section_overrides && typeof staffRow.section_overrides === "object"
            ? staffRow.section_overrides
            : {};

        const roleRow = await lookupRoleRecord(supabase, { roleId, roleName: roleId ? null : role });
        if (roleRow) {
          roleId = roleId || roleRow.id || null;
          posPermissions = roleRow.pos_permissions || {};
          backofficePermissions = roleRow.backoffice_permissions || {};
          roleSectionToggles = roleRow.section_toggles || {};
        }
      }
    } catch (dbErr) {
      console.warn("[Auth Middleware Role Lookup Notice]:", dbErr.message);
    }

    const sectionToggles = resolveEffectiveSectionToggles(role, roleSectionToggles, sectionOverrides);
    const cashierGuardrails = resolveCashierGuardrails(role, posPermissions, roleSectionToggles, sectionOverrides);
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
      cashierGuardrails,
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

export const ROLE_HIERARCHY_RANK = Object.freeze({
  owner: 100,
  admin: 80,
  manager: 60,
  cashier: 40,
  waiter: 30,
  delivery: 30,
  kitchen: 30,
  data_user: 30,
  api_readonly: 15,
  customer: 10
});

/**
 * Checks whether `actorRole` is allowed to create, assign, modify, or deactivate `targetRole`.
 * Enforces strict hierarchy: only `owner` can manage `owner`/`admin`; `admin` can manage `manager` and below;
 * `manager` and below cannot manage staff roles.
 */
export function canManageRole(actorRole, targetRole) {
  const actor = normalizeBackendRole(actorRole);
  const target = normalizeBackendRole(targetRole);
  if (!actor || !target) return false;
  if (actor === "owner") return true;
  if (actor === "admin") {
    return (ROLE_HIERARCHY_RANK[target] || 0) < ROLE_HIERARCHY_RANK.admin;
  }
  return false;
}

/**
 * Role hierarchy evaluation across all 8 canonical roles.
 * Strictly prevents `manager` from satisfying `["owner", "admin"]` checks.
 */
export function hasRequiredRole(userRole, allowedRoles) {
  if (!userRole || !allowedRoles || allowedRoles.length === 0) return false;
  const role = normalizeBackendRole(userRole);
  const normalizedAllowed = allowedRoles.map((r) => normalizeBackendRole(r));

  if (role === "owner") return true;

  if (role === "admin") {
    return normalizedAllowed.some((r) =>
      ["admin", "manager", "cashier", "kitchen", "waiter", "delivery", "data_user"].includes(r)
    );
  }

  if (role === "manager") {
    return normalizedAllowed.some((r) =>
      ["manager", "cashier", "kitchen", "waiter", "delivery", "data_user"].includes(r)
    );
  }

  if (["cashier", "kitchen", "waiter", "delivery", "data_user"].includes(role)) {
    return normalizedAllowed.includes(role);
  }

  return normalizedAllowed.includes(role);
}

/**
 * Strict guard requiring `owner` or `admin` role (rejects `manager` and all lower roles).
 */
export async function requireOwnerOrAdmin(req, res) {
  const auth = await authenticateUser(req);
  if (!auth.user) {
    sendError(req, res, {
      status: 401,
      code: "UNAUTHORIZED",
      message: auth.error || "Unauthorized. Please log in to perform this action."
    });
    return null;
  }
  const role = normalizeBackendRole(auth.role);
  if (role !== "owner" && role !== "admin") {
    sendError(req, res, {
      status: 403,
      code: "FORBIDDEN",
      message: `Forbidden. Role '${auth.role}' requires owner or admin privileges.`
    });
    return null;
  }
  return auth;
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
