import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  Keyboard,
  Loader2,
  PencilLine,
  RefreshCw,
  Save,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  JobStatus,
  ReviewQueuePackageItem,
  TailoredResumeContent,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { WhyMatchDrawer } from './jobs/WhyMatchDrawer';
import { cn } from '@/lib/utils';

interface ReviewQueueViewProps {
  settings: AppSettings;
  onRefreshStats: () => Promise<void>;
  onNavigateToJobs: () => void;
  onTailorJob?: (jobId: number) => void;
}

type RightTab = 'resume' | 'cover_letter' | 'ats' | 'edit';

const REVIEW_KIND_LABEL: Record<ReviewQueuePackageItem['reviewKind'], string> = {
  borderline_match: 'Borderline Match',
  document_review: 'Document / ATS Review',
  apply_approval: 'Pre-Submit Review',
};

export function ReviewQueueView({
  settings,
  onRefreshStats,
  onNavigateToJobs,
  onTailorJob,
}: ReviewQueueViewProps) {
  const [packages, setPackages] = useState<ReviewQueuePackageItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>('resume');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<'approve' | 'skip' | 'save' | 'generate' | null>(null);
  const [scoringId, setScoringId] = useState<number | null>(null);
  const [drawerJobId, setDrawerJobId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Inline edit state
  const [editSummary, setEditSummary] = useState('');
  const [editSkillsCsv, setEditSkillsCsv] = useState('');
  const [editCoverLetter, setEditCoverLetter] = useState('');
  const [editDraft, setEditDraft] = useState<TailoredResumeContent | null>(null);

  const loadPackages = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('reviewQueue:listPackages');
      setPackages(res.items);
      setSelectedId((prev) => {
        if (prev && res.items.some((item) => item.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPackages();
  }, [loadPackages]);

  const activeIndex = useMemo(
    () => packages.findIndex((p) => p.id === selectedId),
    [packages, selectedId]
  );

  const activePackage = useMemo(
    () => (activeIndex >= 0 ? packages[activeIndex] : packages[0] ?? null),
    [packages, activeIndex]
  );

  // Sync edit form whenever active package or its latest document changes
  useEffect(() => {
    const doc = activePackage?.latestDocument;
    if (doc) {
      setEditDraft(doc.resumeContent);
      setEditSummary(doc.resumeContent.summary);
      setEditSkillsCsv(doc.resumeContent.skills.join(', '));
      setEditCoverLetter(doc.coverLetterText);
    } else {
      setEditDraft(null);
      setEditSummary('');
      setEditSkillsCsv('');
      setEditCoverLetter('');
      if (rightTab === 'edit') setRightTab('resume');
    }
  }, [activePackage?.id, activePackage?.latestDocument?.id]);

  const handleApprove = useCallback(
    async (pkg: ReviewQueuePackageItem) => {
      setBusyAction('approve');
      setFeedback(null);
      try {
        await ipcClient.invoke('reviewQueue:approvePackage', {
          jobId: pkg.jobId,
          queueItemId: pkg.applyQueueItem?.id,
          enqueueApply: true,
        });
        setFeedback(`Approved ${pkg.job.company} — ${pkg.job.title}.`);
        await loadPackages();
        await onRefreshStats();
      } catch (err) {
        setFeedback(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [loadPackages, onRefreshStats]
  );

  const handleSkip = useCallback(
    async (pkg: ReviewQueuePackageItem) => {
      setBusyAction('skip');
      setFeedback(null);
      try {
        await ipcClient.invoke('reviewQueue:skipPackage', {
          jobId: pkg.jobId,
          queueItemId: pkg.applyQueueItem?.id,
        });
        setFeedback(`Skipped ${pkg.job.company} — ${pkg.job.title}.`);
        await loadPackages();
        await onRefreshStats();
      } catch (err) {
        setFeedback(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [loadPackages, onRefreshStats]
  );

  const handleGenerateDocs = async (pkg: ReviewQueuePackageItem) => {
    setBusyAction('generate');
    setFeedback(null);
    try {
      await ipcClient.invoke('documents:generate', {
        jobId: pkg.jobId,
        templateId: 'classic-ats',
        maxIterations: 2,
      });
      await loadPackages();
      setRightTab('resume');
      setFeedback(`Generated tailored resume & cover letter for ${pkg.job.company}.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveEdit = async () => {
    if (!activePackage || !editDraft || !activePackage.latestDocument) return;
    setBusyAction('save');
    setFeedback(null);
    try {
      const updatedResume: TailoredResumeContent = {
        ...editDraft,
        summary: editSummary,
        skills: editSkillsCsv
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      const updatedDoc = await ipcClient.invoke('reviewQueue:saveEdit', {
        jobId: activePackage.jobId,
        templateId: activePackage.latestDocument.templateId,
        resumeContent: updatedResume,
        coverLetterText: editCoverLetter,
      });
      setFeedback(`Saved edits and re-scored ATS: ${Math.round(updatedDoc.atsScore)} / 100.`);
      await loadPackages();
      setRightTab('resume');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRescore = async (jobId: number) => {
    setScoringId(jobId);
    try {
      await ipcClient.invoke('matching:scoreJob', { jobId, force: true });
      await loadPackages();
      await onRefreshStats();
    } finally {
      setScoringId(null);
    }
  };

  const handleChangeStatus = async (jobId: number, status: JobStatus) => {
    await ipcClient.invoke('jobs:setStatus', { jobId, status });
    await loadPackages();
    await onRefreshStats();
  };

  // Keyboard shortcuts: J/ArrowDown next, K/ArrowUp prev, A approve, S skip, E edit
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!activePackage || busyAction !== null) return;

      const key = event.key.toLowerCase();
      if (key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        if (packages.length > 0) {
          const nextIdx = (Math.max(0, activeIndex) + 1) % packages.length;
          setSelectedId(packages[nextIdx].id);
        }
      } else if (key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (packages.length > 0) {
          const prevIdx = (Math.max(0, activeIndex) - 1 + packages.length) % packages.length;
          setSelectedId(packages[prevIdx].id);
        }
      } else if (key === 'a') {
        event.preventDefault();
        void handleApprove(activePackage);
      } else if (key === 's') {
        event.preventDefault();
        void handleSkip(activePackage);
      } else if (key === 'e' && activePackage.latestDocument) {
        event.preventDefault();
        setRightTab((prev) => (prev === 'edit' ? 'resume' : 'edit'));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePackage, activeIndex, packages, busyAction, handleApprove, handleSkip]);

  const drawerJob = useMemo(
    () => packages.find((p) => p.jobId === drawerJobId)?.job ?? null,
    [packages, drawerJobId]
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Review Queue ({packages.length})</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Side-by-side JD vs. tailored resume &amp; cover letter review for borderline matches (
            {settings.matchBorderlineThreshold}–
            {Math.max(settings.matchBorderlineThreshold, settings.matchEligibilityThreshold - 1)}),
            ATS floor checks, and pre-submit approvals.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] text-xs text-[var(--muted-foreground)] font-mono whitespace-nowrap"
            aria-label="Keyboard shortcuts"
          >
            <Keyboard className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>J/K Next/Prev</span>
            <span>·</span>
            <span>A Approve</span>
            <span>·</span>
            <span>E Edit</span>
            <span>·</span>
            <span>S Skip</span>
          </div>
          <Button variant="outline" size="sm" onClick={onNavigateToJobs} className="whitespace-nowrap">
            Open Jobs Feed
          </Button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] px-4 py-2.5 text-xs">
          {feedback}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="h-80 rounded-lg bg-[var(--secondary)] animate-pulse" />
          <div className="h-80 rounded-lg bg-[var(--secondary)] animate-pulse" />
        </div>
      ) : packages.length === 0 || !activePackage ? (
        <Card>
          <CardContent className="py-12 px-6 text-center space-y-2">
            <CheckCircle2 className="h-7 w-7 text-emerald-500 mx-auto" />
            <div className="text-sm font-semibold">Review Queue is clear</div>
            <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
              No borderline jobs, low-ATS documents, or review-first applications need your sign-off
              right now.
            </p>
            <div className="pt-2">
              <Button variant="outline" size="sm" onClick={onNavigateToJobs}>
                Browse Jobs Discovery
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Queue selector strip */}
          <div className="flex gap-2 overflow-x-auto pb-1" role="listbox" aria-label="Review queue items">
            {packages.map((pkg, idx) => {
              const selected = pkg.id === activePackage.id;
              return (
                <button
                  key={pkg.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => setSelectedId(pkg.id)}
                  className={cn(
                    'shrink-0 text-left px-3 py-2 rounded-md border transition-colors min-w-[220px] max-w-[280px] cursor-pointer',
                    selected
                      ? 'border-[var(--accent)] bg-[var(--secondary)]'
                      : 'border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)]/50'
                  )}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold truncate">
                    <span className="truncate">
                      {idx + 1}. {pkg.job.company}
                    </span>
                    <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400">
                      {pkg.job.matchScore !== null ? `${Math.round(pkg.job.matchScore)}%` : '—'}
                    </span>
                  </div>
                  <div className="text-xs text-[var(--muted-foreground)] truncate">
                    {pkg.job.title}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                    <span>{REVIEW_KIND_LABEL[pkg.reviewKind]}</span>
                    {pkg.latestDocument && (
                      <span className="font-mono">
                        ATS {Math.round(pkg.latestDocument.atsScore)}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Side-by-Side Split Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            {/* LEFT PANE: Job Description & Match Explanation */}
            <Card>
              <CardHeader className="pb-3 border-b border-[var(--border)]">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--accent)]">
                      {REVIEW_KIND_LABEL[activePackage.reviewKind]} · {activePackage.job.source}
                    </div>
                    <CardTitle className="text-lg mt-0.5">{activePackage.job.title}</CardTitle>
                    <CardDescription className="mt-0.5">
                      {activePackage.job.company} · {activePackage.job.location} ·{' '}
                      {activePackage.job.remoteType}
                      {activePackage.job.salary ? ` · ${activePackage.job.salary}` : ''}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setDrawerJobId(activePackage.jobId)}
                    >
                      Why Match?
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => void handleRescore(activePackage.jobId)}
                      disabled={scoringId === activePackage.jobId}
                      aria-label={`Re-score ${activePackage.job.title}`}
                    >
                      {scoringId === activePackage.jobId ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-4 space-y-4">
                {activePackage.matchResult && (
                  <div className="p-3 rounded-md bg-[var(--secondary)]/60 border border-[var(--border)] space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">
                        Match Score: {Math.round(activePackage.matchResult.score)} / 100
                      </span>
                      <span className="font-mono text-[var(--muted-foreground)]">
                        Decision: {activePackage.matchResult.eligibilityDecision}
                      </span>
                    </div>
                    <div>
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                        Matched:
                      </span>{' '}
                      {activePackage.matchResult.matchedSkills.join(', ') || 'None'}
                    </div>
                    <div>
                      <span className="text-amber-600 dark:text-amber-400 font-medium">
                        Missing:
                      </span>{' '}
                      {activePackage.matchResult.missingSkills.join(', ') || 'None'}
                    </div>
                    {activePackage.matchResult.redFlags.length > 0 && (
                      <div className="text-red-600 dark:text-red-400">
                        Red flags: {activePackage.matchResult.redFlags.join(' · ')}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">
                      Job Description
                    </h3>
                    {activePackage.job.applyUrl && (
                      <a
                        href={activePackage.job.applyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-[var(--accent)] hover:underline"
                      >
                        Posting URL <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <div className="text-xs leading-relaxed whitespace-pre-wrap max-h-[420px] overflow-y-auto rounded-md border border-[var(--border)] p-3 bg-[var(--background)]">
                    {activePackage.job.description}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* RIGHT PANE: Tailored Resume / Cover Letter + ATS Score + Approve/Edit/Skip */}
            <Card>
              <CardHeader className="pb-3 border-b border-[var(--border)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base flex items-center gap-2">
                      <FileText className="h-4 w-4 text-[var(--accent)]" />
                      Tailored Application Package
                    </CardTitle>
                    <CardDescription>
                      {activePackage.latestDocument
                        ? `v${activePackage.latestDocument.versionNumber} · ${activePackage.latestDocument.templateId} · Truthfulness ${activePackage.latestDocument.truthfulness.passed ? 'Verified' : 'Flagged'}`
                        : 'No tailored resume generated yet for this job'}
                    </CardDescription>
                  </div>
                  {activePackage.latestDocument && (
                    <div className="px-2.5 py-1 rounded bg-[var(--secondary)] font-mono text-xs font-bold">
                      ATS {Math.round(activePackage.latestDocument.atsScore)}/100
                    </div>
                  )}
                </div>

                {activePackage.latestDocument && (
                  <div className="flex flex-wrap gap-1.5 pt-2">
                    {(
                      [
                        { id: 'resume', label: 'Tailored Resume' },
                        { id: 'cover_letter', label: 'Cover Letter' },
                        { id: 'ats', label: 'ATS Breakdown' },
                        { id: 'edit', label: 'Edit (E)' },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setRightTab(t.id)}
                        className={cn(
                          'px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors',
                          rightTab === t.id
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                            : 'bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                        )}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                )}
              </CardHeader>

              <CardContent className="p-4 space-y-4">
                {!activePackage.latestDocument ? (
                  <div className="py-10 text-center space-y-3 border border-dashed border-[var(--border)] rounded-md p-6">
                    <Sparkles className="h-6 w-6 text-[var(--accent)] mx-auto" />
                    <div className="text-sm font-medium">Generate Tailored Resume &amp; Cover Letter</div>
                    <p className="text-xs text-[var(--muted-foreground)] max-w-sm mx-auto">
                      Generate a truthfulness-verified resume and cover letter right here to inspect
                      side-by-side against the JD before approving.
                    </p>
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() => void handleGenerateDocs(activePackage)}
                      disabled={busyAction !== null}
                    >
                      {busyAction === 'generate' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      Generate Tailored Package
                    </Button>
                  </div>
                ) : rightTab === 'resume' ? (
                  <pre className="text-xs leading-relaxed whitespace-pre-wrap font-sans max-h-[380px] overflow-y-auto rounded-md border border-[var(--border)] p-3 bg-[var(--background)]">
                    {activePackage.latestDocument.resumeText}
                  </pre>
                ) : rightTab === 'cover_letter' ? (
                  <pre className="text-xs leading-relaxed whitespace-pre-wrap font-sans max-h-[380px] overflow-y-auto rounded-md border border-[var(--border)] p-3 bg-[var(--background)]">
                    {activePackage.latestDocument.coverLetterText}
                  </pre>
                ) : rightTab === 'ats' ? (
                  <div className="space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      {Object.entries(activePackage.latestDocument.atsReport.breakdown).map(
                        ([k, v]) => (
                          <div
                            key={k}
                            className="p-2 rounded border border-[var(--border)] flex items-center justify-between"
                          >
                            <span className="capitalize text-[var(--muted-foreground)]">
                              {k.replace(/([A-Z])/g, ' $1')}
                            </span>
                            <span className="font-mono font-semibold">{Math.round(v)}</span>
                          </div>
                        )
                      )}
                    </div>
                    <div className="p-3 rounded border border-[var(--border)] space-y-1.5">
                      <div>
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          Matched Keywords:
                        </span>{' '}
                        {activePackage.latestDocument.atsReport.matchedKeywords.join(', ') || 'None'}
                      </div>
                      <div>
                        <span className="font-medium text-amber-600 dark:text-amber-400">
                          Missing Keywords:
                        </span>{' '}
                        {activePackage.latestDocument.atsReport.missingKeywords.join(', ') || 'None'}
                      </div>
                      {activePackage.latestDocument.atsReport.fixes.length > 0 && (
                        <div>
                          <span className="font-medium">Suggested Fixes:</span>{' '}
                          {activePackage.latestDocument.atsReport.fixes.join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label htmlFor="rq-edit-summary" className="text-xs font-medium">
                        Tailored Summary
                      </label>
                      <Textarea
                        id="rq-edit-summary"
                        rows={3}
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="rq-edit-skills" className="text-xs font-medium">
                        Prioritized Skills (comma-separated)
                      </label>
                      <Input
                        id="rq-edit-skills"
                        value={editSkillsCsv}
                        onChange={(e) => setEditSkillsCsv(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="rq-edit-cl" className="text-xs font-medium">
                        Cover Letter
                      </label>
                      <Textarea
                        id="rq-edit-cl"
                        rows={7}
                        value={editCoverLetter}
                        onChange={(e) => setEditCoverLetter(e.target.value)}
                      />
                    </div>
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() => void handleSaveEdit()}
                      disabled={busyAction !== null}
                    >
                      {busyAction === 'save' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      Save Edit &amp; Re-Score ATS
                    </Button>
                  </div>
                )}

                {/* Decision Bar */}
                <div className="pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() => void handleApprove(activePackage)}
                      disabled={busyAction !== null}
                    >
                      {busyAction === 'approve' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      Approve (A)
                    </Button>
                    {activePackage.latestDocument && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setRightTab((prev) => (prev === 'edit' ? 'resume' : 'edit'))
                        }
                      >
                        <PencilLine className="h-3.5 w-3.5" />
                        {rightTab === 'edit' ? 'Done Editing' : 'Edit (E)'}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleSkip(activePackage)}
                      disabled={busyAction !== null}
                    >
                      {busyAction === 'skip' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5" />
                      )}
                      Skip (S)
                    </Button>
                  </div>

                  {onTailorJob && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onTailorJob(activePackage.jobId)}
                    >
                      Open in Studio
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        </>
      )}

      <WhyMatchDrawer
        job={drawerJob}
        scoring={scoringId === drawerJob?.id}
        onClose={() => setDrawerJobId(null)}
        onRescore={handleRescore}
        onChangeStatus={handleChangeStatus}
        onTailorJob={
          onTailorJob
            ? (jobId) => {
                setDrawerJobId(null);
                onTailorJob(jobId);
              }
            : undefined
        }
      />
    </div>
  );
}
