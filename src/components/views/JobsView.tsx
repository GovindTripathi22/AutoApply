import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe2,
  Loader2,
  MapPin,
  Play,
  Radio,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  ALL_COUNTRIES,
  POPULAR_REGION_OPTIONS,
  classifyQueueItemBucket,
  explainApplyFailure,
  formatRelativePostedTime,
  getCountrySearchLabel,
  isFailedOrErroredQueueItem,
  matchesCountryOrRegion,
  sanitizeExternalHref,
  type ApplyQueueItemRecord,
  type AutoApplyPreflightStatus,
  type AutonomousApplyStatus,
  type CareerWatcherTarget,
  type CompanyWatchTarget,
  type ConnectorStatusRecord,
  type DiscoveryProgressSnapshot,
  type GateCheckFixAction,
  type JobStatus,
  type NormalizedJobRecord,
  type PreRunGateResult,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { usePolling } from '@/lib/usePolling';
import { AutoApplyPreflightModal } from '@/components/AutoApplyPreflightModal';
import { AutoApplyProgressPanel } from '@/components/AutoApplyProgressPanel';
import { FailedApplicationsModal } from '@/components/FailedApplicationsModal';
import { LiveDiscoveryGraph } from '@/components/LiveDiscoveryGraph';
import { NeedsReviewModal } from '@/components/NeedsReviewModal';
import { PreRunGateModal } from '@/components/PreRunGateModal';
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
  onNavigateToSettings?: () => void;
  onToast?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

type JobFeedTab = 'eligible' | 'saved' | 'review_queue' | 'active' | 'skipped';

const SOURCE_LABELS: Record<string, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workable: 'Workable',
  smartrecruiters: 'SmartRecruiters',
  recruitee: 'Recruitee',
  remotive: 'Remotive',
  remoteok: 'RemoteOK',
  weworkremotely: 'We Work Remotely',
  hn_who_is_hiring: 'HN Hiring',
  arbeitnow: 'Arbeitnow',
  themuse: 'The Muse',
  adzuna: 'Adzuna',
  jooble: 'Jooble',
  linkedin_jobs: 'LinkedIn',
  naukri: 'Naukri',
  foundit: 'Foundit',
  instahyre: 'Instahyre',
  wellfound: 'Wellfound',
  career_watcher: 'Company Site',
  manual: 'Added Manually',
  email: 'Email Alert',
};

const DIRECT_ATS_SOURCES = new Set([
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'recruitee',
]);

