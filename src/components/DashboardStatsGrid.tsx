import { useEffect } from 'react';
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'motion/react';
import type { NavSection } from '@autoapply/shared';
import { cn } from '@/lib/utils';

interface AnimatedStatNumberProps {
  value: number;
  className?: string;
}

export function AnimatedStatNumber({ value, className }: AnimatedStatNumberProps) {
  const prefersReducedMotion = useReducedMotion();
  const safeValue = Number.isFinite(value) ? value : 0;
  const motionValue = useMotionValue(prefersReducedMotion ? safeValue : 0);
  const rounded = useTransform(motionValue, (latest) => Math.round(latest));

  useEffect(() => {
    if (prefersReducedMotion) {
      motionValue.set(safeValue);
      return;
    }
    const controls = animate(motionValue, safeValue, {
      duration: 0.65,
      ease: [0.22, 1, 0.36, 1],
    });
    return () => controls.stop();
  }, [motionValue, prefersReducedMotion, safeValue]);

  return (
    <motion.span className={cn('tabular-nums', className)} aria-label={String(safeValue)}>
      {rounded}
    </motion.span>
  );
}

const DAILY_GOAL_PRESETS = [3, 5, 10, 20] as const;

const gridVariants = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.06,
      delayChildren: 0.04,
    },
  },
};

const cardVariants = {
  hidden: { opacity: 0, y: 14, scale: 0.97 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      type: 'spring' as const,
      stiffness: 340,
      damping: 28,
      mass: 0.85,
    },
  },
};

const hoverTransition = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 26,
};

const baseCardClassName =
  'text-left rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 transition-[border-color,box-shadow] duration-200 hover:border-[var(--primary)]/40 hover:shadow-[0_12px_28px_-18px_rgba(14,59,49,0.22)] dark:hover:shadow-[0_12px_26px_-14px_rgba(0,0,0,0.55)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]';

export interface DashboardStatsGridProps {
  eligibleCount: number;
  jobsDiscoveredToday: number;
  applicationsCount: number;
  appliedToday: number;
  tailoredToday: number;
  interviewsTotal: number;
  responsesToday: number;
  dailyApplicationGoal: number;
  onNavigate: (section: NavSection) => void;
  onSelectDailyGoal?: (target: number) => void;
}

export function DashboardStatsGrid({
  eligibleCount,
  jobsDiscoveredToday,
  applicationsCount,
  appliedToday,
  tailoredToday,
  interviewsTotal,
  responsesToday,
  dailyApplicationGoal,
  onNavigate,
  onSelectDailyGoal,
}: DashboardStatsGridProps) {
  const prefersReducedMotion = useReducedMotion();
  const goalPct = Math.min(
    100,
    Math.round((appliedToday / Math.max(1, dailyApplicationGoal)) * 100)
  );

  const interactiveHover = prefersReducedMotion ? undefined : { scale: 1.025, y: -2 };
  const interactiveTap = prefersReducedMotion ? undefined : { scale: 0.985 };
  const passiveHover = prefersReducedMotion ? undefined : { scale: 1.02, y: -2 };

  return (
    <motion.div
      className="grid grid-cols-2 lg:grid-cols-4 gap-4"
      variants={gridVariants}
      initial={prefersReducedMotion ? 'visible' : 'hidden'}
      animate="visible"
      data-testid="dashboard-stats-grid"
    >
      <motion.button
        type="button"
        variants={cardVariants}
        whileHover={interactiveHover}
        whileTap={interactiveTap}
        transition={hoverTransition}
        onClick={() => onNavigate('jobs')}
        className={cn(baseCardClassName, 'cursor-pointer will-change-transform')}
      >
        <div className="text-xs font-medium text-[var(--muted-foreground)]">Eligible Jobs</div>
        <div className="text-2xl font-bold font-mono tabular-nums mt-1">
          <AnimatedStatNumber value={eligibleCount} />
        </div>
        <div className="text-xs text-[var(--muted-foreground)] mt-1">
          {jobsDiscoveredToday} live found today
        </div>
      </motion.button>

      <motion.button
        type="button"
        variants={cardVariants}
        whileHover={interactiveHover}
        whileTap={interactiveTap}
        transition={hoverTransition}
        onClick={() => onNavigate('applications')}
        className={cn(baseCardClassName, 'cursor-pointer will-change-transform')}
      >
        <div className="text-xs font-medium text-[var(--muted-foreground)]">Applications Sent</div>
        <div className="text-2xl font-bold font-mono tabular-nums mt-1">
          <AnimatedStatNumber value={applicationsCount} />
        </div>
        <div className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">
          {tailoredToday} tailored resumes today
        </div>
      </motion.button>

      <motion.div
        variants={cardVariants}
        whileHover={passiveHover}
        transition={hoverTransition}
        data-testid="daily-goal-card"
        className={cn(baseCardClassName, 'flex flex-col justify-between will-change-transform')}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[var(--muted-foreground)]">Daily Goal</span>
          {onSelectDailyGoal && (
            <div className="flex items-center gap-1 text-[10px] font-mono">
              {DAILY_GOAL_PRESETS.map((target) => (
                <button
                  key={target}
                  type="button"
                  onClick={() => onSelectDailyGoal(target)}
                  className={cn(
                    'px-1 py-0.5 rounded cursor-pointer transition-colors',
                    dailyApplicationGoal === target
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
          <AnimatedStatNumber value={appliedToday} />
          <span className="text-sm font-normal text-[var(--muted-foreground)]">
            /{dailyApplicationGoal}
          </span>
        </div>
        <div className="mt-1.5 space-y-1">
          <div className="h-1.5 w-full rounded-full bg-[var(--secondary)] overflow-hidden">
            <motion.div
              className="h-full rounded-full bg-emerald-500 origin-left"
              initial={{ scaleX: prefersReducedMotion ? goalPct / 100 : 0 }}
              animate={{ scaleX: goalPct / 100 }}
              transition={
                prefersReducedMotion
                  ? { duration: 0 }
                  : { type: 'spring', stiffness: 130, damping: 22, delay: 0.16 }
              }
            />
          </div>
          <div className="text-[11px] text-[var(--muted-foreground)]">
            {tailoredToday} 90+ ATS resumes built
          </div>
        </div>
      </motion.div>

      <motion.button
        type="button"
        variants={cardVariants}
        whileHover={interactiveHover}
        whileTap={interactiveTap}
        transition={hoverTransition}
        onClick={() => onNavigate('inbox')}
        className={cn(baseCardClassName, 'cursor-pointer will-change-transform')}
      >
        <div className="text-xs font-medium text-[var(--muted-foreground)]">Interviews</div>
        <div className="text-2xl font-bold font-mono tabular-nums mt-1">
          <AnimatedStatNumber value={interviewsTotal} />
        </div>
        <div className="text-xs text-[var(--muted-foreground)] mt-1">
          {responsesToday} replies today
        </div>
      </motion.button>
    </motion.div>
  );
}
