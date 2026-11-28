import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { EventCategory, EventRecord } from '../types/domain';

function cleanEnvValue(val: string | undefined): string {
  return (val || '').trim().replace(/^["']|["']$/g, '').trim();
}

function normalizeSupabaseUrl(raw: string): string {
  return cleanEnvValue(raw).replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
}

const isPlaceholder = (val: string) =>
  !val || val.includes('your-project-ref') || val.includes('your-supabase-');

let activeSupabaseUrl = normalizeSupabaseUrl(import.meta.env.VITE_SUPABASE_URL || '');
let activeSupabaseAnonKey = cleanEnvValue(import.meta.env.VITE_SUPABASE_ANON_KEY || '');
let preferSameOriginProxy = false;

function buildResilientFetch(baseUrl: string): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;

    const toProxyUrl = (): string | null => {
      try {
        const parsed = new URL(targetStr);
        const base = new URL(baseUrl);
        if (parsed.origin !== base.origin) return null;
        const pathAndQuery = `${parsed.pathname}${parsed.search}`;
        if (!pathAndQuery.startsWith('/auth/v1/') && !pathAndQuery.startsWith('/rest/v1/')) {
          return null;
        }
        return `/api/supabase-proxy?path=${encodeURIComponent(pathAndQuery)}`;
      } catch {
        return null;
      }
    };

    const proxyUrl = toProxyUrl();

    const invokeProxy = async () => {
      const proxyRes = await window.fetch(proxyUrl!, init);
      const ct = (proxyRes.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        return new Response(
          JSON.stringify({
            error: 'API_ROUTING_ERROR',
            message: 'Backend /api/supabase-proxy returned HTML instead of JSON. Check deployment routing.',
          }),
          {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return proxyRes;
    };

    if (preferSameOriginProxy && proxyUrl) {
      return invokeProxy();
    }

    try {
      return await window.fetch(input, init);
    } catch (err) {
      if (proxyUrl) {
        preferSameOriginProxy = true;
        return invokeProxy();
      }
      throw err;
    }
  };
}

export async function safeJsonResponse<T = Record<string, unknown>>(
  res: Response
): Promise<{ ok: boolean; status: number; data: T | null; isHtml: boolean }> {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (ct.includes('text/html') || text.trimStart().startsWith('<')) {
    return { ok: false, status: res.status, data: null, isHtml: true };
  }
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) as T, isHtml: false };
  } catch {
    return { ok: false, status: res.status, data: null, isHtml: false };
  }
}

function createConfiguredClient(url: string, anonKey: string): SupabaseClient | null {
  if (isPlaceholder(url) || isPlaceholder(anonKey)) return null;
  return createClient(url, anonKey, {
    global: {
      fetch: buildResilientFetch(url),
    },
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  });
}

export let isSupabaseConfigured =
  !isPlaceholder(activeSupabaseUrl) && !isPlaceholder(activeSupabaseAnonKey);

export let supabase: SupabaseClient | null = createConfiguredClient(
  activeSupabaseUrl,
  activeSupabaseAnonKey
);

export function getSupabase(): SupabaseClient | null {
  return supabase;
}

let hydratePromise: Promise<boolean> | null = null;

export async function hydrateRuntimeSupabaseConfig(): Promise<boolean> {
  if (supabase && isSupabaseConfigured) return true;
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    try {
      const res = await window.fetch('/api/config/public');
      const parsed = await safeJsonResponse<{
        configured?: boolean;
        supabaseUrl?: string | null;
        supabaseAnonKey?: string | null;
      }>(res);
      if (!parsed.ok || !parsed.data?.configured || !parsed.data.supabaseUrl || !parsed.data.supabaseAnonKey) {
        return false;
      }

      activeSupabaseUrl = normalizeSupabaseUrl(parsed.data.supabaseUrl);
      activeSupabaseAnonKey = cleanEnvValue(parsed.data.supabaseAnonKey);
      const client = createConfiguredClient(activeSupabaseUrl, activeSupabaseAnonKey);
      if (!client) return false;

      supabase = client;
      isSupabaseConfigured = true;
      return true;
    } catch {
      return false;
    } finally {
      hydratePromise = null;
    }
  })();

  return hydratePromise;
}

