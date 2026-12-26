import React, { useMemo, useState } from 'react';
import {
  fmtQty,
  previewOut,
  todayKey,
  type StockDataset,
  type StockPeriodRow,
} from '@limra/shared';
import { AlertTriangle, ArrowDownCircle, ArrowUpCircle, Lock, X } from 'lucide-react';
import { formatStockInr, MASKED_LABEL } from './types.js';

export interface StockEntryPayload {
  type: 'IN' | 'OUT' | 'ADJUSTMENT';
  sku: string;
  date: string;
  qty: number;
  costPrice?: number;
  supplier?: string;
  usedBy?: string;
  unit?: string;
  notes?: string;
}

export interface StockEntryModalProps {
  initialMode: 'IN' | 'OUT';
  initialSku?: string;
  rows: StockPeriodRow[];
  dataset: StockDataset;
  costMasked: boolean;
  onClose: () => void;
  onSubmit: (payload: StockEntryPayload) => Promise<void>;
}

const OUT_REASONS = [
  'Kitchen Prep',
  'Waste / Spoilage',
  'Staff Meal',
  'Damaged / Expired',
  'Stock Adjustment',
  'Other',
] as const;

export function StockEntryModal({
  initialMode,
  initialSku,
  rows,
  dataset,
  costMasked,
  onClose,
  onSubmit,
}: StockEntryModalProps): React.ReactElement {
  const sortedItems = useMemo(
    () => [...rows].sort((a, b) => a.name.localeCompare(b.name)),
    [rows],
  );
  const [mode, setMode] = useState<'IN' | 'OUT'>(initialMode);
  const [sku, setSku] = useState<string>(
    initialSku || sortedItems[0]?.sku || sortedItems[0]?.key || '',
  );
  const [date, setDate] = useState<string>(todayKey());
  const [qtyStr, setQtyStr] = useState<string>('');
  const [costStr, setCostStr] = useState<string>('');
  const [supplier, setSupplier] = useState<string>('');
  const [usedBy, setUsedBy] = useState<string>('Kitchen Prep');
  const [notes, setNotes] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const selectedItem = useMemo(
    () => sortedItems.find((it) => it.sku === sku || it.key === sku) || sortedItems[0] || null,
    [sortedItems, sku],
  );

  const qtyNum = Number(qtyStr);
  const outPreview = useMemo(() => {
    if (mode !== 'OUT' || !selectedItem || !Number.isFinite(qtyNum) || qtyNum <= 0) {
      return null;
    }
    return previewOut(dataset, selectedItem.sku || selectedItem.key, qtyNum);
  }, [mode, selectedItem, qtyNum, dataset]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMsg('');

    const targetSku = selectedItem?.sku || sku;
    if (!targetSku) {
      setErrorMsg('Please select a stock SKU.');
      return;
    }
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      setErrorMsg('Quantity must be greater than 0.');
      return;
    }

    let costPrice: number | undefined;
    if (mode === 'IN' && !costMasked && costStr.trim() !== '') {
      const parsedCost = Number(costStr);
      if (!Number.isFinite(parsedCost) || parsedCost < 0) {
        setErrorMsg('Purchase rate must be 0 or higher.');
        return;
      }
      costPrice = parsedCost;
    }

    setBusy(true);
    try {
      await onSubmit({
        type: mode === 'OUT' && usedBy === 'Stock Adjustment' ? 'ADJUSTMENT' : mode,
        sku: targetSku,
        date,
        qty: qtyNum,
        ...(costPrice !== undefined ? { costPrice } : {}),
        ...(mode === 'IN' && supplier.trim() ? { supplier: supplier.trim() } : {}),
        ...(mode === 'OUT' ? { usedBy } : {}),
        unit: selectedItem?.unit || 'pcs',
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save stock movement.');
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stk-entry-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div
          className={`flex items-center justify-between px-5 py-4 text-white ${
            mode === 'IN' ? 'bg-[#0c831f]' : 'bg-slate-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {mode === 'IN' ? (
              <ArrowDownCircle className="h-5 w-5" />
            ) : (
              <ArrowUpCircle className="h-5 w-5" />
            )}
            <h3 id="stk-entry-modal-title" className="text-base font-extrabold">
              {mode === 'IN' ? 'Record Godown Stock IN' : 'Record Godown Stock OUT'}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => !busy && onClose()}
            className="rounded-lg p-1 hover:bg-white/15 cursor-pointer"
            aria-label="Close entry modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setMode('IN')}
              className={`rounded-lg py-2 text-xs font-extrabold cursor-pointer transition-colors ${
                mode === 'IN' ? 'bg-[#0c831f] text-white shadow-xs' : 'text-slate-600'
              }`}
            >
              + Stock IN (Purchase)
            </button>
            <button
              type="button"
              onClick={() => setMode('OUT')}
              className={`rounded-lg py-2 text-xs font-extrabold cursor-pointer transition-colors ${
                mode === 'OUT' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600'
              }`}
            >
              − Stock OUT (Usage)
            </button>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
              {errorMsg}
            </div>
          )}

          <div>
            <label htmlFor="stk-entry-sku" className="block text-xs font-bold text-slate-700 mb-1">
              Godown SKU Item *
            </label>
            <select
              id="stk-entry-sku"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-900 focus:border-[#0c831f] focus:outline-none"
            >
              {sortedItems.map((it) => (
                <option key={it.sku} value={it.sku}>
                  {it.name} ({it.sku}) · Bal: {fmtQty(it.closeQty)} {it.unit}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="stk-entry-date" className="block text-xs font-bold text-slate-700 mb-1">
                Entry Date *
              </label>
              <input
                id="stk-entry-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-mono text-slate-900 focus:border-[#0c831f] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="stk-entry-qty" className="block text-xs font-bold text-slate-700 mb-1">
                Quantity ({selectedItem?.unit || 'pcs'}) *
              </label>
              <input
                id="stk-entry-qty"
                type="number"
                step="any"
                min="0.001"
                required
                value={qtyStr}
                onChange={(e) => setQtyStr(e.target.value)}
                placeholder="e.g. 5"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-mono text-slate-900 focus:border-[#0c831f] focus:outline-none"
              />
            </div>
          </div>

          {mode === 'IN' ? (
            <div className="space-y-3">
              {costMasked ? (
                <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-[#f8fafc] px-3 py-2.5 text-xs font-semibold text-slate-600">
                  <Lock className="h-4 w-4 text-slate-500" />
                  <span>
                    Purchase Cost &amp; Valuation: <strong>{MASKED_LABEL}</strong> (finance access disabled)
                  </span>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="stk-entry-cost"
                    className="block text-xs font-bold text-slate-700 mb-1"
                  >
                    Unit Purchase Cost (₹ / {selectedItem?.unit || 'unit'})
                  </label>
                  <input
                    id="stk-entry-cost"
                    type="number"
                    step="any"
                    min="0"
                    value={costStr}
                    onChange={(e) => setCostStr(e.target.value)}
                    placeholder={
                      selectedItem && selectedItem.rate > 0
                        ? `Default ₹${selectedItem.rate.toFixed(2)}`
                        : '0.00'
                    }
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-mono text-slate-900 focus:border-[#0c831f] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="stk-entry-supplier"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Supplier / Vendor
                </label>
                <input
                  id="stk-entry-supplier"
                  type="text"
                  value={supplier}
                  onChange={(e) => setSupplier(e.target.value)}
                  placeholder="e.g. Egra Wholesale Traders"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0c831f] focus:outline-none"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="stk-entry-reason"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Usage / Issue Reason *
                </label>
                <select
                  id="stk-entry-reason"
                  value={usedBy}
                  onChange={(e) => setUsedBy(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:border-[#0c831f] focus:outline-none"
                >
                  {OUT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>

              {outPreview && selectedItem && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs space-y-1.5">
                  <div className="font-bold text-amber-900">
                    FIFO Depletion Preview ({fmtQty(qtyNum)} {selectedItem.unit}):
                  </div>
                  <div className="text-slate-700">
                    Remaining Balance:{' '}
                    <strong
                      className={
                        outPreview.available - qtyNum < 0 ? 'text-red-700' : 'text-[#0c831f]'
                      }
                    >
                      {fmtQty(outPreview.available - qtyNum)} {selectedItem.unit}
                    </strong>{' '}
                    · FIFO Cost:{' '}
                    <strong>{formatStockInr(outPreview.cost, costMasked)}</strong>
                  </div>

                  {outPreview.lotsUsed.length > 0 && (
                    <ul className="space-y-1 pt-1 border-t border-amber-200/70">
                      {outPreview.lotsUsed.map((lot, idx) => (
                        <li
                          key={`${lot.dateStr}-${idx}`}
                          className="flex justify-between text-[11px] text-amber-900"
                        >
                          <span>
                            Batch #{idx + 1} ({lot.dateStr}): {fmtQty(lot.qty)} {selectedItem.unit}
                          </span>
                          <span className="font-mono font-bold">
                            {costMasked ? MASKED_LABEL : formatStockInr(lot.amount, false)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {outPreview.available - qtyNum < 0 && (
                    <div className="flex items-center gap-1 text-red-700 font-bold pt-1">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Insufficient stock — deficit variance will be recorded.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div>
            <label htmlFor="stk-entry-notes" className="block text-xs font-bold text-slate-700 mb-1">
              Notes (Optional)
            </label>
            <input
              id="stk-entry-notes"
              type="text"
              maxLength={400}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Morning godown issue, bill #124"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0c831f] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2 text-xs font-bold text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className={`rounded-xl px-4 py-2 text-xs font-extrabold text-white cursor-pointer disabled:opacity-60 ${
                mode === 'IN' ? 'bg-[#0c831f] hover:bg-[#096a18]' : 'bg-slate-900 hover:bg-slate-800'
              }`}
            >
              {busy ? 'Saving…' : 'Save Stock Entry'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
