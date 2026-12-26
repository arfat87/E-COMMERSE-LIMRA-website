import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fmtQty,
  formatFyInvoiceNumber,
  formatRupee,
  parseNotesBillingMetadata,
  SAC_RESTAURANT_SERVICE,
} from '@limra/shared';
import Chart, { type ChartConfiguration } from 'chart.js/auto';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  BarChart3,
  Download,
  FileSpreadsheet,
  Package,
  PlusCircle,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  TrendingUp,
  UserCheck,
  Users,
  Utensils,
} from 'lucide-react';
import { apiGet, apiPost } from '../../core/api-client.js';
import type { OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';
import { ChartSkeleton, KpiGridSkeleton, TableSkeleton } from './AdminSkeletons.js';
import type {
  AdminDeliveryPayload,
  AdminMenuItem,
  AdminReportsTabKey,
  AdminStockResponse,
  AdminStockTabKey,
  CustomerProfileRow,
} from './types.js';

function getTodayIst(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function getOffsetIstDate(daysAgo: number): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000 - daysAgo * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function getIstDateKey(iso: string | null | undefined): string {
  if (!iso) return 'Unknown';
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return 'Unknown';
  return new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function getIstHour(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + 5.5 * 3600 * 1000).getUTCHours();
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadCsv(filename: string, header: string[], rows: Array<Array<unknown>>): void {
  const csv = [
    header.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function isOrderVoidedOrCancelled(o: OrderRecord): boolean {
  const st = String(o.status || '').toLowerCase();
  const tk = String(o.ticket_status || '').toUpperCase();
  const pay = String(o.payment_status || '').toLowerCase();
  const notes = String(o.notes || '');
  return (
    st === 'cancelled' ||
    tk === 'CANCELLED' ||
    pay === 'refunded' ||
    notes.includes('[VOIDED]')
  );
}

interface ReportChartCanvasProps {
  title: string;
  subtitle?: string;
  config: ChartConfiguration;
  heightPx?: number;
}

function ReportChartCanvas({
  title,
  subtitle,
  config,
  heightPx = 240,
}: ReportChartCanvasProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartRef = useRef<Chart | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    if (chartRef.current) {
      chartRef.current.destroy();
      chartRef.current = null;
    }

    const instance = new Chart(canvas, config);
    chartRef.current = instance;

    return () => {
      instance.destroy();
      if (chartRef.current === instance) {
        chartRef.current = null;
      }
    };
  }, [config]);

  return (
    <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div>
          <h4 className="text-xs font-semibold text-slate-900">
            {title}
          </h4>
          {subtitle && <p className="text-[11px] text-slate-400 mt-0.5">{subtitle}</p>}
        </div>
      </div>
      <div className="relative w-full" style={{ height: `${heightPx}px` }}>
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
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

  if (loading && profiles.length === 0) {
    return <TableSkeleton rows={6} columns={5} />;
  }

  return (
    <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200/70 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users className="w-4 h-4 text-slate-400" />
          <h2 className="text-sm font-semibold text-slate-900">
            Customer Directory ({profiles.length})
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customer name, phone, email…"
            className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-[#0c831f]"
          />
          <button
            type="button"
            onClick={() => void loadProfiles()}
            className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50/70 border-b border-slate-200/70 text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">Customer</th>
              <th className="px-4 py-3 font-medium">Phone</th>
              <th className="px-4 py-3 font-medium">Email</th>
              <th className="px-4 py-3 font-medium text-right">Orders</th>
              <th className="px-4 py-3 font-medium text-right">Total Spend</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((c) => {
              const digits = String(c.phone || '').replace(/\D/g, '').slice(-10);
              const stats = digits ? orderStatsByPhone.get(digits) : undefined;
              return (
                <tr key={c.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5 font-bold text-slate-900">{c.name || 'Customer'}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-700">{c.phone || '—'}</td>
                  <td className="px-4 py-2.5 text-slate-600">{c.email || '—'}</td>
                  <td className="px-4 py-2.5 text-right font-bold tabular-nums text-slate-900">
                    {stats?.count ?? 0}
                  </td>
                  <td className="px-4 py-2.5 text-right font-black tabular-nums text-[#0c831f]">
                    {formatRupee(stats?.total ?? 0)}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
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
  activeTab,
  onTabChange,
  onToast,
}: {
  printerSettings: PrinterSettingsRecord;
  activeTab?: AdminReportsTabKey;
  onTabChange?: (tab: AdminReportsTabKey) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}): React.ReactElement {
  const today = getTodayIst();
  const [internalTab, setInternalTab] = useState<AdminReportsTabKey>(activeTab || 'items');
  const reportTab = activeTab ?? internalTab;
  const setReportTab = useCallback(
    (next: AdminReportsTabKey) => {
      setInternalTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );

  useEffect(() => {
    if (activeTab) setInternalTab(activeTab);
  }, [activeTab]);

  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [itemSearch, setItemSearch] = useState('');
  const [itemCategoryFilter, setItemCategoryFilter] = useState('all');
  const [custSearch, setCustSearch] = useState('');

  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [menuItems, setMenuItems] = useState<AdminMenuItem[]>([]);
  const [deliveryData, setDeliveryData] = useState<AdminDeliveryPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const loadRange = useCallback(async () => {
    setLoading(true);
    try {
      const [ordRows, menuRows, delRes] = await Promise.all([
        apiGet<OrderRecord[]>('/api/orders', {
          query: {
            startDate: `${fromDate}T00:00:00.000+05:30`,
            endDate: `${toDate}T23:59:59.999+05:30`,
            limit: 1000,
          },
        }),
        apiGet<AdminMenuItem[]>('/api/menu', { auth: false }).catch(() => []),
        apiGet<AdminDeliveryPayload>('/api/delivery').catch(() => null),
      ]);
      setOrders(Array.isArray(ordRows) ? ordRows : []);
      if (Array.isArray(menuRows)) setMenuItems(menuRows);
      if (delRes) setDeliveryData(delRes);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load sales & GST reports.', 'error');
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
          !isOrderVoidedOrCancelled(o) &&
          String(o.payment_status || '').toLowerCase() === 'paid',
      ),
    [orders],
  );

  const activeNonVoidedOrders = useMemo(
    () => orders.filter((o) => !isOrderVoidedOrCancelled(o)),
    [orders],
  );

  // 1. Sales Report aggregations
  const salesSummary = useMemo(() => {
    let total = 0;
    let cgst = 0;
    let sgst = 0;
    const paymentModes = {
      cash: 0,
      upi: 0,
      card: 0,
      mixed: 0,
      other: 0,
    };
    const sources: Record<string, { count: number; revenue: number }> = {
      'POS Counter': { count: 0, revenue: 0 },
      'Table QR': { count: 0, revenue: 0 },
      Delivery: { count: 0, revenue: 0 },
      'Pickup / Web': { count: 0, revenue: 0 },
    };
    const hourly = Array.from({ length: 24 }, () => ({ count: 0, revenue: 0 }));
    const dailyMap = new Map<string, { count: number; revenue: number }>();

    for (const o of paidOrders) {
      const amt = Number(o.total_amount || 0);
      total += amt;
      cgst += Number(o.cgst_amount || 0);
      sgst += Number(o.sgst_amount || 0);

      const pm = String(o.payment_method || o.payment_mode || 'cash').toLowerCase();
      if (pm === 'cash') paymentModes.cash += amt;
      else if (pm === 'upi' || pm === 'online' || pm === 'razorpay') paymentModes.upi += amt;
      else if (pm === 'card') paymentModes.card += amt;
      else if (pm === 'mixed') paymentModes.mixed += amt;
      else paymentModes.other += amt;

      const notes = String(o.notes || '').toLowerCase();
      const oType = String(o.order_type || '').toLowerCase();
      let srcKey = 'Pickup / Web';
      if (notes.includes('[source: pos]') || notes.includes('[source: cashier]')) {
        srcKey = 'POS Counter';
      } else if (oType === 'table' || oType === 'dine_in' || o.table_number) {
        srcKey = 'Table QR';
      } else if (oType === 'delivery') {
        srcKey = 'Delivery';
      }
      sources[srcKey]!.count += 1;
      sources[srcKey]!.revenue += amt;

      const hr = getIstHour(o.created_at);
      if (hr !== null && hourly[hr]) {
        hourly[hr]!.count += 1;
        hourly[hr]!.revenue += amt;
      }

      const dKey = getIstDateKey(o.created_at);
      const curD = dailyMap.get(dKey) || { count: 0, revenue: 0 };
      curD.count += 1;
      curD.revenue += amt;
      dailyMap.set(dKey, curD);
    }

    const dailySeries = Array.from(dailyMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([day, val]) => ({ day, ...val }));

    const aov = paidOrders.length > 0 ? total / paidOrders.length : 0;
    return { total, cgst, sgst, aov, paymentModes, sources, hourly, dailySeries };
  }, [paidOrders]);

  // 2. Item Report aggregations (dish-wise qty, unit price, gross sales, 5% GST, category share)
  const itemCategoryStats = useMemo(() => {
    const catByItemId = new Map<number, string>();
    const catByItemName = new Map<string, string>();
    const gstByItemName = new Map<string, boolean>();
    for (const m of menuItems) {
      if (m.id) catByItemId.set(Number(m.id), m.category || 'General');
      if (m.name) {
        const key = m.name.trim().toLowerCase();
        catByItemName.set(key, m.category || 'General');
        gstByItemName.set(key, m.gst_applicable !== false);
      }
    }

    const itemMap = new Map<
      string,
      { name: string; category: string; qty: number; grossSales: number; gst5: number }
    >();
    const catRevMap = new Map<string, number>();

    for (const o of activeNonVoidedOrders) {
      for (const it of o.items || []) {
        const name = String(it.item_name || it.name || 'Item').trim();
        const qty = Number(it.quantity ?? it.qty ?? 1);
        const lineRev = Number(it.line_total ?? qty * Number(it.unit_price ?? it.price ?? 0));
        const category =
          (it.menu_item_id ? catByItemId.get(Number(it.menu_item_id)) : undefined) ||
          catByItemName.get(name.toLowerCase()) ||
          'Other';
        const gstApp =
          it.gst_applicable !== undefined
            ? Boolean(it.gst_applicable)
            : gstByItemName.get(name.toLowerCase()) !== false;
        const lineGst = gstApp ? Math.round(lineRev * 0.05 * 100) / 100 : 0;

        const cur = itemMap.get(name) || { name, category, qty: 0, grossSales: 0, gst5: 0 };
        cur.qty += qty;
        cur.grossSales += lineRev;
        cur.gst5 += lineGst;
        itemMap.set(name, cur);

        catRevMap.set(category, (catRevMap.get(category) || 0) + lineRev);
      }
    }

    const totalItemRev = Array.from(catRevMap.values()).reduce((s, v) => s + v, 0);
    const totalQtySold = Array.from(itemMap.values()).reduce((s, v) => s + v.qty, 0);
    const totalItemGst = Array.from(itemMap.values()).reduce((s, v) => s + v.gst5, 0);

    const allItems = Array.from(itemMap.values())
      .map((item) => ({
        ...item,
        avgUnitPrice: item.qty > 0 ? item.grossSales / item.qty : 0,
        sharePct: totalItemRev > 0 ? Math.round((item.grossSales / totalItemRev) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.grossSales - a.grossSales || b.qty - a.qty);

    const slowMovers = [...allItems].sort((a, b) => a.qty - b.qty).slice(0, 10);
    const categories = Array.from(catRevMap.entries())
      .map(([category, revenue]) => ({
        category,
        revenue,
        pct: totalItemRev > 0 ? Math.round((revenue / totalItemRev) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    return {
      allItems,
      slowMovers,
      categories,
      totalItemRev,
      totalQtySold,
      totalItemGst,
    };
  }, [activeNonVoidedOrders, menuItems]);

  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return itemCategoryStats.allItems.filter((it) => {
      if (itemCategoryFilter !== 'all' && it.category !== itemCategoryFilter) return false;
      if (!q) return true;
      return it.name.toLowerCase().includes(q) || it.category.toLowerCase().includes(q);
    });
  }, [itemCategoryStats.allItems, itemSearch, itemCategoryFilter]);

  // 3. Customer Report (repeat buyers, LTV, top spenders)
  const customerReportStats = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        name: string;
        phone: string;
        orderCount: number;
        totalSpend: number;
        lastOrderAt: string | null;
      }
    >();

    for (const o of activeNonVoidedOrders) {
      const digits = String(o.customer_phone || '').replace(/\D/g, '').slice(-10);
      const isGenericWalkin = !digits || digits === '9999999999';
      const key = isGenericWalkin
        ? `guest:${String(o.customer_name || 'Walk-in Guest').trim().toLowerCase()}`
        : digits;
      const cur = map.get(key) || {
        key,
        name: o.customer_name || 'Walk-in Guest',
        phone: isGenericWalkin ? 'Walk-in' : digits,
        orderCount: 0,
        totalSpend: 0,
        lastOrderAt: o.created_at || null,
      };
      cur.orderCount += 1;
      cur.totalSpend += Number(o.total_amount || 0);
      if (o.customer_name && cur.name === 'Walk-in Guest') cur.name = o.customer_name;
      if (o.created_at && (!cur.lastOrderAt || o.created_at > cur.lastOrderAt)) {
        cur.lastOrderAt = o.created_at;
      }
      map.set(key, cur);
    }

    const rows = Array.from(map.values())
      .map((r) => ({
        ...r,
        aov: r.orderCount > 0 ? r.totalSpend / r.orderCount : 0,
        isRepeat: r.orderCount >= 2,
      }))
      .sort((a, b) => b.totalSpend - a.totalSpend);

    const repeatCount = rows.filter((r) => r.isRepeat).length;
    const totalSpend = rows.reduce((s, r) => s + r.totalSpend, 0);
    const avgLtv = rows.length > 0 ? totalSpend / rows.length : 0;
    const repeatRatePct = rows.length > 0 ? Math.round((repeatCount / rows.length) * 1000) / 10 : 0;

    return { rows, repeatCount, avgLtv, repeatRatePct };
  }, [activeNonVoidedOrders]);

  const filteredCustomerReport = useMemo(() => {
    const q = custSearch.trim().toLowerCase();
    if (!q) return customerReportStats.rows;
    return customerReportStats.rows.filter(
      (r) => r.name.toLowerCase().includes(q) || r.phone.toLowerCase().includes(q),
    );
  }, [customerReportStats.rows, custSearch]);

  // 4. Discounts, Voids & Rider COD Audit
  const auditData = useMemo(() => {
    const discounted: Array<{ order: OrderRecord; discountAmt: number; coupon?: string }> = [];
    const voided: OrderRecord[] = [];
    for (const o of orders) {
      const meta = parseNotesBillingMetadata(o.notes);
      const disc = Number(o.discount_amount ?? meta.discountAmt ?? 0);
      if (disc > 0) {
        discounted.push({ order: o, discountAmt: disc, coupon: meta.couponCode || undefined });
      }
      if (isOrderVoidedOrCancelled(o)) {
        voided.push(o);
      }
    }

    const riderMap = new Map<
      string,
      { id: string; name: string; unsettledCash: number; settledCash: number; count: number }
    >();
    for (const r of deliveryData?.riders || []) {
      riderMap.set(r.id, {
        id: r.id,
        name: r.name || r.email || 'Rider',
        unsettledCash: 0,
        settledCash: 0,
        count: 0,
      });
    }
    for (const o of deliveryData?.orders || []) {
      if (!o.assigned_delivery_partner_id) continue;
      if (
        String(o.status || '').toLowerCase() === 'delivered' &&
        String(o.delivery_payment_mode || '').toLowerCase() === 'cash'
      ) {
        const rec = o as unknown as Record<string, unknown>;
        const amt = Number(rec['delivery_collected_amount'] ?? o.total_amount ?? 0);
        const cur = riderMap.get(o.assigned_delivery_partner_id) || {
          id: o.assigned_delivery_partner_id,
          name: 'Rider',
          unsettledCash: 0,
          settledCash: 0,
          count: 0,
        };
        cur.count += 1;
        if (rec['delivery_settled_at']) cur.settledCash += amt;
        else cur.unsettledCash += amt;
        riderMap.set(o.assigned_delivery_partner_id, cur);
      }
    }

    return {
      discounted,
      voided,
      totalDiscountAmt: discounted.reduce((s, d) => s + d.discountAmt, 0),
      riderCodAudit: Array.from(riderMap.values()),
    };
  }, [orders, deliveryData]);

  // Chart configs (Emerald-Slate Palette)
  const paymentChartConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'doughnut',
      data: {
        labels: ['Cash', 'UPI / Online', 'Card', 'Mixed'],
        datasets: [
          {
            data: [
              Math.round(salesSummary.paymentModes.cash),
              Math.round(salesSummary.paymentModes.upi),
              Math.round(salesSummary.paymentModes.card),
              Math.round(salesSummary.paymentModes.mixed),
            ],
            backgroundColor: ['#0c831f', '#2563eb', '#0f172a', '#64748b'],
            borderWidth: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom' } },
      },
    }),
    [salesSummary.paymentModes],
  );

  const sourceChartConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'bar',
      data: {
        labels: Object.keys(salesSummary.sources),
        datasets: [
          {
            label: 'Revenue (₹)',
            data: Object.values(salesSummary.sources).map((s) => Math.round(s.revenue)),
            backgroundColor: ['#0f172a', '#0c831f', '#2563eb', '#ea580c'],
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
      },
    }),
    [salesSummary.sources],
  );

  const dailyChartConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'bar',
      data: {
        labels: salesSummary.dailySeries.map((d) => d.day.slice(5)),
        datasets: [
          {
            label: 'Daily Revenue (₹)',
            data: salesSummary.dailySeries.map((d) => Math.round(d.revenue)),
            backgroundColor: '#0c831f',
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
      },
    }),
    [salesSummary.dailySeries],
  );

  const hourlyChartConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'bar',
      data: {
        labels: salesSummary.hourly.map((_, h) => `${String(h).padStart(2, '0')}:00`),
        datasets: [
          {
            label: 'Hourly Revenue (₹)',
            data: salesSummary.hourly.map((h) => Math.round(h.revenue)),
            backgroundColor: '#0c831f',
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
      },
    }),
    [salesSummary.hourly],
  );

  const categoryChartConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'bar',
      data: {
        labels: itemCategoryStats.categories.map((c) => c.category),
        datasets: [
          {
            label: 'Category Share %',
            data: itemCategoryStats.categories.map((c) => c.pct),
            backgroundColor: '#0c831f',
            borderRadius: 6,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
      },
    }),
    [itemCategoryStats.categories],
  );

  // CSV Exports
  const exportItemReportCsv = () => {
    const header = [
      'Rank',
      'Dish Name',
      'Category',
      'Qty Sold',
      'Avg Unit Price (INR)',
      'Gross Sales (INR)',
      'Est 5% GST (INR)',
      'Category Share %',
    ];
    const rows = filteredItems.map((it, idx) => [
      idx + 1,
      it.name,
      it.category,
      it.qty,
      it.avgUnitPrice.toFixed(2),
      it.grossSales.toFixed(2),
      it.gst5.toFixed(2),
      it.sharePct.toFixed(1),
    ]);
    downloadCsv(`LIMRA_Item_Report_${fromDate}_to_${toDate}.csv`, header, rows);
    onToast('Exported Item-Wise Sales Report CSV.', 'success');
  };

  const exportCustomerLtvCsv = () => {
    const header = [
      'Customer Name',
      'Phone',
      'Orders',
      'Repeat Buyer',
      'Avg Order Value (INR)',
      'Lifetime Spend (INR)',
      'Last Order Date',
    ];
    const rows = filteredCustomerReport.map((c) => [
      c.name,
      c.phone,
      c.orderCount,
      c.isRepeat ? 'Yes' : 'No',
      c.aov.toFixed(2),
      c.totalSpend.toFixed(2),
      c.lastOrderAt ? new Date(c.lastOrderAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '',
    ]);
    downloadCsv(`LIMRA_Customer_LTV_${fromDate}_to_${toDate}.csv`, header, rows);
    onToast('Exported Customer LTV Report CSV.', 'success');
  };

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
      'Taxable Value',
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
      const taxable = Math.max(
        0,
        Number(
          o.subtotal ??
            Number(o.total_amount || 0) -
              Number(o.cgst_amount || 0) -
              Number(o.sgst_amount || 0),
        ),
      );
      return [
        inv,
        o.order_number || o.id,
        o.created_at ? new Date(o.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '',
        o.sac_code || SAC_RESTAURANT_SERVICE,
        o.gstin || gstin,
        o.fssai || fssai,
        o.customer_name || 'Walk-in Guest',
        String(o.payment_method || 'cash').toUpperCase(),
        taxable.toFixed(2),
        Number(o.cgst_amount || 0).toFixed(2),
        Number(o.sgst_amount || 0).toFixed(2),
        Number(o.total_amount || 0).toFixed(2),
      ];
    });
    downloadCsv(`LIMRA_GST_Rule46_${fromDate}_to_${toDate}.csv`, header, rows);
    onToast('Exported Rule 46 GSTR-1 CSV (voided invoices excluded).', 'success');
  };

  const applyQuickRange = (daysAgo: number, singleDay = false) => {
    const start = getOffsetIstDate(daysAgo);
    setFromDate(start);
    setToDate(singleDay ? start : today);
  };

  return (
    <div className="space-y-4">
      {/* Header & Date Filter Bar */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Reports &amp; Rule 46 GST Analytics · SAC {SAC_RESTAURANT_SERVICE}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              GSTIN: {printerSettings.restaurant_gstin || printerSettings.gstin || 'Not set'} · FSSAI:{' '}
              {printerSettings.restaurant_fssai || printerSettings.fssai || 'Not set'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50/70 p-0.5 text-[11px] font-medium">
              <button
                type="button"
                onClick={() => applyQuickRange(0, true)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  fromDate === today && toDate === today
                    ? 'bg-white text-[#0c831f] font-semibold'
                    : 'text-slate-600'
                }`}
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => applyQuickRange(1, true)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  fromDate === getOffsetIstDate(1) && toDate === getOffsetIstDate(1)
                    ? 'bg-white text-[#0c831f] font-semibold'
                    : 'text-slate-600'
                }`}
              >
                Yesterday
              </button>
              <button
                type="button"
                onClick={() => applyQuickRange(6, false)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  fromDate === getOffsetIstDate(6) && toDate === today
                    ? 'bg-white text-[#0c831f] font-semibold'
                    : 'text-slate-600'
                }`}
              >
                7 Days
              </button>
              <button
                type="button"
                onClick={() => applyQuickRange(29, false)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  fromDate === getOffsetIstDate(29) && toDate === today
                    ? 'bg-white text-[#0c831f] font-semibold'
                    : 'text-slate-600'
                }`}
              >
                30 Days
              </button>
            </div>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium"
            />
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium"
            />
            <button
              type="button"
              onClick={() => void loadRange()}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              {loading ? 'Loading…' : 'Apply'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print
            </button>
          </div>
        </div>

        {/* 5-Tab Switcher (understated flat tabs) */}
        <div className="flex flex-wrap gap-1 pt-2 border-t border-slate-100 text-xs">
          {(
            [
              { key: 'items', label: 'Item Report', icon: Utensils },
              { key: 'sales', label: 'Sales Report', icon: TrendingUp },
              { key: 'gst', label: 'GST Report (SAC 996331)', icon: FileSpreadsheet },
              { key: 'customers', label: 'Customer Report', icon: UserCheck },
              { key: 'audit', label: 'Payment & Void Audit', icon: ShieldAlert },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setReportTab(t.key)}
                className={`px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  reportTab === t.key
                    ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: ITEM REPORT */}
      {reportTab === 'items' && (
        <div className="space-y-4">
          {loading ? (
            <KpiGridSkeleton count={4} />
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="bg-white border border-slate-200/80 rounded-xl p-5">
                <p className="text-[11px] font-bold uppercase text-slate-500">Unique Dishes Sold</p>
                <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                  {itemCategoryStats.allItems.length}
                </p>
              </div>
              <div className="bg-white border border-slate-200/80 rounded-xl p-5">
                <p className="text-[11px] font-bold uppercase text-slate-500">Total Qty Sold</p>
                <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                  {itemCategoryStats.totalQtySold}
                </p>
              </div>
              <div className="bg-white border border-slate-200/80 rounded-xl p-5">
                <p className="text-[11px] font-bold uppercase text-slate-500">Gross Item Sales</p>
                <p className="text-xl font-black text-[#0c831f] mt-1 tabular-nums">
                  {formatRupee(itemCategoryStats.totalItemRev)}
                </p>
              </div>
              <div className="bg-white border border-slate-200/80 rounded-xl p-5">
                <p className="text-[11px] font-bold uppercase text-slate-500">Est. 5% Item GST</p>
                <p className="text-xl font-black text-slate-900 mt-1 tabular-nums">
                  {formatRupee(itemCategoryStats.totalItemGst)}
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ReportChartCanvas
              title="Category Revenue Share (%)"
              subtitle="Across active non-voided orders"
              config={categoryChartConfig}
              heightPx={250}
            />
            <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                  Slow Movers (Bottom 10 Dishes)
                </h4>
                <span className="text-[11px] text-slate-500">Menu Optimization Review</span>
              </div>
              <div className="divide-y divide-slate-100 text-xs max-h-60 overflow-y-auto">
                {itemCategoryStats.slowMovers.map((it) => (
                  <div key={it.name} className="py-2 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900">{it.name}</span>
                      <span className="ml-2 text-[11px] text-slate-400">({it.category})</span>
                    </div>
                    <span className="font-bold tabular-nums text-slate-700">
                      {it.qty} sold · {formatRupee(it.grossSales)}
                    </span>
                  </div>
                ))}
                {itemCategoryStats.slowMovers.length === 0 && (
                  <p className="text-slate-400 py-4">No item sales in selected range.</p>
                )}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
              <div>
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                  Dish-Wise Item Report ({filteredItems.length} items)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Qty sold, avg unit price, gross revenue, 5% GST, and category share
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={itemSearch}
                    onChange={(e) => setItemSearch(e.target.value)}
                    placeholder="Search dish…"
                    className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
                  />
                </div>
                <select
                  value={itemCategoryFilter}
                  onChange={(e) => setItemCategoryFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold"
                >
                  <option value="all">All Categories</option>
                  {itemCategoryStats.categories.map((c) => (
                    <option key={c.category} value={c.category}>
                      {c.category}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={exportItemReportCsv}
                  className="px-3.5 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Item CSV
                </button>
              </div>
            </div>
            <div className="overflow-x-auto max-h-[460px]">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 font-bold">#</th>
                    <th className="px-4 py-2.5 font-bold">Dish Name</th>
                    <th className="px-4 py-2.5 font-bold">Category</th>
                    <th className="px-4 py-2.5 font-bold text-right">Qty</th>
                    <th className="px-4 py-2.5 font-bold text-right">Avg Unit</th>
                    <th className="px-4 py-2.5 font-bold text-right">Gross Sales</th>
                    <th className="px-4 py-2.5 font-bold text-right">5% GST</th>
                    <th className="px-4 py-2.5 font-bold text-right">Share %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredItems.map((it, idx) => (
                    <tr key={it.name} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2 font-bold text-slate-400">{idx + 1}</td>
                      <td className="px-4 py-2 font-extrabold text-slate-900">{it.name}</td>
                      <td className="px-4 py-2 text-slate-600 capitalize">{it.category}</td>
                      <td className="px-4 py-2 text-right font-bold tabular-nums text-slate-900">
                        {it.qty}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-slate-600">
                        {formatRupee(it.avgUnitPrice)}
                      </td>
                      <td className="px-4 py-2 text-right font-black tabular-nums text-slate-900">
                        {formatRupee(it.grossSales)}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-slate-600">
                        {formatRupee(it.gst5)}
                      </td>
                      <td className="px-4 py-2 text-right font-bold tabular-nums text-[#0c831f]">
                        {it.sharePct.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                  {filteredItems.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No sold items match your filter in this date range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SALES REPORT */}
      {reportTab === 'sales' && (
        <div className="space-y-4">
          {loading ? (
            <>
              <KpiGridSkeleton count={5} columnsClassName="grid-cols-2 sm:grid-cols-5" />
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <ChartSkeleton />
                <ChartSkeleton />
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="bg-white border border-slate-200/80 rounded-xl p-4">
                  <p className="text-[11px] font-bold uppercase text-slate-500">Paid Orders</p>
                  <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                    {paidOrders.length}
                  </p>
                </div>
                <div className="bg-white border border-slate-200/80 rounded-xl p-4">
                  <p className="text-[11px] font-bold uppercase text-slate-500">Gross Revenue</p>
                  <p className="text-xl font-black text-[#0c831f] mt-1 tabular-nums">
                    {formatRupee(salesSummary.total)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200/80 rounded-xl p-4">
                  <p className="text-[11px] font-bold uppercase text-slate-500">Avg Order (AOV)</p>
                  <p className="text-xl font-black text-slate-900 mt-1 tabular-nums">
                    {formatRupee(salesSummary.aov)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200/80 rounded-xl p-4">
                  <p className="text-[11px] font-bold uppercase text-slate-500">Cash Revenue</p>
                  <p className="text-xl font-black text-[#0c831f] mt-1 tabular-nums">
                    {formatRupee(salesSummary.paymentModes.cash)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200/80 rounded-xl p-4">
                  <p className="text-[11px] font-bold uppercase text-slate-500">UPI / Online</p>
                  <p className="text-xl font-black text-blue-700 mt-1 tabular-nums">
                    {formatRupee(salesSummary.paymentModes.upi)}
                  </p>
                </div>
              </div>

              {salesSummary.dailySeries.length > 1 && (
                <ReportChartCanvas
                  title="Daily Revenue Trend (IST)"
                  subtitle={`${fromDate} to ${toDate}`}
                  config={dailyChartConfig}
                  heightPx={220}
                />
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <ReportChartCanvas
                  title="Payment Mode Split"
                  subtitle="Paid invoices by Cash, UPI, Card & Mixed"
                  config={paymentChartConfig}
                />
                <ReportChartCanvas
                  title="Order Channel Revenue Split"
                  subtitle="POS Counter vs Table QR vs Delivery vs Pickup / Web"
                  config={sourceChartConfig}
                />
              </div>
              <ReportChartCanvas
                title="Hourly IST Sales Distribution"
                subtitle="Asia/Kolkata (UTC+5:30) peak order hours"
                config={hourlyChartConfig}
                heightPx={220}
              />
            </>
          )}
        </div>
      )}

      {/* TAB 3: GST REPORT (SAC 996331) */}
      {reportTab === 'gst' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
              Indian GST Rule 46 Register · SAC {SAC_RESTAURANT_SERVICE} (5% = 2.5% CGST + 2.5% SGST)
            </h4>
            <button
              type="button"
              onClick={exportRule46Csv}
              className="px-3.5 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export GSTR-1 Rule 46 CSV
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">GSTR-1 Valid Invoices</p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">{paidOrders.length}</p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">CGST (2.5%)</p>
              <p className="text-xl font-black text-slate-900 mt-1 tabular-nums">
                {formatRupee(salesSummary.cgst)}
              </p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">SGST (2.5%)</p>
              <p className="text-xl font-black text-slate-900 mt-1 tabular-nums">
                {formatRupee(salesSummary.sgst)}
              </p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Total GST (5%)</p>
              <p className="text-xl font-black text-[#0c831f] mt-1 tabular-nums">
                {formatRupee(salesSummary.cgst + salesSummary.sgst)}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
            <div className="overflow-x-auto max-h-[460px]">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 font-bold">FY Invoice</th>
                    <th className="px-4 py-2.5 font-bold">SAC</th>
                    <th className="px-4 py-2.5 font-bold">Guest</th>
                    <th className="px-4 py-2.5 font-bold">Mode</th>
                    <th className="px-4 py-2.5 font-bold text-right">Taxable</th>
                    <th className="px-4 py-2.5 font-bold text-right">CGST 2.5%</th>
                    <th className="px-4 py-2.5 font-bold text-right">SGST 2.5%</th>
                    <th className="px-4 py-2.5 font-bold text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paidOrders.map((o, idx) => {
                    const taxable = Math.max(
                      0,
                      Number(
                        o.subtotal ??
                          Number(o.total_amount || 0) -
                            Number(o.cgst_amount || 0) -
                            Number(o.sgst_amount || 0),
                      ),
                    );
                    return (
                      <tr key={o.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2 font-mono font-bold text-slate-900">
                          {o.invoice_number ||
                            formatFyInvoiceNumber(
                              idx + 1,
                              o.settled_at || o.created_at || new Date(),
                            )}
                        </td>
                        <td className="px-4 py-2 text-slate-600">{o.sac_code || SAC_RESTAURANT_SERVICE}</td>
                        <td className="px-4 py-2 text-slate-900">{o.customer_name || 'Walk-in Guest'}</td>
                        <td className="px-4 py-2 uppercase font-bold text-slate-700">
                          {o.payment_method || 'cash'}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                          {formatRupee(taxable)}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                          {formatRupee(o.cgst_amount || 0)}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                          {formatRupee(o.sgst_amount || 0)}
                        </td>
                        <td className="px-4 py-2 text-right font-black tabular-nums text-slate-900">
                          {formatRupee(o.total_amount || 0)}
                        </td>
                      </tr>
                    );
                  })}
                  {paidOrders.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No non-voided paid GST invoices in this date range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: CUSTOMER REPORT (REPEAT BUYERS, LTV, TOP SPENDERS) */}
      {reportTab === 'customers' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Unique Buyers</p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {customerReportStats.rows.length}
              </p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Repeat Buyers (2+)</p>
              <p className="text-2xl font-black text-[#0c831f] mt-1 tabular-nums">
                {customerReportStats.repeatCount}
              </p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Repeat Rate</p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {customerReportStats.repeatRatePct}%
              </p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Avg Customer LTV</p>
              <p className="text-xl font-black text-[#0c831f] mt-1 tabular-nums">
                {formatRupee(customerReportStats.avgLtv)}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
              <div>
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                  Top Spenders &amp; Customer LTV Leaderboard ({filteredCustomerReport.length})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Ranked by total non-voided spend in selected range
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <input
                  type="text"
                  value={custSearch}
                  onChange={(e) => setCustSearch(e.target.value)}
                  placeholder="Search guest or phone…"
                  className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
                />
                <button
                  type="button"
                  onClick={exportCustomerLtvCsv}
                  className="px-3.5 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export LTV CSV
                </button>
              </div>
            </div>
            <div className="overflow-x-auto max-h-[460px]">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 font-bold">#</th>
                    <th className="px-4 py-2.5 font-bold">Customer</th>
                    <th className="px-4 py-2.5 font-bold">Phone</th>
                    <th className="px-4 py-2.5 font-bold">Tier</th>
                    <th className="px-4 py-2.5 font-bold text-right">Orders</th>
                    <th className="px-4 py-2.5 font-bold text-right">Avg Ticket</th>
                    <th className="px-4 py-2.5 font-bold text-right">Total LTV</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredCustomerReport.map((c, idx) => (
                    <tr key={c.key} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-bold text-slate-400">{idx + 1}</td>
                      <td className="px-4 py-2.5 font-extrabold text-slate-900">{c.name}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{c.phone}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            c.isRepeat
                              ? 'bg-[#f0fdf4] text-[#0c831f] border border-emerald-200'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {c.isRepeat ? 'Repeat VIP' : 'Single Visit'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-bold tabular-nums text-slate-900">
                        {c.orderCount}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                        {formatRupee(c.aov)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-black tabular-nums text-[#0c831f]">
                        {formatRupee(c.totalSpend)}
                      </td>
                    </tr>
                  ))}
                  {filteredCustomerReport.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No customer order records in selected range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: PAYMENT & VOID AUDIT */}
      {reportTab === 'audit' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Total Discounts Given</p>
              <p className="text-2xl font-black text-amber-700 mt-1 tabular-nums">
                {formatRupee(auditData.totalDiscountAmt)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {auditData.discounted.length} discounted order(s)
              </p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Voided / Cancelled</p>
              <p className="text-2xl font-black text-red-600 mt-1 tabular-nums">
                {auditData.voided.length}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Excluded from Rule 46 GSTR-1</p>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-xl p-5">
              <p className="text-[11px] font-bold uppercase text-slate-500">Unsettled Rider COD</p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {formatRupee(auditData.riderCodAudit.reduce((s, r) => s + r.unsettledCash, 0))}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Cash-only handover pending</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                Voided &amp; Cancelled Orders Audit ({auditData.voided.length})
              </h4>
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 text-xs">
                {auditData.voided.map((o) => (
                  <div key={o.id} className="py-2 flex items-start justify-between gap-2">
                    <div>
                      <span className="font-black text-slate-900">
                        #{o.order_number || o.id.slice(0, 6)}
                      </span>
                      <span className="ml-2 text-slate-500">{o.customer_name || 'Guest'}</span>
                      <p className="text-[11px] text-red-700 truncate max-w-xs">{o.notes || 'Voided'}</p>
                    </div>
                    <span className="font-black tabular-nums text-slate-900">
                      {formatRupee(o.total_amount || 0)}
                    </span>
                  </div>
                ))}
                {auditData.voided.length === 0 && (
                  <p className="text-slate-400 py-4">Zero voided/cancelled orders in range.</p>
                )}
              </div>
            </div>

            <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                Rider Cash COD Audit (Settled vs Unsettled)
              </h4>
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 text-xs">
                {auditData.riderCodAudit.map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <p className="font-extrabold text-slate-900">{r.name}</p>
                      <p className="text-[11px] text-slate-500">{r.count} cash COD deliveries</p>
                    </div>
                    <div className="text-right">
                      <p className="font-black text-amber-700">
                        Unsettled: {formatRupee(r.unsettledCash)}
                      </p>
                      <p className="text-[11px] text-[#0c831f] font-semibold">
                        Settled: {formatRupee(r.settledCash)}
                      </p>
                    </div>
                  </div>
                ))}
                {auditData.riderCodAudit.length === 0 && (
                  <p className="text-slate-400 py-4">No cash COD rider collections logged.</p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AdminInlineStockSection({
  activeTab,
  onTabChange,
  onToast,
}: {
  activeTab?: AdminStockTabKey;
  onTabChange?: (tab: AdminStockTabKey) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}): React.ReactElement {
  const [internalTab, setInternalTab] = useState<AdminStockTabKey>(activeTab || 'ledger');
  const stockTab = activeTab ?? internalTab;
  const setStockTab = useCallback(
    (next: AdminStockTabKey) => {
      setInternalTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );

  useEffect(() => {
    if (activeTab) setInternalTab(activeTab);
  }, [activeTab]);

  const [data, setData] = useState<AdminStockResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [onlyLowStock, setOnlyLowStock] = useState(false);

  // Stock IN form
  const [inSku, setInSku] = useState('');
  const [inQty, setInQty] = useState('1');
  const [inCostPrice, setInCostPrice] = useState('');
  const [inSupplier, setInSupplier] = useState('');
  const [inNotes, setInNotes] = useState('');

  // Stock OUT / Adjustment form
  const [outMode, setOutMode] = useState<'OUT' | 'ADJUSTMENT'>('OUT');
  const [outSku, setOutSku] = useState('');
  const [outQty, setOutQty] = useState('1');
  const [outReason, setOutReason] = useState('Kitchen Issue');
  const [outNotes, setOutNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);

  const loadStock = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiGet<AdminStockResponse>('/api/stock');
      setData(res);
      const firstSku = res.rows?.[0]?.sku || '';
      if (!inSku && firstSku) setInSku(firstSku);
      if (!outSku && firstSku) setOutSku(firstSku);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load Godown Stock.', 'error');
    } finally {
      setLoading(false);
    }
  }, [inSku, outSku, onToast]);

  useEffect(() => {
    void loadStock();
  }, [loadStock]);

  const handleStockInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inSku || submitting) return;
    setSubmitting(true);
    try {
      await apiPost('/api/stock', {
        type: 'IN',
        sku: inSku,
        qty: Number(inQty) || 1,
        ...(inCostPrice ? { costPrice: Number(inCostPrice) } : {}),
        ...(inSupplier.trim() ? { supplier: inSupplier.trim() } : {}),
        notes: inNotes.trim() || 'Admin Stock IN Purchase',
      });
      onToast(`Recorded Stock IN (+${inQty}) for ${inSku}`, 'success');
      setInQty('1');
      setInNotes('');
      await loadStock();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Stock IN failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStockOutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!outSku || submitting) return;
    setSubmitting(true);
    try {
      await apiPost('/api/stock', {
        type: outMode,
        sku: outSku,
        qty: Number(outQty) || 1,
        notes: `${outReason}${outNotes.trim() ? ` — ${outNotes.trim()}` : ''}`,
      });
      onToast(`Recorded ${outMode} (−${outQty}) for ${outSku}`, 'success');
      setOutQty('1');
      setOutNotes('');
      await loadStock();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Stock OUT failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const lowStockRows = useMemo(
    () =>
      (data?.rows || []).filter(
        (r) => String(r.status || '').toUpperCase() !== 'OK' || r.closeQty <= r.min,
      ),
    [data],
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.rows || []).filter((r) => {
      if (onlyLowStock && String(r.status || '').toUpperCase() === 'OK' && r.closeQty > r.min) {
        return false;
      }
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q)
      );
    });
  }, [data, search, onlyLowStock]);

  const stockValuationByCategory = useMemo(() => {
    const map = new Map<string, { costVal: number; retailVal: number }>();
    for (const r of data?.rows || []) {
      const cat = r.category || 'General';
      const cur = map.get(cat) || { costVal: 0, retailVal: 0 };
      cur.costVal += Number(r.closeValue || 0);
      cur.retailVal += Number(r.retailValue || r.closeValue || 0);
      map.set(cat, cur);
    }
    return Array.from(map.entries()).map(([category, v]) => ({ category, ...v }));
  }, [data]);

  const stockChartConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'bar',
      data: {
        labels: stockValuationByCategory.map((c) => c.category),
        datasets: [
          {
            label: 'Cost Value (₹)',
            data: stockValuationByCategory.map((c) => Math.round(c.costVal)),
            backgroundColor: '#0f172a',
            borderRadius: 4,
          },
          {
            label: 'Retail Value (₹)',
            data: stockValuationByCategory.map((c) => Math.round(c.retailVal)),
            backgroundColor: '#0c831f',
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
      },
    }),
    [stockValuationByCategory],
  );

  const exportStockCsv = () => {
    const header = [
      'SKU',
      'Item Name',
      'Category',
      'Closing Qty',
      'Unit',
      'Min Par',
      'Unit Rate',
      'Closing Cost Value',
      'Status',
    ];
    const rows = (data?.rows || []).map((r) => [
      r.sku,
      r.name,
      r.category,
      r.closeQty,
      r.unit,
      r.min,
      r.rate ?? '',
      r.closeValue ?? '',
      r.status,
    ]);
    downloadCsv(`LIMRA_Stock_Ledger_${getTodayIst()}.csv`, header, rows);
    onToast('Exported Godown Stock Valuation & Balance CSV.', 'success');
  };

  return (
    <div className="space-y-4">
      {/* Header & KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white border border-slate-200/80 rounded-xl p-5">
          <p className="text-[11px] font-bold uppercase text-slate-500">Tracked SKUs</p>
          <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
            {data?.valuation?.totalItems ?? data?.rows?.length ?? 0}
          </p>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-xl p-5">
          <p className="text-[11px] font-bold uppercase text-slate-500">FIFO Cost Value</p>
          <p className="text-xl font-black text-[#0c831f] mt-1 tabular-nums">
            {data?.valuation?.totalCostValue != null
              ? formatRupee(data.valuation.totalCostValue)
              : 'Masked'}
          </p>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-xl p-5">
          <p className="text-[11px] font-bold uppercase text-slate-500">Retail Value</p>
          <p className="text-xl font-black text-slate-900 mt-1 tabular-nums">
            {data?.valuation?.totalRetailValue != null
              ? formatRupee(data.valuation.totalRetailValue)
              : 'Masked'}
          </p>
        </div>
        <div className="bg-white border border-slate-200/80 rounded-xl p-5">
          <p className="text-[11px] font-bold uppercase text-slate-500">Low-Stock Alerts</p>
          <p
            className={`text-2xl font-black mt-1 tabular-nums ${
              (data?.lowStockCount ?? lowStockRows.length) > 0 ? 'text-red-600' : 'text-[#0c831f]'
            }`}
          >
            {data?.lowStockCount ?? lowStockRows.length}
          </p>
        </div>
      </div>

      {/* Stock Sub-Tabs (understated flat tabs synced with Left Sidebar) */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap gap-1 text-xs">
          {(
            [
              { key: 'ledger', label: 'Balance & FIFO Ledger', icon: Package },
              { key: 'in', label: 'Stock IN (+ Purchase)', icon: ArrowDownCircle },
              { key: 'out', label: 'Stock OUT (− Issue/Waste)', icon: ArrowUpCircle },
              {
                key: 'valuation',
                label: `Low-Stock & Valuation (${lowStockRows.length})`,
                icon: BarChart3,
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStockTab(tab.key)}
                className={`px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  stockTab === tab.key
                    ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportStockCsv}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void loadStock()}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* TAB 1: BALANCE & WEEKLY FIFO LEDGER */}
      {stockTab === 'ledger' && (
        <div className="space-y-3">
          {loading && !data ? (
            <TableSkeleton rows={6} columns={7} />
          ) : (
            <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
              <div className="p-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search SKU, item name or category…"
                    className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#0c831f]"
                  />
                </div>
                <label className="inline-flex items-center gap-1.5 font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyLowStock}
                    onChange={(e) => setOnlyLowStock(e.target.checked)}
                    className="accent-[#0c831f]"
                  />
                  Show Low-Stock Only ({lowStockRows.length})
                </label>
              </div>
              <div className="overflow-x-auto max-h-[520px]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                    <tr>
                      <th className="px-4 py-2.5 font-bold">Item / SKU</th>
                      <th className="px-4 py-2.5 font-bold">Category</th>
                      <th className="px-4 py-2.5 font-bold text-right">Closing Qty</th>
                      <th className="px-4 py-2.5 font-bold text-right">Min Par</th>
                      <th className="px-4 py-2.5 font-bold text-right">FIFO Rate</th>
                      <th className="px-4 py-2.5 font-bold text-right">Value</th>
                      <th className="px-4 py-2.5 font-bold">Status</th>
                      <th className="px-4 py-2.5 font-bold text-right">Quick Move</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRows.map((r) => {
                      const isLow =
                        String(r.status || '').toUpperCase() !== 'OK' || r.closeQty <= r.min;
                      return (
                        <tr key={r.key || r.sku} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5">
                            <div className="font-bold text-slate-900">{r.name}</div>
                            <div className="text-[10px] font-mono text-slate-400">{r.sku}</div>
                          </td>
                          <td className="px-4 py-2.5 text-slate-600">{r.category}</td>
                          <td className="px-4 py-2.5 text-right font-extrabold tabular-nums text-slate-900">
                            {fmtQty(r.closeQty)} {r.unit}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">
                            {fmtQty(r.min)} {r.unit}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums text-slate-700">
                            {r.rate != null ? formatRupee(r.rate) : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold tabular-nums text-slate-900">
                            {r.closeValue != null ? formatRupee(r.closeValue) : '—'}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                !isLow
                                  ? 'bg-[#f0fdf4] text-[#0c831f] border border-emerald-200'
                                  : 'bg-red-50 text-red-700 border border-red-200'
                              }`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => {
                                setInSku(r.sku);
                                setStockTab('in');
                              }}
                              className="px-2 py-1 rounded-lg bg-[#f0fdf4] border border-emerald-200 text-[#0c831f] font-bold text-[11px] cursor-pointer"
                            >
                              + IN
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOutSku(r.sku);
                                setStockTab('out');
                              }}
                              className="px-2 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 font-bold text-[11px] cursor-pointer"
                            >
                              − OUT
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredRows.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                          No stock items match your filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: STOCK IN (+ PURCHASE) */}
      {stockTab === 'in' && (
        <div className="space-y-4">
          <form
            onSubmit={handleStockInSubmit}
            className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs"
          >
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                <ArrowDownCircle className="w-4 h-4 text-[#0c831f]" />
                Record Stock IN (+ Purchase / Godown Receipt)
              </h3>
              <p className="text-slate-500">
                Adds a new FIFO cost lot into `/api/stock` and recalculates closing valuation immediately.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Select Item / SKU</label>
                <select
                  value={inSku}
                  onChange={(e) => setInSku(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold focus:outline-none focus:border-[#0c831f]"
                >
                  {(data?.rows || []).map((r) => (
                    <option key={r.sku} value={r.sku}>
                      {r.name} ({r.sku} · Bal: {fmtQty(r.closeQty)} {r.unit})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Purchase Qty</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={inQty}
                  onChange={(e) => setInQty(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Unit Purchase Cost (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={inCostPrice}
                  onChange={(e) => setInCostPrice(e.target.value)}
                  placeholder="Optional"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Supplier / Vendor Name</label>
                <input
                  type="text"
                  value={inSupplier}
                  onChange={(e) => setInSupplier(e.target.value)}
                  placeholder="e.g. Egra Wholesale Agro Traders"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Invoice / Batch Note</label>
                <input
                  type="text"
                  value={inNotes}
                  onChange={(e) => setInNotes(e.target.value)}
                  placeholder="Bill #, batch expiry, or receiving note"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || !inSku}
                className="px-5 py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] disabled:opacity-50 text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <PlusCircle className="w-4 h-4" />
                {submitting ? 'Recording…' : 'Record Stock IN (+)'}
              </button>
            </div>
          </form>

          <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                Recent Stock IN Entries ({data?.ins?.length ?? 0})
              </h4>
            </div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                  <tr>
                    <th className="px-4 py-2 font-bold">Date</th>
                    <th className="px-4 py-2 font-bold">SKU / Item</th>
                    <th className="px-4 py-2 font-bold text-right">Qty IN</th>
                    <th className="px-4 py-2 font-bold text-right">Unit Cost</th>
                    <th className="px-4 py-2 font-bold">Supplier / Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.ins || []).slice(0, 30).map((row, i) => (
                    <tr key={String(row['id'] || i)}>
                      <td className="px-4 py-2 font-mono text-slate-500">
                        {String(row['date'] || row['created_at'] || '').slice(0, 10) || '—'}
                      </td>
                      <td className="px-4 py-2 font-bold text-slate-900">
                        {String(row['item_name'] || row['sku'] || 'Item')}
                      </td>
                      <td className="px-4 py-2 text-right font-black text-[#0c831f] tabular-nums">
                        +{fmtQty(Number(row['qty'] ?? row['quantity'] ?? 0))}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-slate-700">
                        {row['cost_price'] != null || row['rate'] != null
                          ? formatRupee(Number(row['cost_price'] ?? row['rate'] ?? 0))
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-slate-600">
                        {String(row['supplier'] || row['notes'] || '—')}
                      </td>
                    </tr>
                  ))}
                  {(data?.ins || []).length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        No recent Stock IN purchase logs.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: STOCK OUT (− ISSUE / WASTE) */}
      {stockTab === 'out' && (
        <div className="space-y-4">
          <form
            onSubmit={handleStockOutSubmit}
            className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs"
          >
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                <ArrowUpCircle className="w-4 h-4 text-red-600" />
                Record Stock OUT (− Kitchen Issue / Waste / Adjustment)
              </h3>
              <p className="text-slate-500">
                Deducts from oldest FIFO batch automatically and logs full audit trail.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block font-bold text-slate-600 mb-1">Movement Type</label>
                <select
                  value={outMode}
                  onChange={(e) => setOutMode(e.target.value as 'OUT' | 'ADJUSTMENT')}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value="OUT">OUT (− Issue / Waste)</option>
                  <option value="ADJUSTMENT">ADJUSTMENT (Audit)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Select Item / SKU</label>
                <select
                  value={outSku}
                  onChange={(e) => setOutSku(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  {(data?.rows || []).map((r) => (
                    <option key={r.sku} value={r.sku}>
                      {r.name} ({r.sku} · Avail: {fmtQty(r.closeQty)} {r.unit})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Qty OUT</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={outQty}
                  onChange={(e) => setOutQty(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Reason Category</label>
                <select
                  value={outReason}
                  onChange={(e) => setOutReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value="Kitchen Issue">Kitchen Issue (Daily Prep)</option>
                  <option value="Waste / Spoilage">Waste / Spoilage</option>
                  <option value="Staff Meal">Staff Meal</option>
                  <option value="Stocktake Variance">Stocktake Audit Variance</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Notes</label>
                <input
                  type="text"
                  value={outNotes}
                  onChange={(e) => setOutNotes(e.target.value)}
                  placeholder="Optional remark or chef signature"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || !outSku}
                className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowUpCircle className="w-4 h-4" />
                {submitting ? 'Recording…' : `Record ${outMode}`}
              </button>
            </div>
          </form>

          <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                Recent Stock OUT Entries ({data?.outs?.length ?? 0})
              </h4>
            </div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                  <tr>
                    <th className="px-4 py-2 font-bold">Date</th>
                    <th className="px-4 py-2 font-bold">SKU / Item</th>
                    <th className="px-4 py-2 font-bold text-right">Qty OUT</th>
                    <th className="px-4 py-2 font-bold">Reason / Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.outs || []).slice(0, 30).map((row, i) => (
                    <tr key={String(row['id'] || i)}>
                      <td className="px-4 py-2 font-mono text-slate-500">
                        {String(row['date'] || row['created_at'] || '').slice(0, 10) || '—'}
                      </td>
                      <td className="px-4 py-2 font-bold text-slate-900">
                        {String(row['item_name'] || row['sku'] || 'Item')}
                      </td>
                      <td className="px-4 py-2 text-right font-black text-red-600 tabular-nums">
                        −{fmtQty(Number(row['qty'] ?? row['quantity'] ?? 0))}
                      </td>
                      <td className="px-4 py-2 text-slate-600">
                        {String(row['notes'] || row['reason'] || '—')}
                      </td>
                    </tr>
                  ))}
                  {(data?.outs || []).length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                        No recent Stock OUT logs.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: LOW-STOCK & FIFO VALUATION */}
      {stockTab === 'valuation' && (
        <div className="space-y-4">
          <ReportChartCanvas
            title="Category Inventory Cost vs Retail Valuation"
            subtitle="Live FIFO godown valuation by stock category"
            config={stockChartConfig}
            heightPx={240}
          />

          <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                Low-Stock Reorder Alerts ({lowStockRows.length})
              </h4>
              <button
                type="button"
                onClick={exportStockCsv}
                className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export Valuation CSV
              </button>
            </div>
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase sticky top-0">
                  <tr>
                    <th className="px-4 py-2.5 font-bold">SKU / Item</th>
                    <th className="px-4 py-2.5 font-bold text-right">Closing</th>
                    <th className="px-4 py-2.5 font-bold text-right">Min Par</th>
                    <th className="px-4 py-2.5 font-bold text-right">Closing Value</th>
                    <th className="px-4 py-2.5 font-bold">Status</th>
                    <th className="px-4 py-2.5 font-bold text-right">Restock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lowStockRows.map((r) => (
                    <tr key={r.key || r.sku} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-bold text-slate-900">
                        {r.name} <span className="text-slate-400 font-mono">({r.sku})</span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-bold tabular-nums text-red-600">
                        {fmtQty(r.closeQty)} {r.unit}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                        {fmtQty(r.min)} {r.unit}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-700">
                        {r.closeValue != null ? formatRupee(r.closeValue) : '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-700 text-[10px] font-bold">
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setInSku(r.sku);
                            setStockTab('in');
                          }}
                          className="px-2.5 py-1 rounded-lg bg-[#0c831f] text-white font-bold text-[11px] cursor-pointer"
                        >
                          + Stock IN
                        </button>
                      </td>
                    </tr>
                  ))}
                  {lowStockRows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                        All godown stock levels are healthy and above minimum par.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
