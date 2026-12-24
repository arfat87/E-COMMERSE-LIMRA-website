import React, { useMemo } from 'react';
import { buildGoogleMapsDirectionsUrl, EGRA_ORIGIN } from '@limra/shared';
import { Compass, MapPin, Navigation, Radio, Square } from 'lucide-react';
import {
  computeDistanceAndEtaKm,
  extractOrderCoords,
  formatInr,
  resolveOrderDeliveryBreakdown,
  type DeliveryOrderRecord,
  type RiderGpsState,
} from './types.js';

export interface DeliveryLiveMapProps {
  activeOrders: DeliveryOrderRecord[];
  focusedOrder: DeliveryOrderRecord | null;
  onSelectOrder: (orderId: string) => void;
  riderGps: RiderGpsState | null;
  gpsTracking: boolean;
  gpsError: string;
  onToggleGps: () => void;
  origin: { lat: number; lng: number };
  realtimeStatus: 'SUBSCRIBED' | 'FALLBACK_POLLING' | 'CLOSED';
}

export function DeliveryLiveMap({
  activeOrders,
  focusedOrder,
  onSelectOrder,
  riderGps,
  gpsTracking,
  gpsError,
  onToggleGps,
  origin = EGRA_ORIGIN,
  realtimeStatus,
}: DeliveryLiveMapProps): React.ReactElement {
  const riderCoords = riderGps
    ? { lat: riderGps.lat, lng: riderGps.lng }
    : origin;

  const custCoords = useMemo(
    () => (focusedOrder ? extractOrderCoords(focusedOrder) : null),
    [focusedOrder],
  );

  const mapsDirectionUrl = useMemo(() => {
    if (!focusedOrder) return null;
    if (custCoords) {
      return `https://www.google.com/maps/dir/?api=1&origin=${riderCoords.lat},${riderCoords.lng}&destination=${custCoords.lat},${custCoords.lng}&travelmode=driving`;
    }
    return buildGoogleMapsDirectionsUrl(focusedOrder);
  }, [focusedOrder, custCoords, riderCoords.lat, riderCoords.lng]);

  const embedMapUrl = useMemo(() => {
    if (custCoords) {
      return `https://maps.google.com/maps?q=${custCoords.lat},${custCoords.lng}&z=16&output=embed`;
    }
    if (riderGps) {
      return `https://maps.google.com/maps?q=${riderGps.lat},${riderGps.lng}&z=15&output=embed`;
    }
    return `https://maps.google.com/maps?q=${origin.lat},${origin.lng}&z=14&output=embed`;
  }, [custCoords, riderGps, origin.lat, origin.lng]);

  const distEta = useMemo(
    () => (focusedOrder ? computeDistanceAndEtaKm(focusedOrder, riderCoords) : null),
    [focusedOrder, riderCoords],
  );

  const feeInfo = useMemo(
    () => (focusedOrder ? resolveOrderDeliveryBreakdown(focusedOrder, undefined, origin) : null),
    [focusedOrder, origin],
  );

  return (
    <section
      className="rounded-2xl border border-[#e7e0d6] bg-white p-4 shadow-xs space-y-3"
      aria-label="Live delivery GPS navigation"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-sm font-extrabold text-stone-900">
            <Compass className="h-4 w-4 text-[#c8860a]" />
            Live Route &amp; Rider GPS
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
              gpsTracking && riderGps
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : gpsError
                  ? 'bg-red-50 text-red-700 border border-red-200'
                  : 'bg-stone-100 text-stone-600 border border-stone-200'
            }`}
          >
            <Radio className="h-3 w-3" />
            {gpsTracking && riderGps
              ? `Live GPS${riderGps.accuracy ? ` ±${Math.round(riderGps.accuracy)}m` : ''}`
              : gpsError
                ? gpsError
                : riderGps
                  ? `Cached (${riderGps.lat.toFixed(4)}, ${riderGps.lng.toFixed(4)})`
                  : 'GPS Standby'}
          </span>
          <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
            {realtimeStatus === 'SUBSCRIBED' ? 'Realtime Fleet Sync' : 'HTTP Sync'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleGps}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer ${
              gpsTracking
                ? 'bg-red-600 text-white hover:bg-red-700'
                : 'bg-[#c8860a] text-white hover:bg-[#a16207]'
            }`}
          >
            {gpsTracking ? (
              <>
                <Square className="h-3.5 w-3.5" /> Stop Live GPS
              </>
            ) : (
              <>
                <Navigation className="h-3.5 w-3.5" /> 1-Tap Live GPS
              </>
            )}
          </button>

          {mapsDirectionUrl && (
            <a
              href={mapsDirectionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-300 bg-sky-50 px-3.5 py-2 text-xs font-bold text-sky-800 hover:bg-sky-100 no-underline"
            >
              <MapPin className="h-3.5 w-3.5" /> Turn-by-Turn Google Maps
            </a>
          )}
        </div>
      </div>

      {activeOrders.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {activeOrders.slice(0, 6).map((o) => {
            const isSelected = focusedOrder && String(focusedOrder.id) === String(o.id);
            const num = o.order_number || String(o.id).slice(0, 6);
            return (
              <button
                key={String(o.id)}
                type="button"
                onClick={() => onSelectOrder(String(o.id))}
                className={`rounded-full px-3 py-1 text-xs font-bold border transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-stone-900 text-white border-stone-900'
                    : 'bg-[#faf8f5] text-stone-700 border-[#d6ccc0] hover:bg-stone-100'
                }`}
              >
                #{num} · {o.customer_name || 'Drop'}
              </button>
            );
          })}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-[#e7e0d6] bg-stone-100">
        <iframe
          title="Delivery live coordinate preview"
          src={embedMapUrl}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          className="h-52 w-full border-0"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
        {focusedOrder ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>
              Drop <strong>#{focusedOrder.order_number || String(focusedOrder.id).slice(0, 8)}</strong>{' '}
              ({focusedOrder.customer_name || 'Customer'})
            </span>
            {custCoords && (
              <span className="font-mono text-[11px] bg-stone-100 px-2 py-0.5 rounded">
                GPS: {custCoords.lat.toFixed(5)}, {custCoords.lng.toFixed(5)}
              </span>
            )}
            {distEta && (
              <span className="font-bold text-emerald-700">
                ~{distEta.distanceKm} km · ~{distEta.etaMinutes} mins
              </span>
            )}
            {feeInfo && (
              <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 font-bold text-amber-800">
                Fee: {feeInfo.freeDeliveryApplied ? 'FREE' : formatInr(feeInfo.totalDeliveryFee)}
                {feeInfo.lateNightFee > 0 ? ` (+${formatInr(feeInfo.lateNightFee)} Late Night)` : ''}
              </span>
            )}
          </div>
        ) : (
          <span>
            {riderGps
              ? `Live Rider GPS: ${riderGps.lat.toFixed(5)}, ${riderGps.lng.toFixed(5)} — waiting for next drop.`
              : 'Tap 1-Tap Live GPS to broadcast rider coordinates and preview customer drop.'}
          </span>
        )}
      </div>
    </section>
  );
}
