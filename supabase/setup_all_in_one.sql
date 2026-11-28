-- =============================================================================
-- VanguardPass Secure Ticket Booking System
-- COMPLETE ALL-IN-ONE SUPABASE SETUP SQL (Idempotent)
-- Paste this entire script into Supabase Dashboard -> SQL Editor -> Run
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =============================================================================
-- PART 1: CORE TABLES & INDEXES
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE CHECK (name IN ('super_admin', 'admin', 'event_manager', 'user')),
  display_name TEXT NOT NULL,
  description TEXT NOT NULL,
  hierarchy_level INTEGER NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  resource TEXT NOT NULL,
  action TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  phone TEXT DEFAULT '',
  organization TEXT DEFAULT '',
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'suspended', 'pending_verification')),
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_enforced BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at TIMESTAMPTZ,
  suspended_at TIMESTAMPTZ,
  suspended_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE RESTRICT,
  assigned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS public.event_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES public.event_categories(id) ON DELETE RESTRICT,
  organizer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  summary TEXT NOT NULL,
  description TEXT NOT NULL,
  venue_name TEXT NOT NULL,
  venue_address TEXT NOT NULL,
  city TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  banner_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'cancelled', 'archived')),
  max_tickets_per_user INTEGER NOT NULL DEFAULT 6 CHECK (max_tickets_per_user > 0 AND max_tickets_per_user <= 50),
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS public.ticket_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
  total_quantity INTEGER NOT NULL CHECK (total_quantity > 0),
  available_quantity INTEGER NOT NULL CHECK (available_quantity >= 0 AND available_quantity <= total_quantity),
  max_per_order INTEGER NOT NULL DEFAULT 4 CHECK (max_per_order > 0),
  sales_start_at TIMESTAMPTZ,
  sales_end_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, name)
);

CREATE TABLE IF NOT EXISTS public.bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_reference TEXT NOT NULL UNIQUE,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled', 'refunded', 'pending')),
  total_amount_cents INTEGER NOT NULL CHECK (total_amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  attendee_name TEXT NOT NULL,
  attendee_email TEXT NOT NULL,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.booking_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  ticket_type_id UUID NOT NULL REFERENCES public.ticket_types(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  booking_item_id UUID NOT NULL REFERENCES public.booking_items(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE RESTRICT,
  ticket_type_id UUID NOT NULL REFERENCES public.ticket_types(id) ON DELETE RESTRICT,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ticket_number TEXT NOT NULL UNIQUE,
  qr_payload TEXT NOT NULL,
  holder_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'used', 'cancelled', 'revoked')),
  checked_in_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID,
  actor_email_snapshot TEXT NOT NULL DEFAULT 'system',
  actor_role_snapshot TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  target_user_id UUID,
  target_user_snapshot JSONB,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID,
  user_email TEXT,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  description TEXT NOT NULL,
  ip_address TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.login_activity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID,
  email TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed', 'mfa_challenge', 'mfa_verified', 'mfa_failed', 'rate_limited', 'logout')),
  auth_method TEXT NOT NULL DEFAULT 'password',
  aal_level TEXT NOT NULL DEFAULT 'aal1',
  ip_address TEXT,
  user_agent TEXT,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.mfa_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.mfa_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier TEXT NOT NULL UNIQUE,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.security_demo_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sample_label TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role_name TEXT NOT NULL,
  hashing_algorithm TEXT NOT NULL DEFAULT 'Argon2id',
  argon2_memory_kb INTEGER NOT NULL DEFAULT 65536,
  argon2_iterations INTEGER NOT NULL DEFAULT 3,
  argon2_parallelism INTEGER NOT NULL DEFAULT 1,
  salt_hex TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  pepper_applied BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  password_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.backup_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_name TEXT NOT NULL,
  backup_type TEXT NOT NULL DEFAULT 'full_manual' CHECK (backup_type IN ('full_manual', 'pre_restore', 'scheduled')),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'failed', 'restored', 'verified')),
  storage_path TEXT NOT NULL,
  encryption_algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM',
  checksum_sha256 TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  row_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  encrypted_payload TEXT,
  created_by UUID,
  created_by_email TEXT NOT NULL DEFAULT 'system',
  restored_at TIMESTAMPTZ,
  restored_by UUID,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.system_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  setting_key TEXT NOT NULL UNIQUE,
  setting_value JSONB NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  description TEXT NOT NULL DEFAULT '',
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.restore_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  settings_snapshot JSONB NOT NULL,
  feature_flags_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID,
  created_by_email TEXT NOT NULL DEFAULT 'system',
  last_restored_at TIMESTAMPTZ,
  last_restored_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_status ON public.profiles(account_status);
