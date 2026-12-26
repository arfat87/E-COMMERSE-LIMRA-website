import crypto from "crypto";
import { supabase } from "./supabase.js";

/**
 * Unified LIMRA Royal Spiced Amber Email Theme
 */
export const LIMRA_EMAIL_THEME = Object.freeze({
  brandPrimary: "#C8860A",
  brandPrimaryDark: "#A16207",
  brandDark: "#1C1917",
  bgCanvas: "#FAF8F5",
  bgSurface: "#FFFFFF",
  border: "#E7E2DA",
  textPrimary: "#1C1917",
  textMuted: "#57534E",
  success: "#15803D",
  successBg: "#ECFDF5",
  danger: "#DC2626",
  dangerBg: "#FEF2F2",
  warning: "#D97706",
  warningBg: "#FFFBEB",
  info: "#2563EB",
  infoBg: "#EFF6FF"
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatCurrencyINR(amount) {
  const num = Number(amount);
  const safe = Number.isFinite(num) ? num : 0;
  return `₹${safe.toFixed(2)}`;
}

export function normalizeRecipientList(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[,;\n]+/)
      : [];

  const seen = new Set();
  const valid = [];
  for (const item of rawList) {
    const clean = String(item || "").trim().toLowerCase();
    if (clean && EMAIL_REGEX.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      valid.push(clean);
    }
  }
  return valid;
}

function getBaseAppUrl(overrideUrl) {
  const raw =
    overrideUrl ||
    process.env.APP_URL ||
    process.env.SITE_URL ||
    process.env.VITE_APP_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000");
  return String(raw).replace(/\/+$/, "");
}

function wrapEmailLayout({ accentColor = LIMRA_EMAIL_THEME.brandPrimary, badgeText, title, subtitle, bodyHtml, footerNote }) {
  const T = LIMRA_EMAIL_THEME;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:24px 12px;background:${T.bgCanvas};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${T.textPrimary};">
  <div style="max-width:600px;margin:0 auto;background:${T.bgSurface};border:1px solid ${T.border};border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(28,25,23,0.08);">
    <div style="background:${T.brandDark};padding:20px 24px;border-bottom:4px solid ${accentColor};">
      <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${accentColor};color:#FFFFFF;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;">
        ${escapeHtml(badgeText || "LIMRA RESTAURANT")}
      </div>
      <h1 style="margin:10px 0 4px;font-size:20px;line-height:1.3;color:#FFFFFF;font-weight:700;">
        ${escapeHtml(title)}
      </h1>
      ${subtitle ? `<p style="margin:0;font-size:13px;color:#D6D3D1;">${escapeHtml(subtitle)}</p>` : ""}
    </div>
    <div style="padding:22px 24px;">
      ${bodyHtml}
    </div>
    <div style="padding:14px 24px;background:${T.bgCanvas};border-top:1px solid ${T.border};font-size:12px;color:${T.textMuted};">
      ${escapeHtml(footerNote || "LIMRA Restaurant · Automated Operations Alert Engine")}
    </div>
  </div>
</body>
</html>`;
}

function renderOrderItemsTable(items = []) {
  const T = LIMRA_EMAIL_THEME;
  if (!Array.isArray(items) || items.length === 0) {
    return `<p style="color:${T.textMuted};font-size:13px;">No line items attached.</p>`;
  }

  const rows = items
    .map((it) => {
      const name = escapeHtml(it.item_name || it.name || "Item");
      const qty = Number(it.quantity ?? it.qty ?? 1) || 1;
      const unitPrice = Number(it.unit_price ?? it.price ?? 0) || 0;
      const lineTotal = Number(it.line_total ?? qty * unitPrice) || 0;
      return `<tr>
        <td style="padding:8px 10px;border-bottom:1px solid ${T.border};font-size:13px;">${name}</td>
        <td style="padding:8px 10px;border-bottom:1px solid ${T.border};font-size:13px;text-align:center;">${qty}</td>
        <td style="padding:8px 10px;border-bottom:1px solid ${T.border};font-size:13px;text-align:right;font-variant-numeric:tabular-nums;">${formatCurrencyINR(lineTotal)}</td>
      </tr>`;
    })
    .join("");

  return `<table style="width:100%;border-collapse:collapse;margin:12px 0;border:1px solid ${T.border};border-radius:10px;overflow:hidden;">
    <thead>
      <tr style="background:${T.bgCanvas};">
        <th style="padding:8px 10px;text-align:left;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Dish</th>
        <th style="padding:8px 10px;text-align:center;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Qty</th>
        <th style="padding:8px 10px;text-align:right;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Amount</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/**
 * 1. New Online Order Owner Email Template
 */
export function buildNewOnlineOrderEmail(order = {}, options = {}) {
  const T = LIMRA_EMAIL_THEME;
  const orderNum = order.order_number || order.id || "NEW";
  const customerName = order.customer_name || "Customer";
  const customerPhone = order.customer_phone || "";
  const cleanPhone = String(customerPhone).replace(/[^\d+]/g, "");
  const orderType = String(order.order_type || "delivery").toUpperCase();
  const paymentMethod = String(order.payment_method || "cod").toUpperCase();
  const paymentStatus = String(order.payment_status || "unpaid").toUpperCase();
  const total = formatCurrencyINR(order.total_amount || 0);
  const appUrl = getBaseAppUrl(options.adminUrl);
  const acceptUrl = `${appUrl}/admin#panel-online-orders`;
  const hasCoords = order.latitude != null && order.longitude != null && !isNaN(Number(order.latitude)) && !isNaN(Number(order.longitude));
  const mapsUrl = hasCoords ? `https://maps.google.com/?q=${order.latitude},${order.longitude}` : null;
  const isPaid = paymentStatus === "PAID";

  const subject = `New Online Order #${orderNum} (${total}) — ${customerName} | LIMRA Restaurant`;

  const bodyHtml = `
    <div style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
      <div style="flex:1;min-width:220px;padding:12px 14px;background:${T.bgCanvas};border:1px solid ${T.border};border-radius:10px;">
        <div style="font-size:11px;text-transform:uppercase;color:${T.textMuted};font-weight:700;">Customer</div>
        <div style="font-size:15px;font-weight:700;margin-top:4px;">${escapeHtml(customerName)}</div>
        ${customerPhone ? `<div style="font-size:13px;margin-top:2px;"><a href="tel:${escapeHtml(cleanPhone)}" style="color:${T.brandPrimaryDark};text-decoration:none;font-weight:600;">${escapeHtml(customerPhone)}</a></div>` : ""}
      </div>
      <div style="flex:1;min-width:220px;padding:12px 14px;background:${isPaid ? T.successBg : T.warningBg};border:1px solid ${T.border};border-radius:10px;">
        <div style="font-size:11px;text-transform:uppercase;color:${T.textMuted};font-weight:700;">Total &amp; Payment</div>
        <div style="font-size:18px;font-weight:800;margin-top:4px;font-variant-numeric:tabular-nums;">${total}</div>
        <div style="font-size:12px;font-weight:700;color:${isPaid ? T.success : T.warning};margin-top:2px;">${escapeHtml(paymentMethod)} · ${escapeHtml(paymentStatus)}</div>
      </div>
    </div>

    ${order.table_number ? `<p style="margin:0 0 8px;font-size:13px;"><strong>Table:</strong> Table #${escapeHtml(order.table_number)}</p>` : ""}
    ${order.landmark || order.delivery_notes ? `<p style="margin:0 0 8px;font-size:13px;"><strong>Delivery Details:</strong> ${escapeHtml([order.landmark, order.delivery_notes].filter(Boolean).join(" · "))}</p>` : ""}
    ${order.notes ? `<p style="margin:0 0 12px;font-size:12px;color:${T.textMuted};background:${T.bgCanvas};padding:8px 10px;border-radius:8px;"><strong>Notes:</strong> ${escapeHtml(order.notes)}</p>` : ""}

    ${renderOrderItemsTable(order.items)}

    <div style="margin-top:18px;">
      <a href="${escapeHtml(acceptUrl)}" style="display:inline-block;padding:11px 18px;background:${T.brandPrimary};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;border-radius:10px;margin-right:8px;">
        Open Online Orders Panel
      </a>
      ${cleanPhone ? `<a href="tel:${escapeHtml(cleanPhone)}" style="display:inline-block;padding:11px 16px;background:${T.brandDark};color:#FFFFFF;text-decoration:none;font-weight:600;font-size:13px;border-radius:10px;margin-right:8px;">Call Customer</a>` : ""}
      ${mapsUrl ? `<a href="${escapeHtml(mapsUrl)}" style="display:inline-block;padding:11px 16px;background:${T.infoBg};color:${T.info};text-decoration:none;font-weight:600;font-size:13px;border-radius:10px;">Open Maps Pin</a>` : ""}
    </div>
  `;

  const html = wrapEmailLayout({
    accentColor: T.brandPrimary,
    badgeText: `NEW ${orderType} ORDER`,
    title: `Order #${orderNum} Received — ${total}`,
    subtitle: `${customerName} · ${paymentMethod} (${paymentStatus})`,
    bodyHtml
  });

  const itemLines = (order.items || [])
    .map((it) => `- ${it.item_name || it.name || "Item"} x${it.quantity ?? it.qty ?? 1}`)
    .join("\n");

  const text = [
    `LIMRA Restaurant — New Online Order #${orderNum}`,
    `Customer: ${customerName} (${customerPhone || "N/A"})`,
    `Type: ${orderType} | Total: ${total} | Payment: ${paymentMethod} (${paymentStatus})`,
    itemLines ? `Items:\n${itemLines}` : "",
    mapsUrl ? `Map: ${mapsUrl}` : "",
    `Admin Panel: ${acceptUrl}`
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * 2. Urgent / Critical Unaccepted Order & POS-Closed Escalation Email Template
 */
export function buildUnacceptedOrderEscalationEmail(order = {}, options = {}) {
  const T = LIMRA_EMAIL_THEME;
  const orderNum = order.order_number || order.id || "ORDER";
  const customerName = order.customer_name || "Customer";
  const customerPhone = order.customer_phone || "";
  const cleanPhone = String(customerPhone).replace(/[^\d+]/g, "");
  const total = formatCurrencyINR(order.total_amount || 0);
  const waitMinutes = Math.max(1, Math.round(Number(options.waitMinutes || 3)));
  const severity = String(options.severity || "urgent").toLowerCase() === "critical" ? "critical" : "urgent";
  const posOffline = Boolean(options.posOffline);
  const appUrl = getBaseAppUrl(options.adminUrl);
  const acceptUrl = `${appUrl}/admin#panel-online-orders`;

  const posStatusText = posOffline
    ? options.posLastSeenAt
      ? `POS OFFLINE (last heartbeat: ${new Date(options.posLastSeenAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST)`
      : "POS OFFLINE (no active terminal heartbeat detected)"
    : "POS appears online, but nobody has accepted this order yet";

  const labelPrefix = severity === "critical" ? "CRITICAL" : "URGENT";
  const subject = `[${labelPrefix}] Order #${orderNum} UNACCEPTED for ${waitMinutes}+ min${posOffline ? " — POS OFFLINE!" : ""} | LIMRA`;

  const bodyHtml = `
    <div style="padding:14px 16px;background:${T.dangerBg};border:1px solid #FCA5A5;border-radius:10px;margin-bottom:16px;">
      <div style="font-size:14px;font-weight:800;color:${T.danger};">
        ${severity === "critical" ? "2ND CRITICAL ESCALATION" : "1ST URGENT ESCALATION"} — Waiting ${waitMinutes} minute${waitMinutes === 1 ? "" : "s"}
      </div>
      <div style="font-size:13px;color:${T.textPrimary};margin-top:6px;">
        <strong>POS Status:</strong> ${escapeHtml(posStatusText)}
      </div>
    </div>

    <p style="margin:0 0 8px;font-size:14px;"><strong>Order #${escapeHtml(orderNum)}</strong> · <strong>${total}</strong></p>
    <p style="margin:0 0 8px;font-size:13px;"><strong>Customer:</strong> ${escapeHtml(customerName)} ${customerPhone ? `(${escapeHtml(customerPhone)})` : ""}</p>
    ${order.table_number ? `<p style="margin:0 0 8px;font-size:13px;"><strong>Table:</strong> Table #${escapeHtml(order.table_number)}</p>` : ""}
    ${order.landmark || order.delivery_notes ? `<p style="margin:0 0 8px;font-size:13px;"><strong>Address / Notes:</strong> ${escapeHtml([order.landmark, order.delivery_notes].filter(Boolean).join(" · "))}</p>` : ""}

    ${renderOrderItemsTable(order.items)}

    <div style="margin-top:18px;">
      <a href="${escapeHtml(acceptUrl)}" style="display:inline-block;padding:12px 18px;background:${T.danger};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;border-radius:10px;margin-right:8px;">
        Accept Order Now
      </a>
      ${cleanPhone ? `<a href="tel:${escapeHtml(cleanPhone)}" style="display:inline-block;padding:12px 18px;background:${T.brandDark};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;border-radius:10px;">Call Customer Immediately</a>` : ""}
    </div>
  `;

  const html = wrapEmailLayout({
    accentColor: T.danger,
    badgeText: `${labelPrefix} · UNACCEPTED ORDER`,
    title: `Order #${orderNum} Waiting ${waitMinutes}+ Minutes`,
    subtitle: posOffline ? "POS Terminal Appears Closed / Offline" : "Immediate Kitchen / Cashier Action Needed",
    bodyHtml
  });

  const text = [
    `[${labelPrefix}] LIMRA Restaurant — Order #${orderNum} UNACCEPTED for ${waitMinutes}+ min`,
    `POS Status: ${posStatusText}`,
    `Customer: ${customerName} (${customerPhone || "N/A"}) | Total: ${total}`,
    `Accept Order: ${acceptUrl}`
  ].join("\n");

  return { subject, html, text };
}

