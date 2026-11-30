import crypto from "crypto";
import { supabase } from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import { authenticateUser, hasRequiredRole } from "./lib/auth-middleware.js";
import { sendSuccess, sendError } from "./lib/api-response.js";

const VALID_ADDRESS_TAGS = new Set(["Home", "Work", "Other"]);

export function sanitizeCustomerAddresses(addresses) {
  if (!Array.isArray(addresses)) return null;
  return addresses.slice(0, 10).map((addr) => {
    const rawTag = String(addr?.label || "Other").trim();
    const label = VALID_ADDRESS_TAGS.has(rawTag) ? rawTag : "Other";
    const latNum = addr?.latitude !== undefined && addr?.latitude !== null ? Number(addr.latitude) : null;
    const lngNum = addr?.longitude !== undefined && addr?.longitude !== null ? Number(addr.longitude) : null;

    return {
      id: String(addr?.id || crypto.randomUUID()).slice(0, 64),
      label,
      address_line: String(addr?.address_line || addr?.address || "").trim().slice(0, 300),
      landmark: String(addr?.landmark || "").trim().slice(0, 160),
      delivery_area: String(addr?.delivery_area || "").trim().slice(0, 120),
      latitude: latNum !== null && Number.isFinite(latNum) ? Number(latNum.toFixed(7)) : null,
      longitude: lngNum !== null && Number.isFinite(lngNum) ? Number(lngNum.toFixed(7)) : null,
      is_default: Boolean(addr?.is_default)
    };
  });
}

export function sanitizePrivacyPrefs(prefs) {
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) return null;
  return {
    save_addresses: prefs.save_addresses !== false,
    order_updates: prefs.order_updates !== false,
    promo_offers: Boolean(prefs.promo_offers),
    share_live_location: prefs.share_live_location !== false
  };
}

export default async function handler(req, res) {
  const rateCheck = checkRateLimit(req, { windowMs: 60000, maxRequests: 100, keyPrefix: "customer-profile-api" });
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

    if (req.method === "GET") {
      const wantsDirectory = String(req.query?.all || "").toLowerCase() === "true" || Boolean(req.query?.customerId);
      if (wantsDirectory) {
        if (!hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
          return sendError(req, res, {
            status: 403,
            code: "FORBIDDEN",
            message: "Administrator or Manager access required to view all customer profiles."
          });
        }

        if (req.query?.customerId) {
          const { data: oneProfile, error: oneErr } = await supabase
            .from("customer_profiles")
            .select("*")
            .eq("id", req.query.customerId)
            .maybeSingle();
          if (oneErr) throw oneErr;
          if (!oneProfile) {
            return sendError(req, res, { status: 404, code: "PROFILE_NOT_FOUND", message: "Customer profile not found." });
          }
          return sendSuccess(req, res, { profile: oneProfile });
        }

        const { data: profiles, error: listErr } = await supabase
          .from("customer_profiles")
          .select("*")
          .order("updated_at", { ascending: false })
          .limit(500);
        if (listErr) throw listErr;
        return sendSuccess(req, res, { profiles: profiles || [] });
      }

      const cleanEmail = String(auth.user.email || "").trim().toLowerCase();
      const { data: ownRows, error: ownErr } = await supabase
        .from("customer_profiles")
        .select("*")
        .or(
          cleanEmail
            ? `auth_user_id.eq.${auth.user.id},id.eq.${auth.user.id},email.eq.${cleanEmail}`
            : `auth_user_id.eq.${auth.user.id},id.eq.${auth.user.id}`
        )
        .limit(1);

      if (ownErr) throw ownErr;
      return sendSuccess(req, res, { profile: ownRows?.[0] || null });
    }

    if (req.method === "PUT" || req.method === "PATCH") {
      const body = req.body || {};
      const { name, email, phone, addresses, default_address_id, privacy_prefs, favorite_items } = body;

      let cleanPhone = undefined;
      if (phone !== undefined && phone !== null && String(phone).trim() !== "") {
        const digits = String(phone).replace(/\D/g, "").slice(-10);
        if (!/^\d{10}$/.test(digits)) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_PHONE",
            message: "Phone number must be a valid 10-digit mobile number."
          });
        }
        cleanPhone = digits;
      }

      let cleanEmail = undefined;
      if (email !== undefined && email !== null && String(email).trim() !== "") {
        const em = String(email).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
          return sendError(req, res, {
            status: 400,
            code: "INVALID_EMAIL",
            message: "Please provide a valid email address."
          });
        }
        cleanEmail = em;
      }

      const cleanAddresses = addresses !== undefined ? sanitizeCustomerAddresses(addresses) : undefined;
      if (addresses !== undefined && cleanAddresses === null) {
        return sendError(req, res, {
          status: 400,
          code: "INVALID_ADDRESSES",
          message: "addresses must be an array."
        });
      }

      const cleanPrivacy = privacy_prefs !== undefined ? sanitizePrivacyPrefs(privacy_prefs) : undefined;
      if (privacy_prefs !== undefined && cleanPrivacy === null) {
        return sendError(req, res, {
          status: 400,
          code: "INVALID_PRIVACY_PREFS",
          message: "privacy_prefs must be a JSON object."
        });
      }

      const nowIso = new Date().toISOString();
      const userEmail = String(auth.user.email || "").trim().toLowerCase();
      const { data: existingRows } = await supabase
        .from("customer_profiles")
        .select("*")
        .or(
          userEmail
            ? `auth_user_id.eq.${auth.user.id},id.eq.${auth.user.id},email.eq.${userEmail}`
            : `auth_user_id.eq.${auth.user.id},id.eq.${auth.user.id}`
        )
        .limit(1);

      const existing = existingRows?.[0] || null;
      const payload = {
        auth_user_id: auth.user.id,
        last_login_at: nowIso,
        updated_at: nowIso
      };
      if (name !== undefined) payload.name = String(name || "").trim().slice(0, 120);
      if (cleanEmail !== undefined) payload.email = cleanEmail;
      if (cleanPhone !== undefined) payload.phone = cleanPhone;
      if (cleanAddresses !== undefined) payload.addresses = cleanAddresses;
      if (default_address_id !== undefined) payload.default_address_id = default_address_id ? String(default_address_id).slice(0, 64) : null;
      if (cleanPrivacy !== undefined) payload.privacy_prefs = cleanPrivacy;
      if (Array.isArray(favorite_items)) payload.favorite_items = favorite_items.slice(0, 100);

      if (existing) {
        const { data: updated, error: updErr } = await supabase
          .from("customer_profiles")
          .update(payload)
          .eq("id", existing.id)
          .select()
          .maybeSingle();
        if (updErr) throw updErr;
        return sendSuccess(req, res, { profile: updated }, { message: "Customer profile updated." });
      }

      const { data: inserted, error: insErr } = await supabase
        .from("customer_profiles")
        .insert({
          id: auth.user.id,
          ...payload,
          created_at: nowIso
        })
        .select()
        .maybeSingle();

      if (insErr) throw insErr;
      return sendSuccess(req, res, { profile: inserted }, { status: 201, message: "Customer profile created." });
    }

    return sendError(req, res, { status: 405, code: "METHOD_NOT_ALLOWED", message: "Method not allowed." });
  } catch (err) {
    console.error("[Customer Profile API Error]:", err);
    return sendError(req, res, {
      status: 500,
      code: "INTERNAL_ERROR",
      message: err.message || "Failed to process customer profile request."
    });
  }
}
