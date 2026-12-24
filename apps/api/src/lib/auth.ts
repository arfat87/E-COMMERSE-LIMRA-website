/**
 * @limra/api — JWT & API Token Authentication + RBAC Middleware
 *
 * Extracts tokens strictly from HTTP headers (NEVER query strings),
 * resolves staff role + section toggles + Cashier guardrails via @limra/shared.
 */

import crypto from "node:crypto";
import type { Context } from "hono";
import {
  canManageRole,
  hasRequiredRole,
  isStaffBackendRole,
  normalizeBackendRole,
  resolveCashierGuardrails,
  resolveEffectiveSectionToggles,
} from "@limra/shared";
import { isMissingSchemaError, supabase } from "./supabase.js";
import { jsonError, type ApiJsonResponse } from "./responses.js";
import type { AppEnv, AuthContext, AuthUser } from "./types.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_POSTGREST_EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export function extractBearerToken(c: Context<AppEnv>): string | null {
  const authHeader = c.req.header("authorization");
  if (authHeader && typeof authHeader === "string") {
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length === 2 && parts[0] && /^Bearer$/i.test(parts[0]) && parts[1]) {
      return parts[1];
    }
    if (parts.length === 1 && parts[0] && parts[0].length > 20) {
      return parts[0];
    }
  }

  const accessToken = c.req.header("x-access-token");
  if (accessToken && accessToken.trim()) {
    return accessToken.trim();
  }

  return null;
}

export function hasSectionAccess(auth: AuthContext | null | undefined, toggleKey?: string | null): boolean {
  if (!auth || !auth.user) return false;
  const normRole = normalizeBackendRole(auth.role);
  if (["owner", "admin", "manager"].includes(normRole)) return true;
  if (!toggleKey) return isStaffBackendRole(normRole);
  const toggles =
    auth.sectionToggles ||
    resolveEffectiveSectionToggles(normRole, auth.roleSectionToggles, auth.sectionOverrides);
  return toggles[toggleKey] === true;
}

export function hasApiTokenScope(auth: AuthContext | null | undefined, requiredScope: string): boolean {
  if (!auth?.isApiToken) return true;
  const scopes = Array.isArray(auth.scopes) ? auth.scopes : [];
  if (scopes.includes("*") || scopes.includes("admin") || scopes.includes("admin:full")) return true;
  return scopes.includes(String(requiredScope || "").toLowerCase().trim());
}

export function resolveApiTokenAuth(apiTok: {
  id: string;
  name?: string;
  scopes?: unknown;
  created_by?: string | null;
}): AuthContext {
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
      apiTokenName: apiTok.name,
    },
    staffId: apiTok.created_by || apiTok.id,
    role: derivedRole,
    scopes,
    sectionToggles:
      derivedRole === "api_readonly" ? {} : resolveEffectiveSectionToggles(derivedRole),
    cashierGuardrails: resolveCashierGuardrails(derivedRole),
    isApiToken: true,
    error: null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function lookupStaffRecord(dbClient: any, user: AuthUser): Promise<Record<string, any> | null> {
  if (!dbClient || !user) return null;
  const userId = user.id ? String(user.id).trim() : "";
  const hasValidUuid = Boolean(userId && UUID_RE.test(userId));
  const cleanEmail = String(user.email || "").toLowerCase().trim();
  const hasSafeOrEmail = Boolean(cleanEmail && SAFE_POSTGREST_EMAIL_RE.test(cleanEmail));
  if (!hasValidUuid && !cleanEmail) return null;

  try {
    const orParts: string[] = [];
    if (hasValidUuid) orParts.push(`user_id.eq.${userId}`);
    if (hasSafeOrEmail) orParts.push(`email.ilike.${cleanEmail}`);
    const q = dbClient.from("admin_users").select("*");
    if (typeof q.or === "function" && orParts.length > 0) {
      const { data, error } = await q.or(orParts.join(",")).limit(1);
      if (!error && Array.isArray(data) && data.length > 0) {
        return data[0] as Record<string, unknown>;
      }
    }
  } catch {
    // Fallback below
  }

  if (hasValidUuid) {
    try {
      const q = dbClient.from("admin_users").select("*");
      if (typeof q.eq === "function") {
        const step = q.eq("user_id", userId);
        const res = typeof step.limit === "function" ? await step.limit(1) : await step.maybeSingle();
        if (!res?.error) {
          const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
          if (row) return row as Record<string, unknown>;
        }
      }
    } catch {
      // Fallback below
    }
  }

  if (cleanEmail) {
    try {
      const q = dbClient.from("admin_users").select("*");
      if (typeof q.ilike === "function") {
        const step = q.ilike("email", cleanEmail);
        const res = typeof step.limit === "function" ? await step.limit(1) : await step.maybeSingle();
        if (!res?.error) {
          const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
          if (row) return row as Record<string, unknown>;
        }
      }
    } catch {
      // Fallback below
    }

    try {
      const q = dbClient.from("admin_users").select("*");
      if (typeof q.eq === "function") {
        const step = q.eq("email", cleanEmail);
        const res = typeof step.limit === "function" ? await step.limit(1) : await step.maybeSingle();
        if (!res?.error) {
          const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
          if (row) return row as Record<string, unknown>;
        }
      }
    } catch {
      // Ignore
    }
  }

  return null;
}

