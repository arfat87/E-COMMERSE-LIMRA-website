/**
 * Authenticated staff API helper shared by the Master Access panel (admin)
 * and the dedicated role portals (/cashier, /waiter, /delivery, /kitchen, /stock-user).
 * Unwraps the standard `{ success, data, error }` envelope used by /api/rbac & /api/delivery.
 */
import { supabase } from './supabase.js';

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
    return data?.session?.access_token || null;
  } catch {
    return null;
  }
}

/** Optional absolute API origin for packaged shells (Android/Capacitor). Empty = same origin. */
export function apiUrl(url) {
  const base = String((typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) || '').replace(/\/+$/, '');
  return base && url.startsWith('/') ? `${base}${url}` : url;
}

export async function staffFetch(url, { method = 'GET', body, query } = {}) {
  const token = await getAccessToken();
  if (!token) {
    const err = new Error('Not signed in.');
    err.status = 401;
    throw err;
  }
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const res = await fetch(`${apiUrl(url)}${qs}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok || json?.success === false) {
    const err = new Error(json?.error?.message || json?.message || json?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = json?.error?.code || null;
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
