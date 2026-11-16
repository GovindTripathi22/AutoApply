import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Star, X } from 'lucide-react';
import type { JobStatus, NormalizedJobRecord } from '@autoapply/shared';
import { Button } from '@/components/ui/button';

interface WhyMatchDrawerProps {
  job: NormalizedJobRecord | null;
  scoring: boolean;
  onClose: () => void;
  onRescore: (jobId: number) => Promise<void>;
  onChangeStatus: (jobId: number, status: JobStatus) => Promise<void>;
  onTailorJob?: (jobId: number) => void;
}

const BREAKDOWN_LABELS: Array<{
  key: keyof NonNullable<NormalizedJobRecord['matchResult']>['breakdown'];
  label: string;
  weight: string;
}> = [
  { key: 'embeddingSimilarity', label: 'Profile & Project Semantic Fit', weight: '30%' },
  { key: 'mustHaveCoverage', label: 'Must-Have Skills Coverage', weight: '30%' },
  { key: 'experienceFit', label: 'Experience Range Fit', weight: '15%' },
  { key: 'locationRemoteFit', label: 'Location & Remote Fit', weight: '15%' },
  { key: 'titleSimilarity', label: 'Target Role Title Alignment', weight: '10%' },
];

export function WhyMatchDrawer({
  job,
  scoring,
  onClose,
  onRescore,
  onChangeStatus,
  onTailorJob,
}: WhyMatchDrawerProps) {
  if (!job) return null;

  const match = job.matchResult;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label={`Match breakdown for ${job.title}`}
    >
      <div className="w-full max-w-2xl bg-[var(--card)] border-l border-[var(--border)] h-full flex flex-col">
        <div className="px-6 py-4 border-b border-[var(--border)] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="text-xs text-[var(--muted-foreground)]">
              Why this match · {job.company}
            </div>
            <h2 className="text-lg font-semibold leading-snug truncate mt-0.5">{job.title}</h2>
            <div className="text-xs text-[var(--muted-foreground)] mt-1 flex flex-wrap items-center gap-2">
              <span>{job.location}</span>
              <span aria-hidden="true">·</span>
              <span>{job.remoteType}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{job.source}</span>
              {job.salary && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{job.salary}</span>
                </>
              )}
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close match drawer">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {!match ? (
            <div className="py-12 text-center space-y-3">
              <div className="text-sm font-medium">Match analysis has not run yet</div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
                Extract structured JD requirements, evaluate hard filters, and select your top
                3–4 grounded projects from the Project Vault.
              </p>
              <Button variant="accent" size="sm" onClick={() => onRescore(job.id)} disabled={scoring}>
                {scoring ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Score This Job Now
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[var(--border)]">
                <div>
                  <div className="text-xs text-[var(--muted-foreground)]">Overall Match Score</div>
                  <div className="flex items-baseline gap-3 mt-1">
                    <span className="text-3xl font-bold font-mono tabular-nums">
                      {match.score}
                      <span className="text-base font-normal text-[var(--muted-foreground)]">
                        {' '}
                        / 100
                      </span>
                    </span>
                    <span
                      className={
                        match.eligibilityDecision === 'eligible'
                          ? 'text-xs font-semibold text-emerald-600 dark:text-emerald-400'
                          : match.eligibilityDecision === 'review_queue'
                            ? 'text-xs font-semibold text-amber-600 dark:text-amber-400'
                            : 'text-xs font-semibold text-[var(--muted-foreground)]'
                      }
                    >
                      {match.eligibilityDecision === 'eligible'
                        ? 'Eligible'
                        : match.eligibilityDecision === 'review_queue'
                          ? 'Borderline · Review Queue'
                          : 'Skipped'}
                    </span>
                    {match.stale && (
                      <span className="text-xs text-amber-600 dark:text-amber-400">
                        · Stale (profile updated)
                      </span>
                    )}
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onRescore(job.id)}
                  disabled={scoring}
                >
                  {scoring ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Re-score
                </Button>
              </div>

              {(match.hardFailReasons.length > 0 || match.redFlags.length > 0) && (
                <div className="space-y-2 pb-4 border-b border-[var(--border)]">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-red-600 dark:text-red-400">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Hard-Filter &amp; Red Flags
                  </div>
                  <ul className="space-y-1 text-xs text-red-700 dark:text-red-300">
                    {match.hardFailReasons.map((reason, idx) => (
                      <li key={`hf-${idx}`}>• Hard Filter: {reason}</li>
                    ))}
                    {match.redFlags.map((flag, idx) => (
                      <li key={`rf-${idx}`}>• Red Flag: {flag}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="space-y-3 pb-4 border-b border-[var(--border)]">
                <h3 className="text-sm font-semibold">Weighted Score Breakdown</h3>
                <div className="space-y-2.5">
                  {BREAKDOWN_LABELS.map((item) => {
                    const val = Math.round(match.breakdown[item.key]);
                    return (
                      <div key={item.key} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span>
                            {item.label}{' '}
                            <span className="text-[var(--muted-foreground)] font-mono">
                              ({item.weight})
                            </span>
                          </span>
                          <span className="font-mono tabular-nums font-medium">{val} / 100</span>
                        </div>
                        <div className="h-1.5 w-full rounded-sm bg-[var(--secondary)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--accent)] transition-all"
                            style={{ width: `${Math.min(100, Math.max(0, val))}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-4 border-b border-[var(--border)]">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Matched Skills ({match.matchedSkills.length})
                  </div>
                  <div className="text-xs text-[var(--foreground)] leading-relaxed">
                    {match.matchedSkills.length > 0
                      ? match.matchedSkills.join(' · ')
                      : 'No direct must-have overlap detected'}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                    Missing / Unlisted Skills ({match.missingSkills.length})
                  </div>
                  <div className="text-xs text-[var(--muted-foreground)] leading-relaxed">
                    {match.missingSkills.length > 0
                      ? match.missingSkills.join(' · ')
                      : 'All extracted requirements covered'}
                  </div>
                </div>
              </div>

              <div className="space-y-2 pb-4 border-b border-[var(--border)]">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">Extracted JD Requirements</h3>
                  <span className="text-xs font-mono text-[var(--muted-foreground)]">
                    {match.extractedRequirements.extractedBy}
                  </span>
                </div>
                <div className="text-xs text-[var(--muted-foreground)] space-y-1">
                  <div>
                    Seniority:{' '}
                    <span className="text-[var(--foreground)] font-medium">
                      {match.extractedRequirements.seniority}
                    </span>{' '}
                    · Domain:{' '}
                    <span className="text-[var(--foreground)] font-medium">
                      {match.extractedRequirements.domain}
                    </span>
                    {match.extractedRequirements.minYearsExperience !== null && (
                      <>
                        {' '}
                        · Experience:{' '}
                        <span className="text-[var(--foreground)] font-mono">
                          {match.extractedRequirements.minYearsExperience}
                          {match.extractedRequirements.maxYearsExperience
                            ? `-${match.extractedRequirements.maxYearsExperience}`
                            : '+'}
                          {' '}yrs
                        </span>
                      </>
                    )}
                  </div>
                  {match.extractedRequirements.keywords.length > 0 && (
                    <div>
                      Exact JD Keywords:{' '}
                      <span className="font-mono text-[var(--foreground)]">
                        {match.extractedRequirements.keywords.join(' · ')}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold">
                  Selected Portfolio Projects ({match.selectedProjects.length})
                </h3>
                {match.selectedProjects.length === 0 ? (
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Add projects to your Project Vault to auto-select top diverse case studies per
                    role.
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border)] border-t border-b border-[var(--border)]">
                    {match.selectedProjects.map((proj) => (
                      <div key={proj.projectId} className="py-3 space-y-1">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {proj.featured && (
                              <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500 shrink-0" />
                            )}
                            <span className="text-sm font-medium truncate">{proj.title}</span>
                          </div>
                          <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                            sim {proj.embeddingScore.toFixed(3)}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--foreground)]">{proj.reason}</p>
                        {proj.techStackTags.length > 0 && (
                          <div className="text-[11px] font-mono text-[var(--muted-foreground)]">
                            {proj.techStackTags.join(' · ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onChangeStatus(job.id, 'eligible')}
              disabled={job.status === 'eligible'}
            >
              Approve Eligible
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onChangeStatus(job.id, 'review_queue')}
              disabled={job.status === 'review_queue'}
            >
              Send to Review Queue
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onChangeStatus(job.id, 'skipped')}
              disabled={job.status === 'skipped'}
            >
              Skip
            </Button>
          </div>
          <div className="flex items-center gap-2">
            {onTailorJob && (
              <Button variant="accent" size="sm" onClick={() => onTailorJob(job.id)}>
                Tailor Docs
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
