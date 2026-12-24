/**
 * @limra/api — Alert Settings, POS Heartbeat, Low-Stock Monitor & Order Watchdog
 */

import crypto from "node:crypto";
import { getOrderSource, ORDER_SOURCES } from "@limra/shared";
import { isMissingSchemaError, supabase, type DynamicSupabaseClient } from "./supabase.js";
import {
  buildDailyDigestEmail,
  buildLowStockAlertEmail,
  buildNewOnlineOrderEmail,
  buildUnacceptedOrderEscalationEmail,
  normalizeRecipientList,
  sendEmail,
} from "./mailer.js";

export const MIGRATION_FILE_REF =
  "database/migrations/20261215000000_alerts_watchdog_and_granular_rbac.sql";

export interface AlertSettings {
  admin_alert_emails: string[];
  notify_on_new_online_order: boolean;
  unaccepted_order_alert_minutes: number;
  unaccepted_order_critical_minutes: number;
  notify_on_low_stock: boolean;
  low_stock_alert_cooldown_hours: number;
  daily_digest_enabled: boolean;
  daily_digest_time: string;
  store_accepting_online_orders: boolean;
}

export const DEFAULT_ALERT_SETTINGS: Readonly<AlertSettings> = Object.freeze({
  admin_alert_emails: ["limrarestaurant99@gmail.com"],
  notify_on_new_online_order: true,
  unaccepted_order_alert_minutes: 3,
  unaccepted_order_critical_minutes: 7,
  notify_on_low_stock: true,
  low_stock_alert_cooldown_hours: 12,
  daily_digest_enabled: true,
  daily_digest_time: "09:00",
  store_accepting_online_orders: true,
});

const ALERT_SETTING_COLUMNS = [
  "admin_alert_emails",
  "notify_on_new_online_order",
  "unaccepted_order_alert_minutes",
  "unaccepted_order_critical_minutes",
  "notify_on_low_stock",
  "low_stock_alert_cooldown_hours",
  "daily_digest_enabled",
  "daily_digest_time",
  "store_accepting_online_orders",
] as const;

let runtimeSettingsOverride: (AlertSettings & { updated_at: string }) | null = null;
const runtimeHeartbeatMap = new Map<
  string,
  { id: string; device_name: string; last_seen_at: string; is_activated: boolean }
>();
const runtimeLowStockAlertAt = new Map<string, string>();
const runtimeOrderAlertCounts = new Map<string, number>();

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function toBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1 || value === "1") return true;
  if (value === "false" || value === 0 || value === "0") return false;
  return fallback;
}

function sanitizeTimeHHMM(value: unknown, fallback = "09:00"): string {
  const clean = String(value || "").trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(clean) ? clean : fallback;
}

export function sanitizeAlertSettings(
  raw: Record<string, unknown> = {},
  base: AlertSettings = DEFAULT_ALERT_SETTINGS
): AlertSettings {
  const defaults = { ...DEFAULT_ALERT_SETTINGS, ...base };
  const emails =
    raw["admin_alert_emails"] !== undefined
      ? normalizeRecipientList(raw["admin_alert_emails"])
      : normalizeRecipientList(defaults.admin_alert_emails);

  const alertMinutes = clampInt(
    raw["unaccepted_order_alert_minutes"] ?? defaults.unaccepted_order_alert_minutes,
    DEFAULT_ALERT_SETTINGS.unaccepted_order_alert_minutes,
    1,
    120
  );
  const rawCritical = clampInt(
    raw["unaccepted_order_critical_minutes"] ?? defaults.unaccepted_order_critical_minutes,
    DEFAULT_ALERT_SETTINGS.unaccepted_order_critical_minutes,
    1,
    240
  );
  const criticalMinutes = Math.max(alertMinutes + 1, rawCritical);

  return {
    admin_alert_emails: emails,
    notify_on_new_online_order: toBool(
      raw["notify_on_new_online_order"],
      defaults.notify_on_new_online_order
    ),
    unaccepted_order_alert_minutes: alertMinutes,
    unaccepted_order_critical_minutes: criticalMinutes,
    notify_on_low_stock: toBool(raw["notify_on_low_stock"], defaults.notify_on_low_stock),
    low_stock_alert_cooldown_hours: clampInt(
      raw["low_stock_alert_cooldown_hours"] ?? defaults.low_stock_alert_cooldown_hours,
      DEFAULT_ALERT_SETTINGS.low_stock_alert_cooldown_hours,
      1,
      168
    ),
    daily_digest_enabled: toBool(raw["daily_digest_enabled"], defaults.daily_digest_enabled),
    daily_digest_time: sanitizeTimeHHMM(raw["daily_digest_time"], defaults.daily_digest_time),
    store_accepting_online_orders: toBool(
      raw["store_accepting_online_orders"],
      defaults.store_accepting_online_orders
    ),
  };
}

