import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import {
  explainApplyFailure,
  sanitizeExternalHref,
  type ApplyQueueItemRecord,
  type DocumentVersionRecord,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface NeedsReviewModalProps {
  open: boolean;
  onClose: () => void;
  onUpdated?: () => Promise<void>;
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

export function NeedsReviewModal({ open, onClose, onUpdated }: NeedsReviewModalProps) {
  const [items, setItems] = useState<ApplyQueueItemRecord[]>([]);
  const [docsByJob, setDocsByJob] = useState<Record<number, DocumentVersionRecord>>({});
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await ipcClient.invoke('apply:listQueue', { limit: 60 });
      const actionable = res.items.filter(
        (item) => item.status === 'needs_human' || item.status === 'review_pending'
      );
      setItems(actionable);

      // Load latest tailored doc for each actionable job so user can download 90+ ATS resume / copy cover letter
      const uniqueJobIds = Array.from(new Set(actionable.map((i) => i.jobId)));
      const pairs = await Promise.all(
        uniqueJobIds.map(async (jobId) => {
          try {
            const d = await ipcClient.invoke('documents:listForJob', { jobId });
            return [jobId, d.versions[0]] as const;
          } catch {
            return [jobId, undefined] as const;
          }
        })
      );
      const map: Record<number, DocumentVersionRecord> = {};
      for (const [jobId, doc] of pairs) {
        if (doc) map[jobId] = doc;
      }
      setDocsByJob(map);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setStatusMessage(null);
    void loadItems();
  }, [open, loadItems]);

  if (!open) return null;

  const handleDownloadResume = async (item: ApplyQueueItemRecord) => {
    const versionId = item.documentVersionId ?? docsByJob[item.jobId]?.id;
    if (!versionId) return;
    setDownloadingId(item.id);
    setStatusMessage(null);
    try {
      const pdf = await ipcClient.invoke('documents:getPdfBase64', {
        versionId,
        docType: 'resume',
      });
      triggerBase64PdfDownload(pdf.base64, pdf.fileName);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCopyCoverNote = async (item: ApplyQueueItemRecord) => {
    const doc = docsByJob[item.jobId];
    if (!doc?.coverLetterText) return;
    try {
      await navigator.clipboard.writeText(doc.coverLetterText);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 2000);
    } catch {
      setStatusMessage('Could not copy automatically — open Tailor Studio to view the cover note.');
    }
  };

  const handleMarkApplied = async (item: ApplyQueueItemRecord) => {
    setBusyId(item.id);
    setStatusMessage(null);
    try {
      await ipcClient.invoke('apply:submitHumanResponse', {
        queueItemId: item.id,
        confirmSubmitted: true,
        approveAutoSubmit: true,
        saveToAnswerBank: false,
      });
      setStatusMessage(`Marked ${item.jobTitle} at ${item.jobCompany} as applied.`);
      await loadItems();
      await onUpdated?.();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitAnswerAndRetry = async (item: ApplyQueueItemRecord) => {
    const answer = (answers[item.id] ?? '').trim();
    if (!answer) return;
    setBusyId(item.id);
    setStatusMessage(null);
    try {
      await ipcClient.invoke('apply:submitHumanResponse', {
        queueItemId: item.id,
        answer,
        saveToAnswerBank: true,
      });
      await ipcClient.invoke('apply:processNext', {
        queueItemId: item.id,
        bypassWorkingHours: true,
        ignoreDelay: true,
      });
      setStatusMessage(`Saved your answer and retried ${item.jobCompany}.`);
      await loadItems();
      await onUpdated?.();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSkip = async (item: ApplyQueueItemRecord) => {
    setBusyId(item.id);
    setStatusMessage(null);
    try {
      await ipcClient.invoke('apply:cancel', { queueItemId: item.id });
      setStatusMessage(`Skipped ${item.jobTitle} at ${item.jobCompany}.`);
      await loadItems();
      await onUpdated?.();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSkipAll = async () => {
    if (items.length === 0) return;
    setBusyId(-1);
    setStatusMessage(null);
    try {
      await Promise.all(
        items.map((item) =>
          ipcClient.invoke('apply:cancel', { queueItemId: item.id }).catch(() => null)
        )
      );
      setStatusMessage('Skipped all remaining items.');
      await loadItems();
      await onUpdated?.();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="needs-review-title"
      data-testid="needs-review-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="aa-enter w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
          <div>
            <h2 id="needs-review-title" className="text-base font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              Quick One-Time Answers ({items.length})
            </h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              Answer any one-time screening question once — it is saved automatically and never asked again.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {items.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busyId !== null}
                onClick={() => void handleSkipAll()}
              >
                Skip All
              </Button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close review modal"
              className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {statusMessage && (
            <div className="rounded-md border border-[var(--border)] bg-[var(--secondary)]/60 px-3.5 py-2 text-xs text-[var(--foreground)]">
              {statusMessage}
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading items needing review...
            </div>
          ) : items.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <CheckCircle2 className="h-7 w-7 text-emerald-500 mx-auto" />
              <div className="text-sm font-semibold">All caught up</div>
              <p className="text-xs text-[var(--muted-foreground)]">
                No applications are waiting for your review right now.
              </p>
            </div>
          ) : (
            items.map((item) => {
              const doc = docsByJob[item.jobId];
              const atsScore = Math.round(item.atsScore ?? doc?.atsScore ?? 0);
              const needsQuestionAnswer =
                item.pendingQuestion && item.pendingQuestion.fieldType !== 'confirm_submit';
              const hasLink = Boolean(item.applyUrl && item.applyUrl.startsWith('http'));
              const isBusy = busyId === item.id;

              return (
                <div
                  key={item.id}
                  data-testid={`review-item-${item.id}`}
                  className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--foreground)]">
                        {item.jobTitle}
                      </div>
                      <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
                        {item.jobCompany}
                        {item.strategyUsed ? ` · ${item.strategyUsed.replace(/_/g, ' ')}` : ''}
                      </div>
                    </div>
                    {atsScore > 0 && (
                      <span
                        className={cn(
                          'text-xs font-mono font-semibold tabular-nums px-2 py-0.5 rounded border',
                          atsScore >= 90
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : 'border-[var(--border)] bg-[var(--secondary)] text-[var(--foreground)]'
                        )}
                      >
                        {atsScore}/100 ATS
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
                    {(() => {
                      const rawPrompt = item.humanPrompt || item.lastError || '';
                      if (
                        /locator\.|call log:|file input remained empty|execution context|timeout \d+ms|smtp host/i.test(
                          rawPrompt
                        )
                      ) {
                        const plain = explainApplyFailure(rawPrompt, {
                          company: item.jobCompany,
                          title: item.jobTitle,
                        });
                        return `${plain.simpleReason} ${plain.whatToDo}`;
                      }
                      return (
                        rawPrompt ||
                        'Open the external application page to complete submission with your tailored resume.'
                      );
                    })()}
                  </p>

                  {needsQuestionAnswer && item.pendingQuestion && (
                    <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                      <div className="text-xs font-medium text-[var(--foreground)]">
                        Question: {item.pendingQuestion.question}
                      </div>
                      <div className="flex items-center gap-2">
                        <Input
                          value={answers[item.id] ?? ''}
                          onChange={(e) =>
                            setAnswers((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Type your answer (saved for future applications)..."
                          className="h-8 text-xs"
                        />
                        <Button
                          variant="accent"
                          size="sm"
                          disabled={isBusy || !(answers[item.id] ?? '').trim()}
                          onClick={() => void handleSubmitAnswerAndRetry(item)}
                        >
                          {isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          Save &amp; Retry
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {hasLink && sanitizeExternalHref(item.applyUrl) && (
                        <a
                          href={sanitizeExternalHref(item.applyUrl)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 transition-opacity"
                        >
                          Open Application Link
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}

                      {(item.documentVersionId || doc?.id) && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={downloadingId === item.id}
                          onClick={() => void handleDownloadResume(item)}
                        >
                          {downloadingId === item.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          Resume PDF
                        </Button>
                      )}

                      {doc?.coverLetterText && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleCopyCoverNote(item)}
                        >
                          {copiedId === item.id ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copiedId === item.id ? 'Copied Note' : 'Copy Cover Note'}
                        </Button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleMarkApplied(item)}
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                        )}
                        Mark Applied
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleSkip(item)}
                      >
                        Skip
                      </Button>
                    </div>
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
