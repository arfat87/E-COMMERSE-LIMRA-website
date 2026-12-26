import React, { useCallback, useEffect, useState } from 'react';
import { Receipt, ShieldAlert } from 'lucide-react';
import {
  fetchMyAccess,
  onAuthStateChange,
  portalPathForRole,
  signInWithEmailPassword,
  signInWithGoogle,
  signOut,
} from '../../core/auth.js';
import type { ModuleRouteProps, StaffAccessProfile } from '../../core/module-types.js';
import { StaffLoginCard } from '../../core/StaffLoginCard.js';
import { CashierPortal } from './CashierPortal.js';

const ALLOWED_CASHIER_ROLES = new Set(['cashier', 'owner', 'admin', 'manager']);

export default function CashierModule(props: ModuleRouteProps): React.ReactElement {
  const { navigate } = props;
  const [access, setAccess] = useState<StaffAccessProfile | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unauthenticated' | 'restricted'>(
    'loading',
  );
  const [loginLoading, setLoginLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const checkAccess = useCallback(async () => {
    try {
      const profile = await fetchMyAccess();
      if (!profile.authenticated || !profile.isActive) {
        setAccess(profile.authenticated ? profile : null);
        setStatus('unauthenticated');
        if (profile.authenticated && !profile.isActive) {
          setAuthError('Access denied: This staff account is inactive.');
        }
        return;
      }
      const role = String(profile.role || '').toLowerCase();
      if (!ALLOWED_CASHIER_ROLES.has(role)) {
        const target = portalPathForRole(role);
        if (target && target !== '/cashier') {
          navigate(target);
          return;
        }
        setAccess(profile);
        setStatus('restricted');
        return;
      }
      setAccess(profile);
      setAuthError(null);
      setStatus('ready');
    } catch (err) {
      setAccess(null);
      setStatus('unauthenticated');
      setAuthError(err instanceof Error ? err.message : 'Unable to verify Cashier POS session.');
    }
  }, [navigate]);

  useEffect(() => {
    let active = true;
    void checkAccess().then(() => {
      if (!active) return;
    });
    const unsub = onAuthStateChange(() => {
      if (active) {
        void checkAccess();
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [checkAccess]);

  const handlePasswordLogin = async (email: string, password: string) => {
    setLoginLoading(true);
    setAuthError(null);
    try {
      const { error } = await signInWithEmailPassword(email, password);
      if (error) {
        setAuthError(error.message || 'Invalid email or password.');
        return;
      }
      await checkAccess();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoginLoading(true);
    setAuthError(null);
    try {
      const redirectTo =
        typeof window !== 'undefined' ? `${window.location.origin}/cashier` : undefined;
      const { error } = await signInWithGoogle(redirectTo);
      if (error) {
        setAuthError(error.message || 'Google sign-in could not be started.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setLoginLoading(false);
    }
  };

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f8fafc] text-slate-700">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 rounded-full border-2 border-emerald-200 border-t-[#0c831f] animate-spin mx-auto" />
          <p className="text-xs font-bold">Verifying Cashier POS session…</p>
        </div>
      </div>
    );
  }

  if (status === 'restricted' && access) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f8fafc] p-6">
        <div className="max-w-md w-full rounded-2xl bg-white border border-red-200 p-6 text-center space-y-4 shadow-md">
          <ShieldAlert className="mx-auto h-10 w-10 text-red-600" />
          <h2 className="text-lg font-extrabold text-slate-900">Cashier POS Access Restricted</h2>
          <p className="text-xs text-slate-600">
            Role <strong>{access.role}</strong> does not have permission for the Cashier POS
            workstation.
          </p>
          <div className="flex justify-center gap-2">
            {access.portalPath && (
              <button
                type="button"
                onClick={() => navigate(access.portalPath!)}
                className="rounded-xl bg-[#0c831f] hover:bg-[#096a18] px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                Go to My Portal
              </button>
            )}
            <button
              type="button"
              onClick={() => void signOut()}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (status !== 'ready' || !access) {
    return (
      <StaffLoginCard
        title="LIMRA · Cashier POS"
        subtitle="Sign in with your Cashier, Manager, Admin, or Owner credentials to open the counter."
        emailPlaceholder="cashier@limraresturent.in"
        icon={<Receipt className="w-5 h-5" />}
        onSubmitPassword={handlePasswordLogin}
        onGoogleSignIn={handleGoogleLogin}
        onNavigateBack={() => navigate('/')}
        loading={loginLoading}
        error={authError}
        footerLinks={
          <button
            type="button"
            onClick={() => navigate('/admin-login?redirect=%2Fcashier')}
            className="font-bold text-[#0c831f] hover:underline cursor-pointer"
          >
            Open Full Staff Login
          </button>
        }
      />
    );
  }

  return <CashierPortal {...props} initialAccess={access} />;
}