export async function getAlertSettings(
  dbClient: DynamicSupabaseClient = supabase
): Promise<AlertSettings & { updated_at: string | null; _schemaReady: boolean }> {
  let row: Record<string, unknown> | null = null;
  let updatedAt: string | null = null;
  let hasAlertColumnsInDb = false;

  try {
    const { data, error } = await dbClient.from("store_settings").select("*").limit(1);
    if (!error && Array.isArray(data) && data.length > 0 && data[0]) {
      row = data[0] as Record<string, unknown>;
      updatedAt = (row["updated_at"] as string) || null;
      if (
        row["admin_alert_emails"] !== undefined ||
        row["store_accepting_online_orders"] !== undefined
      ) {
        hasAlertColumnsInDb = true;
      }
    }
  } catch {
    // Fallback
  }

  if (!hasAlertColumnsInDb) {
    try {
      const { data, error } = await dbClient.from("printer_settings").select("*").limit(1);
      if (!error && Array.isArray(data) && data.length > 0 && data[0]) {
        const ps = data[0] as Record<string, unknown>;
        row = { ...ps, ...(row || {}) };
        updatedAt = updatedAt || (ps["updated_at"] as string) || null;
        if (
          ps["admin_alert_emails"] !== undefined ||
          ps["store_accepting_online_orders"] !== undefined
        ) {
          hasAlertColumnsInDb = true;
        }
      }
    } catch {
      // Fallback
    }
  }

  const envFallbackEmails = normalizeRecipientList(process.env["ADMIN_ALERT_EMAILS"] || "");
  const baseDefaults: AlertSettings = {
    ...DEFAULT_ALERT_SETTINGS,
    ...(envFallbackEmails.length > 0 ? { admin_alert_emails: envFallbackEmails } : {}),
  };

  const effectiveSource =
    !hasAlertColumnsInDb && runtimeSettingsOverride
      ? { ...(row || {}), ...runtimeSettingsOverride }
      : row || {};

  const merged = sanitizeAlertSettings(effectiveSource, baseDefaults);
  if (merged.admin_alert_emails.length === 0 && envFallbackEmails.length > 0) {
    merged.admin_alert_emails = envFallbackEmails;
  }

  return {
    ...merged,
    updated_at: (!hasAlertColumnsInDb && runtimeSettingsOverride?.updated_at) || updatedAt,
    _schemaReady: hasAlertColumnsInDb,
  };
}

export async function saveAlertSettings(
  patch: Record<string, unknown> = {},
  dbClient: DynamicSupabaseClient = supabase
) {
  const current = await getAlertSettings(dbClient);
  const next = sanitizeAlertSettings(patch, current);
  const nowIso = new Date().toISOString();

  const dbPatch: Record<string, unknown> = { updated_at: nowIso };
  for (const col of ALERT_SETTING_COLUMNS) {
    dbPatch[col] = next[col];
  }

  let persisted = false;
  let schemaPending = false;
  let lastError: string | null = null;

  try {
    const { data: existingStores, error: selErr } = await dbClient
      .from("store_settings")
      .select("store_id")
      .limit(1);
    if (selErr) {
      lastError = selErr.message;
      if (isMissingSchemaError(selErr)) schemaPending = true;
    } else if (Array.isArray(existingStores) && existingStores.length > 0 && existingStores[0]?.store_id) {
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
      const { error } = await dbClient.from("store_settings").insert([{ ...dbPatch }]);
      if (!error) persisted = true;
      else {
        lastError = error.message;
        if (isMissingSchemaError(error)) schemaPending = true;
      }
    }
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    if (isMissingSchemaError(err)) schemaPending = true;
  }

  try {
    const { data: existingPs, error: psSelErr } = await dbClient
      .from("printer_settings")
      .select("id")
      .limit(1);
    if (!psSelErr && Array.isArray(existingPs) && existingPs.length > 0 && existingPs[0]?.id) {
      const { error } = await dbClient
        .from("printer_settings")
        .update(dbPatch)
        .eq("id", existingPs[0].id);
      if (!error) persisted = true;
      else if (isMissingSchemaError(error)) schemaPending = true;
    }
  } catch {
    // Ignore
  }

  if (!persisted) {
    runtimeSettingsOverride = { ...next, updated_at: nowIso };
  } else {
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
          warning: `Alert settings saved for this server session. Apply ${MIGRATION_FILE_REF} for permanent persistence.`,
          dbNotice: lastError || undefined,
        }),
  };
}

