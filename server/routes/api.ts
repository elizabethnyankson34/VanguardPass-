import { Router, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import {
  DEFAULT_ARGON2_CONFIG,
  decryptBackupPayload,
  encryptBackupPayload,
  generateRecoveryCodes,
  generateSaltHex,
  getBackupEncryptionKey,
  getPepperSecret,
  hashPasswordWithSaltAndPepper,
  hashRecoveryCode,
  verifyPasswordWithSaltAndPepper,
  type EncryptedBackupEnvelope,
} from '../securityCrypto.ts';
import {
  getSupabaseAdmin,
  getSupabaseConfigStatus,
  getSupabaseForRequest,
  getSupabasePublicClient,
  requireAuth,
  requireMfaSatisfied,
  requireRoles,
  testSupabaseDatabaseConnection,
} from '../supabaseAdmin.ts';

export const apiRouter = Router();

function getClientMeta(req: Request) {
  const ip =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    req.socket.remoteAddress ||
    'unknown';
  const userAgent = (req.headers['user-agent'] as string) || 'unknown';
  return { ip, userAgent };
}

async function writeAuditLog(params: {
  actorId?: string | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  targetUserId?: string | null;
  targetUserSnapshot?: Record<string, unknown> | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
}) {
  const admin = getSupabaseAdmin();
  if (!admin) return;
  await admin.from('audit_logs').insert({
    actor_id: params.actorId ?? null,
    actor_email_snapshot: params.actorEmail,
    actor_role_snapshot: params.actorRole,
    action: params.action,
    resource_type: params.resourceType,
    resource_id: params.resourceId ?? null,
    target_user_id: params.targetUserId ?? null,
    target_user_snapshot: params.targetUserSnapshot ?? null,
    reason: params.reason ?? null,
    metadata: params.metadata ?? {},
    ip_address: params.ip ?? null,
    user_agent: params.userAgent ?? null,
  });
}

// -----------------------------------------------------------------------------
// Health & Configuration Status
// -----------------------------------------------------------------------------
apiRouter.get('/health', (_req: Request, res: Response) => {
  const supa = getSupabaseConfigStatus();
  const pepper = getPepperSecret();
  const backupKey = getBackupEncryptionKey();

  res.json({
    status: 'ok',
    supabaseConfigured: supa.clientConfigured,
    supabaseAdminConfigured: supa.adminConfigured,
    pepperConfiguredInEnv: pepper.configuredInEnv,
    backupKeyConfiguredInEnv: backupKey.configuredInEnv,
    timestamp: new Date().toISOString(),
  });
});

apiRouter.get('/supabase/connection', async (_req: Request, res: Response) => {
  try {
    const result = await testSupabaseDatabaseConnection();
    res.status(result.connected ? 200 : 503).json(result);
  } catch (err) {
    res.status(500).json({
      connected: false,
      schemaDeployed: false,
      message: err instanceof Error ? err.message : 'Supabase connection check failed',
    });
  }
});

// Public client bootstrap config (strictly public URL + anon key only)
apiRouter.get('/config/public', (_req: Request, res: Response) => {
  const cfg = getSupabaseConfigStatus();
  res.json({
    configured: cfg.clientConfigured,
    supabaseUrl: cfg.url || null,
    supabaseAnonKey: cfg.anonKey || null,
  });
});

// Strict same-origin Supabase proxy (/auth/v1/* and /rest/v1/* only)
apiRouter.all('/supabase-proxy', async (req: Request, res: Response) => {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.clientConfigured) {
    res.status(503).json({
      error: 'SUPABASE_NOT_CONFIGURED',
      message: 'Supabase URL and Anon Key are not configured in server environment variables.',
    });
    return;
  }

  const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
  if (
    !rawPath ||
    (!rawPath.startsWith('/auth/v1/') && !rawPath.startsWith('/rest/v1/')) ||
    rawPath.includes('..') ||
    rawPath.startsWith('//')
  ) {
    res.status(400).json({ error: 'INVALID_PROXY_PATH', message: 'Only /auth/v1/* and /rest/v1/* paths are permitted.' });
    return;
  }

  try {
    const baseOrigin = new URL(cfg.url).origin;
    const targetUrl = new URL(rawPath, baseOrigin);
    if (targetUrl.origin !== baseOrigin) {
      res.status(403).json({ error: 'FORBIDDEN_PROXY_TARGET' });
      return;
    }

    const forwardHeaders: Record<string, string> = {};
    const allowedReqHeaders = [
      'authorization',
      'apikey',
      'content-type',
      'accept',
      'prefer',
      'range',
      'x-client-info',
      'x-supabase-api-version',
    ];
    for (const h of allowedReqHeaders) {
      const val = req.headers[h];
      if (typeof val === 'string' && val.length > 0) {
        forwardHeaders[h] = val;
      }
    }
    if (!forwardHeaders.apikey) {
      forwardHeaders.apikey = cfg.anonKey;
    }

    const method = req.method.toUpperCase();
    const hasBody = !['GET', 'HEAD'].includes(method);
    let bodyPayload: string | undefined;
    if (hasBody && req.body !== undefined) {
      bodyPayload = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (!forwardHeaders['content-type']) {
        forwardHeaders['content-type'] = 'application/json';
      }
    }

    const upstream = await fetch(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      body: bodyPayload,
    });

    const contentType = upstream.headers.get('content-type');
    const contentRange = upstream.headers.get('content-range');
    if (contentType) res.setHeader('Content-Type', contentType);
    if (contentRange) res.setHeader('Content-Range', contentRange);

    const text = await upstream.text();
    res.status(upstream.status).send(text);
  } catch (err) {
    res.status(502).json({
      error: 'UPSTREAM_SUPABASE_ERROR',
      message: err instanceof Error ? err.message : 'Unable to reach Supabase backend',
    });
  }
});

