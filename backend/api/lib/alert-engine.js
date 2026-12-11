import crypto from "crypto";
import { supabase } from "./supabase.js";
import {
  buildNewOnlineOrderEmail,
  buildUnacceptedOrderEscalationEmail,
  buildLowStockAlertEmail,
  buildDailyDigestEmail,
  normalizeRecipientList,
  sendEmail
} from "./mailer.js";

export const DEFAULT_ALERT_SETTINGS = Object.freeze({
  admin_alert_emails: ["limrarestaurant99@gmail.com"],
  notify_on_new_online_order: true,
  unaccepted_order_alert_minutes: 3,
  unaccepted_order_critical_minutes: 7,
  notify_on_low_stock: true,
  low_stock_alert_cooldown_hours: 12,
  daily_digest_enabled: true,
  daily_digest_time: "09:00",
  store_accepting_online_orders: true
});

export const ALERT_SETTING_COLUMNS = [
  "admin_alert_emails",
  "notify_on_new_online_order",
  "unaccepted_order_alert_minutes",
  "unaccepted_order_critical_minutes",
  "notify_on_low_stock",
  "low_stock_alert_cooldown_hours",
  "daily_digest_enabled",
  "daily_digest_time",
  "store_accepting_online_orders"
];

function clampInt(value, fallback, min, max) {
  const num = parseInt(value, 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function toBool(value, fallback) {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1 || value === "1") return true;
  if (value === "false" || value === 0 || value === "0") return false;
  return fallback;
}

function sanitizeTimeHHMM(value, fallback = "09:00") {
  const clean = String(value || "").trim();
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(clean)) return clean;
  return fallback;
}

/**
 * Normalizes and validates alert settings payload.
 */
export function sanitizeAlertSettings(raw = {}, base = DEFAULT_ALERT_SETTINGS) {
  const defaults = { ...DEFAULT_ALERT_SETTINGS, ...(base || {}) };
  const emails =
    raw.admin_alert_emails !== undefined
      ? normalizeRecipientList(raw.admin_alert_emails)
      : normalizeRecipientList(defaults.admin_alert_emails);

  const alertMinutes = clampInt(
    raw.unaccepted_order_alert_minutes ?? defaults.unaccepted_order_alert_minutes,
    DEFAULT_ALERT_SETTINGS.unaccepted_order_alert_minutes,
    1,
    120
  );
  const rawCritical = clampInt(
    raw.unaccepted_order_critical_minutes ?? defaults.unaccepted_order_critical_minutes,
    DEFAULT_ALERT_SETTINGS.unaccepted_order_critical_minutes,
    1,
    240
  );
  const criticalMinutes = Math.max(alertMinutes + 1, rawCritical);

  return {
    admin_alert_emails: emails,
    notify_on_new_online_order: toBool(
      raw.notify_on_new_online_order,
      defaults.notify_on_new_online_order
    ),
    unaccepted_order_alert_minutes: alertMinutes,
    unaccepted_order_critical_minutes: criticalMinutes,
    notify_on_low_stock: toBool(raw.notify_on_low_stock, defaults.notify_on_low_stock),
    low_stock_alert_cooldown_hours: clampInt(
      raw.low_stock_alert_cooldown_hours ?? defaults.low_stock_alert_cooldown_hours,
      DEFAULT_ALERT_SETTINGS.low_stock_alert_cooldown_hours,
      1,
      168
    ),
    daily_digest_enabled: toBool(raw.daily_digest_enabled, defaults.daily_digest_enabled),
    daily_digest_time: sanitizeTimeHHMM(raw.daily_digest_time, defaults.daily_digest_time),
    store_accepting_online_orders: toBool(
      raw.store_accepting_online_orders,
      defaults.store_accepting_online_orders
    )
  };
}

export const MIGRATION_FILE_REF =
  "database/migrations/20261215000000_alerts_watchdog_and_granular_rbac.sql";

// Runtime fallbacks used ONLY when live Supabase has not yet applied migration 20261215000000.
// Never override persisted DB state once the migration columns/tables exist.
let runtimeSettingsOverride = null;
const runtimeHeartbeatMap = new Map();
const runtimeLowStockAlertAt = new Map();
const runtimeOrderAlertCounts = new Map();

export function resetRuntimeAlertState() {
  runtimeSettingsOverride = null;
  runtimeHeartbeatMap.clear();
  runtimeLowStockAlertAt.clear();
  runtimeOrderAlertCounts.clear();
}