CREATE INDEX IF NOT EXISTS idx_user_roles_user_id ON public.user_roles(user_id);
CREATE INDEX IF NOT EXISTS idx_events_status_starts ON public.events(status, starts_at);
CREATE INDEX IF NOT EXISTS idx_events_organizer ON public.events(organizer_id);
CREATE INDEX IF NOT EXISTS idx_ticket_types_event_id ON public.ticket_types(event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON public.bookings(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_event_id ON public.bookings(event_id);
CREATE INDEX IF NOT EXISTS idx_tickets_booking_id ON public.tickets(booking_id);
CREATE INDEX IF NOT EXISTS idx_tickets_user_id ON public.tickets(user_id);
CREATE INDEX IF NOT EXISTS idx_tickets_number ON public.tickets(ticket_number);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target_user ON public.audit_logs(target_user_id);
CREATE INDEX IF NOT EXISTS idx_security_events_created_at ON public.security_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_activity_user_created ON public.login_activity(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user ON public.mfa_recovery_codes(user_id);
CREATE INDEX IF NOT EXISTS idx_backup_records_created ON public.backup_records(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_restore_points_created ON public.restore_points(created_at DESC);

-- =============================================================================
-- PART 2: TRIGGERS, RBAC HELPERS & ATOMIC BOOKING RPCS
-- =============================================================================

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_events_updated_at ON public.events;
CREATE TRIGGER trg_events_updated_at BEFORE UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_ticket_types_updated_at ON public.ticket_types;
CREATE TRIGGER trg_ticket_types_updated_at BEFORE UPDATE ON public.ticket_types FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_bookings_updated_at ON public.bookings;
CREATE TRIGGER trg_bookings_updated_at BEFORE UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_system_settings_updated_at ON public.system_settings;
CREATE TRIGGER trg_system_settings_updated_at BEFORE UPDATE ON public.system_settings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are strictly immutable and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  default_role_id UUID;
BEGIN
  INSERT INTO public.profiles (id, email, full_name, account_status)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', split_part(NEW.email, '@', 1)),
    'active'
  )
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

  SELECT id INTO default_role_id FROM public.roles WHERE name = 'user' LIMIT 1;
  IF default_role_id IS NOT NULL THEN
    INSERT INTO public.user_roles (user_id, role_id)
    VALUES (NEW.id, default_role_id)
    ON CONFLICT (user_id, role_id) DO NOTHING;
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, actor_email_snapshot, actor_role_snapshot, action, resource_type, resource_id, target_user_id, target_user_snapshot, metadata
  ) VALUES (
    NEW.id, NEW.email, 'user', 'USER_REGISTERED', 'profile', NEW.id::text, NEW.id,
    jsonb_build_object('email', NEW.email),
    jsonb_build_object('provider', COALESCE(NEW.raw_app_meta_data ->> 'provider', 'email'))
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE FUNCTION public.get_user_role(uid UUID)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.name FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
  WHERE ur.user_id = uid ORDER BY r.hierarchy_level DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.has_role(uid UUID, role_names TEXT[])
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = uid AND r.name = ANY(role_names)
  );
$$;

CREATE OR REPLACE FUNCTION public.has_permission(uid UUID, perm_code TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_id = ur.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = uid AND p.code = perm_code
  );
$$;

CREATE OR REPLACE FUNCTION public.current_aal()
RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal', 'aal1');
$$;

CREATE OR REPLACE FUNCTION public.is_mfa_satisfied()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN FALSE
    WHEN EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.account_status = 'suspended') THEN FALSE
    WHEN EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND (p.mfa_enabled = TRUE OR p.mfa_enforced = TRUE))
      THEN (COALESCE(auth.jwt() ->> 'aal', 'aal1') = 'aal2')
    ELSE TRUE
  END;
