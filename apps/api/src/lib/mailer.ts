/**
 * @limra/api — Unified LIMRA Email & Notification Logger
 */

import crypto from "node:crypto";
import { getCircuitBreaker } from "./circuit-breaker.js";
import { isMissingSchemaError, supabase, type DynamicSupabaseClient } from "./supabase.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatCurrencyINR(amount: unknown): string {
  const num = Number(amount);
  const safe = Number.isFinite(num) ? num : 0;
  return `₹${safe.toFixed(2)}`;
}

export function normalizeRecipientList(input: unknown): string[] {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[,;\n]+/)
      : [];

  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of rawList) {
    const clean = String(item || "").trim().toLowerCase();
    if (clean && EMAIL_REGEX.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      valid.push(clean);
    }
  }
  return valid;
}

export interface EmailPayload {
  subject: string;
  html: string;
  text: string;
}

interface OrderEmailItem {
  item_name?: string;
  name?: string;
  quantity?: number;
  qty?: number;
  unit_price?: number;
  price?: number;
  line_total?: number;
}

function renderOrderItemsTable(items: OrderEmailItem[] = []): string {
  if (!Array.isArray(items) || items.length === 0) {
    return `<p style="color:#57534E;font-size:13px;">No line items attached.</p>`;
  }
  const rows = items
    .map((it) => {
      const name = escapeHtml(it.item_name || it.name || "Item");
      const qty = Number(it.quantity ?? it.qty ?? 1) || 1;
      const unitPrice = Number(it.unit_price ?? it.price ?? 0) || 0;
      const lineTotal = Number(it.line_total ?? qty * unitPrice) || 0;
      return `<tr>
        <td style="padding:8px 10px;border-bottom:1px solid #E7E2DA;font-size:13px;">${name}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #E7E2DA;font-size:13px;text-align:center;">${qty}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #E7E2DA;font-size:13px;text-align:right;">${formatCurrencyINR(lineTotal)}</td>
      </tr>`;
    })
    .join("");

  return `<table style="width:100%;border-collapse:collapse;margin:12px 0;border:1px solid #E7E2DA;">
    <thead>
      <tr style="background:#FAF8F5;">
        <th style="padding:8px 10px;text-align:left;font-size:12px;">Item</th>
        <th style="padding:8px 10px;text-align:center;font-size:12px;">Qty</th>
        <th style="padding:8px 10px;text-align:right;font-size:12px;">Amount</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function wrapEmailLayout(opts: {
  accentColor?: string;
  badgeText: string;
  title: string;
  subtitle?: string;
  bodyHtml: string;
}): string {
  const accent = opts.accentColor || "#C8860A";
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px 12px;background:#FAF8F5;font-family:sans-serif;color:#1C1917;">
  <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E7E2DA;border-radius:16px;overflow:hidden;">
    <div style="background:#1C1917;padding:20px 24px;border-bottom:4px solid ${accent};">
      <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${accent};color:#FFFFFF;font-size:11px;font-weight:700;">
        ${escapeHtml(opts.badgeText)}
      </div>
      <h1 style="margin:10px 0 4px;font-size:20px;color:#FFFFFF;">${escapeHtml(opts.title)}</h1>
      ${opts.subtitle ? `<p style="margin:0;font-size:13px;color:#D6D3D1;">${escapeHtml(opts.subtitle)}</p>` : ""}
    </div>
    <div style="padding:22px 24px;">${opts.bodyHtml}</div>
    <div style="padding:14px 24px;background:#FAF8F5;border-top:1px solid #E7E2DA;font-size:12px;color:#57534E;">
      LIMRA Restaurant · Automated Operations Alert Engine
    </div>
  </div>
</body>
</html>`;
}

export function buildNewOnlineOrderEmail(order: Record<string, unknown>): EmailPayload {
  const orderNum = String(order["order_number"] || String(order["id"] || "").slice(0, 8) || "NEW");
  const total = formatCurrencyINR(order["total_amount"] ?? 0);
  const items = Array.isArray(order["items"]) ? (order["items"] as OrderEmailItem[]) : [];
  const customerName = String(order["customer_name"] || "Guest");
  const customerPhone = String(order["customer_phone"] || "");
  const orderType = String(order["order_type"] || "delivery").toUpperCase();

  return {
    subject: `New ${orderType} Order #${orderNum} — ${total}`,
    html: wrapEmailLayout({
      badgeText: "NEW ONLINE ORDER",
      title: `Order #${orderNum} (${total})`,
      subtitle: `${customerName} · ${customerPhone}`,
      bodyHtml: `<p>Order Type: <strong>${escapeHtml(orderType)}</strong></p>
        <p>Payment: <strong>${escapeHtml(String(order["payment_method"] || "cod").toUpperCase())}</strong> (${escapeHtml(String(order["payment_status"] || "unpaid"))})</p>
        ${renderOrderItemsTable(items)}`,
    }),
    text: `New ${orderType} Order #${orderNum} (${total}) from ${customerName} (${customerPhone}).`,
  };
}

