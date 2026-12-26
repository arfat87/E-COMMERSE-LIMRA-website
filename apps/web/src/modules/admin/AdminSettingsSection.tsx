import React, { useCallback, useEffect, useState } from 'react';
import {
  computeDistanceDeliveryFee,
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_SITE_CMS_CONFIG,
  DEFAULT_WEBSITE_MEDIA,
  evaluateDistanceMinimumOrder,
  normalizeSiteCmsConfig,
  SAC_RESTAURANT_SERVICE,
  validateFssai,
  validateGstin,
  type DeliveryPricingConfig,
  type SiteCmsConfig,
  type WebsiteMediaConfig,
} from '@limra/shared';
import { Bell, CreditCard, Image, MapPin, Printer, Save, Settings } from 'lucide-react';
import { apiGet, apiPatch, apiPost } from '../../core/api-client.js';
import type { PrinterSettingsRecord } from '../../core/module-types.js';
import { savePrinterSettingsResilient } from './AdminPrinterStudioSection.js';
import type { AlertsStateResponse } from './types.js';

export interface AdminSettingsSectionProps {
  printerSettings: PrinterSettingsRecord;
  onUpdatedPrinterSettings: (next: PrinterSettingsRecord) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AdminSettingsSection({
  printerSettings,
  onUpdatedPrinterSettings,
  onToast,
}: AdminSettingsSectionProps): React.ReactElement {
  const [restaurantName, setRestaurantName] = useState(
    printerSettings.restaurant_name || 'LIMRA RESTAURANT',
  );
  const [restaurantLogo, setRestaurantLogo] = useState(
    printerSettings.bill_logo_url || printerSettings.logo_url || '/images/logo.png',
  );
  const [restaurantAddress, setRestaurantAddress] = useState(
    printerSettings.restaurant_address || '',
  );
  const [restaurantPhone, setRestaurantPhone] = useState(
    printerSettings.restaurant_phone || '',
  );
  const [gstin, setGstin] = useState(
    printerSettings.gstin || printerSettings.restaurant_gstin || '',
  );
  const [fssai, setFssai] = useState(
    printerSettings.fssai_number || printerSettings.restaurant_fssai || printerSettings.fssai || '',
  );
  const [upiId, setUpiId] = useState(printerSettings.upi_id || printerSettings.bill_upi_id || '');
  const [upiName, setUpiName] = useState(
    printerSettings.upi_name || printerSettings.bill_upi_payee_name || 'LIMRA RESTAURANT',
  );
  const [cgstRate, setCgstRate] = useState(String(printerSettings.cgst_rate ?? 2.5));
  const [sgstRate, setSgstRate] = useState(String(printerSettings.sgst_rate ?? 2.5));
  const [billPaperWidth, setBillPaperWidth] = useState<number>(
    Number(printerSettings.bill_paper_width || 80),
  );
  const [billFooterMsg, setBillFooterMsg] = useState(
    printerSettings.bill_footer_message || 'Thank you for dining with LIMRA Restaurant!',
  );
  const [billShowLogo, setBillShowLogo] = useState(printerSettings.bill_show_logo !== false);
  const [billShowTax, setBillShowTax] = useState(printerSettings.bill_show_tax_summary !== false);
  const [billShowUpiQr, setBillShowUpiQr] = useState(Boolean(printerSettings.bill_show_upi_qr));
  const [billShowReviewQr, setBillShowReviewQr] = useState(
    Boolean(printerSettings.bill_show_review_qr),
  );
  const [billReviewUrl, setBillReviewUrl] = useState(printerSettings.bill_review_url || '');

  const [cmsControls, setCmsControls] = useState<SiteCmsConfig>({ ...DEFAULT_SITE_CMS_CONFIG });
  const [simKm, setSimKm] = useState('6.5');
  const [simSubtotal, setSimSubtotal] = useState('450');
  const [simLateNight, setSimLateNight] = useState(false);

  const [alertEmails, setAlertEmails] = useState('');
  const [notifyNewOrder, setNotifyNewOrder] = useState(true);
  const [notifyLowStock, setNotifyLowStock] = useState(true);
  const [storeOnline, setStoreOnline] = useState(true);
  const [pricing, setPricing] = useState<DeliveryPricingConfig>({ ...DEFAULT_DELIVERY_PRICING });
  const [media, setMedia] = useState<WebsiteMediaConfig>({ ...DEFAULT_WEBSITE_MEDIA });
  const [logs, setLogs] = useState<AlertsStateResponse['logs']>([]);
  const [savingAll, setSavingAll] = useState(false);

  const loadAlertsAndSettings = useCallback(async () => {
    try {
      const [res, cmsRes] = await Promise.all([
        apiGet<AlertsStateResponse>('/api/alerts'),
        apiGet<{ config?: Record<string, unknown> }>('/api/cms').catch(() => null),
      ]);
      if (res?.settings) {
        setAlertEmails((res.settings.admin_alert_emails || []).join(', '));
        setNotifyNewOrder(res.settings.notify_on_new_online_order !== false);
        setNotifyLowStock(res.settings.notify_on_low_stock !== false);
        setStoreOnline(res.settings.store_accepting_online_orders !== false);
      }
      if (res?.delivery_pricing) setPricing(res.delivery_pricing);
      if (res?.website_media) setMedia(res.website_media);
      if (Array.isArray(res?.logs)) setLogs(res.logs);
      if (cmsRes?.config) {
        setCmsControls(normalizeSiteCmsConfig(cmsRes.config, DEFAULT_SITE_CMS_CONFIG));
      }
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void loadAlertsAndSettings();
  }, [loadAlertsAndSettings]);

  const handleSaveRegulatoryAndPrinter = async (e: React.FormEvent) => {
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
    setSavingAll(true);
    try {
      const patch: PrinterSettingsRecord = {
        ...printerSettings,
        restaurant_name: restaurantName.trim() || 'LIMRA RESTAURANT',
        bill_logo_url: restaurantLogo.trim() || '/images/logo.png',
        logo_url: restaurantLogo.trim() || '/images/logo.png',
        restaurant_logo: restaurantLogo.trim() || '/images/logo.png',
        restaurant_address: restaurantAddress.trim(),
        restaurant_phone: restaurantPhone.trim(),
        restaurant_gstin: cleanGstin,
        restaurant_fssai: cleanFssai,
        gstin: cleanGstin,
        fssai: cleanFssai,
        fssai_number: cleanFssai,
        sac_code: SAC_RESTAURANT_SERVICE,
        bill_upi_id: upiId.trim(),
        upi_id: upiId.trim(),
        upi_name: upiName.trim() || restaurantName.trim() || 'LIMRA RESTAURANT',
        bill_upi_payee_name: upiName.trim() || restaurantName.trim() || 'LIMRA RESTAURANT',
        cgst_rate: Number(cgstRate) || 2.5,
        sgst_rate: Number(sgstRate) || 2.5,
        bill_paper_width: billPaperWidth === 58 ? 58 : 80,
        kot_paper_width: billPaperWidth === 58 ? 58 : 80,
        bill_footer_message: billFooterMsg.trim(),
        bill_show_logo: billShowLogo,
        bill_show_tax_summary: billShowTax,
        bill_show_upi_qr: billShowUpiQr,
        bill_show_review_qr: billShowReviewQr,
        bill_review_url: billReviewUrl.trim(),
      };
      const { saved } = await savePrinterSettingsResilient(patch);
      onUpdatedPrinterSettings(saved);
      onToast('Restaurant GSTIN, FSSAI, Logo & UPI QR settings saved.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save regulatory settings.', 'error');
    } finally {
      setSavingAll(false);
    }
  };

  const handleSaveAlertsPricingMedia = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAll(true);
    try {
      await apiPatch('/api/alerts', {
        admin_alert_emails: alertEmails
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        notify_on_new_online_order: notifyNewOrder,
        notify_on_low_stock: notifyLowStock,
        store_accepting_online_orders: storeOnline,
        delivery_pricing: pricing,
        website_media: media,
      });
      onToast('Alerts, Egra delivery pricing & website media saved.', 'success');
      await loadAlertsAndSettings();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
    } finally {
      setSavingAll(false);
    }
  };

  const handleSaveStoreModes = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAll(true);
    try {
      await apiPatch('/api/cms', {
        config: {
          online_ordering_enabled: cmsControls.online_ordering_enabled,
          delivery_enabled: cmsControls.delivery_enabled,
          pickup_enabled: cmsControls.pickup_enabled,
          cod_enabled: cmsControls.cod_enabled,
          razorpay_enabled: cmsControls.razorpay_enabled,
          cod_max_amount: cmsControls.cod_max_amount,
          maintenance_mode: cmsControls.maintenance_mode,
          maintenance_message: cmsControls.maintenance_message,
          table_qr_ordering_enabled: cmsControls.table_qr_ordering_enabled,
          table_call_waiter_enabled: cmsControls.table_call_waiter_enabled,
          table_welcome_note: cmsControls.table_welcome_note,
        },
      });
      setStoreOnline(cmsControls.online_ordering_enabled);
      onToast('Store, payment & dine-in mode switches saved live!', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save mode controls.', 'error');
    } finally {
      setSavingAll(false);
    }
  };

  const simKmNum = Math.max(0, Number(simKm) || 0);
  const simSubNum = Math.max(0, Number(simSubtotal) || 0);
  const simDate = simLateNight ? new Date('2026-12-25T18:00:00Z') : new Date('2026-12-25T08:00:00Z');
  const simFee = computeDistanceDeliveryFee({
    distanceKm: simKmNum,
    subtotal: simSubNum,
    nowDate: simDate,
    config: pricing,
  });
  const simFloor = evaluateDistanceMinimumOrder({
    distanceKm: simKmNum,
    foodSubtotal: simSubNum,
    config: pricing,
  });

  return (
    <div className="space-y-5">
      {/* Store, Payment & Dine-In Mode Switches */}
      <form
        onSubmit={handleSaveStoreModes}
        className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[#0c831f]" />
            Store Operations, Payment Methods &amp; Dine-In QR Controls
          </h3>
          <button
            type="submit"
            disabled={savingAll}
            className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold cursor-pointer transition-colors"
          >
            Save Store &amp; Payment Switches
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
          {[
            { k: 'online_ordering_enabled', label: 'Accept Online Orders' },
            { k: 'delivery_enabled', label: 'Home Delivery ON' },
            { k: 'pickup_enabled', label: 'Self-Pickup / Takeaway ON' },
            { k: 'cod_enabled', label: 'Cash on Delivery (COD)' },
            { k: 'razorpay_enabled', label: 'Razorpay Online / UPI' },
            { k: 'table_qr_ordering_enabled', label: 'Table QR Live Ordering' },
            { k: 'table_call_waiter_enabled', label: 'Table "Call Waiter" Button' },
            { k: 'maintenance_mode', label: 'Website Maintenance Mode' },
          ].map((sw) => {
            const key = sw.k as keyof SiteCmsConfig;
            const checked = Boolean(cmsControls[key]);
            return (
              <label
                key={sw.k}
                className={`p-2.5 rounded-xl border font-bold flex items-center gap-2 cursor-pointer transition-colors ${
                  checked ? 'bg-[#f0fdf4] border-emerald-200 text-slate-900' : 'bg-slate-50 border-slate-200 text-slate-500'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setCmsControls({ ...cmsControls, [key]: e.target.checked })}
                  className="accent-[#0c831f]"
                />
                <span>{sw.label}</span>
              </label>
            );
          })}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
          <div>
            <label className="block font-bold text-slate-600 mb-1">Max COD Cap ₹ (0 = Unlimited)</label>
            <input
              type="number"
              min="0"
              value={cmsControls.cod_max_amount}
              onChange={(e) =>
                setCmsControls({ ...cmsControls, cod_max_amount: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">Dine-In Table Welcome Note</label>
            <input
              type="text"
              value={cmsControls.table_welcome_note}
              onChange={(e) => setCmsControls({ ...cmsControls, table_welcome_note: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">Maintenance Banner Message</label>
            <input
              type="text"
              value={cmsControls.maintenance_message}
              onChange={(e) =>
                setCmsControls({ ...cmsControls, maintenance_message: e.target.value })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
        </div>
      </form>

      {/* Regulatory GSTIN / FSSAI / UPI & Thermal Receipt Studio */}
      <form
        onSubmit={handleSaveRegulatoryAndPrinter}
        className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#0c831f]" />
            Restaurant Regulatory, GST (SAC {SAC_RESTAURANT_SERVICE}) &amp; UPI Settings
          </h3>
          <button
            type="submit"
            disabled={savingAll}
            className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            Save Regulatory
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block font-bold text-slate-600 mb-1">Restaurant Name</label>
            <input
              type="text"
              value={restaurantName}
              onChange={(e) => setRestaurantName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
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
            <label className="block font-bold text-slate-600 mb-1">GSTIN (15 chars)</label>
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
            <label className="block font-bold text-slate-600 mb-1">FSSAI (14 digits)</label>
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
            <label className="block font-bold text-slate-600 mb-1">Address</label>
            <input
              type="text"
              value={restaurantAddress}
              onChange={(e) => setRestaurantAddress(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">UPI VPA (bill_upi_id)</label>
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
          <div>
            <label className="block font-bold text-slate-600 mb-1 flex items-center gap-1">
              <Printer className="w-3 h-3" /> Thermal Paper Width
            </label>
            <select
              value={billPaperWidth}
              onChange={(e) => setBillPaperWidth(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold"
            >
              <option value={80}>80mm (TVS RP 3200 Plus)</option>
              <option value={58}>58mm Compact Roll</option>
            </select>
          </div>
          <div className="sm:col-span-2">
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
          <div>
            <label className="block font-bold text-slate-600 mb-1">Receipt Logo URL</label>
            <input
              type="text"
              value={restaurantLogo}
              onChange={(e) => setRestaurantLogo(e.target.value)}
              placeholder="/images/logo.png"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">UPI Payee Name</label>
            <input
              type="text"
              value={upiName}
              onChange={(e) => setUpiName(e.target.value)}
              placeholder="LIMRA RESTAURANT"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:border-[#0c831f]"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap gap-4 pt-1 font-bold text-slate-700">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={billShowLogo}
                onChange={(e) => setBillShowLogo(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Show Logo on Bill
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={billShowTax}
                onChange={(e) => setBillShowTax(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Print GST Tax Breakdown (CGST + SGST + SAC 996331)
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={billShowUpiQr}
                onChange={(e) => setBillShowUpiQr(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Print UPI Payment QR on Bill
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={billShowReviewQr}
                onChange={(e) => setBillShowReviewQr(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Print Google Review QR on Bottom of Bill
            </label>
          </div>
        </div>
      </form>

      {/* Alerts, Egra Delivery Pricing & Website Media */}
      <form
        onSubmit={handleSaveAlertsPricingMedia}
        className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#0c831f]" />
            Egra Delivery Pricing, Alerts Center &amp; Website Media
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void apiPost('/api/alerts', { action: 'test_email', template: 'new_order' })
                  .then(() => onToast('Test alert email dispatched.', 'success'))
                  .catch((err) =>
                    onToast(err instanceof Error ? err.message : 'Test email failed.', 'error'),
                  )
              }
              className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
            >
              Send Test Alert
            </button>
            <button
              type="submit"
              disabled={savingAll}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold cursor-pointer"
            >
              Save Pricing, Media &amp; Alerts
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <div>
            <label className="block font-bold text-slate-600 mb-1">₹ / km Rate</label>
            <input
              type="number"
              value={pricing.per_km_rate}
              onChange={(e) => setPricing({ ...pricing, per_km_rate: Number(e.target.value) || 0 })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">Min Fee (₹)</label>
            <input
              type="number"
              value={pricing.min_delivery_fee}
              onChange={(e) =>
                setPricing({ ...pricing, min_delivery_fee: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">Max Radius (km)</label>
            <input
              type="number"
              value={pricing.max_delivery_distance_km}
              onChange={(e) =>
                setPricing({ ...pricing, max_delivery_distance_km: Number(e.target.value) || 15 })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">Min Order &gt;5km (₹)</label>
            <input
              type="number"
              value={pricing.min_order_above_5km}
              onChange={(e) =>
                setPricing({ ...pricing, min_order_above_5km: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">Min Order &gt;10km (₹)</label>
            <input
              type="number"
              value={pricing.min_order_above_10km}
              onChange={(e) =>
                setPricing({ ...pricing, min_order_above_10km: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-600 mb-1">Late Night Fee (₹)</label>
            <input
              type="number"
              value={pricing.late_night_surcharge}
              onChange={(e) =>
                setPricing({ ...pricing, late_night_surcharge: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
            />
          </div>
        </div>

        {/* Live Egra Delivery Pricing Simulator */}
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-extrabold text-slate-800">Fee Simulator:</span>
            <input
              type="number"
              step="0.5"
              value={simKm}
              onChange={(e) => setSimKm(e.target.value)}
              className="w-20 px-2 py-1 rounded-lg border border-slate-300 bg-white font-bold"
            />
            <span className="text-slate-500">km · Food ₹</span>
            <input
              type="number"
              value={simSubtotal}
              onChange={(e) => setSimSubtotal(e.target.value)}
              className="w-24 px-2 py-1 rounded-lg border border-slate-300 bg-white font-bold"
            />
            <label className="inline-flex items-center gap-1 font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={simLateNight}
                onChange={(e) => setSimLateNight(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Late Night
            </label>
          </div>
          <div className="font-bold">
            {!simFee.withinRange ? (
              <span className="text-red-600">Out of {pricing.max_delivery_distance_km} km range</span>
            ) : !simFloor.allowed ? (
              <span className="text-amber-700">
                Fee ₹{simFee.totalDeliveryFee} · Blocked: Add ₹{simFloor.shortfall} more food (Min ₹{simFloor.requiredMin})
              </span>
            ) : (
              <span className="text-[#0c831f]">
                Allowed · Total Delivery Fee ₹{simFee.totalDeliveryFee}
              </span>
            )}
          </div>
        </div>

        {/* Website Media */}
        <div className="pt-3 border-t border-slate-200 space-y-2.5">
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <Image className="w-3.5 h-3.5 text-[#0c831f]" />
            Storefront Hero &amp; Gallery Media Paths
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            <div>
              <label className="block font-bold text-slate-600 mb-1">Hero Background URL</label>
              <input
                type="text"
                value={media.hero_bg_url}
                onChange={(e) => setMedia({ ...media, hero_bg_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">Exterior Photo URL</label>
              <input
                type="text"
                value={media.exterior_photo_url}
                onChange={(e) => setMedia({ ...media, exterior_photo_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">Promo Banner URL</label>
              <input
                type="text"
                value={media.promo_banner_url}
                onChange={(e) => setMedia({ ...media, promo_banner_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">Hero Headline</label>
              <input
                type="text"
                value={media.hero_headline}
                onChange={(e) => setMedia({ ...media, hero_headline: e.target.value })}
                placeholder="Authentic Biryani & Mughlai Kitchen"
                className="w-full px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-bold text-slate-600 mb-1">Admin Alert Emails (comma separated)</label>
              <input
                type="text"
                value={alertEmails}
                onChange={(e) => setAlertEmails(e.target.value)}
                placeholder="owner@limraresturent.in"
                className="w-full px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-xs font-semibold text-slate-700 pt-1">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={storeOnline}
                onChange={(e) => setStoreOnline(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Store Accepting Online Orders
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyNewOrder}
                onChange={(e) => setNotifyNewOrder(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Email Alert on New Online Order
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyLowStock}
                onChange={(e) => setNotifyLowStock(e.target.checked)}
                className="accent-[#0c831f]"
              />
              Low-Stock Email Alerts
            </label>
          </div>
        </div>
      </form>

      {/* Alert Logs */}
      <div className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-3">
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
          <Bell className="w-3.5 h-3.5 text-[#0c831f]" />
          Recent Notification &amp; Watchdog Logs ({logs.length})
        </h4>
        <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 text-xs">
          {logs.slice(0, 20).map((lg, i) => (
            <div key={lg.id || i} className="py-2 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-bold text-slate-900">{lg.subject || lg.event_type}</span>
                <span className="ml-2 text-slate-500">{lg.recipient}</span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                {lg.status || 'logged'}
              </span>
            </div>
          ))}
          {logs.length === 0 && (
            <p className="text-slate-400 py-3">No alert notification logs yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
