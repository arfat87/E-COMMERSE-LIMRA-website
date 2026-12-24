import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChefHat, Clock, MapPin, PackageCheck, Radio, Receipt, Truck, X, XCircle } from 'lucide-react';
import { CGST_RATE_PCT, formatRupee, SAC_RESTAURANT_SERVICE, SGST_RATE_PCT } from '@limra/shared';
import { apiGet } from '../../core/api-client.js';
import { subscribeOrderRealtime } from '../../core/supabase.js';
import type { TrackedOrderInfo } from './types.js';

export type SixStageKey =
  | 'pending'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export function resolveSixStage(rawStatus?: string | null, rawDeliveryStatus?: string | null): SixStageKey {
  const st = String(rawStatus || 'pending').toLowerCase().replace(/\s+/g, '_').trim();
  const ds = String(rawDeliveryStatus || '').toLowerCase().replace(/\s+/g, '_').trim();
  if (st === 'cancelled' || st === 'rejected') return 'cancelled';
  if (st === 'delivered' || st === 'completed' || ds === 'delivered') return 'delivered';
  if (ds === 'out_for_delivery' || ds === 'picked_up' || st === 'out_for_delivery') {
    return 'out_for_delivery';
  }
  if (st === 'ready') return 'ready';
  if (st === 'preparing' || st === 'cooking') return 'preparing';
  if (st === 'confirmed' || st === 'accepted') return 'confirmed';
  return 'pending';
}

const SIX_STAGES: Array<{
  key: Exclude<SixStageKey, 'cancelled'>;
  label: string;
  desc: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'pending', label: 'Placed', desc: 'Waiting for restaurant confirmation', Icon: Clock },
  { key: 'confirmed', label: 'Confirmed', desc: 'Accepted by LIMRA counter', Icon: CheckCircle2 },
  { key: 'preparing', label: 'Preparing', desc: 'Freshly cooking in kitchen', Icon: ChefHat },
  { key: 'ready', label: 'Ready', desc: 'Packed & quality checked', Icon: PackageCheck },
  { key: 'out_for_delivery', label: 'On the Way', desc: 'Rider en route to your door', Icon: Truck },
  { key: 'delivered', label: 'Delivered', desc: 'Enjoy your LIMRA meal!', Icon: CheckCircle2 },
];

interface OrderTrackerModalProps {
  open: boolean;
  order: TrackedOrderInfo | null;
  onClose: () => void;
  onOrderUpdated: (next: TrackedOrderInfo) => void;
}

