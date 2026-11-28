import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  CalendarPlus,
  Ticket,
  Users,
  FileText,
  DatabaseBackup,
  ShieldAlert,
  Download,
  RotateCcw,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Search,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type {
  AuditLogRecord,
  BackupRecord,
  BookingRecord,
  EventCategory,
  EventRecord,
  LoginActivityRecord,
  RestorePointRecord,
  RoleName,
  SecurityEventRecord,
  SystemSettingRecord,
} from '../types/domain';
import { PasswordSecurityLab } from './PasswordSecurityLab';

type AdminSection = 'overview' | 'events' | 'bookings' | 'users' | 'audit' | 'backups';

interface AdminOverviewData {
  stats: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    mfaAdoptedUsers: number;
    mfaAdoptionPercent: number;
    totalEvents: number;
    activeEvents: number;
    totalBookings: number;
    confirmedBookings: number;
    cancelledBookings: number;
    revenueCents: number;
  };
  recentLoginActivity: LoginActivityRecord[];
  recentSecurityEvents: SecurityEventRecord[];
  recentAuditLogs: AuditLogRecord[];
}

interface AdminUserRow {
  id: string;
  email: string;
  full_name: string;
  account_status: string;
  mfa_enabled: boolean;
  created_at: string;
  last_login_at: string | null;
  user_roles?: Array<{ roles?: { name: RoleName; display_name: string } }>;
}

interface AdminDashboardProps {
  events: EventRecord[];
  categories: EventCategory[];
  onRefreshEvents: () => Promise<void>;
}

