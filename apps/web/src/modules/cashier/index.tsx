import React, { useEffect, useState } from 'react';
import { fetchMyAccess, portalPathForRole } from '../../core/auth.js';
import type { ModuleRouteProps, StaffAccessProfile } from '../../core/module-types.js';
import { CashierPortal } from './CashierPortal.js';

const ALLOWED_CASHIER_ROLES = new Set(['cashier', 'owner', 'admin', 'manager']);

export default function CashierModule(props: ModuleRouteProps): React.ReactElement {
  const { navigate } = props;
  const [access, setAccess] = useState<StaffAccessProfile | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied'>('loading');

  useEffect(() => {
    let active = true;
    fetchMyAccess()
      .then((profile) => {
        if (!active) return;
        const role = String(profile.role || '').toLowerCase();
        if (!profile.authenticated || !profile.isActive) {
          setStatus('denied');
          navigate('/admin-login?redirect=%2Fcashier');
          return;
        }
        if (!ALLOWED_CASHIER_ROLES.has(role)) {
          const target = portalPathForRole(role) || '/admin-login';
          setStatus('denied');
          navigate(target);
          return;
        }
        setAccess(profile);
        setStatus('ready');
      })
      .catch(() => {
        if (!active) return;
        setStatus('denied');
        navigate('/admin-login?redirect=%2Fcashier');
      });

    return () => {
      active = false;
    };
  }, [navigate]);

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF8F5] text-stone-700">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 rounded-full border-2 border-amber-200 border-t-[#C8860A] animate-spin mx-auto" />
          <p className="text-xs font-bold">Verifying Cashier POS session…</p>
        </div>
      </div>
    );
  }

  if (status !== 'ready' || !access) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF8F5] p-6">
        <div className="max-w-sm w-full rounded-2xl bg-white border border-[#E7E0D6] p-6 text-center space-y-3 shadow-sm">
          <h2 className="text-base font-extrabold text-stone-900">Cashier Authentication Required</h2>
          <p className="text-xs text-stone-600">
            Sign in with an authorized Cashier, Manager, Admin, or Owner account to open the POS workstation.
          </p>
          <button
            type="button"
            onClick={() => props.navigate('/admin-login?redirect=%2Fcashier')}
            className="px-4 py-2 rounded-xl bg-[#C8860A] text-white text-xs font-extrabold cursor-pointer"
          >
            Go to Staff Login
          </button>
        </div>
      </div>
    );
  }

  return <CashierPortal {...props} initialAccess={access} />;
}
