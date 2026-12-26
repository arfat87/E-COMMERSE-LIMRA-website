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
import type { OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';
import { generateIdempotencyKey } from '../../core/offline-db.js';
import {
  buildReceiptHtml,
  buildReceiptHtmlWithQr,
  printOrderBill,
  triggerReceiptPreviewPopup,
} from '../../core/print-bridge.js';

export interface HoldSettleModalProps {
  open: boolean;
  order: OrderRecord | null;
  printerSettings: PrinterSettingsRecord;
  onClose: () => void;
  onSettled: (order: OrderRecord, method: HoldSettlePaymentMethod) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const METHOD_CARDS: Readonly<
  Record<
    HoldSettlePaymentMethod,
    { label: string; desc: string; icon: React.ComponentType<{ className?: string }> }
  >
> = {
  cash: { label: 'Cash', desc: 'Counter drawer cash', icon: Banknote },
  upi: { label: 'UPI / Online', desc: 'QR / GPay / PhonePe / Paytm', icon: QrCode },
  card: { label: 'Card', desc: 'Debit / Credit POS swipe', icon: CreditCard },
  mixed: { label: 'Split (Mixed)', desc: 'Cash + UPI / Card combined', icon: Layers },
};

export function HoldSettleModal({
  open,
  order,
  printerSettings,
  onClose,
  onSettled,
  onToast,
}: HoldSettleModalProps): React.ReactElement | null {
  const [selectedMethod, setSelectedMethod] = useState<HoldSettlePaymentMethod | null>(null);
  const [txnRef, setTxnRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedMethod(null);
      setTxnRef('');
      setErrMsg(null);
      setBusy(false);
    }
  }, [open, order?.id]);

  if (!open || !order) return null;

  const items = Array.isArray(order.items) && order.items.length > 0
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

  const handleConfirm = async () => {
    if (!selectedMethod || busy) return;
    setBusy(true);
    setErrMsg(null);
    const idempotencyKey = generateIdempotencyKey('adm_hold_settle');
    const cleanRef = txnRef.trim();

    try {
      const res = await apiPatch<OrderRecord>(
        '/api/orders',
        {
          id: order.id,
          status: 'delivered',
          ticket_status: 'CLOSED',
          payment_status: 'paid',
          payment_method: selectedMethod,
          payment_confirmed_by_cashier: true,
          ...(cleanRef ? { txn_ref: cleanRef } : {}),
          idempotency_key: idempotencyKey,
        },
        { idempotencyKey },
      );

      const finalOrder: OrderRecord = {
        ...order,
        ...(res && typeof res === 'object' ? res : {}),
        status: 'delivered',
        ticket_status: 'CLOSED',
        payment_status: 'paid',
        payment_method: selectedMethod,
        payment_confirmed_by_cashier: true,
        items: res?.items ?? items,
      };

      const billItems = finalOrder.items ?? items;
      if (printerSettings?.auto_silent_print === false) {
        const html = await buildReceiptHtmlWithQr(finalOrder, billItems, printerSettings).catch(
          () => buildReceiptHtml(finalOrder, billItems, printerSettings),
        );
        triggerReceiptPreviewPopup(
          html,
          `Print Preview — Tax Invoice #${finalOrder.order_number || finalOrder.id.slice(0, 6)}`,
          async () => {
            await printOrderBill(finalOrder, billItems, printerSettings, { type: 'BILL' });
          },
        );
      } else {
        await printOrderBill(finalOrder, billItems, printerSettings, {
          type: 'BILL',
        }).catch(() => {});
      }

      onToast(
        `Order #${finalOrder.order_number || finalOrder.id.slice(0, 6)} settled (${selectedMethod.toUpperCase()})`,
        'success',
      );
      onSettled(finalOrder, selectedMethod);
    } catch (err) {
      setErrMsg(err instanceof ApiError ? err.message : 'Unable to settle order right now.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-lg rounded-xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 bg-white border-b border-slate-200/80">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Hold-Bill Settlement · SAC {order.sac_code || SAC_RESTAURANT_SERVICE}
            </p>
            <h2 className="text-base font-semibold text-slate-900 mt-0.5">
              Confirm Payment &amp; Settle
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex items-center justify-between">
            <div>
              <p className="font-extrabold text-slate-900">
                Order #{order.order_number || order.id.slice(0, 6)}
              </p>
              <p className="text-xs text-slate-500">
                {order.customer_name || 'Walk-in Guest'} · {items.length} item(s)
              </p>
            </div>
            <div className="text-right">
              <p className="text-[11px] font-semibold uppercase text-slate-500">Total Payable</p>
              <p className="text-2xl font-black text-slate-900 tabular-nums">
                {formatBillAmount(totalPayable)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {HOLD_SETTLE_PAYMENT_METHODS.map((method) => {
              const card = METHOD_CARDS[method];
              const Icon = card.icon;
              const active = selectedMethod === method;
              return (
                <button
                  key={method}
                  type="button"
                  data-method={method}
                  onClick={() => setSelectedMethod(method)}
                  className={`p-3.5 rounded-xl border-2 text-left transition-all cursor-pointer ${
                    active
                      ? 'border-[#0c831f] bg-[#f0fdf4]'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 font-bold text-sm text-slate-900">
                      <Icon className="w-4 h-4 text-[#0c831f]" />
                      {card.label}
                    </span>
                    {active && <CheckCircle2 className="w-4 h-4 text-[#0c831f]" />}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">{card.desc}</p>
                </button>
              );
            })}
          </div>

          {selectedMethod && selectedMethod !== 'cash' && (
            <input
              type="text"
              value={txnRef}
              onChange={(e) => setTxnRef(e.target.value)}
              placeholder="Optional UPI UTR / Card Approval Ref"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-[#0c831f]"
            />
          )}

          {errMsg && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">
              {errMsg}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedMethod || busy}
              onClick={handleConfirm}
              className="px-5 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              {busy
                ? 'Settling…'
                : selectedMethod
                  ? `Confirm & Settle (${METHOD_CARDS[selectedMethod].label})`
                  : 'Select Payment Mode'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