// Direct server-side Supabase Auth endpoints (same-origin resilience)
apiRouter.post('/auth/login', async (req: Request, res: Response) => {
  const client = getSupabasePublicClient();
  if (!client) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED', message: 'Supabase credentials are not configured.' });
    return;
  }
  const { email, password } = req.body || {};
  if (!email || !password) {
    res.status(400).json({ error: 'MISSING_CREDENTIALS', message: 'Email and password are required.' });
    return;
  }

  const { data, error } = await client.auth.signInWithPassword({
    email: String(email).trim(),
    password: String(password),
  });

  if (error || !data.session) {
    res.status(401).json({ error: error?.message || 'Invalid login credentials' });
    return;
  }

  res.json({ session: data.session, user: data.user });
});

apiRouter.post('/auth/register', async (req: Request, res: Response) => {
  const client = getSupabasePublicClient();
  if (!client) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED', message: 'Supabase credentials are not configured.' });
    return;
  }
  const { email, password, fullName, redirectTo } = req.body || {};
  if (!email || !password) {
    res.status(400).json({ error: 'MISSING_FIELDS', message: 'Email and password are required.' });
    return;
  }

  const { data, error } = await client.auth.signUp({
    email: String(email).trim(),
    password: String(password),
    options: {
      data: { full_name: String(fullName || '').trim() },
      ...(typeof redirectTo === 'string' && redirectTo.startsWith('http') ? { emailRedirectTo: redirectTo } : {}),
    },
  });

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }

  res.json({ user: data.user, session: data.session, emailVerificationSent: !data.session });
});

apiRouter.post('/auth/otp/send', async (req: Request, res: Response) => {
  const client = getSupabasePublicClient();
  if (!client) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED', message: 'Supabase credentials are not configured.' });
    return;
  }
  const { email, fullName, redirectTo } = req.body || {};
  if (!email) {
    res.status(400).json({ error: 'EMAIL_REQUIRED', message: 'Email address is required.' });
    return;
  }

  const { error } = await client.auth.signInWithOtp({
    email: String(email).trim(),
    options: {
      shouldCreateUser: true,
      ...(typeof redirectTo === 'string' && redirectTo.startsWith('http') ? { emailRedirectTo: redirectTo } : {}),
      ...(fullName ? { data: { full_name: String(fullName).trim() } } : {}),
    },
  });

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }

  res.json({ sent: true });
});

apiRouter.post('/auth/otp/verify', async (req: Request, res: Response) => {
  const client = getSupabasePublicClient();
  if (!client) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED', message: 'Supabase credentials are not configured.' });
    return;
  }
  const { email, token, type } = req.body || {};
  if (!email || !token) {
    res.status(400).json({ error: 'MISSING_OTP_FIELDS', message: 'Email and OTP code are required.' });
    return;
  }

  const otpType = type === 'signup' ? 'signup' : 'email';
  const { data, error } = await client.auth.verifyOtp({
    email: String(email).trim(),
    token: String(token).replace(/\s+/g, ''),
    type: otpType,
  });

  if (error || !data.session) {
    res.status(400).json({ error: error?.message || 'Invalid or expired OTP code.' });
    return;
  }

  res.json({ session: data.session, user: data.user });
});

apiRouter.post('/auth/reset-password', async (req: Request, res: Response) => {
  const client = getSupabasePublicClient();
  if (!client) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED', message: 'Supabase credentials are not configured.' });
    return;
  }
  const { email, redirectTo } = req.body || {};
  if (!email) {
    res.status(400).json({ error: 'EMAIL_REQUIRED', message: 'Email address is required.' });
    return;
  }

  const { error } = await client.auth.resetPasswordForEmail(
    String(email).trim(),
    typeof redirectTo === 'string' && redirectTo.startsWith('http') ? { redirectTo } : undefined
  );

  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }

  res.json({ sent: true });
});

// -----------------------------------------------------------------------------
// Password Security & Salting/Peppering Demonstration Endpoints (Argon2id)
// -----------------------------------------------------------------------------
apiRouter.post('/security/hash-demo', (req: Request, res: Response) => {
  try {
    const { passwordA, passwordB, memoryKb, iterations, parallelism } = req.body || {};
    if (typeof passwordA !== 'string' || passwordA.length < 4 || passwordA.length > 128) {
      res.status(400).json({ error: 'INVALID_INPUT', message: 'Password A must be 4-128 characters.' });
      return;
    }

    const secondInput = typeof passwordB === 'string' && passwordB.length >= 4 ? passwordB : passwordA;
    const config = {
      memoryKb: Number(memoryKb) || DEFAULT_ARGON2_CONFIG.memoryKb,
      iterations: Number(iterations) || DEFAULT_ARGON2_CONFIG.iterations,
      parallelism: Number(parallelism) || DEFAULT_ARGON2_CONFIG.parallelism,
    };

    const saltA = generateSaltHex(16);
    const saltB = generateSaltHex(16);

    const userA = hashPasswordWithSaltAndPepper(passwordA, saltA, config);
    const userB = hashPasswordWithSaltAndPepper(secondInput, saltB, config);

    res.json({
      algorithm: 'Argon2id',
      documentation: {
        productionAuth: 'Supabase Auth (GoTrue) manages production user password hashing with per-user salts and rate-limited verification.',
        demoArchitecture: 'Server-side HMAC-SHA256 peppering + unique 128-bit cryptographic salt + memory-hard Argon2id derivation.',
        pepperProtection: 'Server pepper secret stays strictly inside Node.js process.env and is never sent to the browser.',
      },
      userA,
      userB,
      hashesDiffer: userA.phcHash !== userB.phcHash,
      identicalPlaintextTest: passwordA === secondInput,
    });
  } catch (err) {
    res.status(500).json({ error: 'HASH_DEMO_FAILED', message: err instanceof Error ? err.message : 'Error' });
  }
});

apiRouter.post('/security/verify-demo', (req: Request, res: Response) => {
  try {
    const { candidatePassword, saltHex, storedHash } = req.body || {};
    if (!candidatePassword || !saltHex || !storedHash) {
      res.status(400).json({ error: 'MISSING_FIELDS', message: 'candidatePassword, saltHex, and storedHash are required.' });
      return;
    }

    const verified = verifyPasswordWithSaltAndPepper(
      String(candidatePassword),
      String(saltHex),
      String(storedHash)
    );

    res.json({
      verified,
      algorithm: 'Argon2id',
      timingSafeComparison: true,
    });
  } catch (err) {
    res.status(500).json({ error: 'VERIFY_DEMO_FAILED', message: err instanceof Error ? err.message : 'Error' });
  }
});