$$;

CREATE OR REPLACE FUNCTION public.create_secure_booking(
  p_event_id UUID, p_items JSONB, p_attendee_name TEXT, p_attendee_email TEXT
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_user_role TEXT;
  v_event RECORD;
  v_item JSONB;
  v_ticket_type RECORD;
  v_qty INTEGER;
  v_total_qty INTEGER := 0;
  v_existing_qty INTEGER := 0;
  v_total_cents INTEGER := 0;
  v_booking_id UUID;
  v_booking_ref TEXT;
  v_booking_item_id UUID;
  v_i INTEGER;
  v_ticket_number TEXT;
  v_qr_payload TEXT;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF NOT public.is_mfa_satisfied() THEN RAISE EXCEPTION 'Two-factor authentication verification (AAL2) is required before booking tickets.'; END IF;

  SELECT * INTO v_event FROM public.events WHERE id = p_event_id AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'Event is unavailable or not published'; END IF;
  IF jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'At least one ticket item must be selected'; END IF;

  SELECT COALESCE(SUM(bi.quantity), 0) INTO v_existing_qty
  FROM public.bookings b JOIN public.booking_items bi ON bi.booking_id = b.id
  WHERE b.user_id = v_user_id AND b.event_id = p_event_id AND b.status = 'confirmed';

  v_booking_ref := 'VPB-' || to_char(NOW(), 'YYYYMMDD') || '-' || upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 6));

  INSERT INTO public.bookings (booking_reference, user_id, event_id, status, total_amount_cents, currency, attendee_name, attendee_email)
  VALUES (v_booking_ref, v_user_id, p_event_id, 'confirmed', 0, 'USD', p_attendee_name, p_attendee_email)
  RETURNING id INTO v_booking_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item ->> 'quantity')::INTEGER;
    IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'Invalid ticket quantity'; END IF;

    SELECT * INTO v_ticket_type FROM public.ticket_types
    WHERE id = (v_item ->> 'ticket_type_id')::UUID AND event_id = p_event_id AND is_active = TRUE FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Selected ticket category is unavailable'; END IF;
    IF v_qty > v_ticket_type.max_per_order THEN RAISE EXCEPTION 'Quantity exceeds max per order (%) for %', v_ticket_type.max_per_order, v_ticket_type.name; END IF;
    IF v_ticket_type.available_quantity < v_qty THEN RAISE EXCEPTION 'Insufficient ticket inventory for %', v_ticket_type.name; END IF;

    v_total_qty := v_total_qty + v_qty;
    IF (v_existing_qty + v_total_qty) > v_event.max_tickets_per_user THEN
      RAISE EXCEPTION 'Booking exceeds per-user limit of % tickets for this event', v_event.max_tickets_per_user;
    END IF;

    UPDATE public.ticket_types SET available_quantity = available_quantity - v_qty WHERE id = v_ticket_type.id;
    v_total_cents := v_total_cents + (v_ticket_type.price_cents * v_qty);

    INSERT INTO public.booking_items (booking_id, ticket_type_id, quantity, unit_price_cents, subtotal_cents)
    VALUES (v_booking_id, v_ticket_type.id, v_qty, v_ticket_type.price_cents, v_ticket_type.price_cents * v_qty)
    RETURNING id INTO v_booking_item_id;

    FOR v_i IN 1..v_qty LOOP
      v_ticket_number := 'TKT-' || to_char(NOW(), 'YYYYMMDD') || '-' || upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 8));
      v_qr_payload := jsonb_build_object(
        'ticket_number', v_ticket_number, 'booking_reference', v_booking_ref,
        'event_id', p_event_id, 'ticket_type', v_ticket_type.name, 'holder', p_attendee_name
      )::text;

      INSERT INTO public.tickets (booking_id, booking_item_id, event_id, ticket_type_id, user_id, ticket_number, qr_payload, holder_name, status)
      VALUES (v_booking_id, v_booking_item_id, p_event_id, v_ticket_type.id, v_user_id, v_ticket_number, v_qr_payload, p_attendee_name, 'valid');
    END LOOP;
  END LOOP;

  UPDATE public.bookings SET total_amount_cents = v_total_cents WHERE id = v_booking_id;
  v_user_role := COALESCE(public.get_user_role(v_user_id), 'user');

  INSERT INTO public.audit_logs (actor_id, actor_email_snapshot, actor_role_snapshot, action, resource_type, resource_id, target_user_id, metadata)
  VALUES (v_user_id, p_attendee_email, v_user_role, 'BOOKING_CREATED', 'booking', v_booking_id::text, v_user_id,
    jsonb_build_object('booking_reference', v_booking_ref, 'event_id', p_event_id, 'ticket_count', v_total_qty, 'total_amount_cents', v_total_cents));

  RETURN jsonb_build_object('booking_id', v_booking_id, 'booking_reference', v_booking_ref, 'total_amount_cents', v_total_cents, 'ticket_count', v_total_qty);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_secure_booking(p_booking_id UUID, p_reason TEXT DEFAULT 'Cancelled by user')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_booking RECORD;
  v_item RECORD;
  v_actor_email TEXT;
  v_actor_role TEXT;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF NOT public.is_mfa_satisfied() THEN RAISE EXCEPTION 'Two-factor authentication verification required'; END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Booking not found'; END IF;
  IF v_booking.user_id <> v_user_id AND NOT public.has_role(v_user_id, ARRAY['super_admin', 'admin']) THEN
    RAISE EXCEPTION 'Unauthorized to cancel this booking';
  END IF;
  IF v_booking.status <> 'confirmed' THEN RAISE EXCEPTION 'Only confirmed bookings can be cancelled'; END IF;

  FOR v_item IN SELECT * FROM public.booking_items WHERE booking_id = p_booking_id LOOP
    UPDATE public.ticket_types SET available_quantity = LEAST(total_quantity, available_quantity + v_item.quantity)
    WHERE id = v_item.ticket_type_id;
  END LOOP;

  UPDATE public.bookings SET status = 'cancelled', cancelled_at = NOW(), cancellation_reason = p_reason WHERE id = p_booking_id;
  UPDATE public.tickets SET status = 'cancelled' WHERE booking_id = p_booking_id;

  SELECT email INTO v_actor_email FROM public.profiles WHERE id = v_user_id;
  v_actor_role := COALESCE(public.get_user_role(v_user_id), 'user');

  INSERT INTO public.audit_logs (actor_id, actor_email_snapshot, actor_role_snapshot, action, resource_type, resource_id, target_user_id, reason, metadata)
  VALUES (v_user_id, COALESCE(v_actor_email, 'unknown'), v_actor_role, 'BOOKING_CANCELLED', 'booking', p_booking_id::text, v_booking.user_id, p_reason,
    jsonb_build_object('booking_reference', v_booking.booking_reference));

  RETURN jsonb_build_object('booking_id', p_booking_id, 'status', 'cancelled');
