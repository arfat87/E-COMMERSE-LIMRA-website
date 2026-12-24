/**
 * /api/webhook & /api/razorpay-webhook — Fail-Closed Raw-Body Razorpay HMAC-SHA256 Verification
 */

import crypto from "node:crypto";
import { createRoute, createRouter, StandardErrorSchema, z } from "../lib/openapi.js";
import { jsonError } from "../lib/responses.js";
import { supabase } from "../lib/supabase.js";

function getWebhookSecret(): string {
  return (
    process.env["RAZORPAY_WEBHOOK_SECRET"] ||
    process.env["RAZORPAY_KEY_SECRET"] ||
    ""
  ).trim();
}

function verifyWebhookSignature(rawBody: string, signature: string, secret: string): boolean {
  if (!rawBody || !signature || !secret) return false;
  const generated = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const sigBuf = Buffer.from(String(signature).trim(), "utf8");
  const genBuf = Buffer.from(generated, "utf8");
  if (sigBuf.length !== genBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, genBuf);
}

const app = createRouter();

const webhookRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Payments"],
  summary: "Razorpay webhook (fail-closed raw-body HMAC-SHA256 verification)",
  responses: {
    200: { description: "Webhook acknowledged", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } },
    400: { description: "Invalid signature or payload", content: { "application/json": { schema: StandardErrorSchema } } },
    500: { description: "Webhook secret unconfigured", content: { "application/json": { schema: StandardErrorSchema } } },
  },
});

