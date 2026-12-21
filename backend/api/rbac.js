import { randomBytes } from "node:crypto";
import { supabase, SUPABASE_SERVICE_KEY, IS_TEST_MODE, IS_DATABASE_SANDBOX_ACTIVE } from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import {
  authenticateUser,
  requireOwnerOrAdmin,
  canManageRole,
  hasRequiredRole,
  isStaffBackendRole,
  normalizeBackendRole,
  lookupRoleRecord,
  isMissingSchemaError,
  DEFAULT_ROLE_SECTION_TOGGLES,
  DEFAULT_CASHIER_GUARDRAILS,
  clampDiscountPct,
  clampSalesDaysLimit,
  resolveEffectiveSectionToggles,
  resolveCashierGuardrails
} from "./lib/auth-middleware.js";
import { sendSuccess, sendError, applyCorsAndHandleOptions } from "./lib/api-response.js";

const STAFF_ASSIGNABLE_ROLES = new Set([
  "owner",
  "admin",
  "manager",
  "cashier",
  "waiter",
  "delivery",
  "kitchen",
  "data_user"
]);

function generateTempPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = randomBytes(12);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += alphabet[bytes[i] % alphabet.length];
  return `${out}#7`;
}

const NUMERIC_DISCOUNT_KEYS = new Set(["max_discount_pct", "cashier.max_discount_pct"]);
const NUMERIC_DAYS_KEYS = new Set(["sales_days_limit", "cashier.sales_days_limit"]);

function sanitizeToggleMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const clean = {};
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

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  const rateCheck = checkRateLimit(req, { windowMs: 60000, maxRequests: 90, keyPrefix: "rbac-api" });
  if (!rateCheck.allowed) {
    return sendError(req, res, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rateCheck.resetInSeconds}s.`
    });
  }

  try {
    if (req.method === "GET") {
      const auth = await authenticateUser(req);
      if (!auth.user) {
        return sendError(req, res, {
          status: 401,
          code: "UNAUTHORIZED",
          message: auth.error || "Authentication required."
        });
      }

      if (!isStaffBackendRole(auth.role)) {
        return sendError(req, res, {
          status: 403,
          code: "FORBIDDEN",
          message: "Staff authorization required."
        });
      }

      const resolvedToggles = auth.sectionToggles || resolveEffectiveSectionToggles(auth.role);
      const cashierGuardrails =
        auth.cashierGuardrails ||
        resolveCashierGuardrails(auth.role, auth.posPermissions, auth.roleSectionToggles || resolvedToggles, auth.sectionOverrides);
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
        cashierGuardrails
      };

      if (String(req.query?.scope || "").toLowerCase() === "all") {
        if (!hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: "Administrator or Manager access required to view full RBAC matrix."
          });
        }

        let rolesData = [];
        let staffData = [];
        let schemaPending = false;

        let rolesRes = await supabase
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
              schemaPending: true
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

        let staffRes = await supabase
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

        return sendSuccess(req, res, {
          me,
          roles: rolesData,
          staff: staffData,
          defaultToggles: DEFAULT_ROLE_SECTION_TOGGLES,
          defaultGuardrails: DEFAULT_CASHIER_GUARDRAILS,
          ...(schemaPending ? { schemaPending: true } : {})
        });
      }

      return sendSuccess(req, res, me);
    }

    // ── Master User Creator: POST { action: "create_staff" } (Owner / Admin only) ──
    if (req.method === "POST") {
      const auth = await requireOwnerOrAdmin(req, res);
      if (!auth) return;

      const body = req.body || {};
      if (String(body.action || "").trim().toLowerCase() !== "create_staff") {
        return sendError(req, res, {
          status: 400,
          code: "UNSUPPORTED_ACTION",
          message: "Unsupported RBAC action. Use 'create_staff'."
        });
      }

      const email = String(body.email || "").trim().toLowerCase();
      const name = String(body.name || "").trim().slice(0, 120);
      const phone = String(body.phone || "").replace(/\D/g, "").slice(-10);
      const role = normalizeBackendRole(body.role);
      const shift = String(body.shift || "").trim().slice(0, 80);

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendError(req, res, { status: 400, code: "INVALID_EMAIL", message: "A valid staff email is required." });
      }
      if (!name) {
        return sendError(req, res, { status: 400, code: "NAME_REQUIRED", message: "Staff name is required." });
      }
      if (!role || !STAFF_ASSIGNABLE_ROLES.has(role)) {
        return sendError(req, res, {
          status: 400,
          code: "INVALID_ROLE",
          message: `Role must be one of: ${[...STAFF_ASSIGNABLE_ROLES].join(", ")}.`
        });
      }
      // Enforce strict hierarchy: only Owner can create Owner or Administrator accounts.
      if (!canManageRole(auth.role, role)) {
        return sendError(req, res, {
          status: 403,
          code: "FORBIDDEN",
          message: "Only the Owner can create Owner or Administrator accounts."
        });
      }

      if (!IS_TEST_MODE && !IS_DATABASE_SANDBOX_ACTIVE && !SUPABASE_SERVICE_KEY) {
        return sendError(req, res, {
          status: 503,
          code: "SERVICE_ROLE_KEY_MISSING",
          message:
            "SUPABASE_SERVICE_ROLE_KEY is not configured on the server. Set SUPABASE_SERVICE_ROLE_KEY in your environment variables to create staff accounts."
        });
      }

      let password = String(body.password || "");
      let generatedPassword = null;
      if (!password) {
        generatedPassword = generateTempPassword();
        password = generatedPassword;
      } else if (password.length < 8) {
        return sendError(req, res, { status: 400, code: "WEAK_PASSWORD", message: "Password must be at least 8 characters." });
      }

      const cleanOverrides = body.sectionOverrides ? sanitizeToggleMap(body.sectionOverrides) : {};
      if (cleanOverrides && Object.prototype.hasOwnProperty.call(cleanOverrides, "cashier.pos_billing")) {
        cleanOverrides["cashier.pos_billing"] = true;
      }

      const { data: existingStaff, error: existErr } = await supabase
        .from("admin_users")
        .select("id")
        .eq("email", email)
        .maybeSingle();
      if (existErr) throw existErr;
      if (existingStaff) {
        return sendError(req, res, { status: 409, code: "STAFF_EXISTS", message: "A staff account with this email already exists." });
      }

      // Resolve canonical role_id from public.roles so PIN login & permission joins work
      const matchedRoleRow = await lookupRoleRecord(supabase, { roleName: role });
      const resolvedRoleId = matchedRoleRow?.id || null;

      let authUserId = null;
      const { data: created, error: createErr } = await supabase.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { name, phone, role, created_by: auth.user.id }
      });
      if (createErr) {
        return sendError(req, res, {
          status: 400,
          code: "AUTH_CREATE_FAILED",
          message: createErr.message || "Could not create login for this staff member."
        });
      }
      authUserId = created?.user?.id || null;

      const insertRow = {
        user_id: authUserId,
        email,
        name,
        phone,
        role,
        ...(resolvedRoleId ? { role_id: resolvedRoleId } : {}),
        shift: shift || undefined,
        status: "on_duty",
        is_active: true,
        section_overrides: cleanOverrides || {}
      };

      let { data: staffRow, error: insErr } = await supabase
        .from("admin_users")
        .insert(insertRow)
        .select("id, user_id, email, name, phone, role, role_id, shift, status, is_active, section_overrides, created_at")
        .maybeSingle();

      if (insErr && isMissingSchemaError(insErr)) {
        const legacyRow = { ...insertRow };
        delete legacyRow.section_overrides;
        if (/role_id/i.test(String(insErr.message || ""))) {
          delete legacyRow.role_id;
        }
        const retry = await supabase
          .from("admin_users")
          .insert(legacyRow)
          .select("*")
          .maybeSingle();
        staffRow = retry.data;
        insErr = retry.error;
      }

      if (insErr) {
        // Roll back the orphaned auth user so the email can be retried.
        if (authUserId) {
          try { await supabase.auth.admin.deleteUser(authUserId); } catch (_) { /* best effort */ }
        }
        throw insErr;
      }

      return sendSuccess(
        req,
        res,
        { staff: staffRow, temporaryPassword: generatedPassword },
        { message: `${name} created as ${role}.`, status: 201 }
      );
    }

    if (req.method === "PATCH" || req.method === "PUT") {
      const auth = await requireOwnerOrAdmin(req, res);
      if (!auth) return;

      const body = req.body || {};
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
        name
      } = body;

      if (!roleId && !staffId) {
        return sendError(req, res, {
          status: 400,
          code: "TARGET_REQUIRED",
          message: "Either roleId or staffId is required."
        });
      }

      if (roleId) {
        const cleanToggles = sectionToggles ? sanitizeToggleMap(sectionToggles) : null;
        if (sectionToggles && !cleanToggles) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_TOGGLES",
            message: "sectionToggles must be a key-boolean map."
          });
        }

        const updatePayload = { updated_at: new Date().toISOString() };
        if (cleanToggles) {
          if (Object.prototype.hasOwnProperty.call(cleanToggles, "cashier.pos_billing")) {
            cleanToggles["cashier.pos_billing"] = true;
          }
          updatePayload.section_toggles = cleanToggles;
        }
        const mergedPosPerms =
          posPermissions && typeof posPermissions === "object" && !Array.isArray(posPermissions)
            ? { ...posPermissions }
            : null;
        if (mergedPosPerms) {
          updatePayload.pos_permissions = mergedPosPerms;
        }
        if (cashierGuardrails && typeof cashierGuardrails === "object" && !Array.isArray(cashierGuardrails)) {
          const basePos = updatePayload.pos_permissions || {};
          if (cashierGuardrails.max_discount_pct !== undefined) {
            basePos.max_discount_pct = clampDiscountPct(cashierGuardrails.max_discount_pct, 0);
          }
          if (cashierGuardrails.require_pin_for_void_refund !== undefined) {
            basePos.require_pin_for_void_refund = Boolean(cashierGuardrails.require_pin_for_void_refund);
          }
          if (cashierGuardrails.sales_days_limit !== undefined) {
            const clampedDays = clampSalesDaysLimit(cashierGuardrails.sales_days_limit, 1);
            basePos.sales_days_limit = clampedDays;
            if (updatePayload.section_toggles) {
              updatePayload.section_toggles["cashier.sales_days_limit"] = clampedDays;
            }
          }
          updatePayload.pos_permissions = basePos;
        }
        if (maxDiscountPct !== undefined) {
          const basePos = updatePayload.pos_permissions || {};
          basePos.max_discount_pct = clampDiscountPct(maxDiscountPct, 0);
          updatePayload.pos_permissions = basePos;
        }
        if (salesDaysLimit !== undefined) {
          const basePos = updatePayload.pos_permissions || {};
          const clampedDays = clampSalesDaysLimit(salesDaysLimit, 1);
          basePos.sales_days_limit = clampedDays;
          updatePayload.pos_permissions = basePos;
          if (updatePayload.section_toggles) {
            updatePayload.section_toggles["cashier.sales_days_limit"] = clampedDays;
          }
        }
        if (backofficePermissions && typeof backofficePermissions === "object" && !Array.isArray(backofficePermissions)) {
          updatePayload.backoffice_permissions = backofficePermissions;
        }

        const { data, error } = await supabase
          .from("roles")
          .update(updatePayload)
          .eq("id", roleId)
          .select("id, name, is_system, pos_permissions, backoffice_permissions, section_toggles, updated_at")
          .maybeSingle();

        if (error) {
          if (isMissingSchemaError(error)) {
            return sendError(req, res, {
              status: 503,
              code: "SCHEMA_MIGRATION_REQUIRED",
              message: "RBAC roles table or section_toggles column is not yet migrated in Supabase. Run pending SQL migrations first."
            });
          }
          throw error;
        }
        if (!data) {
          return sendError(req, res, { status: 404, code: "ROLE_NOT_FOUND", message: "Role not found." });
        }
        return sendSuccess(req, res, { role: data }, { message: "Role permissions updated." });
      }

      const cleanOverrides = sectionOverrides ? sanitizeToggleMap(sectionOverrides) : null;
      if (sectionOverrides && !cleanOverrides) {
        return sendError(req, res, {
          status: 400,
          code: "INVALID_OVERRIDES",
          message: "sectionOverrides must be a key-boolean map."
        });
      }

      // Fetch target staff record to enforce hierarchy (forbid non-owner from mutating owner/admin accounts)
      let targetStaff = null;
      try {
        const { data: existingTarget, error: targetErr } = await supabase
          .from("admin_users")
          .select("id, role, role_id, email")
          .eq("id", staffId)
          .maybeSingle();
        if (!targetErr && existingTarget) {
          targetStaff = existingTarget;
        }
      } catch {}

      if (targetStaff) {
        const currentTargetRole = normalizeBackendRole(targetStaff.role);
        if (currentTargetRole && !canManageRole(auth.role, currentTargetRole)) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: `Forbidden. Role '${auth.role}' cannot modify a '${currentTargetRole}' account.`
          });
        }
      }

      const staffPatch = { updated_at: new Date().toISOString() };
      if (cleanOverrides) {
        if (Object.prototype.hasOwnProperty.call(cleanOverrides, "cashier.pos_billing")) {
          cleanOverrides["cashier.pos_billing"] = true;
        }
        staffPatch.section_overrides = cleanOverrides;
      }
      if (role !== undefined) {
        const nextRole = normalizeBackendRole(role);
        if (!nextRole || !STAFF_ASSIGNABLE_ROLES.has(nextRole)) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_ROLE",
            message: `Role must be one of: ${[...STAFF_ASSIGNABLE_ROLES].join(", ")}.`
          });
        }
        if (!canManageRole(auth.role, nextRole)) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: `Forbidden. Only the Owner can assign the '${nextRole}' role.`
          });
        }
        staffPatch.role = nextRole;
        const matchedRoleRow = await lookupRoleRecord(supabase, { roleName: nextRole });
        if (matchedRoleRow?.id) {
          staffPatch.role_id = matchedRoleRow.id;
        }
      }
      if (isActive !== undefined) staffPatch.is_active = Boolean(isActive);
      if (shift !== undefined) staffPatch.shift = String(shift).trim().slice(0, 80);
      if (phone !== undefined) staffPatch.phone = String(phone).trim().slice(0, 30);
      if (name !== undefined) staffPatch.name = String(name).trim().slice(0, 120);

      let { data: updatedStaff, error: staffErr } = await supabase
        .from("admin_users")
        .update(staffPatch)
        .eq("id", staffId)
        .select("id, user_id, email, name, phone, role, role_id, store_id, shift, status, is_active, section_overrides, updated_at")
        .maybeSingle();

      if (staffErr && isMissingSchemaError(staffErr)) {
        const legacyPatch = { ...staffPatch };
        const triedOverridesOnly =
          Object.prototype.hasOwnProperty.call(legacyPatch, "section_overrides") &&
          Object.keys(legacyPatch).filter((k) => k !== "updated_at" && k !== "section_overrides").length === 0;
        if (triedOverridesOnly && /section_overrides/i.test(String(staffErr.message || ""))) {
          return sendError(req, res, {
            status: 503,
            code: "SCHEMA_MIGRATION_REQUIRED",
            message: "admin_users.section_overrides column is not yet migrated in Supabase. Run pending SQL migrations first."
          });
        }
        delete legacyPatch.section_overrides;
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
        return sendError(req, res, { status: 404, code: "STAFF_NOT_FOUND", message: "Staff member not found." });
      }

      return sendSuccess(req, res, { staff: updatedStaff }, { message: "Staff access updated." });
    }

    return sendError(req, res, { status: 405, code: "METHOD_NOT_ALLOWED", message: "Method not allowed." });
  } catch (err) {
    console.error("[RBAC API Error]:", err);
    return sendError(req, res, {
      status: 500,
      code: "INTERNAL_ERROR",
      message: err.message || "Failed to process RBAC request."
    });
  }
}
