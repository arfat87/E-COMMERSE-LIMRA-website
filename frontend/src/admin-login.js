import './style.css';
import './admin.css';
import { supabase, insforge } from './lib/supabase.js';
import {
  ADMIN_DASHBOARD_PATH,
  getAuthRedirectUrl,
  getRedirectTarget,
  isAdminDashboardPath,
} from './lib/admin-routes.js';
import { fetchMyAccess, portalPathForRole } from './lib/staff-api.js';

const INTENDED_PORTAL_STORAGE_KEY = 'limra_intended_portal_redirect';

let pendingVerifyEmail = '';

const $ = id => document.getElementById(id);
const show = el => el?.classList.remove('hidden');
const hide = el => el?.classList.add('hidden');

const PORTAL_LOGIN_META = {
  '/cashier': { badge: '🧾 Cashier POS Portal', subtitle: 'LIMRA Cashier — Sign In', docTitle: 'LIMRA Cashier — Sign In' },
  '/waiter': { badge: '🍽️ Waiter Service Portal', subtitle: 'LIMRA Waiter — Sign In', docTitle: 'LIMRA Waiter — Sign In' },
  '/delivery': { badge: '🛵 Delivery Partner Portal', subtitle: 'LIMRA Delivery Partner — Sign In', docTitle: 'LIMRA Delivery Partner — Sign In' },
  '/kitchen': { badge: '🔥 Kitchen Display (KDS)', subtitle: 'LIMRA Kitchen — Sign In', docTitle: 'LIMRA Kitchen — Sign In' },
  '/stock-user': { badge: '📦 Stock & Data Portal', subtitle: 'LIMRA Stock & Data — Sign In', docTitle: 'LIMRA Stock & Data — Sign In' }
};

function applyRoleLoginBranding() {
  if (typeof window === 'undefined') return;
  const rawRedirect = new URLSearchParams(window.location.search).get('redirect') || '';
  const cleanPath = rawRedirect.split('?')[0].replace(/\/+$/, '');
  const meta = PORTAL_LOGIN_META[cleanPath] || null;
  const badgeEl = $('login-role-badge');
  const subtitleEl = $('login-role-subtitle');

  if (meta) {
    if (badgeEl) {
      badgeEl.textContent = meta.badge;
      show(badgeEl);
    }
    if (subtitleEl) subtitleEl.textContent = meta.subtitle;
    document.title = meta.docTitle;
  } else {
    if (badgeEl) hide(badgeEl);
    if (subtitleEl) subtitleEl.textContent = 'Restaurant Admin — Sign In';
    document.title = 'Sign In — LIMRA Admin';
  }

  document.querySelectorAll('[data-portal-switch]').forEach((link) => {
    const target = link.getAttribute('data-portal-switch');
    const isActive = target === cleanPath;
    link.style.background = isActive ? 'var(--adm-green-light, #ecfdf5)' : 'transparent';
    link.style.borderColor = isActive ? 'var(--adm-green, #10b981)' : 'var(--adm-border, #cbd5e1)';
    link.style.color = isActive ? 'var(--adm-green, #059669)' : 'var(--adm-text, #334155)';
  });
}

