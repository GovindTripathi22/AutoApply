export interface WeeklyBucketInput {
  weekLabel: string;
  applied: number;
  responses?: number;
  interviews: number;
  offers?: number;
}

export interface ApplicationSuccessPoint {
  weekLabel: string;
  applied: number;
  interviewed: number;
  offered: number;
  interviewRatePct: number;
  offerRatePct: number;
}

export interface ApplicationSuccessSummary {
  totalApplied: number;
  totalInterviewed: number;
  totalOffered: number;
  interviewRatePct: number;
  offerRatePct: number;
  hasData: boolean;
}

function roundPct(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }
  const pct = (Math.max(0, numerator) / denominator) * 100;
  return Math.min(100, Math.round(pct * 10) / 10);
}

/**
 * Normalizes weekly application buckets into chart-ready data points with
 * applied, interviewed, and offered counts plus percentage success rates.
 */
export function buildApplicationSuccessSeries(
  weeklySeries: ReadonlyArray<WeeklyBucketInput>
): ApplicationSuccessPoint[] {
  return weeklySeries.map((bucket) => {
    const applied = Math.max(0, Math.trunc(bucket.applied || 0));
    const interviewed = Math.max(0, Math.trunc(bucket.interviews || 0));
    const offered = Math.max(0, Math.trunc(bucket.offers ?? 0));

    return {
      weekLabel: bucket.weekLabel,
      applied,
      interviewed,
      offered,
      interviewRatePct: roundPct(interviewed, applied),
      offerRatePct: roundPct(offered, applied),
    };
  });
}

/**
 * Computes aggregate totals and conversion rates across the visible chart window.
 */
export function summarizeApplicationSuccess(
  series: ReadonlyArray<ApplicationSuccessPoint>
): ApplicationSuccessSummary {
  let totalApplied = 0;
  let totalInterviewed = 0;
  let totalOffered = 0;

  for (const point of series) {
    totalApplied += point.applied;
    totalInterviewed += point.interviewed;
    totalOffered += point.offered;
  }

  return {
    totalApplied,
    totalInterviewed,
    totalOffered,
    interviewRatePct: roundPct(totalInterviewed, totalApplied),
    offerRatePct: roundPct(totalOffered, totalApplied),
    hasData: totalApplied > 0 || totalInterviewed > 0 || totalOffered > 0,
  };
}
