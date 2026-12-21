import { createClient } from "@supabase/supabase-js";
import { resolveApiUrl } from "./api-base.js";
import { offlineSync, POS_MUTATION_TYPES, ERROR_TYPES, classifyError, isMissingColumnError, isOrderStatusConstraintError, stripExtendedOrderColumns, stripExtendedOrderItemRows, ensureHoldTagInNotes, stripHoldTagFromNotes } from "./offline-sync.js";
import {
  getOrFetchRef,
  invalidateRefCache,
  invalidateAllRefCaches,
  setRefCache,
  getCachedRef,
  getCacheStats,
  DEFAULT_TTLS
} from "./reference-cache.js";
export {
  offlineSync,
  POS_MUTATION_TYPES,
  ERROR_TYPES,
  classifyError,
  isMissingColumnError,
  isOrderStatusConstraintError,
  stripExtendedOrderColumns,
  stripExtendedOrderItemRows,
  ensureHoldTagInNotes,
  stripHoldTagFromNotes,
  getOrFetchRef,
  invalidateRefCache,
  invalidateAllRefCaches,
  setRefCache,
  getCachedRef,
  getCacheStats,
  DEFAULT_TTLS
};

const _metaEnv = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};
const _procEnv = typeof process !== "undefined" && process.env ? process.env : {};
const _isTestEnv = _procEnv.NODE_ENV === "test" || _procEnv.LIMRA_TEST_ENV === "true";

const supabaseUrl =
  _metaEnv.VITE_SUPABASE_URL ||
  _metaEnv.VITE_INSFORGE_URL ||
  _procEnv.VITE_SUPABASE_URL ||
  _procEnv.SUPABASE_URL ||
  (_isTestEnv ? "http://localhost:54321" : "");

const supabaseAnonKey =
  _metaEnv.VITE_SUPABASE_PUBLISHABLE_KEY ||
  _metaEnv.VITE_SUPABASE_ANON_KEY ||
  _metaEnv.VITE_INSFORGE_ANON_KEY ||
  _procEnv.VITE_SUPABASE_ANON_KEY ||
  _procEnv.SUPABASE_ANON_KEY ||
  (_isTestEnv ? "test-anon-key-placeholder" : "");

if (!supabaseUrl || !supabaseAnonKey) {
  const msg = "[supabase] Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY environment configuration.";
  console.error(msg);
  if (!_isTestEnv) {
    throw new Error(msg);
  }
}

// Initialize Supabase Client
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  }
});

// Provide backward-compatible interface (.database and auth aliases)
supabase.database = supabase;

if (typeof window !== "undefined") {
  window.supabase = window.supabase || supabase;
  window.insforge = window.insforge || supabase;
}

if (supabase.auth) {
  supabase.auth.getCurrentUser = async function () {
    try {
      const { data: sessData } = await supabase.auth.getSession();
      if (sessData?.session?.user) {
        return { data: { user: sessData.session.user }, error: null };
      }
      const { data, error } = await supabase.auth.getUser();
      return { data: { user: data?.user || null }, error };
    } catch (e) {
      return { data: { user: null }, error: e };
    }
  };

  const origSignUp = supabase.auth.signUp.bind(supabase.auth);
  supabase.auth.signUp = async function (params = {}) {
    const { email, password, redirectTo, options = {} } = params;
    const mergedOptions = {
      ...options,
      emailRedirectTo: redirectTo || options.emailRedirectTo || (typeof window !== 'undefined' ? window.location.origin + '/admin-login.html' : undefined)
    };
    return await origSignUp({ email, password, options: mergedOptions });
  };

  const origSignInWithOAuth = supabase.auth.signInWithOAuth.bind(supabase.auth);

  let _gsiLoadPromise = null;
  function loadGoogleIdentityScript() {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return Promise.reject(new Error("Browser environment required for Google Sign-In"));
    }
    if (window.google?.accounts?.id) return Promise.resolve(window.google.accounts.id);
    if (_gsiLoadPromise) return _gsiLoadPromise;
    _gsiLoadPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
      if (existing) {
        existing.addEventListener("load", () => resolve(window.google?.accounts?.id), { once: true });
        existing.addEventListener("error", () => reject(new Error("Failed to load Google Sign-In script")), { once: true });
        return;
      }
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.defer = true;
      s.onload = () => {
        if (window.google?.accounts?.id) resolve(window.google.accounts.id);
        else reject(new Error("Google Identity Services unavailable"));
      };
      s.onerror = () => {
        _gsiLoadPromise = null;
        reject(new Error("Failed to load Google Identity Services"));
      };
      document.head.appendChild(s);
    });
    return _gsiLoadPromise;
  }

  async function generateGoogleOAuthNonce() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const rawNonce = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawNonce));
    const hashedNonce = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    return { rawNonce, hashedNonce };
  }

  async function signInWithGoogleIdentityBranded(clientId) {
    const gsi = await loadGoogleIdentityScript();
    const { rawNonce, hashedNonce } = await generateGoogleOAuthNonce();

    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        try { overlay.remove(); } catch {}
        resolve(result);
      };

      // Clean LIMRA-branded modal hosting Google's official button so Google shows "Continue to LIMRA"
      // instead of "<project>.supabase.co" and is never blocked by One Tap cooldown.
      const prev = document.getElementById("limra-google-gsi-overlay");
      if (prev) try { prev.remove(); } catch {}

      const overlay = document.createElement("div");
      overlay.id = "limra-google-gsi-overlay";
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,0.58);backdrop-filter:blur(4px);" +
        "display:flex;align-items:center;justify-content:center;padding:16px;";

      const card = document.createElement("div");
      card.style.cssText =
        "background:#ffffff;border-radius:16px;max-width:380px;width:100%;padding:24px 22px;text-align:center;" +
        "box-shadow:0 24px 48px rgba(15,23,42,0.28);font-family:system-ui,-apple-system,sans-serif;position:relative;";

      card.innerHTML = `
        <button type="button" id="limra-gsi-close" aria-label="Close" style="position:absolute;top:12px;right:12px;border:none;background:#f1f5f9;color:#475569;width:30px;height:30px;border-radius:999px;cursor:pointer;font-size:15px;font-weight:700;">✕</button>
        <div style="font-size:1.75rem;margin-bottom:6px;">🍽️</div>
        <h3 style="margin:0 0 4px;font-size:1.15rem;font-weight:800;color:#0f172a;">Sign in to LIMRA</h3>
        <p style="margin:0 0 18px;font-size:0.84rem;color:#64748b;">Continue securely with your Google account</p>
        <div id="limra-gsi-btn-slot" style="display:flex;justify-content:center;min-height:44px;"></div>
        <p id="limra-gsi-status" style="margin:12px 0 0;font-size:0.78rem;color:#64748b;min-height:18px;"></p>
      `;

      overlay.appendChild(card);
      document.body.appendChild(overlay);

      const closeBtn = card.querySelector("#limra-gsi-close");
      const statusEl = card.querySelector("#limra-gsi-status");
      const slotEl = card.querySelector("#limra-gsi-btn-slot");

      closeBtn?.addEventListener("click", () => done({ data: null, error: null }));
      overlay.addEventListener("click", (ev) => {
        if (ev.target === overlay) done({ data: null, error: null });
      });

      gsi.initialize({
        client_id: clientId,
        nonce: hashedNonce,
        auto_select: false,
        cancel_on_tap_outside: false,
        callback: async (response) => {
          if (!response?.credential) {
            done({ data: null, error: new Error("Google sign-in did not return an ID token.") });
            return;
          }
          if (statusEl) statusEl.textContent = "Verifying with LIMRA...";
          try {
            const res = await supabase.auth.signInWithIdToken({
              provider: "google",
              token: response.credential,
              nonce: rawNonce
            });
            done(res);
          } catch (err) {
            done({ data: null, error: err });
          }
        }
      });

      if (slotEl) {
        gsi.renderButton(slotEl, {
          theme: "outline",
          size: "large",
          type: "standard",
          shape: "pill",
          text: "continue_with",
          width: 300
        });
      }
    });
  }

  supabase.auth.signInWithOAuth = async function (params = {}) {
    const { provider = "google", redirectTo, options = {} } = params;
    const googleClientId =
      (typeof import.meta !== "undefined" && import.meta.env?.VITE_GOOGLE_CLIENT_ID) ||
      (typeof window !== "undefined" && window.__LIMRA_GOOGLE_CLIENT_ID__) ||
      "";

    if (provider === "google" && googleClientId && typeof window !== "undefined") {
      try {
        return await signInWithGoogleIdentityBranded(String(googleClientId).trim());
      } catch (gsiErr) {
        console.warn("[Google Auth] Branded GIS flow unavailable, falling back to Supabase OAuth:", gsiErr?.message || gsiErr);
      }
    }

    const targetRedirect = redirectTo || options.redirectTo || (typeof window !== 'undefined' ? window.location.origin + '/admin-login.html' : undefined);
    return await origSignInWithOAuth({
      provider,
      options: {
        ...options,
        redirectTo: targetRedirect,
        queryParams: options.queryParams || {
          access_type: "offline",
          prompt: "select_account"
        }
      }
    });
  };

  if (!supabase.auth.verifyEmail) {
    supabase.auth.verifyEmail = async function ({ email, otp }) {
      return await supabase.auth.verifyOtp({ email, token: otp, type: "signup" });
    };
  }

  if (!supabase.auth.resendVerificationEmail) {
    supabase.auth.resendVerificationEmail = async function ({ email, redirectTo }) {
      return await supabase.auth.resend({
        email,
        type: "signup",
        options: {
          emailRedirectTo: redirectTo || (typeof window !== 'undefined' ? window.location.origin + '/admin-login.html' : undefined)
        }
      });
    };
  }
}

