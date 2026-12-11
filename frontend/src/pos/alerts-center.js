/**
 * =============================================================================
 * LIMRA — ADMIN ALERTS & NOTIFICATION CENTER UI
 * =============================================================================
 * Mounts into `#alerts-center-root` (or `#panel-alerts-center`) and talks to
 * `/api/alerts` for:
 *   - Owner Alert Emails (chip/comma list)
 *   - Instant New-Order Email & Unaccepted Order Escalation timeouts (3m / 7m)
 *   - Low-Stock Email Alerts + Cooldown hours + Daily Digest schedule
 *   - Store Accepting Online Orders toggle (+ header pill sync)
 *   - Test Email actions (Order Alert & Low-Stock Alert) + Manual Stock Check
 *   - Live POS Terminal Heartbeat indicator + Recent notification_logs ledger
 */
import { staffFetch } from '../lib/staff-api.js';
import { escapeHtml } from './pos-utils.js';
import { posState } from './state.js';

export const POS_HEARTBEAT_INTERVAL_MS = 60_000;
const HEARTBEAT_STALE_MS = 180_000; // 3 minutes

function notify(msg, type = 'info') {
  if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
    window.showToast(msg, type);
  }
}

/** Pure helper: parse comma/semicolon/whitespace separated email strings cleanly. */
export function parseAlertEmailsInput(raw) {
  if (Array.isArray(raw)) {
    return parseAlertEmailsInput(raw.join(','));
  }
  const tokens = String(raw || '')
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const seen = new Set();
  const valid = [];
  for (const email of tokens) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !seen.has(email)) {
      seen.add(email);
      valid.push(email);
    }
  }
  return valid;
}

/** Pure helper: evaluate POS terminal heartbeat health from `/api/alerts` response. */
export function formatHeartbeatStatus(heartbeat, nowMs = Date.now()) {
  const hb = heartbeat && typeof heartbeat === 'object' ? heartbeat : {};
  const lastSeenIso =
    hb.latestLastSeenAt ||
    hb.lastSeenAt ||
    hb.last_seen_at ||
    hb.latestHeartbeatAt ||
    (Array.isArray(hb.devices) && hb.devices[0]?.last_seen_at) ||
    null;

  const activeCount = Number(hb.activeDeviceCount ?? hb.activeDevices ?? hb.activeCount ?? 0);

  if (!lastSeenIso) {
    const isOn = Boolean(hb.isOnline ?? hb.online ?? hb.posOnline);
    return {
      online: isOn,
      label: isOn ? 'POS Online' : 'POS Offline (No Heartbeat)',
      ageSec: null,
      activeCount
    };
  }

  const ts = new Date(lastSeenIso).getTime();
  if (Number.isNaN(ts)) {
    return {
      online: false,
      label: 'POS Offline',
      ageSec: null,
      activeCount: 0
    };
  }

  const ageMs = Math.max(0, nowMs - ts);
  const ageSec =
    typeof hb.secondsSinceLastSeen === 'number' && Number.isFinite(hb.secondsSinceLastSeen)
      ? Math.max(0, Math.round(hb.secondsSinceLastSeen))
      : Math.round(ageMs / 1000);
  const online = typeof hb.isOnline === 'boolean' ? hb.isOnline && ageMs <= HEARTBEAT_STALE_MS : ageMs <= HEARTBEAT_STALE_MS;
  const ageText =
    ageSec < 60
      ? `${ageSec}s ago`
      : ageSec < 3600
      ? `${Math.floor(ageSec / 60)}m ago`
      : `${Math.floor(ageSec / 3600)}h ago`;

  return {
    online,
    label: online ? `POS Online · Last ping ${ageText}` : `POS Offline · Last seen ${ageText}`,
    ageSec,
    activeCount: activeCount || (online ? 1 : 0)
  };
}

