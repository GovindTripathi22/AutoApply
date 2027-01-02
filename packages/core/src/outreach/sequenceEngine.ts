import path from 'path';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { detectChromiumAvailability } from '@autoapply/connectors';
import type {
  OutreachContactRecord,
  OutreachLimitsSnapshot,
  OutreachSequenceMode,
  OutreachSequencePreview,
  OutreachSequenceRecord,
  OutreachSequenceStatus,
  OutreachSequenceStatusSummary,
  OutreachTouchChannel,
  OutreachTouchRecord,
  OutreachTouchStatus,
} from '@autoapply/shared';
import { defaultSendEmail } from '../apply/strategies/emailApplyStrategy';
import { SharedBrowserLock } from '../apply/applyPacer';
import type { PlatformAuthService } from '../apply/platformAuthService';
import {
  hasDuplicateCompanyRoleApplication,
  normalizeCompanyRoleKey,
} from '../apply/safetyRails';
import {
  runWaasApplyStep,
  type WaasApplyStepParams,
  type WaasApplyStepResult,
} from '../apply/strategies/waasApplyStrategy';
import type { DatabaseContext } from '../db/client';
import {
  applicationsTable,
  jobsTable,
  outreachContactsTable,
  outreachSequencesTable,
  outreachTouchesTable,
} from '../db/schema';
import type { LlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import type { ProjectVaultService } from '../vault/projectService';
import { resolveOutreachContact, type ContactResolverOptions } from './contactResolver';
import {
  runLinkedInInviteStep,
  type LinkedInInviteStepParams,
  type LinkedInInviteStepResult,
} from './linkedinInviteStep';
import {
  composeSequenceDrafts,
  truncateAtSentenceBoundary,
  validateDraftAgainstVault,
} from './sequenceComposer';

export function normalizeCompanyName(company: string): string {
  return (company || '')
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|co|technologies|labs|ai|io)\b\.?/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface FollowUpChannelInput {
  emailSent: boolean;
  emailAvailable: boolean;
  emailBounced: boolean;
  linkedinSent: boolean;
  linkedinAvailable: boolean;
  linkedinAccepted?: boolean;
}

/**
 * Pure deterministic selector for the single Day 4-5 follow-up channel (5 explicit branches):
 * 1. Email unused & available & not bounced -> 'email'
 * 2. LinkedIn unused & available -> 'linkedin'
 * 3. Both used (or email used & LinkedIn unavailable) & email still valid -> 'email'
 * 4. Email unavailable/bounced, LinkedIn sent & accepted -> 'linkedin'
 * 5. No usable channel -> null
 */
export function chooseFollowUpChannel(input: FollowUpChannelInput): 'email' | 'linkedin' | null {
  const emailUsable = input.emailAvailable && !input.emailBounced;

  // Branch 1: Email was not yet used and is available
  if (!input.emailSent && emailUsable) {
    return 'email';
  }

  // Branch 2: LinkedIn was not yet used and is available
  if (!input.linkedinSent && input.linkedinAvailable) {
    return 'linkedin';
  }

  // Branch 3: Both channels used (or LinkedIn unavailable) and email is usable -> follow up in email thread
  if (input.emailSent && emailUsable) {
    return 'email';
  }

  // Branch 4: Email bounced/unavailable, LinkedIn was sent and accepted -> follow up on LinkedIn
  if (input.linkedinSent && input.linkedinAvailable && input.linkedinAccepted === true) {
    return 'linkedin';
  }

  // Branch 5: No safe channel left
  return null;
}

/**
 * Shifts a UTC Date forward to the next working-hours slot (Mon-Fri, workStart..workEnd UTC hours).
 * Operates strictly in UTC to remain deterministic across timezones and DST transitions.
 */
export function shiftToWorkingHoursUtc(
  inputDate: Date,
  workStartHour = 9,
  workEndHour = 19,
  enabled = true
): Date {
  const d = new Date(inputDate.getTime());
  if (!enabled) return d;

  const start = Math.max(0, Math.min(23, Math.floor(workStartHour)));
  const end = Math.max(start + 1, Math.min(24, Math.floor(workEndHour)));

  const advanceToNextDayStart = () => {
    d.setUTCDate(d.getUTCDate() + 1);
    d.setUTCHours(start, 0, 0, 0);
  };

  // Shift weekends to Monday start
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    advanceToNextDayStart();
  }

  const hour = d.getUTCHours();
  if (hour < start) {
    d.setUTCHours(start, 0, 0, 0);
  } else if (hour >= end) {
    advanceToNextDayStart();
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      advanceToNextDayStart();
    }
  }

  return d;
}

/**
 * Schedules the single follow-up 4-5 days after the last initial touch, stored as absolute UTC
 * and shifted forward into working hours.
 */
export function computeFollowUpScheduledAt(params: {
  lastTouchAt: Date;
  minDays?: number;
  maxDays?: number;
  workHoursEnabled?: boolean;
  workHoursStart?: number;
  workHoursEnd?: number;
  randomFn?: () => number;
}): Date {
  const minDays = Math.max(1, params.minDays ?? 4);
  const maxDays = Math.max(minDays, params.maxDays ?? 5);
  const rand = Math.min(0.999999, Math.max(0, (params.randomFn ?? Math.random)()));
  const delayDays = minDays + rand * (maxDays - minDays);
  const rawTarget = new Date(params.lastTouchAt.getTime() + Math.round(delayDays * 86_400_000));
  return shiftToWorkingHoursUtc(
    rawTarget,
    params.workHoursStart ?? 9,
    params.workHoursEnd ?? 19,
    params.workHoursEnabled ?? true
  );
}

const BOUNCE_SENDER_RE = /mailer-daemon|postmaster|mail-delivery|bounce|auto-reply|noreply/i;
const BOUNCE_TEXT_RE =
  /delivery status notification|undeliverable|address not found|user unknown|mailbox unavailable|550\s+5\.1\.1|message not delivered|permanent error/i;