if (!supabase.realtime) {
  supabase.realtime = {};
}

const activeChannels = new Map();
const realtimeEventHandlers = new Map();

function dispatchRealtimeEvent(eventName, payload, meta = {}) {
  const exact = realtimeEventHandlers.get(eventName) || [];
  const wildcard = realtimeEventHandlers.get("*") || [];
  for (const fn of exact) {
    try { fn(payload, meta); } catch (e) { console.warn("[Realtime Handler Error]:", e?.message || e); }
  }
  for (const fn of wildcard) {
    try { fn({ event: eventName, payload, ...meta }); } catch (e) { console.warn("[Realtime Wildcard Error]:", e?.message || e); }
  }
}

supabase.realtime.on = function (event, handler) {
  if (typeof handler !== "function") return () => {};
  if (!realtimeEventHandlers.has(event)) {
    realtimeEventHandlers.set(event, []);
  }
  const list = realtimeEventHandlers.get(event);
  if (!list.includes(handler)) {
    list.push(handler);
  }
  return () => {
    const arr = realtimeEventHandlers.get(event);
    if (!arr) return;
    const idx = arr.indexOf(handler);
    if (idx >= 0) arr.splice(idx, 1);
  };
};

supabase.realtime.off = function (event, handler) {
  if (!realtimeEventHandlers.has(event)) return;
  if (!handler) {
    realtimeEventHandlers.delete(event);
    return;
  }
  const arr = realtimeEventHandlers.get(event);
  const idx = arr.indexOf(handler);
  if (idx >= 0) arr.splice(idx, 1);
};

supabase.realtime.connect = async function () {
  const handlers = realtimeEventHandlers.get("connect") || [];
  handlers.forEach((fn) => {
    try { fn(); } catch {}
  });
  return { success: true };
};

/**
 * Subscribe to a Supabase Realtime channel with full broadcast AND optional postgres_changes support.
 * Awaits actual `SUBSCRIBED` status (with timeout) and returns `{ data: null, error }` on failure
 * so callers can reliably activate HTTP polling fallbacks.
 */
