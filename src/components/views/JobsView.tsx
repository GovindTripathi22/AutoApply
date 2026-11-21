import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  formatRelativePostedTime,
  type AutonomousApplyStatus,
  type CareerWatcherTarget,
  type CompanyWatchTarget,
  type ConnectorStatusRecord,
  type JobStatus,
  type NormalizedJobRecord,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { CustomApplyModal } from './jobs/CustomApplyModal';
import { DiscoverySourcesModal, type DiscoveryModalTab } from './jobs/DiscoverySourcesModal';
import { WhyMatchDrawer } from './jobs/WhyMatchDrawer';

interface JobsViewProps {
  onRefreshStats: () => Promise<void>;
  onTailorJob: (jobId: number) => void;
  onMessageFounder?: (jobId: number) => Promise<void>;
  onNavigateToProfile?: () => void;
}

type JobFeedTab = 'eligible' | 'review_queue' | 'active' | 'skipped' | 'closed';

const SOURCE_LABELS: Record<string, string> = {
  greenhouse: 'Greenhouse ATS',
  lever: 'Lever ATS',
  ashby: 'Ashby ATS',
  workable: 'Workable ATS',
  smartrecruiters: 'SmartRecruiters',
  recruitee: 'Recruitee',
  remotive: 'Remotive',
  remoteok: 'RemoteOK',
  weworkremotely: 'We Work Remotely',
  hn_who_is_hiring: 'HN Who Is Hiring',
  arbeitnow: 'Arbeitnow',
  themuse: 'The Muse',
  adzuna: 'Adzuna',
  jooble: 'Jooble',
  linkedin_jobs: 'LinkedIn',
  naukri: 'Naukri',
  foundit: 'Foundit',
  instahyre: 'Instahyre',
  wellfound: 'Wellfound',
  career_watcher: 'Company Career Page',
  manual: 'Added Manually',
  email: 'Job Alert Email',
};

function formatSourceName(src: string): string {
  return (
    SOURCE_LABELS[src] ??
    src
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (ch) => ch.toUpperCase())
  );
}

