import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_PRINTER_STUDIO_CONFIG,
  SAC_RESTAURANT_SERVICE,
  validateFssai,
  validateGstin,
  type PrinterStudioConfig,
} from '@limra/shared';
import {
  CheckCircle2,
  Eye,
  Printer,
  RefreshCw,
  Save,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiPatch } from '../../core/api-client.js';
import type { OrderItemRecord, OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';
import {
  buildEscPosKot,
  buildReceiptHtmlWithQr,
  pingThermalBridge,
  printOrderBill,
  triggerReceiptPreviewPopup,
} from '../../core/print-bridge.js';
import { supabase } from '../../core/supabase.js';

export const PRINTER_STUDIO_STORAGE_KEY = 'limra_printer_studio_v1';

const OPTIONAL_PRINTER_COLUMNS = [
  'auto_silent_print',
  'bill_copies',
  'kot_copies',
  'bill_show_logo',
  'bill_show_upi_qr',
  'bill_header_text',
  'bill_printer_name',
  'kot_printer_name',
  'bill_auto_cut',
  'kot_auto_cut',
  'bill_bottom_feed',
  'kot_bottom_feed',
  'bill_show_tax_summary',
  'bill_show_review_qr',
  'bill_review_heading',
  'bill_review_subtext',
  'bill_review_url',
  'bill_footer_message',
] as const;

export function readStoredPrinterStudio(): Partial<PrinterSettingsRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PRINTER_STUDIO_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Partial<PrinterSettingsRecord>) : {};
  } catch {
    return {};
  }
}

export function writeStoredPrinterStudio(settings: Partial<PrinterSettingsRecord>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PRINTER_STUDIO_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota issues
  }
}

function isPgrst204Error(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown; details?: unknown };
  const code = String(e.code || '').toUpperCase();
  const msg = String(e.message || e.details || '').toLowerCase();
  return (
    code === 'PGRST204' ||
    msg.includes('pgrst204') ||
    msg.includes('schema cache') ||
    msg.includes('could not find the') ||
    msg.includes('column')
  );
}

/**
 * Saves `printer_settings` to Supabase with PGRST204 optional-column stripping,
 * while also persisting extended Printer Studio preferences to localStorage + `/api/cms`.
 */
export async function savePrinterSettingsResilient(
  patch: PrinterSettingsRecord,
): Promise<{ dbSaved: boolean; strippedColumns: string[] }> {
  writeStoredPrinterStudio(patch);

  const studioConfig: PrinterStudioConfig = {
    auto_silent_print: patch.auto_silent_print !== false,
    bill_printer_name: patch.bill_printer_name || '',
    kot_printer_name: patch.kot_printer_name || '',
    bill_paper_width: Number(patch.bill_paper_width) === 58 ? 58 : 80,
    kot_paper_width: Number(patch.kot_paper_width) === 58 ? 58 : 80,
    bill_auto_cut: patch.bill_auto_cut === 'full' ? 'full' : 'partial',
    kot_auto_cut: patch.kot_auto_cut === 'full' ? 'full' : 'partial',
    bill_bottom_feed: Math.max(0, Math.min(10, Number(patch.bill_bottom_feed ?? 3))),
    kot_bottom_feed: Math.max(0, Math.min(10, Number(patch.kot_bottom_feed ?? 3))),
    bill_copies: Math.max(1, Math.min(5, Number(patch.bill_copies ?? 1))),
    kot_copies: Math.max(1, Math.min(5, Number(patch.kot_copies ?? 1))),
    bill_show_logo: patch.bill_show_logo !== false,
    bill_show_tax_summary: patch.bill_show_tax_summary !== false,
    bill_show_upi_qr: Boolean(patch.bill_show_upi_qr),
    bill_show_review_qr: Boolean(patch.bill_show_review_qr),
    bill_header_text: patch.bill_header_text || '',
    bill_footer_message: patch.bill_footer_message || '',
    bill_review_url: patch.bill_review_url || '',
  };

  // Persist extended Printer Studio settings via CMS config in parallel (best-effort)
  const cmsSyncPromise = apiPatch('/api/cms', {
    config: { printer_studio: studioConfig },
  }).catch(() => null);

  const payload: Record<string, unknown> = { ...patch };
  const strippedColumns: string[] = [];

  const { data: existing } = await supabase
    .from('printer_settings')
    .select('id')
    .limit(1)
    .maybeSingle();

  let dbSaved = false;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 8; attempt++) {
    const queryResult = existing?.id
      ? await supabase.from('printer_settings').update(payload).eq('id', existing.id)
      : await supabase.from('printer_settings').insert([{ id: 'default', ...payload }]);

    if (!queryResult.error) {
      dbSaved = true;
      lastError = null;
      break;
    }

    lastError = queryResult.error;
    if (!isPgrst204Error(queryResult.error)) {
      break;
    }

    const errMsg = String(queryResult.error.message || '').toLowerCase();
    let strippedThisPass = false;
    for (const col of OPTIONAL_PRINTER_COLUMNS) {
      if (col in payload && errMsg.includes(col)) {
        delete payload[col];
        strippedColumns.push(col);
        strippedThisPass = true;
      }
    }
    if (!strippedThisPass) {
      let anyStripped = false;
      for (const col of OPTIONAL_PRINTER_COLUMNS) {
        if (col in payload) {
          delete payload[col];
          strippedColumns.push(col);
          anyStripped = true;
        }
      }
      if (!anyStripped) break;
    }
  }

  await cmsSyncPromise;

  if (!dbSaved && lastError) {
    throw lastError instanceof Error
      ? lastError
      : new Error(String((lastError as { message?: unknown })?.message || 'Failed to save printer settings.'));
  }

  return { dbSaved, strippedColumns };
}

