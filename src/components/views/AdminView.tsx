import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Ban,
  Camera,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Maximize2,
  Monitor,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import type {
  AdminBrowserFrameRecord,
  AdminBrowserPreviewSnapshot,
  AdminLoginEventRecord,
  AdminOverviewSnapshot,
  AdminUserActivityState,
  AdminUserRecord,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { usePolling } from '@/lib/usePolling';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface AdminViewProps {
  onToast?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

type StatusFilter = 'all' | AdminUserActivityState;
type GlobalTab = 'applications' | 'logins';

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusMeta(state: AdminUserActivityState): { label: string; dotClass: string; textClass: string } {
  switch (state) {
    case 'active':
      return {
        label: 'Active Now',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'idle':
      return {
        label: 'Idle',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'suspended':
      return {
        label: 'Suspended',
        dotClass: 'bg-red-500',
        textClass: 'text-red-700 dark:text-red-400',
      };
    default:
      return {
        label: 'Offline',
        dotClass: 'bg-slate-400 dark:bg-slate-500',
        textClass: 'text-[var(--muted-foreground)]',
      };
  }
}

function eventLabel(eventType: AdminLoginEventRecord['eventType']): {
  label: string;
  className: string;
} {
  switch (eventType) {
    case 'login':
      return { label: 'Sign In', className: 'text-emerald-700 dark:text-emerald-400' };
    case 'register':
      return { label: 'Registered', className: 'text-blue-700 dark:text-blue-400' };
    case 'logout':
      return { label: 'Sign Out', className: 'text-[var(--muted-foreground)]' };
    case 'password_reset':
      return { label: 'Password Reset', className: 'text-amber-700 dark:text-amber-400' };
    case 'session_revoked':
      return { label: 'Session Revoked', className: 'text-amber-700 dark:text-amber-400' };
    case 'failed_login':
      return { label: 'Failed Login', className: 'text-red-700 dark:text-red-400' };
    case 'access_denied':
      return { label: 'Access Denied', className: 'text-red-700 dark:text-red-400 font-semibold' };
    default:
      return { label: eventType, className: 'text-[var(--muted-foreground)]' };
  }
}

export function AdminView({ onToast }: AdminViewProps) {
  const [overview, setOverview] = useState<AdminOverviewSnapshot | null>(null);
  const [preview, setPreview] = useState<AdminBrowserPreviewSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [globalTab, setGlobalTab] = useState<GlobalTab>('applications');

  const [autoRefreshPreview, setAutoRefreshPreview] = useState(true);
  const [capturingFrame, setCapturingFrame] = useState(false);
  const [captureUrlInput, setCaptureUrlInput] = useState('');
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [lightboxFrame, setLightboxFrame] = useState<AdminBrowserFrameRecord | null>(null);

  const [mutatingUserId, setMutatingUserId] = useState<number | null>(null);

  const loadAdminData = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const [overviewRes, previewRes] = await Promise.all([
        ipcClient.invoke('admin:getOverview', {}),
        ipcClient.invoke('admin:getBrowserPreview', { limit: 12 }),
      ]);
      setOverview(overviewRes);
      setPreview(previewRes);
      setError(null);
      setSelectedUserId((prev) => {
        if (prev != null && overviewRes.users.some((u) => u.id === prev)) return prev;
        return overviewRes.users[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load admin console data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  // Live polling for agent browser preview and active user telemetry
  usePolling({
    enabled: autoRefreshPreview && !error,
    intervalMs: 4000,
    onPoll: async () => {
      const [previewRes, overviewRes] = await Promise.all([
        ipcClient.invoke('admin:getBrowserPreview', { limit: 12 }),
        ipcClient.invoke('admin:getOverview', {}),
      ]);
      setPreview(previewRes);
      setOverview(overviewRes);
    },
    onError: () => {
      // Non-fatal background refresh error; keep last good snapshot visible
    },
  });

  const handleCaptureLiveFrame = async () => {
    setCapturingFrame(true);
    try {
      const targetUrl = captureUrlInput.trim() || undefined;
      const res = await ipcClient.invoke('admin:captureBrowserFrame', {
        ...(targetUrl ? { targetUrl } : {}),
      });
      if (res.ok && res.frame) {
        setSelectedFrameId(res.frame.id);
        onToast?.('Captured live browser preview frame.', 'success');
        const previewRes = await ipcClient.invoke('admin:getBrowserPreview', { limit: 12 });
        setPreview(previewRes);
      } else {
        onToast?.(res.message || 'Could not capture live browser frame.', 'error');
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Live capture failed.', 'error');
    } finally {
      setCapturingFrame(false);
    }
  };

  const handleRevokeSessions = async (user: AdminUserRecord) => {
    setMutatingUserId(user.id);
    try {
      const res = await ipcClient.invoke('admin:revokeUserSessions', { userId: user.id });
      onToast?.(
        `Revoked ${res.revokedCount} active session(s) for ${user.email}.`,
        'success'
      );
      await loadAdminData(true);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not revoke sessions.', 'error');
    } finally {
      setMutatingUserId(null);
    }
  };

  const handleToggleSuspend = async (user: AdminUserRecord) => {
    setMutatingUserId(user.id);
    try {
      const nextSuspended = !user.isSuspended;
      await ipcClient.invoke('admin:toggleUserActive', {
        userId: user.id,
        suspended: nextSuspended,
      });
      onToast?.(
        nextSuspended
          ? `Suspended ${user.email} and ended active sessions.`
          : `Reactivated ${user.email}.`,
        'success'
      );
      await loadAdminData(true);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not update account status.', 'error');
    } finally {
      setMutatingUserId(null);
    }
  };

  const filteredUsers = useMemo(() => {
    if (!overview) return [];
    const q = searchQuery.trim().toLowerCase();
    return overview.users.filter((u) => {
      if (statusFilter !== 'all' && u.activityState !== statusFilter) return false;
      if (!q) return true;
      return (
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.loginId.toLowerCase().includes(q) ||
        u.activeTargetCompanies.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [overview, searchQuery, statusFilter]);

  const selectedUser = useMemo(() => {
    if (!overview) return null;
    if (selectedUserId != null) {
      const match = overview.users.find((u) => u.id === selectedUserId);
      if (match) return match;
    }
    return filteredUsers[0] ?? overview.users[0] ?? null;
  }, [overview, selectedUserId, filteredUsers]);

  const activeFrame = useMemo(() => {
    if (!preview) return null;
    if (selectedFrameId) {
      const match = preview.recentFrames.find((f) => f.id === selectedFrameId);
      if (match) return match;
    }
    return preview.latestFrame ?? preview.recentFrames[0] ?? null;
  }, [preview, selectedFrameId]);

  if (loading && !overview) {
    return (
      <div className="space-y-6" data-testid="admin-view-loading">
        <div className="h-8 w-56 rounded bg-[var(--secondary)] animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-lg bg-[var(--secondary)] animate-pulse" />
          ))}
        </div>
        <div className="h-80 rounded-lg bg-[var(--secondary)] animate-pulse" />
      </div>
    );
  }

  if (error && !overview) {
    return (
      <Card data-testid="admin-access-error">
        <CardContent className="p-8 text-center space-y-3">
          <ShieldAlert className="h-8 w-8 text-red-500 mx-auto" />
          <h1 className="text-lg font-semibold">Admin Access Unavailable</h1>
          <p className="text-sm text-[var(--muted-foreground)] max-w-md mx-auto">{error}</p>
          <Button variant="outline" size="sm" onClick={() => void loadAdminData()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const totals = overview?.totals ?? {
    totalUsers: 0,
    activeUsersNow: 0,
    idleUsers: 0,
    offlineUsers: 0,
    suspendedUsers: 0,
    activeSessions: 0,
    totalApplications: 0,
    totalInterviews: 0,
    totalOffers: 0,
    activeApplyQueueCount: 0,
  };

  return (
    <div className="space-y-6" data-testid="admin-console-view">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--border)]">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[var(--accent)] shrink-0" />
            <h1 className="text-xl font-bold tracking-tight">Admin Console</h1>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Restricted to authorized administrator:{' '}
            <span className="font-mono text-[var(--foreground)]">
              {overview?.authorizedAdminEmail}
            </span>
            {overview?.generatedAt && (
              <>
                {' '}
                · Updated {formatDateTime(overview.generatedAt)}
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadAdminData()}
            disabled={refreshing}
            className="whitespace-nowrap shrink-0"
            data-testid="admin-refresh-btn"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* 4 Key KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--muted-foreground)]">
            <span>Total Users</span>
            <Users className="h-3.5 w-3.5" />
          </div>
          <div
            data-testid="admin-kpi-total-users"
            className="text-2xl font-bold font-mono tabular-nums mt-1.5"
          >
            {totals.totalUsers}
          </div>
          <div className="text-xs text-[var(--muted-foreground)] mt-1 font-mono tabular-nums">
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              {totals.activeUsersNow} active
            </span>{' '}
            · {totals.idleUsers} idle · {totals.offlineUsers} offline
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--muted-foreground)]">
            <span>Active Sessions</span>
            <Activity className="h-3.5 w-3.5" />
          </div>
          <div
            data-testid="admin-kpi-active-sessions"
            className="text-2xl font-bold font-mono tabular-nums mt-1.5"
          >
            {totals.activeSessions}
          </div>
          <div className="text-xs text-[var(--muted-foreground)] mt-1">
            {totals.suspendedUsers > 0
              ? `${totals.suspendedUsers} account(s) suspended`
              : 'All accounts in good standing'}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--muted-foreground)]">
            <span>Applications Tracked</span>
            <CheckCircle2 className="h-3.5 w-3.5" />
          </div>
          <div
            data-testid="admin-kpi-total-apps"
            className="text-2xl font-bold font-mono tabular-nums mt-1.5"
          >
            {totals.totalApplications}
          </div>
          <div className="text-xs text-[var(--muted-foreground)] mt-1 font-mono tabular-nums">
            {totals.totalInterviews} interviews · {totals.totalOffers} offers
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--muted-foreground)]">
            <span>Apply Agent Status</span>
            <Monitor className="h-3.5 w-3.5" />
          </div>
          <div className="flex items-center gap-2 mt-1.5">
            <span
              className={cn(
                'h-2.5 w-2.5 rounded-full shrink-0',
                preview?.agentRunning
                  ? 'bg-emerald-500 google-live-pulse text-emerald-500'
                  : 'bg-slate-400'
              )}
            />
            <span className="text-lg font-bold tracking-tight">
              {preview?.agentRunning ? 'Running' : 'Idle'}
            </span>
          </div>
          <div className="text-xs text-[var(--muted-foreground)] mt-1 truncate">
            {preview?.agentRunning && preview.currentCompany
              ? `${preview.agentStep} · ${preview.currentCompany}`
              : `${totals.activeApplyQueueCount} item(s) in apply queue`}
          </div>
        </div>
      </div>

      {/* Live Agent Browser Preview (Admin Only) */}
      <Card data-testid="admin-browser-preview-card">
        <CardHeader className="pb-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Monitor className="h-4 w-4 text-[var(--accent)] shrink-0" />
                <CardTitle>Live Agent Browser Preview</CardTitle>
              </div>
              <CardDescription>
                Admin-only viewport showing what the Auto-Apply browser agent is viewing and
                filling in real time
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setAutoRefreshPreview((v) => !v)}
                aria-pressed={autoRefreshPreview}
                className={cn(
                  'h-8 px-2.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  autoRefreshPreview
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                )}
              >
                {autoRefreshPreview ? 'Live Sync: On (4s)' : 'Live Sync: Paused'}
              </button>

              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleCaptureLiveFrame()}
                disabled={capturingFrame}
                className="whitespace-nowrap shrink-0"
                data-testid="admin-capture-frame-btn"
              >
                {capturingFrame ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Camera className="h-3.5 w-3.5" />
                )}
                Capture Live Frame
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Optional URL input for on-demand live browser snapshot */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Globe className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={captureUrlInput}
                onChange={(e) => setCaptureUrlInput(e.target.value)}
                placeholder="Optional: paste a public job/ATS URL to preview, or leave blank to capture current workspace/agent view"
                aria-label="Preview target URL"
                className="pl-8 h-8 text-xs font-mono"
              />
            </div>
            <div className="text-[11px] text-[var(--muted-foreground)] shrink-0">
              {preview?.browserAvailable
                ? 'Headless Chromium ready'
                : 'Chromium unavailable on host'}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Compact Browser Chrome Frame */}
            <div className="lg:col-span-8 rounded-lg border border-[var(--border)] bg-[var(--background)] overflow-hidden">
              {/* Simulated Browser Address Bar */}
              <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-[var(--border)] bg-[var(--secondary)]/60">
                <div className="flex items-center gap-1.5 shrink-0" aria-hidden="true">
                  <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                  <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                  <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                </div>

                <div
                  data-testid="admin-browser-url"
                  className="flex-1 min-w-0 rounded border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 text-[11px] font-mono text-[var(--muted-foreground)] truncate"
                >
                  {activeFrame?.url || preview?.currentUrl || 'about:blank — waiting for agent frame'}
                </div>

                {activeFrame && (
                  <button
                    type="button"
                    onClick={() => setLightboxFrame(activeFrame)}
                    aria-label="Expand browser preview"
                    className="p-1 rounded text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--card)] cursor-pointer shrink-0"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Viewport Canvas */}
              <div className="aspect-video w-full bg-slate-950/95 flex items-center justify-center relative overflow-hidden">
                {activeFrame?.imageDataUrl ? (
                  <img
                    src={activeFrame.imageDataUrl}
                    alt={`${activeFrame.label} — ${activeFrame.company}`}
                    data-testid="admin-browser-frame-img"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <div
                    data-testid="admin-browser-empty"
                    className="text-center px-6 py-8 space-y-2.5 max-w-md"
                  >
                    <Monitor className="h-7 w-7 text-slate-400 mx-auto" />
                    <div className="text-sm font-medium text-slate-100">
                      No agent browser frame captured yet
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Playwright step screenshots appear here automatically while Auto-Apply fills
                      employer ATS forms, or click Capture Live Frame to inspect the browser now.
                    </p>
                  </div>
                )}
              </div>

              {/* Bottom Caption Bar */}
              <div className="px-3 py-2 border-t border-[var(--border)] bg-[var(--card)] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="truncate font-medium text-[var(--foreground)]">
                  {activeFrame
                    ? `${activeFrame.label} · ${activeFrame.company} (${activeFrame.jobTitle})`
                    : preview?.lastMessage || 'Agent idle'}
                </div>
                <div className="font-mono text-[11px] text-[var(--muted-foreground)] shrink-0">
                  {activeFrame ? formatDateTime(activeFrame.timestamp) : '—'}
                </div>
              </div>
            </div>

            {/* Agent Telemetry & Recent Step Filmstrip */}
            <div className="lg:col-span-4 space-y-3">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--secondary)]/30 p-3.5 space-y-2 text-xs">
                <div className="font-semibold text-[var(--foreground)]">Agent Session Details</div>
                <div className="grid grid-cols-[96px_1fr] gap-y-1.5 text-[11px]">
                  <span className="text-[var(--muted-foreground)]">State</span>
                  <span className="font-mono font-medium text-[var(--foreground)]">
                    {preview?.agentRunning ? `Running (${preview.agentStep})` : preview?.agentStep || 'idle'}
                  </span>
                  <span className="text-[var(--muted-foreground)]">Active Role</span>
                  <span className="truncate text-[var(--foreground)]">
                    {preview?.currentJobTitle || 'None'}
                  </span>
                  <span className="text-[var(--muted-foreground)]">Company</span>
                  <span className="truncate text-[var(--foreground)]">
                    {preview?.currentCompany || 'None'}
                  </span>
                  <span className="text-[var(--muted-foreground)]">Frames</span>
                  <span className="font-mono tabular-nums text-[var(--foreground)]">
                    {preview?.recentFrames.length ?? 0} captured
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--foreground)]">
                  Recent Browser Steps
                </div>
                {preview && preview.recentFrames.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2 max-h-[220px] overflow-y-auto pr-0.5">
                    {preview.recentFrames.map((frame) => {
                      const isCurrent = activeFrame?.id === frame.id;
                      return (
                        <button
                          key={frame.id}
                          type="button"
                          onClick={() => setSelectedFrameId(frame.id)}
                          className={cn(
                            'text-left rounded-md border overflow-hidden transition-colors cursor-pointer bg-[var(--card)]',
                            isCurrent
                              ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]'
                              : 'border-[var(--border)] hover:border-[var(--accent)]/50'
                          )}
                        >
                          <div className="aspect-video bg-slate-950 overflow-hidden">
                            <img
                              src={frame.imageDataUrl}
                              alt={frame.label}
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="px-2 py-1">
                            <div className="text-[11px] font-medium truncate text-[var(--foreground)]">
                              {frame.label}
                            </div>
                            <div className="text-[10px] font-mono text-[var(--muted-foreground)] truncate">
                              {formatRelativeTime(frame.timestamp)}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-md border border-dashed border-[var(--border)] p-4 text-center text-xs text-[var(--muted-foreground)]">
                    Captured Playwright steps will list here for frame-by-frame inspection.
                  </div>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Users Directory & Per-User Dossier */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <Card className="lg:col-span-7" data-testid="admin-users-table-card">
          <CardHeader className="pb-3 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <CardTitle>Registered Users &amp; Activity</CardTitle>
                <CardDescription>
                  Click any user to inspect their Login ID, sessions, and where they are applying
                </CardDescription>
              </div>
              <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)] whitespace-nowrap shrink-0">
                {filteredUsers.length} of {totals.totalUsers} users
              </span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by name, email, Login ID (USR-0001), or company..."
                  aria-label="Filter users"
                  className="pl-8 h-8 text-xs"
                />
              </div>
              <div
                role="group"
                aria-label="Filter users by status"
                className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--secondary)]/60 p-0.5 shrink-0 overflow-x-auto"
              >
                {(['all', 'active', 'idle', 'offline', 'suspended'] as const).map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setStatusFilter(status)}
                    aria-pressed={statusFilter === status}
                    className={cn(
                      'px-2 py-1 text-[11px] font-medium rounded transition-colors capitalize whitespace-nowrap shrink-0 cursor-pointer',
                      statusFilter === status
                        ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                        : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    )}
                  >
                    {status}
                  </button>
                ))}
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-y border-[var(--border)] bg-[var(--secondary)]/40 text-left text-[11px] text-[var(--muted-foreground)]">
                    <th className="py-2.5 pl-5 pr-3 font-medium whitespace-nowrap">User</th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">Login ID</th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">Status</th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">Where Applying</th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Apps</th>
                    <th className="py-2.5 pl-3 pr-5 font-medium text-right whitespace-nowrap">Last Seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-10 text-center text-[var(--muted-foreground)]"
                      >
                        No users match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((user) => {
                      const st = statusMeta(user.activityState);
                      const isSelected = selectedUser?.id === user.id;
                      return (
                        <tr
                          key={user.id}
                          onClick={() => setSelectedUserId(user.id)}
                          data-testid={`admin-user-row-${user.loginId}`}
                          className={cn(
                            'cursor-pointer transition-colors',
                            isSelected
                              ? 'bg-[var(--accent)]/8'
                              : 'hover:bg-[var(--secondary)]/40'
                          )}
                        >
                          <td className="py-2.5 pl-5 pr-3">
                            <div className="font-semibold text-[var(--foreground)] truncate max-w-[170px]">
                              {user.fullName}
                              {user.isAdmin && (
                                <span className="ml-1.5 text-[10px] font-mono uppercase text-[var(--accent)]">
                                  Admin
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--muted-foreground)] truncate max-w-[180px]">
                              {user.email}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[var(--foreground)] whitespace-nowrap">
                            {user.loginId}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={cn('inline-flex items-center gap-1.5 font-medium', st.textClass)}>
                              <span className={cn('h-2 w-2 rounded-full shrink-0', st.dotClass)} />
                              {st.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 max-w-[170px]">
                            {user.activeTargetCompanies.length > 0 ? (
                              <div className="truncate text-[var(--foreground)]">
                                {user.activeTargetCompanies.slice(0, 3).join(', ')}
                                {user.activeTargetCompanies.length > 3
                                  ? ` +${user.activeTargetCompanies.length - 3}`
                                  : ''}
                              </div>
                            ) : (
                              <span className="text-[var(--muted-foreground)]">No applications yet</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <span className="font-semibold text-[var(--foreground)]">
                              {user.totalApplications}
                            </span>
                            {user.interviewsCount > 0 && (
                              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 ml-1">
                                ({user.interviewsCount} int)
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[11px] text-[var(--muted-foreground)] whitespace-nowrap">
                            {formatRelativeTime(user.lastActiveAt || user.lastLoginAt)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        {/* Selected User Dossier */}
        <Card className="lg:col-span-5" data-testid="admin-user-dossier-card">
          <CardHeader className="pb-3">
            {selectedUser ? (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="truncate">{selectedUser.fullName}</CardTitle>
                    <CardDescription className="truncate font-mono text-[11px] mt-0.5">
                      {selectedUser.loginId} · {selectedUser.email}
                    </CardDescription>
                  </div>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 text-xs font-medium shrink-0',
                      statusMeta(selectedUser.activityState).textClass
                    )}
                  >
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full',
                        statusMeta(selectedUser.activityState).dotClass
                      )}
                    />
                    {statusMeta(selectedUser.activityState).label}
                  </span>
                </div>

                {!selectedUser.isAdmin && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        mutatingUserId === selectedUser.id ||
                        selectedUser.activeSessionsCount === 0
                      }
                      onClick={() => void handleRevokeSessions(selectedUser)}
                      className="h-7 text-xs whitespace-nowrap"
                      data-testid="admin-revoke-sessions-btn"
                    >
                      <UserX className="h-3.5 w-3.5" />
                      Revoke Sessions ({selectedUser.activeSessionsCount})
                    </Button>
                    <Button
                      variant={selectedUser.isSuspended ? 'outline' : 'destructive'}
                      size="sm"
                      disabled={mutatingUserId === selectedUser.id}
                      onClick={() => void handleToggleSuspend(selectedUser)}
                      className="h-7 text-xs whitespace-nowrap"
                      data-testid="admin-toggle-suspend-btn"
                    >
                      {selectedUser.isSuspended ? (
                        <>
                          <UserCheck className="h-3.5 w-3.5" />
                          Reactivate User
                        </>
                      ) : (
                        <>
                          <Ban className="h-3.5 w-3.5" />
                          Suspend User
                        </>
                      )}
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <CardTitle>User Dossier</CardTitle>
            )}
          </CardHeader>

          <CardContent className="space-y-5">
            {selectedUser ? (
              <>
                <div className="grid grid-cols-3 gap-3 pb-4 border-b border-[var(--border)] text-xs">
                  <div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">Sessions</div>
                    <div className="font-mono font-bold text-base tabular-nums">
                      {selectedUser.activeSessionsCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">Applications</div>
                    <div className="font-mono font-bold text-base tabular-nums">
                      {selectedUser.totalApplications}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">Int / Offers</div>
                    <div className="font-mono font-bold text-base tabular-nums">
                      {selectedUser.interviewsCount} / {selectedUser.offersCount}
                    </div>
                  </div>
                  <div className="col-span-3 grid grid-cols-2 gap-2 pt-2 text-[11px]">
                    <div>
                      <span className="text-[var(--muted-foreground)]">Joined: </span>
                      <span className="font-mono">{formatDateTime(selectedUser.createdAt)}</span>
                    </div>
                    <div>
                      <span className="text-[var(--muted-foreground)]">Last login: </span>
                      <span className="font-mono">{formatDateTime(selectedUser.lastLoginAt)}</span>
                    </div>
                  </div>
                </div>

                {/* Where They Are Applying */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold">Where They Are Applying</div>
                  {selectedUser.recentApplications.length === 0 ? (
                    <div className="text-xs text-[var(--muted-foreground)] py-3">
                      No applications submitted by this user yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)] max-h-[210px] overflow-y-auto">
                      {selectedUser.recentApplications.map((app) => (
                        <div
                          key={app.id}
                          className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{app.roleTitle}</div>
                            <div className="text-[11px] text-[var(--muted-foreground)] truncate">
                              {app.company} · {app.source}
                              {app.atsScore != null ? ` · ${app.atsScore} ATS` : ''}
                            </div>
                          </div>
                          <div className="text-right shrink-0 space-y-0.5">
                            <div className="font-mono text-[11px] capitalize text-[var(--foreground)]">
                              {app.status}
                            </div>
                            {app.applyUrl && (
                              <a
                                href={app.applyUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-[10px] text-[var(--accent)] hover:underline"
                              >
                                Link <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* User Login History */}
                <div className="space-y-2 pt-3 border-t border-[var(--border)]">
                  <div className="text-xs font-semibold">Login &amp; Access History</div>
                  {selectedUser.recentLogins.length === 0 ? (
                    <div className="text-xs text-[var(--muted-foreground)] py-2">
                      No login events recorded yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)] max-h-[180px] overflow-y-auto">
                      {selectedUser.recentLogins.map((ev) => {
                        const meta = eventLabel(ev.eventType);
                        return (
                          <div
                            key={ev.id}
                            className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className={cn('font-medium', meta.className)}>
                                {meta.label}
                              </span>
                              <span className="ml-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                                {ev.loginId}
                              </span>
                              {ev.ipAddress && (
                                <div className="text-[10px] font-mono text-[var(--muted-foreground)] truncate">
                                  IP: {ev.ipAddress}
                                </div>
                              )}
                            </div>
                            <span className="font-mono text-[10px] text-[var(--muted-foreground)] shrink-0">
                              {formatDateTime(ev.createdAt)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="text-xs text-[var(--muted-foreground)] py-8 text-center">
                Select a user row to view full profile, login history, and application activity.
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Global Activity Tabs: All Applications vs Login & Security Audit */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle>Global Workspace Audit</CardTitle>
              <CardDescription>
                Cross-user application destinations and authentication / access security log
              </CardDescription>
            </div>
            <div
              role="tablist"
              aria-label="Global audit view"
              className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--secondary)]/60 p-0.5 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={globalTab === 'applications'}
                onClick={() => setGlobalTab('applications')}
                className={cn(
                  'px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  globalTab === 'applications'
                    ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                )}
              >
                All Applications ({overview?.recentApplications.length ?? 0})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={globalTab === 'logins'}
                onClick={() => setGlobalTab('logins')}
                className={cn(
                  'px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  globalTab === 'logins'
                    ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                )}
              >
                Login &amp; Security Log ({overview?.recentLogins.length ?? 0})
              </button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="overflow-x-auto">
            {globalTab === 'applications' ? (
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-y border-[var(--border)] bg-[var(--secondary)]/40 text-left text-[11px] text-[var(--muted-foreground)]">
                    <th className="py-2.5 pl-5 pr-3 font-medium">User</th>
                    <th className="py-2.5 px-3 font-medium">Company</th>
                    <th className="py-2.5 px-3 font-medium">Role</th>
                    <th className="py-2.5 px-3 font-medium">Source</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">ATS</th>
                    <th className="py-2.5 pl-3 pr-5 font-medium text-right">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {(overview?.recentApplications ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[var(--muted-foreground)]">
                        No applications tracked across users yet.
                      </td>
                    </tr>
                  ) : (
                    (overview?.recentApplications ?? []).map((app) => (
                      <tr key={app.id} className="hover:bg-[var(--secondary)]/30">
                        <td className="py-2.5 pl-5 pr-3">
                          <div className="font-medium text-[var(--foreground)]">{app.userName}</div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            {app.userEmail}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-medium text-[var(--foreground)]">
                          {app.company}
                        </td>
                        <td className="py-2.5 px-3 max-w-[220px] truncate">{app.roleTitle}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--muted-foreground)]">
                          {app.source}
                        </td>
                        <td className="py-2.5 px-3 capitalize font-medium">{app.status}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {app.atsScore != null ? `${app.atsScore}` : '—'}
                        </td>
                        <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[11px] text-[var(--muted-foreground)] whitespace-nowrap">
                          {formatDateTime(app.submittedAt || app.updatedAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-y border-[var(--border)] bg-[var(--secondary)]/40 text-left text-[11px] text-[var(--muted-foreground)]">
                    <th className="py-2.5 pl-5 pr-3 font-medium">Time</th>
                    <th className="py-2.5 px-3 font-medium">Event</th>
                    <th className="py-2.5 px-3 font-medium">Login ID</th>
                    <th className="py-2.5 px-3 font-medium">Account</th>
                    <th className="py-2.5 px-3 font-medium">IP Address</th>
                    <th className="py-2.5 pl-3 pr-5 font-medium">Client / Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {(overview?.recentLogins ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[var(--muted-foreground)]">
                        No login or security events logged yet.
                      </td>
                    </tr>
                  ) : (
                    (overview?.recentLogins ?? []).map((ev) => {
                      const meta = eventLabel(ev.eventType);
                      return (
                        <tr key={ev.id} className="hover:bg-[var(--secondary)]/30">
                          <td className="py-2.5 pl-5 pr-3 font-mono text-[11px] text-[var(--muted-foreground)] whitespace-nowrap">
                            {formatDateTime(ev.createdAt)}
                          </td>
                          <td className={cn('py-2.5 px-3 whitespace-nowrap', meta.className)}>
                            {meta.label}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                            {ev.loginId}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-[var(--foreground)]">
                              {ev.fullName || '—'}
                            </div>
                            <div className="text-[11px] text-[var(--muted-foreground)]">
                              {ev.email}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--muted-foreground)]">
                            {ev.ipAddress || 'local'}
                          </td>
                          <td className="py-2.5 pl-3 pr-5 text-[11px] text-[var(--muted-foreground)] max-w-[260px] truncate">
                            {ev.userAgent || '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Expandable Browser Frame Lightbox */}
      {lightboxFrame && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Expanded browser preview frame"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxFrame(null);
          }}
        >
          <div className="w-full max-w-5xl rounded-xl border border-[var(--border)] bg-[var(--card)] overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold truncate">
                  {lightboxFrame.label} — {lightboxFrame.company}
                </div>
                <div className="text-xs font-mono text-[var(--muted-foreground)] truncate">
                  {lightboxFrame.url}
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setLightboxFrame(null)}
                aria-label="Close expanded preview"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="bg-slate-950 max-h-[80vh] flex items-center justify-center overflow-auto">
              <img
                src={lightboxFrame.imageDataUrl}
                alt={lightboxFrame.label}
                className="max-w-full max-h-[78vh] object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