export function evaluatePosHeartbeat(
  devices: Array<Record<string, unknown>> = [],
  nowMs = Date.now(),
  staleThresholdMs = 3 * 60 * 1000
) {
  let latestMs: number | null = null;
  let latestIso: string | null = null;
  let activeDeviceCount = 0;

  const mapped = devices.map((d) => {
    const lastSeen = d["last_seen_at"] ? String(d["last_seen_at"]) : null;
    const ts = lastSeen ? new Date(lastSeen).getTime() : null;
    const validTs = ts !== null && Number.isFinite(ts);
    const secondsAgo = validTs ? Math.max(0, Math.round((nowMs - ts) / 1000)) : null;
    const online = validTs && nowMs - ts <= staleThresholdMs;
    if (online) activeDeviceCount++;
    if (validTs && (latestMs === null || ts > latestMs)) {
      latestMs = ts;
      latestIso = lastSeen;
    }
    return {
      id: (d["id"] as string) || null,
      device_name: String(d["device_name"] || "POS Terminal"),
      last_seen_at: lastSeen,
      seconds_ago: secondsAgo,
      is_online: online,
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
    devices: mapped,
  };
}

export async function recordPosHeartbeat(
  opts: {
    deviceId?: string | null;
    deviceName?: string | null;
    portal?: string;
    staffId?: string | null;
    role?: string;
    storeId?: string | null;
  } = {},
  dbClient: DynamicSupabaseClient = supabase
) {
  const nowIso = new Date().toISOString();
  const cleanName = String(
    opts.deviceName || `${String(opts.portal || "pos").toUpperCase()} Terminal (${opts.role || "staff"})`
  ).slice(0, 80);

  const fallback = (idOverride: string | null = null, errMsg: string | null = null) => {
    const fallbackId =
      idOverride ||
      opts.deviceId ||
      `mem_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    runtimeHeartbeatMap.set(cleanName, {
      id: fallbackId,
      device_name: cleanName,
      last_seen_at: nowIso,
      is_activated: true,
    });
    return {
      recorded: true,
      persisted: false,
      schemaPending: true,
      deviceId: fallbackId,
      deviceName: cleanName,
      last_seen_at: nowIso,
      ...(errMsg ? { dbNotice: errMsg } : {}),
    };
  };

  try {
    if (opts.deviceId) {
      const { data: existing, error: findErr } = await dbClient
        .from("pos_devices")
        .select("id")
        .eq("id", opts.deviceId)
        .limit(1);
      if (findErr && isMissingSchemaError(findErr)) {
        return fallback(opts.deviceId, findErr.message);
      }
      if (Array.isArray(existing) && existing.length > 0) {
        const { error: updErr } = await dbClient
          .from("pos_devices")
          .update({ last_seen_at: nowIso, updated_at: nowIso })
          .eq("id", opts.deviceId);
        if (!updErr) {
          return {
            recorded: true,
            persisted: true,
            deviceId: opts.deviceId,
            deviceName: cleanName,
            last_seen_at: nowIso,
          };
        }
        if (isMissingSchemaError(updErr)) return fallback(opts.deviceId, updErr.message);
      }
    }

    const { data: byName, error: nameErr } = await dbClient
      .from("pos_devices")
      .select("id, device_name")
      .eq("device_name", cleanName)
      .limit(1);

    if (nameErr) return fallback(null, nameErr.message);

    if (Array.isArray(byName) && byName.length > 0 && byName[0]?.id) {
      const { error: updErr } = await dbClient
        .from("pos_devices")
        .update({ last_seen_at: nowIso, updated_at: nowIso, is_activated: true })
        .eq("id", byName[0].id);
      if (!updErr) {
        return {
          recorded: true,
          persisted: true,
          deviceId: byName[0].id,
          deviceName: cleanName,
          last_seen_at: nowIso,
        };
      }
      return fallback(byName[0].id, updErr.message);
    }

    const newId = crypto.randomUUID();
    const { error: insErr } = await dbClient.from("pos_devices").insert([
      {
        id: newId,
        store_id: opts.storeId || null,
        device_name: cleanName,
        activation_code: `HB-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
        is_activated: true,
        printer_config: {
          portal: opts.portal || "pos",
          role: opts.role || "staff",
          staff_id: opts.staffId || null,
        },
        last_seen_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      },
    ]);
    if (insErr) return fallback(newId, insErr.message);
    return {
      recorded: true,
      persisted: true,
      deviceId: newId,
      deviceName: cleanName,
      last_seen_at: nowIso,
    };
  } catch (err) {
    return fallback(null, err instanceof Error ? err.message : String(err));
  }
}