apiRouter.get('/security/demo-accounts', requireAuth, requireMfaSatisfied, async (req: Request, res: Response) => {
  const db = getSupabaseForRequest(req);
  if (!db) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const { data, error } = await db
    .from('security_demo_accounts')
    .select('id, sample_label, email, role_name, hashing_algorithm, argon2_memory_kb, argon2_iterations, argon2_parallelism, salt_hex, password_hash, pepper_applied, created_at, password_updated_at')
    .order('created_at', { ascending: true });

  if (error) {
    res.status(500).json({ error: error.message });
    return;
  }

  res.json({ accounts: data || [] });
});

// -----------------------------------------------------------------------------
// Authentication Activity, Rate Limiting & Recovery Codes
// -----------------------------------------------------------------------------
apiRouter.post('/auth/log-activity', async (req: Request, res: Response) => {
  const admin = getSupabaseAdmin();
  if (!admin) {
    res.status(200).json({ logged: false, reason: 'Supabase not configured' });
    return;
  }

  const { email, outcome, authMethod, aalLevel, failureReason, userId } = req.body || {};
  const allowedOutcomes = new Set([
    'success',
    'failed',
    'mfa_challenge',
    'mfa_verified',
    'mfa_failed',
    'rate_limited',
    'logout',
  ]);

  if (!email || !allowedOutcomes.has(outcome)) {
    res.status(400).json({ error: 'INVALID_ACTIVITY_PAYLOAD' });
    return;
  }

  const { ip, userAgent } = getClientMeta(req);

  // Verify token if provided so userId cannot be spoofed
  let verifiedUserId: string | null = null;
  let verifiedEmail = String(email).toLowerCase().trim();
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const { data } = await admin.auth.getUser(token);
    if (data.user) {
      verifiedUserId = data.user.id;
      verifiedEmail = data.user.email || verifiedEmail;
    }
  } else if (outcome === 'failed' && typeof userId === 'string') {
    verifiedUserId = null;
  }

  await admin.from('login_activity').insert({
    user_id: verifiedUserId,
    email: verifiedEmail,
    outcome,
    auth_method: String(authMethod || 'password'),
    aal_level: String(aalLevel || 'aal1'),
    ip_address: ip,
    user_agent: userAgent,
    failure_reason: failureReason ? String(failureReason).slice(0, 240) : null,
  });

  if (outcome === 'success' && verifiedUserId) {
    await admin.from('profiles').update({ last_login_at: new Date().toISOString() }).eq('id', verifiedUserId);
  }

  if (outcome === 'failed' || outcome === 'mfa_failed' || outcome === 'rate_limited') {
    await admin.from('security_events').insert({
      user_id: verifiedUserId,
      user_email: verifiedEmail,
      event_type: outcome.toUpperCase(),
      severity: outcome === 'rate_limited' ? 'critical' : 'warning',
      description: failureReason || `Authentication event: ${outcome}`,
      ip_address: ip,
    });
  }

  const actionMap: Record<string, string> = {
    success: 'USER_LOGIN_SUCCESS',
    failed: 'USER_LOGIN_FAILED',
    mfa_verified: 'MFA_VERIFIED',
    mfa_failed: 'MFA_FAILED',
    rate_limited: 'MFA_RATE_LIMITED',
    logout: 'USER_LOGOUT',
  };

  if (actionMap[outcome]) {
    await writeAuditLog({
      actorId: verifiedUserId,
      actorEmail: verifiedEmail,
      actorRole: 'user',
      action: actionMap[outcome],
      resourceType: 'auth_session',
      resourceId: verifiedUserId || verifiedEmail,
      targetUserId: verifiedUserId,
      reason: failureReason || null,
      metadata: { aalLevel: aalLevel || 'aal1', authMethod: authMethod || 'password' },
      ip,
      userAgent,
    });
  }

  res.json({ logged: true });
});

apiRouter.post('/mfa/rate-limit-check', requireAuth, async (req: Request, res: Response) => {
  const admin = getSupabaseAdmin();
  const ctx = req.authContext!;
  if (!admin) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const identifier = `mfa:${ctx.userId}`;
  const { data: row } = await admin
    .from('mfa_rate_limits')
    .select('*')
    .eq('identifier', identifier)
    .maybeSingle();

  if (row?.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    const remainingSec = Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 1000);
    res.status(429).json({
      allowed: false,
      lockedUntil: row.locked_until,
      remainingSeconds: remainingSec,
      message: `Too many failed 2FA attempts. Locked for ${remainingSec} seconds.`,
    });
    return;
  }

  res.json({
    allowed: true,
    failedAttempts: row?.failed_attempts || 0,
  });
});