export function isMissingSchemaError(err) {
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

/**
 * Reads alert settings from store_settings (primary) with fallback to printer_settings,
 * runtime pre-migration cache, and env defaults.
 */
export async function getAlertSettings(dbClient = supabase) {
  let row = null;
  let updatedAt = null;
  let hasAlertColumnsInDb = false;

  try {
    const { data, error } = await dbClient
      .from("store_settings")
      .select("*")
      .limit(1);
    if (!error && Array.isArray(data) && data.length > 0) {
      row = data[0];
      updatedAt = row.updated_at || null;
      if (
        row.admin_alert_emails !== undefined ||
        row.store_accepting_online_orders !== undefined
      ) {
        hasAlertColumnsInDb = true;
      }
    }
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      console.warn("[Alert Settings store_settings Notice]:", err.message);
    }
  }

  if (!hasAlertColumnsInDb) {
    try {
      const { data, error } = await dbClient
        .from("printer_settings")
        .select("*")
        .limit(1);
      if (!error && Array.isArray(data) && data.length > 0) {
        row = { ...(data[0] || {}), ...(row || {}) };
        updatedAt = updatedAt || data[0].updated_at || null;
        if (
          data[0].admin_alert_emails !== undefined ||
          data[0].store_accepting_online_orders !== undefined
        ) {
          hasAlertColumnsInDb = true;
        }
      }
    } catch (err) {
      if (!isMissingSchemaError(err)) {
        console.warn("[Alert Settings printer_settings Notice]:", err.message);
      }
    }
  }

  const envFallbackEmails = normalizeRecipientList(process.env.ADMIN_ALERT_EMAILS || "");
  const baseDefaults = {
    ...DEFAULT_ALERT_SETTINGS,
    ...(envFallbackEmails.length > 0 ? { admin_alert_emails: envFallbackEmails } : {})
  };

  // Only overlay runtimeSettingsOverride when DB does not yet have alert columns (pre-migration fallback)
  const effectiveSource =
    !hasAlertColumnsInDb && dbClient === supabase && runtimeSettingsOverride
      ? { ...(row || {}), ...runtimeSettingsOverride }
      : row || {};

  const merged = sanitizeAlertSettings(effectiveSource, baseDefaults);
  if (merged.admin_alert_emails.length === 0 && envFallbackEmails.length > 0) {
    merged.admin_alert_emails = envFallbackEmails;
  }

  return {
    ...merged,
    updated_at: (!hasAlertColumnsInDb && dbClient === supabase && runtimeSettingsOverride?.updated_at) || updatedAt,
    _schemaReady: hasAlertColumnsInDb
  };
}

/**
 * Persists alert settings into store_settings and mirrors into printer_settings for backward compatibility.
 * Degrades gracefully to runtime session memory if migration 20261215000000 has not been applied yet.
 */
export async function saveAlertSettings(patch = {}, dbClient = supabase) {
  const current = await getAlertSettings(dbClient);
  const next = sanitizeAlertSettings(patch, current);
  const nowIso = new Date().toISOString();

  const dbPatch = {};
  for (const col of ALERT_SETTING_COLUMNS) {
    dbPatch[col] = next[col];
  }
  dbPatch.updated_at = nowIso;

  let persisted = false;
  let schemaPending = false;
  let lastError = null;

  // 1. Save to store_settings
  try {
    const { data: existingStores, error: selErr } = await dbClient
      .from("store_settings")
      .select("store_id")
      .limit(1);

    if (selErr) {
      lastError = selErr.message;
      if (isMissingSchemaError(selErr)) schemaPending = true;
    } else if (Array.isArray(existingStores) && existingStores.length > 0 && existingStores[0].store_id) {
      const { error } = await dbClient
        .from("store_settings")
        .update(dbPatch)
        .eq("store_id", existingStores[0].store_id);
      if (!error) persisted = true;
      else {
        lastError = error.message;
        if (isMissingSchemaError(error)) schemaPending = true;
      }
    } else {
      const { data: stores } = await dbClient.from("stores").select("id").limit(1);
      const storeId = Array.isArray(stores) && stores.length > 0 ? stores[0].id : null;
      if (storeId) {
        const { error } = await dbClient
          .from("store_settings")
          .upsert([{ store_id: storeId, ...dbPatch }]);
        if (!error) persisted = true;
        else {
          lastError = error.message;
          if (isMissingSchemaError(error)) schemaPending = true;
        }
      } else {
        const { error } = await dbClient
          .from("store_settings")
          .insert([{ id: "default", ...dbPatch }]);
        if (!error) persisted = true;
        else {
          lastError = error.message;
          if (isMissingSchemaError(error)) schemaPending = true;
        }
      }
    }
  } catch (err) {
    lastError = err.message;
    if (isMissingSchemaError(err)) schemaPending = true;
    else console.warn("[Save Alert Settings store_settings Notice]:", err.message);
  }

  // 2. Mirror to printer_settings (backward compatibility)
  try {
    const { data: existingPs, error: psSelErr } = await dbClient
      .from("printer_settings")
      .select("id")
      .limit(1);
    if (!psSelErr && Array.isArray(existingPs) && existingPs.length > 0) {
      const { error } = await dbClient
        .from("printer_settings")
        .update(dbPatch)
        .eq("id", existingPs[0].id);
      if (!error) persisted = true;
      else {
        lastError = lastError || error.message;
        if (isMissingSchemaError(error)) schemaPending = true;
      }
    }
  } catch (err) {
    lastError = lastError || err.message;
    if (isMissingSchemaError(err)) schemaPending = true;
    else console.warn("[Save Alert Settings printer_settings Notice]:", err.message);
  }

  // Fallback cache so pre-migration live/local servers still honor saved alert settings in-session
  if (!persisted && dbClient === supabase) {
    runtimeSettingsOverride = { ...next, updated_at: nowIso };
  } else if (persisted && dbClient === supabase) {
    runtimeSettingsOverride = null;
  }

  return {
    ...next,
    updated_at: nowIso,
    persisted,
    schemaPending: !persisted && schemaPending,
    ...(persisted
      ? {}
      : {
          warning: `Alert settings saved for this server session. Apply ${MIGRATION_FILE_REF} in Supabase SQL Editor for permanent database persistence.`,
          dbNotice: lastError || undefined
        })
  };
}

