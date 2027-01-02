import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileUp,
  Loader2,
  Mail,
  RefreshCw,
  Send,
} from 'lucide-react';
import type {
  AppSettings,
  ApplyQueueItemRecord,
  CandidateProfile,
  DocumentJobSummary,
  FounderOutreachRecord,
  NavSection,
  NormalizedJobRecord,
  PlatformConnectionRecord,
  SecretStatus,
  SetupReadiness,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import {
  ACTION_CATEGORY_LABELS,
  buildActionCenterSummary,
  type ActionCenterTask,
} from '@/lib/actionCenter';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type FilterTab = 'all' | 'pending' | 'done' | 'held' | 'outreach';

interface ActionCenterViewProps {
  settings: AppSettings;
  secrets: SecretStatus;
  onNavigate: (section: NavSection) => void;
  onOpenOnboarding: () => void;
  onRefreshWorkspace?: () => Promise<void>;
  onTailorJob?: (jobId: number) => void;
  onToast?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const FILTER_TABS: { id: FilterTab; label: string }[] = [
  { id: 'all', label: 'All Tasks' },
  { id: 'pending', label: 'Pending' },
  { id: 'done', label: 'Done' },
  { id: 'held', label: 'Held Apps' },
  { id: 'outreach', label: 'Follow-ups' },
];

export function ActionCenterView({
  settings,
  secrets,
  onNavigate,
  onOpenOnboarding,
  onRefreshWorkspace,
  onTailorJob,
  onToast,
}: ActionCenterViewProps) {
  const prefersReducedMotion = useReducedMotion();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [workingIds, setWorkingIds] = useState<Record<string, boolean>>({});
  const [recentlyDoneIds, setRecentlyDoneIds] = useState<Record<string, boolean>>({});

  // Live workspace data
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [setup, setSetup] = useState<SetupReadiness | null>(null);
  const [jobs, setJobs] = useState<NormalizedJobRecord[]>([]);
  const [docSummaries, setDocSummaries] = useState<DocumentJobSummary[]>([]);
  const [queueItems, setQueueItems] = useState<ApplyQueueItemRecord[]>([]);
  const [connections, setConnections] = useState<PlatformConnectionRecord[]>([]);
  const [outreachItems, setOutreachItems] = useState<FounderOutreachRecord[]>([]);

  // Inline editors for headline approval, screening answers, and outreach drafts
  const [headlineDraft, setHeadlineDraft] = useState('');
  const [summaryDraft, setSummaryDraft] = useState('');
  const [answerDrafts, setAnswerDrafts] = useState<Record<number, string>>({});
  const [platformBusy, setPlatformBusy] = useState<string | null>(null);

  const mailConfigured = Boolean(
    secrets.gmailTokenConfigured ||
      (settings.smtpHost && settings.smtpUser && secrets.smtpPasswordConfigured)
  );

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const [
        profileRes,
        setupRes,
        jobsRes,
        docsRes,
        queueRes,
        connRes,
        outreachRes,
      ] = await Promise.all([
        ipcClient.invoke('profile:get'),
        ipcClient.invoke('setup:getStatus'),
        ipcClient.invoke('jobs:list', { includeClosed: false, limit: 120 }),
        ipcClient.invoke('documents:listRecent', { limit: 120 }),
        ipcClient.invoke('apply:listQueue', { limit: 60 }),
        ipcClient.invoke('platforms:listConnections'),
        ipcClient.invoke('outreach:list', { filter: 'all', limit: 60 }),
      ]);
      setProfile(profileRes);
      setSetup(setupRes);
      setJobs(jobsRes.jobs);
      setDocSummaries(docsRes.summaries);
      setQueueItems(queueRes.items);
      setConnections(connRes.connections);
      setOutreachItems(outreachRes.items);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load Action Center checks.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const summary = useMemo(
    () =>
      buildActionCenterSummary({
        profile,
        setup,
        jobs,
        docSummaries,
        queueItems,
        connections,
        outreachItems,
        mailConfigured,
      }),
    [profile, setup, jobs, docSummaries, queueItems, connections, outreachItems, mailConfigured]
  );

  // Sync default inline editor copy when headline suggestion changes
  useEffect(() => {
    const headlineTask = summary.tasks.find((t) => t.id === 'profile-headline');
    if (headlineTask?.suggestedHeadline) {
      setHeadlineDraft((prev) => prev || headlineTask.suggestedHeadline || '');
    }
    if (headlineTask?.suggestedSummary) {
      setSummaryDraft((prev) => prev || headlineTask.suggestedSummary || '');
    }
  }, [summary.tasks]);

  const visibleTasks = useMemo(() => {
    return summary.tasks.filter((task) => {
      if (filter === 'pending') return task.status === 'pending';
      if (filter === 'done') return task.status === 'done';
      if (filter === 'held') return task.category === 'held';
      if (filter === 'outreach') return task.category === 'outreach';
      return true;
    });
  }, [summary.tasks, filter]);

  const setTaskWorking = (id: string, active: boolean) => {
    setWorkingIds((prev) => ({ ...prev, [id]: active }));
  };

  const markRecentlyDone = (id: string) => {
    setRecentlyDoneIds((prev) => ({ ...prev, [id]: true }));
    window.setTimeout(() => {
      setRecentlyDoneIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }, 2400);
  };

  const handleApproveHeadline = async (task: ActionCenterTask) => {
    if (!profile) return;
    const nextHeadline = (headlineDraft || task.suggestedHeadline || profile.headline).trim();
    const nextSummary = (summaryDraft || task.suggestedSummary || profile.summary).trim();
    if (!nextHeadline) {
      onNavigate('profile');
      return;
    }
    setTaskWorking(task.id, true);
    try {
      const updated = await ipcClient.invoke('profile:save', {
        fullName: profile.fullName,
        email: profile.email,
        phone: profile.phone,
        location: profile.location,
        headline: nextHeadline,
        summary: nextSummary,
        linkedinUrl: profile.linkedinUrl,
        githubUrl: profile.githubUrl,
        portfolioUrl: profile.portfolioUrl,
        otherLinks: profile.otherLinks,
        education: profile.education,
        experience: profile.experience,
        certifications: profile.certifications,
        achievements: profile.achievements,
        languages: profile.languages,
        preferences: profile.preferences,
      });
      setProfile(updated);
      markRecentlyDone(task.id);
      setExpandedId(null);
      onToast?.('Updated your headline and About summary.', 'success');
      await onRefreshWorkspace?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not update profile.', 'error');
    } finally {
      setTaskWorking(task.id, false);
    }
  };

  const handleTailorJob = async (task: ActionCenterTask) => {
    if (!task.targetJob) {
      onNavigate('applications');
      return;
    }
    setTaskWorking(task.id, true);
    try {
      const version = await ipcClient.invoke('documents:generate', {
        jobId: task.targetJob.id,
        templateId: 'modern-ats',
        maxIterations: 2,
      });
      await ipcClient.invoke('documents:approveVersion', { versionId: version.id });
      markRecentlyDone(task.id);
      onToast?.(
        `Tailored resume for ${task.targetJob.company} (${Math.round(version.atsScore)}/100 ATS).`,
        'success'
      );
      await loadData(true);
      await onRefreshWorkspace?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not tailor resume.', 'error');
    } finally {
      setTaskWorking(task.id, false);
    }
  };

  const handleSubmitHeldAnswer = async (task: ActionCenterTask) => {
    const item = task.queueItem;
    if (!item) return;
    const answer = (answerDrafts[item.id] ?? '').trim();
    if (!answer) {
      setExpandedId(task.id);
      return;
    }
    setTaskWorking(task.id, true);
    try {
      await ipcClient.invoke('apply:submitHumanResponse', {
        queueItemId: item.id,
        answer,
        saveToAnswerBank: true,
      });
      markRecentlyDone(task.id);
      setAnswerDrafts((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      onToast?.('Saved answer to your Answer Bank and resumed the application.', 'success');
      await loadData(true);
      await onRefreshWorkspace?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not submit answer.', 'error');
    } finally {
      setTaskWorking(task.id, false);
    }
  };

  const handleSkipHeldItem = async (task: ActionCenterTask) => {
    const item = task.queueItem;
    if (!item) return;
    setTaskWorking(task.id, true);
    try {
      await ipcClient.invoke('apply:cancel', { queueItemId: item.id });
      onToast?.(`Skipped held application for ${item.jobCompany}.`, 'info');
      await loadData(true);
      await onRefreshWorkspace?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not skip item.', 'error');
    } finally {
      setTaskWorking(task.id, false);
    }
  };

  const handleSendOutreach = async (task: ActionCenterTask) => {
    const draft = task.outreachItem;
    if (!draft) {
      if (task.followUpJobId) {
        setTaskWorking(task.id, true);
        try {
          await ipcClient.invoke('outreach:createForJob', { jobId: task.followUpJobId });
          onToast?.('Drafted a follow-up message — review and send when ready.', 'success');
          await loadData(true);
        } catch (err) {
          onToast?.(err instanceof Error ? err.message : 'Could not create follow-up draft.', 'error');
        } finally {
          setTaskWorking(task.id, false);
        }
        return;
      }
      onNavigate('outreach');
      return;
    }

    if (!mailConfigured || !draft.founderEmail) {
      onNavigate('outreach');
      return;
    }

    setTaskWorking(task.id, true);
    try {
      await ipcClient.invoke('outreach:sendEmail', {
        outreachId: draft.id,
        toEmail: draft.founderEmail,
        subject: draft.emailSubject || `Following up on ${draft.roleTitle} at ${draft.company}`,
        body: draft.emailBody,
      });
      markRecentlyDone(task.id);
      onToast?.(`Sent follow-up to ${draft.founderEmail}.`, 'success');
      await loadData(true);
      await onRefreshWorkspace?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not send email.', 'error');
    } finally {
      setTaskWorking(task.id, false);
    }
  };

  const handlePrimaryTaskAction = (task: ActionCenterTask) => {
    if (task.status === 'done') return;

    if (task.id === 'profile-headline' && task.actionKind === 'approve') {
      void handleApproveHeadline(task);
      return;
    }
    if (task.id.startsWith('tailor-job-')) {
      void handleTailorJob(task);
      return;
    }
    if (task.category === 'held' && task.actionKind === 'answer') {
      const current = (answerDrafts[task.queueItem?.id ?? -1] ?? '').trim();
      if (current) {
        void handleSubmitHeldAnswer(task);
      } else {
        setExpandedId((prev) => (prev === task.id ? null : task.id));
      }
      return;
    }
    if (task.category === 'outreach' && (task.actionKind === 'send' || task.followUpJobId)) {
      void handleSendOutreach(task);
      return;
    }
    if (task.id === 'sync-platforms' && (task.disconnectedPlatforms?.length ?? 0) > 0) {
      setExpandedId((prev) => (prev === task.id ? null : task.id));
      return;
    }
    if (task.navigateTo) {
      onNavigate(task.navigateTo);
    }
  };

  const handleConnectPlatform = async (conn: PlatformConnectionRecord) => {
    setPlatformBusy(conn.platform);
    try {
      const res = await ipcClient.invoke('platforms:startLogin', { platform: conn.platform });
      onToast?.(res.message, 'info');
      await loadData(true);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not open platform login.', 'error');
    } finally {
      setPlatformBusy(null);
    }
  };

  const handleConfirmPlatform = async (conn: PlatformConnectionRecord) => {
    setPlatformBusy(conn.platform);
    try {
      await ipcClient.invoke('platforms:confirmConnected', { platform: conn.platform });
      onToast?.(`${conn.label} marked as connected.`, 'success');
      await loadData(true);
      await onRefreshWorkspace?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not confirm connection.', 'error');
    } finally {
      setPlatformBusy(null);
    }
  };

  return (
    <div className="space-y-6" data-testid="action-center-view">
      {/* Signature Deep Forest Green Action Center Hero Panel (inspired by myjobb.ai/action-center) */}
      <section className="ac-forest-panel rounded-2xl p-6 sm:p-8 border border-[#195446]/60 shadow-[0_24px_48px_-28px_rgba(11,10,8,0.45)]">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="space-y-3 max-w-2xl">
            <div className="text-xs font-medium tracking-wide text-[#9ce8c8]">
              Action Center
            </div>
            <h1 className="font-editorial text-3xl sm:text-[2.6rem] font-medium leading-[1.08] tracking-tight text-[#fffbee]">
              Everything that gets you shortlisted,{' '}
              <em className="italic text-[#b7f2d6]">done for you.</em>
            </h1>
            <p className="text-sm text-[#e2dfd3] leading-relaxed max-w-xl">
              Review each optimization before it runs. Nothing is guessed or sent without your approval — every update traces directly to your resume and target roles.
            </p>
          </div>

          <div className="flex flex-col items-start lg:items-end gap-3 shrink-0">
            <div className="flex items-center gap-3 text-sm font-mono tabular-nums text-[#fffbee]">
              <span data-testid="action-center-progress-label">
                {summary.completedCount} of {summary.totalCount} done
              </span>
              <span aria-hidden="true" className="text-[#9ce8c8]/50">
                ·
              </span>
              <span className="text-[#9ce8c8]">{summary.progressPct}%</span>
            </div>

            <div className="h-2 w-56 rounded-full bg-[#fffbee]/15 overflow-hidden">
              <motion.div
                className="h-full rounded-full bg-[#6ee7b7] origin-left"
                initial={{ scaleX: prefersReducedMotion ? summary.progressPct / 100 : 0 }}
                animate={{ scaleX: summary.progressPct / 100 }}
                transition={{ type: 'spring', stiffness: 120, damping: 22 }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void loadData(true)}
                disabled={refreshing}
                className="inline-flex items-center gap-2 rounded-full border border-[#fffbee]/25 px-4 py-2 text-xs font-medium text-[#fffbee] hover:bg-[#fffbee]/10 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
                Refresh Checks
              </button>

              {!setup?.resumeUploaded ? (
                <button
                  type="button"
                  onClick={onOpenOnboarding}
                  className="inline-flex items-center gap-2 rounded-full bg-[#fffbee] px-5 py-2 text-xs font-semibold text-[#0e3b31] hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap"
                >
                  <FileUp className="h-3.5 w-3.5" />
                  Upload Resume
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onNavigate('dashboard')}
                  className="inline-flex items-center gap-2 rounded-full bg-[#fffbee] px-5 py-2 text-xs font-semibold text-[#0e3b31] hover:opacity-95 transition-opacity cursor-pointer whitespace-nowrap"
                >
                  Run Auto-Apply
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-sm text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3"
        >
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={() => void loadData(true)}>
            Retry
          </Button>
        </div>
      )}

      {/* Clean Segmented Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--secondary)] p-1"
          role="tablist"
          aria-label="Filter Action Center tasks"
        >
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={cn(
                  'px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer',
                  active
                    ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="text-xs text-[var(--muted-foreground)] font-mono tabular-nums">
          {summary.pendingCount} pending · {summary.completedCount} done
        </div>
      </div>

      {/* Action Rows List */}
      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-20 rounded-xl border border-[var(--border)] bg-[var(--card)] animate-pulse"
            />
          ))}
        </div>
      ) : visibleTasks.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-6 py-12 text-center space-y-3">
          <CheckCircle2 className="h-7 w-7 text-[var(--sage-ink)] mx-auto" />
          <h3 className="text-base font-semibold text-[var(--foreground)]">
            {filter === 'pending'
              ? 'All actions in your queue are complete'
              : `No ${filter === 'all' ? '' : `${filter} `}actions right now`}
          </h3>
          <p className="text-sm text-[var(--muted-foreground)] max-w-md mx-auto">
            {filter === 'all'
              ? 'Upload your Universal Resume and search live jobs to populate personalized optimization tasks.'
              : 'Switch tabs or refresh checks to see new optimization tasks as your search progresses.'}
          </p>
          <div className="pt-1 flex items-center justify-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setFilter('all')}>
              View All Tasks
            </Button>
            <Button variant="default" size="sm" onClick={() => onNavigate('jobs')}>
              Find Eligible Jobs
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleTasks.map((task, idx) => {
            const isWorking = Boolean(workingIds[task.id]);
            const isDone = task.status === 'done' || Boolean(recentlyDoneIds[task.id]);
            const isExpanded = expandedId === task.id;
            const canExpand =
              (task.id === 'profile-headline' && Boolean(task.suggestedHeadline)) ||
              (task.category === 'held' && Boolean(task.queueItem)) ||
              (task.category === 'outreach' && Boolean(task.outreachItem)) ||
              (task.id === 'sync-platforms' && (task.disconnectedPlatforms?.length ?? 0) > 0) ||
              Boolean(task.targetJob);

            return (
              <motion.article
                key={task.id}
                layout={!prefersReducedMotion}
                initial={prefersReducedMotion ? undefined : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, delay: Math.min(idx * 0.03, 0.18) }}
                data-testid={`action-task-${task.id}`}
                className={cn(
                  'rounded-xl border bg-[var(--card)] transition-colors',
                  isDone
                    ? 'border-[var(--border)]/80 opacity-85'
                    : 'border-[var(--border)] hover:border-[var(--primary)]/35'
                )}
              >
                <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1 flex-1">
                    <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
                      <span className="font-medium text-[var(--foreground)]/75">
                        {ACTION_CATEGORY_LABELS[task.category]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{isDone ? 'Done' : isWorking ? 'Working' : 'Ready for approval'}</span>
                    </div>

                    <h3 className="text-[15px] font-semibold text-[var(--foreground)] leading-snug">
                      {task.title}
                    </h3>

                    <p className="text-xs text-[var(--muted-foreground)] leading-relaxed truncate sm:whitespace-normal">
                      {task.subtitle}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {canExpand && !isDone && (
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : task.id)}
                        className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)] transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {isExpanded ? 'Hide' : 'Preview'}
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}

                    {/* State indicator button: Approve / Answer / Send → Working → Done */}
                    {isDone ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--sage-bg)] px-4 py-1.5 text-xs font-semibold text-[var(--sage-ink)] whitespace-nowrap">
                        <Check className="h-3.5 w-3.5" />
                        Done
                      </span>
                    ) : isWorking ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--secondary)] px-4 py-1.5 text-xs font-medium text-[var(--foreground)] whitespace-nowrap">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--primary)]" />
                        Working…
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handlePrimaryTaskAction(task)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer whitespace-nowrap',
                          task.actionKind === 'approve' ||
                            task.actionKind === 'send' ||
                            task.actionKind === 'answer'
                            ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                            : 'border border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]'
                        )}
                      >
                        {task.actionKind === 'send' && <Send className="h-3 w-3" />}
                        {task.actionLabel}
                      </button>
                    )}
                  </div>
                </div>

                {/* Expandable human-in-the-loop preview & inline editor */}
                <AnimatePresence initial={false}>
                  {isExpanded && !isDone && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.18 }}
                      className="overflow-hidden border-t border-[var(--border)] bg-[var(--background)]/70 rounded-b-xl"
                    >
                      <div className="p-4 sm:p-5 space-y-3 text-xs">
                        <p className="text-[var(--muted-foreground)]">{task.reason}</p>

                        {task.id === 'profile-headline' && task.suggestedHeadline && (
                          <div className="space-y-3">
                            <div className="space-y-1">
                              <label
                                htmlFor="ac-headline-input"
                                className="font-medium text-[var(--foreground)]"
                              >
                                Suggested headline (edit if you like)
                              </label>
                              <input
                                id="ac-headline-input"
                                type="text"
                                value={headlineDraft}
                                onChange={(e) => setHeadlineDraft(e.target.value)}
                                className="w-full rounded-lg border border-[var(--input)] bg-[var(--card)] px-3 py-2 text-xs text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
                              />
                            </div>
                            <div className="space-y-1">
                              <label
                                htmlFor="ac-summary-input"
                                className="font-medium text-[var(--foreground)]"
                              >
                                Suggested About summary
                              </label>
                              <textarea
                                id="ac-summary-input"
                                rows={3}
                                value={summaryDraft}
                                onChange={(e) => setSummaryDraft(e.target.value)}
                                className="w-full rounded-lg border border-[var(--input)] bg-[var(--card)] px-3 py-2 text-xs text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                disabled={isWorking}
                                onClick={() => void handleApproveHeadline(task)}
                              >
                                Approve &amp; Save
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => onNavigate('profile')}
                              >
                                Open Universal Resume
                              </Button>
                            </div>
                          </div>
                        )}

                        {task.targetJob && (
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="space-y-0.5">
                              <div className="font-medium text-[var(--foreground)]">
                                {task.targetJob.title} · {task.targetJob.company}
                              </div>
                              <div className="text-[var(--muted-foreground)]">
                                {task.targetJob.location || 'Remote'}
                                {task.targetJob.matchScore
                                  ? ` · ${Math.round(task.targetJob.matchScore)}% profile match`
                                  : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                onClick={() => void handleTailorJob(task)}
                                disabled={isWorking}
                              >
                                Tailor Now
                              </Button>
                              {onTailorJob && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => onTailorJob(task.targetJob!.id)}
                                >
                                  Open Resume Maker
                                </Button>
                              )}
                            </div>
                          </div>
                        )}

                        {task.id === 'sync-platforms' && task.disconnectedPlatforms && (
                          <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--card)]">
                            {task.disconnectedPlatforms.map((conn) => {
                              const busy = platformBusy === conn.platform;
                              return (
                                <div
                                  key={conn.platform}
                                  className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                                >
                                  <div>
                                    <div className="font-medium text-[var(--foreground)]">
                                      {conn.label}
                                    </div>
                                    <div className="text-[11px] text-[var(--muted-foreground)]">
                                      {conn.status === 'opening'
                                        ? 'Login window opened — confirm once signed in'
                                        : 'Session needs sign-in'}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      disabled={busy}
                                      onClick={() => void handleConnectPlatform(conn)}
                                    >
                                      {busy ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <ExternalLink className="h-3 w-3" />
                                      )}
                                      Sign In
                                    </Button>
                                    {conn.status === 'opening' && (
                                      <Button
                                        size="sm"
                                        disabled={busy}
                                        onClick={() => void handleConfirmPlatform(conn)}
                                      >
                                        Confirm
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {task.category === 'held' && task.queueItem && (
                          <div className="space-y-3">
                            {task.queueItem.pendingQuestion?.question &&
                            task.queueItem.pendingQuestion.fieldType !== 'confirm_submit' ? (
                              <div className="space-y-2">
                                <label
                                  htmlFor={`ac-ans-${task.queueItem.id}`}
                                  className="font-medium text-[var(--foreground)]"
                                >
                                  {task.queueItem.pendingQuestion.question}
                                </label>
                                <input
                                  id={`ac-ans-${task.queueItem.id}`}
                                  type="text"
                                  placeholder="Type your real answer — saved to Answer Bank for next time"
                                  value={answerDrafts[task.queueItem.id] ?? ''}
                                  onChange={(e) =>
                                    setAnswerDrafts((prev) => ({
                                      ...prev,
                                      [task.queueItem!.id]: e.target.value,
                                    }))
                                  }
                                  className="w-full rounded-lg border border-[var(--input)] bg-[var(--card)] px-3 py-2 text-xs text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
                                />
                                <div className="flex items-center gap-2">
                                  <Button
                                    size="sm"
                                    disabled={isWorking}
                                    onClick={() => void handleSubmitHeldAnswer(task)}
                                  >
                                    Save &amp; Resume
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => void handleSkipHeldItem(task)}
                                  >
                                    Skip
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <span className="text-[var(--foreground)]">
                                  {task.queueItem.humanPrompt ||
                                    task.queueItem.lastError ||
                                    'Review this application in the queue before retrying.'}
                                </span>
                                <div className="flex items-center gap-2">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => onNavigate('review-queue')}
                                  >
                                    Open Review Queue
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void handleSkipHeldItem(task)}
                                  >
                                    Skip
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {task.category === 'outreach' && task.outreachItem && (
                          <div className="space-y-2.5">
                            <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-1.5">
                              <div className="flex items-center gap-2 text-[var(--muted-foreground)]">
                                <Mail className="h-3.5 w-3.5" />
                                <span>
                                  To: {task.outreachItem.founderEmail || 'Add email in Founder Mail'}
                                </span>
                              </div>
                              <div className="font-medium text-[var(--foreground)]">
                                Subject: {task.outreachItem.emailSubject || `Following up on ${task.outreachItem.roleTitle}`}
                              </div>
                              <p className="text-[var(--muted-foreground)] whitespace-pre-line line-clamp-4">
                                {task.outreachItem.emailBody}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                disabled={isWorking}
                                onClick={() => void handleSendOutreach(task)}
                              >
                                {mailConfigured && task.outreachItem.founderEmail
                                  ? 'Send Follow-up'
                                  : 'Open in Founder & HR Mail'}
                              </Button>
                              {!mailConfigured && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => onNavigate('settings')}
                                >
                                  Connect Mail in Settings
                                </Button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.article>
            );
          })}
        </div>
      )}
    </div>
  );
}
