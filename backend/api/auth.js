import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  supabase,
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_KEY,
  IS_TEST_MODE
} from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import { authenticateUser } from "./lib/auth-middleware.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";

/**
 * Only permit plaintext OTP echoing in explicit local development mode.
 * Production and staging NEVER return plaintext OTPs in HTTP responses.
 */
function isDevOtpEchoAllowed() {
  return process.env.NODE_ENV === "development" && process.env.ALLOW_DEV_OTP_ECHO === "true";
}

/**
 * Returns the server-side HMAC secret for OTP hashing and deterministic phone-auth credentials.
 * Fails loudly outside test environments if neither PHONE_AUTH_SECRET nor SUPABASE_SERVICE_ROLE_KEY is set.
 */
function getAuthSecretKey() {
  const secret = process.env.PHONE_AUTH_SECRET || SUPABASE_SERVICE_KEY;
  if (secret && String(secret).trim()) return String(secret).trim();
  if (process.env.NODE_ENV === "test" || IS_TEST_MODE) {
    return "limra-test-only-ephemeral-auth-secret";
  }
  throw new Error("Server misconfiguration: SUPABASE_SERVICE_ROLE_KEY or PHONE_AUTH_SECRET must be set.");
}

function generateSecureOtp() {
  return String(randomInt(100000, 1000000));
}

function hashOtp(key, otp) {
  return createHmac("sha256", getAuthSecretKey())
    .update(`limra-otp:${String(key || "").trim().toLowerCase()}:${String(otp || "").trim()}`)
    .digest("hex");
}

function verifyOtpHash(key, otp, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const expected = hashOtp(key, otp);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(storedHash, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// In-memory OTP fallback store when phone_verifications table/RLS is unavailable
const inMemoryOtpStore = new Map();

export function clearInMemoryOtpStore() {
  inMemoryOtpStore.clear();
}

const OPTIONAL_PROFILE_COLUMNS = [
  "auth_user_id",
  "last_login_at",
  "auth_provider",
  "default_address_id",
  "privacy_prefs",
  "addresses"
];

function isMissingSchemaError(err) {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.message || "");
  return (
    code === "PGRST204" ||
    code === "PGRST205" ||
    code === "42P01" ||
    code === "42703" ||
    /schema cache|does not exist|Could not find the/i.test(msg)
  );
}

function stripMissingColumnFromPayload(payload, errorMessage = "") {
  const next = { ...payload };
  let strippedAny = false;
  for (const col of OPTIONAL_PROFILE_COLUMNS) {
    if (col in next && String(errorMessage).toLowerCase().includes(col)) {
      delete next[col];
      strippedAny = true;
    }
  }
  if (!strippedAny) {
    for (const col of OPTIONAL_PROFILE_COLUMNS) {
      if (col in next) {
        delete next[col];
        strippedAny = true;
      }
    }
  }
  return { payload: next, strippedAny };
}

/**
 * Schema-safe lookup in customer_profiles (handles live DBs missing auth_user_id/etc.)
 */
async function safeFindCustomerProfile({ userId = null, email = null, phone = null } = {}) {
  if (userId || email) {
    try {
      const filters = [];
      if (userId) {
        filters.push(`auth_user_id.eq.${userId}`);
        filters.push(`id.eq.${userId}`);
      }
      if (email) filters.push(`email.eq.${email}`);
      const { data: matchedRows, error } = await supabase
        .from("customer_profiles")
        .select("*")
        .or(filters.join(","))
        .limit(1);
      if (!error && Array.isArray(matchedRows) && matchedRows.length > 0) {
        return matchedRows[0];
      }
      if (error && isMissingSchemaError(error)) {
        if (userId) {
          const { data: byId } = await supabase
            .from("customer_profiles")
            .select("*")
            .eq("id", userId)
            .maybeSingle();
          if (byId) return byId;
        }
        if (email) {
          const { data: byEmail } = await supabase
            .from("customer_profiles")
            .select("*")
            .eq("email", email)
            .limit(1);
          if (Array.isArray(byEmail) && byEmail.length > 0) return byEmail[0];
        }
      }
    } catch {
      // Fallback to individual lookups below
    }
  }

  if (email) {
    try {
      const { data: byEmail } = await supabase
        .from("customer_profiles")
        .select("*")
        .eq("email", email)
        .limit(1);
      if (Array.isArray(byEmail) && byEmail.length > 0) return byEmail[0];
    } catch {}
  }

  if (phone) {
    try {
      const { data: byPhone } = await supabase
        .from("customer_profiles")
        .select("*")
        .eq("phone", phone);
      if (Array.isArray(byPhone) && byPhone.length > 0) {
        const match = byPhone[0];
        if (!userId || !match.auth_user_id || match.auth_user_id === userId) {
          return match;
        }
      }
    } catch {}
  }

  return null;
}

async function safeUpdateCustomerProfile(profileId, updateData) {
  let payload = { ...updateData };
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await supabase
      .from("customer_profiles")
      .update(payload)
      .eq("id", profileId)
      .select()
      .maybeSingle();

    if (!error) return { data, error: null };
    if (!isMissingSchemaError(error)) {
      return { data: null, error };
    }
    const stripped = stripMissingColumnFromPayload(payload, error.message);
    if (!stripped.strippedAny) return { data: null, error };
    payload = stripped.payload;
  }
  return { data: null, error: null };
}

