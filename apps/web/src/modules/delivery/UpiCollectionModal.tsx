import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { UTR_12_DIGIT_REGEX } from '@limra/shared';
import {
  CheckCircle2,
  ExternalLink,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  X,
} from 'lucide-react';
import {
  buildUpiPaymentUri,
  formatInr,
  round2,
  type DeliveryOrderRecord,
  type DeliveryPaymentConfig,
} from './types.js';

export interface UpiCollectionModalProps {
  order: DeliveryOrderRecord;
  paymentConfig: DeliveryPaymentConfig;
  onClose: () => void;
  onConfirmUpi: (orderId: string, amount: number, txnRef: string) => Promise<void>;
  onCreateRazorpayLink: (orderId: string) => Promise<{ paymentLinkUrl?: string }>;
  onCheckPaymentStatus: (orderId: string) => Promise<boolean>;
}

export function UpiCollectionModal({
  order,
  paymentConfig,
  onClose,
  onConfirmUpi,
  onCreateRazorpayLink,
  onCheckPaymentStatus,
}: UpiCollectionModalProps): React.ReactElement {
  const [txnRef, setTxnRef] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [rzpUrl, setRzpUrl] = useState('');
  const [rzpQrUrl, setRzpQrUrl] = useState('');
  const [rzpBusy, setRzpBusy] = useState(false);
  const [rzpNotice, setRzpNotice] = useState('');

  const orderNum = order.order_number || String(order.id).slice(0, 8);
  const amount = round2(order.total_amount);
  const upiId = String(paymentConfig.upiId || '').trim();
  const merchantName = String(paymentConfig.merchantName || 'LIMRA Restaurant').trim();
  const hasRealVpa = Boolean(upiId && upiId.includes('@'));

  const upiUri = hasRealVpa
    ? buildUpiPaymentUri({
        pa: upiId,
        pn: merchantName,
        am: amount,
        tn: `Order ${orderNum}`,
      })
    : '';

  useEffect(() => {
    let active = true;
    if (!upiUri) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(upiUri, {
      width: 240,
      margin: 2,
      color: { dark: '#1c1917', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [upiUri]);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const cleanRef = txnRef.trim();
    const isValid = UTR_12_DIGIT_REGEX.test(cleanRef) || /^pay_[A-Za-z0-9]{6,}$/.test(cleanRef);
    if (!isValid) {
      setErrorMsg('Enter a valid 12-digit UPI UTR number (e.g. 432198765432) from the receipt.');
      return;
    }

    setBusy(true);
    setErrorMsg('');
    try {
      await onConfirmUpi(String(order.id), amount, cleanRef);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to verify UPI payment.');
      setBusy(false);
    }
  };

  const handleGenerateRazorpay = async () => {
    if (rzpBusy) return;
    setRzpBusy(true);
    setRzpNotice('');
    try {
      const res = await onCreateRazorpayLink(String(order.id));
      const linkUrl = res?.paymentLinkUrl;
      if (!linkUrl) throw new Error('Payment link URL not returned.');
      setRzpUrl(linkUrl);
      const qr = await QRCode.toDataURL(linkUrl, { width: 200, margin: 2 }).catch(() => '');
      setRzpQrUrl(qr);
    } catch (err) {
      setRzpNotice(err instanceof Error ? err.message : 'Unable to create Razorpay link.');
    } finally {
      setRzpBusy(false);
    }
  };

  const handleCheckRazorpay = async () => {
    setRzpBusy(true);
    setRzpNotice('');
    try {
      const paid = await onCheckPaymentStatus(String(order.id));
      if (paid) {
        onClose();
      } else {
        setRzpNotice('Payment not received yet. Ask customer to complete payment and check again.');
      }
    } finally {
      setRzpBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dp-upi-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="dp-upi-modal-title" className="text-lg font-extrabold text-slate-900">
              Doorstep UPI Payment
            </h3>
            <p className="text-xs text-slate-500">
              Order #{orderNum} · {order.customer_name || 'Customer'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => !busy && onClose()}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
            aria-label="Close UPI modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] p-3 text-center">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#0c831f]">
            Collect Exact Amount
          </div>
          <div className="text-2xl font-black text-slate-900 tabular-nums">{formatInr(amount)}</div>
        </div>

        {paymentConfig.razorpayEnabled && (
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2">
            <div className="text-xs font-bold text-sky-900">
              Razorpay Instant Payment Link / QR
            </div>
            {!rzpUrl ? (
              <button
                type="button"
                disabled={rzpBusy}
                onClick={handleGenerateRazorpay}
                className="w-full rounded-xl bg-sky-600 px-3 py-2 text-xs font-bold text-white hover:bg-sky-700 disabled:opacity-60 cursor-pointer"
              >
                {rzpBusy ? 'Generating Razorpay Link…' : 'Generate Razorpay Payment QR'}
              </button>
            ) : (
              <div className="flex flex-col items-center gap-2">
                {rzpQrUrl && (
                  <img
                    src={rzpQrUrl}
                    alt="Razorpay Payment QR"
                    className="h-44 w-44 rounded-xl border border-sky-200 bg-white p-2"
                  />
                )}
                <div className="flex flex-wrap justify-center gap-2">
                  <a
                    href={rzpUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-white border border-sky-300 px-3 py-1.5 text-xs font-bold text-sky-800 no-underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Open Link
                  </a>
                  <button
                    type="button"
                    disabled={rzpBusy}
                    onClick={handleCheckRazorpay}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#0c831f] hover:bg-[#096a18] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Check Paid Status
                  </button>
                </div>
              </div>
            )}
            {rzpNotice && <p className="text-xs font-medium text-sky-900">{rzpNotice}</p>}
          </div>
        )}

        <div className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 bg-[#f8fafc] p-4">
          {hasRealVpa ? (
            <>
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`UPI QR for Order #${orderNum}`}
                  className="h-52 w-52 rounded-xl border border-slate-200 bg-white p-2 shadow-xs"
                />
              ) : (
                <div className="flex h-52 w-52 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white text-slate-500">
                  <QrCode className="h-8 w-8 mb-1" />
                  <span className="text-xs">Generating QR…</span>
                </div>
              )}
              <div className="text-xs font-bold text-slate-700 text-center">
                {merchantName} · <code className="rounded bg-slate-200/70 px-1.5 py-0.5">{upiId}</code>
              </div>
              {upiUri && (
                <a
                  href={upiUri}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 no-underline"
                >
                  <Smartphone className="h-4 w-4 text-[#0c831f]" /> Open Customer UPI App
                </a>
              )}
            </>
          ) : (
            <div className="w-full rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-800 flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                Restaurant UPI ID (<code>bill_upi_id</code>) is not configured in Admin Settings.
                Configure the real UPI ID in Printer/Bill Settings or collect Cash instead.
              </span>
            </div>
          )}
        </div>

        {hasRealVpa && (
          <form onSubmit={handleConfirm} className="space-y-3">
            <div>
              <label
                htmlFor="dp-upi-utr-input"
                className="block text-xs font-bold text-slate-700 mb-1"
              >
                12-Digit UPI UTR / Transaction Reference *
              </label>
              <input
                id="dp-upi-utr-input"
                type="text"
                inputMode="numeric"
                maxLength={20}
                value={txnRef}
                onChange={(e) => {
                  setTxnRef(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="Enter exact 12-digit UTR (e.g. 432198765432)"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-mono font-semibold text-slate-900 focus:border-[#0c831f] focus:outline-none"
              />
              {errorMsg && <p className="mt-1 text-xs font-semibold text-red-600">{errorMsg}</p>}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0c831f] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#096a18] disabled:opacity-60 cursor-pointer"
              >
                <CheckCircle2 className="h-4 w-4" />
                {busy ? 'Verifying…' : 'Verify & Confirm UPI Paid'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
