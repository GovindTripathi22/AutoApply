import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  ExternalLink,
  Linkedin,
  Loader2,
  Mail,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Square,
  X,
} from 'lucide-react';
import {
  sanitizeExternalHref,
  type NormalizedJobRecord,
  type OutreachSequenceMode,
  type OutreachSequencePreview,
  type OutreachSequenceRecord,
  type OutreachSequenceStatus,
  type OutreachSequenceStatusSummary,
  type OutreachTouchRecord,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { getWorkspaceAccessToken } from '@/lib/googleWorkspaceAuth';
import { usePolling } from '@/lib/usePolling';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

const CONSENT_STORAGE_KEY = 'autoapply_outreach_sequence_consent_v1';
const LINKEDIN_AUTOSEND_PHRASE = 'I ACCEPT LINKEDIN RISK';

const STEP_LABELS: Record<string, string> = {
  waas: 'Work at a Startup',
  linkedin: 'LinkedIn Invite',
  email: 'Founder Email',
};

function formatShortTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusAccentClass(status: string): string {
  switch (status) {
    case 'sent':
    case 'replied':
    case 'completed':
    case 'running':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'awaiting_approval':
    case 'paused':
    case 'planned':
      return 'text-amber-600 dark:text-amber-400';
    case 'needs_human':
    case 'failed':
    case 'bounced':
      return 'text-red-600 dark:text-red-400';
    default:
      return 'text-[var(--muted-foreground)]';
  }
}

interface OutreachSequencesPanelProps {
  onRefreshStats?: () => Promise<void>;
}

export function OutreachSequencesPanel({ onRefreshStats }: OutreachSequencesPanelProps) {
  const [status, setStatus] = useState<OutreachSequenceStatusSummary | null>(null);
  const [sequences, setSequences] = useState<OutreachSequenceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<OutreachSequenceStatus | 'all'>('all');
  const [search, setSearch] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(
    null
  );

  // Draft editor state keyed by touchId
  const [draftEdits, setDraftEdits] = useState<
    Record<number, { subject: string; body: string }>
  >({});

  // Start sequence modal state
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [availableJobs, setAvailableJobs] = useState<NormalizedJobRecord[]>([]);
  const [jobSearch, setJobSearch] = useState('');
  const [selectedJobIds, setSelectedJobIds] = useState<number[]>([]);
  const [startMode, setStartMode] = useState<OutreachSequenceMode>('assisted');
  const [previewLoadingId, setPreviewLoadingId] = useState<number | null>(null);
  const [activePreview, setActivePreview] = useState<OutreachSequencePreview | null>(null);

  // First-run consent checkboxes
  const [consentRemembered, setConsentRemembered] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(CONSENT_STORAGE_KEY) === 'accepted';
    } catch {
      return false;
    }
  });
  const [consentLinkedinAck, setConsentLinkedinAck] = useState(false);
  const [consentYcAck, setConsentYcAck] = useState(false);
  const [consentEmailAck, setConsentEmailAck] = useState(false);

  // LinkedIn Auto-Send explicit opt-in confirmation modal
  const [linkedinRiskModalOpen, setLinkedinRiskModalOpen] = useState(false);
  const [linkedinPhraseInput, setLinkedinPhraseInput] = useState('');

  // Screenshot evidence lightbox
  const [evidenceModal, setEvidenceModal] = useState<{
    title: string;
    dataUrl: string | null;
    loading: boolean;
    error: string | null;
  } | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [statusRes, listRes] = await Promise.all([
        ipcClient.invoke('sequences:getStatus'),
        ipcClient.invoke('sequences:list', {
          status: statusFilter === 'all' ? undefined : statusFilter,
          search: search.trim() || undefined,
          limit: 100,
        }),
      ]);
      setStatus(statusRes);
      setSequences(listRes.sequences);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load outreach sequences.',
      });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  usePolling({
    enabled: status?.engineState === 'running' || (status?.activeCount ?? 0) > 0,
    intervalMs: 6000,
    onPoll: loadData,
    onError: (err) => {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to refresh sequence status.',
      });
    },
  });

  // Collect touches needing review across all active/needs_human sequences
  const reviewQueue = useMemo(() => {
    const items: Array<{ sequence: OutreachSequenceRecord; touch: OutreachTouchRecord }> = [];
    for (const seq of sequences) {
      if (seq.status === 'stopped' || seq.status === 'replied' || seq.status === 'completed') {
        continue;
      }
      for (const touch of seq.touches) {
        if (touch.status === 'awaiting_approval' || touch.status === 'needs_human') {
          items.push({ sequence: seq, touch });
        }
      }
    }
    return items;
  }, [sequences]);

  const getTouchEdit = (touch: OutreachTouchRecord) =>
    draftEdits[touch.id] ?? { subject: touch.subject, body: touch.body };

  const updateTouchEdit = (touch: OutreachTouchRecord, patch: Partial<{ subject: string; body: string }>) => {
    setDraftEdits((prev) => ({
      ...prev,
      [touch.id]: {
        subject: patch.subject ?? prev[touch.id]?.subject ?? touch.subject,
        body: patch.body ?? prev[touch.id]?.body ?? touch.body,
      },
    }));
  };

  const openStartModal = async () => {
    setStartModalOpen(true);
    setActivePreview(null);
    setSelectedJobIds([]);
    setStartMode(status?.mode ?? 'assisted');
    setJobsLoading(true);
    try {
      const res = await ipcClient.invoke('jobs:list', {
        status: 'all',
        limit: 80,
      });
      // Prioritize open WaaS / startup jobs
      const openJobs = res.jobs.filter((j) => j.status !== 'closed');
      openJobs.sort((a, b) => {
        const aWaas = /workatastartup\.com|ycombinator\.com/i.test(a.applyUrl || a.canonicalUrl) ? 1 : 0;
        const bWaas = /workatastartup\.com|ycombinator\.com/i.test(b.applyUrl || b.canonicalUrl) ? 1 : 0;
        if (aWaas !== bWaas) return bWaas - aWaas;
        return (b.matchScore ?? 0) - (a.matchScore ?? 0);
      });
      setAvailableJobs(openJobs);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load jobs for outreach.',
      });
    } finally {
      setJobsLoading(false);
    }
  };

  const handlePreviewJob = async (jobId: number) => {
    setPreviewLoadingId(jobId);
    try {
      const preview = await ipcClient.invoke('sequences:preview', { jobId });
      setActivePreview(preview);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to preview outreach sequence.',
      });
    } finally {
      setPreviewLoadingId(null);
    }
  };

  const toggleJobSelection = (jobId: number) => {
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId]
    );
  };

  const consentComplete =
    consentRemembered || (consentLinkedinAck && consentYcAck && consentEmailAck);

  const handleStartSequences = async () => {
    if (selectedJobIds.length === 0) return;
    if (!consentComplete) {
      setNotice({
        kind: 'error',
        text: 'Please acknowledge all three safety & platform terms checkboxes before starting.',
      });
      return;
    }

    setBusyKey('start');
    setNotice(null);
    try {
      try {
        window.localStorage.setItem(CONSENT_STORAGE_KEY, 'accepted');
      } catch {
        // Ignore storage errors in restricted environments
      }
      setConsentRemembered(true);

      const res = await ipcClient.invoke('sequences:start', {
        jobIds: selectedJobIds,
        mode: startMode,
        consentAccepted: true,
      });
      setStatus(res.status);
      setStartModalOpen(false);
      setSelectedJobIds([]);
      setActivePreview(null);

      const summaryParts: string[] = [];
      if (res.created.length > 0) {
        summaryParts.push(
          `Started ${res.created.length} outreach sequence${res.created.length === 1 ? '' : 's'} in ${startMode} mode.`
        );
      }
      if (res.skipped.length > 0) {
        summaryParts.push(
          `Skipped ${res.skipped.length}: ${res.skipped.map((s) => s.reason).join('; ')}`
        );
      }
      setNotice({
        kind: res.created.length > 0 ? 'success' : 'info',
        text: summaryParts.join(' '),
      });
      await loadData();
      await onRefreshStats?.();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to start outreach sequence.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleModeChange = async (nextMode: OutreachSequenceMode) => {
    setBusyKey('mode');
    try {
      await ipcClient.invoke('settings:update', { outreachMode: nextMode });
      await loadData();
      setNotice({
        kind: 'info',
        text:
          nextMode === 'assisted'
            ? 'Outreach mode set to Assisted: every step awaits your review before sending.'
            : 'Outreach mode set to Autonomous for WaaS & Email. LinkedIn Auto-Send remains controlled separately.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to update outreach mode.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleLinkedinPremium = async () => {
    if (!status) return;
    setBusyKey('li-premium');
    try {
      const nextVal = !status.linkedinPremium;
      await ipcClient.invoke('settings:update', { linkedinPremium: nextVal });
      await loadData();
      setNotice({
        kind: 'info',
        text: nextVal
          ? 'LinkedIn Premium enabled: invitation note limit raised to 300 characters.'
          : 'LinkedIn Free mode enabled: invitation note limit set to 200 characters.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to update LinkedIn Premium setting.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleLinkedinAutoSend = async () => {
    if (!status) return;
    if (!status.linkedinAutoSend) {
      setLinkedinPhraseInput('');
      setLinkedinRiskModalOpen(true);
      return;
    }
    setBusyKey('li-autosend');
    try {
      await ipcClient.invoke('settings:update', { linkedinAutoSend: false });
      await loadData();
      setNotice({
        kind: 'success',
        text: 'LinkedIn Auto-Send turned OFF. LinkedIn invitations will only pre-fill notes for manual Send.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to disable LinkedIn Auto-Send.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmLinkedinAutoSend = async () => {
    if (linkedinPhraseInput.trim().toUpperCase() !== LINKEDIN_AUTOSEND_PHRASE) {
      return;
    }
    setBusyKey('li-autosend');
    try {
      await ipcClient.invoke('settings:update', { linkedinAutoSend: true });
      setLinkedinRiskModalOpen(false);
      setLinkedinPhraseInput('');
      await loadData();
      setNotice({
        kind: 'info',
        text: 'LinkedIn Auto-Send opt-in enabled. Weekly and daily safety caps remain strictly enforced.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to enable LinkedIn Auto-Send.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleEngineAction = async (action: 'pause' | 'resume' | 'stop') => {
    setBusyKey(action);
    try {
      if (action === 'pause') {
        await ipcClient.invoke('sequences:pause', { reason: 'Paused by user' });
      } else if (action === 'resume') {
        await ipcClient.invoke('sequences:resume', {});
      } else {
        await ipcClient.invoke('sequences:stop', { reason: 'Stopped by user' });
      }
      await loadData();
      setNotice({
        kind: 'info',
        text:
          action === 'pause'
            ? 'Outreach sequences paused.'
            : action === 'resume'
              ? 'Outreach sequences resumed.'
              : 'All active outreach sequences stopped and pending touches cancelled.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : `Failed to ${action} sequences.`,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveTouch = async (
    touch: OutreachTouchRecord,
    markAlreadySent = false
  ) => {
    const edited = getTouchEdit(touch);
    setBusyKey(`touch-${touch.id}-${markAlreadySent ? 'manual' : 'run'}`);
    setNotice(null);
    try {
      const accessToken = touch.channel === 'email' ? getWorkspaceAccessToken() ?? undefined : undefined;
      const res = await ipcClient.invoke('sequences:approveTouch', {
        touchId: touch.id,
        subject: edited.subject,
        body: edited.body,
        markAlreadySent,
        accessToken,
      });
      setNotice({ kind: 'success', text: res.message });
      await loadData();
      await onRefreshStats?.();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to execute touch.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSkipTouch = async (touch: OutreachTouchRecord) => {
    setBusyKey(`touch-${touch.id}-skip`);
    setNotice(null);
    try {
      await ipcClient.invoke('sequences:skipTouch', {
        touchId: touch.id,
        reason: 'Skipped by user during review',
      });
      setNotice({ kind: 'info', text: `Skipped ${STEP_LABELS[touch.channel] ?? touch.channel} step.` });
      await loadData();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to skip step.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleMarkReplied = async (sequenceId: number, company: string) => {
    setBusyKey(`reply-${sequenceId}`);
    try {
      await ipcClient.invoke('sequences:markReplied', {
        sequenceId,
        note: 'Marked replied from Outreach Sequences',
      });
      setNotice({
        kind: 'success',
        text: `Marked ${company} as replied. All pending touches and follow-ups cancelled.`,
      });
      await loadData();
      await onRefreshStats?.();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to mark sequence replied.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleViewEvidence = async (touch: OutreachTouchRecord, company: string) => {
    if (!touch.screenshotPath) return;
    setEvidenceModal({
      title: `${company} — Step ${touch.stepOrder} (${STEP_LABELS[touch.channel] ?? touch.channel})`,
      dataUrl: null,
      loading: true,
      error: null,
    });
    try {
      const res = await ipcClient.invoke('apply:getScreenshotBase64', {
        imagePath: touch.screenshotPath,
      });
      setEvidenceModal({
        title: `${company} — Step ${touch.stepOrder} (${STEP_LABELS[touch.channel] ?? touch.channel})`,
        dataUrl: `data:${res.mimeType};base64,${res.base64}`,
        loading: false,
        error: null,
      });
    } catch (err) {
      setEvidenceModal({
        title: `${company} — Step ${touch.stepOrder}`,
        dataUrl: null,
        loading: false,
        error: err instanceof Error ? err.message : 'Unable to load screenshot evidence.',
      });
    }
  };

  const filteredModalJobs = useMemo(() => {
    const q = jobSearch.trim().toLowerCase();
    if (!q) return availableJobs;
    return availableJobs.filter(
      (j) =>
        j.company.toLowerCase().includes(q) ||
        j.title.toLowerCase().includes(q) ||
        j.source.toLowerCase().includes(q)
    );
  }, [availableJobs, jobSearch]);

  const limits = status?.limits;
  const readiness = status?.readiness;

  return (
    <div className="space-y-5" data-testid="outreach-sequences-panel">
      {notice && (
        <div
          className={cn(
            'rounded-md border px-3.5 py-2.5 text-xs flex items-center justify-between gap-3',
            notice.kind === 'error'
              ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
              : notice.kind === 'success'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]'
          )}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer shrink-0"
            onClick={() => setNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Engine Control Bar & Usage Caps */}
      <Card data-testid="outreach-sequence-controls">
        <CardHeader className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 space-y-0 pb-3">
          <div className="space-y-1 min-w-0">
            <CardTitle className="text-base flex items-center gap-2.5">
              <span>Founder Outreach Sequence</span>
              <span
                className={cn(
                  'text-[11px] font-mono uppercase tracking-wider font-semibold',
                  statusAccentClass(status?.engineState ?? 'idle')
                )}
              >
                {status?.engineState ?? 'idle'}
              </span>
            </CardTitle>
            <CardDescription>
              4-step per-company sequence: Work at a Startup note, LinkedIn invite, verified founder email, and one follow-up 4–5 days later. Stops immediately on reply.
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              variant="accent"
              size="sm"
              onClick={() => void openStartModal()}
              disabled={busyKey !== null || limits?.killSwitchActive}
              data-testid="start-sequence-button"
            >
              <Plus className="h-3.5 w-3.5" />
              Start Sequence
            </Button>

            {status?.engineState === 'running' ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleEngineAction('pause')}
                disabled={busyKey !== null}
              >
                {busyKey === 'pause' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Pause className="h-3.5 w-3.5" />
                )}
                Pause
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleEngineAction('resume')}
                disabled={busyKey !== null || (status?.activeCount === 0 && status?.pausedCount === 0)}
              >
                {busyKey === 'resume' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                Resume
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleEngineAction('stop')}
              disabled={busyKey !== null || (status?.activeCount === 0 && status?.pausedCount === 0)}
            >
              <Square className="h-3.5 w-3.5" />
              Stop All
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {limits?.killSwitchActive && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>
                Global Kill Switch is active in Settings. All automated sends are paused until disabled.
              </span>
            </div>
          )}

          {limits?.linkedinPausedUntil && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                LinkedIn invites paused until {formatShortTime(limits.linkedinPausedUntil)} due to a weekly limit or security checkpoint.
              </span>
            </div>
          )}

          {/* Usage caps + Mode switcher row */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-3 pt-1 border-t border-[var(--border)]">
            <div className="xl:col-span-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
              <div>
                <span className="text-[var(--muted-foreground)] block text-[11px]">WaaS Today</span>
                <span className="font-mono font-semibold tabular-nums">
                  {limits?.waasToday ?? 0} / {limits?.waasDailyCap ?? 8}
                </span>
              </div>
              <div>
                <span className="text-[var(--muted-foreground)] block text-[11px]">LinkedIn Today · Week</span>
                <span className="font-mono font-semibold tabular-nums">
                  {limits?.linkedinToday ?? 0} / {limits?.linkedinDailyCap ?? 8} · {limits?.linkedinWeek ?? 0} / {limits?.linkedinWeeklyCap ?? 30}
                </span>
              </div>
              <div>
                <span className="text-[var(--muted-foreground)] block text-[11px]">Email Today</span>
                <span className="font-mono font-semibold tabular-nums">
                  {limits?.emailToday ?? 0} / {limits?.emailDailyCap ?? 15}
                </span>
              </div>
              <div>
                <span className="text-[var(--muted-foreground)] block text-[11px]">Awaiting Review</span>
                <span className="font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                  {status?.awaitingApprovalCount ?? 0}
                </span>
              </div>
            </div>

            <div className="xl:col-span-7 flex flex-wrap items-center xl:justify-end gap-3 text-xs">
              {/* Assisted vs Autonomous */}
              <div className="flex items-center gap-1 p-0.5 bg-[var(--secondary)] rounded-md">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleModeChange('assisted')}
                  className={cn(
                    'px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors',
                    (status?.mode ?? 'assisted') === 'assisted'
                      ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  )}
                >
                  Assisted (Default)
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleModeChange('autonomous')}
                  className={cn(
                    'px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors',
                    status?.mode === 'autonomous'
                      ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  )}
                >
                  Autonomous
                </button>
              </div>

              {/* LinkedIn Premium 200 vs 300 char note cap */}
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleToggleLinkedinPremium()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)] text-xs cursor-pointer"
                title="Toggle 200-char (Free) vs 300-char (Premium) LinkedIn invitation note limit"
              >
                <Linkedin className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Note cap:</span>
                <span className="font-mono font-semibold tabular-nums">
                  {status?.linkedinPremium ? '300' : '200'}
                </span>
              </button>

              {/* Separate Opt-In LinkedIn Auto-Send Switch */}
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleToggleLinkedinAutoSend()}
                data-testid="linkedin-autosend-toggle"
                className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer transition-colors',
                  status?.linkedinAutoSend
                    ? 'border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)] text-[var(--foreground)]'
                )}
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>LinkedIn Auto-Send:</span>
                <span className="font-mono font-semibold">
                  {status?.linkedinAutoSend ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>
          </div>

          {/* Readiness status strip */}
          {readiness && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2 border-t border-[var(--border)] text-xs">
              <div className="flex items-start gap-2">
                {readiness.chromiumAvailable ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-[var(--foreground)]">Browser Automation</div>
                  <div className="text-[11px] text-[var(--muted-foreground)] truncate" title={readiness.chromiumDetail}>
                    {readiness.chromiumAvailable ? 'Ready' : readiness.chromiumDetail}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2">
                {readiness.waasConnected && readiness.linkedinConnected ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-[var(--foreground)]">
                    WaaS {readiness.waasConnected ? 'Connected' : 'Not Signed In'} · LinkedIn{' '}
                    {readiness.linkedinConnected ? 'Connected' : 'Not Signed In'}
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    {readiness.waasConnected && readiness.linkedinConnected
                      ? 'Persistent browser profiles linked'
                      : 'Sign in once under Settings → Platforms'}
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2">
                {readiness.emailConfigured ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-[var(--foreground)]">Email Delivery</div>
                  <div className="text-[11px] text-[var(--muted-foreground)] truncate" title={readiness.emailDetail}>
                    {readiness.emailDetail}
                  </div>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Ready to Review Inbox */}
      {reviewQueue.length > 0 && (
        <Card data-testid="outreach-review-queue">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center justify-between gap-2">
              <span>Ready to Review ({reviewQueue.length})</span>
              <span className="text-xs font-normal text-[var(--muted-foreground)]">
                Edit, approve, or skip individual touches before sending
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {reviewQueue.map(({ sequence, touch }) => {
              const edited = getTouchEdit(touch);
              const charLimit =
                touch.channel === 'linkedin'
                  ? status?.linkedinPremium
                    ? 300
                    : 200
                  : touch.maxChars;
              const overLimit = Boolean(charLimit && edited.body.length > charLimit);
              const isBusy =
                busyKey === `touch-${touch.id}-run` ||
                busyKey === `touch-${touch.id}-manual` ||
                busyKey === `touch-${touch.id}-skip`;

              return (
                <div
                  key={touch.id}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap text-sm font-semibold">
                        <span>{sequence.company}</span>
                        <span className="text-[var(--muted-foreground)] font-normal">·</span>
                        <span className="font-normal text-[var(--muted-foreground)]">
                          {sequence.roleTitle}
                        </span>
                        <span className="text-xs font-mono uppercase tracking-wider text-[var(--accent)]">
                          Step {touch.stepOrder}: {STEP_LABELS[touch.channel] ?? touch.channel}
                          {touch.isFollowup ? ' (Follow-up)' : ''}
                        </span>
                      </div>
                      <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
                        {sequence.contact?.founderName || 'Founding Team'}
                        {sequence.contact?.founderTitle ? ` (${sequence.contact.founderTitle})` : ''}
                        {touch.channel === 'email' && sequence.contact?.email
                          ? ` · To: ${sequence.contact.email}`
                          : ''}
                        {touch.channel === 'linkedin' && !status?.linkedinAutoSend
                          ? ' · Assisted: pre-fills note without clicking Send'
                          : ''}
                      </div>
                    </div>

                    {charLimit && (
                      <div
                        className={cn(
                          'text-xs font-mono tabular-nums shrink-0',
                          overLimit
                            ? 'text-red-600 dark:text-red-400 font-semibold'
                            : 'text-[var(--muted-foreground)]'
                        )}
                      >
                        {edited.body.length} / {charLimit} chars
                      </div>
                    )}
                  </div>

                  {touch.errorMessage && (
                    <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>{touch.errorMessage}</span>
                    </div>
                  )}

                  {touch.channel === 'email' && (
                    <div className="space-y-1">
                      <Label htmlFor={`touch-subj-${touch.id}`} className="text-xs">
                        Subject
                      </Label>
                      <Input
                        id={`touch-subj-${touch.id}`}
                        value={edited.subject}
                        onChange={(e) => updateTouchEdit(touch, { subject: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </div>
                  )}

                  <div className="space-y-1">
                    <Label htmlFor={`touch-body-${touch.id}`} className="text-xs">
                      Message
                    </Label>
                    <Textarea
                      id={`touch-body-${touch.id}`}
                      value={edited.body}
                      onChange={(e) => updateTouchEdit(touch, { body: e.target.value })}
                      rows={touch.channel === 'email' ? 5 : 3}
                      className="text-xs"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {touch.screenshotPath && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleViewEvidence(touch, sequence.company)}
                        >
                          <Eye className="h-3.5 w-3.5" />
                          View Screenshot
                        </Button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleSkipTouch(touch)}
                      >
                        <SkipForward className="h-3.5 w-3.5" />
                        Skip
                      </Button>

                      {(touch.channel === 'linkedin' || touch.channel === 'waas') && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isBusy || overLimit}
                          onClick={() => void handleApproveTouch(touch, true)}
                        >
                          <Check className="h-3.5 w-3.5" />
                          Mark Sent Manually
                        </Button>
                      )}

                      <Button
                        variant="accent"
                        size="sm"
                        disabled={isBusy || overLimit}
                        onClick={() => void handleApproveTouch(touch, false)}
                      >
                        {busyKey === `touch-${touch.id}-run` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        {touch.channel === 'linkedin' && !status?.linkedinAutoSend
                          ? 'Open & Pre-fill Note'
                          : touch.channel === 'email'
                            ? 'Approve & Send Email'
                            : 'Approve & Run'}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Sequences Filter & List */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--secondary)] rounded-md w-fit">
          {(
            [
              ['all', 'All'],
              ['active', 'Active'],
              ['needs_human', 'Needs Human'],
              ['replied', 'Replied'],
              ['completed', 'Completed'],
              ['paused', 'Paused'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setStatusFilter(id)}
              className={cn(
                'px-2.5 py-1 rounded text-xs font-medium cursor-pointer transition-colors',
                statusFilter === id
                  ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter company, role, or founder..."
            className="pl-8 h-9 text-xs"
          />
        </div>
      </div>

      {loading ? (
        <div className="h-44 rounded-md bg-[var(--secondary)] animate-pulse" />
      ) : sequences.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center space-y-3">
            <Send className="h-7 w-7 text-[var(--accent)] mx-auto" />
            <div className="text-base font-semibold">No Outreach Sequences Yet</div>
            <p className="text-sm text-[var(--muted-foreground)] max-w-lg mx-auto">
              Pick one or more startup jobs to start a 4-step sequence: Work at a Startup short note, LinkedIn invite to CTO/CEO, verified public email, and one follow-up 4–5 days later.
            </p>
            <Button variant="accent" size="sm" onClick={() => void openStartModal()}>
              <Plus className="h-3.5 w-3.5" />
              Start Your First Sequence
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {sequences.map((seq) => {
            const safeLinkedin = sanitizeExternalHref(seq.contact?.linkedinUrl);
            const safeEmailSource = sanitizeExternalHref(seq.contact?.emailSourceUrl);
            const safeJobUrl = sanitizeExternalHref(seq.jobUrl);
            const isTerminal =
              seq.status === 'stopped' || seq.status === 'replied' || seq.status === 'completed';

            return (
              <Card key={seq.id} data-testid={`sequence-card-${seq.id}`}>
                <CardContent className="p-4 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm text-[var(--foreground)]">
                          {seq.company}
                        </span>
                        <span className="text-xs text-[var(--muted-foreground)]">
                          {seq.roleTitle}
                        </span>
                        <span
                          className={cn(
                            'text-[11px] font-mono uppercase tracking-wider font-semibold',
                            statusAccentClass(seq.status)
                          )}
                        >
                          {seq.status.replace('_', ' ')}
                        </span>
                        <span className="text-[11px] text-[var(--muted-foreground)]">
                          · {seq.mode}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted-foreground)]">
                        <span>
                          Target:{' '}
                          <strong className="font-medium text-[var(--foreground)]">
                            {seq.contact?.founderName || 'Founding Team'}
                          </strong>
                          {seq.contact?.founderTitle ? ` (${seq.contact.founderTitle})` : ''}
                        </span>

                        {safeLinkedin ? (
                          <a
                            href={safeLinkedin}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
                          >
                            <Linkedin className="h-3 w-3" />
                            LinkedIn
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        ) : (
                          <span>No LinkedIn URL found</span>
                        )}

                        {seq.contact?.email ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Mail className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                            <span className="font-mono text-[var(--foreground)]">
                              {seq.contact.email}
                            </span>
                            {safeEmailSource && (
                              <a
                                href={safeEmailSource}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[11px] text-[var(--accent)] hover:underline"
                              >
                                (source)
                              </a>
                            )}
                          </span>
                        ) : (
                          <span>No public email found (never guessed)</span>
                        )}

                        {safeJobUrl && (
                          <a
                            href={safeJobUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 hover:text-[var(--foreground)]"
                          >
                            Listing
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>

                      {seq.stopReason && (
                        <div className="text-xs text-[var(--muted-foreground)]">
                          Note: {seq.stopReason}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {!isTerminal && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busyKey !== null}
                          onClick={() => void handleMarkReplied(seq.id, seq.company)}
                        >
                          {busyKey === `reply-${seq.id}` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                          )}
                          Mark Replied
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* 4-step timeline */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2 border-t border-[var(--border)]">
                    {seq.touches.map((touch) => (
                      <div
                        key={touch.id}
                        className="rounded border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-1 text-xs"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-medium text-[var(--foreground)]">
                            {touch.stepOrder}. {STEP_LABELS[touch.channel] ?? touch.channel}
                            {touch.isFollowup ? ' (Follow-up)' : ''}
                          </span>
                          <span
                            className={cn(
                              'text-[10px] font-mono uppercase tracking-wider font-semibold',
                              statusAccentClass(touch.status)
                            )}
                          >
                            {touch.status.replace('_', ' ')}
                          </span>
                        </div>

                        <div className="text-[11px] text-[var(--muted-foreground)] flex items-center gap-1 tabular-nums">
                          <Clock className="h-3 w-3 shrink-0" />
                          <span>
                            {touch.sentAt
                              ? `Sent ${formatShortTime(touch.sentAt)}`
                              : `Scheduled ${formatShortTime(touch.scheduledAt)}`}
                          </span>
                        </div>

                        {touch.skipReason && (
                          <div className="text-[11px] text-[var(--muted-foreground)] line-clamp-2">
                            {touch.skipReason}
                          </div>
                        )}
                        {touch.errorMessage && (
                          <div className="text-[11px] text-red-600 dark:text-red-400 line-clamp-2">
                            {touch.errorMessage}
                          </div>
                        )}

                        {touch.screenshotPath && (
                          <button
                            type="button"
                            onClick={() => void handleViewEvidence(touch, seq.company)}
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline cursor-pointer pt-0.5"
                          >
                            <Eye className="h-3 w-3" />
                            View evidence
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Start Sequence + First-Run Consent Modal */}
      {startModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Start Founder Outreach Sequence"
        >
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-lg w-full max-w-3xl max-h-[88vh] flex flex-col shadow-xl">
            <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">Start Founder Outreach Sequence</h2>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Select startup jobs. Assisted mode is default and requires review before sending.
                </p>
              </div>
              <button
                type="button"
                className="p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                onClick={() => setStartModalOpen(false)}
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="relative flex-1">
                  <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    value={jobSearch}
                    onChange={(e) => setJobSearch(e.target.value)}
                    placeholder="Search discovered jobs..."
                    className="pl-8 h-8 text-xs"
                  />
                </div>
                <div className="flex items-center gap-1 p-0.5 bg-[var(--secondary)] rounded-md shrink-0">
                  <button
                    type="button"
                    onClick={() => setStartMode('assisted')}
                    className={cn(
                      'px-2.5 py-1 rounded text-xs font-medium cursor-pointer',
                      startMode === 'assisted'
                        ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                        : 'text-[var(--muted-foreground)]'
                    )}
                  >
                    Assisted
                  </button>
                  <button
                    type="button"
                    onClick={() => setStartMode('autonomous')}
                    className={cn(
                      'px-2.5 py-1 rounded text-xs font-medium cursor-pointer',
                      startMode === 'autonomous'
                        ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                        : 'text-[var(--muted-foreground)]'
                    )}
                  >
                    Autonomous
                  </button>
                </div>
              </div>

              {/* Job selection list */}
              <div className="border border-[var(--border)] rounded-md divide-y divide-[var(--border)] max-h-56 overflow-y-auto">
                {jobsLoading ? (
                  <div className="p-6 text-center text-xs text-[var(--muted-foreground)]">
                    Loading jobs...
                  </div>
                ) : filteredModalJobs.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[var(--muted-foreground)]">
                    No open jobs found. Discover jobs first in the Job Discovery tab.
                  </div>
                ) : (
                  filteredModalJobs.map((job) => {
                    const checked = selectedJobIds.includes(job.id);
                    return (
                      <div
                        key={job.id}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs hover:bg-[var(--secondary)]/50"
                      >
                        <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleJobSelection(job.id)}
                            className="h-3.5 w-3.5"
                          />
                          <div className="min-w-0">
                            <div className="font-medium text-[var(--foreground)] truncate">
                              {job.company} — {job.title}
                            </div>
                            <div className="text-[11px] text-[var(--muted-foreground)] truncate">
                              {job.source}
                              {job.location ? ` · ${job.location}` : ''}
                              {job.matchScore != null ? ` · Match ${Math.round(job.matchScore)}%` : ''}
                            </div>
                          </div>
                        </label>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-[11px] shrink-0"
                          disabled={previewLoadingId === job.id}
                          onClick={() => void handlePreviewJob(job.id)}
                        >
                          {previewLoadingId === job.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Eye className="h-3 w-3" />
                          )}
                          Preview
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Optional live preview of resolved contact & drafts */}
              {activePreview && (
                <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3 space-y-2 text-xs">
                  <div className="font-semibold text-[var(--foreground)]">
                    Preview: {activePreview.company} — {activePreview.roleTitle}
                  </div>
                  <div className="text-[var(--muted-foreground)]">
                    Founder: {activePreview.contact.founderName} ({activePreview.contact.founderTitle}) ·{' '}
                    Email: {activePreview.contact.email || 'None found (email step will skip)'}
                  </div>
                  {activePreview.duplicateWarning && (
                    <div className="text-amber-700 dark:text-amber-300">
                      Warning: {activePreview.duplicateWarning}
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                    <div className="border border-[var(--border)] rounded p-2">
                      <div className="font-medium text-[11px] text-[var(--muted-foreground)] mb-1">
                        LinkedIn Note ({activePreview.drafts.linkedinNote.length}/{activePreview.drafts.linkedinMaxChars})
                      </div>
                      <p className="text-[11px] whitespace-pre-wrap">{activePreview.drafts.linkedinNote}</p>
                    </div>
                    <div className="border border-[var(--border)] rounded p-2">
                      <div className="font-medium text-[11px] text-[var(--muted-foreground)] mb-1">
                        WaaS Note ({activePreview.drafts.waasNote.length}/{activePreview.drafts.waasMaxChars})
                      </div>
                      <p className="text-[11px] whitespace-pre-wrap">{activePreview.drafts.waasNote}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* First-run risk consent checkboxes */}
              {!consentRemembered && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3.5 space-y-2.5 text-xs">
                  <div className="font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    First-Run Safety & Platform Terms Acknowledgment
                  </div>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={consentLinkedinAck}
                      onChange={(e) => setConsentLinkedinAck(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <strong>LinkedIn rules:</strong> LinkedIn prohibits automated connection bots and may restrict accounts. LinkedIn Auto-Send stays OFF by default (assisted pre-fill only).
                    </span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={consentYcAck}
                      onChange={(e) => setConsentYcAck(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <strong>YC Work at a Startup:</strong> Application notes go directly to startup founders. I will review drafts and respect YC&apos;s User Agreement.
                    </span>
                  </label>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={consentEmailAck}
                      onChange={(e) => setConsentEmailAck(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <strong>Email deliverability & single-owner use:</strong> Emails are only sent to publicly listed addresses (never guessed), capped daily, with at most one follow-up, and stopped immediately on reply or opt-out.
                    </span>
                  </label>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-[var(--border)] flex items-center justify-between gap-3">
              <span className="text-xs text-[var(--muted-foreground)] tabular-nums">
                {selectedJobIds.length} job{selectedJobIds.length === 1 ? '' : 's'} selected
              </span>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setStartModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="accent"
                  size="sm"
                  disabled={selectedJobIds.length === 0 || !consentComplete || busyKey === 'start'}
                  onClick={() => void handleStartSequences()}
                >
                  {busyKey === 'start' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Start {selectedJobIds.length > 0 ? `(${selectedJobIds.length})` : ''}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* LinkedIn Auto-Send Risk Confirmation Modal */}
      {linkedinRiskModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Enable LinkedIn Auto-Send Risk Acknowledgment"
        >
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-lg w-full max-w-md shadow-xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300 font-semibold text-sm">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Enable LinkedIn Auto-Send?</span>
              </div>
              <button
                type="button"
                className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                onClick={() => setLinkedinRiskModalOpen(false)}
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs text-[var(--muted-foreground)] leading-relaxed">
              LinkedIn&apos;s terms prohibit automated connection invitations and repeated warnings can lead to permanent account restriction. Leaving this OFF keeps LinkedIn in assisted mode (AutoApply opens the profile and pre-fills the note, and you click Send).
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="linkedin-risk-phrase" className="text-xs">
                Type <span className="font-mono font-semibold">{LINKEDIN_AUTOSEND_PHRASE}</span> to confirm:
              </Label>
              <Input
                id="linkedin-risk-phrase"
                value={linkedinPhraseInput}
                onChange={(e) => setLinkedinPhraseInput(e.target.value)}
                placeholder={LINKEDIN_AUTOSEND_PHRASE}
                className="h-9 text-xs font-mono"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setLinkedinRiskModalOpen(false)}>
                Keep Assisted (Safe)
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={
                  linkedinPhraseInput.trim().toUpperCase() !== LINKEDIN_AUTOSEND_PHRASE ||
                  busyKey === 'li-autosend'
                }
                onClick={() => void handleConfirmLinkedinAutoSend()}
              >
                Enable Auto-Send
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Screenshot Evidence Lightbox */}
      {evidenceModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Outreach step evidence"
        >
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-lg w-full max-w-4xl max-h-[90vh] flex flex-col shadow-xl">
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">{evidenceModal.title}</span>
              <button
                type="button"
                onClick={() => setEvidenceModal(null)}
                className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                aria-label="Close evidence preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 overflow-auto flex items-center justify-center min-h-[260px]">
              {evidenceModal.loading ? (
                <Loader2 className="h-6 w-6 animate-spin text-[var(--muted-foreground)]" />
              ) : evidenceModal.error ? (
                <div className="text-xs text-red-600 dark:text-red-400">{evidenceModal.error}</div>
              ) : evidenceModal.dataUrl ? (
                <img
                  src={evidenceModal.dataUrl}
                  alt={evidenceModal.title}
                  className="max-w-full rounded border border-[var(--border)]"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
