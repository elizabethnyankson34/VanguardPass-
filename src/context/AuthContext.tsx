import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Factor, Session, User } from '@supabase/supabase-js';
import {
  getSupabase,
  hydrateRuntimeSupabaseConfig,
  isSupabaseConfigured,
  safeJsonResponse,
} from '../lib/supabaseClient';
import type { RoleName, UserProfile } from '../types/domain';

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  profile: UserProfile | null;
  role: RoleName;
  aal: 'aal1' | 'aal2';
  mfaFactors: Factor[];
  requiresMfaChallenge: boolean;
  loading: boolean;
  supabaseReady: boolean;
  signIn: (email: string, password: string) => Promise<{ error?: string; requiresMfa?: boolean }>;
  signUp: (email: string, password: string, fullName: string) => Promise<{ error?: string; emailVerificationSent?: boolean }>;
  sendEmailOtp: (email: string, fullName?: string) => Promise<{ error?: string }>;
  verifyEmailOtp: (
    email: string,
    token: string,
    type?: 'email' | 'signup'
  ) => Promise<{ error?: string; requiresMfa?: boolean }>;
  signOut: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<{ error?: string }>;
  refreshAuthState: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isNetworkFetchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = msg.toLowerCase();
  return (
    lower.includes('failed to fetch') ||
    lower.includes('fetch') && lower.includes('network') ||
    lower.includes('load failed') ||
    lower.includes('networkerror')
  );
}

