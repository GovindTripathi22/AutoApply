import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  Loader2,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  explainApplyFailure,
  sanitizeExternalHref,
  type ApplyQueueItemRecord,
  type AutonomousApplyResultItem,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface FailedApplicationsModalProps {
  open: boolean;
  focusJobId?: number | null;
  recentFailedResults?: AutonomousApplyResultItem[];
  onClose: () => void;
  onUpdated?: () => Promise<void>;
}

interface FailedEntryView {
  key: string;
  queueItemId: number | null;
  jobId: number;
  title: string;
  company: string;
  applyUrl: string;
  rawError: string;
  documentVersionId: number | null;
  atsScore: number | null;
  updatedAt: string;
}

function triggerBase64PdfDownload(base64: string, fileName: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function isFailedOrErroredQueueItem(item: ApplyQueueItemRecord): boolean {
  if (item.status === 'failed') return true;
  if (item.status === 'queued' && item.attemptCount > 0 && Boolean(item.lastError?.trim())) {
    return true;
  }
  return false;
}

export function FailedApplicationsModal({
  open,
  focusJobId,
  recentFailedResults = [],
  onClose,
  onUpdated,
}: FailedApplicationsModalProps) {
  const [queueItems, setQueueItems] = useState<ApplyQueueItemRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadFailed = useCallback(async () => {
    setLoading(true);
    try {
      const res = await ipcClient.invoke('apply:listQueue', { limit: 100 });
      setQueueItems(res.items.filter(isFailedOrErroredQueueItem));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setStatusMessage(null);
    void loadFailed();
  }, [open, loadFailed]);

  const entries = useMemo<FailedEntryView[]>(() => {
    const byJob = new Map<number, FailedEntryView>();

    for (const q of queueItems) {
      if (!byJob.has(q.jobId)) {
        byJob.set(q.jobId, {
          key: `queue-${q.id}`,
          queueItemId: q.id,
          jobId: q.jobId,
          title: q.jobTitle,
          company: q.jobCompany,
          applyUrl: q.applyUrl,
          rawError: q.lastError || q.humanPrompt || '',
          documentVersionId: q.documentVersionId,
          atsScore: q.atsScore,
          updatedAt: q.updatedAt,
        });
      }
    }

    for (const r of recentFailedResults) {
      if (r.outcome !== 'failed') continue;
      if (!byJob.has(r.jobId)) {
        byJob.set(r.jobId, {
          key: `recent-${r.jobId}-${r.timestamp}`,
          queueItemId: r.queueItemId ?? null,
          jobId: r.jobId,
          title: r.title,
          company: r.company,
          applyUrl: r.applyUrl || '',
          rawError: r.message || '',
          documentVersionId: r.documentVersionId ?? null,
          atsScore: r.atsScore ?? null,
          updatedAt: r.timestamp,
        });
      }
    }

    const list = Array.from(byJob.values());
    if (focusJobId) {
      list.sort((a, b) => {
        if (a.jobId === focusJobId && b.jobId !== focusJobId) return -1;
        if (b.jobId === focusJobId && a.jobId !== focusJobId) return 1;
        return 0;
      });
    }
    return list;
  }, [queueItems, recentFailedResults, focusJobId]);

  if (!open) return null;

  const handleRetry = async (entry: FailedEntryView) => {
    if (!entry.queueItemId) return;
    setBusyKey(entry.key);
    setStatusMessage(null);
    try {
      await ipcClient.invoke('apply:retry', { queueItemId: entry.queueItemId });
      const res = await ipcClient.invoke('apply:processNext', {
        queueItemId: entry.queueItemId,
        bypassWorkingHours: true,
        ignoreDelay: true,
      });
      if (res.item?.status === 'succeeded' || res.item?.status === 'dry_run') {
        setStatusMessage(`Applied to ${entry.title} at ${entry.company}.`);
      } else if (res.item?.lastError || res.item?.humanPrompt) {
        const plain = explainApplyFailure(res.item.lastError || res.item.humanPrompt, {
          company: entry.company,
          title: entry.title,
        });
        setStatusMessage(`${entry.company}: ${plain.simpleReason}`);
      } else {
        setStatusMessage(`Retried ${entry.title} at ${entry.company}.`);
      }
      await loadFailed();
      await onUpdated?.();
    } catch (err) {
      const plain = explainApplyFailure(err instanceof Error ? err.message : String(err), {
        company: entry.company,
        title: entry.title,
      });
      setStatusMessage(`${entry.company}: ${plain.simpleReason}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismiss = async (entry: FailedEntryView) => {
    if (!entry.queueItemId) return;
    setBusyKey(entry.key);
    setStatusMessage(null);
    try {
      await ipcClient.invoke('apply:cancel', { queueItemId: entry.queueItemId });
      setStatusMessage(`Dismissed ${entry.title} at ${entry.company}.`);
      await loadFailed();
      await onUpdated?.();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDownloadResume = async (entry: FailedEntryView) => {
    if (!entry.documentVersionId) return;
    setDownloadingKey(entry.key);
    try {
      const pdf = await ipcClient.invoke('documents:getPdfBase64', {
        versionId: entry.documentVersionId,
        docType: 'resume',
      });
      triggerBase64PdfDownload(pdf.base64, pdf.fileName);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingKey(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="failed-applications-title"
      data-testid="failed-applications-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="aa-enter w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
          <div>
            <h2
              id="failed-applications-title"
              className="text-base font-semibold flex items-center gap-2"
            >
              <AlertCircle className="h-4 w-4 text-red-500 shrink-0" />
              Why Applications Failed ({entries.length})
            </h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              Plain-English reasons for each failed application and the quickest way to fix or apply.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close failed reasons modal"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-3.5">
          {statusMessage && (
            <div className="rounded-md border border-[var(--border)] bg-[var(--secondary)]/60 px-3.5 py-2 text-xs text-[var(--foreground)]">
              {statusMessage}
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading failure details...
            </div>
          ) : entries.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <CheckCircle2 className="h-7 w-7 text-emerald-500 mx-auto" />
              <div className="text-sm font-semibold">No failed applications</div>
              <p className="text-xs text-[var(--muted-foreground)]">
                Everything in your Auto-Apply queue is either submitted, skipped cleanly, or ready to run.
              </p>
            </div>
          ) : (
            entries.map((entry) => {
              const explained = explainApplyFailure(entry.rawError, {
                company: entry.company,
                title: entry.title,
              });
              const safeHref = sanitizeExternalHref(entry.applyUrl);
              const isBusy = busyKey === entry.key;
              const isFocused = Boolean(focusJobId && entry.jobId === focusJobId);

              return (
                <div
                  key={entry.key}
                  data-testid={`failed-entry-${entry.jobId}`}
                  className={cn(
                    'rounded-lg border p-4 space-y-2.5 bg-[var(--background)]',
                    isFocused ? 'border-red-500/50' : 'border-[var(--border)]'
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--foreground)]">
                        {entry.title}
                      </div>
                      <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
                        {entry.company}
                      </div>
                    </div>
                    {entry.atsScore ? (
                      <span className="text-xs font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">
                        {Math.round(entry.atsScore)}/100 ATS saved
                      </span>
                    ) : null}
                  </div>

                  {/* Simple everyday explanation */}
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-red-600 dark:text-red-400">
                      {explained.title}
                    </div>
                    <p className="text-xs text-[var(--foreground)] leading-relaxed">
                      {explained.simpleReason}
                    </p>
                    <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
                      <span className="font-medium text-[var(--foreground)]">What to do:</span>{' '}
                      {explained.whatToDo}
                    </p>
                  </div>

                  {explained.rawDetail && (
                    <details className="text-[11px] text-[var(--muted-foreground)]">
                      <summary className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--foreground)] select-none">
                        <ChevronDown className="h-3 w-3" />
                        Technical error message
                      </summary>
                      <div className="mt-1.5 rounded border border-[var(--border)] bg-[var(--card)] px-2.5 py-2 font-mono text-[11px] break-words">
                        {explained.rawDetail}
                      </div>
                    </details>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border)]/60">
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.queueItemId && (
                        <Button
                          variant="accent"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => void handleRetry(entry)}
                        >
                          {isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5" />
                          )}
                          Retry Now
                        </Button>
                      )}
                      {safeHref && (
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--secondary)] transition-colors"
                        >
                          Open Job Page
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      {entry.documentVersionId && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={downloadingKey === entry.key}
                          onClick={() => void handleDownloadResume(entry)}
                        >
                          {downloadingKey === entry.key ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          Resume PDF
                        </Button>
                      )}
                    </div>

                    {entry.queueItemId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleDismiss(entry)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Dismiss
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-end px-6 py-3 border-t border-[var(--border)] bg-[var(--background)]">
          <Button variant="outline" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