app.openapi(webhookRoute, async (c) => {
  const webhookSecret = getWebhookSecret();
  if (!webhookSecret) {
    return jsonError(c, {
      status: 500,
      code: "WEBHOOK_SECRET_UNCONFIGURED",
      message: "Webhook secret is unconfigured.",
    });
  }

  const signature = c.req.header("x-razorpay-signature");
  if (!signature) {
    return jsonError(c, {
      status: 400,
      code: "MISSING_SIGNATURE",
      message: "Missing x-razorpay-signature header.",
    });
  }

  // Exact raw bytes for HMAC-SHA256 verification (before any JSON parsing)
  const rawBody = await c.req.text();
  if (!rawBody) {
    return jsonError(c, {
      status: 400,
      code: "EMPTY_PAYLOAD",
      message: "Empty webhook payload body.",
    });
  }

  if (!verifyWebhookSignature(rawBody, signature, webhookSecret)) {
    return jsonError(c, {
      status: 400,
      code: "INVALID_SIGNATURE",
      message: "Invalid webhook signature.",
    });
  }

  let eventPayload: Record<string, unknown>;
  try {
    eventPayload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return jsonError(c, {
      status: 400,
      code: "INVALID_JSON",
      message: "Malformed JSON webhook payload.",
    });
  }

  const eventName = String(eventPayload["event"] || "");
  const payload = (eventPayload["payload"] as Record<string, unknown>) || {};
  const paymentWrapper = (payload["payment"] as Record<string, unknown>) || {};
  const orderWrapper = (payload["order"] as Record<string, unknown>) || {};
  const paymentEntity = (paymentWrapper["entity"] as Record<string, unknown>) || {};
  const orderEntity = (orderWrapper["entity"] as Record<string, unknown>) || {};

  if (eventName === "payment.captured" || eventName === "order.paid") {
    const paymentId = paymentEntity["id"] ? String(paymentEntity["id"]) : "";
    const razorpayOrderId = String(paymentEntity["order_id"] || orderEntity["id"] || "");
    const amountInPaise = Number(paymentEntity["amount"] || orderEntity["amount"] || 0);
    const amountInRupees = amountInPaise / 100;
    const currency = String(paymentEntity["currency"] || orderEntity["currency"] || "INR");

    if (!paymentId) {
      return c.json({ status: "ok", message: "No payment ID in payload" }, 200);
    }

    if (currency !== "INR") {
      return c.json({ status: "ok", message: "Ignored non-INR currency" }, 200);
    }

    const paymentNotes = (paymentEntity["notes"] as Record<string, unknown>) || {};
    const orderNotes = (orderEntity["notes"] as Record<string, unknown>) || {};
    const internalOrderId = (paymentNotes["order_id"] || orderNotes["order_id"] || null) as
      | string
      | null;

    const { data: existingRecords } = await supabase
      .from("verified_payments")
      .select("*")
      .eq("utr", paymentId)
      .limit(1);

    const existing =
      Array.isArray(existingRecords) && existingRecords.length > 0
        ? (existingRecords[0] as Record<string, unknown>)
        : null;
    const resolvedOrderId = internalOrderId || (existing?.["order_id"] as string | null) || null;

    if (resolvedOrderId) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(String(resolvedOrderId));
      let orderQuery = supabase
        .from("orders")
        .select("id, order_number, payment_status, total_amount, txn_ref");
      orderQuery = isUuid
        ? orderQuery.eq("id", resolvedOrderId)
        : orderQuery.eq("order_number", Number(resolvedOrderId) || 0);

      const { data: orderData } = await orderQuery.maybeSingle();

      if (orderData) {
        const expectedPaise = Math.round(Number(orderData.total_amount || 0) * 100);
        if (Math.round(amountInPaise) !== expectedPaise) {
          try {
            await supabase.from("payment_history").insert({
              order_id: orderData.id,
              previous_status: orderData.payment_status || "unpaid",
              new_status: orderData.payment_status || "unpaid",
              change_reason: `Razorpay webhook rejected: amount mismatch (${amountInRupees} vs ${orderData.total_amount}, Payment: ${paymentId})`,
              changed_by: "system_razorpay_webhook",
              created_at: new Date().toISOString(),
            });
          } catch {
            // Ignore audit failure
          }
          return c.json(
            {
              status: "ignored",
              message: "Webhook amount does not match authoritative order total.",
            },
            200
          );
        }

        await supabase.from("verified_payments").upsert({
          utr: paymentId,
          amount: amountInRupees,
          status: "success",
          order_id: orderData.id,
          created_at: existing?.["created_at"] || new Date().toISOString(),
        });

        if (orderData.payment_status !== "paid") {
          await supabase
            .from("orders")
            .update({
              payment_status: "paid",
              payment_method: "online",
              txn_ref: paymentId,
              updated_at: new Date().toISOString(),
            })
            .eq("id", orderData.id);

          await supabase.from("payment_history").insert({
            order_id: orderData.id,
            previous_status: orderData.payment_status || "unpaid",
            new_status: "paid",
            change_reason: `Razorpay webhook confirmation (${eventName}, Payment: ${paymentId}, RzpOrder: ${razorpayOrderId || "n/a"})`,
            changed_by: "system_razorpay_webhook",
            created_at: new Date().toISOString(),
          });
        }

        return c.json({ status: "ok", message: "Payment processed idempotently" }, 200);
      }
    }

    await supabase.from("verified_payments").upsert({
      utr: paymentId,
      amount: amountInRupees,
      status: "success",
      order_id: resolvedOrderId,
      created_at: existing?.["created_at"] || new Date().toISOString(),
    });

    return c.json({ status: "ok", message: "Payment processed idempotently" }, 200);
  }

  if (eventName === "payment.failed") {
    const paymentId = paymentEntity["id"] ? String(paymentEntity["id"]) : "";
    const paymentNotes = (paymentEntity["notes"] as Record<string, unknown>) || {};
    const internalOrderId = (paymentNotes["order_id"] as string | null) || null;
    const amountInRupees = Number(paymentEntity["amount"] || 0) / 100;

    if (paymentId) {
      await supabase.from("verified_payments").upsert({
        utr: paymentId,
        amount: amountInRupees,
        status: "failed",
        order_id: internalOrderId || null,
        created_at: new Date().toISOString(),
      });

      if (internalOrderId) {
        const { data: orderData } = await supabase
          .from("orders")
          .select("id, payment_status")
          .eq("id", internalOrderId)
          .maybeSingle();

        if (orderData && orderData.payment_status === "unpaid") {
          await supabase.from("payment_history").insert({
            order_id: internalOrderId,
            previous_status: "unpaid",
            new_status: "failed",
            change_reason: `Razorpay webhook failure notice: ${String(paymentEntity["error_description"] || "Payment failed")}`,
            changed_by: "system_razorpay_webhook",
            created_at: new Date().toISOString(),
          });
        }
      }
    }

    return c.json({ status: "ok", message: "Failed payment recorded" }, 200);
  }

  return c.json({ status: "ok", message: `Event ${eventName} ignored` }, 200);
});

export default app;
