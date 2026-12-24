import React, { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_WEBSITE_MEDIA,
  SAC_RESTAURANT_SERVICE,
  validateFssai,
  validateGstin,
  type DeliveryPricingConfig,
  type WebsiteMediaConfig,
} from '@limra/shared';
import { Bell, Image, MapPin, Save, Settings } from 'lucide-react';
import { apiGet, apiPatch, apiPost } from '../../core/api-client.js';
import type { PrinterSettingsRecord } from '../../core/module-types.js';
import { supabase } from '../../core/supabase.js';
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
  const [restaurantAddress, setRestaurantAddress] = useState(
    printerSettings.restaurant_address || '',
  );
  const [restaurantPhone, setRestaurantPhone] = useState(
    printerSettings.restaurant_phone || '',
  );
  const [gstin, setGstin] = useState(
    printerSettings.restaurant_gstin || printerSettings.gstin || '',
  );
  const [fssai, setFssai] = useState(
    printerSettings.restaurant_fssai || printerSettings.fssai || '',
  );
  const [upiId, setUpiId] = useState(printerSettings.bill_upi_id || '');
  const [cgstRate, setCgstRate] = useState(String(printerSettings.cgst_rate ?? 2.5));
  const [sgstRate, setSgstRate] = useState(String(printerSettings.sgst_rate ?? 2.5));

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
      const res = await apiGet<AlertsStateResponse>('/api/alerts');
      if (res?.settings) {
        setAlertEmails((res.settings.admin_alert_emails || []).join(', '));
        setNotifyNewOrder(res.settings.notify_on_new_online_order !== false);
        setNotifyLowStock(res.settings.notify_on_low_stock !== false);
        setStoreOnline(res.settings.store_accepting_online_orders !== false);
      }
      if (res?.delivery_pricing) setPricing(res.delivery_pricing);
      if (res?.website_media) setMedia(res.website_media);
      if (Array.isArray(res?.logs)) setLogs(res.logs);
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
        restaurant_name: restaurantName.trim() || 'LIMRA RESTAURANT',
        restaurant_address: restaurantAddress.trim(),
        restaurant_phone: restaurantPhone.trim(),
        restaurant_gstin: cleanGstin,
        restaurant_fssai: cleanFssai,
        gstin: cleanGstin,
        fssai: cleanFssai,
        sac_code: SAC_RESTAURANT_SERVICE,
        bill_upi_id: upiId.trim(),
        cgst_rate: Number(cgstRate) || 2.5,
        sgst_rate: Number(sgstRate) || 2.5,
      };
      const { data: existing } = await supabase
        .from('printer_settings')
        .select('id')
        .limit(1)
        .maybeSingle();
      if (existing?.id) {
        const { error } = await supabase
          .from('printer_settings')
          .update(patch)
          .eq('id', existing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('printer_settings').insert([{ id: 'default', ...patch }]);
        if (error) throw error;
      }
      onUpdatedPrinterSettings({ ...printerSettings, ...patch });
      onToast('Restaurant GSTIN, FSSAI & UPI settings saved.', 'success');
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

  return (
    <div className="space-y-5">
      {/* Regulatory GSTIN / FSSAI / UPI */}
      <form
        onSubmit={handleSaveRegulatoryAndPrinter}
        className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-stone-900 flex items-center gap-2">
            <Settings className="w-4 h-4 text-[#C8860A]" />
            Restaurant Regulatory, GST (SAC {SAC_RESTAURANT_SERVICE}) &amp; UPI Settings
          </h3>
          <button
            type="submit"
            disabled={savingAll}
            className="px-4 py-2 rounded-xl bg-[#C8860A] hover:bg-[#A16207] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            Save Regulatory
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block font-bold text-stone-600 mb-1">Restaurant Name</label>
            <input
              type="text"
              value={restaurantName}
              onChange={(e) => setRestaurantName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-stone-300"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">Phone</label>
            <input
              type="text"
              value={restaurantPhone}
              onChange={(e) => setRestaurantPhone(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-stone-300"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">GSTIN (15 chars)</label>
            <input
              type="text"
              maxLength={15}
              value={gstin}
              onChange={(e) => setGstin(e.target.value.toUpperCase())}
              placeholder="19ABCDE1234F1Z5"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-mono uppercase"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">FSSAI (14 digits)</label>
            <input
              type="text"
              maxLength={14}
              value={fssai}
              onChange={(e) => setFssai(e.target.value.replace(/\D/g, ''))}
              placeholder="12824001000123"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-mono"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-bold text-stone-600 mb-1">Address</label>
            <input
              type="text"
              value={restaurantAddress}
              onChange={(e) => setRestaurantAddress(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-stone-300"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">UPI VPA (bill_upi_id)</label>
            <input
              type="text"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="limra@okicici"
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-mono"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-bold text-stone-600 mb-1">CGST %</label>
              <input
                type="number"
                step="0.1"
                value={cgstRate}
                onChange={(e) => setCgstRate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
              />
            </div>
            <div>
              <label className="block font-bold text-stone-600 mb-1">SGST %</label>
              <input
                type="number"
                step="0.1"
                value={sgstRate}
                onChange={(e) => setSgstRate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
              />
            </div>
          </div>
        </div>
      </form>

      {/* Alerts, Egra Delivery Pricing & Website Media */}
      <form
        onSubmit={handleSaveAlertsPricingMedia}
        className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-stone-900 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#C8860A]" />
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
              className="px-3 py-1.5 rounded-xl border border-stone-300 text-xs font-bold cursor-pointer"
            >
              Send Test Alert
            </button>
            <button
              type="submit"
              disabled={savingAll}
              className="px-4 py-2 rounded-xl bg-stone-900 text-white text-xs font-extrabold cursor-pointer"
            >
              Save Pricing, Media &amp; Alerts
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <div>
            <label className="block font-bold text-stone-600 mb-1">₹ / km Rate</label>
            <input
              type="number"
              value={pricing.per_km_rate}
              onChange={(e) => setPricing({ ...pricing, per_km_rate: Number(e.target.value) || 0 })}
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">Min Fee (₹)</label>
            <input
              type="number"
              value={pricing.min_delivery_fee}
              onChange={(e) =>
                setPricing({ ...pricing, min_delivery_fee: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">Max Radius (km)</label>
            <input
              type="number"
              value={pricing.max_delivery_distance_km}
              onChange={(e) =>
                setPricing({ ...pricing, max_delivery_distance_km: Number(e.target.value) || 15 })
              }
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">Min Order &gt;5km (₹)</label>
            <input
              type="number"
              value={pricing.min_order_above_5km}
              onChange={(e) =>
                setPricing({ ...pricing, min_order_above_5km: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">Min Order &gt;10km (₹)</label>
            <input
              type="number"
              value={pricing.min_order_above_10km}
              onChange={(e) =>
                setPricing({ ...pricing, min_order_above_10km: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-stone-600 mb-1">Late Night Fee (₹)</label>
            <input
              type="number"
              value={pricing.late_night_surcharge}
              onChange={(e) =>
                setPricing({ ...pricing, late_night_surcharge: Number(e.target.value) || 0 })
              }
              className="w-full px-3 py-2 rounded-xl border border-stone-300 font-bold"
            />
          </div>
        </div>

        {/* Website Media */}
        <div className="pt-3 border-t border-stone-200 space-y-2.5">
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
            <Image className="w-3.5 h-3.5 text-[#C8860A]" />
            Storefront Hero &amp; Gallery Media Paths
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            <div>
              <label className="block font-bold text-stone-600 mb-1">Hero Background URL</label>
              <input
                type="text"
                value={media.hero_bg_url}
                onChange={(e) => setMedia({ ...media, hero_bg_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-stone-300 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-stone-600 mb-1">Exterior Photo URL</label>
              <input
                type="text"
                value={media.exterior_photo_url}
                onChange={(e) => setMedia({ ...media, exterior_photo_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-stone-300 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-stone-600 mb-1">Promo Banner URL</label>
              <input
                type="text"
                value={media.promo_banner_url}
                onChange={(e) => setMedia({ ...media, promo_banner_url: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-stone-300 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-stone-600 mb-1">Hero Headline</label>
              <input
                type="text"
                value={media.hero_headline}
                onChange={(e) => setMedia({ ...media, hero_headline: e.target.value })}
                placeholder="Authentic Biryani & Mughlai Kitchen"
                className="w-full px-3 py-2 rounded-xl border border-stone-300"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-bold text-stone-600 mb-1">Admin Alert Emails (comma separated)</label>
              <input
                type="text"
                value={alertEmails}
                onChange={(e) => setAlertEmails(e.target.value)}
                placeholder="owner@limraresturent.in"
                className="w-full px-3 py-2 rounded-xl border border-stone-300"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-xs font-semibold pt-1">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={storeOnline}
                onChange={(e) => setStoreOnline(e.target.checked)}
              />
              Store Accepting Online Orders
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={notifyNewOrder}
                onChange={(e) => setNotifyNewOrder(e.target.checked)}
              />
              Email Alert on New Online Order
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={notifyLowStock}
                onChange={(e) => setNotifyLowStock(e.target.checked)}
              />
              Low-Stock Email Alerts
            </label>
          </div>
        </div>
      </form>

      {/* Alert Logs */}
      <div className="bg-white border border-[#E7E0D6] rounded-2xl p-4 space-y-2">
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
          <Bell className="w-3.5 h-3.5 text-[#C8860A]" />
          Recent Notification &amp; Watchdog Logs ({logs.length})
        </h4>
        <div className="max-h-52 overflow-y-auto divide-y divide-stone-100 text-xs">
          {logs.slice(0, 20).map((lg, i) => (
            <div key={lg.id || i} className="py-2 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-bold text-stone-900">{lg.subject || lg.event_type}</span>
                <span className="ml-2 text-stone-500">{lg.recipient}</span>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-700">
                {lg.status || 'logged'}
              </span>
            </div>
          ))}
          {logs.length === 0 && (
            <p className="text-stone-400 py-3">No alert notification logs yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
