import { createHmac } from "node:crypto";
import { supabase, SUPABASE_SERVICE_KEY } from "./lib/supabase.js";
import { checkRateLimit } from "./lib/rate-limiter.js";
import { authenticateUser } from "./lib/auth-middleware.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";

/**
 * Paginated lookup for Supabase Auth user by email (listUsers defaults to 50/page).
 */
async function findAuthUserByEmail(email, profileId = null) {
  if (profileId && typeof supabase.auth.admin.getUserById === "function") {
    try {
      const { data } = await supabase.auth.admin.getUserById(profileId);
      if (data?.user) return data.user;
    } catch (e) {}
  }
  const perPage = 1000;
  for (let page = 1; page <= 50; page++) {
    const { data: usersData, error } = await supabase.auth.admin.listUsers({ page, perPage });
    if (error || !usersData?.users?.length) break;
    const match = usersData.users.find(u => u.email === email);
    if (match) return match;
    if (usersData.users.length < perPage) break;
  }
  return null;
}

/**
 * Generate a deterministic secure password for a phone number using the server's private secret key.
 * This guarantees that only the server can generate valid passwords for phone users,
 * avoiding the need for users to remember passwords while keeping Supabase Auth sessions secure.
 */
function getDeterministicPassword(phone) {
  const secret = SUPABASE_SERVICE_KEY || "limra-secure-phone-auth-salt-2026";
  const hash = createHmac("sha256", secret).update(`phone-auth:${phone}`).digest("hex");
  return `LimraAuth9#` + hash.slice(0, 20);
}

/**
 * Send WhatsApp OTP via Meta Cloud API or Free wa.me Link
 */
async function sendWhatsAppOtp(phone, otp) {
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);
  const formattedPhone = `91${cleanPhone}`;

  // 1. Meta Official WhatsApp Cloud API (1,000 free conversations/month!)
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
      console.log(`[WhatsApp Cloud API] Response for +${formattedPhone}:`, data);
      if (data.messages && data.messages.length > 0) {
        return { success: true, mode: "whatsapp_cloud_api", details: data };
      }
    } catch (err) {
      console.error("[WhatsApp Cloud API Error]:", err);
    }
  }

  // 2. Free 1-Tap WhatsApp Link & Demo Mode
  const restaurantWaNumber = "919739083418";
  const waUrl = `https://wa.me/${restaurantWaNumber}?text=${encodeURIComponent(`Hi LIMRA Restaurant, my login OTP is: ${otp}`)}`;

  console.log(`\n==================================================`);
  console.log(`🟢 [LIMRA WHATSAPP OTP (FREE MODE)]`);
  console.log(`📲 Customer Phone: +91 ${cleanPhone}`);
  console.log(`🔑 6-Digit OTP:    ${otp}`);
  console.log(`💬 WhatsApp Link:  ${waUrl}`);
  console.log(`💡 For Meta Official Cloud API (1,000 Free/Mo), add WHATSAPP_ACCESS_TOKEN in .env`);
  console.log(`==================================================\n`);

  return { success: true, mode: "whatsapp", otp, waLink: waUrl };
}

/**
 * Send SMS via configured SMS Gateway (Fast2SMS / Twilio) or fallback to Demo Mode
 */
async function sendSmsOtp(phone, otp) {
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);

  // 1. Fast2SMS (India - most popular, cheap, instant)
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
      console.log(`[Fast2SMS] Sent OTP to +91 ${cleanPhone}:`, data);
      return { success: true, mode: "fast2sms", details: data };
    } catch (err) {
      console.error("[Fast2SMS Error]:", err);
    }
  }

  // 2. Twilio SMS Gateway (International)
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
      console.log(`[Twilio] Sent OTP to +91 ${cleanPhone}:`, data);
      return { success: true, mode: "twilio", details: data };
    } catch (err) {
      console.error("[Twilio Error]:", err);
    }
  }

  // 3. Demo / Development Mode (Simulated SMS with console log & UI Toast)
  console.log(`\n==================================================`);
  console.log(`💬 [LIMRA SMS GATEWAY (DEMO MODE)]`);
  console.log(`📲 Mobile Number: +91 ${cleanPhone}`);
  console.log(`🔑 6-Digit OTP:  ${otp}`);
  console.log(`⏱️ Expiry:        5 Minutes`);
  console.log(`💡 To send REAL SMS, add FAST2SMS_API_KEY to your .env`);
  console.log(`==================================================\n`);

  return { success: true, mode: "demo", otp };
}

