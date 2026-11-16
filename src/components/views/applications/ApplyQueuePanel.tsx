import { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  Camera,
  CheckCircle2,
  Clock,
  FlaskConical,
  Loader2,
  Mail,
  Play,
  RefreshCw,
  ShieldAlert,
  StepForward,
  X,
} from 'lucide-react';
import type {
  ApplicationTrackingRecord,
  ApplyQueueItemRecord,
  DailyCapUsage,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

interface ApplyQueuePanelProps {
  modeTab: 'queue' | 'tracker';
  onRefreshStats: () => Promise<void>;
  onOpenJobDocs: (jobId: number) => void;
}

export function ApplyQueuePanel({
  modeTab,
  onRefreshStats,
  onOpenJobDocs,
}: ApplyQueuePanelProps) {
  const [items, setItems] = useState<ApplyQueueItemRecord[]>([]);
  const [dailyCaps, setDailyCaps] = useState<DailyCapUsage[]>([]);
  const [applications, setApplications] = useState<ApplicationTrackingRecord[]>([]);
  const [killSwitch, setKillSwitch] = useState(false);
  const [dryRun, setDryRun] = useState(false);
  const [withinWorkingHours, setWithinWorkingHours] = useState(true);
  const [bypassWorkingHours, setBypassWorkingHours] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Inspection / Human-in-the-Loop Modal
  const [inspectedItem, setInspectedItem] = useState<ApplyQueueItemRecord | null>(null);
  const [screenshotData, setScreenshotData] = useState<Record<string, string>>({});
  const [humanAnswer, setHumanAnswer] = useState('');
  const [saveToBank, setSaveToBank] = useState(true);
  const [submittingHuman, setSubmittingHuman] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [qRes, appsRes] = await Promise.all([
        ipcClient.invoke('apply:listQueue', {
          status: statusFilter === 'all' ? undefined : statusFilter,
          limit: 150,
        }),
        ipcClient.invoke('apply:listApplications', { limit: 150 }),
      ]);
      setItems(qRes.items);
      setDailyCaps(qRes.dailyCaps);
      setKillSwitch(qRes.killSwitch);
      setDryRun(qRes.dryRun);
      setWithinWorkingHours(qRes.withinWorkingHours);
      setApplications(appsRes.applications);

      setInspectedItem((prev) =>
        prev ? qRes.items.find((i) => i.id === prev.id) ?? prev : null
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!inspectedItem) {
      setScreenshotData({});
      setHumanAnswer('');
      return;
    }
    let cancelled = false;
    const loadShots = async () => {
      const next: Record<string, string> = {};
      for (const shot of inspectedItem.screenshots) {
        try {
          const res = await ipcClient.invoke('apply:getScreenshotBase64', {
            imagePath: shot.imagePath,
          });
          next[shot.imagePath] = `data:${res.mimeType};base64,${res.base64}`;
        } catch {
          // Ignore missing local screenshot
        }
      }
      if (!cancelled) setScreenshotData(next);
    };
    void loadShots();
    return () => {
      cancelled = true;
    };
  }, [inspectedItem]);

  useEffect(() => {
    if (!inspectedItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInspectedItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectedItem]);

  const handleToggleKillSwitch = async (active: boolean) => {
    const res = await ipcClient.invoke('apply:setKillSwitch', { active });
    await Promise.all([loadAll(), onRefreshStats()]);
    setNotice(
      res.killSwitch
        ? `Global Kill Switch ACTIVATED (aborted ${res.pausedCount} running item(s)).`
        : 'Global Kill Switch released.'
    );
  };

  const handleToggleDryRun = async (checked: boolean) => {
    await ipcClient.invoke('settings:update', { applyDryRun: checked });
    await loadAll();
    setNotice(
      checked
        ? 'Dry-Run Mode enabled: AutoApply will prepare forms/emails & capture screenshots without clicking final Submit.'
        : 'Dry-Run Mode disabled.'
    );
  };

  const handleProcessNext = async (queueItemId?: number) => {
    if (queueItemId) setBusyId(queueItemId);
    else setRunning(true);
    setNotice(null);
    try {
      const res = await ipcClient.invoke('apply:processNext', {
        queueItemId,
        bypassWorkingHours: bypassWorkingHours || queueItemId !== undefined,
        ignoreDelay: true,
      });
      await Promise.all([loadAll(), onRefreshStats()]);
      if (res.blockedReason) {
        setNotice(`Blocked by Safety Rail: ${res.blockedReason}`);
      } else if (res.item) {
        setNotice(
          `${res.item.jobCompany} — ${res.item.jobTitle}: ${res.item.status}${res.item.humanPrompt ? ` (${res.item.humanPrompt})` : ''}`
        );
      } else {
        setNotice('No queued applications ready to run.');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
      setRunning(false);
    }
  };

  const handleRunQueue = async () => {
    setRunning(true);
    setNotice(null);
    try {
      const res = await ipcClient.invoke('apply:runQueue', {
        maxItems: 10,
        bypassWorkingHours,
        ignoreDelay: true,
      });
      await Promise.all([loadAll(), onRefreshStats()]);
      setNotice(
        `Processed ${res.processedCount} application(s).${res.stoppedReason ? ` Stopped: ${res.stoppedReason}` : ''}`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleRetry = async (queueItemId: number) => {
    await ipcClient.invoke('apply:retry', { queueItemId });
    await loadAll();
    setNotice(`Queued item #${queueItemId} for retry.`);
  };

  const handleCancel = async (queueItemId: number) => {
    await ipcClient.invoke('apply:cancel', { queueItemId });
    await loadAll();
    setNotice(`Cancelled queue item #${queueItemId}.`);
  };

  const handleHumanSubmit = async (opts: {
    confirmSubmitted?: boolean;
    approveAutoSubmit?: boolean;
  }) => {
    if (!inspectedItem) return;
    setSubmittingHuman(true);
    setNotice(null);
    try {
      const updated = await ipcClient.invoke('apply:submitHumanResponse', {
        queueItemId: inspectedItem.id,
        answer: opts.confirmSubmitted || opts.approveAutoSubmit ? undefined : humanAnswer,
        confirmSubmitted: opts.confirmSubmitted,
        approveAutoSubmit: opts.approveAutoSubmit,
        saveToAnswerBank: saveToBank,
      });
      setHumanAnswer('');
      await Promise.all([loadAll(), onRefreshStats()]);
      setInspectedItem(updated);
      setNotice(`Updated #${updated.id}: status is now ${updated.status}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingHuman(false);
    }
  };

  if (modeTab === 'tracker') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Submitted &amp; Active Applications ({applications.length})</CardTitle>
          <CardDescription>
            Status lifecycle across tailored packages, dry runs, and submitted applications.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {applications.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--muted-foreground)]">
              No tailored or submitted applications recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
                    <th className="py-2.5 px-4 font-medium">Role &amp; Company</th>
                    <th className="py-2.5 px-4 font-medium">Source / Method</th>
                    <th className="py-2.5 px-4 font-medium">Match</th>
                    <th className="py-2.5 px-4 font-medium">App Status</th>
                    <th className="py-2.5 px-4 font-medium">Queue Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {applications.map((app) => (
                    <tr key={app.id} className="hover:bg-[var(--secondary)]/30">
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => onOpenJobDocs(app.jobId)}
                          className="font-semibold hover:underline text-left cursor-pointer"
                        >
                          {app.title}
                        </button>
                        <div className="text-[var(--muted-foreground)]">
                          {app.company} · {app.location}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {app.source} / {app.applyMethod}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">
                        {app.matchScore !== null ? `${Math.round(app.matchScore)}%` : '--'}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={cn(
                            'font-semibold',
                            app.status === 'submitted'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-[var(--foreground)]'
                          )}
                        >
                          {app.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-[var(--muted-foreground)]">
                        {app.latestQueueStatus ?? '--'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--muted-foreground)]">
                        {new Date(app.submittedAt ?? app.updatedAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Safety Controls Header */}
      <Card className={killSwitch ? 'border-red-500/60 bg-red-50/40 dark:bg-red-950/20' : ''}>
        <CardContent className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-5">
            <div className="flex items-center gap-2.5">
              <AlertOctagon
                className={cn(
                  'h-4 w-4',
                  killSwitch ? 'text-red-600' : 'text-[var(--muted-foreground)]'
                )}
              />
              <div>
                <div className="text-xs font-semibold">Global Kill Switch</div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  {killSwitch ? 'ACTIVE — all dequeuing halted' : 'Disarmed'}
                </div>
              </div>
              <Switch
                aria-label="Global Kill Switch"
                checked={killSwitch}
                onCheckedChange={(c) => void handleToggleKillSwitch(c)}
              />
            </div>

            <div className="flex items-center gap-2.5 border-l border-[var(--border)] pl-4">
              <FlaskConical
                className={cn(
                  'h-4 w-4',
                  dryRun ? 'text-amber-600' : 'text-[var(--muted-foreground)]'
                )}
              />
              <div>
                <div className="text-xs font-semibold">Dry-Run Mode</div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  {dryRun ? 'Simulate without submitting' : 'Live per-source modes'}
                </div>
              </div>
              <Switch
                aria-label="Global Dry-Run Mode"
                checked={dryRun}
                onCheckedChange={(c) => void handleToggleDryRun(c)}
              />
            </div>

            <div className="flex items-center gap-2 border-l border-[var(--border)] pl-4 text-xs">
              <Clock className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              <span>
                {withinWorkingHours ? 'Within work hours' : 'Outside work hours'}
              </span>
              {!withinWorkingHours && (
                <label className="inline-flex items-center gap-1 ml-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bypassWorkingHours}
                    onChange={(e) => setBypassWorkingHours(e.target.checked)}
                  />
                  <span className="text-[11px] underline">Run anyway</span>
                </label>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter queue status"
              className="w-36"
            >
              <option value="all">All Queue Items</option>
              <option value="queued">Queued</option>
              <option value="needs_human">Needs Human</option>
              <option value="review_pending">Review Pending</option>
              <option value="dry_run">Dry Run</option>
              <option value="succeeded">Succeeded</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
            </Select>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleProcessNext()}
              disabled={running || killSwitch}
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <StepForward className="h-3.5 w-3.5" />
              )}
              Process Next
            </Button>
            <Button
              variant="accent"
              size="sm"
              onClick={() => void handleRunQueue()}
              disabled={running || killSwitch}
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Run Queue
            </Button>
          </div>
        </CardContent>
      </Card>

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

      {/* Daily Platform Caps strip */}
      <div className="flex flex-wrap gap-2 text-[11px] font-mono">
        {dailyCaps.slice(0, 7).map((cap) => (
          <div
            key={cap.sourceKey}
            className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--card)]"
          >
            <span className="font-semibold">{cap.sourceKey}</span>:{' '}
            <span className={cap.usedToday >= cap.cap ? 'text-red-600' : ''}>
              {cap.usedToday}/{cap.cap}
            </span>
          </div>
        ))}
      </div>

      {/* Queue List */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Persistent Apply Queue ({items.length})</CardTitle>
          <CardDescription>
            Every external submit passes freshness check, duplicate guard, daily cap, CAPTCHA guard,
            and audit log.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-6 h-32 animate-pulse bg-[var(--secondary)]/40" />
          ) : items.length === 0 ? (
            <div className="py-12 px-6 text-center text-xs text-[var(--muted-foreground)]">
              Apply Queue is empty. Select an eligible job in <strong>Tailoring Studio</strong> and
              click <strong>Queue Apply</strong> or <strong>Dry-Run Apply</strong>.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-[var(--secondary)]/30"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-mono text-[var(--muted-foreground)]">
                        #{item.id}
                      </span>
                      <span className="text-sm font-semibold">{item.jobTitle}</span>
                      <span className="text-xs text-[var(--muted-foreground)]">
                        at {item.jobCompany}
                      </span>
                      {item.dryRun && (
                        <span className="text-[11px] font-mono font-semibold text-amber-600 dark:text-amber-400">
                          [DRY RUN]
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)] font-mono">
                      <span>{item.sourceKey}</span>
                      <span>·</span>
                      <span>mode:{item.mode}</span>
                      <span>·</span>
                      <span>
                        attempts:{item.attemptCount}/{item.maxAttempts}
                      </span>
                      {item.strategyUsed && (
                        <>
                          <span>·</span>
                          <span>strategy:{item.strategyUsed}</span>
                        </>
                      )}
                      {item.screenshots.length > 0 && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <Camera className="h-3 w-3" />
                            {item.screenshots.length} screenshot(s)
                          </span>
                        </>
                      )}
                    </div>

                    {item.humanPrompt && (
                      <div className="text-xs text-amber-700 dark:text-amber-300 flex items-start gap-1.5 pt-0.5">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>{item.humanPrompt}</span>
                      </div>
                    )}
                    {item.lastError && (
                      <div className="text-xs text-red-600 dark:text-red-400 pt-0.5">
                        {item.lastError}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <span
                      className={cn(
                        'text-xs font-mono font-semibold mr-2',
                        item.status === 'succeeded' || item.status === 'dry_run'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : item.status === 'needs_human' || item.status === 'review_pending'
                            ? 'text-amber-600 dark:text-amber-400'
                            : item.status === 'failed'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-[var(--muted-foreground)]'
                      )}
                    >
                      {item.status}
                    </span>

                    <Button
                      variant={
                        item.status === 'needs_human' || item.status === 'review_pending'
                          ? 'accent'
                          : 'outline'
                      }
                      size="sm"
                      onClick={() => setInspectedItem(item)}
                    >
                      {item.status === 'needs_human' || item.status === 'review_pending'
                        ? 'Resolve / Review'
                        : 'Inspect Run'}
                    </Button>

                    {item.status === 'queued' && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === item.id || killSwitch}
                        onClick={() => void handleProcessNext(item.id)}
                      >
                        {busyId === item.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          'Run Now'
                        )}
                      </Button>
                    )}

                    {(item.status === 'failed' || item.status === 'cancelled') && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleRetry(item.id)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Retry
                      </Button>
                    )}

                    {(item.status === 'queued' ||
                      item.status === 'needs_human' ||
                      item.status === 'review_pending') && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleCancel(item.id)}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Inspection + Human Intervention Modal */}
      {inspectedItem && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect Apply Run"
        >
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-lg w-full max-w-3xl max-h-[88vh] overflow-y-auto shadow-lg">
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-start justify-between gap-4 sticky top-0 bg-[var(--card)] z-10">
              <div>
                <h3 className="text-base font-bold">
                  Queue #{inspectedItem.id} — {inspectedItem.jobTitle}
                </h3>
                <p className="text-xs text-[var(--muted-foreground)]">
                  {inspectedItem.jobCompany} · {inspectedItem.sourceKey} · status:{' '}
                  <span className="font-mono font-semibold">{inspectedItem.status}</span>
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Close inspection modal"
                onClick={() => setInspectedItem(null)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="p-5 space-y-5">
              {/* Pending Human Question / Review-First Gate */}
              {(inspectedItem.status === 'needs_human' ||
                inspectedItem.status === 'review_pending') && (
                <div className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/30 p-4 space-y-3">
                  <div className="text-xs font-semibold flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
                    <ShieldAlert className="h-4 w-4" />
                    Human Action Required
                  </div>
                  <p className="text-xs">{inspectedItem.humanPrompt}</p>

                  {inspectedItem.pendingQuestion &&
                  inspectedItem.pendingQuestion.fieldType !== 'confirm_submit' ? (
                    <div className="space-y-3 pt-1">
                      <div className="text-xs font-medium">
                        Question: {inspectedItem.pendingQuestion.question}
                      </div>
                      {inspectedItem.pendingQuestion.options &&
                      inspectedItem.pendingQuestion.options.length > 0 ? (
                        <Select
                          value={humanAnswer}
                          onChange={(e) => setHumanAnswer(e.target.value)}
                          aria-label="Human answer selection"
                        >
                          <option value="">Select an answer...</option>
                          {inspectedItem.pendingQuestion.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Input
                          value={humanAnswer}
                          onChange={(e) => setHumanAnswer(e.target.value)}
                          placeholder="Enter accurate answer..."
                          aria-label="Human screening answer"
                        />
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={saveToBank}
                            onChange={(e) => setSaveToBank(e.target.checked)}
                          />
                          Save answer to Answer Bank for future applications
                        </label>
                        <Button
                          variant="accent"
                          size="sm"
                          disabled={submittingHuman || !humanAnswer.trim()}
                          onClick={() => void handleHumanSubmit({})}
                        >
                          {submittingHuman && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          Save &amp; Resume Apply
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {inspectedItem.mode !== 'manual' && (
                        <Button
                          variant="accent"
                          size="sm"
                          disabled={submittingHuman}
                          onClick={() => void handleHumanSubmit({ approveAutoSubmit: true })}
                        >
                          {submittingHuman && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve &amp; Submit Now
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={submittingHuman}
                        onClick={() => void handleHumanSubmit({ confirmSubmitted: true })}
                      >
                        Mark Manually Submitted
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* Email Preview if Email Strategy */}
              {inspectedItem.emailPreview && (
                <div className="border border-[var(--border)] rounded-md p-4 space-y-2 text-xs">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Mail className="h-3.5 w-3.5" />
                    Email Apply Payload ({inspectedItem.emailPreview.transport})
                  </div>
                  <div className="font-mono">
                    <div>To: {inspectedItem.emailPreview.to}</div>
                    <div>Subject: {inspectedItem.emailPreview.subject}</div>
                    <div>
                      Attachments: {inspectedItem.emailPreview.attachments.join(', ') || 'None'}
                    </div>
                  </div>
                  <pre className="whitespace-pre-wrap bg-[var(--secondary)]/50 rounded p-3 text-xs">
                    {inspectedItem.emailPreview.body}
                  </pre>
                </div>
              )}

              {/* Filled Fields & Answered Q&A */}
              {Object.keys(inspectedItem.filledFields).length > 0 && (
                <div className="border border-[var(--border)] rounded-md p-4 space-y-2 text-xs">
                  <div className="font-semibold">Mapped Form Fields</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {Object.entries(inspectedItem.filledFields)
                      .filter(([k]) => !k.startsWith('__'))
                      .map(([k, v]) => (
                        <div
                          key={k}
                          className="rounded border border-[var(--border)] px-2.5 py-1.5"
                        >
                          <div className="text-[11px] text-[var(--muted-foreground)] truncate">
                            {k}
                          </div>
                          <div className="font-mono truncate">{v}</div>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {inspectedItem.answeredQuestions.length > 0 && (
                <div className="border border-[var(--border)] rounded-md p-4 space-y-2 text-xs">
                  <div className="font-semibold">Screening Q&amp;A Resolutions</div>
                  <div className="space-y-1.5">
                    {inspectedItem.answeredQuestions.map((qa, idx) => (
                      <div key={idx} className="border-b border-[var(--border)] last:border-0 pb-1.5">
                        <div className="font-medium">{qa.question}</div>
                        <div className="flex items-center justify-between text-[var(--muted-foreground)]">
                          <span className="font-mono text-[var(--foreground)]">{qa.answer}</span>
                          <span className="font-mono text-[11px]">
                            {qa.source}
                            {qa.savedToAnswerBank ? ' · saved to Answer Bank' : ''}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Step-by-Step Screenshots */}
              <div className="space-y-2">
                <div className="text-xs font-semibold flex items-center gap-1.5">
                  <Camera className="h-3.5 w-3.5" />
                  Step-by-Step Screenshots ({inspectedItem.screenshots.length})
                </div>
                {inspectedItem.screenshots.length === 0 ? (
                  <div className="text-xs text-[var(--muted-foreground)]">
                    No browser screenshots captured for this run.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {inspectedItem.screenshots.map((shot) => (
                      <div
                        key={`${shot.step}-${shot.label}`}
                        className="border border-[var(--border)] rounded-md overflow-hidden"
                      >
                        <div className="px-3 py-1.5 bg-[var(--secondary)]/60 text-[11px] font-mono flex justify-between">
                          <span>
                            Step {shot.step}: {shot.label}
                          </span>
                          <span>{new Date(shot.timestamp).toLocaleTimeString()}</span>
                        </div>
                        {screenshotData[shot.imagePath] ? (
                          <img
                            src={screenshotData[shot.imagePath]}
                            alt={`Apply step ${shot.step} ${shot.label}`}
                            className="w-full h-44 object-cover object-top"
                          />
                        ) : (
                          <div className="h-32 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
                            Loading screenshot...
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
