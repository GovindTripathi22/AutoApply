import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Sparkles,
} from 'lucide-react';
import type {
  CandidateProfile,
  ParsedResumeDraft,
  SkillCategory,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

interface ResumeImportTabProps {
  currentProfile: CandidateProfile;
  onApplyDraft: (draft: ParsedResumeDraft) => Promise<void>;
  onGoToPreferences?: () => void;
  onGoToDashboard?: () => void;
}

const SCAN_STAGES = [
  'Reading document structure and contact headers...',
  'Detecting education, graduation year & coursework...',
  'Extracting technical skills, tools & frameworks...',
  'Structuring projects & achievements cleanly...',
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

export function ResumeImportTab({
  currentProfile,
  onApplyDraft,
  onGoToPreferences,
  onGoToDashboard,
}: ResumeImportTabProps) {
  const [parsing, setParsing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [scanStageIdx, setScanStageIdx] = useState(0);
  const [scanningFileName, setScanningFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ fileName: string; chars: number; provider: string } | null>(
    null
  );
  const [draft, setDraft] = useState<ParsedResumeDraft | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!parsing) {
      setScanStageIdx(0);
      return;
    }
    const interval = setInterval(() => {
      setScanStageIdx((prev) => (prev + 1) % SCAN_STAGES.length);
    }, 650);
    return () => clearInterval(interval);
  }, [parsing]);

  const MAX_RESUME_BYTES = 10 * 1024 * 1024;

  const processFile = async (file: File) => {
    if (file.size > MAX_RESUME_BYTES) {
      setError(
        `Resume file "${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Maximum supported size is 10 MB.`
      );
      return;
    }
    setParsing(true);
    setScanningFileName(file.name);
    setError(null);
    setSuccessMsg(null);
    const startedAt = Date.now();
    try {
      const base64Content = await fileToBase64(file);
      const res = await ipcClient.invoke('resume:parse', {
        fileName: file.name,
        mimeType: file.type,
        base64Content,
      });

      // Keep the luminous scan animation visible cleanly for at least 1.1s
      const elapsed = Date.now() - startedAt;
      if (elapsed < 1100) {
        await new Promise((r) => setTimeout(r, 1100 - elapsed));
      }

      setDraft(res.draft);
      setMeta({
        fileName: file.name,
        chars: res.extractedCharacters,
        provider: res.providerUsed,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processFile(file);
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !parsing) {
      await processFile(file);
    }
  };

  const handleApply = async () => {
    if (!draft) return;
    setApplying(true);
    setError(null);
    try {
      await onApplyDraft(draft);
      setSuccessMsg(
        `Saved ${draft.skills.length} skills, ${draft.education.length} education item(s), ${draft.experience.length} role(s), and ${draft.projects.length} project(s) to your profile.`
      );
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
            Smart Resume Scanner (.pdf, .docx, or .txt)
          </CardTitle>
          <CardDescription>
            Drop or upload your resume — AutoApply automatically detects your name, graduation year,
            skills, projects, and experience locally before saving.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {parsing ? (
            <div
              data-testid="resume-scan-animation"
              className="google-prism-border relative rounded-xl border border-[var(--border)] p-8 text-center space-y-5"
            >
              <div className="resume-scan-beam pointer-events-none absolute inset-y-0 left-0 w-1/2" />

              <div className="relative mx-auto w-20 h-20 flex items-center justify-center">
                <div className="google-prism-ring absolute inset-0 rounded-full opacity-90 blur-[1px]" />
                <div className="relative z-10 w-[72px] h-[72px] rounded-full bg-[var(--card)] flex items-center justify-center shadow-sm">
                  <FileText className="h-7 w-7 text-[var(--accent)]" />
                </div>
              </div>

              <div className="relative z-10 space-y-2">
                <div className="flex items-center justify-center gap-2" aria-hidden="true">
                  <span className="google-dot-1 h-2.5 w-2.5 rounded-full bg-[#4285f4]" />
                  <span className="google-dot-2 h-2.5 w-2.5 rounded-full bg-[#ea4335]" />
                  <span className="google-dot-3 h-2.5 w-2.5 rounded-full bg-[#fbbc05]" />
                  <span className="google-dot-4 h-2.5 w-2.5 rounded-full bg-[#34a853]" />
                </div>
                <div className="text-base font-semibold text-[var(--foreground)]">
                  Analyzing {scanningFileName ?? 'your resume'}
                </div>
                <div className="text-xs text-[var(--muted-foreground)] font-medium">
                  {SCAN_STAGES[scanStageIdx]}
                </div>
              </div>

              <div className="relative z-10 max-w-md mx-auto grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11px]">
                {['Contact', 'Education', 'Skills', 'Projects'].map((step, i) => (
                  <div
                    key={step}
                    className={cn(
                      'rounded-md border px-2 py-1.5 font-medium transition-colors',
                      i <= scanStageIdx
                        ? 'border-blue-500/40 bg-[var(--card)] text-[var(--foreground)]'
                        : 'border-[var(--border)] bg-[var(--card)]/60 text-[var(--muted-foreground)]'
                    )}
                  >
                    {step}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div
              onDragEnter={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => void handleDrop(e)}
              className={cn(
                'relative rounded-xl border-2 border-dashed p-6 sm:p-8 transition-all bg-[var(--background)]',
                dragActive
                  ? 'border-[#4285f4] google-prism-border scale-[1.005]'
                  : 'border-[var(--border)] hover:border-[var(--accent)]/60'
              )}
            >
              <div className="flex flex-col sm:flex-row sm:items-center gap-5">
                <div className="h-14 w-14 rounded-2xl bg-[var(--card)] border border-[var(--border)] flex items-center justify-center shrink-0 shadow-xs">
                  <FileUp className="h-6 w-6 text-[var(--accent)]" />
                </div>
                <div className="flex-1 min-w-0 space-y-1.5">
                  <Label htmlFor="resume-file-input" className="text-sm font-semibold block">
                    Drop your resume here, or choose a file (.pdf, .docx, .txt)
                  </Label>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Works offline with local extraction + AI enrichment when available. Your file
                    never leaves your computer.
                  </p>
                  <div className="pt-1">
                    <Input
                      ref={fileInputRef}
                      id="resume-file-input"
                      type="file"
                      accept=".pdf,.docx,.txt,.md"
                      onChange={handleFileChange}
                      disabled={parsing}
                      className="cursor-pointer max-w-md"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 text-xs text-emerald-800 dark:text-emerald-200 space-y-3">
              <div className="flex items-start gap-2 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                <span>{successMsg}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onGoToPreferences && (
                  <Button variant="outline" size="sm" onClick={onGoToPreferences}>
                    Review Target Roles &amp; Preferences
                  </Button>
                )}
                {onGoToDashboard && (
                  <Button variant="accent" size="sm" onClick={onGoToDashboard}>
                    Go to Home &amp; Start Auto Applying
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {draft && (
        <Card>
          <CardHeader className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 space-y-0">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                Auto-Detected Profile Ready for Review
              </CardTitle>
              <CardDescription>
                {meta
                  ? `${meta.fileName} · ${meta.chars.toLocaleString()} chars scanned · ${draft.skills.length} skills · ${draft.education.length} education · ${draft.projects.length} projects`
                  : 'Inspect every field before saving'}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button variant="outline" size="sm" onClick={() => setDraft(null)}>
                Discard
              </Button>
              <Button variant="accent" size="sm" onClick={handleApply} disabled={applying}>
                {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Apply to Profile &amp; Vault
              </Button>
            </div>
          </CardHeader>

          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="draft-fullname">Full Name</Label>
                <Input
                  id="draft-fullname"
                  value={draft.fullName || currentProfile.fullName}
                  onChange={(e) => setDraft({ ...draft, fullName: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="draft-email">Email</Label>
                <Input
                  id="draft-email"
                  value={draft.email}
                  onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="draft-phone">Phone</Label>
                <Input
                  id="draft-phone"
                  value={draft.phone}
                  onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="draft-location">Location</Label>
                <Input
                  id="draft-location"
                  value={draft.location}
                  onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="draft-headline">Headline</Label>
                <Input
                  id="draft-headline"
                  value={draft.headline}
                  onChange={(e) => setDraft({ ...draft, headline: e.target.value })}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="draft-summary">Summary</Label>
              <Textarea
                id="draft-summary"
                rows={3}
                value={draft.summary}
                onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              />
            </div>

            <div className="space-y-2 border-t border-[var(--border)] pt-4">
              <div className="text-sm font-semibold">
                Extracted Skills ({draft.skills.length})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {draft.skills.map((skill, idx) => (
                  <div
                    key={`${skill.name}-${idx}`}
                    className="flex items-center gap-2 border border-[var(--border)] rounded-md p-2 text-xs"
                  >
                    <Input
                      aria-label={`Skill ${idx + 1} name`}
                      value={skill.name}
                      onChange={(e) => {
                        const next = [...draft.skills];
                        next[idx] = { ...skill, name: e.target.value };
                        setDraft({ ...draft, skills: next });
                      }}
                      className="h-7 text-xs flex-1"
                    />
                    <Input
                      aria-label={`Skill ${idx + 1} category`}
                      value={skill.category}
                      onChange={(e) => {
                        const next = [...draft.skills];
                        next[idx] = {
                          ...skill,
                          category: e.target.value as SkillCategory,
                        };
                        setDraft({ ...draft, skills: next });
                      }}
                      className="h-7 text-xs w-28"
                    />
                    <Input
                      aria-label={`Skill ${idx + 1} years`}
                      type="number"
                      min={0}
                      max={50}
                      value={skill.years}
                      onChange={(e) => {
                        const next = [...draft.skills];
                        next[idx] = { ...skill, years: Number(e.target.value) || 0 };
                        setDraft({ ...draft, skills: next });
                      }}
                      className="h-7 text-xs w-14 font-mono"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-[var(--border)] pt-4">
              <div className="space-y-2">
                <div className="text-sm font-semibold">
                  Experience Entries ({draft.experience.length})
                </div>
                {draft.experience.length === 0 ? (
                  <div className="text-xs text-[var(--muted-foreground)] border border-[var(--border)] rounded-md p-3">
                    No prior work experience entries detected (fresher / student profile).
                  </div>
                ) : (
                  draft.experience.map((exp, i) => (
                    <div
                      key={`${exp.company}-${i}`}
                      className="border border-[var(--border)] rounded-md p-3 text-xs space-y-1"
                    >
                      <div className="font-semibold">
                        {exp.title} · {exp.company}
                      </div>
                      <div className="text-[var(--muted-foreground)] font-mono">
                        {exp.startDate} – {exp.current ? 'Present' : exp.endDate}
                      </div>
                      <div className="text-[var(--muted-foreground)]">
                        {exp.bullets.length} bullet point(s)
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="space-y-2">
                <div className="text-sm font-semibold">
                  Education &amp; Projects ({draft.education.length} edu · {draft.projects.length}{' '}
                  projects)
                </div>
                {draft.education.map((edu, i) => (
                  <div
                    key={`${edu.school}-${i}`}
                    className="border border-[var(--border)] rounded-md p-3 text-xs space-y-0.5"
                  >
                    <div className="font-semibold">{edu.school}</div>
                    <div className="text-[var(--muted-foreground)]">
                      {edu.degree} {edu.field} · {edu.startDate}–{edu.endDate}
                    </div>
                  </div>
                ))}
                {draft.projects.map((proj, i) => (
                  <div
                    key={`${proj.title}-${i}`}
                    className="border border-[var(--border)] rounded-md p-3 text-xs space-y-0.5"
                  >
                    <div className="font-semibold">{proj.title}</div>
                    <div className="text-[var(--muted-foreground)]">{proj.oneLineSummary}</div>
                  </div>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