apiRouter.post('/mfa/record-attempt', requireAuth, async (req: Request, res: Response) => {
  const admin = getSupabaseAdmin();
  const ctx = req.authContext!;
  if (!admin) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const { success, reason } = req.body || {};
  const { ip, userAgent } = getClientMeta(req);
  const identifier = `mfa:${ctx.userId}`;

  if (success === true) {
    await admin.from('mfa_rate_limits').upsert({
      identifier,
      failed_attempts: 0,
      locked_until: null,
      last_attempt_at: new Date().toISOString(),
    }, { onConflict: 'identifier' });

    await admin.from('profiles').update({ mfa_enabled: true, last_login_at: new Date().toISOString() }).eq('id', ctx.userId);
    await admin.from('login_activity').insert({
      user_id: ctx.userId,
      email: ctx.email,
      outcome: 'mfa_verified',
      auth_method: 'totp',
      aal_level: 'aal2',
      ip_address: ip,
      user_agent: userAgent,
    });

    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action: 'MFA_VERIFIED',
      resourceType: 'mfa_factor',
      resourceId: ctx.userId,
      targetUserId: ctx.userId,
      ip,
      userAgent,
    });

    res.json({ locked: false, failedAttempts: 0 });
    return;
  }

  const { data: existing } = await admin
    .from('mfa_rate_limits')
    .select('*')
    .eq('identifier', identifier)
    .maybeSingle();

  const nextAttempts = (existing?.failed_attempts || 0) + 1;
  const maxAttempts = 5;
  const shouldLock = nextAttempts >= maxAttempts;
  const lockedUntil = shouldLock ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;

  await admin.from('mfa_rate_limits').upsert({
    identifier,
    failed_attempts: nextAttempts,
    locked_until: lockedUntil,
    last_attempt_at: new Date().toISOString(),
  }, { onConflict: 'identifier' });

  await admin.from('login_activity').insert({
    user_id: ctx.userId,
    email: ctx.email,
    outcome: shouldLock ? 'rate_limited' : 'mfa_failed',
    auth_method: 'totp',
    aal_level: ctx.aal,
    ip_address: ip,
    user_agent: userAgent,
    failure_reason: reason || 'Invalid 6-digit TOTP code',
  });

  await admin.from('security_events').insert({
    user_id: ctx.userId,
    user_email: ctx.email,
    event_type: shouldLock ? 'MFA_RATE_LIMIT_LOCKOUT' : 'MFA_VERIFICATION_FAILED',
    severity: shouldLock ? 'critical' : 'warning',
    description: shouldLock
      ? `Account locked for 15m after ${nextAttempts} failed TOTP attempts.`
      : `Failed TOTP attempt (${nextAttempts}/${maxAttempts}).`,
    ip_address: ip,
  });

  await writeAuditLog({
    actorId: ctx.userId,
    actorEmail: ctx.email,
    actorRole: ctx.role,
    action: shouldLock ? 'MFA_RATE_LIMITED' : 'MFA_FAILED',
    resourceType: 'mfa_factor',
    resourceId: ctx.userId,
    targetUserId: ctx.userId,
    reason: reason || 'Invalid OTP code',
    metadata: { failedAttempts: nextAttempts, lockedUntil },
    ip,
    userAgent,
  });

  res.status(shouldLock ? 429 : 200).json({
    locked: shouldLock,
    failedAttempts: nextAttempts,
    remainingAttempts: Math.max(0, maxAttempts - nextAttempts),
    lockedUntil,
  });
});

apiRouter.post('/mfa/recovery-codes/generate', requireAuth, requireMfaSatisfied, async (req: Request, res: Response) => {
  const admin = getSupabaseAdmin();
  const ctx = req.authContext!;
  if (!admin) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const { ip, userAgent } = getClientMeta(req);
  const generated = generateRecoveryCodes(8);

  await admin.from('mfa_recovery_codes').delete().eq('user_id', ctx.userId);
  await admin.from('mfa_recovery_codes').insert(
    generated.map((c) => ({
      user_id: ctx.userId,
      code_hash: c.hash,
    }))
  );

  await admin.from('profiles').update({ mfa_enabled: true }).eq('id', ctx.userId);

  await writeAuditLog({
    actorId: ctx.userId,
    actorEmail: ctx.email,
    actorRole: ctx.role,
    action: 'MFA_RECOVERY_CODES_GENERATED',
    resourceType: 'mfa_recovery_codes',
    resourceId: ctx.userId,
    targetUserId: ctx.userId,
    metadata: { count: generated.length },
    ip,
    userAgent,
  });

  res.json({
    codes: generated.map((c) => c.plaintext),
    message: 'Store these single-use recovery codes securely. They will not be shown again.',
  });
});

apiRouter.post('/mfa/recovery-codes/verify', requireAuth, async (req: Request, res: Response) => {
  const admin = getSupabaseAdmin();
  const ctx = req.authContext!;
  if (!admin) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const { code } = req.body || {};
  if (!code || typeof code !== 'string') {
    res.status(400).json({ error: 'INVALID_CODE', message: 'Recovery code is required' });
    return;
  }

  const { ip, userAgent } = getClientMeta(req);
  const codeHash = hashRecoveryCode(code);

  const { data: match } = await admin
    .from('mfa_recovery_codes')
    .select('*')
    .eq('user_id', ctx.userId)
    .eq('code_hash', codeHash)
    .is('used_at', null)
    .maybeSingle();

  if (!match) {
    await admin.from('security_events').insert({
      user_id: ctx.userId,
      user_email: ctx.email,
      event_type: 'MFA_RECOVERY_CODE_FAILED',
      severity: 'warning',
      description: 'Invalid or already used MFA recovery code attempted.',
      ip_address: ip,
    });
    res.status(400).json({ verified: false, message: 'Invalid or already consumed recovery code.' });
    return;
  }

  await admin
    .from('mfa_recovery_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('id', match.id);

  await writeAuditLog({
    actorId: ctx.userId,
    actorEmail: ctx.email,
    actorRole: ctx.role,
    action: 'MFA_RECOVERY_CODE_CONSUMED',
    resourceType: 'mfa_recovery_codes',
    resourceId: match.id,
    targetUserId: ctx.userId,
    ip,
    userAgent,
  });

  res.json({
    verified: true,
    message: 'Recovery code accepted and marked as consumed.',
  });
});

// Sync MFA status flag on profile after enroll/unenroll (User-owned only)
apiRouter.post('/mfa/sync-status', requireAuth, async (req: Request, res: Response) => {
  const admin = getSupabaseAdmin();
  const ctx = req.authContext!;
  if (!admin) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const { ip, userAgent } = getClientMeta(req);
  const { data: factorsData } = await admin.auth.admin.mfa.listFactors({ userId: ctx.userId });
  const hasVerifiedTotp = Boolean(
    factorsData?.factors?.some((f) => f.factor_type === 'totp' && f.status === 'verified')
  );

  await admin.from('profiles').update({ mfa_enabled: hasVerifiedTotp }).eq('id', ctx.userId);

  if (!hasVerifiedTotp) {
    await admin.from('mfa_recovery_codes').delete().eq('user_id', ctx.userId);
  }

  await writeAuditLog({
    actorId: ctx.userId,
    actorEmail: ctx.email,
    actorRole: ctx.role,
    action: hasVerifiedTotp ? 'MFA_ENROLLED' : 'MFA_REMOVED',
    resourceType: 'mfa_factor',
    resourceId: ctx.userId,
    targetUserId: ctx.userId,
    ip,
    userAgent,
  });

  res.json({ mfaEnabled: hasVerifiedTotp });
});

// -----------------------------------------------------------------------------
// Administrator Dashboard Overview & User Management (RBAC Enforced)
// -----------------------------------------------------------------------------
apiRouter.get(
  '/admin/overview',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin', 'event_manager']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;

    const [
      profilesRes,
      eventsRes,
      bookingsRes,
      loginRes,
      securityRes,
      auditRes,
    ] = await Promise.all([
      db.from('profiles').select('id, account_status, mfa_enabled'),
      db.from('events').select('id, status, organizer_id'),
      db.from('bookings').select('id, status, total_amount_cents, event_id'),
      db.from('login_activity').select('*').order('created_at', { ascending: false }).limit(15),
      db.from('security_events').select('*').order('created_at', { ascending: false }).limit(15),
      db.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(25),
    ]);

    const profiles = profilesRes.data || [];
    const events = eventsRes.data || [];
    const bookings = bookingsRes.data || [];

    const totalUsers = profiles.length;
    const activeUsers = profiles.filter((p) => p.account_status === 'active').length;
    const suspendedUsers = profiles.filter((p) => p.account_status === 'suspended').length;
    const mfaAdoptedUsers = profiles.filter((p) => p.mfa_enabled).length;

    const scopedEvents =
      ctx.role === 'event_manager'
        ? events.filter((e) => e.organizer_id === ctx.userId)
        : events;

    const scopedEventIds = new Set(scopedEvents.map((e) => e.id));
    const scopedBookings =
      ctx.role === 'event_manager'
        ? bookings.filter((b) => scopedEventIds.has(b.event_id))
        : bookings;

    const confirmedBookings = scopedBookings.filter((b) => b.status === 'confirmed');
    const cancelledBookings = scopedBookings.filter((b) => b.status === 'cancelled');
    const revenueCents = confirmedBookings.reduce((acc, b) => acc + (b.total_amount_cents || 0), 0);

    res.json({
      stats: {
        totalUsers,
        activeUsers,
        suspendedUsers,
        mfaAdoptedUsers,
        mfaAdoptionPercent: totalUsers > 0 ? Math.round((mfaAdoptedUsers / totalUsers) * 100) : 0,
        totalEvents: scopedEvents.length,
        activeEvents: scopedEvents.filter((e) => e.status === 'published').length,
        totalBookings: scopedBookings.length,
        confirmedBookings: confirmedBookings.length,
        cancelledBookings: cancelledBookings.length,
        revenueCents,
      },
      recentLoginActivity: ctx.role === 'event_manager' ? [] : loginRes.data || [],
      recentSecurityEvents: ctx.role === 'event_manager' ? [] : securityRes.data || [],
      recentAuditLogs: ctx.role === 'event_manager' ? [] : auditRes.data || [],
    });
  }
);