/**
 * Pure helper: evaluates POS terminal online/offline status from pos_devices rows.
 */
export function evaluatePosHeartbeat(devices = [], nowMs = Date.now(), staleThresholdMs = 3 * 60 * 1000) {
  const list = Array.isArray(devices) ? devices : [];
  let latestMs = null;
  let latestIso = null;
  let activeDeviceCount = 0;

  const mapped = list.map((d) => {
    const ts = d.last_seen_at ? new Date(d.last_seen_at).getTime() : null;
    const validTs = ts !== null && Number.isFinite(ts);
    const secondsAgo = validTs ? Math.max(0, Math.round((nowMs - ts) / 1000)) : null;
    const online = validTs && nowMs - ts <= staleThresholdMs;
    if (online) activeDeviceCount++;
    if (validTs && (latestMs === null || ts > latestMs)) {
      latestMs = ts;
      latestIso = d.last_seen_at;
    }
    return {
      id: d.id || null,
      device_name: d.device_name || "POS Terminal",
      last_seen_at: d.last_seen_at || null,
      seconds_ago: secondsAgo,
      is_online: online
    };
  });

  const secondsSinceLastSeen =
    latestMs !== null ? Math.max(0, Math.round((nowMs - latestMs) / 1000)) : null;
  const isOnline = latestMs !== null && nowMs - latestMs <= staleThresholdMs;

  return {
    isOnline,
    latestLastSeenAt: latestIso,
    secondsSinceLastSeen,
    activeDeviceCount,
    devices: mapped
  };
}

/**
 * Records a live POS heartbeat ping into pos_devices.last_seen_at
 * (with in-memory session fallback when pos_devices table is not migrated yet).
 */
export async function recordPosHeartbeat(
  { deviceId = null, deviceName = null, portal = "pos", staffId = null, role = "staff", storeId = null } = {},
  dbClient = supabase
) {
  const nowIso = new Date().toISOString();
  const cleanName = String(deviceName || `${String(portal || "pos").toUpperCase()} Terminal (${role})`).slice(0, 80);

  const recordRuntimeFallback = (idOverride = null, errMsg = null) => {
    const fallbackId = idOverride || deviceId || `mem_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    if (dbClient === supabase) {
      runtimeHeartbeatMap.set(cleanName, {
        id: fallbackId,
        device_name: cleanName,
        last_seen_at: nowIso,
        is_activated: true
      });
    }
    return {
      recorded: true,
      persisted: false,
      schemaPending: true,
      deviceId: fallbackId,
      deviceName: cleanName,
      last_seen_at: nowIso,
      ...(errMsg ? { dbNotice: errMsg } : {})
    };
  };

  try {
    if (deviceId) {
      const { data: existing, error: findErr } = await dbClient
        .from("pos_devices")
        .select("id")
        .eq("id", deviceId)
        .limit(1);
      if (findErr) {
        if (isMissingSchemaError(findErr)) return recordRuntimeFallback(deviceId, findErr.message);
      } else if (Array.isArray(existing) && existing.length > 0) {
        const { error: updErr } = await dbClient
          .from("pos_devices")
          .update({ last_seen_at: nowIso, updated_at: nowIso })
          .eq("id", deviceId);
        if (!updErr) {
          return { recorded: true, persisted: true, deviceId, deviceName: cleanName, last_seen_at: nowIso };
        }
        if (isMissingSchemaError(updErr)) return recordRuntimeFallback(deviceId, updErr.message);
      }
    }

    const { data: byName, error: nameErr } = await dbClient
      .from("pos_devices")
      .select("id, device_name")
      .eq("device_name", cleanName)
      .limit(1);

    if (nameErr) {
      if (isMissingSchemaError(nameErr)) return recordRuntimeFallback(null, nameErr.message);
      return recordRuntimeFallback(null, nameErr.message);
    }

    if (Array.isArray(byName) && byName.length > 0) {
      const { error: updErr } = await dbClient
        .from("pos_devices")
        .update({ last_seen_at: nowIso, updated_at: nowIso, is_activated: true })
        .eq("id", byName[0].id);
      if (!updErr) {
        return { recorded: true, persisted: true, deviceId: byName[0].id, deviceName: cleanName, last_seen_at: nowIso };
      }
      return recordRuntimeFallback(byName[0].id, updErr.message);
    }

    const newId = crypto.randomUUID();
    const activationCode = `HB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const { error: insErr } = await dbClient.from("pos_devices").insert([
      {
        id: newId,
        store_id: storeId || null,
        device_name: cleanName,
        activation_code: activationCode,
        is_activated: true,
        printer_config: { portal, role, staff_id: staffId },
        last_seen_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso
      }
    ]);
    if (insErr) {
      return recordRuntimeFallback(newId, insErr.message);
    }
    return { recorded: true, persisted: true, deviceId: newId, deviceName: cleanName, last_seen_at: nowIso };
  } catch (err) {
    console.warn("[POS Heartbeat Notice]:", err.message);
    return recordRuntimeFallback(null, err.message);
  }
}

