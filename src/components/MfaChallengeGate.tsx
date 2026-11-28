import React, { useState } from 'react';
import { ShieldCheck, KeyRound, AlertTriangle, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabaseClient';

export function MfaChallengeGate() {
  const { user, session, mfaFactors, refreshAuthState, signOut } = useAuth();
  const [code, setCode] = useState('');
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const verifiedFactor = mfaFactors.find((f) => f.status === 'verified');

  const handleTotpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !verifiedFactor || !session) return;
    setError('');
    setInfo('');

    const sanitized = code.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(sanitized)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }

    setSubmitting(true);
    try {
      // 1. Check server-side rate limit before verifying
      const rlRes = await fetch('/api/mfa/rate-limit-check', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
      });
      if (rlRes.status === 429) {
        const rlData = await rlRes.json();
        setError(rlData.message || 'Too many failed verification attempts. Try again later.');
        setSubmitting(false);
        return;
      }

      // 2. Create Supabase Auth MFA challenge & verify
      const { data: challengeData, error: challengeErr } = await supabase.auth.mfa.challenge({
        factorId: verifiedFactor.id,
      });

      if (challengeErr || !challengeData) {
        setError(challengeErr?.message || 'Failed to initiate MFA challenge.');
        setSubmitting(false);
        return;
      }

      const { error: verifyErr } = await supabase.auth.mfa.verify({
        factorId: verifiedFactor.id,
        challengeId: challengeData.id,
        code: sanitized,
      });

      if (verifyErr) {
        const recRes = await fetch('/api/mfa/record-attempt', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ success: false, reason: verifyErr.message }),
        });
        const recData = await recRes.json();
        if (recRes.status === 429) {
          setError('Account temporarily rate-limited after 5 failed OTP attempts.');
        } else {
          setError(`Invalid verification code. ${recData.remainingAttempts ?? ''} attempts remaining.`);
        }
        setSubmitting(false);
        return;
      }

      // 3. Record verified AAL2 attempt and refresh session
      await fetch('/api/mfa/record-attempt', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ success: true }),
      });

      await refreshAuthState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecoveryVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    setError('');
    setInfo('');
    setSubmitting(true);

    try {
      const res = await fetch('/api/mfa/recovery-codes/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ code: recoveryCode }),
      });
      const data = await res.json();
      if (!res.ok || !data.verified) {
        setError(data.message || 'Recovery code rejected.');
      } else {
        setInfo(
          'Recovery code verified and consumed. For full AAL2 session upgrade with Supabase Auth, please verify your backup authenticator or contact support to reset your TOTP factor after re-verifying identity.'
        );
      }
    } catch {
      setError('Failed to verify recovery code.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-700 border border-blue-100">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Two-Factor Verification</h1>
            <p className="text-xs text-slate-500">Signed in as {user?.email}</p>
          </div>
        </div>

        <p className="text-sm text-slate-600 mb-6 leading-relaxed">
          Your account has mandatory Two-Factor Authentication enabled. Enter the 6-digit time-based code from Google Authenticator, Microsoft Authenticator, or Authy to unlock protected access.
        </p>

        {error && (
          <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {info && (
          <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            {info}
          </div>
        )}

        {!recoveryMode ? (
          <form onSubmit={handleTotpSubmit} className="space-y-4">
            <div>
              <label htmlFor="mfa-totp-code" className="block text-sm font-medium text-slate-700 mb-1.5">
                6-Digit Authenticator Code
              </label>
              <input
                id="mfa-totp-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-center font-mono text-xl tracking-[0.35em] text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                required
              />
            </div>

            <button
              type="submit"
              disabled={submitting || code.length !== 6}
              className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting ? 'Verifying Code...' : 'Verify & Unlock Session'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRecoveryVerify} className="space-y-4">
            <div>
              <label htmlFor="mfa-recovery-code" className="block text-sm font-medium text-slate-700 mb-1.5">
                Single-Use Recovery Code
              </label>
              <input
                id="mfa-recovery-code"
                type="text"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                placeholder="XXXXX-XXXXX"
                className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-center font-mono text-base tracking-widest text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                required
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !recoveryCode.trim()}
              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting ? 'Validating...' : 'Validate Recovery Code'}
            </button>
          </form>
        )}

        <div className="mt-6 pt-5 border-t border-slate-200 flex items-center justify-between text-xs">
          <button
            type="button"
            onClick={() => {
              setRecoveryMode((prev) => !prev);
              setError('');
              setInfo('');
            }}
            className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900 font-medium cursor-pointer"
          >
            <KeyRound className="h-3.5 w-3.5" />
            {recoveryMode ? 'Use Authenticator App' : 'Verify Single-Use Recovery Code'}
          </button>

          <button
            type="button"
            onClick={() => void signOut()}
            className="inline-flex items-center gap-1 text-red-600 hover:text-red-700 font-medium cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}
