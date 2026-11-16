import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  FlaskConical,
  GitCompare,
  ListChecks,
  Loader2,
  PencilLine,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  DocumentJobSummary,
  DocumentVersionRecord,
  ResumeTemplateId,
  TailoredResumeContent,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ApplyQueuePanel } from './applications/ApplyQueuePanel';
import { DocumentDiffViewer } from './applications/DocumentDiffViewer';

interface ApplicationsViewProps {
  initialJobId?: number | null;
  onRefreshStats: () => Promise<void>;
  onNavigateToJobs: () => void;
}

type StudioTab = 'resume' | 'cover_letter' | 'diff' | 'edit';
type ViewSectionTab = 'studio' | 'queue' | 'tracker';

const TEMPLATE_OPTIONS: Array<{ id: ResumeTemplateId; label: string; desc: string }> = [
  { id: 'classic-ats', label: 'Classic ATS (Serif)', desc: 'Traditional Georgia serif single-column' },
  { id: 'modern-ats', label: 'Modern ATS (Sans)', desc: 'Crisp Arial/Helvetica single-column' },
  { id: 'compact-ats', label: 'Compact ATS (Dense)', desc: 'Tighter spacing for strict 1-page fit' },
];

export function ApplicationsView({
  initialJobId,
  onRefreshStats,
  onNavigateToJobs,
}: ApplicationsViewProps) {
  const [sectionTab, setSectionTab] = useState<ViewSectionTab>('studio');
  const [queueCount, setQueueCount] = useState(0);
  const [summaries, setSummaries] = useState<DocumentJobSummary[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<number | null>(initialJobId ?? null);
  const [versions, setVersions] = useState<DocumentVersionRecord[]>([]);
  const [selectedVersionId, setSelectedVersionId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<StudioTab>('resume');

  const [templateId, setTemplateId] = useState<ResumeTemplateId>('classic-ats');
  const [customInstructions, setCustomInstructions] = useState('');
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [approving, setApproving] = useState(false);
  const [queuingApply, setQueuingApply] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Manual edit state
  const [editSummary, setEditSummary] = useState('');
  const [editSkillsCsv, setEditSkillsCsv] = useState('');
  const [editResumeDraft, setEditResumeDraft] = useState<TailoredResumeContent | null>(null);
  const [editCoverLetter, setEditCoverLetter] = useState('');

  const loadSummaries = useCallback(async () => {
    try {
      const [res, qRes] = await Promise.all([
        ipcClient.invoke('documents:listRecent', {
          limit: 200,
          priorityJobId: initialJobId ?? undefined,
        }),
        ipcClient.invoke('apply:listQueue', { limit: 150 }),
      ]);
      setSummaries(res.summaries);
      setQueueCount(qRes.items.length);
      setSelectedJobId((prev) => {
        if (initialJobId && res.summaries.some((s) => s.job.id === initialJobId)) {
          return initialJobId;
        }
        if (prev && res.summaries.some((s) => s.job.id === prev)) {
          return prev;
        }
        return res.summaries[0]?.job.id ?? null;
      });
    } finally {
      setLoading(false);
    }
  }, [initialJobId]);

  const loadVersionsForJob = useCallback(async (jobId: number) => {
    const res = await ipcClient.invoke('documents:listForJob', { jobId });
    setVersions(res.versions);
    if (res.versions.length > 0) {
      const preferred = res.versions.find((v) => v.approved) ?? res.versions[0];
      setSelectedVersionId(preferred.id);
      setTemplateId(preferred.templateId);
    } else {
      setSelectedVersionId(null);
    }
  }, []);

  useEffect(() => {
    void loadSummaries();
  }, [loadSummaries]);

  useEffect(() => {
    if (initialJobId) {
      setSelectedJobId(initialJobId);
    }
  }, [initialJobId]);

  useEffect(() => {
    if (selectedJobId !== null) {
      void loadVersionsForJob(selectedJobId);
    } else {
      setVersions([]);
      setSelectedVersionId(null);
    }
  }, [selectedJobId, loadVersionsForJob]);

  const selectedSummary = useMemo(
    () => summaries.find((s) => s.job.id === selectedJobId) ?? null,
    [summaries, selectedJobId]
  );

  const activeVersion = useMemo(
    () => versions.find((v) => v.id === selectedVersionId) ?? versions[0] ?? null,
    [versions, selectedVersionId]
  );

  useEffect(() => {
    if (!activeVersion) {
      setEditResumeDraft(null);
      setEditSummary('');
      setEditSkillsCsv('');
      setEditCoverLetter('');
      return;
    }
    setEditResumeDraft(activeVersion.resumeContent);
    setEditSummary(activeVersion.resumeContent.summary);
    setEditSkillsCsv(activeVersion.resumeContent.skills.join(', '));
    setEditCoverLetter(activeVersion.coverLetterText);
  }, [activeVersion]);

  const handleGenerate = async () => {
    if (!selectedJobId) return;
    setGenerating(true);
    setNotice(null);
    try {
      const created = await ipcClient.invoke('documents:generate', {
        jobId: selectedJobId,
        templateId,
        customInstructions,
        maxIterations: 3,
      });
      await Promise.all([loadVersionsForJob(selectedJobId), loadSummaries(), onRefreshStats()]);
      setSelectedVersionId(created.id);
      setActiveTab('resume');
      setNotice(
        `Generated v${created.versionNumber} (${created.templateId}) in ${created.iterationsRun} pass(es) — ATS ${created.atsScore}/100, Truthfulness: ${created.truthfulness.passed ? 'Passed' : `${created.truthfulness.violations.length} flag(s)`}.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveManualEdit = async () => {
    if (!selectedJobId || !editResumeDraft) return;
    setSavingEdit(true);
    setNotice(null);
    try {
      const updatedResume: TailoredResumeContent = {
        ...editResumeDraft,
        summary: editSummary.trim(),
        skills: editSkillsCsv
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
      const created = await ipcClient.invoke('documents:saveManualEdit', {
        jobId: selectedJobId,
        templateId,
        resumeContent: updatedResume,
        coverLetterText: editCoverLetter,
      });
      await Promise.all([loadVersionsForJob(selectedJobId), loadSummaries(), onRefreshStats()]);
      setSelectedVersionId(created.id);
      setActiveTab('resume');
      setNotice(
        `Saved manual edit as v${created.versionNumber} — ATS ${created.atsScore}/100, Truthfulness: ${created.truthfulness.passed ? 'Passed' : 'Violations detected'}.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleApprove = async () => {
    if (!activeVersion || !selectedJobId) return;
    setApproving(true);
    try {
      await ipcClient.invoke('documents:approveVersion', { versionId: activeVersion.id });
      await Promise.all([loadVersionsForJob(selectedJobId), loadSummaries(), onRefreshStats()]);
      setNotice(`Approved v${activeVersion.versionNumber} for submission.`);
    } finally {
      setApproving(false);
    }
  };

  const handleDownloadPdf = async (docType: 'resume' | 'cover_letter') => {
    if (!activeVersion) return;
    const res = await ipcClient.invoke('documents:getPdfBase64', {
      versionId: activeVersion.id,
      docType,
    });
    const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: res.mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = res.fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyCoverLetter = async () => {
    if (!activeVersion) return;
    await navigator.clipboard.writeText(activeVersion.coverLetterText);
    setNotice('Copied cover letter plain text to clipboard.');
  };

  const handleQueueApply = async (dryRun: boolean) => {
    if (!selectedJobId || !activeVersion) return;
    setQueuingApply(true);
    setNotice(null);
    try {
      const item = await ipcClient.invoke('apply:enqueue', {
        jobId: selectedJobId,
        documentVersionId: activeVersion.id,
        dryRun,
        priority: 60,
      });
      await Promise.all([loadSummaries(), onRefreshStats()]);
      setSectionTab('queue');
      setNotice(
        `Enqueued #${item.id} (${item.sourceKey} · mode: ${item.mode}${item.dryRun ? ' · DRY RUN' : ''}) for ${item.jobCompany}.`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setQueuingApply(false);
    }
  };

  const coverWordCount = useMemo(() => {
    if (!activeVersion) return 0;
    return activeVersion.coverLetterText.trim().split(/\s+/).filter(Boolean).length;
  }, [activeVersion]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Applications &amp; Apply Engine</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            ATS-safe tailored resumes &amp; cover letters, multi-strategy Apply Queue, safety rails,
            and outcome tracking.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
            <button
              type="button"
              onClick={() => setSectionTab('studio')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm cursor-pointer transition-colors ${
                sectionTab === 'studio'
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              Tailoring Studio
            </button>
            <button
              type="button"
              onClick={() => setSectionTab('queue')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm cursor-pointer transition-colors ${
                sectionTab === 'queue'
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              Apply Queue ({queueCount})
            </button>
            <button
              type="button"
              onClick={() => setSectionTab('tracker')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm cursor-pointer transition-colors ${
                sectionTab === 'tracker'
                  ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              Tracker
            </button>
          </div>
          <Button variant="outline" size="sm" onClick={onNavigateToJobs}>
            Browse Discovered Jobs
          </Button>
        </div>
      </div>

      {sectionTab !== 'studio' ? (
        <ApplyQueuePanel
          modeTab={sectionTab}
          onRefreshStats={async () => {
            await Promise.all([loadSummaries(), onRefreshStats()]);
          }}
          onOpenJobDocs={(jobId) => {
            setSelectedJobId(jobId);
            setSectionTab('studio');
          }}
        />
      ) : (
        <>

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

      {loading ? (
        <div className="h-48 rounded-lg bg-[var(--secondary)] animate-pulse" />
      ) : summaries.length === 0 ? (
        <Card>
          <CardContent className="py-14 text-center space-y-3">
            <div className="text-sm font-medium">No eligible or review-approved jobs ready yet</div>
            <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
              Discover and score jobs in Jobs Discovery (or approve borderline roles in Review Queue)
              before tailoring resumes and cover letters.
            </p>
            <Button variant="accent" size="sm" onClick={onNavigateToJobs}>
              Open Jobs Discovery
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Job Queue List */}
          <Card className="lg:col-span-4">
            <CardHeader className="pb-3">
              <CardTitle>Eligible Roles ({summaries.length})</CardTitle>
              <CardDescription>Select a job to tailor or inspect document versions</CardDescription>
            </CardHeader>
            <CardContent className="p-0 divide-y divide-[var(--border)] max-h-[700px] overflow-y-auto">
              {summaries.map((item) => {
                const isSelected = item.job.id === selectedJobId;
                return (
                  <button
                    key={item.job.id}
                    type="button"
                    onClick={() => setSelectedJobId(item.job.id)}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--secondary)] border-l-2 border-[var(--accent)]'
                        : 'hover:bg-[var(--secondary)]/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold truncate">{item.job.title}</div>
                        <div className="text-xs text-[var(--muted-foreground)] truncate">
                          {item.job.company} · {item.job.location}
                        </div>
                      </div>
                      <span className="text-xs font-mono tabular-nums font-semibold shrink-0">
                        {item.job.matchScore !== null ? `${Math.round(item.job.matchScore)}%` : '--'}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-[var(--muted-foreground)]">
                      <span>
                        {item.versionCount > 0
                          ? `${item.versionCount} ver · ATS ${item.latestVersion?.atsScore ?? 0}`
                          : 'No docs yet'}
                      </span>
                      {item.latestVersion?.approved && (
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                          Approved
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </CardContent>
          </Card>

          {/* Studio Main Workspace */}
          <div className="lg:col-span-8 space-y-4">
            {selectedSummary && (
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0">
                      <CardTitle className="truncate">{selectedSummary.job.title}</CardTitle>
                      <CardDescription>
                        {selectedSummary.job.company} · {selectedSummary.job.location} · Match{' '}
                        {Math.round(selectedSummary.job.matchScore ?? 0)}/100
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        variant="accent"
                        size="sm"
                        onClick={handleGenerate}
                        disabled={generating}
                      >
                        {generating ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        {versions.length > 0 ? 'Regenerate' : 'Generate Tailored Docs'}
                      </Button>
                      {activeVersion && (
                        <>
                          <Button
                            variant={activeVersion.approved ? 'outline' : 'secondary'}
                            size="sm"
                            onClick={handleApprove}
                            disabled={approving || activeVersion.approved || !activeVersion.truthfulness.passed}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {activeVersion.approved ? 'Approved' : 'Approve Version'}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleQueueApply(true)}
                            disabled={queuingApply}
                          >
                            <FlaskConical className="h-3.5 w-3.5" />
                            Dry-Run Apply
                          </Button>
                          <Button
                            variant="accent"
                            size="sm"
                            onClick={() => void handleQueueApply(false)}
                            disabled={queuingApply}
                          >
                            {queuingApply ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            Queue Apply
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4 pt-0">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-[var(--muted-foreground)]">
                        ATS Resume Template
                      </span>
                      <Select
                        value={templateId}
                        onChange={(e) => setTemplateId(e.target.value as ResumeTemplateId)}
                        aria-label="ATS Resume Template"
                      >
                        {TEMPLATE_OPTIONS.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label} — {t.desc}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-[var(--muted-foreground)]">
                        Tailoring Focus Note (Optional)
                      </span>
                      <Input
                        value={customInstructions}
                        onChange={(e) => setCustomInstructions(e.target.value)}
                        placeholder="e.g., Emphasize SQLite performance & Playwright automation"
                        aria-label="Tailoring Focus Note"
                      />
                    </label>
                  </div>

                  {versions.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {versions.map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => setSelectedVersionId(v.id)}
                            className={`px-2.5 py-1 rounded text-xs font-mono cursor-pointer border transition-colors ${
                              activeVersion?.id === v.id
                                ? 'bg-[var(--accent)] text-[var(--accent-foreground)] border-[var(--accent)]'
                                : 'bg-[var(--background)] border-[var(--border)] text-[var(--foreground)] hover:bg-[var(--secondary)]'
                            }`}
                          >
                            v{v.versionNumber} · {v.atsScore}
                            {v.approved ? ' ★' : ''}
                            {v.editedManually ? ' (edit)' : ''}
                          </button>
                        ))}
                      </div>

                      {activeVersion && (
                        <div className="flex items-center gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleDownloadPdf('resume')}
                          >
                            <Download className="h-3.5 w-3.5" />
                            Resume PDF
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleDownloadPdf('cover_letter')}
                          >
                            <Download className="h-3.5 w-3.5" />
                            Cover Letter PDF
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {!activeVersion ? (
              <Card>
                <CardContent className="py-12 text-center space-y-3">
                  <FileText className="h-8 w-8 mx-auto text-[var(--muted-foreground)]" />
                  <div className="text-sm font-medium">No generated documents for this role yet</div>
                  <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
                    Click <strong>Generate Tailored Docs</strong> above to rewrite your summary and
                    STAR bullets, verify zero fabrication, render ATS-safe PDFs via Playwright, and
                    run the local ATS scorer loop (target ≥85).
                  </p>
                </CardContent>
              </Card>
            ) : (
              <Card>
                <div className="px-5 pt-3 border-b border-[var(--border)] flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setActiveTab('resume')}
                    className={`pb-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                      activeTab === 'resume'
                        ? 'border-[var(--accent)] text-[var(--foreground)]'
                        : 'border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Resume &amp; ATS Score
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('cover_letter')}
                    className={`pb-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                      activeTab === 'cover_letter'
                        ? 'border-[var(--accent)] text-[var(--foreground)]'
                        : 'border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Cover Letter ({coverWordCount}w)
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('diff')}
                    className={`pb-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                      activeTab === 'diff'
                        ? 'border-[var(--accent)] text-[var(--foreground)]'
                        : 'border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    <GitCompare className="h-3.5 w-3.5" />
                    Version Diff
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('edit')}
                    className={`pb-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                      activeTab === 'edit'
                        ? 'border-[var(--accent)] text-[var(--foreground)]'
                        : 'border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    <PencilLine className="h-3.5 w-3.5" />
                    Manual Edit
                  </button>
                </div>

                <CardContent className="p-5">
                  {activeTab === 'resume' && (
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                      {/* ATS Safe Resume Document Preview */}
                      <div className="xl:col-span-7 bg-white text-neutral-900 border border-[var(--border)] rounded-md p-6 shadow-xs space-y-4 text-xs leading-relaxed">
                        <div className="border-b border-neutral-300 pb-2.5">
                          <div className="text-lg font-bold text-black">
                            {activeVersion.resumeContent.fullName}
                          </div>
                          {activeVersion.resumeContent.headline && (
                            <div className="font-semibold text-neutral-800">
                              {activeVersion.resumeContent.headline}
                            </div>
                          )}
                          <div className="text-[11px] text-neutral-600 mt-0.5">
                            {[
                              activeVersion.resumeContent.email,
                              activeVersion.resumeContent.phone,
                              activeVersion.resumeContent.location,
                              ...activeVersion.resumeContent.links,
                            ]
                              .filter(Boolean)
                              .join(' | ')}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wider border-b border-neutral-800 pb-0.5 mb-1.5">
                            Summary
                          </div>
                          <p>{activeVersion.resumeContent.summary}</p>
                        </div>

                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wider border-b border-neutral-800 pb-0.5 mb-1.5">
                            Skills
                          </div>
                          <p>{activeVersion.resumeContent.skills.join(', ')}</p>
                        </div>

                        {activeVersion.resumeContent.experience.length > 0 && (
                          <div>
                            <div className="text-[11px] font-bold uppercase tracking-wider border-b border-neutral-800 pb-0.5 mb-1.5">
                              Experience
                            </div>
                            <div className="space-y-2.5">
                              {activeVersion.resumeContent.experience.map((exp) => (
                                <div key={exp.id}>
                                  <div className="font-semibold text-black">
                                    {exp.title} — {exp.company}
                                    {exp.location ? ` | ${exp.location}` : ''}
                                  </div>
                                  <div className="text-[11px] text-neutral-600">
                                    {exp.startDate} - {exp.current ? 'Present' : exp.endDate}
                                  </div>
                                  <ul className="list-disc pl-4 mt-1 space-y-0.5">
                                    {exp.bullets.map((b, i) => (
                                      <li key={i}>{b}</li>
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {activeVersion.resumeContent.projects.length > 0 && (
                          <div>
                            <div className="text-[11px] font-bold uppercase tracking-wider border-b border-neutral-800 pb-0.5 mb-1.5">
                              Projects
                            </div>
                            <div className="space-y-2.5">
                              {activeVersion.resumeContent.projects.map((proj) => (
                                <div key={proj.projectId}>
                                  <div className="font-semibold text-black">
                                    {proj.title}
                                    {proj.role ? ` — ${proj.role}` : ''}
                                    {proj.techStackTags.length > 0
                                      ? ` (${proj.techStackTags.join(', ')})`
                                      : ''}
                                  </div>
                                  <ul className="list-disc pl-4 mt-1 space-y-0.5">
                                    {proj.bullets.map((b, i) => (
                                      <li key={i}>{b}</li>
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {activeVersion.resumeContent.education.length > 0 && (
                          <div>
                            <div className="text-[11px] font-bold uppercase tracking-wider border-b border-neutral-800 pb-0.5 mb-1.5">
                              Education
                            </div>
                            <div className="space-y-1">
                              {activeVersion.resumeContent.education.map((edu) => (
                                <div key={edu.id}>
                                  <span className="font-semibold text-black">{edu.school}</span>
                                  {edu.degree ? ` — ${edu.degree} ${edu.field}` : ''} (
                                  {edu.startDate} - {edu.endDate})
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      {/* ATS Score & Truthfulness Panel */}
                      <div className="xl:col-span-5 space-y-4">
                        <div className="border border-[var(--border)] rounded-md p-4 space-y-3">
                          <div className="flex items-baseline justify-between">
                            <div>
                              <div className="text-xs text-[var(--muted-foreground)]">
                                Local Deterministic ATS Score
                              </div>
                              <div className="text-2xl font-bold font-mono tabular-nums mt-0.5">
                                {activeVersion.atsScore}
                                <span className="text-sm font-normal text-[var(--muted-foreground)]">
                                  {' '}
                                  / 100
                                </span>
                              </div>
                            </div>
                            <div className="text-right text-xs font-mono text-[var(--muted-foreground)]">
                              <div>
                                {activeVersion.atsReport.pageCount} /{' '}
                                {activeVersion.atsReport.allowedPages} pg
                              </div>
                              <div>{activeVersion.iterationsRun} iter(s)</div>
                            </div>
                          </div>

                          <div className="space-y-2 text-xs">
                            {(
                              [
                                ['Keyword Coverage', activeVersion.atsReport.breakdown.keywordCoverage],
                                ['Section Presence', activeVersion.atsReport.breakdown.sectionPresence],
                                ['PDF Parseability', activeVersion.atsReport.breakdown.parseability],
                                ['Length Fit', activeVersion.atsReport.breakdown.lengthFit],
                                ['Date Consistency', activeVersion.atsReport.breakdown.dateConsistency],
                                ['Contact Detection', activeVersion.atsReport.breakdown.contactDetection],
                              ] as const
                            ).map(([label, score]) => (
                              <div key={label} className="space-y-1">
                                <div className="flex justify-between">
                                  <span>{label}</span>
                                  <span className="font-mono tabular-nums">{score}/100</span>
                                </div>
                                <div className="h-1.5 bg-[var(--secondary)] rounded-sm overflow-hidden">
                                  <div
                                    className="h-full bg-[var(--accent)]"
                                    style={{ width: `${score}%` }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>

                          {activeVersion.atsReport.breakdown.stuffingPenalty > 0 && (
                            <div className="text-xs text-red-600 dark:text-red-400">
                              Keyword stuffing penalty: -
                              {activeVersion.atsReport.breakdown.stuffingPenalty} pts
                            </div>
                          )}
                        </div>

                        <div className="border border-[var(--border)] rounded-md p-4 space-y-2 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold flex items-center gap-1.5">
                              {activeVersion.truthfulness.passed ? (
                                <>
                                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                                  Truthfulness Guard Passed
                                </>
                              ) : (
                                <>
                                  <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400" />
                                  Truthfulness Violations (
                                  {activeVersion.truthfulness.violations.length})
                                </>
                              )}
                            </span>
                            <span className="font-mono text-[var(--muted-foreground)]">
                              {activeVersion.truthfulness.checkedBy}
                            </span>
                          </div>
                          {!activeVersion.truthfulness.passed && (
                            <ul className="space-y-1 text-red-600 dark:text-red-400">
                              {activeVersion.truthfulness.violations.map((v, idx) => (
                                <li key={idx}>
                                  • [{v.category}] {v.claim}: {v.reason}
                                </li>
                              ))}
                            </ul>
                          )}
                          <div className="text-[var(--muted-foreground)]">
                            Parsed PDF sections:{' '}
                            <span className="font-mono text-[var(--foreground)]">
                              {activeVersion.atsReport.parsedSections.join(' → ') || 'None'}
                            </span>
                          </div>
                        </div>

                        {activeVersion.atsReport.fixes.length > 0 && (
                          <div className="border border-[var(--border)] rounded-md p-4 space-y-1.5 text-xs">
                            <div className="font-semibold">Actionable ATS Fixes</div>
                            <ul className="space-y-1 text-[var(--muted-foreground)]">
                              {activeVersion.atsReport.fixes.map((fix, i) => (
                                <li key={i}>• {fix}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {activeTab === 'cover_letter' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="text-xs text-[var(--muted-foreground)]">
                          Word count:{' '}
                          <span
                            className={`font-mono font-semibold ${
                              coverWordCount >= 190 && coverWordCount <= 310
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {coverWordCount} words
                          </span>{' '}
                          (target 200–300 · zero clichés)
                        </div>
                        <div className="flex items-center gap-2">
                          <Button variant="outline" size="sm" onClick={handleCopyCoverLetter}>
                            <Copy className="h-3.5 w-3.5" />
                            Copy Text
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleDownloadPdf('cover_letter')}
                          >
                            <Download className="h-3.5 w-3.5" />
                            Download PDF
                          </Button>
                        </div>
                      </div>

                      {activeVersion.companyAboutContext && (
                        <div className="rounded-md border border-[var(--border)] bg-[var(--secondary)]/40 px-3.5 py-2.5 text-xs">
                          <span className="font-semibold">Scraped Company Context: </span>
                          <span className="text-[var(--muted-foreground)]">
                            {activeVersion.companyAboutContext}
                          </span>
                        </div>
                      )}

                      <div className="bg-white text-neutral-900 border border-[var(--border)] rounded-md p-6 whitespace-pre-wrap text-sm leading-relaxed font-serif">
                        {activeVersion.coverLetterText}
                      </div>
                    </div>
                  )}

                  {activeTab === 'diff' && (
                    <DocumentDiffViewer versions={versions} activeVersion={activeVersion} />
                  )}

                  {activeTab === 'edit' && editResumeDraft && (
                    <div className="space-y-4">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium">Tailored Summary</span>
                        <Textarea
                          rows={3}
                          value={editSummary}
                          onChange={(e) => setEditSummary(e.target.value)}
                          aria-label="Edit Tailored Summary"
                        />
                      </label>

                      <label className="block space-y-1">
                        <span className="text-xs font-medium">
                          Skills Priority Order (comma-separated, verified against Profile &amp; Vault)
                        </span>
                        <Input
                          value={editSkillsCsv}
                          onChange={(e) => setEditSkillsCsv(e.target.value)}
                          aria-label="Edit Skills Priority Order"
                        />
                      </label>

                      {editResumeDraft.projects.map((proj, pIdx) => (
                        <label key={proj.projectId} className="block space-y-1">
                          <span className="text-xs font-medium">
                            Project Bullets — {proj.title} (one per line)
                          </span>
                          <Textarea
                            rows={3}
                            value={proj.bullets.join('\n')}
                            onChange={(e) => {
                              const nextBullets = e.target.value.split('\n');
                              setEditResumeDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      projects: prev.projects.map((p, idx) =>
                                        idx === pIdx ? { ...p, bullets: nextBullets } : p
                                      ),
                                    }
                                  : prev
                              );
                            }}
                          />
                        </label>
                      ))}

                      <label className="block space-y-1">
                        <span className="text-xs font-medium">Cover Letter Text</span>
                        <Textarea
                          rows={9}
                          value={editCoverLetter}
                          onChange={(e) => setEditCoverLetter(e.target.value)}
                          aria-label="Edit Cover Letter Text"
                        />
                      </label>

                      <div className="flex items-center justify-end gap-2">
                        <Button
                          variant="accent"
                          size="sm"
                          onClick={handleSaveManualEdit}
                          disabled={savingEdit}
                        >
                          {savingEdit ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          Save &amp; Re-score Version
                        </Button>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
