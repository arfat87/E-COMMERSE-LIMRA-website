import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fmtQty,
  formatFyInvoiceNumber,
  formatRupee,
  SAC_RESTAURANT_SERVICE,
} from '@limra/shared';
import { Download, Package, PlusCircle, RefreshCw, Users } from 'lucide-react';
import { apiGet, apiPost } from '../../core/api-client.js';
import type { OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';
import type { AdminStockResponse, CustomerProfileRow } from './types.js';

function getTodayIst(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function AdminCustomersSection({
  orders,
  onToast,
}: {
  orders: OrderRecord[];
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}): React.ReactElement {
  const [profiles, setProfiles] = useState<CustomerProfileRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<{ profiles?: CustomerProfileRow[] }>('/api/customer-profile', {
        query: { all: 'true' },
      });
      if (Array.isArray(res?.profiles)) setProfiles(res.profiles);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load customer profiles.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const orderStatsByPhone = useMemo(() => {
    const map = new Map<string, { count: number; total: number }>();
    for (const o of orders) {
      const p = String(o.customer_phone || '').replace(/\D/g, '').slice(-10);
      if (!p || p === '9999999999') continue;
      const cur = map.get(p) || { count: 0, total: 0 };
      cur.count += 1;
      cur.total += Number(o.total_amount || 0);
      map.set(p, cur);
    }
    return map;
  }, [orders]);

  const filtered = profiles.filter((c) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      String(c.name || '').toLowerCase().includes(q) ||
      String(c.phone || '').includes(q) ||
      String(c.email || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="bg-white border border-[#E7E0D6] rounded-2xl overflow-hidden">
      <div className="p-4 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users className="w-4 h-4 text-[#C8860A]" />
          <h2 className="text-base font-extrabold text-stone-900">
            Customers Directory ({profiles.length})
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customer name, phone, email…"
            className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs"
          />
          <button
            type="button"
            onClick={() => void loadProfiles()}
            className="p-2 rounded-xl border border-stone-300 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#FAF8F5] border-b border-stone-200 text-stone-600 uppercase">
            <tr>
              <th className="px-4 py-2.5 font-bold">Customer</th>
              <th className="px-4 py-2.5 font-bold">Phone</th>
              <th className="px-4 py-2.5 font-bold">Email</th>
              <th className="px-4 py-2.5 font-bold text-right">Orders</th>
              <th className="px-4 py-2.5 font-bold text-right">Total Spend</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {filtered.map((c) => {
              const digits = String(c.phone || '').replace(/\D/g, '').slice(-10);
              const stats = digits ? orderStatsByPhone.get(digits) : undefined;
              return (
                <tr key={c.id}>
                  <td className="px-4 py-2.5 font-bold text-stone-900">{c.name || 'Customer'}</td>
                  <td className="px-4 py-2.5 font-mono">{c.phone || '—'}</td>
                  <td className="px-4 py-2.5 text-stone-600">{c.email || '—'}</td>
                  <td className="px-4 py-2.5 text-right font-bold tabular-nums">
                    {stats?.count ?? 0}
                  </td>
                  <td className="px-4 py-2.5 text-right font-black tabular-nums">
                    {formatRupee(stats?.total ?? 0)}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-stone-500">
                  No registered customer profiles match your filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AdminReportsSection({
  printerSettings,
  onToast,
}: {
  printerSettings: PrinterSettingsRecord;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}): React.ReactElement {
  const today = getTodayIst();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const loadRange = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await apiGet<OrderRecord[]>('/api/orders', {
        query: {
          startDate: `${fromDate}T00:00:00.000+05:30`,
          endDate: `${toDate}T23:59:59.999+05:30`,
          limit: 500,
        },
      });
      setOrders(Array.isArray(rows) ? rows : []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load GST sales report.', 'error');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, onToast]);

  useEffect(() => {
    void loadRange();
  }, [loadRange]);

  const paidOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          String(o.status || '').toLowerCase() !== 'cancelled' &&
          String(o.payment_status || '').toLowerCase() === 'paid',
      ),
    [orders],
  );

  const summary = useMemo(() => {
    let total = 0;
    let cgst = 0;
    let sgst = 0;
    let cash = 0;
    let online = 0;
    for (const o of paidOrders) {
      const amt = Number(o.total_amount || 0);
      total += amt;
      cgst += Number(o.cgst_amount || 0);
      sgst += Number(o.sgst_amount || 0);
      if (String(o.payment_method || '').toLowerCase() === 'cash') cash += amt;
      else online += amt;
    }
    return { total, cgst, sgst, cash, online };
  }, [paidOrders]);

  const exportRule46Csv = () => {
    const gstin = printerSettings.restaurant_gstin || printerSettings.gstin || '';
    const fssai = printerSettings.restaurant_fssai || printerSettings.fssai || '';
    const header = [
      'Invoice Number',
      'Order Number',
      'Date (IST)',
      'SAC Code',
      'GSTIN',
      'FSSAI',
      'Customer',
      'Payment Mode',
      'Subtotal',
      'CGST (2.5%)',
      'SGST (2.5%)',
      'Total Amount',
    ];
    const rows = paidOrders.map((o, idx) => {
      const inv =
        o.invoice_number ||
        formatFyInvoiceNumber(
          Number(String(o.order_number || idx + 1).replace(/\D/g, '')) || idx + 1,
          o.settled_at || o.created_at || new Date(),
        );
      return [
        inv,
        o.order_number || o.id,
        o.created_at ? new Date(o.created_at).toLocaleString('en-IN') : '',
        o.sac_code || SAC_RESTAURANT_SERVICE,
        o.gstin || gstin,
        o.fssai || fssai,
        o.customer_name || 'Walk-in Guest',
        String(o.payment_method || 'cash').toUpperCase(),
        Number(o.subtotal || 0).toFixed(2),
        Number(o.cgst_amount || 0).toFixed(2),
        Number(o.sgst_amount || 0).toFixed(2),
        Number(o.total_amount || 0).toFixed(2),
      ].map(escapeCsvCell);
    });

    const csv = [header.map(escapeCsvCell).join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LIMRA_GST_Rule46_${fromDate}_to_${toDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('Exported Rule 46 GST CSV.', 'success');
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-extrabold text-stone-900">
            Daily Sales &amp; Rule 46 GST Report (SAC {SAC_RESTAURANT_SERVICE})
          </h2>
          <p className="text-xs text-stone-500">
            GSTIN: {printerSettings.restaurant_gstin || printerSettings.gstin || 'Not set'} · FSSAI:{' '}
            {printerSettings.restaurant_fssai || printerSettings.fssai || 'Not set'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-stone-300 text-xs font-semibold"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-stone-300 text-xs font-semibold"
          />
          <button
            type="button"
            onClick={() => void loadRange()}
            className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold cursor-pointer"
          >
            {loading ? 'Loading…' : 'Apply'}
          </button>
          <button
            type="button"
            onClick={exportRule46Csv}
            className="px-3.5 py-1.5 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export GST CSV
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3.5">
          <p className="text-[11px] font-bold uppercase text-stone-500">Paid Invoices</p>
          <p className="text-2xl font-black mt-1 tabular-nums">{paidOrders.length}</p>
        </div>
        <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3.5">
          <p className="text-[11px] font-bold uppercase text-stone-500">Total Revenue</p>
          <p className="text-xl font-black mt-1 tabular-nums">{formatRupee(summary.total)}</p>
        </div>
        <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3.5">
          <p className="text-[11px] font-bold uppercase text-stone-500">Cash</p>
          <p className="text-xl font-black text-emerald-700 mt-1 tabular-nums">
            {formatRupee(summary.cash)}
          </p>
        </div>
        <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3.5">
          <p className="text-[11px] font-bold uppercase text-stone-500">UPI / Online</p>
          <p className="text-xl font-black text-blue-700 mt-1 tabular-nums">
            {formatRupee(summary.online)}
          </p>
        </div>
        <div className="bg-white border border-[#E7E0D6] rounded-2xl p-3.5">
          <p className="text-[11px] font-bold uppercase text-stone-500">CGST + SGST (5%)</p>
          <p className="text-lg font-black text-amber-800 mt-1 tabular-nums">
            {formatRupee(summary.cgst + summary.sgst)}
          </p>
        </div>
      </div>

      <div className="bg-white border border-[#E7E0D6] rounded-2xl overflow-hidden">
        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#FAF8F5] border-b border-stone-200 text-stone-600 uppercase sticky top-0">
              <tr>
                <th className="px-4 py-2.5 font-bold">FY Invoice</th>
                <th className="px-4 py-2.5 font-bold">SAC</th>
                <th className="px-4 py-2.5 font-bold">Guest</th>
                <th className="px-4 py-2.5 font-bold">Mode</th>
                <th className="px-4 py-2.5 font-bold text-right">CGST</th>
                <th className="px-4 py-2.5 font-bold text-right">SGST</th>
                <th className="px-4 py-2.5 font-bold text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {paidOrders.map((o, idx) => (
                <tr key={o.id}>
                  <td className="px-4 py-2 font-mono font-bold text-stone-900">
                    {o.invoice_number ||
                      formatFyInvoiceNumber(idx + 1, o.settled_at || o.created_at || new Date())}
                  </td>
                  <td className="px-4 py-2">{o.sac_code || SAC_RESTAURANT_SERVICE}</td>
                  <td className="px-4 py-2">{o.customer_name || 'Walk-in Guest'}</td>
                  <td className="px-4 py-2 uppercase font-bold">
                    {o.payment_method || 'cash'}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {formatRupee(o.cgst_amount || 0)}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {formatRupee(o.sgst_amount || 0)}
                  </td>
                  <td className="px-4 py-2 text-right font-black tabular-nums">
                    {formatRupee(o.total_amount || 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function AdminInlineStockSection({
  onToast,
}: {
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}): React.ReactElement {
  const [data, setData] = useState<AdminStockResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [type, setType] = useState<'IN' | 'OUT' | 'ADJUSTMENT'>('IN');
  const [sku, setSku] = useState('');
  const [qty, setQty] = useState('1');
  const [costPrice, setCostPrice] = useState('');
  const [supplier, setSupplier] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadStock = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<AdminStockResponse>('/api/stock');
      setData(res);
      if (!sku && res.rows?.[0]?.sku) setSku(res.rows[0].sku);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load Godown Stock.', 'error');
    } finally {
      setLoading(false);
    }
  }, [sku, onToast]);

  useEffect(() => {
    void loadStock();
  }, [loadStock]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sku || submitting) return;
    setSubmitting(true);
    try {
      await apiPost('/api/stock', {
        type,
        sku,
        qty: Number(qty) || 1,
        ...(type === 'IN' && costPrice ? { costPrice: Number(costPrice) } : {}),
        ...(supplier.trim() ? { supplier: supplier.trim() } : {}),
        notes: notes.trim() || `Admin ${type}`,
      });
      onToast(`Recorded ${type} for ${sku}`, 'success');
      setQty('1');
      setNotes('');
      await loadStock();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Stock movement failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Package className="w-5 h-5 text-[#C8860A]" />
          <div>
            <h2 className="text-base font-extrabold text-stone-900">
              Godown Stock Ledger (Phase-1 Inline · /api/stock)
            </h2>
            <p className="text-xs text-stone-500">
              FIFO inventory valuation:{' '}
              {data?.valuation.totalCostValue != null
                ? formatRupee(data.valuation.totalCostValue)
                : '—'}{' '}
              · Low-stock alerts: {data?.lowStockCount ?? 0}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadStock()}
          className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-white border border-[#E7E0D6] rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end text-xs"
      >
        <div>
          <label className="block font-bold text-stone-600 mb-1">Type</label>
          <select
            value={type}
            onChange={(e) => setType(e.target.value as 'IN' | 'OUT' | 'ADJUSTMENT')}
            className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold bg-white"
          >
            <option value="IN">IN (+)</option>
            <option value="OUT">OUT (−)</option>
            <option value="ADJUSTMENT">ADJUSTMENT</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="block font-bold text-stone-600 mb-1">SKU</label>
          <select
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-stone-300 bg-white"
          >
            {(data?.rows || []).map((r) => (
              <option key={r.sku} value={r.sku}>
                {r.name} ({fmtQty(r.closeQty)} {r.unit})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block font-bold text-stone-600 mb-1">Qty</label>
          <input
            type="number"
            step="0.01"
            min="0.01"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
          />
        </div>
        <div>
          <label className="block font-bold text-stone-600 mb-1">Unit Cost (₹)</label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={costPrice}
            onChange={(e) => setCostPrice(e.target.value)}
            placeholder="Optional"
            className="w-full px-3 py-2 rounded-xl border border-stone-300"
          />
        </div>
        <button
          type="submit"
          disabled={submitting || !sku}
          className="px-4 py-2 rounded-xl bg-[#C8860A] text-white font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <PlusCircle className="w-3.5 h-3.5" />
          Record
        </button>
        <div className="sm:col-span-3">
          <input
            type="text"
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            placeholder="Supplier / Vendor (for IN)"
            className="w-full px-3 py-1.5 rounded-xl border border-stone-200"
          />
        </div>
        <div className="sm:col-span-3">
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Ledger note"
            className="w-full px-3 py-1.5 rounded-xl border border-stone-200"
          />
        </div>
      </form>

      <div className="bg-white border border-[#E7E0D6] rounded-2xl overflow-hidden">
        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#FAF8F5] border-b border-stone-200 text-stone-600 uppercase sticky top-0">
              <tr>
                <th className="px-4 py-2.5 font-bold">Item</th>
                <th className="px-4 py-2.5 font-bold">Category</th>
                <th className="px-4 py-2.5 font-bold text-right">Closing Qty</th>
                <th className="px-4 py-2.5 font-bold text-right">Unit Rate</th>
                <th className="px-4 py-2.5 font-bold text-right">Closing Value</th>
                <th className="px-4 py-2.5 font-bold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {(data?.rows || []).map((r) => (
                <tr key={r.key || r.sku}>
                  <td className="px-4 py-2 font-bold text-stone-900">
                    {r.name} <span className="text-[11px] font-normal text-stone-400">({r.sku})</span>
                  </td>
                  <td className="px-4 py-2 text-stone-600">{r.category}</td>
                  <td className="px-4 py-2 text-right font-extrabold tabular-nums">
                    {fmtQty(r.closeQty)} {r.unit}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {r.rate != null ? formatRupee(r.rate) : '—'}
                  </td>
                  <td className="px-4 py-2 text-right font-bold tabular-nums">
                    {r.closeValue != null ? formatRupee(r.closeValue) : '—'}
                  </td>
                  <td className="px-4 py-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        r.status === 'OK'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {r.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
