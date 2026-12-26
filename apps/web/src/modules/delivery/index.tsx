import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildGoogleMapsDirectionsUrl,
  DEFAULT_DELIVERY_PARTNER_CONTROLS,
  EGRA_ORIGIN,
  hasRequiredRole,
  parseFourPartAddress,
  sanitizeDeliveryAddress,
  type DeliveryPartnerControls,
} from '@limra/shared';
import {
  AlertTriangle,
  Banknote,
  Bike,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  LogOut,
  MapPin,
  MessageCircle,
  Navigation,
  Package,
  Phone,
  QrCode,
  Receipt,
  RefreshCw,
  ShieldAlert,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ApiError, apiGet, apiPost } from '../../core/api-client.js';
import {
  fetchMyAccess,
  onAuthStateChange,
  signInWithEmailPassword,
  signInWithGoogle,
  signOut,
} from '../../core/auth.js';
import type { ModuleRouteProps, StaffAccessProfile } from '../../core/module-types.js';
import { StaffLoginCard } from '../../core/StaffLoginCard.js';
import { subscribeFleetRealtime } from '../../core/supabase.js';
import { DeliveryLiveMap } from './DeliveryLiveMap.js';
import {
  computeDistanceAndEtaKm,
  extractOrderCoords,
  formatInr,
  milestoneStageIndex,
  needsRiderAcceptance,
  nextDeliveryStep,
  resolveOrderDeliveryBreakdown,
  round2,
  summarizeRiderLedger,
  type DeliveryApiResponse,
  type DeliveryOrderRecord,
  type DeliveryPaymentConfig,
  type PublicMapsConfigResponse,
  type RiderGpsState,
} from './types.js';
import { UpiCollectionModal } from './UpiCollectionModal.js';

const DUTY_STORAGE_KEY = 'limra_rider_duty_on';
const SOUND_STORAGE_KEY = 'limra_rider_sound_on';
const GPS_SYNC_THROTTLE_MS = 12000;
const STAGES = ['New', 'Accepted', 'Picked Up', 'Out for Delivery', 'Delivered'] as const;

function readBoolPref(key: string, fallback = true): boolean {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw !== 'false' && raw !== '0';
  } catch {
    return fallback;
  }
}

function writeBoolPref(key: string, val: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, val ? 'true' : 'false');
    }
  } catch {
    // Ignore storage quota errors
  }
}

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function playSoftChime(): void {
  try {
    const win = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const AudioCtx = win.AudioContext || win.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [587.33, 880].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + idx * 0.14;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Ignore autoplay errors
  }
}

function sanitizeHeading(val: number | null): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (val < 0 || val > 360) return null;
  return Math.round(val);
}

function sanitizeSpeed(val: number | null): number | null {
  if (val === null || !Number.isFinite(val) || val < 0) return null;
  return Math.round(val * 100) / 100;
}

