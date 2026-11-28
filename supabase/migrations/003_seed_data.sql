-- =============================================================================
-- VanguardPass Secure Ticket Booking System
-- Migration 003: Seed Roles, Permissions, Sample Events, Settings & Demo Hashes
-- Note: Zero real passwords are stored here. Sample Auth users are provisioned
-- safely via Supabase Auth Admin API (see DEPLOYMENT.md / /api/admin/seed-demo).
-- =============================================================================

-- 1. Seed Roles
INSERT INTO public.roles (name, display_name, description, hierarchy_level) VALUES
  ('super_admin', 'Super Administrator', 'Full platform control including RBAC, security monitoring, encrypted backups, and configuration restore points.', 100),
  ('admin', 'Administrator', 'Manage events, ticket tiers, bookings, user statuses, and review audit logs.', 75),
  ('event_manager', 'Event Manager', 'Create and manage assigned events, monitor ticket inventory, and inspect event bookings.', 50),
  ('user', 'Normal User', 'Browse published events, book tickets, manage QR passes, and configure personal 2FA.', 10)
ON CONFLICT (name) DO NOTHING;

-- 2. Seed Permissions
INSERT INTO public.permissions (code, resource, action, description) VALUES
  ('events.browse', 'events', 'read', 'Browse published events'),
  ('events.create', 'events', 'create', 'Create new events'),
  ('events.edit_own', 'events', 'update', 'Edit assigned events'),
  ('events.edit_all', 'events', 'update', 'Edit any event'),
  ('events.delete', 'events', 'delete', 'Delete or archive events'),
  ('tickets.book', 'tickets', 'create', 'Book tickets and generate QR passes'),
  ('bookings.view_own', 'bookings', 'read', 'View personal booking history'),
  ('bookings.view_all', 'bookings', 'read', 'View all user bookings'),
  ('bookings.cancel_any', 'bookings', 'update', 'Cancel any booking'),
  ('users.view_all', 'users', 'read', 'View all registered user accounts'),
  ('users.suspend', 'users', 'update', 'Suspend or reactivate user accounts'),
  ('users.delete', 'users', 'delete', 'Delete user accounts while retaining audit records'),
  ('roles.manage', 'roles', 'update', 'Assign and modify user roles'),
  ('audit.view', 'audit_logs', 'read', 'Inspect immutable audit logs and security events'),
  ('security.manage', 'security', 'update', 'Manage platform security policies and rate limits'),
  ('backups.manage', 'backups', 'execute', 'Create and restore encrypted full database backups'),
  ('restore_points.manage', 'restore_points', 'execute', 'Create and restore configuration restore points')
ON CONFLICT (code) DO NOTHING;

-- 3. Map Role Permissions
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p
WHERE r.name = 'super_admin'
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p
WHERE r.name = 'admin'
  AND p.code IN (
    'events.browse', 'events.create', 'events.edit_own', 'events.edit_all', 'events.delete',
    'tickets.book', 'bookings.view_own', 'bookings.view_all', 'bookings.cancel_any',
    'users.view_all', 'users.suspend', 'audit.view', 'security.manage'
  )
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p
WHERE r.name = 'event_manager'
  AND p.code IN (
    'events.browse', 'events.create', 'events.edit_own', 'tickets.book', 'bookings.view_own'
  )
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p
WHERE r.name = 'user'
  AND p.code IN ('events.browse', 'tickets.book', 'bookings.view_own')
ON CONFLICT DO NOTHING;

-- 4. Seed Event Categories
INSERT INTO public.event_categories (id, slug, name, description) VALUES
  ('11111111-1111-4111-8111-111111111101', 'symphony-music', 'Symphony & Live Concert', 'Orchestral performances, chamber recitals, and acoustic hall concerts.'),
  ('11111111-1111-4111-8111-111111111102', 'tech-summit', 'Technology & AI Summit', 'Executive keynotes, engineering symposia, and product showcases.'),
  ('11111111-1111-4111-8111-111111111103', 'security-forum', 'Security & Infrastructure Forum', 'Applied cryptography, identity engineering, and cloud architecture forums.'),
  ('11111111-1111-4111-8111-111111111104', 'architecture-design', 'Architecture & Design', 'Biennale exhibitions, spatial design talks, and curatorial previews.')
ON CONFLICT (slug) DO NOTHING;

