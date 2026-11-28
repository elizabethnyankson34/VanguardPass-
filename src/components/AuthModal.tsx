import React, { useEffect, useState } from 'react';
import { X, Lock, Mail, User, AlertCircle, CheckCircle2, Info, KeyRound, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface AuthModalProps {
  isOpen: boolean;
  initialMode?: 'login' | 'otp' | 'register' | 'reset';
  onClose: () => void;
}

export function AuthModal({ isOpen, initialMode = 'login', onClose }: AuthModalProps) {
  const { signIn, signUp, sendEmailOtp, verifyEmailOtp, sendPasswordReset, supabaseReady } = useAuth();
  const [mode, setMode] = useState<'login' | 'otp' | 'register' | 'reset'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [signupNeedsOtp, setSignupNeedsOtp] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  if (!isOpen) return null;

  const switchMode = (nextMode: 'login' | 'otp' | 'register' | 'reset') => {
    setMode(nextMode);
    setError('');
    setSuccess('');
    setOtpCode('');
    setOtpSent(false);
    setSignupNeedsOtp(false);
  };

  const handleSendOtp = async () => {
    if (!supabaseReady) {
      setError('Connect your Supabase project URL and Anon Key in environment variables to enable live authentication.');
      return;
    }
    if (!email.trim()) {
      setError('Enter your email address first.');
      return;
    }
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await sendEmailOtp(email.trim(), fullName.trim() || undefined);
      if (res.error) {
        setError(res.error);
      } else {
        setOtpSent(true);
        setResendCooldown(60);
        setSuccess(`An OTP verification email has been sent to ${email.trim()}. Enter the 6-digit code below.`);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!supabaseReady) {
      setError('Connect your Supabase project URL and Anon Key in environment variables to enable live authentication.');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await signIn(email.trim(), password);
        if (res.error) {
          setError(res.error);
        } else {
          onClose();
        }
      } else if (mode === 'otp') {
        if (!otpSent) {
          const res = await sendEmailOtp(email.trim(), fullName.trim() || undefined);
          if (res.error) {
            setError(res.error);
          } else {
            setOtpSent(true);
            setResendCooldown(60);
            setSuccess(`An OTP verification email has been sent to ${email.trim()}. Enter the 6-digit code below.`);
          }
        } else {
          const cleanCode = otpCode.replace(/\D/g, '');
          if (cleanCode.length < 6) {
            setError('Enter the 6-digit OTP code from your email.');
            return;
          }
          const res = await verifyEmailOtp(email.trim(), cleanCode, 'email');
          if (res.error) {
            setError(res.error);
          } else {
            onClose();
          }
        }
      } else if (mode === 'register') {
        if (signupNeedsOtp) {
          const cleanCode = otpCode.replace(/\D/g, '');
          if (cleanCode.length < 6) {
            setError('Enter the 6-digit verification code sent to your email.');
            return;
          }
          const res = await verifyEmailOtp(email.trim(), cleanCode, 'signup');
          if (res.error) {
            setError(res.error);
          } else {
            onClose();
          }
          return;
        }

        if (password.length < 10) {
          setError('Password must be at least 10 characters for brute-force resistance.');
          return;
        }
        const res = await signUp(email.trim(), password, fullName.trim());
        if (res.error) {
          setError(res.error);
        } else if (res.emailVerificationSent) {
          setSignupNeedsOtp(true);
          setResendCooldown(60);
          setSuccess('Verification email sent. Click the link in your inbox or enter the 6-digit verification OTP code below.');
        } else {
          onClose();
        }
      } else {
        const res = await sendPasswordReset(email.trim());
        if (res.error) {
          setError(res.error);
        } else {
          setSuccess('If an account matches this email, a secure password reset link has been sent.');
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
      <div className="relative w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 shadow-lg">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close modal"
          className="absolute right-4 top-4 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>

        <h2 className="text-xl font-semibold text-slate-900">
          {mode === 'login' && 'Sign in to VanguardPass'}
          {mode === 'otp' && 'Sign in with Email OTP'}
          {mode === 'register' && 'Create a Verified Account'}
          {mode === 'reset' && 'Reset Your Password'}
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          {mode === 'login' && 'Protected by Supabase Auth & TOTP Two-Factor Authentication.'}
          {mode === 'otp' && 'Receive a one-time 6-digit verification code directly in your email inbox.'}
          {mode === 'register' && 'Email verification and individual salt hashing via Supabase Auth.'}
          {mode === 'reset' && 'We will dispatch a time-limited verification link to your email.'}
        </p>

        {/* Auth Mode Switcher */}
        <div className="mt-4 grid grid-cols-3 rounded-lg border border-slate-200 bg-slate-100 p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={`rounded-md py-1.5 transition-colors cursor-pointer ${
              mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Login
          </button>
          <button
            type="button"
            onClick={() => switchMode('otp')}
            className={`rounded-md py-1.5 transition-colors cursor-pointer ${
              mode === 'otp' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Email OTP
          </button>
          <button
            type="button"
            onClick={() => switchMode('register')}
            className={`rounded-md py-1.5 transition-colors cursor-pointer ${
              mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Create
          </button>
        </div>

        {!supabaseReady && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            <Info className="h-4 w-4 mt-0.5 shrink-0" />
            <div>
              <strong>Supabase Not Connected Yet:</strong> Add <code className="font-mono">VITE_SUPABASE_URL</code>,{' '}
              <code className="font-mono">VITE_SUPABASE_ANON_KEY</code>, and{' '}
              <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code> in Secrets / <code className="font-mono">.env</code>.
            </div>
          </div>
        )}

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {mode === 'register' && !signupNeedsOtp && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Full Name</label>
              <div className="relative">
                <User className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ada Lovelace"
                  required
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Email Address</label>
            <div className="relative">
              <Mail className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@organization.com"
                autoComplete="email"
                disabled={(mode === 'otp' && otpSent) || (mode === 'register' && signupNeedsOtp)}
                required
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-500 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
              />
            </div>
          </div>

          {(mode === 'login' || (mode === 'register' && !signupNeedsOtp)) && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Password</label>
              <div className="relative">
                <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'Minimum 10 characters' : '••••••••••••'}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  required
                  minLength={mode === 'register' ? 10 : 6}
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm text-slate-900 tracking-widest focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                />
              </div>
            </div>
          )}

          {((mode === 'otp' && otpSent) || (mode === 'register' && signupNeedsOtp)) && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-sm font-medium text-slate-700">6-Digit Email OTP Code</label>
                {mode === 'otp' && (
                  <button
                    type="button"
                    disabled={resendCooldown > 0 || loading}
                    onClick={() => void handleSendOtp()}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 disabled:text-slate-400 cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend OTP'}
                  </button>
                )}
              </div>
              <div className="relative">
                <KeyRound className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="123456"
                  required
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 font-mono text-base tracking-[0.25em] text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                />
              </div>
              {mode === 'otp' && (
                <button
                  type="button"
                  onClick={() => {
                    setOtpSent(false);
                    setOtpCode('');
                    setError('');
                    setSuccess('');
                  }}
                  className="mt-1.5 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Use a different email address
                </button>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {loading
              ? 'Processing...'
              : mode === 'login'
              ? 'Sign In'
              : mode === 'otp'
              ? otpSent
                ? 'Verify OTP & Sign In'
                : 'Send OTP Code'
              : mode === 'register'
              ? signupNeedsOtp
                ? 'Verify Email OTP'
                : 'Create Account'
              : 'Send Reset Link'}
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
          {mode !== 'reset' ? (
            <>
              <button
                type="button"
                onClick={() => switchMode(mode === 'otp' ? 'login' : 'otp')}
                className="hover:text-blue-700 font-medium cursor-pointer"
              >
                {mode === 'otp' ? 'Use password instead' : 'Sign in with Email OTP'}
              </button>
              <button
                type="button"
                onClick={() => switchMode('reset')}
                className="hover:text-blue-700 font-medium cursor-pointer"
              >
                Forgot password?
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => switchMode('login')}
              className="hover:text-blue-700 font-medium cursor-pointer"
            >
              Back to Sign In
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

