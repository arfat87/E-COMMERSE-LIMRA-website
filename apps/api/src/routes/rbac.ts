/**
 * /api/rbac — Staff Creation, 18 Cashier Toggles & Guardrails, Hierarchy & Staff PIN
 */

import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import {
  ALL_ROLE_TOGGLE_CATALOGS,
  CASHIER_TOGGLE_CATALOG,
  clampDiscountPct,
  clampSalesDaysLimit,
  CreateStaffDto,
  DEFAULT_CASHIER_GUARDRAILS,
  DEFAULT_ROLE_SECTION_TOGGLES,
  PatchRbacDto,
  resolveCashierGuardrails,
  resolveEffectiveSectionToggles,
  STAFF_ROLES,
} from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import {
  canManageRole,
  hasRequiredRole,
  isStaffBackendRole,
  lookupRoleRecord,
  normalizeBackendRole,
  requireAuth,
  requireOwnerOrAdmin,
} from "../lib/auth.js";
import { hashPassword } from "../lib/password-hash.js";
import { checkRateLimitDistributed } from "../lib/rate-limit.js";
import { jsonError, jsonSuccess } from "../lib/responses.js";
import {
  IS_TEST_MODE,
  isMissingSchemaError,
  isSandboxActive,
  supabase,
  SUPABASE_SERVICE_KEY,
} from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";

const STAFF_ASSIGNABLE_ROLES = new Set<string>(STAFF_ROLES);
const NUMERIC_DISCOUNT_KEYS = new Set(["max_discount_pct", "cashier.max_discount_pct"]);
const NUMERIC_DAYS_KEYS = new Set(["sales_days_limit", "cashier.sales_days_limit"]);

function generateTempPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = randomBytes(12);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    out += alphabet[b % alphabet.length];
  }
  return `${out}#7`;
}

function sanitizeToggleMap(raw: unknown): Record<string, boolean | number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const clean: Record<string, boolean | number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || "").trim().slice(0, 80);
    if (!key || !/^[a-z0-9_.-]+$/i.test(key)) continue;
    if (NUMERIC_DISCOUNT_KEYS.has(key)) {
      clean[key] = clampDiscountPct(v, 0);
    } else if (NUMERIC_DAYS_KEYS.has(key)) {
      clean[key] = clampSalesDaysLimit(v, 1);
    } else {
      clean[key] = Boolean(v);
    }
  }
  return clean;
}

const app = createRouter();

const getRbacRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["RBAC"],
  summary: "Get current staff permissions or full owner/admin RBAC matrix",
  responses: {
    ...StandardErrorResponses,
    200: { description: "RBAC state", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getRbacRoute, async (c) => {
  const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 90, keyPrefix: "rbac-api" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rl.resetInSeconds}s.`,
    });
  }

  const { auth, response } = await requireAuth(c);
  if (!auth || !auth.user) return response!;

  if (!isStaffBackendRole(auth.role)) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: "Staff authorization required.",
    });
  }

  const resolvedToggles = auth.sectionToggles || resolveEffectiveSectionToggles(auth.role);
  const cashierGuardrails =
    auth.cashierGuardrails ||
    resolveCashierGuardrails(
      auth.role,
      auth.posPermissions,
      auth.roleSectionToggles || resolvedToggles,
      auth.sectionOverrides
    );

  const me = {
    staffId: auth.staffId,
    userId: auth.user.id,
    email: auth.user.email || null,
    role: auth.role,
    roleId: auth.roleId || null,
    storeId: auth.storeId || null,
    posPermissions: auth.posPermissions || {},
    backofficePermissions: auth.backofficePermissions || {},
    sectionToggles: resolvedToggles,
    cashierGuardrails,
  };

  if (String(c.req.query("scope") || "").toLowerCase() === "all") {
    if (!hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: "Administrator or Manager access required to view full RBAC matrix.",
      });
    }

    let rolesData: unknown[] = [];
    let staffData: unknown[] = [];
    let schemaPending = false;

    const rolesRes = await supabase
      .from("roles")
      .select("id, name, is_system, pos_permissions, backoffice_permissions, section_toggles, updated_at")
      .order("name", { ascending: true });

    if (rolesRes.error && isMissingSchemaError(rolesRes.error)) {
      const fallbackRoles = await supabase.from("roles").select("*").order("name", { ascending: true });
      if (fallbackRoles.error && isMissingSchemaError(fallbackRoles.error)) {
        schemaPending = true;
        rolesData = Object.entries(DEFAULT_ROLE_SECTION_TOGGLES).map(([name, toggles]) => ({
          id: `default-${name}`,
          name,
          is_system: true,
          pos_permissions: name === "cashier" ? { ...DEFAULT_CASHIER_GUARDRAILS } : {},
          backoffice_permissions: {},
          section_toggles: { ...toggles },
          schemaPending: true,
        }));
      } else if (fallbackRoles.error) {
        throw fallbackRoles.error;
      } else {
        rolesData = fallbackRoles.data || [];
      }
    } else if (rolesRes.error) {
      throw rolesRes.error;
    } else {
      rolesData = rolesRes.data || [];
    }

    const staffRes = await supabase
      .from("admin_users")
      .select("id, user_id, email, name, phone, role, role_id, store_id, allowed_store_ids, shift, status, is_active, section_overrides, created_at, updated_at")
      .order("created_at", { ascending: true });

    if (staffRes.error && isMissingSchemaError(staffRes.error)) {
      schemaPending = true;
      const fallbackStaff = await supabase
        .from("admin_users")
        .select("*")
        .order("created_at", { ascending: true });
      if (fallbackStaff.error) throw fallbackStaff.error;
      staffData = fallbackStaff.data || [];
    } else if (staffRes.error) {
      throw staffRes.error;
    } else {
      staffData = staffRes.data || [];
    }

    return jsonSuccess(c, {
      me,
      roles: rolesData,
      staff: staffData,
      defaultToggles: DEFAULT_ROLE_SECTION_TOGGLES,
      defaultGuardrails: DEFAULT_CASHIER_GUARDRAILS,
      cashierToggleCatalog: CASHIER_TOGGLE_CATALOG,
      allRoleToggleCatalogs: ALL_ROLE_TOGGLE_CATALOGS,
      ...(schemaPending ? { schemaPending: true } : {}),
    });
  }

  return jsonSuccess(c, me);
});

const postRbacRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["RBAC"],
  summary: "Create staff account (create_staff) or set staff PIN (set_staff_pin)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "PIN updated", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
    201: { description: "Staff created", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postRbacRoute, async (c) => {
  const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 90, keyPrefix: "rbac-api" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rl.resetInSeconds}s.`,
    });
  }

  const { auth, response } = await requireOwnerOrAdmin(c);
  if (!auth || !auth.user) return response!;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body["action"] || "").trim().toLowerCase();

  if (action === "set_staff_pin") {
    const staffId = String(body["staffId"] || body["staff_id"] || "").trim();
    const pin = String(body["pin"] || "").trim();
    if (!staffId || !/^\d{4,8}$/.test(pin)) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_PIN",
        message: "Valid staffId and 4–8 digit numeric PIN are required.",
      });
    }

    const { data: targetStaff } = await supabase
      .from("admin_users")
      .select("id, role")
      .eq("id", staffId)
      .maybeSingle();

    if (targetStaff && !canManageRole(auth.role, targetStaff.role)) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${auth.role}' cannot set PIN for '${targetStaff.role}'.`,
      });
    }

    const pinHashV2 = await hashPassword(pin);
    try {
      await supabase
        .from("admin_users")
        .update({ pin_hash_v2: pinHashV2, updated_at: new Date().toISOString() })
        .eq("id", staffId);
    } catch {
      // Non-fatal if column pending
    }

    const { data: pinData, error: pinErr } = await supabase.rpc("set_staff_pin", {
      p_staff_id: staffId,
      p_pin: pin,
    });
    if (pinErr) {
      return jsonError(c, {
        status: 400,
        code: "PIN_UPDATE_FAILED",
        message: pinErr.message || "Failed to update staff PIN.",
      });
    }
    return jsonSuccess(c, { result: pinData, pinHashV2Stored: true }, { message: "Staff PIN updated successfully." });
  }

  if (action === "reset_staff_password") {
    const staffId = String(body["staffId"] || body["staff_id"] || "").trim();
    const rawPw = String(body["password"] || "").trim();
    const nextPassword = rawPw.length >= 8 ? rawPw : generateTempPassword();
    if (!staffId) {
      return jsonError(c, {
        status: 400,
        code: "STAFF_ID_REQUIRED",
        message: "staffId is required to reset password.",
      });
    }

    const { data: targetStaff } = await supabase
      .from("admin_users")
      .select("id, user_id, email, role")
      .eq("id", staffId)
      .maybeSingle();

    if (!targetStaff) {
      return jsonError(c, {
        status: 404,
        code: "STAFF_NOT_FOUND",
        message: "Staff account not found.",
      });
    }

    const targetRole = normalizeBackendRole((targetStaff as Record<string, unknown>)["role"]);
    if (targetRole && !canManageRole(auth.role, targetRole)) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${auth.role}' cannot reset password for '${targetRole}'.`,
      });
    }

    const authUserId = String((targetStaff as Record<string, unknown>)["user_id"] || "").trim();
    if (authUserId && supabase.auth?.admin?.updateUserById && !IS_TEST_MODE && !isSandboxActive()) {
      const { error: resetErr } = await supabase.auth.admin.updateUserById(authUserId, {
        password: nextPassword,
      });
      if (resetErr) {
        return jsonError(c, {
          status: 400,
          code: "PASSWORD_RESET_FAILED",
          message: resetErr.message || "Failed to update Supabase Auth password.",
        });
      }
    }

    return jsonSuccess(
      c,
      {
        staffId,
        email: (targetStaff as Record<string, unknown>)["email"] || null,
        temporaryPassword: rawPw.length >= 8 ? null : nextPassword,
      },
      { message: "Staff password updated successfully." }
    );
  }

  if (action !== "create_staff") {
    return jsonError(c, {
      status: 400,
      code: "UNSUPPORTED_ACTION",
      message:
        "Unsupported RBAC action. Use 'create_staff', 'set_staff_pin', or 'reset_staff_password'.",
    });
  }

  const parsed = CreateStaffDto.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: issue?.message || "Invalid staff payload.",
    });
  }

  const email = parsed.data.email;
  const name = parsed.data.name;
  const phone = String(parsed.data.phone || "").replace(/\D/g, "").slice(-10);
  const role = normalizeBackendRole(parsed.data.role);
  const shift = String(parsed.data.shift || "").trim().slice(0, 80);

  if (!role || !STAFF_ASSIGNABLE_ROLES.has(role)) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_ROLE",
      message: `Role must be one of: ${[...STAFF_ASSIGNABLE_ROLES].join(", ")}.`,
    });
  }

  if (!canManageRole(auth.role, role)) {
    return jsonError(c, {
      status: 403,
      code: "FORBIDDEN",
      message: "Only the Owner can create Owner or Administrator accounts.",
    });
  }

  if (!IS_TEST_MODE && !isSandboxActive() && !SUPABASE_SERVICE_KEY) {
    return jsonError(c, {
      status: 503,
      code: "SERVICE_ROLE_KEY_MISSING",
      message:
        "SUPABASE_SERVICE_ROLE_KEY is not configured on the server. Set SUPABASE_SERVICE_ROLE_KEY to create staff accounts.",
    });
  }

  let password = String(parsed.data.password || "");
  let generatedPassword: string | null = null;
  if (!password) {
    generatedPassword = generateTempPassword();
    password = generatedPassword;
  }

  const cleanOverrides = parsed.data.sectionOverrides
    ? sanitizeToggleMap(parsed.data.sectionOverrides) || {}
    : {};
  if ("cashier.pos_billing" in cleanOverrides) {
    cleanOverrides["cashier.pos_billing"] = true;
  }

  const { data: existingStaff, error: existErr } = await supabase
    .from("admin_users")
    .select("id")
    .eq("email", email)
    .maybeSingle();
  if (existErr) throw existErr;
  if (existingStaff) {
    return jsonError(c, {
      status: 409,
      code: "STAFF_EXISTS",
      message: "A staff account with this email already exists.",
    });
  }

  const matchedRoleRow = await lookupRoleRecord(supabase, { roleName: role });
  const resolvedRoleId = matchedRoleRow?.["id"] || null;

  const { data: created, error: createErr } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name, phone, role, created_by: auth.user.id },
  });
  if (createErr) {
    return jsonError(c, {
      status: 400,
      code: "AUTH_CREATE_FAILED",
      message: createErr.message || "Could not create login for this staff member.",
    });
  }
  const authUserId = (created?.user?.id as string | undefined) || null;

  const insertRow: Record<string, unknown> = {
    user_id: authUserId,
    email,
    name,
    phone,
    role,
    ...(resolvedRoleId ? { role_id: resolvedRoleId } : {}),
    ...(shift ? { shift } : {}),
    status: "on_duty",
    is_active: true,
    section_overrides: cleanOverrides,
  };

  let { data: staffRow, error: insErr } = await supabase
    .from("admin_users")
    .insert(insertRow)
    .select("id, user_id, email, name, phone, role, role_id, shift, status, is_active, section_overrides, created_at")
    .maybeSingle();

  if (insErr && isMissingSchemaError(insErr)) {
    const legacyRow = { ...insertRow };
    delete legacyRow["section_overrides"];
    if (/role_id/i.test(String(insErr.message || ""))) {
      delete legacyRow["role_id"];
    }
    const retry = await supabase.from("admin_users").insert(legacyRow).select("*").maybeSingle();
    staffRow = retry.data;
    insErr = retry.error;
  }

  if (insErr) {
    if (authUserId) {
      try {
        await supabase.auth.admin.deleteUser(authUserId);
      } catch {
        // Best effort rollback
      }
    }
    throw insErr;
  }

  return jsonSuccess(
    c,
    { staff: staffRow, temporaryPassword: generatedPassword },
    { message: `${name} created as ${role}.`, status: 201 }
  );
});

