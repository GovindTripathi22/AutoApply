import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCheck,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type {
  CareerWatcherTarget,
  CompanyWatchTarget,
  ConnectorStatusRecord,
  JobStatus,
  NormalizedJobRecord,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { DiscoverySourcesModal } from './jobs/DiscoverySourcesModal';
import { WhyMatchDrawer } from './jobs/WhyMatchDrawer';

interface JobsViewProps {
  onRefreshStats: () => Promise<void>;
  onTailorJob: (jobId: number) => void;
}

export function JobsView({ onRefreshStats, onTailorJob }: JobsViewProps) {
  const [jobs, setJobs] = useState<NormalizedJobRecord[]>([]);
  const [connectors, setConnectors] = useState<ConnectorStatusRecord[]>([]);
  const [companies, setCompanies] = useState<CompanyWatchTarget[]>([]);
  const [watchers, setWatchers] = useState<CareerWatcherTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [rescoring, setRescoring] = useState(false);
  const [scoringJobId, setScoringJobId] = useState<number | null>(null);
  const [checkingJobId, setCheckingJobId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [remoteFilter, setRemoteFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [minScore, setMinScore] = useState('0');
  const [newOnly, setNewOnly] = useState(false);

  // Drawers / Modals
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [jobsRes, connRes, coRes, watchRes] = await Promise.all([
        ipcClient.invoke('jobs:list', { includeClosed: statusFilter === 'closed', limit: 250 }),
        ipcClient.invoke('discovery:listConnectors'),
        ipcClient.invoke('companies:list'),
        ipcClient.invoke('watchers:list'),
      ]);
      setJobs(jobsRes.jobs);
      setConnectors(connRes.connectors);
      setCompanies(coRes.companies);
      setWatchers(watchRes.watchers);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSyncAll = async () => {
    setSyncing(true);
    setNotice(null);
    try {
      const summary = await ipcClient.invoke('discovery:syncNow', {});
      await loadAll();
      await onRefreshStats();
      setNotice(
        `Sync complete across ${summary.connectorsRun.length} sources: fetched ${summary.fetchedCount}, added ${summary.insertedCount} new, deduped ${summary.dedupedCount}, hard-filtered ${summary.hardFilteredCount}.`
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
        `Scored ${res.scoredCount} jobs: ${res.eligibleCount} eligible, ${res.reviewQueueCount} in Review Queue, ${res.skippedCount} skipped.`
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

  const handleMarkAllSeen = async () => {
    await ipcClient.invoke('jobs:markSeen', { markAll: true });
    await loadAll();
    await onRefreshStats();
  };

  const availableSources = useMemo(() => {
    const set = new Set(jobs.map((j) => j.source));
    return Array.from(set).sort();
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const min = Number(minScore) || 0;
    const q = search.trim().toLowerCase();
    return jobs.filter((job) => {
      if (statusFilter !== 'all' && job.status !== statusFilter) return false;
      if (remoteFilter !== 'all' && job.remoteType !== remoteFilter) return false;
      if (sourceFilter !== 'all' && job.source !== sourceFilter) return false;
      if (newOnly && !job.isNew) return false;
      if (min > 0 && (job.matchScore ?? 0) < min) return false;
      if (q) {
        const hay = `${job.title} ${job.company} ${job.location} ${job.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [jobs, statusFilter, remoteFilter, sourceFilter, newOnly, minScore, search]);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) ?? null,
    [jobs, selectedJobId]
  );

  const newCount = jobs.filter((j) => j.isNew && j.status !== 'closed').length;
  const eligibleCount = jobs.filter((j) => j.status === 'eligible').length;
  const reviewCount = jobs.filter((j) => j.status === 'review_queue').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Jobs Discovery</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Normalized multi-source job feed with cross-source deduplication, hard-filtering, and
            0–100 match scoring.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={() => setSourcesOpen(true)}>
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Sources &amp; Watchers
          </Button>
          <Button variant="outline" size="sm" onClick={handleRescoreAll} disabled={rescoring}>
            {rescoring ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Re-score All
          </Button>
          <Button variant="accent" size="sm" onClick={handleSyncAll} disabled={syncing}>
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Sync Discovery
          </Button>
        </div>
      </div>

      {notice && (
        <div className="rounded-md border border-[var(--border)] bg-[var(--secondary)]/60 px-4 py-2.5 text-xs flex items-center justify-between gap-3">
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

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-[var(--muted-foreground)]">Active Jobs</div>
            <div className="text-2xl font-bold font-mono tabular-nums mt-1">{jobs.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-end justify-between gap-2">
            <div>
              <div className="text-xs text-[var(--muted-foreground)]">New Unseen</div>
              <div className="text-2xl font-bold font-mono tabular-nums mt-1">{newCount}</div>
            </div>
            {newCount > 0 && (
              <Button variant="ghost" size="sm" onClick={handleMarkAllSeen}>
                <CheckCheck className="h-3.5 w-3.5" />
                Mark Seen
              </Button>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-[var(--muted-foreground)]">Eligible Matches</div>
            <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-emerald-600 dark:text-emerald-400">
              {eligibleCount}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-[var(--muted-foreground)]">In Review Queue</div>
            <div className="text-2xl font-bold font-mono tabular-nums mt-1 text-amber-600 dark:text-amber-400">
              {reviewCount}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="lg:col-span-2 relative">
              <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, company, stack..."
                className="pl-8"
                aria-label="Filter jobs by keyword"
              />
            </div>
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              <option value="all">All Active Statuses</option>
              <option value="eligible">Eligible</option>
              <option value="review_queue">Review Queue</option>
              <option value="discovered">Discovered</option>
              <option value="skipped">Skipped</option>
              <option value="closed">Closed</option>
            </Select>
            <Select
              value={remoteFilter}
              onChange={(e) => setRemoteFilter(e.target.value)}
              aria-label="Filter by remote mode"
            >
              <option value="all">All Work Modes</option>
              <option value="remote">Remote</option>
              <option value="hybrid">Hybrid</option>
              <option value="onsite">Onsite</option>
            </Select>
            <Select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              aria-label="Filter by source"
            >
              <option value="all">All Sources</option>
              {availableSources.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </Select>
            <div className="flex items-center gap-2">
              <Select
                value={minScore}
                onChange={(e) => setMinScore(e.target.value)}
                aria-label="Filter by minimum match score"
              >
                <option value="0">Any Score</option>
                <option value="50">Score 50+</option>
                <option value="60">Score 60+</option>
                <option value="70">Score 70+</option>
                <option value="80">Score 80+</option>
              </Select>
              <Button
                variant={newOnly ? 'accent' : 'outline'}
                size="sm"
                onClick={() => setNewOnly((prev) => !prev)}
                aria-pressed={newOnly}
              >
                NEW
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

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
              <div className="text-sm font-medium">No discovered jobs match your filters</div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
                Configure company ATS boards or career watchers, ingest job alerts, or run
                Discovery Sync to pull roles from free aggregators.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <Button variant="outline" size="sm" onClick={() => setSourcesOpen(true)}>
                  Configure Sources &amp; Watchers
                </Button>
                <Button variant="accent" size="sm" onClick={handleSyncAll} disabled={syncing}>
                  Sync Discovery
                </Button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {filteredJobs.map((job) => (
                <div
                  key={job.id}
                  className="p-4 sm:px-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-[var(--secondary)]/30 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {job.isNew && (
                        <span className="text-[11px] font-bold tracking-wide text-blue-600 dark:text-blue-400">
                          NEW
                        </span>
                      )}
                      <h3 className="text-sm font-semibold text-[var(--foreground)]">
                        {job.title}
                      </h3>
                      <span className="text-xs text-[var(--muted-foreground)]">
                        at <span className="font-medium text-[var(--foreground)]">{job.company}</span>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
                      <span>{job.location}</span>
                      <span aria-hidden="true">·</span>
                      <span>{job.remoteType}</span>
                      {job.salary && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[var(--foreground)]">{job.salary}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{job.source}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{job.applyMethod}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {new Date(job.discoveredAt).toLocaleDateString()}
                      </span>
                    </div>

                    {!job.hardFilterPassed && job.hardFilterReasons.length > 0 && (
                      <div className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400 pt-0.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>Hard filter: {job.hardFilterReasons[0]}</span>
                      </div>
                    )}

                    {job.matchResult && job.matchResult.selectedProjects.length > 0 && (
                      <div className="text-xs text-[var(--muted-foreground)] truncate">
                        Matched Projects:{' '}
                        <span className="text-[var(--foreground)]">
                          {job.matchResult.selectedProjects.map((p) => p.title).join(' · ')}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div className="text-right min-w-[92px]">
                      <div className="text-sm font-bold font-mono tabular-nums">
                        {job.matchScore !== null ? `${Math.round(job.matchScore)} / 100` : 'Unscored'}
                      </div>
                      <div
                        className={
                          job.status === 'eligible'
                            ? 'text-[11px] font-medium text-emerald-600 dark:text-emerald-400'
                            : job.status === 'review_queue'
                              ? 'text-[11px] font-medium text-amber-600 dark:text-amber-400'
                              : job.status === 'closed'
                                ? 'text-[11px] font-medium text-red-600 dark:text-red-400'
                                : 'text-[11px] text-[var(--muted-foreground)]'
                        }
                      >
                        {job.status.replace('_', ' ')}
                      </div>
                    </div>

                    {(job.status === 'eligible' ||
                      job.status === 'review_queue' ||
                      job.status === 'applied') && (
                      <Button
                        variant="accent"
                        size="sm"
                        onClick={() => onTailorJob(job.id)}
                        aria-label={`Tailor docs for ${job.title}`}
                      >
                        Tailor Docs
                      </Button>
                    )}

                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSelectedJobId(job.id);
                        if (job.isNew) {
                          void ipcClient.invoke('jobs:markSeen', { ids: [job.id] }).then(() => loadAll());
                        }
                      }}
                    >
                      Why this match?
                    </Button>

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleCheckFreshness(job.id)}
                      disabled={checkingJobId === job.id}
                      aria-label={`Check freshness for ${job.title}`}
                    >
                      {checkingJobId === job.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        'Check Open'
                      )}
                    </Button>

                    {job.applyUrl.startsWith('http') && (
                      <a
                        href={job.applyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline px-2 py-1"
                        aria-label={`Open posting for ${job.title}`}
                      >
                        Apply URL
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <DiscoverySourcesModal
        open={sourcesOpen}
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
        onTailorJob={(jobId) => {
          setSelectedJobId(null);
          onTailorJob(jobId);
        }}
      />
    </div>
  );
}
