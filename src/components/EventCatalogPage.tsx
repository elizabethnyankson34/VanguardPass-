import { useMemo, useState } from 'react';
import { Search, Calendar, MapPin, ArrowRight, ShieldCheck } from 'lucide-react';
import type { EventCategory, EventRecord } from '../types/domain';

interface EventCatalogPageProps {
  events: EventRecord[];
  categories: EventCategory[];
  loading: boolean;
  onSelectEvent: (event: EventRecord) => void;
  onOpenSecurityLab: () => void;
}

export function EventCatalogPage({
  events,
  categories,
  loading,
  onSelectEvent,
  onOpenSecurityLab,
}: EventCatalogPageProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [imgErrors, setImgErrors] = useState<Record<string, boolean>>({});

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (selectedCategory !== 'all' && ev.category_id !== selectedCategory) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${ev.title} ${ev.summary} ${ev.venue_name} ${ev.city}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, selectedCategory, searchQuery]);

  const formatPriceRange = (ev: EventRecord) => {
    const tiers = ev.ticket_types || [];
    if (tiers.length === 0) return 'TBD';
    const min = Math.min(...tiers.map((t) => t.price_cents));
    return `From $${(min / 100).toFixed(0)}`;
  };

  const totalAvailable = (ev: EventRecord) => {
    const tiers = ev.ticket_types || [];
    return tiers.reduce((sum, t) => sum + (t.available_quantity || 0), 0);
  };

  const scrollToCatalog = () => {
    const el = document.getElementById('events-catalog-section');
    el?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div>
      {/* Hero Section */}
      <section className="relative overflow-hidden bg-slate-900 text-white">
        <div className="absolute inset-0">
          <img
            src="/src/assets/images/hero_concert_hall_1795882971991.jpg"
            alt="Architectural concert hall auditorium"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover opacity-55"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-900/60 to-slate-900/40" />
        </div>

        <div className="relative mx-auto max-w-6xl px-6 py-20 lg:py-28">
          <div className="max-w-2xl">
            <p className="text-xs font-medium tracking-wider text-slate-300 uppercase mb-3">
              Verified Identity Ticketing · TOTP 2FA Protected
            </p>
            <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight text-white [text-wrap:balance] leading-[1.12]">
              Cryptographically Verified Event Access
            </h1>
            <p className="mt-5 text-base sm:text-lg text-slate-200 leading-relaxed max-w-xl">
              Reserve seats for concerts, engineering symposia, and exhibitions with atomic inventory locks, QR-signed tickets, and hardware-grade Two-Factor Authentication.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={scrollToCatalog}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-3 text-sm font-medium text-white hover:bg-blue-500 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Browse Upcoming Events
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onOpenSecurityLab}
                className="inline-flex items-center gap-2 rounded-lg border border-white/25 bg-white/10 px-5 py-3 text-sm font-medium text-white hover:bg-white/15 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="h-4 w-4" />
                Inspect Security Architecture
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Catalog Filter & Listing */}
      <section id="events-catalog-section" className="mx-auto max-w-6xl px-6 py-14">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-8 border-b border-slate-200">
          <div>
            <h2 className="text-2xl font-semibold text-slate-900">Upcoming Events</h2>
            <p className="mt-1 text-sm text-slate-500">
              Select an event to inspect seating categories, real-time availability, and book QR passes.
            </p>
          </div>

          <div className="relative w-full md:w-80">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search events, venues, or cities..."
              className="w-full rounded-lg border border-slate-300 bg-white pl-10 pr-4 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-700/20"
            />
          </div>
        </div>

        {/* Category Segmented Filter */}
        <div className="mt-6 flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setSelectedCategory('all')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              selectedCategory === 'all'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Categories
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                selectedCategory === cat.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        {/* Grid */}
        {loading ? (
          <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-8">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="rounded-xl border border-slate-200 bg-white overflow-hidden animate-pulse">
                <div className="aspect-[4/3] bg-slate-200" />
                <div className="p-6 space-y-3">
                  <div className="h-4 w-1/3 bg-slate-200 rounded" />
                  <div className="h-6 w-3/4 bg-slate-200 rounded" />
                  <div className="h-4 w-full bg-slate-200 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredEvents.length === 0 ? (
          <div className="mt-10 rounded-xl border border-slate-200 bg-white p-12 text-center">
            <p className="text-base font-medium text-slate-900">No events match your current filter</p>
            <p className="mt-1 text-sm text-slate-500">Try clearing the search query or switching categories.</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('all');
              }}
              className="mt-4 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-8">
            {filteredEvents.map((ev) => {
              const dateStr = new Date(ev.starts_at).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              });
              const avail = totalAvailable(ev);

              return (
                <article
                  key={ev.id}
                  onClick={() => onSelectEvent(ev)}
                  className="group flex flex-col rounded-xl border border-slate-200 bg-white overflow-hidden hover:border-slate-300 transition-colors cursor-pointer"
                >
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-900">
                    {!imgErrors[ev.id] && ev.banner_url ? (
                      <img
                        src={ev.banner_url}
                        alt={ev.title}
                        referrerPolicy="no-referrer"
                        onError={() => setImgErrors((prev) => ({ ...prev, [ev.id]: true }))}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-slate-800 to-slate-900 p-6 text-center">
                        <span className="text-lg font-medium text-slate-200">{ev.title}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between p-6">
                    <div>
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span>{ev.event_categories?.name || 'Event'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{dateStr}</span>
                        <span aria-hidden="true">·</span>
                        <span>{ev.city}</span>
                      </div>

                      <h3 className="mt-2 text-xl font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                        {ev.title}
                      </h3>

                      <p className="mt-2 text-sm text-slate-600 line-clamp-2 leading-relaxed">
                        {ev.summary}
                      </p>
                    </div>

                    <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-sm">
                      <div className="flex items-center gap-4 text-slate-600">
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <MapPin className="h-3.5 w-3.5 text-slate-400" />
                          {ev.venue_name}
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-xs tabular-nums">
                          <Calendar className="h-3.5 w-3.5 text-slate-400" />
                          {avail} seats left
                        </span>
                      </div>
                      <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatPriceRange(ev)}
                      </span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