apiRouter.get(
  '/admin/users',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const { data: profiles, error } = await db
      .from('profiles')
      .select('*, user_roles(role_id, roles(id, name, display_name, hierarchy_level))')
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const { data: roles } = await db.from('roles').select('*').order('hierarchy_level', { ascending: false });
    res.json({ users: profiles || [], roles: roles || [] });
  }
);

apiRouter.patch(
  '/admin/users/:id/role',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const targetUserId = req.params.id;
    const { roleName, reason } = req.body || {};

    if (!['super_admin', 'admin', 'event_manager', 'user'].includes(roleName)) {
      res.status(400).json({ error: 'INVALID_ROLE' });
      return;
    }

    const { data: targetProfile } = await db.from('profiles').select('id, email').eq('id', targetUserId).maybeSingle();
    if (!targetProfile) {
      res.status(404).json({ error: 'USER_NOT_FOUND' });
      return;
    }

    const { data: roleRow } = await db.from('roles').select('id, name').eq('name', roleName).single();
    if (!roleRow) {
      res.status(404).json({ error: 'ROLE_NOT_FOUND' });
      return;
    }

    await db.from('user_roles').delete().eq('user_id', targetUserId);
    await db.from('user_roles').insert({
      user_id: targetUserId,
      role_id: roleRow.id,
      assigned_by: ctx.userId,
    });

    const { ip, userAgent } = getClientMeta(req);
    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action: 'ROLE_MODIFIED',
      resourceType: 'user_roles',
      resourceId: targetUserId,
      targetUserId,
      targetUserSnapshot: { email: targetProfile.email, new_role: roleName },
      reason: reason || `Role updated to ${roleName}`,
      ip,
      userAgent,
    });

    res.json({ updated: true, userId: targetUserId, role: roleName });
  }
);

apiRouter.patch(
  '/admin/users/:id/status',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const targetUserId = req.params.id;
    const { accountStatus, reason } = req.body || {};

    if (!['active', 'suspended'].includes(accountStatus)) {
      res.status(400).json({ error: 'INVALID_STATUS' });
      return;
    }
    if (targetUserId === ctx.userId && accountStatus === 'suspended') {
      res.status(400).json({ error: 'CANNOT_SELF_SUSPEND', message: 'Administrators cannot suspend their own account.' });
      return;
    }

    const { data: targetProfile } = await db.from('profiles').select('id, email, account_status').eq('id', targetUserId).maybeSingle();
    if (!targetProfile) {
      res.status(404).json({ error: 'USER_NOT_FOUND' });
      return;
    }

    await db.from('profiles').update({
      account_status: accountStatus,
      suspended_at: accountStatus === 'suspended' ? new Date().toISOString() : null,
      suspended_reason: accountStatus === 'suspended' ? (reason || 'Suspended by administrator') : null,
    }).eq('id', targetUserId);

    const { ip, userAgent } = getClientMeta(req);
    const action = accountStatus === 'suspended' ? 'USER_SUSPENDED' : 'USER_REACTIVATED';

    await db.from('security_events').insert({
      user_id: targetUserId,
      user_email: targetProfile.email,
      event_type: action,
      severity: accountStatus === 'suspended' ? 'warning' : 'info',
      description: reason || `Account status changed to ${accountStatus} by ${ctx.email}`,
      ip_address: ip,
    });

    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action,
      resourceType: 'profile',
      resourceId: targetUserId,
      targetUserId,
      targetUserSnapshot: { email: targetProfile.email, previous_status: targetProfile.account_status, new_status: accountStatus },
      reason: reason || null,
      ip,
      userAgent,
    });

    res.json({ updated: true, accountStatus });
  }
);

