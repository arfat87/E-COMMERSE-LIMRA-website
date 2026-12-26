import React, { useState } from 'react';
import { KeyRound, Mail, Phone, ShieldAlert, X } from 'lucide-react';
import { apiPost, ApiError } from '../../core/api-client.js';
import { supabase } from '../../core/supabase.js';
import type { CustomerProfileRecord } from './types.js';

interface CustomerAuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (profile: CustomerProfileRecord | null) => void;
  onNavigateStaffLogin: () => void;
}

type AuthTab = 'phone_otp' | 'phone_password' | 'email_otp';

interface AuthApiResponse {
  success?: boolean;
  requiresName?: boolean;
  isNewUser?: boolean;
  profile?: CustomerProfileRecord | null;
  magicLinkTokenHash?: string | null;
  credentials?: { email: string; token: string } | null;
  message?: string;
}

export const CustomerAuthModal: React.FC<CustomerAuthModalProps> = ({
  open,
  onClose,
  onAuthenticated,
  onNavigateStaffLogin,
}) => {
  const [tab, setTab] = useState<AuthTab>('phone_otp');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [otp, setOtp] = useState('');
  const [channel, setChannel] = useState<'whatsapp' | 'sms'>('whatsapp');
  const [otpSent, setOtpSent] = useState(false);
  const [needsName, setNeedsName] = useState(false);
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isStaffBlocked, setIsStaffBlocked] = useState(false);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  if (!open) return null;

  const resetMessages = () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setIsStaffBlocked(false);
  };

  const establishSupabaseSession = async (res: AuthApiResponse) => {
    if (res.credentials?.email && res.credentials?.token) {
      await supabase.auth.signInWithPassword({
        email: res.credentials.email,
        password: res.credentials.token,
      });
    } else if (res.magicLinkTokenHash) {
      await supabase.auth.verifyOtp({
        token_hash: res.magicLinkTokenHash,
        type: 'magiclink',
      });
    }
    try {
      const syncRes = await apiPost<{ profile?: CustomerProfileRecord }>('/api/auth', {
        action: 'sync-session',
        name: name.trim() || undefined,
        email: email.trim() || undefined,
      });
      return syncRes?.profile ?? res.profile ?? null;
    } catch {
      return res.profile ?? null;
    }
  };

  const handleSendPhoneOtp = async () => {
    resetMessages();
    const digits = phone.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(digits)) {
      setErrorMsg('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiPost<AuthApiResponse>(
        '/api/auth',
        { action: 'send-otp', phone: digits, channel },
        { auth: false },
      );
      setOtpSent(true);
      setNeedsName(false);
      setInfoMsg(res.message || `6-digit OTP sent to +91 ${digits}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send OTP.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyPhoneOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    const digits = phone.replace(/\D/g, '').slice(-10);
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMsg('Enter the 6-digit OTP code.');
      return;
    }
    if (needsName && !name.trim()) {
      setErrorMsg('Please enter your name to complete signup.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiPost<AuthApiResponse>(
        '/api/auth',
        {
          action: needsName ? 'complete-registration' : 'verify-otp',
          phone: digits,
          otp: cleanOtp,
          name: name.trim() || undefined,
          channel,
        },
        { auth: false },
      );
      if (res.requiresName) {
        setNeedsName(true);
        setInfoMsg(res.message || 'OTP verified! Please enter your name to complete signup.');
        return;
      }
      const profile = await establishSupabaseSession(res);
      onAuthenticated(profile);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'OTP verification failed.');
    } finally {
      setLoading(false);
    }
  };

  const handlePhonePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    const digits = phone.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(digits)) {
      setErrorMsg('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    if (password.trim().length < 6) {
      setErrorMsg('Password must be at least 6 characters.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiPost<AuthApiResponse>(
        '/api/auth',
        {
          action: isRegisterMode ? 'phone-password-register' : 'phone-password-login',
          phone: digits,
          password: password.trim(),
          name: isRegisterMode ? name.trim() || undefined : undefined,
          email: isRegisterMode && email.trim() ? email.trim().toLowerCase() : undefined,
        },
        { auth: false },
      );
      const profile = await establishSupabaseSession(res);
      onAuthenticated(profile);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleSendEmailOtp = async () => {
    resetMessages();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiPost<AuthApiResponse>(
        '/api/auth',
        { action: 'send-email-otp', email: cleanEmail },
        { auth: false },
      );
      setOtpSent(true);
      setNeedsName(false);
      setInfoMsg(res.message || `Verification code sent to ${cleanEmail}`);
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'STAFF_OTP_LOGIN_FORBIDDEN' || err.status === 403)) {
        setIsStaffBlocked(true);
        setErrorMsg(
          err.message ||
            'Staff and administrator accounts cannot sign in via customer email OTP. Please use the Staff Login portal.',
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to send email OTP.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMsg('Enter the 6-digit OTP sent to your email.');
      return;
    }
    if (needsName && !name.trim()) {
      setErrorMsg('Please enter your name to complete signup.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiPost<AuthApiResponse>(
        '/api/auth',
        {
          action: needsName ? 'complete-email-registration' : 'verify-email-otp',
          email: cleanEmail,
          otp: cleanOtp,
          name: name.trim() || undefined,
        },
        { auth: false },
      );
      if (res.requiresName) {
        setNeedsName(true);
        setInfoMsg(res.message || 'Email verified! Enter your name to finish creating your account.');
        return;
      }
      const profile = await establishSupabaseSession(res);
      onAuthenticated(profile);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'STAFF_OTP_LOGIN_FORBIDDEN' || err.status === 403)) {
        setIsStaffBlocked(true);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Email OTP verification failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white rounded-3xl border border-[#e2e8f0] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#e2e8f0] bg-[#f8fafc] flex items-center justify-between">
          <div>
            <h3 className="text-base font-extrabold text-[#0f172a]">Sign In to LIMRA</h3>
            <p className="text-[11px] text-[#64748b]">Save addresses, track orders &amp; faster checkout</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign-in modal"
            className="w-8 h-8 rounded-full hover:bg-slate-200/70 flex items-center justify-center text-slate-500 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-[#f8fafc] border border-[#e2e8f0]">
            {(
              [
                { id: 'phone_otp', label: 'Phone OTP', Icon: Phone },
                { id: 'phone_password', label: 'Password', Icon: KeyRound },
                { id: 'email_otp', label: 'Email OTP', Icon: Mail },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setTab(id);
                  setOtpSent(false);
                  setNeedsName(false);
                  setOtp('');
                  resetMessages();
                }}
                className={`py-2 px-2 rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-all ${
                  tab === id
                    ? 'bg-white text-[#0c831f] shadow-2xs border border-[#bbf7d0]'
                    : 'text-[#64748b] hover:text-[#0f172a]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {infoMsg && (
            <div className="p-2.5 rounded-xl bg-[#f0fdf4] border border-[#bbf7d0] text-xs text-emerald-800 font-medium">
              {infoMsg}
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 space-y-2">
              <div className="flex items-start gap-2 font-medium">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
              {isStaffBlocked && (
                <button
                  type="button"
                  onClick={onNavigateStaffLogin}
                  className="px-3 py-1.5 rounded-lg bg-[#0f172a] text-white text-[11px] font-bold cursor-pointer"
                >
                  Open Staff Login Portal →
                </button>
              )}
            </div>
          )}

          {tab === 'phone_otp' && (
            <form onSubmit={handleVerifyPhoneOtp} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                  Mobile Number (+91)
                </label>
                <div className="flex gap-2">
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="10-digit mobile number"
                    className="flex-1 px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm font-medium text-[#0f172a]"
                    required
                  />
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as 'whatsapp' | 'sms')}
                    className="px-2.5 py-2.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] text-xs font-bold text-slate-700"
                  >
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                  </select>
                </div>
              </div>

              {!otpSent ? (
                <button
                  type="button"
                  onClick={handleSendPhoneOtp}
                  disabled={loading}
                  className="w-full py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 transition-colors"
                >
                  {loading ? 'Sending OTP…' : 'Send 6-Digit OTP'}
                </button>
              ) : (
                <>
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                      6-Digit OTP
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={otp}
                      onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Enter 6-digit code"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm font-mono tracking-widest text-[#0f172a]"
                      required
                    />
                  </div>
                  {needsName && (
                    <div>
                      <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                        Full Name
                      </label>
                      <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Enter your name"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                        required
                      />
                    </div>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleSendPhoneOtp}
                      disabled={loading}
                      className="px-3.5 py-3 rounded-xl border border-[#e2e8f0] text-xs font-bold text-slate-700 hover:bg-[#f8fafc] cursor-pointer"
                    >
                      Resend
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 transition-colors"
                    >
                      {loading ? 'Verifying…' : 'Verify & Continue'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          {tab === 'phone_password' && (
            <form onSubmit={handlePhonePasswordSubmit} className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-700">
                  {isRegisterMode ? 'Create Phone Account' : 'Sign In with Password'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setIsRegisterMode((v) => !v);
                    resetMessages();
                  }}
                  className="text-[#0c831f] font-bold underline cursor-pointer"
                >
                  {isRegisterMode ? 'Already registered? Sign In' : 'New here? Register'}
                </button>
              </div>
              {isRegisterMode && (
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Full Name"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                  required
                />
              )}
              <input
                type="tel"
                inputMode="numeric"
                maxLength={10}
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                placeholder="10-digit mobile number"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                required
              />
              {isRegisterMode && (
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email (optional)"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                />
              )}
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 6 characters)"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                required
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 transition-colors"
              >
                {loading
                  ? 'Signing in…'
                  : isRegisterMode
                    ? 'Create Account & Sign In'
                    : 'Sign In'}
              </button>
            </form>
          )}

          {tab === 'email_otp' && (
            <form onSubmit={handleVerifyEmailOtp} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-[#64748b] uppercase mb-1">
                  Customer Email
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                  required
                />
              </div>

              {!otpSent ? (
                <button
                  type="button"
                  onClick={handleSendEmailOtp}
                  disabled={loading}
                  className="w-full py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 transition-colors"
                >
                  {loading ? 'Sending Email Code…' : 'Send Email OTP'}
                </button>
              ) : (
                <>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit email OTP"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm font-mono tracking-widest text-[#0f172a]"
                    required
                  />
                  {needsName && (
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Full Name"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-[#e2e8f0] text-sm text-[#0f172a]"
                      required
                    />
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleSendEmailOtp}
                      disabled={loading}
                      className="px-3.5 py-3 rounded-xl border border-[#e2e8f0] text-xs font-bold text-slate-700 hover:bg-[#f8fafc] cursor-pointer"
                    >
                      Resend
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 py-3 rounded-xl bg-[#0c831f] hover:bg-[#096a18] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 transition-colors"
                    >
                      {loading ? 'Verifying…' : 'Verify Email & Continue'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
