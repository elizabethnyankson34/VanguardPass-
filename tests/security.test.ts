import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  generateRecoveryCodes,
  generateSaltHex,
  generateTotpToken,
  hashPasswordWithSaltAndPepper,
  hashRecoveryCode,
  verifyPasswordWithSaltAndPepper,
  verifyTotpToken,
} from '../server/securityCrypto.ts';

test('Argon2id salting & peppering generates unique salts and distinct hashes for identical passwords', () => {
  process.env.PASSWORD_PEPPER_SECRET = 'test-pepper-secret-0123456789abcdef';
  const salt1 = generateSaltHex(16);
  const salt2 = generateSaltHex(16);

  assert.notEqual(salt1, salt2, 'Salts must be unique per user');

  const res1 = hashPasswordWithSaltAndPepper('IdenticalPassword!99', salt1, {
    memoryKb: 4096,
    iterations: 2,
    parallelism: 1,
  });
  const res2 = hashPasswordWithSaltAndPepper('IdenticalPassword!99', salt2, {
    memoryKb: 4096,
    iterations: 2,
    parallelism: 1,
  });

  assert.ok(res1.phcHash.startsWith('$argon2id$v=19$'));
  assert.notEqual(res1.phcHash, res2.phcHash, 'Identical passwords must hash differently due to unique salts');

  assert.equal(
    verifyPasswordWithSaltAndPepper('IdenticalPassword!99', salt1, res1.phcHash),
    true,
    'Correct password must verify'
  );
  assert.equal(
    verifyPasswordWithSaltAndPepper('WrongPassword!99', salt1, res1.phcHash),
    false,
    'Incorrect password must be rejected'
  );
});

test('Server-side pepper isolation changes derived hash when pepper changes', () => {
  const salt = generateSaltHex(16);
  process.env.PASSWORD_PEPPER_SECRET = 'pepper-alpha-secret-0123456789abcdef';
  const hashA = hashPasswordWithSaltAndPepper('SecretPass2026!', salt, {
    memoryKb: 4096,
    iterations: 1,
    parallelism: 1,
  });

  process.env.PASSWORD_PEPPER_SECRET = 'pepper-beta-secret-fedcba9876543210';
  assert.equal(
    verifyPasswordWithSaltAndPepper('SecretPass2026!', salt, hashA.phcHash),
    false,
    'Hash computed under different server pepper must fail verification'
  );
});

test('RFC 6238 TOTP generation and verification accepts valid 6-digit codes and rejects invalid codes', () => {
  const secret = 'JBSWY3DPEHPK3PXP';
  const now = 1795883000000;
  const validCode = generateTotpToken(secret, now);

  assert.match(validCode, /^\d{6}$/);
  assert.equal(verifyTotpToken(secret, validCode, 1, now), true);
  assert.equal(verifyTotpToken(secret, '000000', 1, now), false);
  assert.equal(verifyTotpToken(secret, 'abcdef', 1, now), false);
});

test('MFA recovery codes are hashed with pepper and verify deterministically', () => {
  process.env.PASSWORD_PEPPER_SECRET = 'test-pepper-secret-0123456789abcdef';
  const codes = generateRecoveryCodes(8);
  assert.equal(codes.length, 8);
  assert.notEqual(codes[0].plaintext, codes[0].hash);
  assert.equal(hashRecoveryCode(codes[0].plaintext), codes[0].hash);
});

test('AES-256-GCM backup encryption validates SHA-256 integrity and rejects tampered payloads', () => {
  process.env.BACKUP_ENCRYPTION_KEY = 'super-strong-backup-key-32bytes!';
  const payload = {
    schemaVersion: '1.0.0',
    tables: {
      events: [{ id: 'ev-1', title: 'Security Forum' }],
      bookings: [{ id: 'bk-1', status: 'confirmed' }],
    },
  };

  const envelope = encryptBackupPayload(payload);
  assert.equal(envelope.algorithm, 'AES-256-GCM');

  const decrypted = decryptBackupPayload<typeof payload>(envelope, envelope.checksumSha256);
  assert.deepEqual(decrypted, payload);

  // Tamper test
  const tampered = { ...envelope, checksumSha256: '0'.repeat(64) };
  assert.throws(() => decryptBackupPayload(tampered, envelope.checksumSha256));
});
