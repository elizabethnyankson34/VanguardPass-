import { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import {
  PREVIEW_CATEGORIES,
  PREVIEW_EVENTS,
  getSupabase,
  hydrateRuntimeSupabaseConfig,
  safeJsonResponse,
} from './lib/supabaseClient';
import type { EventCategory, EventRecord } from './types/domain';
import { EventCatalogPage } from './components/EventCatalogPage';
import { EventDetailBooking } from './components/EventDetailBooking';
import { UserDashboard } from './components/UserDashboard';
import { AdminDashboard } from './components/AdminDashboard';
import { PasswordSecurityLab } from './components/PasswordSecurityLab';
import { MfaChallengeGate } from './components/MfaChallengeGate';
import { AuthModal } from './components/AuthModal';

type AppView = 'catalog' | 'event-detail' | 'user-dashboard' | 'admin-dashboard' | 'security-lab';

function VanguardShell() {
  const { user, role, requiresMfaChallenge, signOut, supabaseReady, loading: authLoading } = useAuth();
  const [view, setView] = useState<AppView>('catalog');
  const [selectedEvent, setSelectedEvent] = useState<EventRecord | null>(null);
  const [events, setEvents] = useState<EventRecord[]>(PREVIEW_EVENTS);
  const [categories, setCategories] = useState<EventCategory[]>(PREVIEW_CATEGORIES);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [connectionStatusMsg, setConnectionStatusMsg] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const isPrivilegedRole = role === 'super_admin' || role === 'admin' || role === 'event_manager';

  const loadCatalog = useCallback(async () => {
    setLoadingEvents(true);
    try {
      let client = getSupabase();
      if (!client) {
        await hydrateRuntimeSupabaseConfig();
        client = getSupabase();
      }

      if (client) {
        try {
          const [evRes, catRes] = await Promise.all([
            client
              .from('events')
              .select('*, event_categories(*), ticket_types(*)')
              .eq('status', 'published')
              .order('starts_at', { ascending: true }),
            client.from('event_categories').select('*').order('name', { ascending: true }),
          ]);

          if (evRes.error && (evRes.error.code === 'PGRST205' || evRes.error.message?.includes('schema cache'))) {
            setSchemaMissing(true);
            return;
          }

          if (!evRes.error && evRes.data) {
            setSchemaMissing(false);
            if (evRes.data.length > 0) {
              setEvents(evRes.data as unknown as EventRecord[]);
            }
            if (catRes.data && catRes.data.length > 0) {
              setCategories(catRes.data as unknown as EventCategory[]);
            }
            return;
          }
        } catch {
          // Fall through to server-side /api/catalog
        }
      }

      // Same-origin server PostgreSQL catalog fallback
      try {
        const res = await fetch('/api/catalog');
        const parsed = await safeJsonResponse<{
          error?: string;
          events?: EventRecord[];
          categories?: EventCategory[];
        }>(res);
        if (res.status === 404 && parsed.data?.error === 'SCHEMA_MISSING') {
          setSchemaMissing(true);
          return;
        }
        if (parsed.ok && parsed.data) {
          setSchemaMissing(false);
          if (parsed.data.events && parsed.data.events.length > 0) {
            setEvents(parsed.data.events);
          }
          if (parsed.data.categories && parsed.data.categories.length > 0) {
            setCategories(parsed.data.categories);
          }
        }
      } catch {
        // Keep preview catalog if both client and server endpoints are unavailable
      }
    } finally {
      setLoadingEvents(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const handleVerifySupabaseConnection = async () => {
    setCheckingConnection(true);
    setConnectionStatusMsg(null);
    try {
      const res = await fetch('/api/supabase/connection');
      const parsed = await safeJsonResponse<{
        connected?: boolean;
        schemaDeployed?: boolean;
        message?: string;
      }>(res);
      if (parsed.isHtml) {
        setConnectionStatusMsg('Backend /api route returned HTML instead of JSON. Check Vercel api/index.ts deployment.');
        return;
      }
      setConnectionStatusMsg(parsed.data?.message || 'Checked Supabase database connection.');
      if (parsed.data?.schemaDeployed) {
        setSchemaMissing(false);
        await loadCatalog();
      }
    } catch {
      setConnectionStatusMsg('Unable to reach backend connection diagnostic endpoint.');
    } finally {
      setCheckingConnection(false);
    }
  };

  const handleOpenProtectedView = (target: AppView) => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (target === 'admin-dashboard' && !isPrivilegedRole) {
      setView('user-dashboard');
      return;
    }
    setView(target);
  };

  const renderMainContent = () => {
    if (authLoading) {
      return (
        <div className="mx-auto max-w-6xl px-6 py-20 text-center text-sm text-slate-500">
          Verifying session and security assurance level...
        </div>
      );
    }

    // Strict MFA gate: users with verified TOTP enabled cannot access protected views at AAL1
    if (user && requiresMfaChallenge) {
      return <MfaChallengeGate />;
    }

    if (view === 'event-detail' && selectedEvent) {
      return (
        <EventDetailBooking
          event={selectedEvent}
          onBack={() => {
            setView('catalog');
            setSelectedEvent(null);
          }}
          onRequireAuth={() => setAuthModalOpen(true)}
          onBookingCompleted={() => {
            void loadCatalog();
          }}
        />
      );
    }

    if (view === 'user-dashboard') {
      if (!user) {
        return (
          <div className="mx-auto max-w-xl px-6 py-20 text-center space-y-4">
            <h1 className="text-xl font-semibold text-slate-900">Authentication Required</h1>
            <p className="text-sm text-slate-600">Sign in to access your QR tickets, bookings, and 2FA settings.</p>
            <button
              type="button"
              onClick={() => setAuthModalOpen(true)}
              className="rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-800 cursor-pointer"
            >
              Sign In
            </button>
          </div>
        );
      }
      return <UserDashboard />;
    }

    if (view === 'admin-dashboard') {
      if (!user || !isPrivilegedRole) {
        return (
          <div className="mx-auto max-w-xl px-6 py-20 text-center space-y-3">
            <h1 className="text-xl font-semibold text-slate-900">Access Denied</h1>
            <p className="text-sm text-slate-600">
              Administrator or Event Manager authorization is required to open the Administration Console.
            </p>
            <button
              type="button"
              onClick={() => setView('catalog')}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 cursor-pointer"
            >
              Return to Events
            </button>
          </div>
        );
      }
      return (
        <AdminDashboard
          events={events}
          categories={categories}
          onRefreshEvents={loadCatalog}
        />
      );
    }

    if (view === 'security-lab') {
      return (
        <div className="mx-auto max-w-6xl px-6 py-12">
          <PasswordSecurityLab />
        </div>
      );
    }

    return (
      <EventCatalogPage
        events={events}
        categories={categories}
        loading={loadingEvents}
        onSelectEvent={(ev) => {
          setSelectedEvent(ev);
          setView('event-detail');
        }}
        onOpenSecurityLab={() => setView('security-lab')}
      />
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar Contract: 3 zones (Wordmark | 4-5 nav links | 1 primary action) */}
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto max-w-7xl px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <button
            type="button"
            onClick={() => {
              setSelectedEvent(null);
              setView('catalog');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            VanguardPass
          </button>

          {/* Zone 2: Clean single-line text navigation links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => {
                setSelectedEvent(null);
                setView('catalog');
              }}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'catalog' || view === 'event-detail' ? 'text-slate-900 underline underline-offset-8 decoration-2 decoration-blue-700' : ''
              }`}
            >
              Events
            </button>

            <button
              type="button"
              onClick={() => handleOpenProtectedView('user-dashboard')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'user-dashboard' ? 'text-slate-900 underline underline-offset-8 decoration-2 decoration-blue-700' : ''
              }`}
            >
              My Tickets
            </button>

            <button
              type="button"
              onClick={() => setView('security-lab')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'security-lab' ? 'text-slate-900 underline underline-offset-8 decoration-2 decoration-blue-700' : ''
              }`}
            >
              Security Lab
            </button>

            {user && isPrivilegedRole && (
              <button
                type="button"
                onClick={() => handleOpenProtectedView('admin-dashboard')}
                className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  view === 'admin-dashboard' ? 'text-slate-900 underline underline-offset-8 decoration-2 decoration-blue-700' : ''
                }`}
              >
                Admin Console
              </button>
            )}
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="flex items-center shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => void signOut()}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {!supabaseReady && (
        <div className="border-b border-amber-200 bg-amber-50 px-6 py-2.5 text-center text-xs text-amber-900">
          Supabase connection pending: configure <code className="font-mono">VITE_SUPABASE_URL</code>,{' '}
          <code className="font-mono">VITE_SUPABASE_ANON_KEY</code>, and{' '}
          <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code> in environment secrets to enable live authentication and PostgreSQL persistence.
        </div>
      )}

      {supabaseReady && schemaMissing && (
        <div className="border-b border-blue-200 bg-blue-50 px-6 py-2.5 text-center text-xs text-blue-900 flex flex-wrap items-center justify-center gap-3">
          <span>
            Connected to Supabase! Run <code className="font-mono font-semibold">supabase/setup_all_in_one.sql</code> in your Supabase Dashboard SQL Editor to create the tables, RLS policies, and sample events.
          </span>
          <button
            type="button"
            disabled={checkingConnection}
            onClick={() => void handleVerifySupabaseConnection()}
            className="rounded-md bg-blue-700 px-3 py-1 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60 cursor-pointer"
          >
            {checkingConnection ? 'Checking...' : 'Verify Database Connection'}
          </button>
          {connectionStatusMsg && <span className="font-medium">{connectionStatusMsg}</span>}
        </div>
      )}

      <div className="flex-1">{renderMainContent()}</div>

      <footer className="border-t border-slate-200 bg-white py-8 px-6">
        <div className="mx-auto max-w-6xl flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>VanguardPass Ticketing Platform · Supabase Auth + PostgreSQL RLS</span>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setView('catalog')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Events
            </button>
            <button
              type="button"
              onClick={() => setView('security-lab')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Argon2id Security Lab
            </button>
            <button
              type="button"
              onClick={() => handleOpenProtectedView('user-dashboard')}
              className="hover:text-slate-900 cursor-pointer"
            >
              2FA Settings
            </button>
          </div>
        </div>
      </footer>

      <AuthModal isOpen={authModalOpen} onClose={() => setAuthModalOpen(false)} />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <VanguardShell />
    </AuthProvider>
  );
}