export function buildUnacceptedOrderEscalationEmail(
  order: Record<string, unknown>,
  opts: { waitMinutes?: number; severity?: string; posOffline?: boolean } = {}
): EmailPayload {
  const orderNum = String(order["order_number"] || String(order["id"] || "").slice(0, 8) || "ORDER");
  const waitMin = opts.waitMinutes ?? 3;
  const severity = String(opts.severity || "urgent").toUpperCase();
  const total = formatCurrencyINR(order["total_amount"] ?? 0);
  const items = Array.isArray(order["items"]) ? (order["items"] as OrderEmailItem[]) : [];

  return {
    subject: `[${severity}] Unaccepted Order #${orderNum} waiting ${waitMin}m (${total})`,
    html: wrapEmailLayout({
      accentColor: severity === "CRITICAL" ? "#DC2626" : "#D97706",
      badgeText: `${severity} ESCALATION`,
      title: `Order #${orderNum} Unaccepted for ${waitMin} min`,
      subtitle: opts.posOffline ? "POS Terminal appears OFFLINE" : "Action required on Cashier/Admin POS",
      bodyHtml: `<p>Customer: <strong>${escapeHtml(order["customer_name"] || "Guest")}</strong> (${escapeHtml(order["customer_phone"] || "")})</p>
        <p>Total: <strong>${total}</strong></p>
        ${renderOrderItemsTable(items)}`,
    }),
    text: `[${severity}] Order #${orderNum} (${total}) unaccepted for ${waitMin} minutes.`,
  };
}

export function buildLowStockAlertEmail(
  items: Array<Record<string, unknown>> = [],
  opts: { triggerSource?: string } = {}
): EmailPayload {
  const rows = items
    .map(
      (i) =>
        `<tr>
          <td style="padding:8px;border-bottom:1px solid #E7E2DA;">${escapeHtml(i["name"])}</td>
          <td style="padding:8px;border-bottom:1px solid #E7E2DA;">${escapeHtml(i["qty"] ?? i["current_qty"] ?? 0)} ${escapeHtml(i["unit"] || "pcs")}</td>
          <td style="padding:8px;border-bottom:1px solid #E7E2DA;">Min: ${escapeHtml(i["min_stock"] ?? i["min_qty"] ?? 0)}</td>
        </tr>`
    )
    .join("");

  return {
    subject: `Low Stock Alert: ${items.length} item(s) need restocking`,
    html: wrapEmailLayout({
      accentColor: "#D97706",
      badgeText: "LOW STOCK ALERT",
      title: `${items.length} Inventory Item(s) Below Threshold`,
      subtitle: opts.triggerSource || "Automated Inventory Monitor",
      bodyHtml: `<table style="width:100%;border-collapse:collapse;"><tbody>${rows}</tbody></table>`,
    }),
    text: `Low stock alert for ${items.length} item(s): ${items.map((i) => String(i["name"])).join(", ")}`,
  };
}

export function buildDailyDigestEmail(data: {
  lowStockItems?: Array<Record<string, unknown>>;
  outOfStockItems?: Array<Record<string, unknown>>;
  yesterdaySales?: {
    totalOrders: number;
    grossRevenue: number;
    cashRevenue: number;
    onlineRevenue: number;
  };
}): EmailPayload {
  const sales = data.yesterdaySales || {
    totalOrders: 0,
    grossRevenue: 0,
    cashRevenue: 0,
    onlineRevenue: 0,
  };
  const lowCount = data.lowStockItems?.length || 0;
  return {
    subject: `LIMRA Daily Digest — ${sales.totalOrders} Orders (${formatCurrencyINR(sales.grossRevenue)}) · ${lowCount} Low Stock`,
    html: wrapEmailLayout({
      badgeText: "DAILY DIGEST",
      title: "24h Operations & Stock Summary",
      bodyHtml: `<p>Orders: <strong>${sales.totalOrders}</strong> | Gross: <strong>${formatCurrencyINR(sales.grossRevenue)}</strong></p>
        <p>Cash: ${formatCurrencyINR(sales.cashRevenue)} | Online: ${formatCurrencyINR(sales.onlineRevenue)}</p>
        <p>Low-Stock Items: <strong>${lowCount}</strong></p>`,
    }),
    text: `Daily Digest: ${sales.totalOrders} orders, Gross ${formatCurrencyINR(sales.grossRevenue)}, ${lowCount} low-stock items.`,
  };
}

const runtimeNotificationLogs: Array<Record<string, unknown>> = [];

export function getRuntimeNotificationLogs(limit = 50): Array<Record<string, unknown>> {
  return runtimeNotificationLogs.slice(0, limit);
}

function recordRuntimeLog(entry: Record<string, unknown>): void {
  runtimeNotificationLogs.unshift(entry);
  if (runtimeNotificationLogs.length > 200) runtimeNotificationLogs.length = 200;
}