function showLoginToast(msg, isError = false) {
  if (typeof document === 'undefined') return;
  const el = document.createElement('div');
  el.textContent = msg;
  el.style.cssText = [
    'position:fixed',
    'bottom:20px',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:9999',
    'padding:10px 18px',
    'border-radius:10px',
    'font-size:0.85rem',
    'font-weight:600',
    'box-shadow:0 8px 24px rgba(0,0,0,0.2)',
    `background:${isError ? '#b91c1c' : '#0f766e'}`,
    'color:#ffffff'
  ].join(';');
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function getIntendedPortalRedirect() {
  const fromQuery = new URLSearchParams(window.location.search).get('redirect');
  if (fromQuery && fromQuery.startsWith('/') && !fromQuery.startsWith('//')) {
    return fromQuery;
  }
  try {
    const saved = sessionStorage.getItem(INTENDED_PORTAL_STORAGE_KEY);
    if (saved && saved.startsWith('/') && !saved.startsWith('//')) {
      return saved;
    }
  } catch {}
  return '';
}

function setIntendedPortalRedirect(target) {
  try {
    if (target && target.startsWith('/') && !target.startsWith('//')) {
      sessionStorage.setItem(INTENDED_PORTAL_STORAGE_KEY, target);
    } else {
      sessionStorage.removeItem(INTENDED_PORTAL_STORAGE_KEY);
    }
  } catch {}
}

function renderAccessRetryError(message) {
  showLoginToast(message, true);
  const errEl = $('login-error');
  if (!errEl) return;
  errEl.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = message;
  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.textContent = 'Retry';
  retryBtn.className = 'adm-btn adm-btn-outline';
  retryBtn.style.cssText = 'margin-left:10px;padding:3px 10px;font-size:0.75rem;';
  retryBtn.addEventListener('click', () => {
    hide(errEl);
    goToDashboard();
  });
  errEl.appendChild(span);
  errEl.appendChild(retryBtn);
  show(errEl);
}

async function goToDashboard() {
  // ALWAYS call fetchMyAccess() first so dedicated staff roles can never land on /admin.html.
  let me = null;
  try {
    me = await fetchMyAccess();
  } catch (err) {
    if (err?.status === 401 || err?.status === 403) {
      try { await insforge.auth.signOut(); } catch {}
      const errEl = $('login-error');
      if (errEl) {
        errEl.textContent = err.message || 'Staff access not granted yet. Contact the restaurant owner.';
        show(errEl);
      }
      showLoginToast(err.message || 'Staff access denied.', true);
      showAuthForms();
      return;
    }
    // Never silently fall back to /admin.html on fetchMyAccess() error.
    renderAccessRetryError(
      err?.message || 'Unable to verify your staff role right now. Please check your connection and retry.'
    );
    return;
  }

  const role = String(me?.role || '').toLowerCase().trim();
  const dedicatedPortal = portalPathForRole(role);
  const intended = getIntendedPortalRedirect();
  setIntendedPortalRedirect('');

  if (dedicatedPortal) {
    // Dedicated staff roles (cashier, delivery, waiter, kitchen, data_user) ALWAYS route to their own portal,
    // ignoring ?redirect=%2Fadmin.html or any admin redirect.
    window.location.href = dedicatedPortal;
    return;
  }

  // Owner / Admin / Manager: honor valid ?redirect= (e.g. /cashier, /delivery, or /admin.html)
  const target = intended && !isAdminDashboardPath(intended)
    ? intended
    : getRedirectTarget(ADMIN_DASHBOARD_PATH);
  window.location.href = target;
}

function isEmailVerificationError(error) {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  const code = (error.code || error.errorCode || '').toString().toLowerCase();
  return msg.includes('verif') || msg.includes('confirm') || msg.includes('not verified')
    || code.includes('email_not_verified') || code.includes('verification');
}

async function checkAdminAccess(user) {
  if (!user) return false;
  const cleanEmail = (user.email || '').toLowerCase().trim();

  if (user.id) {
    try {
      const { data: byId } = await insforge.database
        .from('admin_users')
        .select('user_id, is_active')
        .eq('user_id', user.id)
        .maybeSingle();
      if (byId && byId.is_active !== false) return true;
    } catch (e) {}
  }

  if (cleanEmail) {
    try {
      const { data: byEmail } = await insforge.database
        .from('admin_users')
        .select('email, is_active')
        .eq('email', cleanEmail)
        .maybeSingle();
      if (byEmail && byEmail.is_active !== false) return true;
    } catch (e) {}
  }
  return false;
}

function hideAuthForms() {
  hide($('auth-tabs'));
  hide($('login-form'));
  hide($('signup-form'));
  hide($('google-auth-container'));
  show($('verify-email-panel'));
}

function showAuthForms() {
  show($('auth-tabs'));
  show($('login-form'));
  hide($('signup-form'));
  show($('google-auth-container'));
  hide($('verify-email-panel'));
  hide($('verify-error'));
  hide($('verify-success'));
  $('verify-otp').value = '';
  pendingVerifyEmail = '';
  document.querySelector('[data-auth-tab="login"]')?.classList.add('active');
  document.querySelector('[data-auth-tab="signup"]')?.classList.remove('active');
  const btnText = $('google-btn-text');
  if (btnText) btnText.textContent = 'Sign in with Google';
}

function showVerifyEmail(email) {
  pendingVerifyEmail = email.trim();
  $('verify-email-display').textContent = pendingVerifyEmail;
  $('verify-otp').value = '';
  hide($('verify-error'));
  hide($('verify-success'));
  hideAuthForms();
  $('verify-otp').focus();
}

function handleEmailVerifyCallback() {
  const params = new URLSearchParams(window.location.search);
  const status = params.get('insforge_status');
  const type = params.get('insforge_type');
  const redirect = params.get('redirect');

  if (type === 'verify_email' && status === 'success') {
    $('signup-success').textContent = 'Email verified! You can now sign in.';
    show($('signup-success'));
    showAuthForms();
    const clean = redirect
      ? `${window.location.pathname}?redirect=${encodeURIComponent(redirect)}`
      : window.location.pathname;
    window.history.replaceState({}, '', clean);
    return true;
  }

  if (type === 'verify_email' && status === 'error') {
    $('login-error').textContent = params.get('insforge_error') || 'Email verification failed.';
    show($('login-error'));
    showAuthForms();
    const clean = redirect
      ? `${window.location.pathname}?redirect=${encodeURIComponent(redirect)}`
      : window.location.pathname;
    window.history.replaceState({}, '', clean);
  }

  return false;
}

async function afterAuthSuccess(user) {
  if (!user) return;
  // Delegate directly to goToDashboard(), which verifies active staff role via /api/rbac (fetchMyAccess)
  // and enforces dedicated role portal routing without hardcoded admin email lists.
  await goToDashboard();
}

function initAuthUI() {
  document.querySelectorAll('[data-auth-tab]').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.adm-auth-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const isLogin = tab.dataset.authTab === 'login';
      hide($('verify-email-panel'));
      show($('auth-tabs'));
      show($('google-auth-container'));
      isLogin ? show($('login-form')) : hide($('login-form'));
      isLogin ? hide($('signup-form')) : show($('signup-form'));
      const btnText = $('google-btn-text');
      if (btnText) btnText.textContent = isLogin ? 'Sign in with Google' : 'Sign up with Google';
    });
  });

  $('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const email = fd.get('email').toString().trim();
    hide($('login-error'));
    const { data, error } = await insforge.auth.signInWithPassword({ email, password: fd.get('password') });
    if (error) {
      if (isEmailVerificationError(error)) {
        showVerifyEmail(email);
        $('verify-error').textContent = 'Please verify your email with the code we sent.';
        show($('verify-error'));
        return;
      }
      $('login-error').textContent = error.message;
      show($('login-error'));
      return;
    }
    if (data?.user) await afterAuthSuccess(data.user);
  });

  $('signup-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const email = fd.get('email').toString().trim();
    hide($('signup-error'));
    hide($('signup-success'));
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Creating account...';
    const { data, error } = await insforge.auth.signUp({
      email,
      password: fd.get('password'),
      redirectTo: getAuthRedirectUrl(),
    });
    btn.disabled = false;
    btn.textContent = 'Create Account';
    if (error) {
      $('signup-error').textContent = error.message;
      show($('signup-error'));
      return;
    }
    if (data?.user?.emailVerified) {
      $('signup-success').textContent = 'Account created! Sign in below.';
      show($('signup-success'));
      e.target.reset();
      document.querySelector('[data-auth-tab="login"]')?.click();
      return;
    }
    showVerifyEmail(email);
    $('verify-success').textContent = 'Check your email for the 6-digit code.';
    show($('verify-success'));
  });

  $('verify-submit-btn').addEventListener('click', async () => {
    const otp = $('verify-otp').value.trim();
    hide($('verify-error'));
    hide($('verify-success'));
    if (!pendingVerifyEmail) {
      $('verify-error').textContent = 'Email missing.';
      show($('verify-error'));
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      $('verify-error').textContent = 'Enter the 6-digit code.';
      show($('verify-error'));
      return;
    }
    const btn = $('verify-submit-btn');
    btn.disabled = true;
    btn.textContent = 'Verifying...';
    const { data, error } = await insforge.auth.verifyEmail({ email: pendingVerifyEmail, otp });
    btn.disabled = false;
    btn.textContent = 'Verify & Continue';
    if (error) {
      $('verify-error').textContent = error.message;
      show($('verify-error'));
      return;
    }
    $('verify-success').textContent = 'Email verified!';
    show($('verify-success'));
    if (data?.user) {
      setTimeout(() => afterAuthSuccess(data.user), 800);
      return;
    }
    const { data: userData } = await insforge.auth.getCurrentUser();
    if (userData?.user) {
      setTimeout(() => afterAuthSuccess(userData.user), 800);
      return;
    }
    setTimeout(() => {
      showAuthForms();
      $('signup-success').textContent = 'Email verified! Sign in with your password.';
      show($('signup-success'));
    }, 1200);
  });

  $('verify-otp').addEventListener('input', e => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
    if (e.target.value.length === 6) $('verify-submit-btn').click();
  });

  $('verify-resend-btn').addEventListener('click', async () => {
    if (!pendingVerifyEmail) return;
    hide($('verify-error'));
    hide($('verify-success'));
    const btn = $('verify-resend-btn');
    btn.disabled = true;
    const { error } = await insforge.auth.resendVerificationEmail({
      email: pendingVerifyEmail,
      redirectTo: getAuthRedirectUrl(),
    });
    btn.disabled = false;
    if (error) {
      $('verify-error').textContent = error.message;
      show($('verify-error'));
      return;
    }
    $('verify-success').textContent = 'New code sent.';
    show($('verify-success'));
  });

  $('verify-back-btn').addEventListener('click', showAuthForms);
  $('login-verify-link').addEventListener('click', () => {
    const email = $('login-form').querySelector('[name="email"]')?.value?.trim();
    if (!email) {
      $('login-error').textContent = 'Enter your email first.';
      show($('login-error'));
      return;
    }
    showVerifyEmail(email);
  });

  $('google-signin-btn')?.addEventListener('click', async () => {
    hide($('login-error'));
    hide($('signup-error'));
    const btn = $('google-signin-btn');
    if (btn) {
      btn.disabled = true;
      const text = $('google-btn-text');
      if (text) text.textContent = 'Connecting to Google...';
    }
    const currentRedirect = new URLSearchParams(window.location.search).get('redirect');
    if (currentRedirect && currentRedirect.startsWith('/') && !currentRedirect.startsWith('//')) {
      setIntendedPortalRedirect(currentRedirect);
    }
    const redirectTo = getAuthRedirectUrl();
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      redirectTo,
      options: {
        redirectTo,
        queryParams: {
          access_type: 'offline',
          prompt: 'consent'
        }
      }
    });
    if (btn) {
      btn.disabled = false;
      const text = $('google-btn-text');
      if (text) text.textContent = 'Sign in with Google';
    }
    if (error) {
      let friendlyMsg = error.message || 'Failed to sign in with Google.';
      if (friendlyMsg.toLowerCase().includes('not enabled') || friendlyMsg.toLowerCase().includes('unsupported_provider')) {
        friendlyMsg = 'Google Auth is not enabled in your Supabase project. Go to Supabase Dashboard > Authentication > Providers > Google and enable it.';
      }
      $('login-error').textContent = friendlyMsg;
      show($('login-error'));
    }
  });
}