export interface AdminPrinterStudioSectionProps {
  printerSettings: PrinterSettingsRecord;
  onUpdatedPrinterSettings: (next: PrinterSettingsRecord) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const SAMPLE_ORDER: OrderRecord = {
  id: '00000000-0000-4000-8000-000000003200',
  order_number: 1042,
  invoice_number: 'LIM/26-27/1042',
  sac_code: SAC_RESTAURANT_SERVICE,
  order_type: 'dine_in',
  table_number: 7,
  customer_name: 'Arjun Roy',
  customer_phone: '9876543210',
  payment_method: 'upi',
  payment_status: 'paid',
  created_at: new Date().toISOString(),
  current_round: 1,
};

const SAMPLE_ITEMS: OrderItemRecord[] = [
  { item_name: 'Royal Mutton Dum Biryani', quantity: 2, unit_price: 290, line_total: 580, gst_applicable: true },
  { item_name: 'Chicken Tandoori Half', quantity: 1, unit_price: 260, line_total: 260, gst_applicable: true },
  { item_name: 'Fresh Lime Soda', quantity: 2, unit_price: 60, line_total: 120, gst_applicable: true },
];

export function AdminPrinterStudioSection({
  printerSettings,
  onUpdatedPrinterSettings,
  onToast,
}: AdminPrinterStudioSectionProps): React.ReactElement {
  const mergedInitial = useMemo(
    () => ({
      ...DEFAULT_PRINTER_STUDIO_CONFIG,
      ...readStoredPrinterStudio(),
      ...printerSettings,
    }),
    [printerSettings],
  );

  const [restaurantName, setRestaurantName] = useState(
    mergedInitial.restaurant_name || 'LIMRA RESTAURANT',
  );
  const [restaurantAddress, setRestaurantAddress] = useState(
    mergedInitial.restaurant_address || 'Main Road, Near Bus Stand, Egra, WB 721429',
  );
  const [restaurantPhone, setRestaurantPhone] = useState(
    mergedInitial.restaurant_phone || '+91 7501299357',
  );
  const [gstin, setGstin] = useState(
    mergedInitial.restaurant_gstin || mergedInitial.gstin || '',
  );
  const [fssai, setFssai] = useState(
    mergedInitial.restaurant_fssai || mergedInitial.fssai || '',
  );
  const [upiId, setUpiId] = useState(mergedInitial.bill_upi_id || '');
  const [cgstRate, setCgstRate] = useState(String(mergedInitial.cgst_rate ?? 2.5));
  const [sgstRate, setSgstRate] = useState(String(mergedInitial.sgst_rate ?? 2.5));

  const [autoSilentPrint, setAutoSilentPrint] = useState(
    mergedInitial.auto_silent_print !== false,
  );
  const [billPrinterName, setBillPrinterName] = useState(
    mergedInitial.bill_printer_name || 'RP3200 plus(U) 1',
  );
  const [kotPrinterName, setKotPrinterName] = useState(
    mergedInitial.kot_printer_name || 'RP3200 plus(U) 1',
  );
  const [billPaperWidth, setBillPaperWidth] = useState<58 | 80>(
    Number(mergedInitial.bill_paper_width) === 58 ? 58 : 80,
  );
  const [kotPaperWidth, setKotPaperWidth] = useState<58 | 80>(
    Number(mergedInitial.kot_paper_width) === 58 ? 58 : 80,
  );
  const [billAutoCut, setBillAutoCut] = useState<'partial' | 'full'>(
    mergedInitial.bill_auto_cut === 'full' ? 'full' : 'partial',
  );
  const [kotAutoCut, setKotAutoCut] = useState<'partial' | 'full'>(
    mergedInitial.kot_auto_cut === 'full' ? 'full' : 'partial',
  );
  const [billBottomFeed, setBillBottomFeed] = useState(
    Math.max(2, Math.min(10, Number(mergedInitial.bill_bottom_feed ?? 3))),
  );
  const [kotBottomFeed, setKotBottomFeed] = useState(
    Math.max(2, Math.min(10, Number(mergedInitial.kot_bottom_feed ?? 3))),
  );
  const [billCopies, setBillCopies] = useState(
    Math.max(1, Math.min(3, Number(mergedInitial.bill_copies ?? 1))),
  );
  const [kotCopies, setKotCopies] = useState(
    Math.max(1, Math.min(3, Number(mergedInitial.kot_copies ?? 1))),
  );

  const [billShowLogo, setBillShowLogo] = useState(mergedInitial.bill_show_logo !== false);
  const [billShowTax, setBillShowTax] = useState(mergedInitial.bill_show_tax_summary !== false);
  const [billShowUpiQr, setBillShowUpiQr] = useState(Boolean(mergedInitial.bill_show_upi_qr));
  const [billShowReviewQr, setBillShowReviewQr] = useState(
    Boolean(mergedInitial.bill_show_review_qr),
  );
  const [billHeaderText, setBillHeaderText] = useState(mergedInitial.bill_header_text || '');
  const [billFooterMsg, setBillFooterMsg] = useState(
    mergedInitial.bill_footer_message || 'Thank you for dining with us! Visit again.',
  );
  const [billReviewUrl, setBillReviewUrl] = useState(mergedInitial.bill_review_url || '');

  // Discovery state
  const [discoveredPrinters, setDiscoveredPrinters] = useState<
    Array<{ name: string; isDefault?: boolean; source: string }>
  >([{ name: 'RP3200 plus(U) 1', isDefault: true, source: 'fallback' }]);
  const [bridgeOnline, setBridgeOnline] = useState<boolean | null>(null);
  const [discovering, setDiscovering] = useState(false);

  // Live preview
  const [previewTab, setPreviewTab] = useState<'bill' | 'kot'>('bill');
  const [previewHtml, setPreviewHtml] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingPrint, setTestingPrint] = useState(false);