END;
$$;

-- =============================================================================
-- PART 3: ROW LEVEL SECURITY (RLS) POLICIES
-- =============================================================================

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mfa_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_demo_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restore_points ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users read roles" ON public.roles;
CREATE POLICY "Authenticated users read roles" ON public.roles FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Authenticated users read permissions" ON public.permissions;
CREATE POLICY "Authenticated users read permissions" ON public.permissions FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Authenticated users read role_permissions" ON public.role_permissions;
CREATE POLICY "Authenticated users read role_permissions" ON public.role_permissions FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Users read own profile or admins read all" ON public.profiles;
CREATE POLICY "Users read own profile or admins read all" ON public.profiles
  FOR SELECT USING (auth.uid() = id OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied()));

DROP POLICY IF EXISTS "Users update own non-privileged profile fields" ON public.profiles;
CREATE POLICY "Users update own non-privileged profile fields" ON public.profiles
  FOR UPDATE USING (auth.uid() = id AND public.is_mfa_satisfied())
  WITH CHECK (auth.uid() = id AND account_status = (SELECT p.account_status FROM public.profiles p WHERE p.id = auth.uid()));

DROP POLICY IF EXISTS "Super admins update any profile" ON public.profiles;
CREATE POLICY "Super admins update any profile" ON public.profiles
  FOR UPDATE USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Users read own role or admins read all" ON public.user_roles;