export function JobsView({
  onRefreshStats,
  onTailorJob,
  onMessageFounder,
  onNavigateToProfile,
}: JobsViewProps) {
  const [jobs, setJobs] = useState<NormalizedJobRecord[]>([]);
  const [connectors, setConnectors] = useState<ConnectorStatusRecord[]>([]);
  const [companies, setCompanies] = useState<CompanyWatchTarget[]>([]);
  const [watchers, setWatchers] = useState<CareerWatcherTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [rescoring, setRescoring] = useState(false);
  const [scoringJobId, setScoringJobId] = useState<number | null>(null);
  const [checkingJobId, setCheckingJobId] = useState<number | null>(null);
  const [outreachJobId, setOutreachJobId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters: default directly to genuine jobs the user is eligible for
  const [activeTab, setActiveTab] = useState<JobFeedTab>('eligible');
  const [search, setSearch] = useState('');
  const [remoteFilter, setRemoteFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [newOnly, setNewOnly] = useState(false);

  // Autonomous Auto-Apply state
  const [autoStatus, setAutoStatus] = useState<AutonomousApplyStatus | null>(null);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const lastProcessedRef = useRef<number>(0);

  // Drawers / Modals
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [sourcesInitialTab, setSourcesInitialTab] = useState<DiscoveryModalTab>('connectors');
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [customApplyJobId, setCustomApplyJobId] = useState<number | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [jobsRes, connRes, coRes, watchRes, autoRes] = await Promise.all([
        ipcClient.invoke('jobs:list', { includeClosed: activeTab === 'closed', limit: 300 }),
        ipcClient.invoke('discovery:listConnectors'),
        ipcClient.invoke('companies:list'),
        ipcClient.invoke('watchers:list'),
        ipcClient.invoke('apply:getAutonomousStatus'),
      ]);
      setJobs(jobsRes.jobs);
      setConnectors(connRes.connectors);
      setCompanies(coRes.companies);
      setWatchers(watchRes.watchers);
      setAutoStatus(autoRes);
      lastProcessedRef.current = autoRes.processedCount;
    } finally {
      setLoading(false);
    }
  }, [activeTab]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Poll live status every 1.2s while Autonomous Auto-Apply is active
  useEffect(() => {
    if (!autoStatus?.running) return;
    const timer = setInterval(() => {
      void ipcClient
        .invoke('apply:getAutonomousStatus')
        .then((next) => {
          setAutoStatus(next);
          if (next.processedCount !== lastProcessedRef.current || !next.running) {
            lastProcessedRef.current = next.processedCount;
            void loadAll();
            void onRefreshStats();
          }
        })
        .catch(() => {});
    }, 1200);
    return () => clearInterval(timer);
  }, [autoStatus?.running, loadAll, onRefreshStats]);

  const handleToggleAutoApply = async () => {
    setTogglingAuto(true);
    setNotice(null);
    try {
      if (autoStatus?.running) {
        const next = await ipcClient.invoke('apply:stopAutonomous');
        setAutoStatus(next);
        setNotice(next.lastMessage || 'Auto-Apply stopped.');
      } else {
        const next = await ipcClient.invoke('apply:startAutonomous', {});
        setAutoStatus(next);
        if (!next.running && next.lastMessage) {
          setNotice(next.lastMessage);
        }
      }
      await loadAll();
      await onRefreshStats();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleSyncAll = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      const summary = await ipcClient.invoke('discovery:syncNow', {});
      await loadAll();
      await onRefreshStats();
      setNotice(
        `Checked ${summary.connectorsRun.length} job sources: found ${summary.fetchedCount} listings, added ${summary.insertedCount} new (${summary.hardFilteredCount} hidden by your filters).`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleRescoreAll = async () => {
    setRescoring(true);
    setNotice(null);
    try {
      const res = await ipcClient.invoke('matching:rescoreAll', { onlyStaleOrUnscored: false });
      await loadAll();
      await onRefreshStats();
      setNotice(
        `Updated ${res.scoredCount} jobs: ${res.eligibleCount} eligible for you, ${res.reviewQueueCount} to check, ${res.skippedCount} filtered out.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setRescoring(false);
    }
  };

  const handleScoreSingleJob = async (jobId: number) => {
    setScoringJobId(jobId);
    try {
      await ipcClient.invoke('matching:scoreJob', { jobId, force: true });
      await loadAll();
      await onRefreshStats();
    } finally {
      setScoringJobId(null);
    }
  };

  const handleCheckFreshness = async (jobId: number) => {
    setCheckingJobId(jobId);
    try {
      const res = await ipcClient.invoke('jobs:checkFreshness', { jobId });
      setNotice(res.message);
      await loadAll();
      await onRefreshStats();
    } finally {
      setCheckingJobId(null);
    }
  };

  const handleChangeStatus = async (jobId: number, status: JobStatus) => {
    await ipcClient.invoke('jobs:setStatus', { jobId, status });
    await loadAll();
    await onRefreshStats();
  };

  const availableSources = useMemo(() => {
    const set = new Set(jobs.map((j) => j.source));
    return Array.from(set).sort();
  }, [jobs]);

  const counts = useMemo(() => {
    let eligible = 0;
    let review = 0;
    let active = 0;
    let skipped = 0;
    for (const j of jobs) {
      if (j.status === 'closed') continue;
      if (j.status === 'skipped' || !j.hardFilterPassed) {
        skipped++;
      } else {
        active++;
        if (j.status === 'eligible') eligible++;
        else if (j.status === 'review_queue') review++;
      }
    }
    return { eligible, review, active, skipped };
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((job) => {
      if (activeTab === 'eligible' && (job.status !== 'eligible' || !job.hardFilterPassed)) {
        return false;
      }
      if (activeTab === 'review_queue' && (job.status !== 'review_queue' || !job.hardFilterPassed)) {
        return false;
      }
      if (
        activeTab === 'active' &&
        (job.status === 'skipped' || job.status === 'closed' || !job.hardFilterPassed)
      ) {
        return false;
      }
      if (activeTab === 'skipped' && job.status !== 'skipped' && job.hardFilterPassed) {
        return false;
      }
      if (activeTab === 'closed' && job.status !== 'closed') {
        return false;
      }

      if (remoteFilter !== 'all' && job.remoteType !== remoteFilter) return false;
      if (sourceFilter !== 'all' && job.source !== sourceFilter) return false;
      if (newOnly && !job.isNew) return false;
      if (q) {
        const hay = `${job.title} ${job.company} ${job.location} ${job.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [jobs, activeTab, remoteFilter, sourceFilter, newOnly, search]);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) ?? null,
    [jobs, selectedJobId]
  );

  const customApplyJob = useMemo(
    () => jobs.find((j) => j.id === customApplyJobId) ?? null,
    [jobs, customApplyJobId]
  );

  const autoProgressPct = useMemo(() => {
    if (!autoStatus || autoStatus.totalEligible === 0) return 0;
    return Math.min(100, Math.round((autoStatus.processedCount / autoStatus.totalEligible) * 100));
  }, [autoStatus]);

  const tabs: Array<{ id: JobFeedTab; label: string; count?: number }> = [
    { id: 'eligible', label: 'Eligible for You', count: counts.eligible },
    { id: 'review_queue', label: 'Needs Check', count: counts.review },
    { id: 'active', label: 'All Matching', count: counts.active },
    { id: 'skipped', label: 'Filtered Out', count: counts.skipped },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Jobs Matched for You</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Only genuine postings that fit your target roles, location, pay, and work eligibility.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onNavigateToProfile && (
            <Button variant="ghost" size="sm" onClick={onNavigateToProfile}>
              Edit Preferences
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSourcesInitialTab('alerts');
              setSourcesOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Job
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSourcesInitialTab('connectors');
              setSourcesOpen(true);
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Job Sources
          </Button>
          <Button variant="outline" size="sm" onClick={handleRescoreAll} disabled={rescoring}>
            {rescoring ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Re-check Eligibility
          </Button>
          <Button variant="accent" size="sm" onClick={handleSyncAll} disabled={syncing}>
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Find Jobs Now
          </Button>
        </div>
      </div>

      {notice && (
        <div className="aa-enter rounded-md border border-[var(--border)] bg-[var(--secondary)]/60 px-4 py-2.5 text-xs flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Master Autonomous Auto-Apply Command Bar (Above All Jobs) */}
      <Card
        data-testid="autonomous-apply-bar"
        className={cn(
          'overflow-hidden transition-shadow',
          autoStatus?.running && 'google-ai-glow'
        )}
      >
        {autoStatus?.running && <div className="h-1 w-full google-aurora-bar" />}
        <CardContent className="p-4 sm:p-5 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {autoStatus?.running ? (
                  <span className="google-live-pulse h-2.5 w-2.5 rounded-full bg-emerald-500 text-emerald-500 shrink-0" />
                ) : (
                  <Zap className="h-4 w-4 text-[var(--accent)] shrink-0" />
                )}
                <h2 className="text-base font-semibold">
                  {autoStatus?.running
                    ? 'Auto-Apply Running Autonomously'
                    : 'Auto-Apply to All Eligible Jobs'}
                </h2>
                <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)]">
                  · {counts.eligible} eligible ready
                </span>
              </div>

              <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
                {autoStatus?.running
                  ? autoStatus.currentJobTitle
                    ? `${autoStatus.currentStep === 'tailoring' ? 'Tailoring resume for' : autoStatus.currentStep === 'applying' ? 'Applying to' : 'Processing'} ${autoStatus.currentJobTitle}${autoStatus.currentCompany ? ` at ${autoStatus.currentCompany}` : ''} (${Math.min(autoStatus.processedCount + 1, Math.max(1, autoStatus.totalEligible))} of ${autoStatus.totalEligible}) — runs one by one until you turn it off.`
                    : autoStatus.lastMessage
                  : 'One click starts autonomous one-by-one applying across all eligible jobs with tailored resumes — zero manual clicks needed until you turn it off. Use "Custom Apply" on any job below to customize a single application.'}
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              {autoStatus?.running ? (
                <Button
                  variant="destructive"
                  size="default"
                  onClick={() => void handleToggleAutoApply()}
                  disabled={togglingAuto}
                  aria-label="Stop Auto-Apply"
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
                  onClick={() => void handleToggleAutoApply()}
                  disabled={togglingAuto || counts.eligible === 0}
                  aria-label="Start Auto-Apply"
                >
                  {togglingAuto ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  Start Auto-Apply
                </Button>
              )}
            </div>
          </div>

          {autoStatus && (autoStatus.running || autoStatus.processedCount > 0) && (
            <div className="space-y-2 pt-2 border-t border-[var(--border)]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-3 text-[var(--muted-foreground)]">
                  <span className="font-mono tabular-nums text-[var(--foreground)] font-medium">
                    {autoStatus.processedCount} / {autoStatus.totalEligible} processed
                  </span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    {autoStatus.appliedCount} applied
                  </span>
                  {autoStatus.needsAttentionCount > 0 && (
                    <span className="text-amber-600 dark:text-amber-400 font-medium">
                      {autoStatus.needsAttentionCount} needs review
                    </span>
                  )}
                  {autoStatus.failedCount > 0 && (
                    <span className="text-red-600 dark:text-red-400 font-medium">
                      {autoStatus.failedCount} failed
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-[var(--muted-foreground)] truncate max-w-md">
                  {autoStatus.lastMessage}
                </span>
              </div>

              <div className="h-1.5 w-full rounded-full bg-[var(--secondary)] overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    autoStatus.running ? 'google-aurora-bar' : 'bg-[var(--accent)]'
                  )}
                  style={{ width: `${autoStatus.running ? Math.max(8, autoProgressPct) : autoProgressPct}%` }}
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Primary Segmented View Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1 p-1 bg-[var(--secondary)] rounded-lg w-fit"
          role="tablist"
          aria-label="Job eligibility views"
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5',
                activeTab === tab.id
                  ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs font-semibold'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              )}
            >
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span className="font-mono tabular-nums opacity-75">({tab.count})</span>
              )}
            </button>
          ))}
        </div>

        <div className="text-xs text-[var(--muted-foreground)]">
          Showing <span className="font-mono font-semibold text-[var(--foreground)]">{filteredJobs.length}</span>{' '}
          {activeTab === 'eligible'
            ? 'verified eligible job(s)'
            : activeTab === 'skipped'
              ? 'hidden or ineligible posting(s)'
              : 'job(s)'}
        </div>
      </div>

      {/* Simple Search & Filter Strip */}
      <Card>
        <CardContent className="p-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="lg:col-span-2 relative">
              <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, company, or skill..."
                className="pl-8"
                aria-label="Search jobs"
              />
            </div>
            <Select
              value={remoteFilter}
              onChange={(e) => setRemoteFilter(e.target.value)}
              aria-label="Filter by work mode"
            >
              <option value="all">Any Work Mode</option>
              <option value="remote">Remote Only</option>
              <option value="hybrid">Hybrid</option>
              <option value="onsite">On-site</option>
            </Select>
            <Select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              aria-label="Filter by source"
            >
              <option value="all">All Verified Sources</option>
              {availableSources.map((src) => (
                <option key={src} value={src}>
                  {formatSourceName(src)}
                </option>
              ))}
            </Select>
            <div className="flex items-center gap-2">
              <Button
                variant={newOnly ? 'accent' : 'outline'}
                size="sm"
                onClick={() => setNewOnly((prev) => !prev)}
                aria-pressed={newOnly}
                className="w-full"
              >
                {newOnly ? 'Showing New Only' : 'Only New Jobs'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Job Cards */}
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-6 space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-16 rounded bg-[var(--secondary)] animate-pulse" />
              ))}
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="py-14 px-6 text-center space-y-3">
              <div className="text-sm font-semibold">
                {activeTab === 'eligible'
                  ? 'No eligible jobs match your current filters yet'
                  : 'No jobs in this view'}
              </div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto leading-relaxed">
                {activeTab === 'eligible' && counts.review > 0
                  ? `You have ${counts.review} close match(es) in "Needs Check" and ${counts.skipped} listing(s) hidden because they didn't meet your preferences or role filters.`
                  : 'Click "Find Jobs Now" to pull fresh verified openings, or review your target roles and location preferences in My Profile.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {activeTab === 'eligible' && counts.review > 0 && (
                  <Button variant="outline" size="sm" onClick={() => setActiveTab('review_queue')}>
                    View Needs Check ({counts.review})
                  </Button>
                )}
                {onNavigateToProfile && (
                  <Button variant="outline" size="sm" onClick={onNavigateToProfile}>
                    Check My Preferences
                  </Button>
                )}
                <Button variant="accent" size="sm" onClick={handleSyncAll} disabled={syncing}>
                  Find Jobs Now
                </Button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {filteredJobs.map((job) => {
                const matchedSkills = job.matchResult?.matchedSkills ?? [];
                const topProjects = job.matchResult?.selectedProjects ?? [];
                const postedLabel = formatRelativePostedTime(job.postedAt, job.discoveredAt);
                const exactTimestamp = new Date(job.postedAt ?? job.discoveredAt).toLocaleString();
                const isActiveAutoJob = Boolean(autoStatus?.running && autoStatus.currentJobId === job.id);

                return (
                  <div
                    key={job.id}
                    className={cn(
                      'p-5 sm:px-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-[var(--secondary)]/25 transition-colors',
                      isActiveAutoJob && 'google-ai-glow'
                    )}
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <h3 className="text-base font-semibold text-[var(--foreground)]">
                          {job.title}
                        </h3>
                        <span className="text-sm text-[var(--muted-foreground)]">
                          at <span className="font-medium text-[var(--foreground)]">{job.company}</span>
                        </span>
                        {isActiveAutoJob && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                            <span className="google-live-pulse h-2 w-2 rounded-full bg-[var(--accent)] text-[var(--accent)]" />
                            Auto-applying now...
                          </span>
                        )}
                      </div>

                      {/* Clean unboxed metadata row with relative posted time */}
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
                        <span>{job.location}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{job.remoteType === 'unknown' ? 'Flexible' : job.remoteType}</span>
                        {job.salary && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[var(--foreground)]">{job.salary}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{formatSourceName(job.source)}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className="inline-flex items-center gap-1 text-[var(--foreground)] font-medium"
                          title={`Posted / discovered: ${exactTimestamp}`}
                        >
                          <Clock className="h-3 w-3 text-[var(--muted-foreground)]" />
                          {postedLabel}
                        </span>
                      </div>

                      {/* Plain-English reason why eligible OR why blocked */}
                      {!job.hardFilterPassed && job.hardFilterReasons.length > 0 ? (
                        <div className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400 pt-0.5">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>Hidden: {job.hardFilterReasons[0]}</span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400 pt-0.5">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            Verified genuine
                            {matchedSkills.length > 0
                              ? ` · Matches: ${matchedSkills.slice(0, 4).join(', ')}`
                              : ' · Fits your preferences'}
                          </span>
                        </div>
                      )}

                      {topProjects.length > 0 && job.hardFilterPassed && (
                        <div className="text-xs text-[var(--muted-foreground)] truncate">
                          Best projects to highlight:{' '}
                          <span className="text-[var(--foreground)]">
                            {topProjects.slice(0, 3).map((p) => p.title).join(', ')}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <div className="text-right min-w-[80px] mr-1">
                        <div className="text-sm font-bold font-mono tabular-nums">
                          {job.matchScore !== null ? `${Math.round(job.matchScore)}% fit` : 'Pending'}
                        </div>
                        <div
                          className={
                            job.status === 'eligible'
                              ? 'text-[11px] font-medium text-emerald-600 dark:text-emerald-400'
                              : job.status === 'review_queue'
                                ? 'text-[11px] font-medium text-amber-600 dark:text-amber-400'
                                : job.status === 'applied'
                                  ? 'text-[11px] font-medium text-[var(--accent)]'
                                  : 'text-[11px] text-[var(--muted-foreground)]'
                          }
                        >
                          {job.status === 'eligible'
                            ? 'Eligible'
                            : job.status === 'review_queue'
                              ? 'Needs Check'
                              : job.status === 'applied'
                                ? 'Applied'
                                : job.status === 'skipped'
                                  ? 'Filtered Out'
                                  : job.status}
                        </div>
                      </div>

                      {job.hardFilterPassed &&
                        (job.status === 'eligible' ||
                          job.status === 'review_queue' ||
                          job.status === 'applied') && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setCustomApplyJobId(job.id)}
                              aria-label={`Custom apply for ${job.title}`}
                            >
                              <Wand2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                              Custom Apply
                            </Button>
                            {onMessageFounder && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={outreachJobId === job.id}
                                onClick={async () => {
                                  setOutreachJobId(job.id);
                                  try {
                                    await onMessageFounder(job.id);
                                  } finally {
                                    setOutreachJobId(null);
                                  }
                                }}
                                aria-label={`Message founder at ${job.company}`}
                              >
                                {outreachJobId === job.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Send className="h-3.5 w-3.5" />
                                )}
                                Message Founder
                              </Button>
                            )}
                          </>
                        )}

                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSelectedJobId(job.id);
                          if (job.isNew) {
                            void ipcClient.invoke('jobs:markSeen', { ids: [job.id] }).then(() => loadAll());
                          }
                        }}
                      >
                        Why this fits
                      </Button>

                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleCheckFreshness(job.id)}
                        disabled={checkingJobId === job.id}
                        aria-label={`Check if ${job.title} is still open`}
                      >
                        {checkingJobId === job.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          'Still Open?'
                        )}
                      </Button>

                      {job.applyUrl.startsWith('http') && (
                        <a
                          href={job.applyUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline px-2 py-1"
                          aria-label={`Open job posting for ${job.title}`}
                        >
                          View Post
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <DiscoverySourcesModal
        open={sourcesOpen}
        initialTab={sourcesInitialTab}
        connectors={connectors}
        companies={companies}
        watchers={watchers}
        onClose={() => setSourcesOpen(false)}
        onRefreshAll={async () => {
          await loadAll();
          await onRefreshStats();
        }}
        onNotice={(msg) => setNotice(msg)}
      />

      <WhyMatchDrawer
        job={selectedJob}
        scoring={scoringJobId === selectedJob?.id}
        onClose={() => setSelectedJobId(null)}
        onRescore={handleScoreSingleJob}
        onChangeStatus={handleChangeStatus}
        onCustomApply={(jobId) => {
          setSelectedJobId(null);
          setCustomApplyJobId(jobId);
        }}
      />

      <CustomApplyModal
        job={customApplyJob}
        onClose={() => setCustomApplyJobId(null)}
        onApplied={async (message) => {
          setNotice(message);
          await loadAll();
          await onRefreshStats();
        }}
        onOpenFullTailor={(jobId) => onTailorJob(jobId)}
      />
    </div>
  );
}
