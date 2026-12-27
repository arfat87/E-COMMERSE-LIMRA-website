import QRCode from 'qrcode';
import {
  calculateOrderBilling,
  CGST_RATE_PCT,
  formatBillAmount,
  formatFyInvoiceNumber,
  parseNotesBillingMetadata,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
  validateFssai,
  validateGstin,
} from '@limra/shared';
import { enqueuePrintJob, updatePrintJob } from './offline-db.js';
import type {
  OrderItemRecord,
  OrderRecord,
  PrinterSettingsRecord,
  PrintJobType,
} from './module-types.js';

export interface ElectronPrintResult {
  success: boolean;
  hardware_confirmed?: boolean;
  deviceName?: string;
  error?: string;
}

declare global {
  interface Window {
    electronPOS?: {
      printReceipt?: (options: {
        html?: string;
        printerName?: string;
        silent?: boolean;
        paperWidth?: number;
      }) => Promise<ElectronPrintResult>;
      getPrinters?: () => Promise<Array<{ name: string; isDefault?: boolean }>>;
      getPrinterStatus?: (requestedName?: string) => Promise<{
        printers?: Array<{ name: string; isDefault?: boolean }>;
        resolvedName?: string;
        matchedRule?: string;
        isDefault?: boolean;
      }>;
    };
  }
}

const PRINT_BRIDGE_WS_URL = 'ws://127.0.0.1:3000';
const PRINT_BRIDGE_HTTP_URL = 'http://127.0.0.1:3000/api/print-silent';

const ESC_COMMANDS = {
  INIT: '\x1B\x40',
  ALIGN_LEFT: '\x1B\x61\x00',
  ALIGN_CENTER: '\x1B\x61\x01',
  BOLD_ON: '\x1B\x45\x01',
  BOLD_OFF: '\x1B\x45\x00',
  DOUBLE_HEIGHT: '\x1B\x21\x10',
  DOUBLE_SIZE: '\x1B\x21\x30',
  NORMAL: '\x1B\x21\x00',
  LINE_FEED: '\x0A',
  PARTIAL_CUT: '\x1D\x56\x42\x03',
  FULL_CUT: '\x1D\x56\x41\x03',
  DRAWER_KICK: '\x1B\x70\x00\x19\xFA',
} as const;

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getColumnWidth(paperWidth: number | string = 80): number {
  return parseInt(String(paperWidth), 10) === 58 ? 32 : 48;
}

