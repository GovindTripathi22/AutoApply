import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileUp,
  Loader2,
  Play,
  ShieldCheck,
  Square,
} from 'lucide-react';
import type {
  AppSettings,
  ApplyQueueItemRecord,
  AuditLogRecord,
  AuthUser,
  AutoApplyPreflightStatus,
  AutonomousApplyStatus,
  DashboardSnapshot,
  InboxWeeklyAnalytics,
  NavSection,
  PlatformInfo,
  SecretStatus,
  SetupReadiness,
  WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { downloadSuccessReportPdf } from '@/lib/exportSuccessReportPdf';
import { usePolling } from '@/lib/usePolling';
import {
  ApplicationSuccessChart,
  type ChartWindowWeeks,
} from '@/components/ApplicationSuccessChart';
import { AutoApplyPreflightModal } from '@/components/AutoApplyPreflightModal';
import { AutoApplyProgressPanel } from '@/components/AutoApplyProgressPanel';
import { AutopilotControlCard } from '@/components/AutopilotControlCard';
import { NeedsReviewModal } from '@/components/NeedsReviewModal';
import { PlatformConnectionsCard } from '@/components/PlatformConnectionsCard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface DashboardViewProps {
  authUser?: AuthUser | null;
  settings: AppSettings;
  secrets: SecretStatus;
  stats: WorkspaceStats | null;
  auditLogs: AuditLogRecord[];
  platformInfo: PlatformInfo | null;
  onNavigate: (section: NavSection) => void;
  onOpenOnboarding: () => void;
  onOpenResumeImport?: () => void;
  onRefreshWorkspace?: () => Promise<void>;
  onUpdateSettings?: (patch: Partial<AppSettings>) => Promise<void>;
  onToast?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function DashboardView({
  authUser,
  settings,
  stats,
  onNavigate,
  onOpenOnboarding,
  onRefreshWorkspace,
  onUpdateSettings,
  onToast,
}: DashboardViewProps) {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [weeklyAnalytics, setWeeklyAnalytics] = useState<InboxWeeklyAnalytics | null>(null);
  const [chartWeeks, setChartWeeks] = useState<ChartWindowWeeks>(8);
  const [loadingAnalytics, setLoadingAnalytics] = useState(true);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [setupStatus, setSetupStatus] = useState<SetupReadiness | null>(null);
  const [autoStatus, setAutoStatus] = useState<AutonomousApplyStatus | null>(null);
  const [needsReviewItems, setNeedsReviewItems] = useState<ApplyQueueItemRecord[]>([]);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [preflightModalOpen, setPreflightModalOpen] = useState(false);
  const [preflightStatus, setPreflightStatus] = useState<AutoApplyPreflightStatus | null>(null);
  const lastPollStateRef = useRef<{ running: boolean; processedCount: number }>({
    running: false,
    processedCount: 0,
  });

  const loadSnapshot = useCallback(
    async (weeksOverride?: ChartWindowWeeks) => {
      const targetWeeks = weeksOverride ?? chartWeeks;
      try {
        const [res, setupRes, autoRes, queueRes, analyticsRes] = await Promise.all([
          ipcClient.invoke('dashboard:getSummary'),
          ipcClient.invoke('setup:getStatus'),
          ipcClient.invoke('apply:getAutonomousStatus'),
          ipcClient.invoke('apply:listQueue', { limit: 40 }),
          ipcClient.invoke('analytics:getWeekly', { weeks: targetWeeks }),
        ]);
        setSnapshot(res);
        setSetupStatus(setupRes);
        setAutoStatus(autoRes);
        setWeeklyAnalytics(analyticsRes);
        lastPollStateRef.current = {
          running: autoRes.running,
          processedCount: autoRes.processedCount,
        };
        setNeedsReviewItems(
          queueRes.items.filter(
            (item) => item.status === 'needs_human' || item.status === 'review_pending'
          )
        );
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Could not refresh dashboard summary.');
      } finally {
        setLoadingAnalytics(false);
      }
    },
    [chartWeeks]
  );

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot, stats?.jobsCount, stats?.applicationsCount, stats?.skillsCount]);

  const handleChangeChartWeeks = useCallback(async (nextWeeks: ChartWindowWeeks) => {
    setChartWeeks(nextWeeks);
    setLoadingAnalytics(true);
    try {
      const analyticsRes = await ipcClient.invoke('analytics:getWeekly', { weeks: nextWeeks });
      setWeeklyAnalytics(analyticsRes);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load weekly analytics.');
    } finally {
      setLoadingAnalytics(false);
    }
  }, []);

  const handleExportPdf = useCallback(() => {
    setExportingPdf(true);
    try {
      const fileName = downloadSuccessReportPdf({
        analytics: weeklyAnalytics,
        snapshot,
        windowWeeks: chartWeeks,
        accountName: authUser?.fullName,
        accountEmail: authUser?.email,
      });
      onToast?.(`Exported PDF summary report (${fileName}).`, 'success');
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Could not generate PDF summary report.',
        'error'
      );
    } finally {
      setExportingPdf(false);
    }
  }, [weeklyAnalytics, snapshot, chartWeeks, authUser?.fullName, authUser?.email, onToast]);

  // Lightweight 2s status/queue poll only while Auto-Apply is actively running;
  // full summary/setup reloads only when running state or processedCount changes.
  usePolling({
    enabled: Boolean(autoStatus?.running),
    intervalMs: 2000,
    onPoll: async () => {
      const [autoRes, queueRes] = await Promise.all([
        ipcClient.invoke('apply:getAutonomousStatus'),
        ipcClient.invoke('apply:listQueue', { limit: 40 }),
      ]);
      setAutoStatus(autoRes);
      setNeedsReviewItems(
        queueRes.items.filter(
          (item) => item.status === 'needs_human' || item.status === 'review_pending'
        )
      );
      setLoadError(null);

      const prev = lastPollStateRef.current;
      if (prev.running !== autoRes.running || prev.processedCount !== autoRes.processedCount) {
        lastPollStateRef.current = {
          running: autoRes.running,
          processedCount: autoRes.processedCount,
        };
        const [res, setupRes, analyticsRes] = await Promise.all([
          ipcClient.invoke('dashboard:getSummary'),
          ipcClient.invoke('setup:getStatus'),
          ipcClient.invoke('analytics:getWeekly', { weeks: chartWeeks }),
        ]);
        setSnapshot(res);
        setSetupStatus(setupRes);
        setWeeklyAnalytics(analyticsRes);
      }
    },
    onError: (err) => {
      setLoadError(err instanceof Error ? err.message : 'Live status refresh paused.');
    },
  });

  const startAutonomousNow = async () => {
    setTogglingAuto(true);
    setActionMsg(null);
    try {
      const next = await ipcClient.invoke('apply:startAutonomous', {});
      setAutoStatus(next);
      setActionMsg(next.lastMessage || 'Auto-Apply started.');
      if (next.running) {
        onToast?.(`Auto-Apply started for ${next.totalEligible} eligible job(s).`, 'success');
      }
      await loadSnapshot();
      await onRefreshWorkspace?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleToggleAutonomousApply = async () => {
    setTogglingAuto(true);
    setActionMsg(null);
    try {
      if (autoStatus?.running) {
        const next = await ipcClient.invoke('apply:stopAutonomous');
        setAutoStatus(next);
        setActionMsg(next.lastMessage || 'Auto-Apply stopped.');
        await loadSnapshot();
        await onRefreshWorkspace?.();
      } else {
        const preflight = await ipcClient.invoke('apply:getPreflightStatus');
        setPreflightStatus(preflight);
        if (!preflight.ready) {
          setPreflightModalOpen(true);
          return;
        }
        await startAutonomousNow();
      }
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleSkipAllPending = async () => {
    if (needsReviewItems.length === 0) return;
    await Promise.all(
      needsReviewItems.map((item) =>
        ipcClient.invoke('apply:cancel', { queueItemId: item.id }).catch(() => null)
      )
    );
    await loadSnapshot();
    await onRefreshWorkspace?.();
    onToast?.('Cleared pending items — Auto-Apply queue is clean.', 'info');
  };

  const todayStats = snapshot?.todayStats ?? {
    jobsDiscoveredToday: 0,
    tailoredToday: 0,
    appliedToday: 0,
    responsesToday: 0,
    interviewsTotal: 0,
  };

  const needsReviewCount = needsReviewItems.length;
  const eligibleCount = setupStatus?.eligibleJobsCount ?? stats?.eligibleJobsCount ?? 0;
  const isReadyForAutoApply = Boolean(
    setupStatus?.readyForAutoApply || (setupStatus?.resumeUploaded && eligibleCount > 0)
  );

  const maxFunnelCount = Math.max(
    1,
    ...(snapshot?.responseFunnel.map((s) => s.count) ?? [1])
  );

  return (
    <div className="space-y-6">
      {loadError && (
        <div
          role="alert"
          className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3"
        >
          <span>Could not refresh latest workspace status: {loadError}</span>
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => void loadSnapshot()}>
            Retry
          </Button>
        </div>
      )}

      {/* Clean Hero Auto-Apply Card */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22 }}
      >
        <Card
          data-testid="home-auto-apply-card"
          className={cn(
            'overflow-hidden transition-shadow aa-hero-surface',
            autoStatus?.running && 'google-ai-glow'
          )}
        >
          {autoStatus?.running && <div className="h-1 w-full google-aurora-bar" />}
          <CardContent className="p-6 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {autoStatus?.running ? (
                    <span className="google-live-pulse h-2.5 w-2.5 rounded-full bg-emerald-500 text-emerald-500 shrink-0" />
                  ) : isReadyForAutoApply ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                  ) : (
                    <FileUp className="h-4 w-4 text-[var(--accent)] shrink-0" />
                  )}
                  <h1 className="text-xl font-bold tracking-tight">
                    {autoStatus?.running
                      ? 'Auto-Apply is running'
                      : isReadyForAutoApply
                        ? 'Ready to Auto-Apply'
                        : 'Upload your Universal Resume to begin'}
                  </h1>
                </div>

                <p className="text-sm text-[var(--muted-foreground)] leading-relaxed max-w-2xl">
                  {autoStatus?.running
                    ? autoStatus.currentJobTitle
                      ? `${autoStatus.currentStep === 'tailoring' ? 'Building 90+ ATS resume for' : 'Applying to'} ${autoStatus.currentJobTitle}${autoStatus.currentCompany ? ` at ${autoStatus.currentCompany}` : ''} (${autoStatus.processedCount}/${autoStatus.totalEligible} done · ${autoStatus.appliedCount} applied)`
                      : autoStatus.lastMessage
                    : isReadyForAutoApply
                      ? `${eligibleCount} live eligible job(s) ready. Clicking Start Auto-Apply builds a custom 90+ ATS resume from your Universal Resume and applies one by one.`
                      : 'Upload your complete 2–3 page resume once. AutoApply extracts everything, finds live eligible jobs, and creates a custom 90+ ATS resume for every application.'}
                </p>

                {actionMsg && (
                  <div className="text-xs text-[var(--foreground)] pt-0.5">{actionMsg}</div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isReadyForAutoApply && !autoStatus?.running && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const preflight = await ipcClient.invoke('apply:getPreflightStatus');
                      setPreflightStatus(preflight);
                      setPreflightModalOpen(true);
                    }}
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Apply Details
                  </Button>
                )}

                {isReadyForAutoApply ? (
                  autoStatus?.running ? (
                    <Button
                      variant="destructive"
                      size="default"
                      onClick={() => void handleToggleAutonomousApply()}
                      disabled={togglingAuto}
                    >
                      {togglingAuto ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Square className="h-4 w-4" />
                      )}
                      Stop Auto-Apply
                    </Button>
                  ) : (
                    <Button
                      variant="accent"
                      size="default"
                      onClick={() => void handleToggleAutonomousApply()}
                      disabled={togglingAuto || eligibleCount === 0}
                    >
                      {togglingAuto ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )}
                      Start Auto-Apply
                    </Button>
                  )
                ) : (
                  <Button variant="accent" size="default" onClick={onOpenOnboarding}>
                    <FileUp className="h-4 w-4" />
                    Upload Universal Resume
                  </Button>
                )}

                {needsReviewCount > 0 && (
                  <Button
                    variant="outline"
                    size="default"
                    onClick={() => setReviewModalOpen(true)}
                  >
                    <AlertTriangle className="h-4 w-4 text-amber-500" />
                    Quick Answer ({needsReviewCount})
                  </Button>
                )}
              </div>
            </div>

            {autoStatus && (
              <AutoApplyProgressPanel
                status={autoStatus}
                totalNeedsReview={needsReviewCount}
                onOpenNeedsReview={() => setReviewModalOpen(true)}
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--border)] text-xs text-[var(--muted-foreground)]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{setupStatus?.skillsCount ?? stats?.skillsCount ?? 0} skills indexed</span>
                <span aria-hidden="true">·</span>
                <span>{setupStatus?.projectsCount ?? 0} projects ready</span>
                <span aria-hidden="true">·</span>
                <span>{settings.applyDryRun ? 'Safe preview mode' : 'Live auto-submit active'}</span>
              </div>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={onOpenOnboarding}
                  className="text-[var(--foreground)] hover:underline cursor-pointer font-medium"
                >
                  Update Universal Resume
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('jobs')}
                  className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer font-medium"
                >
                  Browse Jobs
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </CardContent>
        </Card>
      </motion.div>

      {/* 4 Clean Key Numbers */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('jobs')}
          className="aa-card-lift text-left rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 hover:border-[var(--accent)]/50 cursor-pointer"
        >
          <div className="text-xs font-medium text-[var(--muted-foreground)]">Eligible Jobs</div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1">{eligibleCount}</div>
          <div className="text-xs text-[var(--muted-foreground)] mt-1">
            {todayStats.jobsDiscoveredToday} live found today
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('applications')}
          className="aa-card-lift text-left rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 hover:border-[var(--accent)]/50 cursor-pointer"
        >
          <div className="text-xs font-medium text-[var(--muted-foreground)]">Applications Sent</div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1">
            {stats?.applicationsCount ?? todayStats.appliedToday}
          </div>
          <div className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">
            {todayStats.tailoredToday} tailored resumes today
          </div>
        </button>

        <div
          data-testid="daily-goal-card"
          className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 flex flex-col justify-between"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--muted-foreground)]">Daily Goal</span>
            {onUpdateSettings && (
              <div className="flex items-center gap-1 text-[10px] font-mono">
                {[3, 5, 10, 20].map((target) => (
                  <button
                    key={target}
                    type="button"
                    onClick={() => {
                      void onUpdateSettings({ dailyApplicationGoal: target }).then(() => {
                        onToast?.(`Daily goal set to ${target} applications/day.`, 'success');
                      });
                    }}
                    className={cn(
                      'px-1 py-0.5 rounded cursor-pointer transition-colors',
                      (settings.dailyApplicationGoal ?? 5) === target
                        ? 'bg-[var(--accent)]/15 text-[var(--accent)] font-semibold'
                        : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    )}
                    title={`Set daily goal to ${target}`}
                  >
                    {target}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1">
            {todayStats.appliedToday}
            <span className="text-sm font-normal text-[var(--muted-foreground)]">
              /{settings.dailyApplicationGoal ?? 5}
            </span>
          </div>
          <div className="mt-1.5 space-y-1">
            <div className="h-1.5 w-full rounded-full bg-[var(--secondary)] overflow-hidden">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round(
                      (todayStats.appliedToday / Math.max(1, settings.dailyApplicationGoal ?? 5)) *
                        100
                    )
                  )}%`,
                }}
              />
            </div>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              {todayStats.tailoredToday} 90+ ATS resumes built
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('inbox')}
          className="aa-card-lift text-left rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 hover:border-[var(--accent)]/50 cursor-pointer"
        >
          <div className="text-xs font-medium text-[var(--muted-foreground)]">Interviews</div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1">
            {todayStats.interviewsTotal}
          </div>
          <div className="text-xs text-[var(--muted-foreground)] mt-1">
            {todayStats.responsesToday} replies today
          </div>
        </button>
      </div>

      {/* Application Success Over Time (Recharts) */}
      <ApplicationSuccessChart
        analytics={weeklyAnalytics}
        loading={loadingAnalytics}
        windowWeeks={chartWeeks}
        onChangeWindowWeeks={(w) => void handleChangeChartWeeks(w)}
        onExportPdf={handleExportPdf}
        exportingPdf={exportingPdf}
        onPrimaryAction={() => onNavigate('jobs')}
        primaryActionLabel="Browse Eligible Jobs"
      />

      {/* Progress Funnel & Quick Review */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Application Progress</CardTitle>
            <CardDescription>From matched jobs to interviews and offers</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {(snapshot?.responseFunnel ?? []).map((stage, idx) => {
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
                  <div className="h-2 w-full rounded bg-[var(--secondary)] overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${stage.count === 0 ? 0 : widthPct}%` }}
                      transition={{ type: 'spring', stiffness: 120, damping: 20, delay: idx * 0.04 }}
                      className="h-full rounded bg-[var(--accent)]"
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
              <CardTitle>
                {needsReviewItems.length > 0
                  ? `Quick Answers Needed (${needsReviewItems.length})`
                  : 'Recent Auto-Apply Activity'}
              </CardTitle>
              <CardDescription>
                {needsReviewItems.length > 0
                  ? 'One-time screening questions saved automatically once answered'
                  : 'Autonomous tailoring & direct ATS submission log'}
              </CardDescription>
            </div>
            {needsReviewItems.length > 0 ? (
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => void handleSkipAllPending()}>
                  Skip All
                </Button>
                <Button variant="outline" size="sm" onClick={() => setReviewModalOpen(true)}>
                  Answer
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => onNavigate('applications')}>
                Resume Studio
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {needsReviewItems.length > 0 ? (
              <div className="divide-y divide-[var(--border)]">
                {needsReviewItems.slice(0, 5).map((item) => (
                  <div
                    key={item.id}
                    className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{item.jobTitle}</div>
                      <div className="text-xs text-[var(--muted-foreground)] truncate">
                        {item.jobCompany}
                        {item.pendingQuestion?.question
                          ? ` · ${item.pendingQuestion.question}`
                          : item.atsScore
                            ? ` · ${Math.round(item.atsScore)}/100 ATS`
                            : ''}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0 h-7 text-xs"
                      onClick={() => setReviewModalOpen(true)}
                    >
                      Answer
                    </Button>
                  </div>
                ))}
              </div>
            ) : (autoStatus?.recentResults?.length ?? 0) > 0 ? (
              <div className="divide-y divide-[var(--border)]">
                {(autoStatus?.recentResults ?? []).slice(0, 5).map((res) => (
                  <div
                    key={`${res.jobId}-${res.timestamp}`}
                    className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{res.title}</div>
                      <div className="text-xs text-[var(--muted-foreground)] truncate">
                        {res.company}
                        {res.atsScore ? ` · ${res.atsScore}/100 ATS` : ''}
                      </div>
                    </div>
                    <span
                      className={cn(
                        'text-xs font-medium shrink-0',
                        res.outcome === 'applied' || res.outcome === 'dry_run'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-[var(--muted-foreground)]'
                      )}
                    >
                      {res.outcome === 'applied'
                        ? 'Applied'
                        : res.outcome === 'dry_run'
                          ? 'Previewed'
                          : res.outcome === 'skipped'
                            ? 'Auto-skipped'
                            : res.outcome}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-10 text-center space-y-2">
                <CheckCircle2 className="h-6 w-6 text-emerald-500 mx-auto" />
                <div className="text-sm font-medium">Fully autonomous mode ready</div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Click Start Auto-Apply to tailor 90+ ATS resumes and submit directly to matched ATS roles.
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Background Autopilot Control */}
      <AutopilotControlCard
        onRefreshWorkspace={async () => {
          await loadSnapshot();
          await onRefreshWorkspace?.();
        }}
        onToast={onToast}
      />

      {/* Direct Platform Logins */}
      <PlatformConnectionsCard
        compact
        onUpdated={async () => {
          await loadSnapshot();
          await onRefreshWorkspace?.();
        }}
      />

      <NeedsReviewModal
        open={reviewModalOpen}
        onClose={() => setReviewModalOpen(false)}
        onUpdated={async () => {
          await loadSnapshot();
          await onRefreshWorkspace?.();
        }}
      />

      <AutoApplyPreflightModal
        open={preflightModalOpen}
        initialStatus={preflightStatus}
        onClose={() => setPreflightModalOpen(false)}
        onConfirmedAndStart={async () => {
          await startAutonomousNow();
        }}
      />
    </div>
  );
}