  const draftSettings: PrinterSettingsRecord = useMemo(
    () => ({
      restaurant_name: restaurantName.trim() || 'LIMRA RESTAURANT',
      restaurant_address: restaurantAddress.trim(),
      restaurant_phone: restaurantPhone.trim(),
      restaurant_gstin: gstin.trim().toUpperCase(),
      restaurant_fssai: fssai.trim(),
      gstin: gstin.trim().toUpperCase(),
      fssai: fssai.trim(),
      sac_code: SAC_RESTAURANT_SERVICE,
      bill_upi_id: upiId.trim(),
      cgst_rate: Number(cgstRate) || 2.5,
      sgst_rate: Number(sgstRate) || 2.5,
      auto_silent_print: autoSilentPrint,
      bill_printer_name: billPrinterName.trim() || 'RP3200 plus(U) 1',
      kot_printer_name: kotPrinterName.trim() || 'RP3200 plus(U) 1',
      bill_paper_width: billPaperWidth,
      kot_paper_width: kotPaperWidth,
      bill_auto_cut: billAutoCut,
      kot_auto_cut: kotAutoCut,
      bill_bottom_feed: billBottomFeed,
      kot_bottom_feed: kotBottomFeed,
      bill_copies: billCopies,
      kot_copies: kotCopies,
      bill_show_logo: billShowLogo,
      bill_show_tax_summary: billShowTax,
      bill_show_upi_qr: billShowUpiQr,
      bill_show_review_qr: billShowReviewQr,
      bill_header_text: billHeaderText.trim(),
      bill_footer_message: billFooterMsg.trim(),
      bill_review_url: billReviewUrl.trim(),
    }),
    [
      restaurantName,
      restaurantAddress,
      restaurantPhone,
      gstin,
      fssai,
      upiId,
      cgstRate,
      sgstRate,
      autoSilentPrint,
      billPrinterName,
      kotPrinterName,
      billPaperWidth,
      kotPaperWidth,
      billAutoCut,
      kotAutoCut,
      billBottomFeed,
      kotBottomFeed,
      billCopies,
      kotCopies,
      billShowLogo,
      billShowTax,
      billShowUpiQr,
      billShowReviewQr,
      billHeaderText,
      billFooterMsg,
      billReviewUrl,
    ],
  );