CREATE POLICY "Users read own role or admins read all" ON public.user_roles
  FOR SELECT USING (auth.uid() = user_id OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied()));

DROP POLICY IF EXISTS "Super admins manage user roles" ON public.user_roles;
CREATE POLICY "Super admins manage user roles" ON public.user_roles
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Public read event categories" ON public.event_categories;
CREATE POLICY "Public read event categories" ON public.event_categories FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "Admins manage event categories" ON public.event_categories;
CREATE POLICY "Admins manage event categories" ON public.event_categories
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Public read published events" ON public.events;
CREATE POLICY "Public read published events" ON public.events
  FOR SELECT USING (
    status = 'published'
    OR (organizer_id = auth.uid() AND public.has_role(auth.uid(), ARRAY['event_manager']) AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
  );

DROP POLICY IF EXISTS "Admins and event managers insert events" ON public.events;
CREATE POLICY "Admins and event managers insert events" ON public.events
  FOR INSERT WITH CHECK (public.has_role(auth.uid(), ARRAY['super_admin', 'admin', 'event_manager']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Admins or assigned event managers update events" ON public.events;
CREATE POLICY "Admins or assigned event managers update events" ON public.events
  FOR UPDATE USING (
    (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
    OR (organizer_id = auth.uid() AND public.has_role(auth.uid(), ARRAY['event_manager']) AND public.is_mfa_satisfied())
  );

DROP POLICY IF EXISTS "Admins delete events" ON public.events;
CREATE POLICY "Admins delete events" ON public.events
  FOR DELETE USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Public read active ticket types for published events" ON public.ticket_types;
CREATE POLICY "Public read active ticket types for published events" ON public.ticket_types
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.events e WHERE e.id = ticket_types.event_id AND (
        e.status = 'published'
        OR (e.organizer_id = auth.uid() AND public.has_role(auth.uid(), ARRAY['event_manager']))
        OR public.has_role(auth.uid(), ARRAY['super_admin', 'admin'])
      )
    )
  );

DROP POLICY IF EXISTS "Admins and assigned event managers manage ticket types" ON public.ticket_types;
CREATE POLICY "Admins and assigned event managers manage ticket types" ON public.ticket_types
  FOR ALL USING (
    public.is_mfa_satisfied() AND (
      public.has_role(auth.uid(), ARRAY['super_admin', 'admin'])
      OR EXISTS (SELECT 1 FROM public.events e WHERE e.id = ticket_types.event_id AND e.organizer_id = auth.uid() AND public.has_role(auth.uid(), ARRAY['event_manager']))
    )
  );

DROP POLICY IF EXISTS "Users read own bookings or admins/managers read authorized" ON public.bookings;
CREATE POLICY "Users read own bookings or admins/managers read authorized" ON public.bookings
  FOR SELECT USING (
    (auth.uid() = user_id AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['event_manager']) AND public.is_mfa_satisfied() AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = bookings.event_id AND e.organizer_id = auth.uid()))
  );

