import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  LocateFixed,
  MapPin,
  Moon,
  Navigation,
  X,
} from 'lucide-react';
import {
  computeDistanceDeliveryFee,
  computeHaversineKm,
  DEFAULT_DELIVERY_PRICING,
  EGRA_ORIGIN,
  evaluateDistanceMinimumOrder,
  isLateNightIst,
  parseValidGpsPair,
  type DeliveryPricingConfig,
} from '@limra/shared';
import type { ActiveDeliveryLocation, DeliveryAreaRecord, SavedAddressRecord } from './types.js';

export const PRESET_EGRA_AREAS: Array<{
  name: string;
  km: number;
  lat: number;
  lng: number;
}> = [
  { name: 'Egra Town / Nimtala (Near Restaurant)', km: 0.8, lat: 21.864, lng: 87.482 },
  { name: 'Egra Bus Stand / College More', km: 2.2, lat: 21.874, lng: 87.493 },
  { name: 'Jerthan / Solpatta', km: 3.6, lat: 21.842, lng: 87.456 },
  { name: 'Alangiri', km: 4.5, lat: 21.832, lng: 87.495 },
  { name: 'Kudi / Kasba Gola', km: 7.2, lat: 21.898, lng: 87.528 },
  { name: 'Dobandhi / Boita', km: 8.5, lat: 21.815, lng: 87.425 },
  { name: 'Mohanpur', km: 12.2, lat: 21.848, lng: 87.362 },
  { name: 'Rajnagar / Atla', km: 13.8, lat: 21.945, lng: 87.565 },
];

export interface DistanceTierBannerProps {
  location: ActiveDeliveryLocation;
  foodSubtotal: number;
  pricingConfig: DeliveryPricingConfig;
  orderMode: 'delivery' | 'pickup';
  onOpenLocationPicker: () => void;
  onSwitchToPickup?: () => void;
  compact?: boolean;
}