function isDirectAtsJob(source: string, applyUrl: string): boolean {
  if (DIRECT_ATS_SOURCES.has(source)) return true;
  return /(boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com|\.recruitee\.com)/i.test(
    applyUrl || ''
  );
}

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
  onNavigateToSettings,
  onToast,
}: JobsViewProps) {
  const [jobs, setJobs] = useState<NormalizedJobRecord[]>([]);
  const [savedJobIds, setSavedJobIds] = useState<number[]>([]);
  const [connectors, setConnectors] = useState<ConnectorStatusRecord[]>([]);
  const [companies, setCompanies] = useState<CompanyWatchTarget[]>([]);
  const [watchers, setWatchers] = useState<CareerWatcherTarget[]>([]);
  const [appliedQueueItems, setAppliedQueueItems] = useState<ApplyQueueItemRecord[]>([]);
  const [needsReviewItems, setNeedsReviewItems] = useState<ApplyQueueItemRecord[]>([]);
  const [failedQueueItems, setFailedQueueItems] = useState<ApplyQueueItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [scoringJobId, setScoringJobId] = useState<number | null>(null);
  const [outreachJobId, setOutreachJobId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters: default directly to genuine jobs the user is eligible for
  const [activeTab, setActiveTab] = useState<JobFeedTab>('eligible');
  const [search, setSearch] = useState('');
  const [countryFilter, setCountryFilter] = useState('all');
  const [remoteFilter, setRemoteFilter] = useState('all');
  const [trackFilter, setTrackFilter] = useState<'all' | 'early' | 'ai' | 'fullstack' | 'backend'>('all');
  const [sortBy, setSortBy] = useState<'match' | 'newest' | 'company'>('match');
  const [minFit, setMinFit] = useState<number>(0);

  // Real-time live board search inputs
  const [liveRoleQuery, setLiveRoleQuery] = useState('');
  const [liveCountryCode, setLiveCountryCode] = useState('all');
  const [liveRemoteOnly, setLiveRemoteOnly] = useState(false);

  // Autonomous Auto-Apply & Live Discovery Progress state
  const [autoStatus, setAutoStatus] = useState<AutonomousApplyStatus | null>(null);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [discoveryProgress, setDiscoveryProgress] = useState<DiscoveryProgressSnapshot | null>(null);
  const [showDiscoveryGraph, setShowDiscoveryGraph] = useState(false);
  const [preflightModalOpen, setPreflightModalOpen] = useState(false);
  const [preflightStatus, setPreflightStatus] = useState<AutoApplyPreflightStatus | null>(null);
  const [preRunGateModalOpen, setPreRunGateModalOpen] = useState(false);
  const [preRunGateResult, setPreRunGateResult] = useState<PreRunGateResult | null>(null);
  const [recheckingGate, setRecheckingGate] = useState(false);
  const lastProcessedRef = useRef<number>(0);
  const lastDiscoveryInsertedRef = useRef<number>(0);

  // Drawers / Modals
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [sourcesInitialTab, setSourcesInitialTab] = useState<DiscoveryModalTab>('connectors');
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [customApplyJobId, setCustomApplyJobId] = useState<number | null>(null);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [failedModalOpen, setFailedModalOpen] = useState(false);
  const [failedFocusJobId, setFailedFocusJobId] = useState<number | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [jobsRes, savedRes, connRes, coRes, watchRes, autoRes, queueRes, progRes] =
        await Promise.all([
          ipcClient.invoke('jobs:list', { includeClosed: false, limit: 800 }),
          ipcClient.invoke('jobs:listSaved'),
          ipcClient.invoke('discovery:listConnectors'),
          ipcClient.invoke('companies:list'),
          ipcClient.invoke('watchers:list'),
          ipcClient.invoke('apply:getAutonomousStatus'),
          ipcClient.invoke('apply:listQueue', { limit: 100 }),
          ipcClient.invoke('discovery:getProgress'),
        ]);
      setJobs(jobsRes.jobs);
      setSavedJobIds(savedRes.jobIds);
      setConnectors(connRes.connectors);
      setCompanies(coRes.companies);
      setWatchers(watchRes.watchers);
      setAutoStatus(autoRes);
      setAppliedQueueItems(
        queueRes.items.filter((item) => classifyQueueItemBucket(item).uiBucket === 'applied')
      );
      setNeedsReviewItems(
        queueRes.items.filter((item) => {
          const classified = classifyQueueItemBucket(item);
          if (classified.uiBucket !== 'review') return false;
          if (item.status === 'cancelled' && !item.lastError && !item.humanPrompt) return false;
          return true;
        })
      );
      setFailedQueueItems(queueRes.items.filter(isFailedOrErroredQueueItem));
      if (progRes.running) {
        setDiscoveryProgress(progRes);
        setShowDiscoveryGraph(true);
        setSyncing(true);
      }
      lastProcessedRef.current = autoRes.processedCount;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Poll live discovery progress bar & stream newly discovered jobs into the list in real time
  usePolling({
    enabled: syncing,
    intervalMs: 900,
    immediate: true,
    onPoll: async () => {
      const snap = await ipcClient.invoke('discovery:getProgress');
      setDiscoveryProgress(snap);
      setShowDiscoveryGraph(true);
      if (snap.totalInserted > lastDiscoveryInsertedRef.current) {
        lastDiscoveryInsertedRef.current = snap.totalInserted;
        const freshJobs = await ipcClient.invoke('jobs:list', { includeClosed: false, limit: 800 });
        setJobs(freshJobs.jobs);
      }
    },
    onError: (err) => {
      console.warn('Discovery progress poll failed:', err);
    },
  });

  // Poll live status every 2s while Autonomous Auto-Apply is active
  usePolling({
    enabled: Boolean(autoStatus?.running),
    intervalMs: 2000,
    onPoll: async () => {
      const next = await ipcClient.invoke('apply:getAutonomousStatus');
      setAutoStatus(next);
      if (next.processedCount !== lastProcessedRef.current || !next.running) {
        lastProcessedRef.current = next.processedCount;
        await loadAll();
        await onRefreshStats();
      }
    },
    onError: (err) => {
      console.warn('Autonomous status poll failed:', err);
    },
  });

  const startAutonomousNow = async () => {
    setTogglingAuto(true);
    setNotice(null);
    try {
      const next = await ipcClient.invoke('apply:startAutonomous', {});
      setAutoStatus(next);
      if (next.preRunGate && !next.preRunGate.ready) {
        setPreRunGateResult(next.preRunGate);
        setPreRunGateModalOpen(true);
        return;
      }
      if (!next.running && next.lastMessage) {
        setNotice(next.lastMessage);
      } else {
        onToast?.(`Auto-Apply started across ${next.totalEligible} eligible job(s).`, 'success');
      }
      await loadAll();
      await onRefreshStats();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleToggleAutoApply = async () => {
    setTogglingAuto(true);
    setNotice(null);
    try {
      if (autoStatus?.running) {
        const next = await ipcClient.invoke('apply:stopAutonomous');
        setAutoStatus(next);
        setNotice(next.lastMessage || 'Auto-Apply stopped.');
        await loadAll();
        await onRefreshStats();
      } else {
        // AA-001: Run pre-run readiness gate before touching the apply queue
        const gate = await ipcClient.invoke('apply:runPreRunGate', { forceRefresh: false });
        setPreRunGateResult(gate);
        if (!gate.ready) {
          setPreRunGateModalOpen(true);
          return;
        }
        await startAutonomousNow();
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleGateFixAction = (action: GateCheckFixAction) => {
    if (action.kind === 'install_chromium') {
      onToast?.('Copied "npx playwright install chromium" — run it in your terminal, then click Re-check.', 'info');
      return;
    }
    setPreRunGateModalOpen(false);
    if (action.kind === 'open_profile') {
      if (action.target === 'preflight') {
        void handleOpenPreflightEditor();
      } else if (onNavigateToProfile) {
        onNavigateToProfile();
      } else {
        void handleOpenPreflightEditor();
      }
      return;
    }
    if (action.kind === 'open_settings') {
      onNavigateToSettings?.();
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

  const handleOpenPreflightEditor = async () => {
    try {
      const preflight = await ipcClient.invoke('apply:getPreflightStatus');
      setPreflightStatus(preflight);
      setPreflightModalOpen(true);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not load auto-apply details.', 'error');
    }
  };

  const handleLiveSearch = async () => {
    setSyncing(true);
    setShowDiscoveryGraph(true);
    setNotice(null);
    lastDiscoveryInsertedRef.current = 0;
    const roleTerms = liveRoleQuery.trim();
    const locationTerms = getCountrySearchLabel(liveCountryCode);
    try {
      const summary = await ipcClient.invoke('discovery:syncNow', {
        keywords: roleTerms || undefined,
        location: locationTerms,
        remoteOnly: liveRemoteOnly,
        forceFresh: true,
      });
      await ipcClient.invoke('matching:rescoreAll', { onlyStaleOrUnscored: false });
      const finalProgress = await ipcClient.invoke('discovery:getProgress');
      setDiscoveryProgress(finalProgress);
      await loadAll();
      await onRefreshStats();

      // Sync the local filter controls with explicit live search terms so matching roles surface right away
      if (roleTerms) {
        setSearch(roleTerms);
      }
      if (liveCountryCode !== 'all') {
        setCountryFilter(liveCountryCode);
      }
      if (liveRemoteOnly) {
        setRemoteFilter('remote');
      }

      const queryParts = [
        roleTerms ? `"${roleTerms}"` : null,
        locationTerms || null,
        liveRemoteOnly ? 'Remote only' : null,
      ].filter(Boolean);
      const queryLabel = queryParts.length > 0 ? ` for ${queryParts.join(' · ')}` : '';
      setNotice(
        `Searched ${summary.connectorsRun.length} live boards${queryLabel}: found ${summary.fetchedCount} live openings, added ${summary.insertedCount} new.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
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

  const handleChangeStatus = async (jobId: number, status: JobStatus) => {
    await ipcClient.invoke('jobs:setStatus', { jobId, status });
    await loadAll();
    await onRefreshStats();
  };

  const handleToggleSaveJob = async (job: NormalizedJobRecord) => {
    try {
      const res = await ipcClient.invoke('jobs:toggleSaved', { jobId: job.id });
      setSavedJobIds(res.savedJobIds);
      onToast?.(
        res.saved ? `Saved "${job.title}" for later.` : `Removed "${job.title}" from Saved.`,
        'success'
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Could not update bookmark.', 'error');
    }
  };

  const savedSet = useMemo(() => new Set(savedJobIds), [savedJobIds]);

  const counts = useMemo(() => {
    let eligible = 0;
    let saved = 0;
    let review = 0;
    let active = 0;
    let skipped = 0;
    for (const j of jobs) {
      if (j.status === 'closed') continue;
      if (savedSet.has(j.id)) saved++;
      if (j.status === 'skipped' || !j.hardFilterPassed) {
        skipped++;
      } else {
        active++;
        if (j.status === 'eligible') eligible++;
        else if (j.status === 'review_queue') review++;
      }
    }
    return { eligible, saved, review, active, skipped };
  }, [jobs, savedSet]);

  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = jobs.filter((job) => {
      if (activeTab === 'eligible' && (job.status !== 'eligible' || !job.hardFilterPassed)) {
        return false;
      }
      if (activeTab === 'saved' && !savedSet.has(job.id)) {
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

      if (remoteFilter !== 'all' && job.remoteType !== remoteFilter) return false;
      if (
        countryFilter !== 'all' &&
        !matchesCountryOrRegion(job.location, job.remoteFlag, countryFilter)
      ) {
        return false;
      }
      if (minFit > 0 && (job.matchScore ?? 0) < minFit) return false;

      if (trackFilter !== 'all') {
        const hayTrack = `${job.title} ${job.description} ${(job.matchResult?.matchedSkills ?? []).join(' ')}`.toLowerCase();
        if (
          trackFilter === 'early' &&
          !/\b(intern|internship|early\s+career|entry|junior|new\s*grad|fellows?\s+program|engineer\s+i\b)\b/i.test(
            job.title
          )
        ) {
          return false;
        }
        if (
          trackFilter === 'ai' &&
          !/\b(ai|llm|agent|rag|machine\s+learning|ml|generative|deep\s+learning|nlp)\b/i.test(hayTrack)
        ) {
          return false;
        }
        if (
          trackFilter === 'fullstack' &&
          !/\b(full[-\s]?stack|frontend|front[-\s]?end|react|next\.?js|typescript|web)\b/i.test(hayTrack)
        ) {
          return false;
        }
        if (
          trackFilter === 'backend' &&
          !/\b(backend|back[-\s]?end|api|python|node\.?js|sql|distributed|infrastructure)\b/i.test(hayTrack)
        ) {
          return false;
        }
      }

      if (q) {
        const hay = `${job.title} ${job.company} ${job.location} ${job.description} ${(job.matchResult?.matchedSkills ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortBy === 'newest') {
      sorted.sort((a, b) => {
        const ta = Date.parse(a.postedAt ?? a.discoveredAt) || 0;
        const tb = Date.parse(b.postedAt ?? b.discoveredAt) || 0;
        return tb - ta;
      });
    } else if (sortBy === 'company') {
      sorted.sort((a, b) => a.company.localeCompare(b.company));
    } else {
      sorted.sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
    }
    return sorted;
  }, [jobs, activeTab, countryFilter, remoteFilter, trackFilter, minFit, sortBy, search, savedSet]);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) ?? null,
    [jobs, selectedJobId]
  );

  const customApplyJob = useMemo(
    () => jobs.find((j) => j.id === customApplyJobId) ?? null,
    [jobs, customApplyJobId]
  );

  const totalAppliedCount = useMemo(() => {
    const ids = new Set<number>();
    for (const q of appliedQueueItems) ids.add(q.jobId);
    for (const j of jobs) {
      if (j.status === 'applied') ids.add(j.id);
    }
    return Math.max(ids.size, autoStatus?.appliedCount ?? 0);
  }, [appliedQueueItems, jobs, autoStatus]);

  const totalNeedsReview = Math.max(
    needsReviewItems.length,
    autoStatus?.needsAttentionCount ?? 0
  );

  const uniqueFailedJobCount = useMemo(() => {
    const ids = new Set<number>();
    for (const q of failedQueueItems) ids.add(q.jobId);
    for (const r of autoStatus?.recentResults ?? []) {
      if (r.outcome !== 'failed') continue;
      const explained = explainApplyFailure(r.message || '', {
        company: r.company,
        title: r.title,
        status: 'failed',
      });
      if (explained.uiBucket === 'blocked') {
        ids.add(r.jobId);
      }
    }
    return ids.size;
  }, [failedQueueItems, autoStatus]);

  const openFailedModal = useCallback((jobId?: number) => {
    setFailedFocusJobId(jobId ?? null);
    setFailedModalOpen(true);
  }, []);

  const tabs: Array<{ id: JobFeedTab; label: string; count?: number }> = [
    { id: 'eligible', label: 'Eligible for You', count: counts.eligible },
    { id: 'saved', label: 'Saved', count: counts.saved },
    { id: 'review_queue', label: 'Close Matches', count: counts.review },
    { id: 'active', label: 'All', count: counts.active },
    { id: 'skipped', label: 'Filtered Out', count: counts.skipped },
  ];

  return (
    <div className="space-y-5">
      {/* Clean Minimal Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Eligible Jobs</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-0.5">
            Real-time openings from Direct ATS boards &amp; remote startup feeds, matched to your Universal Resume.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            className="whitespace-nowrap shrink-0"
            onClick={() => {
              setSourcesInitialTab('connectors');
              setSourcesOpen(true);
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Sources &amp; Add
          </Button>
        </div>
      </div>

      {/* Real-Time Live Job Search Bar */}
      <form
        data-testid="live-job-search-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (!syncing) void handleLiveSearch();
        }}
        className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 flex flex-col lg:flex-row lg:items-center gap-2.5"
      >
        <div className="relative flex-1 min-w-0">
          <Search className="h-4 w-4 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            data-testid="live-search-role-input"
            value={liveRoleQuery}
            onChange={(e) => setLiveRoleQuery(e.target.value)}
            placeholder="Role or skills (e.g. Full-Stack, React, Python, AI Engineer)"
            className="pl-9 h-9 text-sm bg-[var(--background)]"
            aria-label="Live search role or skills"
          />
        </div>
        <div className="relative lg:w-60 shrink-0">
          <MapPin className="h-4 w-4 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
          <Select
            data-testid="live-search-country-select"
            value={liveCountryCode}
            onChange={(e) => {
              const next = e.target.value;
              setLiveCountryCode(next);
              setCountryFilter(next);
            }}
            aria-label="Live search country or region"
            className="pl-9 h-9 text-xs bg-[var(--background)] w-full"
          >
            <option value="all">All Countries &amp; Regions</option>
            <optgroup label="Popular Regions">
              {POPULAR_REGION_OPTIONS.map((region) => (
                <option key={`live-pop-${region.code}`} value={region.code}>
                  {region.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="All Countries (A–Z)">
              {ALL_COUNTRIES.map((country) => (
                <option key={`live-all-${country.code}`} value={country.code}>
                  {country.name}
                </option>
              ))}
            </optgroup>
          </Select>
        </div>
        <button
          type="button"
          data-testid="live-search-remote-toggle"
          aria-pressed={liveRemoteOnly}
          onClick={() => setLiveRemoteOnly((prev) => !prev)}
          className={cn(
            'h-9 px-3 rounded-md border text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0',
            liveRemoteOnly
              ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--foreground)] font-semibold'
              : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
          )}
        >
          <Globe2 className="h-3.5 w-3.5" />
          Remote only
        </button>
        <Button
          type="submit"
          variant="accent"
          size="default"
          data-testid="live-search-submit-btn"
          disabled={syncing}
          className="h-9 whitespace-nowrap shrink-0"
        >
          {syncing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          {syncing ? 'Searching Live Boards...' : 'Search Live Jobs'}
        </Button>
      </form>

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

      {/* Animated Live Job Search Progress Bar & Source Bar Graph */}
      <AnimatePresence>
        {showDiscoveryGraph && discoveryProgress && (
          <LiveDiscoveryGraph
            progress={discoveryProgress}
            onDismiss={() => setShowDiscoveryGraph(false)}
          />
        )}
      </AnimatePresence>

      {/* Master Autonomous Auto-Apply Bar (Single Primary CTA Above All Jobs) */}
      <Card
        data-testid="autonomous-apply-bar"
        className={cn(
          'overflow-hidden transition-shadow aa-hero-surface',
          autoStatus?.running && 'google-ai-glow'
        )}
      >
        {autoStatus?.running && <div className="h-1 w-full google-aurora-bar" />}
        <CardContent className="p-5 space-y-3">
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
                    ? 'Auto-Apply Running One by One'
                    : 'Auto-Apply to All Live Eligible Jobs'}
                </h2>
                <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)]">
                  · {counts.eligible} live ready
                </span>
              </div>

              <p className="text-xs text-[var(--muted-foreground)] leading-relaxed tabular-nums">
                {autoStatus?.running
                  ? autoStatus.currentStep === 'cooling_down'
                    ? `Rate limit reached — cooling down for ${autoStatus.cooldownSecondsRemaining ?? 1}s before resuming automatically.`
                    : autoStatus.currentJobTitle
                      ? `${autoStatus.currentStep === 'tailoring' ? 'Creating 90+ ATS resume for' : 'Applying to'} ${autoStatus.currentJobTitle}${autoStatus.currentCompany ? ` at ${autoStatus.currentCompany}` : ''} (${Math.min(autoStatus.processedCount + 1, Math.max(1, autoStatus.totalEligible))} of ${autoStatus.totalEligible})`
                      : autoStatus.lastMessage
                  : 'Builds a custom 90+ ATS resume per job, prioritizes Direct ATS boards first, auto-waits on rate limits, and skips login-walled sites cleanly.'}
              </p>

              {/* AA-002: Three-bucket status counters (Applied / Needs you / Failed) */}
              <div
                data-testid="apply-three-bucket-counters"
                className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs"
              >
                <span
                  data-testid="bucket-counter-applied"
                  className="inline-flex items-center gap-1.5 text-[var(--muted-foreground)]"
                >
                  <span className="font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {totalAppliedCount}
                  </span>
                  <span>Applied</span>
                </span>
                <button
                  type="button"
                  data-testid="bucket-counter-needs-you"
                  onClick={() => {
                    if (totalNeedsReview > 0) setReviewModalOpen(true);
                  }}
                  className={cn(
                    'inline-flex items-center gap-1.5 text-[var(--muted-foreground)]',
                    totalNeedsReview > 0 && 'hover:text-[var(--foreground)] cursor-pointer'
                  )}
                >
                  <span className="font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                    {totalNeedsReview}
                  </span>
                  <span>Needs you</span>
                </button>
                <button
                  type="button"
                  data-testid="bucket-counter-failed"
                  onClick={() => {
                    if (uniqueFailedJobCount > 0) openFailedModal();
                  }}
                  className={cn(
                    'inline-flex items-center gap-1.5 text-[var(--muted-foreground)]',
                    uniqueFailedJobCount > 0 && 'hover:text-[var(--foreground)] cursor-pointer'
                  )}
                >
                  <span className="font-mono font-semibold tabular-nums text-red-600 dark:text-red-400">
                    {uniqueFailedJobCount}
                  </span>
                  <span>Failed</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!autoStatus?.running && (
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="edit-auto-apply-details"
                  onClick={() => void handleOpenPreflightEditor()}
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                  Apply Details
                </Button>
              )}

              {uniqueFailedJobCount > 0 && (
                <Button
                  variant="outline"
                  size="default"
                  data-testid="failed-reasons-trigger"
                  onClick={() => openFailedModal()}
                  className="border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10 whitespace-nowrap shrink-0"
                >
                  <AlertCircle className="h-4 w-4 text-red-500" />
                  {uniqueFailedJobCount} Failed — Why?
                </Button>
              )}

              {totalNeedsReview > 0 && (
                <Button
                  variant="outline"
                  size="default"
                  data-testid="needs-review-trigger"
                  onClick={() => setReviewModalOpen(true)}
                  className="border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 whitespace-nowrap shrink-0"
                >
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                  {totalNeedsReview} Needs Review
                  <ExternalLink className="h-3.5 w-3.5" />
                </Button>
              )}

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

          {autoStatus && (
            <AutoApplyProgressPanel
              status={autoStatus}
              totalNeedsReview={totalNeedsReview}
              totalFailedCount={uniqueFailedJobCount}
              onOpenNeedsReview={() => setReviewModalOpen(true)}
              onOpenFailedReasons={(jobId) => openFailedModal(jobId)}
              onOpenResumeStudio={(jobId) => onTailorJob(jobId)}
            />
          )}
        </CardContent>
      </Card>

      {/* Clean Eligibility Tabs + Search & Sort Controls */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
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
                  'px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5',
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

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56 sm:w-64">
              <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search role, company, skill..."
                className="pl-8 h-9 text-xs"
                aria-label="Search jobs"
              />
            </div>
            <Select
              data-testid="country-region-filter"
              value={countryFilter}
              onChange={(e) => {
                const next = e.target.value;
                setCountryFilter(next);
                setLiveCountryCode(next);
              }}
              aria-label="Filter by country or region"
              className="w-44 h-9 text-xs"
            >
              <option value="all">All Countries</option>
              <optgroup label="Popular Regions">
                {POPULAR_REGION_OPTIONS.map((region) => (
                  <option key={`filter-pop-${region.code}`} value={region.code}>
                    {region.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="All Countries (A–Z)">
                {ALL_COUNTRIES.map((country) => (
                  <option key={`filter-all-${country.code}`} value={country.code}>
                    {country.name}
                  </option>
                ))}
              </optgroup>
            </Select>
            <Select
              value={remoteFilter}
              onChange={(e) => setRemoteFilter(e.target.value)}
              aria-label="Filter by work mode"
              className="w-28 h-9 text-xs"
            >
              <option value="all">Any Mode</option>
              <option value="remote">Remote</option>
              <option value="hybrid">Hybrid</option>
              <option value="onsite">On-site</option>
            </Select>
            <Select
              value={String(minFit)}
              onChange={(e) => setMinFit(Number(e.target.value))}
              aria-label="Minimum match score"
              className="w-24 h-9 text-xs"
            >
              <option value="0">Any Fit</option>
              <option value="75">75%+ Fit</option>
              <option value="85">85%+ Fit</option>
            </Select>
            <Select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'match' | 'newest' | 'company')}
              aria-label="Sort jobs"
              className="w-32 h-9 text-xs"
            >
              <option value="match">Best Match</option>
              <option value="newest">Newest Posted</option>
              <option value="company">Company A–Z</option>
            </Select>
          </div>
        </div>
      </div>

      {/* Smart Track Quick Filters */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Role track filter">
        {(
          [
            { id: 'all', label: 'All Tracks' },
            { id: 'early', label: 'Intern & Early Career' },
            { id: 'ai', label: 'AI & LLM' },
            { id: 'fullstack', label: 'Full-Stack & Web' },
            { id: 'backend', label: 'Backend & APIs' },
          ] as const
        ).map((track) => (
          <button
            key={track.id}
            type="button"
            onClick={() => setTrackFilter(track.id)}
            className={cn(
              'px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer',
              trackFilter === track.id
                ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--foreground)] font-semibold'
                : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            )}
          >
            {track.label}
          </button>
        ))}
        {(trackFilter !== 'all' ||
          countryFilter !== 'all' ||
          remoteFilter !== 'all' ||
          minFit > 0 ||
          search.trim()) && (
          <button
            type="button"
            onClick={() => {
              setTrackFilter('all');
              setCountryFilter('all');
              setLiveCountryCode('all');
              setRemoteFilter('all');
              setMinFit(0);
              setSearch('');
            }}
            className="px-2 py-1 text-xs text-[var(--accent)] hover:underline cursor-pointer"
          >
            Reset filters
          </button>
        )}
      </div>

      {/* Clean Job List */}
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
                  ? 'No eligible jobs match your current filters'
                  : 'No jobs in this view'}
              </div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto leading-relaxed">
                Use the Search Live Jobs bar above to fetch fresh roles in real time or adjust your filters.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {activeTab === 'eligible' && (counts.active > 0 || counts.skipped > 0) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setActiveTab(counts.active > 0 ? 'active' : 'skipped')}
                  >
                    {counts.active > 0
                      ? `View ${counts.active} Close Matches`
                      : `View ${counts.skipped} Discovered Jobs`}
                  </Button>
                )}
                {onNavigateToProfile && (
                  <Button variant="outline" size="sm" onClick={onNavigateToProfile}>
                    Edit Preferences
                  </Button>
                )}
                <Button variant="accent" size="sm" onClick={() => void handleLiveSearch()} disabled={syncing}>
                  Search Live Jobs
                </Button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {filteredJobs.map((job) => {
                const matchedSkills = job.matchResult?.matchedSkills ?? [];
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
                        {sanitizeExternalHref(job.applyUrl) ? (
                          <a
                            href={sanitizeExternalHref(job.applyUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-base font-semibold text-[var(--foreground)] hover:text-[var(--accent)] hover:underline inline-flex items-center gap-1.5"
                          >
                            {job.title}
                            <ExternalLink className="h-3.5 w-3.5 text-[var(--muted-foreground)] shrink-0" />
                          </a>
                        ) : (
                          <h3 className="text-base font-semibold text-[var(--foreground)]">
                            {job.title}
                          </h3>
                        )}
                        <span className="text-sm text-[var(--muted-foreground)]">
                          at <span className="font-medium text-[var(--foreground)]">{job.company}</span>
                        </span>
                        {isActiveAutoJob && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                            <span className="google-live-pulse h-2 w-2 rounded-full bg-[var(--accent)] text-[var(--accent)]" />
                            Auto-applying...
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
                        <span>{job.location}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">
                          {job.remoteType === 'unknown' ? 'Flexible' : job.remoteType}
                        </span>
                        {job.salary && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[var(--foreground)]">{job.salary}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 font-medium',
                            isDirectAtsJob(job.source, job.applyUrl)
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-[var(--foreground)]'
                          )}
                        >
                          <Radio className="h-3 w-3" />
                          {isDirectAtsJob(job.source, job.applyUrl)
                            ? `Direct ATS · ${formatSourceName(job.source)}`
                            : `Live · ${formatSourceName(job.source)}`}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className="inline-flex items-center gap-1 text-[var(--foreground)] font-medium tabular-nums"
                          title={`Posted: ${exactTimestamp}`}
                        >
                          <Clock className="h-3 w-3 text-[var(--muted-foreground)]" />
                          {postedLabel}
                        </span>
                      </div>

                      {!job.hardFilterPassed && job.hardFilterReasons.length > 0 ? (
                        <div className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>Hidden: {job.hardFilterReasons[0]}</span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {matchedSkills.length > 0
                              ? `Matches ${matchedSkills.slice(0, 4).join(', ')}`
                              : 'Verified genuine match'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <div className="text-right min-w-[68px] mr-1">
                        <div
                          className={cn(
                            'text-sm font-bold font-mono tabular-nums',
                            (job.matchScore ?? 0) >= 85
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : (job.matchScore ?? 0) >= 75
                                ? 'text-[var(--accent)]'
                                : 'text-[var(--foreground)]'
                          )}
                        >
                          {job.matchScore !== null ? `${Math.round(job.matchScore)}%` : '—'}
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {job.status === 'applied' ? 'Applied' : 'Match'}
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
                                variant="ghost"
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
                                aria-label={`Mail founder or HR at ${job.company}`}
                              >
                                {outreachJobId === job.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Send className="h-3.5 w-3.5" />
                                )}
                                Mail Founder/HR
                              </Button>
                            )}
                          </>
                        )}

                      <Button
                        variant="ghost"
                        size="icon"
                        data-testid={`bookmark-job-${job.id}`}
                        onClick={() => void handleToggleSaveJob(job)}
                        aria-label={
                          savedSet.has(job.id)
                            ? `Remove ${job.title} from saved jobs`
                            : `Save ${job.title} for later`
                        }
                        title={savedSet.has(job.id) ? 'Saved' : 'Save for later'}
                        className={cn(
                          'h-8 w-8',
                          savedSet.has(job.id) && 'text-[var(--accent)]'
                        )}
                      >
                        <Bookmark
                          className={cn('h-4 w-4', savedSet.has(job.id) && 'fill-current')}
                        />
                      </Button>

                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSelectedJobId(job.id);
                          if (job.isNew) {
                            void ipcClient
                              .invoke('jobs:markSeen', { ids: [job.id] })
                              .then(() => loadAll());
                          }
                        }}
                      >
                        Details
                      </Button>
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

      <NeedsReviewModal
        open={reviewModalOpen}
        onClose={() => setReviewModalOpen(false)}
        onUpdated={async () => {
          await loadAll();
          await onRefreshStats();
        }}
      />

      <FailedApplicationsModal
        open={failedModalOpen}
        focusJobId={failedFocusJobId}
        recentFailedResults={autoStatus?.recentResults ?? []}
        onClose={() => {
          setFailedModalOpen(false);
          setFailedFocusJobId(null);
        }}
        onUpdated={async () => {
          await loadAll();
          await onRefreshStats();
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
    </div>
  );
}
