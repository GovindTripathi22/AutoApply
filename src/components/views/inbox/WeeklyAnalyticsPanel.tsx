import type { InboxWeeklyAnalytics } from '@autoapply/shared';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface WeeklyAnalyticsPanelProps {
  analytics: InboxWeeklyAnalytics | null;
}

export function WeeklyAnalyticsPanel({ analytics }: WeeklyAnalyticsPanelProps) {
  if (!analytics) {
    return (
      <div className="py-12 text-center text-sm text-[var(--muted-foreground)]">
        Loading weekly analytics...
      </div>
    );
  }

  const maxSeriesVal = Math.max(
    1,
    ...analytics.weeklySeries.map((w) => Math.max(w.applied, w.responses, w.interviews))
  );

  const kpis = [
    {
      label: 'Total Applications',
      value: analytics.totalApplications,
      sub: `${analytics.thisWeekApplications} submitted this week`,
    },
    {
      label: 'Response Rate',
      value: `${analytics.responseRate}%`,
      sub: `${analytics.responseCount} replies received`,
    },
    {
      label: 'Interview Rate',
      value: `${analytics.interviewRate}%`,
      sub: `${analytics.interviewCount} reached interview/offer`,
    },
    {
      label: 'Offers / Rejected / Ghosted',
      value: `${analytics.offerCount} / ${analytics.rejectionCount} / ${analytics.ghostedCount}`,
      sub: `${analytics.activePipelineCount} active in pipeline`,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi) => (
          <Card key={kpi.label}>
            <CardContent className="p-4">
              <div className="text-xs font-medium text-[var(--muted-foreground)]">{kpi.label}</div>
              <div className="text-2xl font-bold font-mono tabular-nums mt-1">{kpi.value}</div>
              <div className="text-xs text-[var(--muted-foreground)] mt-1">{kpi.sub}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>8-Week Application &amp; Conversion Trend</CardTitle>
          <CardDescription>
            Applications submitted vs responses vs interviews over recent weeks
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-3 items-end h-44 pt-4">
            {analytics.weeklySeries.map((wk) => {
              const appliedPct = Math.round((wk.applied / maxSeriesVal) * 100);
              const respPct = Math.round((wk.responses / maxSeriesVal) * 100);
              const intPct = Math.round((wk.interviews / maxSeriesVal) * 100);
              return (
                <div key={wk.weekLabel} className="flex flex-col items-center gap-1.5 h-full justify-end">
                  <div className="flex items-end gap-1 h-28 w-full justify-center">
                    <div
                      className="w-2.5 bg-slate-400 dark:bg-slate-600 rounded-t-xs"
                      style={{ height: `${Math.max(wk.applied > 0 ? 12 : 4, appliedPct)}%` }}
                      title={`Applied: ${wk.applied}`}
                    />
                    <div
                      className="w-2.5 bg-blue-500 rounded-t-xs"
                      style={{ height: `${Math.max(wk.responses > 0 ? 12 : 4, respPct)}%` }}
                      title={`Responses: ${wk.responses}`}
                    />
                    <div
                      className="w-2.5 bg-emerald-500 rounded-t-xs"
                      style={{ height: `${Math.max(wk.interviews > 0 ? 12 : 4, intPct)}%` }}
                      title={`Interviews: ${wk.interviews}`}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-[var(--muted-foreground)]">
                    {wk.weekLabel}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-4 text-xs text-[var(--muted-foreground)] mt-4 pt-3 border-t border-[var(--border)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-slate-400 dark:bg-slate-600 inline-block" />
              Applied
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-blue-500 inline-block" />
              Responses
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-emerald-500 inline-block" />
              Interviews
            </span>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">By Job Source</CardTitle>
            <CardDescription>Response &amp; interview yield per board</CardDescription>
          </CardHeader>
          <CardContent>
            {analytics.bySource.length === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">No submitted applications yet.</p>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
                    <th className="py-1.5 pr-2 font-medium">Source</th>
                    <th className="py-1.5 pr-2 font-medium text-right">Apps</th>
                    <th className="py-1.5 pr-2 font-medium text-right">Replies</th>
                    <th className="py-1.5 font-medium text-right">Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {analytics.bySource.map((row) => (
                    <tr key={row.source}>
                      <td className="py-2 pr-2 font-mono uppercase">{row.source}</td>
                      <td className="py-2 pr-2 text-right font-mono">{row.count}</td>
                      <td className="py-2 pr-2 text-right font-mono">{row.responses}</td>
                      <td className="py-2 text-right font-mono">{row.responseRate}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">By Resume Variant</CardTitle>
            <CardDescription>Template performance &amp; average ATS score</CardDescription>
          </CardHeader>
          <CardContent>
            {analytics.byResumeVariant.length === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">No resume variants tracked yet.</p>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
                    <th className="py-1.5 pr-2 font-medium">Template</th>
                    <th className="py-1.5 pr-2 font-medium text-right">Avg ATS</th>
                    <th className="py-1.5 pr-2 font-medium text-right">Apps</th>
                    <th className="py-1.5 font-medium text-right">Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {analytics.byResumeVariant.map((row) => (
                    <tr key={row.variant}>
                      <td className="py-2 pr-2 font-mono">{row.variant}</td>
                      <td className="py-2 pr-2 text-right font-mono">{row.avgAtsScore}</td>
                      <td className="py-2 pr-2 text-right font-mono">{row.count}</td>
                      <td className="py-2 text-right font-mono">{row.responseRate}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">By Target Role</CardTitle>
            <CardDescription>Top roles &amp; interview conversions</CardDescription>
          </CardHeader>
          <CardContent>
            {analytics.byRole.length === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">No roles tracked yet.</p>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
                    <th className="py-1.5 pr-2 font-medium">Role</th>
                    <th className="py-1.5 pr-2 font-medium text-right">Apps</th>
                    <th className="py-1.5 pr-2 font-medium text-right">Replies</th>
                    <th className="py-1.5 font-medium text-right">Intv</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {analytics.byRole.map((row) => (
                    <tr key={row.role}>
                      <td className="py-2 pr-2 truncate max-w-[140px]" title={row.role}>
                        {row.role}
                      </td>
                      <td className="py-2 pr-2 text-right font-mono">{row.count}</td>
                      <td className="py-2 pr-2 text-right font-mono">{row.responses}</td>
                      <td className="py-2 text-right font-mono">{row.interviews}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