export const DistanceTierBanner: React.FC<DistanceTierBannerProps> = ({
  location,
  foodSubtotal,
  pricingConfig,
  orderMode,
  onOpenLocationPicker,
  onSwitchToPickup,
  compact = false,
}) => {
  const cfg = pricingConfig || DEFAULT_DELIVERY_PRICING;
  const distKm = useMemo(() => {
    const gps = parseValidGpsPair(location.latitude, location.longitude);
    if (gps) {
      return computeHaversineKm(gps.latitude, gps.longitude, cfg.origin_lat, cfg.origin_lng);
    }
    return location.distanceKm;
  }, [location.latitude, location.longitude, location.distanceKm, cfg.origin_lat, cfg.origin_lng]);

  const feeBreakdown = useMemo(
    () =>
      computeDistanceDeliveryFee({
        latitude: location.latitude,
        longitude: location.longitude,
        distanceKm: distKm,
        subtotal: foodSubtotal,
        config: cfg,
      }),
    [location.latitude, location.longitude, distKm, foodSubtotal, cfg],
  );

  const minCheck = useMemo(
    () =>
      evaluateDistanceMinimumOrder({
        distanceKm: feeBreakdown.distanceKm,
        foodSubtotal,
        config: cfg,
      }),
    [feeBreakdown.distanceKm, foodSubtotal, cfg],
  );

  const lateNightNow =
    cfg.late_night_enabled &&
    isLateNightIst(new Date(), cfg.late_night_start_hour, cfg.late_night_end_hour);

  const outOfRadius =
    orderMode === 'delivery' &&
    feeBreakdown.distanceKm !== null &&
    !feeBreakdown.withinRange;

  const minUnmet = orderMode === 'delivery' && !outOfRadius && !minCheck.allowed;

  return (
    <div
      data-testid="distance-tier-banner"
      className={`rounded-2xl border p-3 sm:p-3.5 transition-colors ${
        outOfRadius
          ? 'bg-red-50 border-red-200 text-red-900'
          : minUnmet
            ? 'bg-amber-50 border-amber-300 text-amber-950'
            : 'bg-white border-[#e2e8f0] text-[#0f172a] shadow-2xs'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {outOfRadius || minUnmet ? (
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          ) : (
            <span className="w-8 h-8 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] flex items-center justify-center shrink-0">
              <MapPin className="w-4 h-4" />
            </span>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold">
              <span>
                {feeBreakdown.distanceKm !== null
                  ? `${feeBreakdown.distanceKm.toFixed(1)} km from LIMRA Egra`
                  : 'Delivery Tiers from LIMRA Egra'}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold">
                ₹{cfg.per_km_rate}/km (max {cfg.max_delivery_distance_km} km)
              </span>
              {lateNightNow && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-900 text-amber-200 text-[10px] font-bold">
                  <Moon className="w-3 h-3" />
                  +₹{cfg.late_night_surcharge} Late Night (22:00–05:00 IST)
                </span>
              )}
            </div>
            {!compact && (
              <p className="text-[11px] text-[#64748b] mt-0.5">
                <strong className="text-[#0f172a]">0–5 km:</strong> ₹{cfg.per_km_rate}/km (no min) &middot;{' '}
                <strong className="text-[#0f172a]">&gt;5–10 km:</strong> ₹{cfg.min_order_above_5km} min food subtotal &middot;{' '}
                <strong className="text-[#0f172a]">&gt;10–15 km:</strong> ₹{cfg.min_order_above_10km.toLocaleString('en-IN')} min food
                subtotal &middot; <strong className="text-[#0f172a]">&gt;15 km:</strong> Pickup only
                {!lateNightNow && cfg.late_night_enabled
                  ? ` · +₹${cfg.late_night_surcharge} late-night (10 PM–5 AM IST)`
                  : ''}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenLocationPicker}
          className="px-3 py-1.5 rounded-xl bg-[#f0fdf4] hover:bg-[#dcfce7] border border-[#bbf7d0] text-[#0c831f] text-[11px] font-extrabold cursor-pointer shrink-0 transition-colors"
        >
          {feeBreakdown.distanceKm !== null ? 'Change Location' : 'Set GPS Location'}
        </button>
      </div>

      {outOfRadius && (
        <div className="mt-2 pt-2 border-t border-red-200 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-red-700">
          <span>
            Location is {feeBreakdown.distanceKm?.toFixed(1)} km away — outside our {cfg.max_delivery_distance_km} km
            delivery radius.
          </span>
          {onSwitchToPickup && (
            <button
              type="button"
              onClick={onSwitchToPickup}
              className="px-3 py-1 rounded-lg bg-red-600 text-white text-[11px] font-bold cursor-pointer"
            >
              Switch to Self-Pickup
            </button>
          )}
        </div>
      )}

      {minUnmet && (
        <div className="mt-2 pt-2 border-t border-amber-200 text-xs font-semibold text-amber-900">
          {minCheck.message}
        </div>
      )}

      {!outOfRadius && !minUnmet && feeBreakdown.distanceKm !== null && orderMode === 'delivery' && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[#0c831f]">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{feeBreakdown.breakdownLabel}</span>
          {minCheck.requiredMin > 0 && (
            <span className="text-[#64748b]">
              · Min ₹{minCheck.requiredMin} met ({minCheck.tierLabel})
            </span>
          )}
        </div>
      )}
    </div>
  );
};

interface LocationPickerModalProps {
  open: boolean;
  onClose: () => void;
  location: ActiveDeliveryLocation;
  pricingConfig: DeliveryPricingConfig;
  deliveryAreas: DeliveryAreaRecord[];
  savedAddresses: SavedAddressRecord[];
  foodSubtotal: number;
  onApplyLocation: (next: ActiveDeliveryLocation) => void;
}

export const LocationPickerModal: React.FC<LocationPickerModalProps> = ({
  open,
  onClose,
  location,
  pricingConfig,
  deliveryAreas,
  savedAddresses,
  foodSubtotal,
  onApplyLocation,
}) => {
  const cfg = pricingConfig || DEFAULT_DELIVERY_PRICING;
  const [draft, setDraft] = useState<ActiveDeliveryLocation>(location);
  const [latInput, setLatInput] = useState<string>(
    location.latitude !== null ? String(location.latitude) : String(EGRA_ORIGIN.lat),
  );
  const [lngInput, setLngInput] = useState<string>(
    location.longitude !== null ? String(location.longitude) : String(EGRA_ORIGIN.lng),
  );
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [showAdvancedGps, setShowAdvancedGps] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(location);
      setLatInput(location.latitude !== null ? String(location.latitude) : '');
      setLngInput(location.longitude !== null ? String(location.longitude) : '');
      setGeoError(null);
      setShowAdvancedGps(false);
    }
  }, [open, location]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const parsedGps = useMemo(() => parseValidGpsPair(latInput, lngInput), [latInput, lngInput]);

  const liveDistanceKm = useMemo(() => {
    if (parsedGps) {
      return computeHaversineKm(parsedGps.latitude, parsedGps.longitude, cfg.origin_lat, cfg.origin_lng);
    }
    return draft.distanceKm;
  }, [parsedGps, draft.distanceKm, cfg.origin_lat, cfg.origin_lng]);

  const feePreview = useMemo(
    () =>
      computeDistanceDeliveryFee({
        latitude: parsedGps?.latitude ?? null,
        longitude: parsedGps?.longitude ?? null,
        distanceKm: liveDistanceKm,
        subtotal: foodSubtotal,
        config: cfg,
      }),
    [parsedGps, liveDistanceKm, foodSubtotal, cfg],
  );

  const minPreview = useMemo(
    () =>
      evaluateDistanceMinimumOrder({
        distanceKm: feePreview.distanceKm,
        foodSubtotal,
        config: cfg,
      }),
    [feePreview.distanceKm, foodSubtotal, cfg],
  );

  const combinedAreas = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = PRESET_EGRA_AREAS.map((a) => ({
      name: a.name,
      km: a.km,
      lat: a.lat,
      lng: a.lng,
    }));
    for (const dbArea of deliveryAreas || []) {
      if (!list.some((x) => x.name.toLowerCase().includes(dbArea.name.toLowerCase()))) {
        list.push({
          name: dbArea.name,
          km: Math.max(1, Math.round(((Number(dbArea.delivery_fee) || 20) / Math.max(1, cfg.per_km_rate)) * 10) / 10),
          lat: cfg.origin_lat,
          lng: cfg.origin_lng,
        });
      }
    }
    return q ? list.filter((a) => a.name.toLowerCase().includes(q)) : list;
  }, [deliveryAreas, searchTerm, cfg.per_km_rate, cfg.origin_lat, cfg.origin_lng]);

  if (!open) return null;

  const handleUseCurrentGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoError('GPS geolocation is not supported on this browser. Pick an area or enter coordinates below.');
      return;
    }
    setGeoLoading(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const dist = computeHaversineKm(lat, lng, cfg.origin_lat, cfg.origin_lng);
        setLatInput(String(lat));
        setLngInput(String(lng));
        setDraft((prev) => ({
          ...prev,
          latitude: lat,
          longitude: lng,
          distanceKm: dist,
          locationVerified: true,
          label: prev.label || 'Current GPS Pin',
          areaName: prev.areaName || 'GPS Verified Pin',
        }));
        setGeoLoading(false);
      },
      (err) => {
        setGeoLoading(false);
        setGeoError(err.message || 'Unable to access GPS. Please allow location permission or pick an area.');
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const handlePickArea = (area: { name: string; km: number; lat: number; lng: number }) => {
    const dist = computeHaversineKm(area.lat, area.lng, cfg.origin_lat, cfg.origin_lng) ?? area.km;
    setLatInput(String(area.lat));
    setLngInput(String(area.lng));
    setDraft((prev) => ({
      ...prev,
      label: area.name,
      areaName: area.name,
      delivery_address: prev.delivery_address || area.name,
      latitude: area.lat,
      longitude: area.lng,
      distanceKm: dist,
      locationVerified: true,
    }));
  };

  const handlePickSaved = (addr: SavedAddressRecord) => {
    const gps = parseValidGpsPair(addr.latitude, addr.longitude);
    const dist = gps ? computeHaversineKm(gps.latitude, gps.longitude, cfg.origin_lat, cfg.origin_lng) : null;
    setLatInput(gps ? String(gps.latitude) : '');
    setLngInput(gps ? String(gps.longitude) : '');
    setDraft({
      label: addr.label || 'Saved',
      areaName: addr.delivery_area || addr.label || 'Saved Address',
      delivery_address: addr.address_line || addr.address || '',
      landmark: addr.landmark || '',
      delivery_notes: addr.delivery_notes || '',
      latitude: gps?.latitude ?? null,
      longitude: gps?.longitude ?? null,
      distanceKm: dist,
      locationVerified: Boolean(gps || addr.location_verified),
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const gps = parseValidGpsPair(latInput, lngInput);
    const dist = gps
      ? computeHaversineKm(gps.latitude, gps.longitude, cfg.origin_lat, cfg.origin_lng)
      : draft.distanceKm;
    onApplyLocation({
      ...draft,
      label: draft.areaName || draft.delivery_address || draft.label || 'Egra Delivery',
      latitude: gps?.latitude ?? null,
      longitude: gps?.longitude ?? null,
      distanceKm: dist,
      locationVerified: Boolean(gps || draft.locationVerified),
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="location-picker-title"
        className="w-full max-w-xl bg-white rounded-3xl border border-[#e2e8f0] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
      >
        <div className="px-5 py-4 border-b border-[#e2e8f0] flex items-center justify-between bg-[#f8fafc]">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] flex items-center justify-center text-[#0c831f]">
              <Navigation className="w-4 h-4" />
            </span>
            <div>
              <h3 id="location-picker-title" className="text-base font-extrabold text-[#0f172a]">
                Select Delivery Location
              </h3>
              <p className="text-[11px] text-[#64748b]">
                Origin: LIMRA Egra ({cfg.origin_lat.toFixed(4)}, {cfg.origin_lng.toFixed(4)}) &middot; ₹
                {cfg.per_km_rate}/km
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close location picker"
            className="w-8 h-8 rounded-full hover:bg-slate-200/70 flex items-center justify-center text-slate-500 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4 overflow-y-auto">
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={handleUseCurrentGps}
              disabled={geoLoading}
              className="flex-1 py-2.5 px-4 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 transition-colors"
            >
              <LocateFixed className="w-4 h-4" />
              <span>{geoLoading ? 'Detecting GPS…' : 'Use Current GPS Location'}</span>
            </button>
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search Egra area / village…"
              className="flex-1 px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] focus:bg-white text-xs font-medium text-[#0f172a]"
            />
          </div>

          {geoError && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
              {geoError}
            </div>
          )}

          {savedAddresses.length > 0 && (
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#64748b] mb-1.5">
                Saved Addresses
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {savedAddresses.map((addr) => (
                  <button
                    key={addr.id}
                    type="button"
                    onClick={() => handlePickSaved(addr)}
                    className="text-left p-2.5 rounded-xl border border-[#e2e8f0] hover:border-[#0c831f] bg-[#f8fafc] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[#0f172a]">{addr.label}</span>
                      {addr.is_default && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#f0fdf4] border border-[#bbf7d0] text-[#0c831f] font-bold">
                          Default
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#64748b] truncate mt-0.5">{addr.address_line}</p>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#64748b] mb-1.5">
              Quick Egra Areas &amp; Distance Tiers
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
              {combinedAreas.map((area) => (
                <button
                  key={area.name}
                  type="button"
                  title={area.name}
                  onClick={() => handlePickArea(area)}
                  className={`min-w-0 text-left px-3 py-2 rounded-xl border text-xs transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                    draft.areaName === area.name
                      ? 'bg-[#f0fdf4] border-[#0c831f] text-[#0f172a] font-bold'
                      : 'bg-white border-[#e2e8f0] hover:bg-[#f8fafc] text-slate-700'
                  }`}
                >
                  <span className="min-w-0 leading-snug break-words">{area.name}</span>
                  <span className="text-[10px] font-bold text-[#0c831f] shrink-0 whitespace-nowrap">
                    ~{area.km} km
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                1. Street / House / Area (Delivery Address)
              </label>
              <input
                type="text"
                required
                value={draft.delivery_address}
                onChange={(e) => setDraft((p) => ({ ...p, delivery_address: e.target.value }))}
                placeholder="House No, Para, Road, Egra"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-xs font-medium text-[#0f172a]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                2. Landmark
              </label>
              <input
                type="text"
                value={draft.landmark}
                onChange={(e) => setDraft((p) => ({ ...p, landmark: e.target.value }))}
                placeholder="Near temple / school / chowk"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-xs font-medium text-[#0f172a]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                3. Delivery Notes
              </label>
              <input
                type="text"
                value={draft.delivery_notes}
                onChange={(e) => setDraft((p) => ({ ...p, delivery_notes: e.target.value }))}
                placeholder="Call on arrival / gate code"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-xs font-medium text-[#0f172a]"
              />
            </div>

            <div className="sm:col-span-2 pt-1">
              <button
                type="button"
                aria-expanded={showAdvancedGps}
                onClick={() => setShowAdvancedGps((prev) => !prev)}
                className="w-full px-3 py-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] hover:bg-slate-100 text-[11px] font-bold text-slate-700 flex items-center justify-between cursor-pointer transition-colors"
              >
                <span>Advanced GPS (Coordinates)</span>
                {showAdvancedGps ? (
                  <ChevronUp className="w-4 h-4 text-slate-500" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-500" />
                )}
              </button>
              {showAdvancedGps && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2 p-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]">
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                      4a. GPS Latitude
                    </label>
                    <input
                      type="number"
                      step="0.000001"
                      value={latInput}
                      onChange={(e) => setLatInput(e.target.value)}
                      placeholder="21.860307"
                      className="w-full px-3.5 py-2 rounded-xl border border-[#e2e8f0] bg-white text-xs font-mono text-[#0f172a]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                      4b. GPS Longitude
                    </label>
                    <input
                      type="number"
                      step="0.000001"
                      value={lngInput}
                      onChange={(e) => setLngInput(e.target.value)}
                      placeholder="87.479380"
                      className="w-full px-3.5 py-2 rounded-xl border border-[#e2e8f0] bg-white text-xs font-mono text-[#0f172a]"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div
            className={`p-3 rounded-2xl border text-xs space-y-1 ${
              !feePreview.withinRange
                ? 'bg-red-50 border-red-200 text-red-800'
                : !minPreview.allowed
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-[#f0fdf4] border-[#bbf7d0] text-emerald-900'
            }`}
          >
            <div className="font-extrabold flex items-center justify-between">
              <span>
                {feePreview.distanceKm !== null
                  ? `Estimated Distance: ${feePreview.distanceKm.toFixed(1)} km`
                  : 'Select an area or pin GPS to calculate distance'}
              </span>
              <span>{feePreview.totalDeliveryFee > 0 ? `Fee ₹${feePreview.totalDeliveryFee}` : ''}</span>
            </div>
            <p className="text-[11px]">{feePreview.breakdownLabel}</p>
            {minPreview.requiredMin > 0 && (
              <p className="text-[11px] font-semibold">
                {minPreview.tierLabel}: Minimum food order ₹{minPreview.requiredMin} (excluding delivery &amp; GST)
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-[#e2e8f0] text-xs font-bold text-slate-700 hover:bg-[#f8fafc] cursor-pointer transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2.5 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer transition-colors"
            >
              Confirm Delivery Location
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
