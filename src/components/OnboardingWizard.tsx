import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileText,
  FileUp,
  Loader2,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  DiscoveryProgressSnapshot,
  ParsedResumeDraft,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { usePolling } from '@/lib/usePolling';
import { LiveDiscoveryGraph } from '@/components/LiveDiscoveryGraph';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface OnboardingWizardProps {
  open: boolean;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onStartAutoApply?: () => Promise<void>;
  onGoToJobs?: () => void;
  onRefreshWorkspace?: () => Promise<void>;
  onClose: () => void;
}

const SCAN_STAGES = [
  'Reading your full Universal Resume (2–3 pages)...',
  'Extracting every skill, tool, language & framework...',
  'Indexing your projects, metrics & education...',
  'Searching live job boards for roles you qualify for...',
];

function isUrlLike(value: string): boolean {
  return /@|https?:\/\/|(?:www\.)?(?:github|linkedin|gitlab|vercel|netlify)\.[a-z]{2,}|\b[a-z0-9-]+\.(?:com|io|dev|org|in|net)\/\S+/i.test(
    value
  );
}

function inferCleanTargetRoles(draft: ParsedResumeDraft): string[] {
  const roles: string[] = [];
  const add = (r: string) => {
    if (r && !isUrlLike(r) && !roles.some((x) => x.toLowerCase() === r.toLowerCase())) {
      roles.push(r);
    }
  };

  if (draft.headline && !isUrlLike(draft.headline)) {
    for (const part of draft.headline.split(/[·|,]/)) {
      const clean = part.trim();
      if (clean.length >= 3 && clean.length <= 50 && !isUrlLike(clean)) {
        add(clean);
      }
    }
  }

  const corpus = `${draft.summary} ${draft.skills.map((s) => s.name).join(' ')} ${draft.education
    .map((e) => `${e.degree} ${e.endDate}`)
    .join(' ')}`.toLowerCase();

  if (/\b(fresher|student|undergrad|graduating|202[6-9]|intern|b\.?tech)\b/i.test(corpus)) {
    add('Software Engineer Intern');
  }
  add('Software Engineer');
  if (/\b(full[-\s]?stack|react|next\.?js|node\.?js|typescript|javascript)\b/i.test(corpus)) {
    add('Full-Stack Developer');
  }
  if (/\b(generative\s+ai|gen\s*ai|llm|rag|langchain|pytorch|machine\s+learning|ai\b)\b/i.test(corpus)) {
    add('AI Engineer');
  }
  return roles.slice(0, 5);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

export function OnboardingWizard({
  open,
  onUpdateSettings,
  onStartAutoApply,
  onGoToJobs,
  onRefreshWorkspace,
  onClose,
}: OnboardingWizardProps) {
  const [scanning, setScanning] = useState(false);
  const [discoveringLive, setDiscoveringLive] = useState(false);
  const [liveProgress, setLiveProgress] = useState<DiscoveryProgressSnapshot | null>(null);
  const [stageIdx, setStageIdx] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startingApply, setStartingApply] = useState(false);
  const [completedSummary, setCompletedSummary] = useState<{
    fullName: string;
    skillsCount: number;
    projectsCount: number;
    eligibleJobsCount: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!scanning) {
      setStageIdx(0);
      return;
    }
    const timer = setInterval(() => {
      setStageIdx((prev) => (prev + 1) % SCAN_STAGES.length);
    }, 650);
    return () => clearInterval(timer);
  }, [scanning]);

  usePolling({
    enabled: discoveringLive,
    intervalMs: 1000,
    immediate: true,
    onPoll: async () => {
      const snap = await ipcClient.invoke('discovery:getProgress');
      setLiveProgress(snap);
    },
    onError: (err) => {
      console.warn('Onboarding discovery progress poll failed:', err);
    },
  });

  if (!open) return null;

  const saveParsedUniversalResume = async (draft: ParsedResumeDraft) => {
    const [current, existingSkills, existingProjects] = await Promise.all([
      ipcClient.invoke('profile:get'),
      ipcClient.invoke('skills:list'),
      ipcClient.invoke('projects:list'),
    ]);

    const mergedEducation = draft.education.length > 0 ? draft.education : current.education;
    const mergedExperience = draft.experience.length > 0 ? draft.experience : current.experience;
    const existingCleanRoles = current.preferences.targetRoles.filter((r) => !isUrlLike(r));
    const inferredRoles =
      existingCleanRoles.length > 0 ? existingCleanRoles : inferCleanTargetRoles(draft);

    const cleanHeadline =
      draft.headline && !isUrlLike(draft.headline)
        ? draft.headline
        : current.headline && !isUrlLike(current.headline)
          ? current.headline
          : inferredRoles.slice(0, 2).join(' · ');

    await ipcClient.invoke('profile:save', {
      ...current,
      fullName: draft.fullName || current.fullName,
      email: draft.email || current.email,
      phone: draft.phone || current.phone,
      location: draft.location || current.location,
      headline: cleanHeadline,
      summary: draft.summary || current.summary,
      linkedinUrl: draft.linkedinUrl || current.linkedinUrl,
      githubUrl: draft.githubUrl || current.githubUrl,
      portfolioUrl: draft.portfolioUrl || current.portfolioUrl,
      education: mergedEducation,
      experience: mergedExperience,
      certifications:
        draft.certifications.length > 0 ? draft.certifications : current.certifications,
      achievements: draft.achievements.length > 0 ? draft.achievements : current.achievements,
      languages: draft.languages.length > 0 ? draft.languages : current.languages,
      preferences: {
        ...current.preferences,
        targetRoles: inferredRoles,
      },
    });

    for (const skill of draft.skills) {
      if (skill.name.trim()) {
        await ipcClient.invoke('skills:upsert', {
          name: skill.name.trim(),
          category: skill.category,
          years: skill.years ?? 0,
        });
      }
    }

    const existingTitles = new Set(
      existingProjects.projects.map((p) => p.title.trim().toLowerCase())
    );
    let projectsSaved = existingProjects.projects.length;
    for (const proj of draft.projects) {
      if (!proj.title.trim() || existingTitles.has(proj.title.trim().toLowerCase())) continue;
      await ipcClient.invoke('projects:create', {
        ...proj,
        sourceType: 'resume',
      });
      projectsSaved += 1;
    }

    await onUpdateSettings({ onboardingCompleted: true, onboardingStep: 3 });

    // Switch from resume scan stage to live multi-board job discovery with real-time graph!
    setScanning(false);
    setDiscoveringLive(true);

    let eligibleJobsCount = 0;
    try {
      await ipcClient.invoke('discovery:syncNow', {});
      const rescore = await ipcClient.invoke('matching:rescoreAll', {
        onlyStaleOrUnscored: false,
      });
      eligibleJobsCount = rescore.eligibleCount;
      const finalProgress = await ipcClient.invoke('discovery:getProgress');
      setLiveProgress(finalProgress);
    } catch (err) {
      console.warn('Onboarding discovery sync fell back to cached stats:', err);
      const stats = await ipcClient.invoke('db:stats');
      eligibleJobsCount = stats.eligibleJobsCount;
    } finally {
      setDiscoveringLive(false);
    }

    await onRefreshWorkspace?.();

    return {
      fullName: draft.fullName || current.fullName || 'Your Profile',
      skillsCount: Math.max(draft.skills.length, existingSkills.skills.length),
      projectsCount: projectsSaved,
      eligibleJobsCount,
    };
  };

  const handleFile = async (file: File) => {
    const MAX_RESUME_BYTES = 10 * 1024 * 1024;
    if (file.size > MAX_RESUME_BYTES) {
      setError(
        `Resume file "${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Please upload a PDF, DOCX, or TXT under 10 MB.`
      );
      return;
    }
    setScanning(true);
    setDiscoveringLive(false);
    setLiveProgress(null);
    setFileName(file.name);
    setError(null);
    setCompletedSummary(null);
    const startedAt = Date.now();

    try {
      const base64Content = await fileToBase64(file);
      const parsed = await ipcClient.invoke('resume:parse', {
        fileName: file.name,
        mimeType: file.type,
        base64Content,
      });

      const elapsed = Date.now() - startedAt;
      if (elapsed < 900) {
        await new Promise((r) => setTimeout(r, 900 - elapsed));
      }

      const summary = await saveParsedUniversalResume(parsed.draft);
      setCompletedSummary(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setScanning(false);
      setDiscoveringLive(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleFile(file);
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !scanning && !discoveringLive) {
      await handleFile(file);
    }
  };

  const handleClose = async () => {
    await onUpdateSettings({ onboardingCompleted: true, onboardingStep: 3 });
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="universal-resume-title"
      data-testid="universal-resume-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 overflow-y-auto"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="w-full max-w-2xl rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-xl overflow-hidden my-auto"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
            <h2 id="universal-resume-title" className="text-base font-semibold">
              Upload Your Universal Resume Once
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void handleClose()}
            aria-label="Close resume upload"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {scanning ? (
            <div
              data-testid="universal-resume-scan-animation"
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
                <div className="text-sm font-semibold">
                  Scanning {fileName ?? 'Universal Resume'}
                </div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  {SCAN_STAGES[stageIdx]}
                </p>
              </div>
            </div>
          ) : discoveringLive ? (
            <div className="space-y-4">
              {liveProgress ? (
                <LiveDiscoveryGraph progress={liveProgress} compact />
              ) : (
                <div className="rounded-xl border border-[var(--border)] p-8 text-center space-y-3">
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)] mx-auto" />
                  <div className="text-sm font-semibold">
                    Searching live job boards for your profile...
                  </div>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Fetching live engineering openings from Greenhouse, Lever, Ashby, Remotive, RemoteOK &amp; HN.
                  </p>
                </div>
              )}
            </div>
          ) : completedSummary ? (
            <div className="space-y-5 text-center py-2">
              <motion.div
                initial={{ scale: 0.7, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 260, damping: 18 }}
                className="mx-auto w-12 h-12 rounded-full bg-emerald-500/10 flex items-center justify-center"
              >
                <CheckCircle2 className="h-6 w-6 text-emerald-500" />
              </motion.div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold">
                  Universal Resume Saved for {completedSummary.fullName}
                </h3>
                <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto leading-relaxed">
                  AutoApply extracted{' '}
                  <span className="font-semibold text-[var(--foreground)]">
                    {completedSummary.skillsCount} skills
                  </span>{' '}
                  and{' '}
                  <span className="font-semibold text-[var(--foreground)]">
                    {completedSummary.projectsCount} projects
                  </span>
                  . For every job, it builds a dedicated{' '}
                  <span className="font-semibold text-[var(--foreground)]">90+ ATS resume</span>{' '}
                  with your real experience and metrics.
                </p>
              </div>

              {liveProgress && liveProgress.sources.length > 0 ? (
                <div className="text-left">
                  <LiveDiscoveryGraph progress={liveProgress} compact />
                </div>
              ) : (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-4 py-3 text-xs text-[var(--muted-foreground)]">
                  <span className="font-mono font-semibold text-[var(--foreground)]">
                    {completedSummary.eligibleJobsCount} live eligible job(s)
                  </span>{' '}
                  ready to apply right now.
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {onStartAutoApply && completedSummary.eligibleJobsCount > 0 && (
                  <Button
                    variant="accent"
                    size="default"
                    disabled={startingApply}
                    onClick={async () => {
                      setStartingApply(true);
                      try {
                        onClose();
                        await onStartAutoApply();
                      } finally {
                        setStartingApply(false);
                      }
                    }}
                  >
                    {startingApply ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    Start Auto-Apply ({completedSummary.eligibleJobsCount} Jobs)
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="default"
                  onClick={() => {
                    onClose();
                    onGoToJobs?.();
                  }}
                >
                  View Eligible Jobs
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ) : (
            <>
              <p className="text-sm text-[var(--muted-foreground)] leading-relaxed">
                Upload your complete <strong className="text-[var(--foreground)]">2–3 page Universal Resume</strong>{' '}
                containing all your skills, projects, internships, and metrics. AutoApply scans it
                automatically, searches live job boards in real time, and generates a custom{' '}
                <strong className="text-[var(--foreground)]">90+ ATS resume</strong> for every job
                it applies to — never inventing a single detail.
              </p>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => void handleDrop(e)}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={cn(
                  'aa-card-lift rounded-xl border-2 border-dashed p-8 text-center transition-colors cursor-pointer space-y-3',
                  dragActive
                    ? 'border-[var(--accent)] bg-[var(--accent)]/5'
                    : 'border-[var(--border)] hover:border-[var(--accent)]/60 hover:bg-[var(--secondary)]/30'
                )}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                  onChange={(e) => void handleFileChange(e)}
                  className="hidden"
                  aria-label="Upload Universal Resume file"
                />
                <div className="mx-auto w-11 h-11 rounded-full bg-[var(--secondary)] flex items-center justify-center">
                  <FileUp className="h-5 w-5 text-[var(--accent)]" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold">
                    Drop your Universal Resume here or click to browse
                  </div>
                  <div className="text-xs text-[var(--muted-foreground)]">
                    Supports PDF, DOCX, or TXT · 1–3+ pages · 100% private on your device
                  </div>
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-[var(--muted-foreground)]">
                  100% free &amp; stored locally in SQLite
                </span>
                <Button variant="ghost" size="sm" onClick={() => void handleClose()}>
                  Continue to Workspace
                </Button>
              </div>
            </>
          )}
        </div>
      </motion.div>
    </div>
  );
}