async function handlePatchRbac(c: Context<AppEnv>) {
  const { auth, response } = await requireOwnerOrAdmin(c);
  if (!auth) return response!;

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = PatchRbacDto.safeParse(rawBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(c, {
      status: 400,
      code: "TARGET_REQUIRED",
      message: issue?.message || "Either roleId or staffId is required.",
    });
  }

  const {
    roleId,
    staffId,
    sectionToggles,
    sectionOverrides,
    posPermissions,
    backofficePermissions,
    cashierGuardrails,
    maxDiscountPct,
    salesDaysLimit,
    role,
    isActive,
    shift,
    phone,
    name,
  } = parsed.data;

  if (roleId) {
    const cleanToggles = sectionToggles ? sanitizeToggleMap(sectionToggles) : null;
    if (sectionToggles && !cleanToggles) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_TOGGLES",
        message: "sectionToggles must be a key-boolean map.",
      });
    }

    const updatePayload: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (cleanToggles) {
      if ("cashier.pos_billing" in cleanToggles) {
        cleanToggles["cashier.pos_billing"] = true;
      }
      updatePayload["section_toggles"] = cleanToggles;
    }

    const hasGuardrailUpdate = Boolean(
      cashierGuardrails || maxDiscountPct !== undefined || salesDaysLimit !== undefined
    );
    let existingPosPermissions: Record<string, unknown> = {};
    if (hasGuardrailUpdate && !posPermissions) {
      try {
        const { data: existingRoleRow, error: existingRoleErr } = await supabase
          .from("roles")
          .select("pos_permissions")
          .eq("id", roleId)
          .maybeSingle();
        if (
          !existingRoleErr &&
          existingRoleRow &&
          typeof existingRoleRow === "object" &&
          (existingRoleRow as Record<string, unknown>)["pos_permissions"] &&
          typeof (existingRoleRow as Record<string, unknown>)["pos_permissions"] === "object"
        ) {
          existingPosPermissions = {
            ...((existingRoleRow as Record<string, unknown>)["pos_permissions"] as Record<
              string,
              unknown
            >),
          };
        }
      } catch {
        // Fallback when roles select is unavailable
      }
    }

    if (posPermissions) {
      updatePayload["pos_permissions"] = { ...posPermissions };
    }
    if (cashierGuardrails) {
      const basePos =
        (updatePayload["pos_permissions"] as Record<string, unknown>) || {
          ...existingPosPermissions,
        };
      if (cashierGuardrails.max_discount_pct !== undefined) {
        basePos["max_discount_pct"] = clampDiscountPct(cashierGuardrails.max_discount_pct, 0);
      }
      if (cashierGuardrails.require_pin_for_void_refund !== undefined) {
        basePos["require_pin_for_void_refund"] = Boolean(
          cashierGuardrails.require_pin_for_void_refund
        );
      }
      if (cashierGuardrails.sales_days_limit !== undefined) {
        const clampedDays = clampSalesDaysLimit(cashierGuardrails.sales_days_limit, 1);
        basePos["sales_days_limit"] = clampedDays;
        if (cleanToggles) {
          cleanToggles["cashier.sales_days_limit"] = clampedDays;
        }
      }
      updatePayload["pos_permissions"] = basePos;
    }
    if (maxDiscountPct !== undefined) {
      const basePos =
        (updatePayload["pos_permissions"] as Record<string, unknown>) || {
          ...existingPosPermissions,
        };
      basePos["max_discount_pct"] = clampDiscountPct(maxDiscountPct, 0);
      updatePayload["pos_permissions"] = basePos;
    }
    if (salesDaysLimit !== undefined) {
      const basePos =
        (updatePayload["pos_permissions"] as Record<string, unknown>) || {
          ...existingPosPermissions,
        };
      const clampedDays = clampSalesDaysLimit(salesDaysLimit, 1);
      basePos["sales_days_limit"] = clampedDays;
      updatePayload["pos_permissions"] = basePos;
      if (cleanToggles) {
        cleanToggles["cashier.sales_days_limit"] = clampedDays;
      }
    }
    if (backofficePermissions) {
      updatePayload["backoffice_permissions"] = backofficePermissions;
    }

    const { data, error } = await supabase
      .from("roles")
      .update(updatePayload)
      .eq("id", roleId)
      .select("id, name, is_system, pos_permissions, backoffice_permissions, section_toggles, updated_at")
      .maybeSingle();

    if (error) {
      if (isMissingSchemaError(error)) {
        return jsonError(c, {
          status: 503,
          code: "SCHEMA_MIGRATION_REQUIRED",
          message: "RBAC roles table or section_toggles column is not yet migrated.",
        });
      }
      throw error;
    }
    if (!data) {
      return jsonError(c, {
        status: 404,
        code: "ROLE_NOT_FOUND",
        message: "Role not found.",
      });
    }
    return jsonSuccess(c, { role: data }, { message: "Role permissions updated." });
  }

  const cleanOverrides = sectionOverrides ? sanitizeToggleMap(sectionOverrides) : null;
  if (sectionOverrides && !cleanOverrides) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_OVERRIDES",
      message: "sectionOverrides must be a key-boolean map.",
    });
  }

  let targetStaff: Record<string, unknown> | null = null;
  try {
    const { data: existingTarget, error: targetErr } = await supabase
      .from("admin_users")
      .select("id, role, role_id, email")
      .eq("id", staffId)
      .maybeSingle();
    if (!targetErr && existingTarget) {
      targetStaff = existingTarget as Record<string, unknown>;
    }
  } catch {
    // Ignore
  }

  if (targetStaff) {
    const currentTargetRole = normalizeBackendRole(targetStaff["role"]);
    if (currentTargetRole && !canManageRole(auth.role, currentTargetRole)) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Role '${auth.role}' cannot modify a '${currentTargetRole}' account.`,
      });
    }
  }

  const staffPatch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (cleanOverrides) {
    if ("cashier.pos_billing" in cleanOverrides) {
      cleanOverrides["cashier.pos_billing"] = true;
    }
    staffPatch["section_overrides"] = cleanOverrides;
  }
  if (role !== undefined) {
    const nextRole = normalizeBackendRole(role);
    if (!nextRole || !STAFF_ASSIGNABLE_ROLES.has(nextRole)) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_ROLE",
        message: `Role must be one of: ${[...STAFF_ASSIGNABLE_ROLES].join(", ")}.`,
      });
    }
    if (!canManageRole(auth.role, nextRole)) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: `Forbidden. Only the Owner can assign the '${nextRole}' role.`,
      });
    }
    staffPatch["role"] = nextRole;
    const matchedRoleRow = await lookupRoleRecord(supabase, { roleName: nextRole });
    if (matchedRoleRow?.["id"]) {
      staffPatch["role_id"] = matchedRoleRow["id"];
    }
  }
  if (isActive !== undefined) staffPatch["is_active"] = Boolean(isActive);
  if (shift !== undefined) staffPatch["shift"] = String(shift).trim().slice(0, 80);
  if (phone !== undefined) staffPatch["phone"] = String(phone).trim().slice(0, 30);
  if (name !== undefined) staffPatch["name"] = String(name).trim().slice(0, 120);

  let { data: updatedStaff, error: staffErr } = await supabase
    .from("admin_users")
    .update(staffPatch)
    .eq("id", staffId)
    .select("id, user_id, email, name, phone, role, role_id, store_id, shift, status, is_active, section_overrides, updated_at")
    .maybeSingle();

  if (staffErr && isMissingSchemaError(staffErr)) {
    const legacyPatch = { ...staffPatch };
    delete legacyPatch["section_overrides"];
    const retry = await supabase
      .from("admin_users")
      .update(legacyPatch)
      .eq("id", staffId)
      .select("*")
      .maybeSingle();
    updatedStaff = retry.data;
    staffErr = retry.error;
  }

  if (staffErr) throw staffErr;
  if (!updatedStaff) {
    return jsonError(c, {
      status: 404,
      code: "STAFF_NOT_FOUND",
      message: "Staff member not found.",
    });
  }

  return jsonSuccess(c, { staff: updatedStaff }, { message: "Staff access updated." });
}

app.patch("/", handlePatchRbac);
app.put("/", handlePatchRbac);

export default app;
