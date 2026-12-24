import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';

const metaEnv =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env as Record<string, string | boolean | undefined>)
    : {};
const procEnv: Record<string, string | undefined> =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

const isTestEnv =
  metaEnv.MODE === 'test' ||
  procEnv.NODE_ENV === 'test' ||
  procEnv.LIMRA_TEST_ENV === 'true';

const supabaseUrl = String(
  metaEnv.VITE_SUPABASE_URL ||
    procEnv.VITE_SUPABASE_URL ||
    (isTestEnv ? 'http://127.0.0.1:54321' : ''),
).trim();

const supabaseAnonKey = String(
  metaEnv.VITE_SUPABASE_PUBLISHABLE_KEY ||
    metaEnv.VITE_SUPABASE_ANON_KEY ||
    procEnv.VITE_SUPABASE_ANON_KEY ||
    (isTestEnv ? 'test-anon-key-placeholder' : ''),
).trim();

if ((!supabaseUrl || !supabaseAnonKey) && !isTestEnv) {
  console.warn(
    '[supabase] Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in environment configuration.',
  );
}

export const supabase: SupabaseClient = createClient(
  supabaseUrl || 'http://127.0.0.1:54321',
  supabaseAnonKey || 'test-anon-key-placeholder',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  },
);

export interface OrderRealtimePayload {
  id?: string;
  order_number?: number | string;
  status?: string;
  ticket_status?: string;
  delivery_status?: string;
  payment_status?: string;
  invoice_number?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface RiderLocationPayload {
  rider_id?: string;
  order_id?: string | null;
  latitude?: number;
  longitude?: number;
  accuracy?: number | null;
  heading?: number | null;
  speed?: number | null;
  updated_at?: string;
  [key: string]: unknown;
}

export interface RealtimeSubscriptionHandlers<TEvent = Record<string, unknown>> {
  onOrderUpdated?: (payload: OrderRealtimePayload) => void;
  onRiderLocationUpdated?: (payload: RiderLocationPayload) => void;
  onMessage?: (event: string, payload: TEvent) => void;
  onStatusChange?: (status: 'SUBSCRIBED' | 'FALLBACK_POLLING' | 'CLOSED') => void;
  /** Optional HTTP polling fallback invoked immediately on channel error/timeout and on interval. */
  pollFallback?: () => void | Promise<void>;
  /** Polling fallback interval in ms (default: 6000ms). */
  pollIntervalMs?: number;
  /** Channel join timeout before activating polling fallback (default: 6000ms). */
  timeoutMs?: number;
}

function subscribeBroadcastChannelWithFallback<TEvent = Record<string, unknown>>(
  channelName: string,
  handlers: RealtimeSubscriptionHandlers<TEvent>,
): () => void {
  let disposed = false;
  let channel: RealtimeChannel | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let joinTimer: ReturnType<typeof setTimeout> | null = null;
  let pollingActive = false;

  const startPollingFallback = () => {
    if (disposed || pollingActive) return;
    pollingActive = true;
    handlers.onStatusChange?.('FALLBACK_POLLING');

    const runPoll = () => {
      if (disposed || !handlers.pollFallback) return;
      Promise.resolve(handlers.pollFallback()).catch(() => {});
    };

    runPoll();
    if (handlers.pollFallback) {
      const intervalMs = Math.max(2000, handlers.pollIntervalMs ?? 6000);
      pollTimer = setInterval(runPoll, intervalMs);
    }
  };

  try {
    channel = supabase.channel(channelName, {
      config: { broadcast: { self: false, ack: false } },
    });

    channel.on('broadcast', { event: 'order_status_updated' }, (msg) => {
      const payload = (msg?.payload ?? msg) as OrderRealtimePayload;
      handlers.onOrderUpdated?.(payload);
      handlers.onMessage?.('order_status_updated', payload as unknown as TEvent);
    });

    channel.on('broadcast', { event: 'rider_location_updated' }, (msg) => {
      const payload = (msg?.payload ?? msg) as RiderLocationPayload;
      handlers.onRiderLocationUpdated?.(payload);
      handlers.onMessage?.('rider_location_updated', payload as unknown as TEvent);
    });

    channel.on('broadcast', { event: '*' }, (msg) => {
      const eventName = String(msg?.event || 'broadcast');
      if (eventName === 'order_status_updated' || eventName === 'rider_location_updated') return;
      const payload = (msg?.payload ?? msg) as TEvent;
      handlers.onMessage?.(eventName, payload);
    });

    const timeoutMs = Math.max(1500, handlers.timeoutMs ?? 6000);
    joinTimer = setTimeout(() => {
      startPollingFallback();
    }, timeoutMs);

    channel.subscribe((status) => {
      if (disposed) return;
      if (status === 'SUBSCRIBED') {
        if (joinTimer) {
          clearTimeout(joinTimer);
          joinTimer = null;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
          pollingActive = false;
        }
        handlers.onStatusChange?.('SUBSCRIBED');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        startPollingFallback();
      }
    });
  } catch {
    startPollingFallback();
  }

  return () => {
    disposed = true;
    if (joinTimer) clearTimeout(joinTimer);
    if (pollTimer) clearInterval(pollTimer);
    handlers.onStatusChange?.('CLOSED');
    if (channel) {
      supabase.removeChannel(channel).catch(() => {});
    }
  };
}

/**
 * Subscribe to real-time DB Broadcast updates for a specific order (`order:<id>`),
 * automatically falling back to HTTP polling if Realtime fails or times out.
 */
export function subscribeOrderRealtime(
  orderId: string,
  handlers: RealtimeSubscriptionHandlers,
): () => void {
  const cleanId = String(orderId || '').trim();
  if (!cleanId) {
    return () => {};
  }
  return subscribeBroadcastChannelWithFallback(`order:${cleanId}`, handlers);
}

/**
 * Subscribe to real-time DB Broadcast updates for staff operations (`orders:staff`),
 * automatically falling back to HTTP polling if Realtime fails or times out.
 */
export function subscribeStaffRealtime(
  handlers: RealtimeSubscriptionHandlers,
): () => void {
  return subscribeBroadcastChannelWithFallback('orders:staff', handlers);
}

/**
 * Subscribe to real-time DB Broadcast updates for delivery fleet (`delivery:fleet`),
 * automatically falling back to HTTP polling if Realtime fails or times out.
 */
export function subscribeFleetRealtime(
  handlers: RealtimeSubscriptionHandlers,
): () => void {
  return subscribeBroadcastChannelWithFallback('delivery:fleet', handlers);
}