function padRight(str = '', len = 0): string {
  const s = String(str);
  return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

function padLeft(str = '', len = 0): string {
  const s = String(str);
  return s.length >= len ? s.slice(0, len) : ' '.repeat(len - s.length) + s;
}

function formatTwoColumns(left = '', right = '', totalWidth = 48): string {
  const l = String(left);
  const r = String(right);
  const spaces = totalWidth - l.length - r.length;
  if (spaces > 0) return l + ' '.repeat(spaces) + r;
  const maxLeft = Math.max(0, totalWidth - r.length - 1);
  return `${l.slice(0, maxLeft)} ${r}`;
}

function wrapText(text = '', maxWidth = 48): string[] {
  if (!text) return [];
  const words = String(text).split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current + (current ? ' ' : '') + w).length <= maxWidth) {
      current += (current ? ' ' : '') + w;
    } else {
      if (current) lines.push(current);
      current = w.length > maxWidth ? w.slice(0, maxWidth) : w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface ReceiptBuildOptions {
  type?: PrintJobType;
  isReprint?: boolean;
  roundNumber?: number;
  isNewOnly?: boolean;
  upiQrDataUrl?: string;
  reviewQrDataUrl?: string;
  copyNumber?: number;
  totalCopies?: number;
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function resolveUpiId(settings: PrinterSettingsRecord): string {
  return String(settings.bill_upi_id || settings.upi_id || '').trim();
}

function resolveUpiPayeeName(settings: PrinterSettingsRecord): string {
  return String(
    settings.bill_upi_payee_name ||
      settings.upi_name ||
      settings.restaurant_name ||
      'LIMRA RESTAURANT',
  ).trim();
}

function resolveLogoSrc(settings: PrinterSettingsRecord): string {
  const candidate = String(
    settings.bill_logo_url || settings.restaurant_logo || settings.logo_url || '',
  ).trim();
  if (!candidate) return '/images/logo.png';
  if (
    candidate.startsWith('/') ||
    /^https?:\/\//i.test(candidate) ||
    /^data:image\/[a-z0-9.+-]+;base64,/i.test(candidate)
  ) {
    return candidate;
  }
  return '/images/logo.png';
}

function buildUpiPayUri(
  upiId: string,
  payeeName: string,
  amount: number,
  invoiceNumber?: string,
): string {
  const pa = encodeURIComponent(upiId.trim());
  const pn = encodeURIComponent((payeeName || 'LIMRA RESTAURANT').trim());
  const am = Math.max(0, amount).toFixed(2);
  const tn = invoiceNumber ? `&tn=${encodeURIComponent(`Inv ${invoiceNumber}`)}` : '';
  return `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR${tn}`;
}

function resolveRegulatoryMetadata(order: OrderRecord, settings: PrinterSettingsRecord) {
  const rawGstin = String(order.gstin || settings.restaurant_gstin || settings.gstin || '').trim();
  const rawFssai = String(
    order.fssai || settings.restaurant_fssai || settings.fssai_number || settings.fssai || '',
  ).trim();
  const sacCode = String(order.sac_code || settings.sac_code || SAC_RESTAURANT_SERVICE).trim();
  const invoiceNumber =
    String(order.invoice_number || '').trim() ||
    (order.order_number
      ? formatFyInvoiceNumber(
          Number(String(order.order_number).replace(/\D/g, '')) || 1,
          order.settled_at || order.created_at || new Date(),
        )
      : 'PENDING');

  return {
    gstin: rawGstin,
    gstinValid: rawGstin ? validateGstin(rawGstin) : false,
    fssai: rawFssai,
    fssaiValid: rawFssai ? validateFssai(rawFssai) : false,
    sacCode: sacCode || SAC_RESTAURANT_SERVICE,
    invoiceNumber,
  };
}

function resolveOrderItems(order: OrderRecord, items: OrderItemRecord[] = []): OrderItemRecord[] {
  if (Array.isArray(items) && items.length > 0) return items;
  if (Array.isArray(order.items) && order.items.length > 0) return order.items;
  if (Array.isArray(order.order_items) && order.order_items.length > 0) return order.order_items;
  return [];
}

function resolveOrderTypeLabel(order: OrderRecord): {
  isDelivery: boolean;
  isPickup: boolean;
  tableInfo: string;
  orderTypeLabel: string;
} {
  const orderType = String(
    order.order_type || (order.table_number ? 'table' : 'takeaway'),
  ).toLowerCase();
  const isDelivery = orderType === 'delivery';
  const isPickup = orderType === 'pickup' || orderType === 'takeaway';
  const tableInfo = order.table_number ? String(order.table_number) : '';

  let orderTypeLabel = 'DINE-IN';
  if (isDelivery) orderTypeLabel = 'HOME DELIVERY';
  else if (tableInfo) orderTypeLabel = `TABLE ${tableInfo}`;
  else if (isPickup) orderTypeLabel = 'TAKEAWAY';

  return { isDelivery, isPickup, tableInfo, orderTypeLabel };
}

function stripInternalNoteTokens(notes?: string | null): string {
  return String(notes || '')
    .replace(/\[[A-Z0-9_]+:[^\]]*\]/g, '')
    .trim();
}

/**
 * Wraps compact thermal receipt/KOT markup into a TVS RP3200 Plus calibrated
 * standalone HTML document (`72mm` printable on `80mm` roll, `48mm` printable on `58mm` roll).
 */
export function buildPrintableThermalDocument(
  bodyHtml: string,
  paperWidth: number | string = 80,
  title = 'LIMRA Thermal Slip',
): string {
  const is58 = String(paperWidth) === '58';
  const paperWidthMm = is58 ? '58' : '80';
  const printableWidthMm = is58 ? '48' : '72';
  const wPx = is58 ? 220 : 272;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: ${paperWidthMm}mm auto; margin: 0mm; }
    @media print {
      html, body {
        width: ${printableWidthMm}mm !important;
        margin: 0 !important;
        padding: 0 !important;
        height: auto !important;
        overflow: visible !important;
      }
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: #fff;
      color: #000 !important;
      width: ${printableWidthMm}mm;
      font-family: 'Courier New', Courier, monospace, sans-serif;
      font-weight: 800;
      -webkit-font-smoothing: antialiased;
    }
    .thermal-print-wrapper {
      width: ${wPx}px !important;
      max-width: ${wPx}px !important;
      margin: 0 !important;
      padding: 0 !important;
      color: #000 !important;
    }
    .cp-page-break {
      page-break-after: always;
      break-after: page;
      height: 1px;
    }
  </style>
</head>
<body>
  <div class="thermal-print-wrapper">
    ${bodyHtml}
  </div>
</body>
</html>`;
}

/**
 * Builds a Rule-46 compliant ESC/POS receipt stream with GSTIN (15-char),
 * FSSAI (14-digit), SAC 996331, CGST 2.5% + SGST 2.5%, and FY invoice_number.
 */
export function buildEscPosReceipt(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): string {
  const effectiveItems = resolveOrderItems(order, items);
  const width = getColumnWidth(settings.bill_paper_width || 80);
  const is58 = width === 32;
  const sep = '-'.repeat(width);
  const dsep = '='.repeat(width);
  const isReprint = Boolean(options.isReprint);
  const reg = resolveRegulatoryMetadata(order, settings);

  let out = ESC_COMMANDS.INIT;
  const payMode = String(order.payment_method || order.payment_mode || '').toLowerCase();
  if (payMode.includes('cash')) {
    out += ESC_COMMANDS.DRAWER_KICK;
  }

  out += ESC_COMMANDS.ALIGN_CENTER;
  if (settings.bill_show_logo !== false) {
    out += '[ LIMRA ]' + ESC_COMMANDS.LINE_FEED;
  }
  out += ESC_COMMANDS.BOLD_ON + ESC_COMMANDS.DOUBLE_SIZE;
  out += (settings.restaurant_name || 'LIMRA RESTAURANT') + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.NORMAL;

  const customHeaderText = String(settings.bill_header_text || '').trim();
  if (customHeaderText) {
    for (const line of wrapText(customHeaderText, width)) {
      out += line + ESC_COMMANDS.LINE_FEED;
    }
  }

  if (settings.restaurant_address) {
    for (const line of wrapText(settings.restaurant_address, width)) {
      out += line + ESC_COMMANDS.LINE_FEED;
    }
  }
  if (settings.restaurant_phone) {
    out += `Tel: ${settings.restaurant_phone}` + ESC_COMMANDS.LINE_FEED;
  }
  if (reg.gstin) {
    out += `GSTIN: ${reg.gstin}` + ESC_COMMANDS.LINE_FEED;
  }
  if (reg.fssai) {
    out += `FSSAI: ${reg.fssai}` + ESC_COMMANDS.LINE_FEED;
  }
  out += `SAC: ${reg.sacCode}` + ESC_COMMANDS.LINE_FEED;

  if (isReprint) {
    out += dsep + ESC_COMMANDS.LINE_FEED;
    out += ESC_COMMANDS.BOLD_ON + '*** DUPLICATE / REPRINT INVOICE ***' + ESC_COMMANDS.LINE_FEED;
    out += ESC_COMMANDS.BOLD_OFF;
  }

  out += dsep + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.BOLD_ON;
  const { orderTypeLabel } = resolveOrderTypeLabel(order);
  const prefix = isReprint ? 'DUPLICATE TAX INVOICE' : 'TAX INVOICE';
  out += `${prefix} - ${orderTypeLabel}` + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.BOLD_OFF + sep + ESC_COMMANDS.LINE_FEED;

  out += ESC_COMMANDS.ALIGN_LEFT;
  const ordNo = order.order_number ? `#${order.order_number}` : '—';
  const dateStr = new Date(order.created_at || Date.now()).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  out += formatTwoColumns(`Inv: ${reg.invoiceNumber}`, dateStr, width) + ESC_COMMANDS.LINE_FEED;
  out += formatTwoColumns(`Order: ${ordNo}`, `SAC: ${reg.sacCode}`, width) + ESC_COMMANDS.LINE_FEED;
  if (order.customer_name) {
    const phoneSuffix =
      order.customer_phone && order.customer_phone !== '9999999999'
        ? ` (${order.customer_phone})`
        : '';
    out += `Guest: ${order.customer_name}${phoneSuffix}`.slice(0, width) + ESC_COMMANDS.LINE_FEED;
  }
  out += sep + ESC_COMMANDS.LINE_FEED;

  out += ESC_COMMANDS.BOLD_ON;
  out += is58
    ? padRight('Item', 16) + padLeft('Qty', 3) + padLeft('Rate', 6) + padLeft('Amt', 7)
    : padRight('Item', 26) + padLeft('Qty', 4) + padLeft('Rate', 8) + padLeft('Amt', 10);
  out += ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF + sep + ESC_COMMANDS.LINE_FEED;

  for (const item of effectiveItems) {
    const name = item.item_name || item.name || 'Item';
    const qty = Number(item.quantity ?? item.qty ?? 1);
    const price = Number(item.unit_price ?? item.price ?? 0);
    const lineTotal = Number(item.line_total ?? qty * price);
    const nameCol = is58 ? 16 : 26;
    const cols = is58
      ? padLeft(String(qty), 3) + padLeft(price.toFixed(0), 6) + padLeft(lineTotal.toFixed(2), 7)
      : padLeft(String(qty), 4) + padLeft(price.toFixed(0), 8) + padLeft(lineTotal.toFixed(2), 10);

    out += padRight(name, nameCol) + cols + ESC_COMMANDS.LINE_FEED;
    if (name.length > nameCol) {
      out += ` ${name.slice(nameCol, nameCol + (is58 ? 28 : 44))}` + ESC_COMMANDS.LINE_FEED;
    }
  }

  out += sep + ESC_COMMANDS.LINE_FEED;

  const parsedMeta = parseNotesBillingMetadata(order.notes);
  const deliveryFee =
    String(order.order_type || '').toLowerCase() === 'delivery'
      ? Number(order.delivery_fee ?? parsedMeta.deliveryFee ?? 0)
      : 0;
  const cgstRate = Number(settings.cgst_rate ?? parsedMeta.cgstRate ?? CGST_RATE_PCT);
  const sgstRate = Number(settings.sgst_rate ?? parsedMeta.sgstRate ?? SGST_RATE_PCT);

  const billing = calculateOrderBilling({
    items: effectiveItems,
    deliveryFee,
    discountAmt: Number(order.discount_amount ?? parsedMeta.discountAmt ?? 0),
    discountPct: Number(parsedMeta.discountPct ?? 0),
    cgstRate,
    sgstRate,
    isInterstate: Boolean(parsedMeta.isInterstate),
  });

  const grandTotal = Number(order.total_amount ?? billing.grandTotal);
  out += formatTwoColumns('Subtotal:', `Rs.${billing.subtotal.toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
  if (billing.discountAmt > 0) {
    out += formatTwoColumns('Discount:', `-Rs.${billing.discountAmt.toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
    out += formatTwoColumns('Net Taxable:', `Rs.${billing.taxableValue.toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
  }
  if (settings.bill_show_tax_summary !== false) {
    if (billing.isInterstate) {
      out += formatTwoColumns(`IGST @ ${billing.totalGstRate}%:`, `Rs.${billing.totalGst.toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
    } else {
      out += formatTwoColumns(`CGST @ ${cgstRate}%:`, `Rs.${billing.cgstAmt.toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
      out += formatTwoColumns(`SGST @ ${sgstRate}%:`, `Rs.${billing.sgstAmt.toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
    }
  }
  if (deliveryFee > 0) {
    out += formatTwoColumns('Delivery Fee:', `Rs.${deliveryFee.toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
  }
  if (billing.roundOff !== 0) {
    const sign = billing.roundOff < 0 ? '-' : '+';
    out += formatTwoColumns('Round Off:', `${sign}Rs.${Math.abs(billing.roundOff).toFixed(2)}`, width) + ESC_COMMANDS.LINE_FEED;
  }

  out += dsep + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.BOLD_ON + ESC_COMMANDS.DOUBLE_HEIGHT;
  out += formatTwoColumns('GRAND TOTAL:', formatBillAmount(grandTotal), width) + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.NORMAL + dsep + ESC_COMMANDS.LINE_FEED;

  const paymentMode = String(order.payment_method || order.payment_mode || 'CASH').toUpperCase();
  const paymentStatus = String(order.payment_status || 'PAID').toUpperCase();
  out += formatTwoColumns(`Payment: ${paymentMode}`, `Status: ${paymentStatus}`, width) + ESC_COMMANDS.LINE_FEED;

  const upiId = resolveUpiId(settings);
  if (settings.bill_show_upi_qr && upiId) {
    const upiUri = buildUpiPayUri(
      upiId,
      resolveUpiPayeeName(settings),
      grandTotal,
      reg.invoiceNumber,
    );
    out += sep + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.ALIGN_CENTER;
    out += ESC_COMMANDS.BOLD_ON + 'SCAN & PAY VIA UPI' + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
    out += `UPI ID: ${upiId}` + ESC_COMMANDS.LINE_FEED;
    out += `Amount: Rs.${grandTotal.toFixed(2)}` + ESC_COMMANDS.LINE_FEED;
    out += upiUri.slice(0, width) + ESC_COMMANDS.LINE_FEED;
  }

  const reviewUrl = String(settings.bill_review_url || '').trim();
  if (settings.bill_show_review_qr && reviewUrl) {
    out += sep + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.ALIGN_CENTER;
    out += ESC_COMMANDS.BOLD_ON + (settings.bill_review_heading || 'LOVE YOUR EXPERIENCE?') + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
    for (const line of wrapText(reviewUrl, width)) {
      out += line + ESC_COMMANDS.LINE_FEED;
    }
  }

  out += sep + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.ALIGN_CENTER;
  out += (settings.bill_footer_message || 'Thank You! Visit Again.') + ESC_COMMANDS.LINE_FEED;
  out += (settings.restaurant_name || 'LIMRA RESTAURANT') + ESC_COMMANDS.LINE_FEED;

  const feedLines = clampInt(settings.bill_bottom_feed, 3, 0, 10);
  out += ESC_COMMANDS.LINE_FEED.repeat(feedLines);
  out += settings.bill_auto_cut === 'full' ? ESC_COMMANDS.FULL_CUT : ESC_COMMANDS.PARTIAL_CUT;
  return out;
}

export function buildEscPosKot(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): string {
  const effectiveItems = resolveOrderItems(order, items);
  const width = getColumnWidth(settings.kot_paper_width || 80);
  const sep = '-'.repeat(width);
  const dsep = '='.repeat(width);
  const roundNumber = Number(options.roundNumber || order.current_round || 1);

  let out = ESC_COMMANDS.INIT + ESC_COMMANDS.ALIGN_CENTER;
  if (options.isReprint) {
    out += ESC_COMMANDS.BOLD_ON + '*** REPRINT - DUPLICATE KOT ***' + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
  }
  out += ESC_COMMANDS.BOLD_ON + ESC_COMMANDS.DOUBLE_SIZE + '** KOT - KITCHEN ORDER **' + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.NORMAL;
  if (options.isNewOnly || roundNumber > 1) {
    out += ESC_COMMANDS.BOLD_ON + `>>> ROUND #${roundNumber} <<<` + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
  }

  out += dsep + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_ON + ESC_COMMANDS.DOUBLE_HEIGHT;
  out += (order.table_number ? `TABLE ${order.table_number}` : String(order.order_type || 'DINE_IN').toUpperCase()) + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.NORMAL + sep + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.ALIGN_LEFT;

  const ordNo = order.order_number ? `#${order.order_number}` : '—';
  const timeStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  out += formatTwoColumns(`KOT ${ordNo} (R${roundNumber})`, `Time: ${timeStr}`, width) + ESC_COMMANDS.LINE_FEED;
  out += sep + ESC_COMMANDS.LINE_FEED;

  for (const item of effectiveItems) {
    const name = item.item_name || item.name || 'Item';
    const qty = Number(item.quantity ?? item.qty ?? 1);
    out += ESC_COMMANDS.BOLD_ON + padRight(`[${qty}x]`, 6) + name.slice(0, width - 6) + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
    if (item.notes) {
      out += `      * ${item.notes}`.slice(0, width) + ESC_COMMANDS.LINE_FEED;
    }
  }

  const cleanNotes = stripInternalNoteTokens(order.notes);
  if (cleanNotes) {
    out += sep + ESC_COMMANDS.LINE_FEED;
    for (const line of wrapText(`NOTE: ${cleanNotes}`, width)) {
      out += ESC_COMMANDS.BOLD_ON + line + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
    }
  }

  out += dsep + ESC_COMMANDS.LINE_FEED;
  const feedLines = clampInt(settings.kot_bottom_feed, 3, 0, 10);
  out += ESC_COMMANDS.LINE_FEED.repeat(feedLines);
  out += settings.kot_auto_cut === 'full' ? ESC_COMMANDS.FULL_CUT : ESC_COMMANDS.PARTIAL_CUT;
  return out;
}

/**
 * Restored compact deep-bold TVS RP3200 Plus calibrated Kitchen Order Ticket (KOT) HTML
 * matching legacy `b32ed04` (`272px` for 80mm roll / `220px` for 58mm roll).
 */
export function buildKotHtml(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): string {
  const effectiveItems = resolveOrderItems(order, items);
  const is58 = String(settings.kot_paper_width || 80) === '58';
  const wPx = is58 ? 220 : 272;
  const sideGapPx = 2;
  const kotFontSize =
    settings.kot_font_size === 'xlarge'
      ? '16px'
      : settings.kot_font_size === 'medium'
        ? '12px'
        : '14px';
  const restName = String(settings.restaurant_name || 'LIMRA RESTAURANT').trim();
  const orderNum = order.order_number || String(order.id || 'COUNTER').slice(0, 8);
  const roundNumber = Number(options.roundNumber || order.current_round || 1);
  const { tableInfo, orderTypeLabel } = resolveOrderTypeLabel(order);
  const formattedTime = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const cleanOrderNotes = stripInternalNoteTokens(order.notes);

  const itemsHtml = effectiveItems
    .map((it) => {
      const qty = Number(it.quantity ?? it.qty ?? 1) || 0;
      const name = String(it.item_name || it.name || 'Item');
      const note = String(it.notes || '').trim();
      if (qty <= 0) return '';
      return `<div style="padding:3px 0;border-bottom:1px dashed #000;color:#000;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:4px;">
          <span style="font-weight:800;font-size:${kotFontSize};line-height:1.2;color:#000;">${escapeHtml(name)}</span>
          <span style="font-weight:900;font-size:${kotFontSize};border:1px solid #000;padding:0 4px;white-space:nowrap;color:#000;">x${qty}</span>
        </div>
        ${note ? `<div style="font-size:10.5px;font-weight:900;color:#000;margin-top:2px;padding:1px 3px;border-left:3px solid #000;background:#eee;">NOTE: ${escapeHtml(note)}</div>` : ''}
      </div>`;
    })
    .join('');

  return `<div style="width:${wPx}px;max-width:${wPx}px;font-family:'Courier New',Courier,monospace,sans-serif;font-size:11px;font-weight:800;color:#000 !important;background:#fff;padding:2px ${sideGapPx}px;margin:0;line-height:1.3;box-sizing:border-box;-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;">
    <div style="text-align:center;border-bottom:2px solid #000;padding-bottom:4px;margin-bottom:6px;color:#000;">
      <div style="font-size:14px;font-weight:900;letter-spacing:0.8px;color:#000;">** KOT - KITCHEN ORDER **</div>
      <div style="font-size:10px;font-weight:800;color:#000;">${escapeHtml(restName)}</div>
      ${options.isReprint ? '<div style="margin-top:2px;font-size:10.5px;font-weight:900;border:1px solid #000;padding:1px 4px;display:inline-block;">REPRINT COPY — DO NOT DUPLICATE</div>' : ''}
      ${options.isNewOnly || roundNumber > 1 ? `<div style="margin-top:2px;font-size:11px;font-weight:900;background:#000;color:#fff;padding:1px 6px;display:inline-block;">ROUND #${roundNumber} ADD-ON</div>` : ''}
    </div>
    <div style="font-size:10.5px;font-weight:800;line-height:1.3;margin-bottom:4px;color:#000;">
      <div style="display:flex;justify-content:space-between;">
        <span><strong>Order #:</strong> ${escapeHtml(orderNum)}</span>
        <span><strong>Time:</strong> ${escapeHtml(formattedTime)}</span>
      </div>
      ${tableInfo ? `<div style="margin-top:3px;font-size:12.5px;font-weight:900;border:1.5px solid #000;padding:2px 4px;text-align:center;color:#000;">TABLE: ${escapeHtml(tableInfo)}</div>` : ''}
      <div style="margin-top:2px;"><strong>Type:</strong> ${escapeHtml(orderTypeLabel)}</div>
      ${order.customer_name ? `<div><strong>Guest:</strong> ${escapeHtml(order.customer_name)}</div>` : ''}
    </div>
    <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
    <div>${itemsHtml || '<div style="padding:4px 0;text-align:center;">No items</div>'}</div>
    ${cleanOrderNotes ? `<div style="font-size:10.5px;font-weight:900;color:#000;margin-top:4px;padding:2px 4px;border-left:3px solid #000;background:#eee;">ORDER NOTE: ${escapeHtml(cleanOrderNotes)}</div>` : ''}
    <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
    <div style="text-align:center;font-size:10.5px;font-weight:900;margin-top:4px;color:#000;">— KITCHEN COPY —</div>
    <div style="height:3mm;line-height:1;"></div>
  </div>`;
}

/**
 * Builds the restored compact deep-bold TVS RP3200 Plus calibrated Tax Invoice HTML
 * (`272px` for 80mm roll / `220px` for 58mm roll) with Rule-46 GSTIN, FSSAI,
 * SAC 996331, CGST 2.5% + SGST 2.5%, FY invoice_number, and ON/OFF UPI & Review QR codes.
 */
export function buildReceiptHtml(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): string {
  if (options.type === 'KOT') {
    return buildKotHtml(order, items, settings, options);
  }

  const effectiveItems = resolveOrderItems(order, items);
  const reg = resolveRegulatoryMetadata(order, settings);
  const parsedMeta = parseNotesBillingMetadata(order.notes);
  const { isDelivery, orderTypeLabel } = resolveOrderTypeLabel(order);
  const deliveryFee = isDelivery
    ? Math.max(0, Number(order.delivery_fee ?? parsedMeta.deliveryFee ?? 0) || 0)
    : 0;
  const cgstRate = Number(settings.cgst_rate ?? parsedMeta.cgstRate ?? CGST_RATE_PCT);
  const sgstRate = Number(settings.sgst_rate ?? parsedMeta.sgstRate ?? SGST_RATE_PCT);
  const billing = calculateOrderBilling({
    items: effectiveItems,
    deliveryFee,
    discountAmt: Number(order.discount_amount ?? parsedMeta.discountAmt ?? 0),
    discountPct: Number(parsedMeta.discountPct ?? 0),
    cgstRate,
    sgstRate,
    isInterstate: Boolean(parsedMeta.isInterstate),
  });
  const grandTotal = Number(order.total_amount ?? billing.grandTotal);

  const is58 = String(settings.bill_paper_width || 80) === '58';
  const wPx = is58 ? 220 : 272;
  const sideGapPx = 2;
  const fontSizeNum = Number(settings.bill_font_size ?? 11.5) || 11.5;
  const fontSizePx = `${fontSizeNum}px`;
  const headerFontSize = `${Math.max(13, fontSizeNum + 3.5)}px`;
  const subFontSize = `${Math.max(9.5, fontSizeNum - 1)}px`;
  const totalFontSize = `${Math.max(13, fontSizeNum + 2.5)}px`;
  const fontWeight = String(settings.bill_font_weight || '800');
  const lineSpacing =
    settings.bill_density === 'ultra-compact'
      ? '1.15'
      : settings.bill_density === 'comfortable'
        ? '1.35'
        : '1.25';
  const rowPadding = settings.bill_density === 'ultra-compact' ? '1px 1px' : '2px 1px';
  const colWidths = is58
    ? { item: '104px', qty: '24px', rate: '38px', amt: '50px' }
    : { item: '136px', qty: '28px', rate: '44px', amt: '60px' };

  const restName = String(settings.restaurant_name || 'LIMRA RESTAURANT').trim();
  const restAddr = String(settings.restaurant_address || '').trim();
  const restPhone = String(settings.restaurant_phone || '').trim();
  const customHeaderText = String(settings.bill_header_text || '').trim();
  const footerMsg = String(settings.bill_footer_message || 'Thank You! Visit Again.').trim();
  const showLogo = settings.bill_show_logo !== false;
  const logoSrc = resolveLogoSrc(settings);

  const upiId = resolveUpiId(settings);
  const qrSize = String(settings.bill_qr_size || 'medium').toLowerCase();
  const qrDimension = qrSize === 'small' ? '58px' : qrSize === 'large' ? '82px' : '68px';
  const showUpiQr = Boolean(settings.bill_show_upi_qr && qrSize !== 'none' && upiId);
  const upiUri = showUpiQr
    ? buildUpiPayUri(upiId, resolveUpiPayeeName(settings), grandTotal, reg.invoiceNumber)
    : '';

  const reviewUrl = String(settings.bill_review_url || '').trim();
  const showReviewQr = Boolean(settings.bill_show_review_qr && reviewUrl);

  const orderNum = order.order_number || String(order.id || 'COUNTER').slice(0, 8);
  const formattedDate = new Date(order.created_at || Date.now()).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const invoiceBadge = options.isReprint
    ? `DUPLICATE TAX INVOICE — ${orderTypeLabel}`
    : `TAX INVOICE — ${orderTypeLabel}`;
  const payMode = String(order.payment_method || order.payment_mode || 'CASH').toUpperCase();
  const payStatus = String(order.payment_status || 'PAID').toUpperCase();

  const rowsHtml = effectiveItems
    .map((item) => {
      const name = escapeHtml(item.item_name || item.name || 'Item');
      const qty = Number(item.quantity ?? item.qty ?? 1);
      const rate = Number(item.unit_price ?? item.price ?? 0);
      const amt = Number(item.line_total ?? qty * rate);
      const itemNote = String(item.notes || '').trim();
      return `<tr style="border-bottom:1px dashed #000;">
        <td style="padding:${rowPadding};font-size:${fontSizePx};font-weight:800;line-height:1.2;color:#000;word-break:break-word;vertical-align:top;">
          ${name}
          ${itemNote ? `<div style="font-size:${subFontSize};font-style:italic;font-weight:700;color:#000;margin-top:1px;">Note: ${escapeHtml(itemNote)}</div>` : ''}
        </td>
        <td style="padding:${rowPadding};font-size:${fontSizePx};text-align:center;font-weight:900;color:#000;vertical-align:top;">${qty}</td>
        <td style="padding:${rowPadding};font-size:${fontSizePx};text-align:right;padding-right:4px;font-weight:700;color:#000;vertical-align:top;font-variant-numeric:tabular-nums;">₹${rate.toFixed(0)}</td>
        <td style="padding:${rowPadding};font-size:${fontSizePx};text-align:right;font-weight:900;color:#000;vertical-align:top;font-variant-numeric:tabular-nums;">₹${amt.toFixed(2)}</td>
      </tr>`;
    })
    .join('');

  return `<div style="width:${wPx}px;max-width:${wPx}px;font-family:'Courier New',Courier,monospace,sans-serif;font-size:${fontSizePx};font-weight:${fontWeight};color:#000 !important;background:#fff;padding:2px ${sideGapPx}px;margin:0;box-sizing:border-box;line-height:${lineSpacing};-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;">
    <div style="text-align:center;margin-bottom:3px;color:#000;">
      ${
        showLogo && logoSrc
          ? `<div style="margin-bottom:2px;text-align:center;">
               <img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(restName)} Logo" style="max-height:38px;max-width:120px;margin:0 auto;display:block;filter:grayscale(100%) contrast(200%);image-rendering:-webkit-optimize-contrast;" />
             </div>`
          : ''
      }
      <div style="font-size:${headerFontSize};font-weight:900;letter-spacing:0.5px;text-transform:uppercase;color:#000;">${escapeHtml(restName)}</div>
      ${customHeaderText ? `<div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">${escapeHtml(customHeaderText)}</div>` : ''}
      ${restAddr ? `<div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">${escapeHtml(restAddr)}</div>` : ''}
      ${
        restPhone || reg.gstin || reg.fssai || reg.sacCode
          ? `<div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">
               ${restPhone ? `<span>Tel: ${escapeHtml(restPhone)}</span>` : ''}
               ${reg.gstin ? `<span>${restPhone ? ' | ' : ''}GSTIN: ${escapeHtml(reg.gstin)}</span>` : ''}
               ${reg.fssai ? `<div>FSSAI: ${escapeHtml(reg.fssai)} | SAC: ${escapeHtml(reg.sacCode)}</div>` : `<div>SAC: ${escapeHtml(reg.sacCode)}</div>`}
             </div>`
          : ''
      }
      <div style="font-size:${subFontSize};font-weight:900;border-top:1.5px solid #000;border-bottom:1.5px solid #000;padding:2px 0;margin-top:3px;letter-spacing:0.3px;color:#000;">
        ${escapeHtml(invoiceBadge)}
      </div>
    </div>

    ${
      isDelivery && (order.delivery_address || order.delivery_notes || order.landmark)
        ? `<div style="margin:2px 0;padding:2px 4px;border:1px solid #000;font-size:${subFontSize};font-weight:700;text-align:left;line-height:1.2;color:#000;">
             <div><strong>Delivery:</strong> ${escapeHtml(order.delivery_address || order.delivery_notes || order.landmark)}</div>
           </div>`
        : ''
    }

    <div style="font-size:${subFontSize};font-weight:700;line-height:1.3;margin-bottom:3px;border-bottom:1px dashed #000;padding-bottom:2px;color:#000;">
      <div style="display:flex;justify-content:space-between;gap:4px;">
        <span>Inv: <strong>${escapeHtml(reg.invoiceNumber)}</strong></span>
        <span><strong>Bill #:</strong> ${escapeHtml(orderNum)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;gap:4px;">
        <span><strong>Cust:</strong> ${escapeHtml(order.customer_name || 'Walk-in')}</span>
        <span>${escapeHtml(formattedDate)}</span>
      </div>
      ${order.customer_phone && order.customer_phone !== '9999999999' ? `<div><strong>Phone:</strong> ${escapeHtml(order.customer_phone)}</div>` : ''}
    </div>

    <table style="width:100%;border-collapse:collapse;table-layout:fixed;border-bottom:1.5px solid #000;margin-bottom:3px;color:#000;">
      <thead>
        <tr style="border-top:1.5px solid #000;border-bottom:1.5px solid #000;">
          <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:left;width:${colWidths.item};color:#000;vertical-align:top;">Item</th>
          <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:center;width:${colWidths.qty};color:#000;vertical-align:top;">Qty</th>
          <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:right;width:${colWidths.rate};padding-right:4px;color:#000;vertical-align:top;">Rate</th>
          <th style="font-size:${subFontSize};font-weight:900;padding:${rowPadding};text-align:right;width:${colWidths.amt};color:#000;vertical-align:top;">Amt</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <div style="font-size:${fontSizePx};line-height:${lineSpacing};color:#000;">
      <div style="display:flex;justify-content:space-between;font-weight:700;"><span>Subtotal:</span><span>₹${billing.subtotal.toFixed(2)}</span></div>
      ${
        billing.discountAmt > 0
          ? `<div style="display:flex;justify-content:space-between;font-weight:700;"><span>Discount:</span><span>-₹${billing.discountAmt.toFixed(2)}</span></div>
             <div style="display:flex;justify-content:space-between;font-weight:700;"><span>Net Taxable:</span><span>₹${billing.taxableValue.toFixed(2)}</span></div>`
          : ''
      }
      ${
        settings.bill_show_tax_summary !== false
          ? billing.isInterstate
            ? `<div style="display:flex;justify-content:space-between;font-weight:700;"><span>IGST @ ${billing.totalGstRate}% (SAC ${escapeHtml(reg.sacCode)}):</span><span>₹${billing.totalGst.toFixed(2)}</span></div>`
            : `<div style="display:flex;justify-content:space-between;font-weight:700;"><span>CGST @ ${cgstRate}% (SAC ${escapeHtml(reg.sacCode)}):</span><span>₹${billing.cgstAmt.toFixed(2)}</span></div>
               <div style="display:flex;justify-content:space-between;font-weight:700;"><span>SGST @ ${sgstRate}% (SAC ${escapeHtml(reg.sacCode)}):</span><span>₹${billing.sgstAmt.toFixed(2)}</span></div>`
          : ''
      }
      ${deliveryFee > 0 ? `<div style="display:flex;justify-content:space-between;font-weight:700;"><span>Delivery Fee:</span><span>₹${deliveryFee.toFixed(2)}</span></div>` : ''}
      ${billing.roundOff !== 0 ? `<div style="display:flex;justify-content:space-between;font-weight:700;"><span>Round Off:</span><span>${billing.roundOff < 0 ? '-' : '+'}₹${Math.abs(billing.roundOff).toFixed(2)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-weight:900;font-size:${totalFontSize};border-top:1.5px solid #000;border-bottom:1.5px solid #000;margin-top:2px;padding:3px 0;color:#000;">
        <span>GRAND TOTAL:</span><span>${escapeHtml(formatBillAmount(grandTotal))}</span>
      </div>
    </div>

    <div style="border-bottom:1px dashed #000;margin-bottom:3px;padding:2px 0;font-size:${subFontSize};font-weight:800;display:flex;justify-content:space-between;color:#000;">
      <span><strong>Pay:</strong> ${escapeHtml(payMode)}</span>
      <span><strong>Status:</strong> ${escapeHtml(payStatus)}</span>
    </div>

    ${
      showUpiQr
        ? `<div data-upi-uri="${escapeHtml(upiUri)}" style="margin-top:3px;padding-top:2px;text-align:center;color:#000;">
             <div style="font-size:${subFontSize};font-weight:900;letter-spacing:0.3px;">SCAN &amp; PAY VIA UPI</div>
             ${
               options.upiQrDataUrl
                 ? `<img src="${escapeHtml(options.upiQrDataUrl)}" alt="UPI QR" style="width:${qrDimension};height:${qrDimension};margin:2px auto;display:block;image-rendering:pixelated;" />`
                 : `<div style="display:inline-block;margin:3px auto;padding:4px 8px;border:1.5px solid #000;font-size:${subFontSize};font-weight:800;">UPI QR · ₹${grandTotal.toFixed(2)}</div>`
             }
             <div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">UPI: <strong>${escapeHtml(upiId)}</strong> (₹${grandTotal.toFixed(2)})</div>
           </div>`
        : ''
    }

    ${
      showReviewQr
        ? `<div style="margin-top:3px;padding-top:3px;border-top:1px dashed #000;text-align:center;color:#000;">
             <div style="font-size:${subFontSize};font-weight:900;letter-spacing:0.3px;">${escapeHtml(settings.bill_review_heading || 'LOVE YOUR EXPERIENCE?')}</div>
             <div style="font-size:12px;letter-spacing:2px;margin:1px 0;color:#000;">&#9733;&#9733;&#9733;&#9733;&#9733;</div>
             ${
               options.reviewQrDataUrl
                 ? `<img src="${escapeHtml(options.reviewQrDataUrl)}" alt="Google Review QR" style="width:${qrDimension};height:${qrDimension};margin:2px auto;display:block;image-rendering:pixelated;" />`
                 : ''
             }
             <div style="font-size:${subFontSize};font-weight:700;color:#000;margin-top:1px;">${escapeHtml(settings.bill_review_subtext || 'Scan to leave us a Google Review')}</div>
           </div>`
        : ''
    }

    <div style="text-align:center;border-top:1px dashed #000;padding-top:3px;margin-top:3px;font-size:${subFontSize};color:#000;">
      <div style="font-weight:900;">${escapeHtml(footerMsg)}</div>
      <div style="margin-top:1px;font-weight:700;">${escapeHtml(restName)}</div>
    </div>
    <div style="height:3mm;line-height:1;"></div>
  </div>`;
}

export interface DispatchPrintPayload {
  orderId?: string;
  orderNumber?: string;
  type: PrintJobType;
  html: string;
  escposText?: string;
  plainText?: string;
  printerName?: string;
  paperWidth?: number;
  jobId?: string;
  isReprint?: boolean;
  skipBrowserFallback?: boolean;
}

export interface DispatchPrintResult {
  success: boolean;
  channel: 'electron' | 'websocket' | 'http' | 'browser';
  hardwareConfirmed: boolean;
  jobId: string;
  deviceName?: string;
  error?: string;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendViaWebSocketBridge(payload: {
  action: 'print';
  html: string;
  escposText: string;
  plainText: string;
  jobId: string;
  type: PrintJobType;
  printerName?: string;
  paperWidth?: number;
}): Promise<{ success: boolean; hardware_confirmed?: boolean; deviceName?: string; error?: string }> {
  return new Promise((resolve) => {
    if (typeof WebSocket === 'undefined') {
      resolve({ success: false, error: 'WebSocket not available' });
      return;
    }

    let settled = false;
    let ws: WebSocket | null = null;

    const finish = (res: { success: boolean; hardware_confirmed?: boolean; deviceName?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // Ignore close errors
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ success: false, error: 'Thermal WebSocket bridge timed out' });
    }, 3500);

    try {
      ws = new WebSocket(PRINT_BRIDGE_WS_URL);
      ws.onopen = () => {
        ws?.send(JSON.stringify(payload));
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data || '{}')) as {
            ok?: boolean;
            success?: boolean;
            hardware_confirmed?: boolean;
            deviceName?: string;
            error?: string;
          };
          finish({
            success: Boolean(msg.ok || msg.success),
            hardware_confirmed: Boolean(msg.hardware_confirmed),
            deviceName: msg.deviceName,
            error: msg.error,
          });
        } catch {
          finish({ success: false, error: 'Invalid response from WebSocket print bridge' });
        }
      };
      ws.onerror = () => {
        finish({ success: false, error: 'WebSocket bridge connection failed' });
      };
    } catch (err) {
      finish({ success: false, error: err instanceof Error ? err.message : 'WebSocket error' });
    }
  });
}

function ensurePrintableDocument(html: string, paperWidth: number | string = 80): string {
  const trimmed = String(html || '').trim();
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html/i.test(trimmed)) {
    return trimmed;
  }
  return buildPrintableThermalDocument(trimmed, paperWidth);
}

function triggerBrowserPrintFallback(html: string, paperWidth: number | string = 80): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      window.print();
      return true;
    }
    doc.open();
    doc.write(ensurePrintableDocument(html, paperWidth));
    doc.close();

    const removeIframe = () => {
      try {
        iframe.remove();
      } catch {
        // Ignore cleanup errors
      }
    };

    setTimeout(() => {
      try {
        const win = iframe.contentWindow;
        if (win) {
          win.addEventListener('afterprint', removeIframe, { once: true });
          win.focus();
          win.print();
        } else {
          window.print();
        }
      } catch {
        window.print();
      } finally {
        setTimeout(removeIframe, 6000);
      }
    }, 120);
    return true;
  } catch {
    window.print();
    return true;
  }
}

