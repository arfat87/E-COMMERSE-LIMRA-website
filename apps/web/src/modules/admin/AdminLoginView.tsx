import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  fetchMyAccess,
  portalPathForRole,
  signInWithEmailPassword,
  signInWithGoogle,
} from '../../core/auth.js';
import type { ModuleRouteProps } from '../../core/module-types.js';
import { StaffLoginCard } from '../../core/StaffLoginCard.js';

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
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const routeAfterAuth = async () => {
    try {
      const profile = await fetchMyAccess();
      if (!profile.authenticated || !profile.isActive) {
        setErrorMsg('Access denied: This account does not have active LIMRA staff authorization.');
        return;
      }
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

  const handleEmailLogin = async (email: string, password: string) => {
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
    <StaffLoginCard
      title="LIMRA Staff & Admin Portal"
      subtitle="Password & Google OAuth authentication for Owner, Admin & Manager."
      emailPlaceholder="staff@limraresturent.in"
      icon={<ShieldCheck className="w-5 h-5" />}
      onSubmitPassword={handleEmailLogin}
      onGoogleSignIn={handleGoogleLogin}
      onNavigateBack={() => navigate('/')}
      loading={loading}
      error={errorMsg}
    />
  );
}