supabase.realtime.subscribe = async function (channelName, options = {}) {
  const timeoutMs = Number(options?.timeoutMs) > 0 ? Number(options.timeoutMs) : 6000;
  try {
    let ch = activeChannels.get(channelName);
    if (ch) {
      return { data: { channel: channelName }, error: null };
    }

    ch = supabase.channel(channelName, {
      config: { broadcast: { self: false, ack: true } }
    });

    // Bind wildcard broadcast listener so ALL `realtime.on(event, fn)` handlers receive payloads
    ch.on("broadcast", { event: "*" }, (msg) => {
      const evtName = msg?.event || "broadcast";
      const data = msg?.payload !== undefined ? msg.payload : msg;
      dispatchRealtimeEvent(evtName, data, { channel: channelName, type: "broadcast" });
    });

    // Optional postgres_changes bindings (array or single filter object)
    const pgConfigs = Array.isArray(options?.postgresChanges)
      ? options.postgresChanges
      : options?.postgresChanges
        ? [options.postgresChanges]
        : [];

    for (const pgCfg of pgConfigs) {
      if (!pgCfg || !pgCfg.table) continue;
      const filterObj = {
        event: pgCfg.event || "*",
        schema: pgCfg.schema || "public",
        table: pgCfg.table,
        ...(pgCfg.filter ? { filter: pgCfg.filter } : {})
      };
      ch.on("postgres_changes", filterObj, (pgPayload) => {
        if (typeof pgCfg.callback === "function") {
          try { pgCfg.callback(pgPayload); } catch (e) { console.warn("[Realtime PG Callback Error]:", e?.message || e); }
        }
        if (typeof options?.onPostgresChange === "function") {
          try { options.onPostgresChange(pgPayload); } catch {}
        }
        dispatchRealtimeEvent("postgres_changes", pgPayload, { channel: channelName, table: pgCfg.table });
        if (pgCfg.emitEvent) {
          dispatchRealtimeEvent(pgCfg.emitEvent, pgPayload?.new || pgPayload, { channel: channelName, type: "postgres_changes" });
        }
      });
    }

    const subscribed = await new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        finish({ ok: false, error: new Error(`Realtime subscription timed out for channel '${channelName}'`) });
      }, timeoutMs);

      ch.subscribe((status, err) => {
        if (status === "SUBSCRIBED") {
          activeChannels.set(channelName, ch);
          const handlers = realtimeEventHandlers.get("connect") || [];
          handlers.forEach((fn) => {
            try { fn(); } catch {}
          });
          finish({ ok: true, error: null });
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          activeChannels.delete(channelName);
          finish({ ok: false, error: err || new Error(`Realtime channel '${channelName}' failed (${status})`) });
        }
      });
    });

    if (!subscribed.ok) {
      try { await supabase.removeChannel(ch); } catch {}
      return { data: null, error: subscribed.error };
    }

    return { data: { channel: channelName }, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
};

supabase.realtime.unsubscribe = async function (channelName) {
  try {
    const ch = activeChannels.get(channelName);
    if (ch) {
      await supabase.removeChannel(ch);
      activeChannels.delete(channelName);
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err };
  }
};

supabase.realtime.publish = async function (channelName, event, payload) {
  try {
    const existing = activeChannels.get(channelName);
    if (existing) {
      const sendRes = await existing.send({ type: "broadcast", event, payload });
      return { success: sendRes === "ok", status: sendRes };
    }

    // Ephemeral channel: wait for actual SUBSCRIBED state before sending, then clean up
    const ch = supabase.channel(channelName, {
      config: { broadcast: { self: false, ack: true } }
    });
    try {
      const joined = await new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), 5000);
        ch.subscribe((status) => {
          if (status === "SUBSCRIBED") finish(true);
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") finish(false);
        });
      });

      if (!joined) {
        return { success: false, error: new Error(`Failed to join channel '${channelName}' for publish`) };
      }

      const sendRes = await ch.send({ type: "broadcast", event, payload });
      return { success: sendRes === "ok", status: sendRes };
    } finally {
      try { await supabase.removeChannel(ch); } catch {}
    }
  } catch (e) {
    console.warn("[Realtime Publish Notice]:", e?.message || e);
    return { success: false, error: e };
  }
};

supabase.realtime.teardownAll = async function () {
  for (const [name, ch] of activeChannels.entries()) {
    try {
      await supabase.removeChannel(ch);
    } catch (e) {}
  }
  activeChannels.clear();
  realtimeEventHandlers.clear();
};

supabase.realtime.getActiveChannels = function () {
  return Array.from(activeChannels.keys());
};

// Aliases for compatibility
export const insforge = supabase;
export const mongodb = supabase;

function formatError(error) {
  if (!error) return "Unknown error";
  return error.message || error.details || error.hint || JSON.stringify(error);
}

/**
 * 1. Place order via Supabase RPC / Backend API fallback
 */
