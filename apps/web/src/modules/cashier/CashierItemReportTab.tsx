import React, { useMemo, useState } from 'react';
import {
  CGST_RATE_PCT,
  formatRupee,
  SAC_RESTAURANT_SERVICE,
  SGST_RATE_PCT,
} from '@limra/shared';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ClipboardList,
  Download,
  Flame,
  Lock,
  Printer,
  Search,
  ShoppingBag,
  TrendingUp,
} from 'lucide-react';
import type { OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';
import {
  dispatchPrintJob,
  triggerReceiptPreviewPopup,
} from '../../core/print-bridge.js';
import type { MenuCatalogItem } from './types.js';

export interface CashierItemReportTabProps {
  orders: OrderRecord[];
  menu: MenuCatalogItem[];
  printerSettings: PrinterSettingsRecord;
  cashierName: string;
  role: string;
  toggles: Record<string, boolean | number>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

type DateRangeFilter = 'today' | 'yesterday' | 'last7' | 'all';
type SortColumn = 'name' | 'category' | 'qty' | 'avgPrice' | 'revenue' | 'sharePct';
type SortDirection = 'asc' | 'desc';

interface ItemReportRow {
  key: string;
  name: string;
  category: string;
  qty: number;
  revenue: number;
  gstAmount: number;
  avgPrice: number;
  sharePct: number;
}

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

function toIstDateKey(dateInput: Date | string | number): string {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftIstDateKey(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map((v) => parseInt(v, 10));
  if (!y || !m || !d) return yyyyMmDd;
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeCsvCell(val: unknown): string {
  const raw = String(val ?? '');
  if (/[",\n\r]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function padRight(str: string, len: number): string {
  return str.length >= len ? str.slice(0, len) : str + ' '.repeat(len - str.length);
}

function padLeft(str: string, len: number): string {
  return str.length >= len ? str.slice(0, len) : ' '.repeat(len - str.length) + str;
}

function twoCol(left: string, right: string, width: number): string {
  const gap = width - left.length - right.length;
  if (gap > 0) return left + ' '.repeat(gap) + right;
  return `${left.slice(0, Math.max(0, width - right.length - 1))} ${right}`;
}

const DATE_RANGE_LABELS: Readonly<Record<DateRangeFilter, string>> = {
  today: 'Today',
  yesterday: 'Yesterday',
  last7: 'Last 7 Days',
  all: 'All Loaded',
};

export function CashierItemReportTab({
  orders,
  menu,
  printerSettings,
  cashierName,
  role,
  toggles,
  onToast,
}: CashierItemReportTabProps): React.ReactElement {
  const [dateRange, setDateRange] = useState<DateRangeFilter>('today');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [sortCol, setSortCol] = useState<SortColumn>('qty');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [printing, setPrinting] = useState(false);

  const isPrivileged = ['owner', 'admin', 'manager'].includes(role);
  const showTotalSales = isPrivileged || toggles['cashier.show_total_sales'] !== false;
  const cgstRate = Number(printerSettings.cgst_rate ?? CGST_RATE_PCT);
  const sgstRate = Number(printerSettings.sgst_rate ?? SGST_RATE_PCT);
  const totalGstRatePct = cgstRate + sgstRate;

  const menuLookup = useMemo(() => {
    const byId = new Map<number, string>();
    const byName = new Map<string, string>();
    for (const item of menu) {
      const cat = item.category || 'General';
      if (item.id) byId.set(Number(item.id), cat);
      if (item.name) byName.set(item.name.trim().toLowerCase(), cat);
    }
    return { byId, byName };
  }, [menu]);

  const filteredOrders = useMemo(() => {
    const todayKey = toIstDateKey(new Date());
    const yesterdayKey = shiftIstDateKey(todayKey, -1);
    const sevenDaysAgoKey = shiftIstDateKey(todayKey, -6);

    return orders.filter((o) => {
      const st = String(o.status || '').toLowerCase();
      if (st === 'cancelled' || st === 'void' || st === 'rejected') return false;
      if (dateRange === 'all') return true;
      const orderDay = toIstDateKey(o.created_at || o.updated_at || '');
      if (!orderDay) return false;
      if (dateRange === 'today') return orderDay === todayKey;
      if (dateRange === 'yesterday') return orderDay === yesterdayKey;
      return orderDay >= sevenDaysAgoKey && orderDay <= todayKey;
    });
  }, [orders, dateRange]);

  const aggregated = useMemo(() => {
    const map = new Map<
      string,
      { name: string; category: string; qty: number; revenue: number; gstAmount: number }
    >();

    for (const ord of filteredOrders) {
      for (const it of ord.items || []) {
        const rawName = String(it.item_name || it.name || 'Unnamed Dish').trim();
        const normName = rawName.toLowerCase();
        const cat =
          (it.menu_item_id != null ? menuLookup.byId.get(Number(it.menu_item_id)) : undefined) ||
          menuLookup.byName.get(normName) ||
          'General';

        const qty = Number(it.quantity ?? it.qty ?? 1);
        const unitPrice = Number(it.unit_price ?? it.price ?? 0);
        const lineRev = Number(it.line_total ?? qty * unitPrice);
        const gstApplicable = it.gst_applicable !== false;
        const lineGst = gstApplicable ? (lineRev * totalGstRatePct) / 100 : 0;

        const key = `${normName}::${cat.toLowerCase()}`;
        const prev = map.get(key) || {
          name: rawName,
          category: cat,
          qty: 0,
          revenue: 0,
          gstAmount: 0,
        };
        prev.qty += qty;
        prev.revenue += lineRev;
        prev.gstAmount += lineGst;
        map.set(key, prev);
      }
    }

    const totalRevAll = Array.from(map.values()).reduce((sum, r) => sum + r.revenue, 0);
    const rows: ItemReportRow[] = Array.from(map.entries()).map(([key, r]) => ({
      key,
      name: r.name,
      category: r.category,
      qty: r.qty,
      revenue: Math.round(r.revenue * 100) / 100,
      gstAmount: Math.round(r.gstAmount * 100) / 100,
      avgPrice: r.qty > 0 ? Math.round((r.revenue / r.qty) * 100) / 100 : 0,
      sharePct: totalRevAll > 0 ? Math.round((r.revenue / totalRevAll) * 1000) / 10 : 0,
    }));

    return { rows, totalRevAll };
  }, [filteredOrders, menuLookup, totalGstRatePct]);

  const categories = useMemo(() => {
    const set = new Set<string>(['ALL']);
    for (const r of aggregated.rows) {
      set.add(r.category);
    }
    return Array.from(set);
  }, [aggregated.rows]);

  const visibleRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = aggregated.rows.filter((r) => {
      if (selectedCategory !== 'ALL' && r.category !== selectedCategory) return false;
      if (!q) return true;
      return r.name.toLowerCase().includes(q) || r.category.toLowerCase().includes(q);
    });

    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortCol) {
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'category':
          cmp = a.category.localeCompare(b.category);
          break;
        case 'qty':
          cmp = a.qty - b.qty;
          break;
        case 'avgPrice':
          cmp = a.avgPrice - b.avgPrice;
          break;
        case 'revenue':
          cmp = a.revenue - b.revenue;
          break;
        case 'sharePct':
          cmp = a.sharePct - b.sharePct;
          break;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return sorted;
  }, [aggregated.rows, selectedCategory, searchQuery, sortCol, sortDir]);

  const kpis = useMemo(() => {
    const totalQty = visibleRows.reduce((s, r) => s + r.qty, 0);
    const grossRevenue = visibleRows.reduce((s, r) => s + r.revenue, 0);
    const totalGst = visibleRows.reduce((s, r) => s + r.gstAmount, 0);
    const topMover =
      visibleRows.length > 0
        ? [...visibleRows].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)[0]
        : null;
    return {
      totalQty,
      uniqueDishes: visibleRows.length,
      grossRevenue: Math.round(grossRevenue * 100) / 100,
      totalGst: Math.round(totalGst * 100) / 100,
      cgstAmt: Math.round((totalGst / 2) * 100) / 100,
      sgstAmt: Math.round((totalGst / 2) * 100) / 100,
      topMover,
    };
  }, [visibleRows]);

  const toggleSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortCol(col);
      setSortDir(col === 'name' || col === 'category' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (col: SortColumn) => {
    if (sortCol !== col) return <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-[#0c831f]" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-[#0c831f]" />
    );
  };

  const handleExportCsv = () => {
    if (visibleRows.length === 0) {
      onToast('No item rows available to export.', 'info');
      return;
    }
    const headers = showTotalSales
      ? ['Dish Name', 'Category', 'Qty Sold', 'Avg Unit Price (INR)', 'Gross Revenue (INR)', `GST ${totalGstRatePct}% (INR)`, 'Share (%)']
      : ['Dish Name', 'Category', 'Qty Sold', 'Share (%)'];

    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...visibleRows.map((r) =>
        (showTotalSales
          ? [
              r.name,
              r.category,
              r.qty,
              r.avgPrice.toFixed(2),
              r.revenue.toFixed(2),
              r.gstAmount.toFixed(2),
              `${r.sharePct.toFixed(1)}%`,
            ]
          : [r.name, r.category, r.qty, `${r.sharePct.toFixed(1)}%`]
        )
          .map(escapeCsvCell)
          .join(','),
      ),
    ];

    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `limra-item-report-${dateRange}-${toIstDateKey(new Date())}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onToast(`Exported ${visibleRows.length} item rows to CSV.`, 'success');
  };

  const handleThermalPrintSummary = async () => {
    if (visibleRows.length === 0 || printing) {
      onToast('No sold items to print for the selected filter.', 'info');
      return;
    }

    setPrinting(true);
    try {
      const paperWidth = Number(printerSettings.bill_paper_width || 80);
      const is58 = paperWidth === 58;
      const colWidth = is58 ? 32 : 48;
      const sep = '-'.repeat(colWidth);
      const dsep = '='.repeat(colWidth);
      const restName = printerSettings.restaurant_name || 'LIMRA RESTAURANT';
      const gstin = String(printerSettings.restaurant_gstin || printerSettings.gstin || '').trim();
      const fssai = String(printerSettings.restaurant_fssai || printerSettings.fssai || '').trim();
      const sac = String(printerSettings.sac_code || SAC_RESTAURANT_SERVICE).trim();
      const stamp = new Date().toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });

      const ESC_INIT = '\x1B\x40';
      const ESC_CENTER = '\x1B\x61\x01';
      const ESC_LEFT = '\x1B\x61\x00';
      const ESC_BOLD_ON = '\x1B\x45\x01';
      const ESC_BOLD_OFF = '\x1B\x45\x00';
      const ESC_CUT = printerSettings.bill_auto_cut === 'full' ? '\x1D\x56\x41\x03' : '\x1D\x56\x42\x03';

      let escpos = ESC_INIT + ESC_CENTER + ESC_BOLD_ON;
      escpos += `${restName}\n`;
      escpos += ESC_BOLD_OFF;
      if (gstin) escpos += `GSTIN: ${gstin}\n`;
      if (fssai) escpos += `FSSAI: ${fssai}\n`;
      escpos += `SAC: ${sac}\n`;
      escpos += `${dsep}\n`;
      escpos += ESC_BOLD_ON + 'SHIFT ITEM SALES SUMMARY\n' + ESC_BOLD_OFF;
      escpos += `${sep}\n` + ESC_LEFT;
      escpos += twoCol(`Range: ${DATE_RANGE_LABELS[dateRange]}`, stamp, colWidth) + '\n';
      escpos += twoCol(`Cashier: ${cashierName.slice(0, 18)}`, `Orders: ${filteredOrders.length}`, colWidth) + '\n';
      if (selectedCategory !== 'ALL') {
        escpos += `Category: ${selectedCategory}\n`;
      }
      escpos += `${sep}\n`;

      const nameCol = is58 ? 18 : 28;
      escpos += ESC_BOLD_ON;
      escpos += showTotalSales
        ? padRight('Dish', nameCol) + padLeft('Qty', 4) + padLeft('Amt', colWidth - nameCol - 4) + '\n'
        : padRight('Dish', colWidth - 6) + padLeft('Qty', 6) + '\n';
      escpos += ESC_BOLD_OFF + `${sep}\n`;

      for (const row of visibleRows) {
        if (showTotalSales) {
          escpos +=
            padRight(row.name, nameCol) +
            padLeft(String(row.qty), 4) +
            padLeft(row.revenue.toFixed(0), colWidth - nameCol - 4) +
            '\n';
        } else {
          escpos += padRight(row.name, colWidth - 6) + padLeft(String(row.qty), 6) + '\n';
        }
      }

      escpos += `${dsep}\n`;
      escpos += ESC_BOLD_ON;
      escpos += twoCol('Total Qty Sold:', `${kpis.totalQty} (${kpis.uniqueDishes} dishes)`, colWidth) + '\n';
      if (showTotalSales) {
        escpos += twoCol('Gross Item Rev:', `Rs.${kpis.grossRevenue.toFixed(2)}`, colWidth) + '\n';
        escpos += ESC_BOLD_OFF;
        escpos += twoCol(`CGST @ ${cgstRate}%:`, `Rs.${kpis.cgstAmt.toFixed(2)}`, colWidth) + '\n';
        escpos += twoCol(`SGST @ ${sgstRate}%:`, `Rs.${kpis.sgstAmt.toFixed(2)}`, colWidth) + '\n';
        escpos += ESC_BOLD_ON;
        escpos += twoCol(`Total GST (${totalGstRatePct}%):`, `Rs.${kpis.totalGst.toFixed(2)}`, colWidth) + '\n';
      }
      escpos += ESC_BOLD_OFF + `${sep}\n` + ESC_CENTER;
      escpos += 'LIMRA POS Shift Closing Summary\n\n\n' + ESC_CUT;

      const paperMm = is58 ? '58mm' : '72mm';
      const rowsHtml = visibleRows
        .map(
          (r) => `<tr>
            <td style="padding:2px 0;">${escapeHtml(r.name)}</td>
            <td style="text-align:right;padding:2px 4px;">${r.qty}</td>
            ${showTotalSales ? `<td style="text-align:right;padding:2px 0;">${r.revenue.toFixed(2)}</td>` : ''}
          </tr>`,
        )
        .join('');

      const html = `<div style="width:${paperMm};font-family:'Courier New',monospace;font-size:11px;color:#000;background:#fff;padding:6px 4px;">
        <div style="text-align:center;border-bottom:1px dashed #000;padding-bottom:6px;margin-bottom:6px;">
          <div style="font-size:14px;font-weight:800;">${escapeHtml(restName)}</div>
          ${gstin ? `<div style="font-size:10px;font-weight:700;">GSTIN: ${escapeHtml(gstin)}</div>` : ''}
          ${fssai ? `<div style="font-size:10px;font-weight:700;">FSSAI: ${escapeHtml(fssai)}</div>` : ''}
          <div style="font-size:10px;font-weight:700;">SAC: ${escapeHtml(sac)}</div>
          <div style="margin-top:4px;font-weight:800;">SHIFT ITEM SALES SUMMARY</div>
        </div>
        <div style="font-size:10px;border-bottom:1px dashed #000;padding-bottom:4px;margin-bottom:6px;">
          <div style="display:flex;justify-content:space-between;"><span>Range: <strong>${escapeHtml(DATE_RANGE_LABELS[dateRange])}</strong></span><span>${escapeHtml(stamp)}</span></div>
          <div style="display:flex;justify-content:space-between;"><span>Cashier: ${escapeHtml(cashierName)}</span><span>Orders: ${filteredOrders.length}</span></div>
          ${selectedCategory !== 'ALL' ? `<div>Category: ${escapeHtml(selectedCategory)}</div>` : ''}
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:10.5px;border-bottom:1px dashed #000;margin-bottom:6px;">
          <thead>
            <tr style="border-bottom:1px solid #000;">
              <th style="text-align:left;">Dish</th>
              <th style="text-align:right;">Qty</th>
              ${showTotalSales ? '<th style="text-align:right;">Gross</th>' : ''}
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="font-size:10.5px;">
          <div style="display:flex;justify-content:space-between;font-weight:800;"><span>Total Items Sold</span><span>${kpis.totalQty} (${kpis.uniqueDishes})</span></div>
          ${
            showTotalSales
              ? `<div style="display:flex;justify-content:space-between;font-weight:800;margin-top:2px;"><span>Gross Item Revenue</span><span>₹${kpis.grossRevenue.toFixed(2)}</span></div>
                 <div style="display:flex;justify-content:space-between;"><span>CGST @ ${cgstRate}%</span><span>₹${kpis.cgstAmt.toFixed(2)}</span></div>
                 <div style="display:flex;justify-content:space-between;"><span>SGST @ ${sgstRate}%</span><span>₹${kpis.sgstAmt.toFixed(2)}</span></div>
                 <div style="display:flex;justify-content:space-between;font-weight:800;border-top:1px solid #000;padding-top:3px;margin-top:3px;"><span>5% GST Total</span><span>₹${kpis.totalGst.toFixed(2)}</span></div>`
              : ''
          }
        </div>
        <div style="text-align:center;margin-top:8px;font-size:10px;border-top:1px dashed #000;padding-top:5px;">
          LIMRA POS · Thermal Shift Item Summary
        </div>
      </div>`;

      const runPrint = async () => {
        const res = await dispatchPrintJob({
          orderId: `item-report-${dateRange}`,
          orderNumber: `ITEM-${toIstDateKey(new Date())}`,
          type: 'BILL',
          html,
          escposText: escpos,
          plainText: escpos,
          printerName: printerSettings.bill_printer_name,
          paperWidth,
        });
        if (res.success) {
          onToast(`80mm Shift Item Summary dispatched (${res.channel}).`, 'success');
        } else {
          onToast(res.error || 'Thermal print failed.', 'error');
        }
      };

      if (printerSettings.auto_silent_print === false) {
        triggerReceiptPreviewPopup(
          html,
          `80mm Item Report (${DATE_RANGE_LABELS[dateRange]})`,
          runPrint,
        );
      } else {
        await runPrint();
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to print item summary.', 'error');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Controls Card */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] flex items-center justify-center text-[#0c831f]">
              <ClipboardList className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Item-Wise Sales Report
              </h2>
              <p className="text-xs text-slate-500">
                Live breakdown from {filteredOrders.length} active/settled order(s) · SAC{' '}
                {SAC_RESTAURANT_SERVICE}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!showTotalSales && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
                <Lock className="w-3.5 h-3.5" />
                Revenue Masked
              </span>
            )}
            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-slate-600" />
              Export CSV
            </button>
            <button
              type="button"
              disabled={printing || visibleRows.length === 0}
              onClick={() => void handleThermalPrintSummary()}
              className="px-3.5 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096a18] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors shadow-xs"
            >
              <Printer className="w-3.5 h-3.5" />
              {printing ? 'Printing…' : 'Print 80mm Summary'}
            </button>
          </div>
        </div>

        {/* Filter Bar: Date Range + Search + Category */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
          <div className="inline-flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl">
            {(['today', 'yesterday', 'last7', 'all'] as const).map((range) => {
              const active = dateRange === range;
              return (
                <button
                  key={range}
                  type="button"
                  onClick={() => setDateRange(range)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0c831f] text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {DATE_RANGE_LABELS[range]}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
            <div className="relative flex-1 sm:w-60 min-w-[180px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search dish or category…"
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white text-xs font-medium text-slate-900 focus:outline-none focus:border-[#0c831f]"
              />
            </div>

            <select
              aria-label="Filter by category"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 focus:outline-none focus:border-[#0c831f]"
            >
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat === 'ALL' ? 'All Categories' : cat}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Total Items Sold
            </p>
            <ShoppingBag className="w-4 h-4 text-[#0c831f]" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">
            {kpis.totalQty}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Across {kpis.uniqueDishes} unique dish{kpis.uniqueDishes === 1 ? '' : 'es'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Gross Item Revenue
            </p>
            <TrendingUp className="w-4 h-4 text-[#0c831f]" />
          </div>
          <p className="text-2xl font-black text-[#0c831f] mt-1.5 tabular-nums">
            {showTotalSales ? formatRupee(kpis.grossRevenue) : 'Masked'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {DATE_RANGE_LABELS[dateRange]} · {filteredOrders.length} order(s)
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              5% GST (SAC {SAC_RESTAURANT_SERVICE})
            </p>
            <ClipboardList className="w-4 h-4 text-slate-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">
            {showTotalSales ? formatRupee(kpis.totalGst) : 'Masked'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {showTotalSales
              ? `CGST ${formatRupee(kpis.cgstAmt)} · SGST ${formatRupee(kpis.sgstAmt)}`
              : 'Tax breakdown hidden'}
          </p>
        </div>

        <div className="bg-[#f0fdf4] border border-[#bbf7d0] rounded-2xl p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#0c831f]">
              Top Mover
            </p>
            <Flame className="w-4 h-4 text-[#0c831f]" />
          </div>
          <p className="text-base font-extrabold text-slate-900 mt-1.5 truncate" title={kpis.topMover?.name}>
            {kpis.topMover ? kpis.topMover.name : '—'}
          </p>
          <p className="text-[11px] font-semibold text-emerald-800 mt-0.5 tabular-nums">
            {kpis.topMover
              ? `${kpis.topMover.qty} sold · ${kpis.topMover.sharePct.toFixed(1)}% share`
              : 'No orders in range'}
          </p>
        </div>
      </div>

      {/* Sortable Data Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-slate-900">
            Dish Performance Breakdown ({visibleRows.length})
          </h3>
          <span className="text-xs font-medium text-slate-500">
            Click column headers to sort
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#f8fafc] text-slate-600 uppercase tracking-wider border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 font-bold">
                  <button
                    type="button"
                    onClick={() => toggleSort('name')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    Dish Name {renderSortIcon('name')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold">
                  <button
                    type="button"
                    onClick={() => toggleSort('category')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer"
                  >
                    Category {renderSortIcon('category')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('qty')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ml-auto"
                  >
                    Qty Sold {renderSortIcon('qty')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('avgPrice')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ml-auto"
                  >
                    Avg Unit Price {renderSortIcon('avgPrice')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('revenue')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ml-auto"
                  >
                    Gross Revenue {renderSortIcon('revenue')}
                  </button>
                </th>
                <th className="px-4 py-3 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('sharePct')}
                    className="inline-flex items-center gap-1.5 hover:text-slate-900 cursor-pointer ml-auto"
                  >
                    Share % {renderSortIcon('sharePct')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    No dishes sold matching your selected date range or search filter.
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => (
                  <tr key={row.key} className="hover:bg-[#f8fafc] transition-colors">
                    <td className="px-4 py-2.5 font-bold text-slate-900">{row.name}</td>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                        {row.category}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-extrabold text-slate-900 tabular-nums">
                      {row.qty}
                    </td>
                    <td className="px-4 py-2.5 text-right font-medium text-slate-600 tabular-nums">
                      {showTotalSales ? formatRupee(row.avgPrice) : 'Masked'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-extrabold text-[#0c831f] tabular-nums">
                      {showTotalSales ? formatRupee(row.revenue) : 'Masked'}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      <div className="inline-flex items-center justify-end gap-2 min-w-[96px]">
                        <div className="w-14 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#0c831f]"
                            style={{ width: `${Math.min(100, Math.max(0, row.sharePct))}%` }}
                          />
                        </div>
                        <span className="font-bold text-slate-700 w-10 text-right">
                          {row.sharePct.toFixed(1)}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
