/**
 * /api/alerts — Store online toggle, alert settings, email logs, POS heartbeat & watchdog triggers
 */

import type { Context } from "hono";
import { createRoute, createRouter, StandardErrorResponses, z } from "../lib/openapi.js";
import { hasRequiredRole, requireRole } from "../lib/auth.js";
import {
  checkAndTriggerLowStockAlerts,
  getAlertSettings,
  getPosHeartbeatStatus,
  MIGRATION_FILE_REF,
  recordPosHeartbeat,
  runDailyLowStockDigest,
  runOrderWatchdog,
  saveAlertSettings,
} from "../lib/alert-engine.js";
import { getDeliveryPricingAndMedia, saveDeliveryPricingAndMedia } from "../lib/delivery-pricing.js";
import {
  buildDailyDigestEmail,
  buildLowStockAlertEmail,
  buildNewOnlineOrderEmail,
  buildUnacceptedOrderEscalationEmail,
  getRuntimeNotificationLogs,
  normalizeRecipientList,
  sendEmail,
} from "../lib/mailer.js";
import { jsonError } from "../lib/responses.js";
import { isMissingSchemaError, supabase } from "../lib/supabase.js";
import type { AppEnv } from "../lib/types.js";

const app = createRouter();

const getAlertsRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Alerts"],
  summary: "Get public store online status or staff alerts center state",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Alerts state", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(getAlertsRoute, async (c) => {
  const publicStatus = String(c.req.query("publicStatus") || "").toLowerCase().trim();
  if (publicStatus === "store") {
    const settings = await getAlertSettings(supabase);
    const accepting = settings.store_accepting_online_orders !== false;
    return c.json(
      {
        success: true,
        store_accepting_online_orders: accepting,
        data: {
          store_accepting_online_orders: accepting,
          updated_at: settings.updated_at || null,
        },
      },
      200
    );
  }

  const { auth, response } = await requireRole(c, [
    "owner",
    "admin",
    "manager",
    "cashier",
    "data_user",
  ]);
  if (!auth) return response;

  const rawLimit = parseInt(c.req.query("limit") || "", 10);
  const logLimit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, rawLimit), 200) : 50;

  const [settings, posHeartbeat, logsRes, pricingMedia] = await Promise.all([
    getAlertSettings(supabase),
    getPosHeartbeatStatus(supabase),
    Promise.resolve(
      supabase
        .from("notification_logs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(logLimit)
    ).catch((err: unknown) => ({ data: null, error: err })),
    getDeliveryPricingAndMedia(supabase),
  ]);

  const logsMissingSchema = isMissingSchemaError(logsRes?.error);
  const dbLogs = !logsRes?.error && Array.isArray(logsRes?.data) ? logsRes.data : [];
  const effectiveLogs = logsMissingSchema ? getRuntimeNotificationLogs(logLimit) : dbLogs;
  const { _schemaReady, ...publicSettings } = settings;
  const migrationApplied = Boolean(
    _schemaReady && !logsMissingSchema && !posHeartbeat?.schemaPending
  );

  return c.json(
    {
      success: true,
      data: {
        settings: {
          ...publicSettings,
          delivery_pricing: pricingMedia.deliveryPricing,
          website_media: pricingMedia.websiteMedia,
        },
        delivery_pricing: pricingMedia.deliveryPricing,
        website_media: pricingMedia.websiteMedia,
        logs: effectiveLogs,
        posHeartbeat,
        providerStatus: {
          resendConfigured: Boolean(String(process.env["RESEND_API_KEY"] || "").trim()),
          fromEmail:
            process.env["RESEND_FROM_EMAIL"] || "LIMRA Restaurant <onboarding@resend.dev>",
        },
        schemaStatus: {
          migrationApplied,
          settingsPersistedInDb: Boolean(_schemaReady),
          logsTableReady: !logsMissingSchema,
          posDevicesTableReady: !posHeartbeat?.schemaPending,
          migrationFile: MIGRATION_FILE_REF,
        },
      },
    },
    200
  );
});

async function handleUpdateAlerts(c: Context<AppEnv>) {
  const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
  if (!auth) return response;

  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const incomingPricing = body["delivery_pricing"] ?? body["deliveryPricing"];
  const incomingMedia = body["website_media"] ?? body["websiteMedia"];

  const updated = await saveAlertSettings(body, supabase);
  const pmResult =
    incomingPricing !== undefined || incomingMedia !== undefined
      ? await saveDeliveryPricingAndMedia(
          { delivery_pricing: incomingPricing, website_media: incomingMedia },
          supabase
        )
      : await getDeliveryPricingAndMedia(supabase);

  const combinedSchemaPending = Boolean(
    updated.schemaPending || ("schemaPending" in pmResult && pmResult.schemaPending)
  );
  const combinedPersisted = Boolean(
    updated.persisted || ("persisted" in pmResult && pmResult.persisted)
  );

  return c.json(
    {
      success: true,
      message: combinedSchemaPending
        ? updated.warning ||
          `Settings applied for this server session. Apply ${MIGRATION_FILE_REF} for permanent persistence.`
        : "Settings updated successfully.",
      data: {
        settings: {
          ...updated,
          delivery_pricing: pmResult.deliveryPricing,
          website_media: pmResult.websiteMedia,
        },
        delivery_pricing: pmResult.deliveryPricing,
        website_media: pmResult.websiteMedia,
        persisted: combinedPersisted,
        schemaPending: combinedSchemaPending,
      },
    },
    200
  );
}

app.put("/", handleUpdateAlerts);
app.patch("/", handleUpdateAlerts);

const postAlertsRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Alerts"],
  summary: "Execute alert actions (pos_heartbeat, check_stock, test_email, run_watchdog, run_digest)",
  responses: {
    ...StandardErrorResponses,
    200: { description: "Action completed", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
  },
});

