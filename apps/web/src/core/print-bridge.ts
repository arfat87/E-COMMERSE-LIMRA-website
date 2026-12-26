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
  const rawFssai = String(order.fssai || settings.restaurant_fssai || settings.fssai || '').trim();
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
  const orderType = String(order.order_type || 'dine_in').toUpperCase();
  const prefix = isReprint ? 'DUPLICATE TAX INVOICE' : 'TAX INVOICE';
  out +=
    (order.table_number
      ? `${prefix} - TABLE ${order.table_number}`
      : `${prefix} - ${orderType}`) + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.BOLD_OFF + sep + ESC_COMMANDS.LINE_FEED;

  out += ESC_COMMANDS.ALIGN_LEFT;
  const ordNo = order.order_number ? `#${order.order_number}` : '—';
  const dateStr = new Date(order.created_at || Date.now()).toLocaleString('en-IN', {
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
    const phoneSuffix = order.customer_phone ? ` (${order.customer_phone})` : '';
    out += `Guest: ${order.customer_name}${phoneSuffix}`.slice(0, width) + ESC_COMMANDS.LINE_FEED;
  }
  out += sep + ESC_COMMANDS.LINE_FEED;

  out += ESC_COMMANDS.BOLD_ON;
  out += is58
    ? padRight('Item', 16) + padLeft('Qty', 3) + padLeft('Rate', 6) + padLeft('Amt', 7)
    : padRight('Item', 26) + padLeft('Qty', 4) + padLeft('Rate', 8) + padLeft('Amt', 10);
  out += ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF + sep + ESC_COMMANDS.LINE_FEED;

  for (const item of items) {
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
    items,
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

  const upiId = String(settings.bill_upi_id || '').trim();
  if (settings.bill_show_upi_qr && upiId) {
    const upiUri = buildUpiPayUri(
      upiId,
      settings.restaurant_name || 'LIMRA RESTAURANT',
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
  out += (settings.bill_footer_message || 'Thank you for dining with us! Visit again.') + ESC_COMMANDS.LINE_FEED;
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
  const width = getColumnWidth(settings.kot_paper_width || 80);
  const sep = '-'.repeat(width);
  const dsep = '='.repeat(width);
  const roundNumber = Number(options.roundNumber || order.current_round || 1);

  let out = ESC_COMMANDS.INIT + ESC_COMMANDS.ALIGN_CENTER;
  if (options.isReprint) {
    out += ESC_COMMANDS.BOLD_ON + '*** REPRINT - DUPLICATE KOT ***' + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
  }
  out += ESC_COMMANDS.BOLD_ON + ESC_COMMANDS.DOUBLE_SIZE + '*** KITCHEN ORDER TICKET ***' + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.NORMAL;
  if (options.isNewOnly || roundNumber > 1) {
    out += ESC_COMMANDS.BOLD_ON + `>>> ROUND #${roundNumber} <<<` + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
  }

  out += dsep + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_ON + ESC_COMMANDS.DOUBLE_HEIGHT;
  out += (order.table_number ? `TABLE ${order.table_number}` : String(order.order_type || 'DINE_IN').toUpperCase()) + ESC_COMMANDS.LINE_FEED;
  out += ESC_COMMANDS.NORMAL + sep + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.ALIGN_LEFT;

  const ordNo = order.order_number ? `#${order.order_number}` : '—';
  const timeStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  out += formatTwoColumns(`KOT ${ordNo} (R${roundNumber})`, `Time: ${timeStr}`, width) + ESC_COMMANDS.LINE_FEED;
  out += sep + ESC_COMMANDS.LINE_FEED;

  for (const item of items) {
    const name = item.item_name || item.name || 'Item';
    const qty = Number(item.quantity ?? item.qty ?? 1);
    out += ESC_COMMANDS.BOLD_ON + padRight(`[${qty}x]`, 6) + name.slice(0, width - 6) + ESC_COMMANDS.LINE_FEED + ESC_COMMANDS.BOLD_OFF;
    if (item.notes) {
      out += `      * ${item.notes}`.slice(0, width) + ESC_COMMANDS.LINE_FEED;
    }
  }

  out += dsep + ESC_COMMANDS.LINE_FEED;
  const feedLines = clampInt(settings.kot_bottom_feed, 3, 0, 10);
  out += ESC_COMMANDS.LINE_FEED.repeat(feedLines);
  out += settings.kot_auto_cut === 'full' ? ESC_COMMANDS.FULL_CUT : ESC_COMMANDS.PARTIAL_CUT;
  return out;
}

/**
 * Builds thermal-ready Rule-46 Tax Invoice HTML containing GSTIN, FSSAI,
 * SAC 996331, CGST 2.5% + SGST 2.5%, and FY invoice_number.
 */
export function buildReceiptHtml(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): string {
  const reg = resolveRegulatoryMetadata(order, settings);
  const parsedMeta = parseNotesBillingMetadata(order.notes);
  const deliveryFee =
    String(order.order_type || '').toLowerCase() === 'delivery'
      ? Number(order.delivery_fee ?? parsedMeta.deliveryFee ?? 0)
      : 0;
  const cgstRate = Number(settings.cgst_rate ?? parsedMeta.cgstRate ?? CGST_RATE_PCT);
  const sgstRate = Number(settings.sgst_rate ?? parsedMeta.sgstRate ?? SGST_RATE_PCT);
  const billing = calculateOrderBilling({
    items,
    deliveryFee,
    discountAmt: Number(order.discount_amount ?? parsedMeta.discountAmt ?? 0),
    discountPct: Number(parsedMeta.discountPct ?? 0),
    cgstRate,
    sgstRate,
    isInterstate: Boolean(parsedMeta.isInterstate),
  });
  const grandTotal = Number(order.total_amount ?? billing.grandTotal);
  const paperWidthMm = String(settings.bill_paper_width || 80) === '58' ? '58mm' : '72mm';
  const showLogo = settings.bill_show_logo !== false;
  const customHeaderText = String(settings.bill_header_text || '').trim();
  const upiId = String(settings.bill_upi_id || '').trim();
  const showUpiQr = Boolean(settings.bill_show_upi_qr && upiId);
  const upiUri = showUpiQr
    ? buildUpiPayUri(
        upiId,
        settings.restaurant_name || 'LIMRA RESTAURANT',
        grandTotal,
        reg.invoiceNumber,
      )
    : '';
  const reviewUrl = String(settings.bill_review_url || '').trim();
  const showReviewQr = Boolean(settings.bill_show_review_qr && reviewUrl);

  const rowsHtml = items
    .map((item) => {
      const name = escapeHtml(item.item_name || item.name || 'Item');
      const qty = Number(item.quantity ?? item.qty ?? 1);
      const rate = Number(item.unit_price ?? item.price ?? 0);
      const amt = Number(item.line_total ?? qty * rate);
      return `<tr>
        <td style="padding:2px 0;">${name}</td>
        <td style="text-align:right;padding:2px 4px;">${qty}</td>
        <td style="text-align:right;padding:2px 4px;">${rate.toFixed(0)}</td>
        <td style="text-align:right;padding:2px 0;">${amt.toFixed(2)}</td>
      </tr>`;
    })
    .join('');

  return `<div style="width:${paperWidthMm};font-family:'Courier New',monospace;font-size:11px;color:#000;background:#fff;padding:6px 4px;">
    <div style="text-align:center;border-bottom:1px dashed #000;padding-bottom:6px;margin-bottom:6px;">
      ${showLogo ? `<img src="/images/logo.png" alt="${escapeHtml(settings.restaurant_name || 'LIMRA')} Logo" style="width:40px;height:40px;object-fit:contain;margin:0 auto 4px;display:block;" />` : ''}
      <div style="font-size:15px;font-weight:800;">${escapeHtml(settings.restaurant_name || 'LIMRA RESTAURANT')}</div>
      ${customHeaderText ? `<div style="font-size:10px;font-weight:600;margin-top:2px;">${escapeHtml(customHeaderText)}</div>` : ''}
      ${settings.restaurant_address ? `<div style="font-size:10px;">${escapeHtml(settings.restaurant_address)}</div>` : ''}
      ${settings.restaurant_phone ? `<div style="font-size:10px;">Tel: ${escapeHtml(settings.restaurant_phone)}</div>` : ''}
      ${reg.gstin ? `<div style="font-size:10px;font-weight:700;">GSTIN: ${escapeHtml(reg.gstin)}</div>` : ''}
      ${reg.fssai ? `<div style="font-size:10px;font-weight:700;">FSSAI: ${escapeHtml(reg.fssai)}</div>` : ''}
      <div style="font-size:10px;font-weight:700;">SAC: ${escapeHtml(reg.sacCode)}</div>
      ${options.isReprint ? '<div style="margin-top:4px;font-weight:800;">*** DUPLICATE TAX INVOICE ***</div>' : '<div style="margin-top:4px;font-weight:800;">TAX INVOICE</div>'}
    </div>
    <div style="font-size:10px;border-bottom:1px dashed #000;padding-bottom:4px;margin-bottom:6px;">
      <div style="display:flex;justify-content:space-between;"><span>Inv: <strong>${escapeHtml(reg.invoiceNumber)}</strong></span><span>Order: #${escapeHtml(order.order_number || '—')}</span></div>
      ${order.table_number ? `<div>Table: ${escapeHtml(order.table_number)}</div>` : ''}
      ${order.customer_name ? `<div>Guest: ${escapeHtml(order.customer_name)}${order.customer_phone ? ` (${escapeHtml(order.customer_phone)})` : ''}</div>` : ''}
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:10.5px;border-bottom:1px dashed #000;margin-bottom:6px;">
      <thead>
        <tr style="border-bottom:1px solid #000;">
          <th style="text-align:left;">Item</th>
          <th style="text-align:right;">Qty</th>
          <th style="text-align:right;">Rate</th>
          <th style="text-align:right;">Amt</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div style="font-size:10.5px;">
      <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span>₹${billing.subtotal.toFixed(2)}</span></div>
      ${billing.discountAmt > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Discount</span><span>-₹${billing.discountAmt.toFixed(2)}</span></div>` : ''}
      ${
        settings.bill_show_tax_summary !== false
          ? billing.isInterstate
            ? `<div style="display:flex;justify-content:space-between;"><span>IGST @ ${billing.totalGstRate}% (SAC ${escapeHtml(reg.sacCode)})</span><span>₹${billing.totalGst.toFixed(2)}</span></div>`
            : `<div style="display:flex;justify-content:space-between;"><span>CGST @ ${cgstRate}% (SAC ${escapeHtml(reg.sacCode)})</span><span>₹${billing.cgstAmt.toFixed(2)}</span></div>
               <div style="display:flex;justify-content:space-between;"><span>SGST @ ${sgstRate}% (SAC ${escapeHtml(reg.sacCode)})</span><span>₹${billing.sgstAmt.toFixed(2)}</span></div>`
          : ''
      }
      ${deliveryFee > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Delivery Fee</span><span>₹${deliveryFee.toFixed(2)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:800;border-top:1px solid #000;border-bottom:1px solid #000;padding:4px 0;margin-top:4px;">
        <span>GRAND TOTAL</span><span>${escapeHtml(formatBillAmount(grandTotal))}</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:10px;margin-top:4px;">
        <span>Mode: ${escapeHtml(String(order.payment_method || order.payment_mode || 'CASH').toUpperCase())}</span>
        <span>Status: ${escapeHtml(String(order.payment_status || 'PAID').toUpperCase())}</span>
      </div>
    </div>
    ${
      showUpiQr
        ? `<div data-upi-uri="${escapeHtml(upiUri)}" style="text-align:center;margin-top:8px;padding-top:6px;border-top:1px dashed #000;">
            <div style="font-size:10px;font-weight:800;">SCAN &amp; PAY VIA UPI</div>
            ${
              options.upiQrDataUrl
                ? `<img src="${escapeHtml(options.upiQrDataUrl)}" alt="UPI QR" style="width:110px;height:110px;margin:4px auto;display:block;" />`
                : `<div style="display:inline-block;margin:4px auto;padding:6px 10px;border:1.5px solid #000;font-size:10px;font-weight:700;">UPI QR · ₹${grandTotal.toFixed(2)}</div>`
            }
            <div style="font-size:10px;font-weight:700;">UPI: ${escapeHtml(upiId)}</div>
          </div>`
        : ''
    }
    ${
      showReviewQr
        ? `<div style="text-align:center;margin-top:6px;padding-top:6px;border-top:1px dashed #000;">
            <div style="font-size:10px;font-weight:700;">${escapeHtml(settings.bill_review_heading || 'LOVE YOUR EXPERIENCE?')}</div>
            ${
              options.reviewQrDataUrl
                ? `<img src="${escapeHtml(options.reviewQrDataUrl)}" alt="Review QR" style="width:90px;height:90px;margin:4px auto;display:block;" />`
                : ''
            }
            <div style="font-size:9px;word-break:break-all;">${escapeHtml(reviewUrl)}</div>
          </div>`
        : ''
    }
    <div style="text-align:center;margin-top:8px;font-size:10px;border-top:1px dashed #000;padding-top:6px;">
      ${escapeHtml(settings.bill_footer_message || 'Thank you for dining with us!')}
    </div>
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
}

export interface DispatchPrintResult {
  success: boolean;
  channel: 'electron' | 'websocket' | 'http' | 'browser';
  hardwareConfirmed: boolean;
  jobId: string;
  deviceName?: string;
  error?: string;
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

function triggerBrowserPrintFallback(html: string): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      window.print();
      return true;
    }
    doc.open();
    doc.write(`<!doctype html><html><body style="margin:0;padding:0;">${html}</body></html>`);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } catch {
        window.print();
      } finally {
        setTimeout(() => iframe.remove(), 1500);
      }
    }, 80);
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
 * 4) Browser window.print() fallback
 */
