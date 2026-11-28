import crypto from 'node:crypto';
import { argon2id } from '@noble/hashes/argon2.js';

export interface Argon2DemoConfig {
  memoryKb: number;
  iterations: number;
  parallelism: number;
}

export const DEFAULT_ARGON2_CONFIG: Argon2DemoConfig = {
  memoryKb: 65536, // 64 MiB
  iterations: 3,
  parallelism: 1,
};

// Ephemeral fallback only for local dev when PASSWORD_PEPPER_SECRET is not yet set in environment
const EPHEMERAL_PEPPER = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_BACKUP_KEY = crypto.randomBytes(32);

export function getPepperSecret(): { secret: string; configuredInEnv: boolean } {
  const envPepper = process.env.PASSWORD_PEPPER_SECRET?.trim();
  if (envPepper && envPepper.length >= 16) {
    return { secret: envPepper, configuredInEnv: true };
  }
  return { secret: EPHEMERAL_PEPPER, configuredInEnv: false };
}

export function getBackupEncryptionKey(): { key: Buffer; configuredInEnv: boolean } {
  const raw = process.env.BACKUP_ENCRYPTION_KEY?.trim();
  if (raw && raw.length >= 16) {
    // Derive a deterministic 32-byte AES-256 key from the configured secret
    const key = crypto.createHash('sha256').update(raw, 'utf8').digest();
    return { key, configuredInEnv: true };
  }
  return { key: EPHEMERAL_BACKUP_KEY, configuredInEnv: false };
}

export function generateSaltHex(byteLength = 16): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

/**
 * Combines plaintext password with server-side pepper via HMAC-SHA256
 * before passing into memory-hard Argon2id with a unique per-user salt.
 * Never exposes the server-side pepper.
 */
export function hashPasswordWithSaltAndPepper(
  password: string,
  saltHex: string,
  config: Argon2DemoConfig = DEFAULT_ARGON2_CONFIG
): {
  algorithm: string;
  saltHex: string;
  combinedPepperDigestPreview: string;
  phcHash: string;
  config: Argon2DemoConfig;
  pepperSource: 'environment' | 'ephemeral-dev';
} {
  if (!password || password.length < 1) {
    throw new Error('Password input is required for hashing');
  }
  if (!/^[0-9a-fA-F]{16,64}$/.test(saltHex)) {
    throw new Error('Salt must be a valid hex string (8-32 bytes)');
  }

  const safeConfig: Argon2DemoConfig = {
    memoryKb: Math.min(Math.max(Number(config.memoryKb) || 65536, 4096), 131072),
    iterations: Math.min(Math.max(Number(config.iterations) || 3, 1), 6),
    parallelism: Math.min(Math.max(Number(config.parallelism) || 1, 1), 4),
  };

  const { secret: pepper, configuredInEnv } = getPepperSecret();

  // Pre-key password with server-side pepper using HMAC-SHA256
  const pepperedInput = crypto
    .createHmac('sha256', pepper)
    .update(password, 'utf8')
    .digest();

  const saltBytes = Buffer.from(saltHex, 'hex');
  const derivedKey = argon2id(pepperedInput, saltBytes, {
    t: safeConfig.iterations,
    m: safeConfig.memoryKb,
    p: safeConfig.parallelism,
    dkLen: 32,
  });

  const saltB64 = saltBytes.toString('base64').replace(/=+$/, '');
  const hashB64 = Buffer.from(derivedKey).toString('base64').replace(/=+$/, '');
  const phcHash = `$argon2id$v=19$m=${safeConfig.memoryKb},t=${safeConfig.iterations},p=${safeConfig.parallelism}$${saltB64}$${hashB64}`;

  // Masked digest preview for educational telemetry (cannot recover password or pepper)
  const preview = `${Buffer.from(pepperedInput).toString('hex').slice(0, 12)}...[server-peppered]`;

  return {
    algorithm: 'Argon2id',
    saltHex,
    combinedPepperDigestPreview: preview,
    phcHash,
    config: safeConfig,
    pepperSource: configuredInEnv ? 'environment' : 'ephemeral-dev',
  };
}

