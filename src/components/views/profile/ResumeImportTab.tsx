import { useState, type ChangeEvent } from 'react';
import { CheckCircle2, FileUp, Loader2, AlertCircle } from 'lucide-react';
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

interface ResumeImportTabProps {
  currentProfile: CandidateProfile;
  onApplyDraft: (draft: ParsedResumeDraft) => Promise<void>;
}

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

export function ResumeImportTab({ currentProfile, onApplyDraft }: ResumeImportTabProps) {
  const [parsing, setParsing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ fileName: string; chars: number; provider: string } | null>(
    null
  );
  const [draft, setDraft] = useState<ParsedResumeDraft | null>(null);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setParsing(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const base64Content = await fileToBase64(file);
      const res = await ipcClient.invoke('resume:parse', {
        fileName: file.name,
        mimeType: file.type,
        base64Content,
      });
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

  const handleApply = async () => {
    if (!draft) return;
    setApplying(true);
    setError(null);
    try {
      await onApplyDraft(draft);
      setSuccessMsg(
        `Applied ${draft.skills.length} skills, ${draft.experience.length} roles, and ${draft.projects.length} projects to your Profile & Vault.`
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
          <CardTitle>Import Resume (PDF, DOCX, or Text)</CardTitle>
          <CardDescription>
            Extracts text locally and parses structured JSON using your active LLM provider. Nothing
            is saved until you review and approve the extracted fields below.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 border border-dashed border-[var(--border)] rounded-md p-5 bg-[var(--background)]">
            <FileUp className="h-6 w-6 text-[var(--accent)] shrink-0" />
            <div className="flex-1 min-w-0">
              <Label htmlFor="resume-file-input" className="block mb-1">
                Select Resume File (.pdf, .docx, .txt)
              </Label>
              <Input
                id="resume-file-input"
                type="file"
                accept=".pdf,.docx,.txt,.md"
                onChange={handleFileChange}
                disabled={parsing}
                className="cursor-pointer"
              />
            </div>
            {parsing && (
              <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)] shrink-0">
                <Loader2 className="h-4 w-4 animate-spin" />
                Extracting &amp; parsing...
              </div>
            )}
          </div>

          {error && (
            <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {draft && (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
            <div>
              <CardTitle>Review &amp; Edit Parsed Resume</CardTitle>
              <CardDescription>
                {meta
                  ? `${meta.fileName} · ${meta.chars.toLocaleString()} chars extracted · Parsed by ${meta.provider}`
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
                {draft.experience.map((exp, i) => (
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
                ))}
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