function normalizeAlertsPayload(data) {
  const settings = data?.settings || data?.storeSettings || data || {};
  const logs = Array.isArray(data?.logs)
    ? data.logs
    : Array.isArray(data?.notification_logs)
    ? data.notification_logs
    : Array.isArray(data?.recentLogs)
    ? data.recentLogs
    : [];
  const heartbeat = data?.posHeartbeat || data?.heartbeat || {
    latestLastSeenAt: data?.pos_last_seen_at || null,
    isOnline: data?.pos_online,
    activeDeviceCount: data?.active_pos_count
  };
  const providerStatus = data?.providerStatus || {
    resendConfigured: false,
    fromEmail: null
  };

  return {
    settings: {
      admin_alert_emails: parseAlertEmailsInput(settings.admin_alert_emails || []),
      notify_on_new_online_order: settings.notify_on_new_online_order !== false,
      unaccepted_order_alert_minutes: Math.max(1, Number(settings.unaccepted_order_alert_minutes ?? 3) || 3),
      unaccepted_order_critical_minutes: Math.max(2, Number(settings.unaccepted_order_critical_minutes ?? 7) || 7),
      notify_on_low_stock: settings.notify_on_low_stock !== false,
      low_stock_alert_cooldown_hours: Math.max(1, Number(settings.low_stock_alert_cooldown_hours ?? 12) || 12),
      daily_digest_enabled: settings.daily_digest_enabled !== false,
      daily_digest_time: String(settings.daily_digest_time || '09:00').slice(0, 5),
      store_accepting_online_orders: settings.store_accepting_online_orders !== false
    },
    logs,
    heartbeat,
    providerStatus
  };
}

/** Update the Admin header Store Open/Closed Online Orders pill cleanly. */
export function syncHeaderStoreOnlinePill(isAccepting) {
  if (typeof document === 'undefined') return;
  const pill = document.getElementById('header-store-online-toggle');
  if (!pill) return;
  const open = isAccepting !== false;
  pill.dataset.storeOpen = open ? 'true' : 'false';
  pill.dataset.accepting = open ? 'true' : 'false';
  pill.setAttribute('aria-pressed', open ? 'true' : 'false');
  pill.classList.toggle('is-open', open);
  pill.classList.toggle('is-closed', !open);
  pill.title = open
    ? 'Website Online Orders are ACTIVE. Click to pause online ordering.'
    : 'Website Online Orders are PAUSED. Click to reopen online ordering.';

  const dot = pill.querySelector('.store-status-dot, [data-status-dot]');
  if (dot) {
    dot.style.background = open ? 'var(--status-success, #15803D)' : 'var(--status-danger, #DC2626)';
  }
  const label =
    document.getElementById('header-store-online-label') ||
    pill.querySelector('.store-status-label, [data-status-label]');
  if (label) {
    label.textContent = open ? 'Online: OPEN' : 'Online: CLOSED';
  } else {
    pill.textContent = open ? 'Online: OPEN' : 'Online: CLOSED';
  }
}

let headerToggleWired = false;
let currentAcceptingOnlineOrders = true;

export async function initHeaderStoreOnlineToggle() {
  if (typeof document === 'undefined') return;
  const pill = document.getElementById('header-store-online-toggle');
  if (!pill) return;

  try {
    const res = await staffFetch('/api/alerts');
    const parsed = normalizeAlertsPayload(res);
    currentAcceptingOnlineOrders = parsed.settings.store_accepting_online_orders;
    syncHeaderStoreOnlinePill(currentAcceptingOnlineOrders);
  } catch {
    const cached = posState.getStoreSettings?.();
    if (cached && typeof cached.store_accepting_online_orders === 'boolean') {
      currentAcceptingOnlineOrders = cached.store_accepting_online_orders;
    }
    syncHeaderStoreOnlinePill(currentAcceptingOnlineOrders);
  }

  if (headerToggleWired) return;
  headerToggleWired = true;

  pill.addEventListener('click', async () => {
    const nextVal = !currentAcceptingOnlineOrders;
    if (!nextVal && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const ok = window.confirm('Pause Website Online Orders? Customers will see the restaurant as Closed for online checkout.');
      if (!ok) return;
    }
    pill.disabled = true;
    try {
      await staffFetch('/api/alerts', {
        method: 'PUT',
        body: {
          store_accepting_online_orders: nextVal,
          storeId: posState.getActiveStoreId?.() || undefined
        }
      });
      currentAcceptingOnlineOrders = nextVal;
      syncHeaderStoreOnlinePill(nextVal);
      const panelChk = document.getElementById('ac-store-accepting-orders');
      if (panelChk) panelChk.checked = nextVal;
      notify(
        nextVal ? 'Online ordering is now OPEN on the website.' : 'Online ordering PAUSED on the website.',
        nextVal ? 'success' : 'warning'
      );
    } catch (err) {
      notify(err?.message || 'Could not update store online status.', 'error');
    } finally {
      pill.disabled = false;
    }
  });
}

