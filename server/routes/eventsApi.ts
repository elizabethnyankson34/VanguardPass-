import { Router, type Request, type Response } from 'express';
import {
  getSupabaseAdmin,
  getSupabaseForRequest,
  getSupabasePublicClient,
  requireAuth,
  requireMfaSatisfied,
  requireRoles,
} from '../supabaseAdmin.ts';

export const eventsRouter = Router();

function getClientMeta(req: Request) {
  const ip =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    req.socket.remoteAddress ||
    'unknown';
  const userAgent = (req.headers['user-agent'] as string) || 'unknown';
  return { ip, userAgent };
}

// Public Event Catalog (server-side PostgreSQL read for reliable hydration)
eventsRouter.get('/catalog', async (_req: Request, res: Response) => {
  const client = getSupabaseAdmin() ?? getSupabasePublicClient();
  if (!client) {
    res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const [evRes, catRes] = await Promise.all([
    client
      .from('events')
      .select('*, event_categories(*), ticket_types(*)')
      .eq('status', 'published')
      .order('starts_at', { ascending: true }),
    client.from('event_categories').select('*').order('name', { ascending: true }),
  ]);

  if (evRes.error) {
    const schemaMissing =
      evRes.error.code === 'PGRST205' || evRes.error.message?.toLowerCase().includes('schema cache');
    res.status(schemaMissing ? 404 : 500).json({
      error: schemaMissing ? 'SCHEMA_MISSING' : 'CATALOG_FETCH_FAILED',
      code: evRes.error.code || null,
      message: evRes.error.message,
    });
    return;
  }

  res.json({
    events: evRes.data || [],
    categories: catRes.data || [],
    source: 'database',
  });
});

// Create Event (Super Admin, Admin, Event Manager)
eventsRouter.post(
  '/events',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin', 'event_manager']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseForRequest(req);
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const {
      categoryId,
      title,
      summary,
      description,
      venueName,
      venueAddress,
      city,
      startsAt,
      endsAt,
      bannerUrl,
      maxTicketsPerUser,
      isFeatured,
      ticketTypes,
    } = req.body || {};

    if (!title || !categoryId || !venueName || !startsAt || !endsAt) {
      res.status(400).json({ error: 'MISSING_EVENT_FIELDS', message: 'Title, category, venue, and start/end dates are required.' });
      return;
    }

    const slugBase = String(title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const slug = `${slugBase}-${Date.now().toString(36)}`;

    const { data: createdEvent, error: eventErr } = await admin
      .from('events')
      .insert({
        category_id: categoryId,
        organizer_id: ctx.userId,
        title: String(title).trim(),
        slug,
        summary: String(summary || title).trim(),
        description: String(description || summary || title).trim(),
        venue_name: String(venueName).trim(),
        venue_address: String(venueAddress || venueName).trim(),
        city: String(city || 'San Francisco, CA').trim(),
        starts_at: startsAt,
        ends_at: endsAt,
        banner_url: String(bannerUrl || '/src/assets/images/event_tech_summit_1795882972433.jpg'),
        status: 'published',
        max_tickets_per_user: Math.min(Math.max(Number(maxTicketsPerUser) || 6, 1), 50),
        is_featured: Boolean(isFeatured),
      })
      .select('*')
      .single();

    if (eventErr || !createdEvent) {
      res.status(400).json({ error: 'EVENT_CREATE_FAILED', message: eventErr?.message });
      return;
    }

    if (Array.isArray(ticketTypes) && ticketTypes.length > 0) {
      const tiers = ticketTypes.map((t: Record<string, unknown>) => {
        const qty = Math.max(Number(t.totalQuantity) || 50, 1);
        return {
          event_id: createdEvent.id,
          name: String(t.name || 'General Admission').trim(),
          description: String(t.description || '').trim(),
          price_cents: Math.max(Number(t.priceCents) || 0, 0),
          currency: 'USD',
          total_quantity: qty,
          available_quantity: qty,
          max_per_order: Math.min(Math.max(Number(t.maxPerOrder) || 4, 1), 20),
          is_active: true,
        };
      });
      await admin.from('ticket_types').insert(tiers);
    }

    const { ip, userAgent } = getClientMeta(req);
    await admin.from('audit_logs').insert({
      actor_id: ctx.userId,
      actor_email_snapshot: ctx.email,
      actor_role_snapshot: ctx.role,
      action: 'EVENT_CREATED',
      resource_type: 'event',
      resource_id: createdEvent.id,
      metadata: { title: createdEvent.title, slug: createdEvent.slug },
      ip_address: ip,
      user_agent: userAgent,
    });

    res.status(201).json({ event: createdEvent });
  }
);

// Update Event
eventsRouter.patch(
  '/events/:id',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin', 'event_manager']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseForRequest(req);
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const eventId = req.params.id;

    const { data: existing } = await admin.from('events').select('*').eq('id', eventId).maybeSingle();
    if (!existing) {
      res.status(404).json({ error: 'EVENT_NOT_FOUND' });
      return;
    }

    if (ctx.role === 'event_manager' && existing.organizer_id !== ctx.userId) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Event Managers can only edit their assigned events.' });
      return;
    }

    const allowedPatch: Record<string, unknown> = {};
    const b = req.body || {};
    if (b.title !== undefined) allowedPatch.title = String(b.title).trim();
    if (b.summary !== undefined) allowedPatch.summary = String(b.summary).trim();
    if (b.description !== undefined) allowedPatch.description = String(b.description).trim();
    if (b.venueName !== undefined) allowedPatch.venue_name = String(b.venueName).trim();
    if (b.city !== undefined) allowedPatch.city = String(b.city).trim();
    if (b.status !== undefined && ['draft', 'published', 'cancelled', 'archived'].includes(b.status)) {
      allowedPatch.status = b.status;
    }
    if (b.maxTicketsPerUser !== undefined) {
      allowedPatch.max_tickets_per_user = Math.min(Math.max(Number(b.maxTicketsPerUser), 1), 50);
    }

    const { data: updated, error } = await admin
      .from('events')
      .update(allowedPatch)
      .eq('id', eventId)
      .select('*')
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    const { ip, userAgent } = getClientMeta(req);
    await admin.from('audit_logs').insert({
      actor_id: ctx.userId,
      actor_email_snapshot: ctx.email,
      actor_role_snapshot: ctx.role,
      action: 'EVENT_MODIFIED',
      resource_type: 'event',
      resource_id: eventId,
      metadata: { changes: allowedPatch },
      ip_address: ip,
      user_agent: userAgent,
    });

    res.json({ event: updated });
  }
);

