import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  FileUp,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Square,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  AuditLogRecord,
  AutonomousApplyStatus,
  DashboardSnapshot,
  NavSection,
  PlatformInfo,
  SecretStatus,
  SetupReadiness,
  SlmStatus,
  WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { PlatformConnectionsCard } from '@/components/PlatformConnectionsCard';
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
  onOpenResumeImport?: () => void;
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
  onOpenResumeImport,
  onRefreshWorkspace,
}: DashboardViewProps) {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupReadiness | null>(null);
  const [autoStatus, setAutoStatus] = useState<AutonomousApplyStatus | null>(null);
  const [slmStatus, setSlmStatus] = useState<SlmStatus | null>(null);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [busyAction, setBusyAction] = useState<'start' | 'pause' | 'resume' | 'stop' | 'cycle' | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const [res, setupRes, autoRes, slmRes] = await Promise.all([
        ipcClient.invoke('dashboard:getSummary'),
        ipcClient.invoke('setup:getStatus'),
        ipcClient.invoke('apply:getAutonomousStatus'),
        ipcClient.invoke('slm:getStatus'),
      ]);
      setSnapshot(res);
      setSetupStatus(setupRes);
      setAutoStatus(autoRes);
      setSlmStatus(slmRes);
    } catch {
      // Keep previous snapshot on transient read failure
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot, stats?.jobsCount, stats?.applicationsCount, stats?.skillsCount]);

  useEffect(() => {
    if (snapshot?.autopilot.state !== 'running' && !autoStatus?.running) return;
    const timer = setInterval(() => {
      void loadSnapshot();
    }, autoStatus?.running ? 1500 : 4000);
    return () => clearInterval(timer);
  }, [snapshot?.autopilot.state, autoStatus?.running, loadSnapshot]);

  const handleToggleAutonomousApply = async () => {
    setTogglingAuto(true);
    setActionMsg(null);
    try {
      if (autoStatus?.running) {
        const next = await ipcClient.invoke('apply:stopAutonomous');
        setAutoStatus(next);
        setActionMsg(next.lastMessage || 'Autonomous Auto-Apply stopped.');
      } else {
        const next = await ipcClient.invoke('apply:startAutonomous', {});
        setAutoStatus(next);
        setActionMsg(next.lastMessage || 'Autonomous Auto-Apply started.');
      }
      await loadSnapshot();
      await onRefreshWorkspace?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleAutopilotAction = async (
    action: 'start' | 'pause' | 'resume' | 'stop' | 'cycle'
  ) => {
    setBusyAction(action);
    setActionMsg(null);
    try {
      if (action === 'start') {
        await ipcClient.invoke('autopilot:start', { runCycleImmediately: false });
        setActionMsg('Auto applying started — running discovery, tailoring, and apply checks in the background.');
        void ipcClient
          .invoke('autopilot:runCycleNow', {
            includeDiscovery: true,
            includeTracking: true,
            maxTasks: 12,
          })
          .then(() => loadSnapshot())
          .then(() => onRefreshWorkspace?.())
          .catch(() => {});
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
      label: 'Eligible Jobs Ready',
      value: stats?.eligibleJobsCount ?? 0,
      sub: `${todayStats.jobsDiscoveredToday} found today · ${stats?.jobsCount ?? 0} total`,
    },
    {
      label: 'Needs Your Review',
      value: stats?.reviewQueueCount ?? 0,
      sub: `${todayStats.tailoredToday} ${todayStats.tailoredToday === 1 ? 'resume' : 'resumes'} prepared today`,
    },
    {
      label: 'Applied Today',
      value: todayStats.appliedToday,
      sub: settings.applyDryRun ? 'Test mode (safe preview)' : 'Submitted safely',
    },
    {
      label: 'Interviews',
      value: todayStats.interviewsTotal,
      sub: `${todayStats.responsesToday} ${todayStats.responsesToday === 1 ? 'reply' : 'replies'} today`,
    },
  ];

  const maxFunnelCount = Math.max(
    1,
    ...(snapshot?.responseFunnel.map((s) => s.count) ?? [1])
  );

  const apStateLabel =
    apState === 'running'
      ? 'Running automatically'
      : apState === 'paused'
        ? 'Paused'
        : apState === 'stopped'
          ? 'Stopped'
          : 'Ready to start';

  const quickSteps = [
    {
      num: '1',
      title: 'Set Your Preferences',
      desc: 'Add your resume, target roles, location, and salary floor.',
      actionLabel: 'My Profile',
      section: 'profile' as NavSection,
      done: (stats?.skillsCount ?? 0) > 0,
    },
    {
      num: '2',
      title: 'Browse Genuine Eligible Jobs',
      desc: 'See only verified jobs that match your rules and skills.',
      actionLabel: `View Eligible (${stats?.eligibleJobsCount ?? 0})`,
      section: 'jobs' as NavSection,
      done: (stats?.eligibleJobsCount ?? 0) > 0,
    },
    {
      num: '3',
      title: 'Approve & Apply',
      desc: 'Inspect tailored resumes side-by-side before sending.',
      actionLabel: `Review Queue (${stats?.reviewQueueCount ?? 0})`,
      section: 'review-queue' as NavSection,
      done: (stats?.applicationsCount ?? 0) > 0,
    },
  ];

  const platformProblems = (snapshot?.platformHealth ?? []).filter((p) => p.health !== 'healthy');

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Your Job Search Home</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            AutoApply finds genuine jobs you qualify for, prepares a tailored resume, and tracks every reply.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={onOpenOnboarding}>
            <RotateCcw className="h-3.5 w-3.5" />
            Setup Guide
          </Button>
          <Button variant="accent" size="sm" onClick={() => onNavigate('jobs')}>
            Browse Eligible Jobs
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Setup Readiness & Autonomous Auto-Apply Gate */}
      <Card className={cn('overflow-hidden', autoStatus?.running && 'google-ai-glow')}>
        {autoStatus?.running && <div className="h-1 w-full google-aurora-bar" />}
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {autoStatus?.running ? (
                  <span className="google-live-pulse h-2.5 w-2.5 rounded-full bg-emerald-500 text-emerald-500 shrink-0" />
                ) : setupStatus?.readyForAutoApply ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-amber-500 shrink-0" />
                )}
                <h2 className="text-base font-semibold">
                  {autoStatus?.running
                    ? 'Auto-Apply is applying one by one'
                    : setupStatus?.readyForAutoApply
                      ? 'Everything is set up — ready to auto apply'
                      : 'Complete setup to unlock auto applying'}
                </h2>
              </div>
              <p className="text-xs text-[var(--muted-foreground)]">
                {autoStatus?.running
                  ? autoStatus.currentJobTitle
                    ? `${autoStatus.currentStep === 'tailoring' ? 'Tailoring' : 'Applying'}: ${autoStatus.currentJobTitle}${autoStatus.currentCompany ? ` at ${autoStatus.currentCompany}` : ''} (${autoStatus.processedCount}/${autoStatus.totalEligible} done · ${autoStatus.appliedCount} applied)`
                    : autoStatus.lastMessage
                  : setupStatus?.readyForAutoApply
                    ? `${setupStatus.eligibleJobsCount} eligible job(s) ready · ${setupStatus.skillsCount} skills · ${setupStatus.projectsCount} projects · ${setupStatus.platformsConnectedCount} platform(s) connected`
                    : setupStatus?.missingSteps.join(' · ') || 'Upload your resume to auto-fill your profile and preferences.'}
              </p>
              {slmStatus && (
                <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)] pt-0.5">
                  <Cpu className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                  <span>
                    Local SLM:{' '}
                    <span className="font-medium text-[var(--foreground)]">{slmStatus.engineLabel}</span>
                    {' · '}
                    <button
                      type="button"
                      onClick={() => onNavigate('settings')}
                      className="text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      Configure SLM
                    </button>
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onOpenResumeImport && (
                <Button variant="outline" size="sm" onClick={onOpenResumeImport}>
                  <FileUp className="h-3.5 w-3.5" />
                  {setupStatus?.resumeUploaded ? 'Re-scan Resume' : 'Upload Resume'}
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => onNavigate('outreach')}>
                <Send className="h-3.5 w-3.5" />
                Founder Outreach
              </Button>
              {setupStatus?.readyForAutoApply ? (
                autoStatus?.running ? (
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => void handleToggleAutonomousApply()}
                    disabled={togglingAuto}
                  >
                    {togglingAuto ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Square className="h-3.5 w-3.5" />
                    )}
                    Stop Auto-Apply
                  </Button>
                ) : (
                  <Button
                    variant="accent"
                    size="sm"
                    onClick={() => void handleToggleAutonomousApply()}
                    disabled={togglingAuto}
                  >
                    {togglingAuto ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    Start Auto-Apply
                  </Button>
                )
              ) : (
                <Button variant="accent" size="sm" onClick={() => onNavigate('profile')}>
                  Finish Profile Setup
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
            {[
              {
                label: '1. Resume',
                done: Boolean(setupStatus?.resumeUploaded),
                detail: setupStatus?.resumeUploaded ? 'Profile & skills ready' : 'Upload PDF/DOCX/TXT',
              },
              {
                label: '2. Target Roles',
                done: Boolean(setupStatus?.profileComplete && setupStatus?.preferencesComplete),
                detail:
                  setupStatus?.profileComplete && setupStatus?.preferencesComplete
                    ? 'Preferences active'
                    : 'Add email & target roles',
              },
              {
                label: '3. Job Logins',
                done: (setupStatus?.platformsConnectedCount ?? 0) > 0,
                detail: `${setupStatus?.platformsConnectedCount ?? 0} signed in`,
              },
              {
                label: '4. Eligible Jobs',
                done: (setupStatus?.eligibleJobsCount ?? stats?.eligibleJobsCount ?? 0) > 0,
                detail: `${setupStatus?.eligibleJobsCount ?? stats?.eligibleJobsCount ?? 0} eligible jobs`,
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2.5 flex items-start justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium">{item.label}</div>
                  <div className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
                    {item.detail}
                  </div>
                </div>
                {item.done ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                ) : (
                  <span className="h-2 w-2 rounded-full bg-amber-400 shrink-0 mt-1.5" />
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* 3-Step Quick Navigation */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {quickSteps.map((step) => (
          <Card key={step.num}>
            <CardContent className="p-4 flex flex-col justify-between h-full gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
                  <span>Step {step.num}</span>
                  {step.done && (
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Ready
                    </span>
                  )}
                </div>
                <div className="text-sm font-semibold">{step.title}</div>
                <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">{step.desc}</p>
              </div>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onNavigate(step.section)}
                  className="w-full justify-between"
                >
                  <span>{step.actionLabel}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Autopilot Primary Control Card */}
      <Card>
        <CardContent className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Zap className="h-4 w-4 text-[var(--accent)]" />
              <span className="text-base font-semibold">Autopilot</span>
              <span className="text-xs text-[var(--muted-foreground)]" aria-hidden="true">
                ·
              </span>
              <span
                data-testid="autopilot-state-badge"
                data-loaded={snapshot ? 'true' : 'false'}
                className={cn(
                  'text-xs font-semibold',
                  apState === 'running'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : apState === 'paused'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-[var(--muted-foreground)]'
                )}
              >
                {apStateLabel}
              </span>
              {settings.applyKillSwitch && (
                <>
                  <span className="text-xs text-[var(--muted-foreground)]" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-xs font-medium text-red-600 dark:text-red-400">
                    Emergency Stop Active
                  </span>
                </>
              )}
            </div>
            <div className="text-xs text-[var(--muted-foreground)] flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{snapshot?.autopilot.queuedCount ?? 0} tasks waiting</span>
              <span aria-hidden="true">·</span>
              <span>{snapshot?.autopilot.completedTodayCount ?? 0} finished today</span>
              <span aria-hidden="true">·</span>
              <span>
                Last run:{' '}
                {snapshot?.autopilot.lastCycleAt
                  ? new Date(snapshot.autopilot.lastCycleAt).toLocaleTimeString()
                  : 'Not yet'}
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
              Run One Check
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Key Numbers */}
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

      {/* Progress Funnel & Items Needing Attention */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Your Application Progress</CardTitle>
            <CardDescription>
              How jobs move from discovery to interviews and offers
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
              <CardTitle>Needs Your Attention ({snapshot?.needsAttention.length ?? 0})</CardTitle>
              <CardDescription>
                Applications waiting for your review or questions to answer
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('review-queue')}>
              Open Review Queue
            </Button>
          </CardHeader>
          <CardContent>
            {!snapshot || snapshot.needsAttention.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <CheckCircle2 className="h-6 w-6 text-emerald-500 mx-auto" />
                <div className="text-sm font-medium">Everything is up to date</div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Nothing is blocked right now. Click &ldquo;Browse Eligible Jobs&rdquo; to explore matching roles.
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

      {/* Recent Activity & Connected Platforms */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--accent)]" />
                Recent Activity
              </CardTitle>
              <CardDescription>Latest job searches, matches, and application actions</CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('logs')}>
              See Full History
            </Button>
          </CardHeader>
          <CardContent>
            {(!snapshot || snapshot.activityFeed.length === 0) && auditLogs.length === 0 ? (
              <div className="py-10 text-center text-sm text-[var(--muted-foreground)]">
                No activity yet. Click &ldquo;Start Autopilot&rdquo; or &ldquo;Browse Eligible Jobs&rdquo; to begin.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] max-h-64 overflow-y-auto pr-1">
                {(snapshot?.activityFeed ?? [])
                  .filter(
                    (act) =>
                      !act.title.includes('Phase 2 & 3 runtime initialized') &&
                      !act.title.startsWith('[rate-limiter]')
                  )
                  .slice(0, 8)
                  .map((act) => {
                    const cleanTitle = act.title
                      .replace(/^\[(server|discovery|scheduler|inbox|matching|apply|autopilot)\]\s*/i, '')
                      .replace(/^Audit:\s*/i, '');
                    const cleanDetail =
                      act.detail && act.detail.trim().startsWith('{')
                        ? ''
                        : act.detail;
                    return (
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
                            <span className="truncate">{cleanTitle}</span>
                          </div>
                          {cleanDetail && (
                            <div className="text-[11px] text-[var(--muted-foreground)] truncate mt-0.5">
                              {cleanDetail}
                            </div>
                          )}
                        </div>
                        <span className="font-mono tabular-nums text-[11px] text-[var(--muted-foreground)] shrink-0">
                          {new Date(act.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                    );
                  })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
                Connected Job Sites
              </CardTitle>
              <CardDescription>
                {platformProblems.length === 0
                  ? 'All active job sources are working normally'
                  : `${platformProblems.length} source(s) need attention`}
              </CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('settings')}>
              Settings
            </Button>
          </CardHeader>
          <CardContent className="divide-y divide-[var(--border)]">
            {(snapshot?.platformHealth ?? []).slice(0, 6).map((p) => (
              <div
                key={p.sourceKey}
                className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium truncate">{p.label}</div>
                  <div className="text-[11px] text-[var(--muted-foreground)] truncate">
                    {AUTH_STATUS_LABELS[p.authStatus] ?? p.authStatus} · {p.usedToday}/{p.capToday} today
                  </div>
                </div>
                <span
                  className={cn(
                    'text-[11px] font-medium shrink-0',
                    p.health === 'healthy'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : p.health === 'warning'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-red-600 dark:text-red-400'
                  )}
                >
                  {p.health === 'healthy' ? 'Ready' : p.health === 'warning' ? 'Check' : 'Paused'}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Direct Platform Logins */}
      <PlatformConnectionsCard
        compact
        onUpdated={async () => {
          await loadSnapshot();
          await onRefreshWorkspace?.();
        }}
      />
    </div>
  );
}
