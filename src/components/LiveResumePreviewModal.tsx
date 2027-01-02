import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { AutonomousApplyStatus, DocumentVersionRecord } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { usePolling } from '@/lib/usePolling';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface LiveResumePreviewTarget {
  jobId: number;
  title?: string;
  company?: string;
}

interface LiveResumePreviewModalProps {
  open: boolean;
  target: LiveResumePreviewTarget | null;
  autoStatus?: AutonomousApplyStatus | null;
  onClose: () => void;
  onOpenStudio?: (jobId: number) => void;
}

function downloadBase64File(base64: string, fileName: string, mimeType: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LiveResumePreviewModal({
  open,
  target,
  autoStatus,
  onClose,
  onOpenStudio,
}: LiveResumePreviewModalProps) {
  const [resolvedTarget, setResolvedTarget] = useState<LiveResumePreviewTarget | null>(target);
  const [versions, setVersions] = useState<DocumentVersionRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'resume' | 'cover_letter'>('resume');

  useEffect(() => {
    if (!open) return;
    setTab('resume');
    setError(null);
    if (target?.jobId) {
      setResolvedTarget(target);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void ipcClient
      .invoke('documents:listRecent', { limit: 1 })
      .then((res) => {
        if (cancelled) return;
        const first = res.summaries[0];
        if (first) {
          setResolvedTarget({
            jobId: first.job.id,
            title: first.job.title,
            company: first.job.company,
          });
        } else {
          setResolvedTarget(null);
          setVersions([]);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load recent resumes.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, target]);

  const loadVersions = useCallback(async (jobId: number) => {
    try {
      const res = await ipcClient.invoke('documents:listForJob', { jobId });
      setVersions(res.versions);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load tailored resume preview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !resolvedTarget?.jobId) return;
    setLoading(true);
    void loadVersions(resolvedTarget.jobId);
  }, [open, resolvedTarget?.jobId, loadVersions]);

  const isBuildingThisJob = Boolean(
    autoStatus?.running &&
      resolvedTarget?.jobId &&
      autoStatus.currentJobId === resolvedTarget.jobId &&
      autoStatus.currentStep === 'tailoring'
  );

  // Follow live progress while Auto-Apply is actively tailoring or awaiting the first version
  usePolling({
    enabled: Boolean(
      open && resolvedTarget?.jobId && (isBuildingThisJob || (autoStatus?.running && versions.length === 0))
    ),
    intervalMs: 2000,
    onPoll: async () => {
      if (resolvedTarget?.jobId) {
        await loadVersions(resolvedTarget.jobId);
      }
    },
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const latestVersion = versions[0] ?? null;
  const htmlDoc =
    tab === 'resume'
      ? latestVersion?.resumeHtml ?? ''
      : latestVersion?.coverLetterHtml ?? '';

  const handleDownloadPdf = async () => {
    if (!latestVersion) return;
    setDownloading(true);
    try {
      const res = await ipcClient.invoke('documents:getPdfBase64', {
        versionId: latestVersion.id,
        docType: tab === 'resume' ? 'resume' : 'cover_letter',
      });
      downloadBase64File(res.base64, res.fileName, res.mimeType);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not download PDF.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Live Resume Preview"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl h-[86vh] flex flex-col rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden"
          >
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--border)] bg-[var(--background)]/60">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  {isBuildingThisJob ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)] shrink-0" />
                  ) : (
                    <Eye className="h-4 w-4 text-[var(--accent)] shrink-0" />
                  )}
                  <h2 className="text-sm font-semibold truncate">
                    {isBuildingThisJob ? 'Live Resume Building Preview' : 'Live Resume Preview'}
                  </h2>
                  {latestVersion && (
                    <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)]">
                      v{latestVersion.versionNumber}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--muted-foreground)] truncate">
                  {resolvedTarget
                    ? `${resolvedTarget.title ?? `Job #${resolvedTarget.jobId}`}${resolvedTarget.company ? ` · ${resolvedTarget.company}` : ''}`
                    : 'Most recent tailored resume'}
                  {latestVersion ? (
                    <>
                      {' · '}
                      <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">
                        {Math.round(latestVersion.atsScore)}/100 ATS
                      </span>
                      {' · '}
                      <span
                        className={cn(
                          latestVersion.truthfulness.passed
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        )}
                      >
                        {latestVersion.truthfulness.passed
                          ? 'Truthfulness passed'
                          : `${latestVersion.truthfulness.violations.length} flag(s)`}
                      </span>
                    </>
                  ) : null}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {resolvedTarget && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => void loadVersions(resolvedTarget.jobId)}
                    title="Refresh live preview"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                  </Button>
                )}
                {latestVersion && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={downloading}
                    onClick={() => void handleDownloadPdf()}
                  >
                    {downloading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    PDF
                  </Button>
                )}
                {resolvedTarget && onOpenStudio && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => {
                      onClose();
                      onOpenStudio(resolvedTarget.jobId);
                    }}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Resume Studio
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0"
                  onClick={onClose}
                  aria-label="Close live resume preview"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {/* Sub-bar: Tabs & Live status */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-[var(--border)] bg-[var(--card)]">
              <div className="flex items-center gap-1 p-0.5 rounded-md bg-[var(--secondary)]">
                <button
                  type="button"
                  onClick={() => setTab('resume')}
                  className={cn(
                    'px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors',
                    tab === 'resume'
                      ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  )}
                >
                  Tailored Resume
                </button>
                <button
                  type="button"
                  onClick={() => setTab('cover_letter')}
                  className={cn(
                    'px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors',
                    tab === 'cover_letter'
                      ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  )}
                >
                  Cover Letter
                </button>
              </div>

              {isBuildingThisJob ? (
                <div className="flex items-center gap-1.5 text-xs text-[var(--accent)] font-medium">
                  <Sparkles className="h-3.5 w-3.5 animate-pulse" />
                  Building tailored draft · auto-refreshing
                </div>
              ) : latestVersion ? (
                <div className="flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
                  {latestVersion.truthfulness.passed ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
                  )}
                  <span>
                    {latestVersion.templateId} · {latestVersion.iterationsRun} pass(es)
                  </span>
                </div>
              ) : null}
            </div>

            {/* Content Area */}
            <div className="flex-1 min-h-0 overflow-hidden bg-[var(--secondary)]/40 p-3">
              {error && (
                <div className="mb-2 rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  {error}
                </div>
              )}

              {loading && !latestVersion ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-center">
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
                  <p className="text-sm font-medium">Loading live resume preview…</p>
                </div>
              ) : latestVersion && htmlDoc ? (
                <div className="h-full w-full rounded-lg overflow-hidden bg-white shadow-sm ring-1 ring-black/5">
                  <iframe
                    title={tab === 'resume' ? 'Live Tailored Resume Preview' : 'Live Cover Letter Preview'}
                    srcDoc={htmlDoc}
                    sandbox=""
                    className="w-full h-full border-0 bg-white block"
                  />
                </div>
              ) : latestVersion && tab === 'cover_letter' ? (
                <div className="h-full overflow-y-auto rounded-lg bg-white text-neutral-900 p-6 shadow-sm ring-1 ring-black/5 text-sm leading-relaxed whitespace-pre-wrap">
                  {latestVersion.coverLetterText || 'No cover letter generated for this version.'}
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center gap-2.5 text-center px-6">
                  {isBuildingThisJob ? (
                    <>
                      <Loader2 className="h-7 w-7 animate-spin text-[var(--accent)]" />
                      <div className="text-sm font-semibold">
                        Tailoring 90+ ATS resume for {resolvedTarget?.company ?? 'this role'}…
                      </div>
                      <p className="text-xs text-[var(--muted-foreground)] max-w-md">
                        Matching your verified profile, skills, and projects against the job description. This preview updates automatically as soon as the draft finishes rendering.
                      </p>
                    </>
                  ) : (
                    <>
                      <FileText className="h-7 w-7 text-[var(--muted-foreground)]" />
                      <div className="text-sm font-semibold">No tailored resume built yet</div>
                      <p className="text-xs text-[var(--muted-foreground)] max-w-md">
                        Start Auto-Apply or open Resume Studio to generate a tailored resume and watch it appear here.
                      </p>
                    </>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
