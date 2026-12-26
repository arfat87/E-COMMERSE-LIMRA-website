/**
 * /api/auth — Phone/Email OTP (HMAC-SHA256 hashed, rate-limited, no prod echo,
 * 403 STAFF_OTP_LOGIN_FORBIDDEN for staff), Phone-Password Auth & Session Sync
 */

import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { authenticateRequest } from "../lib/auth.js";
import { checkRateLimitDistributed } from "../lib/rate-limit.js";
import { jsonError } from "../lib/responses.js";
import {
  IS_TEST_MODE,
  isMissingSchemaError,
  supabase,
  SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_KEY,
  SUPABASE_URL,
} from "../lib/supabase.js";

function isDevOtpEchoAllowed(): boolean {
  return (
    process.env["NODE_ENV"] === "development" &&
    process.env["ALLOW_DEV_OTP_ECHO"] === "true"
  );
}

function getAuthSecretKey(): string {
  const secret = process.env["PHONE_AUTH_SECRET"] || SUPABASE_SERVICE_KEY;
  if (secret && String(secret).trim()) return String(secret).trim();
  if (process.env["NODE_ENV"] === "test" || IS_TEST_MODE) {
    return "limra-test-only-ephemeral-auth-secret";
  }
  throw new Error(
    "Server misconfiguration: SUPABASE_SERVICE_ROLE_KEY or PHONE_AUTH_SECRET must be set."
  );
}

function generateSecureOtp(): string {
  return String(randomInt(100000, 1000000));
}

function hashOtp(key: string, otp: string): string {
  return createHmac("sha256", getAuthSecretKey())
    .update(`limra-otp:${String(key || "").trim().toLowerCase()}:${String(otp || "").trim()}`)
    .digest("hex");
}