apiRouter.delete(
  '/admin/users/:id',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseAdmin();
    if (!admin) {
      res.status(503).json({
        error: 'SERVICE_ROLE_REQUIRED',
        message: 'SUPABASE_SERVICE_ROLE_KEY must be configured in server secrets to delete Auth users.',
      });
      return;
    }
    const ctx = req.authContext!;
    const targetUserId = req.params.id;
    const reason = (req.body?.reason as string) || (req.query.reason as string) || 'Deleted by Super Administrator';

    if (targetUserId === ctx.userId) {
      res.status(400).json({ error: 'CANNOT_DELETE_SELF' });
      return;
    }

    const { data: targetProfile } = await admin
      .from('profiles')
      .select('id, email, full_name, organization, account_status, mfa_enabled, created_at')
      .eq('id', targetUserId)
      .maybeSingle();

    if (!targetProfile) {
      res.status(404).json({ error: 'USER_NOT_FOUND' });
      return;
    }

    const { ip, userAgent } = getClientMeta(req);

    // Record immutable deletion audit record BEFORE deleting Auth user
    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action: 'USER_DELETED',
      resourceType: 'profile',
      resourceId: targetUserId,
      targetUserId,
      targetUserSnapshot: {
        deleted_user_id: targetProfile.id,
        email: targetProfile.email,
        full_name: targetProfile.full_name,
        organization: targetProfile.organization,
        account_status: targetProfile.account_status,
        mfa_enabled: targetProfile.mfa_enabled,
        account_created_at: targetProfile.created_at,
      },
      reason,
      ip,
      userAgent,
    });

    const { error: deleteErr } = await admin.auth.admin.deleteUser(targetUserId);
    if (deleteErr) {
      res.status(500).json({ error: 'DELETE_FAILED', message: deleteErr.message });
      return;
    }

    res.json({
      deleted: true,
      deletedUserId: targetUserId,
      auditPreserved: true,
    });
  }
);

// -----------------------------------------------------------------------------
// Backup & Restore (Full Encrypted Database Snapshot - Super Admin Only)
// -----------------------------------------------------------------------------
const BACKUP_TABLES = [
  'event_categories',
  'events',
  'ticket_types',
  'bookings',
  'booking_items',
  'tickets',
  'system_settings',
  'restore_points',
  'security_demo_accounts',
] as const;

async function createFullBackupSnapshot(params: {
  actorId: string;
  actorEmail: string;
  actorRole: string;
  backupType: 'full_manual' | 'pre_restore';
  notes?: string;
  ip?: string;
  userAgent?: string;
}) {
  const admin = getSupabaseAdmin();
  if (!admin) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY must be configured in server secrets for encrypted backup snapshots.');
  }
  const tablesData: Record<string, unknown[]> = {};
  const rowCounts: Record<string, number> = {};

  for (const table of BACKUP_TABLES) {
    const { data, error } = await admin.from(table).select('*');
    if (error) throw new Error(`Backup export failed on ${table}: ${error.message}`);
    tablesData[table] = data || [];
    rowCounts[table] = (data || []).length;
  }

  // Also include non-sensitive profile & role metadata
  const { data: profilesData } = await admin
    .from('profiles')
    .select('id, email, full_name, phone, organization, account_status, mfa_enabled, mfa_enforced, created_at');
  tablesData.profiles_metadata = profilesData || [];
  rowCounts.profiles_metadata = (profilesData || []).length;

  const snapshot = {
    schemaVersion: '1.0.0',
    createdAt: new Date().toISOString(),
    createdBy: params.actorEmail,
    backupType: params.backupType,
    tables: tablesData,
  };

  const envelope = encryptBackupPayload(snapshot);
  const serializedEnvelope = JSON.stringify(envelope);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupName = `${params.backupType === 'pre_restore' ? 'Pre-Restore' : 'Full-Backup'}-${stamp}`;
  const storagePath = `backups/${backupName}.enc.json`;

  // Attempt optional upload to Supabase Storage bucket 'secure-backups' if it exists
  try {
    await admin.storage.createBucket('secure-backups', { public: false });
  } catch {
    // Ignore if already exists
  }
  try {
    await admin.storage
      .from('secure-backups')
      .upload(storagePath, Buffer.from(serializedEnvelope, 'utf8'), {
        contentType: 'application/json',
        upsert: true,
      });
  } catch {
    // Fallback payload is also persisted safely inside backup_records.encrypted_payload
  }

  const { data: record, error: insertErr } = await admin
    .from('backup_records')
    .insert({
      backup_name: backupName,
      backup_type: params.backupType,
      status: 'completed',
      storage_path: storagePath,
      encryption_algorithm: envelope.algorithm,
      checksum_sha256: envelope.checksumSha256,
      size_bytes: envelope.sizeBytes,
      row_counts: rowCounts,
      encrypted_payload: serializedEnvelope,
      created_by: params.actorId,
      created_by_email: params.actorEmail,
      notes: params.notes || null,
    })
    .select('id, backup_name, backup_type, status, storage_path, encryption_algorithm, checksum_sha256, size_bytes, row_counts, created_by_email, restored_at, notes, created_at')
    .single();

  if (insertErr) throw new Error(insertErr.message);

  await writeAuditLog({
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: 'BACKUP_CREATED',
    resourceType: 'backup_records',
    resourceId: record.id,
    metadata: {
      backup_name: backupName,
      backup_type: params.backupType,
      checksum_sha256: envelope.checksumSha256,
      size_bytes: envelope.sizeBytes,
    },
    ip: params.ip,
    userAgent: params.userAgent,
  });

  return record;
}

apiRouter.get(
  '/admin/backups',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (_req: Request, res: Response) => {
    const admin = getSupabaseAdmin();
    if (!admin) {
      res.status(503).json({
        error: 'SERVICE_ROLE_REQUIRED',
        message: 'SUPABASE_SERVICE_ROLE_KEY must be configured in server secrets to list encrypted backups.',
      });
      return;
    }
    const { data, error } = await admin
      .from('backup_records')
      .select('id, backup_name, backup_type, status, storage_path, encryption_algorithm, checksum_sha256, size_bytes, row_counts, created_by_email, restored_at, notes, created_at')
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ backups: data || [] });
  }
);