export function verifyPasswordWithSaltAndPepper(
  candidatePassword: string,
  saltHex: string,
  storedPhcHash: string,
  config: Argon2DemoConfig = DEFAULT_ARGON2_CONFIG
): boolean {
  try {
    const parts = storedPhcHash.split('$');
    if (parts.length !== 6 || parts[1] !== 'argon2id') {
      return false;
    }

    const paramsPart = parts[3];
    const parsedConfig = { ...config };
    for (const kv of paramsPart.split(',')) {
      const [k, v] = kv.split('=');
      if (k === 'm') parsedConfig.memoryKb = Number(v);
      if (k === 't') parsedConfig.iterations = Number(v);
      if (k === 'p') parsedConfig.parallelism = Number(v);
    }

    const recomputed = hashPasswordWithSaltAndPepper(candidatePassword, saltHex, parsedConfig);
    const a = Buffer.from(recomputed.phcHash, 'utf8');
    const b = Buffer.from(storedPhcHash, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Generates human-readable single-use MFA recovery codes and hashes them with the server pepper.
 */
export function generateRecoveryCodes(count = 8): Array<{ plaintext: string; hash: string }> {
  const codes: Array<{ plaintext: string; hash: string }> = [];
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < count; i++) {
    let raw = '';
    const bytes = crypto.randomBytes(10);
    for (let j = 0; j < 10; j++) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
    codes.push({
      plaintext: formatted,
      hash: hashRecoveryCode(formatted),
    });
  }
  return codes;
}

export function hashRecoveryCode(code: string): string {
  const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const { secret } = getPepperSecret();
  return crypto.createHmac('sha256', secret).update(normalized, 'utf8').digest('hex');
}

export interface EncryptedBackupEnvelope {
  version: number;
  algorithm: 'AES-256-GCM';
  ivHex: string;
  authTagHex: string;
  ciphertextBase64: string;
  checksumSha256: string;
  sizeBytes: number;
}

export function encryptBackupPayload(payload: unknown): EncryptedBackupEnvelope {
  const plaintext = JSON.stringify(payload);
  const checksumSha256 = crypto.createHash('sha256').update(plaintext, 'utf8').digest('hex');
  const { key } = getBackupEncryptionKey();
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    version: 1,
    algorithm: 'AES-256-GCM',
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    ciphertextBase64: encrypted.toString('base64'),
    checksumSha256,
    sizeBytes: Buffer.byteLength(plaintext, 'utf8'),
  };
}

export function decryptBackupPayload<T = unknown>(
  envelope: EncryptedBackupEnvelope,
  expectedChecksum?: string
): T {
  const { key } = getBackupEncryptionKey();
  const iv = Buffer.from(envelope.ivHex, 'hex');
  const authTag = Buffer.from(envelope.authTagHex, 'hex');
  const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const actualChecksum = crypto.createHash('sha256').update(decrypted, 'utf8').digest('hex');

  if (actualChecksum !== envelope.checksumSha256) {
    throw new Error('Backup integrity check failed: SHA-256 checksum mismatch');
  }
  if (expectedChecksum && actualChecksum !== expectedChecksum) {
    throw new Error('Backup integrity check failed: recorded checksum mismatch');
  }

  return JSON.parse(decrypted) as T;
}

/**
 * Standard RFC 6238 TOTP generator & verifier (HMAC-SHA1, 30s step, 6 digits)
 * used for automated security testing and cryptographic validation.
 */
export function generateTotpToken(base32Secret: string, timestampMs = Date.now(), stepSeconds = 30): string {
  const key = decodeBase32(base32Secret);
  const counter = Math.floor(timestampMs / 1000 / stepSeconds);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));

  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(code % 1_000_000).padStart(6, '0');
}

export function verifyTotpToken(base32Secret: string, token: string, window = 1, timestampMs = Date.now()): boolean {
  if (!/^\d{6}$/.test(token)) return false;
  for (let offset = -window; offset <= window; offset++) {
    const candidate = generateTotpToken(base32Secret, timestampMs + offset * 30_000);
    if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(token))) {
      return true;
    }
  }
  return false;
}

function decodeBase32(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (const char of cleaned) {
    const idx = alphabet.indexOf(char);
    if (idx === -1) throw new Error('Invalid Base32 secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}