export const OrderTrackerModal: React.FC<OrderTrackerModalProps> = ({
  open,
  order,
  onClose,
  onOrderUpdated,
}) => {
  const [liveState, setLiveState] = useState<'SUBSCRIBED' | 'FALLBACK_POLLING' | 'CLOSED'>('SUBSCRIBED');
  const [riderCoords, setRiderCoords] = useState<{ lat: number; lng: number } | null>(null);

  useEffect(() => {
    if (!order?.id) return;

    const cleanPhone = String(order.customer_phone || '').replace(/\D/g, '').slice(-10);
    const pollTrack = async () => {
      if (cleanPhone.length === 10) {
        try {
          const tracked = await apiGet<Record<string, unknown>>('/api/orders', {
            auth: false,
            query: { trackId: order.id, phone: cleanPhone },
          });
          if (tracked && tracked['id']) {
            onOrderUpdated({
              ...order,
              status: String(tracked['status'] || order.status || 'pending'),
              delivery_status: (tracked['delivery_status'] as string) ?? order.delivery_status,
              payment_status: (tracked['payment_status'] as string) ?? order.payment_status,
              ticket_status: (tracked['ticket_status'] as string) ?? order.ticket_status,
              invoice_number: (tracked['invoice_number'] as string) ?? order.invoice_number,
              updated_at: (tracked['updated_at'] as string) ?? order.updated_at,
            });
          }
        } catch {
          // Non-blocking polling fallback
        }
      }
    };

    const unsub = subscribeOrderRealtime(order.id, {
      onStatusChange: (status) => setLiveState(status),
      onOrderUpdated: (payload) => {
        onOrderUpdated({
          ...order,
          status: payload.status ?? order.status,
          delivery_status: payload.delivery_status ?? order.delivery_status,
          payment_status: payload.payment_status ?? order.payment_status,
          ticket_status: payload.ticket_status ?? order.ticket_status,
          invoice_number: payload.invoice_number ?? order.invoice_number,
          updated_at: payload.updated_at ?? new Date().toISOString(),
        });
      },
      onRiderLocationUpdated: (loc) => {
        if (typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
          setRiderCoords({ lat: loc.latitude, lng: loc.longitude });
        }
      },
      pollFallback: pollTrack,
      pollIntervalMs: 8000,
    });

    return () => {
      unsub();
    };
  }, [order?.id]);

  const currentStage = useMemo(
    () => resolveSixStage(order?.status, order?.delivery_status),
    [order?.status, order?.delivery_status],
  );

  if (!open || !order) return null;

  const activeIdx =
    currentStage === 'cancelled'
      ? -1
      : SIX_STAGES.findIndex((s) => s.key === currentStage);

  const cgst = Number(order.cgst_amount ?? 0);
  const sgst = Number(order.sgst_amount ?? 0);
  const sacCode = order.sac_code || SAC_RESTAURANT_SERVICE;

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-950/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white rounded-3xl border border-[#e7e0d6] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#e7e0d6] bg-[#faf8f5] flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-extrabold text-stone-900">
                Order #{order.order_number || order.id.slice(0, 6)}
              </h3>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-bold">
                <Radio className="w-3 h-3" />
                {liveState === 'FALLBACK_POLLING' ? 'Auto-Sync' : 'Live'}
              </span>
            </div>
            <p className="text-[11px] text-stone-500 mt-0.5">
              {order.order_type === 'pickup' ? 'Self-Pickup' : 'Home Delivery'} &middot;{' '}
              {String(order.payment_method || 'COD').toUpperCase()} (
              {String(order.payment_status || 'unpaid').toUpperCase()})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close order tracker"
            className="w-8 h-8 rounded-full hover:bg-stone-200/70 flex items-center justify-center text-stone-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {currentStage === 'cancelled' ? (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex items-center gap-3 text-red-800">
              <XCircle className="w-6 h-6 shrink-0" />
              <div>
                <p className="text-sm font-extrabold">Order Cancelled</p>
                <p className="text-xs">
                  This order was cancelled. Contact +91 97390 83418 if you need assistance.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5" data-testid="six-stage-tracker">
              {SIX_STAGES.map((step, idx) => {
                const done = idx <= activeIdx;
                const current = idx === activeIdx;
                const Icon = step.Icon;
                return (
                  <div
                    key={step.key}
                    className={`flex items-center gap-3 p-2.5 rounded-2xl border transition-colors ${
                      current
                        ? 'bg-[#fef8ee] border-[#c8860a]'
                        : done
                          ? 'bg-emerald-50/60 border-emerald-200'
                          : 'bg-white border-stone-200 opacity-60'
                    }`}
                  >
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                        current
                          ? 'bg-[#c8860a] text-white'
                          : done
                            ? 'bg-emerald-600 text-white'
                            : 'bg-stone-100 text-stone-400'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-extrabold text-stone-900">{step.label}</p>
                      <p className="text-[11px] text-stone-600">{step.desc}</p>
                    </div>
                    {done && (
                      <span className="text-[10px] font-extrabold text-emerald-700 uppercase">
                        {current ? 'Active' : 'Done'}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {riderCoords && (
            <div className="p-3 rounded-2xl bg-blue-50 border border-blue-200 flex items-center justify-between gap-2 text-xs text-blue-900">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
                <span>
                  Rider GPS: {riderCoords.lat.toFixed(4)}, {riderCoords.lng.toFixed(4)}
                </span>
              </div>
              <a
                href={`https://www.google.com/maps?q=${riderCoords.lat},${riderCoords.lng}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold underline"
              >
                Open Map
              </a>
            </div>
          )}

          <div className="p-4 rounded-2xl bg-[#faf8f5] border border-[#e7e0d6] space-y-2 text-xs">
            <div className="flex items-center justify-between font-extrabold text-stone-900 pb-2 border-b border-[#e7e0d6]">
              <span className="flex items-center gap-1.5">
                <Receipt className="w-3.5 h-3.5 text-[#c8860a]" />
                Tax Invoice Summary (SAC {sacCode})
              </span>
              <span className="font-mono text-[11px] text-[#a16207]">
                {order.invoice_number || 'Pending Settlement'}
              </span>
            </div>

            {Array.isArray(order.items) && order.items.length > 0 && (
              <div className="space-y-1 pb-2 border-b border-[#e7e0d6]">
                {order.items.map((it, i) => (
                  <div key={`${it.item_name}-${i}`} className="flex justify-between text-stone-700">
                    <span>
                      {it.quantity ?? it.qty ?? 1}× {it.item_name || it.name}
                    </span>
                    <span className="font-semibold">
                      {formatRupee(it.line_total ?? Number(it.quantity ?? 1) * Number(it.unit_price ?? 0))}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-between text-stone-600">
              <span>CGST ({CGST_RATE_PCT}%)</span>
              <span>{formatRupee(cgst)}</span>
            </div>
            <div className="flex justify-between text-stone-600">
              <span>SGST ({SGST_RATE_PCT}%)</span>
              <span>{formatRupee(sgst)}</span>
            </div>
            {Number(order.delivery_fee || 0) > 0 && (
              <div className="flex justify-between text-stone-600">
                <span>Delivery Fee</span>
                <span>{formatRupee(order.delivery_fee)}</span>
              </div>
            )}
            <div className="flex justify-between text-sm font-extrabold text-stone-900 pt-1.5 border-t border-[#e7e0d6]">
              <span>Grand Total</span>
              <span className="text-[#a16207]">{formatRupee(order.total_amount ?? 0)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
