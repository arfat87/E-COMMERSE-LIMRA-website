import React, { useEffect, useState } from 'react';
import {
  calculateOrderBilling,
  formatBillAmount,
  HOLD_SETTLE_PAYMENT_METHODS,
  SAC_RESTAURANT_SERVICE,
  type HoldSettlePaymentMethod,
} from '@limra/shared';
import { Banknote, CheckCircle2, CreditCard, Layers, QrCode, X } from 'lucide-react';
import { apiPatch, ApiError } from '../../core/api-client.js';
import type { OrderItemRecord, OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';
import { enqueueMutation, generateIdempotencyKey } from '../../core/offline-db.js';
import {
  buildReceiptHtmlWithQr,
  printOrderBill,
  triggerReceiptPreviewPopup,
} from '../../core/print-bridge.js';

export interface HoldSettleModalProps {
  open: boolean;
  order: OrderRecord | null;
  printerSettings: PrinterSettingsRecord;
  onClose: () => void;
  onSettled: (settledOrder: OrderRecord, method: HoldSettlePaymentMethod) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const METHOD_META: Readonly<
  Record<
    HoldSettlePaymentMethod,
    { label: string; subtitle: string; icon: React.ComponentType<{ className?: string }> }
  >
> = {
  cash: {
    label: 'Cash',
    subtitle: 'Physical currency into cash drawer',
    icon: Banknote,
  },
  upi: {
    label: 'UPI / Online',
    subtitle: 'GPay, PhonePe, Paytm or QR scan',
    icon: QrCode,
  },
  card: {
    label: 'Card',
    subtitle: 'POS Debit / Credit swipe machine',
    icon: CreditCard,
  },
  mixed: {
    label: 'Split (Cash + UPI)',
    subtitle: 'Partial cash & partial digital payment',
    icon: Layers,
  },
};

export function HoldSettleModal({
  open,
  order,
  printerSettings,
  onClose,
  onSettled,
  onToast,
}: HoldSettleModalProps): React.ReactElement | null {
  // CRITICAL INVARIANT: NO pre-selected payment method default (must start null).
  const [selectedMethod, setSelectedMethod] = useState<HoldSettlePaymentMethod | null>(null);
  const [txnRef, setTxnRef] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedMethod(null);
      setTxnRef('');
      setErrorMsg(null);
      setSubmitting(false);
    }
  }, [open, order?.id]);

  if (!open || !order) return null;

  const items =
    Array.isArray(order.items) && order.items.length > 0
      ? order.items
      : Array.isArray(order.order_items)
        ? order.order_items
        : [];
  const billing = calculateOrderBilling({
    items,
    deliveryFee: Number(order.delivery_fee || 0),
    discountAmt: Number(order.discount_amount || 0),
  });
  const totalPayable = Number(order.total_amount ?? billing.grandTotal);

  const dispatchOrPreviewBill = async (
    targetOrder: OrderRecord,
    targetItems: OrderItemRecord[],
  ) => {
    if (printerSettings?.auto_silent_print === false) {
      const html = await buildReceiptHtmlWithQr(targetOrder, targetItems, printerSettings);
      const title = `Tax Invoice Preview #${
        targetOrder.order_number || String(targetOrder.id).slice(0, 6)
      }`;
      triggerReceiptPreviewPopup(html, title, async () => {
        await printOrderBill(targetOrder, targetItems, printerSettings, { type: 'BILL' }).catch(
          () => {},
        );
      });
      return;
    }
    await printOrderBill(targetOrder, targetItems, printerSettings, { type: 'BILL' }).catch(
      () => {},
    );
  };

  const handleConfirmSettle = async () => {
    if (!selectedMethod || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);

    const idempotencyKey = generateIdempotencyKey('hold_settle');
    const cleanRef = txnRef.trim();
    const payload = {
      id: order.id,
      status: 'delivered',
      ticket_status: 'CLOSED',
      payment_status: 'paid',
      payment_method: selectedMethod,
      payment_confirmed_by_cashier: true as const,
      ...(cleanRef ? { txn_ref: cleanRef } : {}),
      idempotency_key: idempotencyKey,
    };

    try {
      const settled = await apiPatch<OrderRecord>('/api/orders', payload, {
        idempotencyKey,
      });
      const finalItems =
        Array.isArray(settled?.items) && settled.items.length > 0
          ? settled.items
          : Array.isArray(settled?.order_items) && settled.order_items.length > 0
            ? settled.order_items
            : items;
      const finalOrder: OrderRecord = {
        ...order,
        ...(settled && typeof settled === 'object' ? settled : {}),
        status: 'delivered',
        ticket_status: 'CLOSED',
        payment_status: 'paid',
        payment_method: selectedMethod,
        payment_confirmed_by_cashier: true,
        items: finalItems,
      };

      await dispatchOrPreviewBill(finalOrder, finalItems).catch(() => {});

      onToast(
        `Order #${finalOrder.order_number || finalOrder.id.slice(0, 6)} settled via ${selectedMethod.toUpperCase()}`,
        'success',
      );
      onSettled(finalOrder, selectedMethod);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        await enqueueMutation({
          queueName: 'admin_mutations',
          type: 'HOLD_SETTLE',
          endpoint: '/api/orders',
          method: 'PATCH',
          payload,
          idempotencyKey,
        });
        const offlineSettled: OrderRecord = {
          ...order,
          status: 'delivered',
          ticket_status: 'CLOSED',
          payment_status: 'paid',
          payment_method: selectedMethod,
          payment_confirmed_by_cashier: true,
        };
        await dispatchOrPreviewBill(offlineSettled, items).catch(() => {});
        onToast(
          printerSettings?.auto_silent_print === false
            ? 'Offline: Hold settlement queued for sync & receipt preview opened.'
            : 'Offline: Hold settlement queued for sync & receipt printed.',
          'info',
        );
        onSettled(offlineSettled, selectedMethod);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      id="hold-settle-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hold-settle-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border-2 border-[#0c831f] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 bg-[#f0fdf4] border-b border-[#bbf7d0]">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0c831f]">
              Mandatory Payment Confirmation · SAC {order.sac_code || SAC_RESTAURANT_SERVICE}
            </p>
            <h2 id="hold-settle-title" className="text-lg font-extrabold text-slate-900">
              Confirm Payment &amp; Settle
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-9 h-9 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl bg-[#f8fafc] border border-slate-200 p-4 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-slate-900">
                  Order #{order.order_number || order.id.slice(0, 6)}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]">
                  {order.table_number ? `Table ${order.table_number}` : (order.order_type || 'POS').toUpperCase()}
                </span>
              </div>
              <p className="text-xs text-slate-600 truncate mt-0.5">
                {order.customer_name || 'Walk-in Guest'} · {items.length} item(s)
              </p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Total Payable Amount
              </p>
              <p className="text-2xl font-black text-slate-900 tabular-nums">
                {formatBillAmount(totalPayable)}
              </p>
            </div>
          </div>

          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
              Select Payment Mode (Required)
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              {HOLD_SETTLE_PAYMENT_METHODS.map((method) => {
                const meta = METHOD_META[method];
                const Icon = meta.icon;
                const active = selectedMethod === method;
                return (
                  <button
                    key={method}
                    type="button"
                    data-method={method}
                    aria-pressed={active}
                    onClick={() => setSelectedMethod(method)}
                    className={`relative text-left p-3.5 rounded-xl border-2 transition-all cursor-pointer ${
                      active
                        ? 'border-[#0c831f] bg-[#f0fdf4] ring-2 ring-[#0c831f]/20'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Icon
                          className={`w-4 h-4 ${active ? 'text-[#0c831f]' : 'text-slate-600'}`}
                        />
                        <span className="font-bold text-sm text-slate-900">{meta.label}</span>
                      </div>
                      {active && <CheckCircle2 className="w-4 h-4 text-[#0c831f] shrink-0" />}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 leading-snug">{meta.subtitle}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedMethod && selectedMethod !== 'cash' && (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                UPI UTR / Card Approval Reference (Optional)
              </label>
              <input
                type="text"
                value={txnRef}
                onChange={(e) => setTxnRef(e.target.value)}
                placeholder="e.g. 12-digit UTR or auth code"
                maxLength={80}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-red-700">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedMethod || submitting}
              onClick={handleConfirmSettle}
              className="px-5 py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white text-sm font-extrabold transition-colors cursor-pointer"
            >
              {submitting
                ? 'Settling & Printing…'
                : selectedMethod
                  ? `Confirm & Settle (${METHOD_META[selectedMethod].label})`
                  : 'Select Payment Mode to Settle'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