apiRouter.post(
  '/admin/backups',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (req: Request, res: Response) => {
    try {
      const ctx = req.authContext!;
      const { ip, userAgent } = getClientMeta(req);
      const record = await createFullBackupSnapshot({
        actorId: ctx.userId,
        actorEmail: ctx.email,
        actorRole: ctx.role,
        backupType: 'full_manual',
        notes: req.body?.notes || 'Manual administrator backup',
        ip,
        userAgent,
      });
      res.status(201).json({ backup: record });
    } catch (err) {
      res.status(500).json({ error: 'BACKUP_FAILED', message: err instanceof Error ? err.message : 'Backup error' });
    }
  }
);

apiRouter.get(
  '/admin/backups/:id/download',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseAdmin();
    if (!admin) {
      res.status(503).json({
        error: 'SERVICE_ROLE_REQUIRED',
        message: 'SUPABASE_SERVICE_ROLE_KEY must be configured in server secrets to download encrypted backups.',
      });
      return;
    }
    const ctx = req.authContext!;
    const { data: record, error } = await admin
      .from('backup_records')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (error || !record || !record.encrypted_payload) {
      res.status(404).json({ error: 'BACKUP_NOT_FOUND' });
      return;
    }

    const { ip, userAgent } = getClientMeta(req);
    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action: 'BACKUP_DOWNLOADED',
      resourceType: 'backup_records',
      resourceId: record.id,
      metadata: { backup_name: record.backup_name },
      ip,
      userAgent,
    });

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${record.backup_name}.enc.json"`);
    res.send(record.encrypted_payload);
  }
);

apiRouter.post(
  '/admin/backups/:id/restore',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseAdmin();
    if (!admin) {
      res.status(503).json({
        error: 'SERVICE_ROLE_REQUIRED',
        message: 'SUPABASE_SERVICE_ROLE_KEY must be configured in server secrets to restore encrypted backups.',
      });
      return;
    }
    const ctx = req.authContext!;
    const { confirmation, reason } = req.body || {};

    if (confirmation !== 'RESTORE') {
      res.status(400).json({ error: 'CONFIRMATION_REQUIRED', message: 'Type RESTORE to confirm full database restoration.' });
      return;
    }

    const { data: backupRow, error } = await admin
      .from('backup_records')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (error || !backupRow || !backupRow.encrypted_payload) {
      res.status(404).json({ error: 'BACKUP_NOT_FOUND' });
      return;
    }

    try {
      const envelope = JSON.parse(backupRow.encrypted_payload) as EncryptedBackupEnvelope;
      const decrypted = decryptBackupPayload<{
        schemaVersion: string;
        tables: Record<string, Array<Record<string, unknown>>>;
      }>(envelope, backupRow.checksum_sha256);

      const { ip, userAgent } = getClientMeta(req);

      // Mandatory safety step: create pre-restoration backup BEFORE mutating state
      const preRestoreBackup = await createFullBackupSnapshot({
        actorId: ctx.userId,
        actorEmail: ctx.email,
        actorRole: ctx.role,
        backupType: 'pre_restore',
        notes: `Automatic pre-restoration safety backup before restoring ${backupRow.backup_name}`,
        ip,
        userAgent,
      });

      // Restore tables in dependency-safe upsert order
      const restoreOrder: Array<(typeof BACKUP_TABLES)[number]> = [
        'event_categories',
        'events',
        'ticket_types',
        'bookings',
        'booking_items',
        'tickets',
        'system_settings',
        'security_demo_accounts',
      ];

      for (const table of restoreOrder) {
        const rows = decrypted.tables[table] || [];
        if (rows.length > 0) {
          const { error: upsertErr } = await admin.from(table).upsert(rows, { onConflict: 'id' });
          if (upsertErr) {
            throw new Error(`Failed restoring table ${table}: ${upsertErr.message}`);
          }
        }
      }

      await admin
        .from('backup_records')
        .update({
          status: 'restored',
          restored_at: new Date().toISOString(),
          restored_by: ctx.userId,
        })
        .eq('id', backupRow.id);

      await writeAuditLog({
        actorId: ctx.userId,
        actorEmail: ctx.email,
        actorRole: ctx.role,
        action: 'BACKUP_RESTORED',
        resourceType: 'backup_records',
        resourceId: backupRow.id,
        reason: reason || 'Full database backup restored',
        metadata: {
          backup_name: backupRow.backup_name,
          pre_restore_backup_id: preRestoreBackup.id,
          checksum_verified: true,
        },
        ip,
        userAgent,
      });

      res.json({
        restored: true,
        backupId: backupRow.id,
        preRestoreBackupId: preRestoreBackup.id,
        checksumVerified: true,
      });
    } catch (err) {
      res.status(400).json({
        error: 'RESTORE_FAILED',
        message: err instanceof Error ? err.message : 'Backup validation or restoration failed',
      });
    }
  }
);

// -----------------------------------------------------------------------------
// Configuration Restore Points (Settings & Feature Flags ONLY - No Transactional Mutation)
// -----------------------------------------------------------------------------
apiRouter.get(
  '/admin/restore-points',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const [rpRes, settingsRes] = await Promise.all([
      db.from('restore_points').select('*').order('created_at', { ascending: false }),
      db.from('system_settings').select('*').order('category', { ascending: true }),
    ]);

    res.json({
      restorePoints: rpRes.data || [],
      currentSettings: settingsRes.data || [],
    });
  }
);