function handleOAuthCallback() {
  try {
    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash);

    const error = searchParams.get('error') || hashParams.get('error');
    const errorDesc = searchParams.get('error_description') || hashParams.get('error_description') || searchParams.get('insforge_error');

    if (error || errorDesc) {
      let friendlyMsg = errorDesc || error || 'Google Sign-in failed.';
      if (friendlyMsg.toLowerCase().includes('not enabled') || friendlyMsg.toLowerCase().includes('unsupported_provider')) {
        friendlyMsg = 'Google authentication is not enabled in your Supabase project. Please enable it under Supabase Dashboard > Authentication > Providers > Google.';
      }
      $('login-error').textContent = friendlyMsg;
      show($('login-error'));
      cleanAuthParams();
      return true;
    }
  } catch (e) {
    console.warn('Failed to handle OAuth callback params:', e);
  }
  return false;
}

function cleanAuthParams() {
  try {
    const url = new URL(window.location.href);
    const paramsToRemove = ['insforge_code', 'insforge_status', 'insforge_type', 'insforge_error'];
    paramsToRemove.forEach(p => url.searchParams.delete(p));
    window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
  } catch (e) {}
}

function clearUrlTokens() {
  try {
    const url = new URL(window.location.href);
    const paramsToRemove = ['code', 'error', 'error_code', 'error_description', 'insforge_code', 'insforge_status', 'insforge_type', 'insforge_error'];
    paramsToRemove.forEach(p => url.searchParams.delete(p));
    window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
  } catch (e) {}
}