export async function getPosHeartbeatStatus(
  dbClient: DynamicSupabaseClient = supabase,
  nowMs = Date.now()
) {
  try {
    const { data, error } = await dbClient
      .from("pos_devices")
      .select("id, device_name, last_seen_at, is_activated")
      .order("last_seen_at", { ascending: false })
      .limit(20);
    if (error) {
      return {
        ...evaluatePosHeartbeat(Array.from(runtimeHeartbeatMap.values()), nowMs),
        schemaPending: isMissingSchemaError(error),
      };
    }
    return {
      ...evaluatePosHeartbeat((data as Array<Record<string, unknown>>) || [], nowMs),
      schemaPending: false,
    };
  } catch {
    return {
      ...evaluatePosHeartbeat(Array.from(runtimeHeartbeatMap.values()), nowMs),
      schemaPending: true,
    };
  }
}

export function isAlertableOnlineOrder(order: Record<string, unknown>): boolean {
  if (!order || typeof order !== "object") return false;
  if (order["_createdByStaff"] === true) return false;
  const source = getOrderSource(order);
  return (
    source === ORDER_SOURCES.WEBSITE_DELIVERY ||
    source === ORDER_SOURCES.WEBSITE_PICKUP ||
    source === ORDER_SOURCES.TABLE_QR
  );
}