export async function lookupRoleRecord(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dbClient: any,
  { roleId = null, roleName = null }: { roleId?: string | null; roleName?: string | null } = {}
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<Record<string, any> | null> {
  if (!dbClient || (!roleId && !roleName)) return null;
  try {
    if (roleId) {
      const { data, error } = await dbClient.from("roles").select("*").eq("id", roleId).maybeSingle();
      if (!error && data) return data as Record<string, unknown>;
      if (error && isMissingSchemaError(error)) return null;
    }
    if (roleName) {
      const q = dbClient.from("roles").select("*");
      const runner = typeof q.ilike === "function" ? q.ilike("name", roleName) : q.eq("name", roleName);
      const { data, error } = await runner.maybeSingle();
      if (!error && data) return data as Record<string, unknown>;
    }
  } catch {
    // Ignore
  }
  return null;
}

export async function authenticateRequest(c: Context<AppEnv>): Promise<AuthContext> {
  const cached = c.get("auth");
  if (cached) return cached;

  const token = extractBearerToken(c);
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
            Promise.resolve(
              supabase
                .from("api_tokens")
                .update({ last_used_at: new Date().toISOString() })
                .eq("id", apiTok.id)
            ).catch(() => {});
            const resolved = resolveApiTokenAuth(apiTok);
            c.set("auth", resolved);
            return resolved;
          }
        }
      } catch {
        // Fallback below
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
          Promise.resolve(
            supabase
              .from("api_tokens")
              .update({ last_used_at: new Date().toISOString() })
              .eq("id", apiTok.id)
          ).catch(() => {});
          const resolved = resolveApiTokenAuth(apiTok);
          c.set("auth", resolved);
          return resolved;
        }
      } catch {
        // Ignore
      }
      return { user: null, role: null, error: authErr?.message || "Invalid or expired token" };
    }

    const user = authData.user as AuthUser;
    let role = "customer";
    let staffId: string | null = null;
    let roleId: string | null = null;
    let posPermissions: Record<string, unknown> = {};
    let backofficePermissions: Record<string, unknown> = {};
    let roleSectionToggles: Record<string, boolean | number> = {};
    let sectionOverrides: Record<string, boolean | number> = {};
    let storeId: string | null = null;

    try {
      const staffRow = await lookupStaffRecord(supabase, user);
      if (staffRow) {
        if (staffRow["is_active"] === false) {
          return { user: null, role: null, error: "Staff account is deactivated." };
        }
        staffId = staffRow["id"] ? String(staffRow["id"]) : null;
        role = normalizeBackendRole(staffRow["role"] || "admin") || "admin";
        roleId = staffRow["role_id"] ? String(staffRow["role_id"]) : null;
        storeId = staffRow["store_id"] ? String(staffRow["store_id"]) : null;
        sectionOverrides =
          staffRow["section_overrides"] && typeof staffRow["section_overrides"] === "object"
            ? (staffRow["section_overrides"] as Record<string, boolean | number>)
            : {};

        const roleRow = await lookupRoleRecord(supabase, { roleId, roleName: roleId ? null : role });
        if (roleRow) {
          roleId = roleId || (roleRow["id"] ? String(roleRow["id"]) : null);
          posPermissions = (roleRow["pos_permissions"] as Record<string, unknown>) || {};
          backofficePermissions = (roleRow["backoffice_permissions"] as Record<string, unknown>) || {};
          roleSectionToggles =
            (roleRow["section_toggles"] as Record<string, boolean | number>) || {};
        }
      }
    } catch {
      // Fallback to customer
    }

    const sectionToggles = resolveEffectiveSectionToggles(role, roleSectionToggles, sectionOverrides);
    const cashierGuardrails = resolveCashierGuardrails(
      role,
      posPermissions,
      roleSectionToggles,
      sectionOverrides
    );

    const authCtx: AuthContext = {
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
      error: null,
    };
    c.set("auth", authCtx);
    return authCtx;
  } catch (err) {
    return {
      user: null,
      role: null,
      error: err instanceof Error ? err.message : "Authentication error",
    };
  }
}

