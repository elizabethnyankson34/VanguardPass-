# VanguardPass — Deployment, Security & Sample Account Guide

## 1. Prerequisites & Environment Variables

Configure the following variables in your hosting provider (Vercel / Cloud Run / Render) or local `.env` (never commit `.env` to Git):

| Variable | Visibility | Purpose |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | Public (Client + Server) | Supabase Project URL (`https://<ref>.supabase.co`) |
| `VITE_SUPABASE_ANON_KEY` | Public (Client + Server) | Supabase Anonymous Key (safe with RLS enforced) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server-Only** | Privileged admin operations, encrypted backups, audit writes |
| `PASSWORD_PEPPER_SECRET` | **Server-Only** | 64-char hex secret for Argon2id peppering & MFA recovery code HMAC |
| `BACKUP_ENCRYPTION_KEY` | **Server-Only** | 32-byte passphrase/key for AES-256-GCM database backup encryption |

---

## 2. Database & Supabase Setup

1. Create or open your Supabase project.
2. Open **SQL Editor** and run the migration scripts in exact order:
   - `supabase/migrations/001_initial_schema.sql`
   - `supabase/migrations/002_functions_triggers_rls.sql`
   - `supabase/migrations/003_seed_data.sql`
3. In **Authentication -> Providers -> Email**, verify that **Confirm email** is enabled.
4. In **Authentication -> Multi-Factor Authentication**, ensure **TOTP (App Authenticator)** is enabled.
5. Create a private Storage bucket named `secure-backups` (or allow `/api/admin/backups` to create it automatically).

---

## 3. Sample Role Accounts Setup (No Hardcoded Passwords)

Four synthetic Argon2id demonstration records are seeded in `security_demo_accounts`. To provision the 4 real Supabase Auth test users (`super_admin`, `admin`, `event_manager`, `user`) with operator-chosen passwords (minimum 10 characters):

```bash
curl -X POST https://your-app-url/api/admin/provision-sample-users \
  -H "Content-Type: application/json" \
  -d '{
    "users": [
      { "email": "superadmin@yourdomain.com", "password": "<CHOOSE_STRONG_PASSWORD>", "fullName": "Elena Vance", "role": "super_admin" },
      { "email": "admin@yourdomain.com", "password": "<CHOOSE_STRONG_PASSWORD>", "fullName": "Marcus Sterling", "role": "admin" },
      { "email": "manager@yourdomain.com", "password": "<CHOOSE_STRONG_PASSWORD>", "fullName": "Clara Chen", "role": "event_manager" },
      { "email": "attendee@yourdomain.com", "password": "<CHOOSE_STRONG_PASSWORD>", "fullName": "Jordan Rivera", "role": "user" }
    ]
  }'
```

---

## 4. Web & Backend Deployment

```bash
npm install
npm run build
npm run start
```

The Express server (`server.ts`) serves both `/api/*` endpoints and the compiled Vite SPA on port `3000` (or `PORT`).

---

## 5. Mobile App Build (Flutter — Android & iOS)

Navigate to `mobile_app/` and build with compile-time environment injection (no secrets committed in Dart source):

```bash
cd mobile_app
flutter pub get

# Android APK / App Bundle
flutter build apk --release \
  --dart-define=SUPABASE_URL=https://your-project-ref.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=your-anon-key

# iOS IPA (macOS / Xcode required)
flutter build ipa --release \
  --dart-define=SUPABASE_URL=https://your-project-ref.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=your-anon-key
```
