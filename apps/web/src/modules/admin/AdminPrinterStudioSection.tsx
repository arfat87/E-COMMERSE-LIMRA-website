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
import { apiGet, apiPatch } from '../../core/api-client.js';
import type { OrderItemRecord, OrderRecord, PrinterSettingsRecord } from '../../core/module-types.js';
import {
  buildKotHtml,
  buildReceiptHtmlWithQr,
  pingThermalBridge,
  printOrderBill,
  triggerReceiptPreviewPopup,
} from '../../core/print-bridge.js';
import { AdminImageField } from './AdminMediaPickerModal.js';

export const PRINTER_STUDIO_STORAGE_KEY = 'limra_printer_studio_v1';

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

export function normalizePrinterSettingsPayload(
  patch: PrinterSettingsRecord,
): PrinterSettingsRecord & PrinterStudioConfig {
  const logoUrl = String(
    patch.bill_logo_url || patch.logo_url || patch.restaurant_logo || '/images/logo.png',
  ).trim();
  const gstin = String(patch.gstin || patch.restaurant_gstin || '').trim().toUpperCase();
  const fssai = String(patch.fssai_number || patch.restaurant_fssai || patch.fssai || '').trim();
  const upiId = String(patch.upi_id || patch.bill_upi_id || '').trim();
  const upiName = String(
    patch.upi_name || patch.bill_upi_payee_name || patch.restaurant_name || 'LIMRA RESTAURANT',
  ).trim();
  const restName = String(patch.restaurant_name || 'LIMRA RESTAURANT').trim();
  const restAddress = String(patch.restaurant_address || '').trim();
  const restPhone = String(patch.restaurant_phone || '').trim();
  const billWidth: 58 | 80 = Number(patch.bill_paper_width) === 58 ? 58 : 80;
  const kotWidth: 58 | 80 = Number(patch.kot_paper_width) === 58 ? 58 : 80;
  const billCut: 'partial' | 'full' = patch.bill_auto_cut === 'full' ? 'full' : 'partial';
  const kotCut: 'partial' | 'full' = patch.kot_auto_cut === 'full' ? 'full' : 'partial';

  return {
    ...DEFAULT_PRINTER_STUDIO_CONFIG,
    ...patch,
    restaurant_name: restName,
    restaurant_address: restAddress,
    restaurant_phone: restPhone,
    bill_logo_url: logoUrl,
    logo_url: logoUrl,
    restaurant_logo: logoUrl,
    gstin,
    restaurant_gstin: gstin,
    fssai_number: fssai,
    restaurant_fssai: fssai,
    fssai,
    sac_code: SAC_RESTAURANT_SERVICE,
    upi_id: upiId,
    bill_upi_id: upiId,
    upi_name: upiName,
    bill_upi_payee_name: upiName,
    cgst_rate: Number.isFinite(Number(patch.cgst_rate)) ? Number(patch.cgst_rate) : 2.5,
    sgst_rate: Number.isFinite(Number(patch.sgst_rate)) ? Number(patch.sgst_rate) : 2.5,
    auto_silent_print: patch.auto_silent_print !== false,
    bill_printer_name: String(patch.bill_printer_name || 'RP3200 plus(U) 1').trim(),
    kot_printer_name: String(patch.kot_printer_name || 'RP3200 plus(U) 1').trim(),
    bill_paper_width: billWidth,
    kot_paper_width: kotWidth,
    bill_auto_cut: billCut,
    kot_auto_cut: kotCut,
    bill_bottom_feed: Math.max(0, Math.min(10, Number(patch.bill_bottom_feed ?? 3))),
    kot_bottom_feed: Math.max(0, Math.min(10, Number(patch.kot_bottom_feed ?? 3))),
    bill_copies: Math.max(1, Math.min(5, Number(patch.bill_copies ?? 1))),
    kot_copies: Math.max(1, Math.min(5, Number(patch.kot_copies ?? 1))),
    bill_show_logo: patch.bill_show_logo !== false,
    bill_show_tax_summary: patch.bill_show_tax_summary !== false,
    bill_show_upi_qr: Boolean(patch.bill_show_upi_qr),
    bill_show_review_qr: Boolean(patch.bill_show_review_qr),
    bill_header_text: String(patch.bill_header_text || '').trim(),
    bill_footer_message: String(
      patch.bill_footer_message || 'Thank you for dining with us! Visit again.',
    ).trim(),
    bill_review_url: String(patch.bill_review_url || '').trim(),
    bill_review_heading: String(patch.bill_review_heading || 'LOVED OUR FOOD?').trim(),
    bill_review_subtext: String(patch.bill_review_subtext || 'Scan to rate us on Google!').trim(),
  };
}

