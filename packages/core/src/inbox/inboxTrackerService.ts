import { desc, eq } from 'drizzle-orm';
import type {
  ApplicationBoardItem,
  ApplicationEventType,
  ApplicationStatus,
  ApplicationTimelineEvent,
  ApplyMethod,
  ApplyQueueStatus,
  DocumentVersionRecord,
  EmailClassification,
  EmailReplyStatus,
  ExtractedEmailDetails,
  InboxEmailRecord,
  InboxNotificationAlert,
  InboxProviderType,
  InboxWeeklyAnalytics,
  ResumeTemplateId,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import {
  applicationEventsTable,
  applicationsTable,
  applyQueueTable,
  documentVersionsTable,
  inboxEmailsTable,
  jobsTable,
} from '../db/schema';
import type { DocumentGeneratorService } from '../documents';
import { createLlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import { BadRequestError, NotFoundError } from '../security/httpSecurity';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import { buildIcsCalendarEvent, createGoogleCalendarEvent } from './calendarHelper';
import {
  classifyEmailWithLlm,
  draftSuggestedReply,
  extractDomainFromEmail,
} from './emailClassifier';
import { linkEmailToApplication, type LinkCandidateApplication } from './emailLinker';
import {
  fetchGmailMessages,
  fetchImapMessages,
  sendGmailReplyMessage,
  testImapConnection,
  type FetchedInboxMessage,
} from './mailFetchers';
import { defaultSendEmail, type EmailSendFn } from '../apply';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const STATUS_RANK: Record<string, number> = {
  discovered: 0,
  tailoring: 1,
  ready_for_review: 2,
  submitted: 3,
  applied: 3,
  acknowledged: 4,
  screening: 5,
  interview: 6,
  offer: 7,
};

export function targetStatusForClassification(
  classification: EmailClassification
): ApplicationStatus | null {
  switch (classification) {
    case 'acknowledgment':
      return 'acknowledged';
    case 'assessment':
    case 'recruiter_reply':
      return 'screening';
    case 'interview_invite':
      return 'interview';
    case 'offer':
      return 'offer';
    case 'rejection':
      return 'rejected';
    default:
      return null;
  }
}

export function shouldAdvanceStatus(
  currentStatus: ApplicationStatus,
  proposedStatus: ApplicationStatus | null
): boolean {
  if (!proposedStatus) return false;
  if (currentStatus === proposedStatus) return false;
  if (proposedStatus === 'rejected') {
    // Rejection overrides everything except an accepted/active offer
    return currentStatus !== 'offer';
  }
  if (proposedStatus === 'ghosted') {
    return ['applied', 'submitted', 'acknowledged'].includes(currentStatus);
  }
  if (currentStatus === 'rejected' || currentStatus === 'offer') {
    return false;
  }
  // If previously marked ghosted and company finally replies, resurrect progression!
  if (currentStatus === 'ghosted') {
    return true;
  }
  return (STATUS_RANK[proposedStatus] ?? 0) > (STATUS_RANK[currentStatus] ?? 0);
}

export class InboxTrackerService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly documentGenerator: DocumentGeneratorService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly logger?: StructuredLogger;
  private readonly nowFn: () => Date;
  private readonly fetchFn?: typeof fetch;
  private readonly sendEmailFn?: EmailSendFn;
  private readonly onNativeNotification?: (alert: InboxNotificationAlert) => void;
  private onEmailIngested?: (email: {
    fromEmail: string;
    fromDomain: string;
    subject: string;
    bodyText: string;
    inReplyTo?: string | null;
  }) => void;
  private pollTimer: NodeJS.Timeout | null = null;
  private pollingActive = false;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    profileVault: ProfileVaultService;
    documentGenerator: DocumentGeneratorService;
    rateLimiter: AuditAndRateLimiter;
    logger?: StructuredLogger;
    nowFn?: () => Date;
    fetchFn?: typeof fetch;
    sendEmailFn?: EmailSendFn;
    onNativeNotification?: (alert: InboxNotificationAlert) => void;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.documentGenerator = options.documentGenerator;
    this.rateLimiter = options.rateLimiter;
    this.logger = options.logger;
    this.nowFn = options.nowFn ?? (() => new Date());
    this.fetchFn = options.fetchFn;
    this.sendEmailFn = options.sendEmailFn;
    this.onNativeNotification = options.onNativeNotification;
  }

  setOnEmailIngested(
    handler: (email: {
      fromEmail: string;
      fromDomain: string;
      subject: string;
      bodyText: string;
      inReplyTo?: string | null;
    }) => void
  ): void {
    this.onEmailIngested = handler;
  }

  startPolling(): void {
    if (this.pollingActive) return;
    const settings = this.settingsStore.getSettings();
    if (!settings.inboxPollEnabled) return;
    this.pollingActive = true;
    this.scheduleNextPoll();
    this.logger?.info('inbox', `Started inbox tracker poll every ${settings.inboxPollMinutes}m`);
  }

  stopPolling(): void {
    this.pollingActive = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  restartPolling(): void {
    this.stopPolling();
    this.startPolling();
  }

  private pollInFlight = false;

  private scheduleNextPoll(): void {
    if (!this.pollingActive) return;
    const settings = this.settingsStore.getSettings();
    if (!settings.inboxPollEnabled) return;
    const delayMs = Math.max(60_000, settings.inboxPollMinutes * 60_000);
    this.pollTimer = setTimeout(async () => {
      if (this.pollInFlight) {
        if (this.pollingActive) this.scheduleNextPoll();
        return;
      }
      this.pollInFlight = true;
      try {
        await this.syncNow({ provider: 'auto', triggerAutoGhost: true });
      } catch (err) {
        this.logger?.warn('inbox', 'Background inbox poll failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        this.pollInFlight = false;
        if (this.pollingActive) this.scheduleNextPoll();
      }
    }, delayMs);
    this.pollTimer.unref?.();
  }

  private mapEmailRow(row: typeof inboxEmailsTable.$inferSelect): InboxEmailRecord {
    let linkedCompany: string | null = null;
    let linkedRole: string | null = null;
    if (row.jobId) {
      const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, row.jobId)).get();
      if (job) {
        linkedCompany = job.company;
        linkedRole = job.title;
      }
    }

    return {
      id: row.id,
      externalMessageId: row.externalMessageId,
      threadId: row.threadId ?? null,
      provider: row.provider as InboxProviderType,
      applicationId: row.applicationId ?? null,
      jobId: row.jobId ?? null,
      linkedCompany,
      linkedRole,
      linkConfidence: row.linkConfidence,
      linkReason: row.linkReason ?? null,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      fromDomain: row.fromDomain,
      toEmail: row.toEmail,
      subject: row.subject,
      snippet: row.snippet,
      bodyText: row.bodyText,
      classification: row.classification as EmailClassification,
      classificationConfidence: row.classificationConfidence,
      extractedDetails: safeJsonParse<ExtractedEmailDetails>(row.extractedDetailsJson, {
        dates: [],
        startIso: null,
        endIso: null,
        links: [],
        interviewer: null,
        deadlines: [],
        platformNotice: null,
      }),
      suggestedReplySubject: row.suggestedReplySubject ?? null,
      suggestedReplyBody: row.suggestedReplyBody ?? null,
      isSchedulingConfirmation: Boolean(row.isSchedulingConfirmation),
      replyStatus: row.replyStatus as EmailReplyStatus,
      icsContent: row.icsContent ?? null,
      calendarEventId: row.calendarEventId ?? null,
      calendarEventLink: row.calendarEventLink ?? null,
      receivedAt: row.receivedAt,
      createdAt: row.createdAt,
    };
  }

  private mapEventRow(row: typeof applicationEventsTable.$inferSelect): ApplicationTimelineEvent {
    return {
      id: row.id,
      applicationId: row.applicationId,
      jobId: row.jobId,
      type: row.type as ApplicationEventType,
      title: row.title,
      description: row.description,
      fromStatus: row.fromStatus ?? null,
      toStatus: row.toStatus ?? null,
      metadata: safeJsonParse<Record<string, unknown>>(row.metadataJson, {}),
      createdAt: row.createdAt,
    };
  }

  recordEvent(params: {
    applicationId: number;
    jobId: number;
    type: ApplicationEventType;
    title: string;
    description: string;
    fromStatus?: string | null;
    toStatus?: string | null;
    metadata?: Record<string, unknown>;
    createdAt?: string;
  }): ApplicationTimelineEvent {
    const inserted = this.db
      .insert(applicationEventsTable)
      .values({
        applicationId: params.applicationId,
        jobId: params.jobId,
        type: params.type,
        title: params.title,
        description: params.description,
        fromStatus: params.fromStatus ?? null,
        toStatus: params.toStatus ?? null,
        metadataJson: JSON.stringify(params.metadata ?? {}),
        createdAt: params.createdAt ?? this.nowFn().toISOString(),
      })
      .returning()
      .get();
    return this.mapEventRow(inserted);
  }

  private getLinkCandidates(): LinkCandidateApplication[] {
    const apps = this.db.select().from(applicationsTable).all();
    const jobsMap = new Map(this.db.select().from(jobsTable).all().map((j) => [j.id, j]));
    return apps
      .map((app): LinkCandidateApplication | null => {
        const job = jobsMap.get(app.jobId);
        if (!job) return null;
        return {
          applicationId: app.id,
          jobId: app.jobId,
          company: job.company,
          title: job.title,
          applyUrl: job.applyUrl || job.url,
          canonicalUrl: job.canonicalUrl,
          applyEmail: job.applyEmail,
          externalThreadId: app.externalThreadId ?? null,
        };
      })
      .filter((x): x is LinkCandidateApplication => x !== null);
  }

  async ingestMessage(input: {
    externalMessageId?: string;
    threadId?: string | null;
    provider?: InboxProviderType;
    fromName?: string;
    fromEmail: string;
    toEmail?: string;
    subject: string;
    snippet?: string;
    bodyText: string;
    receivedAt?: string;
    accessToken?: string;
  }): Promise<{ email: InboxEmailRecord; alert?: InboxNotificationAlert }> {
    const nowIso = this.nowFn().toISOString();
    const receivedAt = input.receivedAt || nowIso;
    const extId =
      input.externalMessageId?.trim() ||
      `manual:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const existing = this.db
      .select()
      .from(inboxEmailsTable)
      .where(eq(inboxEmailsTable.externalMessageId, extId))
      .get();
    if (existing) {
      return { email: this.mapEmailRow(existing) };
    }

    const settings = this.settingsStore.getSettings();
    const llmProvider = createLlmProvider(settings.activeProvider, this.settingsStore, {
      logger: this.logger,
    });
    const classified = await classifyEmailWithLlm(
      {
        fromName: input.fromName,
        fromEmail: input.fromEmail,
        toEmail: input.toEmail,
        subject: input.subject,
        bodyText: input.bodyText,
        threadId: input.threadId,
        receivedAt,
      },
      llmProvider
    );

    const candidates = this.getLinkCandidates();
    const linked = await linkEmailToApplication({
      fromEmail: input.fromEmail,
      threadId: input.threadId,
      subject: input.subject,
      bodyText: input.bodyText,
      detectedCompany: classified.detectedCompany,
      detectedRole: classified.detectedRole,
      candidates,
      llmProvider,
    });

    const linkedApp = linked.applicationId
      ? candidates.find((c) => c.applicationId === linked.applicationId)
      : undefined;

    const profile = this.profileVault.getProfile();
    const { suggestedReplySubject, suggestedReplyBody } = draftSuggestedReply({
      classification: classified.classification,
      fromName: input.fromName ?? '',
      subject: input.subject,
      company: linkedApp?.company ?? classified.detectedCompany ?? '',
      role: linkedApp?.title ?? classified.detectedRole ?? '',
      candidateName: profile.fullName,
      details: classified.extractedDetails,
    });

    // Generate .ics automatically for interview invites or assessments
    let icsContent: string | null = null;
    if (
      classified.classification === 'interview_invite' ||
      classified.classification === 'assessment'
    ) {
      const startIso =
        classified.extractedDetails.startIso ??
        new Date(new Date(receivedAt).getTime() + 86_400_000).toISOString();
      const endIso =
        classified.extractedDetails.endIso ??
        new Date(new Date(startIso).getTime() + 45 * 60_000).toISOString();
      const eventTitle = `${
        classified.classification === 'assessment' ? 'Assessment' : 'Interview'
      }: ${linkedApp ? `${linkedApp.company} — ${linkedApp.title}` : input.subject}`;
      icsContent = buildIcsCalendarEvent({
        uid: extId,
        title: eventTitle,
        startIso,
        endIso,
        description: [
          `From: ${input.fromName ? `${input.fromName} <${input.fromEmail}>` : input.fromEmail}`,
          ...classified.extractedDetails.links.map((l) => `Link: ${l}`),
          ...classified.extractedDetails.deadlines.map((d) => `Deadline: ${d}`),
        ].join('\n'),
        location: classified.extractedDetails.links[0] ?? '',
      });
    }

    const fromDomain = extractDomainFromEmail(input.fromEmail);
    const replyStatus: EmailReplyStatus = suggestedReplyBody ? 'drafted' : 'none';

    const inserted = this.db
      .insert(inboxEmailsTable)
      .values({
        externalMessageId: extId,
        threadId: input.threadId ?? null,
        provider: input.provider ?? 'manual',
        applicationId: linked.applicationId,
        jobId: linked.jobId,
        linkConfidence: linked.confidence,
        linkReason: linked.reason,
        fromName: input.fromName ?? '',
        fromEmail: input.fromEmail,
        fromDomain,
        toEmail: input.toEmail ?? '',
        subject: input.subject,
        snippet: (input.snippet ?? input.bodyText).slice(0, 280),
        bodyText: input.bodyText,
        classification: classified.classification,
        classificationConfidence: classified.confidence,
        extractedDetailsJson: JSON.stringify(classified.extractedDetails),
        suggestedReplySubject,
        suggestedReplyBody,
        isSchedulingConfirmation: classified.isSchedulingConfirmation ? 1 : 0,
        replyStatus,
        icsContent,
        receivedAt,
        createdAt: nowIso,
      })
      .returning()
      .get();

    if (this.onEmailIngested) {
      try {
        this.onEmailIngested({
          fromEmail: input.fromEmail,
          fromDomain,
          subject: input.subject,
          bodyText: input.bodyText,
          inReplyTo: input.threadId ?? null,
        });
      } catch (err) {
        this.logger?.warn('inbox', 'Outreach sequence inbound signal handler failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Update linked application status + timeline
    if (linked.applicationId && linked.jobId) {
      const appRow = this.db
        .select()
        .from(applicationsTable)
        .where(eq(applicationsTable.id, linked.applicationId))
        .get();

      if (appRow) {
        if (input.threadId && !appRow.externalThreadId) {
          this.db
            .update(applicationsTable)
            .set({ externalThreadId: input.threadId })
            .where(eq(applicationsTable.id, appRow.id))
            .run();
        }

        this.recordEvent({
          applicationId: appRow.id,
          jobId: appRow.jobId,
          type: 'email_received',
          title: `Email [${classified.classification.replace('_', ' ')}]: ${input.subject}`,
          description: `From ${input.fromName ? `${input.fromName} <${input.fromEmail}>` : input.fromEmail}`,
          metadata: {
            emailId: inserted.id,
            classification: classified.classification,
            platformNotice: classified.extractedDetails.platformNotice,
          },
          createdAt: receivedAt,
        });

        const proposed = targetStatusForClassification(classified.classification);
        if (shouldAdvanceStatus(appRow.status as ApplicationStatus, proposed) && proposed) {
          this.db
            .update(applicationsTable)
            .set({ status: proposed, updatedAt: nowIso })
            .where(eq(applicationsTable.id, appRow.id))
            .run();

          this.recordEvent({
            applicationId: appRow.id,
            jobId: appRow.jobId,
            type: 'status_change',
            title: `Status updated: ${appRow.status} -> ${proposed}`,
            description: `Automatically updated from "${input.subject}" (${classified.classification}).`,
            fromStatus: appRow.status,
            toStatus: proposed,
            metadata: { emailId: inserted.id, auto: true },
            createdAt: nowIso,
          });
        }
      }
    }

    let alert: InboxNotificationAlert | undefined;
    if (
      classified.classification === 'interview_invite' ||
      classified.classification === 'assessment'
    ) {
      alert = {
        emailId: inserted.id,
        applicationId: linked.applicationId,
        classification: classified.classification,
        title:
          classified.classification === 'interview_invite'
            ? `Interview Invite${linkedApp ? ` — ${linkedApp.company}` : ''}`
            : `Assessment Received${linkedApp ? ` — ${linkedApp.company}` : ''}`,
        body: input.subject,
      };
      this.onNativeNotification?.(alert);
      if (linked.applicationId && linked.jobId) {
        this.recordEvent({
          applicationId: linked.applicationId,
          jobId: linked.jobId,
          type: 'notification',
          title: alert.title,
          description: alert.body,
          metadata: { emailId: inserted.id, classification: classified.classification },
          createdAt: nowIso,
        });
      }
    }

    // Strict guard: NEVER auto-send replies unless user explicitly enabled inboxAutoSendSchedulingReplies
    let finalRow = inserted;
    if (
      settings.inboxAutoSendSchedulingReplies &&
      classified.isSchedulingConfirmation &&
      suggestedReplyBody &&
      suggestedReplySubject &&
      input.fromEmail
    ) {
      try {
        const sent = await this.sendReply({
          emailId: inserted.id,
          toEmail: input.fromEmail,
          subject: suggestedReplySubject,
          body: suggestedReplyBody,
          accessToken: input.accessToken,
          isAuto: true,
        });
        return { email: sent.email, alert };
      } catch (err) {
        this.logger?.warn('inbox', 'Auto-scheduling reply skipped due to transport error', {
          emailId: inserted.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { email: this.mapEmailRow(finalRow), alert };
  }

  async syncNow(input?: {
    provider?: 'auto' | 'gmail_oauth' | 'imap';
    accessToken?: string;
    triggerAutoGhost?: boolean;
  }): Promise<{
    syncedCount: number;
    linkedCount: number;
    notifications: InboxNotificationAlert[];
    ghostedCount: number;
    providerUsed: string;
    errors: string[];
  }> {
    const settings = this.settingsStore.getSettings();
    const bearerToken =
      input?.accessToken?.trim() || this.settingsStore.getSecret('gmail_access_token') || '';
    const imapPass = this.settingsStore.getSecret('imap_password') || '';
    const hasImap = Boolean(settings.imapHost && settings.imapUser && imapPass);

    let chosenProvider = input?.provider ?? 'auto';
    if (chosenProvider === 'auto') {
      if (bearerToken) chosenProvider = 'gmail_oauth';
      else if (hasImap) chosenProvider = 'imap';
    }

    let messages: FetchedInboxMessage[] = [];
    const errors: string[] = [];
    let providerUsed = 'local_only';

    if (chosenProvider === 'gmail_oauth' && bearerToken) {
      providerUsed = 'gmail_oauth';
      try {
        messages = await this.rateLimiter.guardExternalAction(
          {
            actionType: 'inbox_sync',
            target: 'gmail_oauth',
            limits: {
              maxPerMinute: Math.max(10, settings.maxExternalActionsPerMinute * 2),
              maxPerDay: Math.max(300, settings.maxExternalActionsPerDay * 10),
            },
            now: this.nowFn(),
          },
          () =>
            fetchGmailMessages({
              accessToken: bearerToken,
              maxResults: 25,
              fetchFn: this.fetchFn,
            })
        );
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    } else if (chosenProvider === 'imap' && hasImap) {
      providerUsed = 'imap';
      try {
        messages = await this.rateLimiter.guardExternalAction(
          {
            actionType: 'inbox_sync',
            target: `imap:${settings.imapHost}`,
            limits: {
              maxPerMinute: Math.max(10, settings.maxExternalActionsPerMinute * 2),
              maxPerDay: Math.max(300, settings.maxExternalActionsPerDay * 10),
            },
            now: this.nowFn(),
          },
          () =>
            fetchImapMessages({
              host: settings.imapHost,
              port: settings.imapPort,
              secure: settings.imapSecure,
              user: settings.imapUser,
              pass: imapPass,
              mailbox: settings.imapMailbox,
            })
        );
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    let syncedCount = 0;
    let linkedCount = 0;
    const notifications: InboxNotificationAlert[] = [];

    for (const msg of messages) {
      const existed = this.db
        .select()
        .from(inboxEmailsTable)
        .where(eq(inboxEmailsTable.externalMessageId, msg.externalMessageId))
        .get();
      if (existed) continue;

      const res = await this.ingestMessage({
        ...msg,
        accessToken: bearerToken || undefined,
      });
      syncedCount++;
      if (res.email.applicationId !== null) linkedCount++;
      if (res.alert) notifications.push(res.alert);
    }

    let ghostedCount = 0;
    if (input?.triggerAutoGhost !== false) {
      ghostedCount = this.markGhostedApplications().ghostedCount;
    }

    return {
      syncedCount,
      linkedCount,
      notifications,
      ghostedCount,
      providerUsed,
      errors,
    };
  }

  listEmails(query?: {
    classification?: EmailClassification | 'all';
    applicationId?: number;
    linkedOnly?: boolean;
    search?: string;
    limit?: number;
  }): InboxEmailRecord[] {
    const rows = this.db
      .select()
      .from(inboxEmailsTable)
      .orderBy(desc(inboxEmailsTable.receivedAt), desc(inboxEmailsTable.id))
      .all();

    const mapped = rows.map((r) => this.mapEmailRow(r));
    const searchLower = query?.search?.trim().toLowerCase() ?? '';

    return mapped
      .filter((e) => {
        if (query?.classification && query.classification !== 'all' && e.classification !== query.classification) {
          return false;
        }
        if (query?.applicationId !== undefined && e.applicationId !== query.applicationId) {
          return false;
        }
        if (query?.linkedOnly && e.applicationId === null) {
          return false;
        }
        if (searchLower) {
          const blob = `${e.fromName} ${e.fromEmail} ${e.subject} ${e.bodyText} ${e.linkedCompany ?? ''} ${e.linkedRole ?? ''}`.toLowerCase();
          if (!blob.includes(searchLower)) return false;
        }
        return true;
      })
      .slice(0, query?.limit ?? 150);
  }

  linkEmailToApp(emailId: number, applicationId: number | null): InboxEmailRecord {
    const emailRow = this.db
      .select()
      .from(inboxEmailsTable)
      .where(eq(inboxEmailsTable.id, emailId))
      .get();
    if (!emailRow) throw new Error(`Email #${emailId} not found.`);

    let jobId: number | null = null;
    if (applicationId !== null) {
      const appRow = this.db
        .select()
        .from(applicationsTable)
        .where(eq(applicationsTable.id, applicationId))
        .get();
      if (!appRow) throw new Error(`Application #${applicationId} not found.`);
      jobId = appRow.jobId;

      this.recordEvent({
        applicationId: appRow.id,
        jobId: appRow.jobId,
        type: 'email_received',
        title: `Linked email: ${emailRow.subject}`,
        description: `Manually linked from ${emailRow.fromEmail} (${emailRow.classification}).`,
        metadata: { emailId: emailRow.id, manualLink: true },
      });

      const proposed = targetStatusForClassification(emailRow.classification as EmailClassification);
      if (shouldAdvanceStatus(appRow.status as ApplicationStatus, proposed) && proposed) {
        const nowIso = this.nowFn().toISOString();
        this.db
          .update(applicationsTable)
          .set({ status: proposed, updatedAt: nowIso })
          .where(eq(applicationsTable.id, appRow.id))
          .run();
        this.recordEvent({
          applicationId: appRow.id,
          jobId: appRow.jobId,
          type: 'status_change',
          title: `Status updated: ${appRow.status} -> ${proposed}`,
          description: `Updated from linked email "${emailRow.subject}".`,
          fromStatus: appRow.status,
          toStatus: proposed,
          createdAt: nowIso,
        });
      }
    }

    const updated = this.db
      .update(inboxEmailsTable)
      .set({
        applicationId,
        jobId,
        linkConfidence: applicationId === null ? 0 : 1,
        linkReason: applicationId === null ? null : 'Linked manually by user',
      })
      .where(eq(inboxEmailsTable.id, emailId))
      .returning()
      .get();

    return this.mapEmailRow(updated);
  }

  async sendReply(input: {
    emailId: number;
    toEmail?: string;
    subject: string;
    body: string;
    accessToken?: string;
    isAuto?: boolean;
  }): Promise<{ email: InboxEmailRecord; transportUsed: string }> {
    const emailRow = this.db
      .select()
      .from(inboxEmailsTable)
      .where(eq(inboxEmailsTable.id, input.emailId))
      .get();
    if (!emailRow) throw new Error(`Email #${input.emailId} not found.`);

    const settings = this.settingsStore.getSettings();
    const to = input.toEmail?.trim() || emailRow.fromEmail;
    const bearer =
      input.accessToken?.trim() || this.settingsStore.getSecret('gmail_access_token') || '';
    let transportUsed = 'smtp';

    await this.rateLimiter.guardExternalAction(
      {
        actionType: 'send_email',
        target: to,
        limits: {
          maxPerMinute: settings.maxExternalActionsPerMinute,
          maxPerDay: settings.maxExternalActionsPerDay,
        },
        now: this.nowFn(),
      },
      async () => {
        if (bearer) {
          transportUsed = 'gmail_oauth';
          await sendGmailReplyMessage({
            accessToken: bearer,
            toEmail: to,
            subject: input.subject,
            bodyText: input.body,
            threadId: emailRow.threadId,
            fromEmail: settings.smtpFromEmail || undefined,
            fetchFn: this.fetchFn,
          });
          return;
        }
        const fromEmail =
          settings.smtpFromEmail || settings.smtpUser || this.profileVault.getProfile().email || 'me';
        const sendPayload = {
          to,
          from: fromEmail,
          subject: input.subject,
          bodyText: input.body,
          attachments: [] as Array<{ filename: string; path: string }>,
          transport: 'smtp' as const,
        };
        const sent = this.sendEmailFn
          ? await this.sendEmailFn(sendPayload)
          : await defaultSendEmail(
              sendPayload,
              (k) => this.settingsStore.getSecret(k),
              {
                host: settings.smtpHost,
                port: settings.smtpPort,
                secure: settings.smtpSecure,
                user: settings.smtpUser,
              }
            );
        transportUsed = sent.transport;
      }
    );

    const updated = this.db
      .update(inboxEmailsTable)
      .set({
        replyStatus: input.isAuto ? 'auto_sent' : 'sent',
        suggestedReplySubject: input.subject,
        suggestedReplyBody: input.body,
      })
      .where(eq(inboxEmailsTable.id, input.emailId))
      .returning()
      .get();

    if (emailRow.applicationId && emailRow.jobId) {
      this.recordEvent({
        applicationId: emailRow.applicationId,
        jobId: emailRow.jobId,
        type: 'email_sent',
        title: `${input.isAuto ? 'Auto-sent' : 'Sent'} reply: ${input.subject}`,
        description: `Sent to ${to} via ${transportUsed}.`,
        metadata: { emailId: emailRow.id, transportUsed },
      });
    }

    return {
      email: this.mapEmailRow(updated),
      transportUsed,
    };
  }

  async createCalendarEvent(input: {
    emailId?: number;
    applicationId?: number;
    title: string;
    startIso: string;
    endIso: string;
    description?: string;
    location?: string;
    accessToken?: string;
  }): Promise<{
    icsContent: string;
    fileName: string;
    googleEventId: string | null;
    googleEventLink: string | null;
    event: ApplicationTimelineEvent | null;
  }> {
    const settings = this.settingsStore.getSettings();
    const uid = `event-${input.emailId ?? input.applicationId ?? Date.now()}`;
    const icsContent = buildIcsCalendarEvent({
      uid,
      title: input.title,
      startIso: input.startIso,
      endIso: input.endIso,
      description: input.description,
      location: input.location,
    });
    const safeSlug = input.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    const fileName = `${safeSlug || 'interview'}.ics`;

    let googleEventId: string | null = null;
    let googleEventLink: string | null = null;
    const token =
      input.accessToken?.trim() || this.settingsStore.getSecret('gmail_access_token') || '';

    if (token) {
      const created = await this.rateLimiter.guardExternalAction(
        {
          actionType: 'calendar_create',
          target: input.title,
          limits: {
            maxPerMinute: settings.maxExternalActionsPerMinute,
            maxPerDay: settings.maxExternalActionsPerDay,
          },
          now: this.nowFn(),
        },
        () =>
          createGoogleCalendarEvent({
            accessToken: token,
            title: input.title,
            startIso: input.startIso,
            endIso: input.endIso,
            description: input.description,
            location: input.location,
            fetchFn: this.fetchFn,
          })
      );
      googleEventId = created.id;
      googleEventLink = created.htmlLink;
    }

    let resolvedAppId = input.applicationId ?? null;
    let resolvedJobId: number | null = null;

    if (input.emailId !== undefined) {
      const emailRow = this.db
        .select()
        .from(inboxEmailsTable)
        .where(eq(inboxEmailsTable.id, input.emailId))
        .get();
      if (emailRow) {
        resolvedAppId = resolvedAppId ?? emailRow.applicationId;
        resolvedJobId = emailRow.jobId;
        this.db
          .update(inboxEmailsTable)
          .set({
            icsContent,
            calendarEventId: googleEventId,
            calendarEventLink: googleEventLink,
          })
          .where(eq(inboxEmailsTable.id, emailRow.id))
          .run();
      }
    }

    let timelineEvent: ApplicationTimelineEvent | null = null;
    if (resolvedAppId !== null) {
      const appRow = this.db
        .select()
        .from(applicationsTable)
        .where(eq(applicationsTable.id, resolvedAppId))
        .get();
      if (appRow) {
        resolvedJobId = appRow.jobId;
        timelineEvent = this.recordEvent({
          applicationId: appRow.id,
          jobId: appRow.jobId,
          type: 'calendar_created',
          title: `Calendar entry: ${input.title}`,
          description: googleEventId
            ? `Added to Google Calendar (${new Date(input.startIso).toLocaleString()}).`
            : `Generated ICS calendar entry (${new Date(input.startIso).toLocaleString()}).`,
          metadata: { googleEventId, googleEventLink, startIso: input.startIso },
        });
      }
    }

    return {
      icsContent,
      fileName,
      googleEventId,
      googleEventLink,
      event: timelineEvent,
    };
  }

  exportIcs(input: { emailId?: number; applicationId?: number }): {
    fileName: string;
    icsContent: string;
  } {
    if (input.emailId !== undefined) {
      const emailRow = this.db
        .select()
        .from(inboxEmailsTable)
        .where(eq(inboxEmailsTable.id, input.emailId))
        .get();
      if (!emailRow) throw new NotFoundError(`Email #${input.emailId} not found.`);
      if (emailRow.icsContent) {
        return { fileName: `invite-${emailRow.id}.ics`, icsContent: emailRow.icsContent };
      }
      const details = safeJsonParse<ExtractedEmailDetails>(emailRow.extractedDetailsJson, {
        dates: [],
        startIso: null,
        endIso: null,
        links: [],
        interviewer: null,
        deadlines: [],
        platformNotice: null,
      });
      const startIso = details.startIso ?? new Date(Date.now() + 86_400_000).toISOString();
      const endIso = details.endIso ?? new Date(new Date(startIso).getTime() + 45 * 60_000).toISOString();
      return {
        fileName: `invite-${emailRow.id}.ics`,
        icsContent: buildIcsCalendarEvent({
          uid: `email-${emailRow.id}`,
          title: emailRow.subject,
          startIso,
          endIso,
          description: emailRow.snippet,
          location: details.links[0] ?? '',
        }),
      };
    }

    if (input.applicationId !== undefined) {
      const appRow = this.db
        .select()
        .from(applicationsTable)
        .where(eq(applicationsTable.id, input.applicationId))
        .get();
      if (!appRow) throw new NotFoundError(`Application #${input.applicationId} not found.`);
      const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, appRow.jobId)).get();
      const startIso = new Date(Date.now() + 86_400_000).toISOString();
      const endIso = new Date(new Date(startIso).getTime() + 45 * 60_000).toISOString();
      return {
        fileName: `application-${appRow.id}.ics`,
        icsContent: buildIcsCalendarEvent({
          uid: `app-${appRow.id}`,
          title: `Follow-up / Interview: ${job ? `${job.company} — ${job.title}` : `App #${appRow.id}`}`,
          startIso,
          endIso,
        }),
      };
    }

    throw new BadRequestError('Provide emailId or applicationId to export ICS.');
  }

  async testImapConfiguration(): Promise<{ ok: boolean; message: string }> {
    const settings = this.settingsStore.getSettings();
    const pass = this.settingsStore.getSecret('imap_password');
    if (!settings.imapHost || !settings.imapUser || !pass) {
      return {
        ok: false,
        message: 'Configure IMAP Host, IMAP Username, and IMAP Password first.',
      };
    }
    return testImapConnection({
      host: settings.imapHost,
      port: settings.imapPort,
      secure: settings.imapSecure,
      user: settings.imapUser,
      pass,
      mailbox: settings.imapMailbox,
    });
  }

  listBoard(query?: {
    status?: string;
    source?: string;
    search?: string;
    limit?: number;
  }): ApplicationBoardItem[] {
    const apps = this.db
      .select()
      .from(applicationsTable)
      .orderBy(desc(applicationsTable.updatedAt))
      .all();

    const jobsMap = new Map(this.db.select().from(jobsTable).all().map((j) => [j.id, j]));
    const queueRows = this.db.select().from(applyQueueTable).orderBy(desc(applyQueueTable.id)).all();
    const docRows = this.db
      .select()
      .from(documentVersionsTable)
      .orderBy(desc(documentVersionsTable.versionNumber))
      .all();
    const emailRows = this.db
      .select()
      .from(inboxEmailsTable)
      .orderBy(desc(inboxEmailsTable.receivedAt), desc(inboxEmailsTable.id))
      .all();

    const latestQueueByJob = new Map<number, ApplyQueueStatus>();
    for (const q of queueRows) {
      if (!latestQueueByJob.has(q.jobId)) latestQueueByJob.set(q.jobId, q.status as ApplyQueueStatus);
    }

    const latestDocByJob = new Map<number, typeof documentVersionsTable.$inferSelect>();
    for (const d of docRows) {
      if (!latestDocByJob.has(d.jobId) || d.approved) {
        if (!latestDocByJob.has(d.jobId) || !latestDocByJob.get(d.jobId)!.approved) {
          latestDocByJob.set(d.jobId, d);
        }
      }
    }

    const emailsByApp = new Map<number, Array<typeof inboxEmailsTable.$inferSelect>>();
    for (const e of emailRows) {
      if (e.applicationId !== null) {
        const arr = emailsByApp.get(e.applicationId) ?? [];
        arr.push(e);
        emailsByApp.set(e.applicationId, arr);
      }
    }

    const searchLower = query?.search?.trim().toLowerCase() ?? '';
    const items: ApplicationBoardItem[] = [];

    for (const app of apps) {
      const job = jobsMap.get(app.jobId);
      if (!job) continue;
      if (query?.status && query.status !== 'all' && app.status !== query.status) continue;
      if (query?.source && query.source !== 'all' && job.source !== query.source) continue;
      if (searchLower) {
        const blob = `${job.title} ${job.company} ${job.location ?? ''} ${job.source}`.toLowerCase();
        if (!blob.includes(searchLower)) continue;
      }

      const appEmails = emailsByApp.get(app.id) ?? [];
      const latestEmail = appEmails[0];
      const latestDoc = latestDocByJob.get(app.jobId);
      let nextInterviewAt: string | null = null;
      for (const em of appEmails) {
        if (em.classification === 'interview_invite' || em.classification === 'assessment') {
          const det = safeJsonParse<ExtractedEmailDetails | null>(em.extractedDetailsJson, null);
          if (det?.startIso) {
            nextInterviewAt = det.startIso;
            break;
          }
        }
      }

      items.push({
        id: app.id,
        jobId: app.jobId,
        title: job.title,
        company: job.company,
        location: job.location ?? '',
        source: job.source,
        applyUrl: job.applyUrl || job.url,
        applyMethod: (job.applyMethod || 'unknown') as ApplyMethod,
        status: app.status as ApplicationStatus,
        matchScore: job.matchScore ?? null,
        tailoredResumePath: app.tailoredResumePath ?? null,
        tailoredCoverLetter: app.tailoredCoverLetter ?? null,
        submittedAt: app.submittedAt ?? null,
        updatedAt: app.updatedAt,
        latestQueueStatus: latestQueueByJob.get(app.jobId) ?? null,
        emailsCount: appEmails.length,
        latestClassification: (latestEmail?.classification as EmailClassification) ?? null,
        latestEmailSubject: latestEmail?.subject ?? null,
        latestEmailAt: latestEmail?.receivedAt ?? null,
        documentVersionId: latestDoc?.id ?? null,
        templateId: (latestDoc?.templateId as ResumeTemplateId) ?? null,
        atsScore: latestDoc?.atsScore ?? null,
        nextInterviewAt,
      });
    }

    return items.slice(0, query?.limit ?? 200);
  }

  updateApplicationStatus(
    applicationId: number,
    status: ApplicationStatus,
    note?: string
  ): ApplicationBoardItem {
    const appRow = this.db
      .select()
      .from(applicationsTable)
      .where(eq(applicationsTable.id, applicationId))
      .get();
    if (!appRow) throw new Error(`Application #${applicationId} not found.`);

    const nowIso = this.nowFn().toISOString();
    const submittedStatuses = new Set(['applied', 'submitted', 'acknowledged', 'screening', 'interview', 'offer']);
    const submittedAt =
      appRow.submittedAt ?? (submittedStatuses.has(status) ? nowIso : null);

    this.db
      .update(applicationsTable)
      .set({ status, submittedAt, updatedAt: nowIso })
      .where(eq(applicationsTable.id, applicationId))
      .run();

    this.recordEvent({
      applicationId,
      jobId: appRow.jobId,
      type: 'status_change',
      title: `Moved to ${status}`,
      description: note?.trim() || `Status changed from ${appRow.status} to ${status}.`,
      fromStatus: appRow.status,
      toStatus: status,
      createdAt: nowIso,
    });

    const board = this.listBoard({ limit: 300 });
    const found = board.find((b) => b.id === applicationId);
    if (!found) throw new Error(`Application #${applicationId} not found after update.`);
    return found;
  }

  getTimeline(applicationId: number): {
    application: ApplicationBoardItem;
    events: ApplicationTimelineEvent[];
    documents: DocumentVersionRecord[];
    emails: InboxEmailRecord[];
  } {
    const board = this.listBoard({ limit: 300 });
    const application = board.find((b) => b.id === applicationId);
    if (!application) throw new Error(`Application #${applicationId} not found.`);

    const documents = this.documentGenerator.listForJob(application.jobId);
    const emails = this.listEmails({ applicationId, limit: 150 });
    const persistedEvents = this.db
      .select()
      .from(applicationEventsTable)
      .where(eq(applicationEventsTable.applicationId, applicationId))
      .all()
      .map((e) => this.mapEventRow(e));

    // Synthesize historical document/submitted events if created prior to Phase 6 migration
    const synthetic: ApplicationTimelineEvent[] = [];
    const hasDocEvents = persistedEvents.some((e) => e.type === 'doc_generated');
    if (!hasDocEvents) {
      for (const doc of documents) {
        synthetic.push({
          id: -1000 - doc.id,
          applicationId,
          jobId: application.jobId,
          type: 'doc_generated',
          title: `Generated tailored docs v${doc.versionNumber} (${doc.templateId})`,
          description: `ATS Score ${doc.atsScore}/100 · Truthfulness: ${doc.truthfulness.passed ? 'Passed' : 'Flagged'}`,
          fromStatus: null,
          toStatus: null,
          metadata: { versionId: doc.id, atsScore: doc.atsScore },
          createdAt: doc.createdAt,
        });
      }
    }
    const hasAppliedEvent = persistedEvents.some((e) => e.type === 'applied');
    if (!hasAppliedEvent && application.submittedAt) {
      synthetic.push({
        id: -2000 - application.id,
        applicationId,
        jobId: application.jobId,
        type: 'applied',
        title: `Application submitted to ${application.company}`,
        description: `Applied via ${application.source} (${application.applyMethod})`,
        fromStatus: null,
        toStatus: 'submitted',
        metadata: {},
        createdAt: application.submittedAt,
      });
    }

    const events = [...persistedEvents, ...synthetic].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );

    return {
      application,
      events,
      documents,
      emails,
    };
  }

  addNote(applicationId: number, title: string, description: string): ApplicationTimelineEvent {
    const appRow = this.db
      .select()
      .from(applicationsTable)
      .where(eq(applicationsTable.id, applicationId))
      .get();
    if (!appRow) throw new Error(`Application #${applicationId} not found.`);

    return this.recordEvent({
      applicationId,
      jobId: appRow.jobId,
      type: 'manual_note',
      title,
      description,
    });
  }

  markGhostedApplications(afterDaysOverride?: number): {
    ghostedCount: number;
    updatedIds: number[];
  } {
    const settings = this.settingsStore.getSettings();
    const afterDays = afterDaysOverride ?? settings.autoGhostAfterDays;
    const now = this.nowFn();
    const cutoffMs = now.getTime() - afterDays * 86_400_000;
    const nowIso = now.toISOString();

    const apps = this.db.select().from(applicationsTable).all();
    const emails = this.db.select().from(inboxEmailsTable).all();
    const updatedIds: number[] = [];

    for (const app of apps) {
      if (!['applied', 'submitted', 'acknowledged'].includes(app.status)) {
        continue;
      }
      const refIso = app.submittedAt || app.updatedAt;
      const refMs = Date.parse(refIso);
      if (Number.isNaN(refMs) || refMs > cutoffMs) {
        continue;
      }

      const hasRecentResponse = emails.some(
        (e) =>
          e.applicationId === app.id &&
          e.classification !== 'acknowledgment' &&
          Date.parse(e.receivedAt) >= refMs
      );
      if (hasRecentResponse) continue;

      this.db
        .update(applicationsTable)
        .set({ status: 'ghosted', updatedAt: nowIso })
        .where(eq(applicationsTable.id, app.id))
        .run();

      this.recordEvent({
        applicationId: app.id,
        jobId: app.jobId,
        type: 'status_change',
        title: `Auto-marked ghosted after ${afterDays} days`,
        description: `No recruiter reply or screening progress since ${new Date(refMs).toLocaleDateString()}.`,
        fromStatus: app.status,
        toStatus: 'ghosted',
        createdAt: nowIso,
      });
      updatedIds.push(app.id);
    }

    return {
      ghostedCount: updatedIds.length,
      updatedIds,
    };
  }

  getWeeklyAnalytics(weeks = 8): InboxWeeklyAnalytics {
    const board = this.listBoard({ limit: 500 });
    const submittedApps = board.filter(
      (a) =>
        a.submittedAt !== null ||
        ['applied', 'submitted', 'acknowledged', 'screening', 'interview', 'offer', 'rejected', 'ghosted'].includes(
          a.status
        )
    );

    const now = this.nowFn();
    const sevenDaysAgoMs = now.getTime() - 7 * 86_400_000;
    const isResponseStatus = (s: ApplicationStatus) =>
      ['acknowledged', 'screening', 'interview', 'offer', 'rejected'].includes(s);
    const isInterviewStatus = (s: ApplicationStatus) => ['interview', 'offer'].includes(s);

    const totalApplications = submittedApps.length;
    const thisWeekApplications = submittedApps.filter((a) => {
      const ts = Date.parse(a.submittedAt ?? a.updatedAt);
      return !Number.isNaN(ts) && ts >= sevenDaysAgoMs;
    }).length;

    const responseCount = submittedApps.filter(
      (a) => isResponseStatus(a.status) || a.emailsCount > 0
    ).length;
    const interviewCount = submittedApps.filter((a) => isInterviewStatus(a.status)).length;
    const offerCount = submittedApps.filter((a) => a.status === 'offer').length;
    const rejectionCount = submittedApps.filter((a) => a.status === 'rejected').length;
    const ghostedCount = submittedApps.filter((a) => a.status === 'ghosted').length;
    const activePipelineCount = submittedApps.filter((a) =>
      ['applied', 'submitted', 'acknowledged', 'screening', 'interview'].includes(a.status)
    ).length;

    const pct = (num: number, den: number) =>
      den > 0 ? Math.round((num / den) * 1000) / 10 : 0;

    // By Source
    const sourceMap = new Map<string, { count: number; responses: number; interviews: number }>();
    const roleMap = new Map<string, { count: number; responses: number; interviews: number }>();
    const variantMap = new Map<
      string,
      { count: number; responses: number; interviews: number; atsSum: number; atsCount: number }
    >();

    for (const app of submittedApps) {
      const responded = isResponseStatus(app.status) || app.emailsCount > 0;
      const interviewed = isInterviewStatus(app.status);

      const src = sourceMap.get(app.source) ?? { count: 0, responses: 0, interviews: 0 };
      src.count++;
      if (responded) src.responses++;
      if (interviewed) src.interviews++;
      sourceMap.set(app.source, src);

      const roleKey = app.title.replace(/\s*\(.*?\)\s*/g, '').trim() || app.title;
      const roleEntry = roleMap.get(roleKey) ?? { count: 0, responses: 0, interviews: 0 };
      roleEntry.count++;
      if (responded) roleEntry.responses++;
      if (interviewed) roleEntry.interviews++;
      roleMap.set(roleKey, roleEntry);

      const variantKey = app.templateId ?? 'untracked';
      const vEntry = variantMap.get(variantKey) ?? {
        count: 0,
        responses: 0,
        interviews: 0,
        atsSum: 0,
        atsCount: 0,
      };
      vEntry.count++;
      if (responded) vEntry.responses++;
      if (interviewed) vEntry.interviews++;
      if (app.atsScore !== null) {
        vEntry.atsSum += app.atsScore;
        vEntry.atsCount++;
      }
      variantMap.set(variantKey, vEntry);
    }

    const weeklySeries: InboxWeeklyAnalytics['weeklySeries'] = [];
    for (let i = weeks - 1; i >= 0; i--) {
      const startMs = now.getTime() - (i + 1) * 7 * 86_400_000;
      const endMs = now.getTime() - i * 7 * 86_400_000;
      const weekLabel = new Date(endMs).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      let applied = 0;
      let responses = 0;
      let interviews = 0;
      let offers = 0;
      for (const app of submittedApps) {
        const ts = Date.parse(app.submittedAt ?? app.updatedAt);
        const inBucket = i === 0 ? ts >= startMs && ts <= endMs : ts >= startMs && ts < endMs;
        if (!Number.isNaN(ts) && inBucket) {
          applied++;
          if (isResponseStatus(app.status) || app.emailsCount > 0) responses++;
          if (isInterviewStatus(app.status)) interviews++;
          if (app.status === 'offer') offers++;
        }
      }
      weeklySeries.push({ weekLabel, applied, responses, interviews, offers });
    }

    return {
      totalApplications,
      thisWeekApplications,
      activePipelineCount,
      responseCount,
      responseRate: pct(responseCount, totalApplications),
      interviewCount,
      interviewRate: pct(interviewCount, totalApplications),
      offerCount,
      rejectionCount,
      ghostedCount,
      bySource: Array.from(sourceMap.entries())
        .map(([source, v]) => ({
          source,
          count: v.count,
          responses: v.responses,
          interviews: v.interviews,
          responseRate: pct(v.responses, v.count),
        }))
        .sort((a, b) => b.count - a.count),
      byRole: Array.from(roleMap.entries())
        .map(([role, v]) => ({
          role,
          count: v.count,
          responses: v.responses,
          interviews: v.interviews,
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 12),
      byResumeVariant: Array.from(variantMap.entries())
        .map(([variant, v]) => ({
          variant,
          avgAtsScore: v.atsCount > 0 ? Math.round((v.atsSum / v.atsCount) * 10) / 10 : 0,
          count: v.count,
          responses: v.responses,
          interviews: v.interviews,
          responseRate: pct(v.responses, v.count),
        }))
        .sort((a, b) => b.count - a.count),
      weeklySeries,
    };
  }
}
