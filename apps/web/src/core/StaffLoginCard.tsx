import React, { useId, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Lock, LogIn, ShieldCheck } from 'lucide-react';

export interface StaffLoginCardProps {
  title: string;
  subtitle: string;
  emailPlaceholder?: string;
  icon?: React.ReactNode;
  onSubmitPassword: (email: string, password: string) => Promise<void>;
  onGoogleSignIn?: () => Promise<void>;
  onNavigateBack?: () => void;
  loading?: boolean;
  error?: string | null;
  footerLinks?: React.ReactNode;
}

export function StaffLoginCard({
  title,
  subtitle,
  emailPlaceholder = 'staff@limraresturent.in',
  icon,
  onSubmitPassword,
  onGoogleSignIn,
  onNavigateBack,
  loading = false,
  error = null,
  footerLinks,
}: StaffLoginCardProps): React.ReactElement {
  const emailId = useId();
  const passwordId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const displayedError = error || localError;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setLocalError('Enter your staff email and password.');
      return;
    }
    setLocalError(null);
    await onSubmitPassword(cleanEmail, password);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#f8fafc] limra-dot-grid p-4">
      <div className="w-full max-w-md rounded-3xl bg-white border border-[#e2e8f0] shadow-xl overflow-hidden limra-page-enter">
        <div className="limra-spotlight-dark text-white px-6 py-6 flex items-center gap-4 border-b border-emerald-500/20">
          <div className="w-12 h-12 shrink-0 rounded-2xl bg-gradient-to-br from-[#16a34a] to-[#0c831f] text-white flex items-center justify-center shadow-lg">
            {icon ?? <ShieldCheck className="w-6 h-6" />}
          </div>
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-emerald-400">
              LIMRA Operations Access
            </p>
            <h1 className="font-display text-lg font-extrabold tracking-tight text-white truncate">
              {title}
            </h1>
            <p className="text-xs text-slate-300 leading-snug mt-0.5">{subtitle}</p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4">
          <div className="rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] px-3 py-2 text-[11px] font-semibold text-[#0f172a] flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-[#0c831f] shrink-0" />
            <span>Staff OTP login disabled · Authorized email &amp; password required</span>
          </div>

          <div>
            <label htmlFor={emailId} className="block text-xs font-bold text-slate-700 mb-1">
              Staff Email
            </label>
            <input
              id={emailId}
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={emailPlaceholder}
              disabled={loading}
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#cbd5e1] bg-white text-sm text-[#0f172a] placeholder:text-slate-400 focus:outline-none focus:border-[#0c831f] focus:ring-2 focus:ring-[#0c831f]/20 disabled:opacity-60"
            />
          </div>

          <div>
            <label htmlFor={passwordId} className="block text-xs font-bold text-slate-700 mb-1">
              Password
            </label>
            <div className="relative">
              <input
                id={passwordId}
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                disabled={loading}
                className="w-full pl-3.5 pr-11 py-2.5 rounded-xl border border-[#cbd5e1] bg-white text-sm text-[#0f172a] placeholder:text-slate-400 focus:outline-none focus:border-[#0c831f] focus:ring-2 focus:ring-[#0c831f]/20 disabled:opacity-60"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label="Toggle password visibility"
                aria-pressed={showPassword}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-500 hover:text-[#0f172a] hover:bg-slate-100 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {displayedError && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-[#dc2626]"
            >
              {displayedError}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] disabled:opacity-60 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <LogIn className="w-4 h-4" />
            {loading ? 'Signing in…' : 'Sign In to Portal'}
          </button>

          {onGoogleSignIn && (
            <>
              <div className="relative flex items-center py-1">
                <div className="flex-1 border-t border-[#e2e8f0]" />
                <span className="px-3 text-[11px] font-bold uppercase text-[#64748b]">or</span>
                <div className="flex-1 border-t border-[#e2e8f0]" />
              </div>

              <button
                type="button"
                disabled={loading}
                onClick={() => void onGoogleSignIn()}
                className="w-full py-2.5 rounded-xl border border-[#cbd5e1] bg-white hover:bg-slate-50 disabled:opacity-60 text-[#0f172a] text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <Lock className="w-3.5 h-3.5 text-[#0c831f]" />
                Continue with Google
              </button>
            </>
          )}

          {(footerLinks || onNavigateBack) && (
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
              {footerLinks ? <div className="flex flex-wrap items-center gap-3">{footerLinks}</div> : <span />}
              {onNavigateBack && (
                <button
                  type="button"
                  onClick={onNavigateBack}
                  className="font-semibold text-[#64748b] hover:text-[#0f172a] inline-flex items-center gap-1 cursor-pointer ml-auto"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Storefront</span>
                </button>
              )}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