export async function getPosHeartbeatStatus(dbClient = supabase, nowMs = Date.now()) {
  try {
    const { data, error } = await dbClient
      .from("pos_devices")
      .select("id, device_name, last_seen_at, is_activated")
      .order("last_seen_at", { ascending: false })
      .limit(20);
    if (error) {
      const fallbackDevices = dbClient === supabase ? Array.from(runtimeHeartbeatMap.values()) : [];
      return {
        ...evaluatePosHeartbeat(fallbackDevices, nowMs),
        schemaPending: isMissingSchemaError(error)
      };
    }
    return {
      ...evaluatePosHeartbeat(data || [], nowMs),
      schemaPending: false
    };
  } catch {
    const fallbackDevices = dbClient === supabase ? Array.from(runtimeHeartbeatMap.values()) : [];
    return {
      ...evaluatePosHeartbeat(fallbackDevices, nowMs),
      schemaPending: true
    };
  }
}

/**
 * Determines whether an order is an external customer order (Website / Table QR)
 * that should trigger owner alerts and unaccepted-order watchdog escalation.
 * Mirrors canonical classification rules in frontend/src/lib/order-source.js
 * without cross-directory runtime coupling on Vercel serverless.
 */
export function isAlertableOnlineOrder(order) {
  if (!order || typeof order !== "object") return false;

  const explicitSource = String(order.order_source || "").toLowerCase().trim();
  if (["website", "website_delivery", "website_pickup", "table_qr", "online"].includes(explicitSource)) {
    return true;
  }
  if (["pos", "pos_dine_in", "pos_takeaway", "pos_delivery"].includes(explicitSource)) {
    return false;
  }

  const notes = String(order.notes || "").trim();
  const orderType = String(order.order_type || "").toLowerCase().trim();
  const idempotencyKey = String(order.idempotency_key || "").trim();

  // Explicit [SOURCE: ...] tag takes highest priority
  const sourceTagMatch = notes.match(/\[SOURCE:\s*([a-z_]+)\]/i);
  if (sourceTagMatch) {
    const rawTag = sourceTagMatch[1].toLowerCase().trim();
    if (rawTag === "pos") return false;
    if (rawTag === "website" || rawTag === "table_qr") return true;
  }

  // Explicit POS / Cashier markers are never external
  const hasExplicitPosMarkers =
    /\[WAITER:\s*[^\]]+\]/i.test(notes) ||
    notes.includes("[HOLD_ORDER]") ||
    notes.includes("[BILLED_UNPAID]") ||
    notes.includes("[FINAL_BILL]") ||
    /\[DELIVERY\]\s*Place:/i.test(notes) ||
    idempotencyKey.startsWith("pos_") ||
    idempotencyKey.startsWith("adm_");

  if (hasExplicitPosMarkers || order._createdByStaff === true) {
    return false;
  }

  // Table QR orders
  const tableNum =
    order.table_number !== null && order.table_number !== undefined
      ? Number(order.table_number)
      : null;
  const isTableType =
    orderType === "table" || orderType === "dine_in" || (tableNum !== null && !isNaN(tableNum) && tableNum > 0);
  if (isTableType) {
    const hasRoundTag = /\[ROUND:\s*\d+\]/i.test(notes);
    const hasParentTag = /\[PARENT_ORDER_ID:\s*([^\]|]+)\]/i.test(notes);
    const isTableQrIdemp = idempotencyKey.startsWith("table_") || idempotencyKey.startsWith("tbl_");
    return hasRoundTag || hasParentTag || isTableQrIdemp;
  }

  // Website Delivery markers
  if (orderType === "delivery" || notes.includes("[DELIVERY]")) {
    const hasWebsiteMarkers =
      /Selected Area:/i.test(notes) ||
      /Distance:\s*[\d.]+\s*km/i.test(notes) ||
      (order.latitude != null && order.longitude != null && !isNaN(Number(order.latitude)) && !isNaN(Number(order.longitude))) ||
      order.location_verified === true ||
      /\[EMAIL:\s*[^\]|]+\]/i.test(notes) ||
      /\[PAYMENT:\s*Online\s*\(Razorpay\)/i.test(notes) ||
      Boolean(order.user_id && String(order.user_id).trim() !== "") ||
      Boolean(order.delivery_notes && String(order.delivery_notes).trim() !== "") ||
      order._createdByStaff === false;
    return hasWebsiteMarkers;
  }

  // Website Pickup markers
  if (orderType === "pickup" || notes.includes("[SELF PICKUP]")) {
    const isWalkIn =
      (order.customer_name || "").trim().toLowerCase() === "walk-in guest" ||
      (order.customer_phone || "").trim() === "9999999999";
    if (isWalkIn) return false;

    const hasWebsitePickupMarkers =
      /\[EMAIL:\s*[^\]|]+\]/i.test(notes) ||
      /\[PAYMENT:\s*(Online|Cash on Delivery|Pay at Restaurant|Card|UPI)/i.test(notes) ||
      Boolean(order.user_id && String(order.user_id).trim() !== "") ||
      order._createdByStaff === false;
    return hasWebsitePickupMarkers;
  }

  return false;
}