/**
 * Dual-channel printer dispatch:
 * 1) window.electronPOS.printReceipt (Electron desktop POS)
 * 2) ws://127.0.0.1:3000 WebSocket thermal bridge
 * 3) http://127.0.0.1:3000/api/print-silent HTTP spooler
 * 4) Browser window.print() calibrated iframe fallback
 */
export async function dispatchPrintJob(input: DispatchPrintPayload): Promise<DispatchPrintResult> {
  const orderId = String(input.orderId || 'manual');
  const jobId = input.jobId || `${orderId}-${input.type}-${Date.now()}`;
  const paperWidth = Number(input.paperWidth || 80);
  const fullDocumentHtml = ensurePrintableDocument(input.html, paperWidth);

  const queued = await enqueuePrintJob({
    id: jobId,
    orderId,
    orderNumber: String(input.orderNumber || '—'),
    type: input.type,
    paperWidth,
    maxRetries: 3,
    isReprint: Boolean(input.isReprint),
    roundNumber: 1,
    payload: { jobId, type: input.type },
  });

  await updatePrintJob(queued.id, { status: 'printing', attempts: queued.attempts + 1 });

  // 1. Electron desktop IPC bridge
  if (typeof window !== 'undefined' && window.electronPOS?.printReceipt) {
    try {
      const res = await window.electronPOS.printReceipt({
        html: fullDocumentHtml,
        printerName: input.printerName,
        silent: true,
        paperWidth,
      });
      if (res?.success) {
        await updatePrintJob(queued.id, {
          status: res.hardware_confirmed ? 'hardware_confirmed' : 'printed',
          hardwareConfirmed: Boolean(res.hardware_confirmed),
          error: null,
        });
        return {
          success: true,
          channel: 'electron',
          hardwareConfirmed: Boolean(res.hardware_confirmed),
          jobId,
          deviceName: res.deviceName,
        };
      }
    } catch {
      // Fall through to local daemon channels
    }
  }

  // 2. Local WebSocket thermal bridge (ws://127.0.0.1:3000)
  const wsRes = await sendViaWebSocketBridge({
    action: 'print',
    html: fullDocumentHtml,
    escposText: input.escposText || '',
    plainText: input.plainText || '',
    jobId,
    type: input.type,
    printerName: input.printerName,
    paperWidth,
  });

  if (wsRes.success) {
    await updatePrintJob(queued.id, {
      status: wsRes.hardware_confirmed ? 'hardware_confirmed' : 'spooled',
      hardwareConfirmed: Boolean(wsRes.hardware_confirmed),
      error: null,
    });
    return {
      success: true,
      channel: 'websocket',
      hardwareConfirmed: Boolean(wsRes.hardware_confirmed),
      jobId,
      deviceName: wsRes.deviceName,
    };
  }

  // 3. Local HTTP spooler (http://127.0.0.1:3000/api/print-silent)
  try {
    const httpRes = await fetch(PRINT_BRIDGE_HTTP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        html: fullDocumentHtml,
        escposText: input.escposText || '',
        plainText: input.plainText || '',
        printerName: input.printerName,
        paperWidth,
        jobId,
        type: input.type,
      }),
    });
    const httpJson = (await httpRes.json().catch(() => null)) as {
      success?: boolean;
      hardware_confirmed?: boolean;
      deviceName?: string;
      error?: string;
    } | null;
    if (httpRes.ok && httpJson?.success) {
      await updatePrintJob(queued.id, {
        status: httpJson.hardware_confirmed ? 'hardware_confirmed' : 'spooled',
        hardwareConfirmed: Boolean(httpJson.hardware_confirmed),
        error: null,
      });
      return {
        success: true,
        channel: 'http',
        hardwareConfirmed: Boolean(httpJson.hardware_confirmed),
        jobId,
        deviceName: httpJson.deviceName,
      };
    }
  } catch {
    // Fall through to browser print fallback
  }

  // 4. Browser window.print() calibrated iframe fallback
  if (input.skipBrowserFallback) {
    await updatePrintJob(queued.id, {
      status: 'failed',
      error: 'Silent thermal print channels unavailable',
    });
    return {
      success: false,
      channel: 'browser',
      hardwareConfirmed: false,
      jobId,
      error: 'Silent thermal print channels unavailable',
    };
  }

  const browserOk = triggerBrowserPrintFallback(fullDocumentHtml, paperWidth);
  await updatePrintJob(queued.id, {
    status: browserOk ? 'printed' : 'failed',
    error: browserOk ? null : 'All thermal & browser print channels failed',
  });
  return {
    success: browserOk,
    channel: 'browser',
    hardwareConfirmed: false,
    jobId,
    error: browserOk ? undefined : 'Print failed',
  };
}

