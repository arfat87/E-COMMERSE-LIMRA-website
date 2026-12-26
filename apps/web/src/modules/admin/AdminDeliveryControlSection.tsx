import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  computeDistanceDeliveryFee,
  computeHaversineKm,
  DEFAULT_DELIVERY_PARTNER_CONTROLS,
  DEFAULT_DELIVERY_PRICING,
  DEFAULT_SITE_CMS_CONFIG,
  EGRA_ORIGIN,
  evaluateDistanceMinimumOrder,
  formatBillAmount,
  formatRupee,
  normalizeDeliveryPricingConfig,
  normalizeSiteCmsConfig,
  type DeliveryPartnerControls,
  type DeliveryPricingConfig,
} from '@limra/shared';
import {
  Banknote,
  CheckCircle2,
  Compass,
  MapPin,
  Navigation,
  RefreshCw,
  Save,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { apiGet, apiPatch, apiPost } from '../../core/api-client.js';
import { subscribeFleetRealtime } from '../../core/supabase.js';
import { KpiGridSkeleton, TableSkeleton } from './AdminSkeletons.js';
import type { AdminDeliveryPayload, AlertsStateResponse } from './types.js';

export interface AdminDeliveryControlSectionProps {
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

type DeliveryTab = 'dispatch' | 'controls' | 'handover' | 'pricing';

export function AdminDeliveryControlSection({
  onToast,
}: AdminDeliveryControlSectionProps): React.ReactElement {
  const [tab, setTab] = useState<DeliveryTab>('dispatch');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [delivery, setDelivery] = useState<AdminDeliveryPayload | null>(null);
  const [defaultPartnerId, setDefaultPartnerId] = useState('');
  const [assigningMap, setAssigningMap] = useState<Record<string, string>>({});
  const [controls, setControls] = useState<DeliveryPartnerControls>({
    ...DEFAULT_DELIVERY_PARTNER_CONTROLS,
  });
  const [pricing, setPricing] = useState<DeliveryPricingConfig>({
    ...DEFAULT_DELIVERY_PRICING,
  });

  // Live simulator
  const [simKm, setSimKm] = useState('4.2');
  const [simSubtotal, setSimSubtotal] = useState('520');
  const [simLateNight, setSimLateNight] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [delRes, cmsRes, alertsRes] = await Promise.all([
        apiGet<AdminDeliveryPayload>('/api/delivery'),
        apiGet<{ config?: Record<string, unknown> }>('/api/cms').catch(() => null),
        apiGet<AlertsStateResponse>('/api/alerts').catch(() => null),
      ]);
      if (delRes) {
        setDelivery(delRes);
        setDefaultPartnerId(delRes.defaultDeliveryPartnerId || '');
        if (delRes.deliveryControls) {
          setControls({ ...DEFAULT_DELIVERY_PARTNER_CONTROLS, ...delRes.deliveryControls });
        }
        if (delRes.deliveryPricing) {
          setPricing(normalizeDeliveryPricingConfig(delRes.deliveryPricing, DEFAULT_DELIVERY_PRICING));
        }
      }
      if (cmsRes?.config) {
        const norm = normalizeSiteCmsConfig(cmsRes.config, DEFAULT_SITE_CMS_CONFIG);
        if (norm.delivery_controls) {
          setControls(norm.delivery_controls);
        }
      }
      if (alertsRes?.delivery_pricing) {
        setPricing(
          normalizeDeliveryPricingConfig(alertsRes.delivery_pricing, DEFAULT_DELIVERY_PRICING),
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load delivery fleet.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const unsub = subscribeFleetRealtime({
      onRiderLocationUpdated: () => {
        void loadAll();
      },
      onOrderUpdated: () => {
        void loadAll();
      },
      pollFallback: () => loadAll(),
      pollIntervalMs: 15_000,
    });
    return unsub;
  }, [loadAll]);

  const activeDrops = useMemo(
    () =>
      (delivery?.orders || []).filter(
        (o) => !['delivered', 'cancelled'].includes(String(o.status || '').toLowerCase()),
      ),
    [delivery],
  );

  // Cash-Only Handover Ledger (strictly filters delivery_payment_mode === 'cash' and !delivery_settled_at)
  const handoverLedger = useMemo(() => {
    const map = new Map<
      string,
      {
        id: string;
        name: string;
        phone: string;
        unsettledCash: number;
        unsettledCount: number;
        settledCount: number;
      }
    >();

    for (const r of delivery?.riders || []) {
      map.set(r.id, {
        id: r.id,
        name: r.name || r.email || 'Rider',
        phone: r.phone || '',
        unsettledCash: 0,
        unsettledCount: 0,
        settledCount: 0,
      });
    }

    for (const o of delivery?.orders || []) {
      const riderId = o.assigned_delivery_partner_id;
      if (!riderId) continue;
      const statusLower = String(o.status || '').toLowerCase();
      const modeLower = String(o.delivery_payment_mode || '').toLowerCase();
      const rawRec = o as unknown as Record<string, unknown>;
      if (statusLower === 'delivered' && modeLower === 'cash') {
        const cur = map.get(riderId) || {
          id: riderId,
          name: 'Rider',
          phone: '',
          unsettledCash: 0,
          unsettledCount: 0,
          settledCount: 0,
        };
        if (!rawRec['delivery_settled_at']) {
          cur.unsettledCash += Number(rawRec['delivery_collected_amount'] ?? o.total_amount ?? 0);
          cur.unsettledCount += 1;
        } else {
          cur.settledCount += 1;
        }
        map.set(riderId, cur);
      }
    }

    return Array.from(map.values());
  }, [delivery]);

  const totalUnsettledCash = useMemo(
    () => handoverLedger.reduce((sum, r) => sum + r.unsettledCash, 0),
    [handoverLedger],
  );

  const riderLocationList = useMemo(() => {
    const locs = delivery?.riderLocations || {};
    const ridersById = new Map((delivery?.riders || []).map((r) => [r.id, r]));
    return Object.values(locs).map((loc) => {
      const rider = ridersById.get(loc.riderId);
      const distKm = computeHaversineKm(
        EGRA_ORIGIN.lat,
        EGRA_ORIGIN.lng,
        loc.latitude,
        loc.longitude,
      );
      return {
        ...loc,
        riderName: rider?.name || rider?.email || loc.riderId,
        riderPhone: rider?.phone || '',
        distanceFromOriginKm: distKm,
      };
    });
  }, [delivery]);

  const handleAssignPartner = async (orderId: string, partnerId: string) => {
    if (!partnerId) return;
    setSaving(true);
    try {
      await apiPost('/api/delivery', {
        action: 'assign_partner',
        orderId,
        partnerId,
      });
      onToast('Delivery partner assigned.', 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Assignment failed.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDefaultPartner = async () => {
    setSaving(true);
    try {
      await apiPost('/api/delivery', {
        action: 'set_default_partner',
        partnerId: defaultPartnerId || null,
      });
      await apiPatch('/api/cms', {
        config: {
          delivery_controls: controls,
        },
      }).catch(() => null);
      onToast('Default auto-dispatch partner saved.', 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update default partner.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveControls = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiPatch('/api/cms', {
        config: { delivery_controls: controls },
      });
      onToast('Granular Delivery Partner controls saved live!', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save delivery controls.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSettleHandover = async (riderId: string, riderName: string) => {
    setSaving(true);
    try {
      await apiPost('/api/delivery', { action: 'settle_handover', riderId });
      onToast(`Settled cash handover for ${riderName}.`, 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Handover settlement failed.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiPatch('/api/alerts', { delivery_pricing: pricing });
      onToast('Egra distance delivery pricing saved.', 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save Egra pricing.', 'error');
    } finally {
      setSaving(false);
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
    <div className="space-y-4">
      {/* Top KPIs & Sub-Navigation */}
      {loading && !delivery ? (
        <KpiGridSkeleton count={4} />
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Active Deliveries</p>
            <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
              {activeDrops.length}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Online Riders (GPS)</p>
            <p className="text-2xl font-black text-[#0c831f] mt-1 tabular-nums">
              {riderLocationList.length} / {delivery?.riders.length ?? 0}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Unsettled COD Cash</p>
            <p className="text-2xl font-black text-amber-700 mt-1 tabular-nums">
              {formatRupee(totalUnsettledCash)}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-xl p-5">
            <p className="text-[11px] font-bold uppercase text-slate-500">Egra Max Radius</p>
            <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
              {pricing.max_delivery_distance_km} km
            </p>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200/80 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5 text-xs">
          {(
            [
              { key: 'dispatch', label: 'Live Fleet GPS & Dispatch', icon: Navigation },
              { key: 'controls', label: 'Rider Rules & Cash Limits', icon: ShieldCheck },
              { key: 'handover', label: 'Cash-Only Handover Ledger', icon: Banknote },
              { key: 'pricing', label: 'Egra Distance Pricing & Sim', icon: Compass },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  tab === item.key
                    ? 'bg-emerald-50/80 text-[#0c831f] font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Sync Fleet
        </button>
      </div>

      {/* TAB 1: Live Fleet GPS & Active Dispatch */}
      {tab === 'dispatch' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs shadow-2xs">
            <div>
              <h4 className="font-extrabold text-slate-900 flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-[#0c831f]" />
                Default Auto-Dispatch Partner
              </h4>
              <p className="text-slate-500">
                When Auto-Assign is enabled, new delivery orders route directly to this rider.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={controls.auto_assign_default_partner}
                  onChange={(e) =>
                    setControls((prev) => ({
                      ...prev,
                      auto_assign_default_partner: e.target.checked,
                    }))
                  }
                  className="accent-[#0c831f]"
                />
                Auto-Assign ON
              </label>
              <select
                value={defaultPartnerId}
                onChange={(e) => setDefaultPartnerId(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 bg-white font-bold"
              >
                <option value="">— Manual Assignment —</option>
                {(delivery?.riders || []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name || r.email}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveDefaultPartner()}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-extrabold cursor-pointer"
              >
                Save Default
              </button>
            </div>
          </div>

          {/* Live Rider GPS Grid */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-2xs">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-[#0c831f]" />
              Live Rider GPS Telemetry (Origin: Egra {EGRA_ORIGIN.lat.toFixed(4)}, {EGRA_ORIGIN.lng.toFixed(4)})
            </h4>
            {riderLocationList.length === 0 ? (
              <p className="text-xs text-slate-500 py-3">
                No active rider GPS beacons right now. Riders appear automatically when sharing live GPS from `/delivery`.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                {riderLocationList.map((loc) => (
                  <div
                    key={loc.riderId}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-extrabold text-slate-900 truncate">{loc.riderName}</p>
                      <p className="font-mono text-[11px] text-slate-600">
                        {loc.latitude.toFixed(5)}, {loc.longitude.toFixed(5)}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {loc.distanceFromOriginKm !== null
                          ? `${loc.distanceFromOriginKm} km from Egra Kitchen`
                          : 'GPS active'}{' '}
                        · {new Date(loc.updatedAt).toLocaleTimeString('en-IN')}
                      </p>
                    </div>
                    <a
                      href={`https://www.google.com/maps?q=${loc.latitude},${loc.longitude}`}
                      target="_blank"
                      rel="noreferrer"
                      className="px-2.5 py-1.5 rounded-lg bg-[#f0fdf4] border border-emerald-200 text-[11px] font-bold text-[#0c831f] shrink-0 no-underline hover:bg-emerald-100/70"
                    >
                      Map ↗
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Active Delivery Drops Dispatch Table */}
          {loading && !delivery ? (
            <TableSkeleton rows={5} columns={5} />
          ) : (
            <div className="bg-white border border-slate-200/80 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                  Active Delivery Dispatch Queue ({activeDrops.length})
                </h4>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase">
                    <tr>
                      <th className="px-4 py-2.5 font-bold">Order</th>
                      <th className="px-4 py-2.5 font-bold">Customer &amp; Address</th>
                      <th className="px-4 py-2.5 font-bold">Status</th>
                      <th className="px-4 py-2.5 font-bold text-right">Amount</th>
                      <th className="px-4 py-2.5 font-bold text-right">Assign Rider</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeDrops.map((o) => {
                      const selected =
                        assigningMap[o.id] ?? o.assigned_delivery_partner_id ?? '';
                      return (
                        <tr key={o.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-black text-slate-900">
                            #{o.order_number || o.id.slice(0, 6)}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="font-bold text-slate-900">
                              {o.customer_name || 'Guest'} · {o.customer_phone}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate max-w-xs">
                              {o.delivery_address || 'Address pending'}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 uppercase font-bold text-[#0c831f]">
                            {o.delivery_status || o.status}
                          </td>
                          <td className="px-4 py-2.5 text-right font-black tabular-nums text-slate-900">
                            {formatBillAmount(o.total_amount || 0)}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <select
                                value={selected}
                                onChange={(e) =>
                                  setAssigningMap((prev) => ({
                                    ...prev,
                                    [o.id]: e.target.value,
                                  }))
                                }
                                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                              >
                                <option value="">Select Rider…</option>
                                {(delivery?.riders || []).map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {r.name || r.email}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={!selected || saving}
                                onClick={() => void handleAssignPartner(o.id, selected)}
                                className="px-3 py-1.5 rounded-lg bg-[#0c831f] hover:bg-[#096818] disabled:opacity-40 text-white font-bold cursor-pointer"
                              >
                                Assign
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {activeDrops.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                          All delivery orders have been completed.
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

      {/* TAB 2: Granular Delivery Partner Controls */}
      {tab === 'controls' && (
        <form
          onSubmit={handleSaveControls}
          className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-extrabold text-slate-900">
                Granular Delivery Partner Policy &amp; Doorstep Guardrails
              </h4>
              <p className="text-slate-500">
                Enforced server-side on `/api/delivery` and live inside `/delivery` Rider Portal.
              </p>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Save Delivery Rules
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {(
              [
                {
                  key: 'mask_customer_phone',
                  label: 'Mask Customer Phone Digits',
                  hint: 'Hides full 10-digit customer phone in Rider queue (******1234).',
                },
                {
                  key: 'require_gps_on_milestone',
                  label: 'Require GPS Fix on Milestones',
                  hint: 'Blocks picked-up / out-for-delivery / delivered without live GPS.',
                },
                {
                  key: 'allow_cod_collection',
                  label: 'Allow Doorstep Cash (COD) Collection',
                  hint: 'Permits riders to mark COD orders as Cash Collected.',
                },
                {
                  key: 'allow_upi_collection',
                  label: 'Allow Doorstep UPI / UTR Collection',
                  hint: 'Permits riders to record 12-digit UTR or Razorpay link payments.',
                },
                {
                  key: 'auto_assign_default_partner',
                  label: 'Auto-Assign Default Rider on Checkout',
                  hint: 'Automatically routes new delivery orders to default rider.',
                },
              ] as const
            ).map((item) => {
              const checked = Boolean(controls[item.key]);
              return (
                <label
                  key={item.key}
                  className={`p-3.5 rounded-xl border flex items-start gap-2.5 cursor-pointer transition-colors ${
                    checked
                      ? 'bg-[#f0fdf4] border-emerald-200'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setControls((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                    className="mt-0.5 accent-[#0c831f]"
                  />
                  <div>
                    <div className="font-extrabold text-slate-900">{item.label}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{item.hint}</div>
                  </div>
                </label>
              );
            })}

            <div className="p-3.5 rounded-xl border border-slate-200 bg-white">
              <label className="block font-extrabold text-slate-900 mb-1">
                Max Unsettled Cash-in-Hand Limit (₹)
              </label>
              <input
                type="number"
                min={0}
                step={100}
                value={controls.max_cash_in_hand}
                onChange={(e) =>
                  setControls((prev) => ({
                    ...prev,
                    max_cash_in_hand: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-black focus:outline-none focus:border-[#0c831f]"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                0 = unlimited. Blocks new COD cash collection above threshold until settled.
              </p>
            </div>
          </div>
        </form>
      )}

      {/* TAB 3: Cash-Only Handover Reconciliation Ledger */}
      {tab === 'handover' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-2xs">
          <div>
            <h4 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
              <Banknote className="w-4 h-4 text-[#0c831f]" />
              Cash-Only Handover Reconciliation Ledger (`delivery_payment_mode = &apos;cash&apos;`)
            </h4>
            <p className="text-xs text-slate-500">
              Online / Razorpay / UPI doorstep payments are automatically excluded from rider cash liability.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {handoverLedger.map((r) => (
              <div
                key={r.id}
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex items-center justify-between gap-3"
              >
                <div>
                  <p className="font-extrabold text-sm text-slate-900">{r.name}</p>
                  <p className="text-[11px] text-slate-500">
                    {r.unsettledCount} unsettled cash drop(s) · {r.settledCount} settled
                  </p>
                  {controls.max_cash_in_hand > 0 && r.unsettledCash >= controls.max_cash_in_hand && (
                    <span className="inline-block mt-1 px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-bold">
                      Exceeds ₹{controls.max_cash_in_hand} cap
                    </span>
                  )}
                </div>
                <div className="text-right">
                  <p className="text-lg font-black tabular-nums text-slate-900">
                    {formatRupee(r.unsettledCash)}
                  </p>
                  {r.unsettledCash > 0 ? (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSettleHandover(r.id, r.name)}
                      className="mt-1.5 px-3 py-1.5 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white text-xs font-extrabold cursor-pointer"
                    >
                      Settle Cash Handover
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0c831f] mt-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Cleared
                    </span>
                  )}
                </div>
              </div>
            ))}
            {handoverLedger.length === 0 && (
              <p className="text-xs text-slate-500 col-span-full py-4">
                No delivery riders found in staff directory yet.
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Egra Distance Pricing & Live Simulator */}
      {tab === 'pricing' && (
        <form
          onSubmit={handleSavePricing}
          className="bg-white border border-slate-200/80 rounded-xl p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-extrabold text-slate-900">
                Egra Haversine Distance Delivery Pricing &amp; Simulator
              </h4>
              <p className="text-slate-500">
                Origin: Egra ({pricing.origin_lat.toFixed(4)}, {pricing.origin_lng.toFixed(4)}) · Synced with `/api/alerts`
              </p>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-[#0c831f] hover:bg-[#096818] text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Save Egra Pricing
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block font-bold text-slate-600 mb-1">Per km Rate (₹)</label>
              <input
                type="number"
                value={pricing.per_km_rate}
                onChange={(e) => setPricing({ ...pricing, per_km_rate: Number(e.target.value) || 0 })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">Min Delivery Fee (₹)</label>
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
                  setPricing({
                    ...pricing,
                    max_delivery_distance_km: Number(e.target.value) || 15,
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">Free Delivery Above (₹)</label>
              <input
                type="number"
                value={pricing.free_delivery_above}
                onChange={(e) =>
                  setPricing({ ...pricing, free_delivery_above: Number(e.target.value) || 0 })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-600 mb-1">Min Food &gt;5 km (₹)</label>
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
              <label className="block font-bold text-slate-600 mb-1">Min Food &gt;10 km (₹)</label>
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
              <label className="block font-bold text-slate-600 mb-1">Late Night Surcharge (₹)</label>
              <input
                type="number"
                value={pricing.late_night_surcharge}
                onChange={(e) =>
                  setPricing({ ...pricing, late_night_surcharge: Number(e.target.value) || 0 })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-300 font-bold"
              />
            </div>
            <label className="flex items-center gap-2 pt-5 font-bold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={pricing.late_night_enabled}
                onChange={(e) => setPricing({ ...pricing, late_night_enabled: e.target.checked })}
                className="accent-[#0c831f]"
              />
              Late Night (22:00–05:00 IST)
            </label>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-extrabold text-slate-900">Live Simulator:</span>
              <input
                type="number"
                step="0.5"
                value={simKm}
                onChange={(e) => setSimKm(e.target.value)}
                className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
              />
              <span className="text-slate-500">km · Food Subtotal ₹</span>
              <input
                type="number"
                value={simSubtotal}
                onChange={(e) => setSimSubtotal(e.target.value)}
                className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
              />
              <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={simLateNight}
                  onChange={(e) => setSimLateNight(e.target.checked)}
                  className="accent-[#0c831f]"
                />
                Late Night IST
              </label>
            </div>
            <div className="font-bold">
              {!simFee.withinRange ? (
                <span className="text-red-600">
                  Out of {pricing.max_delivery_distance_km} km delivery range
                </span>
              ) : !simFloor.allowed ? (
                <span className="text-amber-700">
                  {simFee.breakdownLabel} · Blocked: Add ₹{simFloor.shortfall} more food (Min ₹
                  {simFloor.requiredMin})
                </span>
              ) : (
                <span className="text-[#0c831f]">
                  Allowed · {simFee.breakdownLabel}
                </span>
              )}
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