/**
 * Sends instant owner email notification when a new Website/Online order is placed.
 * Fail-safe: never throws to caller.
 */
export async function sendNewOrderOwnerAlert(order, deps = {}) {
  try {
    if (!order || !isAlertableOnlineOrder(order)) {
      return { triggered: false, skipped: true, reason: "NOT_EXTERNAL_ONLINE_ORDER" };
    }

    const dbClient = deps.dbClient || supabase;
    const settings = deps.settings || (await getAlertSettings(dbClient));
    if (!settings.notify_on_new_online_order) {
      return { triggered: false, skipped: true, reason: "NEW_ORDER_ALERT_DISABLED" };
    }

    const recipients = normalizeRecipientList(settings.admin_alert_emails);
    if (recipients.length === 0) {
      return { triggered: false, skipped: true, reason: "NO_RECIPIENTS" };
    }

    const emailPayload = buildNewOnlineOrderEmail(order, { adminUrl: deps.adminUrl });
    const sender = deps.sendEmailImpl || sendEmail;
    const emailResult = await sender({
      to: recipients,
      subject: emailPayload.subject,
      html: emailPayload.html,
      text: emailPayload.text,
      eventType: "new_order",
      referenceId: String(order.id || order.order_number || ""),
      dbClient,
      fetchImpl: deps.fetchImpl,
      apiKey: deps.apiKey,
      fromEmail: deps.fromEmail
    });

    return {
      triggered: true,
      orderId: order.id || null,
      orderNumber: order.order_number || null,
      emailResult
    };
  } catch (err) {
    console.warn("[New Order Owner Alert Warning]:", err.message);
    return { triggered: false, error: err.message };
  }
}

/**
 * Pure helper: evaluates stock_items against min_stock / min_qty and cooldown anti-spam window.
 */
export function evaluateLowStockCandidates(items = [], nowMs = Date.now(), cooldownHours = 12) {
  const list = Array.isArray(items) ? items : [];
  const cooldownMs = Math.max(1, Number(cooldownHours) || 12) * 3600 * 1000;

  const candidates = [];
  const skippedCooldown = [];
  let healthyCount = 0;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rawQty = Number(item.qty ?? item.current_qty ?? item.storedQty ?? 0);
    const qty = Number.isFinite(rawQty) ? rawQty : 0;
    const rawMin = Number(item.min_stock ?? item.min_qty ?? item.min ?? 5);
    const minStock = Number.isFinite(rawMin) ? rawMin : 5;

    if (qty > minStock) {
      healthyCount++;
      continue;
    }

    const normalized = {
      id: item.id || null,
      sku: item.sku || "",
      name: item.name || "Unnamed Stock Item",
      category: item.category || "",
      unit: item.unit || "pcs",
      qty,
      current_qty: qty,
      min_stock: minStock,
      supplier: item.supplier || "",
      severity: qty <= 0 ? "out_of_stock" : "low_stock",
      last_low_stock_alert_at: item.last_low_stock_alert_at || null
    };

    const lastAlertMs = item.last_low_stock_alert_at
      ? new Date(item.last_low_stock_alert_at).getTime()
      : null;

    if (lastAlertMs !== null && Number.isFinite(lastAlertMs) && nowMs - lastAlertMs < cooldownMs) {
      skippedCooldown.push({
        ...normalized,
        cooldownRemainingMinutes: Math.ceil((cooldownMs - (nowMs - lastAlertMs)) / 60000)
      });
      continue;
    }

    candidates.push(normalized);
  }

  return { candidates, skippedCooldown, healthyCount };
}