export async function saveOrder({
  customerName,
  customerPhone,
  items,
  notes = "",
  latitude = null,
  longitude = null,
  landmark = null,
  deliveryAddress = null,
  delivery_address = null,
  deliveryNotes = null,
  locationVerified = false,
  distanceKm = null,
  distance_km = null,
  deliveryFee = null,
  delivery_fee = null,
  lateNightFee = null,
  late_night_fee = null,
  userId = null,
  user_id = null,
  orderType = "delivery",
  tableNumber = null,
  tableZone = null,
  paymentMethod = null,
  paymentStatus = null,
  txnRef = null,
  idempotencyKey = null
}) {
  if (!items || !items.length) {
    throw new Error("Your cart is empty");
  }

  const resolvedDeliveryAddress = deliveryAddress ?? delivery_address ?? null;
  const resolvedDistanceKm = distance_km ?? distanceKm ?? null;
  const resolvedDeliveryFee = delivery_fee ?? deliveryFee ?? null;
  const resolvedLateNightFee = late_night_fee ?? lateNightFee ?? null;

  let resolvedUserId = userId ?? user_id ?? null;
  let sessionAccessToken = null;
  try {
    const { data: sessData } = await supabase.auth.getSession();
    sessionAccessToken = sessData?.session?.access_token || null;
    if (!resolvedUserId && sessData?.session?.user?.id) {
      resolvedUserId = sessData.session.user.id;
    }
  } catch {}

  const isOnlinePayment = paymentMethod === "online" || (paymentStatus === "paid" && txnRef);

  const sourceTag = "[SOURCE: website]";
  const taggedNotes = notes ? (notes.includes("[SOURCE:") ? notes : `${sourceTag} ${notes}`.trim()) : sourceTag;

  // If client is currently offline
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    if (isOnlinePayment) {
      throw new Error("Online payment requires an active internet connection. Please choose Cash on Delivery or connect to the internet.");
    }
    return offlineSync.enqueueCustomerOrder({
      customerName,
      customerPhone,
      items,
      notes: taggedNotes,
      latitude,
      longitude,
      landmark,
      deliveryAddress: resolvedDeliveryAddress,
      delivery_address: resolvedDeliveryAddress,
      deliveryNotes,
      locationVerified,
      distance_km: resolvedDistanceKm,
      delivery_fee: resolvedDeliveryFee,
      late_night_fee: resolvedLateNightFee,
      user_id: resolvedUserId,
      orderType,
      tableNumber,
      tableZone,
      paymentMethod: paymentMethod || "cod",
      paymentStatus: "unpaid",
      txnRef: null,
      idempotencyKey
    });
  }

  const p_items = items.map(function (item) {
    const isVirtual = typeof item.id === "string" || Number(item.id) >= 9000;
    return {
      menu_item_id: isVirtual ? null : Number(item.id),
      item_name: String(item.name || item.item_name || "Item"),
      quantity: Math.max(1, Number(item.qty || item.quantity) || 1),
      unit_price: Number(item.price || item.unit_price) || 0,
      line_total: (Number(item.price || item.unit_price) || 0) * (Math.max(1, Number(item.qty || item.quantity) || 1))
    };
  });

  const finalPayStatus = (txnRef || paymentStatus === "paid") ? "paid" : (paymentStatus || "unpaid");
  const finalPayMethod = paymentMethod || (txnRef ? "online" : "cod");
  const cleanKey = idempotencyKey ? String(idempotencyKey).trim() : null;

  // Prefer authoritative backend /api/orders when delivery fee / distance / late-night fee / delivery_address / user_id are present,
  // or fall back cleanly if place_order RPC is used for legacy compatibility.
  try {
    const headers = { "Content-Type": "application/json" };
    if (cleanKey) headers["x-idempotency-key"] = cleanKey;
    if (sessionAccessToken) headers["Authorization"] = `Bearer ${sessionAccessToken}`;

    const res = await fetch(resolveApiUrl("/api/orders"), {
      method: "POST",
      headers,
      body: JSON.stringify({
        customerName,
        customerPhone,
        items: p_items,
        notes: taggedNotes,
        latitude,
        longitude,
        landmark,
        deliveryAddress: resolvedDeliveryAddress,
        delivery_address: resolvedDeliveryAddress,
        deliveryNotes,
        locationVerified,
        distance_km: resolvedDistanceKm,
        delivery_fee: resolvedDeliveryFee,
        late_night_fee: resolvedLateNightFee,
        user_id: resolvedUserId,
        orderType,
        tableNumber,
        tableZone,
        paymentMethod: finalPayMethod,
        paymentStatus: finalPayStatus,
        txnRef,
        idempotencyKey: cleanKey
      })
    });

    const json = await res.json();
    if (json.success && json.data) return json.data;
    if (res.status >= 400 && res.status < 500) {
      throw new Error(json?.error?.message || json?.error || "Failed to place order");
    }
  } catch (apiErr) {
    if (isOnlinePayment && apiErr?.message && !/fetch|network/i.test(apiErr.message)) {
      throw apiErr;
    }
    console.warn("[supabase] /api/orders failed, trying place_order RPC fallback:", apiErr?.message || apiErr);
  }

  try {
    const result = await supabase.rpc("place_order", {
      p_customer_name: (customerName || "Customer").trim(),
      p_customer_phone: (customerPhone || "").trim(),
      p_notes: taggedNotes,
      p_items: p_items,
      p_latitude: latitude,
      p_longitude: longitude,
      p_landmark: landmark,
      p_delivery_notes: deliveryNotes,
      p_location_verified: locationVerified,
      p_order_type: orderType,
      p_table_number: tableNumber,
      p_table_zone: tableZone,
      p_txn_ref: txnRef,
      p_idempotency_key: cleanKey
    });

    if (!result.error && result.data) {
      return result.data;
    }
    throw new Error(result.error?.message || "Failed to place order");
  } catch (networkErr) {
    if (isOnlinePayment) {
      throw networkErr;
    }
    console.warn("[supabase] Network error during order placement. Enqueueing offline sync:", networkErr);
    return offlineSync.enqueueCustomerOrder({
      customerName,
      customerPhone,
      items,
      notes: taggedNotes,
      latitude,
      longitude,
      landmark,
      deliveryAddress: resolvedDeliveryAddress,
      delivery_address: resolvedDeliveryAddress,
      deliveryNotes,
      locationVerified,
      distance_km: resolvedDistanceKm,
      delivery_fee: resolvedDeliveryFee,
      late_night_fee: resolvedLateNightFee,
      user_id: resolvedUserId,
      orderType,
      tableNumber,
      tableZone,
      paymentMethod: finalPayMethod,
      paymentStatus: "unpaid",
      txnRef: null,
      idempotencyKey: cleanKey
    });
  }
}

/**
 * 2. Save Dine-In Round via Supabase RPC
 */
export async function saveTableRound({
  tableNumber,
  customerName,
  customerPhone,
  items,
  notes = "",
  tableZone = "indoor",
  roundNumber = 1,
  idempotencyKey = null
}) {
  if (!items || !items.length) {
    throw new Error("Cannot place an empty round");
  }

  const cleanKey = idempotencyKey ? String(idempotencyKey).trim() : null;

  const sourceTag = "[SOURCE: table_qr]";
  const taggedNotes = notes ? (notes.includes("[SOURCE:") ? notes : `${sourceTag} ${notes}`.trim()) : sourceTag;

  // If client is currently offline
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return offlineSync.enqueueTableRound({
      tableNumber: Number(tableNumber) || 1,
      customerName: (customerName || "Table Customer").trim(),
      customerPhone: (customerPhone || "").trim(),
      tableZone,
      roundNumber: Number(roundNumber) || 1,
      notes: taggedNotes,
      items,
      idempotencyKey: cleanKey
    });
  }

  const p_items = items.map(function (item) {
    const isVirtual = typeof item.id === "string" || Number(item.id) >= 9000;
    return {
      menu_item_id: isVirtual ? null : Number(item.id),
      item_name: String(item.name || item.item_name || "Item"),
      quantity: Math.max(1, Number(item.qty || item.quantity) || 1),
      unit_price: Number(item.price || item.unit_price) || 0,
      line_total: (Number(item.price || item.unit_price) || 0) * (Math.max(1, Number(item.qty || item.quantity) || 1))
    };
  });

  try {
    const result = await supabase.rpc("place_table_round", {
      p_table_number: Number(tableNumber) || 1,
      p_customer_name: (customerName || "Table Customer").trim(),
      p_customer_phone: (customerPhone || "").trim(),
      p_table_zone: tableZone,
      p_round_number: Number(roundNumber) || 1,
      p_notes: taggedNotes,
      p_items: p_items,
      p_idempotency_key: cleanKey
    });

    if (!result.error && result.data) return result.data;
  } catch (e) {}

  // Fallback to /api/db rpc
  try {
    const res = await fetch(resolveApiUrl("/api/db"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "rpc",
        rpc: "place_table_round",
        params: {
          p_table_number: Number(tableNumber) || 1,
          p_customer_name: (customerName || "Table Customer").trim(),
          p_customer_phone: (customerPhone || "").trim(),
          p_table_zone: tableZone,
          p_round_number: Number(roundNumber) || 1,
          p_notes: taggedNotes,
          p_items: p_items,
          p_idempotency_key: cleanKey
        }
      })
    });

    const json = await res.json();
    if (json.data) return json.data;
  } catch (e) {}

  // Fallback to /api/orders backend endpoint
  try {
    const headers = { "Content-Type": "application/json" };
    if (cleanKey) headers["x-idempotency-key"] = cleanKey;

    const res2 = await fetch(resolveApiUrl("/api/orders"), {
      method: "POST",
      headers,
      body: JSON.stringify({
        customerName: (customerName || "Table Customer").trim(),
        customerPhone: (customerPhone || "").trim(),
        items: p_items,
        notes,
        orderType: "table",
        tableNumber: Number(tableNumber) || 1,
        tableZone: tableZone,
        idempotencyKey: cleanKey
      })
    });

    const json2 = await res2.json();
    if (json2.data || json2.success) return json2.data || json2;
    throw new Error(json2.error || "Failed to place table round");
  } catch (networkErr) {
    console.warn("[supabase] Table round network failed, enqueueing offline:", networkErr);
    return offlineSync.enqueueTableRound({
      tableNumber: Number(tableNumber) || 1,
      customerName: (customerName || "Table Customer").trim(),
      customerPhone: (customerPhone || "").trim(),
      tableZone,
      roundNumber: Number(roundNumber) || 1,
      notes: notes ? notes.trim() : "",
      items,
      idempotencyKey: cleanKey
    });
  }
}

