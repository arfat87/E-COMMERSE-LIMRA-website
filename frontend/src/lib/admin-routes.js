export const ADMIN_LOGIN_PATH = '/admin-login.html';
export const ADMIN_DASHBOARD_PATH = '/admin.html';

export function getAdminLoginUrl(redirectTo = ADMIN_DASHBOARD_PATH) {
  const safe = redirectTo.startsWith('/') ? redirectTo : ADMIN_DASHBOARD_PATH;
  return `${ADMIN_LOGIN_PATH}?redirect=${encodeURIComponent(safe)}`;
}

export function getRedirectTarget(fallback = ADMIN_DASHBOARD_PATH) {
  const param = new URLSearchParams(window.location.search).get('redirect');
  if (!param || !param.startsWith('/') || param.startsWith('//')) return fallback;
  return param;
}

export function isAdminDashboardPath(path) {
  const clean = String(path || '').split('?')[0].split('#')[0].replace(/\/+$/, '').toLowerCase();
  return clean === '/admin' || clean === '/admin.html';
}

export function getAuthRedirectUrl() {
  const base = `${window.location.origin}${window.location.pathname}`;
  const redirect = new URLSearchParams(window.location.search).get('redirect');
  if (redirect && redirect.startsWith('/') && !redirect.startsWith('//')) {
    return `${base}?redirect=${encodeURIComponent(redirect)}`;
  }
  return base;
}