/**
 * Read-only reference catalog displayed strictly when Supabase credentials
 * have not yet been connected in the environment, allowing inspection of the UI.
 * Never used for authentication or database persistence.
 */
export const PREVIEW_CATEGORIES: EventCategory[] = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    slug: 'symphony-music',
    name: 'Symphony & Live Concert',
    description: 'Orchestral performances, chamber recitals, and acoustic hall concerts.',
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    slug: 'tech-summit',
    name: 'Technology & AI Summit',
    description: 'Executive keynotes, engineering symposia, and product showcases.',
  },
  {
    id: '11111111-1111-4111-8111-111111111103',
    slug: 'security-forum',
    name: 'Security & Infrastructure Forum',
    description: 'Applied cryptography, identity engineering, and cloud architecture forums.',
  },
  {
    id: '11111111-1111-4111-8111-111111111104',
    slug: 'architecture-design',
    name: 'Architecture & Design',
    description: 'Biennale exhibitions, spatial design talks, and curatorial previews.',
  },
];

export const PREVIEW_EVENTS: EventRecord[] = [
  {
    id: '22222222-2222-4222-8222-222222222201',
    category_id: '11111111-1111-4111-8111-111111111101',
    organizer_id: null,
    title: 'Nordic Philharmonic Winter Gala',
    slug: 'nordic-philharmonic-winter-gala',
    summary: 'An evening of Mahler and contemporary Nordic orchestral works in the Main Timber Hall.',
    description:
      'Experience a full 90-piece symphony orchestra performing under acoustic timber canopies. Includes pre-concert conductor briefing for Orchestra Circle pass holders and digital QR entry verification at all North and East pavilion gates.',
    venue_name: 'Meridian Concert Hall',
    venue_address: '420 Harbor Boulevard',
    city: 'San Francisco, CA',
    starts_at: '2026-12-18T19:30:00Z',
    ends_at: '2026-12-18T22:30:00Z',
    banner_url: '/src/assets/images/event_symphony_night_1795882972863.jpg',
    status: 'published',
    max_tickets_per_user: 6,
    is_featured: true,
    event_categories: PREVIEW_CATEGORIES[0],
    ticket_types: [
      {
        id: '33333333-3333-4333-8333-333333333301',
        event_id: '22222222-2222-4222-8222-222222222201',
        name: 'Orchestra Circle VIP',
        description: 'Front-row acoustic seating plus pre-concert reception access.',
        price_cents: 18500,
        currency: 'USD',
        total_quantity: 80,
        available_quantity: 74,
        max_per_order: 4,
        is_active: true,
      },
      {
        id: '33333333-3333-4333-8333-333333333302',
        event_id: '22222222-2222-4222-8222-222222222201',
        name: 'Grand Tier Standard',
        description: 'Main balcony seating with unobstructed stage sightlines.',
        price_cents: 9500,
        currency: 'USD',
        total_quantity: 240,
        available_quantity: 218,
        max_per_order: 6,
        is_active: true,
      },
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222202',
    category_id: '11111111-1111-4111-8111-111111111102',
    organizer_id: null,
    title: 'Global Systems & AI Engineering Symposium',
    slug: 'global-systems-ai-symposium',
    summary: 'Two-day technical conference covering distributed databases, applied cryptography, and production AI.',
    description:
      'Join principal engineers and systems researchers for deep-dive architectural sessions, live benchmark reviews, and hands-on security workshops. Every badge is cryptographically bound to the attendee identity.',
    venue_name: 'Civic Auditorium West',
    venue_address: '1800 Market Street',
    city: 'Seattle, WA',
    starts_at: '2027-01-22T09:00:00Z',
    ends_at: '2027-01-23T18:00:00Z',
    banner_url: '/src/assets/images/event_tech_summit_1795882972433.jpg',
    status: 'published',
    max_tickets_per_user: 4,
    is_featured: true,
    event_categories: PREVIEW_CATEGORIES[1],
    ticket_types: [
      {
        id: '33333333-3333-4333-8333-333333333303',
        event_id: '22222222-2222-4222-8222-222222222202',
        name: 'Full Conference Pass',
        description: 'Access to all keynotes, breakout tracks, and workshop labs.',
        price_cents: 39900,
        currency: 'USD',
        total_quantity: 400,
        available_quantity: 362,
        max_per_order: 4,
        is_active: true,
      },
      {
        id: '33333333-3333-4333-8333-333333333304',
        event_id: '22222222-2222-4222-8222-222222222202',
        name: 'Academic & Student Pass',
        description: 'Full conference access with valid institutional verification.',
        price_cents: 14900,
        currency: 'USD',
        total_quantity: 120,
        available_quantity: 105,
        max_per_order: 2,
        is_active: true,
      },
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222203',
    category_id: '11111111-1111-4111-8111-111111111103',
    organizer_id: null,
    title: 'Zero-Trust Identity & Authentication Forum',
    slug: 'zero-trust-identity-forum',
    summary: 'Practical workshops on FIDO2, TOTP MFA, Row Level Security, and resilient backup recovery.',
    description:
      'Designed for security architects and platform leads. Sessions walk through real-world PostgreSQL RLS hardening, Argon2id memory-hard password architectures, and zero-downtime disaster recovery drills.',
    venue_name: 'Glass Atrium Pavilion',
    venue_address: '900 Congress Avenue',
    city: 'Austin, TX',
    starts_at: '2027-02-11T08:30:00Z',
    ends_at: '2027-02-11T17:30:00Z',
    banner_url: '/src/assets/images/event_cyber_forum_1795882973241.jpg',
    status: 'published',
    max_tickets_per_user: 6,
    is_featured: false,
    event_categories: PREVIEW_CATEGORIES[2],
    ticket_types: [
      {
        id: '33333333-3333-4333-8333-333333333305',
        event_id: '22222222-2222-4222-8222-222222222203',
        name: 'Architect Workshop Pass',
        description: 'Includes hands-on PostgreSQL RLS & cryptography labs.',
        price_cents: 27500,
        currency: 'USD',
        total_quantity: 150,
        available_quantity: 138,
        max_per_order: 4,
        is_active: true,
      },
      {
        id: '33333333-3333-4333-8333-333333333306',
        event_id: '22222222-2222-4222-8222-222222222203',
        name: 'General Forum Admission',
        description: 'Main atrium keynotes and vendor engineering exhibits.',
        price_cents: 12500,
        currency: 'USD',
        total_quantity: 300,
        available_quantity: 284,
        max_per_order: 6,
        is_active: true,
      },
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222204',
    category_id: '11111111-1111-4111-8111-111111111104',
    organizer_id: null,
    title: 'Contemporary Architecture & Spatial Biennale',
    slug: 'contemporary-architecture-biennale',
    summary: 'Curated museum exhibition featuring structural timber models, urban daylight studies, and evening lectures.',
    description:
      'Timed-entry museum admission with access to all four daylight galleries, archival blueprint rooms, and the evening keynote lecture series by visiting architectural fellows.',
    venue_name: 'Kunsthalle Travertine Wing',
    venue_address: '75 Museum Way',
    city: 'Chicago, IL',
    starts_at: '2027-03-05T10:00:00Z',
    ends_at: '2027-03-05T20:00:00Z',
    banner_url: '/src/assets/images/event_design_biennale_1795882973132.jpg',
    status: 'published',
    max_tickets_per_user: 6,
    is_featured: false,
    event_categories: PREVIEW_CATEGORIES[3],
    ticket_types: [
      {
        id: '33333333-3333-4333-8333-333333333307',
        event_id: '22222222-2222-4222-8222-222222222204',
        name: 'Curator Preview & Lecture',
        description: 'Private gallery tour plus reserved lecture seating.',
        price_cents: 6500,
        currency: 'USD',
        total_quantity: 100,
        available_quantity: 88,
        max_per_order: 4,
        is_active: true,
      },
      {
        id: '33333333-3333-4333-8333-333333333308',
        event_id: '22222222-2222-4222-8222-222222222204',
        name: 'Timed Gallery Entry',
        description: 'Standard exhibition entry across all four museum wings.',
        price_cents: 2800,
        currency: 'USD',
        total_quantity: 500,
        available_quantity: 472,
        max_per_order: 6,
        is_active: true,
      },
    ],
  },
];