function maskCustomerPhone(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return 'Masked';
  if (s.includes('*')) return s;
  const digits = s.replace(/\D/g, '');
  if (digits.length <= 4) return '******';
  return `${'*'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

async function requestSingleGpsFix(): Promise<RiderGpsState | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null;
  return await new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
          heading: sanitizeHeading(pos.coords.heading),
          speed: sanitizeSpeed(pos.coords.speed),
          updatedAt: new Date().toISOString(),
        });
      },
      () => resolve(null),
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 6000 },
    );
  });
}

export default function DeliveryPortalSurface({
  navigate,
}: ModuleRouteProps): React.ReactElement {
  const [authChecking, setAuthChecking] = useState(true);
  const [profile, setProfile] = useState<StaffAccessProfile | null>(null);
  const [authError, setAuthError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [tab, setTab] = useState<'queue' | 'history'>('queue');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'unsettled' | 'settled'>('all');
  const [dutyOn, setDutyOn] = useState(() => readBoolPref(DUTY_STORAGE_KEY, true));
  const [soundOn, setSoundOn] = useState(() => readBoolPref(SOUND_STORAGE_KEY, true));

  const [orders, setOrders] = useState<DeliveryOrderRecord[]>([]);
  const [deliveryControls, setDeliveryControls] = useState<DeliveryPartnerControls>(
    DEFAULT_DELIVERY_PARTNER_CONTROLS,
  );
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [toastMsg, setToastMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const [origin, setOrigin] = useState<{ lat: number; lng: number }>({
    lat: EGRA_ORIGIN.lat,
    lng: EGRA_ORIGIN.lng,
  });
  const [paymentConfig, setPaymentConfig] = useState<DeliveryPaymentConfig>({
    upiId: '',
    merchantName: 'LIMRA Restaurant',
    razorpayEnabled: false,
  });

  const [riderGps, setRiderGps] = useState<RiderGpsState | null>(null);
  const [gpsTracking, setGpsTracking] = useState(false);
  const [gpsError, setGpsError] = useState('');
  const [focusedOrderId, setFocusedOrderId] = useState<string | null>(null);
  const [realtimeStatus, setRealtimeStatus] = useState<'SUBSCRIBED' | 'FALLBACK_POLLING' | 'CLOSED'>('CLOSED');

  const [remarkDrafts, setRemarkDrafts] = useState<Record<string, string>>({});
  const [expandedBills, setExpandedBills] = useState<Record<string, boolean>>({});
  const [expandedMaps, setExpandedMaps] = useState<Record<string, boolean>>({});
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [upiModalOrder, setUpiModalOrder] = useState<DeliveryOrderRecord | null>(null);
  const [handoverBusy, setHandoverBusy] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const lastGpsSyncRef = useRef<number>(0);
  const seenActiveIdsRef = useRef<Set<string>>(new Set());
  const initialLoadedRef = useRef(false);

  const showToast = useCallback((text: string, isError = false) => {
    setToastMsg({ text, isError });
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 4000);
    return () => clearTimeout(t);
  }, [toastMsg]);

  const checkSessionAndAccess = useCallback(async () => {
    setAuthChecking(true);
    setAuthError('');
    try {
      const access = await fetchMyAccess();
      if (!access.authenticated) {
        setProfile(null);
        return;
      }
      setProfile(access);
    } catch (err) {
      setProfile(null);
      if (err instanceof ApiError && err.isAuthError) {
        setAuthError(err.message);
      } else {
        setAuthError(err instanceof Error ? err.message : 'Unable to verify rider session.');
      }
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkSessionAndAccess();
    const unsub = onAuthStateChange(() => {
      void checkSessionAndAccess();
    });
    return unsub;
  }, [checkSessionAndAccess]);

  const roleAllowed = useMemo(() => {
    if (!profile || !profile.authenticated || !profile.isActive) return false;
    return hasRequiredRole(profile.role, ['delivery', 'owner', 'admin', 'manager']);
  }, [profile]);

  const canQueue = useMemo(() => {
    if (!profile) return false;
    if (profile.role !== 'delivery') return true;
    return profile.sectionToggles['delivery.order_queue'] !== false;
  }, [profile]);

  const canMap = useMemo(() => {
    if (!profile) return false;
    if (profile.role !== 'delivery') return true;
    return profile.sectionToggles['delivery.live_map'] !== false;
  }, [profile]);

  const canCollect = useMemo(() => {
    if (!profile) return false;
    if (profile.role !== 'delivery') return true;
    return profile.sectionToggles['delivery.payment_collect'] !== false;
  }, [profile]);

  const canHistory = useMemo(() => {
    if (!profile) return false;
    if (profile.role !== 'delivery') return true;
    return profile.sectionToggles['delivery.history_handover'] !== false;
  }, [profile]);

  const loadPublicMapsConfig = useCallback(async () => {
    try {
      const cfg = await apiGet<PublicMapsConfigResponse>('/api/customer-profile?publicConfig=maps', {
        auth: false,
      });
      if (cfg?.restaurantCoords?.lat && cfg?.restaurantCoords?.lng) {
        setOrigin({
          lat: Number(cfg.restaurantCoords.lat),
          lng: Number(cfg.restaurantCoords.lng),
        });
      }
      setPaymentConfig((prev) => ({
        upiId: String(cfg?.upiId || cfg?.upi_id || prev.upiId || '').trim(),
        merchantName: String(cfg?.merchantName || cfg?.restaurantName || prev.merchantName || 'LIMRA Restaurant').trim(),
        razorpayEnabled: cfg?.razorpayEnabled ?? prev.razorpayEnabled,
      }));
    } catch {
      // Safe fallback to EGRA_ORIGIN; never inject fake UPI VPA
    }
  }, []);

  const refreshDeliveryQueue = useCallback(
    async (silent = false) => {
      if (!roleAllowed || !canQueue) return;
      if (!silent) setLoadingOrders(true);
      try {
        const data = await apiGet<
          DeliveryApiResponse & { deliveryControls?: Partial<DeliveryPartnerControls> }
        >('/api/delivery');
        const nextOrders = Array.isArray(data?.orders) ? data.orders : [];
        setOrders(nextOrders);
        setLoadError('');

        if (data?.deliveryControls && typeof data.deliveryControls === 'object') {
          setDeliveryControls((prev) => ({ ...prev, ...data.deliveryControls }));
        }

        if (data?.paymentConfig) {
          setPaymentConfig((prev) => ({
            upiId: String(data.paymentConfig?.upiId || prev.upiId || '').trim(),
            merchantName: String(data.paymentConfig?.merchantName || prev.merchantName || 'LIMRA Restaurant').trim(),
            razorpayEnabled: data.paymentConfig?.razorpayEnabled ?? prev.razorpayEnabled,
          }));
        }

        if (data?.riderLocation?.latitude && data?.riderLocation?.longitude) {
          setRiderGps((prev) =>
            prev ?? {
              lat: Number(data.riderLocation!.latitude),
              lng: Number(data.riderLocation!.longitude),
              accuracy: data.riderLocation!.accuracy ?? null,
              heading: data.riderLocation!.heading ?? null,
              speed: data.riderLocation!.speed ?? null,
              updatedAt: data.riderLocation!.updatedAt || new Date().toISOString(),
            },
          );
        }

        const nextActiveIds = new Set(
          nextOrders
            .filter((o) => !['delivered', 'cancelled'].includes(String(o.status || '').toLowerCase()))
            .map((o) => String(o.id)),
        );

        if (initialLoadedRef.current && soundOn && dutyOn) {
          const hasNew = Array.from(nextActiveIds).some((id) => !seenActiveIdsRef.current.has(id));
          if (hasNew) {
            playSoftChime();
            showToast('New delivery drop available!');
          }
        }
        seenActiveIdsRef.current = nextActiveIds;
        initialLoadedRef.current = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load delivery queue.';
        setLoadError(msg);
      } finally {
        setLoadingOrders(false);
      }
    },
    [roleAllowed, canQueue, soundOn, dutyOn, showToast],
  );

  useEffect(() => {
    if (!roleAllowed) return;
    void loadPublicMapsConfig();
    let active = true;
    apiGet<{ config?: { delivery_controls?: Partial<DeliveryPartnerControls> } }>('/api/cms', {
      auth: false,
    })
      .then((res) => {
        if (active && res?.config?.delivery_controls) {
          setDeliveryControls((prev) => ({
            ...prev,
            ...res.config!.delivery_controls,
          }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [roleAllowed, loadPublicMapsConfig]);

  useEffect(() => {
    if (!roleAllowed || !canQueue) return;
    void refreshDeliveryQueue(false);
    const unsubFleet = subscribeFleetRealtime({
      onOrderUpdated: () => {
        void refreshDeliveryQueue(true);
      },
      onRiderLocationUpdated: () => {
        void refreshDeliveryQueue(true);
      },
      onStatusChange: (status) => {
        setRealtimeStatus(status);
      },
      pollFallback: () => refreshDeliveryQueue(true),
      pollIntervalMs: 10000,
    });
    return () => {
      unsubFleet();
    };
  }, [roleAllowed, canQueue, refreshDeliveryQueue]);

  const activeOrders = useMemo(
    () =>
      orders.filter((o) => {
        const st = String(o.status || '').toLowerCase();
        const ds = String(o.delivery_status || '').toLowerCase();
        return st !== 'delivered' && st !== 'cancelled' && ds !== 'delivered';
      }),
    [orders],
  );

  const focusedOrder = useMemo(() => {
    if (activeOrders.length === 0) return null;
    if (focusedOrderId) {
      const hit = activeOrders.find((o) => String(o.id) === focusedOrderId);
      if (hit) return hit;
    }
    return activeOrders.find((o) => Boolean(extractOrderCoords(o))) || activeOrders[0] || null;
  }, [activeOrders, focusedOrderId]);

  const syncRiderLocation = useCallback(
    async (loc: RiderGpsState, force = false) => {
      const now = Date.now();
      if (!force && now - lastGpsSyncRef.current < GPS_SYNC_THROTTLE_MS) return;
      lastGpsSyncRef.current = now;
      try {
        await apiPost('/api/delivery', {
          action: 'update_rider_location',
          rider_id: profile?.staffId || profile?.userId || 'rider',
          order_id: focusedOrder ? String(focusedOrder.id) : null,
          orderId: focusedOrder ? String(focusedOrder.id) : null,
          latitude: loc.lat,
          longitude: loc.lng,
          accuracy: loc.accuracy !== null && loc.accuracy >= 0 ? Math.round(loc.accuracy) : null,
          heading: sanitizeHeading(loc.heading),
          speed: sanitizeSpeed(loc.speed),
        });
      } catch {
        // Non-blocking GPS telemetry sync
      }
    },
    [profile?.staffId, profile?.userId, focusedOrder],
  );

  const stopLiveGps = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(watchIdRef.current);
      } catch {
        // Ignore clearWatch errors
      }
    }
    watchIdRef.current = null;
    setGpsTracking(false);
  }, []);

  const toggleLiveGps = useCallback(() => {
    if (gpsTracking) {
      stopLiveGps();
      showToast('Live GPS tracking paused');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('Geolocation unsupported');
      showToast('Geolocation is not supported on this device.', true);
      return;
    }

    setGpsError('');
    setGpsTracking(true);
    showToast('Live GPS tracking started');

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const nextLoc: RiderGpsState = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
          heading: sanitizeHeading(pos.coords.heading),
          speed: sanitizeSpeed(pos.coords.speed),
          updatedAt: new Date().toISOString(),
        };
        setRiderGps(nextLoc);
        setGpsError('');
        void syncRiderLocation(nextLoc, false);
      },
      (err) => {
        const msg =
          err?.code === 1
            ? 'GPS permission denied'
            : err?.code === 2
              ? 'GPS unavailable'
              : err?.code === 3
                ? 'GPS timeout'
                : err?.message || 'GPS error';
        setGpsError(msg);
        stopLiveGps();
        showToast(`GPS: ${msg}`, true);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );
  }, [gpsTracking, stopLiveGps, syncRiderLocation, showToast]);

  useEffect(() => {
    return () => {
      stopLiveGps();
    };
  }, [stopLiveGps]);

  const handleAcceptOrder = async (orderId: string) => {
    setBusyOrderId(orderId);
    try {
      await apiPost('/api/delivery', {
        action: 'accept_order',
        orderId,
      });
      setFocusedOrderId(orderId);
      showToast('Order accepted! Ready for pickup.');
      await refreshDeliveryQueue(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to accept order.', true);
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleMilestoneStep = async (
    order: DeliveryOrderRecord,
    nextStatus: 'picked_up' | 'out_for_delivery' | 'delivered',
  ) => {
    const orderId = String(order.id);
    const isPaid = String(order.payment_status || '').toLowerCase() === 'paid';
    if (nextStatus === 'delivered' && !isPaid) {
      showToast(
        'COD_PAYMENT_REQUIRED: Collect Cash or verify 12-digit UPI UTR before marking Delivered.',
        true,
      );
      return;
    }

    let currentGps = riderGps;
    if (deliveryControls.require_gps_on_milestone && !currentGps) {
      const freshFix = await requestSingleGpsFix();
      if (freshFix) {
        currentGps = freshFix;
        setRiderGps(freshFix);
        setGpsError('');
        await syncRiderLocation(freshFix, true);
      } else {
        setGpsError('Live GPS required for milestone update');
        showToast(
          'GPS_REQUIRED: Enable Live GPS tracking or grant location permission before updating delivery milestone.',
          true,
        );
        return;
      }
    }

    const remark = String(remarkDrafts[orderId] || '').trim();
    setBusyOrderId(orderId);
    try {
      if (currentGps) {
        await syncRiderLocation(currentGps, false);
      }
      await apiPost('/api/delivery', {
        action: 'update_status',
        orderId,
        status: nextStatus,
        ...(currentGps ? { latitude: currentGps.lat, longitude: currentGps.lng } : {}),
        ...(remark ? { notes: remark } : {}),
      });
      setRemarkDrafts((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
      showToast(`Order marked ${nextStatus.replace(/_/g, ' ')}`);
      await refreshDeliveryQueue(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'COD_PAYMENT_REQUIRED') {
        showToast(err.message, true);
      } else {
        showToast(err instanceof Error ? err.message : 'Failed to update status.', true);
      }
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleCollectCash = async (order: DeliveryOrderRecord) => {
    if (deliveryControls.allow_cod_collection === false) {
      showToast('Cash (COD) collection is disabled by Admin Delivery Controls.', true);
      return;
    }
    const orderId = String(order.id);
    const amount = round2(order.total_amount);
    const maxCashLimit = Number(deliveryControls.max_cash_in_hand || 0);
    if (maxCashLimit > 0 && ledger.cashInHandOwed + amount > maxCashLimit) {
      showToast(
        `Max cash-in-hand limit (${formatInr(maxCashLimit)}) reached. Settle cash handover at counter or collect via UPI.`,
        true,
      );
      return;
    }
    setBusyOrderId(orderId);
    try {
      await apiPost('/api/delivery', {
        action: 'collect_payment',
        orderId,
        paymentMode: 'cash',
        amount,
      });
      showToast(`Collected ${formatInr(amount)} in Cash`);
      await refreshDeliveryQueue(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cash collection failed.', true);
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleConfirmUpi = async (orderId: string, amount: number, txnRef: string) => {
    if (deliveryControls.allow_upi_collection === false) {
      throw new Error('UPI collection is disabled by Admin Delivery Controls.');
    }
    await apiPost('/api/delivery', {
      action: 'collect_payment',
      orderId,
      paymentMode: 'upi',
      amount,
      txnRef,
    });
    showToast(`Verified UPI ${formatInr(amount)} (UTR: ${txnRef})`);
    await refreshDeliveryQueue(true);
  };

  const handleCreateRazorpayLink = async (orderId: string) => {
    return await apiPost<{ paymentLinkUrl?: string }>('/api/delivery', {
      action: 'create_doorstep_payment_link',
      orderId,
    });
  };

  const handleCheckPaymentStatus = async (orderId: string) => {
    await refreshDeliveryQueue(true);
    const data = await apiGet<DeliveryApiResponse>('/api/delivery');
    const latest = (data?.orders || []).find((o) => String(o.id) === orderId);
    if (latest && String(latest.payment_status || '').toLowerCase() === 'paid') {
      showToast('Razorpay payment confirmed!');
      return true;
    }
    return false;
  };

  const handleSettleHandover = async (riderId: string) => {
    if (!riderId || handoverBusy) return;
    setHandoverBusy(true);
    try {
      await apiPost('/api/delivery', {
        action: 'settle_handover',
        riderId,
      });
      showToast('Cash handover settled successfully.');
      await refreshDeliveryQueue(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Handover settlement failed.', true);
    } finally {
      setHandoverBusy(false);
    }
  };

  const handlePortalLogin = async (email: string, password: string) => {
    if (loginBusy) return;
    setLoginBusy(true);
    setAuthError('');
    try {
      const { error } = await signInWithEmailPassword(email, password);
      if (error) {
        setAuthError(error.message);
      } else {
        await checkSessionAndAccess();
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    if (loginBusy) return;
    setLoginBusy(true);
    setAuthError('');
    try {
      const redirectTo =
        typeof window !== 'undefined' ? `${window.location.origin}/delivery` : undefined;
      const { error } = await signInWithGoogle(redirectTo);
      if (error) {
        setAuthError(error.message || 'Google sign-in could not be started.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setLoginBusy(false);
    }
  };

  const ledger = useMemo(() => summarizeRiderLedger(orders), [orders]);
  const maxCashLimit = Number(deliveryControls.max_cash_in_hand || 0);
  const cashLimitExceeded = maxCashLimit > 0 && ledger.cashInHandOwed >= maxCashLimit;
  const pendingAcceptCount = useMemo(
    () => activeOrders.filter((o) => needsRiderAcceptance(o)).length,
    [activeOrders],
  );

  const deliveredOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          String(o.status || '').toLowerCase() === 'delivered' ||
          String(o.delivery_status || '').toLowerCase() === 'delivered',
      ),
    [orders],
  );

  const filteredDelivered = useMemo(
    () =>
      deliveredOrders.filter((o) => {
        const cashMode = String(o.delivery_payment_mode || '').toLowerCase() === 'cash';
        if (historyFilter === 'settled') return Boolean(o.delivery_settled_at) && cashMode;
        if (historyFilter === 'unsettled') return !o.delivery_settled_at && cashMode;
        return true;
      }),
    [deliveredOrders, historyFilter],
  );

  if (authChecking) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[#f8fafc] text-slate-700 p-6">
        <div className="h-9 w-9 rounded-full border-3 border-emerald-200 border-t-[#0c831f] animate-spin" />
        <p className="text-sm font-semibold">Checking Delivery Partner session…</p>
      </div>
    );
  }

  if (!profile || !profile.authenticated) {
    return (
      <StaffLoginCard
        title="LIMRA · Delivery Partner"
        subtitle="Sign in with your Rider, Manager, or Admin staff credentials to view drops & collect doorstep payments."
        emailPlaceholder="rider@limraresturent.in"
        icon={<Bike className="w-5 h-5" />}
        onSubmitPassword={handlePortalLogin}
        onGoogleSignIn={handleGoogleLogin}
        onNavigateBack={() => navigate('/')}
        loading={loginBusy}
        error={authError || null}
        footerLinks={
          <button
            type="button"
            onClick={() => navigate('/admin-login?redirect=%2Fdelivery')}
            className="font-bold text-[#0c831f] hover:underline cursor-pointer"
          >
            Open Full Staff Login
          </button>
        }
      />
    );
  }

  if (!roleAllowed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f8fafc] p-6">
        <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 text-center space-y-4 shadow-md">
          <ShieldAlert className="mx-auto h-10 w-10 text-red-600" />
          <h1 className="text-lg font-extrabold text-slate-900">Access Restricted</h1>
          <p className="text-xs text-slate-600">
            Role <strong>{profile.role}</strong> does not have permission for the Delivery Partner portal.
          </p>
          <div className="flex justify-center gap-2">
            {profile.portalPath && (
              <button
                type="button"
                onClick={() => navigate(profile.portalPath!)}
                className="rounded-xl bg-[#0c831f] hover:bg-[#096a18] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                Go to My Portal
              </button>
            )}
            <button
              type="button"
              onClick={() => void signOut()}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] text-[#0f172a] pb-20 md:pb-8">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto max-w-6xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/images/logo.png"
              alt="LIMRA"
              className="h-10 w-10 rounded-xl border border-slate-200 object-cover"
            />
            <div>
              <h1 className="text-base font-extrabold tracking-tight text-slate-900">
                LIMRA · Delivery Partner
              </h1>
              <p className="text-[11px] text-slate-500">
                {profile.name || profile.email || 'Rider'} · 4-Part Address &amp; Doorstep Sync
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={dutyOn}
              onClick={() => {
                const next = !dutyOn;
                setDutyOn(next);
                writeBoolPref(DUTY_STORAGE_KEY, next);
                showToast(next ? 'Duty ON — ready for drops' : 'Duty OFF');
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold border cursor-pointer ${
                dutyOn
                  ? 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0]'
                  : 'bg-slate-100 text-slate-600 border-slate-300'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${dutyOn ? 'bg-[#0c831f]' : 'bg-slate-400'}`}
              />
              {dutyOn ? 'Duty ON' : 'Duty OFF'}
            </button>

            <button
              type="button"
              aria-pressed={soundOn}
              onClick={() => {
                const next = !soundOn;
                setSoundOn(next);
                writeBoolPref(SOUND_STORAGE_KEY, next);
                if (next) playSoftChime();
                showToast(next ? 'Audio alerts ON' : 'Audio alerts muted');
              }}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {soundOn ? <Volume2 className="h-3.5 w-3.5 text-[#0c831f]" /> : <VolumeX className="h-3.5 w-3.5 text-slate-400" />}
              {soundOn ? 'Sound' : 'Muted'}
            </button>

            <button
              type="button"
              onClick={() => void refreshDeliveryQueue(false)}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingOrders ? 'animate-spin' : ''}`} />
              Sync
            </button>

            <button
              type="button"
              onClick={() => void signOut()}
              className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" /> Logout
            </button>
          </div>
        </div>

        <nav
          className="mx-auto max-w-6xl px-4 flex gap-2 pb-2.5"
          aria-label="Delivery portal tabs"
        >
          <button
            type="button"
            onClick={() => setTab('queue')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-extrabold cursor-pointer transition-colors border ${
              tab === 'queue'
                ? 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0] shadow-2xs'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <Bike className="w-3.5 h-3.5" />
            <span>Active Drops ({activeOrders.length})</span>
          </button>
          {canHistory && (
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-extrabold cursor-pointer transition-colors border ${
                tab === 'history'
                  ? 'bg-[#f0fdf4] text-[#0c831f] border-[#bbf7d0] shadow-2xs'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Banknote className="w-3.5 h-3.5" />
              <span>Cash Handover &amp; History</span>
            </button>
          )}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-5 space-y-4 limra-page-enter">
        {toastMsg && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs font-bold shadow-xs ${
              toastMsg.isError
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-[#f0fdf4] border-[#bbf7d0] text-[#0c831f]'
            }`}
          >
            {toastMsg.text}
          </div>
        )}

        {cashLimitExceeded && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-900"
          >
            <span className="inline-flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
              Cash-in-hand limit reached ({formatInr(ledger.cashInHandOwed)} /{' '}
              {formatInr(maxCashLimit)}). Settle cash handover with Cashier/Admin before
              collecting additional COD cash.
            </span>
          </div>
        )}

        {!dutyOn && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">
            <span>You are currently Duty OFF. Toggle Duty ON when ready for drops.</span>
            <button
              type="button"
              onClick={() => {
                setDutyOn(true);
                writeBoolPref(DUTY_STORAGE_KEY, true);
              }}
              className="rounded-xl bg-[#0c831f] hover:bg-[#096a18] px-3 py-1.5 font-bold text-white cursor-pointer"
            >
              Go Duty ON
            </button>
          </div>
        )}

        <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Active Drops</div>
            <div className="mt-1 text-xl font-black text-slate-900 tabular-nums">
              {activeOrders.length}
              {pendingAcceptCount > 0 && (
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                  {pendingAcceptCount} New
                </span>
              )}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Delivered</div>
            <div className="mt-1 text-xl font-black text-[#0c831f] tabular-nums">{ledger.deliveredCount}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Delivery Fees</div>
            <div className="mt-1 text-xl font-black text-sky-700 tabular-nums">
              {formatInr(ledger.totalDeliveryCharges)}
            </div>
          </div>
          <div
            className={`rounded-2xl border p-3.5 shadow-xs ${
              ledger.cashInHandOwed > 0
                ? 'border-amber-300 bg-amber-50'
                : 'border-slate-200 bg-white'
            }`}
          >
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Cash Handover Owed
            </div>
            <div className="mt-1 text-xl font-black text-slate-900 tabular-nums">
              {formatInr(ledger.cashInHandOwed)}
            </div>
          </div>
        </section>

        {!canQueue ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-2 shadow-xs">
            <Lock className="mx-auto h-8 w-8 text-slate-400" />
            <h2 className="text-base font-bold text-slate-900">Delivery Queue Disabled</h2>
            <p className="text-xs text-slate-500">
              <code>delivery.order_queue</code> is turned OFF by Administrator.
            </p>
          </div>
        ) : tab === 'queue' ? (
          <>
            {canMap && (
              <DeliveryLiveMap
                activeOrders={activeOrders}
                focusedOrder={focusedOrder}
                onSelectOrder={(id) => setFocusedOrderId(id)}
                riderGps={riderGps}
                gpsTracking={gpsTracking}
                gpsError={gpsError}
                onToggleGps={toggleLiveGps}
                origin={origin}
                realtimeStatus={realtimeStatus}
              />
            )}

            {loadError && activeOrders.length === 0 ? (
              <div className="rounded-2xl border border-red-200 bg-white p-6 text-center space-y-3 shadow-xs">
                <p className="text-sm font-bold text-red-700">{loadError}</p>
                <button
                  type="button"
                  onClick={() => void refreshDeliveryQueue(false)}
                  className="rounded-xl bg-[#0c831f] hover:bg-[#096a18] px-4 py-2 text-xs font-bold text-white cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : activeOrders.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-2 shadow-xs">
                <Bike className="mx-auto h-10 w-10 text-[#0c831f]" />
                <h2 className="text-base font-extrabold text-slate-900">
                  No Active Drops Right Now
                </h2>
                <p className="text-xs text-slate-500">
                  Assigned and newly placed delivery orders sync automatically via Realtime Fleet Broadcast.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {activeOrders.map((order) => {
                  const id = String(order.id);
                  const orderNum = order.order_number || id.slice(0, 8);
                  const isPaid = String(order.payment_status || '').toLowerCase() === 'paid';
                  const needsAccept = needsRiderAcceptance(order);
                  const step = nextDeliveryStep(order);
                  const stageIdx = milestoneStageIndex(order);
                  const isBusy = busyOrderId === id;

                  // 4-Part Structured Address Display using @limra/shared
                  const fourPart = parseFourPartAddress(order);
                  const primaryAddress = sanitizeDeliveryAddress(
                    fourPart.delivery_address || fourPart.primaryAddress || '',
                  );
                  const landmark = fourPart.landmark;
                  const customerDoorstepNotes = fourPart.delivery_notes;
                  const riderNotes = fourPart.rider_notes;
                  const coords = extractOrderCoords(order);
                  const mapsUrl = canMap
                    ? coords && riderGps
                      ? `https://www.google.com/maps/dir/?api=1&origin=${riderGps.lat},${riderGps.lng}&destination=${coords.lat},${coords.lng}&travelmode=driving`
                      : fourPart.mapsUrl || buildGoogleMapsDirectionsUrl(order)
                    : null;
                  const distEta = canMap
                    ? computeDistanceAndEtaKm(
                        order,
                        riderGps ? { lat: riderGps.lat, lng: riderGps.lng } : origin,
                      )
                    : null;
                  const feeInfo = resolveOrderDeliveryBreakdown(order, undefined, origin);

                  const phoneMasked = Boolean(deliveryControls.mask_customer_phone);
                  const tel = phoneMasked
                    ? ''
                    : String(order.customer_phone || '').replace(/[^\d+]/g, '');
                  const waDigits = phoneMasked
                    ? ''
                    : String(order.customer_phone || '').replace(/\D/g, '');
                  const waUrl =
                    !phoneMasked && waDigits
                      ? `https://wa.me/${waDigits.length === 10 ? `91${waDigits}` : waDigits}?text=${encodeURIComponent(
                          `Hi, this is your LIMRA Delivery Partner with Order #${orderNum}.`,
                        )}`
                      : null;
                  const codAllowed = deliveryControls.allow_cod_collection !== false;
                  const upiAllowed = deliveryControls.allow_upi_collection !== false;
                  const cashBlockedByLimit =
                    maxCashLimit > 0 &&
                    ledger.cashInHandOwed + round2(order.total_amount) > maxCashLimit;

                  const mapOpen = Boolean(expandedMaps[id]);
                  const billOpen = Boolean(expandedBills[id]);
                  const items = Array.isArray(order.items) ? order.items : [];
                  const itemsCount = items.reduce((s, it) => s + (Number(it.quantity ?? it.qty) || 1), 0);

                  return (
                    <article
                      key={id}
                      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-black text-slate-900">
                            #{orderNum} · {order.customer_name || 'Customer'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Placed {formatTime(order.created_at)}
                            {order.invoice_number ? ` · Inv ${order.invoice_number}` : ''}
                          </div>
                        </div>
                        <span className="rounded-full bg-[#f0fdf4] border border-[#bbf7d0] px-2.5 py-0.5 text-[11px] font-bold uppercase text-[#0c831f]">
                          {String(order.delivery_status || 'assigned').replace(/_/g, ' ')}
                        </span>
                      </div>

                      {/* Payment Status / COD Banner */}
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-bold border ${
                          isPaid
                            ? 'bg-[#f0fdf4] border-[#bbf7d0] text-[#0c831f]'
                            : 'bg-red-50 border-red-200 text-red-800'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          {isPaid ? (
                            <>
                              <CheckCircle2 className="h-4 w-4" /> PREPAID (₹0 Due)
                            </>
                          ) : (
                            <>
                              <AlertTriangle className="h-4 w-4" /> COD DUE: {formatInr(order.total_amount)}
                            </>
                          )}
                        </span>
                        <span className="text-[11px] font-semibold">
                          {isPaid
                            ? order.delivery_payment_mode
                              ? `Collected (${String(order.delivery_payment_mode).toUpperCase()})`
                              : 'Paid Online'
                            : 'Collect Cash or UPI before Delivered'}
                        </span>
                      </div>

                      {/* Milestone Stepper */}
                      <div className="grid grid-cols-5 gap-1 pt-1" aria-label="Delivery milestone progress">
                        {STAGES.map((label, idx) => {
                          const done = idx < stageIdx;
                          const current = idx === stageIdx;
                          return (
                            <div
                              key={label}
                              className={`flex flex-col items-center text-center text-[10px] font-bold ${
                                done
                                  ? 'text-[#0c831f]'
                                  : current
                                    ? 'text-slate-900'
                                    : 'text-slate-400'
                              }`}
                            >
                              <span
                                className={`mb-1 flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${
                                  done
                                    ? 'bg-[#0c831f] text-white'
                                    : current
                                      ? 'bg-slate-900 text-white'
                                      : 'bg-slate-200 text-slate-600'
                                }`}
                              >
                                {done ? <Check className="h-3 w-3" /> : idx + 1}
                              </span>
                              <span className="leading-tight">{label}</span>
                            </div>
                          );
                        })}
                      </div>

                      {/* 4-Part Structured Address Box */}
                      <div className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3 space-y-1.5 text-xs">
                        <div className="font-bold text-slate-900 flex items-start gap-1.5">
                          <MapPin className="h-4 w-4 text-[#0c831f] shrink-0 mt-0.5" />
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                              1. Primary Street Address
                            </div>
                            <div>{primaryAddress || landmark || 'Address not provided'}</div>
                          </div>
                        </div>

                        {landmark && (
                          <div className="text-slate-700 pl-5.5">
                            <span className="font-bold text-slate-500">2. Landmark: </span>
                            {landmark}
                          </div>
                        )}

                        {customerDoorstepNotes && (
                          <div className="text-slate-700 pl-5.5">
                            <span className="font-bold text-slate-500">3. Doorstep Notes: </span>
                            {customerDoorstepNotes}
                          </div>
                        )}

                        <div className="pl-5.5 flex flex-wrap items-center gap-2">
                          <span className="font-bold text-slate-500">4. GPS: </span>
                          {coords ? (
                            <span className="font-mono text-[11px] rounded bg-white border border-slate-200 px-1.5 py-0.5 text-slate-800">
                              ({coords.lat.toFixed(5)}, {coords.lng.toFixed(5)})
                            </span>
                          ) : (
                            <span className="text-slate-500">Not pinned</span>
                          )}
                          {distEta && (
                            <span className="rounded-full bg-[#f0fdf4] border border-[#bbf7d0] px-2 py-0.5 text-[11px] font-bold text-[#0c831f]">
                              ~{distEta.distanceKm} km · ~{distEta.etaMinutes} mins
                            </span>
                          )}
                          {feeInfo && (
                            <span className="rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                              Del Fee: {feeInfo.freeDeliveryApplied ? 'FREE' : formatInr(feeInfo.totalDeliveryFee)}
                            </span>
                          )}
                        </div>

                        {riderNotes && (
                          <div className="pl-5.5 text-sky-800 font-semibold">
                            Rider Remark: {riderNotes}
                          </div>
                        )}

                        <div className="flex flex-wrap gap-1.5 pt-1.5">
                          {phoneMasked ? (
                            <span
                              aria-disabled="true"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-[11px] font-bold text-slate-500"
                            >
                              <Lock className="h-3.5 w-3.5" /> Phone Masked (
                              {maskCustomerPhone(order.customer_phone)})
                            </span>
                          ) : (
                            <>
                              {tel && (
                                <a
                                  href={`tel:${tel}`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-[11px] font-bold text-slate-800 no-underline"
                                >
                                  <Phone className="h-3.5 w-3.5" /> Call
                                </a>
                              )}
                              {waUrl && (
                                <a
                                  href={waUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#f0fdf4] border border-[#bbf7d0] px-2.5 py-1.5 text-[11px] font-bold text-[#0c831f] no-underline"
                                >
                                  <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                                </a>
                              )}
                            </>
                          )}
                          {mapsUrl && (
                            <a
                              href={mapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-600 hover:bg-sky-700 px-2.5 py-1.5 text-[11px] font-bold text-white no-underline"
                            >
                              <Navigation className="h-3.5 w-3.5" /> Navigate
                            </a>
                          )}
                          {canMap && coords && (
                            <button
                              type="button"
                              onClick={() => setFocusedOrderId(id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 cursor-pointer"
                            >
                              Focus Map
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedMaps((prev) => ({ ...prev, [id]: !prev[id] }))
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 cursor-pointer"
                          >
                            {mapOpen ? 'Hide Preview' : 'Map Preview'}
                          </button>
                        </div>

                        {mapOpen && (
                          <iframe
                            title={`Drop map preview #${orderNum}`}
                            src={
                              coords
                                ? `https://maps.google.com/maps?q=${coords.lat},${coords.lng}&z=16&output=embed`
                                : `https://maps.google.com/maps?q=${encodeURIComponent(
                                    [primaryAddress, landmark].filter(Boolean).join(', ') || 'Egra',
                                  )}&z=15&output=embed`
                            }
                            loading="lazy"
                            referrerPolicy="no-referrer-when-downgrade"
                            className="mt-2 h-40 w-full rounded-xl border border-slate-200"
                          />
                        )}
                      </div>

                      {/* Itemized Bill Accordion */}
                      <div className="rounded-xl border border-slate-200 bg-white">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedBills((prev) => ({ ...prev, [id]: !prev[id] }))
                          }
                          aria-expanded={billOpen}
                          className="flex w-full items-center justify-between px-3 py-2 text-xs font-bold text-slate-800 cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Receipt className="h-3.5 w-3.5 text-[#0c831f]" />
                            Itemized Bill ({itemsCount || '—'} items) · {formatInr(order.total_amount)}
                          </span>
                          {billOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </button>
                        {billOpen && (
                          <div className="border-t border-slate-200 px-3 py-2 space-y-1 text-xs">
                            {items.length > 0 ? (
                              items.map((it, idx) => {
                                const qty = Number(it.quantity ?? it.qty) || 1;
                                const price = Number(it.unit_price ?? it.price ?? 0);
                                const line = Number(it.line_total ?? qty * price);
                                return (
                                  <div key={idx} className="flex justify-between text-slate-700">
                                    <span>
                                      {qty} × {it.item_name || it.name || 'Item'}
                                    </span>
                                    <span className="font-mono">{formatInr(line)}</span>
                                  </div>
                                );
                              })
                            ) : (
                              <div className="text-slate-500">Items synced at counter</div>
                            )}
                            <div className="flex justify-between pt-1 border-t border-slate-100 font-bold text-slate-900">
                              <span>Grand Total</span>
                              <span>{formatInr(order.total_amount)}</span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Rider Notes & Actions */}
                      <div className="space-y-2 pt-1">
                        <input
                          type="text"
                          maxLength={240}
                          value={remarkDrafts[id] || ''}
                          onChange={(e) =>
                            setRemarkDrafts((prev) => ({ ...prev, [id]: e.target.value }))
                          }
                          placeholder="Rider remark (saved to rider_notes, never alters customer notes)"
                          className="w-full rounded-xl border border-slate-200 bg-[#f8fafc] focus:bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0c831f] focus:outline-none"
                        />

                        {needsAccept ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAcceptOrder(id)}
                            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0c831f] py-2.5 text-xs font-extrabold text-white hover:bg-[#096a18] disabled:opacity-60 cursor-pointer"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            <span>{isBusy ? 'Accepting…' : 'Accept Order'}</span>
                          </button>
                        ) : (
                          step && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleMilestoneStep(order, step.status)}
                              className={`w-full inline-flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-extrabold text-white disabled:opacity-60 cursor-pointer ${
                                step.status === 'delivered'
                                  ? isPaid
                                    ? 'bg-[#0c831f] hover:bg-[#096a18]'
                                    : 'bg-slate-500 hover:bg-slate-600'
                                  : 'bg-slate-900 hover:bg-slate-800'
                              }`}
                            >
                              {isBusy ? (
                                'Updating…'
                              ) : step.status === 'delivered' && !isPaid ? (
                                <>
                                  <Lock className="h-3.5 w-3.5" />
                                  <span>Collect Payment Before Delivered</span>
                                </>
                              ) : (
                                <>
                                  {step.status === 'picked_up' ? (
                                    <Package className="h-4 w-4" />
                                  ) : step.status === 'out_for_delivery' ? (
                                    <Bike className="h-4 w-4" />
                                  ) : (
                                    <CheckCircle2 className="h-4 w-4" />
                                  )}
                                  <span>{step.label}</span>
                                </>
                              )}
                            </button>
                          )
                        )}

                        {!isPaid && canCollect && (
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={isBusy || !codAllowed || cashBlockedByLimit}
                              title={
                                !codAllowed
                                  ? 'COD Cash collection disabled by Admin'
                                  : cashBlockedByLimit
                                    ? `Exceeds max cash in hand (${formatInr(maxCashLimit)})`
                                    : undefined
                              }
                              onClick={() => void handleCollectCash(order)}
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0c831f] py-2.5 px-3 text-xs font-bold text-white hover:bg-[#096a18] disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <Banknote className="h-4 w-4" />
                              {!codAllowed
                                ? 'COD Disabled'
                                : cashBlockedByLimit
                                  ? 'Cash Limit Reached'
                                  : `Cash (${formatInr(order.total_amount)})`}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !upiAllowed}
                              title={!upiAllowed ? 'UPI collection disabled by Admin' : undefined}
                              onClick={() => setUpiModalOrder(order)}
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 py-2.5 px-3 text-xs font-bold text-white hover:bg-sky-700 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <QrCode className="h-4 w-4" />
                              {!upiAllowed ? 'UPI Disabled' : 'Dynamic UPI QR'}
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <section className="space-y-4" aria-label="Rider cash handover and history">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase text-slate-500">Completed Trips</div>
                <div className="mt-1 text-lg font-black text-slate-900">{ledger.deliveredCount}</div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase text-slate-500">Cash Collected</div>
                <div className="mt-1 text-lg font-black text-amber-700">
                  {formatInr(ledger.cashCollected)}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase text-slate-500">UPI Collected</div>
                <div className="mt-1 text-lg font-black text-[#0c831f]">
                  {formatInr(ledger.upiCollected)}
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase text-slate-500">Settled Cash</div>
                <div className="mt-1 text-lg font-black text-slate-700">
                  {formatInr(ledger.settledCash)}
                </div>
              </div>
              <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 shadow-xs">
                <div className="text-[11px] font-bold uppercase text-amber-900">
                  Cash Handover Owed
                </div>
                <div className="mt-1 text-lg font-black text-slate-900">
                  {formatInr(ledger.cashInHandOwed)}
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-extrabold text-slate-900">
                    Delivered Trips &amp; Cash Handover Ledger
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Cash handover totals strictly track <code>delivery_payment_mode = &apos;cash&apos;</code> orders.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(['all', 'unsettled', 'settled'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setHistoryFilter(f)}
                      className={`rounded-full px-3 py-1 text-xs font-bold border cursor-pointer ${
                        historyFilter === f
                          ? 'bg-[#0c831f] text-white border-[#0c831f]'
                          : 'bg-[#f8fafc] text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {f === 'all' ? 'All Trips' : f === 'unsettled' ? 'Cash With Rider' : 'Cash Settled'}
                    </button>
                  ))}

                  {hasRequiredRole(profile.role, ['owner', 'admin', 'manager', 'cashier']) &&
                    ledger.cashInHandOwed > 0 && (
                      <button
                        type="button"
                        disabled={handoverBusy}
                        onClick={() => {
                          const firstUnsettled = deliveredOrders.find(
                            (o) =>
                              String(o.delivery_payment_mode || '').toLowerCase() === 'cash' &&
                              !o.delivery_settled_at &&
                              o.assigned_delivery_partner_id,
                          );
                          if (firstUnsettled?.assigned_delivery_partner_id) {
                            void handleSettleHandover(
                              String(firstUnsettled.assigned_delivery_partner_id),
                            );
                          }
                        }}
                        className="rounded-xl bg-[#0c831f] hover:bg-[#096a18] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                      >
                        {handoverBusy ? 'Settling…' : 'Settle Cash Handover'}
                      </button>
                    )}
                </div>
              </div>

              {filteredDelivered.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  No delivered trips match this filter yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 uppercase text-[10px]">
                        <th className="py-2 pr-3">Order</th>
                        <th className="py-2 pr-3">Customer</th>
                        <th className="py-2 pr-3">Delivered</th>
                        <th className="py-2 pr-3">Mode</th>
                        <th className="py-2 pr-3 text-right">Amount</th>
                        <th className="py-2 text-right">Handover</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredDelivered.slice(0, 60).map((o) => {
                        const mode = String(
                          o.delivery_payment_mode || o.payment_method || 'prepaid',
                        ).toLowerCase();
                        const amt =
                          Number(o.delivery_collected_amount) || Number(o.total_amount) || 0;
                        const isCash = mode === 'cash';
                        const settled = Boolean(o.delivery_settled_at);
                        return (
                          <tr key={String(o.id)} className="hover:bg-[#f8fafc]">
                            <td className="py-2.5 pr-3 font-bold text-slate-900">
                              #{o.order_number || String(o.id).slice(0, 8)}
                            </td>
                            <td className="py-2.5 pr-3 text-slate-700">{o.customer_name || 'Customer'}</td>
                            <td className="py-2.5 pr-3 text-slate-500">
                              {formatDateTime(o.delivery_delivered_at || o.updated_at || o.created_at)}
                            </td>
                            <td className="py-2.5 pr-3">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  isCash
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]'
                                }`}
                              >
                                {mode}
                              </span>
                            </td>
                            <td className="py-2.5 pr-3 text-right font-mono font-bold text-slate-900">
                              {formatInr(amt)}
                            </td>
                            <td className="py-2.5 text-right">
                              {isCash ? (
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                    settled
                                      ? 'bg-[#f0fdf4] text-[#0c831f] border border-[#bbf7d0]'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {settled ? 'Settled' : 'With Rider'}
                                </span>
                              ) : (
                                <span className="text-slate-400">N/A (Non-Cash)</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      {upiModalOrder && (
        <UpiCollectionModal
          order={upiModalOrder}
          paymentConfig={paymentConfig}
          onClose={() => setUpiModalOrder(null)}
          onConfirmUpi={handleConfirmUpi}
          onCreateRazorpayLink={handleCreateRazorpayLink}
          onCheckPaymentStatus={handleCheckPaymentStatus}
        />
      )}
    </div>
  );
}