/**
 * 2.1 Request Table Service (Call Waiter / Request Bill)
 */
export async function requestTableService({
  tableNumber,
  serviceType,
  customerName = "Dine-in Guest",
  notes = ""
}) {
  const tblNum = Number(tableNumber) || 1;
  const sType = serviceType === "request_bill" ? "request_bill" : "call_waiter";

  try {
    const result = await supabase.rpc("request_table_service", {
      p_table_number: tblNum,
      p_service_type: sType,
      p_customer_name: (customerName || "Dine-in Guest").trim(),
      p_notes: notes ? notes.trim() : null
    });
    if (!result.error && result.data) return result.data;
  } catch (e) {}

  // Fallback to /api/db rpc
  try {
    const res = await fetch(resolveApiUrl("/api/db"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "rpc",
        rpc: "request_table_service",
        params: {
          p_table_number: tblNum,
          p_service_type: sType,
          p_customer_name: (customerName || "Dine-in Guest").trim(),
          p_notes: notes ? notes.trim() : null
        }
      })
    });
    const json = await res.json();
    if (json.data) return json.data;
    if (json.error) throw new Error(json.error.message || json.error);
  } catch (e) {
    throw e;
  }

  throw new Error("Failed to send service request. Please notify staff directly.");
}

/**
 * 3. Save Booking via Supabase RPC
 */
export async function saveBooking(booking) {
  if (!booking.customer_name || !booking.customer_phone) {
    throw new Error("Name and phone are required");
  }

  const payload = {
    p_type: booking.type || "table",
    p_customer_name: booking.customer_name,
    p_customer_phone: booking.customer_phone,
    p_booking_date: booking.booking_date || null,
    p_booking_time: booking.booking_time || null,
    p_guests: booking.guests !== undefined ? booking.guests : null,
    p_preference: booking.preference || null,
    p_seat_label: booking.seat_label || null,
    p_event_type: booking.event_type || null,
    p_budget: booking.budget || null,
    p_catering: booking.catering || null,
    p_venue: booking.venue || null,
    p_message: booking.message || null,
    p_notes: booking.notes || null
  };

  try {
    const result = await supabase.rpc("place_booking", payload);
    if (!result.error && result.data) return result.data;
  } catch (e) {}

  const res = await fetch(resolveApiUrl("/api/db"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "rpc", rpc: "place_booking", params: payload })
  });
  const json = await res.json();
  if (json.data) return json.data;
  throw new Error(json.error?.message || "Failed to save booking");
}

function normalizeRpcList(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (typeof data === "string") {
    try {
      const parsed = JSON.parse(data);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }
  return [data];
}

export async function getCustomerBookings(phone) {
  try {
    const result = await supabase.rpc("get_customer_bookings", {
      p_phone: String(phone).trim()
    });
    if (!result.error && result.data) return normalizeRpcList(result.data);
  } catch (e) {}

  const res = await fetch(resolveApiUrl("/api/db"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "rpc", rpc: "get_customer_bookings", params: { p_phone: String(phone).trim() } })
  });
  const json = await res.json();
  return normalizeRpcList(json.data);
}

export async function getCustomerOrders(phone) {
  try {
    const result = await supabase.rpc("get_customer_orders", {
      p_phone: String(phone).trim()
    });
    if (!result.error && result.data) return normalizeRpcList(result.data);
  } catch (e) {}

  const res = await fetch(resolveApiUrl("/api/db"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "rpc", rpc: "get_customer_orders", params: { p_phone: String(phone).trim() } })
  });
  const json = await res.json();
  return normalizeRpcList(json.data);
}

export function parseMenuOverrideDescription(rawDesc) {
  const str = String(rawDesc || '');
  const isNoGst = str.includes('[NO_GST]');
  const isDeleted = str.includes('[DELETED]');
  
  const nameMatch = str.match(/\[NAME:(.*?)\]/);
  const catMatch = str.match(/\[CAT:(.*?)\]/);
  const dietMatch = str.match(/\[DIET:(.*?)\]/);
  const imageMatch = str.match(/\[IMAGE:(.*?)\]/);

  const cleanDesc = str
    .replace(/\[NO_GST\]/g, '')
    .replace(/\[DELETED\]/g, '')
    .replace(/\[NAME:[^\]]*\]/g, '')
    .replace(/\[CAT:[^\]]*\]/g, '')
    .replace(/\[DIET:[^\]]*\]/g, '')
    .replace(/\[IMAGE:[^\]]*\]/g, '')
    .trim();

  return {
    clean_description: cleanDesc,
    gst_applicable: !isNoGst,
    is_deleted: isDeleted,
    name: nameMatch ? nameMatch[1].trim() : null,
    category: catMatch ? catMatch[1].trim() : null,
    diet: dietMatch ? dietMatch[1].trim() : null,
    image: imageMatch ? imageMatch[1].trim() : null
  };
}