export async function requireAuth(
  c: Context<AppEnv>
): Promise<{ auth: AuthContext; response?: undefined } | { auth: null; response: ApiJsonResponse<401> }> {
  const auth = await authenticateRequest(c);
  if (!auth.user) {
    return {
      auth: null,
      response: jsonError(c, {
        status: 401,
        code: "UNAUTHORIZED",
        message: auth.error || "Unauthorized. Valid authentication credentials required.",
      }),
    };
  }
  return { auth };
}

export async function requireRole(
  c: Context<AppEnv>,
  allowedRoles: readonly string[] = []
): Promise<{ auth: AuthContext; response?: undefined } | { auth: null; response: ApiJsonResponse<401 | 403> }> {
  const { auth, response } = await requireAuth(c);
  if (!auth) return { auth: null, response };

  if (allowedRoles.length > 0 && !hasRequiredRole(auth.role, allowedRoles)) {
    return {
      auth: null,
      response: jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${auth.role}' is not authorized to access this resource.`,
      }),
    };
  }
  return { auth };
}

export async function requireOwnerOrAdmin(
  c: Context<AppEnv>
): Promise<{ auth: AuthContext; response?: undefined } | { auth: null; response: ApiJsonResponse<401 | 403> }> {
  const { auth, response } = await requireAuth(c);
  if (!auth) return { auth: null, response };

  const role = normalizeBackendRole(auth.role);
  if (role !== "owner" && role !== "admin") {
    return {
      auth: null,
      response: jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${auth.role}' requires owner or admin privileges.`,
      }),
    };
  }
  return { auth };
}

export async function requireSectionAccess(
  c: Context<AppEnv>,
  allowedRoles: readonly string[] = [],
  toggleKey: string | null = null
): Promise<{ auth: AuthContext; response?: undefined } | { auth: null; response: ApiJsonResponse<401 | 403> }> {
  const { auth, response } = await requireRole(c, allowedRoles);
  if (!auth) return { auth: null, response };

  if (toggleKey && !hasSectionAccess(auth, toggleKey)) {
    return {
      auth: null,
      response: jsonError(c, {
        status: 403,
        code: "SECTION_DISABLED",
        message: `Access denied: Section '${toggleKey}' is currently turned OFF by Administrator.`,
      }),
    };
  }
  return { auth };
}

export {
  canManageRole,
  hasRequiredRole,
  isStaffBackendRole,
  normalizeBackendRole,
};
