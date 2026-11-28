import React, { useEffect, useState } from 'react';
import { Shield, Key, CheckCircle2, XCircle, Lock, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { SecurityDemoAccount } from '../types/domain';

interface HashOutput {
  algorithm: string;
  saltHex: string;
  combinedPepperDigestPreview: string;
  phcHash: string;
  config: { memoryKb: number; iterations: number; parallelism: number };
  pepperSource: string;
}

interface DemoResult {
  algorithm: string;
  userA: HashOutput;
  userB: HashOutput;
  hashesDiffer: boolean;
  identicalPlaintextTest: boolean;
}

export function PasswordSecurityLab({ showTitle = true }: { showTitle?: boolean }) {
  const { session } = useAuth();
  const [passwordA, setPasswordA] = useState('VanguardTest!2026');
  const [passwordB, setPasswordB] = useState('VanguardTest!2026');
  const [demoResult, setDemoResult] = useState<DemoResult | null>(null);
  const [hashing, setHashing] = useState(false);

  const [verifyInput, setVerifyInput] = useState('VanguardTest!2026');
  const [verifyStatus, setVerifyStatus] = useState<null | boolean>(null);
  const [demoAccounts, setDemoAccounts] = useState<SecurityDemoAccount[]>([]);

  const runHashingDemo = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setHashing(true);
    setVerifyStatus(null);
    try {
      const res = await fetch('/api/security/hash-demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passwordA, passwordB }),
      });
      if (res.ok) {
        const data = (await res.json()) as DemoResult;
        setDemoResult(data);
      }
    } finally {
      setHashing(false);
    }
  };

  const runVerificationTest = async () => {
    if (!demoResult) return;
    const res = await fetch('/api/security/verify-demo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        candidatePassword: verifyInput,
        saltHex: demoResult.userA.saltHex,
        storedHash: demoResult.userA.phcHash,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setVerifyStatus(Boolean(data.verified));
    }
  };

  useEffect(() => {
    void runHashingDemo();
  }, []);

  useEffect(() => {
    if (!session?.access_token) return;
    fetch('/api/security/demo-accounts', {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.accounts) setDemoAccounts(data.accounts);
      })
      .catch(() => {});
  }, [session?.access_token]);

  return (
    <div className="space-y-8">
      {showTitle && (
        <div className="border-b border-slate-200 pb-6">
          <h1 className="text-2xl font-semibold text-slate-900">
            Password Security Architecture: Salting, Peppering & Argon2id
          </h1>
          <p className="mt-2 text-sm text-slate-600 max-w-3xl leading-relaxed">
            Production user credentials are managed exclusively by Supabase Auth with per-user salts, bcrypt/Argon2 isolation, and brute-force rate limiting. This isolated server-side laboratory demonstrates how unique salts and a confidential server-side pepper protect stored hashes.
          </p>
        </div>
      )}

      {/* Architecture Documentation Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Key className="h-4 w-4 text-blue-700" />
            1. Unique Per-User Salt
          </div>
          <p className="mt-2 text-xs text-slate-600 leading-relaxed">
            A 128-bit cryptographically random salt is generated per account so two users choosing identical passwords produce completely different digests, defeating rainbow tables.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Lock className="h-4 w-4 text-blue-700" />
            2. Server-Side Pepper Secret
          </div>
          <p className="mt-2 text-xs text-slate-600 leading-relaxed">
            Before Argon2id runs, the backend computes <code className="font-mono">HMAC-SHA256(pepper, password)</code> using <code className="font-mono">PASSWORD_PEPPER_SECRET</code>. Even if the database is compromised, hashes cannot be cracked offline without the server secret.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Shield className="h-4 w-4 text-blue-700" />
            3. Memory-Hard Argon2id
          </div>
          <p className="mt-2 text-xs text-slate-600 leading-relaxed">
            Configured at <span className="font-mono">m=65536 KiB (64 MiB), t=3 iterations, p=1</span>. Resistant to GPU/ASIC brute-force and side-channel timing attacks via constant-time comparison.
          </p>
        </div>
      </div>

      {/* Live Interactive Hashing Comparison */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Interactive Salting & Peppering Demonstration
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Compare two sample users hashing identical or distinct passwords on the server. Plaintext inputs are never persisted.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void runHashingDemo()}
            disabled={hashing}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${hashing ? 'animate-spin' : ''}`} />
            {hashing ? 'Computing Argon2id...' : 'Regenerate Salts & Hashes'}
          </button>
        </div>

        <form onSubmit={runHashingDemo} className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Synthetic User A Input Password
            </label>
            <input
              type="text"
              value={passwordA}
              onChange={(e) => setPasswordA(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Synthetic User B Input Password
            </label>
            <input
              type="text"
              value={passwordB}
              onChange={(e) => setPasswordB(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
            />
          </div>
        </form>

        {demoResult && (
          <div className="mt-6 space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {[
                { label: 'Synthetic User A', data: demoResult.userA },
                { label: 'Synthetic User B', data: demoResult.userB },
              ].map((item) => (
                <div key={item.label} className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900">{item.label}</span>
                    <span className="font-mono text-slate-500">{item.data.algorithm}</span>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Generated 128-bit Random Salt (hex)</p>
                    <p className="font-mono text-xs text-slate-800 break-all">{item.data.saltHex}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Server-Side Pepper Step (Secret stays in Node env)</p>
                    <p className="font-mono text-xs text-blue-800 break-all">{item.data.combinedPepperDigestPreview}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Resulting PHC Hash</p>
                    <p className="font-mono text-xs text-slate-900 break-all bg-white p-2 rounded border border-slate-200">
                      {item.data.phcHash}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="text-xs text-slate-700">
                {demoResult.identicalPlaintextTest ? (
                  <span>
                    <strong>Identical Password Proof:</strong> Both inputs match, yet User A and User B hashes are{' '}
                    <span className="font-semibold text-emerald-700">100% distinct</span> because of independent 128-bit salts.
                  </span>
                ) : (
                  <span>Two distinct inputs hashed with independent salts and server pepper.</span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <input
                  type="text"
                  value={verifyInput}
                  onChange={(e) => {
                    setVerifyInput(e.target.value);
                    setVerifyStatus(null);
                  }}
                  placeholder="Test password against User A"
                  className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900"
                />
                <button
                  type="button"
                  onClick={() => void runVerificationTest()}
                  className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  Verify vs User A
                </button>
              </div>
            </div>

            {verifyStatus !== null && (
              <div
                className={`flex items-center gap-2 rounded-lg border p-3 text-xs font-medium ${
                  verifyStatus
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-red-200 bg-red-50 text-red-700'
                }`}
              >
                {verifyStatus ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    Password verified using server-side pepper + User A salt + constant-time comparison.
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 shrink-0" />
                    Verification rejected: candidate password does not match User A hash.
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Synthetic Security Demo Accounts Table */}
      {demoAccounts.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">
              Synthetic Demonstration Hash Registry
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Explicit demonstration records only. Production Supabase Auth hashes and the server pepper are never exposed.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Sample Account</th>
                  <th className="px-4 py-3 font-medium">Algorithm & Config</th>
                  <th className="px-4 py-3 font-medium">Unique Salt (Hex)</th>
                  <th className="px-4 py-3 font-medium">Argon2id Output Hash</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {demoAccounts.map((acc) => (
                  <tr key={acc.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{acc.email}</p>
                      <p className="text-slate-500">{acc.sample_label}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700 tabular-nums">
                      {acc.hashing_algorithm} (m={acc.argon2_memory_kb}, t={acc.argon2_iterations}, p={acc.argon2_parallelism})
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700">{acc.salt_hex}</td>
                    <td className="px-4 py-3 font-mono text-slate-600 max-w-xs truncate">{acc.password_hash}</td>
                    <td className="px-4 py-3 font-mono text-slate-500 tabular-nums">
                      {new Date(acc.password_updated_at).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
