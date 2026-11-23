import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  BarChart3,
  Calendar,
  Download,
  ExternalLink,
  Ghost,
  Inbox,
  Kanban,
  Loader2,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Send,
  X,
} from 'lucide-react';
import {
  sanitizeExternalHref,
  type AppSettings,
  type ApplicationBoardItem,
  type ApplicationStatus,
  type ApplicationTimelineEvent,
  type DocumentVersionRecord,
  type EmailClassification,
  type InboxEmailRecord,
  type InboxWeeklyAnalytics,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import {
  getWorkspaceAccessToken,
  initWorkspaceAuth,
  signInWithGoogleWorkspace,
  signOutWorkspace,
} from '@/lib/googleWorkspaceAuth';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { ApplicationTimelineDrawer } from './inbox/ApplicationTimelineDrawer';
import { GoogleSignInButton } from './inbox/GoogleSignInButton';
import { WeeklyAnalyticsPanel } from './inbox/WeeklyAnalyticsPanel';

interface InboxViewProps {
  settings: AppSettings;
  onRefreshStats: () => Promise<void>;
  onExportCsv?: () => Promise<void>;
}

type InboxTab = 'kanban' | 'emails' | 'analytics';

interface KanbanColumnDef {
  id: 'applied' | 'screening' | 'interview' | 'offer' | 'rejected' | 'ghosted';
  label: string;
  targetStatus: ApplicationStatus;
  matches: (status: ApplicationStatus) => boolean;
}

const KANBAN_COLUMNS: KanbanColumnDef[] = [
  {
    id: 'applied',
    label: 'Applied',
    targetStatus: 'submitted',
    matches: (s) => ['submitted', 'applied', 'acknowledged', 'ready_for_review', 'tailoring', 'discovered'].includes(s),
  },
  {
    id: 'screening',
    label: 'Screening',
    targetStatus: 'screening',
    matches: (s) => s === 'screening',
  },
  {
    id: 'interview',
    label: 'Interview',
    targetStatus: 'interview',
    matches: (s) => s === 'interview',
  },
  {
    id: 'offer',
    label: 'Offer',
    targetStatus: 'offer',
    matches: (s) => s === 'offer',
  },
  {
    id: 'rejected',
    label: 'Rejected',
    targetStatus: 'rejected',
    matches: (s) => s === 'rejected',
  },
  {
    id: 'ghosted',
    label: 'Ghosted',
    targetStatus: 'ghosted',
    matches: (s) => s === 'ghosted',
  },
];

const CLASSIFICATION_LABELS: Record<EmailClassification, string> = {
  interview_invite: 'Interview Invite',
  assessment: 'Assessment',
  recruiter_reply: 'Recruiter Reply',
  acknowledgment: 'Acknowledgment',
  offer: 'Offer',
  rejection: 'Rejection',
  other: 'Other',
};

function downloadTextFile(fileName: string, content: string, mime = 'text/calendar;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function InboxView({ settings, onRefreshStats, onExportCsv }: InboxViewProps) {
  const [activeTab, setActiveTab] = useState<InboxTab>('kanban');
  const [boardItems, setBoardItems] = useState<ApplicationBoardItem[]>([]);
  const [emails, setEmails] = useState<InboxEmailRecord[]>([]);
  const [analytics, setAnalytics] = useState<InboxWeeklyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters
  const [boardSearch, setBoardSearch] = useState('');
  const [boardSource, setBoardSource] = useState('all');
  const [emailClassification, setEmailClassification] = useState<EmailClassification | 'all'>('all');
  const [emailSearch, setEmailSearch] = useState('');
  const [linkedOnly, setLinkedOnly] = useState(false);
  const [draggingAppId, setDraggingAppId] = useState<number | null>(null);

  // Google Workspace Auth state (access token stored strictly in memory in googleWorkspaceAuth.ts)
  const [workspaceUser, setWorkspaceUser] = useState<User | null>(null);
  const [hasWorkspaceToken, setHasWorkspaceToken] = useState(false);
  const [signingInGoogle, setSigningInGoogle] = useState(false);

  // Timeline Drawer state
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineData, setTimelineData] = useState<{
    application: ApplicationBoardItem;
    events: ApplicationTimelineEvent[];
    documents: DocumentVersionRecord[];
    emails: InboxEmailRecord[];
  } | null>(null);

  // Import Email modal
  const [importOpen, setImportOpen] = useState(false);
  const [importForm, setImportForm] = useState({
    fromName: '',
    fromEmail: '',
    subject: '',
    bodyText: '',
    threadId: '',
  });
  const [importing, setImporting] = useState(false);

  // Reply confirmation modal (MANDATORY confirmation before sending email)
  const [replyModal, setReplyModal] = useState<{
    email: InboxEmailRecord;
    toEmail: string;
    subject: string;
    body: string;
    confirmStep: boolean;
    sending: boolean;
  } | null>(null);

  // Calendar confirmation modal (MANDATORY confirmation before Google Calendar mutation)
  const [calendarModal, setCalendarModal] = useState<{
    emailId?: number;
    applicationId?: number;
    title: string;
    startIso: string;
    endIso: string;
    location: string;
    description: string;
    saving: boolean;
  } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [boardRes, emailRes, analyticsRes] = await Promise.all([
        ipcClient.invoke('applications:listBoard', { limit: 250 }),
        ipcClient.invoke('inbox:listEmails', { limit: 200 }),
        ipcClient.invoke('analytics:getWeekly', { weeks: 8 }),
      ]);
      setBoardItems(boardRes.applications);
      setEmails(emailRes.emails);
      setAnalytics(analyticsRes);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const unsub = initWorkspaceAuth(
      (user) => {
        setWorkspaceUser(user);
        setHasWorkspaceToken(Boolean(getWorkspaceAccessToken()));
      },
      () => {
        setWorkspaceUser(null);
        setHasWorkspaceToken(false);
      }
    );
    return unsub;
  }, []);

  const handleSyncNow = useCallback(
    async (silent = false) => {
      setSyncing(true);
      if (!silent) {
        setFeedback(null);
        setErrorMsg(null);
      }
      try {
        const accessToken = getWorkspaceAccessToken() ?? undefined;
        const res = await ipcClient.invoke('inbox:syncNow', {
          provider: accessToken ? 'gmail_oauth' : 'auto',
          accessToken,
          triggerAutoGhost: true,
        });
        await loadAll();
        await onRefreshStats();

        if (res.notifications.length > 0 && typeof window !== 'undefined' && 'Notification' in window) {
          if (Notification.permission === 'granted') {
            for (const alert of res.notifications) {
              new Notification(alert.title, { body: alert.body });
            }
          }
        }

        if (!silent) {
          const warnPart = res.errors.length > 0 ? ` (${res.errors[0]})` : '';
          setFeedback(
            `Sync (${res.providerUsed}): ${res.syncedCount} new email(s), ${res.linkedCount} linked, ${res.ghostedCount} auto-ghosted.${warnPart}`
          );
        }
      } catch (err) {
        if (!silent) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSyncing(false);
      }
    },
    [loadAll, onRefreshStats]
  );

  // Foreground periodic polling matching user's configured interval (default 5 min)
  useEffect(() => {
    if (!settings.inboxPollEnabled) return;
    const ms = Math.max(60_000, settings.inboxPollMinutes * 60_000);
    const id = window.setInterval(() => {
      void handleSyncNow(true);
    }, ms);
    return () => window.clearInterval(id);
  }, [settings.inboxPollEnabled, settings.inboxPollMinutes, handleSyncNow]);

  // Escape key closes open modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (calendarModal) setCalendarModal(null);
      else if (replyModal) setReplyModal(null);
      else if (importOpen) setImportOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [calendarModal, replyModal, importOpen]);

  const handleGoogleSignIn = async () => {
    setSigningInGoogle(true);
    setErrorMsg(null);
    try {
      const res = await signInWithGoogleWorkspace();
      if (res) {
        setWorkspaceUser(res.user);
        setHasWorkspaceToken(true);
        setFeedback(`Connected Google Workspace (${res.user.email ?? 'signed in'}).`);
        await handleSyncNow(false);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSigningInGoogle(false);
    }
  };

  const handleGoogleSignOut = async () => {
    await signOutWorkspace();
    setWorkspaceUser(null);
    setHasWorkspaceToken(false);
    setFeedback('Signed out of Google Workspace (in-memory token cleared).');
  };

  const openTimeline = async (applicationId: number) => {
    setTimelineOpen(true);
    setTimelineLoading(true);
    try {
      const res = await ipcClient.invoke('applications:getTimeline', { applicationId });
      setTimelineData(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setTimelineOpen(false);
    } finally {
      setTimelineLoading(false);
    }
  };

  const handleUpdateAppStatus = async (
    applicationId: number,
    status: ApplicationStatus,
    note?: string
  ) => {
    try {
      await ipcClient.invoke('applications:updateStatus', { applicationId, status, note });
      await loadAll();
      await onRefreshStats();
      if (timelineOpen && timelineData?.application.id === applicationId) {
        const refreshed = await ipcClient.invoke('applications:getTimeline', { applicationId });
        setTimelineData(refreshed);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddNote = async (applicationId: number, title: string, description: string) => {
    await ipcClient.invoke('applications:addNote', { applicationId, title, description });
    const refreshed = await ipcClient.invoke('applications:getTimeline', { applicationId });
    setTimelineData(refreshed);
  };

  const handleCheckGhosted = async () => {
    setErrorMsg(null);
    const res = await ipcClient.invoke('applications:markGhostedNow', {
      afterDays: settings.autoGhostAfterDays,
    });
    await loadAll();
    await onRefreshStats();
    setFeedback(
      res.ghostedCount > 0
        ? `Marked ${res.ghostedCount} application(s) as Ghosted (>${settings.autoGhostAfterDays}d without response).`
        : `No applications exceeded the ${settings.autoGhostAfterDays}-day ghost threshold.`
    );
  };

  const handleImportEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importForm.fromEmail.trim() || !importForm.subject.trim() || !importForm.bodyText.trim()) {
      return;
    }
    setImporting(true);
    setErrorMsg(null);
    try {
      const created = await ipcClient.invoke('inbox:ingestEmail', {
        fromName: importForm.fromName.trim(),
        fromEmail: importForm.fromEmail.trim(),
        subject: importForm.subject.trim(),
        bodyText: importForm.bodyText.trim(),
        threadId: importForm.threadId.trim() || undefined,
      });
      setImportOpen(false);
      setImportForm({ fromName: '', fromEmail: '', subject: '', bodyText: '', threadId: '' });
      await loadAll();
      await onRefreshStats();
      setFeedback(
        `Ingested email [${created.classification}]${
          created.linkedCompany ? ` -> linked to ${created.linkedCompany}` : ' (unlinked)'
        }.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleExportIcs = async (params: { emailId?: number; applicationId?: number }) => {
    const res = await ipcClient.invoke('inbox:exportIcs', params);
    downloadTextFile(res.fileName, res.icsContent);
    setFeedback(`Downloaded ${res.fileName}`);
  };

  const openReplyConfirm = (email: InboxEmailRecord) => {
    setReplyModal({
      email,
      toEmail: email.fromEmail,
      subject: email.suggestedReplySubject || `Re: ${email.subject}`,
      body:
        email.suggestedReplyBody ||
        `Hello ${email.fromName || 'Hiring Team'},\n\nThank you for your message regarding ${email.linkedRole || email.subject}.\n\nBest regards,`,
      confirmStep: false,
      sending: false,
    });
  };

  const handleConfirmSendReply = async () => {
    if (!replyModal) return;
    setReplyModal((prev) => (prev ? { ...prev, sending: true } : null));
    setErrorMsg(null);
    try {
      const accessToken = getWorkspaceAccessToken() ?? undefined;
      const res = await ipcClient.invoke('inbox:sendReply', {
        emailId: replyModal.email.id,
        toEmail: replyModal.toEmail.trim(),
        subject: replyModal.subject.trim(),
        body: replyModal.body.trim(),
        accessToken,
      });
      setReplyModal(null);
      await loadAll();
      await onRefreshStats();
      if (timelineOpen && timelineData) {
        const refreshed = await ipcClient.invoke('applications:getTimeline', {
          applicationId: timelineData.application.id,
        });
        setTimelineData(refreshed);
      }
      setFeedback(`Reply sent to ${replyModal.toEmail} via ${res.transportUsed}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setReplyModal((prev) => (prev ? { ...prev, sending: false } : null));
    }
  };

  const openCalendarConfirm = (email?: InboxEmailRecord, app?: ApplicationBoardItem) => {
    const baseStart = email?.extractedDetails.startIso
      ? new Date(email.extractedDetails.startIso)
      : new Date(Date.now() + 86_400_000);
    const startIso = baseStart.toISOString().slice(0, 16);
    const endDate = email?.extractedDetails.endIso
      ? new Date(email.extractedDetails.endIso)
      : new Date(baseStart.getTime() + 45 * 60_000);
    const endIso = endDate.toISOString().slice(0, 16);

    const title = email
      ? `${email.classification === 'assessment' ? 'Assessment' : 'Interview'}: ${
          email.linkedCompany ? `${email.linkedCompany} — ${email.linkedRole ?? ''}` : email.subject
        }`
      : `Interview: ${app ? `${app.company} — ${app.title}` : 'Application'}`;

    setCalendarModal({
      emailId: email?.id,
      applicationId: app?.id ?? email?.applicationId ?? undefined,
      title,
      startIso,
      endIso,
      location: email?.extractedDetails.links[0] ?? '',
      description: email
        ? `From: ${email.fromEmail}\n${email.extractedDetails.links.join('\n')}`
        : app?.applyUrl ?? '',
      saving: false,
    });
  };

  const handleConfirmCreateCalendar = async () => {
    if (!calendarModal) return;
    setCalendarModal((prev) => (prev ? { ...prev, saving: true } : null));
    setErrorMsg(null);
    try {
      const accessToken = getWorkspaceAccessToken() ?? undefined;
      const startIsoFull = new Date(calendarModal.startIso).toISOString();
      const endIsoFull = new Date(calendarModal.endIso).toISOString();
      const res = await ipcClient.invoke('inbox:createCalendarEvent', {
        emailId: calendarModal.emailId,
        applicationId: calendarModal.applicationId,
        title: calendarModal.title.trim(),
        startIso: startIsoFull,
        endIso: endIsoFull,
        location: calendarModal.location.trim(),
        description: calendarModal.description.trim(),
        accessToken,
      });
      if (!res.googleEventId) {
        downloadTextFile(res.fileName, res.icsContent);
      }
      setCalendarModal(null);
      await loadAll();
      await onRefreshStats();
      if (timelineOpen && timelineData) {
        const refreshed = await ipcClient.invoke('applications:getTimeline', {
          applicationId: timelineData.application.id,
        });
        setTimelineData(refreshed);
      }
      setFeedback(
        res.googleEventId
          ? `Google Calendar event created (ID: ${res.googleEventId}).`
          : `Downloaded ${res.fileName} (.ics calendar invite). Connect Google above to push directly to Google Calendar.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setCalendarModal((prev) => (prev ? { ...prev, saving: false } : null));
    }
  };

  const distinctSources = useMemo(
    () => Array.from(new Set(boardItems.map((i) => i.source))).sort(),
    [boardItems]
  );

  const filteredBoard = useMemo(() => {
    const q = boardSearch.trim().toLowerCase();
    return boardItems.filter((item) => {
      if (boardSource !== 'all' && item.source !== boardSource) return false;
      if (q) {
        const blob = `${item.company} ${item.title} ${item.location} ${item.source}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
  }, [boardItems, boardSearch, boardSource]);

  const filteredEmails = useMemo(() => {
    const q = emailSearch.trim().toLowerCase();
    return emails.filter((e) => {
      if (emailClassification !== 'all' && e.classification !== emailClassification) return false;
      if (linkedOnly && e.applicationId === null) return false;
      if (q) {
        const blob = `${e.fromName} ${e.fromEmail} ${e.subject} ${e.bodyText} ${e.linkedCompany ?? ''}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
  }, [emails, emailClassification, linkedOnly, emailSearch]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Tracker &amp; Inbox</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Follow every application from applied to offer, sync recruiter emails, and add
            interviews to your calendar.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {hasWorkspaceToken && workspaceUser ? (
            <div className="inline-flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs">
              <span className="font-medium truncate max-w-[160px]" title={workspaceUser.email ?? ''}>
                {workspaceUser.email || 'Google Connected'}
              </span>
              <button
                type="button"
                onClick={() => void handleGoogleSignOut()}
                className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] inline-flex items-center gap-1 cursor-pointer"
                title="Disconnect Google Workspace"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            </div>
          ) : (
            <GoogleSignInButton
              loading={signingInGoogle}
              onClick={() => void handleGoogleSignIn()}
            />
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (onExportCsv) {
                void onExportCsv();
              } else {
                void ipcClient.invoke('applications:exportCsv').then((res) => {
                  downloadTextFile(res.fileName, res.csv, 'text/csv;charset=utf-8');
                  setFeedback(`Exported ${res.rowCount} application(s) to ${res.fileName}.`);
                });
              }
            }}
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setImportOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            Import Email
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleCheckGhosted()}
          >
            <Ghost className="h-3.5 w-3.5" />
            Check Ghosted ({settings.autoGhostAfterDays}d)
          </Button>
          <Button
            variant="accent"
            size="sm"
            onClick={() => void handleSyncNow(false)}
            disabled={syncing}
          >
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Sync Inbox
          </Button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 px-4 py-2.5 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5">
          {(
            [
              { id: 'kanban', label: `Kanban Board (${boardItems.length})`, icon: Kanban },
              { id: 'emails', label: `Inbox Emails (${emails.length})`, icon: Inbox },
              { id: 'analytics', label: 'Weekly Analytics', icon: BarChart3 },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xs transition-colors cursor-pointer',
                  active
                    ? 'bg-[var(--secondary)] text-[var(--foreground)] font-semibold'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {activeTab === 'kanban' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <Input
                value={boardSearch}
                onChange={(e) => setBoardSearch(e.target.value)}
                placeholder="Search company or role..."
                className="pl-8 h-8 text-xs"
              />
            </div>
            <Select
              aria-label="Filter board by source"
              value={boardSource}
              onChange={(e) => setBoardSource(e.target.value)}
              className="h-8 text-xs w-36"
            >
              <option value="all">All Sources</option>
              {distinctSources.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          </div>
        )}

        {activeTab === 'emails' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <Input
                value={emailSearch}
                onChange={(e) => setEmailSearch(e.target.value)}
                placeholder="Search subject, sender..."
                className="pl-8 h-8 text-xs"
              />
            </div>
            <Select
              aria-label="Filter emails by classification"
              value={emailClassification}
              onChange={(e) => setEmailClassification(e.target.value as EmailClassification | 'all')}
              className="h-8 text-xs w-40"
            >
              <option value="all">All Classifications</option>
              {(Object.keys(CLASSIFICATION_LABELS) as EmailClassification[]).map((c) => (
                <option key={c} value={c}>
                  {CLASSIFICATION_LABELS[c]}
                </option>
              ))}
            </Select>
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted-foreground)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={linkedOnly}
                onChange={(e) => setLinkedOnly(e.target.checked)}
                className="rounded border-[var(--border)]"
              />
              Linked only
            </label>
          </div>
        )}
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-[var(--muted-foreground)]">
          Loading pipeline board and inbox history...
        </div>
      ) : activeTab === 'kanban' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-3 items-start">
          {KANBAN_COLUMNS.map((col) => {
            const colItems = filteredBoard.filter((item) => col.matches(item.status));
            return (
              <div
                key={col.id}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (draggingAppId !== null) {
                    void handleUpdateAppStatus(draggingAppId, col.targetStatus);
                    setDraggingAppId(null);
                  }
                }}
                className="rounded-md border border-[var(--border)] bg-[var(--secondary)]/35 p-2.5 min-h-[280px] space-y-2.5"
              >
                <div className="flex items-center justify-between px-1 pb-1 border-b border-[var(--border)]">
                  <span className="text-xs font-semibold uppercase tracking-wider">{col.label}</span>
                  <span className="text-xs font-mono text-[var(--muted-foreground)]">
                    {colItems.length}
                  </span>
                </div>

                {colItems.length === 0 ? (
                  <div className="py-8 text-center text-[11px] text-[var(--muted-foreground)]">
                    No applications
                  </div>
                ) : (
                  <div className="space-y-2">
                    {colItems.map((item) => (
                      <Card
                        key={item.id}
                        draggable
                        onDragStart={() => setDraggingAppId(item.id)}
                        onDragEnd={() => setDraggingAppId(null)}
                        className="cursor-grab active:cursor-grabbing hover:border-[var(--accent)]/60 transition-colors"
                      >
                        <CardContent className="p-2.5 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => void openTimeline(item.id)}
                              className="text-left min-w-0 flex-1 cursor-pointer group"
                            >
                              <div className="text-xs font-semibold truncate group-hover:text-[var(--accent)]">
                                {item.company}
                              </div>
                              <div className="text-[11px] text-[var(--muted-foreground)] line-clamp-2">
                                {item.title}
                              </div>
                            </button>
                            {item.matchScore !== null && (
                              <span className="text-[11px] font-mono font-semibold text-[var(--foreground)] shrink-0">
                                {Math.round(item.matchScore)}%
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                            <span className="font-mono uppercase">{item.source}</span>
                            {item.status === 'acknowledged' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-sky-600 dark:text-sky-400 font-medium">
                                  Acknowledged
                                </span>
                              </>
                            )}
                            {item.latestClassification && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-[var(--foreground)]">
                                  {CLASSIFICATION_LABELS[item.latestClassification]}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                            <span className="font-mono">{item.emailsCount} email(s)</span>
                            <button
                              type="button"
                              onClick={() => void openTimeline(item.id)}
                              className="text-[var(--accent)] hover:underline cursor-pointer font-medium"
                            >
                              Timeline
                            </button>
                          </div>

                          <Select
                            aria-label={`Stage for ${item.company} ${item.title}`}
                            value={item.status}
                            onChange={(e) =>
                              void handleUpdateAppStatus(item.id, e.target.value as ApplicationStatus)
                            }
                            className="h-7 text-[11px]"
                          >
                            <option value="submitted">Applied / Submitted</option>
                            <option value="acknowledged">Acknowledged</option>
                            <option value="screening">Screening</option>
                            <option value="interview">Interview</option>
                            <option value="offer">Offer</option>
                            <option value="rejected">Rejected</option>
                            <option value="ghosted">Ghosted</option>
                          </Select>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : activeTab === 'emails' ? (
        filteredEmails.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center space-y-2">
              <Mail className="h-8 w-8 mx-auto text-[var(--muted-foreground)] opacity-60" />
              <div className="text-sm font-medium">No inbox emails tracked yet</div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
                Sign in with Google Workspace, configure IMAP in Settings, or click Import Email to
                classify recruiter replies, LinkedIn/Naukri updates, and interview invites.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {filteredEmails.map((em) => (
              <Card key={em.id}>
                <CardContent className="p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={cn(
                            'font-semibold',
                            em.classification === 'offer'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : em.classification === 'interview_invite' || em.classification === 'assessment'
                                ? 'text-[var(--accent)]'
                                : em.classification === 'rejection'
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-[var(--foreground)]'
                          )}
                        >
                          {CLASSIFICATION_LABELS[em.classification]}
                        </span>
                        {em.extractedDetails.platformNotice && (
                          <>
                            <span className="text-[var(--muted-foreground)]" aria-hidden="true">·</span>
                            <span className="font-mono text-[var(--muted-foreground)]">
                              {em.extractedDetails.platformNotice}
                            </span>
                          </>
                        )}
                        <span className="text-[var(--muted-foreground)]" aria-hidden="true">·</span>
                        <span className="font-mono text-[var(--muted-foreground)]">
                          via {em.provider}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold pt-1">{em.subject}</h3>
                      <div className="text-xs text-[var(--muted-foreground)]">
                        From: {em.fromName ? `${em.fromName} <${em.fromEmail}>` : em.fromEmail} ·{' '}
                        {new Date(em.receivedAt).toLocaleString()}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Select
                        aria-label={`Link email ${em.id} to application`}
                        value={em.applicationId ? String(em.applicationId) : ''}
                        onChange={(e) => {
                          const val = e.target.value ? Number(e.target.value) : null;
                          void ipcClient
                            .invoke('inbox:linkEmail', { emailId: em.id, applicationId: val })
                            .then(() => loadAll());
                        }}
                        className="h-8 text-xs w-52"
                      >
                        <option value="">Unlinked email</option>
                        {boardItems.map((app) => (
                          <option key={app.id} value={String(app.id)}>
                            {app.company} — {app.title}
                          </option>
                        ))}
                      </Select>
                      {em.applicationId && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void openTimeline(em.applicationId!)}
                        >
                          Open Timeline
                        </Button>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-[var(--foreground)]/90 whitespace-pre-wrap bg-[var(--secondary)]/35 rounded p-3 border border-[var(--border)]">
                    {em.bodyText}
                  </p>

                  {(em.extractedDetails.dates.length > 0 ||
                    em.extractedDetails.interviewer ||
                    em.extractedDetails.deadlines.length > 0 ||
                    em.extractedDetails.links.length > 0) && (
                    <div className="flex flex-wrap gap-3 text-xs text-[var(--muted-foreground)]">
                      {em.extractedDetails.interviewer && (
                        <span>
                          Interviewer:{' '}
                          <strong className="text-[var(--foreground)]">
                            {em.extractedDetails.interviewer}
                          </strong>
                        </span>
                      )}
                      {em.extractedDetails.dates.length > 0 && (
                        <span>
                          Dates:{' '}
                          <strong className="text-[var(--foreground)]">
                            {em.extractedDetails.dates.join(', ')}
                          </strong>
                        </span>
                      )}
                      {em.extractedDetails.deadlines.length > 0 && (
                        <span>
                          Deadlines:{' '}
                          <strong className="text-[var(--foreground)]">
                            {em.extractedDetails.deadlines.join(', ')}
                          </strong>
                        </span>
                      )}
                      {em.extractedDetails.links
                        .map((link) => sanitizeExternalHref(link))
                        .filter(Boolean)
                        .slice(0, 2)
                        .map((safeLink) => (
                          <a
                            key={safeLink}
                            href={safeLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Meeting / Assessment Link
                          </a>
                        ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border)]">
                    <div className="text-xs text-[var(--muted-foreground)]">
                      {em.replyStatus === 'sent' || em.replyStatus === 'auto_sent'
                        ? `Reply ${em.replyStatus === 'auto_sent' ? 'auto-sent' : 'sent'}`
                        : em.suggestedReplyBody
                          ? 'Suggested reply drafted (never auto-sent without permission)'
                          : 'No reply needed'}
                      {sanitizeExternalHref(em.calendarEventLink) && (
                        <>
                          {' · '}
                          <a
                            href={sanitizeExternalHref(em.calendarEventLink)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[var(--accent)] hover:underline"
                          >
                            View Google Calendar Event
                          </a>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {(em.classification === 'interview_invite' ||
                        em.classification === 'assessment' ||
                        em.icsContent) && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleExportIcs({ emailId: em.id })}
                          >
                            <Download className="h-3.5 w-3.5" />
                            Download .ics
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openCalendarConfirm(em)}
                          >
                            <Calendar className="h-3.5 w-3.5" />
                            Add to Calendar
                          </Button>
                        </>
                      )}
                      <Button variant="default" size="sm" onClick={() => openReplyConfirm(em)}>
                        <Send className="h-3.5 w-3.5" />
                        Review &amp; Send Reply
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )
      ) : (
        <WeeklyAnalyticsPanel analytics={analytics} />
      )}

      <ApplicationTimelineDrawer
        open={timelineOpen}
        loading={timelineLoading}
        data={timelineData}
        onClose={() => setTimelineOpen(false)}
        onUpdateStatus={handleUpdateAppStatus}
        onAddNote={handleAddNote}
        onExportIcs={(applicationId) => handleExportIcs({ applicationId })}
        onOpenCalendarConfirm={openCalendarConfirm}
        onOpenReplyConfirm={openReplyConfirm}
      />

      {importOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Import email modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setImportOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-lg border border-[var(--border)] bg-[var(--card)] p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">Import / Ingest Email</h2>
              <Button variant="ghost" size="icon" onClick={() => setImportOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              Paste a recruiter reply, interview invite, or LinkedIn/Naukri status notification to
              classify, link, advance Kanban status, and extract calendar dates locally.
            </p>
            <form onSubmit={(e) => void handleImportEmail(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="imp-from-name">Sender Name</Label>
                  <Input
                    id="imp-from-name"
                    placeholder="Alex Recruiter"
                    value={importForm.fromName}
                    onChange={(e) => setImportForm((f) => ({ ...f, fromName: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="imp-from-email">Sender Email *</Label>
                  <Input
                    id="imp-from-email"
                    type="email"
                    required
                    placeholder="alex@company.com"
                    value={importForm.fromEmail}
                    onChange={(e) => setImportForm((f) => ({ ...f, fromEmail: e.target.value }))}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="imp-subject">Subject *</Label>
                <Input
                  id="imp-subject"
                  required
                  placeholder="Interview Invitation — Senior Engineer"
                  value={importForm.subject}
                  onChange={(e) => setImportForm((f) => ({ ...f, subject: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="imp-thread">Thread ID (optional)</Label>
                <Input
                  id="imp-thread"
                  placeholder="thread-123"
                  value={importForm.threadId}
                  onChange={(e) => setImportForm((f) => ({ ...f, threadId: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="imp-body">Email Body *</Label>
                <Textarea
                  id="imp-body"
                  required
                  rows={5}
                  placeholder="We would love to schedule a 45-minute technical interview..."
                  value={importForm.bodyText}
                  onChange={(e) => setImportForm((f) => ({ ...f, bodyText: e.target.value }))}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => setImportOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="accent" disabled={importing}>
                  {importing ? 'Classifying...' : 'Classify & Ingest Email'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {replyModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Send email reply confirmation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !replyModal.sending) setReplyModal(null);
          }}
        >
          <div className="w-full max-w-xl rounded-lg border border-[var(--border)] bg-[var(--card)] p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">
                {replyModal.confirmStep ? 'Confirm External Email Send' : 'Review Suggested Reply'}
              </h2>
              <Button
                variant="ghost"
                size="icon"
                disabled={replyModal.sending}
                onClick={() => setReplyModal(null)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            {!replyModal.confirmStep ? (
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="reply-to">Recipient</Label>
                  <Input
                    id="reply-to"
                    value={replyModal.toEmail}
                    onChange={(e) =>
                      setReplyModal((prev) => (prev ? { ...prev, toEmail: e.target.value } : null))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="reply-subject">Subject</Label>
                  <Input
                    id="reply-subject"
                    value={replyModal.subject}
                    onChange={(e) =>
                      setReplyModal((prev) => (prev ? { ...prev, subject: e.target.value } : null))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="reply-body">Message Body</Label>
                  <Textarea
                    id="reply-body"
                    rows={7}
                    value={replyModal.body}
                    onChange={(e) =>
                      setReplyModal((prev) => (prev ? { ...prev, body: e.target.value } : null))
                    }
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="outline" onClick={() => setReplyModal(null)}>
                    Cancel
                  </Button>
                  <Button
                    variant="accent"
                    onClick={() =>
                      setReplyModal((prev) => (prev ? { ...prev, confirmStep: true } : null))
                    }
                    disabled={!replyModal.toEmail.trim() || !replyModal.subject.trim() || !replyModal.body.trim()}
                  >
                    Continue to Confirmation
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                <div className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-amber-900 dark:text-amber-200">
                  Are you sure you want to send this email externally via{' '}
                  <strong>{hasWorkspaceToken ? 'Gmail API (your account)' : 'configured SMTP'}</strong>?
                  This action is logged and cannot be undone.
                </div>
                <div className="rounded-md border border-[var(--border)] p-3 space-y-1.5 bg-[var(--secondary)]/40">
                  <div>
                    <strong>To:</strong> {replyModal.toEmail}
                  </div>
                  <div>
                    <strong>Subject:</strong> {replyModal.subject}
                  </div>
                  <div className="whitespace-pre-wrap pt-1 border-t border-[var(--border)]">
                    {replyModal.body}
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    disabled={replyModal.sending}
                    onClick={() =>
                      setReplyModal((prev) => (prev ? { ...prev, confirmStep: false } : null))
                    }
                  >
                    Back to Edit
                  </Button>
                  <Button variant="outline" disabled={replyModal.sending} onClick={() => setReplyModal(null)}>
                    Cancel
                  </Button>
                  <Button
                    variant="accent"
                    disabled={replyModal.sending}
                    onClick={() => void handleConfirmSendReply()}
                  >
                    {replyModal.sending ? 'Sending...' : 'Confirm & Send Email'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {calendarModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Create calendar event confirmation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !calendarModal.saving) setCalendarModal(null);
          }}
        >
          <div className="w-full max-w-lg rounded-lg border border-[var(--border)] bg-[var(--card)] p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">
                {hasWorkspaceToken ? 'Confirm Google Calendar Event' : 'Create Calendar Invite (.ics)'}
              </h2>
              <Button
                variant="ghost"
                size="icon"
                disabled={calendarModal.saving}
                onClick={() => setCalendarModal(null)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="rounded-md border border-[var(--border)] bg-[var(--secondary)]/40 p-3 text-xs text-[var(--muted-foreground)]">
              {hasWorkspaceToken
                ? 'Confirm adding this event to your primary Google Calendar. You can edit details below before confirming.'
                : 'Google Workspace is not signed in. Confirming will generate and download a standard .ics calendar file.'}
            </div>
            <div className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="cal-title">Event Title</Label>
                <Input
                  id="cal-title"
                  value={calendarModal.title}
                  onChange={(e) =>
                    setCalendarModal((prev) => (prev ? { ...prev, title: e.target.value } : null))
                  }
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="cal-start">Start (Local)</Label>
                  <Input
                    id="cal-start"
                    type="datetime-local"
                    value={calendarModal.startIso}
                    onChange={(e) =>
                      setCalendarModal((prev) => (prev ? { ...prev, startIso: e.target.value } : null))
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cal-end">End (Local)</Label>
                  <Input
                    id="cal-end"
                    type="datetime-local"
                    value={calendarModal.endIso}
                    onChange={(e) =>
                      setCalendarModal((prev) => (prev ? { ...prev, endIso: e.target.value } : null))
                    }
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="cal-loc">Location / Video Link</Label>
                <Input
                  id="cal-loc"
                  value={calendarModal.location}
                  onChange={(e) =>
                    setCalendarModal((prev) => (prev ? { ...prev, location: e.target.value } : null))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cal-desc">Description</Label>
                <Textarea
                  id="cal-desc"
                  rows={3}
                  value={calendarModal.description}
                  onChange={(e) =>
                    setCalendarModal((prev) => (prev ? { ...prev, description: e.target.value } : null))
                  }
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" disabled={calendarModal.saving} onClick={() => setCalendarModal(null)}>
                Cancel
              </Button>
              <Button
                variant="accent"
                disabled={calendarModal.saving || !calendarModal.title.trim()}
                onClick={() => void handleConfirmCreateCalendar()}
              >
                {calendarModal.saving
                  ? 'Saving...'
                  : hasWorkspaceToken
                    ? 'Confirm & Create Google Event'
                    : 'Confirm & Download .ics'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