  const discoverPrinters = useCallback(async () => {
    setDiscovering(true);
    const found: Array<{ name: string; isDefault?: boolean; source: string }> = [];
    const seen = new Set<string>();
    const addPrinter = (name: string, isDefault = false, source = 'os') => {
      const clean = String(name || '').trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      found.push({ name: clean, isDefault, source });
    };

    try {
      if (typeof window !== 'undefined' && window.electronPOS?.getPrinters) {
        const elecList = await window.electronPOS.getPrinters().catch(() => []);
        if (Array.isArray(elecList)) {
          for (const p of elecList) {
            if (p?.name) addPrinter(p.name, Boolean(p.isDefault), 'electron');
          }
        }
      }
      if (typeof window !== 'undefined' && window.electronPOS?.getPrinterStatus) {
        const status = await window.electronPOS
          .getPrinterStatus(billPrinterName)
          .catch(() => null);
        if (status?.resolvedName) addPrinter(status.resolvedName, Boolean(status.isDefault), 'electron');
        if (Array.isArray(status?.printers)) {
          for (const p of status.printers) {
            if (p?.name) addPrinter(p.name, Boolean(p.isDefault), 'electron');
          }
        }
      }

      const wsPing = await pingThermalBridge().catch(() => ({ ok: false as const }));
      setBridgeOnline(Boolean(wsPing.ok));
      if (wsPing.ok && 'printer' in wsPing && wsPing.printer) {
        addPrinter(wsPing.printer, true, 'ws-bridge');
      }

      // Probe optional local HTTP printer discovery endpoint if present
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1500);
        const res = await fetch('http://127.0.0.1:3000/api/print-silent', {
          method: 'GET',
          signal: ctrl.signal,
        }).catch(() => null);
        clearTimeout(t);
        if (res && res.ok) {
          setBridgeOnline(true);
          const json = (await res.json().catch(() => null)) as {
            printers?: Array<string | { name?: string; isDefault?: boolean }>;
            printer?: string;
          } | null;
          if (json?.printer) addPrinter(json.printer, true, 'http-bridge');
          if (Array.isArray(json?.printers)) {
            for (const p of json.printers) {
              if (typeof p === 'string') addPrinter(p, false, 'http-bridge');
              else if (p?.name) addPrinter(p.name, Boolean(p.isDefault), 'http-bridge');
            }
          }
        }
      } catch {
        // Optional probe
      }
    } finally {
      addPrinter('RP3200 plus(U) 1', found.length === 0, 'manual-default');
      if (billPrinterName.trim()) addPrinter(billPrinterName.trim(), false, 'configured');
      if (kotPrinterName.trim()) addPrinter(kotPrinterName.trim(), false, 'configured');
      setDiscoveredPrinters(found);
      setDiscovering(false);
    }
  }, [billPrinterName, kotPrinterName]);

  useEffect(() => {
    void discoverPrinters();
  }, [discoverPrinters]);

  useEffect(() => {
    let active = true;
    void buildReceiptHtmlWithQr(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings, {
      type: previewTab === 'kot' ? 'KOT' : 'BILL',
    } as Record<string, unknown>)
      .then((html) => {
        if (active) setPreviewHtml(html);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [draftSettings, previewTab]);

  const kotEscPreview = useMemo(
    () => buildEscPosKot(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings, { roundNumber: 1 }),
    [draftSettings],
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanGstin = gstin.trim().toUpperCase();
    const cleanFssai = fssai.trim();
    if (cleanGstin && !validateGstin(cleanGstin)) {
      onToast('Invalid 15-character Indian GSTIN format.', 'error');
      return;
    }
    if (cleanFssai && !validateFssai(cleanFssai)) {
      onToast('Invalid 14-digit FSSAI license number.', 'error');
      return;
    }

    setSaving(true);
    try {
      const { strippedColumns } = await savePrinterSettingsResilient(draftSettings);
      onUpdatedPrinterSettings({ ...printerSettings, ...draftSettings });
      onToast(
        strippedColumns.length > 0
          ? 'Printer & regulatory settings saved (extended studio options cached in CMS & local browser).'
          : 'Printer Studio, GSTIN, FSSAI & Thermal settings saved live!',
        'success',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save Printer Studio.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestPrint = async (jobType: 'BILL' | 'KOT') => {
    setTestingPrint(true);
    try {
      if (!autoSilentPrint && jobType === 'BILL') {
        const html = await buildReceiptHtmlWithQr(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings);
        triggerReceiptPreviewPopup(html, 'Print Preview — Sample Tax Invoice', async () => {
          const res = await printOrderBill(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings, {
            type: 'BILL',
          });
          onToast(
            res.success
              ? `Test BILL printed via ${res.channel.toUpperCase()} (${res.deviceName || billPrinterName}).`
              : res.error || 'Test print failed.',
            res.success ? 'success' : 'error',
          );
        });
        return;
      }

      const res = await printOrderBill(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings, {
        type: jobType,
      });
      onToast(
        res.success
          ? `Test ${jobType} dispatched via ${res.channel.toUpperCase()} (${res.deviceName || (jobType === 'KOT' ? kotPrinterName : billPrinterName)}).`
          : res.error || `Test ${jobType} print failed.`,
        res.success ? 'success' : 'error',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test print failed.', 'error');
    } finally {
      setTestingPrint(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Bridge Status */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <Printer className="w-4 h-4 text-[#0c831f]" />
            Thermal Printer &amp; Rule 46 Receipt Studio (TVS RP 3200 Plus / ESC-POS)
          </h3>
          <p className="text-xs text-slate-500">
            Auto-discover local loopback printers (`127.0.0.1:3000` / Electron), configure silent vs popup mode, and preview 80mm/58mm bills.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-3 py-1.5 rounded-full text-[11px] font-extrabold inline-flex items-center gap-1.5 border ${
              bridgeOnline
                ? 'bg-[#f0fdf4] text-[#0c831f] border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            {bridgeOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {bridgeOnline ? 'Thermal Bridge Connected (127.0.0.1:3000)' : 'Browser / Standby Fallback'}
          </span>
          <button
            type="button"
            onClick={() => void discoverPrinters()}
            disabled={discovering}
            className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
            Discover Printers
          </button>
        </div>
      </div>

      <form onSubmit={handleSave} className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Settings Form */}
        <div className="xl:col-span-7 space-y-4">
          {/* Printer Routing & Dispatch Mode */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-extrabold text-slate-900 uppercase tracking-wider text-[11px]">
                1. Installed Printers &amp; Dispatch Behavior
              </h4>
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-emerald-200 bg-[#f0fdf4] font-extrabold text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSilentPrint}
                  onChange={(e) => setAutoSilentPrint(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                <span>
                  {autoSilentPrint ? 'Auto Silent Print ON (Zero Popup)' : 'Print Preview Popup Mode'}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-600 mb-1">Bill / Tax Invoice Printer</label>
                <select
                  value={discoveredPrinters.some((p) => p.name === billPrinterName) ? billPrinterName : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setBillPrinterName(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold mb-1.5 focus:outline-none focus:border-[#0c831f]"
                >
                  {discoveredPrinters.map((p) => (
                    <option key={`bill-${p.name}`} value={p.name}>
                      {p.name} ({p.source})
                    </option>
                  ))}
                  <option value="__custom__">Custom / Manual Override</option>
                </select>
                <input
                  type="text"
                  value={billPrinterName}
                  onChange={(e) => setBillPrinterName(e.target.value)}
                  placeholder="RP3200 plus(U) 1"
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">Kitchen Order Ticket (KOT) Printer</label>
                <select
                  value={discoveredPrinters.some((p) => p.name === kotPrinterName) ? kotPrinterName : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setKotPrinterName(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold mb-1.5 focus:outline-none focus:border-[#0c831f]"
                >
                  {discoveredPrinters.map((p) => (
                    <option key={`kot-${p.name}`} value={p.name}>
                      {p.name} ({p.source})
                    </option>
                  ))}
                  <option value="__custom__">Custom / Manual Override</option>
                </select>
                <input
                  type="text"
                  value={kotPrinterName}
                  onChange={(e) => setKotPrinterName(e.target.value)}
                  placeholder="RP3200 plus(U) 1"
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
              <div>
                <label className="block font-bold text-slate-600 mb-1">Bill Width</label>
                <select
                  value={billPaperWidth}
                  onChange={(e) => setBillPaperWidth(Number(e.target.value) === 58 ? 58 : 80)}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value={80}>80mm Roll</option>
                  <option value={58}>58mm Roll</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">KOT Width</label>
                <select
                  value={kotPaperWidth}
                  onChange={(e) => setKotPaperWidth(Number(e.target.value) === 58 ? 58 : 80)}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value={80}>80mm Roll</option>
                  <option value={58}>58mm Roll</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Bill Auto-Cut</label>
                <select
                  value={billAutoCut}
                  onChange={(e) => setBillAutoCut(e.target.value === 'full' ? 'full' : 'partial')}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value="partial">Partial Cut</option>
                  <option value="full">Full Cut</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">KOT Auto-Cut</label>
                <select
                  value={kotAutoCut}
                  onChange={(e) => setKotAutoCut(e.target.value === 'full' ? 'full' : 'partial')}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value="partial">Partial Cut</option>
                  <option value="full">Full Cut</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Bill Bottom Feed (2–10)</label>
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={billBottomFeed}
                  onChange={(e) => setBillBottomFeed(Math.max(2, Math.min(10, Number(e.target.value) || 2)))}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">KOT Bottom Feed (2–10)</label>
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={kotBottomFeed}
                  onChange={(e) => setKotBottomFeed(Math.max(2, Math.min(10, Number(e.target.value) || 2)))}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Bill Copies (1–3)</label>
                <select
                  value={billCopies}
                  onChange={(e) => setBillCopies(Math.max(1, Math.min(3, Number(e.target.value) || 1)))}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value={1}>1 Copy</option>
                  <option value={2}>2 Copies</option>
                  <option value={3}>3 Copies</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">KOT Copies (1–3)</label>
                <select
                  value={kotCopies}
                  onChange={(e) => setKotCopies(Math.max(1, Math.min(3, Number(e.target.value) || 1)))}
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-bold"
                >
                  <option value={1}>1 Copy</option>
                  <option value={2}>2 Copies</option>
                  <option value={3}>3 Copies</option>
                </select>
              </div>
            </div>
          </div>

          {/* Receipt Elements, Regulatory GSTIN/FSSAI & QR */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-3 text-xs">
            <h4 className="font-extrabold text-slate-900 uppercase tracking-wider text-[11px]">
              2. Receipt Layout, Regulatory (SAC {SAC_RESTAURANT_SERVICE}) &amp; QR Codes
            </h4>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { label: 'Show Brand Logo', checked: billShowLogo, set: setBillShowLogo },
                { label: 'GST Tax Summary', checked: billShowTax, set: setBillShowTax },
                { label: 'UPI Payment QR', checked: billShowUpiQr, set: setBillShowUpiQr },
                { label: 'Google Review QR', checked: billShowReviewQr, set: setBillShowReviewQr },
              ].map((tog) => (
                <label
                  key={tog.label}
                  className={`p-2.5 rounded-xl border font-bold flex items-center gap-2 cursor-pointer transition-colors ${
                    tog.checked
                      ? 'bg-[#f0fdf4] border-emerald-200 text-slate-900'
                      : 'bg-slate-50 border-slate-200 text-slate-500'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={tog.checked}
                    onChange={(e) => tog.set(e.target.checked)}
                    className="accent-[#0c831f]"
                  />
                  <span>{tog.label}</span>
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-600 mb-1">Restaurant Name</label>
                <input
                  type="text"
                  value={restaurantName}
                  onChange={(e) => setRestaurantName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Phone</label>
                <input
                  type="text"
                  value={restaurantPhone}
                  onChange={(e) => setRestaurantPhone(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">GSTIN (15-char)</label>
                <input
                  type="text"
                  maxLength={15}
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  placeholder="19ABCDE1234F1Z5"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono uppercase focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">FSSAI (14-digit)</label>
                <input
                  type="text"
                  maxLength={14}
                  value={fssai}
                  onChange={(e) => setFssai(e.target.value.replace(/\D/g, ''))}
                  placeholder="12824001000123"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Restaurant Address</label>
                <input
                  type="text"
                  value={restaurantAddress}
                  onChange={(e) => setRestaurantAddress(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">UPI VPA (for Bill QR)</label>
                <input
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="limra@okicici"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">CGST %</label>
                  <input
                    type="number"
                    step="0.1"
                    value={cgstRate}
                    onChange={(e) => setCgstRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">SGST %</label>
                  <input
                    type="number"
                    step="0.1"
                    value={sgstRate}
                    onChange={(e) => setSgstRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
                  />
                </div>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 mb-1">Custom Header Text (above address)</label>
                <input
                  type="text"
                  value={billHeaderText}
                  onChange={(e) => setBillHeaderText(e.target.value)}
                  placeholder="Authentic Dum Biryani & Charcoal Kebabs"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Receipt Footer Thank-You Note</label>
                <input
                  type="text"
                  value={billFooterMsg}
                  onChange={(e) => setBillFooterMsg(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Google Review QR URL</label>
                <input
                  type="text"
                  value={billReviewUrl}
                  onChange={(e) => setBillReviewUrl(e.target.value)}
                  placeholder="https://g.page/r/..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={testingPrint}
                  onClick={() => void handleTestPrint('BILL')}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-[#0c831f]" />
                  1-Click Test Print (Bill)
                </button>
                <button
                  type="button"
                  disabled={testingPrint}
                  onClick={() => void handleTestPrint('KOT')}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#0c831f]" />
                  Test Print KOT
                </button>
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving…' : 'Save Printer & Receipt Studio'}
              </button>
            </div>
          </div>
        </div>

        {/* Right: Live 80mm / 58mm Thermal Receipt Preview */}
        <div className="xl:col-span-5 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5 text-[#0c831f]" />
              Live {billPaperWidth}mm Thermal Preview
            </h4>
            <div className="flex gap-1 text-xs">
              <button
                type="button"
                onClick={() => setPreviewTab('bill')}
                className={`px-3 py-1 rounded-lg font-bold cursor-pointer transition-colors ${
                  previewTab === 'bill' ? 'bg-emerald-50/80 text-[#0c831f] font-semibold' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                Tax Bill
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('kot')}
                className={`px-3 py-1 rounded-lg font-bold cursor-pointer transition-colors ${
                  previewTab === 'kot' ? 'bg-emerald-50/80 text-[#0c831f] font-semibold' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                KOT Slip
              </button>
            </div>
          </div>

          <div className="rounded-2xl bg-slate-900 p-4 flex justify-center overflow-x-auto">
            {previewTab === 'bill' ? (
              <div
                className="bg-white rounded-lg shadow-xl p-2 text-black"
                dangerouslySetInnerHTML={{ __html: previewHtml }}
              />
            ) : (
              <pre
                className="bg-white text-black p-3 rounded-lg shadow-xl text-[11px] leading-snug font-mono whitespace-pre overflow-x-auto"
                style={{ width: kotPaperWidth === 58 ? '58mm' : '80mm' }}
              >
                {kotEscPreview.replace(/[\x00-\x1F\x7F]/g, (ch) => (ch === '\n' ? '\n' : ''))}
              </pre>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
