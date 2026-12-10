import { useMemo, useState } from 'react';
import { FileDown, Loader2 } from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { InboxWeeklyAnalytics } from '@autoapply/shared';
import {
  buildApplicationSuccessSeries,
  summarizeApplicationSuccess,
  type ApplicationSuccessPoint,
} from '@/lib/applicationMetrics';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export type ChartWindowWeeks = 4 | 8 | 12;
type ChartMode = 'breakdown' | 'rates';

interface ApplicationSuccessChartProps {
  analytics: InboxWeeklyAnalytics | null;
  loading: boolean;
  windowWeeks: ChartWindowWeeks;
  onChangeWindowWeeks: (weeks: ChartWindowWeeks) => void;
  onExportPdf?: () => void;
  exportingPdf?: boolean;
  onPrimaryAction?: () => void;
  primaryActionLabel?: string;
}

const SERIES_COLORS = {
  applied: '#2563eb',
  interviewed: '#16a34a',
  offered: '#d97706',
  interviewRate: '#0d9488',
  offerRate: '#d97706',
} as const;

interface CustomTooltipProps {
  active?: boolean;
  label?: string;
  payload?: Array<{ payload?: ApplicationSuccessPoint }>;
}

function SuccessTooltip({ active, label, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5 text-xs shadow-md">
      <div className="font-semibold text-[var(--foreground)] mb-2 pb-1.5 border-b border-[var(--border)]">
        Week ending {label}
      </div>
      <div className="space-y-1.5 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-2 font-sans text-[var(--muted-foreground)]">
            <span
              className="h-2.5 w-2.5 rounded-[2px] shrink-0"
              style={{ backgroundColor: SERIES_COLORS.applied }}
            />
            Applied
          </span>
          <span className="font-semibold text-[var(--foreground)]">{point.applied}</span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-2 font-sans text-[var(--muted-foreground)]">
            <span
              className="h-2.5 w-2.5 rounded-[2px] shrink-0"
              style={{ backgroundColor: SERIES_COLORS.interviewed }}
            />
            Interviewed
          </span>
          <span className="font-semibold text-[var(--foreground)]">
            {point.interviewed}{' '}
            <span className="font-normal text-[var(--muted-foreground)]">
              ({point.interviewRatePct}%)
            </span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-2 font-sans text-[var(--muted-foreground)]">
            <span
              className="h-2.5 w-2.5 rounded-[2px] shrink-0"
              style={{ backgroundColor: SERIES_COLORS.offered }}
            />
            Offered
          </span>
          <span className="font-semibold text-[var(--foreground)]">
            {point.offered}{' '}
            <span className="font-normal text-[var(--muted-foreground)]">
              ({point.offerRatePct}%)
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

export function ApplicationSuccessChart({
  analytics,
  loading,
  windowWeeks,
  onChangeWindowWeeks,
  onExportPdf,
  exportingPdf = false,
  onPrimaryAction,
  primaryActionLabel = 'Browse Eligible Jobs',
}: ApplicationSuccessChartProps) {
  const [chartMode, setChartMode] = useState<ChartMode>('breakdown');

  const series = useMemo(
    () => buildApplicationSuccessSeries(analytics?.weeklySeries ?? []),
    [analytics]
  );

  const summary = useMemo(() => summarizeApplicationSuccess(series), [series]);

  return (
    <Card data-testid="application-success-chart-card">
      <CardHeader className="pb-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <CardTitle>Application Success Over Time</CardTitle>
            <CardDescription>
              Weekly breakdown of applied, interviewed, and offered statuses with conversion rates
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* View Mode Toggle */}
            <div
              role="group"
              aria-label="Chart visualization mode"
              className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--secondary)]/60 p-0.5"
            >
              <button
                type="button"
                onClick={() => setChartMode('breakdown')}
                aria-pressed={chartMode === 'breakdown'}
                className={cn(
                  'px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  chartMode === 'breakdown'
                    ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                )}
              >
                Status Breakdown
              </button>
              <button
                type="button"
                onClick={() => setChartMode('rates')}
                aria-pressed={chartMode === 'rates'}
                className={cn(
                  'px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  chartMode === 'rates'
                    ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                )}
              >
                Success Rate %
              </button>
            </div>

            {/* Timeframe Selector */}
            <div
              role="group"
              aria-label="Chart time range"
              className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--secondary)]/60 p-0.5"
            >
              {([4, 8, 12] as const).map((weeks) => (
                <button
                  key={weeks}
                  type="button"
                  onClick={() => onChangeWindowWeeks(weeks)}
                  aria-pressed={windowWeeks === weeks}
                  className={cn(
                    'px-2.5 py-1 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                    windowWeeks === weeks
                      ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  )}
                >
                  {weeks}W
                </button>
              ))}
            </div>

            {onExportPdf && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onExportPdf}
                disabled={exportingPdf || (loading && !analytics)}
                data-testid="export-success-pdf-btn"
                className="h-7 px-2.5 text-xs whitespace-nowrap shrink-0"
                title="Download a formatted PDF summary of your application success metrics"
              >
                {exportingPdf ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileDown className="h-3.5 w-3.5" />
                )}
                Export PDF
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {/* Clean Unboxed KPI Summary Strip */}
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3 pb-4 border-b border-[var(--border)]">
          <div className="flex items-baseline gap-2.5">
            <span
              className="h-2.5 w-2.5 rounded-[2px] shrink-0 self-center"
              style={{ backgroundColor: SERIES_COLORS.applied }}
              aria-hidden="true"
            />
            <span className="text-xs text-[var(--muted-foreground)]">Applied</span>
            <span
              data-testid="chart-total-applied"
              className="text-lg font-bold font-mono tabular-nums text-[var(--foreground)]"
            >
              {summary.totalApplied}
            </span>
          </div>

          <div className="flex items-baseline gap-2.5">
            <span
              className="h-2.5 w-2.5 rounded-[2px] shrink-0 self-center"
              style={{ backgroundColor: SERIES_COLORS.interviewed }}
              aria-hidden="true"
            />
            <span className="text-xs text-[var(--muted-foreground)]">Interviewed</span>
            <span
              data-testid="chart-total-interviewed"
              className="text-lg font-bold font-mono tabular-nums text-[var(--foreground)]"
            >
              {summary.totalInterviewed}
            </span>
            <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)]">
              ({summary.interviewRatePct}% rate)
            </span>
          </div>

          <div className="flex items-baseline gap-2.5">
            <span
              className="h-2.5 w-2.5 rounded-[2px] shrink-0 self-center"
              style={{ backgroundColor: SERIES_COLORS.offered }}
              aria-hidden="true"
            />
            <span className="text-xs text-[var(--muted-foreground)]">Offered</span>
            <span
              data-testid="chart-total-offered"
              className="text-lg font-bold font-mono tabular-nums text-[var(--foreground)]"
            >
              {summary.totalOffered}
            </span>
            <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)]">
              ({summary.offerRatePct}% rate)
            </span>
          </div>

          {chartMode === 'breakdown' && (
            <div className="flex items-center gap-2 self-center">
              <span
                className="inline-block h-0.5 w-3.5 rounded-full shrink-0"
                style={{ backgroundColor: SERIES_COLORS.interviewRate }}
                aria-hidden="true"
              />
              <span className="text-xs text-[var(--muted-foreground)]">Interview rate %</span>
            </div>
          )}

          <div className="ml-auto text-xs text-[var(--muted-foreground)]">
            Last {windowWeeks} weeks
          </div>
        </div>

        {/* Chart Viewport */}
        {loading && !analytics ? (
          <div
            className="h-[280px] w-full rounded-md bg-[var(--secondary)]/60 animate-pulse"
            aria-label="Loading application success chart"
          />
        ) : !summary.hasData ? (
          <div
            data-testid="application-success-empty"
            className="h-[260px] flex flex-col items-center justify-center text-center px-4 space-y-3"
          >
            <div className="text-sm font-semibold text-[var(--foreground)]">
              No submitted applications in the last {windowWeeks} weeks
            </div>
            <p className="text-xs text-[var(--muted-foreground)] max-w-md leading-relaxed">
              Once you apply to roles, this chart plots your weekly applied, interviewed, and
              offered breakdown alongside your interview and offer conversion rates.
            </p>
            {onPrimaryAction && (
              <Button variant="outline" size="sm" onClick={onPrimaryAction}>
                {primaryActionLabel}
              </Button>
            )}
          </div>
        ) : (
          <div
            className="h-[280px] w-full"
            data-testid="application-success-recharts-container"
            role="img"
            aria-label={`Application success chart for the last ${windowWeeks} weeks: ${summary.totalApplied} applied, ${summary.totalInterviewed} interviewed (${summary.interviewRatePct}%), ${summary.totalOffered} offered (${summary.offerRatePct}%)`}
          >
            <ResponsiveContainer width="100%" height="100%">
              {chartMode === 'breakdown' ? (
                <ComposedChart
                  data={series}
                  margin={{ top: 8, right: 12, left: -12, bottom: 0 }}
                  barGap={3}
                  barCategoryGap="22%"
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--border)"
                  />
                  <XAxis
                    dataKey="weekLabel"
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={{ stroke: 'var(--border)' }}
                  />
                  <YAxis
                    yAxisId="count"
                    allowDecimals={false}
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    width={36}
                  />
                  <YAxis
                    yAxisId="rate"
                    orientation="right"
                    domain={[0, 100]}
                    tickFormatter={(v: number) => `${v}%`}
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    width={42}
                  />
                  <Tooltip
                    content={<SuccessTooltip />}
                    cursor={{ fill: 'var(--secondary)', opacity: 0.45 }}
                  />
                  <Bar
                    yAxisId="count"
                    dataKey="applied"
                    name="Applied"
                    fill={SERIES_COLORS.applied}
                    radius={[3, 3, 0, 0]}
                    maxBarSize={26}
                  />
                  <Bar
                    yAxisId="count"
                    dataKey="interviewed"
                    name="Interviewed"
                    fill={SERIES_COLORS.interviewed}
                    radius={[3, 3, 0, 0]}
                    maxBarSize={26}
                  />
                  <Bar
                    yAxisId="count"
                    dataKey="offered"
                    name="Offered"
                    fill={SERIES_COLORS.offered}
                    radius={[3, 3, 0, 0]}
                    maxBarSize={26}
                  />
                  <Line
                    yAxisId="rate"
                    type="monotone"
                    dataKey="interviewRatePct"
                    name="Interview Rate %"
                    stroke={SERIES_COLORS.interviewRate}
                    strokeWidth={2}
                    dot={{ r: 3, fill: SERIES_COLORS.interviewRate, strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </ComposedChart>
              ) : (
                <AreaChart
                  data={series}
                  margin={{ top: 8, right: 12, left: -8, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="aaInterviewRateFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={SERIES_COLORS.interviewed} stopOpacity={0.22} />
                      <stop offset="95%" stopColor={SERIES_COLORS.interviewed} stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id="aaOfferRateFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={SERIES_COLORS.offered} stopOpacity={0.24} />
                      <stop offset="95%" stopColor={SERIES_COLORS.offered} stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--border)"
                  />
                  <XAxis
                    dataKey="weekLabel"
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={{ stroke: 'var(--border)' }}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tickFormatter={(v: number) => `${v}%`}
                    tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    width={42}
                  />
                  <Tooltip content={<SuccessTooltip />} />
                  <Area
                    type="monotone"
                    dataKey="interviewRatePct"
                    name="Interview Rate %"
                    stroke={SERIES_COLORS.interviewed}
                    strokeWidth={2}
                    fill="url(#aaInterviewRateFill)"
                    dot={{ r: 3, fill: SERIES_COLORS.interviewed, strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                  <Area
                    type="monotone"
                    dataKey="offerRatePct"
                    name="Offer Rate %"
                    stroke={SERIES_COLORS.offered}
                    strokeWidth={2}
                    fill="url(#aaOfferRateFill)"
                    dot={{ r: 3, fill: SERIES_COLORS.offered, strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </AreaChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