function normalizeAuthErrorMessage(msg: string | undefined, fallback: string): string {
  if (!msg) return fallback;
  if (isNetworkFetchError(msg)) {
    return 'Unable to reach the authentication server. Verify VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are configured and redeploy.';
  }
  return msg;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [role, setRole] = useState<RoleName>('user');
  const [aal, setAal] = useState<'aal1' | 'aal2'>('aal1');
  const [mfaFactors, setMfaFactors] = useState<Factor[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [supabaseReady, setSupabaseReady] = useState<boolean>(isSupabaseConfigured);

  const ensureClient = useCallback(async () => {
    let client = getSupabase();
    if (!client) {
      const ok = await hydrateRuntimeSupabaseConfig();
      if (ok) {
        setSupabaseReady(true);
        client = getSupabase();
      }
    }
    return client;
  }, []);

  const logAuthActivity = useCallback(
    async (payload: {
      email: string;
      outcome: string;
      authMethod?: string;
      aalLevel?: string;
      failureReason?: string;
      accessToken?: string;
    }) => {
      try {
        await fetch('/api/auth/log-activity', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(payload.accessToken ? { Authorization: `Bearer ${payload.accessToken}` } : {}),
          },
          body: JSON.stringify(payload),
        });
      } catch {
        // Non-blocking audit telemetry
      }
    },
    []
  );

  const loadUserDetails = useCallback(async (activeSession: Session | null) => {
    const client = getSupabase();
    if (!client || !activeSession?.user) {
      setProfile(null);
      setRole('user');
      setAal('aal1');
      setMfaFactors([]);
      return;
    }

    const currentUser = activeSession.user;

    const [{ data: aalData }, { data: factorsData }, { data: profileData }, { data: roleData }] =
      await Promise.all([
        client.auth.mfa.getAuthenticatorAssuranceLevel(),
        client.auth.mfa.listFactors(),
        client.from('profiles').select('*').eq('id', currentUser.id).maybeSingle(),
        client
          .from('user_roles')
          .select('roles(name, hierarchy_level)')
          .eq('user_id', currentUser.id),
      ]);

    const currentAal = aalData?.currentLevel === 'aal2' ? 'aal2' : 'aal1';
    setAal(currentAal);
    setMfaFactors(factorsData?.totp || []);

    if (profileData) {
      setProfile(profileData as UserProfile);
    }

    let resolvedRole: RoleName = 'user';
    let highest = 0;
    if (Array.isArray(roleData)) {
      for (const row of roleData) {
        const r = row.roles as unknown as { name?: string; hierarchy_level?: number } | null;
        if (r?.name && (r.hierarchy_level ?? 0) > highest) {
          highest = r.hierarchy_level ?? 0;
          resolvedRole = r.name as RoleName;
        }
      }
    }
    setRole(resolvedRole);
  }, []);

  const refreshAuthState = useCallback(async () => {
    const client = await ensureClient();
    if (!client) {
      setLoading(false);
      return;
    }
    const { data } = await client.auth.getSession();
    setSession(data.session);
    setUser(data.session?.user ?? null);
    await loadUserDetails(data.session);
    setLoading(false);
  }, [ensureClient, loadUserDetails]);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    (async () => {
      const client = await ensureClient();
      if (!active) return;

      if (!client) {
        setLoading(false);
        return;
      }

      setSupabaseReady(true);
      await refreshAuthState();

      const { data: subscription } = client.auth.onAuthStateChange((_event, nextSession) => {
        setSession(nextSession);
        setUser(nextSession?.user ?? null);
        void loadUserDetails(nextSession);
      });
      unsubscribe = () => subscription.subscription.unsubscribe();
    })();

    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, [ensureClient, loadUserDetails, refreshAuthState]);

  const hasVerifiedTotp = mfaFactors.some((f) => f.status === 'verified');
  const requiresMfaChallenge = Boolean(user && hasVerifiedTotp && aal !== 'aal2');

  const finalizeSessionAuth = async (
    email: string,
    activeSession: Session,
    authMethod: 'password' | 'email_otp'
  ) => {
    const client = getSupabase();
    let needsMfa = false;
    let currentLevel = 'aal1';

    if (client) {
      const { data: aalData } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
      needsMfa = Boolean(aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2');
      currentLevel = aalData?.currentLevel || 'aal1';
    }

    await logAuthActivity({
      email,
      outcome: needsMfa ? 'mfa_challenge' : 'success',
      authMethod,
      aalLevel: currentLevel,
      accessToken: activeSession.access_token,
    });

    setSession(activeSession);
    setUser(activeSession.user);
    await loadUserDetails(activeSession);
    return { requiresMfa: needsMfa };
  };

  const signIn = async (email: string, password: string) => {
    const client = await ensureClient();

    if (client) {
      try {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (!error && data.session) {
          return finalizeSessionAuth(email, data.session, 'password');
        }
        if (error && !isNetworkFetchError(error.message)) {
          await logAuthActivity({
            email,
            outcome: 'failed',
            authMethod: 'password',
            failureReason: error.message,
          });
          return { error: error.message };
        }
      } catch (err) {
        if (!isNetworkFetchError(err)) {
          return { error: err instanceof Error ? err.message : 'Sign in failed' };
        }
      }
    }

    // Same-origin server auth fallback
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const parsed = await safeJsonResponse<{ session?: Session; error?: string; message?: string }>(res);
      if (parsed.isHtml) {
        return {
          error:
            'Authentication API route returned HTML instead of JSON. Ensure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set in Vercel and redeploy.',
        };
      }
      const payload = parsed.data || {};
      if (!parsed.ok || !payload.session) {
        const msg = normalizeAuthErrorMessage(payload.error || payload.message, 'Sign in failed');
        await logAuthActivity({ email, outcome: 'failed', authMethod: 'password', failureReason: msg });
        return { error: msg };
      }

      if (client) {
        await client.auth.setSession({
          access_token: payload.session.access_token,
          refresh_token: payload.session.refresh_token,
        });
      }
      return finalizeSessionAuth(email, payload.session, 'password');
    } catch (err) {
      return {
        error: normalizeAuthErrorMessage(
          err instanceof Error ? err.message : undefined,
          'Unable to reach authentication service.'
        ),
      };
    }
  };

  const signUp = async (email: string, password: string, fullName: string) => {
    const client = await ensureClient();

    if (client) {
      try {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName },
            emailRedirectTo: window.location.origin,
          },
        });
        if (!error) {
          return { emailVerificationSent: !data.session };
        }
        if (!isNetworkFetchError(error.message)) {
          return { error: error.message };
        }
      } catch (err) {
        if (!isNetworkFetchError(err)) {
          return { error: err instanceof Error ? err.message : 'Registration failed' };
        }
      }
    }

    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, fullName, redirectTo: window.location.origin }),
      });
      const parsed = await safeJsonResponse<{
        session?: Session | null;
        emailVerificationSent?: boolean;
        error?: string;
        message?: string;
      }>(res);
      if (parsed.isHtml) {
        return {
          error:
            'Registration API route returned HTML instead of JSON. Ensure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set in Vercel and redeploy.',
        };
      }
      const payload = parsed.data || {};
      if (!parsed.ok) {
        return {
          error: normalizeAuthErrorMessage(payload.error || payload.message, 'Registration failed'),
        };
      }
      if (payload.session && client) {
        await client.auth.setSession({
          access_token: payload.session.access_token,
          refresh_token: payload.session.refresh_token,
        });
      }
      return { emailVerificationSent: payload.emailVerificationSent ?? !payload.session };
    } catch (err) {
      return {
        error: normalizeAuthErrorMessage(
          err instanceof Error ? err.message : undefined,
          'Unable to complete registration.'
        ),
      };
    }
  };

  const sendEmailOtp = async (email: string, fullName?: string) => {
    const client = await ensureClient();

    if (client) {
      try {
        const { error } = await client.auth.signInWithOtp({
          email,
          options: {
            shouldCreateUser: true,
            emailRedirectTo: window.location.origin,
            ...(fullName ? { data: { full_name: fullName } } : {}),
          },
        });
        if (!error) return {};
        if (!isNetworkFetchError(error.message)) {
          return { error: error.message };
        }
      } catch (err) {
        if (!isNetworkFetchError(err)) {
          return { error: err instanceof Error ? err.message : 'Unable to send OTP' };
        }
      }
    }

    try {
      const res = await fetch('/api/auth/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, fullName, redirectTo: window.location.origin }),
      });
      const parsed = await safeJsonResponse<{ error?: string; message?: string }>(res);
      if (parsed.isHtml) {
        return { error: 'OTP API route returned HTML instead of JSON. Check Vercel api/index.ts deployment.' };
      }
      const payload = parsed.data || {};
      if (!parsed.ok) {
        return {
          error: normalizeAuthErrorMessage(payload.error || payload.message, 'Failed to send OTP'),
        };
      }
      return {};
    } catch (err) {
      return {
        error: normalizeAuthErrorMessage(
          err instanceof Error ? err.message : undefined,
          'Failed to send OTP'
        ),
      };
    }
  };

  const verifyEmailOtp = async (
    email: string,
    token: string,
    type: 'email' | 'signup' = 'email'
  ) => {
    const client = await ensureClient();
    const cleanToken = token.replace(/\s+/g, '');

    if (client) {
      try {
        const { data, error } = await client.auth.verifyOtp({
          email,
          token: cleanToken,
          type,
        });
        if (!error && data.session) {
          return finalizeSessionAuth(email, data.session, 'email_otp');
        }
        if (error && !isNetworkFetchError(error.message)) {
          await logAuthActivity({
            email,
            outcome: 'failed',
            authMethod: 'email_otp',
            failureReason: error.message,
          });
          return { error: error.message };
        }
      } catch (err) {
        if (!isNetworkFetchError(err)) {
          return { error: err instanceof Error ? err.message : 'OTP verification failed' };
        }
      }
    }

    try {
      const res = await fetch('/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, token: cleanToken, type }),
      });
      const parsed = await safeJsonResponse<{ session?: Session; error?: string; message?: string }>(res);
      if (parsed.isHtml) {
        return { error: 'OTP verification API returned HTML instead of JSON. Check Vercel deployment.' };
      }
      const payload = parsed.data || {};
      if (!parsed.ok || !payload.session) {
        const msg = normalizeAuthErrorMessage(
          payload.error || payload.message,
          'Invalid or expired OTP code.'
        );
        await logAuthActivity({ email, outcome: 'failed', authMethod: 'email_otp', failureReason: msg });
        return { error: msg };
      }

      if (client) {
        await client.auth.setSession({
          access_token: payload.session.access_token,
          refresh_token: payload.session.refresh_token,
        });
      }
      return finalizeSessionAuth(email, payload.session, 'email_otp');
    } catch (err) {
      return {
        error: normalizeAuthErrorMessage(
          err instanceof Error ? err.message : undefined,
          'Invalid or expired OTP code.'
        ),
      };
    }
  };

  const signOut = async () => {
    const client = getSupabase();
    if (!client) return;
    if (user?.email && session?.access_token) {
      await logAuthActivity({
        email: user.email,
        outcome: 'logout',
        authMethod: 'session',
        aalLevel: aal,
        accessToken: session.access_token,
      });
    }
    await client.auth.signOut();
    setUser(null);
    setSession(null);
    setProfile(null);
    setRole('user');
    setAal('aal1');
    setMfaFactors([]);
  };

  const sendPasswordReset = async (email: string) => {
    const client = await ensureClient();

    if (client) {
      try {
        const { error } = await client.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}`,
        });
        if (!error) return {};
        if (!isNetworkFetchError(error.message)) {
          return { error: error.message };
        }
      } catch (err) {
        if (!isNetworkFetchError(err)) {
          return { error: err instanceof Error ? err.message : 'Password reset failed' };
        }
      }
    }

    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, redirectTo: window.location.origin }),
      });
      const parsed = await safeJsonResponse<{ error?: string; message?: string }>(res);
      if (parsed.isHtml) {
        return { error: 'Password reset API returned HTML instead of JSON. Check Vercel deployment.' };
      }
      const payload = parsed.data || {};
      if (!parsed.ok) {
        return {
          error: normalizeAuthErrorMessage(payload.error || payload.message, 'Password reset failed'),
        };
      }
      return {};
    } catch (err) {
      return {
        error: normalizeAuthErrorMessage(
          err instanceof Error ? err.message : undefined,
          'Password reset failed'
        ),
      };
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        role,
        aal,
        mfaFactors,
        requiresMfaChallenge,
        loading,
        supabaseReady,
        signIn,
        signUp,
        sendEmailOtp,
        verifyEmailOtp,
        signOut,
        sendPasswordReset,
        refreshAuthState,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