async function safeInsertCustomerProfile(insertData) {
  let payload = { ...insertData };
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await supabase
      .from("customer_profiles")
      .insert(payload)
      .select()
      .maybeSingle();

    if (!error) return { data, error: null };
    if (error.code === "23505" && payload.id) {
      const { id, created_at, ...updatePatch } = payload;
      return safeUpdateCustomerProfile(id, updatePatch);
    }
    if (!isMissingSchemaError(error)) {
      return { data: null, error };
    }
    const stripped = stripMissingColumnFromPayload(payload, error.message);
    if (!stripped.strippedAny) return { data: null, error };
    payload = stripped.payload;
  }
  return { data: null, error: null };
}

async function safeFindPhoneConflict(phone) {
  try {
    const { data, error } = await supabase
      .from("customer_profiles")
      .select("id, auth_user_id")
      .eq("phone", phone)
      .maybeSingle();
    if (!error) return data;
    if (isMissingSchemaError(error)) {
      const { data: legacy } = await supabase
        .from("customer_profiles")
        .select("id")
        .eq("phone", phone)
        .maybeSingle();
      return legacy || null;
    }
  } catch {}
  return null;
}

/**
 * Schema-safe & RLS-resilient phone_verifications helpers with in-memory fallback
 */
async function getOtpSession(key) {
  try {
    const { data, error } = await supabase
      .from("phone_verifications")
      .select("*")
      .eq("phone", key)
      .maybeSingle();
    if (!error && data) return { record: data, source: "db" };
  } catch {}
  const mem = inMemoryOtpStore.get(key) || null;
  return { record: mem, source: mem ? "memory" : "none" };
}

async function saveOtpSession(key, record) {
  try {
    const { error } = await supabase
      .from("phone_verifications")
      .upsert(record, { onConflict: "phone" });
    if (!error) {
      inMemoryOtpStore.delete(key);
      return { stored: "db", error: null };
    }
    console.warn("[OTP DB Upsert Fallback -> Memory]:", error.message);
  } catch (err) {
    console.warn("[OTP DB Exception Fallback -> Memory]:", err.message);
  }
  inMemoryOtpStore.set(key, { ...record });
  return { stored: "memory", error: null };
}

async function updateOtpSession(key, patch) {
  if (inMemoryOtpStore.has(key)) {
    inMemoryOtpStore.set(key, { ...inMemoryOtpStore.get(key), ...patch });
  }
  try {
    await supabase.from("phone_verifications").update(patch).eq("phone", key);
  } catch {}
}

async function deleteOtpSession(key) {
  inMemoryOtpStore.delete(key);
  try {
    await supabase.from("phone_verifications").delete().eq("phone", key);
  } catch {}
}

/**
 * Generates a Supabase magiclink hashed_token safely for frictionless client verifyOtp fallback.
 */
async function safeGenerateMagicLinkHash(email) {
  if (typeof supabase.auth?.admin?.generateLink !== "function") return null;
  try {
    const { data: linkData } = await supabase.auth.admin.generateLink({
      type: "magiclink",
      email
    });
    return linkData?.properties?.hashed_token || null;
  } catch {
    return null;
  }
}

/**
 * Verifies an email + password against Supabase Auth using an isolated client
 * (never mutating the server's singleton service-role supabase client).
 */
async function verifyPasswordWithAuth(email, password) {
  // Support unit-test mocks injected directly onto supabase.auth
  if (IS_TEST_MODE && typeof supabase.auth?.signInWithPassword === "function") {
    return supabase.auth.signInWithPassword({ email, password });
  }

  const targetUrl = SUPABASE_URL || "https://ynrtlcasbndkrqeotgzt.supabase.co";
  const targetKey = SUPABASE_ANON_KEY || SUPABASE_SERVICE_KEY || "dummy_key_for_offline";
  const ephemeralClient = createClient(targetUrl, targetKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
  return ephemeralClient.auth.signInWithPassword({ email, password });
}

/**
 * Indexed lookup for Supabase Auth user by email (replaces 50,000-user pagination scan).
 * Uses profileId -> customer_profiles -> admin_users -> getUserById, with a single bounded fallback page.
 */
async function findAuthUserByEmail(email, profileId = null) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const tryGetById = async (uid) => {
    if (!uid || typeof supabase.auth?.admin?.getUserById !== "function") return null;
    try {
      const { data } = await supabase.auth.admin.getUserById(uid);
      if (data?.user) return data.user;
    } catch {}
    return null;
  };

  if (profileId) {
    const direct = await tryGetById(profileId);
    if (direct) return direct;
  }

  if (cleanEmail) {
    const isSyntheticPhone = cleanEmail.endsWith("@limraresturent.in");
    const derivedPhone = isSyntheticPhone ? cleanEmail.split("@")[0].replace(/\D/g, "").slice(-10) : null;
    const indexedProfile = await safeFindCustomerProfile({
      email: isSyntheticPhone ? null : cleanEmail,
      phone: derivedPhone
    });
    const candidateId = indexedProfile?.auth_user_id || indexedProfile?.id || null;
    if (candidateId && candidateId !== profileId) {
      const byProfile = await tryGetById(candidateId);
      if (byProfile) return byProfile;
    }

    if (!isSyntheticPhone) {
      try {
        const { data: staffMatch } = await supabase
          .from("admin_users")
          .select("user_id")
          .eq("email", cleanEmail)
          .maybeSingle();
        if (staffMatch?.user_id) {
          const byStaff = await tryGetById(staffMatch.user_id);
          if (byStaff) return byStaff;
        }
      } catch {}
    }
  }

  if (typeof supabase.auth?.admin?.listUsers !== "function") return null;
  try {
    const { data: usersData, error } = await supabase.auth.admin.listUsers({ page: 1, perPage: 100 });
    if (!error && Array.isArray(usersData?.users)) {
      const match = usersData.users.find((u) => String(u.email || "").toLowerCase() === cleanEmail);
      if (match) return match;
    }
  } catch {}
  return null;
}