export async function buildCombinedKotAndBillHtml(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): Promise<string> {
  const effectiveItems = resolveOrderItems(order, items);
  const kotCopies = clampInt(settings.kot_copies, 1, 1, 5);
  const billCopies = clampInt(settings.bill_copies, 1, 1, 5);

  const kotHtml = buildKotHtml(order, effectiveItems, settings, { ...options, type: 'KOT' });
  const billHtml = await buildReceiptHtmlWithQr(order, effectiveItems, settings, {
    ...options,
    type: 'BILL',
  });

  const slips: string[] = [];
  for (let i = 0; i < kotCopies; i++) {
    slips.push(kotHtml);
  }
  for (let i = 0; i < billCopies; i++) {
    slips.push(billHtml);
  }

  const pageBreak =
    '<div style="page-break-after:always;break-after:page;height:0;margin:0;padding:0;overflow:hidden;"></div>';
  return slips.join(pageBreak);
}

export async function buildReceiptHtmlWithQr(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): Promise<string> {
  if (options.type === 'KOT') {
    return buildKotHtml(order, items, settings, options);
  }
  if (options.type === 'KOT_AND_BILL') {
    return buildCombinedKotAndBillHtml(order, items, settings, options);
  }

  const effectiveItems = resolveOrderItems(order, items);
  const reg = resolveRegulatoryMetadata(order, settings);
  const parsedMeta = parseNotesBillingMetadata(order.notes);
  const deliveryFee =
    String(order.order_type || '').toLowerCase() === 'delivery'
      ? Number(order.delivery_fee ?? parsedMeta.deliveryFee ?? 0)
      : 0;
  const billing = calculateOrderBilling({
    items: effectiveItems,
    deliveryFee,
    discountAmt: Number(order.discount_amount ?? parsedMeta.discountAmt ?? 0),
    discountPct: Number(parsedMeta.discountPct ?? 0),
    cgstRate: Number(settings.cgst_rate ?? parsedMeta.cgstRate ?? CGST_RATE_PCT),
    sgstRate: Number(settings.sgst_rate ?? parsedMeta.sgstRate ?? SGST_RATE_PCT),
    isInterstate: Boolean(parsedMeta.isInterstate),
  });
  const grandTotal = Number(order.total_amount ?? billing.grandTotal);

  let upiQrDataUrl = options.upiQrDataUrl;
  const upiId = resolveUpiId(settings);
  const qrSize = String(settings.bill_qr_size || 'medium').toLowerCase();
  if (!upiQrDataUrl && settings.bill_show_upi_qr && qrSize !== 'none' && upiId) {
    try {
      const upiUri = buildUpiPayUri(
        upiId,
        resolveUpiPayeeName(settings),
        grandTotal,
        reg.invoiceNumber,
      );
      upiQrDataUrl = await QRCode.toDataURL(upiUri, {
        width: 160,
        margin: 1,
        color: { dark: '#000000', light: '#ffffff' },
      });
    } catch {
      // Non-fatal QR generation failure
    }
  }

  let reviewQrDataUrl = options.reviewQrDataUrl;
  const reviewUrl = String(settings.bill_review_url || '').trim();
  if (!reviewQrDataUrl && settings.bill_show_review_qr && reviewUrl) {
    try {
      reviewQrDataUrl = await QRCode.toDataURL(reviewUrl, {
        width: 160,
        margin: 1,
        color: { dark: '#000000', light: '#ffffff' },
      });
    } catch {
      // Non-fatal QR generation failure
    }
  }

  return buildReceiptHtml(order, effectiveItems, settings, {
    ...options,
    upiQrDataUrl,
    reviewQrDataUrl,
  });
}