/**
 * Fetches full unified receipt & printer settings from `/api/printer-settings`.
 */
export async function fetchUnifiedPrinterSettings(): Promise<PrinterSettingsRecord | null> {
  try {
    const res = await apiGet<{ success?: boolean; data?: PrinterSettingsRecord } | PrinterSettingsRecord>(
      '/api/printer-settings',
    );
    if (!res || typeof res !== 'object') return null;
    const raw =
      'data' in res && res.data && typeof res.data === 'object'
        ? (res.data as PrinterSettingsRecord)
        : (res as PrinterSettingsRecord);
    const normalized = normalizePrinterSettingsPayload(raw);
    writeStoredPrinterStudio(normalized);
    return normalized;
  } catch {
    return null;
  }
}

/**
 * Saves full printer & receipt settings cleanly through `/api/printer-settings`
 * (which persists to both `public.printer_settings` and `site_cms_config.config.printer_studio`)
 * and mirrors to localStorage for instant offline availability.
 */
export async function savePrinterSettingsResilient(
  patch: PrinterSettingsRecord,
): Promise<{ saved: PrinterSettingsRecord; dbSaved: boolean }> {
  const normalized = normalizePrinterSettingsPayload(patch);
  writeStoredPrinterStudio(normalized);

  const res = await apiPatch<{ success?: boolean; data?: PrinterSettingsRecord }>(
    '/api/printer-settings',
    normalized,
  );
  const merged =
    res?.data && typeof res.data === 'object'
      ? normalizePrinterSettingsPayload({ ...normalized, ...res.data })
      : normalized;
  writeStoredPrinterStudio(merged);
  return { saved: merged, dbSaved: true };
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
    () =>
      normalizePrinterSettingsPayload({
        ...DEFAULT_PRINTER_STUDIO_CONFIG,
        ...readStoredPrinterStudio(),
        ...printerSettings,
      }),
    [printerSettings],
  );

  const [restaurantName, setRestaurantName] = useState(mergedInitial.restaurant_name || 'LIMRA RESTAURANT');
  const [restaurantLogo, setRestaurantLogo] = useState(
    mergedInitial.bill_logo_url || mergedInitial.logo_url || '/images/logo.png',
  );
  const [restaurantAddress, setRestaurantAddress] = useState(
    mergedInitial.restaurant_address || 'Main Road, Near Bus Stand, Egra, WB 721429',
  );
  const [restaurantPhone, setRestaurantPhone] = useState(
    mergedInitial.restaurant_phone || '+91 7501299357',
  );
  const [gstin, setGstin] = useState(mergedInitial.gstin || mergedInitial.restaurant_gstin || '');
  const [fssai, setFssai] = useState(
    mergedInitial.fssai_number || mergedInitial.restaurant_fssai || mergedInitial.fssai || '',
  );
  const [upiId, setUpiId] = useState(mergedInitial.upi_id || mergedInitial.bill_upi_id || '');
  const [upiName, setUpiName] = useState(
    mergedInitial.upi_name || mergedInitial.bill_upi_payee_name || 'LIMRA RESTAURANT',
  );
  const [cgstRate, setCgstRate] = useState(String(mergedInitial.cgst_rate ?? 2.5));
  const [sgstRate, setSgstRate] = useState(String(mergedInitial.sgst_rate ?? 2.5));

  const [autoSilentPrint, setAutoSilentPrint] = useState(mergedInitial.auto_silent_print !== false);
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
  const [billReviewHeading, setBillReviewHeading] = useState(
    mergedInitial.bill_review_heading || 'LOVED OUR FOOD?',
  );

  // Sync latest saved `/api/printer-settings` on mount
  useEffect(() => {
    let active = true;
    void fetchUnifiedPrinterSettings().then((remote) => {
      if (!active || !remote) return;
      setRestaurantName(remote.restaurant_name || 'LIMRA RESTAURANT');
      setRestaurantLogo(remote.bill_logo_url || remote.logo_url || '/images/logo.png');
      setRestaurantAddress(remote.restaurant_address || '');
      setRestaurantPhone(remote.restaurant_phone || '');
      setGstin(remote.gstin || remote.restaurant_gstin || '');
      setFssai(remote.fssai_number || remote.restaurant_fssai || remote.fssai || '');
      setUpiId(remote.upi_id || remote.bill_upi_id || '');
      setUpiName(remote.upi_name || remote.bill_upi_payee_name || remote.restaurant_name || 'LIMRA RESTAURANT');
      setCgstRate(String(remote.cgst_rate ?? 2.5));
      setSgstRate(String(remote.sgst_rate ?? 2.5));
      setAutoSilentPrint(remote.auto_silent_print !== false);
      setBillPrinterName(remote.bill_printer_name || 'RP3200 plus(U) 1');
      setKotPrinterName(remote.kot_printer_name || 'RP3200 plus(U) 1');
      setBillPaperWidth(Number(remote.bill_paper_width) === 58 ? 58 : 80);
      setKotPaperWidth(Number(remote.kot_paper_width) === 58 ? 58 : 80);
      setBillAutoCut(remote.bill_auto_cut === 'full' ? 'full' : 'partial');
      setKotAutoCut(remote.kot_auto_cut === 'full' ? 'full' : 'partial');
      setBillBottomFeed(Math.max(2, Math.min(10, Number(remote.bill_bottom_feed ?? 3))));
      setKotBottomFeed(Math.max(2, Math.min(10, Number(remote.kot_bottom_feed ?? 3))));
      setBillCopies(Math.max(1, Math.min(3, Number(remote.bill_copies ?? 1))));
      setKotCopies(Math.max(1, Math.min(3, Number(remote.kot_copies ?? 1))));
      setBillShowLogo(remote.bill_show_logo !== false);
      setBillShowTax(remote.bill_show_tax_summary !== false);
      setBillShowUpiQr(Boolean(remote.bill_show_upi_qr));
      setBillShowReviewQr(Boolean(remote.bill_show_review_qr));
      setBillHeaderText(remote.bill_header_text || '');
      setBillFooterMsg(remote.bill_footer_message || 'Thank you for dining with us! Visit again.');
      setBillReviewUrl(remote.bill_review_url || '');
      setBillReviewHeading(remote.bill_review_heading || 'LOVED OUR FOOD?');
      onUpdatedPrinterSettings(remote);
    });
    return () => {
      active = false;
    };
  }, [onUpdatedPrinterSettings]);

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
    () =>
      normalizePrinterSettingsPayload({
        restaurant_name: restaurantName,
        bill_logo_url: restaurantLogo,
        logo_url: restaurantLogo,
        restaurant_logo: restaurantLogo,
        restaurant_address: restaurantAddress,
        restaurant_phone: restaurantPhone,
        restaurant_gstin: gstin,
        gstin,
        restaurant_fssai: fssai,
        fssai_number: fssai,
        fssai,
        sac_code: SAC_RESTAURANT_SERVICE,
        bill_upi_id: upiId,
        upi_id: upiId,
        upi_name: upiName,
        bill_upi_payee_name: upiName,
        cgst_rate: Number(cgstRate) || 2.5,
        sgst_rate: Number(sgstRate) || 2.5,
        auto_silent_print: autoSilentPrint,
        bill_printer_name: billPrinterName,
        kot_printer_name: kotPrinterName,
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
        bill_header_text: billHeaderText,
        bill_footer_message: billFooterMsg,
        bill_review_url: billReviewUrl,
        bill_review_heading: billReviewHeading,
      }),
    [
      restaurantName,
      restaurantLogo,
      restaurantAddress,
      restaurantPhone,
      gstin,
      fssai,
      upiId,
      upiName,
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
      billReviewHeading,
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

  // Live compact deep-bold thermal receipt & KOT preview
  useEffect(() => {
    let active = true;
    if (previewTab === 'kot') {
      const kotHtml = buildKotHtml(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings, { roundNumber: 1 });
      setPreviewHtml(kotHtml);
      return () => {
        active = false;
      };
    }

    void buildReceiptHtmlWithQr(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings)
      .then((html) => {
        if (active) setPreviewHtml(html);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [draftSettings, previewTab]);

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
      const { saved } = await savePrinterSettingsResilient(draftSettings);
      onUpdatedPrinterSettings(saved);
      onToast('Printer Studio, Logo, GSTIN, FSSAI & QR receipt settings saved live!', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save Printer Studio.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestPrint = async (jobType: 'BILL' | 'KOT') => {
    setTestingPrint(true);
    try {
      if (!autoSilentPrint) {
        const html =
          jobType === 'KOT'
            ? buildKotHtml(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings, { roundNumber: 1 })
            : await buildReceiptHtmlWithQr(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings);
        triggerReceiptPreviewPopup(
          html,
          `Print Preview — Sample ${jobType === 'KOT' ? 'KOT Slip' : 'Tax Invoice'}`,
          async () => {
            const res = await printOrderBill(SAMPLE_ORDER, SAMPLE_ITEMS, draftSettings, {
              type: jobType,
            });
            onToast(
              res.success
                ? `Test ${jobType} printed via ${res.channel.toUpperCase()} (${res.deviceName || (jobType === 'KOT' ? kotPrinterName : billPrinterName)}).`
                : res.error || 'Test print failed.',
              res.success ? 'success' : 'error',
            );
          },
        );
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
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Printer className="w-4 h-4 text-[#0c831f]" />
            Thermal Printer &amp; Compact Receipt Studio (TVS RP 3200 Plus)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Synced with `/api/printer-settings` — controls Logo, Phone, GSTIN, FSSAI, UPI/Review QRs, 58/80mm rolls &amp; silent print.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 border ${
              bridgeOnline
                ? 'bg-emerald-50/80 text-[#0c831f] border-emerald-200'
                : 'bg-slate-50 text-slate-600 border-slate-200'
            }`}
          >
            {bridgeOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {bridgeOnline ? 'Bridge Online (127.0.0.1:3000)' : 'Browser / Standby Fallback'}
          </span>
          <button
            type="button"
            onClick={() => void discoverPrinters()}
            disabled={discovering}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
            Discover Printers
          </button>
        </div>
      </div>

      <form onSubmit={handleSave} className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Settings Form */}
        <div className="xl:col-span-7 space-y-5">
          {/* 1. Receipt Identity, Logo, Regulatory & QR Toggles */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-slate-900">
                1. Brand Identity, Logo, GST (SAC {SAC_RESTAURANT_SERVICE}) &amp; QR Controls
              </h4>
              <span className="text-[11px] font-mono text-slate-400">SAC {SAC_RESTAURANT_SERVICE}</span>
            </div>

            {/* 4 Clean Receipt Element Toggles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { label: 'Show Logo', checked: billShowLogo, set: setBillShowLogo },
                { label: 'GST Tax Summary', checked: billShowTax, set: setBillShowTax },
                { label: 'UPI QR Code', checked: billShowUpiQr, set: setBillShowUpiQr },
                { label: 'Google Review QR', checked: billShowReviewQr, set: setBillShowReviewQr },
              ].map((tog) => (
                <label
                  key={tog.label}
                  className={`p-2.5 rounded-lg border font-medium flex items-center gap-2 cursor-pointer transition-colors ${
                    tog.checked
                      ? 'bg-emerald-50/70 border-emerald-200 text-slate-900'
                      : 'bg-slate-50/70 border-slate-200 text-slate-500'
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

            {/* Logo Picker */}
            <AdminImageField
              label="Receipt Brand Logo (printed grayscale at top when Show Logo is ON)"
              value={restaurantLogo}
              folder="logo"
              placeholder="/images/logo.png"
              onChange={setRestaurantLogo}
              onToast={onToast}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-600 mb-1">Restaurant Name</label>
                <input
                  type="text"
                  value={restaurantName}
                  onChange={(e) => setRestaurantName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 font-semibold focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Phone Number</label>
                <input
                  type="text"
                  value={restaurantPhone}
                  onChange={(e) => setRestaurantPhone(e.target.value)}
                  placeholder="+91 7501299357"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-600 mb-1">Restaurant Address</label>
                <input
                  type="text"
                  value={restaurantAddress}
                  onChange={(e) => setRestaurantAddress(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">GST Number (15-char GSTIN)</label>
                <input
                  type="text"
                  maxLength={15}
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  placeholder="19ABCDE1234F1Z5"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono uppercase focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">FSSAI Number (14-digit)</label>
                <input
                  type="text"
                  maxLength={14}
                  value={fssai}
                  onChange={(e) => setFssai(e.target.value.replace(/\D/g, ''))}
                  placeholder="12824001000123"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">UPI ID (for Payment QR)</label>
                <input
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="limra@okicici"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">UPI Payee Name</label>
                <input
                  type="text"
                  value={upiName}
                  onChange={(e) => setUpiName(e.target.value)}
                  placeholder="LIMRA RESTAURANT"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Google Review QR URL</label>
                <input
                  type="text"
                  value={billReviewUrl}
                  onChange={(e) => setBillReviewUrl(e.target.value)}
                  placeholder="https://g.page/r/..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Review QR Heading</label>
                <input
                  type="text"
                  value={billReviewHeading}
                  onChange={(e) => setBillReviewHeading(e.target.value)}
                  placeholder="LOVED OUR FOOD?"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">CGST %</label>
                  <input
                    type="number"
                    step="0.1"
                    value={cgstRate}
                    onChange={(e) => setCgstRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">SGST %</label>
                  <input
                    type="number"
                    step="0.1"
                    value={sgstRate}
                    onChange={(e) => setSgstRate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 font-semibold"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Bill Header Text</label>
                <input
                  type="text"
                  value={billHeaderText}
                  onChange={(e) => setBillHeaderText(e.target.value)}
                  placeholder="Authentic Dum Biryani & Charcoal Kebabs"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-600 mb-1">Bill Footer Message</label>
                <input
                  type="text"
                  value={billFooterMsg}
                  onChange={(e) => setBillFooterMsg(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:border-[#0c831f]"
                />
              </div>
            </div>
          </div>

          {/* 2. Printer Hardware, Paper Width & Dispatch Mode */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold text-slate-900">
                2. Printer Hardware, Paper Width (58/80mm) &amp; Dispatch Mode
              </h4>
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 font-medium text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSilentPrint}
                  onChange={(e) => setAutoSilentPrint(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                <span>
                  {autoSilentPrint ? 'Auto Silent Print ON' : 'Print Preview Popup Mode'}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-600 mb-1">Bill / Tax Invoice Printer</label>
                <select
                  value={discoveredPrinters.some((p) => p.name === billPrinterName) ? billPrinterName : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setBillPrinterName(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white font-medium mb-1.5 focus:outline-none focus:border-[#0c831f]"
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
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">Kitchen Order Ticket (KOT) Printer</label>
                <select
                  value={discoveredPrinters.some((p) => p.name === kotPrinterName) ? kotPrinterName : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setKotPrinterName(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white font-medium mb-1.5 focus:outline-none focus:border-[#0c831f]"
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
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 font-mono focus:outline-none focus:border-[#0c831f]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className="block font-medium text-slate-600 mb-1">Bill Width</label>
                <select
                  value={billPaperWidth}
                  onChange={(e) => setBillPaperWidth(Number(e.target.value) === 58 ? 58 : 80)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-medium"
                >
                  <option value={80}>80mm Roll</option>
                  <option value={58}>58mm Roll</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">KOT Width</label>
                <select
                  value={kotPaperWidth}
                  onChange={(e) => setKotPaperWidth(Number(e.target.value) === 58 ? 58 : 80)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-medium"
                >
                  <option value={80}>80mm Roll</option>
                  <option value={58}>58mm Roll</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Bill Auto-Cut</label>
                <select
                  value={billAutoCut}
                  onChange={(e) => setBillAutoCut(e.target.value === 'full' ? 'full' : 'partial')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-medium"
                >
                  <option value="partial">Partial Cut</option>
                  <option value="full">Full Cut</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">KOT Auto-Cut</label>
                <select
                  value={kotAutoCut}
                  onChange={(e) => setKotAutoCut(e.target.value === 'full' ? 'full' : 'partial')}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-medium"
                >
                  <option value="partial">Partial Cut</option>
                  <option value="full">Full Cut</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Bill Feed (2–10)</label>
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={billBottomFeed}
                  onChange={(e) => setBillBottomFeed(Math.max(2, Math.min(10, Number(e.target.value) || 2)))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 font-medium"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">KOT Feed (2–10)</label>
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={kotBottomFeed}
                  onChange={(e) => setKotBottomFeed(Math.max(2, Math.min(10, Number(e.target.value) || 2)))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 font-medium"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Bill Copies</label>
                <select
                  value={billCopies}
                  onChange={(e) => setBillCopies(Math.max(1, Math.min(3, Number(e.target.value) || 1)))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-medium"
                >
                  <option value={1}>1 Copy</option>
                  <option value={2}>2 Copies</option>
                  <option value={3}>3 Copies</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">KOT Copies</label>
                <select
                  value={kotCopies}
                  onChange={(e) => setKotCopies(Math.max(1, Math.min(3, Number(e.target.value) || 1)))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-white font-medium"
                >
                  <option value={1}>1 Copy</option>
                  <option value={2}>2 Copies</option>
                  <option value={3}>3 Copies</option>
                </select>
              </div>
            </div>

            <div className="pt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={testingPrint}
                  onClick={() => void handleTestPrint('BILL')}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-[#0c831f]" />
                  Test Print Bill
                </button>
                <button
                  type="button"
                  disabled={testingPrint}
                  onClick={() => void handleTestPrint('KOT')}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#0c831f]" />
                  Test Print KOT
                </button>
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-lg bg-[#0c831f] hover:bg-[#096818] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving…' : 'Save Receipt & Printer Settings'}
              </button>
            </div>
          </div>
        </div>

        {/* Right: Live Compact Deep-Bold 80mm / 58mm Thermal Preview */}
        <div className="xl:col-span-5 bg-white border border-slate-200/80 rounded-xl p-5 space-y-3 sticky top-20">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5 text-[#0c831f]" />
              Live {previewTab === 'kot' ? kotPaperWidth : billPaperWidth}mm Thermal Preview
            </h4>
            <div className="flex gap-1 text-xs">
              <button
                type="button"
                onClick={() => setPreviewTab('bill')}
                className={`px-3 py-1 rounded-lg cursor-pointer transition-colors ${
                  previewTab === 'bill'
                    ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 font-medium'
                }`}
              >
                Tax Bill
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('kot')}
                className={`px-3 py-1 rounded-lg cursor-pointer transition-colors ${
                  previewTab === 'kot'
                    ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 font-medium'
                }`}
              >
                KOT Slip
              </button>
            </div>
          </div>

          <div className="rounded-xl bg-slate-900 p-4 flex justify-center overflow-x-auto">
            <div
              className="bg-white rounded-md shadow-xl p-2 text-black"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
          </div>
        </div>
      </form>
    </div>
  );
}
