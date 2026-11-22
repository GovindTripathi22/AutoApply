import { useCallback, useEffect, useState } from 'react';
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
  AutoApplyPreflightStatus,
  AutonomousApplyStatus,
  DashboardSnapshot,
  NavSection,
  PlatformInfo,
  SecretStatus,
  SetupReadiness,
  WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { AutoApplyPreflightModal } from '@/components/AutoApplyPreflightModal';
import { AutoApplyProgressPanel } from '@/components/AutoApplyProgressPanel';
import { NeedsReviewModal } from '@/components/NeedsReviewModal';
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
  onUpdateSettings?: (patch: Partial<AppSettings>) => Promise<void>;
  onToast?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function DashboardView({
  settings,
  stats,
  onNavigate,
  onOpenOnboarding,
  onRefreshWorkspace,
  onUpdateSettings,
  onToast,
}: DashboardViewProps) {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupReadiness | null>(null);
  const [autoStatus, setAutoStatus] = useState<AutonomousApplyStatus | null>(null);
  const [needsReviewItems, setNeedsReviewItems] = useState<ApplyQueueItemRecord[]>([]);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [preflightModalOpen, setPreflightModalOpen] = useState(false);
  const [preflightStatus, setPreflightStatus] = useState<AutoApplyPreflightStatus | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const [res, setupRes, autoRes, queueRes] = await Promise.all([
        ipcClient.invoke('dashboard:getSummary'),
        ipcClient.invoke('setup:getStatus'),
        ipcClient.invoke('apply:getAutonomousStatus'),
        ipcClient.invoke('apply:listQueue', { limit: 40 }),
      ]);
      setSnapshot(res);
      setSetupStatus(setupRes);
      setAutoStatus(autoRes);
      setNeedsReviewItems(
        queueRes.items.filter(
          (item) => item.status === 'needs_human' || item.status === 'review_pending'
        )
      );
    } catch {
      // Keep previous snapshot on transient read failure
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot, stats?.jobsCount, stats?.applicationsCount, stats?.skillsCount]);

  useEffect(() => {
    if (!autoStatus?.running) return;
    const timer = setInterval(() => {
      void loadSnapshot();
    }, 1100);
    return () => clearInterval(timer);
  }, [autoStatus?.running, loadSnapshot]);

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

  const todayStats = snapshot?.todayStats ?? {
    jobsDiscoveredToday: 0,
    tailoredToday: 0,
    appliedToday: 0,
    responsesToday: 0,
    interviewsTotal: 0,
  };

  const needsReviewCount = Math.max(
    needsReviewItems.length,
    autoStatus?.needsAttentionCount ?? 0
  );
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
                    className="border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10"
                  >
                    <AlertTriangle className="h-4 w-4 text-amber-500" />
                    {needsReviewCount} Needs Review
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
          onClick={() => setReviewModalOpen(true)}
          className={cn(
            'aa-card-lift text-left rounded-lg border bg-[var(--card)] p-4 cursor-pointer',
            needsReviewCount > 0
              ? 'border-amber-500/40 hover:border-amber-500'
              : 'border-[var(--border)] hover:border-[var(--accent)]/50'
          )}
        >
          <div className="text-xs font-medium text-[var(--muted-foreground)]">Needs Review</div>
          <div className="text-2xl font-bold font-mono tabular-nums mt-1">{needsReviewCount}</div>
          <div className="text-xs text-amber-600 dark:text-amber-400 mt-1">
            {needsReviewCount > 0 ? 'Click to open links & apply →' : 'Nothing waiting'}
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
              <CardTitle>Items Needing Review ({needsReviewItems.length})</CardTitle>
              <CardDescription>
                External portals where you can open the link and submit with 1 click
              </CardDescription>
            </div>
            {needsReviewItems.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => setReviewModalOpen(true)}>
                Open All
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {needsReviewItems.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <CheckCircle2 className="h-6 w-6 text-emerald-500 mx-auto" />
                <div className="text-sm font-medium">Nothing waiting for review</div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Click Start Auto-Apply to tailor 90+ ATS resumes and apply automatically.
                </p>
              </div>
            ) : (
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
                        {item.atsScore ? ` · ${Math.round(item.atsScore)}/100 ATS` : ''}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0 h-7 text-xs"
                      onClick={() => setReviewModalOpen(true)}
                    >
                      Review &amp; Open Link
                    </Button>
                  </div>
                ))}
              </div>
            )}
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