// Delete or Archive Event
eventsRouter.delete(
  '/events/:id',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseForRequest(req);
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const eventId = req.params.id;

    const { data: existing } = await admin.from('events').select('id, title').eq('id', eventId).maybeSingle();
    if (!existing) {
      res.status(404).json({ error: 'EVENT_NOT_FOUND' });
      return;
    }

    // Check if bookings exist; if so, archive/cancel instead of violating FK integrity
    const { count: bookingCount } = await admin
      .from('bookings')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', eventId);

    let outcome = 'deleted';
    if ((bookingCount || 0) > 0) {
      await admin.from('events').update({ status: 'archived' }).eq('id', eventId);
      outcome = 'archived_due_to_existing_bookings';
    } else {
      await admin.from('events').delete().eq('id', eventId);
    }

    const { ip, userAgent } = getClientMeta(req);
    await admin.from('audit_logs').insert({
      actor_id: ctx.userId,
      actor_email_snapshot: ctx.email,
      actor_role_snapshot: ctx.role,
      action: 'EVENT_DELETED',
      resource_type: 'event',
      resource_id: eventId,
      metadata: { title: existing.title, outcome },
      ip_address: ip,
      user_agent: userAgent,
    });

    res.json({ deleted: true, outcome });
  }
);

// Manage Ticket Types
eventsRouter.post(
  '/events/:id/ticket-types',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin', 'event_manager']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseForRequest(req);
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const eventId = req.params.id;

    const { data: ev } = await admin.from('events').select('id, organizer_id').eq('id', eventId).maybeSingle();
    if (!ev) {
      res.status(404).json({ error: 'EVENT_NOT_FOUND' });
      return;
    }
    if (ctx.role === 'event_manager' && ev.organizer_id !== ctx.userId) {
      res.status(403).json({ error: 'FORBIDDEN' });
      return;
    }

    const { name, description, priceCents, totalQuantity, maxPerOrder } = req.body || {};
    const qty = Math.max(Number(totalQuantity) || 50, 1);

    const { data: created, error } = await admin
      .from('ticket_types')
      .insert({
        event_id: eventId,
        name: String(name || 'Standard Tier').trim(),
        description: String(description || '').trim(),
        price_cents: Math.max(Number(priceCents) || 0, 0),
        total_quantity: qty,
        available_quantity: qty,
        max_per_order: Math.min(Math.max(Number(maxPerOrder) || 4, 1), 20),
        is_active: true,
      })
      .select('*')
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    res.status(201).json({ ticketType: created });
  }
);

