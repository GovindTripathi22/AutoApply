import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bot,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import type { AutopilotStatusSummary, AutopilotTaskRecord } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { usePolling } from '@/lib/usePolling';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface AutopilotControlCardProps {
  onRefreshWorkspace?: () => Promise<void>;
  onToast?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AutopilotControlCard({
  onRefreshWorkspace,
  onToast,
}: AutopilotControlCardProps) {
  const [status, setStatus] = useState<AutopilotStatusSummary | null>(null);
  const [tasks, setTasks] = useState<AutopilotTaskRecord[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadAutopilot = useCallback(async () => {
    const [statusRes, tasksRes] = await Promise.all([
      ipcClient.invoke('autopilot:getStatus'),
      ipcClient.invoke('autopilot:listTasks', { limit: 25 }),
    ]);
    setStatus(statusRes);
    setTasks(tasksRes.tasks);
    setErrorMsg(null);
  }, []);

  useEffect(() => {
    void loadAutopilot().catch((err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load autopilot status.');
    });
  }, [loadAutopilot]);

  usePolling({
    enabled: status?.state === 'running',
    intervalMs: 4000,
    onPoll: loadAutopilot,
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Autopilot status refresh failed.');
    },
  });

  const runAction = async (
    actionKey: string,
    fn: () => Promise<unknown>,
    successToast: string
  ) => {
    setBusyAction(actionKey);
    setErrorMsg(null);
    try {
      await fn();
      await loadAutopilot();
      await onRefreshWorkspace?.();
      onToast?.(successToast, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      onToast?.(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const state = status?.state ?? 'idle';
  const failedTasks = tasks.filter((t) => t.status === 'failed');

  return (
    <Card data-testid="autopilot-control-card">
      <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 space-y-0 pb-3">
        <div className="space-y-1 min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <Bot className="h-4 w-4 text-[var(--accent)] shrink-0" />
            <span>Background Autopilot Pipeline</span>
            <span
              className={cn(
                'text-[11px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded border',
                state === 'running'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : state === 'paused'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-[var(--border)] bg-[var(--secondary)] text-[var(--muted-foreground)]'
              )}
            >
              {state}
            </span>
          </CardTitle>
          <CardDescription>
            Durable background pipeline: discover, match, tailor resumes, apply, and track replies.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {state === 'running' ? (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'pause',
                    () => ipcClient.invoke('autopilot:pause', { reason: 'Paused from dashboard' }),
                    'Autopilot paused.'
                  )
                }
              >
                {busyAction === 'pause' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Pause className="h-3.5 w-3.5" />
                )}
                Pause
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'stop',
                    () => ipcClient.invoke('autopilot:stop'),
                    'Autopilot stopped.'
                  )
                }
              >
                {busyAction === 'stop' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Square className="h-3.5 w-3.5" />
                )}
                Stop
              </Button>
            </>
          ) : state === 'paused' ? (
            <>
              <Button
                variant="accent"
                size="sm"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'resume',
                    () => ipcClient.invoke('autopilot:resume', { runCycleImmediately: true }),
                    'Autopilot resumed.'
                  )
                }
              >
                {busyAction === 'resume' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Resume
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'stop',
                    () => ipcClient.invoke('autopilot:stop'),
                    'Autopilot stopped.'
                  )
                }
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </Button>
            </>
          ) : (
            <Button
              variant="accent"
              size="sm"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction(
                  'start',
                  () => ipcClient.invoke('autopilot:start', { runCycleImmediately: true }),
                  'Autopilot started.'
                )
              }
            >
              {busyAction === 'start' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Start Autopilot
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            disabled={busyAction !== null}
            onClick={() =>
              void runAction(
                'cycle',
                () =>
                  ipcClient.invoke('autopilot:runCycleNow', {
                    includeDiscovery: true,
                    includeTracking: true,
                    maxTasks: 12,
                  }),
                'Completed one Autopilot cycle.'
              )
            }
          >
            {busyAction === 'cycle' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Run One Cycle
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {errorMsg && (
          <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 min-w-0">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{errorMsg}</span>
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs shrink-0"
              onClick={() => void loadAutopilot()}
            >
              Retry
            </Button>
          </div>
        )}

        {status?.pausedReason && state === 'paused' && (
          <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-2">
            Paused: {status.pausedReason}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--muted-foreground)]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
            <span>
              Queued: <strong className="text-[var(--foreground)]">{status?.queuedCount ?? 0}</strong>
            </span>
            <span>
              Running:{' '}
              <strong className="text-[var(--foreground)]">{status?.runningCount ?? 0}</strong>
            </span>
            <span>
              Done today:{' '}
              <strong className="text-emerald-600 dark:text-emerald-400">
                {status?.completedTodayCount ?? 0}
              </strong>
            </span>
            <span>
              Failed:{' '}
              <strong
                className={
                  (status?.failedCount ?? 0) > 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-[var(--foreground)]'
                }
              >
                {status?.failedCount ?? 0}
              </strong>
            </span>
            {status?.lastCycleAt && (
              <span>Last cycle: {new Date(status.lastCycleAt).toLocaleTimeString()}</span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--foreground)] hover:underline cursor-pointer"
          >
            {expanded ? 'Hide tasks' : `View tasks (${tasks.length})`}
            {failedTasks.length > 0 && !expanded && (
              <span className="text-red-600 dark:text-red-400">· {failedTasks.length} failed</span>
            )}
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {expanded && (
          <div className="border-t border-[var(--border)] pt-3">
            {tasks.length === 0 ? (
              <div className="text-xs text-[var(--muted-foreground)] py-3 text-center">
                No Autopilot tasks recorded yet. Click Start Autopilot or Run One Cycle to begin.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)] max-h-64 overflow-y-auto">
                {tasks.map((task) => (
                  <div
                    key={task.id}
                    className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono uppercase text-[10px] px-1.5 py-0.5 rounded bg-[var(--secondary)] text-[var(--foreground)]">
                          {task.stage}
                        </span>
                        <span className="font-medium truncate">
                          {task.jobTitle
                            ? `${task.jobTitle}${task.jobCompany ? ` · ${task.jobCompany}` : ''}`
                            : `Task #${task.id}`}
                        </span>
                        <span
                          className={cn(
                            'font-mono text-[11px]',
                            task.status === 'failed'
                              ? 'text-red-600 dark:text-red-400 font-semibold'
                              : task.status === 'completed'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-[var(--muted-foreground)]'
                          )}
                        >
                          {task.status} ({task.attemptCount}/{task.maxAttempts})
                        </span>
                      </div>
                      {task.lastError && (
                        <div className="text-[11px] text-red-600 dark:text-red-400 break-words">
                          {task.lastError}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {(task.status === 'failed' || task.status === 'cancelled') && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void runAction(
                              `retry-${task.id}`,
                              () => ipcClient.invoke('autopilot:retryTask', { taskId: task.id }),
                              `Re-queued task #${task.id}.`
                            )
                          }
                        >
                          <RotateCcw className="h-3 w-3" />
                          Retry
                        </Button>
                      )}
                      {(task.status === 'queued' || task.status === 'paused') && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void runAction(
                              `cancel-${task.id}`,
                              () => ipcClient.invoke('autopilot:cancelTask', { taskId: task.id }),
                              `Cancelled task #${task.id}.`
                            )
                          }
                        >
                          <X className="h-3 w-3" />
                          Cancel
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