/**
 * Checks stock_items (all or filtered by IDs/names), enforces cooldown anti-spam,
 * emails Owner/Admin, and stamps last_low_stock_alert_at on alerted items.
 */
export async function checkAndTriggerLowStockAlerts(itemIdsOrNames = null, deps = {}) {
  try {
    const dbClient = deps.dbClient || supabase;
    const nowMs = typeof deps.nowMs === "number" ? deps.nowMs : Date.now();
    const force = Boolean(deps.force);
    const settings = deps.settings || (await getAlertSettings(dbClient));

    if (!settings.notify_on_low_stock && !force) {
      return { triggered: false, skipped: true, reason: "LOW_STOCK_ALERTS_DISABLED", candidates: [] };
    }

    const { data: allItems, error } = await dbClient
      .from("stock_items")
      .select("*");
    if (error) {
      return { triggered: false, error: error.message, candidates: [] };
    }

    let targetItems = (Array.isArray(allItems) ? allItems : []).map((item) => {
      if (!item.last_low_stock_alert_at && dbClient === supabase && item.id && runtimeLowStockAlertAt.has(String(item.id))) {
        return { ...item, last_low_stock_alert_at: runtimeLowStockAlertAt.get(String(item.id)) };
      }
      return item;
    });
    if (Array.isArray(itemIdsOrNames) && itemIdsOrNames.length > 0) {
      const normalizedKeys = new Set(
        itemIdsOrNames.map((v) => String(v || "").trim().toLowerCase()).filter(Boolean)
      );
      if (normalizedKeys.size > 0) {
        targetItems = targetItems.filter((item) => {
          const idKey = String(item.id || "").trim().toLowerCase();
          const nameKey = String(item.name || "").trim().toLowerCase();
          const skuKey = String(item.sku || "").trim().toLowerCase();
          return normalizedKeys.has(idKey) || normalizedKeys.has(nameKey) || normalizedKeys.has(skuKey);
        });
      }
    }

    const cooldownHours = force ? 0 : settings.low_stock_alert_cooldown_hours;
    const evalResult = force
      ? {
          candidates: evaluateLowStockCandidates(
            targetItems.map((i) => ({ ...i, last_low_stock_alert_at: null })),
            nowMs,
            1
          ).candidates,
          skippedCooldown: [],
          healthyCount: 0
        }
      : evaluateLowStockCandidates(targetItems, nowMs, cooldownHours);

    if (evalResult.candidates.length === 0) {
      return {
        triggered: false,
        alertedCount: 0,
        candidates: [],
        skippedCooldown: evalResult.skippedCooldown,
        healthyCount: evalResult.healthyCount
      };
    }

    const recipients = normalizeRecipientList(settings.admin_alert_emails);
    const hasOutOfStock = evalResult.candidates.some((c) => c.severity === "out_of_stock");
    const emailPayload = buildLowStockAlertEmail(evalResult.candidates, {
      adminUrl: deps.adminUrl,
      triggerSource: deps.triggerSource || "Automated Inventory Monitor"
    });

    const sender = deps.sendEmailImpl || sendEmail;
    const emailResult = await sender({
      to: recipients,
      subject: emailPayload.subject,
      html: emailPayload.html,
      text: emailPayload.text,
      eventType: hasOutOfStock ? "out_of_stock" : "low_stock",
      referenceId: evalResult.candidates
        .map((c) => c.id || c.name)
        .slice(0, 5)
        .join(","),
      dbClient,
      fetchImpl: deps.fetchImpl,
      apiKey: deps.apiKey,
      fromEmail: deps.fromEmail
    });

    if (emailResult.success) {
      const stampedAt = new Date(nowMs).toISOString();
      for (const item of evalResult.candidates) {
        if (!item.id) continue;
        try {
          const { error: updErr } = await dbClient
            .from("stock_items")
            .update({ last_low_stock_alert_at: stampedAt })
            .eq("id", item.id);
          if (updErr && dbClient === supabase) {
            runtimeLowStockAlertAt.set(String(item.id), stampedAt);
          }
        } catch (updErr) {
          if (dbClient === supabase) {
            runtimeLowStockAlertAt.set(String(item.id), stampedAt);
          }
          if (!isMissingSchemaError(updErr)) {
            console.warn("[Low Stock Cooldown Stamp Notice]:", updErr.message);
          }
        }
      }
    }

    return {
      triggered: Boolean(emailResult.success),
      alertedCount: evalResult.candidates.length,
      candidates: evalResult.candidates,
      skippedCooldown: evalResult.skippedCooldown,
      emailResult
    };
  } catch (err) {
    console.warn("[Low-Stock Alert Trigger Error]:", err.message);
    return { triggered: false, error: err.message, candidates: [] };
  }
}

