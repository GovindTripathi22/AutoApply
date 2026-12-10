import { motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCheck2,
  Loader2,
  Send,
  Sparkles,
} from 'lucide-react';
import type { AutonomousApplyStatus } from '@autoapply/shared';
import { cn } from '@/lib/utils';

interface AutoApplyProgressPanelProps {
  status: AutonomousApplyStatus;
  totalNeedsReview: number;
  totalFailedCount?: number;
  onOpenNeedsReview: () => void;
  onOpenFailedReasons?: (focusJobId?: number) => void;
}

const PIPELINE_STEPS = [
  { id: 'tailoring', label: '1. Build 90+ ATS Resume', icon: FileCheck2 },
  { id: 'applying', label: '2. Auto-Fill Portal & Submit', icon: Send },
  { id: 'done', label: '3. Pace & Next Eligible Job', icon: CheckCircle2 },
] as const;

export function AutoApplyProgressPanel({
  status,
  totalNeedsReview,
  totalFailedCount,
  onOpenNeedsReview,
  onOpenFailedReasons,
}: AutoApplyProgressPanelProps) {
  if (!status.running && status.processedCount === 0) return null;

  const pct =
    status.totalEligible > 0
      ? Math.min(100, Math.round((status.processedCount / status.totalEligible) * 100))
      : status.running
        ? 10
        : 100;

  const activeStageIndex =
    status.currentStep === 'tailoring'
      ? 0
      : status.currentStep === 'applying'
        ? 1
        : status.currentStep === 'cooling_down' ||
            status.currentStep === 'pacing' ||
            status.currentStep === 'completed'
          ? 2
          : -1;

  const remaining = Math.max(0, status.totalEligible - status.processedCount);
  const skippedCount = status.skippedCount ?? 0;
  const displayedFailed = Math.max(status.failedCount, totalFailedCount ?? 0);
  const isCoolingDown = status.running && status.currentStep === 'cooling_down';

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      data-testid="auto-apply-progress-panel"
      className="space-y-3.5 pt-3.5 border-t border-[var(--border)]"
    >
      {/* 3-Stage Live Pipeline Indicator */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {PIPELINE_STEPS.map((step, idx) => {
          const Icon = step.icon;
          const isCurrent = status.running && activeStageIndex === idx;
          const isComplete =
            (!status.running && status.currentStep === 'completed') ||
            (status.running && activeStageIndex > idx);

          return (
            <div
              key={step.id}
              className={cn(
                'flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors',
                isCurrent
                  ? 'border-[var(--accent)]/60 bg-[var(--accent)]/8 text-[var(--foreground)] font-medium'
                  : isComplete
                    ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                    : 'border-[var(--border)] bg-[var(--background)]/60 text-[var(--muted-foreground)]'
              )}
            >
              {isCurrent ? (
                isCoolingDown && idx === 2 ? (
                  <Clock className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)] shrink-0" />
                )
              ) : isComplete ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
              ) : (
                <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
              )}
              <span className="truncate tabular-nums">
                {isCoolingDown && idx === 2 && status.cooldownSecondsRemaining
                  ? `3. Cooling down (${status.cooldownSecondsRemaining}s)`
                  : step.label}
              </span>
            </div>
          );
        })}
      </div>

      {/* Animated Progress Bar & Clean Tabular Breakdown */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
            <span className="font-semibold text-[var(--foreground)]">
              {status.processedCount} / {status.totalEligible} ({pct}%)
            </span>
            <span aria-hidden="true" className="text-[var(--muted-foreground)]">·</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              {status.appliedCount} applied
            </span>
            {skippedCount > 0 && (
              <>
                <span aria-hidden="true" className="text-[var(--muted-foreground)]">·</span>
                <span className="text-[var(--muted-foreground)]">
                  {skippedCount} skipped
                </span>
              </>
            )}
            <span aria-hidden="true" className="text-[var(--muted-foreground)]">·</span>
            <span className="text-[var(--muted-foreground)]">
              {remaining} remaining
            </span>
            {status.currentAtsScore ? (
              <>
                <span aria-hidden="true" className="text-[var(--muted-foreground)]">·</span>
                <span className="inline-flex items-center gap-1 text-[var(--accent)] font-medium">
                  <Sparkles className="h-3 w-3" />
                  {status.currentAtsScore}/100 ATS
                </span>
              </>
            ) : null}
            {totalNeedsReview > 0 && (
              <>
                <span aria-hidden="true" className="text-[var(--muted-foreground)]">·</span>
                <button
                  type="button"
                  onClick={onOpenNeedsReview}
                  className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-semibold hover:underline cursor-pointer font-sans"
                >
                  <AlertTriangle className="h-3 w-3" />
                  {totalNeedsReview} quick answer needed
                </button>
              </>
            )}
            {displayedFailed > 0 && (
              <>
                <span aria-hidden="true" className="text-[var(--muted-foreground)]">·</span>
                <button
                  type="button"
                  data-testid="failed-count-button"
                  onClick={() => onOpenFailedReasons?.()}
                  className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-semibold hover:underline cursor-pointer font-sans"
                >
                  {displayedFailed} failed — see why
                </button>
              </>
            )}
          </div>
          <span
            data-testid="auto-apply-status-message"
            className="text-[11px] text-[var(--muted-foreground)] truncate max-w-md tabular-nums"
          >
            {status.lastMessage}
          </span>
        </div>

        <div className="h-2 w-full rounded-full bg-[var(--secondary)] overflow-hidden">
          <motion.div
            initial={{ width: '4%' }}
            animate={{ width: `${status.running ? Math.max(8, pct) : pct}%` }}
            transition={{ type: 'spring', stiffness: 120, damping: 22 }}
            className={cn(
              'h-full rounded-full',
              status.running
                ? 'google-aurora-bar aa-progress-sheen'
                : status.currentStep === 'completed'
                  ? 'bg-emerald-500'
                  : 'bg-[var(--accent)]'
            )}
          />
        </div>
      </div>

      {/* Live Stream of Recent Application Outcomes */}
      {status.recentResults.length > 0 && (
        <div className="space-y-1.5 pt-0.5">
          {status.recentResults.slice(0, 4).map((res) => (
            <motion.div
              key={`${res.jobId}-${res.timestamp}`}
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.18 }}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--background)] border border-[var(--border)] px-3 py-1.5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="font-medium truncate">
                  {res.title} · {res.company}
                </span>
                {res.atsScore ? (
                  <span className="font-mono tabular-nums text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                    {res.atsScore}/100 ATS
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {res.outcome === 'needs_human' ? (
                  <button
                    type="button"
                    onClick={onOpenNeedsReview}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Quick Answer
                    <ExternalLink className="h-3 w-3" />
                  </button>
                ) : res.outcome === 'applied' || res.outcome === 'dry_run' ? (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    {res.outcome === 'dry_run' ? 'Prepared (Preview)' : 'Auto-Submitted'}
                  </span>
                ) : res.outcome === 'skipped' ? (
                  <span
                    className="text-[var(--muted-foreground)] truncate max-w-[240px]"
                    title={res.message}
                  >
                    Skipped cleanly
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="failed-item-why-btn"
                    onClick={() => onOpenFailedReasons?.(res.jobId)}
                    className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-semibold hover:underline cursor-pointer"
                  >
                    Failed · Why?
                  </button>
                )}
              </div>
            </motion.div>
          ))}
        </div>
      )}
    </motion.div>
  );
}