export function encodeMenuOverrideDescription(rawDesc, metadata = {}) {
  let cleanDesc = String(rawDesc || '')
    .replace(/\[NO_GST\]/g, '')
    .replace(/\[DELETED\]/g, '')
    .replace(/\[NAME:[^\]]*\]/g, '')
    .replace(/\[CAT:[^\]]*\]/g, '')
    .replace(/\[DIET:[^\]]*\]/g, '')
    .replace(/\[IMAGE:[^\]]*\]/g, '')
    .trim();

  const tags = [];
  if (metadata.gst_applicable === false) tags.push('[NO_GST]');
  if (metadata.is_deleted === true) tags.push('[DELETED]');
  if (metadata.name) tags.push(`[NAME:${metadata.name.trim()}]`);
  if (metadata.category) tags.push(`[CAT:${metadata.category.trim()}]`);
  if (metadata.diet) tags.push(`[DIET:${metadata.diet.trim()}]`);
  if (metadata.image) tags.push(`[IMAGE:${metadata.image.trim()}]`);

  return tags.length ? `${cleanDesc} ${tags.join(' ')}`.trim() : cleanDesc;
}

export async function uploadDishPhotoToStorage(fileOrBlob, filename = 'dish.webp', fallbackDataUrl = null) {
  const safeName = (filename || 'dish_photo')
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 50);
  const targetFileName = `${safeName}_${Date.now()}.webp`;

  // 1. Try Supabase Storage bucket 'menu-images'
  try {
    if (supabase && supabase.storage) {
      const { data, error } = await supabase.storage
        .from('menu-images')
        .upload(targetFileName, fileOrBlob, {
          contentType: fileOrBlob?.type || 'image/webp',
          upsert: true
        });

      if (!error && data) {
        const { data: urlData } = supabase.storage.from('menu-images').getPublicUrl(targetFileName);
        if (urlData && urlData.publicUrl) {
          return urlData.publicUrl;
        }
      }
    }
  } catch (err) {
    console.warn('[Storage] Supabase storage upload notice:', err.message);
  }

  // 2. Try Backend API endpoint /api/upload-image
  try {
    let base64Payload = fallbackDataUrl;
    if (!base64Payload && fileOrBlob) {
      base64Payload = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(fileOrBlob);
      });
    }

    if (base64Payload) {
      const headers = { 'Content-Type': 'application/json' };
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          headers.Authorization = `Bearer ${sessionData.session.access_token}`;
        }
      } catch (e) {}
      const res = await fetch(resolveApiUrl('/api/upload-image'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ image: base64Payload, filename: safeName })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.url) {
          return json.url;
        }
      }
    }
  } catch (backendErr) {
    console.warn('[Storage] Backend upload endpoint notice:', backendErr.message);
  }

  // 3. Fallback to client-side compressed Data URL if within strict 150KB limit
  if (fallbackDataUrl && fallbackDataUrl.length < 200 * 1024) {
    return fallbackDataUrl;
  }

  throw new Error('Failed to upload image to storage or backend.');
}

export async function getMenuOverrides(force = false) {
  return await getOrFetchRef('menu_overrides', async () => {
    let rawItems = [];
    const { data, error } = await supabase.from("menu_overrides").select("*");
    if (!error && data) {
      rawItems = data;
    } else {
      const res = await fetch(resolveApiUrl("/api/menu"));
      const json = await res.json();
      rawItems = json.data || [];
    }

    return rawItems.map(item => {
      const parsed = parseMenuOverrideDescription(item.description);
      return {
        ...item,
        raw_description: item.description,
        description: parsed.clean_description,
        gst_applicable: item.gst_applicable !== undefined ? item.gst_applicable : parsed.gst_applicable,
        is_deleted: item.is_deleted !== undefined ? item.is_deleted : parsed.is_deleted,
        name: item.name || parsed.name || null,
        category: item.category || parsed.category || null,
        diet: item.diet || parsed.diet || null,
        image: item.image || item.image_url || parsed.image || null
      };
    });
  }, force, DEFAULT_TTLS.menu_overrides);
}

export async function saveMenuOverride(override) {
  const desc = encodeMenuOverrideDescription(override.description || '', {
    gst_applicable: override.gst_applicable,
    is_deleted: override.is_deleted,
    name: override.name,
    category: override.category,
    diet: override.diet,
    image: override.image || override.image_url
  });

  const payload = {
    id: Number(override.id),
    price: parseFloat(override.price) || 0,
    available: override.available !== false,
    featured: override.featured === true,
    mrp: override.mrp !== null && override.mrp !== undefined && !isNaN(parseFloat(override.mrp)) ? parseFloat(override.mrp) : null,
    description: desc,
    updated_at: new Date().toISOString()
  };

  const { data, error } = await supabase.from("menu_overrides").upsert(payload).select();
  if (error) throw new Error(formatError(error));
  invalidateRefCache('menu_overrides');
  return data;
}

export async function getCoupons(force = false) {
  return await getOrFetchRef('coupons', async () => {
    const { data, error } = await supabase
      .from("coupons")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(formatError(error));
    return data || [];
  }, force, DEFAULT_TTLS.coupons);
}

export async function deleteCoupon(code) {
  const cleanCode = String(code).trim().toUpperCase();
  const { data, error } = await supabase.from("coupons").delete().eq("code", cleanCode);
  if (error) throw new Error(formatError(error));
  invalidateRefCache('coupons');
  return data;
}

export async function saveCoupon(coupon) {
  const cleanCode = String(coupon.code).trim().toUpperCase();

  if (coupon.is_auto_send) {
    await supabase.from("coupons").update({ is_auto_send: false }).eq("is_auto_send", true);
  }

  const payload = {
    code: cleanCode,
    discount_pct: parseInt(coupon.discount_pct || coupon.discount_value, 10) || 10,
    max_uses: parseInt(coupon.max_uses || coupon.usage_limit, 10) || 100,
    expiry_date: coupon.expiry_date || coupon.valid_until,
    min_bill: parseFloat(coupon.min_bill || coupon.min_order) || 0,
    active: coupon.active !== false && coupon.is_active !== false,
    is_auto_send: coupon.is_auto_send === true
  };

  const { data, error } = await supabase.from("coupons").upsert(payload).select();
  if (error) throw new Error(formatError(error));
  invalidateRefCache('coupons');
  return data;
}