// List Bookings (Scoped by Role)
eventsRouter.get(
  '/admin/bookings',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin', 'event_manager']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseForRequest(req);
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;

    let query = admin
      .from('bookings')
      .select('*, events(id, title, starts_at, venue_name, organizer_id), booking_items(*, ticket_types(name)), tickets(*)')
      .order('created_at', { ascending: false });

    const { data, error } = await query;
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const rows =
      ctx.role === 'event_manager'
        ? (data || []).filter((b) => (b.events as { organizer_id?: string } | null)?.organizer_id === ctx.userId)
        : data || [];

    res.json({ bookings: rows });
  }
);

// Admin Cancel Booking
eventsRouter.post(
  '/admin/bookings/:id/cancel',
  requireAuth,
  requireMfaSatisfied,
  requireRoles(['super_admin', 'admin']),
  async (req: Request, res: Response) => {
    const admin = getSupabaseForRequest(req);
    if (!admin) {
      res.status(503).json({ error: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    const ctx = req.authContext!;
    const bookingId = req.params.id;
    const reason = String(req.body?.reason || 'Cancelled by administrator');

    const { data: booking } = await admin
      .from('bookings')
      .select('*, booking_items(*)')
      .eq('id', bookingId)
      .maybeSingle();

    if (!booking) {
      res.status(404).json({ error: 'BOOKING_NOT_FOUND' });
      return;
    }
    if (booking.status !== 'confirmed') {
      res.status(400).json({ error: 'ALREADY_CANCELLED' });
      return;
    }

    for (const item of booking.booking_items || []) {
      const { data: tt } = await admin
        .from('ticket_types')
        .select('available_quantity, total_quantity')
        .eq('id', item.ticket_type_id)
        .single();
      if (tt) {
        await admin
          .from('ticket_types')
          .update({ available_quantity: Math.min(tt.total_quantity, tt.available_quantity + item.quantity) })
          .eq('id', item.ticket_type_id);
      }
    }

    await admin
      .from('bookings')
      .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancellation_reason: reason })
      .eq('id', bookingId);

    await admin.from('tickets').update({ status: 'cancelled' }).eq('booking_id', bookingId);

    const { ip, userAgent } = getClientMeta(req);
    await admin.from('audit_logs').insert({
      actor_id: ctx.userId,
      actor_email_snapshot: ctx.email,
      actor_role_snapshot: ctx.role,
      action: 'BOOKING_CANCELLED',
      resource_type: 'booking',
      resource_id: bookingId,
      target_user_id: booking.user_id,
      reason,
      metadata: { booking_reference: booking.booking_reference },
      ip_address: ip,
      user_agent: userAgent,
    });

    res.json({ cancelled: true });
  }
);
