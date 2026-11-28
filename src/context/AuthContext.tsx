import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { Factor, Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient';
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

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [role, setRole] = useState<RoleName>('user');
  const [aal, setAal] = useState<'aal1' | 'aal2'>('aal1');
  const [mfaFactors, setMfaFactors] = useState<Factor[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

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
    if (!supabase || !activeSession?.user) {
      setProfile(null);
      setRole('user');
      setAal('aal1');
      setMfaFactors([]);
      return;
    }

    const currentUser = activeSession.user;

    const [{ data: aalData }, { data: factorsData }, { data: profileData }, { data: roleData }] =
      await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
        supabase.from('profiles').select('*').eq('id', currentUser.id).maybeSingle(),
        supabase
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
    if (!supabase) {
      setLoading(false);
      return;
    }
    const { data } = await supabase.auth.getSession();
    setSession(data.session);
    setUser(data.session?.user ?? null);
    await loadUserDetails(data.session);
    setLoading(false);
  }, [loadUserDetails]);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    void refreshAuthState();

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      void loadUserDetails(nextSession);
    });

    return () => {
      subscription.subscription.unsubscribe();
    };
  }, [loadUserDetails, refreshAuthState]);

  const hasVerifiedTotp = mfaFactors.some((f) => f.status === 'verified');
  const requiresMfaChallenge = Boolean(user && hasVerifiedTotp && aal !== 'aal2');

  const signIn = async (email: string, password: string) => {
    if (!supabase) {
      return { error: 'Supabase credentials are not configured in environment variables yet.' };
    }

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      await logAuthActivity({
        email,
        outcome: 'failed',
        authMethod: 'password',
        failureReason: error?.message || 'Invalid credentials',
      });
      return { error: error?.message || 'Sign in failed' };
    }

    const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const needsMfa =
      aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2';

    await logAuthActivity({
      email,
      outcome: needsMfa ? 'mfa_challenge' : 'success',
      authMethod: 'password',
      aalLevel: aalData?.currentLevel || 'aal1',
      accessToken: data.session.access_token,
    });

    await loadUserDetails(data.session);
    return { requiresMfa: needsMfa };
  };

  const signUp = async (email: string, password: string, fullName: string) => {
    if (!supabase) {
      return { error: 'Supabase credentials are not configured in environment variables yet.' };
    }

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: window.location.origin,
      },
    });

    if (error) {
      return { error: error.message };
    }

    const verificationNeeded = !data.session;
    return { emailVerificationSent: verificationNeeded };
  };

  const sendEmailOtp = async (email: string, fullName?: string) => {
    if (!supabase) {
      return { error: 'Supabase credentials are not configured in environment variables yet.' };
    }

    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: window.location.origin,
        ...(fullName ? { data: { full_name: fullName } } : {}),
      },
    });

    if (error) {
      return { error: error.message };
    }

    return {};
  };

  const verifyEmailOtp = async (
    email: string,
    token: string,
    type: 'email' | 'signup' = 'email'
  ) => {
    if (!supabase) {
      return { error: 'Supabase credentials are not configured in environment variables yet.' };
    }

    const cleanToken = token.replace(/\s+/g, '');
    const { data, error } = await supabase.auth.verifyOtp({
      email,
      token: cleanToken,
      type,
    });

    if (error || !data.session) {
      await logAuthActivity({
        email,
        outcome: 'failed',
        authMethod: 'email_otp',
        failureReason: error?.message || 'Invalid or expired OTP code',
      });
      return { error: error?.message || 'Invalid or expired OTP code.' };
    }

    const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const needsMfa =
      aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2';

    await logAuthActivity({
      email,
      outcome: needsMfa ? 'mfa_challenge' : 'success',
      authMethod: 'email_otp',
      aalLevel: aalData?.currentLevel || 'aal1',
      accessToken: data.session.access_token,
    });

    await loadUserDetails(data.session);
    return { requiresMfa: needsMfa };
  };

  const signOut = async () => {
    if (!supabase) return;
    if (user?.email && session?.access_token) {
      await logAuthActivity({
        email: user.email,
        outcome: 'logout',
        authMethod: 'session',
        aalLevel: aal,
        accessToken: session.access_token,
      });
    }
    await supabase.auth.signOut();
    setUser(null);
    setSession(null);
    setProfile(null);
    setRole('user');
    setAal('aal1');
    setMfaFactors([]);
  };

  const sendPasswordReset = async (email: string) => {
    if (!supabase) {
      return { error: 'Supabase credentials are not configured.' };
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}`,
    });
    if (error) return { error: error.message };
    return {};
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
        supabaseReady: isSupabaseConfigured,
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