export async function validateCouponCode(code, subtotal = 0, phone = null) {
  if (!code) return { valid: false, message: "Coupon code is required" };
  const cleanCode = String(code).trim().toUpperCase();

  const { data: list, error } = await supabase
    .from("coupons")
    .select("*")
    .eq("code", cleanCode)
    .eq("active", true);

  if (error || !list || list.length === 0) {
    return { valid: false, message: "Invalid or inactive coupon code" };
  }

  const coupon = list[0];

  if (coupon.expiry_date && new Date(coupon.expiry_date) < new Date()) {
    return { valid: false, message: "Coupon code has expired" };
  }

  if (coupon.max_uses && coupon.used_count >= coupon.max_uses) {
    return { valid: false, message: "Coupon usage limit reached" };
  }

  if (coupon.min_bill && subtotal < parseFloat(coupon.min_bill)) {
    return { valid: false, message: `Minimum bill of ₹${parseFloat(coupon.min_bill).toFixed(2)} required` };
  }

  if (phone && String(phone).trim()) {
    const cleanPhone = String(phone).trim();
    const { data: usage } = await supabase
      .from("coupon_usage")
      .select("id")
      .eq("coupon_code", cleanCode)
      .eq("customer_phone", cleanPhone);

    if (usage && usage.length > 0) {
      return { valid: false, message: "You have already used this coupon" };
    }
  }

  const discountPct = Number(coupon.discount_pct || coupon.discount_value) || 0;
  const discountAmount = Math.round(((subtotal * discountPct) / 100) * 100) / 100;
  const finalAmount = Math.max(0, subtotal - discountAmount);

  return {
    valid: true,
    coupon,
    discountAmount,
    finalAmount
  };
}

export async function redeemCoupon(code, phone, orderId) {
  const cleanCode = String(code).trim().toUpperCase();
  const cleanPhone = phone ? String(phone).trim() : null;

  await supabase.from("coupon_usage").insert([
    {
      coupon_code: cleanCode,
      customer_phone: cleanPhone,
      order_id: orderId || null
    }
  ]);

  const { data: current } = await supabase.from("coupons").select("used_count").eq("code", cleanCode);

  const newCount = (current && current[0] ? current[0].used_count : 0) + 1;
  await supabase.from("coupons").update({ used_count: newCount }).eq("code", cleanCode);
  invalidateRefCache('coupons');

  return true;
}

export async function recordCouponUsage(couponCode, orderId, discountAmount, customerPhone) {
  return await redeemCoupon(couponCode, customerPhone, orderId);
}

export async function getCombos(force = false) {
  return await getOrFetchRef('combos', async () => {
    const { data, error } = await supabase
      .from("combos")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(formatError(error));
    const rows = data || [];
    // Exclude custom dishes so combo deals only list real combo packages
    return rows.filter(r => !(r.items && (r.items.is_custom_dish === true || r.items.is_custom_dish === 'true')));
  }, force, DEFAULT_TTLS.combos);
}

export async function deleteCombo(id) {
  const { data, error } = await supabase.from("combos").delete().eq("id", Number(id));
  if (error) throw new Error(formatError(error));
  invalidateRefCache('combos');
  invalidateRefCache('custom_dishes');
  return data;
}

export async function saveCombo(combo) {
  const payload = {
    name: combo.name.trim(),
    description: combo.description ? combo.description.trim() : "",
    price: parseFloat(combo.price) || 0,
    mrp: combo.mrp ? parseFloat(combo.mrp) : null,
    items: combo.items,
    available: combo.available !== false,
    image_url: combo.image_url || null
  };

  if (combo.id) {
    payload.id = Number(combo.id);
  }

  const { data, error } = await supabase.from("combos").upsert(payload).select();
  if (error) throw new Error(formatError(error));
  invalidateRefCache('combos');
  invalidateRefCache('custom_dishes');
  return data;
}

// ────────────────────────────────────────────────────────
// 🍽️ PERMANENT CUSTOM DISHES DATABASE CRUD
// ────────────────────────────────────────────────────────
export async function getCustomDishes(force = false) {
  return await getOrFetchRef('custom_dishes', async () => {
    try {
      const { data, error } = await supabase
        .from("combos")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) {
        console.warn("[Database] Supabase custom dishes fetch warning:", error);
        const saved = (typeof localStorage !== 'undefined') ? localStorage.getItem('limra_custom_foods') : null;
        return saved ? JSON.parse(saved) : [];
      }

      const rows = data || [];
      const customDishes = rows
        .filter(r => r.items && (r.items.is_custom_dish === true || r.items.is_custom_dish === 'true'))
        .map(r => ({
          id: `custom_${r.id}`,
          db_id: r.id,
          name: r.name,
          category: r.items?.category || 'General',
          diet: r.items?.diet || (r.items?.is_veg ? 'veg' : 'nonveg'),
          is_veg: r.items?.is_veg !== false && r.items?.diet !== 'nonveg',
          price: parseFloat(r.price || 0),
          mrp: r.mrp ? parseFloat(r.mrp) : null,
          image: r.image_url || null,
          description: r.description || '',
          available: r.available !== false,
          featured: Boolean(r.items?.featured),
          is_custom: true,
          gst_applicable: r.items?.gst_applicable !== false
        }));

      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('limra_custom_foods', JSON.stringify(customDishes));
        } catch {}
      }

      return customDishes;
    } catch (err) {
      console.error("[Database] Failed to get custom dishes from database:", err);
      const saved = (typeof localStorage !== 'undefined') ? localStorage.getItem('limra_custom_foods') : null;
      return saved ? JSON.parse(saved) : [];
    }
  }, force, DEFAULT_TTLS.custom_dishes);
}

// ────────────────────────────────────────────────────────
// 📍 DELIVERY AREAS WITH TTL CACHING
// ────────────────────────────────────────────────────────
export async function getDeliveryAreas(force = false) {
  return await getOrFetchRef('delivery_areas', async () => {
    const { data, error } = await supabase
      .from("delivery_areas")
      .select("id, name, delivery_fee, min_order, estimated_time")
      .order("name", { ascending: true });
    if (error) throw new Error(formatError(error));
    return (data || []).map(p => ({
      ...p,
      id: String(p.id),
      name: p.name || '',
      charge: Number(p.delivery_fee ?? 0),
      delivery_fee: Number(p.delivery_fee ?? 0)
    }));
  }, force, DEFAULT_TTLS.delivery_areas);
}

