import React, { useMemo, useState } from 'react';
import { ArrowLeft, Calendar, MapPin, ShieldCheck, CheckCircle2, AlertCircle, Ticket } from 'lucide-react';
import type { BookingRecord, EventRecord } from '../types/domain';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabaseClient';
import { QrCodeCanvas } from './QrCodeCanvas';

interface EventDetailBookingProps {
  event: EventRecord;
  onBack: () => void;
  onRequireAuth: () => void;
  onBookingCompleted: () => void;
}

export function EventDetailBooking({
  event,
  onBack,
  onRequireAuth,
  onBookingCompleted,
}: EventDetailBookingProps) {
  const { user, profile, supabaseReady } = useAuth();
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [attendeeName, setAttendeeName] = useState(profile?.full_name || '');
  const [attendeeEmail, setAttendeeEmail] = useState(user?.email || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [confirmedBooking, setConfirmedBooking] = useState<BookingRecord | null>(null);

  const activeTiers = useMemo(
    () => (event.ticket_types || []).filter((t) => t.is_active),
    [event.ticket_types]
  );

  const selectedItems = useMemo(() => {
    return activeTiers
      .filter((t) => (quantities[t.id] || 0) > 0)
      .map((t) => ({
        ticket_type_id: t.id,
        tier: t,
        quantity: quantities[t.id],
      }));
  }, [activeTiers, quantities]);

  const totalCount = selectedItems.reduce((sum, item) => sum + item.quantity, 0);
  const totalCents = selectedItems.reduce(
    (sum, item) => sum + item.tier.price_cents * item.quantity,
    0
  );

  const updateQty = (tierId: string, delta: number, maxAllowed: number) => {
    setQuantities((prev) => {
      const next = Math.max(0, Math.min(maxAllowed, (prev[tierId] || 0) + delta));
      return { ...prev, [tierId]: next };
    });
  };

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!user || !supabase) {
      if (!supabaseReady) {
        setError('Connect your Supabase project credentials to enable persistent ticket bookings.');
        return;
      }
      onRequireAuth();
      return;
    }

    if (selectedItems.length === 0) {
      setError('Select at least one ticket to proceed.');
      return;
    }

    if (totalCount > event.max_tickets_per_user) {
      setError(`This event limits reservations to ${event.max_tickets_per_user} tickets per user.`);
      return;
    }

    setSubmitting(true);
    try {
      const payloadItems = selectedItems.map((item) => ({
        ticket_type_id: item.ticket_type_id,
        quantity: item.quantity,
      }));

      const { data: rpcResult, error: rpcErr } = await supabase.rpc('create_secure_booking', {
        p_event_id: event.id,
        p_items: payloadItems,
        p_attendee_name: attendeeName.trim() || profile?.full_name || user.email || 'Attendee',
        p_attendee_email: attendeeEmail.trim() || user.email || '',
      });

      if (rpcErr || !rpcResult) {
        setError(rpcErr?.message || 'Booking failed.');
        setSubmitting(false);
        return;
      }

      const bookingId = (rpcResult as { booking_id: string }).booking_id;
      const { data: fullBooking } = await supabase
        .from('bookings')
        .select('*, events(id, title, starts_at, venue_name, city, banner_url), booking_items(*, ticket_types(name)), tickets(*, ticket_types(name, price_cents))')
        .eq('id', bookingId)
        .single();

      if (fullBooking) {
        setConfirmedBooking(fullBooking as unknown as BookingRecord);
      }
      onBookingCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete reservation.');
    } finally {
      setSubmitting(false);
    }
  };

  if (confirmedBooking) {
    return (
      <div className="mx-auto max-w-4xl px-6 py-12">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-6 flex items-start gap-4">
          <CheckCircle2 className="h-6 w-6 text-emerald-700 shrink-0 mt-0.5" />
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Booking Confirmed</h1>
            <p className="mt-1 text-sm text-slate-600">
              Reference <span className="font-mono font-semibold text-slate-900">{confirmedBooking.booking_reference}</span> has been recorded in Supabase PostgreSQL and logged in the immutable audit ledger.
            </p>
          </div>
        </div>

        <div className="mt-8 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-900">Your Issued QR Passes</h2>
            <button
              type="button"
              onClick={onBack}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Return to Events
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {(confirmedBooking.tickets || []).map((ticket) => (
              <div
                key={ticket.id}
                className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between gap-5"
              >
                <div>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>{ticket.ticket_types?.name || 'Ticket'}</span>
                    <span className="font-mono uppercase text-emerald-700 font-semibold">{ticket.status}</span>
                  </div>
                  <h3 className="mt-1 text-lg font-semibold text-slate-900">{event.title}</h3>
                  <p className="mt-1 text-xs text-slate-500">
                    Holder: <span className="text-slate-800 font-medium">{ticket.holder_name}</span>
                  </p>
                  <p className="mt-1 font-mono text-xs text-slate-700 tabular-nums">
                    ID: {ticket.ticket_number}
                  </p>
                </div>

                <div className="flex justify-center pt-4 border-t border-slate-100">
                  <QrCodeCanvas
                    value={ticket.qr_payload}
                    size={168}
                    label={`QR Pass for ${ticket.ticket_number}`}
                    allowDownload
                    downloadFilename={`${ticket.ticket_number}.png`}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const formattedDate = new Date(event.starts_at).toLocaleString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 mb-6 cursor-pointer"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Events
      </button>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        {/* Left: Event Info */}
        <div className="lg:col-span-7 space-y-6">
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-900 aspect-[16/10]">
            <img
              src={event.banner_url}
              alt={event.title}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{event.event_categories?.name || 'Event'}</span>
              <span aria-hidden="true">·</span>
              <span>Max {event.max_tickets_per_user} tickets per account</span>
            </div>

            <h1 className="mt-2 text-3xl font-semibold text-slate-900">{event.title}</h1>

            <div className="mt-4 flex flex-col sm:flex-row sm:items-center gap-4 text-sm text-slate-600">
              <span className="inline-flex items-center gap-2">
                <Calendar className="h-4 w-4 text-slate-400" />
                {formattedDate}
              </span>
              <span className="inline-flex items-center gap-2">
                <MapPin className="h-4 w-4 text-slate-400" />
                {event.venue_name}, {event.venue_address}, {event.city}
              </span>
            </div>

            <p className="mt-6 text-base text-slate-700 leading-relaxed">{event.description}</p>
          </div>
        </div>

        {/* Right: Ticket Selector & Booking Form */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between pb-4 border-b border-slate-200">
            <h2 className="text-lg font-semibold text-slate-900">Select Tickets</h2>
            <span className="inline-flex items-center gap-1 text-xs text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-blue-700" />
              Atomic Lock
            </span>
          </div>

          {error && (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleBook} className="mt-5 space-y-5">
            <div className="space-y-3">
              {activeTiers.map((tier) => {
                const qty = quantities[tier.id] || 0;
                const maxAllowed = Math.min(tier.max_per_order, tier.available_quantity);

                return (
                  <div
                    key={tier.id}
                    className="rounded-lg border border-slate-200 p-4 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-slate-900 text-sm">{tier.name}</span>
                        <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                          ${(tier.price_cents / 100).toFixed(2)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">{tier.description}</p>
                      <p className="mt-1 text-xs text-slate-500 tabular-nums">
                        {tier.available_quantity} remaining · max {tier.max_per_order}/order
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateQty(tier.id, -1, maxAllowed)}
                        disabled={qty === 0}
                        className="h-8 w-8 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-6 text-center font-mono text-sm font-medium tabular-nums">
                        {qty}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateQty(tier.id, 1, maxAllowed)}
                        disabled={qty >= maxAllowed}
                        className="h-8 w-8 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {user && (
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Attendee Full Name</label>
                  <input
                    type="text"
                    value={attendeeName}
                    onChange={(e) => setAttendeeName(e.target.value)}
                    placeholder={profile?.full_name || 'Full name on ticket'}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Confirmation Email</label>
                  <input
                    type="email"
                    value={attendeeEmail}
                    onChange={(e) => setAttendeeEmail(e.target.value)}
                    placeholder={user.email || ''}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <div className="pt-4 border-t border-slate-200 flex items-center justify-between">
              <div>
                <p className="text-xs text-slate-500">Order Total ({totalCount} tickets)</p>
                <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                  ${(totalCents / 100).toFixed(2)}
                </p>
              </div>

              <button
                type="submit"
                disabled={submitting || (Boolean(user) && totalCount === 0)}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Ticket className="h-4 w-4" />
                {!user
                  ? 'Sign In to Book'
                  : submitting
                  ? 'Confirming...'
                  : 'Confirm Reservation'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
