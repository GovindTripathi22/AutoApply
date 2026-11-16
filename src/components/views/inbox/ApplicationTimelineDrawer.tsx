import { useEffect, useState } from 'react';
import {
  Bell,
  Calendar,
  FileText,
  Mail,
  MessageSquarePlus,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  ApplicationBoardItem,
  ApplicationStatus,
  ApplicationTimelineEvent,
  DocumentVersionRecord,
  InboxEmailRecord,
} from '@autoapply/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

interface ApplicationTimelineDrawerProps {
  open: boolean;
  loading: boolean;
  data: {
    application: ApplicationBoardItem;
    events: ApplicationTimelineEvent[];
    documents: DocumentVersionRecord[];
    emails: InboxEmailRecord[];
  } | null;
  onClose: () => void;
  onUpdateStatus: (applicationId: number, status: ApplicationStatus, note?: string) => Promise<void>;
  onAddNote: (applicationId: number, title: string, description: string) => Promise<void>;
  onExportIcs: (applicationId: number) => Promise<void>;
  onOpenCalendarConfirm: (email?: InboxEmailRecord, application?: ApplicationBoardItem) => void;
  onOpenReplyConfirm: (email: InboxEmailRecord) => void;
}

const BOARD_STATUS_OPTIONS: Array<{ value: ApplicationStatus; label: string }> = [
  { value: 'submitted', label: 'Applied / Submitted' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'screening', label: 'Screening' },
  { value: 'interview', label: 'Interview' },
  { value: 'offer', label: 'Offer' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'ghosted', label: 'Ghosted' },
];

function EventIcon({ type }: { type: ApplicationTimelineEvent['type'] }) {
  switch (type) {
    case 'doc_generated':
      return <FileText className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />;
    case 'applied':
      return <Send className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />;
    case 'email_received':
      return <Mail className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />;
    case 'email_sent':
      return <Send className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />;
    case 'calendar_created':
      return <Calendar className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />;
    case 'notification':
      return <Bell className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />;
    case 'status_change':
      return <Sparkles className="h-3.5 w-3.5 text-purple-600 dark:text-purple-400" />;
    default:
      return <MessageSquarePlus className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />;
  }
}