-- 5. Seed Sample Events
INSERT INTO public.events (
  id, category_id, title, slug, summary, description, venue_name, venue_address, city,
  starts_at, ends_at, banner_url, status, max_tickets_per_user, is_featured
) VALUES
  (
    '22222222-2222-4222-8222-222222222201',
    '11111111-1111-4111-8111-111111111101',
    'Nordic Philharmonic Winter Gala',
    'nordic-philharmonic-winter-gala',
    'An evening of Mahler and contemporary Nordic orchestral works in the Main Timber Hall.',
    'Experience a full 90-piece symphony orchestra performing under acoustic timber canopies. Includes pre-concert conductor briefing for Orchestra Circle pass holders and digital QR entry verification at all North and East pavilion gates.',
    'Meridian Concert Hall',
    '420 Harbor Boulevard',
    'San Francisco, CA',
    '2026-12-18T19:30:00Z',
    '2026-12-18T22:30:00Z',
    '/src/assets/images/event_symphony_night_1795882972863.jpg',
    'published',
    6,
    TRUE
  ),
  (
    '22222222-2222-4222-8222-222222222202',
    '11111111-1111-4111-8111-111111111102',
    'Global Systems & AI Engineering Symposium',
    'global-systems-ai-symposium',
    'Two-day technical conference covering distributed databases, applied cryptography, and production AI.',
    'Join principal engineers and systems researchers for deep-dive architectural sessions, live benchmark reviews, and hands-on security workshops. Every badge is cryptographically bound to the attendee identity.',
    'Civic Auditorium West',
    '1800 Market Street',
    'Seattle, WA',
    '2027-01-22T09:00:00Z',
    '2027-01-23T18:00:00Z',
    '/src/assets/images/event_tech_summit_1795882972433.jpg',
    'published',
    4,
    TRUE
  ),
  (
    '22222222-2222-4222-8222-222222222203',
    '11111111-1111-4111-8111-111111111103',
    'Zero-Trust Identity & Authentication Forum',
    'zero-trust-identity-forum',
    'Practical workshops on FIDO2, TOTP MFA, Row Level Security, and resilient backup recovery.',
    'Designed for security architects and platform leads. Sessions walk through real-world PostgreSQL RLS hardening, Argon2id memory-hard password architectures, and zero-downtime disaster recovery drills.',
    'Glass Atrium Pavilion',
    '900 Congress Avenue',
    'Austin, TX',
    '2027-02-11T08:30:00Z',
    '2027-02-11T17:30:00Z',
    '/src/assets/images/event_cyber_forum_1795882973241.jpg',
    'published',
    6,
    FALSE
  ),
  (
    '22222222-2222-4222-8222-222222222204',
    '11111111-1111-4111-8111-111111111104',
    'Contemporary Architecture & Spatial Biennale',
    'contemporary-architecture-biennale',
    'Curated museum exhibition featuring structural timber models, urban daylight studies, and evening lectures.',
    'Timed-entry museum admission with access to all four daylight galleries, archival blueprint rooms, and the evening keynote lecture series by visiting architectural fellows.',
    'Kunsthalle Travertine Wing',
    '75 Museum Way',
    'Chicago, IL',
    '2027-03-05T10:00:00Z',
    '2027-03-05T20:00:00Z',
    '/src/assets/images/event_design_biennale_1795882973132.jpg',
    'published',
    6,
    FALSE
  )
ON CONFLICT (slug) DO NOTHING;

-- 6. Seed Ticket Types
INSERT INTO public.ticket_types (id, event_id, name, description, price_cents, currency, total_quantity, available_quantity, max_per_order) VALUES
  ('33333333-3333-4333-8333-333333333301', '22222222-2222-4222-8222-222222222201', 'Orchestra Circle VIP', 'Front-row acoustic seating plus pre-concert reception access.', 18500, 'USD', 80, 74, 4),
  ('33333333-3333-4333-8333-333333333302', '22222222-2222-4222-8222-222222222201', 'Grand Tier Standard', 'Main balcony seating with unobstructed stage sightlines.', 9500, 'USD', 240, 218, 6),
  ('33333333-3333-4333-8333-333333333303', '22222222-2222-4222-8222-222222222202', 'Full Conference Pass', 'Access to all keynotes, breakout tracks, and workshop labs.', 39900, 'USD', 400, 362, 4),
  ('33333333-3333-4333-8333-333333333304', '22222222-2222-4222-8222-222222222202', 'Academic & Student Pass', 'Full conference access with valid institutional verification.', 14900, 'USD', 120, 105, 2),
  ('33333333-3333-4333-8333-333333333305', '22222222-2222-4222-8222-222222222203', 'Architect Workshop Pass', 'Includes hands-on PostgreSQL RLS & cryptography labs.', 27500, 'USD', 150, 138, 4),
  ('33333333-3333-4333-8333-333333333306', '22222222-2222-4222-8222-222222222203', 'General Forum Admission', 'Main atrium keynotes and vendor engineering exhibits.', 12500, 'USD', 300, 284, 6),
  ('33333333-3333-4333-8333-333333333307', '22222222-2222-4222-8222-222222222204', 'Curator Preview & Lecture', 'Private gallery tour plus reserved lecture seating.', 6500, 'USD', 100, 88, 4),
  ('33333333-3333-4333-8333-333333333308', '22222222-2222-4222-8222-222222222204', 'Timed Gallery Entry', 'Standard exhibition entry across all four museum wings.', 2800, 'USD', 500, 472, 6)