export async function sendNewOrderOwnerAlert(
  order: Record<string, unknown>,
  dbClient: DynamicSupabaseClient = supabase
) {
  try {
    if (!order || !isAlertableOnlineOrder(order)) {
      return { triggered: false, skipped: true, reason: "NOT_EXTERNAL_ONLINE_ORDER" };
    }
    const settings = await getAlertSettings(dbClient);
    if (!settings.notify_on_new_online_order) {
      return { triggered: false, skipped: true, reason: "NEW_ORDER_ALERT_DISABLED" };
    }
    const recipients = normalizeRecipientList(settings.admin_alert_emails);
    if (recipients.length === 0) {
      return { triggered: false, skipped: true, reason: "NO_RECIPIENTS" };
    }
    const emailPayload = buildNewOnlineOrderEmail(order);
    const emailResult = await sendEmail({
      to: recipients,
      subject: emailPayload.subject,
      html: emailPayload.html,
      text: emailPayload.text,
      eventType: "new_order",
      referenceId: String(order["id"] || order["order_number"] || ""),
      dbClient,
    });
    return {
      triggered: true,
      orderId: order["id"] || null,
      orderNumber: order["order_number"] || null,
      emailResult,
    };
  } catch (err) {
    return { triggered: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function checkAndTriggerLowStockAlerts(
  itemIdsOrNames: string[] | null = null,
  opts: { force?: boolean; triggerSource?: string; dbClient?: DynamicSupabaseClient } = {}
) {
  try {
    const dbClient = opts.dbClient || supabase;
    const nowMs = Date.now();
    const force = Boolean(opts.force);
    const settings = await getAlertSettings(dbClient);

    if (!settings.notify_on_low_stock && !force) {
      return { triggered: false, skipped: true, reason: "LOW_STOCK_ALERTS_DISABLED", candidates: [] };
    }

    const { data: allItems, error } = await dbClient.from("stock_items").select("*");
    if (error) {
      return { triggered: false, error: error.message, candidates: [] };
    }

    let targetItems = (Array.isArray(allItems) ? allItems : []) as Array<Record<string, unknown>>;
    if (Array.isArray(itemIdsOrNames) && itemIdsOrNames.length > 0) {
      const normalizedKeys = new Set(
        itemIdsOrNames.map((v) => String(v || "").trim().toLowerCase()).filter(Boolean)
      );
      if (normalizedKeys.size > 0) {
        targetItems = targetItems.filter((item) => {
          const idKey = String(item["id"] || "").trim().toLowerCase();
          const nameKey = String(item["name"] || "").trim().toLowerCase();
          const skuKey = String(item["sku"] || "").trim().toLowerCase();
          return normalizedKeys.has(idKey) || normalizedKeys.has(nameKey) || normalizedKeys.has(skuKey);
        });
      }
    }

    const cooldownMs = Math.max(1, settings.low_stock_alert_cooldown_hours) * 3600 * 1000;
    const candidates: Array<Record<string, unknown>> = [];
    const skippedCooldown: Array<Record<string, unknown>> = [];
    let healthyCount = 0;

    for (const item of targetItems) {
      const qty = Number(item["qty"] ?? item["current_qty"] ?? item["storedQty"] ?? 0) || 0;
      const minStock = Number(item["min_stock"] ?? item["min_qty"] ?? item["min"] ?? 5) || 5;
      if (qty > minStock) {
        healthyCount++;
        continue;
      }
      const lastAlertIso =
        (item["last_low_stock_alert_at"] as string) ||
        (item["id"] ? runtimeLowStockAlertAt.get(String(item["id"])) : undefined) ||
        null;
      const lastAlertMs = lastAlertIso ? new Date(lastAlertIso).getTime() : null;

      if (!force && lastAlertMs !== null && Number.isFinite(lastAlertMs) && nowMs - lastAlertMs < cooldownMs) {
        skippedCooldown.push(item);
        continue;
      }
      candidates.push({
        ...item,
        qty,
        min_stock: minStock,
        severity: qty <= 0 ? "out_of_stock" : "low_stock",
      });
    }

    if (candidates.length === 0) {
      return {
        triggered: false,
        alertedCount: 0,
        candidates: [],
        skippedCooldown,
        healthyCount,
      };
    }

    const recipients = normalizeRecipientList(settings.admin_alert_emails);
    const hasOutOfStock = candidates.some((c) => c["severity"] === "out_of_stock");
    const emailPayload = buildLowStockAlertEmail(candidates, {
      triggerSource: opts.triggerSource || "Automated Inventory Monitor",
    });

    const emailResult = await sendEmail({
      to: recipients,
      subject: emailPayload.subject,
      html: emailPayload.html,
      text: emailPayload.text,
      eventType: hasOutOfStock ? "out_of_stock" : "low_stock",
      referenceId: candidates.map((c) => c["id"] || c["name"]).slice(0, 5).join(","),
      dbClient,
    });

    if (emailResult.success) {
      const stampedAt = new Date(nowMs).toISOString();
      for (const item of candidates) {
        if (!item["id"]) continue;
        try {
          const { error: updErr } = await dbClient
            .from("stock_items")
            .update({ last_low_stock_alert_at: stampedAt })
            .eq("id", item["id"]);
          if (updErr) runtimeLowStockAlertAt.set(String(item["id"]), stampedAt);
        } catch {
          runtimeLowStockAlertAt.set(String(item["id"]), stampedAt);
        }
      }
    }

    return {
      triggered: Boolean(emailResult.success),
      alertedCount: candidates.length,
      candidates,
      skippedCooldown,
      emailResult,
    };
  } catch (err) {
    return {
      triggered: false,
      error: err instanceof Error ? err.message : String(err),
      candidates: [],
    };
  }
}

export async function runOrderWatchdog(dbClient: DynamicSupabaseClient = supabase) {
  const nowMs = Date.now();
  const settings = await getAlertSettings(dbClient);
  const heartbeat = await getPosHeartbeatStatus(dbClient, nowMs);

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
      escalations: [],
    };
  }

  const list = (pendingOrders || []) as Array<Record<string, unknown>>;
  const recipients = normalizeRecipientList(settings.admin_alert_emails);
  const results: Array<Record<string, unknown>> = [];

  for (const order of list) {
    if (order["accepted_at"] || !isAlertableOnlineOrder(order)) continue;
    const createdMs = order["created_at"] ? new Date(String(order["created_at"])).getTime() : null;
    if (!createdMs || !Number.isFinite(createdMs)) continue;
    const ageMinutes = (nowMs - createdMs) / 60000;
    if (ageMinutes < settings.unaccepted_order_alert_minutes || ageMinutes > 180) continue;

    const orderId = String(order["id"] || "");
    const alertCount = Number(
      order["alert_sent_count"] ?? (orderId ? runtimeOrderAlertCounts.get(orderId) : 0) ?? 0
    );
    if (alertCount >= 2) continue;

    let severity: "urgent" | "critical" | null = null;
    let nextCount = alertCount;
    if (ageMinutes >= settings.unaccepted_order_critical_minutes && alertCount < 2) {
      severity = "critical";
      nextCount = 2;
    } else if (ageMinutes >= settings.unaccepted_order_alert_minutes && alertCount < 1) {
      severity = "urgent";
      nextCount = 1;
    }
    if (!severity) continue;

    const emailPayload = buildUnacceptedOrderEscalationEmail(order, {
      waitMinutes: Math.floor(ageMinutes),
      severity,
      posOffline: !heartbeat.isOnline,
    });

    const emailResult = await sendEmail({
      to: recipients,
      subject: emailPayload.subject,
      html: emailPayload.html,
      text: emailPayload.text,
      eventType: severity === "critical" ? "unaccepted_critical" : "unaccepted_escalation",
      referenceId: orderId,
      dbClient,
    });

    if (emailResult.success && orderId) {
      runtimeOrderAlertCounts.set(orderId, nextCount);
      try {
        await dbClient
          .from("orders")
          .update({
            alert_sent_count: nextCount,
            last_alert_sent_at: new Date(nowMs).toISOString(),
          })
          .eq("id", orderId);
      } catch {
        // Ignore schema-pending update errors
      }
    }

    results.push({
      orderId,
      orderNumber: order["order_number"],
      severity,
      waitMinutes: Math.floor(ageMinutes),
      posOffline: !heartbeat.isOnline,
      emailSent: Boolean(emailResult.success),
      emailStatus: emailResult.status,
    });
  }

  return {
    success: true,
    posOffline: !heartbeat.isOnline,
    posLastSeenAt: heartbeat.latestLastSeenAt,
    checkedCount: list.length,
    escalatedCount: results.length,
    escalations: results,
  };
}

export async function runDailyLowStockDigest(opts: { force?: boolean; dbClient?: DynamicSupabaseClient } = {}) {
  const dbClient = opts.dbClient || supabase;
  const nowMs = Date.now();
  const force = Boolean(opts.force);
  const settings = await getAlertSettings(dbClient);

  if (!settings.daily_digest_enabled && !force) {
    return { success: true, skipped: true, reason: "DAILY_DIGEST_DISABLED" };
  }

  const { data: stockItems } = await dbClient.from("stock_items").select("*");
  const allStock = (Array.isArray(stockItems) ? stockItems : []) as Array<Record<string, unknown>>;
  const lowStockItems = allStock
    .map((item) => {
      const qty = Number(item["qty"] ?? item["current_qty"] ?? 0) || 0;
      const minStock = Number(item["min_stock"] ?? item["min_qty"] ?? 5) || 5;
      return {
        id: item["id"],
        name: item["name"],
        category: item["category"] || "",
        unit: item["unit"] || "pcs",
        qty,
        min_stock: minStock,
      };
    })
    .filter((i) => i.qty <= i.min_stock)
    .sort((a, b) => a.qty - b.qty);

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

  for (const ord of (recentOrders || []) as Array<Record<string, unknown>>) {
    if (String(ord["status"] || "").toLowerCase() === "cancelled") continue;
    const amt = Number(ord["total_amount"]) || 0;
    totalOrders++;
    grossRevenue += amt;
    if (String(ord["payment_method"] || "").toLowerCase() === "cash") cashRevenue += amt;
    else onlineRevenue += amt;
  }

  const yesterdaySales = {
    totalOrders,
    grossRevenue: Math.round(grossRevenue * 100) / 100,
    cashRevenue: Math.round(cashRevenue * 100) / 100,
    onlineRevenue: Math.round(onlineRevenue * 100) / 100,
  };

  const emailPayload = buildDailyDigestEmail({ lowStockItems, yesterdaySales });
  const recipients = normalizeRecipientList(settings.admin_alert_emails);
  const emailResult = await sendEmail({
    to: recipients,
    subject: emailPayload.subject,
    html: emailPayload.html,
    text: emailPayload.text,
    eventType: "daily_digest",
    referenceId: new Date(nowMs).toISOString().slice(0, 10),
    dbClient,
  });

  return {
    success: Boolean(emailResult.success),
    lowStockCount: lowStockItems.length,
    outOfStockCount: lowStockItems.filter((i) => i.qty <= 0).length,
    yesterdaySales,
    emailResult,
  };
}
