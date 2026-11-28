-- =============================================================================
-- VanguardPass Secure Ticket Booking System
-- Migration 002: Triggers, Atomic Booking RPCs, RBAC Helpers & RLS Policies
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Timestamp & Immutability Triggers
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_events_updated_at ON public.events;
CREATE TRIGGER trg_events_updated_at
  BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_ticket_types_updated_at ON public.ticket_types;
CREATE TRIGGER trg_ticket_types_updated_at
  BEFORE UPDATE ON public.ticket_types
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_bookings_updated_at ON public.bookings;
CREATE TRIGGER trg_bookings_updated_at
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_system_settings_updated_at ON public.system_settings;
CREATE TRIGGER trg_system_settings_updated_at
  BEFORE UPDATE ON public.system_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Immutable Audit Logs: prevent any UPDATE or DELETE at the database engine level
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are strictly immutable and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- -----------------------------------------------------------------------------
-- 2. Automatic Profile & Default Role Provisioning on Auth Signup
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email;

  SELECT id INTO default_role_id FROM public.roles WHERE name = 'user' LIMIT 1;

  IF default_role_id IS NOT NULL THEN
    INSERT INTO public.user_roles (user_id, role_id)
    VALUES (NEW.id, default_role_id)
    ON CONFLICT (user_id, role_id) DO NOTHING;
  END IF;

  INSERT INTO public.audit_logs (
    actor_id,
    actor_email_snapshot,
    actor_role_snapshot,
    action,
    resource_type,
    resource_id,
    target_user_id,
    target_user_snapshot,
    metadata
  ) VALUES (
    NEW.id,
    NEW.email,
    'user',
    'USER_REGISTERED',
    'profile',
    NEW.id::text,
    NEW.id,
    jsonb_build_object('email', NEW.email),
    jsonb_build_object('provider', COALESCE(NEW.raw_app_meta_data ->> 'provider', 'email'))
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- -----------------------------------------------------------------------------
-- 3. RBAC & MFA Assurance Helper Functions (SECURITY DEFINER)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_user_role(uid UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.name
  FROM public.user_roles ur
  JOIN public.roles r ON r.id = ur.role_id
  WHERE ur.user_id = uid
  ORDER BY r.hierarchy_level DESC
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.has_role(uid UUID, role_names TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = uid
      AND r.name = ANY(role_names)
  );
$$;

CREATE OR REPLACE FUNCTION public.has_permission(uid UUID, perm_code TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_id = ur.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = uid
      AND p.code = perm_code
  );
$$;

CREATE OR REPLACE FUNCTION public.current_aal()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal', 'aal1');
$$;

-- Enforces that if a user has MFA enabled (or enforced), AAL2 is required for protected operations.
CREATE OR REPLACE FUNCTION public.is_mfa_satisfied()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN FALSE
    WHEN EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.account_status = 'suspended'
    ) THEN FALSE
    WHEN EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND (p.mfa_enabled = TRUE OR p.mfa_enforced = TRUE)
    ) THEN (COALESCE(auth.jwt() ->> 'aal', 'aal1') = 'aal2')
    ELSE TRUE
  END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Atomic Ticket Booking & Cancellation RPCs
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_secure_booking(
  p_event_id UUID,
  p_items JSONB,
  p_attendee_name TEXT,
  p_attendee_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_mfa_satisfied() THEN
    RAISE EXCEPTION 'Two-factor authentication verification (AAL2) is required before booking tickets.';
  END IF;

  SELECT * INTO v_event FROM public.events WHERE id = p_event_id AND status = 'published';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event is unavailable or not published';
  END IF;

  IF jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one ticket item must be selected';
  END IF;

  SELECT COALESCE(SUM(bi.quantity), 0) INTO v_existing_qty
  FROM public.bookings b
  JOIN public.booking_items bi ON bi.booking_id = b.id
  WHERE b.user_id = v_user_id
    AND b.event_id = p_event_id
    AND b.status = 'confirmed';

  v_booking_ref := 'VPB-' || to_char(NOW(), 'YYYYMMDD') || '-' || upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 6));

  INSERT INTO public.bookings (
    booking_reference,
    user_id,
    event_id,
    status,
    total_amount_cents,
    currency,
    attendee_name,
    attendee_email
  ) VALUES (
    v_booking_ref,
    v_user_id,
    p_event_id,
    'confirmed',
    0,
    'USD',
    p_attendee_name,
    p_attendee_email
  ) RETURNING id INTO v_booking_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item ->> 'quantity')::INTEGER;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'Invalid ticket quantity';
    END IF;

    SELECT * INTO v_ticket_type
    FROM public.ticket_types
    WHERE id = (v_item ->> 'ticket_type_id')::UUID
      AND event_id = p_event_id
      AND is_active = TRUE
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected ticket category is unavailable';
    END IF;

    IF v_qty > v_ticket_type.max_per_order THEN
      RAISE EXCEPTION 'Quantity exceeds max per order (%) for %', v_ticket_type.max_per_order, v_ticket_type.name;
    END IF;

    IF v_ticket_type.available_quantity < v_qty THEN
      RAISE EXCEPTION 'Insufficient ticket inventory for %', v_ticket_type.name;
    END IF;

    v_total_qty := v_total_qty + v_qty;
    IF (v_existing_qty + v_total_qty) > v_event.max_tickets_per_user THEN
      RAISE EXCEPTION 'Booking exceeds per-user limit of % tickets for this event', v_event.max_tickets_per_user;
    END IF;

    UPDATE public.ticket_types
    SET available_quantity = available_quantity - v_qty
    WHERE id = v_ticket_type.id;

    v_total_cents := v_total_cents + (v_ticket_type.price_cents * v_qty);

    INSERT INTO public.booking_items (
      booking_id,
      ticket_type_id,
      quantity,
      unit_price_cents,
      subtotal_cents
    ) VALUES (
      v_booking_id,
      v_ticket_type.id,
      v_qty,
      v_ticket_type.price_cents,
      v_ticket_type.price_cents * v_qty
    ) RETURNING id INTO v_booking_item_id;

    FOR v_i IN 1..v_qty LOOP
      v_ticket_number := 'TKT-' || to_char(NOW(), 'YYYYMMDD') || '-' || upper(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 8));
      v_qr_payload := jsonb_build_object(
        'ticket_number', v_ticket_number,
        'booking_reference', v_booking_ref,
        'event_id', p_event_id,
        'ticket_type', v_ticket_type.name,
        'holder', p_attendee_name
      )::text;

      INSERT INTO public.tickets (
        booking_id,
        booking_item_id,
        event_id,
        ticket_type_id,
        user_id,
        ticket_number,
        qr_payload,
        holder_name,
        status
      ) VALUES (
        v_booking_id,
        v_booking_item_id,
        p_event_id,
        v_ticket_type.id,
        v_user_id,
        v_ticket_number,
        v_qr_payload,
        p_attendee_name,
        'valid'
      );
    END LOOP;
  END LOOP;

  UPDATE public.bookings
  SET total_amount_cents = v_total_cents
  WHERE id = v_booking_id;

  v_user_role := COALESCE(public.get_user_role(v_user_id), 'user');

  INSERT INTO public.audit_logs (
    actor_id,
    actor_email_snapshot,
    actor_role_snapshot,
    action,
    resource_type,
    resource_id,
    target_user_id,
    metadata
  ) VALUES (
    v_user_id,
    p_attendee_email,
    v_user_role,
    'BOOKING_CREATED',
    'booking',
    v_booking_id::text,
    v_user_id,
    jsonb_build_object(
      'booking_reference', v_booking_ref,
      'event_id', p_event_id,
      'ticket_count', v_total_qty,
      'total_amount_cents', v_total_cents
    )
  );

  RETURN jsonb_build_object(
    'booking_id', v_booking_id,
    'booking_reference', v_booking_ref,
    'total_amount_cents', v_total_cents,
    'ticket_count', v_total_qty
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_secure_booking(
  p_booking_id UUID,
  p_reason TEXT DEFAULT 'Cancelled by user'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_booking RECORD;
  v_item RECORD;
  v_actor_email TEXT;
  v_actor_role TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_mfa_satisfied() THEN
    RAISE EXCEPTION 'Two-factor authentication verification required';
  END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found';
  END IF;

  IF v_booking.user_id <> v_user_id AND NOT public.has_role(v_user_id, ARRAY['super_admin', 'admin']) THEN
    RAISE EXCEPTION 'Unauthorized to cancel this booking';
  END IF;

  IF v_booking.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Only confirmed bookings can be cancelled';
  END IF;

  FOR v_item IN SELECT * FROM public.booking_items WHERE booking_id = p_booking_id
  LOOP
    UPDATE public.ticket_types
    SET available_quantity = LEAST(total_quantity, available_quantity + v_item.quantity)
    WHERE id = v_item.ticket_type_id;
  END LOOP;

  UPDATE public.bookings
  SET status = 'cancelled',
      cancelled_at = NOW(),
      cancellation_reason = p_reason
  WHERE id = p_booking_id;

  UPDATE public.tickets
  SET status = 'cancelled'
  WHERE booking_id = p_booking_id;

  SELECT email INTO v_actor_email FROM public.profiles WHERE id = v_user_id;
  v_actor_role := COALESCE(public.get_user_role(v_user_id), 'user');

  INSERT INTO public.audit_logs (
    actor_id,
    actor_email_snapshot,
    actor_role_snapshot,
    action,
    resource_type,
    resource_id,
    target_user_id,
    reason,
    metadata
  ) VALUES (
    v_user_id,
    COALESCE(v_actor_email, 'unknown'),
    v_actor_role,
    'BOOKING_CANCELLED',
    'booking',
    p_booking_id::text,
    v_booking.user_id,
    p_reason,
    jsonb_build_object('booking_reference', v_booking.booking_reference)
  );

  RETURN jsonb_build_object('booking_id', p_booking_id, 'status', 'cancelled');
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Enable Row Level Security (RLS) Across All Tables
-- -----------------------------------------------------------------------------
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

-- Roles & Permissions
CREATE POLICY "Authenticated users read roles" ON public.roles
  FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY "Authenticated users read permissions" ON public.permissions
  FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY "Authenticated users read role_permissions" ON public.role_permissions
  FOR SELECT USING (auth.uid() IS NOT NULL);

-- Profiles
CREATE POLICY "Users read own profile or admins read all" ON public.profiles
  FOR SELECT USING (
    auth.uid() = id
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
  );

CREATE POLICY "Users update own non-privileged profile fields" ON public.profiles
  FOR UPDATE USING (auth.uid() = id AND public.is_mfa_satisfied())
  WITH CHECK (
    auth.uid() = id
    AND account_status = (SELECT p.account_status FROM public.profiles p WHERE p.id = auth.uid())
  );

CREATE POLICY "Super admins update any profile" ON public.profiles
  FOR UPDATE USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

-- User Roles
CREATE POLICY "Users read own role or admins read all" ON public.user_roles
  FOR SELECT USING (
    auth.uid() = user_id
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
  );

CREATE POLICY "Super admins manage user roles" ON public.user_roles
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin']) AND public.is_mfa_satisfied());

-- Event Categories
CREATE POLICY "Public read event categories" ON public.event_categories
  FOR SELECT USING (TRUE);

CREATE POLICY "Admins manage event categories" ON public.event_categories
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());

-- Events
CREATE POLICY "Public read published events" ON public.events
  FOR SELECT USING (
    status = 'published'
    OR (organizer_id = auth.uid() AND public.has_role(auth.uid(), ARRAY['event_manager']) AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
  );

CREATE POLICY "Admins and event managers insert events" ON public.events
  FOR INSERT WITH CHECK (
    public.has_role(auth.uid(), ARRAY['super_admin', 'admin', 'event_manager'])
    AND public.is_mfa_satisfied()
  );

CREATE POLICY "Admins or assigned event managers update events" ON public.events
  FOR UPDATE USING (
    (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
    OR (organizer_id = auth.uid() AND public.has_role(auth.uid(), ARRAY['event_manager']) AND public.is_mfa_satisfied())
  );

CREATE POLICY "Admins delete events" ON public.events
  FOR DELETE USING (
    public.has_role(auth.uid(), ARRAY['super_admin', 'admin'])
    AND public.is_mfa_satisfied()
  );

-- Ticket Types
CREATE POLICY "Public read active ticket types for published events" ON public.ticket_types
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = ticket_types.event_id
        AND (
          e.status = 'published'
          OR (e.organizer_id = auth.uid() AND public.has_role(auth.uid(), ARRAY['event_manager']))
          OR public.has_role(auth.uid(), ARRAY['super_admin', 'admin'])
        )
    )
  );

CREATE POLICY "Admins and assigned event managers manage ticket types" ON public.ticket_types
  FOR ALL USING (
    public.is_mfa_satisfied() AND (
      public.has_role(auth.uid(), ARRAY['super_admin', 'admin'])
      OR EXISTS (
        SELECT 1 FROM public.events e
        WHERE e.id = ticket_types.event_id
          AND e.organizer_id = auth.uid()
          AND public.has_role(auth.uid(), ARRAY['event_manager'])
      )
    )
  );

-- Bookings, Booking Items & Tickets
CREATE POLICY "Users read own bookings or admins/managers read authorized" ON public.bookings
  FOR SELECT USING (
    (auth.uid() = user_id AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
    OR (
      public.has_role(auth.uid(), ARRAY['event_manager'])
      AND public.is_mfa_satisfied()
      AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = bookings.event_id AND e.organizer_id = auth.uid())
    )
  );

CREATE POLICY "Users read own booking items or admins read all" ON public.booking_items
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = booking_items.booking_id
        AND (
          (b.user_id = auth.uid() AND public.is_mfa_satisfied())
          OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
        )
    )
  );

