import { motion } from 'motion/react';
import { CheckCircle2, Globe2, Loader2, Radio, Sparkles, X, XCircle } from 'lucide-react';
import type { DiscoveryProgressSnapshot } from '@autoapply/shared';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface LiveDiscoveryGraphProps {
  progress: DiscoveryProgressSnapshot;
  compact?: boolean;
  onDismiss?: () => void;
}

export function LiveDiscoveryGraph({
  progress,
  compact = false,
  onDismiss,
}: LiveDiscoveryGraphProps) {
  const totalSources = Math.max(1, progress.totalSources);
  const pct = progress.running
    ? Math.max(8, Math.min(96, Math.round((progress.completedSources / totalSources) * 100)))
    : 100;

  const visibleSources = progress.sources.filter((s) => s.status !== 'skipped' || s.fetched > 0);
  const displaySources = (visibleSources.length > 0 ? visibleSources : progress.sources).slice(0, 10);
  const maxFetched = Math.max(1, ...displaySources.map((s) => s.fetched));

  const content = (
    <div data-testid="live-discovery-graph" className="space-y-4">
      {/* Top Progress Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            {progress.running ? (
              <span className="google-live-pulse h-2.5 w-2.5 rounded-full bg-[var(--accent)] text-[var(--accent)] shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
            )}
            <h3 className={cn('font-semibold tracking-tight', compact ? 'text-sm' : 'text-base')}>
              {progress.running
                ? `Searching live job boards${progress.currentSourceLabel ? ` · ${progress.currentSourceLabel}` : '...'}`
                : 'Live Job Search Complete'}
            </h3>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            {progress.running
              ? `Scanning ${progress.completedSources} of ${progress.totalSources} live Direct ATS & startup boards`
              : `Scanned ${progress.totalSources} live boards — found ${progress.totalFetched} live postings (${progress.totalEligible} eligible for you)`}
            {progress.keywordsUsed ? ` · "${progress.keywordsUsed}"` : ''}
            {progress.locationUsed ? ` · ${progress.locationUsed}` : ''}
            {progress.remoteOnlyUsed ? ' · Remote only' : ''}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="text-right">
            <div className="text-lg font-bold font-mono tabular-nums leading-none">{pct}%</div>
            <div className="text-[11px] font-mono tabular-nums text-[var(--muted-foreground)] mt-0.5">
              {progress.completedSources}/{progress.totalSources} boards
            </div>
          </div>
          {!progress.running && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss search progress"
              className="rounded-md p-1 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Animated Linear Progress Bar */}
      <div className="space-y-1.5">
        <div className="h-2 w-full rounded-full bg-[var(--secondary)] overflow-hidden">
          <motion.div
            initial={{ width: '6%' }}
            animate={{ width: `${pct}%` }}
            transition={{ type: 'spring', stiffness: 120, damping: 22 }}
            className={cn(
              'h-full rounded-full',
              progress.running ? 'google-aurora-bar aa-progress-sheen' : 'bg-emerald-500'
            )}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
            <span className="inline-flex items-center gap-1 text-[var(--foreground)] font-medium">
              <Radio className="h-3 w-3 text-emerald-500" />
              {progress.totalFetched} live fetched
            </span>
            <span aria-hidden="true">·</span>
            <span>{progress.totalInserted} newly added</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
              {progress.totalEligible} eligible matches
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px]">
            <Globe2 className="h-3 w-3" />
            100% live public feeds
          </span>
        </div>
      </div>

      {/* Live Animated Bar Graph by Job Board */}
      {displaySources.length > 0 && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--background)]/75 p-3.5 space-y-3">
          <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
            <span className="font-medium text-[var(--foreground)] inline-flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              Live Postings by Source
            </span>
            <span className="font-mono tabular-nums">Real-time bar chart</span>
          </div>

          <div
            className={cn(
              'grid items-end gap-2 pt-2',
              compact ? 'h-24' : 'h-32'
            )}
            style={{
              gridTemplateColumns: `repeat(${Math.max(1, displaySources.length)}, minmax(0, 1fr))`,
            }}
          >
            {displaySources.map((src, idx) => {
              const heightPct =
                src.status === 'running'
                  ? 42
                  : src.fetched > 0
                    ? Math.max(18, Math.round((src.fetched / maxFetched) * 100))
                    : src.status === 'done'
                      ? 10
                      : 6;

              return (
                <div
                  key={src.id}
                  className="flex flex-col items-center justify-end h-full gap-1.5 min-w-0"
                  title={`${src.label}: ${src.message}`}
                >
                  <span className="text-[10px] font-mono tabular-nums text-[var(--muted-foreground)] leading-none">
                    {src.status === 'running' ? (
                      <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                    ) : src.status === 'error' ? (
                      <XCircle className="h-3 w-3 text-red-500" />
                    ) : (
                      src.fetched
                    )}
                  </span>

                  <div className="w-full flex-1 flex items-end justify-center px-0.5">
                    <motion.div
                      initial={{ height: '6%', opacity: 0.4 }}
                      animate={{
                        height: `${heightPct}%`,
                        opacity: src.status === 'pending' ? 0.35 : 1,
                      }}
                      transition={{
                        type: 'spring',
                        stiffness: 180,
                        damping: 20,
                        delay: idx * 0.03,
                      }}
                      className={cn(
                        'w-full max-w-[34px] rounded-t-md transition-colors',
                        src.status === 'running'
                          ? 'google-aurora-bar'
                          : src.status === 'error'
                            ? 'bg-red-400/70'
                            : src.fetched > 0
                              ? 'bg-[var(--accent)]'
                              : 'bg-[var(--border)]'
                      )}
                    />
                  </div>

                  <span className="text-[10px] text-[var(--muted-foreground)] truncate w-full text-center leading-tight">
                    {src.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

  if (compact) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        className={cn(
          'rounded-xl border border-[var(--border)] bg-[var(--card)] p-4',
          progress.running && 'google-ai-glow'
        )}
      >
        {content}
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.2 }}
    >
      <Card className={cn('overflow-hidden', progress.running && 'google-ai-glow')}>
        {progress.running && <div className="h-1 w-full google-aurora-bar" />}
        <CardContent className="p-5">{content}</CardContent>
      </Card>
    </motion.div>
  );
}