/**
 * 3. Low-Stock / Out-of-Stock Alert Email Template
 */
export function buildLowStockAlertEmail(items = [], options = {}) {
  const T = LIMRA_EMAIL_THEME;
  const list = Array.isArray(items) ? items : [];
  const outCount = list.filter((i) => Number(i.current_qty ?? i.qty ?? 0) <= 0).length;
  const appUrl = getBaseAppUrl(options.adminUrl);
  const stockUrl = `${appUrl}/admin#panel-stock`;
  const triggerSource = options.triggerSource || "Real-Time Stock Monitor";

  const previewNames = list.slice(0, 3).map((i) => i.name).filter(Boolean).join(", ");
  const subject =
    outCount > 0
      ? `[OUT OF STOCK] ${list.length} Item(s) Need Immediate Restock (${previewNames || "Inventory"}) | LIMRA`
      : `[LOW STOCK ALERT] ${list.length} Item(s) Below Threshold (${previewNames || "Inventory"}) | LIMRA`;

  const rows = list
    .map((item) => {
      const qty = Number(item.current_qty ?? item.qty ?? 0);
      const min = Number(item.min_stock ?? item.min_qty ?? item.min ?? 5);
      const unit = escapeHtml(item.unit || "pcs");
      const isOut = qty <= 0;
      const badgeBg = isOut ? T.dangerBg : T.warningBg;
      const badgeColor = isOut ? T.danger : T.warning;
      const badgeLabel = isOut ? "OUT OF STOCK" : "LOW STOCK";
      return `<tr>
        <td style="padding:9px 10px;border-bottom:1px solid ${T.border};font-size:13px;font-weight:600;">
          ${escapeHtml(item.name || "Unnamed Item")}
          ${item.category ? `<div style="font-size:11px;color:${T.textMuted};font-weight:400;">${escapeHtml(item.category)}</div>` : ""}
        </td>
        <td style="padding:9px 10px;border-bottom:1px solid ${T.border};font-size:13px;text-align:right;font-weight:700;color:${badgeColor};font-variant-numeric:tabular-nums;">
          ${qty} ${unit}
        </td>
        <td style="padding:9px 10px;border-bottom:1px solid ${T.border};font-size:13px;text-align:right;color:${T.textMuted};font-variant-numeric:tabular-nums;">
          ${min} ${unit}
        </td>
        <td style="padding:9px 10px;border-bottom:1px solid ${T.border};font-size:11px;text-align:center;">
          <span style="display:inline-block;padding:3px 8px;border-radius:999px;background:${badgeBg};color:${badgeColor};font-weight:700;">${badgeLabel}</span>
        </td>
        <td style="padding:9px 10px;border-bottom:1px solid ${T.border};font-size:12px;color:${T.textMuted};">
          ${escapeHtml(item.supplier || "—")}
        </td>
      </tr>`;
    })
    .join("");

  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:13px;color:${T.textMuted};">
      Triggered by <strong>${escapeHtml(triggerSource)}</strong>. The following inventory item(s) have reached or dropped below their minimum stock limit:
    </p>
    <table style="width:100%;border-collapse:collapse;border:1px solid ${T.border};margin:12px 0;">
      <thead>
        <tr style="background:${T.bgCanvas};">
          <th style="padding:8px 10px;text-align:left;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Item</th>
          <th style="padding:8px 10px;text-align:right;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Current</th>
          <th style="padding:8px 10px;text-align:right;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Min Limit</th>
          <th style="padding:8px 10px;text-align:center;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Status</th>
          <th style="padding:8px 10px;text-align:left;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Supplier</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="margin-top:18px;">
      <a href="${escapeHtml(stockUrl)}" style="display:inline-block;padding:11px 18px;background:${T.brandPrimary};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;border-radius:10px;">
        Open Inventory &amp; Record Stock-In
      </a>
    </div>
  `;

  const html = wrapEmailLayout({
    accentColor: outCount > 0 ? T.danger : T.warning,
    badgeText: outCount > 0 ? "CRITICAL · OUT OF STOCK" : "INVENTORY · LOW STOCK ALERT",
    title: `${list.length} Stock Item${list.length === 1 ? "" : "s"} Require Restocking`,
    subtitle: outCount > 0 ? `${outCount} item(s) at zero stock` : "Automatic anti-spam cooldown active after this alert",
    bodyHtml
  });

  const textLines = list.map(
    (item) =>
      `- ${item.name} (${item.category || "General"}): ${item.current_qty ?? item.qty ?? 0} ${item.unit || "pcs"} (min: ${item.min_stock ?? item.min_qty ?? 5})`
  );

  const text = [
    `LIMRA Restaurant — Low Stock Alert (${list.length} item(s))`,
    ...textLines,
    `Manage Inventory: ${stockUrl}`
  ].join("\n");

  return { subject, html, text };
}

/**
 * 4. Daily Morning Low-Stock & Previous Day Sales Digest Email Template
 */
export function buildDailyDigestEmail(summary = {}, options = {}) {
  const T = LIMRA_EMAIL_THEME;
  const dateLabel =
    summary.dateLabel ||
    new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const lowItems = Array.isArray(summary.lowStockItems) ? summary.lowStockItems : [];
  const outItems = Array.isArray(summary.outOfStockItems)
    ? summary.outOfStockItems
    : lowItems.filter((i) => Number(i.current_qty ?? i.qty ?? 0) <= 0);
  const sales = summary.yesterdaySales || { totalOrders: 0, grossRevenue: 0, cashRevenue: 0, onlineRevenue: 0 };
  const appUrl = getBaseAppUrl(options.adminUrl);

  const subject = `LIMRA Daily Morning Digest (${dateLabel}) — ${lowItems.length} Low Stock · ${formatCurrencyINR(sales.grossRevenue)} Sales`;

  const stockTableRows = lowItems
    .slice(0, 25)
    .map((item) => {
      const qty = Number(item.current_qty ?? item.qty ?? 0);
      const min = Number(item.min_stock ?? item.min_qty ?? 5);
      const unit = escapeHtml(item.unit || "pcs");
      const color = qty <= 0 ? T.danger : T.warning;
      return `<tr>
        <td style="padding:7px 10px;border-bottom:1px solid ${T.border};font-size:13px;">${escapeHtml(item.name || "Item")}</td>
        <td style="padding:7px 10px;border-bottom:1px solid ${T.border};font-size:13px;text-align:right;font-weight:700;color:${color};">${qty} ${unit}</td>
        <td style="padding:7px 10px;border-bottom:1px solid ${T.border};font-size:13px;text-align:right;color:${T.textMuted};">${min} ${unit}</td>
      </tr>`;
    })
    .join("");

  const bodyHtml = `
    <h2 style="margin:0 0 10px;font-size:15px;color:${T.brandDark};">Last 24 Hours Sales Snapshot</h2>
    <table style="width:100%;border-collapse:separate;border-spacing:8px 0;margin:0 -8px 18px;">
      <tr>
        <td style="padding:12px;background:${T.bgCanvas};border:1px solid ${T.border};border-radius:10px;text-align:center;">
          <div style="font-size:11px;color:${T.textMuted};text-transform:uppercase;">Orders</div>
          <div style="font-size:18px;font-weight:800;margin-top:4px;">${Number(sales.totalOrders || 0)}</div>
        </td>
        <td style="padding:12px;background:${T.bgCanvas};border:1px solid ${T.border};border-radius:10px;text-align:center;">
          <div style="font-size:11px;color:${T.textMuted};text-transform:uppercase;">Net Sales</div>
          <div style="font-size:18px;font-weight:800;margin-top:4px;color:${T.brandPrimaryDark};">${formatCurrencyINR(sales.grossRevenue || 0)}</div>
        </td>
        <td style="padding:12px;background:${T.bgCanvas};border:1px solid ${T.border};border-radius:10px;text-align:center;">
          <div style="font-size:11px;color:${T.textMuted};text-transform:uppercase;">Low / Out Stock</div>
          <div style="font-size:18px;font-weight:800;margin-top:4px;color:${outItems.length > 0 ? T.danger : T.warning};">${lowItems.length} (${outItems.length} out)</div>
        </td>
      </tr>
    </table>

    <h2 style="margin:0 0 10px;font-size:15px;color:${T.brandDark};">Inventory Restock Checklist (${lowItems.length})</h2>
    ${
      lowItems.length === 0
        ? `<p style="padding:12px;background:${T.successBg};color:${T.success};border-radius:10px;font-size:13px;font-weight:600;">All tracked stock items are above minimum thresholds.</p>`
        : `<table style="width:100%;border-collapse:collapse;border:1px solid ${T.border};">
            <thead>
              <tr style="background:${T.bgCanvas};">
                <th style="padding:7px 10px;text-align:left;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Item</th>
                <th style="padding:7px 10px;text-align:right;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Current</th>
                <th style="padding:7px 10px;text-align:right;font-size:12px;color:${T.textMuted};border-bottom:1px solid ${T.border};">Min Limit</th>
              </tr>
            </thead>
            <tbody>${stockTableRows}</tbody>
          </table>`
    }

    <div style="margin-top:18px;">
      <a href="${escapeHtml(appUrl)}/admin#panel-stock" style="display:inline-block;padding:11px 18px;background:${T.brandPrimary};color:#FFFFFF;text-decoration:none;font-weight:700;font-size:13px;border-radius:10px;">
        Open Admin Dashboard
      </a>
    </div>
  `;

  const html = wrapEmailLayout({
    accentColor: T.brandPrimary,
    badgeText: `DAILY DIGEST · ${dateLabel}`,
    title: "LIMRA Morning Operations Briefing",
    subtitle: `${lowItems.length} stock item(s) below threshold · ${Number(sales.totalOrders || 0)} order(s) in last 24h`,
    bodyHtml
  });

  const text = [
    `LIMRA Daily Morning Digest (${dateLabel})`,
    `Sales (24h): ${Number(sales.totalOrders || 0)} orders · ${formatCurrencyINR(sales.grossRevenue || 0)}`,
    `Low Stock Items: ${lowItems.length} (${outItems.length} out of stock)`,
    ...lowItems.slice(0, 25).map((i) => `- ${i.name}: ${i.current_qty ?? i.qty ?? 0} ${i.unit || "pcs"} (min ${i.min_stock ?? i.min_qty ?? 5})`),
    `Dashboard: ${appUrl}/admin`
  ].join("\n");

  return { subject, html, text };
}

const MAX_RUNTIME_NOTIFICATION_LOGS = 100;
const runtimeNotificationLogs = [];

export function getRuntimeNotificationLogs(limit = 50) {
  const n = Math.min(Math.max(1, parseInt(limit, 10) || 50), MAX_RUNTIME_NOTIFICATION_LOGS);
  return runtimeNotificationLogs.slice(0, n).map((r) => ({ ...r }));
}

export function clearRuntimeNotificationLogs() {
  runtimeNotificationLogs.length = 0;
}

function recordRuntimeLog(record) {
  runtimeNotificationLogs.unshift({ ...record });
  if (runtimeNotificationLogs.length > MAX_RUNTIME_NOTIFICATION_LOGS) {
    runtimeNotificationLogs.length = MAX_RUNTIME_NOTIFICATION_LOGS;
  }
}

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

/**
 * Safely insert a delivery audit row into public.notification_logs
 * (with in-memory ring-buffer fallback when migration 20261215000000 has not been applied yet)
 */
export async function logNotification(entry = {}, dbClient = supabase) {
  try {
    const allowedEvents = new Set([
      "new_order",
      "unaccepted_escalation",
      "unaccepted_critical",
      "low_stock",
      "out_of_stock",
      "daily_digest",
      "test"
    ]);
    const allowedChannels = new Set(["email", "web_push", "whatsapp", "webhook"]);
    const allowedStatuses = new Set(["sent", "failed", "skipped", "simulated"]);

    const record = {
      id: entry.id || crypto.randomUUID(),
      event_type: allowedEvents.has(entry.event_type) ? entry.event_type : "test",
      channel: allowedChannels.has(entry.channel) ? entry.channel : "email",
      recipient: String(entry.recipient || "unknown").slice(0, 320),
      subject: String(entry.subject || "").slice(0, 300),
      reference_id: entry.reference_id ? String(entry.reference_id).slice(0, 120) : null,
      status: allowedStatuses.has(entry.status) ? entry.status : "sent",
      provider: String(entry.provider || "resend").slice(0, 60),
      provider_response:
        entry.provider_response && typeof entry.provider_response === "object"
          ? entry.provider_response
          : {},
      error_message: entry.error_message ? String(entry.error_message).slice(0, 500) : null,
      created_at: entry.created_at || new Date().toISOString()
    };

    const { error } = await dbClient.from("notification_logs").insert([record]);
    if (error) {
      recordRuntimeLog(record);
      const schemaPending = isMissingSchemaError(error);
      if (!schemaPending) {
        console.warn("[Notification Log Warning]:", error.message);
      }
      return { logged: false, storedInMemory: true, schemaPending, error: error.message, record };
    }
    return { logged: true, storedInMemory: false, schemaPending: false, record };
  } catch (err) {
    console.warn("[Notification Log Exception]:", err.message);
    return { logged: false, error: err.message };
  }
}

/**
 * Unified Server-Side Email Sender (Resend HTTP API primary + safe fallback logging)
 */
export async function sendEmail({
  to,
  subject,
  html,
  text = "",
  eventType = "test",
  referenceId = null,
  channel = "email",
  dbClient = supabase,
  fetchImpl = globalThis.fetch,
  apiKey = process.env.RESEND_API_KEY,
  fromEmail = process.env.RESEND_FROM_EMAIL || "LIMRA Restaurant <onboarding@resend.dev>"
} = {}) {
  const recipients = normalizeRecipientList(to);
  if (recipients.length === 0) {
    await logNotification(
      {
        event_type: eventType,
        channel,
        recipient: "none",
        subject,
        reference_id: referenceId,
        status: "skipped",
        provider: "none",
        error_message: "No valid recipient emails configured"
      },
      dbClient
    );
    return {
      success: false,
      skipped: true,
      status: "skipped",
      mode: "none",
      recipients: [],
      error: "No valid recipient emails configured"
    };
  }

  const cleanApiKey = String(apiKey || "").trim();
  const isTestEnv = process.env.NODE_ENV === "test" || process.env.LIMRA_TEST_ENV === "true";
  const isCustomFetchMock = typeof fetchImpl === "function" && fetchImpl !== globalThis.fetch;

  // Primary Path: Resend HTTP API
  if ((!isTestEnv || isCustomFetchMock) && cleanApiKey && typeof fetchImpl === "function") {
    try {
      const response = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cleanApiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: fromEmail,
          to: recipients,
          subject: String(subject || "LIMRA Restaurant Alert"),
          html: String(html || ""),
          ...(text ? { text: String(text) } : {})
        })
      });

      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        await logNotification(
          {
            event_type: eventType,
            channel,
            recipient: recipients.join(", "),
            subject,
            reference_id: referenceId,
            status: "sent",
            provider: "resend",
            provider_response: body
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
          providerResponse: body
        };
      }

      const errMsg = body?.message || body?.error || `Resend HTTP ${response.status}`;
      await logNotification(
        {
          event_type: eventType,
          channel,
          recipient: recipients.join(", "),
          subject,
          reference_id: referenceId,
          status: "failed",
          provider: "resend",
          provider_response: body,
          error_message: errMsg
        },
        dbClient
      );
      return {
        success: false,
        status: "failed",
        mode: "resend",
        provider: "resend",
        recipients,
        error: errMsg,
        providerResponse: body
      };
    } catch (err) {
      await logNotification(
        {
          event_type: eventType,
          channel,
          recipient: recipients.join(", "),
          subject,
          reference_id: referenceId,
          status: "failed",
          provider: "resend",
          error_message: err.message
        },
        dbClient
      );
      return {
        success: false,
        status: "failed",
        mode: "resend",
        provider: "resend",
        recipients,
        error: err.message
      };
    }
  }

  // Safe Fallback Path when RESEND_API_KEY is not yet configured (dev/staging/offline)
  if (process.env.NODE_ENV !== "test") {
    console.log(
      `[LIMRA Mailer Fallback] (${eventType}) To: ${recipients.join(", ")} | Subject: ${subject}`
    );
  }

  await logNotification(
    {
      event_type: eventType,
      channel,
      recipient: recipients.join(", "),
      subject,
      reference_id: referenceId,
      status: "simulated",
      provider: "console_fallback",
      provider_response: {
        simulated: true,
        reason: "RESEND_API_KEY not configured"
      }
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
    messageId: `sim_${crypto.randomUUID().slice(0, 8)}`
  };
}
