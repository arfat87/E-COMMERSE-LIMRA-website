import React, { useState } from 'react';
import { Lock, LogIn, ShieldCheck } from 'lucide-react';
import {
  fetchMyAccess,
  portalPathForRole,
  signInWithEmailPassword,
  signInWithGoogle,
} from '../../core/auth.js';
import type { ModuleRouteProps } from '../../core/module-types.js';

const ADMIN_ROLES = new Set(['owner', 'admin', 'manager']);

function resolveSafeRedirect(fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const params = new URLSearchParams(window.location.search);
  const redir = String(params.get('redirect') || '').trim();
  if (redir && redir.startsWith('/') && !redir.startsWith('//')) {
    return redir;
  }
  return fallback;
}

export function AdminLoginView({ navigate }: ModuleRouteProps): React.ReactElement {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const routeAfterAuth = async () => {
    try {
      const profile = await fetchMyAccess();
      const role = String(profile.role || '').toLowerCase();
      if (!ADMIN_ROLES.has(role)) {
        const portal = portalPathForRole(role);
        if (portal) {
          navigate(portal);
          return;
        }
        setErrorMsg('Access denied: This account does not have LIMRA staff authorization.');
        return;
      }
      navigate(resolveSafeRedirect('/admin'));
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Account verified, but staff role lookup failed. Contact Owner.',
      );
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setErrorMsg('Enter your staff email and password.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const { error } = await signInWithEmailPassword(email, password);
      if (error) {
        setErrorMsg(error.message || 'Invalid email or password.');
        return;
      }
      await routeAfterAuth();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const redirectTo =
        typeof window !== 'undefined'
          ? `${window.location.origin}/admin-login${window.location.search}`
          : undefined;
      const { error } = await signInWithGoogle(redirectTo);
      if (error) {
        setErrorMsg(error.message || 'Google sign-in could not be started.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FAF8F5] p-4">
      <div className="w-full max-w-md rounded-2xl bg-white border border-[#E7E0D6] shadow-xl overflow-hidden">
        <div className="bg-[#1C1917] text-white px-6 py-5 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#C8860A] flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-extrabold tracking-tight">LIMRA Staff &amp; Admin Portal</h1>
            <p className="text-xs text-stone-400">
              Password &amp; Google OAuth authentication · Staff OTP disabled
            </p>
          </div>
        </div>

        <form onSubmit={handleEmailLogin} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-bold text-stone-700 mb-1">Staff Email</label>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff@limraresturent.in"
              className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 text-sm focus:outline-none focus:border-[#C8860A]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-stone-700 mb-1">Password</label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 text-sm focus:outline-none focus:border-[#C8860A]"
            />
          </div>

          {errorMsg && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-red-700">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl bg-[#C8860A] hover:bg-[#A16207] text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            {loading ? 'Signing in…' : 'Sign In to Portal'}
          </button>

          <div className="relative flex items-center py-1">
            <div className="flex-1 border-t border-stone-200" />
            <span className="px-3 text-[11px] font-bold uppercase text-stone-400">or</span>
            <div className="flex-1 border-t border-stone-200" />
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void handleGoogleLogin()}
            className="w-full py-2.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-stone-800 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5 text-[#C8860A]" />
            Continue with Google
          </button>

          <div className="pt-2 text-center">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="text-xs font-semibold text-stone-500 hover:text-stone-900 cursor-pointer"
            >
              ← Back to Storefront
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