async function init() {
  const isLocalDev = typeof window !== 'undefined' && (
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname === '0.0.0.0' ||
    (typeof import.meta !== 'undefined' && import.meta.env?.DEV === true)
  );
  const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isStrict = urlParams?.get('strict_auth') === 'true';

  // 🚀 Automatically bypass login screen in local dev server (production builds always require full auth)
  const allowDevAutoLogin = typeof import.meta !== 'undefined' && (
    import.meta.env?.VITE_DEV_AUTO_LOGIN === 'true' ||
    (import.meta.env?.DEV === true && import.meta.env?.VITE_DEV_AUTO_LOGIN !== 'false')
  );
  if (isLocalDev && allowDevAutoLogin && !isStrict) {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.user) {
        const me = await fetchMyAccess();
        const rolePortal = portalPathForRole(me?.role);
        if (rolePortal) {
          window.location.replace(rolePortal);
          return;
        }
      }
    } catch {}
    const requestedTarget = getRedirectTarget(ADMIN_DASHBOARD_PATH);
    window.location.replace(requestedTarget);
    return;
  }

  handleEmailVerifyCallback();
  applyRoleLoginBranding();
  const hasCallbackError = handleOAuthCallback();

  const isOAuthRedirect = window.location.hash.includes('access_token') || window.location.search.includes('code');
  if (isOAuthRedirect && !hasCallbackError) {
    const btnText = $('google-btn-text');
    if (btnText) btnText.textContent = 'Verifying Google Account...';
    hide($('login-error'));
  }

  // 1. Listen for Supabase OAuth sign-in events
  if (supabase?.auth?.onAuthStateChange) {
    supabase.auth.onAuthStateChange(async (event, session) => {
      if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session?.user) {
        clearUrlTokens();
        await afterAuthSuccess(session.user);
      }
    });
  }

  // 2. Check existing session
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const activeUser = sessionData?.session?.user;
    if (activeUser) {
      clearUrlTokens();
      await afterAuthSuccess(activeUser);
      return;
    }

    const { data: userData } = await supabase.auth.getCurrentUser();
    if (userData?.user) {
      clearUrlTokens();
      await afterAuthSuccess(userData.user);
      return;
    }
  } catch (e) {
    console.warn('Session check error:', e);
  }

  cleanAuthParams();
  applyRoleLoginBranding();
  initAuthUI();

  document.querySelectorAll('[data-portal-switch]').forEach((link) => {
    link.addEventListener('click', (e) => {
      const target = link.getAttribute('data-portal-switch');
      if (!target) return;
      e.preventDefault();
      const url = new URL(window.location.href);
      url.searchParams.set('redirect', target);
      window.history.replaceState({}, '', url.pathname + url.search);
      setIntendedPortalRedirect(target);
      applyRoleLoginBranding();
      const quickBtn = $('btn-dev-quick-login');
      if (quickBtn) quickBtn.setAttribute('href', target);
    });
  });

  // 3. Localhost developer convenience
  if (isLocalDev) {
    const banner = $('dev-quick-login-banner');
    if (banner) show(banner);
    const quickBtn = $('btn-dev-quick-login');
    if (quickBtn) {
      quickBtn.addEventListener('click', () => {
        try { localStorage.setItem('limra_dev_admin', 'true'); } catch (e) {}
      });
    }
  }
}

init();