apiRouter.post(
  '/admin/restore-points',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const { name, description } = req.body || {};

    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      res.status(400).json({ error: 'NAME_REQUIRED', message: 'Restore point name is required.' });
      return;
    }

    const { data: settingsRows } = await db.from('system_settings').select('*');
    const settingsSnapshot: Record<string, unknown> = {};
    let featureFlagsSnapshot: Record<string, unknown> = {};

    for (const row of settingsRows || []) {
      if (row.setting_key === 'platform.feature_flags') {
        featureFlagsSnapshot = row.setting_value as Record<string, unknown>;
      } else {
        settingsSnapshot[row.setting_key] = row.setting_value;
      }
    }

    const { data: created, error } = await db
      .from('restore_points')
      .insert({
        name: name.trim(),
        description: String(description || ''),
        settings_snapshot: settingsSnapshot,
        feature_flags_snapshot: featureFlagsSnapshot,
        created_by: ctx.userId,
        created_by_email: ctx.email,
      })
      .select('*')
      .single();

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const { ip, userAgent } = getClientMeta(req);
    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action: 'RESTORE_POINT_CREATED',
      resourceType: 'restore_points',
      resourceId: created.id,
      metadata: { name: created.name },
      ip,
      userAgent,
    });

    res.status(201).json({ restorePoint: created });
  }
);

apiRouter.post(
  '/admin/restore-points/:id/restore',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;

    const { data: rp, error } = await db
      .from('restore_points')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (error || !rp) {
      res.status(404).json({ error: 'RESTORE_POINT_NOT_FOUND' });
      return;
    }

    // ONLY update system_settings — strictly isolated from users, bookings, tickets, events, and audit_logs
    const settingsEntries = Object.entries((rp.settings_snapshot as Record<string, unknown>) || {});
    for (const [key, val] of settingsEntries) {
      await db.from('system_settings').upsert(
        {
          setting_key: key,
          setting_value: val,
          updated_by: ctx.userId,
        },
        { onConflict: 'setting_key' }
      );
    }

    if (rp.feature_flags_snapshot) {
      await db.from('system_settings').upsert(
        {
          setting_key: 'platform.feature_flags',
          setting_value: rp.feature_flags_snapshot,
          category: 'feature_flags',
          updated_by: ctx.userId,
        },
        { onConflict: 'setting_key' }
      );
    }

    await db
      .from('restore_points')
      .update({
        last_restored_at: new Date().toISOString(),
        last_restored_by: ctx.userId,
      })
      .eq('id', rp.id);

    const { ip, userAgent } = getClientMeta(req);
    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action: 'RESTORE_POINT_RESTORED',
      resourceType: 'restore_points',
      resourceId: rp.id,
      metadata: {
        restore_point_name: rp.name,
        transactional_data_untouched: true,
      },
      ip,
      userAgent,
    });

    res.json({
      restored: true,
      restorePointId: rp.id,
      transactionalDataUntouched: true,
    });
  }
);

apiRouter.patch(
  '/admin/settings',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin']),
  async (req: Request, res: Response) => {
    const db = getSupabaseForRequest(req);
    if (!db) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const { settingKey, settingValue } = req.body || {};

    if (!settingKey || typeof settingValue !== 'object' || settingValue === null) {
      res.status(400).json({ error: 'INVALID_SETTING' });
      return;
    }

    const { data: updated, error } = await db
      .from('system_settings')
      .update({ setting_value: settingValue, updated_by: ctx.userId })
      .eq('setting_key', settingKey)
      .select('*')
      .single();

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const { ip, userAgent } = getClientMeta(req);
    await writeAuditLog({
      actorId: ctx.userId,
      actorEmail: ctx.email,
      actorRole: ctx.role,
      action: 'SYSTEM_SETTING_UPDATED',
      resourceType: 'system_settings',
      resourceId: String(settingKey),
      metadata: { settingKey, settingValue },
      ip,
      userAgent,
    });

    res.json({ setting: updated });
  }
);

// -----------------------------------------------------------------------------
// Server-side Sample Auth Account Provisioner (Super Admin / Initial Setup)
// Creates the 4 sample Auth users cleanly via Supabase Auth Admin API without
// hardcoding credentials in client code or SQL.
// -----------------------------------------------------------------------------
apiRouter.post('/admin/provision-sample-users', async (req: Request, res: Response) => {
  const admin = getSupabaseAdmin();
  if (!admin) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  // Allow either an authenticated super_admin OR initial setup when zero profiles exist
  const { count: profileCount } = await admin.from('profiles').select('id', { count: 'exact', head: true });
  if ((profileCount || 0) > 0) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const { data: authData } = token ? await admin.auth.getUser(token) : { data: { user: null } };
    if (!authData.user) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Existing users found. Super Admin authentication required.' });
      return;
    }
    const { data: roleRows } = await admin
      .from('user_roles')
      .select('roles(name)')
      .eq('user_id', authData.user.id);
    const isSuper = (roleRows || []).some((r) => (r.roles as unknown as { name?: string })?.name === 'super_admin');
    if (!isSuper) {
      res.status(403).json({ error: 'FORBIDDEN' });
      return;
    }
  }

  const { users } = req.body || {};
  if (!Array.isArray(users) || users.length === 0) {
    res.status(400).json({ error: 'USERS_ARRAY_REQUIRED', message: 'Provide [{ email, password, fullName, role }] with operator-chosen passwords.' });
    return;
  }

  const results: Array<{ email: string; role: string; status: string }> = [];
  for (const u of users) {
    if (!u.email || !u.password || u.password.length < 10) {
      results.push({ email: u.email || 'unknown', role: u.role || 'user', status: 'skipped_invalid_password_min_10' });
      continue;
    }
    const roleName = ['super_admin', 'admin', 'event_manager', 'user'].includes(u.role) ? u.role : 'user';
    const { data: createdUser, error: createErr } = await admin.auth.admin.createUser({
      email: u.email,
      password: u.password,
      email_confirm: true,
      user_metadata: { full_name: u.fullName || roleName },
    });

    if (createErr || !createdUser.user) {
      results.push({ email: u.email, role: roleName, status: createErr?.message || 'failed' });
      continue;
    }

    const { data: roleRow } = await admin.from('roles').select('id').eq('name', roleName).single();
    if (roleRow) {
      await admin.from('user_roles').delete().eq('user_id', createdUser.user.id);
      await admin.from('user_roles').insert({ user_id: createdUser.user.id, role_id: roleRow.id });
    }
    results.push({ email: u.email, role: roleName, status: 'created' });
  }

  res.json({ results });
});

// Helper export for unit testing
export const _internal = { crypto };