/**
 * Pure helper: detects unaccepted Website/Table QR orders exceeding 3m urgent / 7m critical thresholds
 * and evaluates POS terminal heartbeat staleness.
 */
export function evaluateUnacceptedOrders(
  orders = [],
  posLastSeenAt = null,
  settings = DEFAULT_ALERT_SETTINGS,
  nowMs = Date.now()
) {
  const cfg = sanitizeAlertSettings(settings, DEFAULT_ALERT_SETTINGS);
  const staleThresholdMs = Math.max(2, cfg.unaccepted_order_alert_minutes) * 60 * 1000;
  const maxOrderAgeMinutes = Number(settings?.max_order_age_minutes) || 180;

  const posTs = posLastSeenAt ? new Date(posLastSeenAt).getTime() : null;
  const posOffline = posTs === null || !Number.isFinite(posTs) || nowMs - posTs > staleThresholdMs;

  const escalations = [];
  const list = Array.isArray(orders) ? orders : [];

  for (const order of list) {
    if (!order || typeof order !== "object") continue;
    const status = String(order.status || "").toLowerCase().trim();
    if (status !== "pending") continue;
    if (order.accepted_at) continue;
    if (!isAlertableOnlineOrder(order)) continue;

    const createdMs = order.created_at ? new Date(order.created_at).getTime() : null;
    if (createdMs === null || !Number.isFinite(createdMs)) continue;

    const ageMinutes = (nowMs - createdMs) / 60000;
    if (ageMinutes < cfg.unaccepted_order_alert_minutes) continue;
    if (ageMinutes > maxOrderAgeMinutes) continue;

    const alertCount = Number(order.alert_sent_count || 0);
    if (alertCount >= 2) continue;

    let severity = null;
    let nextAlertCount = alertCount;

    if (ageMinutes >= cfg.unaccepted_order_critical_minutes && alertCount < 2) {
      severity = "critical";
      nextAlertCount = 2;
    } else if (ageMinutes >= cfg.unaccepted_order_alert_minutes && alertCount < 1) {
      severity = "urgent";
      nextAlertCount = 1;
    }

    if (severity) {
      escalations.push({
        order,
        severity,
        nextAlertCount,
        waitMinutes: Math.floor(ageMinutes),
        posOffline,
        posLastSeenAt: posLastSeenAt || null
      });
    }
  }

  return {
    escalations,
    posOffline,
    posLastSeenAt: posLastSeenAt || null,
    evaluatedCount: list.length
  };
}

/**
 * Executes the Unaccepted Order & POS-Closed Watchdog sweep.
 */
export async function runOrderWatchdog(deps = {}) {
  const dbClient = deps.dbClient || supabase;
  const nowMs = typeof deps.nowMs === "number" ? deps.nowMs : Date.now();
  const settings = deps.settings || (await getAlertSettings(dbClient));
  const heartbeat = deps.heartbeat || (await getPosHeartbeatStatus(dbClient, nowMs));

  const lookbackIso = new Date(nowMs - 3 * 3600 * 1000).toISOString();
  const { data: pendingOrders, error } = await dbClient
    .from("orders")
    .select("*, items:order_items(*)")
    .eq("status", "pending")
    .gte("created_at", lookbackIso)
    .order("created_at", { ascending: true })
    .limit(100);

  if (error) {
    return {
      success: false,
      error: error.message,
      posOffline: !heartbeat.isOnline,
      escalatedCount: 0,
      escalations: []
    };
  }

  const normalizedPending = (pendingOrders || []).map((ord) => {
    if (
      (ord.alert_sent_count === undefined || ord.alert_sent_count === null) &&
      dbClient === supabase &&
      ord.id &&
      runtimeOrderAlertCounts.has(String(ord.id))
    ) {
      return { ...ord, alert_sent_count: runtimeOrderAlertCounts.get(String(ord.id)) };
    }
    return ord;
  });

  const evaluation = evaluateUnacceptedOrders(
    normalizedPending,
    heartbeat.latestLastSeenAt,
    settings,
    nowMs
  );

  const recipients = normalizeRecipientList(settings.admin_alert_emails);
  const sender = deps.sendEmailImpl || sendEmail;
  const results = [];

  for (const item of evaluation.escalations) {
    const emailPayload = buildUnacceptedOrderEscalationEmail(item.order, {
      waitMinutes: item.waitMinutes,
      severity: item.severity,
      posOffline: item.posOffline,
      posLastSeenAt: item.posLastSeenAt,
      adminUrl: deps.adminUrl
    });

    const emailResult = await sender({
      to: recipients,
      subject: emailPayload.subject,
      html: emailPayload.html,
      text: emailPayload.text,
      eventType: item.severity === "critical" ? "unaccepted_critical" : "unaccepted_escalation",
      referenceId: String(item.order.id || item.order.order_number || ""),
      dbClient,
      fetchImpl: deps.fetchImpl,
      apiKey: deps.apiKey,
      fromEmail: deps.fromEmail
    });

    if (emailResult.success && item.order.id) {
      try {
        const { error: updErr } = await dbClient
          .from("orders")
          .update({
            alert_sent_count: item.nextAlertCount,
            last_alert_sent_at: new Date(nowMs).toISOString()
          })
          .eq("id", item.order.id);
        if (updErr && dbClient === supabase) {
          runtimeOrderAlertCounts.set(String(item.order.id), item.nextAlertCount);
        }
      } catch (updErr) {
        if (dbClient === supabase) {
          runtimeOrderAlertCounts.set(String(item.order.id), item.nextAlertCount);
        }
        if (!isMissingSchemaError(updErr)) {
          console.warn("[Watchdog Order Alert Count Notice]:", updErr.message);
        }
      }
    }

    results.push({
      orderId: item.order.id,
      orderNumber: item.order.order_number,
      severity: item.severity,
      waitMinutes: item.waitMinutes,
      posOffline: item.posOffline,
      emailSent: Boolean(emailResult.success),
      emailStatus: emailResult.status
    });
  }

  return {
    success: true,
    posOffline: evaluation.posOffline,
    posLastSeenAt: evaluation.posLastSeenAt,
    checkedCount: evaluation.evaluatedCount,
    escalatedCount: results.length,
    escalations: results
  };
}