/**
 * Send Email OTP via Resend API when configured, or log to server console in local/dev mode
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
          html: `<div style="font-family:sans-serif;max-width:460px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px"><h2 style="margin:0 0 8px;color:#0f172a">LIMRA Restaurant</h2><p style="color:#475569;font-size:14px">Use this 6-digit code to sign in to your account:</p><div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:14px 18px;background:#ecfdf5;color:#065f46;border-radius:12px;text-align:center;margin:16px 0">${otp}</div><p style="color:#64748b;font-size:12px">Valid for 5 minutes. Do not share this code with anyone.</p></div>`
        })
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        return { success: true, mode: "resend", details: data };
      }
    } catch (err) {
      console.error("[Resend Email OTP Error]:", err);
    }
  }

  console.log(`\n==================================================`);
  console.log(`✉️ [LIMRA EMAIL OTP (FREE / DEV MODE)]`);
  console.log(`📧 Customer Email: ${cleanEmail}`);
  console.log(`🔑 6-Digit OTP:    ${otp}`);
  console.log(`💡 Add RESEND_API_KEY in .env for live email delivery`);
  console.log(`==================================================\n`);

  return { success: true, mode: "email_demo", otp };
}

export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method Not Allowed. Use POST." });
  }

  const { action, phone, otp, name, email, channel = "whatsapp" } = req.body || {};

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
      const bodyEmail = email && !String(email).toLowerCase().endsWith("@limraresturent.in")
        ? String(email).trim().toLowerCase()
        : null;
      const cleanEmail = (!isSyntheticPhoneEmail && rawEmail) ? rawEmail : bodyEmail;

      const rawDerivedPhone = isSyntheticPhoneEmail
        ? rawEmail.split("@")[0]
        : (auth.user.user_metadata?.phone || phone || "");
      const cleanSessionPhone = String(rawDerivedPhone).replace(/\D/g, "").slice(-10);
      const validPhone = /^[6-9]\d{9}$/.test(cleanSessionPhone) ? cleanSessionPhone : null;

      const provider = String(
        auth.user.app_metadata?.provider ||
        (isSyntheticPhoneEmail ? "phone_otp" : "email")
      ).toLowerCase();
      const nowIso = new Date().toISOString();

      let existingProfile = null;
      try {
        const filters = [`auth_user_id.eq.${userId}`, `id.eq.${userId}`];
        if (cleanEmail) filters.push(`email.eq.${cleanEmail}`);
        const { data: matchedRows } = await supabase
          .from("customer_profiles")
          .select("*")
          .or(filters.join(","))
          .limit(1);
        existingProfile = matchedRows?.[0] || null;
      } catch (e) {}

      if (!existingProfile && validPhone) {
        try {
          const { data: phoneRow } = await supabase
            .from("customer_profiles")
            .select("*")
            .eq("phone", validPhone)
            .maybeSingle();
          if (phoneRow && (!phoneRow.auth_user_id || phoneRow.auth_user_id === userId)) {
            existingProfile = phoneRow;
          }
        } catch (e) {}
      }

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
          const { data: phoneConflict } = await supabase
            .from("customer_profiles")
            .select("id, auth_user_id")
            .eq("phone", validPhone)
            .maybeSingle();
          if (!phoneConflict || phoneConflict.id === existingProfile.id || !phoneConflict.auth_user_id) {
            updateData.phone = validPhone;
            updateData.phone_verified = isSyntheticPhoneEmail || existingProfile.phone_verified || false;
          }
        }
        const { data: updated } = await supabase
          .from("customer_profiles")
          .update(updateData)
          .eq("id", existingProfile.id)
          .select()
          .maybeSingle();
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
      const { data: inserted } = await supabase
        .from("customer_profiles")
        .insert(insertPayload)
        .select()
        .maybeSingle();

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
      try {
        const { data: existing } = await supabase
          .from("phone_verifications")
          .select("*")
          .eq("phone", verificationKey)
          .maybeSingle();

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

        const newOtp = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(now + 5 * 60 * 1000).toISOString();

        const { error: dbErr } = await supabase.from("phone_verifications").upsert({
          phone: verificationKey,
          otp_hash: newOtp,
          expires_at: expiresAt,
          verified: false,
          attempts: 0,
          last_sent_at: new Date(now).toISOString()
        });

        if (dbErr) {
          return res.status(500).json({ success: false, message: "Failed to store email OTP verification session." });
        }

        const deliveryResult = await sendEmailOtp(cleanEmail, newOtp);
        const isProduction = process.env.NODE_ENV === "production";
        if (isProduction && deliveryResult.mode === "email_demo") {
          return res.status(503).json({
            success: false,
            message: "Email OTP delivery service is unconfigured. Configure RESEND_API_KEY in production."
          });
        }

        return res.status(200).json({
          success: true,
          channel: "email",
          mode: deliveryResult.mode,
          otp: !isProduction ? newOtp : undefined,
          email: cleanEmail,
          message: `Verification code sent to ${cleanEmail}`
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
      const { data: record, error: fetchErr } = await supabase
        .from("phone_verifications")
        .select("*")
        .eq("phone", verificationKey)
        .maybeSingle();

      if (fetchErr || !record) {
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

      if (record.otp_hash !== cleanOtp) {
        await supabase
          .from("phone_verifications")
          .update({ attempts: (record.attempts || 0) + 1 })
          .eq("phone", verificationKey);

        return res.status(400).json({
          success: false,
          message: "Incorrect OTP code. Please check and try again."
        });
      }

      await supabase
        .from("phone_verifications")
        .update({ verified: true })
        .eq("phone", verificationKey);

      const { data: profilesByEmail } = await supabase
        .from("customer_profiles")
        .select("*")
        .eq("email", cleanEmail)
        .limit(1);

      let existingProfile = profilesByEmail?.[0] || null;
      const optionalPhoneDigits = phone ? String(phone).replace(/\D/g, "").slice(-10) : "";
      const validOptionalPhone = /^[6-9]\d{9}$/.test(optionalPhoneDigits) ? optionalPhoneDigits : null;

      if (!existingProfile && validOptionalPhone) {
        const { data: phoneProfile } = await supabase
          .from("customer_profiles")
          .select("*")
          .eq("phone", validOptionalPhone)
          .maybeSingle();
        if (phoneProfile && (!phoneProfile.email || phoneProfile.email.toLowerCase() === cleanEmail)) {
          existingProfile = phoneProfile;
        }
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

      let staffRow = null;
      try {
        const { data: sr } = await supabase
          .from("admin_users")
          .select("id")
          .eq("email", cleanEmail)
          .maybeSingle();
        staffRow = sr || null;
      } catch (e) {}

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

      if (typeof supabase.auth?.admin?.generateLink === "function") {
        try {
          const { data: linkData } = await supabase.auth.admin.generateLink({
            type: "magiclink",
            email: cleanEmail
          });
          magicLinkTokenHash = linkData?.properties?.hashed_token || null;
        } catch (e) {}
      }

      // Never overwrite an existing admin/staff user's password; only fallback to deterministic password for non-staff customer if generateLink unavailable
      if (!magicLinkTokenHash && !credentials && !staffRow && typeof supabase.auth?.admin?.updateUserById === "function") {
        await supabase.auth.admin.updateUserById(authUser.id, {
          password: deterministicEmailPassword,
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
          const { data: phoneConflict } = await supabase
            .from("customer_profiles")
            .select("id, auth_user_id")
            .eq("phone", validOptionalPhone)
            .maybeSingle();
          if (!phoneConflict || phoneConflict.id === existingProfile.id || !phoneConflict.auth_user_id) {
            updateData.phone = validOptionalPhone;
          }
        }
        const { data: updated, error: updateErr } = await supabase
          .from("customer_profiles")
          .update(updateData)
          .eq("id", existingProfile.id)
          .select()
          .maybeSingle();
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
        const { data: inserted, error: insertErr } = await supabase
          .from("customer_profiles")
          .insert(insertData)
          .select()
          .maybeSingle();
        if (insertErr) console.error("[Customer Email Profile Insert Error]:", insertErr);
        savedProfile = inserted || insertData;
      }

      try {
        await supabase.from("phone_verifications").delete().eq("phone", verificationKey);
      } catch (e) {}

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

  // Clean and validate Indian 10-digit mobile number
  const cleanPhone = phone ? String(phone).replace(/\D/g, "").slice(-10) : "";
  if (!cleanPhone || cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
    return res.status(400).json({
      success: false,
      message: "Please enter a valid 10-digit Indian mobile number."
    });
  }

  // ─────────────────────────────────────────────────────────────
  // ACTION 1: SEND OTP
  // ─────────────────────────────────────────────────────────────
  if (action === "send-otp" || action === "resend-otp") {
    try {
      // Check existing verification record for rate-limiting (30 sec cooldown)
      const { data: existing } = await supabase
        .from("phone_verifications")
        .select("*")
        .eq("phone", cleanPhone)
        .maybeSingle();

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

      // Generate 6-digit numeric OTP
      const newOtp = Math.floor(100000 + Math.random() * 900000).toString();
      const expiresAt = new Date(now + 5 * 60 * 1000).toISOString();

      // Upsert into phone_verifications table
      const { error: dbErr } = await supabase.from("phone_verifications").upsert({
        phone: cleanPhone,
        otp_hash: newOtp,
        expires_at: expiresAt,
        verified: false,
        attempts: 0,
        last_sent_at: new Date(now).toISOString()
      });

      if (dbErr) {
        console.error("[Database Error saving OTP]:", dbErr);
        return res.status(500).json({ success: false, message: "Failed to store OTP verification session." });
      }

      // Send OTP via WhatsApp (Default) or SMS
      let deliveryResult;
      if (channel === "sms") {
        deliveryResult = await sendSmsOtp(cleanPhone, newOtp);
      } else {
        deliveryResult = await sendWhatsAppOtp(cleanPhone, newOtp);
      }

      const isProduction = process.env.NODE_ENV === "production";

      // Prevent demo simulated OTP in production
      if (isProduction && deliveryResult.mode === "demo") {
        return res.status(503).json({
          success: false,
          message: "SMS delivery service is unconfigured. Production gateway credentials required."
        });
      }

      const channelLabel = channel === "sms" ? "SMS" : "WhatsApp";
      return res.status(200).json({
        success: true,
        channel: channel || "whatsapp",
        mode: deliveryResult.mode,
        // Strictly prevent leaking OTP in JSON payload in production mode
        otp: (!isProduction && (deliveryResult.mode === "demo" || deliveryResult.mode === "whatsapp")) ? newOtp : undefined,
        waLink: deliveryResult.waLink,
        message: deliveryResult.mode === "whatsapp_cloud_api"
          ? `WhatsApp OTP sent to +91 ${cleanPhone}`
          : (deliveryResult.mode === "fast2sms" || deliveryResult.mode === "twilio")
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
  // ACTION 2: VERIFY OTP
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
      // 1. Fetch verification record
      const { data: record, error: fetchErr } = await supabase
        .from("phone_verifications")
        .select("*")
        .eq("phone", cleanPhone)
        .maybeSingle();

      if (fetchErr || !record) {
        return res.status(400).json({
          success: false,
          message: "No active verification request found. Please request a new OTP."
        });
      }

      // Check expiry
      if (new Date(record.expires_at).getTime() < Date.now()) {
        return res.status(400).json({
          success: false,
          message: "This OTP code has expired. Please request a new code."
        });
      }

      // Check max attempts
      if (record.attempts >= 5) {
        return res.status(429).json({
          success: false,
          message: "Too many failed attempts. Please request a new OTP code."
        });
      }

      // Verify OTP code
      if (record.otp_hash !== cleanOtp) {
        await supabase
          .from("phone_verifications")
          .update({ attempts: (record.attempts || 0) + 1 })
          .eq("phone", cleanPhone);

        return res.status(400).json({
          success: false,
          message: "Incorrect OTP code. Please check and try again."
        });
      }

      // OTP is valid! Mark as verified
      await supabase
        .from("phone_verifications")
        .update({ verified: true })
        .eq("phone", cleanPhone);

      // Check if user already exists in customer_profiles
      const { data: profiles } = await supabase
        .from("customer_profiles")
        .select("*")
        .eq("phone", cleanPhone);

      let existingProfile = profiles && profiles.length > 0 ? profiles[0] : null;

      const mockEmail = `${cleanPhone}@limraresturent.in`;
      const deterministicPassword = getDeterministicPassword(cleanPhone);

      // Check if Supabase auth user exists (paginated lookup beyond default 50 users)
      let authUser = await findAuthUserByEmail(mockEmail, existingProfile?.id || null);

      // If user does not exist in customer_profiles or auth.users
      if (!existingProfile && !authUser && action !== "complete-registration" && !name) {
        // First-time user needs to enter their name!
        return res.status(200).json({
          success: true,
          requiresName: true,
          phone: cleanPhone,
          message: "OTP verified! Please enter your name to complete signup."
        });
      }

      const customerName = (name && name.trim()) || existingProfile?.name || authUser?.user_metadata?.name || "Customer";

      // Create or update Supabase Auth User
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
        // Reset password to deterministic password so client can always log in
        await supabase.auth.admin.updateUserById(authUser.id, {
          password: deterministicPassword,
          user_metadata: {
            ...authUser.user_metadata,
            name: customerName,
            phone: cleanPhone
          }
        });
      }

      // Update or insert profile in customer_profiles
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
        if (email && !email.endsWith("@limraresturent.in")) {
          updateData.email = email.trim().toLowerCase();
        }
        const { data: updated, error: updateErr } = await supabase
          .from("customer_profiles")
          .update(updateData)
          .eq("id", existingProfile.id)
          .select()
          .maybeSingle();

        if (updateErr) console.error("[Customer Profile Update Error]:", updateErr);
        savedProfile = updated || { ...existingProfile, ...updateData };
      } else {
        const insertData = {
          id: authUser.id,
          auth_user_id: authUser.id,
          name: customerName,
          phone: cleanPhone,
          email: email && !email.endsWith("@limraresturent.in") ? email.trim().toLowerCase() : null,
          phone_verified: true,
          last_login_at: nowIso,
          auth_provider: authProvider,
          addresses: [],
          created_at: nowIso,
          updated_at: nowIso
        };
        const { data: inserted, error: insertErr } = await supabase
          .from("customer_profiles")
          .insert(insertData)
          .select()
          .maybeSingle();

        if (insertErr) console.error("[Customer Profile Insert Error]:", insertErr);
        savedProfile = inserted || insertData;
      }

      // Clean up phone_verifications table for this phone
      try {
        await supabase.from("phone_verifications").delete().eq("phone", cleanPhone);
      } catch (e) {}

      return res.status(200).json({
        success: true,
        isNewUser: !existingProfile,
        profile: savedProfile || existingProfile || null,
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