export function AdminDashboard({ events, categories, onRefreshEvents }: AdminDashboardProps) {
  const { session, role, user } = useAuth();
  const [section, setSection] = useState<AdminSection>('overview');
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [restorePoints, setRestorePoints] = useState<RestorePointRecord[]>([]);
  const [settings, setSettings] = useState<SystemSettingRecord[]>([]);

  const [userSearch, setUserSearch] = useState('');
  const [bookingSearch, setBookingSearch] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Create Event Form
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventCategory, setNewEventCategory] = useState(categories[0]?.id || '');
  const [newEventVenue, setNewEventVenue] = useState('');
  const [newEventCity, setNewEventCity] = useState('San Francisco, CA');
  const [newEventSummary, setNewEventSummary] = useState('');
  const [newEventTierName, setNewEventTierName] = useState('General Admission');
  const [newEventTierPrice, setNewEventTierPrice] = useState('120');
  const [newEventTierQty, setNewEventTierQty] = useState('150');

  // Backup Restore Confirmation Modal
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [restoreConfirmInput, setRestoreConfirmInput] = useState('');
  const [restoreReason, setRestoreReason] = useState('');

  // Restore Point Form
  const [rpName, setRpName] = useState('');
  const [rpDesc, setRpDesc] = useState('');

  const token = session?.access_token || '';

  const loadSectionData = useCallback(async () => {
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };

    const ovRes = await fetch('/api/admin/overview', { headers });
    if (ovRes.ok) {
      setOverview((await ovRes.json()) as AdminOverviewData);
    }

    const bRes = await fetch('/api/admin/bookings', { headers });
    if (bRes.ok) {
      const bData = await bRes.json();
      setBookings(bData.bookings || []);
    }

    if (role === 'super_admin' || role === 'admin') {
      const uRes = await fetch('/api/admin/users', { headers });
      if (uRes.ok) {
        const uData = await uRes.json();
        setUsers(uData.users || []);
      }

      const rpRes = await fetch('/api/admin/restore-points', { headers });
      if (rpRes.ok) {
        const rpData = await rpRes.json();
        setRestorePoints(rpData.restorePoints || []);
        setSettings(rpData.currentSettings || []);
      }
    }

    if (role === 'super_admin') {
      const bkRes = await fetch('/api/admin/backups', { headers });
      if (bkRes.ok) {
        const bkData = await bkRes.json();
        setBackups(bkData.backups || []);
      }
    }
  }, [role, token]);

  useEffect(() => {
    void loadSectionData();
  }, [loadSectionData]);

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      const starts = new Date(Date.now() + 14 * 86400_000).toISOString();
      const ends = new Date(Date.now() + 14 * 86400_000 + 3 * 3600_000).toISOString();
      const res = await fetch('/api/events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          categoryId: newEventCategory || categories[0]?.id,
          title: newEventTitle,
          summary: newEventSummary || newEventTitle,
          description: newEventSummary || newEventTitle,
          venueName: newEventVenue,
          city: newEventCity,
          startsAt: starts,
          endsAt: ends,
          ticketTypes: [
            {
              name: newEventTierName,
              priceCents: Math.round(Number(newEventTierPrice) * 100),
              totalQuantity: Number(newEventTierQty) || 100,
              maxPerOrder: 6,
            },
          ],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.message || data.error });
      } else {
        setNewEventTitle('');
        setNewEventVenue('');
        setNewEventSummary('');
        setFeedback({ type: 'ok', text: 'Event created and recorded in immutable audit logs.' });
        await onRefreshEvents();
        await loadSectionData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOrArchiveEvent = async (eventId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/events/${eventId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) {
        setFeedback({ type: 'ok', text: `Event ${data.outcome === 'deleted' ? 'deleted' : 'archived'}.` });
        await onRefreshEvents();
        await loadSectionData();
      } else {
        setFeedback({ type: 'err', text: data.message || data.error });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleUserStatus = async (targetUser: AdminUserRow) => {
    const nextStatus = targetUser.account_status === 'suspended' ? 'active' : 'suspended';
    const res = await fetch(`/api/admin/users/${targetUser.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        accountStatus: nextStatus,
        reason: `Status changed to ${nextStatus} via Admin Console`,
      }),
    });
    if (res.ok) {
      setFeedback({ type: 'ok', text: `User ${targetUser.email} marked ${nextStatus}.` });
      await loadSectionData();
    }
  };

  const handleChangeUserRole = async (targetUserId: string, nextRole: RoleName) => {
    const res = await fetch(`/api/admin/users/${targetUserId}/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ roleName: nextRole, reason: `Role assigned to ${nextRole}` }),
    });
    if (res.ok) {
      setFeedback({ type: 'ok', text: `Role updated to ${nextRole}.` });
      await loadSectionData();
    }
  };

  const handleDeleteUser = async (targetUser: AdminUserRow) => {
    const reason = window.prompt(`Enter audit reason for deleting ${targetUser.email}:`);
    if (reason === null) return;
    const res = await fetch(`/api/admin/users/${targetUser.id}?reason=${encodeURIComponent(reason || 'Administrative removal')}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (res.ok) {
      setFeedback({
        type: 'ok',
        text: `User ${targetUser.email} deleted. Immutable USER_DELETED audit record preserved.`,
      });
      await loadSectionData();
    } else {
      setFeedback({ type: 'err', text: data.message || data.error });
    }
  };

  const handleCancelBooking = async (bookingId: string) => {
    const res = await fetch(`/api/admin/bookings/${bookingId}/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason: 'Cancelled by administrator' }),
    });
    if (res.ok) {
      setFeedback({ type: 'ok', text: 'Booking cancelled and ticket inventory restored.' });
      await loadSectionData();
    }
  };

  const handleCreateBackup = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/backups', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ notes: 'Manual encrypted full database backup' }),
      });
      const data = await res.json();
      if (res.ok) {
        setFeedback({ type: 'ok', text: `Encrypted backup ${data.backup.backup_name} created.` });
        await loadSectionData();
      } else {
        setFeedback({ type: 'err', text: data.message || data.error });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBackup = async (backup: BackupRecord) => {
    const res = await fetch(`/api/admin/backups/${backup.id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${backup.backup_name}.enc.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreTarget) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/backups/${restoreTarget.id}/restore`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          confirmation: restoreConfirmInput,
          reason: restoreReason || 'Full backup restore initiated by Super Admin',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setRestoreTarget(null);
        setRestoreConfirmInput('');
        setRestoreReason('');
        setFeedback({
          type: 'ok',
          text: `Database restored after SHA-256 verification. Pre-restoration safety backup created automatically.`,
        });
        await onRefreshEvents();
        await loadSectionData();
      } else {
        setFeedback({ type: 'err', text: data.message || data.error });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRestorePoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rpName.trim()) return;
    setBusy(true);
    try {
      const res = await fetch('/api/admin/restore-points', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: rpName, description: rpDesc }),
      });
      if (res.ok) {
        setRpName('');
        setRpDesc('');
        setFeedback({ type: 'ok', text: 'Configuration restore point captured (settings & feature flags only).' });
        await loadSectionData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreConfigPoint = async (rp: RestorePointRecord) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/restore-points/${rp.id}/restore`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setFeedback({
          type: 'ok',
          text: `Configuration "${rp.name}" restored. Users, bookings, tickets, events, and audit logs remain untouched.`,
        });
        await loadSectionData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleFlag = async (setting: SystemSettingRecord, flagKey: string) => {
    const updatedValue = {
      ...setting.setting_value,
      [flagKey]: !Boolean(setting.setting_value[flagKey]),
    };
    const res = await fetch('/api/admin/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ settingKey: setting.setting_key, settingValue: updatedValue }),
    });
    if (res.ok) {
      await loadSectionData();
    }
  };

  const sidebarItems: Array<{ id: AdminSection; label: string; icon: React.ReactNode; roles: RoleName[] }> = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" />, roles: ['super_admin', 'admin', 'event_manager'] },
    { id: 'events', label: 'Events & Tiers', icon: <CalendarPlus className="h-4 w-4" />, roles: ['super_admin', 'admin', 'event_manager'] },
    { id: 'bookings', label: 'All Bookings', icon: <Ticket className="h-4 w-4" />, roles: ['super_admin', 'admin', 'event_manager'] },
    { id: 'users', label: 'Users & RBAC', icon: <Users className="h-4 w-4" />, roles: ['super_admin', 'admin'] },
    { id: 'audit', label: 'Audit & Security', icon: <FileText className="h-4 w-4" />, roles: ['super_admin', 'admin'] },
    { id: 'backups', label: 'Backups & Restore', icon: <DatabaseBackup className="h-4 w-4" />, roles: ['super_admin'] },
  ];

  const visibleSidebar = sidebarItems.filter((item) => item.roles.includes(role));

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Sidebar (240px) */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-white p-5">
        <div className="pb-4 border-b border-slate-200">
          <p className="text-xs font-medium text-slate-500">Administration Console</p>
          <p className="mt-1 text-sm font-semibold text-slate-900 capitalize">
            {role.replace('_', ' ')}
          </p>
        </div>

        <nav className="mt-4 flex lg:flex-col gap-1 overflow-x-auto">
          {visibleSidebar.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                section === item.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      {/* Main Content Viewport */}
      <main className="flex-1 p-6 lg:p-10 max-w-6xl space-y-6">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div className="text-xs text-slate-500">
            Admin Console / <span className="font-medium text-slate-900 capitalize">{section}</span>
          </div>
          <span className="font-mono text-xs text-slate-500">{user?.email}</span>
        </div>

        {feedback && (
          <div
            className={`flex items-start gap-2.5 rounded-lg border p-3.5 text-xs ${
              feedback.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* OVERVIEW SECTION */}
        {section === 'overview' && overview && (
          <div className="space-y-8">
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-4">
              {[
                { label: 'Total Users', value: overview.stats.totalUsers, sub: `${overview.stats.activeUsers} active · ${overview.stats.suspendedUsers} suspended` },
                { label: '2FA Adoption', value: `${overview.stats.mfaAdoptionPercent}%`, sub: `${overview.stats.mfaAdoptedUsers} enrolled` },
                { label: 'Published Events', value: overview.stats.activeEvents, sub: `${overview.stats.totalEvents} total` },
                { label: 'Bookings', value: overview.stats.totalBookings, sub: `${overview.stats.confirmedBookings} confirmed · ${overview.stats.cancelledBookings} cancelled` },
                { label: 'Gross Revenue', value: `$${(overview.stats.revenueCents / 100).toLocaleString()}`, sub: 'Confirmed bookings' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs text-slate-500">{kpi.label}</p>
                  <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                    {kpi.value}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500 tabular-nums">{kpi.sub}</p>
                </div>
              ))}
            </div>

            {role !== 'event_manager' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm text-slate-900">
                    Recent Security Events
                  </div>
                  <div className="divide-y divide-slate-200">
                    {overview.recentSecurityEvents.length === 0 ? (
                      <p className="p-5 text-xs text-slate-500">No security alerts recorded.</p>
                    ) : (
                      overview.recentSecurityEvents.slice(0, 6).map((se) => (
                        <div key={se.id} className="px-5 py-3 text-xs flex items-start justify-between gap-4">
                          <div>
                            <p className="font-medium text-slate-900">{se.event_type}</p>
                            <p className="text-slate-500 mt-0.5">{se.description}</p>
                          </div>
                          <span className="font-mono text-slate-400 shrink-0 tabular-nums">
                            {new Date(se.created_at).toLocaleTimeString()}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm text-slate-900">
                    Recent Audit Activity
                  </div>
                  <div className="divide-y divide-slate-200">
                    {overview.recentAuditLogs.slice(0, 6).map((al) => (
                      <div key={al.id} className="px-5 py-3 text-xs flex items-start justify-between gap-4">
                        <div>
                          <p className="font-mono font-medium text-slate-900">{al.action}</p>
                          <p className="text-slate-500 mt-0.5">
                            {al.actor_email_snapshot} · {al.resource_type}
                          </p>
                        </div>
                        <span className="font-mono text-slate-400 shrink-0 tabular-nums">
                          {new Date(al.created_at).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* EVENTS MANAGEMENT */}
        {section === 'events' && (
          <div className="space-y-8">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="text-base font-semibold text-slate-900 pb-4 border-b border-slate-200">
                Create New Event
              </h2>
              <form onSubmit={handleCreateEvent} className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
                <input
                  type="text"
                  placeholder="Event Title"
                  value={newEventTitle}
                  onChange={(e) => setNewEventTitle(e.target.value)}
                  required
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <select
                  value={newEventCategory}
                  onChange={(e) => setNewEventCategory(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Venue Name"
                  value={newEventVenue}
                  onChange={(e) => setNewEventVenue(e.target.value)}
                  required
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="City"
                  value={newEventCity}
                  onChange={(e) => setNewEventCity(e.target.value)}
                  required
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="Summary description"
                  value={newEventSummary}
                  onChange={(e) => setNewEventSummary(e.target.value)}
                  className="md:col-span-2 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="Initial Tier Name"
                  value={newEventTierName}
                  onChange={(e) => setNewEventTierName(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="number"
                    placeholder="Price ($)"
                    value={newEventTierPrice}
                    onChange={(e) => setNewEventTierPrice(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                  <input
                    type="number"
                    placeholder="Quantity"
                    value={newEventTierQty}
                    onChange={(e) => setNewEventTierQty(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div className="md:col-span-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    Publish Event
                  </button>
                </div>
              </form>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 font-semibold text-sm text-slate-900">
                Managed Events ({events.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-medium">Event</th>
                      <th className="px-4 py-3 font-medium">Venue</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Ticket Tiers</th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {events.map((ev) => (
                      <tr key={ev.id}>
                        <td className="px-4 py-3 font-medium text-slate-900">{ev.title}</td>
                        <td className="px-4 py-3 text-slate-600">
                          {ev.venue_name} · {ev.city}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700">{ev.status}</td>
                        <td className="px-4 py-3 font-mono text-slate-600 tabular-nums">
                          {(ev.ticket_types || []).length} tiers
                        </td>
                        <td className="px-4 py-3 text-right">
                          {(role === 'super_admin' || role === 'admin') && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteOrArchiveEvent(ev.id)}
                              className="text-red-600 hover:text-red-800 font-medium cursor-pointer"
                            >
                              Delete / Archive
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* BOOKINGS SECTION */}
        {section === 'bookings' && (
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-slate-900">Bookings Registry</h2>
              <div className="relative w-full sm:w-64">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="search"
                  value={bookingSearch}
                  onChange={(e) => setBookingSearch(e.target.value)}
                  placeholder="Search reference or email..."
                  className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-medium">Reference</th>
                    <th className="px-4 py-3 font-medium">Attendee</th>
                    <th className="px-4 py-3 font-medium">Event</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Total</th>
                    <th className="px-4 py-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {bookings
                    .filter((b) => {
                      const q = bookingSearch.toLowerCase();
                      return (
                        !q ||
                        b.booking_reference.toLowerCase().includes(q) ||
                        b.attendee_email.toLowerCase().includes(q)
                      );
                    })
                    .map((b) => (
                      <tr key={b.id}>
                        <td className="px-4 py-3 font-mono font-medium text-slate-900">
                          {b.booking_reference}
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          {b.attendee_name} · {b.attendee_email}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{b.events?.title}</td>
                        <td className="px-4 py-3 font-mono text-slate-700">{b.status}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          ${(b.total_amount_cents / 100).toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {b.status === 'confirmed' && (role === 'super_admin' || role === 'admin') && (
                            <button
                              type="button"
                              onClick={() => void handleCancelBooking(b.id)}
                              className="text-red-600 hover:underline cursor-pointer"
                            >
                              Cancel
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* USERS & RBAC SECTION */}
        {section === 'users' && (
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Registered Users & RBAC</h2>
                <p className="text-xs text-slate-500">
                  Account deletion records an immutable audit entry before removing the identity.
                </p>
              </div>
              <input
                type="search"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search email or name..."
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs w-full sm:w-64"
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-medium">User</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">2FA</th>
                    <th className="px-4 py-3 font-medium">Created</th>
                    <th className="px-4 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {users
                    .filter((u) => {
                      const q = userSearch.toLowerCase();
                      return !q || u.email.toLowerCase().includes(q) || u.full_name.toLowerCase().includes(q);
                    })
                    .map((u) => {
                      const userRole = u.user_roles?.[0]?.roles?.name || 'user';
                      return (
                        <tr key={u.id}>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-900">{u.full_name || u.email}</p>
                            <p className="text-slate-500 font-mono">{u.email}</p>
                          </td>
                          <td className="px-4 py-3">
                            {role === 'super_admin' ? (
                              <select
                                value={userRole}
                                onChange={(e) => void handleChangeUserRole(u.id, e.target.value as RoleName)}
                                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                              >
                                <option value="super_admin">super_admin</option>
                                <option value="admin">admin</option>
                                <option value="event_manager">event_manager</option>
                                <option value="user">user</option>
                              </select>
                            ) : (
                              <span className="font-mono">{userRole}</span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={
                                u.account_status === 'active'
                                  ? 'text-emerald-700 font-medium'
                                  : 'text-red-600 font-medium'
                              }
                            >
                              {u.account_status}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono">
                            {u.mfa_enabled ? 'Enrolled' : 'Off'}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-500 tabular-nums">
                            {new Date(u.created_at).toLocaleDateString()}
                          </td>
                          <td className="px-4 py-3 text-right space-x-3 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void handleToggleUserStatus(u)}
                              className="text-blue-700 hover:underline cursor-pointer"
                            >
                              {u.account_status === 'suspended' ? 'Reactivate' : 'Suspend'}
                            </button>
                            {role === 'super_admin' && u.id !== user?.id && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteUser(u)}
                                className="text-red-600 hover:underline cursor-pointer"
                              >
                                Delete
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* AUDIT LOGS & SECURITY MONITORING */}
        {section === 'audit' && overview && (
          <div className="space-y-8">
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Immutable Audit Trail
                  </h2>
                  <p className="text-xs text-slate-500">
                    Protected by PostgreSQL triggers blocking UPDATE and DELETE. Preserves deleted-user snapshots.
                  </p>
                </div>
                <input
                  type="search"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Filter action or actor..."
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs w-full sm:w-64"
                />
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-medium">Timestamp</th>
                      <th className="px-4 py-3 font-medium">Action</th>
                      <th className="px-4 py-3 font-medium">Actor</th>
                      <th className="px-4 py-3 font-medium">Resource / Target</th>
                      <th className="px-4 py-3 font-medium">Reason / Metadata</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {overview.recentAuditLogs
                      .filter((log) => {
                        const q = auditSearch.toLowerCase();
                        return (
                          !q ||
                          log.action.toLowerCase().includes(q) ||
                          log.actor_email_snapshot.toLowerCase().includes(q)
                        );
                      })
                      .map((log) => (
                        <tr key={log.id}>
                          <td className="px-4 py-3 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                            {new Date(log.created_at).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                            {log.action}
                          </td>
                          <td className="px-4 py-3">
                            <span className="text-slate-800">{log.actor_email_snapshot}</span>
                            <span className="text-slate-400 ml-1">({log.actor_role_snapshot})</span>
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-600">
                            {log.resource_type}: {log.resource_id?.slice(0, 14) || '-'}
                          </td>
                          <td className="px-4 py-3 text-slate-600 max-w-xs truncate">
                            {log.reason || JSON.stringify(log.metadata)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>

            <PasswordSecurityLab showTitle={false} />
          </div>
        )}

        {/* BACKUP & RESTORE + CONFIGURATION RESTORE POINTS */}
        {section === 'backups' && role === 'super_admin' && (
          <div className="space-y-10">
            {/* 1. Full Database Backups */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">
                    1. Full Encrypted Database Backups
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Creates an AES-256-GCM encrypted snapshot with SHA-256 integrity verification. Restoring automatically creates a pre-restoration backup first.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCreateBackup()}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <DatabaseBackup className="h-4 w-4" />
                  CREATE BACKUP
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-medium">Backup Name</th>
                      <th className="px-4 py-3 font-medium">Type / Status</th>
                      <th className="px-4 py-3 font-medium">Encryption / Checksum</th>
                      <th className="px-4 py-3 font-medium">Created By</th>
                      <th className="px-4 py-3 font-medium text-right">Operations</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {backups.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                          No encrypted backups recorded yet. Click CREATE BACKUP above.
                        </td>
                      </tr>
                    ) : (
                      backups.map((bk) => (
                        <tr key={bk.id}>
                          <td className="px-4 py-3">
                            <p className="font-mono font-medium text-slate-900">{bk.backup_name}</p>
                            <p className="text-slate-500 tabular-nums">
                              {(bk.size_bytes / 1024).toFixed(1)} KB · {new Date(bk.created_at).toLocaleString()}
                            </p>
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-700">
                            {bk.backup_type} · {bk.status}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-600">
                            {bk.encryption_algorithm}
                            <div className="text-[11px] text-slate-400">
                              SHA256: {bk.checksum_sha256.slice(0, 16)}...
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-600">{bk.created_by_email}</td>
                          <td className="px-4 py-3 text-right space-x-3 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void handleDownloadBackup(bk)}
                              className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                            >
                              <Download className="h-3.5 w-3.5" />
                              Download
                            </button>
                            <button
                              type="button"
                              onClick={() => setRestoreTarget(bk)}
                              className="inline-flex items-center gap-1 text-amber-700 font-semibold hover:underline cursor-pointer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              RESTORE BACKUP
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 2. Configuration Restore Points (Isolated from Transactional Records) */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
              <div className="pb-4 border-b border-slate-200">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-5 w-5 text-blue-700" />
                  <h2 className="text-lg font-semibold text-slate-900">
                    2. System Configuration Restore Points
                  </h2>
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  <strong>Strict Isolation Guarantee:</strong> Configuration restore points capture ONLY <code className="font-mono">system_settings</code> and <code className="font-mono">platform.feature_flags</code>. Restoring a configuration restore point NEVER deletes users, bookings, tickets, events, or audit logs.
                </p>
              </div>

              {/* Active Feature Flags & Settings */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {settings.map((s) => (
                  <div key={s.id} className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2">
                    <p className="font-mono text-xs font-semibold text-slate-900">{s.setting_key}</p>
                    <p className="text-[11px] text-slate-500">{s.description}</p>
                    <div className="pt-2 space-y-1.5">
                      {Object.entries(s.setting_value).map(([k, v]) => (
                        <div key={k} className="flex items-center justify-between text-xs">
                          <span className="font-mono text-slate-700">{k}</span>
                          {typeof v === 'boolean' ? (
                            <button
                              type="button"
                              onClick={() => void handleToggleFlag(s, k)}
                              className={`px-2 py-0.5 rounded font-mono text-[11px] cursor-pointer ${
                                v ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {String(v)}
                            </button>
                          ) : (
                            <span className="font-mono text-slate-900 tabular-nums">{String(v)}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {/* Capture New Restore Point */}
              <form onSubmit={handleCreateRestorePoint} className="flex flex-col sm:flex-row gap-3 pt-2">
                <input
                  type="text"
                  value={rpName}
                  onChange={(e) => setRpName(e.target.value)}
                  placeholder="Restore Point Name (e.g. Pre-Maintenance Config)"
                  required
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  value={rpDesc}
                  onChange={(e) => setRpDesc(e.target.value)}
                  placeholder="Description"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  CREATE RESTORE POINT
                </button>
              </form>

              {/* Restore Points List */}
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
                {restorePoints.map((rp) => (
                  <div key={rp.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900">{rp.name}</p>
                      <p className="text-slate-500 mt-0.5">
                        {rp.description} · Created {new Date(rp.created_at).toLocaleString()} by {rp.created_by_email}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRestoreConfigPoint(rp)}
                      disabled={busy}
                      className="rounded-lg border border-blue-700 px-3.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Restore Config Only
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Confirmation Modal for Full Database Restore */}
            {restoreTarget && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
                <form
                  onSubmit={handleRestoreBackup}
                  className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-xl"
                >
                  <h3 className="text-lg font-semibold text-slate-900">Confirm Full Database Restore</h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    You are about to restore <strong className="font-mono">{restoreTarget.backup_name}</strong>. The server will validate the AES-256-GCM auth tag and SHA-256 checksum, create an automatic pre-restoration backup, and record this operation in <code className="font-mono">audit_logs</code>.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Reason for Restoration
                    </label>
                    <input
                      type="text"
                      value={restoreReason}
                      onChange={(e) => setRestoreReason(e.target.value)}
                      placeholder="Incident recovery / Rollback"
                      required
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Type <span className="font-mono font-bold">RESTORE</span> to confirm
                    </label>
                    <input
                      type="text"
                      value={restoreConfirmInput}
                      onChange={(e) => setRestoreConfirmInput(e.target.value)}
                      placeholder="RESTORE"
                      required
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setRestoreTarget(null)}
                      className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy || restoreConfirmInput !== 'RESTORE'}
                      className="rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                    >
                      Verify & Restore Database
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
