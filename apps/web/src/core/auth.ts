import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';
import {
  normalizeBackendRole,
  portalPathForRole as sharedPortalPathForRole,
  hasRequiredRole,
  type StaffRole,
} from '@limra/shared';
import { apiGet, ApiError } from './api-client.js';
import { clearSensitiveData } from './offline-db.js';
import { supabase } from './supabase.js';
import type { StaffAccessProfile } from './module-types.js';

const CACHED_STAFF_IDENTITY_KEY = 'limra_cached_staff_identity';

export { normalizeBackendRole, hasRequiredRole };

/**
 * Resolves the dedicated route for any staff role:
 * owner/admin/manager -> /admin, cashier -> /cashier, delivery -> /delivery, data_user -> /stock-user.
 */
export function portalPathForRole(role: unknown): string | null {
  return sharedPortalPathForRole(role);
}

export async function getSession(): Promise<Session | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session ?? null;
  } catch {
    return null;
  }
}

export async function getAccessToken(): Promise<string | null> {
  const session = await getSession();
  const token = session?.access_token;
  return token && token.trim() ? token.trim() : null;
}

export async function getCurrentUser(): Promise<User | null> {
  const session = await getSession();
  if (!session?.access_token) return null;
  if (session.user) return session.user;
  try {
    const { data } = await supabase.auth.getUser();
    return data?.user ?? null;
  } catch {
    return null;
  }
}

export function cacheStaffIdentity(profile: StaffAccessProfile): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CACHED_STAFF_IDENTITY_KEY, JSON.stringify(profile));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedStaffIdentity(): StaffAccessProfile | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(CACHED_STAFF_IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StaffAccessProfile;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const UNAUTHENTICATED_ACCESS_PROFILE: StaffAccessProfile = {
  authenticated: false,
  userId: null,
  email: null,
  name: null,
  role: 'customer',
  staffId: null,
  isActive: false,
  sectionToggles: {},
  sectionOverrides: {},
  posPermissions: {},
  backofficePermissions: {},
  portalPath: null,
};

/**
 * Fetches the authenticated user's RBAC access profile from `/api/rbac`.
 * Checks `getSession()` first to avoid unauthenticated 401 `/api/rbac` calls.
 * Falls back to cached offline staff identity only when offline/network fails (never on 401/403).
 */
export async function fetchMyAccess(): Promise<StaffAccessProfile> {
  const session = await getSession();
  if (!session?.access_token) {
    return { ...UNAUTHENTICATED_ACCESS_PROFILE };
  }

  try {
    const raw = await apiGet<Record<string, unknown>>('/api/rbac');
    const currentUser = (raw?.currentUser as Record<string, unknown> | undefined) || raw;
    const role = normalizeBackendRole(currentUser?.role ?? raw?.role ?? 'customer') || 'customer';
    const profile: StaffAccessProfile = {
      authenticated: true,
      userId: (currentUser?.user_id as string) || (currentUser?.id as string) || null,
      email: (currentUser?.email as string) || null,
      name: (currentUser?.name as string) || null,
      role: role as StaffRole | 'customer',
      staffId: (currentUser?.id as string) || (raw?.staffId as string) || null,
      isActive: currentUser?.is_active !== false,
      sectionToggles:
        (raw?.sectionToggles as Record<string, boolean | number>) ||
        (currentUser?.sectionToggles as Record<string, boolean | number>) ||
        {},
      sectionOverrides:
        (raw?.sectionOverrides as Record<string, boolean | number>) ||
        (currentUser?.sectionOverrides as Record<string, boolean | number>) ||
        {},
      posPermissions: (raw?.posPermissions as Record<string, unknown>) || {},
      backofficePermissions: (raw?.backofficePermissions as Record<string, unknown>) || {},
      portalPath: portalPathForRole(role),
    };
    cacheStaffIdentity(profile);
    return profile;
  } catch (err) {
    if (err instanceof ApiError && err.isAuthError) {
      throw err;
    }
    const offline = typeof navigator !== 'undefined' && !navigator.onLine;
    const cached = getCachedStaffIdentity();
    if ((offline || !(err instanceof ApiError)) && cached?.isActive) {
      return cached;
    }
    throw err;
  }
}

export async function signInWithEmailPassword(email: string, password: string) {
  return await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
}

export async function signUpWithEmailPassword(email: string, password: string, redirectTo?: string) {
  const emailRedirectTo =
    redirectTo ||
    (typeof window !== 'undefined' ? `${window.location.origin}/admin-login.html` : undefined);
  return await supabase.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: { emailRedirectTo },
  });
}

export async function signInWithGoogle(redirectTo?: string) {
  const targetRedirect =
    redirectTo ||
    (typeof window !== 'undefined' ? `${window.location.origin}/admin-login.html` : undefined);
  return await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: targetRedirect,
      queryParams: {
        access_type: 'offline',
        prompt: 'select_account',
      },
    },
  });
}

export async function signOut(): Promise<void> {
  try {
    await supabase.auth.signOut();
  } finally {
    await clearSensitiveData();
  }
}

export function onAuthStateChange(
  callback: (event: AuthChangeEvent, session: Session | null) => void,
): () => void {
  const { data } = supabase.auth.onAuthStateChange(callback);
  return () => data.subscription.unsubscribe();
}
