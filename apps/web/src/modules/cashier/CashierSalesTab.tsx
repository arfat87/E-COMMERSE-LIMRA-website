import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatRupee,
  resolveCashierGuardrails,
  SAC_RESTAURANT_SERVICE,
} from '@limra/shared';
import { BarChart3, Eye, Lock, Printer, RefreshCw, Wallet } from 'lucide-react';
import { apiGet } from '../../core/api-client.js';
import type { OrderRecord } from '../../core/module-types.js';
import type { AnalyticsPayload } from './types.js';

export interface CashierSalesTabProps {
  role: string;
  toggles: Record<string, boolean | number>;
  posPermissions: Record<string, unknown>;
  sectionOverrides: Record<string, boolean | number>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
  onInspectOrder?: (order: OrderRecord) => void;
}

const SHIFT_STORAGE_KEY = 'limra_cashier_shift_state_v1';

interface ShiftState {
  isOpen: boolean;
  openingFloat: number;
  openedAt: string | null;
  closedAt: string | null;
  closingCount: number | null;
}

function getTodayIstDate(): string {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

function shiftDays(yyyyMmDd: string, delta: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return yyyyMmDd;
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function CashierSalesTab({
  role,
  toggles,
  posPermissions,
  sectionOverrides,
  onToast,
  onInspectOrder,
}: CashierSalesTabProps): React.ReactElement {
  const guardrails = useMemo(
    () => resolveCashierGuardrails(role, posPermissions, toggles, sectionOverrides),
    [role, posPermissions, toggles, sectionOverrides],
  );
  const isPrivileged = ['owner', 'admin', 'manager'].includes(role);
  const hasFullSales = isPrivileged || Boolean(toggles['cashier.full_sales']);
  const showTotalSales = isPrivileged || toggles['cashier.show_total_sales'] !== false;
  const showItemReport = isPrivileged || toggles['cashier.item_report'] !== false;
  const canShiftMgmt = isPrivileged || toggles['cashier.shift_management'] !== false;

  const todayIst = getTodayIstDate();
  const minDate =
    !hasFullSales
      ? todayIst
      : guardrails.sales_days_limit > 0
        ? shiftDays(todayIst, -(guardrails.sales_days_limit - 1))
        : '';

  const [fromDate, setFromDate] = useState(todayIst);
  const [toDate, setToDate] = useState(todayIst);
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [shift, setShift] = useState<ShiftState>(() => {
    try {
      const raw = localStorage.getItem(SHIFT_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as ShiftState;
    } catch {
      // Ignore
    }
    return {
      isOpen: false,
      openingFloat: 1000,
      openedAt: null,
      closedAt: null,
      closingCount: null,
    };
  });
  const [floatInput, setFloatInput] = useState(String(shift.openingFloat || 1000));

  const saveShift = (next: ShiftState) => {
    setShift(next);
    try {
      localStorage.setItem(SHIFT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  };

  const clampedFrom = minDate && fromDate < minDate ? minDate : fromDate;
  const clampedTo = toDate > todayIst ? todayIst : toDate;

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const scope = hasFullSales ? 'full' : 'daily';
      const fromIso = `${clampedFrom}T00:00:00.000+05:30`;
      const toIso = `${clampedTo}T23:59:59.999+05:30`;
      const [anaRes, ordRes] = await Promise.all([
        apiGet<AnalyticsPayload>('/api/analytics', {
          query: { scope, from: fromIso, to: toIso },
        }),
        apiGet<OrderRecord[]>('/api/orders', {
          query: { startDate: fromIso, endDate: toIso, limit: 300 },
        }),
      ]);
      setAnalytics(anaRes);
      setOrders(Array.isArray(ordRes) ? ordRes : []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load shift sales data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [clampedFrom, clampedTo, hasFullSales, onToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const paidOrders = useMemo(
    () =>
      orders.filter(
        (o) => String(o.status || '').toLowerCase() !== 'cancelled' && o.payment_status === 'paid',
      ),
    [orders],
  );

  const cashTotal = useMemo(
    () =>
      paidOrders
        .filter((o) => String(o.payment_method || '').toLowerCase() === 'cash')
        .reduce((s, o) => s + Number(o.total_amount || 0), 0),
    [paidOrders],
  );
  const upiTotal = useMemo(
    () =>
      paidOrders
        .filter((o) => ['upi', 'online', 'razorpay'].includes(String(o.payment_method || '').toLowerCase()))
        .reduce((s, o) => s + Number(o.total_amount || 0), 0),
    [paidOrders],
  );
  const gstSummary = useMemo(() => {
    let cgst = 0;
    let sgst = 0;
    for (const o of paidOrders) {
      cgst += Number(o.cgst_amount || 0);
      sgst += Number(o.sgst_amount || 0);
    }
    return { cgst, sgst, totalTax: cgst + sgst };
  }, [paidOrders]);

  const itemSummary = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const o of orders) {
      if (String(o.status || '').toLowerCase() === 'cancelled') continue;
      for (const it of o.items || []) {
        const name = it.item_name || it.name || 'Item';
        const qty = Number(it.quantity ?? it.qty ?? 1);
        const rev = Number(it.line_total ?? qty * Number(it.unit_price ?? it.price ?? 0));
        const prev = map.get(name) || { name, qty: 0, revenue: 0 };
        prev.qty += qty;
        prev.revenue += rev;
        map.set(name, prev);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.qty - a.qty);
  }, [orders]);

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] flex items-center justify-center text-[#0c831f]">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-slate-900">
              Shift &amp; Daily Sales (Rule 46 GST · SAC {SAC_RESTAURANT_SERVICE})
            </h2>
            <p className="text-xs text-slate-500">
              {hasFullSales
                ? guardrails.sales_days_limit > 0
                  ? `History limited to last ${guardrails.sales_days_limit} IST day(s)`
                  : 'Full historical range enabled'
                : 'Daily IST Today Only (Historical locked by Admin)'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!showTotalSales && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
              <Lock className="w-3.5 h-3.5" />
              ₹ Totals Masked
            </span>
          )}
          <input
            type="date"
            value={clampedFrom}
            min={minDate || undefined}
            max={todayIst}
            disabled={!hasFullSales}
            onChange={(e) => setFromDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 disabled:bg-slate-100 focus:outline-none focus:border-[#0c831f]"
          />
          <span className="text-xs text-slate-400">to</span>
          <input
            type="date"
            value={clampedTo}
            min={clampedFrom}
            max={todayIst}
            disabled={!hasFullSales}
            onChange={(e) => setToDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 disabled:bg-slate-100 focus:outline-none focus:border-[#0c831f]"
          />
          <button
            type="button"
            onClick={() => void loadData()}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer no-print"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Shift Sheet
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">Orders</p>
          <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
            {analytics?.summary.totalOrders ?? orders.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">Gross Revenue</p>
          <p className="text-xl font-black text-slate-900 mt-1 tabular-nums">
            {showTotalSales && !analytics?.summary.financialsMasked
              ? formatRupee(analytics?.summary.grossRevenue ?? 0)
              : 'Masked'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">Drawer Cash</p>
          <p className="text-xl font-black text-[#0c831f] mt-1 tabular-nums">
            {showTotalSales ? formatRupee(cashTotal) : 'Masked'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">UPI / Online</p>
          <p className="text-xl font-black text-sky-700 mt-1 tabular-nums">
            {showTotalSales ? formatRupee(upiTotal) : 'Masked'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">GST (2.5% + 2.5%)</p>
          <p className="text-lg font-black text-slate-900 mt-1 tabular-nums">
            {showTotalSales ? formatRupee(gstSummary.totalTax) : 'Masked'}
          </p>
          {showTotalSales && (
            <p className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
              CGST {formatRupee(gstSummary.cgst)} · SGST {formatRupee(gstSummary.sgst)}
            </p>
          )}
        </div>
      </div>

      {canShiftMgmt && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] flex items-center justify-center text-[#0c831f]">
              <Wallet className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Cash Drawer Shift:{' '}
                <span className={shift.isOpen ? 'text-[#0c831f]' : 'text-slate-600'}>
                  {shift.isOpen ? 'OPEN' : 'CLOSED'}
                </span>
              </h3>
              <p className="text-xs text-slate-500">
                {shift.isOpen
                  ? `Opened with float ${formatRupee(shift.openingFloat)} · Expected drawer cash: ${
                      showTotalSales ? formatRupee(shift.openingFloat + cashTotal) : 'Masked'
                    }`
                  : shift.closedAt
                    ? `Last closed ${new Date(shift.closedAt).toLocaleString('en-IN')}`
                    : 'Open shift at start of counter duty'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min="0"
              value={floatInput}
              onChange={(e) => setFloatInput(e.target.value)}
              className="w-28 px-3 py-1.5 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs font-bold text-slate-900 focus:outline-none focus:border-[#0c831f]"
              placeholder="Float ₹"
            />
            {!shift.isOpen ? (
              <button
                type="button"
                onClick={() => {
                  const fl = Math.max(0, Number(floatInput) || 0);
                  saveShift({
                    isOpen: true,
                    openingFloat: fl,
                    openedAt: new Date().toISOString(),
                    closedAt: null,
                    closingCount: null,
                  });
                  onToast(`Cash shift opened with ₹${fl} float`, 'success');
                }}
                className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer"
              >
                Open Shift
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  saveShift({
                    ...shift,
                    isOpen: false,
                    closedAt: new Date().toISOString(),
                    closingCount: shift.openingFloat + cashTotal,
                  });
                  onToast('Cash shift closed & reconciled.', 'info');
                }}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer"
              >
                Close Shift
              </button>
            )}
          </div>
        </div>
      )}

      {showItemReport && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-slate-900">
              Item-Wise Quantity Breakdown ({itemSummary.length} dishes)
            </h3>
            <span className="text-xs text-slate-500">Rule 46 Invoices: {paidOrders.length}</span>
          </div>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#f8fafc] text-slate-600 uppercase border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="px-4 py-2.5 font-bold">Dish Name</th>
                  <th className="px-4 py-2.5 font-bold text-right">Qty Sold</th>
                  {showTotalSales && <th className="px-4 py-2.5 font-bold text-right">Revenue</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {itemSummary.length === 0 ? (
                  <tr>
                    <td
                      colSpan={showTotalSales ? 3 : 2}
                      className="px-4 py-6 text-center text-slate-500"
                    >
                      No dishes sold in selected range.
                    </td>
                  </tr>
                ) : (
                  itemSummary.map((row) => (
                    <tr key={row.name} className="hover:bg-[#f8fafc]">
                      <td className="px-4 py-2 font-semibold text-slate-900">{row.name}</td>
                      <td className="px-4 py-2 text-right font-extrabold text-slate-900 tabular-nums">
                        {row.qty}
                      </td>
                      {showTotalSales && (
                        <td className="px-4 py-2 text-right font-bold tabular-nums text-[#0c831f]">
                          {formatRupee(row.revenue)}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {onInspectOrder && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-slate-900">
              Recent Shift Bills ({orders.length})
            </h3>
            <span className="text-xs text-slate-500">Click Details to inspect items &amp; reprint</span>
          </div>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#f8fafc] text-slate-600 uppercase border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="px-4 py-2.5 font-bold">Order</th>
                  <th className="px-4 py-2.5 font-bold">Guest / Table</th>
                  <th className="px-4 py-2.5 font-bold">Status</th>
                  <th className="px-4 py-2.5 font-bold">Mode</th>
                  {showTotalSales && <th className="px-4 py-2.5 font-bold text-right">Amount</th>}
                  <th className="px-4 py-2.5 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.length === 0 ? (
                  <tr>
                    <td
                      colSpan={showTotalSales ? 6 : 5}
                      className="px-4 py-6 text-center text-slate-500"
                    >
                      No orders found in selected range.
                    </td>
                  </tr>
                ) : (
                  orders.slice(0, 50).map((ord) => {
                    const ordItems =
                      Array.isArray(ord.items) && ord.items.length > 0
                        ? ord.items
                        : Array.isArray(ord.order_items)
                          ? ord.order_items
                          : [];
                    return (
                      <tr key={ord.id} className="hover:bg-[#f8fafc]">
                        <td className="px-4 py-2 font-extrabold text-slate-900">
                          #{ord.order_number || String(ord.id).slice(0, 6)}
                        </td>
                        <td className="px-4 py-2 text-slate-700">
                          {ord.table_number
                            ? `Table ${ord.table_number} · ${ord.customer_name || 'Guest'}`
                            : ord.customer_name || 'Walk-in Guest'}
                          {ordItems.length > 0 && (
                            <span className="ml-1.5 text-[10px] text-slate-400">
                              ({ordItems.length} {ordItems.length === 1 ? 'item' : 'items'})
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                            {ord.status || 'open'}
                          </span>
                        </td>
                        <td className="px-4 py-2 uppercase text-[11px] font-semibold text-slate-600">
                          {ord.payment_method || ord.payment_mode || '—'}
                        </td>
                        {showTotalSales && (
                          <td className="px-4 py-2 text-right font-bold tabular-nums text-[#0c831f]">
                            {formatRupee(Number(ord.total_amount || 0))}
                          </td>
                        )}
                        <td className="px-4 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => onInspectOrder(ord)}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3 h-3 text-slate-500" />
                            Details
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