CREATE POLICY "Users read own tickets or admins/managers read authorized" ON public.tickets
  FOR SELECT USING (
    (auth.uid() = user_id AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
    OR (
      public.has_role(auth.uid(), ARRAY['event_manager'])
      AND public.is_mfa_satisfied()
      AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = tickets.event_id AND e.organizer_id = auth.uid())
    )
  );

-- Audit Logs, Security Events & Login Activity (Strictly protected; no UPDATE/DELETE policies)
CREATE POLICY "Admins read audit logs" ON public.audit_logs
  FOR SELECT USING (
    public.has_role(auth.uid(), ARRAY['super_admin', 'admin'])
    AND public.is_mfa_satisfied()
  );

CREATE POLICY "Authenticated users insert own audit logs" ON public.audit_logs
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "Admins read security events" ON public.security_events
  FOR SELECT USING (
    public.has_role(auth.uid(), ARRAY['super_admin', 'admin'])
    AND public.is_mfa_satisfied()
  );

CREATE POLICY "Users read own login activity or admins read all" ON public.login_activity
  FOR SELECT USING (
    (auth.uid() = user_id AND public.is_mfa_satisfied())
    OR (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied())
  );

CREATE POLICY "Users read own mfa recovery code metadata" ON public.mfa_recovery_codes
  FOR SELECT USING (auth.uid() = user_id AND public.is_mfa_satisfied());

-- Security Demo Accounts (Synthetic demonstration records readable by authenticated users / admins)
CREATE POLICY "Authenticated users read synthetic security demo accounts" ON public.security_demo_accounts
  FOR SELECT USING (auth.uid() IS NOT NULL AND public.is_mfa_satisfied());

-- Backup Records & Restore Points (Super Admin only)
CREATE POLICY "Super admins manage backup records" ON public.backup_records
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin']) AND public.is_mfa_satisfied());

CREATE POLICY "Super admins manage restore points" ON public.restore_points
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin']) AND public.is_mfa_satisfied());

-- System Settings
CREATE POLICY "Public read non-sensitive system settings" ON public.system_settings
  FOR SELECT USING (TRUE);

CREATE POLICY "Super admins update system settings" ON public.system_settings
  FOR ALL USING (public.has_role(auth.uid(), ARRAY['super_admin', 'admin']) AND public.is_mfa_satisfied());
