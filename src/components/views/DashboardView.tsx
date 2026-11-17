import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  AuditLogRecord,
  DashboardSnapshot,
  NavSection,
  PlatformInfo,
  SecretStatus,
  WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface DashboardViewProps {
  settings: AppSettings;
  secrets: SecretStatus;
  stats: WorkspaceStats | null;
  auditLogs: AuditLogRecord[];
  platformInfo: PlatformInfo | null;
  onNavigate: (section: NavSection) => void;
  onOpenOnboarding: () => void;
  onRefreshWorkspace?: () => Promise<void>;
}

const AUTH_STATUS_LABELS: Record<string, string> = {
  connected: 'Connected',
  session_ready: 'Session Ready',
  needs_login: 'Needs Login',
  api_ready: 'API Ready',
  unconfigured: 'Not Configured',
};

export function DashboardView({
  settings,
  secrets,
  stats,
  auditLogs,
  platformInfo,
  onNavigate,
  onOpenOnboarding,
  onRefreshWorkspace,
}: DashboardViewProps) {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [busyAction, setBusyAction] = useState<'start' | 'pause' | 'resume' | 'stop' | 'cycle' | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('dashboard:getSummary');
      setSnapshot(res);
    } catch {
      // Keep previous snapshot on transient read failure
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot, stats?.jobsCount, stats?.applicationsCount]);

  useEffect(() => {
    if (snapshot?.autopilot.state !== 'running') return;
    const timer = setInterval(() => {
      void loadSnapshot();
    }, 4000);
    return () => clearInterval(timer);
  }, [snapshot?.autopilot.state, loadSnapshot]);

  const handleAutopilotAction = async (
    action: 'start' | 'pause' | 'resume' | 'stop' | 'cycle'
  ) => {
    setBusyAction(action);
    setActionMsg(null);
    try {
      if (action === 'start') {
        await ipcClient.invoke('autopilot:start', { runCycleImmediately: true });
        setActionMsg('Autopilot started and initial pipeline cycle completed.');
      } else if (action === 'pause') {
        await ipcClient.invoke('autopilot:pause', { reason: 'Paused from Dashboard' });
        setActionMsg('Autopilot paused. Queued tasks are preserved.');
      } else if (action === 'resume') {
        await ipcClient.invoke('autopilot:resume', { runCycleImmediately: true });
        setActionMsg('Autopilot resumed.');
      } else if (action === 'stop') {
        await ipcClient.invoke('autopilot:stop');
        setActionMsg('Autopilot stopped.');
      } else {
        const res = await ipcClient.invoke('autopilot:runCycleNow', {
          includeDiscovery: true,
          includeTracking: true,
          maxTasks: 15,
        });
        setActionMsg(
          `Pipeline cycle processed ${res.processedCount} task(s), ${res.enqueuedCount} newly queued.`
        );
      }
      await loadSnapshot();
      await onRefreshWorkspace?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const apState = snapshot?.autopilot.state ?? 'idle';
  const todayStats = snapshot?.todayStats ?? {
    jobsDiscoveredToday: 0,
    tailoredToday: 0,
    appliedToday: 0,
    responsesToday: 0,
    interviewsTotal: 0,
  };

  const kpis = [
    {
      label: 'Found Today',
      value: todayStats.jobsDiscoveredToday,
      sub: `${stats?.jobsCount ?? 0} active · ${stats?.eligibleJobsCount ?? 0} eligible`,
    },
    {
      label: 'Tailored Today',
      value: todayStats.tailoredToday,
      sub: `${stats?.applicationsCount ?? 0} tracked application(s)`,
    },
    {
      label: 'Applied Today',
      value: todayStats.appliedToday,
      sub: settings.applyDryRun ? 'Dry-run mode active' : 'Rate-limited & audited',
    },
    {
      label: 'Responses Today',
      value: todayStats.responsesToday,
      sub: `${todayStats.interviewsTotal} active interview(s) · ${stats?.reviewQueueCount ?? 0} to review`,
    },
  ];

  const maxFunnelCount = Math.max(
    1,
    ...(snapshot?.responseFunnel.map((s) => s.count) ?? [1])
  );

  const checks = [
    {
      label: 'Autopilot Durable Queue',
      detail: `${apState.toUpperCase()} · ${snapshot?.autopilot.queuedCount ?? 0} queued · concurrency ${settings.autopilotConcurrency}`,
      ready: apState === 'running',
    },
    {
      label: 'Job Discovery & Matching',
      detail: `Scheduler ${settings.schedulerEnabled ? `${settings.fastPollMinutes}m/${settings.aggregatorPollMinutes}m` : 'standby'} · Cutoff ≥${settings.matchEligibilityThreshold}`,
      ready: settings.schedulerEnabled,
    },
    {
      label: 'Apply Engine & Safety Rails',
      detail: settings.applyKillSwitch
        ? 'Kill Switch Active'
        : settings.applyDryRun
          ? 'Dry-Run Mode Active'
          : `Default review-first (${settings.applyMinDelaySec}–${settings.applyMaxDelaySec}s delay)`,
      ready: !settings.applyKillSwitch,
    },
    {
      label: 'Inbox Tracker & Auto-Ghost',
      detail: `Poll ${settings.inboxPollEnabled ? `every ${settings.inboxPollMinutes}m` : 'paused'} · Ghost ${settings.autoGhostAfterDays}d`,
      ready: settings.inboxPollEnabled,
    },
    {
      label: 'SQLite + Drizzle + Vault',
      detail: `Schema ${stats?.schemaVersion ?? '0006_phase7_autopilot'} · ${secrets.encryptionBackend} · ${platformInfo?.runtime ?? 'desktop'}`,
      ready: Boolean(stats),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Autopilot Mission Control</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            End-to-end durable automation: Discover → Match → Tailor → ATS Check → Apply → Track.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={onOpenOnboarding}>
            <RotateCcw className="h-3.5 w-3.5" />
            Setup Wizard
          </Button>
          <Button variant="outline" size="sm" onClick={() => onNavigate('review-queue')}>
            Review Queue ({stats?.reviewQueueCount ?? 0})
          </Button>
          <Button variant="outline" size="sm" onClick={() => onNavigate('jobs')}>
            Jobs Feed
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Autopilot Primary Control Card */}
      <Card className="border-[var(--accent)]/40">
        <CardContent className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-base font-semibold flex items-center gap-2">
                <Zap className="h-4 w-4 text-[var(--accent)]" />
                One-Click Autopilot
              </span>
              <span
                data-testid="autopilot-state-badge"
                data-loaded={snapshot ? 'true' : 'false'}
                className={cn(
                  'px-2.5 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wide',
                  apState === 'running'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : apState === 'paused'
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      : 'bg-[var(--secondary)] text-[var(--muted-foreground)]'
                )}
              >
                {apState}
              </span>
              {settings.applyKillSwitch && (
                <span className="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                  Kill Switch Active
                </span>
              )}
            </div>
            <div className="text-xs text-[var(--muted-foreground)] flex flex-wrap items-center gap-x-4 gap-y-1 font-mono">
              <span>Queued: {snapshot?.autopilot.queuedCount ?? 0}</span>
              <span>Running: {snapshot?.autopilot.runningCount ?? 0}</span>
              <span>Paused: {snapshot?.autopilot.pausedCount ?? 0}</span>
              <span>Completed Today: {snapshot?.autopilot.completedTodayCount ?? 0}</span>
              <span>Failed: {snapshot?.autopilot.failedCount ?? 0}</span>
              <span>
                Last Cycle:{' '}
                {snapshot?.autopilot.lastCycleAt
                  ? new Date(snapshot.autopilot.lastCycleAt).toLocaleTimeString()
                  : 'Never'}
              </span>
            </div>
            {actionMsg && (
              <div className="text-xs text-[var(--foreground)] pt-0.5">{actionMsg}</div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {apState === 'running' ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleAutopilotAction('pause')}
                disabled={busyAction !== null}
              >
                {busyAction === 'pause' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Pause className="h-3.5 w-3.5" />
                )}
                Pause Autopilot
              </Button>
            ) : apState === 'paused' ? (
              <Button
                variant="accent"
                size="sm"
                onClick={() => void handleAutopilotAction('resume')}
                disabled={busyAction !== null}
              >
                {busyAction === 'resume' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Resume Autopilot
              </Button>
            ) : (
              <Button
                variant="accent"
                size="sm"
                onClick={() => void handleAutopilotAction('start')}
                disabled={busyAction !== null}
              >
                {busyAction === 'start' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Start Autopilot
              </Button>
            )}

            {(apState === 'running' || apState === 'paused') && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleAutopilotAction('stop')}
                disabled={busyAction !== null}
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </Button>
            )}

            <Button
              variant="ghost"
              size="sm"
              onClick={() => void handleAutopilotAction('cycle')}
              disabled={busyAction !== null || apState === 'paused'}
            >
              {busyAction === 'cycle' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Run Cycle Now
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Today's Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi) => (
          <Card key={kpi.label}>
            <CardContent className="p-4">
              <div className="text-xs font-medium text-[var(--muted-foreground)]">{kpi.label}</div>
              <div className="text-2xl font-bold font-mono tabular-nums mt-1">{kpi.value}</div>
              <div className="text-xs text-[var(--muted-foreground)] mt-1 truncate">{kpi.sub}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Response Funnel & Needs Attention */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Response Funnel</CardTitle>
            <CardDescription>
              End-to-end conversion from job discovery through interviews and offers
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {(snapshot?.responseFunnel ?? []).map((stage) => {
              const widthPct = Math.max(4, Math.round((stage.count / maxFunnelCount) * 100));
              return (
                <div key={stage.key} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">{stage.label}</span>
                    <span className="font-mono tabular-nums text-[var(--muted-foreground)]">
                      <span className="font-semibold text-[var(--foreground)]">{stage.count}</span>{' '}
                      ({stage.conversionPct}%)
                    </span>
                  </div>
                  <div className="h-2.5 w-full rounded bg-[var(--secondary)] overflow-hidden">
                    <div
                      className="h-full rounded bg-[var(--accent)] transition-all"
                      style={{ width: `${stage.count === 0 ? 0 : widthPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Needs Attention ({snapshot?.needsAttention.length ?? 0})</CardTitle>
              <CardDescription>
                CAPTCHAs, screening prompts, borderline matches, and failed tasks
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('review-queue')}>
              Review Queue
            </Button>
          </CardHeader>
          <CardContent>
            {!snapshot || snapshot.needsAttention.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <CheckCircle2 className="h-6 w-6 text-emerald-500 mx-auto" />
                <div className="text-sm font-medium">All clear — nothing blocked</div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  No CAPTCHAs, unanswered questions, or failed tasks require manual action.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] max-h-72 overflow-y-auto pr-1">
                {snapshot.needsAttention.slice(0, 8).map((item) => (
                  <div
                    key={item.id}
                    className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <AlertTriangle
                          className={cn(
                            'h-3.5 w-3.5 shrink-0',
                            item.severity === 'high' ? 'text-red-500' : 'text-amber-500'
                          )}
                        />
                        <span className="truncate">{item.title}</span>
                      </div>
                      <div className="text-xs text-[var(--muted-foreground)] line-clamp-1 mt-0.5">
                        {item.subtitle}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0 h-7 text-xs"
                      onClick={() => onNavigate(item.targetSection)}
                    >
                      {item.actionLabel}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Platform Health */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
              Platform Health &amp; Daily Rate Caps
            </CardTitle>
            <CardDescription>
              Connector authentication status, persistent session state, apply mode, and daily cap usage
            </CardDescription>
          </div>
          <Button variant="ghost" size="sm" onClick={() => onNavigate('settings')}>
            Configure Caps &amp; Modes
          </Button>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(snapshot?.platformHealth ?? []).map((p) => (
              <div
                key={p.sourceKey}
                className="p-3 rounded-md border border-[var(--border)] space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">{p.label}</span>
                  <span
                    className={cn(
                      'text-[11px] font-medium px-1.5 py-0.5 rounded',
                      p.health === 'healthy'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                        : p.health === 'warning'
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                          : 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                    )}
                  >
                    {AUTH_STATUS_LABELS[p.authStatus] ?? p.authStatus}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)] font-mono">
                  <span>{p.mode}</span>
                  <span>
                    {p.usedToday}/{p.capToday} today
                  </span>
                </div>
                <div className="h-1.5 w-full rounded bg-[var(--secondary)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--accent)]"
                    style={{
                      width: `${Math.min(100, Math.round((p.usedToday / Math.max(p.capToday, 1)) * 100))}%`,
                    }}
                  />
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)] truncate" title={p.authDetail}>
                  {p.authDetail}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Live Activity Feed & Core Services */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--accent)]" />
                Live Activity Feed
              </CardTitle>
              <CardDescription>
                Real-time pipeline events, rate-limited external actions, and audit records
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('logs')}>
              Full Logs
            </Button>
          </CardHeader>
          <CardContent>
            {(!snapshot || snapshot.activityFeed.length === 0) && auditLogs.length === 0 ? (
              <div className="py-10 text-center text-sm text-[var(--muted-foreground)]">
                No recent pipeline activity yet. Start Autopilot or sync job sources to begin.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] max-h-72 overflow-y-auto pr-1">
                {(snapshot?.activityFeed ?? []).slice(0, 12).map((act) => (
                  <div
                    key={act.id}
                    className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium flex items-center gap-1.5">
                        {act.level === 'error' || act.level === 'warn' ? (
                          <AlertCircle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                        )}
                        <span className="truncate">{act.title}</span>
                      </div>
                      {act.detail && (
                        <div className="text-[11px] text-[var(--muted-foreground)] font-mono truncate mt-0.5">
                          {act.detail}
                        </div>
                      )}
                    </div>
                    <span className="font-mono tabular-nums text-[11px] text-[var(--muted-foreground)] shrink-0">
                      {new Date(act.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle>Core Services Readiness</CardTitle>
            <CardDescription>
              Local persistence, encrypted secrets, and background workers
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-[var(--border)]">
            {checks.map((item) => (
              <div
                key={item.label}
                className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium">{item.label}</div>
                  <div className="text-xs text-[var(--muted-foreground)] truncate">
                    {item.detail}
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {item.ready ? 'Active' : 'Standby'}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
