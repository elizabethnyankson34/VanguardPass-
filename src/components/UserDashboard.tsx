import React, { useCallback, useEffect, useState } from 'react';
import {
  Ticket,
  ShieldCheck,
  User as UserIcon,
  History,
  KeyRound,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Copy,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabaseClient';
import type { BookingRecord, LoginActivityRecord } from '../types/domain';
import { QrCodeCanvas } from './QrCodeCanvas';

type UserTab = 'bookings' | 'security' | 'activity' | 'profile';

export function UserDashboard() {
  const { user, session, profile, aal, mfaFactors, refreshAuthState } = useAuth();
  const [tab, setTab] = useState<UserTab>('bookings');
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loginHistory, setLoginHistory] = useState<LoginActivityRecord[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [expandedBookingId, setExpandedBookingId] = useState<string | null>(null);

  // Profile form state
  const [fullName, setFullName] = useState(profile?.full_name || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [organization, setOrganization] = useState(profile?.organization || '');
  const [profileMsg, setProfileMsg] = useState('');

  // 2FA Enrollment state
  const [enrollData, setEnrollData] = useState<{
    factorId: string;
    totpUri: string;
    secret: string;
  } | null>(null);
  const [verifyOtp, setVerifyOtp] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [mfaError, setMfaError] = useState('');
  const [mfaSuccess, setMfaSuccess] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);

  // Removal reauth
  const [unenrollOtp, setUnenrollOtp] = useState('');
  const [showUnenrollPrompt, setShowUnenrollPrompt] = useState(false);

  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name || '');
      setPhone(profile.phone || '');
      setOrganization(profile.organization || '');
    }
  }, [profile]);

  const loadUserWorkspace = useCallback(async () => {
    if (!supabase || !user) {
      setLoadingData(false);
      return;
    }
    setLoadingData(true);
    const [bRes, lRes] = await Promise.all([
      supabase
        .from('bookings')
        .select('*, events(id, title, starts_at, venue_name, city, banner_url), booking_items(*, ticket_types(name)), tickets(*, ticket_types(name, price_cents))')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false }),
      supabase
        .from('login_activity')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(25),
    ]);

    setBookings((bRes.data as unknown as BookingRecord[]) || []);
    setLoginHistory((lRes.data as unknown as LoginActivityRecord[]) || []);
    setLoadingData(false);
  }, [user]);

  useEffect(() => {
    void loadUserWorkspace();
  }, [loadUserWorkspace]);

  const handleCancelBooking = async (bookingId: string) => {
    if (!supabase) return;
    const { error } = await supabase.rpc('cancel_secure_booking', {
      p_booking_id: bookingId,
      p_reason: 'Cancelled by attendee from User Dashboard',
    });
    if (!error) {
      await loadUserWorkspace();
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !user) return;
    setProfileMsg('');
    const { error } = await supabase
      .from('profiles')
      .update({
        full_name: fullName.trim(),
        phone: phone.trim(),
        organization: organization.trim(),
      })
      .eq('id', user.id);

    if (error) {
      setProfileMsg(`Error: ${error.message}`);
    } else {
      setProfileMsg('Personal profile updated.');
      await refreshAuthState();
    }
  };

  const verifiedFactor = mfaFactors.find((f) => f.status === 'verified');

  const startTotpEnrollment = async () => {
    if (!supabase) return;
    setMfaError('');
    setMfaSuccess('');
    setMfaBusy(true);
    try {
      // Remove stale unverified factors first
      for (const f of mfaFactors.filter((x) => x.status !== 'verified')) {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }

      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `VanguardPass Authenticator (${new Date().toLocaleDateString()})`,
      });

      if (error || !data) {
        setMfaError(error?.message || 'Unable to start 2FA enrollment.');
        return;
      }

      setEnrollData({
        factorId: data.id,
        totpUri: data.totp.uri,
        secret: data.totp.secret,
      });
    } finally {
      setMfaBusy(false);
    }
  };

  const confirmTotpEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !enrollData || !session) return;
    setMfaError('');
    setMfaBusy(true);

    try {
      const { data: challengeData, error: chErr } = await supabase.auth.mfa.challenge({
        factorId: enrollData.factorId,
      });
      if (chErr || !challengeData) {
        setMfaError(chErr?.message || 'Challenge failed.');
        return;
      }

      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId: enrollData.factorId,
        challengeId: challengeData.id,
        code: verifyOtp.replace(/\s+/g, ''),
      });
      if (verErr) {
        setMfaError(`Verification failed: ${verErr.message}`);
        return;
      }

      const { data: refreshedSession } = await supabase.auth.getSession();
      const activeToken = refreshedSession.session?.access_token || session.access_token;

      await fetch('/api/mfa/sync-status', {
        method: 'POST',
        headers: { Authorization: `Bearer ${activeToken}` },
      });

      const rcRes = await fetch('/api/mfa/recovery-codes/generate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${activeToken}` },
      });
      if (rcRes.ok) {
        const rcData = await rcRes.json();
        setRecoveryCodes(rcData.codes || []);
      }

      setEnrollData(null);
      setVerifyOtp('');
      setMfaSuccess('Two-Factor Authentication is now active (AAL2). Save your recovery codes below.');
      await refreshAuthState();
    } finally {
      setMfaBusy(false);
    }
  };

  const generateNewRecoveryCodes = async () => {
    if (!session) return;
    setMfaBusy(true);
    setMfaError('');
    try {
      const res = await fetch('/api/mfa/recovery-codes/generate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setMfaError(data.message || 'Requires verified AAL2 session.');
      } else {
        setRecoveryCodes(data.codes || []);
        setMfaSuccess('Generated 8 fresh single-use recovery codes. Previous codes are invalidated.');
      }
    } finally {
      setMfaBusy(false);
    }
  };

  const handleUnenrollMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !verifiedFactor || !session) return;
    setMfaError('');
    setMfaBusy(true);

    try {
      // Require fresh 6-digit TOTP reauthentication before removing MFA
      const { data: chData, error: chErr } = await supabase.auth.mfa.challenge({
        factorId: verifiedFactor.id,
      });
      if (chErr || !chData) {
        setMfaError(chErr?.message || 'Reauthentication failed.');
        return;
      }

      const { error: verErr } = await supabase.auth.mfa.verify({
        factorId: verifiedFactor.id,
        challengeId: chData.id,
        code: unenrollOtp.replace(/\s+/g, ''),
      });
      if (verErr) {
        setMfaError('Invalid authenticator code. Reauthentication required to disable 2FA.');
        return;
      }

      const { error: unenrollErr } = await supabase.auth.mfa.unenroll({
        factorId: verifiedFactor.id,
      });
      if (unenrollErr) {
        setMfaError(unenrollErr.message);
        return;
      }

      const { data: refreshed } = await supabase.auth.getSession();
      await fetch('/api/mfa/sync-status', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${refreshed.session?.access_token || session.access_token}`,
        },
      });

      setShowUnenrollPrompt(false);
      setUnenrollOtp('');
      setRecoveryCodes([]);
      setMfaSuccess('Two-Factor Authentication has been removed from your account.');
      await refreshAuthState();
    } finally {
      setMfaBusy(false);
    }
  };

  const navItems: Array<{ id: UserTab; label: string; icon: React.ReactNode }> = [
    { id: 'bookings', label: 'My Tickets & Bookings', icon: <Ticket className="h-4 w-4" /> },
    { id: 'security', label: '2FA & Security', icon: <ShieldCheck className="h-4 w-4" /> },
    { id: 'activity', label: 'Login Activity', icon: <History className="h-4 w-4" /> },
    { id: 'profile', label: 'Personal Profile', icon: <UserIcon className="h-4 w-4" /> },
  ];

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Account Workspace</h1>
          <p className="mt-1 text-sm text-slate-500">
            {profile?.full_name || user?.email} · Assurance Level:{' '}
            <span className="font-mono font-medium text-slate-800 uppercase">{aal}</span>
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 p-1 bg-slate-100 rounded-lg">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                tab === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Bookings & QR Passes */}
      {tab === 'bookings' && (
        <div className="mt-8 space-y-6">
          {loadingData ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
              Loading your reservations...
            </div>
          ) : bookings.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
              <p className="text-base font-medium text-slate-900">No ticket bookings yet</p>
              <p className="mt-1 text-sm text-slate-500">
                Browse the event catalog to reserve seats and generate digital QR entry passes.
              </p>
            </div>
          ) : (
            bookings.map((booking) => {
              const isExpanded = expandedBookingId === booking.id;
              return (
                <div key={booking.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span className="font-mono font-semibold text-slate-800">
                          {booking.booking_reference}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            booking.status === 'confirmed'
                              ? 'text-emerald-700 font-medium'
                              : 'text-red-600 font-medium'
                          }
                        >
                          {booking.status === 'confirmed' ? 'Confirmed' : 'Cancelled'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {new Date(booking.created_at).toLocaleDateString()}
                        </span>
                      </div>
                      <h3 className="mt-1 text-lg font-semibold text-slate-900">
                        {booking.events?.title || 'Event'}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {booking.events?.venue_name} · {booking.tickets?.length || 0} QR passes ·{' '}
                        <span className="font-mono font-medium text-slate-800 tabular-nums">
                          ${(booking.total_amount_cents / 100).toFixed(2)}
                        </span>
                      </p>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        onClick={() => setExpandedBookingId(isExpanded ? null : booking.id)}
                        className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                      >
                        {isExpanded ? 'Hide QR Tickets' : 'View QR Tickets'}
                      </button>
                      {booking.status === 'confirmed' && (
                        <button
                          type="button"
                          onClick={() => void handleCancelBooking(booking.id)}
                          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-100 cursor-pointer whitespace-nowrap"
                        >
                          Cancel Booking
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-slate-200 bg-slate-50 p-6">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                        {(booking.tickets || []).map((t) => (
                          <div key={t.id} className="rounded-lg border border-slate-200 bg-white p-4 flex flex-col items-center text-center gap-3">
                            <div className="w-full flex items-center justify-between text-xs">
                              <span className="font-medium text-slate-700">{t.ticket_types?.name || 'Pass'}</span>
                              <span className="font-mono uppercase text-slate-500">{t.status}</span>
                            </div>
                            <QrCodeCanvas
                              value={t.qr_payload}
                              size={150}
                              label={`Ticket ${t.ticket_number}`}
                              allowDownload={t.status === 'valid'}
                              downloadFilename={`${t.ticket_number}.png`}
                            />
                            <p className="font-mono text-xs text-slate-800 tabular-nums">{t.ticket_number}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* 2FA & Security Settings */}
      {tab === 'security' && (
        <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Authenticator App (TOTP 2FA)
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Compatible with Google Authenticator, Microsoft Authenticator, Authy, and 1Password.
                </p>
              </div>
              <span
                className={`text-xs font-medium px-2.5 py-1 rounded-md border ${
                  verifiedFactor
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                {verifiedFactor ? '2FA Active (AAL2)' : '2FA Not Enrolled'}
              </span>
            </div>

            {mfaError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{mfaError}</span>
              </div>
            )}

            {mfaSuccess && (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{mfaSuccess}</span>
              </div>
            )}

            {!verifiedFactor && !enrollData && (
              <div className="space-y-4">
                <p className="text-sm text-slate-600 leading-relaxed">
                  Protect your bookings, QR tickets, and personal settings with time-based one-time passwords (RFC 6238).
                </p>
                <button
                  type="button"
                  onClick={() => void startTotpEnrollment()}
                  disabled={mfaBusy}
                  className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                >
                  {mfaBusy ? 'Generating Secret...' : 'Enable Two-Factor Authentication'}
                </button>
              </div>
            )}

            {enrollData && (
              <div className="space-y-5">
                <div className="flex flex-col sm:flex-row items-center gap-6 rounded-lg border border-slate-200 bg-slate-50 p-5">
                  <QrCodeCanvas value={enrollData.totpUri} size={172} label="TOTP Enrollment QR Code" />
                  <div className="space-y-2 text-xs">
                    <p className="font-semibold text-slate-900">1. Scan QR Code in Authenticator App</p>
                    <p className="text-slate-600">
                      Or enter the Base32 secret manually:
                    </p>
                    <div className="flex items-center gap-2 rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 break-all">
                      <span>{enrollData.secret}</span>
                      <button
                        type="button"
                        onClick={() => void navigator.clipboard?.writeText(enrollData.secret)}
                        title="Copy secret"
                        className="text-slate-500 hover:text-slate-900 cursor-pointer shrink-0"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                <form onSubmit={confirmTotpEnrollment} className="space-y-3">
                  <label className="block text-xs font-medium text-slate-700">
                    2. Verify 6-Digit Code Before Activation
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={verifyOtp}
                      onChange={(e) => setVerifyOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="123456"
                      required
                      className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-center font-mono text-base tracking-widest text-slate-900"
                    />
                    <button
                      type="submit"
                      disabled={mfaBusy || verifyOtp.length !== 6}
                      className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                    >
                      Verify & Activate
                    </button>
                    <button
                      type="button"
                      onClick={() => setEnrollData(null)}
                      className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              </div>
            )}

            {verifiedFactor && (
              <div className="space-y-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 space-y-1">
                  <p>
                    <strong>Enrolled Factor:</strong> {verifiedFactor.friendly_name || 'Authenticator TOTP'}
                  </p>
                  <p className="font-mono text-slate-500">Factor ID: {verifiedFactor.id}</p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void generateNewRecoveryCodes()}
                    disabled={mfaBusy}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Generate New Recovery Codes
                  </button>

                  {!showUnenrollPrompt && (
                    <button
                      type="button"
                      onClick={() => setShowUnenrollPrompt(true)}
                      className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-700 hover:bg-red-100 cursor-pointer"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Remove 2FA
                    </button>
                  )}
                </div>

                {showUnenrollPrompt && (
                  <form onSubmit={handleUnenrollMfa} className="rounded-lg border border-red-200 bg-red-50/70 p-4 space-y-3">
                    <p className="text-xs font-medium text-red-800">
                      Reauthentication Required: Enter a current 6-digit TOTP code to remove 2FA.
                    </p>
                    <div className="flex items-center gap-3">
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={unenrollOtp}
                        onChange={(e) => setUnenrollOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="000000"
                        required
                        className="w-36 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-center font-mono text-sm tracking-widest"
                      />
                      <button
                        type="submit"
                        disabled={mfaBusy || unenrollOtp.length !== 6}
                        className="rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                      >
                        Confirm Removal
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowUnenrollPrompt(false)}
                        className="text-xs text-slate-600 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Recovery Codes Panel */}
          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="text-base font-semibold text-slate-900">Single-Use Recovery Codes</h3>
            <p className="mt-1 text-xs text-slate-500 leading-relaxed">
              Recovery codes are hashed with the server pepper via HMAC-SHA256 before storage. Plaintext codes are shown only immediately after generation.
            </p>

            {recoveryCodes.length > 0 ? (
              <div className="mt-4 grid grid-cols-2 gap-2">
                {recoveryCodes.map((rc) => (
                  <div
                    key={rc}
                    className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-center font-mono text-xs font-medium text-slate-900"
                  >
                    {rc}
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-5 rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
                {verifiedFactor
                  ? 'Click "Generate New Recovery Codes" to rotate and display a fresh set of 8 backup codes.'
                  : 'Enroll in TOTP 2FA to generate single-use recovery codes.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Login History */}
      {tab === 'activity' && (
        <div className="mt-8 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">Personal Authentication & Security Activity</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Timestamp</th>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                  <th className="px-4 py-3 font-medium">Method / Assurance</th>
                  <th className="px-4 py-3 font-medium">IP Address</th>
                  <th className="px-4 py-3 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {loginHistory.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No authentication activity logged yet.
                    </td>
                  </tr>
                ) : (
                  loginHistory.map((row) => (
                    <tr key={row.id}>
                      <td className="px-4 py-3 font-mono text-slate-600 tabular-nums">
                        {new Date(row.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">{row.outcome}</td>
                      <td className="px-4 py-3 font-mono text-slate-600">
                        {row.auth_method} · {row.aal_level}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-500">{row.ip_address || '-'}</td>
                      <td className="px-4 py-3 text-slate-500">{row.failure_reason || 'Verified session'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Personal Profile */}
      {tab === 'profile' && (
        <div className="mt-8 max-w-xl rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold text-slate-900 pb-4 border-b border-slate-200">
            Personal Profile
          </h2>
          {profileMsg && (
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
              {profileMsg}
            </div>
          )}
          <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email (Verified)</label>
              <input
                type="email"
                value={user?.email || ''}
                disabled
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Phone Number</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Organization</label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 cursor-pointer"
            >
              Save Profile Changes
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