function verifyOtpHash(key: string, otp: string, storedHash: unknown): boolean {
  if (!storedHash || typeof storedHash !== "string") return false;
  const expected = hashOtp(key, otp);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(storedHash, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function getDeterministicPassword(phoneOrKey: string): string {
  const hash = createHmac("sha256", getAuthSecretKey())
    .update(`phone-auth:${phoneOrKey}`)
    .digest("hex");
  return `LimraAuth9#${hash.slice(0, 20)}`;
}

interface OtpRecord {
  phone: string;
  otp_hash: string;
  expires_at: string;
  verified: boolean;
  attempts: number;
  last_sent_at: string;
}

const inMemoryOtpStore = new Map<string, OtpRecord>();

async function getOtpSession(key: string): Promise<{ record: OtpRecord | null; source: string }> {
  try {
    const { data, error } = await supabase
      .from("phone_verifications")
      .select("*")
      .eq("phone", key)
      .maybeSingle();
    if (!error && data) return { record: data as OtpRecord, source: "db" };
  } catch {
    // Fallback
  }
  const mem = inMemoryOtpStore.get(key) || null;
  return { record: mem, source: mem ? "memory" : "none" };
}

async function saveOtpSession(key: string, record: OtpRecord): Promise<void> {
  try {
    const { error } = await supabase
      .from("phone_verifications")
      .upsert(record, { onConflict: "phone" });
    if (!error) {
      inMemoryOtpStore.delete(key);
      return;
    }
  } catch {
    // Fallback
  }
  inMemoryOtpStore.set(key, { ...record });
}

async function updateOtpSession(key: string, patch: Partial<OtpRecord>): Promise<void> {
  const existing = inMemoryOtpStore.get(key);
  if (existing) {
    inMemoryOtpStore.set(key, { ...existing, ...patch });
  }
  try {
    await supabase.from("phone_verifications").update(patch).eq("phone", key);
  } catch {
    // Ignore
  }
}

async function deleteOtpSession(key: string): Promise<void> {
  inMemoryOtpStore.delete(key);
  try {
    await supabase.from("phone_verifications").delete().eq("phone", key);
  } catch {
    // Ignore
  }
}

async function safeFindCustomerProfile(opts: {
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
}): Promise<Record<string, unknown> | null> {
  if (opts.userId || opts.email) {
    try {
      const filters: string[] = [];
      if (opts.userId) {
        filters.push(`auth_user_id.eq.${opts.userId}`);
        filters.push(`id.eq.${opts.userId}`);
      }
      if (opts.email) filters.push(`email.eq.${opts.email}`);
      const { data: matchedRows, error } = await supabase
        .from("customer_profiles")
        .select("*")
        .or(filters.join(","))
        .limit(1);
      if (!error && Array.isArray(matchedRows) && matchedRows.length > 0) {
        return matchedRows[0] as Record<string, unknown>;
      }
    } catch {
      // Fallback
    }
  }
  if (opts.email) {
    try {
      const { data } = await supabase
        .from("customer_profiles")
        .select("*")
        .eq("email", opts.email)
        .limit(1);
      if (Array.isArray(data) && data.length > 0) return data[0] as Record<string, unknown>;
    } catch {
      // Ignore
    }
  }
  if (opts.phone) {
    try {
      const { data } = await supabase
        .from("customer_profiles")
        .select("*")
        .eq("phone", opts.phone);
      if (Array.isArray(data) && data.length > 0 && data[0]) {
        const match = data[0] as Record<string, unknown>;
        if (!opts.userId || !match["auth_user_id"] || match["auth_user_id"] === opts.userId) {
          return match;
        }
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

const OPTIONAL_PROFILE_COLUMNS = [
  "auth_user_id",
  "last_login_at",
  "auth_provider",
  "default_address_id",
  "privacy_prefs",
  "addresses",
];

async function safeUpdateCustomerProfile(profileId: unknown, updateData: Record<string, unknown>) {
  const payload = { ...updateData };
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await supabase
      .from("customer_profiles")
      .update(payload)
      .eq("id", profileId)
      .select()
      .maybeSingle();
    if (!error) return { data, error: null };
    if (!isMissingSchemaError(error)) return { data: null, error };
    let stripped = false;
    for (const col of OPTIONAL_PROFILE_COLUMNS) {
      if (col in payload) {
        delete payload[col];
        stripped = true;
      }
    }
    if (!stripped) return { data: null, error };
  }
  return { data: null, error: null };
}

async function safeInsertCustomerProfile(insertData: Record<string, unknown>) {
  const payload = { ...insertData };
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await supabase
      .from("customer_profiles")
      .insert(payload)
      .select()
      .maybeSingle();
    if (!error) return { data, error: null };
    if (error.code === "23505" && payload["id"]) {
      const { id, created_at: _c, ...updatePatch } = payload;
      return safeUpdateCustomerProfile(id, updatePatch);
    }
    if (!isMissingSchemaError(error)) return { data: null, error };
    let stripped = false;
    for (const col of OPTIONAL_PROFILE_COLUMNS) {
      if (col in payload) {
        delete payload[col];
        stripped = true;
      }
    }
    if (!stripped) return { data: null, error };
  }
  return { data: null, error: null };
}

async function safeGenerateMagicLinkHash(email: string): Promise<string | null> {
  if (typeof supabase.auth?.admin?.generateLink !== "function") return null;
  try {
    const { data } = await supabase.auth.admin.generateLink({ type: "magiclink", email });
    return (data?.properties?.hashed_token as string) || null;
  } catch {
    return null;
  }
}

async function findAuthUserByEmail(email: string, profileId: unknown = null) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const tryGetById = async (uid: unknown) => {
    if (!uid || typeof supabase.auth?.admin?.getUserById !== "function") return null;
    try {
      const { data } = await supabase.auth.admin.getUserById(String(uid));
      if (data?.user) return data.user;
    } catch {
      // Ignore
    }
    return null;
  };

  if (profileId) {
    const direct = await tryGetById(profileId);
    if (direct) return direct;
  }

  if (cleanEmail) {
    const isSyntheticPhone = cleanEmail.endsWith("@limraresturent.in");
    const derivedPhone = isSyntheticPhone
      ? (cleanEmail.split("@")[0] || "").replace(/\D/g, "").slice(-10)
      : null;
    const indexedProfile = await safeFindCustomerProfile({
      email: isSyntheticPhone ? null : cleanEmail,
      phone: derivedPhone,
    });
    const candidateId = indexedProfile?.["auth_user_id"] || indexedProfile?.["id"] || null;
    if (candidateId && candidateId !== profileId) {
      const byProfile = await tryGetById(candidateId);
      if (byProfile) return byProfile;
    }
  }

  if (typeof supabase.auth?.admin?.listUsers !== "function") return null;
  try {
    const { data: usersData, error } = await supabase.auth.admin.listUsers({
      page: 1,
      perPage: 100,
    });
    if (!error && Array.isArray(usersData?.users)) {
      const match = usersData.users.find(
        (u: { email?: string }) => String(u.email || "").toLowerCase() === cleanEmail
      );
      if (match) return match;
    }
  } catch {
    // Ignore
  }
  return null;
}

async function verifyPasswordWithAuth(email: string, password: string) {
  if (IS_TEST_MODE && typeof supabase.auth?.signInWithPassword === "function") {
    return supabase.auth.signInWithPassword({ email, password });
  }
  const targetUrl = SUPABASE_URL || "https://localhost.invalid";
  const targetKey = SUPABASE_ANON_KEY || SUPABASE_SERVICE_KEY || "unconfigured";
  const ephemeralClient = createClient(targetUrl, targetKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return ephemeralClient.auth.signInWithPassword({ email, password });
}

async function sendEmailOtp(email: string, otp: string) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const apiKey = String(process.env["RESEND_API_KEY"] || "").trim();
  if (apiKey) {
    try {
      const fromAddress =
        process.env["RESEND_FROM_EMAIL"] || "LIMRA Restaurant <onboarding@resend.dev>";
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [cleanEmail],
          subject: `${otp} is your LIMRA Restaurant login OTP`,
          html: `<p>Your LIMRA verification OTP is <strong>${otp}</strong> (valid for 5 minutes).</p>`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return { success: true, mode: "resend", fallbackMode: false };
    } catch {
      // Fallback
    }
  }
  return { success: true, mode: "email_demo", fallbackMode: true };
}

async function sendPhoneOtp(phone: string, otp: string, channel: string) {
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);
  if (channel === "sms" && process.env["FAST2SMS_API_KEY"]) {
    try {
      const response = await fetch("https://www.fast2sms.com/dev/bulkV2", {
        method: "POST",
        headers: {
          authorization: process.env["FAST2SMS_API_KEY"],
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          route: "otp",
          variables_values: otp,
          numbers: cleanPhone,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (response.ok) return { success: true, mode: "fast2sms", fallbackMode: false };
    } catch {
      // Fallback
    }
  }
  if (
    channel !== "sms" &&
    process.env["WHATSAPP_ACCESS_TOKEN"] &&
    process.env["WHATSAPP_PHONE_ID"]
  ) {
    try {
      const res = await fetch(
        `https://graph.facebook.com/v19.0/${process.env["WHATSAPP_PHONE_ID"]}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${process.env["WHATSAPP_ACCESS_TOKEN"]}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: `91${cleanPhone}`,
            type: "template",
            template: {
              name: process.env["WHATSAPP_OTP_TEMPLATE"] || "limra_login_otp",
              language: { code: "en_US" },
              components: [{ type: "body", parameters: [{ type: "text", text: otp }] }],
            },
          }),
          signal: AbortSignal.timeout(8000),
        }
      );
      const data = (await res.json()) as { messages?: unknown[] };
      if (data.messages && data.messages.length > 0) {
        return { success: true, mode: "whatsapp_cloud_api", fallbackMode: false };
      }
    } catch {
      // Fallback
    }
  }
  return {
    success: true,
    mode: channel === "sms" ? "demo" : "whatsapp",
    fallbackMode: true,
  };
}

function normalizeAuthAction(rawAction: unknown): string {
  const s = String(rawAction || "").trim().toLowerCase();
  if (s === "send_otp") return "send-otp";
  if (s === "verify_otp") return "verify-otp";
  if (s === "send_email_otp") return "send-email-otp";
  if (s === "verify_email_otp") return "verify-email-otp";
  if (s === "sync_session") return "sync-session";
  return s;
}

async function checkIsStaffPhone(cleanPhone10: string): Promise<Record<string, unknown> | null> {
  if (!cleanPhone10 || !/^\d{10}$/.test(cleanPhone10)) return null;
  const candidates = [cleanPhone10, `91${cleanPhone10}`, `+91${cleanPhone10}`];
  try {
    const q = supabase.from("admin_users").select("id, phone, role");
    if (typeof q.in === "function") {
      const { data: rows, error } = await q.in("phone", candidates).limit(1);
      if (!error && Array.isArray(rows) && rows.length > 0 && rows[0]) {
        return rows[0] as Record<string, unknown>;
      }
    }
  } catch {
    // Fallback below
  }
  try {
    const { data: allStaff, error } = await supabase
      .from("admin_users")
      .select("id, phone, role")
      .limit(200);
    if (!error && Array.isArray(allStaff)) {
      const match = (allStaff as Array<Record<string, unknown>>).find((row) => {
        const digits = String(row["phone"] || "").replace(/\D/g, "").slice(-10);
        return digits.length === 10 && digits === cleanPhone10;
      });
      if (match) return match;
    }
  } catch {
    // Ignore
  }
  return null;
}

const app = createRouter();

const authRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Auth"],
  summary: "Customer OTP, Phone+Password Auth & Session Sync (blocks staff OTP login)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Auth action succeeded", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(authRoute, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = normalizeAuthAction(body["action"]);
  const phone = body["phone"] ? String(body["phone"]) : "";
  const otp = body["otp"] ? String(body["otp"]) : "";
  const name = body["name"] ? String(body["name"]) : "";
  const email = body["email"] ? String(body["email"]) : "";
  const password = body["password"] ? String(body["password"]) : "";
  const channel = String(body["channel"] || "whatsapp");

  // 1. sync-session
  if (action === "sync-session") {
    const auth = await authenticateRequest(c);
    if (!auth.user) {
      return jsonError(c, {
        status: 401,
        code: "UNAUTHORIZED",
        message: auth.error || "Authentication required.",
      });
    }

    const userId = auth.user.id;
    const rawEmail = String(auth.user.email || "").trim().toLowerCase();
    const isSyntheticPhoneEmail = rawEmail.endsWith("@limraresturent.in");
    const bodyEmail =
      email && !email.toLowerCase().endsWith("@limraresturent.in")
        ? email.trim().toLowerCase()
        : null;
    const cleanEmail = !isSyntheticPhoneEmail && rawEmail ? rawEmail : bodyEmail;
    const rawDerivedPhone = isSyntheticPhoneEmail
      ? rawEmail.split("@")[0] || ""
      : String(auth.user.user_metadata?.["phone"] || phone || "");
    const cleanSessionPhone = rawDerivedPhone.replace(/\D/g, "").slice(-10);
    const validPhone = /^[6-9]\d{9}$/.test(cleanSessionPhone) ? cleanSessionPhone : null;
    const provider = String(
      auth.user.app_metadata?.["provider"] || (isSyntheticPhoneEmail ? "phone_otp" : "email")
    ).toLowerCase();
    const nowIso = new Date().toISOString();

    const existingProfile = await safeFindCustomerProfile({
      userId,
      email: cleanEmail,
      phone: validPhone,
    });
    const resolvedName =
      name.trim() ||
      (existingProfile?.["name"] as string) ||
      String(auth.user.user_metadata?.["full_name"] || auth.user.user_metadata?.["name"] || "") ||
      (cleanEmail ? cleanEmail.split("@")[0] : "Customer");

    if (existingProfile) {
      const updateData: Record<string, unknown> = {
        auth_user_id: userId,
        name: resolvedName,
        last_login_at: nowIso,
        auth_provider: provider,
        updated_at: nowIso,
      };
      if (cleanEmail && !existingProfile["email"]) updateData["email"] = cleanEmail;
      else if (bodyEmail) updateData["email"] = bodyEmail;

      const { data: updated } = await safeUpdateCustomerProfile(existingProfile["id"], updateData);
      return c.json(
        { success: true, profile: updated || { ...existingProfile, ...updateData } },
        200
      );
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
      updated_at: nowIso,
    };
    const { data: inserted } = await safeInsertCustomerProfile(insertPayload);
    return c.json({ success: true, profile: inserted || insertPayload }, 200);
  }

  // 2. Email OTP Flow
  if (
    action === "send-email-otp" ||
    action === "resend-email-otp" ||
    action === "verify-email-otp" ||
    action === "complete-email-registration"
  ) {
    const cleanEmail = email.trim().toLowerCase();
    if (
      !cleanEmail ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
      cleanEmail.endsWith("@limraresturent.in")
    ) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_EMAIL",
        message: "Please enter a valid email address.",
      });
    }
    const verificationKey = `email:${cleanEmail}`;

    // Check if staff email before sending or verifying OTP
    const checkIsStaffEmail = async () => {
      try {
        const q = supabase.from("admin_users").select("id, email, role");
        const runner =
          typeof q.ilike === "function" ? q.ilike("email", cleanEmail) : q.eq("email", cleanEmail);
        const { data: sr } = await runner.maybeSingle();
        return sr || null;
      } catch {
        return null;
      }
    };

    if (action === "send-email-otp" || action === "resend-email-otp") {
      const sendRl = await checkRateLimitDistributed(c, {
        windowMs: 60000,
        maxRequests: 10,
        keyPrefix: "auth_send_email_otp",
      });
      if (!sendRl.allowed) {
        return jsonError(c, {
          status: 429,
          code: "RATE_LIMIT_EXCEEDED",
          message: `Too many OTP requests. Please wait ${sendRl.resetInSeconds} seconds.`,
        });
      }

      if (await checkIsStaffEmail()) {
        return jsonError(c, {
          status: 403,
          code: "STAFF_OTP_LOGIN_FORBIDDEN",
          message:
            "Staff and administrator accounts cannot sign in via customer email OTP. Please use the Staff Login portal.",
        });
      }

      const { record: existing } = await getOtpSession(verificationKey);
      const now = Date.now();
      if (existing?.last_sent_at) {
        const diffSeconds = Math.floor((now - new Date(existing.last_sent_at).getTime()) / 1000);
        if (diffSeconds < 25) {
          return jsonError(c, {
            status: 429,
            code: "OTP_COOLDOWN",
            message: `Please wait ${25 - diffSeconds} seconds before requesting another OTP.`,
          });
        }
      }

      const newOtp = generateSecureOtp();
      await saveOtpSession(verificationKey, {
        phone: verificationKey,
        otp_hash: hashOtp(verificationKey, newOtp),
        expires_at: new Date(now + 5 * 60 * 1000).toISOString(),
        verified: false,
        attempts: 0,
        last_sent_at: new Date(now).toISOString(),
      });

      const deliveryResult = await sendEmailOtp(cleanEmail, newOtp);
      const isFallback = Boolean(deliveryResult.fallbackMode || deliveryResult.mode === "email_demo");
      const echoOtp = isFallback && isDevOtpEchoAllowed();

      return c.json(
        {
          success: true,
          channel: "email",
          mode: deliveryResult.mode,
          fallbackMode: isFallback,
          ...(echoOtp ? { otp: newOtp } : {}),
          email: cleanEmail,
          message: isFallback
            ? `Verification code ready for ${cleanEmail}`
            : `Verification code sent to ${cleanEmail}`,
        },
        200
      );
    }

    const rl = await checkRateLimitDistributed(c, {
      windowMs: 60000,
      maxRequests: 15,
      keyPrefix: "auth_verify_otp",
    });
    if (!rl.allowed) {
      return jsonError(c, {
        status: 429,
        code: "RATE_LIMIT_EXCEEDED",
        message: `Too many verification attempts. Please wait ${rl.resetInSeconds} seconds.`,
      });
    }

    const cleanOtp = otp.trim();
    if (!cleanOtp || cleanOtp.length !== 6) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_OTP",
        message: "Please enter a valid 6-digit OTP code.",
      });
    }

    const { record } = await getOtpSession(verificationKey);
    if (!record) {
      return jsonError(c, {
        status: 400,
        code: "OTP_NOT_FOUND",
        message: "No active verification request found. Please request a new OTP.",
      });
    }
    if (new Date(record.expires_at).getTime() < Date.now()) {
      return jsonError(c, {
        status: 400,
        code: "OTP_EXPIRED",
        message: "This OTP code has expired. Please request a new code.",
      });
    }
    if (record.attempts >= 5) {
      return jsonError(c, {
        status: 429,
        code: "OTP_ATTEMPTS_EXCEEDED",
        message: "Too many failed attempts. Please request a new OTP code.",
      });
    }
    if (!verifyOtpHash(verificationKey, cleanOtp, record.otp_hash)) {
      await updateOtpSession(verificationKey, { attempts: (record.attempts || 0) + 1 });
      return jsonError(c, {
        status: 400,
        code: "INCORRECT_OTP",
        message: "Incorrect OTP code. Please check and try again.",
      });
    }

    if (await checkIsStaffEmail()) {
      await deleteOtpSession(verificationKey);
      return jsonError(c, {
        status: 403,
        code: "STAFF_OTP_LOGIN_FORBIDDEN",
        message:
          "Staff and administrator accounts cannot sign in via customer email OTP. Please use the Staff Login portal.",
      });
    }

    await updateOtpSession(verificationKey, { verified: true });

    const optionalPhoneDigits = phone.replace(/\D/g, "").slice(-10);
    const validOptionalPhone = /^[6-9]\d{9}$/.test(optionalPhoneDigits) ? optionalPhoneDigits : null;

    let existingProfile = await safeFindCustomerProfile({
      email: cleanEmail,
      phone: validOptionalPhone,
    });
    if (
      existingProfile &&
      existingProfile["email"] &&
      String(existingProfile["email"]).toLowerCase() !== cleanEmail
    ) {
      existingProfile = null;
    }

    let authUser = await findAuthUserByEmail(
      cleanEmail,
      existingProfile?.["auth_user_id"] || existingProfile?.["id"] || null
    );

    if (!existingProfile && !authUser && action !== "complete-email-registration" && !name) {
      return c.json(
        {
          success: true,
          requiresName: true,
          email: cleanEmail,
          message: "Email OTP verified! Please enter your name to complete signup.",
        },
        200
      );
    }

    const customerName =
      name.trim() ||
      (existingProfile?.["name"] as string) ||
      String(authUser?.user_metadata?.name || "") ||
      cleanEmail.split("@")[0] ||
      "Customer";

    const deterministicEmailPassword = getDeterministicPassword(`email:${cleanEmail}`);
    let credentials: { email: string; token: string } | null = null;

    if (!authUser) {
      const { data: newUser, error: createErr } = await supabase.auth.admin.createUser({
        email: cleanEmail,
        password: deterministicEmailPassword,
        email_confirm: true,
        user_metadata: {
          name: customerName,
          email: cleanEmail,
          ...(validOptionalPhone ? { phone: validOptionalPhone } : {}),
        },
      });
      if (createErr) throw createErr;
      authUser = newUser.user;
      credentials = { email: cleanEmail, token: deterministicEmailPassword };
    }

    const magicLinkTokenHash = await safeGenerateMagicLinkHash(cleanEmail);
    if (!magicLinkTokenHash && !credentials && typeof supabase.auth?.admin?.updateUserById === "function") {
      await supabase.auth.admin.updateUserById(authUser.id, {
        password: deterministicEmailPassword,
        email_confirm: true,
        user_metadata: { ...authUser.user_metadata, name: customerName, email: cleanEmail },
      });
      credentials = { email: cleanEmail, token: deterministicEmailPassword };
    }

    const nowIso = new Date().toISOString();
    let savedProfile = null;
    if (existingProfile) {
      const updateData: Record<string, unknown> = {
        auth_user_id: authUser.id,
        name: customerName,
        email: cleanEmail,
        last_login_at: nowIso,
        auth_provider: "email_otp",
        updated_at: nowIso,
      };
      const { data: updated } = await safeUpdateCustomerProfile(existingProfile["id"], updateData);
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
        updated_at: nowIso,
      };
      const { data: inserted } = await safeInsertCustomerProfile(insertData);
      savedProfile = inserted || insertData;
    }

    await deleteOtpSession(verificationKey);

    return c.json(
      {
        success: true,
        isNewUser: !existingProfile,
        profile: savedProfile || existingProfile || null,
        magicLinkTokenHash,
        credentials,
        message: existingProfile ? `Welcome back, ${customerName}!` : `Welcome to LIMRA, ${customerName}!`,
      },
      200
    );
  }

  // 3. Phone validation for all phone auth actions
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);
  if (!cleanPhone || cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_PHONE",
      message: "Please enter a valid 10-digit Indian mobile number.",
    });
  }

  // 4. Phone + Password Auth
  if (action === "phone-password-register" || action === "phone-password-login") {
    const rl = await checkRateLimitDistributed(c, {
      windowMs: 60000,
      maxRequests: 15,
      keyPrefix: "auth_phone_password",
    });
    if (!rl.allowed) {
      return jsonError(c, {
        status: 429,
        code: "RATE_LIMIT_EXCEEDED",
        message: `Too many authentication attempts. Please wait ${rl.resetInSeconds} seconds.`,
      });
    }

    const cleanPassword = password.trim();
    if (cleanPassword.length < 6 || cleanPassword.length > 128) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_PASSWORD",
        message: "Password must be at least 6 characters long.",
      });
    }

    const mockEmail = `${cleanPhone}@limraresturent.in`;
    const nowIso = new Date().toISOString();
    const existingProfile = await safeFindCustomerProfile({ phone: cleanPhone });
    let authUser = await findAuthUserByEmail(
      mockEmail,
      existingProfile?.["auth_user_id"] || existingProfile?.["id"] || null
    );

    if (action === "phone-password-register") {
      if (authUser && authUser.user_metadata?.["has_custom_password"] === true) {
        return jsonError(c, {
          status: 409,
          code: "ACCOUNT_EXISTS",
          message:
            "An account with this mobile number already exists. Please log in with your password or OTP.",
        });
      }

      const customerName =
        name.trim() ||
        (existingProfile?.["name"] as string) ||
        String(authUser?.user_metadata?.name || "") ||
        `Guest ${cleanPhone.slice(-4)}`;

      if (!authUser) {
        const { data: newUser, error: createErr } = await supabase.auth.admin.createUser({
          email: mockEmail,
          password: cleanPassword,
          email_confirm: true,
          user_metadata: { name: customerName, phone: cleanPhone, has_custom_password: true },
        });
        if (createErr) throw createErr;
        authUser = newUser.user;
      } else {
        let verifiedOwnership = false;
        try {
          const callerAuth = await authenticateRequest(c);
          if (callerAuth?.user?.id && String(callerAuth.user.id) === String(authUser.id)) {
            verifiedOwnership = true;
          }
        } catch {
          // Ignore
        }
        if (!verifiedOwnership && otp) {
          const cleanUpgradeOtp = otp.trim();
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
          return jsonError(c, {
            status: 403,
            code: "VERIFICATION_REQUIRED",
            message:
              "An account with this mobile number already exists. Please verify ownership via OTP or sign in first before setting a password.",
          });
        }
        const { error: updErr } = await supabase.auth.admin.updateUserById(authUser.id, {
          password: cleanPassword,
          email_confirm: true,
          user_metadata: {
            ...(authUser.user_metadata || {}),
            name: customerName,
            phone: cleanPhone,
            has_custom_password: true,
          },
        });
        if (updErr) throw updErr;
      }

      const cleanOptionalEmail =
        email && !email.toLowerCase().endsWith("@limraresturent.in")
          ? email.trim().toLowerCase()
          : null;

      let savedProfile = null;
      if (existingProfile) {
        const updateData = {
          auth_user_id: authUser.id,
          name: customerName,
          last_login_at: nowIso,
          auth_provider: "phone_password",
          updated_at: nowIso,
          ...(cleanOptionalEmail ? { email: cleanOptionalEmail } : {}),
        };
        const { data: updated } = await safeUpdateCustomerProfile(existingProfile["id"], updateData);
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
          updated_at: nowIso,
        };
        const { data: inserted } = await safeInsertCustomerProfile(insertData);
        savedProfile = inserted || insertData;
      }

      const magicLinkTokenHash = await safeGenerateMagicLinkHash(mockEmail);
      return c.json(
        {
          success: true,
          isNewUser: !existingProfile,
          profile: savedProfile,
          credentials: { email: mockEmail, token: cleanPassword },
          magicLinkTokenHash,
          message: `Welcome to LIMRA, ${customerName}!`,
        },
        200
      );
    }

    if (!authUser) {
      return jsonError(c, {
        status: 404,
        code: "ACCOUNT_NOT_FOUND",
        message: "No account found for this mobile number. Please sign up or log in with OTP.",
      });
    }

    const { data: signInData, error: signInErr } = await verifyPasswordWithAuth(
      mockEmail,
      cleanPassword
    );
    if (signInErr || !signInData?.user) {
      return jsonError(c, {
        status: 401,
        code: "INVALID_CREDENTIALS",
        message: "Incorrect mobile number or password. Please try again or use 6-digit OTP.",
      });
    }

    const customerName =
      (existingProfile?.["name"] as string) ||
      String(authUser.user_metadata?.name || "") ||
      `Guest ${cleanPhone.slice(-4)}`;

    let savedProfile = existingProfile;
    if (existingProfile) {
      const updateData = {
        auth_user_id: authUser.id,
        name: customerName,
        last_login_at: nowIso,
        auth_provider: existingProfile["auth_provider"] || "phone_password",
        updated_at: nowIso,
      };
      const { data: updated } = await safeUpdateCustomerProfile(existingProfile["id"], updateData);
      savedProfile = updated || { ...existingProfile, ...updateData };
    }

    const magicLinkTokenHash = await safeGenerateMagicLinkHash(mockEmail);
    return c.json(
      {
        success: true,
        isNewUser: false,
        profile: savedProfile,
        credentials: { email: mockEmail, token: cleanPassword },
        magicLinkTokenHash,
        message: `Welcome back, ${customerName}!`,
      },
      200
    );
  }

  // 5. Phone OTP Send
  if (action === "send-otp" || action === "resend-otp") {
    const sendRl = await checkRateLimitDistributed(c, {
      windowMs: 60000,
      maxRequests: 10,
      keyPrefix: "auth_send_phone_otp",
    });
    if (!sendRl.allowed) {
      return jsonError(c, {
        status: 429,
        code: "RATE_LIMIT_EXCEEDED",
        message: `Too many OTP requests. Please wait ${sendRl.resetInSeconds} seconds.`,
      });
    }

    if (await checkIsStaffPhone(cleanPhone)) {
      return jsonError(c, {
        status: 403,
        code: "STAFF_OTP_LOGIN_FORBIDDEN",
        message:
          "Staff and administrator accounts cannot sign in via customer phone OTP. Please use the Staff Login portal.",
      });
    }

    const { record: existing } = await getOtpSession(cleanPhone);
    const now = Date.now();
    if (existing?.last_sent_at) {
      const diffSeconds = Math.floor((now - new Date(existing.last_sent_at).getTime()) / 1000);
      if (diffSeconds < 25) {
        return jsonError(c, {
          status: 429,
          code: "OTP_COOLDOWN",
          message: `Please wait ${25 - diffSeconds} seconds before requesting another OTP.`,
        });
      }
    }

    const newOtp = generateSecureOtp();
    await saveOtpSession(cleanPhone, {
      phone: cleanPhone,
      otp_hash: hashOtp(cleanPhone, newOtp),
      expires_at: new Date(now + 5 * 60 * 1000).toISOString(),
      verified: false,
      attempts: 0,
      last_sent_at: new Date(now).toISOString(),
    });

    const deliveryResult = await sendPhoneOtp(cleanPhone, newOtp, channel);
    const isFallback = Boolean(
      deliveryResult.fallbackMode ||
        deliveryResult.mode === "demo" ||
        deliveryResult.mode === "whatsapp"
    );
    const echoOtp = isFallback && isDevOtpEchoAllowed();

    return c.json(
      {
        success: true,
        channel: channel || "whatsapp",
        mode: deliveryResult.mode,
        fallbackMode: isFallback,
        ...(echoOtp ? { otp: newOtp } : {}),
        message: `OTP ready for +91 ${cleanPhone}`,
        phone: cleanPhone,
      },
      200
    );
  }

  // 6. Phone OTP Verify
  if (action === "verify-otp" || action === "complete-registration") {
    const rl = await checkRateLimitDistributed(c, {
      windowMs: 60000,
      maxRequests: 15,
      keyPrefix: "auth_verify_otp",
    });
    if (!rl.allowed) {
      return jsonError(c, {
        status: 429,
        code: "RATE_LIMIT_EXCEEDED",
        message: `Too many verification attempts. Please wait ${rl.resetInSeconds} seconds.`,
      });
    }

    if (await checkIsStaffPhone(cleanPhone)) {
      await deleteOtpSession(cleanPhone);
      return jsonError(c, {
        status: 403,
        code: "STAFF_OTP_LOGIN_FORBIDDEN",
        message:
          "Staff and administrator accounts cannot sign in via customer phone OTP. Please use the Staff Login portal.",
      });
    }

    const cleanOtp = otp.trim();
    if (!cleanOtp || cleanOtp.length !== 6) {
      return jsonError(c, {
        status: 400,
        code: "INVALID_OTP",
        message: "Please enter a valid 6-digit OTP code.",
      });
    }

    const { record } = await getOtpSession(cleanPhone);
    if (!record) {
      return jsonError(c, {
        status: 400,
        code: "OTP_NOT_FOUND",
        message: "No active verification request found. Please request a new OTP.",
      });
    }
    if (new Date(record.expires_at).getTime() < Date.now()) {
      return jsonError(c, {
        status: 400,
        code: "OTP_EXPIRED",
        message: "This OTP code has expired. Please request a new code.",
      });
    }
    if (record.attempts >= 5) {
      return jsonError(c, {
        status: 429,
        code: "OTP_ATTEMPTS_EXCEEDED",
        message: "Too many failed attempts. Please request a new OTP code.",
      });
    }
    if (!verifyOtpHash(cleanPhone, cleanOtp, record.otp_hash)) {
      await updateOtpSession(cleanPhone, { attempts: (record.attempts || 0) + 1 });
      return jsonError(c, {
        status: 400,
        code: "INCORRECT_OTP",
        message: "Incorrect OTP code. Please check and try again.",
      });
    }

    await updateOtpSession(cleanPhone, { verified: true });

    const existingProfile = await safeFindCustomerProfile({ phone: cleanPhone });
    const mockEmail = `${cleanPhone}@limraresturent.in`;
    const deterministicPassword = getDeterministicPassword(cleanPhone);
    let authUser = await findAuthUserByEmail(
      mockEmail,
      existingProfile?.["auth_user_id"] || existingProfile?.["id"] || null
    );

    if (!existingProfile && !authUser && action !== "complete-registration" && !name) {
      return c.json(
        {
          success: true,
          requiresName: true,
          phone: cleanPhone,
          message: "OTP verified! Please enter your name to complete signup.",
        },
        200
      );
    }

    const customerName =
      name.trim() ||
      (existingProfile?.["name"] as string) ||
      String(authUser?.user_metadata?.name || "") ||
      "Customer";

    if (!authUser) {
      const { data: newUser, error: createErr } = await supabase.auth.admin.createUser({
        email: mockEmail,
        password: deterministicPassword,
        email_confirm: true,
        user_metadata: { name: customerName, phone: cleanPhone },
      });
      if (createErr) throw createErr;
      authUser = newUser.user;
    } else {
      await supabase.auth.admin.updateUserById(authUser.id, {
        password: deterministicPassword,
        email_confirm: true,
        user_metadata: {
          ...(authUser.user_metadata || {}),
          name: customerName,
          phone: cleanPhone,
        },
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
        updated_at: nowIso,
      };
      const { data: updated } = await safeUpdateCustomerProfile(existingProfile["id"], updateData);
      savedProfile = updated || { ...existingProfile, ...updateData };
    } else {
      const insertData = {
        id: authUser.id,
        auth_user_id: authUser.id,
        name: customerName,
        phone: cleanPhone,
        email:
          email && !email.endsWith("@limraresturent.in") ? email.trim().toLowerCase() : null,
        phone_verified: true,
        last_login_at: nowIso,
        auth_provider: authProvider,
        addresses: [],
        created_at: nowIso,
        updated_at: nowIso,
      };
      const { data: inserted } = await safeInsertCustomerProfile(insertData);
      savedProfile = inserted || insertData;
    }

    await deleteOtpSession(cleanPhone);

    return c.json(
      {
        success: true,
        isNewUser: !existingProfile,
        profile: savedProfile || existingProfile || null,
        magicLinkTokenHash,
        credentials: { email: mockEmail, token: deterministicPassword },
        message: existingProfile ? `Welcome back, ${customerName}!` : `Welcome to LIMRA, ${customerName}!`,
      },
      200
    );
  }

  return jsonError(c, {
    status: 400,
    code: "UNKNOWN_ACTION",
    message: `Unknown action '${action}'.`,
  });
});

export default app;
