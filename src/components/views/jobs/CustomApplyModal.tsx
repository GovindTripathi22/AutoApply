import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  FileText,
  Loader2,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  formatRelativePostedTime,
  type NormalizedJobRecord,
  type ResumeTemplateId,
  type SlmDraftTone,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

interface CustomApplyModalProps {
  job: NormalizedJobRecord | null;
  onClose: () => void;
  onApplied: (message: string) => Promise<void>;
  onOpenFullTailor?: (jobId: number) => void;
}

const TONES: Array<{ id: SlmDraftTone; label: string }> = [
  { id: 'concise', label: 'Concise' },
  { id: 'technical', label: 'Technical' },
  { id: 'warm', label: 'Warm' },
];

export function CustomApplyModal({
  job,
  onClose,
  onApplied,
  onOpenFullTailor,
}: CustomApplyModalProps) {
  const [templateId, setTemplateId] = useState<ResumeTemplateId>('classic-ats');
  const [tone, setTone] = useState<SlmDraftTone>('concise');
  const [customAngle, setCustomAngle] = useState('');
  const [coverLetter, setCoverLetter] = useState('');
  const [draftEngine, setDraftEngine] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<{
    atsScore: number;
    message: string;
    status: string;
  } | null>(null);

  useEffect(() => {
    if (!job) return;
    setTemplateId('classic-ats');
    setTone('concise');
    setCustomAngle('');
    setCoverLetter('');
    setDraftEngine(null);
    setErrorMsg(null);
    setResult(null);
  }, [job]);

  if (!job) return null;

  const postedRelative = formatRelativePostedTime(job.postedAt, job.discoveredAt);

  const handleDraftWithSlm = async () => {
    setDrafting(true);
    setErrorMsg(null);
    try {
      const res = await ipcClient.invoke('slm:draftEmail', {
        task: 'cover_letter',
        company: job.company,
        roleTitle: job.title,
        tone,
        context: job.description.slice(0, 1200),
        customAngle: customAngle.trim() || undefined,
      });
      setCoverLetter(res.body);
      setDraftEngine(`${res.engineUsed} · ${res.latencyMs}ms`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDrafting(false);
    }
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await ipcClient.invoke('apply:applySingleCustom', {
        jobId: job.id,
        templateId,
        customAngle: customAngle.trim() || undefined,
        customCoverLetter: coverLetter.trim() || undefined,
      });
      setResult({
        atsScore: res.atsScore,
        message: res.message,
        status: res.queueItem.status,
      });
      await onApplied(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Custom apply for ${job.title} at ${job.company}`}
    >
      <div className="aa-enter w-full max-w-2xl max-h-[90vh] flex flex-col rounded-lg border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-xl overflow-hidden">
        {(drafting || submitting) && <div className="h-1 w-full google-aurora-bar shrink-0" />}

        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--border)] shrink-0">
          <div className="min-w-0">
            <div className="text-xs text-[var(--muted-foreground)] flex flex-wrap items-center gap-2">
              <span className="font-medium text-[var(--accent)]">Custom Apply</span>
              <span aria-hidden="true">·</span>
              <span>{job.company}</span>
              <span aria-hidden="true">·</span>
              <span>{postedRelative}</span>
            </div>
            <h2 className="text-lg font-semibold leading-snug mt-0.5 truncate">{job.title}</h2>
            <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
              {job.location} · {job.remoteType === 'unknown' ? 'Flexible' : job.remoteType}
              {job.matchScore !== null ? ` · ${Math.round(job.matchScore)}% fit` : ''}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Close custom apply dialog"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {result && (
            <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs space-y-1">
              <div className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>Custom Application Processed · ATS {Math.round(result.atsScore)}/100</span>
              </div>
              <p className="text-[var(--foreground)] leading-relaxed">{result.message}</p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="custom-apply-template" className="text-xs">
                ATS Resume Template
              </Label>
              <Select
                id="custom-apply-template"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value as ResumeTemplateId)}
              >
                <option value="classic-ats">Classic ATS (Recommended)</option>
                <option value="modern-ats">Modern Clean ATS</option>
                <option value="compact-ats">Compact 1-Page ATS</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Local SLM Writing Tone</Label>
              <div className="flex items-center gap-1 p-1 rounded-md bg-[var(--secondary)]">
                {TONES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTone(t.id)}
                    className={cn(
                      'flex-1 px-2.5 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer',
                      tone === t.id
                        ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                        : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="custom-apply-angle" className="text-xs">
              Specific Angle to Highlight (optional)
            </Label>
            <Input
              id="custom-apply-angle"
              value={customAngle}
              onChange={(e) => setCustomAngle(e.target.value)}
              placeholder="e.g. Emphasize my TypeScript full-stack projects and 2027 CS fresher availability"
              className="text-xs"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Label htmlFor="custom-apply-cover" className="text-xs block">
                  Tailored Cover Note (Verified Profile Only)
                </Label>
                {draftEngine && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--muted-foreground)] mt-0.5">
                    <Cpu className="h-3 w-3 text-[var(--accent)] shrink-0" />
                    <span className="truncate">{draftEngine}</span>
                  </span>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs shrink-0"
                onClick={() => void handleDraftWithSlm()}
                disabled={drafting || submitting}
              >
                {drafting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                )}
                Draft with Local SLM
              </Button>
            </div>

            <Textarea
              id="custom-apply-cover"
              rows={8}
              value={coverLetter}
              onChange={(e) => setCoverLetter(e.target.value)}
              placeholder="Click 'Draft with Local SLM' to write a custom, zero-fabrication note for this specific role — or leave blank to auto-tailor during apply."
              className={cn('text-xs leading-relaxed', drafting && 'google-shimmer')}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-[var(--border)] bg-[var(--background)] shrink-0">
          <div className="flex items-center gap-2">
            {onOpenFullTailor && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  onClose();
                  onOpenFullTailor(job.id);
                }}
              >
                <FileText className="h-3.5 w-3.5" />
                Full Resume Studio
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={submitting}>
              {result ? 'Done' : 'Cancel'}
            </Button>
            <Button
              variant="accent"
              size="sm"
              onClick={() => void handleSubmit()}
              disabled={submitting}
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {submitting ? 'Tailoring & Applying...' : 'Apply to This Job'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
