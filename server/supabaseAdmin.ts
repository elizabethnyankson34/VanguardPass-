import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Request, Response, NextFunction } from 'express';

function cleanEnvValue(val: string | undefined): string {
  return (val || '').trim().replace(/^["']|["']$/g, '').trim();
}

export function getSupabaseConfigStatus() {
  const rawUrl = cleanEnvValue(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL);
  const url = rawUrl.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  const anonKey = cleanEnvValue(process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY);
  const serviceRoleKey = cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);

  const isPlaceholder = (val: string) =>
    !val || val.includes('your-project-ref') || val.includes('your-supabase-');

  return {
    url: isPlaceholder(url) ? '' : url,
    anonKey: isPlaceholder(anonKey) ? '' : anonKey,
    serviceRoleKey: isPlaceholder(serviceRoleKey) ? '' : serviceRoleKey,
    clientConfigured: !isPlaceholder(url) && !isPlaceholder(anonKey),
    adminConfigured: !isPlaceholder(url) && !isPlaceholder(serviceRoleKey),
  };
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedKeySignature = '';

export function getSupabaseAdmin(): SupabaseClient | null {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.adminConfigured) return null;

  const sig = `${cfg.url}|${cfg.serviceRoleKey}`;
  if (cachedAdminClient && cachedKeySignature === sig) {
    return cachedAdminClient;
  }

  cachedAdminClient = createClient(cfg.url, cfg.serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
  cachedKeySignature = sig;
  return cachedAdminClient;
}

export function createUserScopedClient(accessToken: string): SupabaseClient | null {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.clientConfigured) return null;
  return createClient(cfg.url, cfg.anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export function getSupabasePublicClient(): SupabaseClient | null {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.clientConfigured) return null;
  return createClient(cfg.url, cfg.anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export function getSupabaseForRequest(req: Request): SupabaseClient | null {
  const admin = getSupabaseAdmin();
  if (admin) return admin;
  if (req.authContext?.accessToken) {
    return createUserScopedClient(req.authContext.accessToken);
  }
  return null;
}

export async function testSupabaseDatabaseConnection() {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.clientConfigured) {
    return {
      connected: false,
      schemaDeployed: false,
      projectUrl: null,
      adminConfigured: false,
      message: 'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are not configured.',
    };
  }

  const client = getSupabaseAdmin() ?? getSupabasePublicClient()!;
  const { data, error } = await client.from('events').select('id').limit(1);

  if (error) {
    const schemaMissing =
      error.code === 'PGRST205' || error.message?.toLowerCase().includes('schema cache');
    return {
      connected: true,
      schemaDeployed: !schemaMissing,
      projectUrl: cfg.url,
      adminConfigured: cfg.adminConfigured,
      errorCode: error.code || null,
      message: schemaMissing
        ? 'Connected to Supabase project, but database tables are not created yet. Run supabase/setup_all_in_one.sql in Supabase SQL Editor.'
        : error.message,
    };
  }

  return {
    connected: true,
    schemaDeployed: true,
    projectUrl: cfg.url,
    adminConfigured: cfg.adminConfigured,
    sampleEventsFound: (data || []).length,
    message: 'Connected to Supabase PostgreSQL database and schema is active.',
  };
}

export interface AuthenticatedRequestContext {
  userId: string;
  email: string;
  role: 'super_admin' | 'admin' | 'event_manager' | 'user';
  aal: 'aal1' | 'aal2';
  mfaEnabled: boolean;
  mfaEnforced: boolean;
  accountStatus: string;
  accessToken: string;
}

declare global {
  namespace Express {
    interface Request {
      authContext?: AuthenticatedRequestContext;
    }
  }
}

export function decodeJwtPayload(token: string): Record<string, unknown> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return {};
    const payload = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const admin = getSupabaseAdmin();
  const cfg = getSupabaseConfigStatus();

  if (!cfg.clientConfigured && !admin) {
    res.status(503).json({
      error: 'SUPABASE_NOT_CONFIGURED',
      message: 'Supabase project credentials are not configured yet.',
    });
    return;
  }

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing Bearer access token' });
    return;
  }

  const client = admin ?? createUserScopedClient(token)!;
  const { data: userData, error: userErr } = await client.auth.getUser(token);
  if (userErr || !userData.user) {
    res.status(401).json({ error: 'INVALID_TOKEN', message: 'Invalid or expired Supabase session token' });
    return;
  }

  const user = userData.user;
  const claims = decodeJwtPayload(token);
  const aal = claims.aal === 'aal2' ? 'aal2' : 'aal1';

  const { data: profile } = await client
    .from('profiles')
    .select('account_status, mfa_enabled, mfa_enforced')
    .eq('id', user.id)
    .maybeSingle();

  if (profile?.account_status === 'suspended') {
    res.status(403).json({
      error: 'ACCOUNT_SUSPENDED',
      message: 'This account has been suspended by an administrator.',
    });
    return;
  }

  const { data: roleRows } = await client
    .from('user_roles')
    .select('roles(name, hierarchy_level)')
    .eq('user_id', user.id);

  let highestRole: AuthenticatedRequestContext['role'] = 'user';
  let highestLevel = 0;

  if (Array.isArray(roleRows)) {
    for (const row of roleRows) {
      const r = row.roles as unknown as { name?: string; hierarchy_level?: number } | null;
      if (r?.name && (r.hierarchy_level ?? 0) > highestLevel) {
        highestLevel = r.hierarchy_level ?? 0;
        highestRole = r.name as AuthenticatedRequestContext['role'];
      }
    }
  }

  let hasVerifiedTotp = false;
  if (admin) {
    const { data: factorsData } = await admin.auth.admin.mfa.listFactors({ userId: user.id });
    hasVerifiedTotp = Boolean(
      factorsData?.factors?.some((f) => f.factor_type === 'totp' && f.status === 'verified')
    );
  }

  req.authContext = {
    userId: user.id,
    email: user.email || '',
    role: highestRole,
    aal,
    mfaEnabled: hasVerifiedTotp || Boolean(profile?.mfa_enabled),
    mfaEnforced: Boolean(profile?.mfa_enforced),
    accountStatus: profile?.account_status || 'active',
    accessToken: token,
  };

  next();
}

export function requireMfaSatisfied(req: Request, res: Response, next: NextFunction): void {
  const ctx = req.authContext;
  if (!ctx) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }

  if ((ctx.mfaEnabled || ctx.mfaEnforced) && ctx.aal !== 'aal2') {
    res.status(403).json({
      error: 'MFA_VERIFICATION_REQUIRED',
      message: 'Two-factor authentication (AAL2) must be completed before accessing this resource.',
    });
    return;
  }

  next();
}

export function requireRoles(allowedRoles: Array<AuthenticatedRequestContext['role']>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ctx = req.authContext;
    if (!ctx) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }

    if (!allowedRoles.includes(ctx.role)) {
      res.status(403).json({
        error: 'FORBIDDEN',
        message: `Role '${ctx.role}' lacks permission for this action.`,
      });
      return;
    }

    next();
  };
}
