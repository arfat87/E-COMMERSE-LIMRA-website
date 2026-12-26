import React, { useCallback, useEffect, useState } from 'react';
import { fmtQty } from '@limra/shared';
import { AlertTriangle, Lock, Package, PlusCircle, RefreshCw } from 'lucide-react';
import { apiGet, apiPost } from '../../core/api-client.js';
import type { StockLedgerResponse } from './types.js';

export interface CashierStockTabProps {
  toggles: Record<string, boolean | number>;
  role: string;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function CashierStockTab({
  toggles,
  role,
  onToast,
}: CashierStockTabProps): React.ReactElement {
  const [data, setData] = useState<StockLedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [moveType, setMoveType] = useState<'IN' | 'OUT'>('OUT');
  const [moveSku, setMoveSku] = useState('');
  const [moveQty, setMoveQty] = useState('1');
  const [moveNotes, setMoveNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const canStockInOut =
    ['owner', 'admin', 'manager'].includes(role) || Boolean(toggles['cashier.stock_in_out']);
  const isPrivileged = ['owner', 'admin', 'manager'].includes(role);
  const hasFullSales = isPrivileged || Boolean(toggles['cashier.full_sales']);

  const loadStock = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<StockLedgerResponse>('/api/stock');
      setData(res);
      if (!moveSku && res.rows?.[0]?.sku) {
        setMoveSku(res.rows[0].sku);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load Godown Stock.', 'error');
    } finally {
      setLoading(false);
    }
  }, [moveSku, onToast]);

  useEffect(() => {
    void loadStock();
  }, [loadStock]);

  const costMasked = Boolean(data?.costMasked) || !hasFullSales;

  const filteredRows = (data?.rows || []).filter((r) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      r.name.toLowerCase().includes(q) ||
      r.sku.toLowerCase().includes(q) ||
      r.category.toLowerCase().includes(q)
    );
  });

  const handleRecordMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canStockInOut || !moveSku || submitting) return;
    const qtyNum = Number(moveQty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      onToast('Enter a valid positive quantity.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await apiPost('/api/stock', {
        type: moveType,
        sku: moveSku,
        qty: qtyNum,
        notes: moveNotes.trim() || `Cashier ${moveType}`,
      });
      onToast(`Recorded Stock ${moveType} (${qtyNum}) for ${moveSku}`, 'success');
      setMoveQty('1');
      setMoveNotes('');
      await loadStock();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to record stock movement.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] flex items-center justify-center text-[#0c831f]">
            <Package className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-slate-900">Godown Stock Quick View</h2>
            <p className="text-xs text-slate-500">
              Live inventory quantities &amp; low-stock alerts via <code>/api/stock</code>
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {costMasked && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
              <Lock className="w-3.5 h-3.5" />
              Cost &amp; Profit Masked
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadStock()}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Tracked SKUs
          </p>
          <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
            {data?.rows.length ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Low / Out Alerts
          </p>
          <p className="text-2xl font-black text-red-600 mt-1 tabular-nums">
            {data?.lowStockCount ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Today In / Out
          </p>
          <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
            {data?.totals.inCount ?? 0} / {data?.totals.outCount ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Stock Valuation
          </p>
          <p className="text-lg font-black text-[#0c831f] mt-1 tabular-nums">
            {costMasked
              ? 'Masked'
              : `₹${Number(data?.valuation.totalCostValue || 0).toLocaleString('en-IN')}`}
          </p>
        </div>
      </div>

      {canStockInOut && (
        <form
          onSubmit={handleRecordMovement}
          className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end"
        >
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Type</label>
            <select
              value={moveType}
              onChange={(e) => setMoveType(e.target.value as 'IN' | 'OUT')}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white text-slate-900 focus:outline-none focus:border-[#0c831f]"
            >
              <option value="OUT">Stock OUT (−)</option>
              <option value="IN">Stock IN (+)</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-bold text-slate-600 mb-1">SKU / Item</label>
            <select
              value={moveSku}
              onChange={(e) => setMoveSku(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold bg-white text-slate-900 focus:outline-none focus:border-[#0c831f]"
            >
              {(data?.rows || []).map((r) => (
                <option key={r.sku} value={r.sku}>
                  {r.name} ({r.sku}) — {fmtQty(r.closeQty)} {r.unit}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Qty</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={moveQty}
              onChange={(e) => setMoveQty(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-900 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <button
            type="submit"
            disabled={submitting || !moveSku}
            className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            {submitting ? 'Saving…' : 'Record'}
          </button>
          <div className="sm:col-span-5">
            <input
              type="text"
              value={moveNotes}
              onChange={(e) => setMoveNotes(e.target.value)}
              placeholder="Optional movement note (e.g. evening prep, supplier delivery)"
              className="w-full px-3 py-1.5 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs text-slate-900 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="p-3 border-b border-slate-200 flex items-center justify-between gap-3">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search SKU, item name, or category…"
            className="w-full max-w-sm px-3 py-2 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs text-slate-900 focus:outline-none focus:border-[#0c831f]"
          />
          <span className="text-xs font-semibold text-slate-500">
            {filteredRows.length} item(s)
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#f8fafc] text-slate-600 uppercase tracking-wider border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 font-bold">Item</th>
                <th className="px-4 py-3 font-bold">Category</th>
                <th className="px-4 py-3 font-bold text-right">Available</th>
                <th className="px-4 py-3 font-bold text-right">Min</th>
                <th className="px-4 py-3 font-bold">Status</th>
                {!costMasked && <th className="px-4 py-3 font-bold text-right">Unit Cost</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={costMasked ? 5 : 6} className="px-4 py-8 text-center text-slate-500">
                    {loading ? 'Loading Godown inventory…' : 'No stock items match your filter.'}
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isLow = row.status === 'Low' || row.status === 'Out' || row.status === 'Negative';
                  return (
                    <tr key={row.key || row.sku} className="hover:bg-[#f8fafc]">
                      <td className="px-4 py-2.5">
                        <div className="font-bold text-slate-900">{row.name}</div>
                        <div className="text-[11px] font-mono text-slate-500">{row.sku}</div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{row.category}</td>
                      <td className="px-4 py-2.5 text-right font-extrabold tabular-nums text-slate-900">
                        {fmtQty(row.closeQty)} {row.unit}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">
                        {fmtQty(row.min)} {row.unit}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                            isLow
                              ? 'bg-red-50 text-red-700 border border-red-200'
                              : 'bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]'
                          }`}
                        >
                          {isLow && <AlertTriangle className="w-3 h-3" />}
                          {row.status}
                        </span>
                      </td>
                      {!costMasked && (
                        <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-700">
                          {row.rate != null ? `₹${Number(row.rate).toFixed(2)}` : '—'}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