export function ApplicationTimelineDrawer({
  open,
  loading,
  data,
  onClose,
  onUpdateStatus,
  onAddNote,
  onExportIcs,
  onOpenCalendarConfirm,
  onOpenReplyConfirm,
}: ApplicationTimelineDrawerProps) {
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !noteTitle.trim() || !noteBody.trim()) return;
    setSavingNote(true);
    try {
      await onAddNote(data.application.id, noteTitle.trim(), noteBody.trim());
      setNoteTitle('');
      setNoteBody('');
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label="Application timeline drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[var(--card)] border-l border-[var(--border)] h-full overflow-y-auto p-6 space-y-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] pb-4">
          <div className="min-w-0">
            <div className="text-xs font-mono text-[var(--muted-foreground)] uppercase">
              {data?.application.source ?? 'Application'} · #{data?.application.id ?? ''}
            </div>
            <h2 className="text-xl font-bold tracking-tight mt-0.5 truncate">
              {data ? `${data.application.company} — ${data.application.title}` : 'Loading Timeline...'}
            </h2>
            {data && (
              <div className="text-xs text-[var(--muted-foreground)] mt-1 flex flex-wrap gap-3">
                <span>Location: {data.application.location || 'Remote / Unspecified'}</span>
                {data.application.matchScore !== null && (
                  <span>Match: {Math.round(data.application.matchScore)}%</span>
                )}
                {data.application.atsScore !== null && (
                  <span>ATS: {data.application.atsScore}/100</span>
                )}
              </div>
            )}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close timeline drawer">
            <X className="h-4 w-4" />
          </Button>
        </div>

        {loading || !data ? (
          <div className="py-12 text-center text-sm text-[var(--muted-foreground)]">
            Loading application timeline and linked documents...
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[var(--secondary)]/40 border border-[var(--border)] rounded-md p-3.5">
              <div className="space-y-1">
                <Label htmlFor="timeline-status-select" className="text-xs">
                  Pipeline Stage
                </Label>
                <Select
                  id="timeline-status-select"
                  value={data.application.status}
                  onChange={(e) =>
                    void onUpdateStatus(data.application.id, e.target.value as ApplicationStatus)
                  }
                  className="h-8 text-xs"
                >
                  {BOARD_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex items-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void onExportIcs(data.application.id)}
                >
                  <Calendar className="h-3.5 w-3.5" />
                  Download .ics
                </Button>
                <Button
                  variant="accent"
                  size="sm"
                  onClick={() => onOpenCalendarConfirm(undefined, data.application)}
                >
                  Add to Google Calendar
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-semibold">Chronological Timeline</h3>
              {data.events.length === 0 ? (
                <div className="text-xs text-[var(--muted-foreground)] border border-[var(--border)] rounded-md p-4">
                  No timeline events recorded yet.
                </div>
              ) : (
                <ol className="space-y-2.5">
                  {data.events.map((ev) => (
                    <li
                      key={ev.id}
                      className="rounded-md border border-[var(--border)] bg-[var(--background)]/50 p-3 flex items-start gap-3"
                    >
                      <div className="mt-0.5 shrink-0">
                        <EventIcon type={ev.type} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold">{ev.title}</span>
                          <span className="text-[11px] font-mono text-[var(--muted-foreground)] shrink-0">
                            {new Date(ev.createdAt).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--muted-foreground)] mt-1 whitespace-pre-wrap">
                          {ev.description}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            {data.emails.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Linked Emails ({data.emails.length})</h3>
                <div className="space-y-2">
                  {data.emails.map((em) => (
                    <div
                      key={em.id}
                      className="rounded-md border border-[var(--border)] p-3 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold truncate">{em.subject}</span>
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--secondary)] uppercase">
                          {em.classification.replace('_', ' ')}
                        </span>
                      </div>
                      <div className="text-[var(--muted-foreground)]">
                        From: {em.fromName ? `${em.fromName} <${em.fromEmail}>` : em.fromEmail} ·{' '}
                        {new Date(em.receivedAt).toLocaleString()}
                      </div>
                      <p className="text-[var(--foreground)]/90 whitespace-pre-wrap line-clamp-4">
                        {em.bodyText}
                      </p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {em.suggestedReplyBody && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onOpenReplyConfirm(em)}
                          >
                            Review &amp; Send Reply
                          </Button>
                        )}
                        {(em.classification === 'interview_invite' ||
                          em.classification === 'assessment') && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onOpenCalendarConfirm(em, data.application)}
                          >
                            Schedule Event
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.documents.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold">Documents Sent / Tailored</h3>
                <div className="space-y-2">
                  {data.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="rounded-md border border-[var(--border)] p-3 text-xs flex items-center justify-between gap-3"
                    >
                      <div>
                        <div className="font-medium">
                          Version v{doc.versionNumber} · Template: {doc.templateId}
                          {doc.approved ? ' (Approved)' : ''}
                        </div>
                        <div className="text-[var(--muted-foreground)] mt-0.5">
                          ATS Score: {doc.atsScore}/100 · Created {new Date(doc.createdAt).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <form
              onSubmit={(e) => void handleSaveNote(e)}
              className="border-t border-[var(--border)] pt-4 space-y-3"
            >
              <h3 className="text-sm font-semibold">Add Follow-up / Interview Note</h3>
              <div className="space-y-1.5">
                <Label htmlFor="timeline-note-title" className="text-xs">
                  Title
                </Label>
                <Input
                  id="timeline-note-title"
                  placeholder="e.g., Recruiter phone screen summary"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="timeline-note-body" className="text-xs">
                  Notes
                </Label>
                <Textarea
                  id="timeline-note-body"
                  rows={3}
                  placeholder="Record interviewer feedback, compensation range, next steps..."
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                />
              </div>
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={savingNote || !noteTitle.trim() || !noteBody.trim()}
              >
                {savingNote ? 'Saving...' : 'Save Timeline Note'}
              </Button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
