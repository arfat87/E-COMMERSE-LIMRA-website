/**
 * apps/web/src/core/OrderDetailDrawer.tsx
 *
 * Shared minimalist Emerald-Slate Order Detail Drawer usable by BOTH Admin
 * and Cashier portals without any cross-module imports.
 * Auto-fetches line items cleanly if `order.items` / `order.order_items` is empty.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  calculateOrderBilling,
  CGST_RATE_PCT,
  formatFyInvoiceNumber,
  parseNotesBillingMetadata,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
} from '@limra/shared';
import {
  CheckCircle2,
  ChefHat,
  Clock,
  CreditCard,
  Edit3,
  FileText,
  Loader2,
  MapPin,
  Phone,
  Printer,
  Receipt,
  User,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { apiGet } from './api-client.js';
import type { OrderItemRecord, OrderRecord } from './module-types.js';
import { supabase } from './supabase.js';

export interface OrderDetailDrawerProps {
  order: OrderRecord | null;
  onClose: () => void;
  onPrintBill?: (order: OrderRecord) => void;
  onPrintKot?: (order: OrderRecord) => void;
  onSettle?: (order: OrderRecord) => void;
  onEditInPos?: (order: OrderRecord) => void;
}

function getInlineItems(order: OrderRecord | null): OrderItemRecord[] {
  if (!order) return [];
  if (Array.isArray(order.items) && order.items.length > 0) return order.items;
  if (Array.isArray(order.order_items) && order.order_items.length > 0) return order.order_items;
  return [];
}

function stripNoteTokens(raw?: string | null): string {
  return String(raw || '')
    .replace(/\[[A-Z0-9_]+:[^\]]*\]/g, '')
    .trim();
}

function resolveStatusBadge(order: OrderRecord): { label: string; cls: string } {
  const st = String(order.status || '').toLowerCase();
  const tk = String(order.ticket_status || '').toUpperCase();

  if (st === 'cancelled' || st === 'rejected' || tk === 'CANCELLED') {
    return { label: 'Cancelled', cls: 'bg-red-50 text-[#dc2626] border-red-200' };
  }
  if (st === 'delivered' || st === 'completed' || st === 'closed' || st === 'settled' || tk === 'CLOSED') {
    return { label: st === 'delivered' ? 'Delivered' : 'Settled', cls: 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0]' };
  }
  if (tk === 'HOLD' || st === 'hold' || st === 'held') {
    return { label: 'Held', cls: 'bg-amber-50 text-[#b45309] border-amber-200' };
  }
  if (st === 'ready') {
    return { label: 'Ready', cls: 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0]' };
  }
  if (st === 'preparing' || st === 'confirmed' || st === 'accepted') {
    return {
      label: st === 'preparing' ? 'Preparing' : 'Confirmed',
      cls: 'bg-sky-50 text-sky-700 border-sky-200',
    };
  }
  return { label: 'Pending', cls: 'bg-amber-50 text-[#b45309] border-amber-200' };
}

function resolveOrderTypePill(order: OrderRecord): string {
  const t = String(order.order_type || '').toLowerCase();
  if (order.table_number) return `Table T${order.table_number}`;
  if (t === 'delivery') return 'Delivery';
  if (t === 'takeaway' || t === 'pickup') return 'Takeaway';
  return 'Dine-In';
}

function formatIstTimestamp(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return String(iso);
  }
}

export function OrderDetailDrawer({
  order,
  onClose,
  onPrintBill,
  onPrintKot,
  onSettle,
  onEditInPos,
}: OrderDetailDrawerProps): React.ReactElement | null {
  const [fetchedItems, setFetchedItems] = useState<OrderItemRecord[] | null>(null);
  const [loadingItems, setLoadingItems] = useState(false);

  const inlineItems = useMemo(() => getInlineItems(order), [order]);

  useEffect(() => {
    if (!order) {
      setFetchedItems(null);
      setLoadingItems(false);
      return;
    }

    if (inlineItems.length > 0) {
      setFetchedItems(null);
      setLoadingItems(false);
      return;
    }

    if (!order.id) {
      setFetchedItems([]);
      setLoadingItems(false);
      return;
    }

    let cancelled = false;
    setLoadingItems(true);
    setFetchedItems(null);

    const loadMissingItems = async () => {
      // 1. Direct order_items lookup by order_id
      try {
        const { data, error } = await supabase
          .from('order_items')
          .select('*')
          .eq('order_id', order.id);
        if (!cancelled && !error && Array.isArray(data) && data.length > 0) {
          setFetchedItems(data as OrderItemRecord[]);
          setLoadingItems(false);
          return;
        }
      } catch {
        // Fall through to /api/orders lookup
      }

      // 2. Fallback via authenticated /api/orders (returns *, items:order_items(*))
      try {
        const rows = await apiGet<OrderRecord[]>('/api/orders', {
          query: { limit: 200 },
        });
        if (!cancelled && Array.isArray(rows)) {
          const match = rows.find(
            (r) =>
              String(r.id) === String(order.id) ||
              (order.order_number != null && String(r.order_number) === String(order.order_number)),
          );
          const matchedItems = getInlineItems(match || null);
          setFetchedItems(matchedItems);
          setLoadingItems(false);
          return;
        }
      } catch {
        // Non-fatal fallback
      }

      if (!cancelled) {
        setFetchedItems([]);
        setLoadingItems(false);
      }
    };

    void loadMissingItems();

    return () => {
      cancelled = true;
    };
  }, [order, inlineItems.length]);

  useEffect(() => {
    if (!order) return;
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [order, onClose]);

  const items = inlineItems.length > 0 ? inlineItems : fetchedItems ?? [];

  const enrichedOrder: OrderRecord | null = useMemo(() => {
    if (!order) return null;
    if (inlineItems.length > 0 || !fetchedItems || fetchedItems.length === 0) return order;
    return {
      ...order,
      items: fetchedItems,
      order_items: fetchedItems,
    };
  }, [order, inlineItems.length, fetchedItems]);

  const billingSummary = useMemo(() => {
    if (!order) return null;
    const parsedMeta = parseNotesBillingMetadata(order.notes);
    const isDelivery = String(order.order_type || '').toLowerCase() === 'delivery';
    const deliveryFee = isDelivery
      ? Math.max(0, Number(order.delivery_fee ?? parsedMeta.deliveryFee ?? 0) || 0)
      : 0;
    const discountAmt = Math.max(0, Number(order.discount_amount ?? parsedMeta.discountAmt ?? 0) || 0);
    const cgstRate = Number(parsedMeta.cgstRate ?? CGST_RATE_PCT);
    const sgstRate = Number(parsedMeta.sgstRate ?? SGST_RATE_PCT);

    const computed = calculateOrderBilling({
      items,
      deliveryFee,
      discountAmt,
      discountPct: Number(parsedMeta.discountPct ?? 0),
      cgstRate,
      sgstRate,
      isInterstate: Boolean(parsedMeta.isInterstate),
    });

    const subtotal =
      items.length > 0 ? computed.subtotal : Number(order.subtotal ?? order.total_amount ?? 0);
    const cgst =
      order.cgst_amount != null && Number.isFinite(Number(order.cgst_amount))
        ? Number(order.cgst_amount)
        : computed.cgstAmt;
    const sgst =
      order.sgst_amount != null && Number.isFinite(Number(order.sgst_amount))
        ? Number(order.sgst_amount)
        : computed.sgstAmt;
    const grandTotal = Number(order.total_amount ?? computed.grandTotal);

    return {
      subtotal,
      discountAmt: computed.discountAmt || discountAmt,
      deliveryFee,
      cgst,
      sgst,
      cgstRate,
      sgstRate,
      roundOff: computed.roundOff,
      grandTotal,
      sacCode: String(order.sac_code || SAC_RESTAURANT_SERVICE),
    };
  }, [order, items]);

  if (!order || !enrichedOrder || !billingSummary) return null;

  const statusBadge = resolveStatusBadge(order);
  const typePill = resolveOrderTypePill(order);
  const fyInvoice =
    String(order.invoice_number || '').trim() ||
    (order.order_number
      ? formatFyInvoiceNumber(
          Number(String(order.order_number).replace(/\D/g, '')) || 1,
          order.settled_at || order.created_at || new Date(),
        )
      : null);

  const uniqueCount = items.length;
  const totalQty = items.reduce((sum, it) => sum + (Number(it.quantity ?? it.qty ?? 1) || 0), 0);
  const cleanNotes = stripNoteTokens(order.notes);
  const deliveryAddr = [order.delivery_address, order.landmark, order.delivery_notes]
    .filter((v) => String(v || '').trim().length > 0)
    .join(' · ');
  const payMode = String(order.payment_method || order.payment_mode || 'UNSPECIFIED').toUpperCase();
  const payStatus = String(order.payment_status || 'UNPAID').toUpperCase();
  const isPaid = payStatus === 'PAID';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Order #${order.order_number || order.id} Details`}
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white h-full border-l border-slate-200 shadow-2xl flex flex-col limra-page-enter">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between gap-3 bg-white">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-bold text-[#0f172a] tracking-tight">
                Order #{order.order_number || String(order.id).slice(0, 8)}
              </h2>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-semibold ${statusBadge.cls}`}
              >
                {statusBadge.label}
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-700">
                <UtensilsCrossed className="w-3 h-3 text-slate-500" />
                {typePill}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#64748b]">
              {fyInvoice && (
                <span className="font-mono text-[11px] font-medium text-slate-600">
                  {fyInvoice}
                </span>
              )}
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                {formatIstTimestamp(order.created_at)}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close order details"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 bg-[#f8fafc]">
          {/* Customer & Notes */}
          {(order.customer_name || order.customer_phone || deliveryAddr || cleanNotes) && (
            <div className="rounded-xl bg-white border border-slate-200/80 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {order.customer_name && (
                  <div className="inline-flex items-center gap-2 text-sm font-semibold text-[#0f172a]">
                    <User className="w-4 h-4 text-slate-400 shrink-0" />
                    <span>{order.customer_name}</span>
                  </div>
                )}
                {order.customer_phone && order.customer_phone !== '9999999999' && (
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 tabular-nums">
                    <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>{order.customer_phone}</span>
                  </div>
                )}
              </div>
              {deliveryAddr && (
                <div className="flex items-start gap-2 text-xs text-slate-600 pt-1 border-t border-slate-100">
                  <MapPin className="w-3.5 h-3.5 text-[#0c831f] shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{deliveryAddr}</span>
                </div>
              )}
              {cleanNotes && (
                <div className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50/80 border border-amber-200/80 rounded-lg px-3 py-2">
                  <FileText className="w-3.5 h-3.5 text-[#d97706] shrink-0 mt-0.5" />
                  <span className="leading-relaxed font-medium">{cleanNotes}</span>
                </div>
              )}
            </div>
          )}

          {/* Itemized Breakdown */}
          <div className="rounded-xl bg-white border border-slate-200/80 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-[#0c831f]" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Ordered Items
                </h3>
              </div>
              {!loadingItems && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#f0fdf4] border border-[#bbf7d0] text-[11px] font-semibold text-[#0c831f] tabular-nums">
                  {uniqueCount} unique {uniqueCount === 1 ? 'item' : 'items'} · {totalQty} total qty
                </span>
              )}
            </div>

            {loadingItems ? (
              <div className="px-4 py-8 flex items-center justify-center gap-2 text-xs font-medium text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-[#0c831f]" />
                <span>Loading order items…</span>
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                No itemized rows recorded for this order.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 pl-4 pr-2">Item</th>
                      <th className="py-2.5 px-2 text-center">Qty</th>
                      <th className="py-2.5 px-2 text-right">Price</th>
                      <th className="py-2.5 pl-2 pr-4 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {items.map((it, idx) => {
                      const name = it.item_name || it.name || 'Item';
                      const qty = Number(it.quantity ?? it.qty ?? 1) || 0;
                      const unitPrice = Number(it.unit_price ?? it.price ?? 0) || 0;
                      const lineTotal = Number(it.line_total ?? qty * unitPrice) || 0;
                      return (
                        <tr key={String(it.id ?? `${name}-${idx}`)} className="hover:bg-slate-50/60">
                          <td className="py-2.5 pl-4 pr-2">
                            <p className="font-semibold text-[#0f172a] leading-snug">{name}</p>
                            {it.notes && (
                              <p className="text-[11px] text-slate-500 mt-0.5 italic">
                                Note: {it.notes}
                              </p>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-center tabular-nums">
                            <span className="inline-flex items-center justify-center min-w-[24px] px-1.5 py-0.5 rounded-md bg-slate-100 font-bold text-slate-800">
                              {qty}
                            </span>
                          </td>
                          <td className="py-2.5 px-2 text-right text-slate-600 tabular-nums">
                            ₹{unitPrice.toFixed(0)}
                          </td>
                          <td className="py-2.5 pl-2 pr-4 text-right font-semibold text-[#0f172a] tabular-nums">
                            ₹{lineTotal.toFixed(2)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Billing Breakdown */}
          <div className="rounded-xl bg-white border border-slate-200/80 p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-medium text-slate-900 tabular-nums">
                ₹{billingSummary.subtotal.toFixed(2)}
              </span>
            </div>
            {billingSummary.discountAmt > 0 && (
              <div className="flex items-center justify-between text-[#0c831f]">
                <span>Discount</span>
                <span className="font-semibold tabular-nums">
                  -₹{billingSummary.discountAmt.toFixed(2)}
                </span>
              </div>
            )}
            {billingSummary.deliveryFee > 0 && (
              <div className="flex items-center justify-between text-slate-600">
                <span>Delivery Fee</span>
                <span className="font-medium text-slate-900 tabular-nums">
                  ₹{billingSummary.deliveryFee.toFixed(2)}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between text-slate-500">
              <span>
                CGST ({billingSummary.cgstRate}%) · SAC {billingSummary.sacCode}
              </span>
              <span className="tabular-nums">₹{billingSummary.cgst.toFixed(2)}</span>
            </div>
            <div className="flex items-center justify-between text-slate-500">
              <span>
                SGST ({billingSummary.sgstRate}%) · SAC {billingSummary.sacCode}
              </span>
              <span className="tabular-nums">₹{billingSummary.sgst.toFixed(2)}</span>
            </div>
            {billingSummary.roundOff !== 0 && (
              <div className="flex items-center justify-between text-slate-500">
                <span>Round Off</span>
                <span className="tabular-nums">
                  {billingSummary.roundOff < 0 ? '-' : '+'}₹
                  {Math.abs(billingSummary.roundOff).toFixed(2)}
                </span>
              </div>
            )}

            <div className="pt-2.5 mt-2 border-t border-slate-200 flex items-center justify-between">
              <span className="text-sm font-bold text-[#0f172a]">Grand Total</span>
              <span className="text-lg font-extrabold text-[#0f172a] tabular-nums">
                ₹{billingSummary.grandTotal.toFixed(2)}
              </span>
            </div>

            <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
                <CreditCard className="w-3.5 h-3.5 text-slate-400" />
                Payment: <strong className="text-slate-900">{payMode}</strong>
              </span>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${
                  isPaid
                    ? 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0]'
                    : 'bg-amber-50 text-[#b45309] border-amber-200'
                }`}
              >
                {payStatus}
              </span>
            </div>
          </div>
        </div>

        {/* Footer Quick Actions */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {onPrintBill && (
              <button
                type="button"
                onClick={() => onPrintBill(enrichedOrder)}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Printer className="w-3.5 h-3.5 text-slate-500" />
                Print Bill
              </button>
            )}
            {onPrintKot && (
              <button
                type="button"
                onClick={() => onPrintKot(enrichedOrder)}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <ChefHat className="w-3.5 h-3.5 text-slate-500" />
                Print KOT
              </button>
            )}
            {onEditInPos && (
              <button
                type="button"
                onClick={() => onEditInPos(enrichedOrder)}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Edit3 className="w-3.5 h-3.5 text-slate-500" />
                Edit in POS
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {onSettle && (
              <button
                type="button"
                onClick={() => onSettle(enrichedOrder)}
                className="px-3.5 py-2 rounded-lg bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Settle / Pay
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
