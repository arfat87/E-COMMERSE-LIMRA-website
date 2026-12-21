/**
 * Authenticated staff API helper shared by the Master Access panel (admin)
 * and the dedicated role portals (/cashier, /waiter, /delivery, /kitchen, /stock-user).
 * Unwraps the standard `{ success, data, error }` envelope used by /api/rbac & /api/delivery.
 */
import { supabase } from './supabase.js';
import { resolveApiUrl } from './api-base.js';

export const PORTAL_ROLES = ['cashier', 'waiter', 'delivery', 'kitchen', 'data_user'];

/** Role -> dedicated portal path. Owner/Admin/Manager use the full admin dashboard. */
export const ROLE_PORTAL_PATHS = {
  cashier: '/cashier',
  waiter: '/waiter',
  delivery: '/delivery',
  kitchen: '/kitchen',
  data_user: '/stock-user'
};

export function portalPathForRole(role) {
  return ROLE_PORTAL_PATHS[String(role || '').toLowerCase()] || null;
}

export async function getAccessToken() {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (token && typeof token === 'string' && token.trim()) {
      return token.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/** Optional absolute API origin (VITE_API_BASE_URL) for packaged shells (Android/Capacitor). Empty = same origin. */
export function apiUrl(url) {
  return resolveApiUrl(url);
}

function buildStaffApiError(message, { status = 500, code = null, details = null, payload = null } = {}) {
  const err = new Error(String(message || `Request failed (${status})`));
  err.status = status;
  err.code = code;
  err.details = details;
  err.payload = payload;
  err.isAuthError = status === 401 || status === 403;
  return err;
}

function notifyAuthError(err) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent('limra:staff-auth-error', {
        detail: { status: err.status, code: err.code, message: err.message }
      }));
    } catch {}
  }
}

export async function staffFetch(url, { method = 'GET', body, query, headers: extraHeaders = {}, onAuthError = null } = {}) {
  const token = await getAccessToken();
  if (!token) {
    const err = buildStaffApiError('Not signed in.', { status: 401, code: 'UNAUTHORIZED' });
    notifyAuthError(err);
    if (typeof onAuthError === 'function') onAuthError(err);
    throw err;
  }
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const headers = {
    Accept: 'application/json',
    ...extraHeaders,
    Authorization: `Bearer ${token}`
  };
  if (body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${apiUrl(url)}${qs}`, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {})
  });

  let json = null;
  let rawText = '';
  try {
    rawText = await res.text();
    json = rawText ? JSON.parse(rawText) : null;
  } catch {
    json = null;
  }

  if (!res.ok || json?.success === false) {
    const errMessage =
      json?.error?.message ||
      (typeof json?.error === 'string' ? json.error : null) ||
      json?.message ||
      (rawText && rawText.length < 200 ? rawText : null) ||
      `Request failed (${res.status})`;
    const err = buildStaffApiError(errMessage, {
      status: res.status,
      code: json?.error?.code || (res.status === 401 ? 'UNAUTHORIZED' : res.status === 403 ? 'FORBIDDEN' : null),
      details: json?.error?.details ?? null,
      payload: json
    });
    if (err.isAuthError) {
      notifyAuthError(err);
      if (typeof onAuthError === 'function') onAuthError(err);
    }
    throw err;
  }
  // /api/orders returns { success, data: [...] }, rbac/delivery return an envelope with data.
  return json?.data !== undefined ? json.data : json;
}

export const fetchMyAccess = () => staffFetch('/api/rbac');
export const fetchFullRbac = () => staffFetch('/api/rbac', { query: { scope: 'all' } });
export const patchRoleToggles = (roleId, sectionToggles) =>
  staffFetch('/api/rbac', { method: 'PATCH', body: { roleId, sectionToggles } });
export const patchStaffOverrides = (staffId, sectionOverrides) =>
  staffFetch('/api/rbac', { method: 'PATCH', body: { staffId, sectionOverrides } });
export const createStaffUser = (payload) =>
  staffFetch('/api/rbac', { method: 'POST', body: { action: 'create_staff', ...payload } });
export const fetchDelivery = () => staffFetch('/api/delivery');
export const deliveryAction = (action, payload = {}) =>
  staffFetch('/api/delivery', { method: 'POST', body: { action, ...payload } });