const OPTOUT_TEXT_RE =
  /\b(unsubscribe|remove me from|stop emailing|please don'?t contact|do not contact|take me off your list|not interested,?\s+please stop)\b/i;

export interface SequenceEmailSendPayload {
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  accessToken?: string;
}

export interface SequenceEngineOptions {
  db: DatabaseContext;
  settingsStore: SettingsStore;
  profileVault: ProfileVaultService;
  projectVault: ProjectVaultService;
  rateLimiter: AuditAndRateLimiter;
  platformAuth?: PlatformAuthService;
  llmProviderFactory?: () => LlmProvider;
  logger?: StructuredLogger;
  screenshotsDir: string;
  nowFn?: () => Date;
  randomFn?: () => number;
  fetchFn?: typeof fetch;
  allowLocalhostForTests?: boolean;
  headlessBrowsers?: boolean;
  browserLock?: SharedBrowserLock;
  sendEmailFn?: (
    payload: SequenceEmailSendPayload
  ) => Promise<{ messageId: string; transport: string }>;
  runWaasStepFn?: (params: WaasApplyStepParams) => Promise<WaasApplyStepResult>;
  runLinkedInStepFn?: (params: LinkedInInviteStepParams) => Promise<LinkedInInviteStepResult>;
}

function rowToContact(row: typeof outreachContactsTable.$inferSelect): OutreachContactRecord {
  return {
    id: row.id,
    company: row.company,
    companyUrl: row.companyUrl,
    waasCompanyUrl: row.waasCompanyUrl,
    founderName: row.founderName,
    founderTitle: row.founderTitle,
    linkedinUrl: row.linkedinUrl,
    email: row.email,
    emailSourceUrl: row.emailSourceUrl,
    emailConfidence: row.emailConfidence,
    discoveredAt: row.discoveredAt,
    updatedAt: row.updatedAt,
  };
}

function rowToTouch(row: typeof outreachTouchesTable.$inferSelect): OutreachTouchRecord {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.metadataJson || '{}');
    if (parsed && typeof parsed === 'object') metadata = parsed as Record<string, unknown>;
  } catch {
    metadata = {};
  }
  return {
    id: row.id,
    sequenceId: row.sequenceId,
    stepOrder: row.stepOrder,
    channel: row.channel as OutreachTouchChannel,
    isFollowup: Boolean(row.isFollowup),
    status: row.status as OutreachTouchStatus,
    subject: row.subject,
    body: row.body,
    maxChars: row.maxChars ?? null,
    scheduledAt: row.scheduledAt,
    sentAt: row.sentAt ?? null,
    idempotencyKey: row.idempotencyKey,
    externalMessageId: row.externalMessageId ?? null,
    screenshotPath: row.screenshotPath ?? null,
    skipReason: row.skipReason ?? null,
    errorMessage: row.errorMessage ?? null,
    metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class OutreachSequenceEngine {
  private readonly db: DatabaseContext;
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly projectVault: ProjectVaultService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly platformAuth?: PlatformAuthService;
  private readonly llmProviderFactory?: () => LlmProvider;
  private readonly logger?: StructuredLogger;
  private readonly screenshotsDir: string;
  private readonly nowFn: () => Date;
  private readonly randomFn: () => number;
  private readonly fetchFn?: typeof fetch;
  private readonly allowLocalhostForTests: boolean;
  private readonly headlessBrowsers?: boolean;
  private readonly sendEmailFn?: SequenceEngineOptions['sendEmailFn'];
  private readonly runWaasStepFn: (params: WaasApplyStepParams) => Promise<WaasApplyStepResult>;
  private readonly runLinkedInStepFn: (
    params: LinkedInInviteStepParams
  ) => Promise<LinkedInInviteStepResult>;

  private engineState: 'idle' | 'running' | 'paused' | 'stopped' = 'idle';
  private tickTimer: NodeJS.Timeout | null = null;
  private tickInFlight = false;
  private readonly browserLock: SharedBrowserLock;
  private linkedinPausedUntil: string | null = null;
  private lastTickAt: string | null = null;

  constructor(options: SequenceEngineOptions) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.projectVault = options.projectVault;
    this.rateLimiter = options.rateLimiter;
    this.platformAuth = options.platformAuth;
    this.llmProviderFactory = options.llmProviderFactory;
    this.logger = options.logger;
    this.screenshotsDir = options.screenshotsDir;
    this.nowFn = options.nowFn ?? (() => new Date());
    this.randomFn = options.randomFn ?? Math.random;
    this.fetchFn = options.fetchFn;
    this.allowLocalhostForTests = Boolean(options.allowLocalhostForTests);
    this.headlessBrowsers = options.headlessBrowsers;
    this.browserLock = options.browserLock ?? new SharedBrowserLock();
    this.sendEmailFn = options.sendEmailFn;
    this.runWaasStepFn = options.runWaasStepFn ?? runWaasApplyStep;
    this.runLinkedInStepFn = options.runLinkedInStepFn ?? runLinkedInInviteStep;

    this.recoverInterruptedTouches();
  }

  getBrowserLock(): SharedBrowserLock {
    return this.browserLock;
  }

  private now(): Date {
    return this.nowFn();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  /**
   * Restart safety: any touch left in 'sending' from an unclean crash is escalated to
   * 'needs_human' so it is NEVER blindly double-sent on restart.
   */
  recoverInterruptedTouches(): number {
    const stuck = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.status, 'sending'))
      .all();

    if (stuck.length === 0) return 0;

    const now = this.nowIso();
    for (const touch of stuck) {
      this.db.db
        .update(outreachTouchesTable)
        .set({
          status: 'needs_human',
          errorMessage:
            'App restarted while this touch was sending. Verify whether it was delivered before approving or skipping.',
          updatedAt: now,
        })
        .where(eq(outreachTouchesTable.id, touch.id))
        .run();

      this.db.db
        .update(outreachSequencesTable)
        .set({ status: 'needs_human', updatedAt: now })
        .where(eq(outreachSequencesTable.id, touch.sequenceId))
        .run();
    }

    this.logger?.warn('outreach-sequence', 'Recovered interrupted outreach touches after restart', {
      count: stuck.length,
    });
    return stuck.length;
  }

  startScheduler(intervalMs = 60_000): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      if (this.engineState === 'running') {
        void this.tick().catch((err) => {
          this.logger?.error('outreach-sequence', 'Outreach sequence tick error', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
    }, intervalMs);
    this.tickTimer.unref?.();
  }

  stopScheduler(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async shutdown(): Promise<void> {
    this.stopScheduler();
    this.engineState = 'stopped';
  }

  private hydrateSequence(
    seqRow: typeof outreachSequencesTable.$inferSelect
  ): OutreachSequenceRecord {
    const contactRow = seqRow.contactId
      ? this.db.db
          .select()
          .from(outreachContactsTable)
          .where(eq(outreachContactsTable.id, seqRow.contactId))
          .get()
      : null;

    const touchRows = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.sequenceId, seqRow.id))
      .orderBy(outreachTouchesTable.stepOrder)
      .all();

    return {
      id: seqRow.id,
      jobId: seqRow.jobId ?? null,
      contactId: seqRow.contactId ?? null,
      company: seqRow.company,
      companyNormalized: seqRow.companyNormalized,
      roleTitle: seqRow.roleTitle,
      companyRoleKey: seqRow.companyRoleKey,
      jobUrl: seqRow.jobUrl,
      mode: seqRow.mode as OutreachSequenceMode,
      status: seqRow.status as OutreachSequenceStatus,
      stopReason: seqRow.stopReason ?? null,
      repliedAt: seqRow.repliedAt ?? null,
      followupChannel: (seqRow.followupChannel as 'email' | 'linkedin' | null) ?? null,
      followupScheduledAt: seqRow.followupScheduledAt ?? null,
      createdAt: seqRow.createdAt,
      updatedAt: seqRow.updatedAt,
      contact: contactRow ? rowToContact(contactRow) : null,
      touches: touchRows.map(rowToTouch),
    };
  }

  getSequence(sequenceId: number): OutreachSequenceRecord | null {
    const row = this.db.db
      .select()
      .from(outreachSequencesTable)
      .where(eq(outreachSequencesTable.id, sequenceId))
      .get();
    if (!row) return null;
    return this.hydrateSequence(row);
  }

  listSequences(input?: {
    status?: OutreachSequenceStatus;
    search?: string;
    limit?: number;
  }): OutreachSequenceRecord[] {
    const limit = Math.min(200, Math.max(1, input?.limit ?? 100));
    const rows = input?.status
      ? this.db.db
          .select()
          .from(outreachSequencesTable)
          .where(eq(outreachSequencesTable.status, input.status))
          .orderBy(desc(outreachSequencesTable.updatedAt))
          .limit(limit)
          .all()
      : this.db.db
          .select()
          .from(outreachSequencesTable)
          .orderBy(desc(outreachSequencesTable.updatedAt))
          .limit(limit)
          .all();

    const searchLower = (input?.search || '').trim().toLowerCase();
    const hydrated = rows.map((r) => this.hydrateSequence(r));
    if (!searchLower) return hydrated;
    return hydrated.filter(
      (s) =>
        s.company.toLowerCase().includes(searchLower) ||
        s.roleTitle.toLowerCase().includes(searchLower) ||
        (s.contact?.founderName.toLowerCase().includes(searchLower) ?? false)
    );
  }

  getLimits(): OutreachLimitsSnapshot {
    const settings = this.settingsStore.getSettings();
    const now = this.now();
    const dayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
    ).toISOString();
    const weekStart = new Date(now.getTime() - 7 * 86_400_000).toISOString();

    const sentToday = this.db.db
      .select({ channel: outreachTouchesTable.channel })
      .from(outreachTouchesTable)
      .where(
        and(
          inArray(outreachTouchesTable.status, ['sent', 'replied']),
          gte(outreachTouchesTable.sentAt, dayStart)
        )
      )
      .all();

    const linkedinWeekRows = this.db.db
      .select({ id: outreachTouchesTable.id })
      .from(outreachTouchesTable)
      .where(
        and(
          eq(outreachTouchesTable.channel, 'linkedin'),
          inArray(outreachTouchesTable.status, ['sent', 'replied']),
          gte(outreachTouchesTable.sentAt, weekStart)
        )
      )
      .all();

    let waasToday = 0;
    let linkedinToday = 0;
    let emailToday = 0;
    for (const r of sentToday) {
      if (r.channel === 'waas') waasToday += 1;
      else if (r.channel === 'linkedin') linkedinToday += 1;
      else if (r.channel === 'email') emailToday += 1;
    }

    const activePause =
      this.linkedinPausedUntil && new Date(this.linkedinPausedUntil).getTime() > now.getTime()
        ? this.linkedinPausedUntil
        : null;

    return {
      waasToday,
      waasDailyCap: settings.outreachWaasDailyCap,
      linkedinToday,
      linkedinDailyCap: settings.outreachLinkedinDailyCap,
      linkedinWeek: linkedinWeekRows.length,
      linkedinWeeklyCap: settings.outreachLinkedinWeeklyCap,
      emailToday,
      emailDailyCap: settings.outreachEmailDailyCap,
      linkedinPausedUntil: activePause,
      killSwitchActive: settings.applyKillSwitch,
    };
  }

  async getStatus(): Promise<OutreachSequenceStatusSummary> {
    const settings = this.settingsStore.getSettings();
    const seqs = this.db.db.select({ status: outreachSequencesTable.status }).from(outreachSequencesTable).all();
    const awaiting = this.db.db
      .select({ id: outreachTouchesTable.id })
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.status, 'awaiting_approval'))
      .all();

    let activeCount = 0;
    let pausedCount = 0;
    let needsHumanCount = 0;
    let repliedCount = 0;
    let completedCount = 0;
    for (const s of seqs) {
      if (s.status === 'active') activeCount += 1;
      else if (s.status === 'paused') pausedCount += 1;
      else if (s.status === 'needs_human') needsHumanCount += 1;
      else if (s.status === 'replied') repliedCount += 1;
      else if (s.status === 'completed') completedCount += 1;
    }

    const chromium = await detectChromiumAvailability();
    const connections = this.platformAuth?.listConnections() ?? [];
    const waasConnected = Boolean(connections.find((c) => c.platform === 'workatastartup')?.connected);
    const linkedinConnected = Boolean(connections.find((c) => c.platform === 'linkedin')?.connected);

    const secrets = this.settingsStore.getSecretStatus();
    const smtpConfigured = Boolean(settings.smtpHost && settings.smtpUser && secrets.smtpPasswordConfigured);
    const gmailConfigured = Boolean(secrets.gmailTokenConfigured);
    const emailConfigured = smtpConfigured || gmailConfigured || Boolean(this.sendEmailFn);
    const emailDetail = smtpConfigured
      ? `SMTP ready (${settings.smtpHost})`
      : gmailConfigured
        ? 'Gmail API token configured'
        : this.sendEmailFn
          ? 'Custom email transport injected'
          : 'Configure SMTP in Settings or connect Gmail to send outreach emails.';

    return {
      engineState: this.engineState,
      mode: settings.outreachMode,
      linkedinAutoSend: settings.linkedinAutoSend,
      linkedinPremium: settings.linkedinPremium,
      activeCount,
      pausedCount,
      awaitingApprovalCount: awaiting.length,
      needsHumanCount,
      repliedCount,
      completedCount,
      limits: this.getLimits(),
      lastTickAt: this.lastTickAt,
      readiness: {
        chromiumAvailable: chromium.available,
        chromiumDetail: chromium.available
          ? `Browser ready (${chromium.channel}: ${chromium.executablePath})`
          : chromium.error || 'Chromium not found. Run: npx playwright install chromium',
        waasConnected,
        linkedinConnected,
        emailConfigured,
        emailDetail,
      },
    };
  }

  async previewSequence(input: {
    jobId: number;
    waasCompanyUrl?: string;
    companyWebsiteUrl?: string;
    skipNetworkFetch?: boolean;
  }): Promise<OutreachSequencePreview> {
    const job = this.db.db.select().from(jobsTable).where(eq(jobsTable.id, input.jobId)).get();
    if (!job) {
      throw new Error(`Job #${input.jobId} not found.`);
    }

    const settings = this.settingsStore.getSettings();
    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();

    const duplicate = hasDuplicateCompanyRoleApplication(
      this.db.db,
      normalizeCompanyRoleKey(job.company, job.title, {
        location: job.location,
        externalId: job.externalId,
        applyUrl: job.applyUrl || job.url,
      }),
      undefined,
      {
        company: job.company,
        title: job.title,
        location: job.location,
        externalId: job.externalId,
        applyUrl: job.applyUrl || job.url,
        allowSimilarRoles: settings.allowSimilarRoles,
        now: this.now(),
      }
    );
    const companyNorm = normalizeCompanyName(job.company);
    const existingActive = this.db.db
      .select()
      .from(outreachSequencesTable)
      .where(
        and(
          eq(outreachSequencesTable.companyNormalized, companyNorm),
          inArray(outreachSequencesTable.status, ['active', 'paused', 'needs_human'])
        )
      )
      .get();

    const resolverOptions: ContactResolverOptions = {
      fetchFn: this.fetchFn,
      logger: this.logger,
      allowLocalhostForTests: this.allowLocalhostForTests,
    };

    const contact = await resolveOutreachContact({
      job: {
        company: job.company,
        title: job.title,
        url: job.url,
        applyUrl: job.applyUrl,
        applyEmail: job.applyEmail,
        description: job.description,
      },
      waasCompanyUrl: input.waasCompanyUrl,
      companyWebsiteUrl: input.companyWebsiteUrl,
      skipNetworkFetch: input.skipNetworkFetch,
      options: resolverOptions,
    });

    const llmProvider = this.llmProviderFactory?.();
    const drafts = await composeSequenceDrafts({
      job: {
        company: job.company,
        title: job.title,
        description: job.description,
        url: job.url,
      },
      founderName: contact.founderName,
      founderTitle: contact.founderTitle,
      profile,
      skills,
      projects,
      waasMaxChars: 500,
      linkedinPremium: settings.linkedinPremium,
      llmProvider,
    });

    const warnings = [...contact.warnings];
    if (drafts.validationIssues.length > 0) {
      warnings.push(...drafts.validationIssues);
    }

    let duplicateWarning: string | null = null;
    if (duplicate.duplicate) {
      duplicateWarning = duplicate.reason ?? `Already applied to ${job.company} (${job.title}).`;
      warnings.push(duplicateWarning);
    } else if (existingActive) {
      duplicateWarning = `An active outreach sequence (#${existingActive.id}) already exists for ${job.company}.`;
      warnings.push(duplicateWarning);
    }

    const followupChannelHint = chooseFollowUpChannel({
      emailSent: Boolean(contact.email),
      emailAvailable: Boolean(contact.email),
      emailBounced: false,
      linkedinSent: Boolean(contact.linkedinUrl),
      linkedinAvailable: Boolean(contact.linkedinUrl),
      linkedinAccepted: false,
    });

    return {
      jobId: job.id,
      company: job.company,
      roleTitle: job.title,
      jobUrl: job.applyUrl || job.url,
      duplicateWarning,
      contact: {
        companyUrl: contact.companyUrl,
        waasCompanyUrl: contact.waasCompanyUrl,
        founderName: contact.founderName,
        founderTitle: contact.founderTitle,
        linkedinUrl: contact.linkedinUrl,
        email: contact.email,
        emailSourceUrl: contact.emailSourceUrl,
        emailConfidence: contact.emailConfidence,
      },
      drafts: {
        waasNote: drafts.waasNote,
        waasMaxChars: drafts.waasMaxChars,
        linkedinNote: drafts.linkedinNote,
        linkedinMaxChars: drafts.linkedinMaxChars,
        emailSubject: drafts.emailSubject,
        emailBody: drafts.emailBody,
        followupSubject: drafts.followupSubject,
        followupBody: drafts.followupBody,
        followupChannelHint,
      },
      warnings,
    };
  }

  async startSequences(input: {
    jobIds: number[];
    mode?: OutreachSequenceMode;
    consentAccepted?: boolean;
    skipNetworkFetch?: boolean;
  }): Promise<{
    created: OutreachSequenceRecord[];
    skipped: Array<{ jobId: number; reason: string }>;
    status: OutreachSequenceStatusSummary;
  }> {
    if (input.consentAccepted === false) {
      throw new Error('Outreach consent must be acknowledged before starting sequences.');
    }

    const settings = this.settingsStore.getSettings();
    if (settings.applyKillSwitch) {
      throw new Error('Global kill switch is enabled. Disable the kill switch before starting outreach.');
    }

    const mode: OutreachSequenceMode = input.mode ?? settings.outreachMode ?? 'assisted';
    const created: OutreachSequenceRecord[] = [];
    const skipped: Array<{ jobId: number; reason: string }> = [];

    for (const jobId of input.jobIds) {
      const job = this.db.db.select().from(jobsTable).where(eq(jobsTable.id, jobId)).get();
      if (!job) {
        skipped.push({ jobId, reason: `Job #${jobId} not found.` });
        continue;
      }

      if (job.status === 'closed' || job.status === 'expired' || job.status === 'archived') {
        skipped.push({ jobId, reason: `Job "${job.title}" is closed (${job.status}).` });
        continue;
      }

      const dup = hasDuplicateCompanyRoleApplication(
        this.db.db,
        normalizeCompanyRoleKey(job.company, job.title, {
          location: job.location,
          externalId: job.externalId,
          applyUrl: job.applyUrl || job.url,
        }),
        undefined,
        {
          company: job.company,
          title: job.title,
          location: job.location,
          externalId: job.externalId,
          applyUrl: job.applyUrl || job.url,
          allowSimilarRoles: settings.allowSimilarRoles,
          now: this.now(),
        }
      );
      if (dup.duplicate) {
        skipped.push({ jobId, reason: dup.reason ?? 'Duplicate company+role application.' });
        continue;
      }

      const companyNorm = normalizeCompanyName(job.company);
      const existingActive = this.db.db
        .select()
        .from(outreachSequencesTable)
        .where(
          and(
            eq(outreachSequencesTable.companyNormalized, companyNorm),
            inArray(outreachSequencesTable.status, ['active', 'paused', 'needs_human'])
          )
        )
        .get();

      if (existingActive) {
        skipped.push({
          jobId,
          reason: `Active outreach sequence (#${existingActive.id}) already running for ${job.company}.`,
        });
        continue;
      }

      const preview = await this.previewSequence({
        jobId,
        skipNetworkFetch: input.skipNetworkFetch,
      });

      const now = this.now();
      const nowIso = now.toISOString();

      const insertedContact = this.db.db
        .insert(outreachContactsTable)
        .values({
          company: job.company,
          companyUrl: preview.contact.companyUrl,
          waasCompanyUrl: preview.contact.waasCompanyUrl,
          founderName: preview.contact.founderName,
          founderTitle: preview.contact.founderTitle,
          linkedinUrl: preview.contact.linkedinUrl,
          email: preview.contact.email,
          emailSourceUrl: preview.contact.emailSourceUrl,
          emailConfidence: preview.contact.emailConfidence,
          discoveredAt: nowIso,
          updatedAt: nowIso,
        })
        .returning()
        .get();

      const companyRoleKey = normalizeCompanyRoleKey(job.company, job.title, {
        location: job.location,
        externalId: job.externalId,
        applyUrl: job.applyUrl || job.url,
      });
      const seqRow = this.db.db
        .insert(outreachSequencesTable)
        .values({
          jobId: job.id,
          contactId: insertedContact.id,
          company: job.company,
          companyNormalized: companyNorm,
          roleTitle: job.title,
          companyRoleKey,
          jobUrl: job.applyUrl || job.url,
          mode,
          status: 'active',
          stopReason: null,
          repliedAt: null,
          followupChannel: null,
          followupScheduledAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning()
        .get();

      // Day 0 touches spaced 2-10 minutes apart inside working hours
      const spacingMin1 = 2 + Math.floor(this.randomFn() * 5); // 2-6 min
      const spacingMin2 = spacingMin1 + 2 + Math.floor(this.randomFn() * 4); // +2-5 min
      const baseSlot = shiftToWorkingHoursUtc(
        now,
        settings.applyWorkHoursStart,
        settings.applyWorkHoursEnd,
        settings.applyWorkHoursEnabled
      );
      const t1 = baseSlot;
      const t2 = new Date(baseSlot.getTime() + spacingMin1 * 60_000);
      const t3 = new Date(baseSlot.getTime() + spacingMin2 * 60_000);

      const isWaasUrl = /workatastartup\.com/i.test(job.applyUrl || job.url);
      const initialTouchStatus: OutreachTouchStatus =
        mode === 'assisted' ? 'awaiting_approval' : 'planned';

      // Step 1: Work at a Startup application note
      this.db.db
        .insert(outreachTouchesTable)
        .values({
          sequenceId: seqRow.id,
          stepOrder: 1,
          channel: 'waas',
          isFollowup: 0,
          status: isWaasUrl ? initialTouchStatus : 'skipped',
          subject: `WaaS Application — ${job.title}`,
          body: preview.drafts.waasNote,
          maxChars: preview.drafts.waasMaxChars,
          scheduledAt: t1.toISOString(),
          sentAt: null,
          idempotencyKey: `seq-${seqRow.id}-step-1-waas`,
          skipReason: isWaasUrl ? null : 'Job URL is not a Work at a Startup listing',
          metadataJson: JSON.stringify({ jobUrl: job.applyUrl || job.url }),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      // Step 2: LinkedIn connection request (ALWAYS awaiting_approval when linkedinAutoSend is OFF)
      const hasLinkedin = Boolean(preview.contact.linkedinUrl);
      const liStatus: OutreachTouchStatus = !hasLinkedin
        ? 'skipped'
        : mode === 'assisted' || !settings.linkedinAutoSend
          ? 'awaiting_approval'
          : 'planned';

      this.db.db
        .insert(outreachTouchesTable)
        .values({
          sequenceId: seqRow.id,
          stepOrder: 2,
          channel: 'linkedin',
          isFollowup: 0,
          status: liStatus,
          subject: `LinkedIn Connect — ${preview.contact.founderName}`,
          body: preview.drafts.linkedinNote,
          maxChars: preview.drafts.linkedinMaxChars,
          scheduledAt: t2.toISOString(),
          sentAt: null,
          idempotencyKey: `seq-${seqRow.id}-step-2-linkedin`,
          skipReason: hasLinkedin ? null : 'No founder LinkedIn profile URL found',
          metadataJson: JSON.stringify({
            linkedinUrl: preview.contact.linkedinUrl,
            founderName: preview.contact.founderName,
          }),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      // Step 3: Direct founder email (ONLY if a verified public email was found — NEVER guessed)
      const hasEmail = Boolean(preview.contact.email);
      this.db.db
        .insert(outreachTouchesTable)
        .values({
          sequenceId: seqRow.id,
          stepOrder: 3,
          channel: 'email',
          isFollowup: 0,
          status: hasEmail ? initialTouchStatus : 'skipped',
          subject: preview.drafts.emailSubject,
          body: preview.drafts.emailBody,
          maxChars: null,
          scheduledAt: t3.toISOString(),
          sentAt: null,
          idempotencyKey: `seq-${seqRow.id}-step-3-email`,
          skipReason: hasEmail ? null : 'No public email address found on company site or listing',
          metadataJson: JSON.stringify({
            toEmail: preview.contact.email,
            emailSourceUrl: preview.contact.emailSourceUrl,
            followupSubject: preview.drafts.followupSubject,
            followupBody: preview.drafts.followupBody,
          }),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      this.rateLimiter.recordAudit({
        actionType: 'outreach_sequence',
        target: `${job.company} — ${job.title}`,
        status: 'allowed',
        details: `Created ${mode} sequence #${seqRow.id} (waas=${isWaasUrl}, linkedin=${hasLinkedin}, email=${hasEmail})`,
        now,
      });

      this.evaluateSequenceProgress(seqRow.id);
      const hydrated = this.getSequence(seqRow.id);
      if (hydrated) created.push(hydrated);
    }

    if (created.length > 0) {
      this.engineState = 'running';
    }

    const status = await this.getStatus();
    return { created, skipped, status };
  }

  async pause(input?: { sequenceId?: number; reason?: string }): Promise<OutreachSequenceStatusSummary> {
    const now = this.nowIso();
    const reason = input?.reason || 'Paused by user';
    if (input?.sequenceId) {
      this.db.db
        .update(outreachSequencesTable)
        .set({ status: 'paused', stopReason: reason, updatedAt: now })
        .where(
          and(
            eq(outreachSequencesTable.id, input.sequenceId),
            eq(outreachSequencesTable.status, 'active')
          )
        )
        .run();
    } else {
      this.engineState = 'paused';
      this.db.db
        .update(outreachSequencesTable)
        .set({ status: 'paused', stopReason: reason, updatedAt: now })
        .where(eq(outreachSequencesTable.status, 'active'))
        .run();
    }
    return this.getStatus();
  }

  async resume(input?: {
    sequenceId?: number;
    runTickImmediately?: boolean;
  }): Promise<OutreachSequenceStatusSummary> {
    const settings = this.settingsStore.getSettings();
    if (settings.applyKillSwitch) {
      throw new Error('Cannot resume while global kill switch is active.');
    }

    const now = this.nowIso();
    if (input?.sequenceId) {
      this.db.db
        .update(outreachSequencesTable)
        .set({ status: 'active', stopReason: null, updatedAt: now })
        .where(
          and(
            eq(outreachSequencesTable.id, input.sequenceId),
            inArray(outreachSequencesTable.status, ['paused', 'needs_human'])
          )
        )
        .run();
    } else {
      this.engineState = 'running';
      this.db.db
        .update(outreachSequencesTable)
        .set({ status: 'active', stopReason: null, updatedAt: now })
        .where(eq(outreachSequencesTable.status, 'paused'))
        .run();
    }

    if (input?.runTickImmediately !== false) {
      await this.tick();
    }
    return this.getStatus();
  }

  async stop(input?: { sequenceId?: number; reason?: string }): Promise<OutreachSequenceStatusSummary> {
    const now = this.nowIso();
    const reason = input?.reason || 'Stopped by user';

    if (input?.sequenceId) {
      this.stopSingleSequence(input.sequenceId, reason);
    } else {
      this.engineState = 'stopped';
      const openSeqs = this.db.db
        .select({ id: outreachSequencesTable.id })
        .from(outreachSequencesTable)
        .where(inArray(outreachSequencesTable.status, ['active', 'paused', 'needs_human']))
        .all();
      for (const s of openSeqs) {
        this.stopSingleSequence(s.id, reason);
      }
    }

    return this.getStatus();
  }

  private stopSingleSequence(sequenceId: number, reason: string, finalStatus: OutreachSequenceStatus = 'stopped'): void {
    const now = this.nowIso();
    this.db.db
      .update(outreachSequencesTable)
      .set({
        status: finalStatus,
        stopReason: reason,
        repliedAt: finalStatus === 'replied' ? now : undefined,
        updatedAt: now,
      })
      .where(eq(outreachSequencesTable.id, sequenceId))
      .run();

    this.db.db
      .update(outreachTouchesTable)
      .set({
        status: 'cancelled',
        skipReason: reason,
        updatedAt: now,
      })
      .where(
        and(
          eq(outreachTouchesTable.sequenceId, sequenceId),
          inArray(outreachTouchesTable.status, ['planned', 'awaiting_approval', 'needs_human'])
        )
      )
      .run();
  }

  async markReplied(input: { sequenceId: number; note?: string }): Promise<OutreachSequenceRecord> {
    const seq = this.db.db
      .select()
      .from(outreachSequencesTable)
      .where(eq(outreachSequencesTable.id, input.sequenceId))
      .get();
    if (!seq) {
      throw new Error(`Outreach sequence #${input.sequenceId} not found.`);
    }

    const now = this.nowIso();
    // Mark the most recent sent touch as replied
    const latestSent = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(
        and(
          eq(outreachTouchesTable.sequenceId, input.sequenceId),
          eq(outreachTouchesTable.status, 'sent')
        )
      )
      .orderBy(desc(outreachTouchesTable.stepOrder))
      .get();

    if (latestSent) {
      this.db.db
        .update(outreachTouchesTable)
        .set({ status: 'replied', updatedAt: now })
        .where(eq(outreachTouchesTable.id, latestSent.id))
        .run();
    }

    this.stopSingleSequence(
      input.sequenceId,
      input.note ? `Replied: ${input.note}` : 'Founder replied',
      'replied'
    );

    this.rateLimiter.recordAudit({
      actionType: 'outreach_sequence',
      target: `${seq.company} — ${seq.roleTitle}`,
      status: 'succeeded',
      details: `Sequence #${seq.id} marked replied; all pending touches cancelled.`,
      now: this.now(),
    });

    const updated = this.getSequence(input.sequenceId);
    if (!updated) throw new Error(`Sequence #${input.sequenceId} disappeared.`);
    return updated;
  }

  async skipTouch(input: {
    touchId: number;
    reason?: string;
  }): Promise<{ touch: OutreachTouchRecord; sequence: OutreachSequenceRecord }> {
    const touch = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.id, input.touchId))
      .get();
    if (!touch) {
      throw new Error(`Outreach touch #${input.touchId} not found.`);
    }

    const now = this.nowIso();
    this.db.db
      .update(outreachTouchesTable)
      .set({
        status: 'skipped',
        skipReason: input.reason || 'Skipped by user',
        updatedAt: now,
      })
      .where(eq(outreachTouchesTable.id, touch.id))
      .run();

    this.evaluateSequenceProgress(touch.sequenceId);

    const updatedTouch = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.id, touch.id))
      .get();
    const sequence = this.getSequence(touch.sequenceId);
    if (!updatedTouch || !sequence) {
      throw new Error(`Outreach touch #${input.touchId} could not be reloaded.`);
    }
    return { touch: rowToTouch(updatedTouch), sequence };
  }

  /**
   * Atomic SQLite transaction ensuring strictly once-only execution per touch.
   */
  private claimTouchAtomically(touchId: number, allowedStatuses: OutreachTouchStatus[]): boolean {
    const now = this.nowIso();
    const tx = this.db.sqlite.transaction((id: number) => {
      const row = this.db.db
        .select({
          id: outreachTouchesTable.id,
          status: outreachTouchesTable.status,
          sequenceId: outreachTouchesTable.sequenceId,
          sentAt: outreachTouchesTable.sentAt,
        })
        .from(outreachTouchesTable)
        .where(eq(outreachTouchesTable.id, id))
        .get();

      if (!row) return false;
      if (row.sentAt) return false;
      if (!allowedStatuses.includes(row.status as OutreachTouchStatus)) return false;

      const seq = this.db.db
        .select({ status: outreachSequencesTable.status })
        .from(outreachSequencesTable)
        .where(eq(outreachSequencesTable.id, row.sequenceId))
        .get();

      if (!seq || (seq.status !== 'active' && seq.status !== 'needs_human')) return false;

      const res = this.db.db
        .update(outreachTouchesTable)
        .set({ status: 'sending', updatedAt: now })
        .where(
          and(
            eq(outreachTouchesTable.id, id),
            inArray(outreachTouchesTable.status, allowedStatuses)
          )
        )
        .run();

      return res.changes === 1;
    });

    return tx(touchId);
  }

  private checkChannelCap(channel: OutreachTouchChannel): { allowed: boolean; reason?: string } {
    const limits = this.getLimits();
    if (limits.killSwitchActive) {
      return { allowed: false, reason: 'Global kill switch is active.' };
    }
    if (channel === 'waas' && limits.waasToday >= limits.waasDailyCap) {
      return {
        allowed: false,
        reason: `Daily Work at a Startup cap reached (${limits.waasToday}/${limits.waasDailyCap}).`,
      };
    }
    if (channel === 'linkedin') {
      if (limits.linkedinPausedUntil) {
        return {
          allowed: false,
          reason: `LinkedIn outreach is paused until ${limits.linkedinPausedUntil}.`,
        };
      }
      if (limits.linkedinToday >= limits.linkedinDailyCap) {
        return {
          allowed: false,
          reason: `Daily LinkedIn cap reached (${limits.linkedinToday}/${limits.linkedinDailyCap}).`,
        };
      }
      if (limits.linkedinWeek >= limits.linkedinWeeklyCap) {
        return {
          allowed: false,
          reason: `Weekly LinkedIn cap reached (${limits.linkedinWeek}/${limits.linkedinWeeklyCap}).`,
        };
      }
    }
    if (channel === 'email' && limits.emailToday >= limits.emailDailyCap) {
      return {
        allowed: false,
        reason: `Daily email cap reached (${limits.emailToday}/${limits.emailDailyCap}).`,
      };
    }
    return { allowed: true };
  }

  async approveTouch(input: {
    touchId: number;
    subject?: string;
    body?: string;
    markAlreadySent?: boolean;
    accessToken?: string;
  }): Promise<{
    touch: OutreachTouchRecord;
    sequence: OutreachSequenceRecord;
    message: string;
  }> {
    const existing = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.id, input.touchId))
      .get();
    if (!existing) {
      throw new Error(`Outreach touch #${input.touchId} not found.`);
    }

    const seq = this.getSequence(existing.sequenceId);
    if (!seq) {
      throw new Error(`Sequence #${existing.sequenceId} not found.`);
    }

    const settings = this.settingsStore.getSettings();
    const now = this.nowIso();

    let updatedSubject = input.subject !== undefined ? input.subject.trim() : existing.subject;
    let updatedBody = input.body !== undefined ? input.body.trim() : existing.body;

    // Enforce char limits & vault truthfulness guard on edited copy
    if (existing.channel === 'linkedin') {
      const liMax = settings.linkedinPremium ? 300 : 200;
      if (updatedBody.length > liMax) {
        throw new Error(`LinkedIn note exceeds ${liMax}-character limit (${updatedBody.length} chars).`);
      }
    } else if (existing.channel === 'waas' && existing.maxChars && updatedBody.length > existing.maxChars) {
      updatedBody = truncateAtSentenceBoundary(updatedBody, existing.maxChars);
    }

    if (input.body !== undefined) {
      const validation = validateDraftAgainstVault({
        text: updatedBody,
        company: seq.company,
        roleTitle: seq.roleTitle,
        profile: this.profileVault.getProfile(),
        skills: this.profileVault.listSkills(),
        projects: this.projectVault.listProjects(),
        maxChars: existing.maxChars ?? undefined,
      });
      if (!validation.passed) {
        throw new Error(`Draft blocked by safety validator: ${validation.issues[0]}`);
      }
    }

    this.db.db
      .update(outreachTouchesTable)
      .set({
        subject: updatedSubject,
        body: updatedBody,
        updatedAt: now,
      })
      .where(eq(outreachTouchesTable.id, existing.id))
      .run();

    // If user manually clicked Send in assisted LinkedIn/WaaS window and is confirming completion:
    if (input.markAlreadySent) {
      const claimed = this.claimTouchAtomically(existing.id, ['awaiting_approval', 'needs_human', 'planned']);
      if (!claimed) {
        throw new Error('Touch was already sent or is no longer eligible.');
      }
      this.db.db
        .update(outreachTouchesTable)
        .set({
          status: 'sent',
          sentAt: now,
          errorMessage: null,
          updatedAt: now,
        })
        .where(eq(outreachTouchesTable.id, existing.id))
        .run();

      this.db.db
        .update(outreachSequencesTable)
        .set({ status: 'active', updatedAt: now })
        .where(eq(outreachSequencesTable.id, seq.id))
        .run();

      this.evaluateSequenceProgress(seq.id);
      const refreshedTouch = this.db.db
        .select()
        .from(outreachTouchesTable)
        .where(eq(outreachTouchesTable.id, existing.id))
        .get()!;
      const refreshedSeq = this.getSequence(seq.id)!;
      return {
        touch: rowToTouch(refreshedTouch),
        sequence: refreshedSeq,
        message: 'Marked touch as sent and advanced sequence.',
      };
    }

    const message = await this.executeTouch(existing.id, {
      approvedByHuman: true,
      accessToken: input.accessToken,
    });

    const refreshedTouch = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.id, existing.id))
      .get()!;
    const refreshedSeq = this.getSequence(seq.id)!;

    return {
      touch: rowToTouch(refreshedTouch),
      sequence: refreshedSeq,
      message,
    };
  }

  private async executeTouch(
    touchId: number,
    opts: { approvedByHuman: boolean; accessToken?: string }
  ): Promise<string> {
    const touch = this.db.db
      .select()
      .from(outreachTouchesTable)
      .where(eq(outreachTouchesTable.id, touchId))
      .get();
    if (!touch) return 'Touch not found.';

    const seq = this.getSequence(touch.sequenceId);
    if (!seq) return 'Sequence not found.';

    const settings = this.settingsStore.getSettings();
    const channel = touch.channel as OutreachTouchChannel;

    // Check job / application stop conditions before sending
    if (seq.jobId) {
      const job = this.db.db.select().from(jobsTable).where(eq(jobsTable.id, seq.jobId)).get();
      if (job && (job.status === 'closed' || job.status === 'expired' || job.status === 'archived')) {
        this.stopSingleSequence(seq.id, `Job closed (${job.status})`);
        return `Stopped sequence because job is ${job.status}.`;
      }
      const app = this.db.db
        .select()
        .from(applicationsTable)
        .where(eq(applicationsTable.jobId, seq.jobId))
        .get();
      if (app && app.status === 'rejected') {
        this.stopSingleSequence(seq.id, 'Application was rejected');
        return 'Stopped sequence because application was rejected.';
      }
    }

    // Check channel caps
    const capCheck = this.checkChannelCap(channel);
    if (!capCheck.allowed) {
      return capCheck.reason ?? 'Cap reached.';
    }

    // Check shared browser pacing lock for browser steps (AA-006)
    const isBrowserChannel = channel === 'waas' || channel === 'linkedin';
    if (isBrowserChannel) {
      if (this.browserLock.isBusy()) {
        return 'Another browser step is running; will retry on next tick.';
      }
      if (!opts.approvedByHuman && this.now().getTime() < this.browserLock.getNextAllowedAt()) {
        return 'Browser pacing cooldown active; will run on next tick.';
      }
    }

    // Check global daily external action rate limit
    const rateDecision = this.rateLimiter.checkRateLimit(
      'outreach_sequence',
      {
        maxPerMinute: settings.maxExternalActionsPerMinute,
        maxPerDay: settings.maxExternalActionsPerDay,
      },
      this.now()
    );
    if (!rateDecision.allowed) {
      this.rateLimiter.recordAudit({
        actionType: 'outreach_sequence',
        target: `${seq.company}:${channel}:step${touch.stepOrder}`,
        status: 'rate_limited',
        details: rateDecision.reason ?? `Touch #${touch.id} (${touch.idempotencyKey})`,
        now: this.now(),
      });
      return rateDecision.reason ?? 'Global rate limit reached.';
    }
    this.rateLimiter.recordAudit({
      actionType: 'outreach_sequence',
      target: `${seq.company}:${channel}:step${touch.stepOrder}`,
      status: 'allowed',
      details: `Touch #${touch.id} (${touch.idempotencyKey})`,
      now: this.now(),
    });

    const allowedFrom: OutreachTouchStatus[] = opts.approvedByHuman
      ? ['awaiting_approval', 'planned', 'needs_human']
      : ['planned'];

    const claimed = this.claimTouchAtomically(touch.id, allowedFrom);
    if (!claimed) {
      return 'Touch already claimed or sent.';
    }

    const now = this.nowIso();

    try {
      if (channel === 'email') {
        const toEmail = seq.contact?.email?.trim() || '';
        if (!toEmail) {
          this.db.db
            .update(outreachTouchesTable)
            .set({
              status: 'skipped',
              skipReason: 'No verified public email address available',
              updatedAt: now,
            })
            .where(eq(outreachTouchesTable.id, touch.id))
            .run();
          this.evaluateSequenceProgress(seq.id);
          return 'Skipped email step: no verified email address.';
        }

        let messageId = '';
        let transportUsed = 'smtp';

        if (this.sendEmailFn) {
          const sent = await this.sendEmailFn({
            to: toEmail,
            subject: touch.subject,
            body: touch.body,
            accessToken: opts.accessToken,
          });
          messageId = sent.messageId;
          transportUsed = sent.transport;
        } else {
          const fromEmail = settings.smtpFromEmail || settings.smtpUser || this.profileVault.getProfile().email;
          const sent = await defaultSendEmail(
            {
              to: toEmail,
              from: fromEmail,
              subject: touch.subject,
              bodyText: touch.body,
              attachments: [],
              transport: opts.accessToken ? 'gmail_api' : settings.emailTransport,
            },
            (key) => {
              if (key === 'gmail_access_token' && opts.accessToken) return opts.accessToken;
              return this.settingsStore.getSecret(key);
            },
            {
              host: settings.smtpHost,
              port: settings.smtpPort,
              secure: settings.smtpSecure,
              user: settings.smtpUser,
            }
          );
          messageId = sent.messageId;
          transportUsed = sent.transport;
        }

        this.db.db
          .update(outreachTouchesTable)
          .set({
            status: 'sent',
            sentAt: now,
            externalMessageId: messageId,
            errorMessage: null,
            metadataJson: JSON.stringify({
              ...(rowToTouch(touch).metadata),
              transportUsed,
            }),
            updatedAt: now,
          })
          .where(eq(outreachTouchesTable.id, touch.id))
          .run();

        this.evaluateSequenceProgress(seq.id);
        return `Email sent to ${toEmail} via ${transportUsed}.`;
      }

      // Browser channels: WaaS or LinkedIn
      const acquired = this.browserLock.tryAcquire('outreach', this.now().getTime(), {
        bypassCooldown: Boolean(opts.approvedByHuman),
      });
      if (!acquired.acquired) {
        this.db.db
          .update(outreachTouchesTable)
          .set({
            status: 'planned',
            updatedAt: this.nowIso(),
          })
          .where(eq(outreachTouchesTable.id, touch.id))
          .run();
        return acquired.reason === 'busy'
          ? 'Another browser step is running; will retry on next tick.'
          : 'Browser pacing cooldown active; will run on next tick.';
      }
      try {
        if (channel === 'waas') {
          const res = await this.runWaasStepFn({
            jobUrl: seq.jobUrl,
            company: seq.company,
            roleTitle: seq.roleTitle,
            noteText: touch.body,
            defaultMaxChars: touch.maxChars ?? 500,
            profileDir: settings.playwrightProfileDir,
            screenshotsDir: this.screenshotsDir,
            touchId: touch.id,
            mode: seq.mode,
            submitNow: opts.approvedByHuman || seq.mode === 'autonomous',
            headless: this.headlessBrowsers,
            logger: this.logger,
          });

          this.db.db
            .update(outreachTouchesTable)
            .set({
              status: res.status,
              body: res.noteUsed || touch.body,
              maxChars: res.effectiveMaxChars,
              sentAt: res.status === 'sent' ? now : null,
              screenshotPath: res.screenshotPath,
              skipReason: res.status === 'skipped' ? res.reason ?? res.message : null,
              errorMessage:
                res.status === 'needs_human' || res.status === 'failed' ? res.message : null,
              updatedAt: now,
            })
            .where(eq(outreachTouchesTable.id, touch.id))
            .run();

          if (res.status === 'needs_human') {
            this.db.db
              .update(outreachSequencesTable)
              .set({ status: 'needs_human', stopReason: res.reason ?? res.message, updatedAt: now })
              .where(eq(outreachSequencesTable.id, seq.id))
              .run();
          } else {
            this.evaluateSequenceProgress(seq.id);
          }

          return res.message;
        }

        // LinkedIn invite step
        const profileUrl = seq.contact?.linkedinUrl?.trim() || '';
        if (!profileUrl) {
          this.db.db
            .update(outreachTouchesTable)
            .set({
              status: 'skipped',
              skipReason: 'No founder LinkedIn profile URL available',
              updatedAt: now,
            })
            .where(eq(outreachTouchesTable.id, touch.id))
            .run();
          this.evaluateSequenceProgress(seq.id);
          return 'Skipped LinkedIn step: no profile URL.';
        }

        // HARD GUARD: linkedinAutoSend must be ON to ever pass submitNow=true to LinkedIn
        const res = await this.runLinkedInStepFn({
          profileUrl,
          company: seq.company,
          roleTitle: seq.roleTitle,
          noteText: touch.body,
          linkedinPremium: settings.linkedinPremium,
          linkedinAutoSend: settings.linkedinAutoSend,
          linkedinSendWithoutNote: settings.linkedinSendWithoutNote,
          submitNow: settings.linkedinAutoSend && (opts.approvedByHuman || seq.mode === 'autonomous'),
          profileDir: settings.playwrightProfileDir,
          screenshotsDir: this.screenshotsDir,
          touchId: touch.id,
          headless: this.headlessBrowsers,
          logger: this.logger,
        });

        if (res.pauseLinkedinDays && res.pauseLinkedinDays > 0) {
          const until = new Date(this.now().getTime() + res.pauseLinkedinDays * 86_400_000).toISOString();
          this.linkedinPausedUntil = until;
        }

        this.db.db
          .update(outreachTouchesTable)
          .set({
            status: res.status,
            body: res.noteUsed || touch.body,
            maxChars: res.maxChars,
            sentAt: res.status === 'sent' ? now : null,
            screenshotPath: res.screenshotPath,
            skipReason: res.status === 'skipped' ? res.reason ?? res.message : null,
            errorMessage:
              res.status === 'needs_human' || res.status === 'failed' ? res.message : null,
            updatedAt: now,
          })
          .where(eq(outreachTouchesTable.id, touch.id))
          .run();

        if (res.status === 'needs_human') {
          this.db.db
            .update(outreachSequencesTable)
            .set({ status: 'needs_human', stopReason: res.reason ?? res.message, updatedAt: now })
            .where(eq(outreachSequencesTable.id, seq.id))
            .run();
        } else {
          this.evaluateSequenceProgress(seq.id);
        }

        return res.message;
      } finally {
        const minSec = settings.outreachBrowserDelayMinSec;
        const maxSec = Math.max(minSec, settings.outreachBrowserDelayMaxSec);
        const delaySec = minSec + Math.floor(this.randomFn() * (maxSec - minSec + 1));
        this.browserLock.release(delaySec * 1000, this.now().getTime());
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db.db
        .update(outreachTouchesTable)
        .set({
          status: 'needs_human',
          errorMessage: msg,
          updatedAt: this.nowIso(),
        })
        .where(eq(outreachTouchesTable.id, touch.id))
        .run();

      this.logger?.error('outreach-sequence', 'Outreach touch execution failed', {
        touchId: touch.id,
        channel,
        error: msg,
      });
      return `Step failed and requires review: ${msg}`;
    }
  }

  /**
   * Evaluates whether initial touches (steps 1-3) are done, schedules AT MOST ONE follow-up
   * 4-5 days later on the unused channel, or marks the sequence completed.
   */
  private evaluateSequenceProgress(sequenceId: number): void {
    const seq = this.getSequence(sequenceId);
    if (!seq) return;
    if (['stopped', 'replied', 'completed'].includes(seq.status)) return;

    const initialTouches = seq.touches.filter((t) => !t.isFollowup);
    const followupTouches = seq.touches.filter((t) => t.isFollowup);
    const terminalStatuses: OutreachTouchStatus[] = ['sent', 'skipped', 'bounced', 'replied', 'cancelled'];

    const allInitialDone =
      initialTouches.length > 0 &&
      initialTouches.every((t) => terminalStatuses.includes(t.status));

    if (!allInitialDone) return;

    // If follow-up already exists, check if it's finished
    if (followupTouches.length > 0) {
      const allFollowupsDone = followupTouches.every((t) => terminalStatuses.includes(t.status));
      if (allFollowupsDone) {
        this.db.db
          .update(outreachSequencesTable)
          .set({ status: 'completed', updatedAt: this.nowIso() })
          .where(eq(outreachSequencesTable.id, seq.id))
          .run();
      }
      return;
    }

    // No follow-up scheduled yet -> determine whether to schedule the single follow-up
    const emailTouch = initialTouches.find((t) => t.channel === 'email');
    const linkedinTouch = initialTouches.find((t) => t.channel === 'linkedin');
    const waasTouch = initialTouches.find((t) => t.channel === 'waas');

    const anyInitialSent = [waasTouch, linkedinTouch, emailTouch].some((t) => t?.status === 'sent');
    if (!anyInitialSent) {
      // Nothing was ever sent -> complete without follow-up
      this.db.db
        .update(outreachSequencesTable)
        .set({
          status: 'completed',
          stopReason: 'All initial steps skipped',
          updatedAt: this.nowIso(),
        })
        .where(eq(outreachSequencesTable.id, seq.id))
        .run();
      return;
    }

    const chosenChannel = chooseFollowUpChannel({
      emailSent: emailTouch?.status === 'sent',
      emailAvailable: Boolean(seq.contact?.email),
      emailBounced: emailTouch?.status === 'bounced',
      linkedinSent: linkedinTouch?.status === 'sent',
      linkedinAvailable: Boolean(seq.contact?.linkedinUrl),
      linkedinAccepted: false,
    });

    if (!chosenChannel) {
      this.db.db
        .update(outreachSequencesTable)
        .set({
          status: 'completed',
          stopReason: 'No eligible follow-up channel available',
          updatedAt: this.nowIso(),
        })
        .where(eq(outreachSequencesTable.id, seq.id))
        .run();
      return;
    }

    const settings = this.settingsStore.getSettings();
    const sentTimestamps = initialTouches
      .filter((t) => t.sentAt)
      .map((t) => new Date(t.sentAt!).getTime());
    const lastTouchDate =
      sentTimestamps.length > 0 ? new Date(Math.max(...sentTimestamps)) : this.now();

    const scheduledDate = computeFollowUpScheduledAt({
      lastTouchAt: lastTouchDate,
      minDays: settings.followUpDelayDaysMin,
      maxDays: settings.followUpDelayDaysMax,
      workHoursEnabled: settings.applyWorkHoursEnabled,
      workHoursStart: settings.applyWorkHoursStart,
      workHoursEnd: settings.applyWorkHoursEnd,
      randomFn: this.randomFn,
    });

    const emailMeta = emailTouch?.metadata ?? {};
    const followupSubject =
      typeof emailMeta.followupSubject === 'string' && emailMeta.followupSubject
        ? emailMeta.followupSubject
        : `Re: ${seq.roleTitle} at ${seq.company}`;
    const rawFollowupBody =
      typeof emailMeta.followupBody === 'string' && emailMeta.followupBody
        ? emailMeta.followupBody
        : `Hi ${seq.contact?.founderName || 'team'}, following up briefly on my ${seq.roleTitle} application at ${seq.company}. Happy to chat or do a short trial task.`;

    const maxChars = chosenChannel === 'linkedin' ? (settings.linkedinPremium ? 300 : 200) : null;
    const body = maxChars ? truncateAtSentenceBoundary(rawFollowupBody, maxChars) : rawFollowupBody;

    const followupStatus: OutreachTouchStatus =
      seq.mode === 'assisted' || (chosenChannel === 'linkedin' && !settings.linkedinAutoSend)
        ? 'awaiting_approval'
        : 'planned';

    const now = this.nowIso();
    this.db.db
      .insert(outreachTouchesTable)
      .values({
        sequenceId: seq.id,
        stepOrder: 4,
        channel: chosenChannel,
        isFollowup: 1,
        status: followupStatus,
        subject: followupSubject,
        body,
        maxChars,
        scheduledAt: scheduledDate.toISOString(),
        sentAt: null,
        idempotencyKey: `seq-${seq.id}-step-4-followup`,
        metadataJson: JSON.stringify({ chosenFollowupChannel: chosenChannel }),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run();

    this.db.db
      .update(outreachSequencesTable)
      .set({
        followupChannel: chosenChannel,
        followupScheduledAt: scheduledDate.toISOString(),
        updatedAt: now,
      })
      .where(eq(outreachSequencesTable.id, seq.id))
      .run();
  }

  /**
   * Periodic engine tick: executes due planned touches in autonomous mode (respecting
   * kill switch, working hours, daily/weekly caps, and browser pacing).
   */
  async tick(): Promise<{ processed: number; messages: string[] }> {
    if (this.tickInFlight) {
      return { processed: 0, messages: ['Tick already in progress.'] };
    }
    this.tickInFlight = true;
    const messages: string[] = [];
    let processed = 0;

    try {
      const now = this.now();
      this.lastTickAt = now.toISOString();
      const settings = this.settingsStore.getSettings();

      // Kill switch immediately pauses all active sequences
      if (settings.applyKillSwitch) {
        const activeSeqs = this.db.db
          .select({ id: outreachSequencesTable.id })
          .from(outreachSequencesTable)
          .where(eq(outreachSequencesTable.status, 'active'))
          .all();
        if (activeSeqs.length > 0) {
          this.db.db
            .update(outreachSequencesTable)
            .set({ status: 'paused', stopReason: 'Global kill switch enabled', updatedAt: this.lastTickAt })
            .where(eq(outreachSequencesTable.status, 'active'))
            .run();
          this.engineState = 'paused';
          messages.push(`Paused ${activeSeqs.length} active sequence(s) due to kill switch.`);
        }
        return { processed: 0, messages };
      }

      // Check working hours window before sending autonomous touches
      if (settings.applyWorkHoursEnabled) {
        const shifted = shiftToWorkingHoursUtc(
          now,
          settings.applyWorkHoursStart,
          settings.applyWorkHoursEnd,
          true
        );
        if (shifted.getTime() > now.getTime()) {
          return { processed: 0, messages: ['Outside configured working hours.'] };
        }
      }

      const activeSeqRows = this.db.db
        .select()
        .from(outreachSequencesTable)
        .where(eq(outreachSequencesTable.status, 'active'))
        .all();

      for (const seqRow of activeSeqRows) {
        this.evaluateSequenceProgress(seqRow.id);
      }

      const dueTouches = this.db.db
        .select()
        .from(outreachTouchesTable)
        .where(
          and(
            eq(outreachTouchesTable.status, 'planned'),
            lte(outreachTouchesTable.scheduledAt, now.toISOString())
          )
        )
        .orderBy(outreachTouchesTable.scheduledAt, outreachTouchesTable.stepOrder)
        .all();

      for (const touch of dueTouches) {
        const seqRow = this.db.db
          .select()
          .from(outreachSequencesTable)
          .where(eq(outreachSequencesTable.id, touch.sequenceId))
          .get();
        if (!seqRow || seqRow.status !== 'active') continue;

        // Hard safety: never autonomously send LinkedIn if linkedinAutoSend is OFF
        if (touch.channel === 'linkedin' && !settings.linkedinAutoSend) {
          this.db.db
            .update(outreachTouchesTable)
            .set({ status: 'awaiting_approval', updatedAt: this.nowIso() })
            .where(eq(outreachTouchesTable.id, touch.id))
            .run();
          messages.push(`Moved LinkedIn touch #${touch.id} to awaiting_approval (linkedinAutoSend is OFF).`);
          continue;
        }

        const msg = await this.executeTouch(touch.id, { approvedByHuman: false });
        messages.push(msg);
        processed += 1;
      }

      return { processed, messages };
    } finally {
      this.tickInFlight = false;
    }
  }

  /**
   * Called by InboxTrackerService when a new inbound email is ingested.
   * Stops sequences immediately on founder reply, opt-out, or email bounce.
   */
  handleInboundEmailSignal(email: {
    fromEmail: string;
    fromDomain: string;
    subject: string;
    bodyText: string;
    inReplyTo?: string | null;
  }): { matchedSequenceIds: number[]; action: 'replied' | 'bounced' | 'opt_out' | 'none' } {
    const fromEmail = (email.fromEmail || '').trim().toLowerCase();
    const fromDomain = (email.fromDomain || '').trim().toLowerCase();
    const combinedText = `${email.subject || ''}\n${email.bodyText || ''}`;

    const isBounce = BOUNCE_SENDER_RE.test(fromEmail) && BOUNCE_TEXT_RE.test(combinedText);
    const isOptOut = OPTOUT_TEXT_RE.test(combinedText);

    const openSequences = this.db.db
      .select()
      .from(outreachSequencesTable)
      .where(inArray(outreachSequencesTable.status, ['active', 'paused', 'needs_human']))
      .all();

    if (openSequences.length === 0) {
      return { matchedSequenceIds: [], action: 'none' };
    }

    const matchedIds: number[] = [];
    const now = this.nowIso();

    for (const seqRow of openSequences) {
      const seq = this.hydrateSequence(seqRow);
      const contactEmail = seq.contact?.email?.trim().toLowerCase() || '';
      const contactDomain = contactEmail.includes('@') ? contactEmail.split('@')[1] ?? '' : '';
      let companyDomain = '';
      if (seq.contact?.companyUrl) {
        try {
          companyDomain = new URL(seq.contact.companyUrl).hostname.replace(/^www\./, '').toLowerCase();
        } catch {
          companyDomain = '';
        }
      }

      const matchedByMessageId = Boolean(
        email.inReplyTo &&
          seq.touches.some(
            (t) => t.externalMessageId && email.inReplyTo!.includes(t.externalMessageId)
          )
      );
      const matchedByEmail = Boolean(contactEmail && fromEmail === contactEmail);
      const matchedByDomain = Boolean(
        fromDomain &&
          !['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com'].includes(fromDomain) &&
          (fromDomain === contactDomain || (companyDomain && fromDomain.endsWith(companyDomain)))
      );
      const matchedByBounceAddress = Boolean(
        isBounce && contactEmail && combinedText.toLowerCase().includes(contactEmail)
      );

      if (!matchedByMessageId && !matchedByEmail && !matchedByDomain && !matchedByBounceAddress) {
        continue;
      }

      matchedIds.push(seq.id);

      if (isBounce) {
        // Mark email touch(es) bounced and cancel any planned email touches for this sequence
        this.db.db
          .update(outreachTouchesTable)
          .set({ status: 'bounced', errorMessage: 'Email bounced (delivery failure)', updatedAt: now })
          .where(
            and(
              eq(outreachTouchesTable.sequenceId, seq.id),
              eq(outreachTouchesTable.channel, 'email'),
              inArray(outreachTouchesTable.status, ['sent', 'planned', 'awaiting_approval'])
            )
          )
          .run();

        this.evaluateSequenceProgress(seq.id);
        this.logger?.warn('outreach-sequence', 'Outreach email bounce detected; stopped further email touches', {
          sequenceId: seq.id,
          company: seq.company,
        });
      } else if (isOptOut) {
        this.stopSingleSequence(seq.id, 'Recipient opted out via email');
        this.logger?.info('outreach-sequence', 'Outreach opt-out detected; stopped sequence', {
          sequenceId: seq.id,
          company: seq.company,
        });
      } else {
        // Founder replied! Stop everything immediately.
        const latestSent = seq.touches.filter((t) => t.status === 'sent').slice(-1)[0];
        if (latestSent) {
          this.db.db
            .update(outreachTouchesTable)
            .set({ status: 'replied', updatedAt: now })
            .where(eq(outreachTouchesTable.id, latestSent.id))
            .run();
        }
        this.stopSingleSequence(seq.id, `Reply received from ${fromEmail}`, 'replied');
        this.logger?.info('outreach-sequence', 'Founder reply detected; stopped outreach sequence', {
          sequenceId: seq.id,
          company: seq.company,
          fromEmail,
        });
      }
    }

    const action = matchedIds.length === 0 ? 'none' : isBounce ? 'bounced' : isOptOut ? 'opt_out' : 'replied';
    return { matchedSequenceIds: matchedIds, action };
  }
}
