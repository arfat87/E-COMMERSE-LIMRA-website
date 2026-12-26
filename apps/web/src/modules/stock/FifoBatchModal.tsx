import React, { useMemo } from 'react';
import { fmtQty, getItemLots, type StockDataset } from '@limra/shared';
import { AlertTriangle, Layers, Lock, X, Zap } from 'lucide-react';
import { formatStockInr, MASKED_LABEL } from './types.js';

export interface FifoBatchModalProps {
  sku: string;
  dataset: StockDataset;
  costMasked: boolean;
  onClose: () => void;
}

export function FifoBatchModal({
  sku,
  dataset,
  costMasked,
  onClose,
}: FifoBatchModalProps): React.ReactElement {
  const lotInfo = useMemo(() => getItemLots(dataset, sku), [dataset, sku]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stk-batch-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between bg-[#f0fdf4] border-b border-[#bbf7d0] px-5 py-4 text-slate-900">
          <div>
            <h3 id="stk-batch-modal-title" className="flex items-center gap-2 text-base font-extrabold">
              <Layers className="h-5 w-5 text-[#0c831f]" />
              FIFO Inventory Batches &amp; Deficit Variance
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {lotInfo.name} (<span className="font-mono">{lotInfo.sku}</span>)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-white hover:text-slate-900 cursor-pointer"
            aria-label="Close FIFO modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {costMasked && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
              <Lock className="h-4 w-4 shrink-0" />
              RBAC Cost Masking Active — Unit purchase prices, batch costs, and inventory valuation are restricted.
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Current Stock</div>
              <div className="mt-1 text-lg font-black font-mono text-slate-900">
                {fmtQty(lotInfo.totalQty)} {lotInfo.unit}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Inventory Value</div>
              <div className="mt-1 text-lg font-black font-mono text-[#0c831f]">
                {formatStockInr(lotInfo.totalValue, costMasked)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">FIFO Avg Rate</div>
              <div className="mt-1 text-lg font-black font-mono text-sky-700">
                {costMasked
                  ? MASKED_LABEL
                  : `${formatStockInr(lotInfo.avgRate, false)} / ${lotInfo.unit}`}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Active Batches</div>
              <div className="mt-1 text-lg font-black font-mono text-slate-900">
                {lotInfo.activeLots.length} lot(s)
              </div>
            </div>
          </div>

          {(lotInfo.deficitQty > 0 || lotInfo.hasDiscrepancy) && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900 space-y-1">
              <div className="flex items-center gap-1.5 font-extrabold">
                <AlertTriangle className="h-4 w-4 text-red-600" />
                Deficit &amp; Ledger Variance Alert
              </div>
              {lotInfo.deficitQty > 0 && (
                <p>
                  Unsettled deficit: <strong>{fmtQty(lotInfo.deficitQty)} {lotInfo.unit}</strong>{' '}
                  (Liability: <strong>{formatStockInr(lotInfo.deficitValue, costMasked)}</strong>)
                </p>
              )}
              {lotInfo.hasDiscrepancy && (
                <p>
                  Theoretical vs Actual Ledger Variance:{' '}
                  <strong>{fmtQty(lotInfo.ledgerVariance)} {lotInfo.unit}</strong>
                </p>
              )}
            </div>
          )}

          <div>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 mb-2">
              Active FIFO Lots (Oldest Consumed First)
            </h4>
            {lotInfo.activeLots.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
                No active FIFO lots on shelf.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#f8fafc] text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">Queue</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2 text-right">Remaining Qty</th>
                      <th className="px-3 py-2 text-right">Unit Cost</th>
                      <th className="px-3 py-2 text-right">Batch Value</th>
                      <th className="px-3 py-2">Supplier</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lotInfo.activeLots.map((lot, idx) => (
                      <tr key={`${lot.dateStr}-${idx}`} className={idx === 0 ? 'bg-[#f0fdf4]/70' : ''}>
                        <td className="px-3 py-2 font-bold">
                          {idx === 0 ? (
                            <span className="inline-flex items-center gap-1 text-[#0c831f]">
                              <Zap className="h-3.5 w-3.5" />
                              Next OUT (#1)
                            </span>
                          ) : (
                            <span className="text-slate-700">Queue #{idx + 1}</span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-700">{lot.dateStr}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-slate-900">
                          {fmtQty(lot.qty)} {lotInfo.unit}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {formatStockInr(lot.cost, costMasked)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-slate-900">
                          {formatStockInr(lot.total, costMasked)}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{lot.supplier || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-600 mb-2">
              Movement Timeline ({lotInfo.timeline.length})
            </h4>
            {lotInfo.timeline.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
                No movements in selected period.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-60 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#f8fafc] text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Rate</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2">Party / Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lotInfo.timeline.map((m, idx) => (
                      <tr key={`${m.id || idx}`} className="hover:bg-[#f8fafc]">
                        <td className="px-3 py-2 font-mono text-slate-700">
                          {m.date instanceof Date ? m.date.toLocaleDateString('en-GB') : String(m.date)}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              m.type === 'IN'
                                ? 'bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {m.type}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-slate-900">
                          {m.type === 'IN' ? '+' : '−'} {fmtQty(m.qty)} {lotInfo.unit}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {formatStockInr(m.rate, costMasked)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-slate-900">
                          {formatStockInr(m.amount, costMasked)}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{m.party || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-100 px-5 py-3 bg-[#f8fafc]">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2 text-xs font-bold text-slate-700 cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