export function triggerReceiptPreviewPopup(
  html: string,
  title = 'Thermal Receipt Preview',
  onPrintNow?: () => void | Promise<void>,
): boolean {
  if (typeof document === 'undefined') return false;

  const existing = document.getElementById('limra-receipt-preview-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'limra-receipt-preview-modal';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', title);
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.56);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;';

  const card = document.createElement('div');
  card.style.cssText =
    'width:100%;max-width:400px;background:#ffffff;color:#0f172a;border:1px solid #e2e8f0;border-radius:16px;box-shadow:0 20px 50px rgba(15,23,42,0.22);overflow:hidden;font-family:"Plus Jakarta Sans",system-ui,-apple-system,sans-serif;';

  const header = document.createElement('div');
  header.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #e2e8f0;background:#f8fafc;';

  const heading = document.createElement('div');
  heading.textContent = title;
  heading.style.cssText = 'font-size:13px;font-weight:700;color:#0f172a;';

  const closeIconBtn = document.createElement('button');
  closeIconBtn.type = 'button';
  closeIconBtn.textContent = '×';
  closeIconBtn.setAttribute('aria-label', 'Close receipt preview');
  closeIconBtn.style.cssText =
    'background:transparent;border:none;color:#64748b;font-size:20px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px;';

  header.appendChild(heading);
  header.appendChild(closeIconBtn);

  const body = document.createElement('div');
  body.style.cssText = 'padding:14px;background:#f1f5f9;';

  const iframe = document.createElement('iframe');
  iframe.title = title;
  iframe.style.cssText =
    'width:100%;min-height:380px;max-height:62vh;border:1px solid #cbd5e1;border-radius:10px;background:#ffffff;';
  iframe.srcdoc = `<!doctype html><html><body style="margin:0;padding:10px;display:flex;flex-direction:column;align-items:center;gap:14px;background:#ffffff;">${html}</body></html>`;
  body.appendChild(iframe);

  const footer = document.createElement('div');
  footer.style.cssText =
    'display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid #e2e8f0;background:#ffffff;';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = 'Close';
  closeBtn.style.cssText =
    'padding:8px 14px;border-radius:10px;border:1px solid #e2e8f0;background:#ffffff;color:#334155;font-size:12px;font-weight:600;cursor:pointer;';

  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.textContent = 'Print Now';
  printBtn.style.cssText =
    'padding:8px 16px;border-radius:10px;border:none;background:#0c831f;color:#ffffff;font-size:12px;font-weight:700;cursor:pointer;';

  footer.appendChild(closeBtn);
  footer.appendChild(printBtn);

  card.appendChild(header);
  card.appendChild(body);
  card.appendChild(footer);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const cleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
  };

  const onKeyDown = (evt: KeyboardEvent) => {
    if (evt.key === 'Escape') {
      cleanup();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  closeIconBtn.addEventListener('click', cleanup);
  closeBtn.addEventListener('click', cleanup);
  overlay.addEventListener('click', (evt) => {
    if (evt.target === overlay) cleanup();
  });
  printBtn.addEventListener('click', () => {
    if (onPrintNow) {
      void Promise.resolve(onPrintNow()).finally(cleanup);
    } else {
      triggerBrowserPrintFallback(html);
      cleanup();
    }
  });

  return true;
}

export async function printOrderBill(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions & { type?: PrintJobType } = {},
): Promise<DispatchPrintResult> {
  const effectiveItems = resolveOrderItems(order, items);
  const type: PrintJobType = options.type || 'BILL';

  // Dual KOT + BILL dispatch:
  // - On silent thermal hardware (Electron / WS / HTTP bridge): dispatch KOT first, wait 300ms for cutter,
  //   then dispatch BILL as a separate job so the thermal printer auto-cuts cleanly between slips.
  // - On browser fallback (no silent bridge reachable): print ONE combined HTML document with an explicit
  //   page-break between KOT and BILL so two window.print() dialogs never collide and drop one slip.
  if (type === 'KOT_AND_BILL') {
    const stamp = Date.now();
    const kotCopies = clampInt(settings.kot_copies, 1, 1, 5);
    const billCopies = clampInt(settings.bill_copies, 1, 1, 5);
    const kotPaperWidth = Number(settings.kot_paper_width || 80);
    const billPaperWidth = Number(settings.bill_paper_width || 80);

    const kotHtml = buildKotHtml(order, effectiveItems, settings, { ...options, type: 'KOT' });
    const kotEscPos = buildEscPosKot(order, effectiveItems, settings, { ...options, type: 'KOT' });

    let hardwareChannelActive = false;
    let kotLastRes: DispatchPrintResult | null = null;

    for (let copyIdx = 1; copyIdx <= kotCopies; copyIdx++) {
      const kotJobId = `${order.id}-KOT-${stamp}-c${copyIdx}`;
      kotLastRes = await dispatchPrintJob({
        orderId: order.id,
        orderNumber: order.order_number ? String(order.order_number) : undefined,
        type: 'KOT',
        html: kotHtml,
        escposText: kotEscPos,
        printerName: settings.kot_printer_name,
        paperWidth: kotPaperWidth,
        jobId: kotJobId,
        isReprint: options.isReprint || copyIdx > 1,
        skipBrowserFallback: true,
      });
      if (kotLastRes.success && kotLastRes.channel !== 'browser') {
        hardwareChannelActive = true;
      } else {
        break;
      }
      if (copyIdx < kotCopies) {
        await sleepMs(250);
      }
    }

    if (hardwareChannelActive) {
      // Allow TVS thermal cutter/spooler to finish cutting KOT before sending Tax Invoice Bill
      await sleepMs(300);

      const billHtml = await buildReceiptHtmlWithQr(order, effectiveItems, settings, {
        ...options,
        type: 'BILL',
      });
      const billEscPos = buildEscPosReceipt(order, effectiveItems, settings, {
        ...options,
        type: 'BILL',
      });

      let billLastRes: DispatchPrintResult = kotLastRes!;
      for (let copyIdx = 1; copyIdx <= billCopies; copyIdx++) {
        const billJobId = `${order.id}-BILL-${stamp + 1}-c${copyIdx}`;
        billLastRes = await dispatchPrintJob({
          orderId: order.id,
          orderNumber: order.order_number ? String(order.order_number) : undefined,
          type: 'BILL',
          html: billHtml,
          escposText: billEscPos,
          printerName: settings.bill_printer_name,
          paperWidth: billPaperWidth,
          jobId: billJobId,
          isReprint: options.isReprint || copyIdx > 1,
        });
        if (copyIdx < billCopies) {
          await sleepMs(250);
        }
      }
      return billLastRes;
    }

    // No silent hardware bridge available — single combined browser print job with thermal page-break
    const combinedHtml = await buildCombinedKotAndBillHtml(order, effectiveItems, settings, options);
    const combinedJobId = `${order.id}-KOT_AND_BILL-${stamp}`;
    const fullCombinedDoc = ensurePrintableDocument(combinedHtml, billPaperWidth);
    const queued = await enqueuePrintJob({
      id: combinedJobId,
      orderId: String(order.id || 'manual'),
      orderNumber: String(order.order_number || '—'),
      type: 'KOT_AND_BILL',
      paperWidth: billPaperWidth,
      maxRetries: 3,
      isReprint: Boolean(options.isReprint),
      roundNumber: 1,
      payload: { jobId: combinedJobId, type: 'KOT_AND_BILL' },
    });
    const browserOk = triggerBrowserPrintFallback(fullCombinedDoc, billPaperWidth);
    await updatePrintJob(queued.id, {
      status: browserOk ? 'printed' : 'failed',
      error: browserOk ? null : 'Browser print failed for KOT + Bill',
    });
    return {
      success: browserOk,
      channel: 'browser',
      hardwareConfirmed: false,
      jobId: combinedJobId,
      error: browserOk ? undefined : 'Print failed',
    };
  }

  const rawCopies = type === 'KOT' ? settings.kot_copies : settings.bill_copies;
  const copies = clampInt(rawCopies, 1, 1, 5);
  const paperWidth = Number(
    type === 'KOT' ? settings.kot_paper_width || 80 : settings.bill_paper_width || 80,
  );

  const html =
    type === 'KOT'
      ? buildKotHtml(order, effectiveItems, settings, options)
      : await buildReceiptHtmlWithQr(order, effectiveItems, settings, options);
  const escposText =
    type === 'KOT'
      ? buildEscPosKot(order, effectiveItems, settings, options)
      : buildEscPosReceipt(order, effectiveItems, settings, options);

  const stamp = Date.now();
  let lastResult: DispatchPrintResult = {
    success: false,
    channel: 'browser',
    hardwareConfirmed: false,
    jobId: `${order.id}-${type}-${stamp}-c1`,
    error: 'No copies dispatched',
  };

  for (let copyIdx = 1; copyIdx <= copies; copyIdx++) {
    const uniqueJobId = `${order.id}-${type}-${stamp}-c${copyIdx}`;
    lastResult = await dispatchPrintJob({
      orderId: order.id,
      orderNumber: order.order_number ? String(order.order_number) : undefined,
      type,
      html,
      escposText,
      printerName:
        type === 'KOT' ? settings.kot_printer_name : settings.bill_printer_name,
      paperWidth,
      jobId: uniqueJobId,
      isReprint: options.isReprint || copyIdx > 1,
    });
    if (copyIdx < copies && lastResult.channel !== 'browser') {
      await sleepMs(250);
    }
  }

  return lastResult;
}

export async function printKot(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): Promise<DispatchPrintResult> {
  return printOrderBill(order, items, settings, { ...options, type: 'KOT' });
}

export async function pingThermalBridge(): Promise<{
  ok: boolean;
  service?: string;
  printer?: string;
}> {
  if (typeof WebSocket === 'undefined') return { ok: false };
  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    const done = (res: { ok: boolean; service?: string; printer?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // Ignore
      }
      resolve(res);
    };
    const timer = setTimeout(() => done({ ok: false }), 2500);
    try {
      ws = new WebSocket(PRINT_BRIDGE_WS_URL);
      ws.onopen = () => ws?.send(JSON.stringify({ action: 'ping' }));
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data || '{}')) as {
            ok?: boolean;
            service?: string;
            printer?: string;
          };
          done({ ok: Boolean(msg.ok), service: msg.service, printer: msg.printer });
        } catch {
          done({ ok: false });
        }
      };
      ws.onerror = () => done({ ok: false });
    } catch {
      done({ ok: false });
    }
  });
}