let adminHeartbeatTimer = null;

/** Starts a 60s POS Heartbeat ping to `/api/alerts` so the Watchdog knows POS is open. */
export function startAdminPosHeartbeat({ portal = 'admin', getStoreId } = {}) {
  if (adminHeartbeatTimer) {
    clearInterval(adminHeartbeatTimer);
    adminHeartbeatTimer = null;
  }

  const sendPing = async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    const deviceId =
      typeof localStorage !== 'undefined' ? localStorage.getItem('limra_pos_device_id') || null : null;
    const storeId = typeof getStoreId === 'function' ? getStoreId() : posState.getActiveStoreId?.() || null;
    try {
      await staffFetch('/api/alerts', {
        method: 'POST',
        body: {
          action: 'pos_heartbeat',
          portal,
          deviceId,
          deviceName: 'Admin POS Terminal',
          storeId
        }
      });
    } catch {
      // Non-blocking heartbeat — ignore transient network errors
    }
  };

  sendPing();
  adminHeartbeatTimer = setInterval(sendPing, POS_HEARTBEAT_INTERVAL_MS);

  return () => {
    if (adminHeartbeatTimer) {
      clearInterval(adminHeartbeatTimer);
      adminHeartbeatTimer = null;
    }
  };
}

function renderLogStatusBadge(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'sent' || s === 'delivered' || s === 'ok') {
    return `<span style="padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:700;background:#dcfce7;color:#15803d;">Sent</span>`;
  }
  if (s === 'failed' || s === 'error') {
    return `<span style="padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:700;background:#fee2e2;color:#dc2626;">Failed</span>`;
  }
  return `<span style="padding:2px 8px;border-radius:999px;font-size:0.75rem;font-weight:700;background:#fef3c7;color:#b45309;">${escapeHtml(status || 'Logged')}</span>`;
}

