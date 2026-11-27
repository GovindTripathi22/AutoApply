import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  FlaskConical,
  GitCompare,
  Loader2,
  PencilLine,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  auditResumeQuality,
  type DocumentJobSummary,
  type DocumentVersionRecord,
  type ResumeTemplateId,
  type TailoredResumeContent,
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

const TEMPLATE_OPTIONS: Array<{ id: ResumeTemplateId; shortLabel: string; label: string; desc: string }> = [
  { id: 'classic-ats', shortLabel: "Jake's LaTeX", label: "Jake's LaTeX (Classic ATS)", desc: 'Overleaf LaTeX serif, small-caps rules, bold metrics' },
  { id: 'modern-ats', shortLabel: 'Executive Modern', label: 'Executive Modern (Sans)', desc: 'Jobright/Teal style sans with navy left accent' },
  { id: 'compact-ats', shortLabel: 'Compact 1-Page', label: 'Compact 1-Page Tech', desc: 'High-density strict 1-page engineering layout' },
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
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [previewTemplateId, setPreviewTemplateId] = useState<ResumeTemplateId | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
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
    setPreviewHtml(null);
    setPreviewTemplateId(null);
    if (!activeVersion) {
      setEditResumeDraft(null);
      setEditSummary('');
      setEditSkillsCsv('');
      setEditCoverLetter('');
      return;
    }
    setTemplateId(activeVersion.templateId);
    setEditResumeDraft(activeVersion.resumeContent);
    setEditSummary(activeVersion.resumeContent.summary);
    setEditSkillsCsv(activeVersion.resumeContent.skills.join(', '));
    setEditCoverLetter(activeVersion.coverLetterText);
  }, [activeVersion]);

  const handlePreviewTemplate = async (nextTemplate: ResumeTemplateId) => {
    setTemplateId(nextTemplate);
    if (!activeVersion) return;
    if (nextTemplate === activeVersion.templateId) {
      setPreviewHtml(null);
      setPreviewTemplateId(null);
      return;
    }
    setPreviewLoading(true);
    try {
      const rendered = await ipcClient.invoke('documents:renderPreviewHtml', {
        versionId: activeVersion.id,
        templateId: nextTemplate,
      });
      setPreviewHtml(rendered.resumeHtml);
      setPreviewTemplateId(nextTemplate);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleGenerate = async (overrideTemplate?: ResumeTemplateId) => {
    if (!selectedJobId) return;
    const targetTemplate = overrideTemplate ?? templateId;
    if (overrideTemplate) {
      setTemplateId(overrideTemplate);
    }
    setGenerating(true);
    setNotice(null);
    try {
      const created = await ipcClient.invoke('documents:generate', {
        jobId: selectedJobId,
        templateId: targetTemplate,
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
      if (!activeVersion.approved) {
        await ipcClient.invoke('documents:approveVersion', { versionId: activeVersion.id });
      }
      const item = await ipcClient.invoke('apply:enqueue', {
        jobId: selectedJobId,
        documentVersionId: activeVersion.id,
        mode: 'auto',
        dryRun,
        priority: 80,
      });
      const processed = await ipcClient.invoke('apply:processNext', {
        queueItemId: item.id,
        bypassWorkingHours: true,
        ignoreDelay: true,
      });
      await Promise.all([loadSummaries(), onRefreshStats()]);
      const finalItem = processed.item ?? item;
      if (finalItem.status === 'succeeded') {
        setNotice(`Automatically applied to ${finalItem.jobCompany} with your ${activeVersion.atsScore}/100 ATS resume.`);
      } else if (finalItem.status === 'dry_run') {
        setNotice(`Dry-run verified for ${finalItem.jobCompany} (${Object.keys(finalItem.filledFields ?? {}).length} fields mapped).`);
      } else {
        setSectionTab('queue');
        setNotice(
          finalItem.humanPrompt ||
            finalItem.lastError ||
            `Queued #${finalItem.id} for ${finalItem.jobCompany}.`
        );
      }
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

  const resumeAudit = useMemo(() => {
    if (!activeVersion) return null;
    return auditResumeQuality(activeVersion.resumeContent, activeVersion.atsReport);
  }, [activeVersion]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Resume Maker &amp; Checker</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Build impressive, single-column ATS-safe resumes from your real profile, audit recruiter
            readiness, and send applications.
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
              Resume Studio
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
              History
            </button>
          </div>
          <Button variant="outline" size="sm" onClick={onNavigateToJobs}>
            Browse Eligible Jobs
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
                        ? 'bg-[var(--secondary)] font-semibold'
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
                        onClick={() => void handleGenerate()}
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
                            Auto-Apply Now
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
                        onChange={(e) => void handlePreviewTemplate(e.target.value as ResumeTemplateId)}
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
                    Resume Preview &amp; Checker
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
                      {/* WYSIWYG Executive ATS-Safe Resume Sheet Preview */}
                      <div className="xl:col-span-7">
                        {(previewHtml || activeVersion.resumeHtml) ? (
                          <div className="rounded-lg border border-[var(--border)] bg-slate-100/90 dark:bg-slate-900/70 p-3 sm:p-4 space-y-2.5">
                            {previewTemplateId && previewTemplateId !== activeVersion.templateId && (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--accent)]/40 bg-[var(--card)] px-3 py-2 text-xs">
                                <span className="text-[var(--foreground)]">
                                  Live HTML preview in{' '}
                                  <strong className="font-mono">{previewTemplateId}</strong> (PDF still{' '}
                                  <span className="font-mono">{activeVersion.templateId}</span>).
                                </span>
                                <Button
                                  variant="accent"
                                  size="sm"
                                  disabled={generating}
                                  onClick={() => void handleGenerate(previewTemplateId)}
                                >
                                  {generating ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <RefreshCw className="h-3.5 w-3.5" />
                                  )}
                                  Save PDF in This Layout
                                </Button>
                              </div>
                            )}
                            <div className="bg-white rounded shadow-md ring-1 ring-black/5 overflow-hidden relative">
                              {previewLoading && (
                                <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/70">
                                  <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
                                </div>
                              )}
                              <iframe
                                title="Tailored ATS Resume Preview"
                                srcDoc={previewHtml ?? activeVersion.resumeHtml ?? ''}
                                sandbox="allow-same-origin"
                                className="w-full h-[940px] bg-white border-0 block"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="bg-white text-neutral-900 border border-[var(--border)] rounded-md p-6 shadow-xs space-y-4 text-xs leading-relaxed">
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
                          </div>
                        )}
                      </div>

                      {/* Recruiter & ATS Checker Panel */}
                      <div className="xl:col-span-5 space-y-4">
                        {/* Executive Grade & Impact Scorecard */}
                        {resumeAudit && (
                          <div className="border border-[var(--border)] rounded-md p-4 space-y-3.5 bg-[var(--card)]">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-3">
                                <div
                                  className={`h-12 w-12 rounded-md border flex flex-col items-center justify-center font-bold font-mono shrink-0 ${
                                    resumeAudit.grade.startsWith('A')
                                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                      : resumeAudit.grade.startsWith('B')
                                        ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-400'
                                        : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                                  }`}
                                >
                                  <span className="text-lg leading-none">{resumeAudit.grade}</span>
                                  <span className="text-[9px] uppercase tracking-wider opacity-80 mt-0.5">
                                    Grade
                                  </span>
                                </div>
                                <div>
                                  <div className="text-xs font-semibold flex items-center gap-1.5">
                                    <Award className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Recruiter &amp; ATS Readiness
                                  </div>
                                  <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
                                    Overall{' '}
                                    <span className="font-mono font-semibold text-[var(--foreground)]">
                                      {resumeAudit.compositeScore}/100
                                    </span>{' '}
                                    · ATS{' '}
                                    <span className="font-mono font-semibold text-[var(--foreground)]">
                                      {activeVersion.atsScore}/100
                                    </span>
                                  </div>
                                </div>
                              </div>
                              <div className="text-right text-[11px] font-mono text-[var(--muted-foreground)] shrink-0">
                                <div>
                                  {activeVersion.atsReport.pageCount} /{' '}
                                  {activeVersion.atsReport.allowedPages} pg
                                </div>
                                <div>{activeVersion.iterationsRun} pass(es)</div>
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-2 pt-1">
                              <div className="rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-center">
                                <div className="text-sm font-bold font-mono tabular-nums text-[var(--foreground)]">
                                  {resumeAudit.quantifiedRatio}%
                                </div>
                                <div className="text-[10px] text-[var(--muted-foreground)] mt-0.5">
                                  Metrics ({resumeAudit.quantifiedBullets}/{resumeAudit.totalBullets})
                                </div>
                              </div>
                              <div className="rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-center">
                                <div className="text-sm font-bold font-mono tabular-nums text-[var(--foreground)]">
                                  {resumeAudit.actionVerbRatio}%
                                </div>
                                <div className="text-[10px] text-[var(--muted-foreground)] mt-0.5">
                                  Action Verbs
                                </div>
                              </div>
                              <div className="rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-2 text-center">
                                <div className="text-sm font-bold font-mono tabular-nums text-[var(--foreground)]">
                                  {resumeAudit.scannabilityRatio}%
                                </div>
                                <div className="text-[10px] text-[var(--muted-foreground)] mt-0.5">
                                  Scannability
                                </div>
                              </div>
                            </div>

                            {/* 1-Click Template Switcher */}
                            <div className="pt-2 border-t border-[var(--border)] space-y-1.5">
                              <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                                <span>1-Click Layout Preview</span>
                                <span className="font-mono">
                                  {previewTemplateId ?? activeVersion.templateId}
                                </span>
                              </div>
                              <div className="grid grid-cols-3 gap-1.5">
                                {TEMPLATE_OPTIONS.map((t) => {
                                  const isCurrent =
                                    (previewTemplateId ?? activeVersion.templateId) === t.id;
                                  return (
                                    <button
                                      key={t.id}
                                      type="button"
                                      disabled={generating || previewLoading}
                                      onClick={() => void handlePreviewTemplate(t.id)}
                                      className={`px-2 py-1.5 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                                        isCurrent
                                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-foreground)]'
                                          : 'border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--secondary)]'
                                      }`}
                                    >
                                      {t.shortLabel}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        )}

                        {/* 6-Point Recruiter & ATS Audit Checklist */}
                        {resumeAudit && (
                          <div className="border border-[var(--border)] rounded-md p-4 space-y-2.5 text-xs">
                            <div className="font-semibold flex items-center justify-between">
                              <span>Resume Quality Audit (6 Checks)</span>
                              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                                {resumeAudit.checks.filter((c) => c.status === 'pass').length}/
                                {resumeAudit.checks.length} passed
                              </span>
                            </div>
                            <ul className="space-y-2">
                              {resumeAudit.checks.map((chk) => (
                                <li key={chk.id} className="flex items-start gap-2">
                                  {chk.status === 'pass' ? (
                                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                  ) : chk.status === 'tip' ? (
                                    <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                  ) : (
                                    <AlertTriangle className="h-3.5 w-3.5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                                  )}
                                  <div className="min-w-0">
                                    <div className="font-medium text-[var(--foreground)]">
                                      {chk.label}
                                    </div>
                                    <div className="text-[11px] text-[var(--muted-foreground)] leading-snug">
                                      {chk.detail}
                                    </div>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* Matched vs Missing JD Keywords */}
                        <div className="border border-[var(--border)] rounded-md p-4 space-y-2.5 text-xs">
                          <div className="font-semibold">JD Keyword Coverage</div>
                          {activeVersion.atsReport.matchedKeywords.length > 0 && (
                            <div className="space-y-1">
                              <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                                Matched in Resume ({activeVersion.atsReport.matchedKeywords.length})
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {activeVersion.atsReport.matchedKeywords.slice(0, 14).map((kw) => (
                                  <span
                                    key={kw}
                                    className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 font-mono text-[10px]"
                                  >
                                    {kw}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                          {activeVersion.atsReport.missingKeywords.length > 0 && (
                            <div className="space-y-1 pt-1">
                              <div className="text-[11px] text-[var(--muted-foreground)] font-medium">
                                Unmatched JD Skills (add only if truthful)
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {activeVersion.atsReport.missingKeywords.slice(0, 10).map((kw) => (
                                  <span
                                    key={kw}
                                    className="px-1.5 py-0.5 rounded bg-[var(--secondary)] border border-[var(--border)] text-[var(--muted-foreground)] font-mono text-[10px]"
                                  >
                                    {kw}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* ATS Technical Breakdown */}
                        <div className="border border-[var(--border)] rounded-md p-4 space-y-3">
                          <div className="flex items-baseline justify-between">
                            <div className="text-xs font-semibold">ATS Parser Diagnostics</div>
                            <div className="text-xs font-mono font-semibold tabular-nums">
                              {activeVersion.atsScore}/100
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