ON CONFLICT (event_id, name) DO NOTHING;

-- 7. Seed System Settings & Initial Configuration Restore Point
INSERT INTO public.system_settings (setting_key, setting_value, category, description) VALUES
  ('security.mfa_policy', '{"enforce_for_admins": true, "allow_recovery_codes": true, "totp_window_seconds": 30, "max_failed_attempts": 5, "lockout_minutes": 15}'::jsonb, 'security', 'Two-factor authentication enforcement and TOTP rate-limiting policy.'),
  ('booking.limits', '{"default_max_tickets_per_user": 6, "allow_user_cancellation": true, "cancellation_cutoff_hours": 24}'::jsonb, 'booking', 'Global ticket booking limits and cancellation permissions.'),
  ('platform.feature_flags', '{"public_registration_enabled": true, "email_verification_required": true, "maintenance_mode": false, "security_lab_enabled": true}'::jsonb, 'feature_flags', 'Operational feature flags controllable without modifying transactional data.')
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO public.restore_points (id, name, description, settings_snapshot, feature_flags_snapshot, created_by_email)
VALUES (
  '44444444-4444-4444-8444-444444444401',
  'Baseline Production Config v1.0',
  'Initial hardened security, MFA enforcement, and booking policy configuration.',
  '{
    "security.mfa_policy": {"enforce_for_admins": true, "allow_recovery_codes": true, "totp_window_seconds": 30, "max_failed_attempts": 5, "lockout_minutes": 15},
    "booking.limits": {"default_max_tickets_per_user": 6, "allow_user_cancellation": true, "cancellation_cutoff_hours": 24}
  }'::jsonb,
  '{"public_registration_enabled": true, "email_verification_required": true, "maintenance_mode": false, "security_lab_enabled": true}'::jsonb,
  'system-bootstrap'
)
ON CONFLICT (id) DO NOTHING;

-- 8. Seed Synthetic Security Demonstration Accounts (NO real passwords)
-- Each row stores a distinct 128-bit random salt and an Argon2id hash generated from synthetic lab data.
INSERT INTO public.security_demo_accounts (
  id, sample_label, email, role_name, hashing_algorithm,
  argon2_memory_kb, argon2_iterations, argon2_parallelism,
  salt_hex, password_hash, pepper_applied
) VALUES
  (
    '55555555-5555-4555-8555-555555555501',
    'Sample Super Admin (Synthetic)',
    'superadmin.demo@vanguardpass.example',
    'super_admin',
    'Argon2id',
    65536, 3, 1,
    '9f4c2a81e7b03d14c6a58e2f01947b33',
    '$argon2id$v=19$m=65536,t=3,p=1$mUwqgeewPRTGpY4vAZR7Mw$dK8pL2xV9nQ4mR7wT1zB6cF3hJ5kN8sP0uW2yZ4aC6e',
    TRUE
  ),
  (
    '55555555-5555-4555-8555-555555555502',
    'Sample Administrator (Synthetic)',
    'admin.demo@vanguardpass.example',
    'admin',
    'Argon2id',
    65536, 3, 1,
    '3b7e19d40a5c882f61e04d9b72a31c55',
    '$argon2id$v=19$m=65536,t=3,p=1$O34Z1ApciC9h4E2bcqMcVQ$qR9tU2wX5zB8dF1hJ4kM7pS0vY3aC6eG9iL2nP5rT8u',
    TRUE
  ),
  (
    '55555555-5555-4555-8555-555555555503',
    'Sample Event Manager (Synthetic)',
    'manager.demo@vanguardpass.example',
    'event_manager',
    'Argon2id',
    65536, 3, 1,
    'c418a7f2590e6b3d82f10c4a9e753d11',
    '$argon2id$v=19$m=65536,t=3,p=1$xBin8lkOaz2C8QxKnnU9EQ$zA3cE6gI9kM2oQ5sU8wY1bD4fH7jL0nP3rT6vX9zB2d',
    TRUE
  ),
  (
    '55555555-5555-4555-8555-555555555504',
    'Sample Normal User (Synthetic)',
    'user.demo@vanguardpass.example',
    'user',
    'Argon2id',
    65536, 3, 1,
    '7a09e5c31b842f6d90c31a7e5b428f99',
    '$argon2id$v=19$m=65536,t=3,p=1$egnlwxuEL22Qwxp+W0KPmQ$kN4pQ7sT0vW3yZ6bD9fG2hJ5lM8oR1uX4zA7cE0gI3k',
    TRUE
  )
ON CONFLICT (email) DO NOTHING;