app.openapi(postAlertsRoute, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body["action"] || c.req.query("action") || "").toLowerCase().trim();

  if (!action) {
    return jsonError(c, {
      status: 400,
      code: "ACTION_REQUIRED",
      message:
        "Missing action. Supported actions: test_email, check_stock, pos_heartbeat, run_watchdog, run_digest.",
    });
  }

  if (action === "pos_heartbeat") {
    const { auth, response } = await requireRole(c, [
      "owner",
      "admin",
      "manager",
      "cashier",
      "waiter",
      "delivery",
      "kitchen",
      "data_user",
    ]);
    if (!auth) return response;

    const ping = await recordPosHeartbeat(
      {
        deviceId: (body["deviceId"] || body["device_id"] || null) as string | null,
        deviceName: (body["deviceName"] || body["device_name"] || null) as string | null,
        portal: String(body["portal"] || auth.role || "pos"),
        staffId: auth.staffId || auth.user?.id || null,
        role: auth.role || "staff",
        storeId: (body["storeId"] || auth.storeId || null) as string | null,
      },
      supabase
    );
    const posHeartbeat = await getPosHeartbeatStatus(supabase);
    return c.json({ success: true, data: { ...ping, posHeartbeat } }, 200);
  }

  if (action === "check_stock") {
    const { auth, response } = await requireRole(c, [
      "owner",
      "admin",
      "manager",
      "cashier",
      "data_user",
    ]);
    if (!auth) return response;

    const ids = Array.isArray(body["itemIds"]) ? body["itemIds"] : [];
    const names = Array.isArray(body["itemNames"]) ? body["itemNames"] : [];
    const filterList = [...ids, ...names].map(String).filter(Boolean);
    const canForce = hasRequiredRole(auth.role, ["owner", "admin", "manager"]);

    const result = await checkAndTriggerLowStockAlerts(
      filterList.length > 0 ? filterList : null,
      {
        force: Boolean(body["force"] && canForce),
        triggerSource: String(body["triggerSource"] || `${auth.role} stock update`),
      }
    );
    return c.json({ success: true, data: result }, 200);
  }

  if (action === "test_email") {
    const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
    if (!auth) return response;

    const settings = await getAlertSettings(supabase);
    const recipients = body["to"]
      ? normalizeRecipientList(body["to"])
      : normalizeRecipientList(settings.admin_alert_emails);

    if (recipients.length === 0) {
      return jsonError(c, {
        status: 400,
        code: "NO_RECIPIENTS",
        message: "No valid recipient email configured. Save at least one Admin Alert Email first.",
      });
    }

    const template = String(body["template"] || "new_order").toLowerCase().trim();
    const emailPayload =
      template === "low_stock"
        ? buildLowStockAlertEmail(
            [
              { name: "Fresh Paneer (TEST)", qty: 2, min_stock: 5, unit: "kg" },
              { name: "Refined Oil (TEST)", qty: 0, min_stock: 10, unit: "ltr" },
            ],
            { triggerSource: `Admin Test Trigger (${auth.user?.email || auth.role})` }
          )
        : template === "escalation"
          ? buildUnacceptedOrderEscalationEmail(
              {
                id: "test-order-id",
                order_number: 9999,
                customer_name: "Test Customer",
                customer_phone: "+91 98765 43210",
                total_amount: 645,
                items: [{ item_name: "Chicken Dum Biryani", quantity: 2, unit_price: 280, line_total: 560 }],
              },
              { waitMinutes: settings.unaccepted_order_alert_minutes, severity: "urgent", posOffline: true }
            )
          : template === "digest"
            ? buildDailyDigestEmail({
                lowStockItems: [{ name: "Chicken Breast (TEST)", qty: 3, min_stock: 8, unit: "kg" }],
                yesterdaySales: { totalOrders: 42, grossRevenue: 18450, cashRevenue: 7900, onlineRevenue: 10550 },
              })
            : buildNewOnlineOrderEmail({
                id: "test-order-id",
                order_number: 9999,
                customer_name: "Test Online Customer",
                customer_phone: "+91 98765 43210",
                order_type: "delivery",
                payment_method: "razorpay",
                payment_status: "paid",
                total_amount: 540,
                items: [{ item_name: "Special Mutton Biryani", quantity: 1, unit_price: 360, line_total: 360 }],
              });

    const emailResult = await sendEmail({
      to: recipients,
      subject: `[TEST] ${emailPayload.subject}`,
      html: emailPayload.html,
      text: emailPayload.text,
      eventType: "test",
      referenceId: `test_${template}`,
    });

    return c.json(
      {
        success: Boolean(emailResult.success),
        message: emailResult.simulated
          ? "Test alert logged in simulated mode (configure RESEND_API_KEY in .env to send live emails)."
          : emailResult.success
            ? `Test ${template} email sent to ${recipients.join(", ")}.`
            : `Test email failed: ${emailResult.error || "Unknown error"}`,
        data: { template, emailResult },
      },
      200
    );
  }

  if (action === "run_watchdog") {
    const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
    if (!auth) return response;
    const result = await runOrderWatchdog();
    return c.json({ success: true, data: result }, 200);
  }

  if (action === "run_digest") {
    const { auth, response } = await requireRole(c, ["owner", "admin", "manager"]);
    if (!auth) return response;
    const result = await runDailyLowStockDigest({ force: Boolean(body["force"]) });
    return c.json({ success: true, data: result }, 200);
  }

  return jsonError(c, {
    status: 400,
    code: "UNSUPPORTED_ACTION",
    message: `Unsupported action '${action}'.`,
  });
});

export default app;
