/**
 * /api/customer-profile — Public Maps/UPI/Delivery Config & Authenticated Customer Profile/Addresses
 */

import crypto from "node:crypto";
import type { Context } from "hono";
import type { CustomerProfileDto as _Unused, PaginationMeta } from "@limra/shared";
import { CustomerProfileDto } from "@limra/shared";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { hasRequiredRole, requireAuth } from "../lib/auth.js";
import { getDeliveryPricingAndMedia } from "../lib/delivery-pricing.js";
import { checkRateLimitDistributed } from "../lib/rate-limit.js";
import { jsonError, jsonSuccess } from "../lib/responses.js";
import { supabase } from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";

const VALID_ADDRESS_TAGS = new Set(["Home", "Work", "Other"]);

function sanitizeCustomerAddresses(addresses: unknown) {
  if (!Array.isArray(addresses)) return null;
  return addresses.slice(0, 10).map((addr) => {
    const rec = (addr && typeof addr === "object" ? addr : {}) as Record<string, unknown>;
    const rawTag = String(rec["label"] || "Other").trim();
    const label = VALID_ADDRESS_TAGS.has(rawTag) ? rawTag : "Other";
    const latNum =
      rec["latitude"] !== undefined && rec["latitude"] !== null ? Number(rec["latitude"]) : null;
    const lngNum =
      rec["longitude"] !== undefined && rec["longitude"] !== null ? Number(rec["longitude"]) : null;
    const line = String(rec["address_line"] || rec["address"] || "").trim().slice(0, 300);

    return {
      id: String(rec["id"] || crypto.randomUUID()).slice(0, 64),
      label,
      address_line: line,
      address: line,
      landmark: String(rec["landmark"] || "").trim().slice(0, 160),
      delivery_area: String(rec["delivery_area"] || "").trim().slice(0, 120),
      delivery_notes: String(rec["delivery_notes"] || "").trim().slice(0, 200),
      latitude: latNum !== null && Number.isFinite(latNum) ? Number(latNum.toFixed(7)) : null,
      longitude: lngNum !== null && Number.isFinite(lngNum) ? Number(lngNum.toFixed(7)) : null,
      location_verified: Boolean(rec["location_verified"]),
      is_default: Boolean(rec["is_default"]),
    };
  });
}

function sanitizePrivacyPrefs(prefs: unknown) {
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) return null;
  const p = prefs as Record<string, unknown>;
  return {
    save_addresses: p["save_addresses"] !== false,
    order_updates: p["order_updates"] !== false,
    promo_offers: Boolean(p["promo_offers"]),
    share_live_location: p["share_live_location"] !== false,
  };
}

const app = createRouter();

const getProfileRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Customers"],
  summary: "Get public maps/UPI/delivery config or authenticated customer profile",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Profile or public config", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getProfileRoute, async (c) => {
  const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 100, keyPrefix: "customer-profile-api" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rl.resetInSeconds}s.`,
    });
  }

  if (String(c.req.query("publicConfig") || "").toLowerCase() === "maps") {
    let settingsRow: Record<string, unknown> | null = null;
    let printerPaymentRow: Record<string, unknown> | null = null;
    let areas: unknown[] = [];

    try {
      const { data } = await supabase
        .from("store_settings")
        .select("google_maps_enabled, google_maps_public_key")
        .limit(1)
        .maybeSingle();
      settingsRow = (data as Record<string, unknown>) || null;
    } catch {
      // Ignore
    }

    try {
      const { data } = await supabase
        .from("printer_settings")
        .select("bill_upi_id, restaurant_name")
        .limit(1)
        .maybeSingle();
      printerPaymentRow = (data as Record<string, unknown>) || null;
    } catch {
      // Ignore
    }

    try {
      const { data: areaRows } = await supabase
        .from("delivery_areas")
        .select("id, name, delivery_fee, min_order, estimated_time")
        .order("name", { ascending: true });
      areas = Array.isArray(areaRows) ? areaRows : [];
    } catch {
      // Ignore
    }

    const publicKey = String(
      settingsRow?.["google_maps_public_key"] ||
        process.env["GOOGLE_MAPS_PUBLIC_KEY"] ||
        process.env["VITE_GOOGLE_MAPS_API_KEY"] ||
        ""
    ).trim();

    const upiId = String(printerPaymentRow?.["bill_upi_id"] || "").trim();
    const merchantName = String(
      printerPaymentRow?.["restaurant_name"] || "LIMRA Restaurant"
    ).trim();
    const razorpayEnabled = Boolean(
      (process.env["RAZORPAY_KEY_ID"] || process.env["VITE_RAZORPAY_KEY_ID"]) &&
        process.env["RAZORPAY_KEY_SECRET"]
    );

    const { deliveryPricing, websiteMedia } = await getDeliveryPricingAndMedia(supabase);

    return jsonSuccess(c, {
      googleMapsEnabled: settingsRow?.["google_maps_enabled"] !== false && Boolean(publicKey),
      googleMapsApiKey: publicKey,
      upiId,
      merchantName,
      razorpayEnabled,
      restaurantCoords: {
        lat: deliveryPricing.origin_lat,
        lng: deliveryPricing.origin_lng,
      },
      deliveryAreas: areas,
      deliveryPricing,
      min_order_above_5km: deliveryPricing.min_order_above_5km,
      min_order_above_10km: deliveryPricing.min_order_above_10km,
      websiteMedia,
    });
  }

  const { auth, response } = await requireAuth(c);
  if (!auth || !auth.user) return response!;

  const rawUserEmail = String(auth.user.email || "").trim().toLowerCase();
  const isSyntheticEmail = rawUserEmail.endsWith("@limraresturent.in");
  const cleanAuthEmail = !isSyntheticEmail && rawUserEmail ? rawUserEmail : "";
  const metaPhoneRaw = isSyntheticEmail
    ? rawUserEmail.split("@")[0]
    : (auth.user.user_metadata?.["phone"] as string) || "";
  const cleanMetaPhone = String(metaPhoneRaw).replace(/\D/g, "").slice(-10);
  const validMetaPhone = /^\d{10}$/.test(cleanMetaPhone) ? cleanMetaPhone : "";

  const wantsDirectory =
    String(c.req.query("all") || "").toLowerCase() === "true" ||
    Boolean(c.req.query("customerId"));

  if (wantsDirectory) {
    if (!hasRequiredRole(auth.role, ["owner", "admin", "manager"])) {
      return jsonError(c, {
        status: 403,
        code: "FORBIDDEN",
        message: "Administrator or Manager access required to view all customer profiles.",
      });
    }

    const customerId = c.req.query("customerId");
    if (customerId) {
      const { data: oneProfile, error: oneErr } = await supabase
        .from("customer_profiles")
        .select("*")
        .eq("id", customerId)
        .maybeSingle();
      if (oneErr) throw oneErr;
      if (!oneProfile) {
        return jsonError(c, {
          status: 404,
          code: "PROFILE_NOT_FOUND",
          message: "Customer profile not found.",
        });
      }
      return jsonSuccess(c, { profile: oneProfile });
    }

    const pageParam = c.req.query("page");
    const limitParam = c.req.query("limit");
    const hasPagination = Boolean(pageParam || limitParam);

    if (hasPagination) {
      const page = Math.max(1, parseInt(pageParam || "1", 10) || 1);
      const limit = Math.min(500, Math.max(1, parseInt(limitParam || "50", 10) || 50));
      const offset = (page - 1) * limit;

      const { data: profiles, error: listErr, count } = await supabase
        .from("customer_profiles")
        .select("*", { count: "exact" })
        .order("updated_at", { ascending: false })
        .range(offset, offset + limit - 1);
      if (listErr) throw listErr;
      const list = profiles || [];
      const total = typeof count === "number" ? count : offset + list.length;
      const pagination: PaginationMeta = {
        page,
        limit,
        offset,
        total,
        hasMore: offset + list.length < total,
      };
      return jsonSuccess(c, { profiles: list, pagination });
    }

    const { data: profiles, error: listErr } = await supabase
      .from("customer_profiles")
      .select("*")
      .order("updated_at", { ascending: false })
      .limit(500);
    if (listErr) throw listErr;
    return jsonSuccess(c, { profiles: profiles || [] });
  }

  const filters = [`auth_user_id.eq.${auth.user.id}`, `id.eq.${auth.user.id}`];
  if (cleanAuthEmail) filters.push(`email.eq.${cleanAuthEmail}`);
  if (validMetaPhone) filters.push(`phone.eq.${validMetaPhone}`);

  const { data: ownRows, error: ownErr } = await supabase
    .from("customer_profiles")
    .select("*")
    .or(filters.join(","))
    .limit(1);

  if (ownErr) throw ownErr;
  return jsonSuccess(c, { profile: ownRows?.[0] || null });
});

async function handleUpsertProfile(c: Context<AppEnv>) {
  const rl = await checkRateLimitDistributed(c, { windowMs: 60000, maxRequests: 100, keyPrefix: "customer-profile-api" });
  if (!rl.allowed) {
    return jsonError(c, {
      status: 429,
      code: "RATE_LIMIT_EXCEEDED",
      message: `Too many requests. Try again in ${rl.resetInSeconds}s.`,
    });
  }

  const { auth, response } = await requireAuth(c);
  if (!auth || !auth.user) return response!;

  const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const parsed = CustomerProfileDto.safeParse(rawBody);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(c, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: issue?.message || "Invalid customer profile payload.",
    });
  }

  const { name, email, phone, addresses, default_address_id, privacy_prefs, favorite_items } =
    rawBody;

  const rawUserEmail = String(auth.user.email || "").trim().toLowerCase();
  const isSyntheticEmail = rawUserEmail.endsWith("@limraresturent.in");
  const cleanAuthEmail = !isSyntheticEmail && rawUserEmail ? rawUserEmail : "";
  const metaPhoneRaw = isSyntheticEmail
    ? rawUserEmail.split("@")[0]
    : (auth.user.user_metadata?.["phone"] as string) || "";
  const cleanMetaPhone = String(metaPhoneRaw).replace(/\D/g, "").slice(-10);
  const validMetaPhone = /^\d{10}$/.test(cleanMetaPhone) ? cleanMetaPhone : "";

  let cleanPhone: string | undefined;
  if (phone !== undefined && phone !== null && String(phone).trim() !== "") {
    const digits = String(phone).replace(/\D/g, "").slice(-10);
    if (!/^\d{10}$/.test(digits)) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_PHONE",
        message: "Phone number must be a valid 10-digit mobile number.",
      });
    }
    cleanPhone = digits;
  }

  let cleanEmail: string | undefined;
  if (email !== undefined && email !== null && String(email).trim() !== "") {
    const em = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em) || em.endsWith("@limraresturent.in")) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_EMAIL",
        message: "Please provide a valid email address.",
      });
    }
    cleanEmail = em;
  }

  const cleanAddresses = addresses !== undefined ? sanitizeCustomerAddresses(addresses) : undefined;
  const cleanPrivacy = privacy_prefs !== undefined ? sanitizePrivacyPrefs(privacy_prefs) : undefined;

  const nowIso = new Date().toISOString();
  const filters = [`auth_user_id.eq.${auth.user.id}`, `id.eq.${auth.user.id}`];
  if (cleanAuthEmail) filters.push(`email.eq.${cleanAuthEmail}`);
  if (validMetaPhone) filters.push(`phone.eq.${validMetaPhone}`);

  const { data: existingRows } = await supabase
    .from("customer_profiles")
    .select("*")
    .or(filters.join(","))
    .limit(1);

  let existing = (existingRows?.[0] as Record<string, unknown>) || null;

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
      const isDifferentProfileId = Boolean(
        existing && String(phoneMatch.id) !== String(existing["id"])
      );

      if (isOwnedByDifferentUser || (isDifferentProfileId && phoneMatch.auth_user_id)) {
        return jsonError(c, {
          status: 409,
          code: "PHONE_ALREADY_IN_USE",
          message: "This mobile number is already linked to another customer account.",
        });
      }

      if (!existing && !phoneMatch.auth_user_id) {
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
          } catch {
            // Ignore
          }
        }
        if (!matchesAuthPhone && !matchesAuthEmail && !hasVerifiedOtp) {
          return jsonError(c, {
            status: 403,
            code: "PHONE_VERIFICATION_REQUIRED",
            message:
              "This mobile number belongs to an existing profile. Please verify your mobile number via OTP before linking it.",
          });
        }
        existing = phoneMatch as Record<string, unknown>;
      }
    }
  }

  const payload: Record<string, unknown> = {
    auth_user_id: auth.user.id,
    last_login_at: nowIso,
    updated_at: nowIso,
  };
  if (name !== undefined) payload["name"] = String(name || "").trim().slice(0, 120);
  if (cleanEmail !== undefined) payload["email"] = cleanEmail;
  if (cleanPhone !== undefined) payload["phone"] = cleanPhone;
  if (cleanAddresses !== undefined) payload["addresses"] = cleanAddresses;
  if (default_address_id !== undefined) {
    payload["default_address_id"] = default_address_id ? String(default_address_id).slice(0, 64) : null;
  }
  if (cleanPrivacy !== undefined) payload["privacy_prefs"] = cleanPrivacy;
  if (Array.isArray(favorite_items)) payload["favorite_items"] = favorite_items.slice(0, 100);

  if (existing) {
    const { data: updated, error: updErr } = await supabase
      .from("customer_profiles")
      .update(payload)
      .eq("id", existing["id"])
      .select()
      .maybeSingle();
    if (updErr) throw updErr;
    return jsonSuccess(c, { profile: updated }, { message: "Customer profile updated." });
  }

  const { data: inserted, error: insErr } = await supabase
    .from("customer_profiles")
    .insert({
      id: auth.user.id,
      ...payload,
      created_at: nowIso,
    })
    .select()
    .maybeSingle();
  if (insErr) throw insErr;

  return jsonSuccess(c, { profile: inserted }, { status: 201, message: "Customer profile created." });
}

app.put("/", handleUpsertProfile);
app.patch("/", handleUpsertProfile);

export default app;
