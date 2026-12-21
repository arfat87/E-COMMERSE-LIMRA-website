import crypto from "crypto";
import { supabase } from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import { authenticateUser, hasRequiredRole } from "./lib/auth-middleware.js";
import { sendSuccess, sendError, applyCorsAndHandleOptions } from "./lib/api-response.js";
import { getDeliveryPricingAndMedia } from "./lib/delivery-pricing.js";

const VALID_ADDRESS_TAGS = new Set(["Home", "Work", "Other"]);

export function sanitizeCustomerAddresses(addresses) {
  if (!Array.isArray(addresses)) return null;
  return addresses.slice(0, 10).map((addr) => {
    const rawTag = String(addr?.label || "Other").trim();
    const label = VALID_ADDRESS_TAGS.has(rawTag) ? rawTag : "Other";
    const latNum = addr?.latitude !== undefined && addr?.latitude !== null ? Number(addr.latitude) : null;
    const lngNum = addr?.longitude !== undefined && addr?.longitude !== null ? Number(addr.longitude) : null;
    const line = String(addr?.address_line || addr?.address || "").trim().slice(0, 300);

    return {
      id: String(addr?.id || crypto.randomUUID()).slice(0, 64),
      label,
      address_line: line,
      address: line,
      landmark: String(addr?.landmark || "").trim().slice(0, 160),
      delivery_area: String(addr?.delivery_area || "").trim().slice(0, 120),
      delivery_notes: String(addr?.delivery_notes || "").trim().slice(0, 200),
      latitude: latNum !== null && Number.isFinite(latNum) ? Number(latNum.toFixed(7)) : null,
      longitude: lngNum !== null && Number.isFinite(lngNum) ? Number(lngNum.toFixed(7)) : null,
      location_verified: Boolean(addr?.location_verified),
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
  if (applyCorsAndHandleOptions(req, res)) return;
  const rateCheck = checkRateLimit(req, { windowMs: 60000, maxRequests: 100, keyPrefix: "customer-profile-api" });
  if (!rateCheck.allowed) {
    return sendError(req, res, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rateCheck.resetInSeconds}s.`
    });
  }

  try {
    if (req.method === "GET" && String(req.query?.publicConfig || "").toLowerCase() === "maps") {
      let settingsRow = null;
      let printerPaymentRow = null;
      let areas = [];
      try {
        const { data } = await supabase
          .from("store_settings")
          .select("google_maps_enabled, google_maps_public_key")
          .limit(1)
          .maybeSingle();
        settingsRow = data || null;
      } catch (e) {}

      // Expose ONLY safe public payment fields (bill_upi_id, restaurant_name) — NEVER admin_alert_emails
      try {
        const { data } = await supabase
          .from("printer_settings")
          .select("bill_upi_id, restaurant_name")
          .limit(1)
          .maybeSingle();
        printerPaymentRow = data || null;
      } catch (e) {}

      try {
        const { data: areaRows } = await supabase
          .from("delivery_areas")
          .select("id, name, delivery_fee, min_order, estimated_time")
          .order("name", { ascending: true });
        areas = Array.isArray(areaRows) ? areaRows : [];
      } catch (e) {}

      const publicKey = String(
        settingsRow?.google_maps_public_key ||
        process.env.GOOGLE_MAPS_PUBLIC_KEY ||
        process.env.VITE_GOOGLE_MAPS_API_KEY ||
        ""
      ).trim();

      const upiId = String(printerPaymentRow?.bill_upi_id || "").trim();
      const merchantName = String(printerPaymentRow?.restaurant_name || "LIMRA Restaurant").trim();
      const razorpayEnabled = Boolean(
        (process.env.RAZORPAY_KEY_ID || process.env.VITE_RAZORPAY_KEY_ID) &&
        process.env.RAZORPAY_KEY_SECRET
      );

      const { deliveryPricing, websiteMedia } = await getDeliveryPricingAndMedia(supabase);

      return sendSuccess(req, res, {
        googleMapsEnabled: settingsRow?.google_maps_enabled !== false && Boolean(publicKey),
        googleMapsApiKey: publicKey,
        upiId,
        merchantName,
        razorpayEnabled,
        restaurantCoords: {
          lat: deliveryPricing.origin_lat,
          lng: deliveryPricing.origin_lng
        },
        deliveryAreas: areas,
        deliveryPricing,
        min_order_above_5km: deliveryPricing.min_order_above_5km,
        min_order_above_10km: deliveryPricing.min_order_above_10km,
        websiteMedia
      });
    }

    const auth = await authenticateUser(req);
    if (!auth.user) {
      return sendError(req, res, {
        status: 401,
        code: "UNAUTHORIZED",
        message: auth.error || "Authentication required."
      });
    }

    const rawUserEmail = String(auth.user.email || "").trim().toLowerCase();
    const isSyntheticEmail = rawUserEmail.endsWith("@limraresturent.in");
    const cleanAuthEmail = (!isSyntheticEmail && rawUserEmail) ? rawUserEmail : "";
    const metaPhoneRaw = isSyntheticEmail ? rawUserEmail.split("@")[0] : (auth.user.user_metadata?.phone || "");
    const cleanMetaPhone = String(metaPhoneRaw).replace(/\D/g, "").slice(-10);
    const validMetaPhone = /^\d{10}$/.test(cleanMetaPhone) ? cleanMetaPhone : "";

    const buildOwnProfileFilter = () => {
      const filters = [`auth_user_id.eq.${auth.user.id}`, `id.eq.${auth.user.id}`];
      if (cleanAuthEmail) filters.push(`email.eq.${cleanAuthEmail}`);
      if (validMetaPhone) filters.push(`phone.eq.${validMetaPhone}`);
      return filters.join(",");
    };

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

      const { data: ownRows, error: ownErr } = await supabase
        .from("customer_profiles")
        .select("*")
        .or(buildOwnProfileFilter())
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
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em) || em.endsWith("@limraresturent.in")) {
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
      const { data: existingRows } = await supabase
        .from("customer_profiles")
        .select("*")
        .or(buildOwnProfileFilter())
        .limit(1);

      let existing = existingRows?.[0] || null;

      if (cleanPhone) {
        const { data: phoneMatch } = await supabase
          .from("customer_profiles")
          .select("*")
          .eq("phone", cleanPhone)
          .maybeSingle();

        if (phoneMatch) {
          const isOwnedByDifferentUser = Boolean(
            phoneMatch.auth_user_id && String(phoneMatch.auth_user_id) !== String(auth.user.id)
          );
          const isDifferentProfileId = Boolean(existing && String(phoneMatch.id) !== String(existing.id));

          if (isOwnedByDifferentUser || (isDifferentProfileId && phoneMatch.auth_user_id)) {
            return sendError(req, res, {
              status: 409,
              code: "PHONE_ALREADY_IN_USE",
              message: "This mobile number is already linked to another customer account."
            });
          }

          if (!existing && !phoneMatch.auth_user_id) {
            // Security: prevent claiming an unlinked profile by phone alone — require verified OTP or auth identity match
            const matchesAuthPhone = Boolean(validMetaPhone && validMetaPhone === cleanPhone);
            const matchesAuthEmail = Boolean(
              cleanAuthEmail &&
              phoneMatch.email &&
              String(phoneMatch.email).trim().toLowerCase() === cleanAuthEmail
            );
            let hasVerifiedOtp = false;
            if (!matchesAuthPhone && !matchesAuthEmail) {
              try {
                const { data: otpRec } = await supabase
                  .from("phone_verifications")
                  .select("verified")
                  .eq("phone", cleanPhone)
                  .eq("verified", true)
                  .maybeSingle();
                hasVerifiedOtp = Boolean(otpRec?.verified);
              } catch {}
            }

            if (!matchesAuthPhone && !matchesAuthEmail && !hasVerifiedOtp) {
              return sendError(req, res, {
                status: 403,
                code: "PHONE_VERIFICATION_REQUIRED",
                message: "This mobile number belongs to an existing profile. Please verify your mobile number via OTP before linking it."
              });
            }

            existing = phoneMatch;
          }
        }
      }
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