export async function dispatchPrintJob(input: DispatchPrintPayload): Promise<DispatchPrintResult> {
  const orderId = String(input.orderId || 'manual');
  const jobId = input.jobId || `${orderId}-${input.type}-${Date.now()}`;
  const paperWidth = Number(input.paperWidth || 80);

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
        html: input.html,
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
    html: input.html,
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
        html: input.html,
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

  // 4. Browser window.print() fallback
  const browserOk = triggerBrowserPrintFallback(input.html);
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

export async function buildReceiptHtmlWithQr(
  order: OrderRecord,
  items: OrderItemRecord[] = [],
  settings: PrinterSettingsRecord = {},
  options: ReceiptBuildOptions = {},
): Promise<string> {
  const reg = resolveRegulatoryMetadata(order, settings);
  const parsedMeta = parseNotesBillingMetadata(order.notes);
  const deliveryFee =
    String(order.order_type || '').toLowerCase() === 'delivery'
      ? Number(order.delivery_fee ?? parsedMeta.deliveryFee ?? 0)
      : 0;
  const billing = calculateOrderBilling({
    items,
    deliveryFee,
    discountAmt: Number(order.discount_amount ?? parsedMeta.discountAmt ?? 0),
    discountPct: Number(parsedMeta.discountPct ?? 0),
    cgstRate: Number(settings.cgst_rate ?? parsedMeta.cgstRate ?? CGST_RATE_PCT),
    sgstRate: Number(settings.sgst_rate ?? parsedMeta.sgstRate ?? SGST_RATE_PCT),
    isInterstate: Boolean(parsedMeta.isInterstate),
  });
  const grandTotal = Number(order.total_amount ?? billing.grandTotal);

  let upiQrDataUrl = options.upiQrDataUrl;
  const upiId = String(settings.bill_upi_id || '').trim();
  if (!upiQrDataUrl && settings.bill_show_upi_qr && upiId) {
    try {
      const upiUri = buildUpiPayUri(
        upiId,
        settings.restaurant_name || 'LIMRA RESTAURANT',
        grandTotal,
        reg.invoiceNumber,
      );
      upiQrDataUrl = await QRCode.toDataURL(upiUri, {
        width: 140,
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
        width: 110,
        margin: 1,
        color: { dark: '#000000', light: '#ffffff' },
      });
    } catch {
      // Non-fatal QR generation failure
    }
  }

  return buildReceiptHtml(order, items, settings, {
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
    'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.72);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;';

  const card = document.createElement('div');
  card.style.cssText =
    'width:100%;max-width:440px;background:#0f172a;color:#f8fafc;border:1px solid rgba(245,158,11,0.35);border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,0.45);overflow:hidden;font-family:system-ui,-apple-system,sans-serif;';

  const header = document.createElement('div');
  header.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid rgba(148,163,184,0.2);background:#1e293b;';

  const heading = document.createElement('div');
  heading.textContent = title;
  heading.style.cssText = 'font-size:14px;font-weight:700;color:#fbbf24;';

  const closeIconBtn = document.createElement('button');
  closeIconBtn.type = 'button';
  closeIconBtn.textContent = '×';
  closeIconBtn.setAttribute('aria-label', 'Close receipt preview');
  closeIconBtn.style.cssText =
    'background:transparent;border:none;color:#cbd5e1;font-size:22px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px;';

  header.appendChild(heading);
  header.appendChild(closeIconBtn);

  const body = document.createElement('div');
  body.style.cssText = 'padding:14px;background:#0f172a;';

  const iframe = document.createElement('iframe');
  iframe.title = title;
  iframe.style.cssText =
    'width:100%;min-height:360px;max-height:60vh;border:1px solid #334155;border-radius:10px;background:#ffffff;';
  iframe.srcdoc = `<!doctype html><html><body style="margin:0;padding:12px;display:flex;justify-content:center;background:#ffffff;">${html}</body></html>`;
  body.appendChild(iframe);

  const footer = document.createElement('div');
  footer.style.cssText =
    'display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:12px 16px;border-top:1px solid rgba(148,163,184,0.2);background:#1e293b;';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = 'Close';
  closeBtn.style.cssText =
    'padding:8px 14px;border-radius:8px;border:1px solid #475569;background:#334155;color:#f8fafc;font-size:13px;font-weight:600;cursor:pointer;';

  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.textContent = 'Print Now';
  printBtn.style.cssText =
    'padding:8px 16px;border-radius:8px;border:none;background:#d97706;color:#ffffff;font-size:13px;font-weight:700;cursor:pointer;';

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
  const type: PrintJobType = options.type || 'BILL';
  const rawCopies = type === 'KOT' ? settings.kot_copies : settings.bill_copies;
  const copies = clampInt(rawCopies, 1, 1, 5);

  const html =
    type === 'KOT'
      ? buildReceiptHtml(order, items, settings, options)
      : await buildReceiptHtmlWithQr(order, items, settings, options);
  const escposText =
    type === 'KOT'
      ? buildEscPosKot(order, items, settings, options)
      : buildEscPosReceipt(order, items, settings, options);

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
      paperWidth: Number(
        type === 'KOT' ? settings.kot_paper_width || 80 : settings.bill_paper_width || 80,
      ),
      jobId: uniqueJobId,
      isReprint: options.isReprint || copyIdx > 1,
    });
  }

  return lastResult;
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