/**
 * Executes the Daily Low-Stock & 24h Sales Morning Digest email.
 */
export async function runDailyLowStockDigest(deps = {}) {
  const dbClient = deps.dbClient || supabase;
  const nowMs = typeof deps.nowMs === "number" ? deps.nowMs : Date.now();
  const force = Boolean(deps.force);
  const settings = deps.settings || (await getAlertSettings(dbClient));

  if (!settings.daily_digest_enabled && !force) {
    return { success: true, skipped: true, reason: "DAILY_DIGEST_DISABLED" };
  }

  const { data: stockItems } = await dbClient.from("stock_items").select("*");
  const allStock = Array.isArray(stockItems) ? stockItems : [];
  const lowStockItems = allStock
    .map((item) => {
      const qty = Number(item.qty ?? item.current_qty ?? 0) || 0;
      const minStock = Number(item.min_stock ?? item.min_qty ?? 5) || 5;
      return {
        id: item.id,
        name: item.name,
        category: item.category || "",
        unit: item.unit || "pcs",
        qty,
        current_qty: qty,
        min_stock: minStock,
        supplier: item.supplier || ""
      };
    })
    .filter((i) => i.qty <= i.min_stock)
    .sort((a, b) => a.qty - b.qty);

  const outOfStockItems = lowStockItems.filter((i) => i.qty <= 0);

  const sinceIso = new Date(nowMs - 24 * 3600 * 1000).toISOString();
  const { data: recentOrders } = await dbClient
    .from("orders")
    .select("id, total_amount, status, payment_method")
    .gte("created_at", sinceIso)
    .limit(2000);

  let totalOrders = 0;
  let grossRevenue = 0;
  let cashRevenue = 0;
  let onlineRevenue = 0;

  for (const ord of recentOrders || []) {
    if (String(ord.status || "").toLowerCase() === "cancelled") continue;
    const amt = Number(ord.total_amount) || 0;
    totalOrders++;
    grossRevenue += amt;
    if (String(ord.payment_method || "").toLowerCase() === "cash") cashRevenue += amt;
    else onlineRevenue += amt;
  }

  const yesterdaySales = {
    totalOrders,
    grossRevenue: Math.round(grossRevenue * 100) / 100,
    cashRevenue: Math.round(cashRevenue * 100) / 100,
    onlineRevenue: Math.round(onlineRevenue * 100) / 100
  };

  const emailPayload = buildDailyDigestEmail(
    { lowStockItems, outOfStockItems, yesterdaySales },
    { adminUrl: deps.adminUrl }
  );

  const recipients = normalizeRecipientList(settings.admin_alert_emails);
  const sender = deps.sendEmailImpl || sendEmail;
  const emailResult = await sender({
    to: recipients,
    subject: emailPayload.subject,
    html: emailPayload.html,
    text: emailPayload.text,
    eventType: "daily_digest",
    referenceId: new Date(nowMs).toISOString().slice(0, 10),
    dbClient,
    fetchImpl: deps.fetchImpl,
    apiKey: deps.apiKey,
    fromEmail: deps.fromEmail
  });

  return {
    success: Boolean(emailResult.success),
    lowStockCount: lowStockItems.length,
    outOfStockCount: outOfStockItems.length,
    yesterdaySales,
    emailResult
  };
}
