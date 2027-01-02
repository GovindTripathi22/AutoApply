import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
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
  GateCheckFixAction,
  InboxWeeklyAnalytics,
  NavSection,
  PlatformInfo,
  PreRunGateResult,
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
import { DashboardStatsGrid } from '@/components/DashboardStatsGrid';
import { LiveResumePreviewModal } from '@/components/LiveResumePreviewModal';
import { NeedsReviewModal } from '@/components/NeedsReviewModal';
import { PlatformConnectionsCard } from '@/components/PlatformConnectionsCard';
import { PreRunGateModal } from '@/components/PreRunGateModal';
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
  const [livePreviewOpen, setLivePreviewOpen] = useState(false);
  const [preflightModalOpen, setPreflightModalOpen] = useState(false);
  const [preflightStatus, setPreflightStatus] = useState<AutoApplyPreflightStatus | null>(null);
  const [preRunGateModalOpen, setPreRunGateModalOpen] = useState(false);
  const [preRunGateResult, setPreRunGateResult] = useState<PreRunGateResult | null>(null);
  const [recheckingGate, setRecheckingGate] = useState(false);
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
      if (next.preRunGate && !next.preRunGate.ready) {
        setPreRunGateResult(next.preRunGate);
        setPreRunGateModalOpen(true);
        return;
      }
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

  const handleOpenPreflightEditor = async () => {
    try {
      const preflight = await ipcClient.invoke('apply:getPreflightStatus');
      setPreflightStatus(preflight);
      setPreflightModalOpen(true);
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Could not load auto-apply readiness details.',
        'error'
      );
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
        const gate = await ipcClient.invoke('apply:runPreRunGate', { forceRefresh: false });
        setPreRunGateResult(gate);
        if (!gate.ready) {
          setPreRunGateModalOpen(true);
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

  const handleGateFixAction = (action: GateCheckFixAction) => {
    if (action.kind === 'install_chromium') {
      onToast?.(
        'Copied "npx playwright install chromium" — run it in your terminal, then click Re-check.',
        'info'
      );
      return;
    }
    setPreRunGateModalOpen(false);
    if (action.kind === 'open_profile') {
      if (action.target === 'preflight') {
        void handleOpenPreflightEditor();
      } else {
        onNavigate('profile');
      }
      return;
    }
    if (action.kind === 'open_settings') {
      onNavigate('settings');
    }
  };

  const handleRecheckPreRunGate = async () => {
    setRecheckingGate(true);
    try {
      const gate = await ipcClient.invoke('apply:runPreRunGate', { forceRefresh: true });
      setPreRunGateResult(gate);
      if (gate.ready) {
        setPreRunGateModalOpen(false);
        await startAutonomousNow();
      }
    } finally {
      setRecheckingGate(false);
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
                  <h1 className="font-editorial text-2xl sm:text-3xl font-medium tracking-tight text-[var(--foreground)]">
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
                onOpenResumeStudio={() => onNavigate('applications')}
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
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-testid="dashboard-live-resume-preview-btn"
                  onClick={() => setLivePreviewOpen(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs font-medium text-[var(--foreground)] hover:border-[var(--accent)]/60 hover:text-[var(--accent)] transition-colors cursor-pointer"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Live Preview
                </button>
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

      {/* Deep Forest Green Action Center Band (mirrors myjobb.ai/action-center aesthetic) */}
      <section className="ac-forest-panel rounded-2xl p-5 sm:p-6 border border-[#195446]/60 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="text-xs font-medium text-[#9ce8c8]">Action Center</div>
          <h2 className="font-editorial text-xl sm:text-2xl font-medium text-[#fffbee] leading-snug">
            Everything that gets you shortlisted,{' '}
            <em className="italic text-[#b7f2d6]">ready for approval.</em>
          </h2>
          <p className="text-xs text-[#dfdace]">
            {needsReviewCount > 0
              ? `${needsReviewCount} held application${needsReviewCount === 1 ? '' : 's'} waiting for your answer, plus headline, tailoring, and follow-up checks.`
              : 'Align your headline, tailor top roles, sync job boards, and approve hiring-manager follow-ups in one place.'}
          </p>
        </div>
        <button
          type="button"
          data-testid="dashboard-open-action-center-btn"
          onClick={() => onNavigate('action-center')}
          className="inline-flex items-center justify-center gap-2 rounded-full bg-[#fffbee] px-5 py-2.5 text-xs font-semibold text-[#0e3b31] hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
        >
          Open Action Center
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </section>

      {/* 4 Animated Key Numbers */}
      <DashboardStatsGrid
        eligibleCount={eligibleCount}
        jobsDiscoveredToday={todayStats.jobsDiscoveredToday}
        applicationsCount={stats?.applicationsCount ?? todayStats.appliedToday}
        appliedToday={todayStats.appliedToday}
        tailoredToday={todayStats.tailoredToday}
        interviewsTotal={todayStats.interviewsTotal}
        responsesToday={todayStats.responsesToday}
        dailyApplicationGoal={settings.dailyApplicationGoal ?? 5}
        onNavigate={onNavigate}
        onSelectDailyGoal={
          onUpdateSettings
            ? (target) => {
                void onUpdateSettings({ dailyApplicationGoal: target }).then(() => {
                  onToast?.(`Daily goal set to ${target} applications/day.`, 'success');
                });
              }
            : undefined
        }
      />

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

      <PreRunGateModal
        open={preRunGateModalOpen}
        result={preRunGateResult}
        rechecking={recheckingGate}
        onClose={() => setPreRunGateModalOpen(false)}
        onRecheck={handleRecheckPreRunGate}
        onFixAction={handleGateFixAction}
      />
      <LiveResumePreviewModal
        open={livePreviewOpen}
        target={
          autoStatus?.currentJobId
            ? {
                jobId: autoStatus.currentJobId,
                title: autoStatus.currentJobTitle ?? undefined,
                company: autoStatus.currentCompany ?? undefined,
              }
            : autoStatus?.recentResults[0]
              ? {
                  jobId: autoStatus.recentResults[0].jobId,
                  title: autoStatus.recentResults[0].title,
                  company: autoStatus.recentResults[0].company,
                }
              : null
        }
        autoStatus={autoStatus}
        onClose={() => setLivePreviewOpen(false)}
        onOpenStudio={() => onNavigate('applications')}
      />
    </div>
  );
}
