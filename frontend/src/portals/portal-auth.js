/**
 * Shared branded Login Gate and Role Mismatch screen for all LIMRA dedicated
 * staff portals (/cashier, /waiter, /delivery, /kitchen, /stock-user).
 */
import { supabase } from '../lib/supabase.js';

export const PORTAL_META = {
  cashier: {
    key: 'cashier',
    title: 'Cashier Counter POS',
    subtitle: 'Billing Workstation, Daily Sales, Online Orders, Tables & Cash Handover',
    icon: '🧾',
    accent: '#0F172A',
    path: '/cashier',
    roleLabel: 'Cashier',
    phase: 1
  },
  waiter: {
    key: 'waiter',
    title: 'Waiter Floor Service',
    subtitle: 'Live Floor Plan (Tables 1–19), Multi-Round KOT, Food Ready & Bill Requests',
    icon: '🍽️',
    accent: '#0F766E',
    path: '/waiter',
    roleLabel: 'Waiter',
    phase: 2
  },
  delivery: {
    key: 'delivery',
    title: 'Delivery Partner Portal',
    subtitle: 'Accept Orders, Live GPS Maps, Doorstep Cash/UPI & Rider Ledger',
    icon: '🛵',
    accent: '#0284C7',
    path: '/delivery',
    roleLabel: 'Delivery Partner',
    phase: 1
  },
  kitchen: {
    key: 'kitchen',
    title: 'Kitchen Display (KDS)',
    subtitle: 'Live KOT Queue & Out-of-Stock Quick Toggle',
    icon: '👨‍🍳',
    accent: '#991b1b',
    path: '/kitchen',
    roleLabel: 'Kitchen',
    phase: 2
  },
  data_user: {
    key: 'data_user',
    title: 'Stock & Data Operator',
    subtitle: 'Godown Inventory, Menu Catalog Data & Permitted Finance',
    icon: '📦',
    accent: '#4338ca',
    path: '/stock-user',
    roleLabel: 'Stock / Data User',
    phase: 2
  }
};

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderPortalLoginGate({ root, portalKey, onSignedIn, errorMessage = '' }) {
  const meta = PORTAL_META[portalKey] || PORTAL_META.cashier;

  root.innerHTML = `
    <div class="lp-login-wrap">
      <div class="lp-login-card">
        <div class="lp-login-brand">
          <img src="/images/logo.png" alt="LIMRA Logo" />
          <div style="margin-top:10px;font-size:1.25rem;font-weight:800;letter-spacing:-0.02em;color:#0F172A;">LIMRA Restaurant</div>
          <span class="lp-login-role-pill" style="background:${esc(meta.accent)}">
            <span>${esc(meta.icon)}</span>
            <span>${esc(meta.title)}</span>
          </span>
          ${meta.phase === 2 ? `<div style="margin-top:8px;display:inline-block;padding:2px 10px;border-radius:999px;font-size:0.72rem;font-weight:700;background:#fef3c7;color:#92400e;border:1px solid #fde68a;">Phase 2 Module</div>` : ''}
          <p class="lp-muted" style="font-size:0.82rem;margin:10px 0 0;">${esc(meta.subtitle)}</p>
        </div>

        <div id="lp-login-err" class="lp-login-err ${errorMessage ? '' : 'lp-hidden'}">${esc(errorMessage)}</div>

        <form id="lp-login-form" class="lp-login-form" style="margin-top:10px;">
          <div>
            <label class="lp-field-label" for="lp-login-email">${esc(meta.roleLabel)} Email</label>
            <input id="lp-login-email" class="lp-input" type="email" name="email" autocomplete="username" placeholder="${esc(meta.key)}@limra.com" required />
          </div>
          <div>
            <label class="lp-field-label" for="lp-login-pass">Password</label>
            <input id="lp-login-pass" class="lp-input" type="password" name="password" autocomplete="current-password" minlength="6" placeholder="••••••••" required />
          </div>
          <button type="submit" id="lp-login-submit" class="lp-btn" style="background:${esc(meta.accent)}">
            Sign In to ${esc(meta.roleLabel)} Portal →
          </button>
        </form>

        <div class="lp-divider">or</div>

        <button type="button" id="lp-google-btn" class="lp-btn ghost" style="width:100%;">
          <svg width="18" height="18" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          <span>Continue with Google</span>
        </button>

        <p class="lp-muted" style="font-size:0.78rem;text-align:center;margin:14px 0 0;">
          Authorized ${esc(meta.roleLabel)} credentials required for this portal.
        </p>
      </div>
    </div>`;

  const errEl = root.querySelector('#lp-login-err');
  const formEl = root.querySelector('#lp-login-form');
  const submitBtn = root.querySelector('#lp-login-submit');
  const googleBtn = root.querySelector('#lp-google-btn');

  const showErr = (msg) => {
    if (!errEl) return;
    errEl.textContent = msg;
    errEl.classList.remove('lp-hidden');
  };

  formEl?.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl?.classList.add('lp-hidden');
    const fd = new FormData(formEl);
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing in...';
    }
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        showErr(error.message || 'Invalid email or password.');
        return;
      }
      if (data?.user && typeof onSignedIn === 'function') {
        await onSignedIn(data.user);
      }
    } catch (err) {
      showErr(err?.message || 'Sign-in failed. Please try again.');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = `Sign In to ${meta.roleLabel} Portal →`;
      }
    }
  });

  googleBtn?.addEventListener('click', async () => {
    errEl?.classList.add('lp-hidden');
    googleBtn.disabled = true;
    try {
      const redirectTo = `${window.location.origin}${meta.path}`;
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          queryParams: { access_type: 'offline', prompt: 'consent' }
        }
      });
      if (error) {
        showErr(error.message || 'Google sign-in unavailable.');
        return;
      }
      if (data?.user && typeof onSignedIn === 'function') {
        await onSignedIn(data.user);
      }
    } catch (err) {
      showErr(err?.message || 'Google sign-in failed.');
    } finally {
      googleBtn.disabled = false;
    }
  });
}

export function renderPortalRoleMismatch({ root, currentRole, targetPortalKey, ownPortalPath, onLogout }) {
  const targetMeta = PORTAL_META[targetPortalKey] || PORTAL_META.cashier;
  const safeOwnPortal =
    ownPortalPath && !String(ownPortalPath).includes('admin') ? ownPortalPath : null;
  root.innerHTML = `
    <div class="lp-login-wrap">
      <div class="lp-login-card" style="text-align:center;">
        <div style="font-size:2.4rem;">🔐</div>
        <h2 style="margin:8px 0 6px;">Role Access Notice</h2>
        <p class="lp-muted" style="font-size:0.88rem;margin:0 0 16px;">
          You are currently signed in as <b>${esc(currentRole || 'guest')}</b>, which does not match <b>${esc(targetMeta.title)}</b>.
        </p>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${safeOwnPortal ? `<a class="lp-btn" style="background:${esc(targetMeta.accent)}" href="${esc(safeOwnPortal)}">Open My Assigned Portal →</a>` : ''}
          <button type="button" id="lp-switch-account-btn" class="lp-btn ghost">Sign Out &amp; Switch Account</button>
        </div>
      </div>
    </div>`;

  root.querySelector('#lp-switch-account-btn')?.addEventListener('click', async () => {
    if (typeof onLogout === 'function') await onLogout();
  });
}
