import { supabase } from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import {
  authenticateUser,
  hasRequiredRole,
  isStaffBackendRole,
  normalizeBackendRole,
  DEFAULT_ROLE_SECTION_TOGGLES,
  resolveEffectiveSectionToggles
} from "./lib/auth-middleware.js";
import { sendSuccess, sendError } from "./lib/api-response.js";

function sanitizeToggleMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || "").trim().slice(0, 80);
    if (!key || !/^[a-z0-9_.-]+$/i.test(key)) continue;
    clean[key] = Boolean(v);
  }
  return clean;
}

export default async function handler(req, res) {
  const rateCheck = checkRateLimit(req, { windowMs: 60000, maxRequests: 90, keyPrefix: "rbac-api" });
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

    if (!isStaffBackendRole(auth.role)) {
      return sendError(req, res, {
        status: 403,
        code: "FORBIDDEN",
        message: "Staff authorization required."
      });
    }

    if (req.method === "GET") {
      const me = {
        staffId: auth.staffId,
        userId: auth.user.id,
        email: auth.user.email || null,
        role: auth.role,
        roleId: auth.roleId || null,
        storeId: auth.storeId || null,
        posPermissions: auth.posPermissions || {},
        backofficePermissions: auth.backofficePermissions || {},
        sectionToggles: auth.sectionToggles || resolveEffectiveSectionToggles(auth.role)
      };

      if (String(req.query?.scope || "").toLowerCase() === "all") {
        if (!hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: "Administrator or Manager access required to view full RBAC matrix."
          });
        }

        const [rolesRes, staffRes] = await Promise.all([
          supabase
            .from("roles")
            .select("id, name, is_system, pos_permissions, backoffice_permissions, section_toggles, updated_at")
            .order("name", { ascending: true }),
          supabase
            .from("admin_users")
            .select("id, user_id, email, name, phone, role, role_id, store_id, allowed_store_ids, shift, status, is_active, section_overrides, created_at, updated_at")
            .order("created_at", { ascending: true })
        ]);

        if (rolesRes.error) throw rolesRes.error;
        if (staffRes.error) throw staffRes.error;

        return sendSuccess(req, res, {
          me,
          roles: rolesRes.data || [],
          staff: staffRes.data || [],
          defaultToggles: DEFAULT_ROLE_SECTION_TOGGLES
        });
      }

      return sendSuccess(req, res, me);
    }

    if (req.method === "PATCH" || req.method === "PUT") {
      if (!hasRequiredRole(auth.role, ["owner", "admin"])) {
        return sendError(req, res, {
          status: 403,
          code: "FORBIDDEN",
          message: "Only Owner or Administrator can modify RBAC roles or section toggles."
        });
      }

      const body = req.body || {};
      const { roleId, staffId, sectionToggles, sectionOverrides, posPermissions, backofficePermissions, role, isActive, shift, phone, name } = body;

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
        if (posPermissions && typeof posPermissions === "object" && !Array.isArray(posPermissions)) {
          updatePayload.pos_permissions = posPermissions;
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

        if (error) throw error;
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

      const staffPatch = { updated_at: new Date().toISOString() };
      if (cleanOverrides) {
        if (Object.prototype.hasOwnProperty.call(cleanOverrides, "cashier.pos_billing")) {
          cleanOverrides["cashier.pos_billing"] = true;
        }
        staffPatch.section_overrides = cleanOverrides;
      }
      if (role !== undefined) staffPatch.role = normalizeBackendRole(role) || String(role).trim();
      if (isActive !== undefined) staffPatch.is_active = Boolean(isActive);
      if (shift !== undefined) staffPatch.shift = String(shift).trim().slice(0, 80);
      if (phone !== undefined) staffPatch.phone = String(phone).trim().slice(0, 30);
      if (name !== undefined) staffPatch.name = String(name).trim().slice(0, 120);

      const { data: updatedStaff, error: staffErr } = await supabase
        .from("admin_users")
        .update(staffPatch)
        .eq("id", staffId)
        .select("id, user_id, email, name, phone, role, role_id, store_id, shift, status, is_active, section_overrides, updated_at")
        .maybeSingle();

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
