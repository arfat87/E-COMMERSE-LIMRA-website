import { supabase } from "./lib/supabase.js";
import { applyCorsAndHandleOptions } from "./lib/api-response.js";
import { requireRole, hasRequiredRole } from "./lib/auth-middleware.js";
import {
  getAlertSettings,
  saveAlertSettings,
  getPosHeartbeatStatus,
  recordPosHeartbeat,
  checkAndTriggerLowStockAlerts,
  runOrderWatchdog,
  runDailyLowStockDigest,
  isMissingSchemaError,
  MIGRATION_FILE_REF
} from "./lib/alert-engine.js";
import {
  buildNewOnlineOrderEmail,
  buildUnacceptedOrderEscalationEmail,
  buildLowStockAlertEmail,
  buildDailyDigestEmail,
  normalizeRecipientList,
  getRuntimeNotificationLogs,
  sendEmail
} from "./lib/mailer.js";
import {
  getDeliveryPricingAndMedia,
  saveDeliveryPricingAndMedia
} from "./lib/delivery-pricing.js";

/**
 * /api/alerts — Owner Alert Center, Store Online Status, Low-Stock Check & POS Heartbeat API
 *
 * GET  /api/alerts?publicStatus=store        -> Public (no auth): { success, store_accepting_online_orders, data }
 * GET  /api/alerts                           -> Staff (Owner/Admin/Manager/Cashier/Data User): settings + logs + posHeartbeat
 * PUT  /api/alerts                           -> Owner/Admin/Manager: update alert settings & store_accepting_online_orders
 * POST /api/alerts { action: 'test_email' }  -> Owner/Admin/Manager: send test email (template: new_order|low_stock|escalation|digest)
 * POST /api/alerts { action: 'check_stock' } -> Staff (Owner/Admin/Manager/Cashier/Data User): trigger low-stock alert evaluator
 * POST /api/alerts { action: 'pos_heartbeat' } -> Any active Staff: ping pos_devices.last_seen_at
 * POST /api/alerts { action: 'run_watchdog' } -> Owner/Admin/Manager: run unaccepted order watchdog immediately
 * POST /api/alerts { action: 'run_digest' }   -> Owner/Admin/Manager: run daily low-stock digest immediately
 */