DROP POLICY IF EXISTS "Users read own booking items or admins read all" ON public.booking_items;
CREATE POLICY "Users read own booking items or admins read all" ON public.booking_items
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = booking_items.booking_id AND ((b.user_id = auth.uid() AND public.is_mfa_satisfied()) OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())))
  );

DROP POLICY IF EXISTS "Users read own tickets or admins/managers read authorized" ON public.tickets;
CREATE POLICY "Users read own tickets or admins/managers read authorized" ON public.tickets
  FOR SELECT USING (
    (auth.uid() = user_id AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['event_manager']) AND public.is_mfa_satisfied() AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = tickets.event_id AND e.organizer_id = auth.uid()))
  );

DROP POLICY IF EXISTS "Admins read audit logs" ON public.audit_logs;
CREATE POLICY "Admins read audit logs" ON public.audit_logs
  FOR SELECT USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Authenticated users insert own audit logs" ON public.audit_logs;
CREATE POLICY "Authenticated users insert own audit logs" ON public.audit_logs
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Admins read security events" ON public.security_events;
CREATE POLICY "Admins read security events" ON public.security_events
  FOR SELECT USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Users read own login activity or admins read all" ON public.login_activity;
CREATE POLICY "Users read own login activity or admins read all" ON public.login_activity
  FOR SELECT USING ((auth.uid() = user_id AND public.is_mfa_satisfied()) OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied()));