/**
 * Generate a deterministic secure password for a phone number using the server's private secret key.
 */
function getDeterministicPassword(phone) {
  const secret = getAuthSecretKey();
  const hash = createHmac("sha256", secret).update(`phone-auth:${phone}`).digest("hex");
  return `LimraAuth9#` + hash.slice(0, 20);
}

/**
 * Send WhatsApp OTP via Meta Cloud API or Free wa.me Link Fallback
 */
async function sendWhatsAppOtp(phone, otp) {
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);
  const formattedPhone = `91${cleanPhone}`;

  if (process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_ID) {
    try {
      const templateName = process.env.WHATSAPP_OTP_TEMPLATE || "limra_login_otp";
      const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: formattedPhone,
        type: "template",
        template: {
          name: templateName,
          language: { code: "en_US" },
          components: [
            {
              type: "body",
              parameters: [{ type: "text", text: otp }]
            },
            {
              type: "button",
              sub_type: "url",
              index: "0",
              parameters: [{ type: "text", text: otp }]
            }
          ]
        }
      };

      const res = await fetch(`https://graph.facebook.com/v19.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.messages && data.messages.length > 0) {
        return { success: true, mode: "whatsapp_cloud_api", fallbackMode: false, details: data };
      }
    } catch (err) {
      console.error("[WhatsApp Cloud API Error]:", err);
    }
  }

  const restaurantWaNumber = "919739083418";
  const waUrl = `https://wa.me/${restaurantWaNumber}?text=${encodeURIComponent(`Hi LIMRA Restaurant, my login OTP is: ${otp}`)}`;

  if (process.env.NODE_ENV !== "test") {
    console.log(`\n==================================================`);
    console.log(`🟢 [LIMRA WHATSAPP OTP (FALLBACK / FREE MODE)]`);
    console.log(`📲 Customer Phone: +91 ${cleanPhone}`);
    console.log(`🔑 6-Digit OTP:    ${otp}`);
    console.log(`💬 WhatsApp Link:  ${waUrl}`);
    console.log(`==================================================\n`);
  }

  return { success: true, mode: "whatsapp", fallbackMode: true, otp, waLink: waUrl };
}

/**
 * Send SMS via configured SMS Gateway (Fast2SMS / Twilio) or fallback to Non-Gateway Mode
 */
async function sendSmsOtp(phone, otp) {
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);

  if (process.env.FAST2SMS_API_KEY) {
    try {
      const response = await fetch("https://www.fast2sms.com/dev/bulkV2", {
        method: "POST",
        headers: {
          authorization: process.env.FAST2SMS_API_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          route: "otp",
          variables_values: otp,
          numbers: cleanPhone
        })
      });
      const data = await response.json();
      if (response.ok) {
        return { success: true, mode: "fast2sms", fallbackMode: false, details: data };
      }
    } catch (err) {
      console.error("[Fast2SMS Error]:", err);
    }
  }

  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER) {
    try {
      const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
      const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`;
      const body = new URLSearchParams({
        From: process.env.TWILIO_PHONE_NUMBER,
        To: `+91${cleanPhone}`,
        Body: `[LIMRA Restaurant] Your verification OTP code is ${otp}. Valid for 5 minutes.`
      });

      const response = await fetch(twilioUrl, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: body.toString()
      });
      const data = await response.json();
      if (response.ok) {
        return { success: true, mode: "twilio", fallbackMode: false, details: data };
      }
    } catch (err) {
      console.error("[Twilio Error]:", err);
    }
  }

  if (process.env.NODE_ENV !== "test") {
    console.log(`\n==================================================`);
    console.log(`💬 [LIMRA SMS OTP (NON-GATEWAY FALLBACK MODE)]`);
    console.log(`📲 Mobile Number: +91 ${cleanPhone}`);
    console.log(`🔑 6-Digit OTP:  ${otp}`);
    console.log(`==================================================\n`);
  }

  return { success: true, mode: "demo", fallbackMode: true, otp };
}

/**
 * Send Email OTP via Resend API when configured, or log to server console in non-gateway mode
 */
async function sendEmailOtp(email, otp) {
  const cleanEmail = String(email || "").trim().toLowerCase();

  if (process.env.RESEND_API_KEY) {
    try {
      const fromAddress = process.env.RESEND_FROM_EMAIL || "LIMRA Restaurant <onboarding@resend.dev>";
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [cleanEmail],
          subject: `${otp} is your LIMRA Restaurant login OTP`,
          html: `<div style="font-family:sans-serif;max-width:460px;margin:auto;padding:24px;border:1px solid #e7e2da;border-radius:16px;background:#ffffff"><h2 style="margin:0 0 8px;color:#1C1917">LIMRA Restaurant</h2><p style="color:#57534E;font-size:14px">Use this 6-digit code to sign in to your account:</p><div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:14px 18px;background:#FAF8F5;color:#C8860A;border:1px solid #E7E2DA;border-radius:12px;text-align:center;margin:16px 0">${otp}</div><p style="color:#78716C;font-size:12px">Valid for 5 minutes. Do not share this code with anyone.</p></div>`
        })
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        return { success: true, mode: "resend", fallbackMode: false, details: data };
      }
    } catch (err) {
      console.error("[Resend Email OTP Error]:", err);
    }
  }

  if (process.env.NODE_ENV !== "test") {
    console.log(`\n==================================================`);
    console.log(`✉️ [LIMRA EMAIL OTP (NON-GATEWAY FALLBACK MODE)]`);
    console.log(`📧 Customer Email: ${cleanEmail}`);
    console.log(`🔑 6-Digit OTP:    ${otp}`);
    console.log(`==================================================\n`);
  }

  return { success: true, mode: "email_demo", fallbackMode: true, otp };
}

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method Not Allowed. Use POST." });
  }

  const { action, phone, otp, name, email, password, channel = "whatsapp" } = req.body || {};

  // ─────────────────────────────────────────────────────────────
  // ACTION A: SYNC AUTHENTICATED SESSION (Google / Email / Phone)
  // ─────────────────────────────────────────────────────────────
  if (action === "sync-session") {
    try {
      const auth = await authenticateUser(req);
      if (!auth || !auth.user) {
        return res.status(401).json({
          success: false,
          message: auth?.error || "Authentication required."
        });
      }

      const userId = auth.user.id;
      const rawEmail = String(auth.user.email || "").trim().toLowerCase();
      const isSyntheticPhoneEmail = rawEmail.endsWith("@limraresturent.in");
      const bodyEmail =
        email && !String(email).toLowerCase().endsWith("@limraresturent.in")
          ? String(email).trim().toLowerCase()
          : null;
      const cleanEmail = !isSyntheticPhoneEmail && rawEmail ? rawEmail : bodyEmail;

      const rawDerivedPhone = isSyntheticPhoneEmail
        ? rawEmail.split("@")[0]
        : auth.user.user_metadata?.phone || phone || "";
      const cleanSessionPhone = String(rawDerivedPhone).replace(/\D/g, "").slice(-10);
      const validPhone = /^[6-9]\d{9}$/.test(cleanSessionPhone) ? cleanSessionPhone : null;

      const provider = String(
        auth.user.app_metadata?.provider || (isSyntheticPhoneEmail ? "phone_otp" : "email")
      ).toLowerCase();
      const nowIso = new Date().toISOString();

      const existingProfile = await safeFindCustomerProfile({
        userId,
        email: cleanEmail,
        phone: validPhone
      });

      const resolvedName =
        (name && String(name).trim()) ||
        existingProfile?.name ||
        auth.user.user_metadata?.full_name ||
        auth.user.user_metadata?.name ||
        (cleanEmail ? cleanEmail.split("@")[0] : "Customer");

      if (existingProfile) {
        const updateData = {
          auth_user_id: userId,
          name: resolvedName,
          last_login_at: nowIso,
          auth_provider: provider,
          updated_at: nowIso
        };
        if (cleanEmail && !existingProfile.email) {
          updateData.email = cleanEmail;
        } else if (bodyEmail) {
          updateData.email = bodyEmail;
        }
        if (validPhone && !existingProfile.phone) {
          const phoneConflict = await safeFindPhoneConflict(validPhone);
          if (!phoneConflict || phoneConflict.id === existingProfile.id || !phoneConflict.auth_user_id) {
            updateData.phone = validPhone;
            updateData.phone_verified = isSyntheticPhoneEmail || existingProfile.phone_verified || false;
          }
        }
        const { data: updated } = await safeUpdateCustomerProfile(existingProfile.id, updateData);
        return res.status(200).json({
          success: true,
          profile: updated || { ...existingProfile, ...updateData }
        });
      }

      const insertPayload = {
        id: userId,
        auth_user_id: userId,
        name: resolvedName,
        phone: validPhone,
        email: cleanEmail,
        phone_verified: isSyntheticPhoneEmail,
        addresses: [],
        last_login_at: nowIso,
        auth_provider: provider,
        created_at: nowIso,
        updated_at: nowIso
      };
      const { data: inserted } = await safeInsertCustomerProfile(insertPayload);

      return res.status(200).json({
        success: true,
        profile: inserted || insertPayload
      });
    } catch (err) {
      console.error("[Sync Session Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to sync session." });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // ACTION B: EMAIL OTP FLOW (send-email-otp / verify-email-otp)
  // ─────────────────────────────────────────────────────────────
  if (
    action === "send-email-otp" ||
    action === "resend-email-otp" ||
    action === "verify-email-otp" ||
    action === "complete-email-registration"
  ) {
    const cleanEmail = email ? String(email).trim().toLowerCase() : "";
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.endsWith("@limraresturent.in")) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address."
      });
    }
    const verificationKey = `email:${cleanEmail}`;

    if (action === "send-email-otp" || action === "resend-email-otp") {
      const sendRl = checkRateLimit(req, { windowMs: 60000, maxRequests: 10, keyPrefix: "auth_send_email_otp" });
      if (!sendRl.allowed) {
        return res.status(429).json({
          success: false,
          message: `Too many OTP requests. Please wait ${sendRl.resetInSeconds} seconds.`
        });
      }

      try {
        const { record: existing } = await getOtpSession(verificationKey);

        const now = Date.now();
        if (existing?.last_sent_at) {
          const lastSent = new Date(existing.last_sent_at).getTime();
          const diffSeconds = Math.floor((now - lastSent) / 1000);
          if (diffSeconds < 25) {
            return res.status(429).json({
              success: false,
              message: `Please wait ${25 - diffSeconds} seconds before requesting another OTP.`
            });
          }
        }

        const newOtp = generateSecureOtp();
        const expiresAt = new Date(now + 5 * 60 * 1000).toISOString();

        await saveOtpSession(verificationKey, {
          phone: verificationKey,
          otp_hash: hashOtp(verificationKey, newOtp),
          expires_at: expiresAt,
          verified: false,
          attempts: 0,
          last_sent_at: new Date(now).toISOString()
        });

        const deliveryResult = await sendEmailOtp(cleanEmail, newOtp);
        const isFallback = Boolean(deliveryResult.fallbackMode || deliveryResult.mode === "email_demo");
        const echoOtp = isFallback && isDevOtpEchoAllowed();

        return res.status(200).json({
          success: true,
          channel: "email",
          mode: deliveryResult.mode,
          fallbackMode: isFallback,
          ...(echoOtp ? { otp: newOtp } : {}),
          email: cleanEmail,
          message: isFallback
            ? `Verification code ready for ${cleanEmail}`
            : `Verification code sent to ${cleanEmail}`
        });
      } catch (err) {
        console.error("[Send Email OTP Error]:", err);
        return res.status(500).json({ success: false, message: err.message || "Failed to send Email OTP." });
      }
    }

    const rl = checkRateLimit(req, { windowMs: 60000, maxRequests: 15, keyPrefix: "auth_verify_otp" });
    if (!rl.allowed) {
      return res.status(429).json({
        success: false,
        message: `Too many verification attempts. Please wait ${rl.resetInSeconds} seconds.`
      });
    }

    const cleanOtp = String(otp || "").trim();
    if (!cleanOtp || cleanOtp.length !== 6) {
      return res.status(400).json({ success: false, message: "Please enter a valid 6-digit OTP code." });
    }

    try {
      const { record } = await getOtpSession(verificationKey);

      if (!record) {
        return res.status(400).json({
          success: false,
          message: "No active verification request found. Please request a new OTP."
        });
      }

      if (new Date(record.expires_at).getTime() < Date.now()) {
        return res.status(400).json({
          success: false,
          message: "This OTP code has expired. Please request a new code."
        });
      }

      if (record.attempts >= 5) {
        return res.status(429).json({
          success: false,
          message: "Too many failed attempts. Please request a new OTP code."
        });
      }

      if (!verifyOtpHash(verificationKey, cleanOtp, record.otp_hash)) {
        await updateOtpSession(verificationKey, { attempts: (record.attempts || 0) + 1 });
        return res.status(400).json({
          success: false,
          message: "Incorrect OTP code. Please check and try again."
        });
      }

      // Security: Block email-OTP / magic-link login for any staff/admin account present in admin_users
      let staffRow = null;
      try {
        const q = supabase.from("admin_users").select("id, email, role");
        const runner = typeof q.ilike === "function" ? q.ilike("email", cleanEmail) : q.eq("email", cleanEmail);
        const { data: sr } = await runner.maybeSingle();
        staffRow = sr || null;
      } catch {
        try {
          const { data: sr } = await supabase
            .from("admin_users")
            .select("id")
            .eq("email", cleanEmail)
            .maybeSingle();
          staffRow = sr || null;
        } catch {}
      }

      if (staffRow) {
        await deleteOtpSession(verificationKey);
        return res.status(403).json({
          success: false,
          code: "STAFF_OTP_LOGIN_FORBIDDEN",
          message: "Staff and administrator accounts cannot sign in via customer email OTP. Please use the Staff Login portal."
        });
      }

      await updateOtpSession(verificationKey, { verified: true });

      const optionalPhoneDigits = phone ? String(phone).replace(/\D/g, "").slice(-10) : "";
      const validOptionalPhone = /^[6-9]\d{9}$/.test(optionalPhoneDigits) ? optionalPhoneDigits : null;

      let existingProfile = await safeFindCustomerProfile({ email: cleanEmail, phone: validOptionalPhone });
      if (existingProfile && existingProfile.email && existingProfile.email.toLowerCase() !== cleanEmail) {
        existingProfile = null;
      }

      let authUser = await findAuthUserByEmail(
        cleanEmail,
        existingProfile?.auth_user_id || existingProfile?.id || null
      );

      if (!existingProfile && !authUser && action !== "complete-email-registration" && !name) {
        return res.status(200).json({
          success: true,
          requiresName: true,
          email: cleanEmail,
          message: "Email OTP verified! Please enter your name to complete signup."
        });
      }

      const customerName =
        (name && String(name).trim()) ||
        existingProfile?.name ||
        authUser?.user_metadata?.name ||
        cleanEmail.split("@")[0] ||
        "Customer";

      const deterministicEmailPassword = getDeterministicPassword(`email:${cleanEmail}`);
      let credentials = null;
      let magicLinkTokenHash = null;

      if (!authUser) {
        const { data: newUser, error: createErr } = await supabase.auth.admin.createUser({
          email: cleanEmail,
          password: deterministicEmailPassword,
          email_confirm: true,
          user_metadata: {
            name: customerName,
            email: cleanEmail,
            ...(validOptionalPhone ? { phone: validOptionalPhone } : {})
          }
        });
        if (createErr) throw createErr;
        authUser = newUser.user;
        credentials = { email: cleanEmail, token: deterministicEmailPassword };
      }

      magicLinkTokenHash = await safeGenerateMagicLinkHash(cleanEmail);

      if (!magicLinkTokenHash && !credentials && typeof supabase.auth?.admin?.updateUserById === "function") {
        await supabase.auth.admin.updateUserById(authUser.id, {
          password: deterministicEmailPassword,
          email_confirm: true,
          user_metadata: {
            ...authUser.user_metadata,
            name: customerName,
            email: cleanEmail
          }
        });
        credentials = { email: cleanEmail, token: deterministicEmailPassword };
      }

      const nowIso = new Date().toISOString();
      let savedProfile = null;
      if (existingProfile) {
        const updateData = {
          auth_user_id: authUser.id,
          name: customerName,
          email: cleanEmail,
          last_login_at: nowIso,
          auth_provider: "email_otp",
          updated_at: nowIso
        };
        if (validOptionalPhone && !existingProfile.phone) {
          const phoneConflict = await safeFindPhoneConflict(validOptionalPhone);
          if (!phoneConflict || phoneConflict.id === existingProfile.id || !phoneConflict.auth_user_id) {
            updateData.phone = validOptionalPhone;
          }
        }
        const { data: updated, error: updateErr } = await safeUpdateCustomerProfile(existingProfile.id, updateData);
        if (updateErr) console.error("[Customer Email Profile Update Error]:", updateErr);
        savedProfile = updated || { ...existingProfile, ...updateData };
      } else {
        const insertData = {
          id: authUser.id,
          auth_user_id: authUser.id,
          name: customerName,
          phone: validOptionalPhone || null,
          email: cleanEmail,
          phone_verified: false,
          last_login_at: nowIso,
          auth_provider: "email_otp",
          addresses: [],
          created_at: nowIso,
          updated_at: nowIso
        };
        const { data: inserted, error: insertErr } = await safeInsertCustomerProfile(insertData);
        if (insertErr) console.error("[Customer Email Profile Insert Error]:", insertErr);
        savedProfile = inserted || insertData;
      }

      await deleteOtpSession(verificationKey);

      return res.status(200).json({
        success: true,
        isNewUser: !existingProfile,
        profile: savedProfile || existingProfile || null,
        magicLinkTokenHash,
        credentials,
        message: existingProfile ? `Welcome back, ${customerName}!` : `Welcome to LIMRA, ${customerName}!`
      });
    } catch (err) {
      console.error("[Verify Email OTP Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to verify email OTP." });
    }
  }

  // Clean and validate Indian 10-digit mobile number for all Phone Auth actions
  const cleanPhone = phone ? String(phone).replace(/\D/g, "").slice(-10) : "";
  if (!cleanPhone || cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a valid 10-digit Indian mobile number."
    });
  }

  // ─────────────────────────────────────────────────────────────
  // ACTION C: SMART PHONE AUTH — MOBILE NUMBER + PASSWORD REGISTER / LOGIN
  // ─────────────────────────────────────────────────────────────
  if (action === "phone-password-register" || action === "phone-password-login") {
    const rl = checkRateLimit(req, { windowMs: 60000, maxRequests: 15, keyPrefix: "auth_phone_password" });
    if (!rl.allowed) {
      return res.status(429).json({
        success: false,
        message: `Too many authentication attempts. Please wait ${rl.resetInSeconds} seconds.`
      });
    }

    const cleanPassword = typeof password === "string" ? password.trim() : "";
    if (cleanPassword.length < 6 || cleanPassword.length > 128) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PASSWORD",
        message: "Password must be at least 6 characters long."
      });
    }

    const mockEmail = `${cleanPhone}@limraresturent.in`;
    const nowIso = new Date().toISOString();

    try {
      const existingProfile = await safeFindCustomerProfile({ phone: cleanPhone });
      let authUser = await findAuthUserByEmail(
        mockEmail,
        existingProfile?.auth_user_id || existingProfile?.id || null
      );

      if (action === "phone-password-register") {
        if (authUser && authUser.user_metadata?.has_custom_password === true) {
          return res.status(409).json({
            success: false,
            code: "ACCOUNT_EXISTS",
            message: "An account with this mobile number already exists. Please log in with your password or OTP."
          });
        }

        const customerName =
          (name && String(name).trim()) ||
          existingProfile?.name ||
          authUser?.user_metadata?.name ||
          `Guest ${cleanPhone.slice(-4)}`;

        if (!authUser) {
          const { data: newUser, error: createErr } = await supabase.auth.admin.createUser({
            email: mockEmail,
            password: cleanPassword,
            email_confirm: true,
            user_metadata: {
              name: customerName,
              phone: cleanPhone,
              has_custom_password: true
            }
          });
          if (createErr) throw createErr;
          authUser = newUser.user;
        } else {
          // Security: Never allow unauthenticated password overwrite of an existing OTP-registered account.
          // Caller must either hold an authenticated session for this user OR supply a valid 6-digit OTP.
          let verifiedOwnership = false;
          try {
            const callerAuth = await authenticateUser(req);
            if (callerAuth?.user?.id && String(callerAuth.user.id) === String(authUser.id)) {
              verifiedOwnership = true;
            }
          } catch {}

          if (!verifiedOwnership && otp) {
            const cleanUpgradeOtp = String(otp).trim();
            if (/^\d{6}$/.test(cleanUpgradeOtp)) {
              const { record: otpRec } = await getOtpSession(cleanPhone);
              if (
                otpRec &&
                new Date(otpRec.expires_at).getTime() >= Date.now() &&
                (otpRec.attempts || 0) < 5 &&
                verifyOtpHash(cleanPhone, cleanUpgradeOtp, otpRec.otp_hash)
              ) {
                verifiedOwnership = true;
                await deleteOtpSession(cleanPhone);
              }
            }
          }

          if (!verifiedOwnership) {
            return res.status(403).json({
              success: false,
              code: "VERIFICATION_REQUIRED",
              message:
                "An account with this mobile number already exists. Please verify ownership via OTP or sign in first before setting a password."
            });
          }

          const { error: updErr } = await supabase.auth.admin.updateUserById(authUser.id, {
            password: cleanPassword,
            email_confirm: true,
            user_metadata: {
              ...(authUser.user_metadata || {}),
              name: customerName,
              phone: cleanPhone,
              has_custom_password: true
            }
          });
          if (updErr) throw updErr;
        }

        const cleanOptionalEmail =
          email && !String(email).toLowerCase().endsWith("@limraresturent.in")
            ? String(email).trim().toLowerCase()
            : null;

        let savedProfile = null;
        if (existingProfile) {
          const updateData = {
            auth_user_id: authUser.id,
            name: customerName,
            last_login_at: nowIso,
            auth_provider: "phone_password",
            updated_at: nowIso,
            ...(cleanOptionalEmail ? { email: cleanOptionalEmail } : {})
          };
          const { data: updated } = await safeUpdateCustomerProfile(existingProfile.id, updateData);
          savedProfile = updated || { ...existingProfile, ...updateData };
        } else {
          const insertData = {
            id: authUser.id,
            auth_user_id: authUser.id,
            name: customerName,
            phone: cleanPhone,
            email: cleanOptionalEmail,
            phone_verified: false,
            last_login_at: nowIso,
            auth_provider: "phone_password",
            addresses: [],
            created_at: nowIso,
            updated_at: nowIso
          };
          const { data: inserted } = await safeInsertCustomerProfile(insertData);
          savedProfile = inserted || insertData;
        }

        const magicLinkTokenHash = await safeGenerateMagicLinkHash(mockEmail);

        return res.status(200).json({
          success: true,
          isNewUser: !existingProfile,
          profile: savedProfile,
          credentials: { email: mockEmail, token: cleanPassword },
          magicLinkTokenHash,
          message: `Welcome to LIMRA, ${customerName}!`
        });
      }

      // action === "phone-password-login"
      if (!authUser) {
        return res.status(404).json({
          success: false,
          code: "ACCOUNT_NOT_FOUND",
          message: "No account found for this mobile number. Please sign up or log in with OTP."
        });
      }

      const { data: signInData, error: signInErr } = await verifyPasswordWithAuth(mockEmail, cleanPassword);
      if (signInErr || !signInData?.user) {
        return res.status(401).json({
          success: false,
          code: "INVALID_CREDENTIALS",
          message: "Incorrect mobile number or password. Please try again or use 6-digit OTP."
        });
      }

      const customerName =
        existingProfile?.name ||
        authUser.user_metadata?.name ||
        `Guest ${cleanPhone.slice(-4)}`;

      let savedProfile = existingProfile;
      if (existingProfile) {
        const updateData = {
          auth_user_id: authUser.id,
          name: customerName,
          last_login_at: nowIso,
          auth_provider: existingProfile.auth_provider || "phone_password",
          updated_at: nowIso
        };
        const { data: updated } = await safeUpdateCustomerProfile(existingProfile.id, updateData);
        savedProfile = updated || { ...existingProfile, ...updateData };
      } else {
        const insertData = {
          id: authUser.id,
          auth_user_id: authUser.id,
          name: customerName,
          phone: cleanPhone,
          email: null,
          phone_verified: false,
          last_login_at: nowIso,
          auth_provider: "phone_password",
          addresses: [],
          created_at: nowIso,
          updated_at: nowIso
        };
        const { data: inserted } = await safeInsertCustomerProfile(insertData);
        savedProfile = inserted || insertData;
      }

      const magicLinkTokenHash = await safeGenerateMagicLinkHash(mockEmail);

      return res.status(200).json({
        success: true,
        isNewUser: false,
        profile: savedProfile,
        credentials: { email: mockEmail, token: cleanPassword },
        magicLinkTokenHash,
        message: `Welcome back, ${customerName}!`
      });
    } catch (err) {
      console.error(`[${action} Error]:`, err);
      return res.status(500).json({ success: false, message: err.message || "Authentication failed." });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // ACTION 1: SEND OTP (WhatsApp / SMS with non-gateway fallback)
  // ─────────────────────────────────────────────────────────────
  if (action === "send-otp" || action === "resend-otp") {
    const sendRl = checkRateLimit(req, { windowMs: 60000, maxRequests: 10, keyPrefix: "auth_send_phone_otp" });
    if (!sendRl.allowed) {
      return res.status(429).json({
        success: false,
        message: `Too many OTP requests. Please wait ${sendRl.resetInSeconds} seconds.`
      });
    }

    try {
      const { record: existing } = await getOtpSession(cleanPhone);

      const now = Date.now();
      if (existing?.last_sent_at) {
        const lastSent = new Date(existing.last_sent_at).getTime();
        const diffSeconds = Math.floor((now - lastSent) / 1000);
        if (diffSeconds < 25) {
          return res.status(429).json({
            success: false,
            message: `Please wait ${25 - diffSeconds} seconds before requesting another OTP.`
          });
        }
      }

      const newOtp = generateSecureOtp();
      const expiresAt = new Date(now + 5 * 60 * 1000).toISOString();

      await saveOtpSession(cleanPhone, {
        phone: cleanPhone,
        otp_hash: hashOtp(cleanPhone, newOtp),
        expires_at: expiresAt,
        verified: false,
        attempts: 0,
        last_sent_at: new Date(now).toISOString()
      });

      const deliveryResult =
        channel === "sms"
          ? await sendSmsOtp(cleanPhone, newOtp)
          : await sendWhatsAppOtp(cleanPhone, newOtp);

      const isFallback = Boolean(
        deliveryResult.fallbackMode || deliveryResult.mode === "demo" || deliveryResult.mode === "whatsapp"
      );
      const echoOtp = isFallback && isDevOtpEchoAllowed();
      const channelLabel = channel === "sms" ? "SMS" : "WhatsApp";

      return res.status(200).json({
        success: true,
        channel: channel || "whatsapp",
        mode: deliveryResult.mode,
        fallbackMode: isFallback,
        ...(echoOtp ? { otp: newOtp, waLink: deliveryResult.waLink } : {}),
        message:
          deliveryResult.mode === "whatsapp_cloud_api"
            ? `WhatsApp OTP sent to +91 ${cleanPhone}`
            : deliveryResult.mode === "fast2sms" || deliveryResult.mode === "twilio"
              ? `SMS OTP sent to +91 ${cleanPhone}`
              : `${channelLabel} OTP ready for +91 ${cleanPhone}`,
        phone: cleanPhone
      });
    } catch (err) {
      console.error("[Send OTP Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to send OTP." });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // ACTION 2: VERIFY OTP / COMPLETE REGISTRATION
  // ─────────────────────────────────────────────────────────────
  if (action === "verify-otp" || action === "complete-registration") {
    const rl = checkRateLimit(req, { windowMs: 60000, maxRequests: 15, keyPrefix: "auth_verify_otp" });
    if (!rl.allowed) {
      return res.status(429).json({
        success: false,
        message: `Too many verification attempts. Please wait ${rl.resetInSeconds} seconds.`
      });
    }

    const cleanOtp = String(otp || "").trim();
    if (!cleanOtp || cleanOtp.length !== 6) {
      return res.status(400).json({ success: false, message: "Please enter a valid 6-digit OTP code." });
    }

    try {
      const { record } = await getOtpSession(cleanPhone);

      if (!record) {
        return res.status(400).json({
          success: false,
          message: "No active verification request found. Please request a new OTP."
        });
      }

      if (new Date(record.expires_at).getTime() < Date.now()) {
        return res.status(400).json({
          success: false,
          message: "This OTP code has expired. Please request a new code."
        });
      }

      if (record.attempts >= 5) {
        return res.status(429).json({
          success: false,
          message: "Too many failed attempts. Please request a new OTP code."
        });
      }

      if (!verifyOtpHash(cleanPhone, cleanOtp, record.otp_hash)) {
        await updateOtpSession(cleanPhone, { attempts: (record.attempts || 0) + 1 });
        return res.status(400).json({
          success: false,
          message: "Incorrect OTP code. Please check and try again."
        });
      }

      await updateOtpSession(cleanPhone, { verified: true });

      const existingProfile = await safeFindCustomerProfile({ phone: cleanPhone });

      const mockEmail = `${cleanPhone}@limraresturent.in`;
      const deterministicPassword = getDeterministicPassword(cleanPhone);

      let authUser = await findAuthUserByEmail(
        mockEmail,
        existingProfile?.auth_user_id || existingProfile?.id || null
      );

      if (!existingProfile && !authUser && action !== "complete-registration" && !name) {
        return res.status(200).json({
          success: true,
          requiresName: true,
          phone: cleanPhone,
          message: "OTP verified! Please enter your name to complete signup."
        });
      }

      const customerName =
        (name && String(name).trim()) ||
        existingProfile?.name ||
        authUser?.user_metadata?.name ||
        "Customer";

      if (!authUser) {
        const { data: newUser, error: createErr } = await supabase.auth.admin.createUser({
          email: mockEmail,
          password: deterministicPassword,
          email_confirm: true,
          user_metadata: {
            name: customerName,
            phone: cleanPhone
          }
        });
        if (createErr) {
          console.error("[Create Auth User Error]:", createErr);
          throw createErr;
        }
        authUser = newUser.user;
      } else {
        await supabase.auth.admin.updateUserById(authUser.id, {
          password: deterministicPassword,
          email_confirm: true,
          user_metadata: {
            ...(authUser.user_metadata || {}),
            name: customerName,
            phone: cleanPhone
          }
        });
      }

      const magicLinkTokenHash = await safeGenerateMagicLinkHash(mockEmail);

      const nowIso = new Date().toISOString();
      const authProvider = channel === "sms" ? "sms_otp" : "whatsapp_otp";
      let savedProfile = null;
      if (existingProfile) {
        const updateData = {
          auth_user_id: authUser.id,
          name: customerName,
          phone_verified: true,
          last_login_at: nowIso,
          auth_provider: authProvider,
          updated_at: nowIso
        };
        if (email && !String(email).endsWith("@limraresturent.in")) {
          updateData.email = String(email).trim().toLowerCase();
        }
        const { data: updated, error: updateErr } = await safeUpdateCustomerProfile(existingProfile.id, updateData);
        if (updateErr) console.error("[Customer Profile Update Error]:", updateErr);
        savedProfile = updated || { ...existingProfile, ...updateData };
      } else {
        const insertData = {
          id: authUser.id,
          auth_user_id: authUser.id,
          name: customerName,
          phone: cleanPhone,
          email: email && !String(email).endsWith("@limraresturent.in") ? String(email).trim().toLowerCase() : null,
          phone_verified: true,
          last_login_at: nowIso,
          auth_provider: authProvider,
          addresses: [],
          created_at: nowIso,
          updated_at: nowIso
        };
        const { data: inserted, error: insertErr } = await safeInsertCustomerProfile(insertData);
        if (insertErr) console.error("[Customer Profile Insert Error]:", insertErr);
        savedProfile = inserted || insertData;
      }

      await deleteOtpSession(cleanPhone);

      return res.status(200).json({
        success: true,
        isNewUser: !existingProfile,
        profile: savedProfile || existingProfile || null,
        magicLinkTokenHash,
        credentials: {
          email: mockEmail,
          token: deterministicPassword
        },
        message: existingProfile ? `Welcome back, ${customerName}!` : `Welcome to LIMRA, ${customerName}!`
      });
    } catch (err) {
      console.error("[Verify OTP Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to verify OTP." });
    }
  }

  return res.status(400).json({ success: false, message: `Unknown action '${action}'.` });
}