export async function saveCustomDish(dish) {
  const isVeg = dish.is_veg === true || dish.diet === 'veg';
  const payload = {
    name: dish.name.trim(),
    description: dish.description ? dish.description.trim() : "",
    price: parseFloat(dish.price) || 0,
    mrp: dish.mrp ? parseFloat(dish.mrp) : null,
    available: dish.available !== false,
    image_url: dish.image || dish.image_url || null,
    items: {
      is_custom_dish: true,
      category: dish.category || 'General',
      diet: dish.diet || (isVeg ? 'veg' : 'nonveg'),
      is_veg: isVeg,
      featured: Boolean(dish.featured),
      gst_applicable: dish.gst_applicable !== false
    }
  };

  const rawId = dish.db_id || dish.id;
  if (rawId) {
    const numId = typeof rawId === 'number' ? rawId : Number(String(rawId).replace(/^custom_/, ''));
    if (!isNaN(numId) && numId > 0) {
      payload.id = numId;
    }
  }

  const { data, error } = await supabase.from("combos").upsert(payload).select();
  if (error) throw new Error(formatError(error));
  invalidateRefCache('custom_dishes');
  invalidateRefCache('combos');

  const saved = data && data[0] ? data[0] : payload;
  const savedId = saved.id || payload.id;
  const formattedDish = {
    id: `custom_${savedId}`,
    db_id: savedId,
    name: saved.name,
    category: saved.items?.category || dish.category || 'General',
    diet: saved.items?.diet || dish.diet || (isVeg ? 'veg' : 'nonveg'),
    is_veg: isVeg,
    price: parseFloat(saved.price || 0),
    mrp: saved.mrp ? parseFloat(saved.mrp) : null,
    image: saved.image_url || dish.image || null,
    description: saved.description || dish.description || '',
    available: saved.available !== false,
    featured: Boolean(saved.items?.featured || dish.featured),
    is_custom: true,
    gst_applicable: dish.gst_applicable !== false
  };

  return formattedDish;
}

export async function deleteCustomDish(id) {
  const rawId = id;
  const numId = typeof rawId === 'number' ? rawId : Number(String(rawId).replace(/^custom_/, ''));
  if (isNaN(numId)) throw new Error("Invalid custom dish ID");

  const { data, error } = await supabase.from("combos").delete().eq("id", numId);
  if (error) throw new Error(formatError(error));
  invalidateRefCache('custom_dishes');
  invalidateRefCache('combos');
  return data;
}

export async function deleteOrder(orderId) {
  if (!orderId) throw new Error("Order ID is required");
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(String(orderId));

  // 1. Delete associated order items
  if (isUuid) {
    await supabase.from("order_items").delete().eq("order_id", orderId);
  }

  // 2. Delete order row
  let q = supabase.from("orders").delete();
  if (isUuid) {
    q = q.eq("id", orderId);
  } else {
    q = q.eq("order_number", Number(orderId));
  }

  const { data, error } = await q.select();
  if (error) throw new Error(formatError(error));
  return data;
}

/**
 * One-click / automatic seed helper: migrates legacy static menu.js items,
 * menu_overrides, and localStorage custom categories into public.categories
 * and public.items when public.items is empty.
 */
export async function syncLegacyMenuToDatabase(options = {}) {
  const { force = false } = options;
  try {
    const { data: existingItems, error: checkErr } = await supabase
      .from("items")
      .select("id")
      .limit(1);

    if (checkErr) {
      return { success: false, skipped: true, reason: checkErr.message };
    }
    if (!force && Array.isArray(existingItems) && existingItems.length > 0) {
      return { success: true, skipped: true, reason: "Items table already populated" };
    }

    const [{ menuItems, categoryLabels, categoryEmojis, categoryTabOrder }, overrides, customDishes, taxesRes] = await Promise.all([
      import("../data/menu.js"),
      getMenuOverrides(true).catch(() => []),
      getCustomDishes(true).catch(() => []),
      supabase.from("taxes").select("id, name, apply_to_all").eq("active", true)
    ]);

    const defaultTaxIds = (taxesRes?.data || []).filter(t => t.apply_to_all).map(t => t.id);
    const overrideMap = new Map((overrides || []).map(o => [String(o.id), o]));

    let customCategories = [];
    if (typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem("limra_custom_categories");
        if (raw) customCategories = JSON.parse(raw) || [];
      } catch {}
    }

    const palette = ["#10b981", "#3b82f6", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#ec4899", "#0f766e"];
    const catSlugs = Array.from(new Set([
      ...(categoryTabOrder || []),
      ...Object.keys(categoryLabels || {}),
      ...customCategories.map(c => c.key)
    ])).filter(Boolean);

    const categoryRows = catSlugs.map((slug, idx) => {
      const custom = customCategories.find(c => c.key === slug);
      return {
        name: custom?.label || categoryLabels?.[slug] || slug,
        slug,
        color_hex: custom?.color_hex || palette[idx % palette.length],
        emoji: custom?.emoji || categoryEmojis?.[slug] || "🍽️",
        sort_order: idx,
        active: true
      };
    });

    if (categoryRows.length > 0) {
      await supabase.from("categories").upsert(categoryRows, { onConflict: "slug" });
    }

    const { data: dbCategories } = await supabase.from("categories").select("id, slug");
    const catIdBySlug = new Map((dbCategories || []).map(c => [c.slug, c.id]));

    const allLegacy = [...(menuItems || []), ...(customDishes || [])];
    const itemPayloads = [];
    for (let idx = 0; idx < allLegacy.length; idx++) {
      const base = allLegacy[idx];
      const ov = overrideMap.get(String(base.id));
      if (ov?.is_deleted) continue;

      const catSlug = ov?.category || base.category || "biryani";
      const gstApplicable = ov ? ov.gst_applicable !== false : base.gst_applicable !== false;
      itemPayloads.push({
        legacy_menu_id: String(base.id),
        name: (ov?.name || base.name || "Dish").trim(),
        category_id: catIdBySlug.get(catSlug) || null,
        description: ov?.clean_description ?? ov?.description ?? base.description ?? "",
        available_for_sale: ov ? ov.available !== false : base.available !== false,
        sold_by: "each",
        price: Number(ov?.price ?? base.price ?? 0),
        cost: Number(base.cost ?? 0),
        sku: `LIM-${String(base.id).replace(/[^a-zA-Z0-9]/g, "").toUpperCase()}`,
        barcode: null,
        is_composite: false,
        track_stock: false,
        pos_representation: (ov?.image || base.image) ? "image" : "color_shape",
        color_hex: palette[idx % palette.length],
        shape: "square",
        image_url: ov?.image || base.image || null,
        tax_ids: gstApplicable ? defaultTaxIds : [],
        diet: ov?.diet || base.diet || (base.veg ? "veg" : "nonveg"),
        featured: Boolean(ov?.featured ?? base.featured)
      });
    }

    if (itemPayloads.length > 0) {
      for (let i = 0; i < itemPayloads.length; i += 100) {
        const chunk = itemPayloads.slice(i, i + 100);
        await supabase.from("items").upsert(chunk, { onConflict: "legacy_menu_id" });
      }
    }

    return {
      success: true,
      categoriesCount: categoryRows.length,
      itemsCount: itemPayloads.length
    };
  } catch (err) {
    console.warn("[syncLegacyMenuToDatabase] Notice:", err?.message || err);
    return { success: false, error: err?.message || String(err) };
  }
}

export default supabase;