function formatLogTimeIst(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function summarizeProviderResponse(log) {
  if (log?.error_message) return String(log.error_message).slice(0, 90);
  const raw = log?.provider_response;
  if (raw && typeof raw === 'object') {
    if (raw.error) return String(raw.error).slice(0, 90);
    if (raw.message) return String(raw.message).slice(0, 90);
    if (raw.id) return `${log.provider || 'resend'} · ${String(raw.id).slice(0, 24)}`;
  }
  if (log?.subject) return String(log.subject).slice(0, 90);
  if (log?.provider) return String(log.provider);
  return 'OK';
}

export async function renderAlertsCenterPanel(explicitHost = null) {
  if (typeof document === 'undefined') return;
  const host =
    explicitHost ||
    document.getElementById('alerts-center-root') ||
    document.getElementById('panel-alerts-center');
  if (!host) return;

  host.innerHTML = `
    <div class="ent-card">
      <div class="ent-card-body" style="padding:24px;color:var(--adm-muted);font-size:0.9rem;">
        Loading Alerts &amp; Notification Center…
      </div>
    </div>`;

  let state = normalizeAlertsPayload({});
  let loadError = null;

  const fetchState = async () => {
    try {
      const storeId = posState.getActiveStoreId?.() || '';
      const res = await staffFetch('/api/alerts', {
        query: storeId ? { storeId } : undefined
      });
      state = normalizeAlertsPayload(res);
      currentAcceptingOnlineOrders = state.settings.store_accepting_online_orders;
      syncHeaderStoreOnlinePill(currentAcceptingOnlineOrders);
      loadError = null;
    } catch (err) {
      loadError = err?.message || 'Could not load alerts configuration.';
    }
  };

  await fetchState();

  let emailChips = [...state.settings.admin_alert_emails];

  const paint = () => {
    const s = state.settings;
    const hb = formatHeartbeatStatus(state.heartbeat);
    const resendOk = Boolean(state.providerStatus?.resendConfigured);

    host.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:16px;">
        ${
          loadError
            ? `<div class="ent-card" style="border-color:#fca5a5;background:#fef2f2;">
                 <div class="ent-card-body" style="color:#b91c1c;font-size:0.85rem;">
                   ${escapeHtml(loadError)}
                 </div>
               </div>`
            : ''
        }

        <div class="ent-card" style="background:linear-gradient(135deg,#1c1917,#292524);color:#faf8f5;">
          <div class="ent-card-body" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:14px;">
            <div>
              <div style="font-size:1.1rem;font-weight:800;color:#fbbf24;">Alerts, POS Watchdog &amp; Store Status</div>
              <div style="font-size:0.82rem;color:#d6d3d1;margin-top:4px;">
                Server-side email alerts protect against missed online orders when POS is closed and prevent stock-outs.
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <div id="ac-provider-badge" style="display:inline-flex;align-items:center;gap:6px;padding:7px 11px;border-radius:999px;background:${resendOk ? 'rgba(21,128,61,0.22)' : 'rgba(217,119,6,0.25)'};border:1px solid ${resendOk ? '#4ade80' : '#fbbf24'};font-size:0.78rem;font-weight:700;color:#ffffff;">
                <span>${resendOk ? 'Resend Live' : 'Email Fallback Mode'}</span>
              </div>
              <div id="ac-heartbeat-badge" style="display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border-radius:999px;background:${hb.online ? 'rgba(21,128,61,0.22)' : 'rgba(220,38,38,0.25)'};border:1px solid ${hb.online ? '#4ade80' : '#f87171'};font-size:0.8rem;font-weight:700;color:#ffffff;">
                <span style="width:9px;height:9px;border-radius:50%;background:${hb.online ? '#22c55e' : '#ef4444'};display:inline-block;"></span>
                <span>${escapeHtml(hb.label)}</span>
              </div>
              <button type="button" id="ac-ping-heartbeat-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="background:#ffffff;color:#1c1917;font-weight:700;">
                Ping Heartbeat
              </button>
              <button type="button" id="ac-refresh-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="background:#ffffff;color:#1c1917;font-weight:700;">
                Refresh
              </button>
            </div>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;">
          <div class="ent-card" style="margin:0;">
            <div class="ent-card-header" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <h3 class="ent-card-title" style="margin:0;">Store Online Ordering &amp; Recipients</h3>
              <span style="padding:3px 10px;border-radius:999px;font-size:0.75rem;font-weight:700;background:${s.store_accepting_online_orders ? '#dcfce7' : '#fee2e2'};color:${s.store_accepting_online_orders ? '#15803d' : '#dc2626'};">
                ${s.store_accepting_online_orders ? 'Accepting Online Orders' : 'Online Orders Paused'}
              </span>
            </div>
            <div class="ent-card-body" style="display:flex;flex-direction:column;gap:14px;">
              <label style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px;border-radius:10px;background:#faf8f5;border:1px solid #e7e5e4;cursor:pointer;">
                <span>
                  <strong style="display:block;font-size:0.88rem;color:#1c1917;">Restaurant Accepting Online Orders</strong>
                  <span style="font-size:0.78rem;color:var(--adm-muted);">Turn OFF to pause website checkout immediately with a friendly closed banner.</span>
                </span>
                <input type="checkbox" id="ac-store-accepting-orders" ${s.store_accepting_online_orders ? 'checked' : ''} style="width:20px;height:20px;flex-shrink:0;" />
              </label>

              <div>
                <label class="adm-label" for="ac-email-input" style="font-weight:700;font-size:0.82rem;display:block;margin-bottom:6px;">Owner / Manager Alert Emails</label>
                <div id="ac-email-chips" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
                  ${
                    emailChips.length
                      ? emailChips
                          .map(
                            (em) => `
                        <span style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:0.78rem;font-weight:700;border:1px solid #fcd34d;">
                          <span>${escapeHtml(em)}</span>
                          <button type="button" class="ac-remove-email" data-email="${escapeHtml(em)}" style="border:none;background:none;color:#92400e;cursor:pointer;font-weight:800;padding:0 2px;font-size:0.85rem;" aria-label="Remove ${escapeHtml(em)}">&times;</button>
                        </span>`
                          )
                          .join('')
                      : `<span style="font-size:0.78rem;color:var(--adm-muted);">No recipient emails added yet.</span>`
                  }
                </div>
                <div style="display:flex;gap:8px;">
                  <input id="ac-email-input" type="text" class="adm-input" placeholder="owner@limra.com, manager@limra.com" style="flex:1;" />
                  <button type="button" id="ac-add-email-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="white-space:nowrap;">+ Add Email</button>
                </div>
                <div style="font-size:0.75rem;color:var(--adm-muted);margin-top:4px;">Supports comma-separated emails. All recipients receive urgent order &amp; low-stock alerts.</div>
              </div>
            </div>
          </div>

          <div class="ent-card" style="margin:0;">
            <div class="ent-card-header">
              <h3 class="ent-card-title" style="margin:0;">Order Escalation &amp; Low-Stock Rules</h3>
            </div>
            <div class="ent-card-body" style="display:flex;flex-direction:column;gap:12px;">
              <label style="display:flex;justify-content:space-between;align-items:center;gap:12px;cursor:pointer;">
                <span>
                  <strong style="display:block;font-size:0.85rem;">Instant Email on New Online Order</strong>
                  <span style="font-size:0.75rem;color:var(--adm-muted);">Sends immediate email summary whenever a website order is placed.</span>
                </span>
                <input type="checkbox" id="ac-notify-new-order" ${s.notify_on_new_online_order ? 'checked' : ''} style="width:18px;height:18px;" />
              </label>

              <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                <div>
                  <label class="adm-label" for="ac-unaccepted-min" style="font-size:0.78rem;font-weight:700;">1st Urgent Escalation (min)</label>
                  <input id="ac-unaccepted-min" type="number" min="1" max="60" class="adm-input" value="${escapeHtml(s.unaccepted_order_alert_minutes)}" />
                </div>
                <div>
                  <label class="adm-label" for="ac-critical-min" style="font-size:0.78rem;font-weight:700;">2nd Critical Escalation (min)</label>
                  <input id="ac-critical-min" type="number" min="2" max="120" class="adm-input" value="${escapeHtml(s.unaccepted_order_critical_minutes)}" />
                </div>
              </div>

              <hr style="border:none;border-top:1px solid var(--adm-border);margin:2px 0;" />

              <label style="display:flex;justify-content:space-between;align-items:center;gap:12px;cursor:pointer;">
                <span>
                  <strong style="display:block;font-size:0.85rem;">Instant Low-Stock Email Alerts</strong>
                  <span style="font-size:0.75rem;color:var(--adm-muted);">Fires automatically when stock drops to or below min_stock.</span>
                </span>
                <input type="checkbox" id="ac-notify-low-stock" ${s.notify_on_low_stock ? 'checked' : ''} style="width:18px;height:18px;" />
              </label>

              <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                <div>
                  <label class="adm-label" for="ac-cooldown-hours" style="font-size:0.78rem;font-weight:700;">Anti-Spam Cooldown (hours)</label>
                  <input id="ac-cooldown-hours" type="number" min="1" max="168" class="adm-input" value="${escapeHtml(s.low_stock_alert_cooldown_hours)}" />
                </div>
                <div>
                  <label class="adm-label" for="ac-digest-time" style="font-size:0.78rem;font-weight:700;">Daily Digest Time (IST)</label>
                  <div style="display:flex;align-items:center;gap:8px;">
                    <input type="checkbox" id="ac-digest-enabled" ${s.daily_digest_enabled ? 'checked' : ''} title="Enable daily low-stock digest" style="width:18px;height:18px;" />
                    <input id="ac-digest-time" type="time" class="adm-input" value="${escapeHtml(s.daily_digest_time)}" style="flex:1;" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="ent-card" style="margin:0;">
          <div class="ent-card-body" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              <button type="button" id="ac-test-order-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="font-weight:700;">
                Send Test Order Alert
              </button>
              <button type="button" id="ac-test-stock-btn" class="adm-btn adm-btn-outline adm-btn-sm" style="font-weight:700;">
                Send Test Low-Stock Alert
              </button>
              <button type="button" id="ac-run-stock-check-btn" class="adm-btn adm-btn-outline adm-btn-sm">
                Run Low-Stock Check Now
              </button>
            </div>
            <button type="button" id="ac-save-settings-btn" class="adm-btn adm-btn-primary" style="font-weight:700;">
              Save Alert Settings
            </button>
          </div>
        </div>

        <div class="ent-card" style="margin:0;">
          <div class="ent-card-header" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <h3 class="ent-card-title" style="margin:0;">Recent Notification Delivery Logs (${state.logs.length})</h3>
            <span style="font-size:0.75rem;color:var(--adm-muted);">Audit trail from notification_logs</span>
          </div>
          <div class="ent-card-body" style="padding:0;overflow-x:auto;">
            <table class="adm-table" style="width:100%;font-size:0.82rem;">
              <thead>
                <tr>
                  <th>Time (IST)</th>
                  <th>Event</th>
                  <th>Channel</th>
                  <th>Recipient</th>
                  <th>Reference</th>
                  <th>Status</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                ${
                  state.logs.length
                    ? state.logs
                        .slice(0, 50)
                        .map(
                          (log) => `
                        <tr>
                          <td style="white-space:nowrap;">${escapeHtml(formatLogTimeIst(log.created_at))}</td>
                          <td><strong>${escapeHtml(log.event_type || 'alert')}</strong></td>
                          <td>${escapeHtml(log.channel || 'email')}</td>
                          <td>${escapeHtml(log.recipient || '—')}</td>
                          <td><code>${escapeHtml(log.reference_id || '—')}</code></td>
                          <td>${renderLogStatusBadge(log.status)}</td>
                          <td style="color:var(--adm-muted);">${escapeHtml(summarizeProviderResponse(log))}</td>
                        </tr>`
                        )
                        .join('')
                    : `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--adm-muted);">No notification logs recorded yet. Send a test email above to verify delivery.</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    // Wire Email Chip Actions
    const addEmailsFromInput = () => {
      const inp = host.querySelector('#ac-email-input');
      if (!inp) return;
      const parsed = parseAlertEmailsInput(inp.value);
      if (!parsed.length) {
        if (inp.value.trim()) notify('Enter valid email address(es).', 'warning');
        return;
      }
      emailChips = parseAlertEmailsInput([...emailChips, ...parsed]);
      state.settings.admin_alert_emails = [...emailChips];
      inp.value = '';
      paint();
    };

    host.querySelector('#ac-add-email-btn')?.addEventListener('click', addEmailsFromInput);
    host.querySelector('#ac-email-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addEmailsFromInput();
      }
    });
    host.querySelectorAll('.ac-remove-email').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = String(btn.dataset.email || '').toLowerCase();
        emailChips = emailChips.filter((e) => e !== target);
        state.settings.admin_alert_emails = [...emailChips];
        paint();
      });
    });

    // Sync local state before saving
    const collectFormSettings = () => {
      const pendingRaw = host.querySelector('#ac-email-input')?.value || '';
      const combinedEmails = parseAlertEmailsInput([...emailChips, ...parseAlertEmailsInput(pendingRaw)]);
      emailChips = combinedEmails;

      const firstMin = Math.max(1, Number(host.querySelector('#ac-unaccepted-min')?.value || 3) || 3);
      const critMin = Math.max(firstMin + 1, Number(host.querySelector('#ac-critical-min')?.value || 7) || 7);

      return {
        admin_alert_emails: combinedEmails,
        notify_on_new_online_order: Boolean(host.querySelector('#ac-notify-new-order')?.checked),
        unaccepted_order_alert_minutes: firstMin,
        unaccepted_order_critical_minutes: critMin,
        notify_on_low_stock: Boolean(host.querySelector('#ac-notify-low-stock')?.checked),
        low_stock_alert_cooldown_hours: Math.max(1, Number(host.querySelector('#ac-cooldown-hours')?.value || 12) || 12),
        daily_digest_enabled: Boolean(host.querySelector('#ac-digest-enabled')?.checked),
        daily_digest_time: String(host.querySelector('#ac-digest-time')?.value || '09:00').slice(0, 5),
        store_accepting_online_orders: Boolean(host.querySelector('#ac-store-accepting-orders')?.checked)
      };
    };

    host.querySelector('#ac-save-settings-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const nextSettings = collectFormSettings();
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try {
        const res = await staffFetch('/api/alerts', {
          method: 'PUT',
          body: {
            ...nextSettings,
            storeId: posState.getActiveStoreId?.() || undefined
          }
        });
        state.settings = { ...state.settings, ...nextSettings, ...(res?.settings || {}) };
        currentAcceptingOnlineOrders = state.settings.store_accepting_online_orders;
        syncHeaderStoreOnlinePill(currentAcceptingOnlineOrders);
        notify('Alert & Watchdog settings saved.', 'success');
        await fetchState();
        paint();
      } catch (err) {
        notify(err?.message || 'Failed to save alert settings.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save Alert Settings';
      }
    });

    const triggerTestEmail = async (btn, kind) => {
      const emails = collectFormSettings().admin_alert_emails;
      btn.disabled = true;
      const origLabel = btn.textContent;
      btn.textContent = 'Sending…';
      try {
        const res = await staffFetch('/api/alerts', {
          method: 'POST',
          body: {
            action: 'test_email',
            template: kind,
            to: emails.length ? emails : undefined
          }
        });
        notify(res?.message || `Test ${kind.replace('_', ' ')} alert triggered.`, 'success');
        await fetchState();
        paint();
      } catch (err) {
        notify(err?.message || 'Failed to send test alert email.', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = origLabel;
      }
    };

    host.querySelector('#ac-test-order-btn')?.addEventListener('click', (e) =>
      triggerTestEmail(e.currentTarget, 'new_order')
    );
    host.querySelector('#ac-test-stock-btn')?.addEventListener('click', (e) =>
      triggerTestEmail(e.currentTarget, 'low_stock')
    );

    host.querySelector('#ac-run-stock-check-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const res = await staffFetch('/api/alerts', {
          method: 'POST',
          body: { action: 'check_stock' }
        });
        notify(res?.message || 'Low-stock check completed.', 'success');
        await fetchState();
        paint();
      } catch (err) {
        notify(err?.message || 'Low-stock check failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    host.querySelector('#ac-ping-heartbeat-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const deviceId =
          typeof localStorage !== 'undefined' ? localStorage.getItem('limra_pos_device_id') || null : null;
        await staffFetch('/api/alerts', {
          method: 'POST',
          body: {
            action: 'pos_heartbeat',
            portal: 'admin',
            deviceId,
            deviceName: 'Admin POS Terminal',
            storeId: posState.getActiveStoreId?.() || null
          }
        });
        notify('POS Heartbeat updated.', 'success');
        await fetchState();
        paint();
      } catch (err) {
        notify(err?.message || 'Heartbeat ping failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    host.querySelector('#ac-refresh-btn')?.addEventListener('click', async () => {
      await fetchState();
      paint();
    });
  };

  paint();
}