export default async function handler(req, res) {
  if (applyCorsAndHandleOptions(req, res)) return;

  try {
    // ─────────────────────────────────────────────────────────────
    // 1. GET: Public store online status OR Authenticated Alerts Center payload
    // ─────────────────────────────────────────────────────────────
    if (req.method === "GET") {
      const publicStatus = String(req.query?.publicStatus || "").toLowerCase().trim();
      if (publicStatus === "store") {
        const settings = await getAlertSettings(supabase);
        const accepting = settings.store_accepting_online_orders !== false;
        return res.status(200).json({
          success: true,
          store_accepting_online_orders: accepting,
          data: {
            store_accepting_online_orders: accepting,
            updated_at: settings.updated_at || null
          }
        });
      }

      const auth = await requireRole(req, res, ["owner", "admin", "manager", "cashier", "data_user"]);
      if (!auth) return;

      const rawLimit = parseInt(req.query?.limit, 10);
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
        ).catch((err) => ({ data: null, error: err })),
        getDeliveryPricingAndMedia(supabase)
      ]);

      const logsMissingSchema = isMissingSchemaError(logsRes?.error);
      const dbLogs = !logsRes?.error && Array.isArray(logsRes?.data) ? logsRes.data : [];
      const effectiveLogs = logsMissingSchema
        ? getRuntimeNotificationLogs(logLimit)
        : dbLogs;

      const { _schemaReady, ...publicSettings } = settings;
      const migrationApplied = Boolean(_schemaReady && !logsMissingSchema && !posHeartbeat?.schemaPending);

      return res.status(200).json({
        success: true,
        data: {
          settings: {
            ...publicSettings,
            delivery_pricing: pricingMedia.deliveryPricing,
            website_media: pricingMedia.websiteMedia
          },
          delivery_pricing: pricingMedia.deliveryPricing,
          website_media: pricingMedia.websiteMedia,
          logs: effectiveLogs,
          posHeartbeat,
          providerStatus: {
            resendConfigured: Boolean(String(process.env.RESEND_API_KEY || "").trim()),
            fromEmail: process.env.RESEND_FROM_EMAIL || "LIMRA Restaurant <onboarding@resend.dev>"
          },
          schemaStatus: {
            migrationApplied,
            settingsPersistedInDb: Boolean(_schemaReady),
            logsTableReady: !logsMissingSchema,
            posDevicesTableReady: !posHeartbeat?.schemaPending,
            migrationFile: MIGRATION_FILE_REF,
            ...(migrationApplied
              ? {}
              : {
                  notice: `Run ${MIGRATION_FILE_REF} in Supabase SQL Editor to enable permanent DB storage for alert settings, notification logs, and POS heartbeats.`
                })
          }
        }
      });
    }

    // ─────────────────────────────────────────────────────────────
    // 2. PUT / PATCH: Update Alert Settings & Store Online Toggle (Owner/Admin/Manager)
    // ─────────────────────────────────────────────────────────────
    if (req.method === "PUT" || req.method === "PATCH") {
      const auth = await requireRole(req, res, ["owner", "admin", "manager"]);
      if (!auth) return;

      const body = req.body && typeof req.body === "object" ? req.body : {};
      const incomingPricing = body.delivery_pricing ?? body.deliveryPricing;
      const incomingMedia = body.website_media ?? body.websiteMedia;

      const updated = await saveAlertSettings(body, supabase);
      const pmResult =
        incomingPricing !== undefined || incomingMedia !== undefined
          ? await saveDeliveryPricingAndMedia(
              { delivery_pricing: incomingPricing, website_media: incomingMedia },
              supabase
            )
          : await getDeliveryPricingAndMedia(supabase);

      const combinedSchemaPending = Boolean(updated.schemaPending || pmResult.schemaPending);
      const combinedPersisted = Boolean(updated.persisted || pmResult.persisted);

      return res.status(200).json({
        success: true,
        message: combinedSchemaPending
          ? updated.warning ||
            `Settings applied for this server session. Run ${MIGRATION_FILE_REF} in Supabase SQL Editor for permanent DB persistence.`
          : "Settings updated successfully.",
        data: {
          settings: {
            ...updated,
            delivery_pricing: pmResult.deliveryPricing,
            website_media: pmResult.websiteMedia
          },
          delivery_pricing: pmResult.deliveryPricing,
          website_media: pmResult.websiteMedia,
          persisted: combinedPersisted,
          schemaPending: combinedSchemaPending
        }
      });
    }

    // ─────────────────────────────────────────────────────────────
    // 3. POST: Operational Actions (test_email | check_stock | pos_heartbeat | run_watchdog | run_digest)
    // ─────────────────────────────────────────────────────────────
    if (req.method === "POST") {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const action = String(body.action || req.query?.action || "").toLowerCase().trim();

      if (!action) {
        return res.status(400).json({
          success: false,
          error: "Missing action. Supported actions: test_email, check_stock, pos_heartbeat, run_watchdog, run_digest."
        });
      }

      if (action === "pos_heartbeat") {
        const auth = await requireRole(req, res, [
          "owner",
          "admin",
          "manager",
          "cashier",
          "waiter",
          "delivery",
          "kitchen",
          "data_user"
        ]);
        if (!auth) return;

        const ping = await recordPosHeartbeat(
          {
            deviceId: body.deviceId || body.device_id || null,
            deviceName: body.deviceName || body.device_name || null,
            portal: body.portal || auth.role || "pos",
            staffId: auth.staffId || auth.user?.id || null,
            role: auth.role,
            storeId: body.storeId || auth.storeId || null
          },
          supabase
        );
        const posHeartbeat = await getPosHeartbeatStatus(supabase);

        return res.status(200).json({
          success: true,
          data: {
            ...ping,
            posHeartbeat
          }
        });
      }

      if (action === "check_stock") {
        const auth = await requireRole(req, res, ["owner", "admin", "manager", "cashier", "data_user"]);
        if (!auth) return;

        const ids = Array.isArray(body.itemIds) ? body.itemIds : [];
        const names = Array.isArray(body.itemNames) ? body.itemNames : [];
        const filterList = [...ids, ...names].filter(Boolean);
        const canForce = hasRequiredRole(auth.role, ["owner", "admin", "manager"]);

        const result = await checkAndTriggerLowStockAlerts(
          filterList.length > 0 ? filterList : null,
          {
            force: Boolean(body.force && canForce),
            triggerSource: body.triggerSource || `${auth.role} stock update`
          }
        );

        return res.status(200).json({
          success: true,
          data: result
        });
      }

      if (action === "test_email") {
        const auth = await requireRole(req, res, ["owner", "admin", "manager"]);
        if (!auth) return;

        const settings = await getAlertSettings(supabase);
        const recipients = body.to
          ? normalizeRecipientList(body.to)
          : normalizeRecipientList(settings.admin_alert_emails);

        if (recipients.length === 0) {
          return res.status(400).json({
            success: false,
            error: "No valid recipient email configured. Save at least one Admin Alert Email first."
          });
        }

        const template = String(body.template || "new_order").toLowerCase().trim();
        let emailPayload;

        if (template === "low_stock") {
          emailPayload = buildLowStockAlertEmail(
            [
              {
                id: "test-paneer",
                name: "Fresh Paneer (TEST)",
                category: "Dairy",
                qty: 2,
                min_stock: 5,
                unit: "kg",
                supplier: "Local Dairy Farm"
              },
              {
                id: "test-oil",
                name: "Refined Oil (TEST)",
                category: "Bhusimal & Spices",
                qty: 0,
                min_stock: 10,
                unit: "ltr",
                supplier: "Wholesale Mart"
              }
            ],
            { triggerSource: `Admin Test Trigger (${auth.user?.email || auth.role})` }
          );
        } else if (template === "escalation") {
          emailPayload = buildUnacceptedOrderEscalationEmail(
            {
              id: "test-order-id",
              order_number: 9999,
              customer_name: "Test Customer",
              customer_phone: "+91 98765 43210",
              order_type: "delivery",
              total_amount: 645,
              landmark: "Near Egra Bus Stand",
              items: [{ item_name: "Chicken Dum Biryani", quantity: 2, unit_price: 280, line_total: 560 }]
            },
            { waitMinutes: settings.unaccepted_order_alert_minutes, severity: "urgent", posOffline: true }
          );
        } else if (template === "digest") {
          emailPayload = buildDailyDigestEmail({
            lowStockItems: [
              { name: "Chicken Breast (TEST)", qty: 3, min_stock: 8, unit: "kg" },
              { name: "Biryani Box 750ml (TEST)", qty: 0, min_stock: 50, unit: "pcs" }
            ],
            yesterdaySales: { totalOrders: 42, grossRevenue: 18450, cashRevenue: 7900, onlineRevenue: 10550 }
          });
        } else {
          emailPayload = buildNewOnlineOrderEmail({
            id: "test-order-id",
            order_number: 9999,
            customer_name: "Test Online Customer",
            customer_phone: "+91 98765 43210",
            order_type: "delivery",
            payment_method: "razorpay",
            payment_status: "paid",
            total_amount: 540,
            landmark: "Main Road, Egra (Test Alert)",
            items: [
              { item_name: "Special Mutton Biryani", quantity: 1, unit_price: 360, line_total: 360 },
              { item_name: "Chicken Tikka Kebab", quantity: 1, unit_price: 180, line_total: 180 }
            ]
          });
        }

        const emailResult = await sendEmail({
          to: recipients,
          subject: `[TEST] ${emailPayload.subject}`,
          html: emailPayload.html,
          text: emailPayload.text,
          eventType: "test",
          referenceId: `test_${template}`
        });

        return res.status(200).json({
          success: Boolean(emailResult.success),
          message: emailResult.simulated
            ? "Test alert logged in simulated mode (configure RESEND_API_KEY in .env to send live emails)."
            : emailResult.success
              ? `Test ${template} email sent to ${recipients.join(", ")}.`
              : `Test email failed: ${emailResult.error || "Unknown error"}`,
          data: {
            template,
            emailResult
          }
        });
      }

      if (action === "run_watchdog") {
        const auth = await requireRole(req, res, ["owner", "admin", "manager"]);
        if (!auth) return;
        const result = await runOrderWatchdog();
        return res.status(200).json({ success: true, data: result });
      }

      if (action === "run_digest") {
        const auth = await requireRole(req, res, ["owner", "admin", "manager"]);
        if (!auth) return;
        const result = await runDailyLowStockDigest({ force: Boolean(body.force) });
        return res.status(200).json({ success: true, data: result });
      }

      return res.status(400).json({
        success: false,
        error: `Unsupported action '${action}'.`
      });
    }

    return res.status(405).json({ success: false, error: "Method not allowed" });
  } catch (err) {
    console.error("[Alerts API Error]:", err);
    return res.status(500).json({
      success: false,
      error: err.message || "Internal server error"
    });
  }
}
