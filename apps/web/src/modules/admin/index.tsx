import React, { useEffect, useState } from 'react';
import { fetchMyAccess, portalPathForRole } from '../../core/auth.js';
import type { ModuleRouteProps, StaffAccessProfile } from '../../core/module-types.js';
import { AdminLoginView } from './AdminLoginView.js';
import { AdminPanel } from './AdminPanel.js';

const ADMIN_ALLOWED_ROLES = new Set(['owner', 'admin', 'manager']);

export default function AdminModule(props: ModuleRouteProps): React.ReactElement {
  const { routePath, navigate } = props;
  const isLoginRoute =
    routePath === '/admin-login' || routePath === '/admin-login.html';

  const [access, setAccess] = useState<StaffAccessProfile | null>(null);
  const [status, setStatus] = useState<'loading' | 'admitted' | 'unauthenticated' | 'redirecting'>(
    'loading',
  );

  useEffect(() => {
    let active = true;

    fetchMyAccess()
      .then((profile) => {
        if (!active) return;
        const role = String(profile.role || '').toLowerCase();
        if (!profile.authenticated || !profile.isActive) {
          setStatus('unauthenticated');
          return;
        }
        if (!ADMIN_ALLOWED_ROLES.has(role)) {
          const targetPortal = portalPathForRole(role);
          setStatus('redirecting');
          navigate(targetPortal || '/');
          return;
        }
        setAccess(profile);
        setStatus('admitted');
        if (isLoginRoute) {
          const params =
            typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
          const redir = params?.get('redirect');
          const safeTarget =
            redir && redir.startsWith('/') && !redir.startsWith('//') ? redir : '/admin';
          navigate(safeTarget);
        }
      })
      .catch(() => {
        if (!active) return;
        setStatus('unauthenticated');
      });

    return () => {
      active = false;
    };
  }, [isLoginRoute, routePath, navigate]);

  if (isLoginRoute && status !== 'admitted') {
    return <AdminLoginView {...props} />;
  }

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f8fafc] text-slate-700">
        <div className="text-center space-y-2.5">
          <div className="w-8 h-8 rounded-full border-2 border-emerald-200 border-t-[#0c831f] animate-spin mx-auto" />
          <p className="text-xs font-semibold text-slate-600">Checking Administrator authorization…</p>
        </div>
      </div>
    );
  }

  if (status === 'unauthenticated' || status === 'redirecting' || !access) {
    return <AdminLoginView {...props} />;
  }

  return <AdminPanel {...props} access={access} />;
}