DROP POLICY IF EXISTS "Users read own mfa recovery code metadata" ON public.mfa_recovery_codes;
CREATE POLICY "Users read own mfa recovery code metadata" ON public.mfa_recovery_codes
  FOR SELECT USING (auth.uid() = user_id AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Authenticated users read synthetic security demo accounts" ON public.security_demo_accounts;
CREATE POLICY "Authenticated users read synthetic security demo accounts" ON public.security_demo_accounts
  FOR SELECT USING (auth.uid() IS NOT NULL AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Super admins manage backup records" ON public.backup_records;
CREATE POLICY "Super admins manage backup records" ON public.backup_records
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Super admins manage restore points" ON public.restore_points;
CREATE POLICY "Super admins manage restore points" ON public.restore_points
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin']) AND public.is_mfa_satisfied());

DROP POLICY IF EXISTS "Public read non-sensitive system settings" ON public.system_settings;
CREATE POLICY "Public read non-sensitive system settings" ON public.system_settings FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "Super admins update system settings" ON public.system_settings;
CREATE POLICY "Super admins update system settings" ON public.system_settings
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

-- =============================================================================
-- PART 4: PRIVATE STORAGE BUCKET FOR ENCRYPTED BACKUPS
-- =============================================================================
INSERT INTO storage.buckets (id, name, public)
VALUES ('secure-backups', 'secure-backups', FALSE)
ON CONFLICT (id) DO NOTHING;

-- =============================================================================
-- PART 5: SEED DATA (ROLES, PERMISSIONS, EVENTS, SETTINGS & SYNTHETIC DEMO)
-- =============================================================================

INSERT INTO public.roles (name, display_name, description, hierarchy_level) VALUES
  ('super_admin', 'Super Administrator', 'Full platform control including RBAC, security monitoring, encrypted backups, and configuration restore points.', 100),
  ('admin', 'Administrator', 'Manage events, ticket tiers, bookings, user statuses, and review audit logs.', 75),
  ('event_manager', 'Event Manager', 'Create and manage assigned events, monitor ticket inventory, and inspect event bookings.', 50),
  ('user', 'Normal User', 'Browse published events, book tickets, manage QR passes, and configure personal 2FA.', 10)
ON CONFLICT (name) DO NOTHING;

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

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p WHERE r.name = 'super_admin' ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p
WHERE r.name = 'admin' AND p.code IN (
  'events.browse', 'events.create', 'events.edit_own', 'events.edit_all', 'events.delete',
  'tickets.book', 'bookings.view_own', 'bookings.view_all', 'bookings.cancel_any',
  'users.view_all', 'users.suspend', 'audit.view', 'security.manage'
) ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p
WHERE r.name = 'event_manager' AND p.code IN ('events.browse', 'events.create', 'events.edit_own', 'tickets.book', 'bookings.view_own')
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM public.roles r, public.permissions p
WHERE r.name = 'user' AND p.code IN ('events.browse', 'tickets.book', 'bookings.view_own')
ON CONFLICT DO NOTHING;

INSERT INTO public.event_categories (id, slug, name, description) VALUES
  ('11111111-1111-4111-8111-111111111101', 'symphony-music', 'Symphony & Live Concert', 'Orchestral performances, chamber recitals, and acoustic hall concerts.'),
  ('11111111-1111-4111-8111-111111111102', 'tech-summit', 'Technology & AI Summit', 'Executive keynotes, engineering symposia, and product showcases.'),
  ('11111111-1111-4111-8111-111111111103', 'security-forum', 'Security & Infrastructure Forum', 'Applied cryptography, identity engineering, and cloud architecture forums.'),
  ('11111111-1111-4111-8111-111111111104', 'architecture-design', 'Architecture & Design', 'Biennale exhibitions, spatial design talks, and curatorial previews.')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.events (
  id, category_id, title, slug, summary, description, venue_name, venue_address, city,
  starts_at, ends_at, banner_url, status, max_tickets_per_user, is_featured
) VALUES
  (
    '22222222-2222-4222-8222-222222222201', '11111111-1111-4111-8111-111111111101',
    'Nordic Philharmonic Winter Gala', 'nordic-philharmonic-winter-gala',
    'An evening of Mahler and contemporary Nordic orchestral works in the Main Timber Hall.',
    'Experience a full 90-piece symphony orchestra performing under acoustic timber canopies. Includes pre-concert conductor briefing for Orchestra Circle pass holders and digital QR entry verification at all North and East pavilion gates.',
    'Meridian Concert Hall', '420 Harbor Boulevard', 'San Francisco, CA',
    '2026-12-18T19:30:00Z', '2026-12-18T22:30:00Z',
    '/src/assets/images/event_symphony_night_1795882972863.jpg', 'published', 6, TRUE
  ),
  (
    '22222222-2222-4222-8222-222222222202', '11111111-1111-4111-8111-111111111102',
    'Global Systems & AI Engineering Symposium', 'global-systems-ai-symposium',
    'Two-day technical conference covering distributed databases, applied cryptography, and production AI.',
    'Join principal engineers and systems researchers for deep-dive architectural sessions, live benchmark reviews, and hands-on security workshops. Every badge is cryptographically bound to the attendee identity.',
    'Civic Auditorium West', '1800 Market Street', 'Seattle, WA',
    '2027-01-22T09:00:00Z', '2027-01-23T18:00:00Z',
    '/src/assets/images/event_tech_summit_1795882972433.jpg', 'published', 4, TRUE
  ),
  (
    '22222222-2222-4222-8222-222222222203', '11111111-1111-4111-8111-111111111103',
    'Zero-Trust Identity & Authentication Forum', 'zero-trust-identity-forum',
    'Practical workshops on FIDO2, TOTP MFA, Row Level Security, and resilient backup recovery.',
    'Designed for security architects and platform leads. Sessions walk through real-world PostgreSQL RLS hardening, Argon2id memory-hard password architectures, and zero-downtime disaster recovery drills.',
    'Glass Atrium Pavilion', '900 Congress Avenue', 'Austin, TX',
    '2027-02-11T08:30:00Z', '2027-02-11T17:30:00Z',
    '/src/assets/images/event_cyber_forum_1795882973241.jpg', 'published', 6, FALSE
  ),
  (
    '22222222-2222-4222-8222-222222222204', '11111111-1111-4111-8111-111111111104',
    'Contemporary Architecture & Spatial Biennale', 'contemporary-architecture-biennale',
    'Curated museum exhibition featuring structural timber models, urban daylight studies, and evening lectures.',
    'Timed-entry museum admission with access to all four daylight galleries, archival blueprint rooms, and the evening keynote lecture series by visiting architectural fellows.',
    'Kunsthalle Travertine Wing', '75 Museum Way', 'Chicago, IL',
    '2027-03-05T10:00:00Z', '2027-03-05T20:00:00Z',
    '/src/assets/images/event_design_biennale_1795882973132.jpg', 'published', 6, FALSE
  )
ON CONFLICT (slug) DO NOTHING;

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
  '{"security.mfa_policy": {"enforce_for_admins": true, "allow_recovery_codes": true, "totp_window_seconds": 30, "max_failed_attempts": 5, "lockout_minutes": 15}, "booking.limits": {"default_max_tickets_per_user": 6, "allow_user_cancellation": true, "cancellation_cutoff_hours": 24}}'::jsonb,
  '{"public_registration_enabled": true, "email_verification_required": true, "maintenance_mode": false, "security_lab_enabled": true}'::jsonb,
  'system-bootstrap'
) ON CONFLICT (id) DO NOTHING;

INSERT INTO public.security_demo_accounts (
  id, sample_label, email, role_name, hashing_algorithm, argon2_memory_kb, argon2_iterations, argon2_parallelism, salt_hex, password_hash, pepper_applied
) VALUES
  ('55555555-5555-4555-8555-555555555501', 'Sample Super Admin (Synthetic)', 'superadmin.demo@vanguardpass.example', 'super_admin', 'Argon2id', 65536, 3, 1, '9f4c2a81e7b03d14c6a58e2f01947b33', '$argon2id$v=19$m=65536,t=3,p=1$mUwqgeewPRTGpY4vAZR7Mw$dK8pL2xV9nQ4mR7wT1zB6cF3hJ5kN8sP0uW2yZ4aC6e', TRUE),
  ('55555555-5555-4555-8555-555555555502', 'Sample Administrator (Synthetic)', 'admin.demo@vanguardpass.example', 'admin', 'Argon2id', 65536, 3, 1, '3b7e19d40a5c882f61e04d9b72a31c55', '$argon2id$v=19$m=65536,t=3,p=1$O34Z1ApciC9h4E2bcqMcVQ$qR9tU2wX5zB8dF1hJ4kM7pS0vY3aC6eG9iL2nP5rT8u', TRUE),
  ('55555555-5555-4555-8555-555555555503', 'Sample Event Manager (Synthetic)', 'manager.demo@vanguardpass.example', 'event_manager', 'Argon2id', 65536, 3, 1, 'c418a7f2590e6b3d82f10c4a9e753d11', '$argon2id$v=19$m=65536,t=3,p=1$xBin8lkOaz2C8QxKnnU9EQ$zA3cE6gI9kM2oQ5sU8wY1bD4fH7jL0nP3rT6vX9zB2d', TRUE),
  ('55555555-5555-4555-8555-555555555504', 'Sample Normal User (Synthetic)', 'user.demo@vanguardpass.example', 'user', 'Argon2id', 65536, 3, 1, '7a09e5c31b842f6d90c31a7e5b428f99', '$argon2id$v=19$m=65536,t=3,p=1$egnlwxuEL22Qwxp+W0KPmQ$kN4pQ7sT0vW3yZ6bD9fG2hJ5lM8oR1uX4zA7cE0gI3k', TRUE)
ON CONFLICT (email) DO NOTHING;
