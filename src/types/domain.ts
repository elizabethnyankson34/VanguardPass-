export type RoleName = 'super_admin' | 'admin' | 'event_manager' | 'user';

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  organization: string | null;
  account_status: 'active' | 'suspended' | 'pending_verification';
  mfa_enabled: boolean;
  mfa_enforced: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EventCategory {
  id: string;
  slug: string;
  name: string;
  description: string;
}

export interface TicketType {
  id: string;
  event_id: string;
  name: string;
  description: string;
  price_cents: number;
  currency: string;
  total_quantity: number;
  available_quantity: number;
  max_per_order: number;
  is_active: boolean;
}

export interface EventRecord {
  id: string;
  category_id: string;
  organizer_id: string | null;
  title: string;
  slug: string;
  summary: string;
  description: string;
  venue_name: string;
  venue_address: string;
  city: string;
  starts_at: string;
  ends_at: string;
  banner_url: string;
  status: 'draft' | 'published' | 'cancelled' | 'archived';
  max_tickets_per_user: number;
  is_featured: boolean;
  event_categories?: EventCategory;
  ticket_types?: TicketType[];
}

export interface TicketRecord {
  id: string;
  booking_id: string;
  event_id: string;
  ticket_type_id: string;
  ticket_number: string;
  qr_payload: string;
  holder_name: string;
  status: 'valid' | 'used' | 'cancelled' | 'revoked';
  created_at: string;
  ticket_types?: { name: string; price_cents: number };
}

export interface BookingRecord {
  id: string;
  booking_reference: string;
  user_id: string | null;
  event_id: string;
  status: 'confirmed' | 'cancelled' | 'refunded' | 'pending';
  total_amount_cents: number;
  currency: string;
  attendee_name: string;
  attendee_email: string;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  created_at: string;
  events?: {
    id: string;
    title: string;
    starts_at: string;
    venue_name: string;
    city: string;
    banner_url: string;
  };
  booking_items?: Array<{
    id: string;
    quantity: number;
    unit_price_cents: number;
    subtotal_cents: number;
    ticket_types?: { name: string };
  }>;
  tickets?: TicketRecord[];
}

export interface AuditLogRecord {
  id: string;
  actor_id: string | null;
  actor_email_snapshot: string;
  actor_role_snapshot: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  target_user_id: string | null;
  target_user_snapshot: Record<string, unknown> | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  ip_address: string | null;
  created_at: string;
}

export interface SecurityEventRecord {
  id: string;
  user_id: string | null;
  user_email: string | null;
  event_type: string;
  severity: 'info' | 'warning' | 'critical';
  description: string;
  ip_address: string | null;
  created_at: string;
}

export interface LoginActivityRecord {
  id: string;
  user_id: string | null;
  email: string;
  outcome: 'success' | 'failed' | 'mfa_challenge' | 'mfa_verified' | 'mfa_failed' | 'rate_limited' | 'logout';
  auth_method: string;
  aal_level: string;
  ip_address: string | null;
  failure_reason: string | null;
  created_at: string;
}

export interface BackupRecord {
  id: string;
  backup_name: string;
  backup_type: 'full_manual' | 'pre_restore' | 'scheduled';
  status: 'completed' | 'failed' | 'restored' | 'verified';
  storage_path: string;
  encryption_algorithm: string;
  checksum_sha256: string;
  size_bytes: number;
  row_counts: Record<string, number>;
  created_by_email: string;
  restored_at: string | null;
  notes: string | null;
  created_at: string;
}

export interface RestorePointRecord {
  id: string;
  name: string;
  description: string;
  settings_snapshot: Record<string, unknown>;
  feature_flags_snapshot: Record<string, unknown>;
  created_by_email: string;
  last_restored_at: string | null;
  created_at: string;
}

export interface SystemSettingRecord {
  id: string;
  setting_key: string;
  setting_value: Record<string, unknown>;
  category: string;
  description: string;
  updated_at: string;
}

export interface SecurityDemoAccount {
  id: string;
  sample_label: string;
  email: string;
  role_name: string;
  hashing_algorithm: string;
  argon2_memory_kb: number;
  argon2_iterations: number;
  argon2_parallelism: number;
  salt_hex: string;
  password_hash: string;
  pepper_applied: boolean;
  created_at: string;
  password_updated_at: string;
}
