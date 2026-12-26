import React, { useEffect, useState } from 'react';
import { KeyRound, X } from 'lucide-react';

export interface ManagerPinModalProps {
  open: boolean;
  title: string;
  description: string;
  requireReason?: boolean;
  onClose: () => void;
  onConfirm: (pin: string, reason: string) => void | Promise<void>;
}

export function ManagerPinModal({
  open,
  title,
  description,
  requireReason = false,
  onClose,
  onConfirm,
}: ManagerPinModalProps): React.ReactElement | null {
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPin('');
      setReason('');
      setErr(null);
      setBusy(false);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPin = pin.trim();
    if (!/^\d{4,8}$/.test(cleanPin)) {
      setErr('Enter a valid 4–8 digit Manager PIN.');
      return;
    }
    const cleanReason = reason.trim();
    if (requireReason && cleanReason.length < 3) {
      setErr('Please enter a reason (minimum 3 characters).');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await onConfirm(cleanPin, cleanReason);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Manager PIN verification failed.');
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
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 bg-[#f0fdf4] border-b border-[#bbf7d0] text-slate-900">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#0c831f]" />
            <h3 className="font-extrabold text-sm">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-3.5">
          <p className="text-xs text-slate-600 leading-relaxed">{description}</p>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Manager 4-Digit PIN</label>
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              maxLength={8}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              placeholder="••••"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-center text-lg font-black tracking-[0.4em] text-slate-900 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          {requireReason && (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Audit Reason</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason for void / discount override"
                maxLength={240}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[#0c831f]"
              />
            </div>
          )}
          {err && (
            <p className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {err}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer"
            >
              {busy ? 'Verifying…' : 'Authorize'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