export async function logNotification(
  entry: Record<string, unknown>,
  dbClient: DynamicSupabaseClient = supabase
): Promise<{ logged: boolean; storedInMemory?: boolean; schemaPending?: boolean }> {
  try {
    const record = {
      id: entry["id"] || crypto.randomUUID(),
      event_type: String(entry["event_type"] || "test"),
      channel: String(entry["channel"] || "email"),
      recipient: String(entry["recipient"] || "unknown").slice(0, 320),
      subject: String(entry["subject"] || "").slice(0, 300),
      reference_id: entry["reference_id"] ? String(entry["reference_id"]).slice(0, 120) : null,
      status: String(entry["status"] || "sent"),
      provider: String(entry["provider"] || "resend").slice(0, 60),
      provider_response:
        entry["provider_response"] && typeof entry["provider_response"] === "object"
          ? entry["provider_response"]
          : {},
      error_message: entry["error_message"] ? String(entry["error_message"]).slice(0, 500) : null,
      created_at: entry["created_at"] || new Date().toISOString(),
    };
    const { error } = await dbClient.from("notification_logs").insert([record]);
    if (error) {
      recordRuntimeLog(record);
      return { logged: false, storedInMemory: true, schemaPending: isMissingSchemaError(error) };
    }
    return { logged: true, storedInMemory: false, schemaPending: false };
  } catch {
    return { logged: false };
  }
}

export interface SendEmailResult {
  success: boolean;
  simulated?: boolean;
  skipped?: boolean;
  status: string;
  mode: string;
  provider?: string;
  recipients: string[];
  messageId?: string | null;
  error?: string;
}

export async function sendEmail(opts: {
  to: unknown;
  subject: string;
  html: string;
  text?: string;
  eventType?: string;
  referenceId?: string | null;
  dbClient?: DynamicSupabaseClient;
}): Promise<SendEmailResult> {
  const recipients = normalizeRecipientList(opts.to);
  const dbClient = opts.dbClient || supabase;
  const eventType = opts.eventType || "test";

  if (recipients.length === 0) {
    await logNotification(
      {
        event_type: eventType,
        channel: "email",
        recipient: "none",
        subject: opts.subject,
        reference_id: opts.referenceId ?? null,
        status: "skipped",
        provider: "none",
        error_message: "No valid recipient emails configured",
      },
      dbClient
    );
    return {
      success: false,
      skipped: true,
      status: "skipped",
      mode: "none",
      recipients: [],
      error: "No valid recipient emails configured",
    };
  }

  const isTestEnv =
    process.env["NODE_ENV"] === "test" || process.env["LIMRA_TEST_ENV"] === "true";
  const apiKey = String(process.env["RESEND_API_KEY"] || "").trim();
  const fromEmail =
    process.env["RESEND_FROM_EMAIL"] || "LIMRA Restaurant <onboarding@resend.dev>";

  if (!isTestEnv && apiKey && typeof globalThis.fetch === "function") {
    try {
      const breaker = getCircuitBreaker("resend-mailer", {
        failureThreshold: 5,
        resetTimeoutMs: 30_000,
      });

      const body = await breaker.execute(async () => {
        const response = await globalThis.fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: fromEmail,
            to: recipients,
            subject: String(opts.subject || "LIMRA Restaurant Alert"),
            html: String(opts.html || ""),
            ...(opts.text ? { text: String(opts.text) } : {}),
          }),
          signal: AbortSignal.timeout(8000),
        });
        const parsed = (await response.json().catch(() => ({}))) as {
          id?: string;
          message?: string;
          error?: string;
        };
        if (!response.ok) {
          const errMsg = parsed?.message || parsed?.error || `Resend HTTP ${response.status}`;
          throw new Error(errMsg);
        }
        return parsed;
      });

      await logNotification(
        {
          event_type: eventType,
          channel: "email",
          recipient: recipients.join(", "),
          subject: opts.subject,
          reference_id: opts.referenceId ?? null,
          status: "sent",
          provider: "resend",
          provider_response: body,
        },
        dbClient
      );
      return {
        success: true,
        status: "sent",
        mode: "resend",
        provider: "resend",
        recipients,
        messageId: body?.id || null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Email send error";
      await logNotification(
        {
          event_type: eventType,
          channel: "email",
          recipient: recipients.join(", "),
          subject: opts.subject,
          reference_id: opts.referenceId ?? null,
          status: "failed",
          provider: "resend",
          error_message: msg,
        },
        dbClient
      );
      return {
        success: false,
        status: "failed",
        mode: "resend",
        provider: "resend",
        recipients,
        error: msg,
      };
    }
  }

  await logNotification(
    {
      event_type: eventType,
      channel: "email",
      recipient: recipients.join(", "),
      subject: opts.subject,
      reference_id: opts.referenceId ?? null,
      status: "simulated",
      provider: "console_fallback",
      provider_response: {
        simulated: true,
        reason: isTestEnv ? "Test environment simulation" : "RESEND_API_KEY not configured",
      },
    },
    dbClient
  );

  return {
    success: true,
    simulated: true,
    status: "simulated",
    mode: "console_fallback",
    provider: "console_fallback",
    recipients,
    messageId: `sim_${crypto.randomUUID().slice(0, 8)}`,
  };
}
