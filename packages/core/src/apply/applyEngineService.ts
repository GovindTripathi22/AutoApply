import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { and, desc, eq } from 'drizzle-orm';
import type {
  AnswerBankCategory,
  ApplicationStatus,
  ApplicationTrackingRecord,
  ApplyAnsweredItem,
  ApplyEmailPreview,
  ApplyMethod,
  ApplyMode,
  ApplyPendingQuestion,
  ApplyQueueItemRecord,
  ApplyQueueStatus,
  ApplySourceKey,
  ApplyStepScreenshot,
  AutoApplyPreflightField,
  AutoApplyPreflightStatus,
  AutonomousApplyOutcome,
  AutonomousApplyResultItem,
  AutonomousApplyStatus,
  DailyCapUsage,
  DocumentVersionRecord,
  NormalizedJobRecord,
  ResumeTemplateId,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import {
  applicationEventsTable,
  applicationsTable,
  applyQueueTable,
  autopilotStateTable,
  documentVersionsTable,
  jobsTable,
} from '../db/schema';
import type { DiscoveryService } from '../discovery/discoveryService';
import type { DocumentGeneratorService } from '../documents';
import { createLlmProvider, resolveReadyLlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import type { ProjectVaultService } from '../vault/projectService';
import { ApplyPacer, SharedBrowserLock } from './applyPacer';
import {
  PreRunGateCache,
  type PreRunGateResult,
  type RunPreRunGateOptions,
} from './preRunGate';
import {
  classifyJobSourceKey,
  computeRandomDelayMs,
  countDailyPlatformApplies,
  getDailyCapUsageList,
  hasDuplicateCompanyRoleApplication,
  isWithinWorkingHours,
  normalizeCompanyRoleKey,
} from './safetyRails';
import { saveAnsweredQaToBank } from './screeningQa';
import { AtsFormStrategy } from './strategies/atsFormStrategy';
import { BoardEasyApplyStrategy } from './strategies/boardEasyApplyStrategy';
import { EmailApplyStrategy, defaultSendEmail } from './strategies/emailApplyStrategy';
import { FallbackBrowserStrategy } from './strategies/fallbackBrowserStrategy';
import {
  StrategyRouter,
  buildChain,
  buildStrategyContextForAttempt,
  resolveStrategyFromList,
  type StrategyId,
} from './strategyRouter';
import type { ApplyStrategy, EmailSendFn } from './types';
import type { ChromiumAvailability } from '@autoapply/connectors';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class ApplyEngineService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly projectVault: ProjectVaultService;
  private readonly discoveryService: DiscoveryService;
  private readonly documentGenerator: DocumentGeneratorService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly logger?: StructuredLogger;
  private readonly screenshotsDir: string;
  private readonly strategies: ApplyStrategy[];
  private readonly hasCustomStrategies: boolean;
  private readonly strategyRouter: StrategyRouter;
  private readonly delayFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => Date;
  private readonly sendEmailFn?: EmailSendFn;
  private readonly browserContextLifecycle?: {
    create: () => Promise<unknown>;
    close: (ctxToken: unknown) => Promise<void>;
  };
  private readonly isDomainInCooldownFn?: (url: string, now: Date) => boolean;
  private readonly browserLock: SharedBrowserLock;
  private readonly pacer: ApplyPacer;
  private readonly preRunGateCache: PreRunGateCache;
  private lastExcludeEmailOnlyJobs = false;
  private interruptedJobIdToSkipOnce: number | null = null;

  // Autonomous one-by-one Auto-Apply state (runs continuously until stopped or all eligible jobs are processed)
  private autonomousStopRequested = false;
  private autonomousPromise: Promise<void> | null = null;
  private autonomousState: AutonomousApplyStatus = {
    running: false,
    currentStep: 'idle',
    totalEligible: 0,
    processedCount: 0,
    appliedCount: 0,
    skippedCount: 0,
    needsAttentionCount: 0,
    failedCount: 0,
    currentJobId: null,
    currentJobTitle: null,
    currentCompany: null,
    currentAtsScore: null,
    remainingCount: 0,
    cooldownSecondsRemaining: null,
    lastMessage: 'Ready to auto-apply across all eligible jobs.',
    startedAt: null,
    updatedAt: null,
    recentResults: [],
  };

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    profileVault: ProfileVaultService;
    projectVault: ProjectVaultService;
    discoveryService: DiscoveryService;
    documentGenerator: DocumentGeneratorService;
    rateLimiter: AuditAndRateLimiter;
    screenshotsDir: string;
    logger?: StructuredLogger;
    strategies?: ApplyStrategy[];
    delayFn?: (ms: number) => Promise<void>;
    nowFn?: () => Date;
    sendEmailFn?: EmailSendFn;
    dataDir?: string;
    detectChromiumFn?: () => Promise<ChromiumAvailability>;
    browserContextLifecycle?: {
      create: () => Promise<unknown>;
      close: (ctxToken: unknown) => Promise<void>;
    };
    isDomainInCooldownFn?: (url: string, now: Date) => boolean;
    browserLock?: SharedBrowserLock;
    pacer?: ApplyPacer;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.projectVault = options.projectVault;
    this.discoveryService = options.discoveryService;
    this.documentGenerator = options.documentGenerator;
    this.rateLimiter = options.rateLimiter;
    this.screenshotsDir = options.screenshotsDir;
    this.logger = options.logger;
    this.delayFn = options.delayFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.nowFn = options.nowFn ?? (() => new Date());
    this.sendEmailFn = options.sendEmailFn;
    this.browserContextLifecycle = options.browserContextLifecycle;
    this.isDomainInCooldownFn = options.isDomainInCooldownFn;
    this.browserLock =
      options.browserLock ?? options.pacer?.getBrowserLock() ?? new SharedBrowserLock();
    this.pacer =
      options.pacer ??
      new ApplyPacer({
        db: this.db,
        rateLimiter: this.rateLimiter,
        browserLock: this.browserLock,
        nowFn: this.nowFn,
      });

    this.hasCustomStrategies = Boolean(options.strategies);
    this.strategies = options.strategies ?? [
      new EmailApplyStrategy(),
      new BoardEasyApplyStrategy(),
      new AtsFormStrategy(),
      new FallbackBrowserStrategy(),
    ];

    this.strategyRouter = new StrategyRouter({
      db: this.db,
      nowFn: this.nowFn,
    });

    this.preRunGateCache = new PreRunGateCache({
      settingsStore: this.settingsStore,
      getPreflightStatus: () => this.getPreflightStatus(),
      isEmailTransportConfigured: (s) => this.isEmailTransportConfigured(s),
      dataDir: options.dataDir ?? path.dirname(this.screenshotsDir),
      detectChromiumFn: options.detectChromiumFn,
      nowFn: this.nowFn,
    });

    this.resumeInterruptedOnStartup();
  }

  getPacer(): ApplyPacer {
    return this.pacer;
  }

  getBrowserLock(): SharedBrowserLock {
    return this.browserLock;
  }

  async runPreRunGate(options?: RunPreRunGateOptions): Promise<PreRunGateResult> {
    return this.preRunGateCache.run(options);
  }

  invalidatePreRunGateCache(): void {
    this.preRunGateCache.invalidate();
  }

  getLastExcludeEmailOnlyJobs(): boolean {
    return this.lastExcludeEmailOnlyJobs;
  }

  /**
   * AA-004: Persist the resumable run cursor to autopilot_state (row id=1).
   */
  private persistRunCursor(cursor: {
    runId?: string | null;
    lastAttemptedJobId: number | null;
    lastAttemptStartedAt: string | null;
  }): void {
    const nowIso = this.nowFn().toISOString();
    const existing = this.db
      .select()
      .from(autopilotStateTable)
      .where(eq(autopilotStateTable.id, 1))
      .get();

    if (existing) {
      this.db
        .update(autopilotStateTable)
        .set({
          lastAttemptedJobId: cursor.lastAttemptedJobId,
          lastAttemptStartedAt: cursor.lastAttemptStartedAt,
          ...(cursor.runId !== undefined ? { runId: cursor.runId } : {}),
          updatedAt: nowIso,
        })
        .where(eq(autopilotStateTable.id, 1))
        .run();
    } else {
      this.db
        .insert(autopilotStateTable)
        .values({
          id: 1,
          status: 'idle',
          lastAttemptedJobId: cursor.lastAttemptedJobId,
          lastAttemptStartedAt: cursor.lastAttemptStartedAt,
          runId: cursor.runId ?? null,
          updatedAt: nowIso,
        })
        .run();
    }
  }

  getPersistedRunCursor(): {
    lastAttemptedJobId: number | null;
    lastAttemptStartedAt: string | null;
    runId: string | null;
  } {
    const row = this.db
      .select()
      .from(autopilotStateTable)
      .where(eq(autopilotStateTable.id, 1))
      .get();
    return {
      lastAttemptedJobId: row?.lastAttemptedJobId ?? null,
      lastAttemptStartedAt: row?.lastAttemptStartedAt ?? null,
      runId: row?.runId ?? null,
    };
  }

  /**
   * AA-004: If the persisted cursor points to a job still marked 'running' in apply_queue,
   * mark it failed with reason 'interrupted' and skip it once on the next run.
   */
  private recoverCursorInterruptedJob(): number | null {
    const cursor = this.getPersistedRunCursor();
    if (!cursor.lastAttemptedJobId) return null;

    const runningRows = this.db
      .select()
      .from(applyQueueTable)
      .where(
        and(
          eq(applyQueueTable.jobId, cursor.lastAttemptedJobId),
          eq(applyQueueTable.status, 'running')
        )
      )
      .all();

    if (runningRows.length === 0) return null;

    const nowIso = this.nowFn().toISOString();
    for (const row of runningRows) {
      this.db
        .update(applyQueueTable)
        .set({
          status: 'failed',
          lastError: 'interrupted',
          updatedAt: nowIso,
          completedAt: nowIso,
        })
        .where(eq(applyQueueTable.id, row.id))
        .run();
    }

    this.interruptedJobIdToSkipOnce = cursor.lastAttemptedJobId;
    this.persistRunCursor({
      lastAttemptedJobId: null,
      lastAttemptStartedAt: null,
    });
    return cursor.lastAttemptedJobId;
  }

  /**
   * Recover any items left in 'running' state after a crash or app restart.
   */
  resumeInterruptedOnStartup(): number {
    let recovered = 0;
    const cursorInterrupted = this.recoverCursorInterruptedJob();
    if (cursorInterrupted !== null) {
      recovered += 1;
    }

    const nowIso = this.nowFn().toISOString();
    const stale = this.db
      .select()
      .from(applyQueueTable)
      .where(eq(applyQueueTable.status, 'running'))
      .all();

    for (const row of stale) {
      this.db
        .update(applyQueueTable)
        .set({
          status: 'queued',
          nextRunAt: nowIso,
          updatedAt: nowIso,
          lastError: 'Resumed after previous worker shutdown.',
        })
        .where(eq(applyQueueTable.id, row.id))
        .run();
      recovered += 1;
    }
    return recovered;
  }

  async waitForAutonomousCompletion(): Promise<void> {
    if (this.autonomousPromise) {
      await this.autonomousPromise;
    }
  }

  private mapQueueRow(row: typeof applyQueueTable.$inferSelect): ApplyQueueItemRecord {
    const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, row.jobId)).get();
    const doc = row.documentVersionId
      ? this.db
          .select()
          .from(documentVersionsTable)
          .where(eq(documentVersionsTable.id, row.documentVersionId))
          .get()
      : undefined;

    return {
      id: row.id,
      jobId: row.jobId,
      documentVersionId: row.documentVersionId ?? null,
      sourceKey: row.sourceKey as ApplySourceKey,
      mode: row.mode as ApplyMode,
      status: row.status as ApplyQueueStatus,
      dryRun: Boolean(row.dryRun),
      priority: row.priority,
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      nextRunAt: row.nextRunAt,
      lastError: row.lastError ?? null,
      humanPrompt: row.humanPrompt ?? null,
      pendingQuestion: safeJsonParse<ApplyPendingQuestion | null>(row.pendingQuestionJson, null),
      answeredQuestions: safeJsonParse<ApplyAnsweredItem[]>(row.answeredQuestionsJson, []),
      filledFields: safeJsonParse<Record<string, string>>(row.filledFieldsJson, {}),
      screenshots: safeJsonParse<ApplyStepScreenshot[]>(row.screenshotsJson, []),
      emailPreview: safeJsonParse<ApplyEmailPreview | null>(row.emailPreviewJson, null),
      strategyUsed: row.strategyUsed ?? null,
      companyRoleKey: row.companyRoleKey,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      completedAt: row.completedAt ?? null,
      jobTitle: job?.title ?? `Job #${row.jobId}`,
      jobCompany: job?.company ?? 'Unknown',
      jobLocation: job?.location ?? '',
      applyUrl: job?.applyUrl ?? job?.url ?? '',
      applyMethod: (job?.applyMethod ?? 'unknown') as ApplyMethod,
      applyEmail: job?.applyEmail ?? '',
      versionNumber: doc?.versionNumber ?? null,
      atsScore: doc?.atsScore ?? null,
    };
  }

  private getJobRecord(jobId: number): NormalizedJobRecord {
    const list = this.discoveryService.listJobs({ includeClosed: true, limit: 1000 });
    const found = list.find((j) => j.id === jobId);
    if (!found) {
      throw new Error(`Job #${jobId} not found.`);
    }
    return found;
  }

  private getJobExternalId(jobId: number): string | null {
    return (
      this.db
        .select({ externalId: jobsTable.externalId })
        .from(jobsTable)
        .where(eq(jobsTable.id, jobId))
        .get()?.externalId ?? null
    );
  }

  private resolveDocumentVersion(jobId: number, explicitVersionId?: number): DocumentVersionRecord {
    const versions = this.documentGenerator.listForJob(jobId);
    if (versions.length === 0) {
      throw new Error(
        `Job #${jobId} has no generated resume/cover letter yet. Generate tailored documents first.`
      );
    }
    if (explicitVersionId !== undefined) {
      const match = versions.find((v) => v.id === explicitVersionId);
      if (!match) throw new Error(`Document version #${explicitVersionId} not found for job #${jobId}.`);
      return match;
    }
    return versions.find((v) => v.approved) ?? versions[0];
  }

  listQueue(options?: { status?: string; limit?: number }): {
    items: ApplyQueueItemRecord[];
    dailyCaps: DailyCapUsage[];
    killSwitch: boolean;
    dryRun: boolean;
    withinWorkingHours: boolean;
  } {
    const settings = this.settingsStore.getSettings();
    const now = this.nowFn();
    const allRows = this.db
      .select()
      .from(applyQueueTable)
      .orderBy(desc(applyQueueTable.id))
      .all();

    const filtered = options?.status && options.status !== 'all'
      ? allRows.filter((r) => r.status === options.status)
      : allRows;

    return {
      items: filtered.slice(0, options?.limit ?? 150).map((r) => this.mapQueueRow(r)),
      dailyCaps: getDailyCapUsageList(this.db, settings, now),
      killSwitch: settings.applyKillSwitch,
      dryRun: settings.applyDryRun,
      withinWorkingHours: isWithinWorkingHours(now, settings),
    };
  }

  enqueue(input: {
    jobId: number;
    documentVersionId?: number;
    mode?: ApplyMode;
    dryRun?: boolean;
    priority?: number;
  }): ApplyQueueItemRecord {
    const settings = this.settingsStore.getSettings();
    if (settings.applyKillSwitch) {
      throw new Error('Global Kill Switch is active. Disable the Kill Switch before queuing applications.');
    }

    const job = this.getJobRecord(input.jobId);
    if (this.isJobClosedOrExpired(job, this.nowFn())) {
      throw new Error(`Cannot queue closed or expired job "${job.title}" at ${job.company}.`);
    }

    const docs = this.resolveDocumentVersion(input.jobId, input.documentVersionId);
    const sourceKey = classifyJobSourceKey(job);
    const mode = input.mode ?? settings.applyModeBySource[sourceKey] ?? 'review_first';
    const dryRun = input.dryRun ?? settings.applyDryRun;
    const jobExternalId = this.getJobExternalId(job.id);
    const companyRoleKey = normalizeCompanyRoleKey(job.company, job.title, {
      location: job.location,
      externalId: jobExternalId,
      applyUrl: job.applyUrl || job.canonicalUrl,
    });

    if (!dryRun) {
      const dup = hasDuplicateCompanyRoleApplication(this.db, companyRoleKey, undefined, {
        company: job.company,
        title: job.title,
        location: job.location,
        externalId: jobExternalId,
        applyUrl: job.applyUrl || job.canonicalUrl,
        allowSimilarRoles: settings.allowSimilarRoles,
        now: this.nowFn(),
      });
      if (dup.softWarning) {
        this.logger?.warn('apply', dup.softWarning, {
          jobId: job.id,
          similarity: dup.similarRoleSimilarity,
        });
      }
      if (dup.duplicate) {
        throw new Error(dup.reason ?? 'Duplicate company+role application blocked.');
      }
      const existingQueued = this.db
        .select()
        .from(applyQueueTable)
        .all()
        .find((r) => r.companyRoleKey === companyRoleKey && r.status === 'queued' && r.dryRun === 0);
      if (existingQueued) {
        return this.mapQueueRow(existingQueued);
      }
    }

    const nowIso = this.nowFn().toISOString();
    const inserted = this.db
      .insert(applyQueueTable)
      .values({
        jobId: job.id,
        documentVersionId: docs.id,
        sourceKey,
        mode,
        status: 'queued',
        dryRun: dryRun ? 1 : 0,
        priority: input.priority ?? 50,
        attemptCount: 0,
        maxAttempts: 3,
        nextRunAt: nowIso,
        companyRoleKey,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning()
      .get();

    this.logger?.info('apply', `Enqueued application for ${job.company} — ${job.title}`, {
      queueItemId: inserted.id,
      sourceKey,
      mode,
      dryRun,
    });

    return this.mapQueueRow(inserted);
  }

  setKillSwitch(active: boolean): { killSwitch: boolean; pausedCount: number } {
    this.settingsStore.updateSettings({ applyKillSwitch: active });
    let pausedCount = 0;

    if (active) {
      const nowIso = this.nowFn().toISOString();
      const runningRows = this.db
        .select()
        .from(applyQueueTable)
        .where(eq(applyQueueTable.status, 'running'))
        .all();

      for (const row of runningRows) {
        this.db
          .update(applyQueueTable)
          .set({
            status: 'cancelled',
            lastError: 'Aborted by Global Kill Switch.',
            updatedAt: nowIso,
            completedAt: nowIso,
          })
          .where(eq(applyQueueTable.id, row.id))
          .run();
        pausedCount++;
      }

      this.logger?.warn('apply', 'Global Kill Switch activated', { abortedRunning: pausedCount });
      this.rateLimiter.recordAudit({
        actionType: 'apply_human_intervention',
        target: 'global_kill_switch',
        status: 'succeeded',
        details: { active: true, abortedRunning: pausedCount },
      });
    } else {
      this.logger?.info('apply', 'Global Kill Switch released');
    }

    return { killSwitch: active, pausedCount };
  }

  cancel(queueItemId: number): ApplyQueueItemRecord {
    const row = this.db
      .select()
      .from(applyQueueTable)
      .where(eq(applyQueueTable.id, queueItemId))
      .get();
    if (!row) throw new Error(`Queue item #${queueItemId} not found.`);

    const nowIso = this.nowFn().toISOString();
    const updated = this.db
      .update(applyQueueTable)
      .set({
        status: 'cancelled',
        updatedAt: nowIso,
        completedAt: nowIso,
      })
      .where(eq(applyQueueTable.id, queueItemId))
      .returning()
      .get();

    return this.mapQueueRow(updated);
  }

  retry(queueItemId: number): ApplyQueueItemRecord {
    const row = this.db
      .select()
      .from(applyQueueTable)
      .where(eq(applyQueueTable.id, queueItemId))
      .get();
    if (!row) throw new Error(`Queue item #${queueItemId} not found.`);

    const nowIso = this.nowFn().toISOString();
    const updated = this.db
      .update(applyQueueTable)
      .set({
        status: 'queued',
        nextRunAt: nowIso,
        lastError: null,
        humanPrompt: null,
        pendingQuestionJson: null,
        updatedAt: nowIso,
        completedAt: null,
      })
      .where(eq(applyQueueTable.id, queueItemId))
      .returning()
      .get();

    return this.mapQueueRow(updated);
  }

  async processNext(options?: {
    queueItemId?: number;
    bypassWorkingHours?: boolean;
    ignoreDelay?: boolean;
  }): Promise<{
    processed: boolean;
    item: ApplyQueueItemRecord | null;
    blockedReason?: string;
  }> {
    const settings = this.settingsStore.getSettings();
    const now = this.nowFn();
    const nowIso = now.toISOString();

    if (settings.applyKillSwitch) {
      return {
        processed: false,
        item: null,
        blockedReason: 'Global Kill Switch is active.',
      };
    }

    if (!options?.bypassWorkingHours && !isWithinWorkingHours(now, settings)) {
      return {
        processed: false,
        item: null,
        blockedReason: `Outside working hours window (${settings.applyWorkHoursStart}:00–${settings.applyWorkHoursEnd}:00).`,
      };
    }

    const candidates = this.db
      .select()
      .from(applyQueueTable)
      .where(eq(applyQueueTable.status, 'queued'))
      .all()
      .filter((r) => (options?.queueItemId ? r.id === options.queueItemId : r.nextRunAt <= nowIso))
      .sort((a, b) => b.priority - a.priority || a.id - b.id);

    const row = candidates[0];
    if (!row) {
      return { processed: false, item: null };
    }

    const dryRun = Boolean(row.dryRun);
    const sourceKey = row.sourceKey as ApplySourceKey;

    // Duplicate company+role check
    if (!dryRun) {
      const candidateJob = this.getJobRecord(row.jobId);
      const candidateExternalId = this.getJobExternalId(row.jobId);
      const dup = hasDuplicateCompanyRoleApplication(this.db, row.companyRoleKey, row.id, {
        company: candidateJob.company,
        title: candidateJob.title,
        location: candidateJob.location,
        externalId: candidateExternalId,
        applyUrl: candidateJob.applyUrl || candidateJob.canonicalUrl,
        allowSimilarRoles: settings.allowSimilarRoles,
        now,
      });
      if (dup.softWarning) {
        this.logger?.warn('apply', dup.softWarning, {
          queueItemId: row.id,
          jobId: candidateJob.id,
          similarity: dup.similarRoleSimilarity,
        });
      }
      if (dup.duplicate) {
        const failed = this.db
          .update(applyQueueTable)
          .set({
            status: 'cancelled',
            lastError: dup.reason ?? 'Duplicate application blocked.',
            updatedAt: nowIso,
            completedAt: nowIso,
          })
          .where(eq(applyQueueTable.id, row.id))
          .returning()
          .get();
        return { processed: true, item: this.mapQueueRow(failed), blockedReason: dup.reason };
      }

      // Daily platform cap check
      const dailyCounts = countDailyPlatformApplies(this.db, now);
      const usedToday = dailyCounts.get(sourceKey) ?? 0;
      const cap = settings.applyDailyCaps[sourceKey] ?? 20;
      if (usedToday >= cap) {
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        tomorrow.setHours(settings.applyWorkHoursStart, 0, 0, 0);
        const paused = this.db
          .update(applyQueueTable)
          .set({
            nextRunAt: tomorrow.toISOString(),
            lastError: `Daily cap (${usedToday}/${cap}) reached for ${sourceKey}; rescheduled for tomorrow.`,
            updatedAt: nowIso,
          })
          .where(eq(applyQueueTable.id, row.id))
          .returning()
          .get();
        return {
          processed: false,
          item: this.mapQueueRow(paused),
          blockedReason: paused.lastError ?? undefined,
        };
      }

      // AA-006: Per-domain token-bucket pacer & shared browser lock check.
      // Budget exhaustion or busy browser requeues cleanly without failing or burning attemptCount.
      const candidateUrl = (candidateJob.applyUrl || candidateJob.canonicalUrl || '').trim();
      const isEmailTarget =
        candidateJob.applyMethod === 'email' ||
        /^mailto:/i.test(candidateUrl) ||
        (!candidateUrl && Boolean(candidateJob.applyEmail));
      const pacerTarget = isEmailTarget ? 'email' : candidateUrl || sourceKey;
      const pacerDecision = this.pacer.consume(pacerTarget, now, {
        isBrowserAction: !isEmailTarget,
        ignoreMinGap: Boolean(options?.ignoreDelay),
      });
      if (!pacerDecision.allowed) {
        const retryAt = new Date(
          now.getTime() + Math.max(1000, pacerDecision.retryAfterMs)
        ).toISOString();
        const requeued = this.db
          .update(applyQueueTable)
          .set({
            status: 'queued',
            nextRunAt: retryAt,
            lastError: `rate_limit: ${pacerDecision.message}`,
            updatedAt: nowIso,
          })
          .where(eq(applyQueueTable.id, row.id))
          .returning()
          .get();
        this.logger?.info('apply', `Requeued item #${row.id} by domain pacer: ${pacerDecision.message}`, {
          queueItemId: row.id,
          domain: pacerDecision.domain,
          reason: pacerDecision.reason,
          retryAfterMs: pacerDecision.retryAfterMs,
        });
        return {
          processed: false,
          item: this.mapQueueRow(requeued),
          blockedReason: pacerDecision.message,
        };
      }
    }

    // Atomically claim queued item so concurrent workers cannot submit the same job twice
    const attemptCount = row.attemptCount + 1;
    const claimResult = this.db
      .update(applyQueueTable)
      .set({
        status: 'running',
        attemptCount,
        updatedAt: nowIso,
      })
      .where(and(eq(applyQueueTable.id, row.id), eq(applyQueueTable.status, 'queued')))
      .run();

    if (claimResult.changes !== 1) {
      return {
        processed: false,
        item: null,
        blockedReason: 'Queue item was already claimed by another worker.',
      };
    }

    const job = this.getJobRecord(row.jobId);
    const docs = this.resolveDocumentVersion(row.jobId, row.documentVersionId ?? undefined);
    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();

    // Freshness check before applying
    const freshness = await this.discoveryService.checkJobFreshness(job.id);
    if (freshness.closed || freshness.status === 'closed') {
      const closedRow = this.db
        .update(applyQueueTable)
        .set({
          status: 'cancelled',
          lastError: `Pre-apply freshness check detected closed posting: ${freshness.message}`,
          updatedAt: this.nowFn().toISOString(),
          completedAt: this.nowFn().toISOString(),
        })
        .where(eq(applyQueueTable.id, row.id))
        .returning()
        .get();
      this.logger?.warn('apply', `Skipped closed job #${job.id}`, { message: freshness.message });
      return { processed: true, item: this.mapQueueRow(closedRow) };
    }

    const mailConfigured = this.isEmailTransportConfigured(settings);
    const hasWebApplyUrl =
      this.isValidExternalApplyUrl(job.applyUrl) && !/^mailto:/i.test(job.applyUrl.trim());
    const preferredStrategies =
      !mailConfigured && hasWebApplyUrl
        ? this.strategies.filter((s) => s.id !== 'email_apply')
        : this.strategies;

    // AA-003: Build ordered strategy chain with fallback instead of single-strategy first-error exit
    const executionPlan: Array<{ label: string; strategy: ApplyStrategy }> = [];
    if (this.hasCustomStrategies) {
      const matched = preferredStrategies.filter((s) => s.canHandle(job, sourceKey));
      const ordered = matched.length > 0 ? matched : preferredStrategies.slice(-1);
      for (const strat of ordered) {
        if (!executionPlan.some((e) => e.strategy === strat)) {
          executionPlan.push({ label: strat.id, strategy: strat });
        }
      }
    } else {
      const chainIds = buildChain(job, { sourceKey, mailConfigured });
      const usedInstances = new Set<ApplyStrategy>();
      for (const sid of chainIds) {
        let resolved = resolveStrategyFromList(sid, preferredStrategies, job, sourceKey);
        if (resolved && usedInstances.has(resolved) && sid === 'external_form') {
          resolved =
            preferredStrategies.find(
              (s) => s.id === 'fallback_assisted' && !usedInstances.has(s)
            ) ?? null;
        }
        if (resolved && !usedInstances.has(resolved)) {
          usedInstances.add(resolved);
          executionPlan.push({ label: sid, strategy: resolved });
        }
      }
      if (executionPlan.length === 0) {
        const fallback =
          preferredStrategies.find((s) => s.canHandle(job, sourceKey)) ??
          preferredStrategies[preferredStrategies.length - 1] ??
          this.strategies[this.strategies.length - 1];
        if (fallback) {
          executionPlan.push({ label: fallback.id, strategy: fallback });
        }
      }
    }

    const strategyByLabel = new Map<string, ApplyStrategy>(
      executionPlan.map((entry) => [entry.label, entry.strategy])
    );
    const primaryStrategy = executionPlan[0]?.strategy ?? this.strategies[this.strategies.length - 1];

    const previousFilled = safeJsonParse<Record<string, string>>(row.filledFieldsJson, {});
    const humanAnswers: Record<string, string> = {};
    for (const [k, v] of Object.entries(previousFilled)) {
      if (k.startsWith('__human_answer__:')) {
        humanAnswers[k.slice('__human_answer__:'.length)] = v;
      }
    }
    const approvedFinalSubmit = previousFilled.__approved_final_submit__ === 'true';

    const readyLlm = await resolveReadyLlmProvider(this.settingsStore, {
      logger: this.logger,
    });

    try {
      const baseStrategyCtx = {
        queueItemId: row.id,
        job,
        sourceKey,
        mode: row.mode as ApplyMode,
        dryRun,
        docs,
        profile,
        skills,
        projects,
        humanAnswers,
        approvedFinalSubmit,
        screenshotsDir: this.screenshotsDir,
        deps: {
          db: this.db,
          settingsStore: this.settingsStore,
          profileVault: this.profileVault,
          rateLimiter: this.rateLimiter,
          llmProviderFactory: () =>
            readyLlm ??
            createLlmProvider(this.settingsStore.getSettings().activeProvider, this.settingsStore, {
              logger: this.logger,
            }),
          logger: this.logger,
          screenshotsDir: this.screenshotsDir,
          sendEmailFn: this.sendEmailFn,
        },
      };

      const isPureEmailChain =
        primaryStrategy.id === 'email_apply' && executionPlan.length === 1;

      const runRoutedChain = async () => {
        let lockAcquired = false;
        if (!dryRun && !isPureEmailChain) {
          const acquired = this.browserLock.tryAcquire('apply', this.nowFn().getTime(), {
            bypassCooldown: Boolean(options?.ignoreDelay),
          });
          if (!acquired.acquired) {
            throw new Error(
              `Shared browser lock busy (${acquired.currentOwner ?? acquired.reason ?? 'cooldown'})`
            );
          }
          lockAcquired = true;
        }
        try {
          const routed = await this.strategyRouter.execute({
            job,
            queueItemId: row.id,
            sourceKey,
            mailConfigured,
            dryRun,
            chainOverride: executionPlan.map((e) => e.label as StrategyId),
            createContextFn: this.browserContextLifecycle?.create,
            closeContextFn: this.browserContextLifecycle?.close,
            executeStrategy: async (strategyLabel) => {
              const strat = strategyByLabel.get(String(strategyLabel)) ?? primaryStrategy;
              return strat.apply(buildStrategyContextForAttempt(baseStrategyCtx));
            },
          });
          return routed.finalRawResult;
        } finally {
          if (lockAcquired) {
            this.browserLock.release(0, this.nowFn().getTime());
          }
        }
      };

      // Route through rate limiter & audit log unless it's pure email strategy (which audits send_email directly)
      const outcome =
        primaryStrategy.id === 'email_apply' && executionPlan.length === 1
          ? await runRoutedChain()
          : await this.rateLimiter.guardExternalAction(
              {
                actionType: 'apply',
                target: `${sourceKey}:${job.company}:${job.title}`,
                limits: {
                  maxPerMinute: settings.maxExternalActionsPerMinute,
                  maxPerDay: settings.maxExternalActionsPerDay,
                },
                now,
              },
              runRoutedChain
            );

      const finishedAt = this.nowFn().toISOString();
      const mergedFilled = {
        ...previousFilled,
        ...outcome.filledFields,
      };
      const existingScreenshots = safeJsonParse<ApplyStepScreenshot[]>(row.screenshotsJson, []);
      const allScreenshots =
        outcome.screenshots.length > 0 ? outcome.screenshots : existingScreenshots;

      if (outcome.status === 'success') {
        const finalStatus: ApplyQueueStatus = dryRun ? 'dry_run' : 'succeeded';
        const updated = this.db
          .update(applyQueueTable)
          .set({
            status: finalStatus,
            strategyUsed: outcome.strategyId,
            lastError: null,
            humanPrompt: dryRun ? outcome.message : null,
            pendingQuestionJson: null,
            answeredQuestionsJson: JSON.stringify(outcome.answeredQuestions),
            filledFieldsJson: JSON.stringify(mergedFilled),
            screenshotsJson: JSON.stringify(allScreenshots),
            emailPreviewJson: outcome.emailPreview ? JSON.stringify(outcome.emailPreview) : null,
            updatedAt: finishedAt,
            completedAt: finishedAt,
          })
          .where(eq(applyQueueTable.id, row.id))
          .returning()
          .get();

        if (!dryRun) {
          this.markApplicationSubmitted(job.id, docs, finishedAt);
        }

        this.logger?.info('apply', outcome.message, {
          queueItemId: row.id,
          strategy: outcome.strategyId,
          status: finalStatus,
        });

        return { processed: true, item: this.mapQueueRow(updated) };
      }

      if (outcome.status === 'needs_human') {
        const nextStatus: ApplyQueueStatus = outcome.requiresFinalReview
          ? 'review_pending'
          : 'needs_human';
        const updated = this.db
          .update(applyQueueTable)
          .set({
            status: nextStatus,
            strategyUsed: outcome.strategyId,
            humanPrompt: outcome.humanPrompt ?? outcome.message,
            pendingQuestionJson: outcome.pendingQuestion
              ? JSON.stringify(outcome.pendingQuestion)
              : null,
            answeredQuestionsJson: JSON.stringify(outcome.answeredQuestions),
            filledFieldsJson: JSON.stringify(mergedFilled),
            screenshotsJson: JSON.stringify(allScreenshots),
            emailPreviewJson: outcome.emailPreview ? JSON.stringify(outcome.emailPreview) : null,
            lastError: outcome.challengeDetected ? outcome.message : null,
            updatedAt: finishedAt,
          })
          .where(eq(applyQueueTable.id, row.id))
          .returning()
          .get();

        this.rateLimiter.recordAudit({
          actionType: 'apply_human_intervention',
          target: `${job.company} — ${job.title}`,
          status: 'allowed',
          details: {
            reason: outcome.challengeDetected ?? outcome.pendingQuestion?.question ?? outcome.message,
          },
        });

        this.logger?.warn('apply', outcome.message, {
          queueItemId: row.id,
          nextStatus,
          challengeDetected: outcome.challengeDetected,
        });

        return { processed: true, item: this.mapQueueRow(updated) };
      }

      // Failed strategy return
      return this.handleFailure(row.id, attemptCount, row.maxAttempts, outcome.message, allScreenshots);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return this.handleFailure(row.id, attemptCount, row.maxAttempts, msg);
    }
  }

  private handleFailure(
    queueItemId: number,
    attemptCount: number,
    maxAttempts: number,
    message: string,
    screenshots?: ApplyStepScreenshot[]
  ): { processed: boolean; item: ApplyQueueItemRecord } {
    const now = this.nowFn();
    const isNonRetryable =
      /rate limit|duplicate|chromium not found|executable doesn't exist|not configured|must be configured|outside workspace/i.test(
        message
      );
    const canRetry = attemptCount < maxAttempts && !isNonRetryable;
    const backoffMs = Math.min(300_000, attemptCount * 30_000);
    const nextRunAt = new Date(now.getTime() + backoffMs).toISOString();

    const updated = this.db
      .update(applyQueueTable)
      .set({
        status: canRetry ? 'queued' : 'failed',
        nextRunAt,
        lastError: message,
        ...(screenshots ? { screenshotsJson: JSON.stringify(screenshots) } : {}),
        updatedAt: now.toISOString(),
        ...(canRetry ? {} : { completedAt: now.toISOString() }),
      })
      .where(eq(applyQueueTable.id, queueItemId))
      .returning()
      .get();

    this.logger?.error('apply', `Apply attempt #${attemptCount} failed: ${message}`, {
      queueItemId,
      canRetry,
      isNonRetryable,
      nextRunAt,
    });

    return { processed: true, item: this.mapQueueRow(updated) };
  }

  private markApplicationSubmitted(
    jobId: number,
    docs: DocumentVersionRecord,
    submittedAt: string
  ): void {
    this.db
      .update(jobsTable)
      .set({ status: 'applied' })
      .where(eq(jobsTable.id, jobId))
      .run();

    const existing = this.db
      .select()
      .from(applicationsTable)
      .where(eq(applicationsTable.jobId, jobId))
      .get();

    let applicationId: number;
    if (existing) {
      this.db
        .update(applicationsTable)
        .set({
          status: 'submitted',
          tailoredResumePath: docs.resumePdfPath,
          tailoredCoverLetter: docs.coverLetterText,
          submittedAt,
          updatedAt: submittedAt,
        })
        .where(eq(applicationsTable.id, existing.id))
        .run();
      applicationId = existing.id;
    } else {
      const insertedApp = this.db
        .insert(applicationsTable)
        .values({
          jobId,
          status: 'submitted',
          tailoredResumePath: docs.resumePdfPath,
          tailoredCoverLetter: docs.coverLetterText,
          submittedAt,
          updatedAt: submittedAt,
        })
        .returning()
        .get();
      applicationId = insertedApp.id;
    }

    const jobRow = this.db.select().from(jobsTable).where(eq(jobsTable.id, jobId)).get();
    this.db
      .insert(applicationEventsTable)
      .values({
        applicationId,
        jobId,
        type: 'applied',
        title: `Application submitted${jobRow ? ` to ${jobRow.company}` : ''}`,
        description: jobRow
          ? `Submitted ${jobRow.title} via ${jobRow.source} (${jobRow.applyMethod}).`
          : `Application submitted at ${submittedAt}.`,
        fromStatus: existing?.status ?? null,
        toStatus: 'submitted',
        metadataJson: JSON.stringify({ documentVersionId: docs.id, atsScore: docs.atsScore }),
        createdAt: submittedAt,
      })
      .run();
  }

  async runQueue(options?: {
    maxItems?: number;
    bypassWorkingHours?: boolean;
    ignoreDelay?: boolean;
  }): Promise<{
    processedCount: number;
    results: ApplyQueueItemRecord[];
    stoppedReason?: string;
  }> {
    const settings = this.settingsStore.getSettings();
    const maxItems = options?.maxItems ?? 10;
    const results: ApplyQueueItemRecord[] = [];
    let stoppedReason: string | undefined;

    for (let i = 0; i < maxItems; i++) {
      if (this.settingsStore.getSettings().applyKillSwitch) {
        stoppedReason = 'Global Kill Switch activated.';
        break;
      }

      if (i > 0 && !options?.ignoreDelay) {
        const delayMs = computeRandomDelayMs(
          settings.applyMinDelaySec,
          settings.applyMaxDelaySec
        );
        if (delayMs > 0) {
          await this.delayFn(delayMs);
        }
      }

      const step = await this.processNext({
        bypassWorkingHours: options?.bypassWorkingHours,
        ignoreDelay: options?.ignoreDelay,
      });
      if (step.blockedReason) {
        stoppedReason = step.blockedReason;
        if (step.item) results.push(step.item);
        break;
      }
      if (!step.processed || !step.item) {
        break;
      }
      results.push(step.item);

      // Stop automated batch if an anti-bot challenge triggered human intervention
      if (step.item.lastError && /CAPTCHA|OTP|Cloudflare|Login challenge/i.test(step.item.lastError)) {
        stoppedReason = step.item.lastError;
        break;
      }
    }

    return {
      processedCount: results.length,
      results,
      stoppedReason,
    };
  }

  async submitHumanResponse(input: {
    queueItemId: number;
    answer?: string;
    confirmSubmitted?: boolean;
    approveAutoSubmit?: boolean;
    saveToAnswerBank?: boolean;
    category?: AnswerBankCategory;
  }): Promise<ApplyQueueItemRecord> {
    const row = this.db
      .select()
      .from(applyQueueTable)
      .where(eq(applyQueueTable.id, input.queueItemId))
      .get();
    if (!row) throw new Error(`Queue item #${input.queueItemId} not found.`);

    const nowIso = this.nowFn().toISOString();
    const pendingQ = safeJsonParse<ApplyPendingQuestion | null>(row.pendingQuestionJson, null);
    const filled = safeJsonParse<Record<string, string>>(row.filledFieldsJson, {});

    if (input.confirmSubmitted) {
      const docs = this.resolveDocumentVersion(row.jobId, row.documentVersionId ?? undefined);
      const updated = this.db
        .update(applyQueueTable)
        .set({
          status: row.dryRun ? 'dry_run' : 'succeeded',
          humanPrompt: 'Confirmed manually submitted by user.',
          pendingQuestionJson: null,
          updatedAt: nowIso,
          completedAt: nowIso,
        })
        .where(eq(applyQueueTable.id, row.id))
        .returning()
        .get();

      if (!row.dryRun) {
        this.markApplicationSubmitted(row.jobId, docs, nowIso);
      }
      return this.mapQueueRow(updated);
    }

    if (input.approveAutoSubmit) {
      filled.__approved_final_submit__ = 'true';
    }

    if (input.answer && input.answer.trim()) {
      const answerClean = input.answer.trim();
      const qKey = pendingQ?.question ?? row.humanPrompt ?? `Question-${row.id}`;
      filled[`__human_answer__:${qKey}`] = answerClean;
      if (pendingQ?.id) {
        filled[`__human_answer__:${pendingQ.id}`] = answerClean;
      }

      if (input.saveToAnswerBank !== false && pendingQ?.fieldType !== 'confirm_submit') {
        saveAnsweredQaToBank(this.profileVault, qKey, answerClean, input.category ?? pendingQ?.suggestedCategory);
      }
    }

    this.db
      .update(applyQueueTable)
      .set({
        status: 'queued',
        nextRunAt: nowIso,
        humanPrompt: null,
        pendingQuestionJson: null,
        filledFieldsJson: JSON.stringify(filled),
        updatedAt: nowIso,
      })
      .where(eq(applyQueueTable.id, row.id))
      .run();

    const step = await this.processNext({
      queueItemId: row.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });
    if (step.item) return step.item;

    const refreshed = this.db
      .select()
      .from(applyQueueTable)
      .where(eq(applyQueueTable.id, row.id))
      .get();
    return this.mapQueueRow(refreshed!);
  }

  getScreenshotBase64(imagePath: string): {
    fileName: string;
    mimeType: string;
    base64: string;
  } {
    const resolved = path.resolve(imagePath);
    const allowedRoot = path.resolve(this.screenshotsDir);
    const allowedPrefix = allowedRoot.endsWith(path.sep) ? allowedRoot : `${allowedRoot}${path.sep}`;
    if (!resolved.startsWith(allowedPrefix)) {
      throw new Error('Screenshot path outside workspace screenshots directory.');
    }
    if (!fs.existsSync(resolved)) {
      throw new Error(`Screenshot file not found: ${path.basename(resolved)}`);
    }
    return {
      fileName: path.basename(resolved),
      mimeType: 'image/png',
      base64: fs.readFileSync(resolved).toString('base64'),
    };
  }

  listApplications(limit = 150): ApplicationTrackingRecord[] {
    const apps = this.db
      .select()
      .from(applicationsTable)
      .orderBy(desc(applicationsTable.updatedAt))
      .limit(limit)
      .all();

    const jobsMap = new Map(this.db.select().from(jobsTable).all().map((j) => [j.id, j]));
    const queueRows = this.db
      .select()
      .from(applyQueueTable)
      .orderBy(desc(applyQueueTable.id))
      .all();
    const latestQueueByJob = new Map<number, ApplyQueueStatus>();
    for (const q of queueRows) {
      if (!latestQueueByJob.has(q.jobId)) {
        latestQueueByJob.set(q.jobId, q.status as ApplyQueueStatus);
      }
    }

    return apps
      .map((app): ApplicationTrackingRecord | null => {
        const job = jobsMap.get(app.jobId);
        if (!job) return null;
        return {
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
        };
      })
      .filter((x): x is ApplicationTrackingRecord => x !== null);
  }

  // ---------------------------------------------------------------------------
  // Phase 11: Auto-Apply Preflight Check (Ask Required Application Fields Once)
  // ---------------------------------------------------------------------------

  getPreflightStatus(): AutoApplyPreflightStatus {
    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const answers = this.profileVault.listAnswerBank();
    const eligibleJobsCount = this.db
      .select({ id: jobsTable.id, status: jobsTable.status, hardFilterPassed: jobsTable.hardFilterPassed })
      .from(jobsTable)
      .all()
      .filter((j) => j.status === 'eligible' && j.hardFilterPassed === 1).length;

    const findAnswer = (category: AnswerBankCategory, pattern: RegExp): string => {
      const hit = answers.find(
        (a) =>
          (a.category === category || pattern.test(a.question)) &&
          a.answer.trim().length > 0 &&
          !/^update this entry/i.test(a.answer.trim())
      );
      return hit?.answer.trim() ?? '';
    };

    const noticeAnswer =
      (profile.preferences.noticePeriod ?? '').trim() ||
      findAnswer('notice_period', /notice\s*period|start\s*date|availability/i);
    const visaAnswer = findAnswer('visa_status', /work\s*auth|visa|sponsorship/i);
    const salaryAnswer = findAnswer('salary', /salary|ctc|compensation|expected/i);

    const workAuthValue = profile.preferences.workAuthorization.trim() || visaAnswer;
    const expectedCtcValue =
      (profile.preferences.expectedCtc ?? '').trim() ||
      salaryAnswer ||
      (profile.preferences.salaryFloor
        ? `${profile.preferences.currency} ${profile.preferences.salaryFloor.toLocaleString()}`
        : '');

    const graduationYear =
      profile.education
        .map((e) => (e.endDate ?? '').match(/20\d{2}/)?.[0] ?? '')
        .find(Boolean) ?? '';

    const sponsorshipNeeded: 'no' | 'yes' | 'unsure' = /\b(need|require|yes)\s*(?:visa\s*)?sponsorship\b/i.test(
      workAuthValue
    )
      ? 'yes'
      : /\b(no\s*sponsorship|without\s*sponsorship|citizen|authorized|permanent\s*resident)\b/i.test(
            workAuthValue
          )
        ? 'no'
        : 'unsure';

    const fields: AutoApplyPreflightField[] = [
      {
        key: 'fullName',
        label: 'Full Name',
        required: true,
        present: profile.fullName.trim().length >= 2,
        value: profile.fullName.trim(),
        placeholder: 'e.g. Govind Tripathi',
        hint: 'Filled into every application form header.',
      },
      {
        key: 'email',
        label: 'Email Address',
        required: true,
        present: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email.trim()),
        value: profile.email.trim(),
        placeholder: 'you@example.com',
        hint: 'Used for application confirmations and recruiter replies.',
      },
      {
        key: 'phone',
        label: 'Phone Number',
        required: true,
        present: profile.phone.replace(/\D/g, '').length >= 7,
        value: profile.phone.trim(),
        placeholder: '+91 98765 43210',
        hint: 'Required by Greenhouse, Lever, Ashby, and company portals.',
      },
      {
        key: 'location',
        label: 'Current City / Location',
        required: true,
        present: profile.location.trim().length >= 2,
        value: profile.location.trim(),
        placeholder: 'e.g. Bengaluru, India',
        hint: 'Used for city, timezone, and remote/onsite screening forms.',
      },
      {
        key: 'workAuthorization',
        label: 'Work Authorization',
        required: true,
        present: workAuthValue.trim().length >= 3,
        value: workAuthValue.trim(),
        placeholder: 'e.g. Authorized to work in India; open to remote roles worldwide',
        hint: 'Automatically answers work-authorization screening questions.',
      },
      {
        key: 'noticePeriod',
        label: 'Notice Period / Earliest Start',
        required: true,
        present: noticeAnswer.trim().length >= 2,
        value: noticeAnswer.trim(),
        placeholder: 'e.g. Immediate / Available now (Student/Fresher)',
        hint: 'Answers availability & start-date fields on every job form.',
      },
      {
        key: 'expectedCtc',
        label: 'Expected Compensation / Stipend',
        required: false,
        present: expectedCtcValue.trim().length >= 2,
        value: expectedCtcValue.trim(),
        placeholder: 'e.g. Open / Market rate (or 8-12 LPA / $3000/mo)',
        hint: 'Recommended: answers salary expectation inputs automatically when asked.',
      },
      {
        key: 'linkedinUrl',
        label: 'LinkedIn Profile URL',
        required: false,
        present: /linkedin\.com\/in\//i.test(profile.linkedinUrl),
        value: profile.linkedinUrl.trim(),
        placeholder: 'https://linkedin.com/in/your-handle',
        hint: 'Auto-filled into LinkedIn URL fields on ATS portals.',
      },
      {
        key: 'githubUrl',
        label: 'GitHub Profile URL',
        required: false,
        present: /github\.com\//i.test(profile.githubUrl),
        value: profile.githubUrl.trim(),
        placeholder: 'https://github.com/your-username',
        hint: 'Auto-filled into engineering portfolio fields.',
      },
      {
        key: 'graduationYear',
        label: 'Graduation Year',
        required: false,
        present: /^\d{4}$/.test(graduationYear),
        value: graduationYear,
        placeholder: 'e.g. 2027',
        hint: 'Used for student, intern, and new-grad eligibility fields.',
      },
    ];

    const missingRequired = fields.filter((f) => f.required && !f.present).map((f) => f.label);
    const missingRecommended = fields.filter((f) => !f.required && !f.present).map((f) => f.label);
    const resumeReady =
      Boolean(profile.fullName.trim()) &&
      (skills.length > 0 || profile.education.length > 0 || profile.experience.length > 0);

    return {
      ready: resumeReady && missingRequired.length === 0,
      resumeReady,
      eligibleJobsCount,
      missingRequired,
      missingRecommended,
      fields,
      values: {
        fullName: profile.fullName.trim(),
        email: profile.email.trim(),
        phone: profile.phone.trim(),
        location: profile.location.trim(),
        linkedinUrl: profile.linkedinUrl.trim(),
        githubUrl: profile.githubUrl.trim(),
        portfolioUrl: profile.portfolioUrl.trim(),
        workAuthorization: workAuthValue.trim(),
        sponsorshipNeeded,
        noticePeriod: noticeAnswer.trim(),
        expectedCtc: expectedCtcValue.trim(),
        graduationYear,
        relocation: profile.preferences.relocation,
        remotePreference: profile.preferences.remotePreference,
      },
    };
  }

  savePreflightInfo(input: {
    fullName?: string;
    email?: string;
    phone?: string;
    location?: string;
    linkedinUrl?: string;
    githubUrl?: string;
    portfolioUrl?: string;
    workAuthorization?: string;
    sponsorshipNeeded?: 'no' | 'yes' | 'unsure';
    noticePeriod?: string;
    expectedCtc?: string;
    graduationYear?: string;
    relocation?: boolean;
    remotePreference?: 'remote' | 'hybrid' | 'onsite' | 'any';
  }): AutoApplyPreflightStatus {
    const current = this.profileVault.getProfile();
    const normalizeUrl = (raw?: string): string => {
      const s = (raw ?? '').trim();
      if (!s) return '';
      return /^https?:\/\//i.test(s) ? s : `https://${s}`;
    };

    let education = [...current.education];
    if (input.graduationYear && /^\d{4}$/.test(input.graduationYear.trim())) {
      const yr = input.graduationYear.trim();
      if (education.length > 0) {
        education = education.map((ed, idx) => (idx === 0 ? { ...ed, endDate: yr } : ed));
      } else {
        education = [
          {
            id: 'edu-1',
            school: '',
            degree: 'B.Tech',
            field: 'Computer Science',
            startDate: '',
            endDate: yr,
            gpa: '',
          },
        ];
      }
    }

    const workAuthCombined = (() => {
      const base = (input.workAuthorization ?? current.preferences.workAuthorization).trim();
      if (!base) return '';
      if (input.sponsorshipNeeded === 'no' && !/sponsorship/i.test(base)) {
        return `${base} (No visa sponsorship required)`;
      }
      if (input.sponsorshipNeeded === 'yes' && !/sponsorship/i.test(base)) {
        return `${base} (Will require visa sponsorship for relocation)`;
      }
      return base;
    })();

    this.profileVault.saveProfile({
      ...current,
      fullName: input.fullName?.trim() || current.fullName,
      email: input.email?.trim() || current.email,
      phone: input.phone?.trim() ?? current.phone,
      location: input.location?.trim() ?? current.location,
      linkedinUrl:
        input.linkedinUrl !== undefined ? normalizeUrl(input.linkedinUrl) : current.linkedinUrl,
      githubUrl: input.githubUrl !== undefined ? normalizeUrl(input.githubUrl) : current.githubUrl,
      portfolioUrl:
        input.portfolioUrl !== undefined ? normalizeUrl(input.portfolioUrl) : current.portfolioUrl,
      education,
      preferences: {
        ...current.preferences,
        workAuthorization: workAuthCombined,
        noticePeriod: input.noticePeriod?.trim() || current.preferences.noticePeriod,
        expectedCtc: input.expectedCtc?.trim() ?? current.preferences.expectedCtc,
        relocation: input.relocation ?? current.preferences.relocation,
        remotePreference: input.remotePreference ?? current.preferences.remotePreference,
      },
    });

    // Upsert screening Q&A entries in Answer Bank so Playwright fills every form automatically
    const upsertBankEntry = (
      category: AnswerBankCategory,
      question: string,
      answer: string,
      tags: string[]
    ) => {
      const cleanAns = answer.trim();
      if (!cleanAns) return;
      const existing = this.profileVault
        .listAnswerBank()
        .find((e) => e.category === category || e.question.toLowerCase() === question.toLowerCase());
      if (existing) {
        this.profileVault.updateAnswer(existing.id, { answer: cleanAns, tags });
      } else {
        this.profileVault.createAnswer({ question, category, answer: cleanAns, tags });
      }
    };

    if (input.noticePeriod?.trim()) {
      upsertBankEntry(
        'notice_period',
        'What is your notice period / earliest start date?',
        input.noticePeriod.trim(),
        ['notice', 'availability', 'joining', 'start date']
      );
    }
    if (workAuthCombined) {
      upsertBankEntry(
        'visa_status',
        'What is your current work authorization / visa status?',
        workAuthCombined,
        ['visa', 'authorization', 'sponsorship', 'work permit']
      );
    }
    if (input.expectedCtc?.trim()) {
      upsertBankEntry(
        'salary',
        'What are your salary / compensation expectations?',
        input.expectedCtc.trim(),
        ['salary', 'ctc', 'compensation', 'stipend', 'expected']
      );
    }

    return this.getPreflightStatus();
  }

  // ---------------------------------------------------------------------------
  // Phase 9: Autonomous One-by-One Auto-Apply & Custom Single-Job Apply
  // ---------------------------------------------------------------------------

  getAutonomousStatus(): AutonomousApplyStatus {
    return {
      ...this.autonomousState,
      remainingCount: Math.max(0, this.autonomousState.totalEligible - this.autonomousState.processedCount),
      recentResults: [...this.autonomousState.recentResults],
    };
  }

  stopAutonomous(): AutonomousApplyStatus {
    this.autonomousStopRequested = true;
    const nowIso = this.nowFn().toISOString();
    this.autonomousState = {
      ...this.autonomousState,
      running: false,
      currentStep: 'stopped',
      currentJobId: null,
      currentJobTitle: null,
      currentCompany: null,
      cooldownSecondsRemaining: null,
      lastMessage: 'Auto-Apply stopped by user.',
      updatedAt: nowIso,
    };
    this.rateLimiter.recordAudit({
      actionType: 'autonomous_lifecycle',
      target: 'autonomous_auto_apply',
      status: 'succeeded',
      details: { event: 'stopped_by_user', appliedCount: this.autonomousState.appliedCount },
    });
    this.logger?.info('apply', 'Autonomous Auto-Apply stopped by user.');
    return this.getAutonomousStatus();
  }

  async startAutonomous(options?: {
    dryRun?: boolean;
    maxJobs?: number;
    pacingMs?: number;
    forceRefreshGate?: boolean;
    autonomousScreeningAnswering?: boolean;
  }): Promise<AutonomousApplyStatus> {
    const settings = this.settingsStore.getSettings();
    if (settings.applyKillSwitch) {
      throw new Error('Emergency Stop (Kill Switch) is active. Turn it off in Settings before starting Auto-Apply.');
    }

    if (this.autonomousState.running) {
      return this.getAutonomousStatus();
    }

    // AA-001: Always evaluate the pre-run readiness gate before touching the queue
    const gate = await this.runPreRunGate({
      forceRefresh: options?.forceRefreshGate,
      autonomousScreeningAnswering: options?.autonomousScreeningAnswering,
    });
    this.lastExcludeEmailOnlyJobs = gate.excludeEmailOnlyJobs;

    if (!gate.ready) {
      const nowIso = this.nowFn().toISOString();
      const blockingDetails = gate.checks
        .filter((c) => c.status === 'fail' && c.blocksRun)
        .map((c) => c.detail);
      this.autonomousState = {
        ...this.autonomousState,
        running: false,
        currentStep: 'paused_safety',
        totalEligible: 0,
        processedCount: 0,
        remainingCount: 0,
        currentJobId: null,
        currentJobTitle: null,
        currentCompany: null,
        cooldownSecondsRemaining: null,
        lastMessage:
          blockingDetails[0] ||
          `Auto-Apply cannot start until blocking checks pass (${gate.blockingIds.join(', ')}).`,
        updatedAt: nowIso,
        preRunGate: gate,
      };
      this.logger?.warn('apply', 'Pre-run gate blocked autonomous Auto-Apply start.', {
        blockingIds: gate.blockingIds,
        missingProfileFields: gate.missingProfileFields,
      });
      return this.getAutonomousStatus();
    }

    const eligibleJobs = this.db
      .select()
      .from(jobsTable)
      .orderBy(desc(jobsTable.matchScore), desc(jobsTable.id))
      .all()
      .filter((j) => j.hardFilterPassed === 1 && j.status === 'eligible');

    const mailConfigured = this.isEmailTransportConfigured(settings);
    const DIRECT_ATS_KEYS = new Set<ApplySourceKey>(
      mailConfigured
        ? ['greenhouse', 'lever', 'ashby', 'workable', 'email']
        : ['greenhouse', 'lever', 'ashby', 'workable']
    );
    const BOARD_EASY_KEYS = new Set<ApplySourceKey>([
      'linkedin',
      'naukri',
      'foundit',
      'instahyre',
      'wellfound',
    ]);
    const getAutoTier = (jobRow: typeof jobsTable.$inferSelect): number => {
      const rawUrl = (jobRow.applyUrl || jobRow.canonicalUrl || '').trim();
      const src = classifyJobSourceKey({
        source: jobRow.source,
        applyUrl: rawUrl,
        applyMethod: jobRow.applyMethod as ApplyMethod,
        applyEmail: jobRow.applyEmail ?? '',
      });
      if (src === 'email' && !mailConfigured) {
        // If job also has a real web URL, rank it by its web URL instead of failing on SMTP
        if (this.isValidExternalApplyUrl(rawUrl) && !/^mailto:/i.test(rawUrl)) {
          const webSrc = classifyJobSourceKey({
            source: jobRow.source,
            applyUrl: rawUrl,
            applyMethod: 'external_form',
            applyEmail: '',
          });
          if (DIRECT_ATS_KEYS.has(webSrc)) return 0;
          if (BOARD_EASY_KEYS.has(webSrc)) return 1;
          return 2;
        }
        // Pure mailto-only job without mail configured goes last
        return 3;
      }
      if (DIRECT_ATS_KEYS.has(src)) return 0;
      if (BOARD_EASY_KEYS.has(src)) return 1;
      return 2;
    };

    const now = this.nowFn();
    const nowIso = now.toISOString();

    // AA-004: Recover any interrupted cursor job before building this run's target list,
    // and skip that interrupted job once on restart while continuing cleanly with the rest.
    this.recoverCursorInterruptedJob();
    const skipOnceJobId = this.interruptedJobIdToSkipOnce;
    this.interruptedJobIdToSkipOnce = null;

    const preQueueSkippedResults: AutonomousApplyResultItem[] = [];
    let preQueueSkippedCount = 0;

    // AA-005: Filter out jobs that cannot possibly succeed BEFORE slicing to maxJobs so
    // unsubmittable jobs never consume queue slots or produce false technical failures.
    const candidateJobs = eligibleJobs
      .filter((j) => {
        if (skipOnceJobId !== null && j.id === skipOnceJobId) {
          return false;
        }
        if (this.isJobClosedOrExpired(j, now)) {
          return false;
        }

        const rawUrl = (j.applyUrl || j.canonicalUrl || '').trim();
        const hasHttpUrl =
          this.isValidExternalApplyUrl(rawUrl) && !/^mailto:/i.test(rawUrl);
        const isEmailOnly =
          !hasHttpUrl &&
          (j.applyMethod === 'email' ||
            /^mailto:/i.test(rawUrl) ||
            Boolean(j.applyEmail && j.applyEmail.trim().includes('@')));

        if (isEmailOnly && (!mailConfigured || this.lastExcludeEmailOnlyJobs)) {
          const companyRoleKey = normalizeCompanyRoleKey(j.company, j.title, {
            location: j.location,
            externalId: j.externalId,
            applyUrl: rawUrl,
          });
          const alreadyLogged = this.db
            .select()
            .from(applyQueueTable)
            .where(and(eq(applyQueueTable.jobId, j.id), eq(applyQueueTable.status, 'cancelled')))
            .get();
          if (!alreadyLogged) {
            this.db
              .insert(applyQueueTable)
              .values({
                jobId: j.id,
                sourceKey: 'email',
                mode: 'auto',
                status: 'cancelled',
                dryRun: 0,
                priority: 10,
                attemptCount: 0,
                maxAttempts: 0,
                nextRunAt: nowIso,
                lastError: 'mail_not_configured',
                humanPrompt:
                  'Email-only opening requires Gmail or SMTP in Settings — moved to Needs Review before queueing.',
                companyRoleKey,
                createdAt: nowIso,
                updatedAt: nowIso,
                completedAt: nowIso,
              })
              .run();
          }
          preQueueSkippedCount += 1;
          preQueueSkippedResults.push({
            jobId: j.id,
            title: j.title,
            company: j.company,
            outcome: 'skipped',
            message:
              'Email-only opening requires Gmail or SMTP in Settings — skipped before queueing.',
            timestamp: nowIso,
            applyUrl: rawUrl,
          });
          return false;
        }

        if (
          hasHttpUrl &&
          (this.isDomainInCooldownFn?.(rawUrl, now) || this.pacer.isDomainInCooldown(rawUrl, now))
        ) {
          return false;
        }

        const dup = hasDuplicateCompanyRoleApplication(
          this.db,
          normalizeCompanyRoleKey(j.company, j.title, {
            location: j.location,
            externalId: j.externalId,
            applyUrl: rawUrl,
          }),
          undefined,
          {
            company: j.company,
            title: j.title,
            location: j.location,
            externalId: j.externalId,
            applyUrl: rawUrl,
            allowSimilarRoles: settings.allowSimilarRoles,
            now,
          }
        );
        return !dup.duplicate;
      })
      .sort((a, b) => {
        const tierDiff = getAutoTier(a) - getAutoTier(b);
        if (tierDiff !== 0) return tierDiff;
        const scoreDiff = (b.matchScore ?? 0) - (a.matchScore ?? 0);
        if (scoreDiff !== 0) return scoreDiff;
        return b.id - a.id;
      });

    const maxJobs = options?.maxJobs ?? candidateJobs.length;
    const targetJobs = candidateJobs.slice(0, maxJobs);

    if (targetJobs.length === 0) {
      this.autonomousState = {
        running: false,
        currentStep: 'completed',
        totalEligible: 0,
        processedCount: 0,
        appliedCount: 0,
        skippedCount: preQueueSkippedCount,
        needsAttentionCount: 0,
        failedCount: 0,
        currentJobId: null,
        currentJobTitle: null,
        currentCompany: null,
        remainingCount: 0,
        cooldownSecondsRemaining: null,
        lastMessage:
          preQueueSkippedCount > 0
            ? `No auto-submittable jobs ready (${preQueueSkippedCount} email-only skipped cleanly without SMTP).`
            : 'All currently eligible jobs have already been applied to.',
        startedAt: nowIso,
        updatedAt: nowIso,
        recentResults: preQueueSkippedResults.slice(0, 20),
        preRunGate: gate,
      };
      return this.getAutonomousStatus();
    }

    this.autonomousStopRequested = false;
    this.autonomousState = {
      running: true,
      currentStep: 'tailoring',
      totalEligible: targetJobs.length,
      processedCount: 0,
      appliedCount: 0,
      skippedCount: preQueueSkippedCount,
      needsAttentionCount: 0,
      failedCount: 0,
      currentJobId: targetJobs[0].id,
      currentJobTitle: targetJobs[0].title,
      currentCompany: targetJobs[0].company,
      remainingCount: targetJobs.length,
      cooldownSecondsRemaining: null,
      lastMessage: `Auto-Apply started across ${targetJobs.length} eligible job(s)...`,
      startedAt: nowIso,
      updatedAt: nowIso,
      recentResults: preQueueSkippedResults.slice(0, 20),
      preRunGate: gate,
    };

    this.rateLimiter.recordAudit({
      actionType: 'autonomous_lifecycle',
      target: 'autonomous_auto_apply',
      status: 'succeeded',
      details: { event: 'started', totalEligible: targetJobs.length },
    });

    const effectiveDryRun = options?.dryRun ?? settings.applyDryRun;
    const pacingMs = options?.pacingMs ?? 1200;

    this.autonomousPromise = this.runAutonomousLoop(targetJobs, effectiveDryRun, pacingMs).finally(
      () => {
        this.autonomousPromise = null;
      }
    );

    return this.getAutonomousStatus();
  }

  private isJobClosedOrExpired(
    job: { status: string; rawJson?: string | null },
    now: Date
  ): boolean {
    const status = String(job.status || '').toLowerCase();
    if (status === 'closed' || status === 'expired' || status === 'archived') {
      return true;
    }
    if (job.rawJson) {
      try {
        const parsed = JSON.parse(job.rawJson) as Record<string, unknown>;
        if (parsed.closed === true || parsed.expired === true || parsed.archived === true) {
          return true;
        }
        const expiresAt = typeof parsed.expiresAt === 'string' ? Date.parse(parsed.expiresAt) : NaN;
        if (Number.isFinite(expiresAt) && expiresAt <= now.getTime()) {
          return true;
        }
      } catch {
        // Ignore malformed rawJson
      }
    }
    return false;
  }

  private isEmailTransportConfigured(settings: ReturnType<SettingsStore['getSettings']>): boolean {
    if (this.sendEmailFn) return true;
    if (settings.emailTransport === 'gmail_api') {
      return Boolean(this.settingsStore.getSecret('gmail_access_token'));
    }
    return Boolean(
      settings.smtpHost && settings.smtpUser && this.settingsStore.getSecret('smtp_password')
    );
  }

  private isValidExternalApplyUrl(rawUrl: string): boolean {
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    if (/^mailto:/i.test(trimmed)) return true;
    if (/[\s'<>]/.test(trimmed)) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      const host = parsed.hostname.toLowerCase();
      if (!host || !host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) return false;
      const tld = host.split('.').pop() ?? '';
      if (tld.length < 2 || tld.length > 24 || !/^[a-z]+$/.test(tld)) return false;
      return true;
    } catch {
      return false;
    }
  }

  private async waitForApplyRateLimit(
    jobTitle: string,
    company: string
  ): Promise<'proceed' | 'stopped' | 'daily_limit'> {
    const check = () => {
      const s = this.settingsStore.getSettings();
      return {
        settings: s,
        decision: this.rateLimiter.checkRateLimit(
          'apply',
          {
            maxPerMinute: s.maxExternalActionsPerMinute,
            maxPerDay: s.maxExternalActionsPerDay,
          },
          this.nowFn()
        ),
      };
    };

    let { settings, decision } = check();
    if (decision.allowed) {
      this.autonomousState.cooldownSecondsRemaining = null;
      return 'proceed';
    }

    if (decision.remainingDay === 0) {
      this.autonomousState = {
        ...this.autonomousState,
        running: false,
        currentStep: 'paused_safety',
        currentJobId: null,
        currentJobTitle: null,
        currentCompany: null,
        cooldownSecondsRemaining: null,
        lastMessage: `Daily safety cap (${settings.maxExternalActionsPerDay}/day) reached — paused Auto-Apply cleanly.`,
        updatedAt: this.nowFn().toISOString(),
      };
      return 'daily_limit';
    }

    // Per-minute limit reached: wait cleanly in interruptible 500ms ticks
    let remainingMs = Math.max(1000, decision.retryAfterMs + 350);
    while (remainingMs > 0) {
      const latestSettings = this.settingsStore.getSettings();
      if (this.autonomousStopRequested || latestSettings.applyKillSwitch) {
        this.autonomousState = {
          ...this.autonomousState,
          running: false,
          currentStep: latestSettings.applyKillSwitch ? 'paused_safety' : 'stopped',
          currentJobId: null,
          currentJobTitle: null,
          currentCompany: null,
          cooldownSecondsRemaining: null,
          lastMessage: latestSettings.applyKillSwitch
            ? 'Emergency Stop (Kill Switch) activated.'
            : 'Auto-Apply stopped by user.',
          updatedAt: this.nowFn().toISOString(),
        };
        return 'stopped';
      }

      const secs = Math.max(1, Math.ceil(remainingMs / 1000));
      this.autonomousState = {
        ...this.autonomousState,
        currentStep: 'cooling_down',
        cooldownSecondsRemaining: secs,
        lastMessage: `Rate limit (${latestSettings.maxExternalActionsPerMinute}/min) reached — cooling down ${secs}s before ${jobTitle} at ${company}...`,
        updatedAt: this.nowFn().toISOString(),
      };

      const stepMs = Math.min(500, remainingMs);
      await this.delayFn(stepMs);
      remainingMs -= stepMs;

      const recheck = check();
      if (recheck.decision.allowed) {
        break;
      }
      if (recheck.decision.remainingDay === 0) {
        this.autonomousState = {
          ...this.autonomousState,
          running: false,
          currentStep: 'paused_safety',
          currentJobId: null,
          currentJobTitle: null,
          currentCompany: null,
          cooldownSecondsRemaining: null,
          lastMessage: `Daily safety cap (${recheck.settings.maxExternalActionsPerDay}/day) reached — paused Auto-Apply cleanly.`,
          updatedAt: this.nowFn().toISOString(),
        };
        return 'daily_limit';
      }
      // Keep remainingMs bounded by latest live rate-limiter window when clock advances
      remainingMs = Math.min(remainingMs, Math.max(0, recheck.decision.retryAfterMs + 350));
    }

    this.autonomousState.cooldownSecondsRemaining = null;
    return 'proceed';
  }

  private async runAutonomousLoop(
    jobsList: Array<typeof jobsTable.$inferSelect>,
    dryRun: boolean,
    pacingMs: number
  ): Promise<void> {
    const runId = crypto.randomUUID();
    let activeJob: (typeof jobsTable.$inferSelect) | null = null;
    let activeJobRejectionHandler: ((reason: unknown) => void) | null = null;

    const onUnhandledRejection = (reason: unknown) => {
      if (activeJobRejectionHandler) {
        activeJobRejectionHandler(reason);
        return;
      }
      if (activeJob) {
        const message = reason instanceof Error ? reason.message : String(reason);
        this.logger?.error('apply', `Captured unhandled rejection during job #${activeJob.id}: ${message}`);
      }
    };

    process.on('unhandledRejection', onUnhandledRejection);

    try {
    for (const job of jobsList) {
      const currentSettings = this.settingsStore.getSettings();
      if (this.autonomousStopRequested || currentSettings.applyKillSwitch) {
        const reason = currentSettings.applyKillSwitch
          ? 'Emergency Stop (Kill Switch) activated.'
          : 'Auto-Apply stopped by user.';
        this.autonomousState = {
          ...this.autonomousState,
          running: false,
          currentStep: currentSettings.applyKillSwitch ? 'paused_safety' : 'stopped',
          currentJobId: null,
          currentJobTitle: null,
          currentCompany: null,
          cooldownSecondsRemaining: null,
          lastMessage: reason,
          updatedAt: this.nowFn().toISOString(),
        };
        return;
      }

      const nowIso = this.nowFn().toISOString();
      activeJob = job;
      this.persistRunCursor({
        runId,
        lastAttemptedJobId: job.id,
        lastAttemptStartedAt: nowIso,
      });

      this.autonomousState = {
        ...this.autonomousState,
        currentStep: 'tailoring',
        currentJobId: job.id,
        currentJobTitle: job.title,
        currentCompany: job.company,
        cooldownSecondsRemaining: null,
        lastMessage: `Tailoring 90+ ATS resume from your Universal Resume for ${job.title} at ${job.company}...`,
        updatedAt: nowIso,
      };

      let jobRejectionRecorded = false;
      activeJobRejectionHandler = (reason: unknown) => {
        if (jobRejectionRecorded) return;
        jobRejectionRecorded = true;
        const msg = reason instanceof Error ? reason.message : String(reason);
        this.logger?.error('apply', `Unhandled rejection routed to job #${job.id}: ${msg}`);
      };

      try {
        // 1. Ensure tailored 90+ ATS document exists (up to 3 refinement passes) & auto-approve
        const existingDocs = this.documentGenerator.listForJob(job.id);
        let doc = existingDocs[0];
        if (!doc || doc.atsScore < 90) {
          doc = await this.documentGenerator.generateForJob({
            jobId: job.id,
            templateId: 'classic-ats',
            maxIterations: 3,
          });
        }
        if (!doc.approved) {
          doc = this.documentGenerator.approveVersion(doc.id);
        }

        if (this.autonomousStopRequested) {
          this.autonomousState.running = false;
          this.autonomousState.currentStep = 'stopped';
          this.autonomousState.cooldownSecondsRemaining = null;
          return;
        }

        // 1b. Pre-validate target URL & email-only configuration so unsubmittable jobs skip cleanly
        const targetUrl = (job.applyUrl || job.canonicalUrl || '').trim();
        const mailConfigured = this.isEmailTransportConfigured(currentSettings);
        const hasHttpApplyUrl =
          this.isValidExternalApplyUrl(targetUrl) && !/^mailto:/i.test(targetUrl);
        const isEmailOnlyJob =
          !hasHttpApplyUrl &&
          (job.applyMethod === 'email' ||
            /^mailto:/i.test(targetUrl) ||
            Boolean(job.applyEmail && job.applyEmail.trim().includes('@')));
        const isEmailJob =
          mailConfigured &&
          (job.applyMethod === 'email' ||
            /^mailto:/i.test(targetUrl) ||
            Boolean(job.applyEmail && job.applyEmail.trim().includes('@')));

        if (isEmailOnlyJob && !mailConfigured) {
          const skipMsg =
            'Email-only opening requires Gmail or SMTP in Settings — auto-skipped cleanly; tailored 90+ ATS resume saved.';
          const resultEntry: AutonomousApplyResultItem = {
            jobId: job.id,
            title: job.title,
            company: job.company,
            outcome: 'skipped',
            message: skipMsg,
            timestamp: this.nowFn().toISOString(),
            applyUrl: targetUrl,
            atsScore: Math.round(doc.atsScore),
            documentVersionId: doc.id,
          };
          const nextProcessed = this.autonomousState.processedCount + 1;
          this.autonomousState = {
            ...this.autonomousState,
            processedCount: nextProcessed,
            skippedCount: (this.autonomousState.skippedCount ?? 0) + 1,
            remainingCount: Math.max(0, this.autonomousState.totalEligible - nextProcessed),
            lastMessage: `${job.company}: ${skipMsg}`,
            updatedAt: this.nowFn().toISOString(),
            recentResults: [resultEntry, ...this.autonomousState.recentResults].slice(0, 20),
          };
          continue;
        }

        if (!isEmailJob && !hasHttpApplyUrl) {
          const skipMsg =
            'Malformed application URL — auto-skipped cleanly; tailored 90+ ATS resume saved.';
          const resultEntry: AutonomousApplyResultItem = {
            jobId: job.id,
            title: job.title,
            company: job.company,
            outcome: 'skipped',
            message: skipMsg,
            timestamp: this.nowFn().toISOString(),
            applyUrl: targetUrl,
            atsScore: Math.round(doc.atsScore),
            documentVersionId: doc.id,
          };
          const nextProcessed = this.autonomousState.processedCount + 1;
          this.autonomousState = {
            ...this.autonomousState,
            processedCount: nextProcessed,
            skippedCount: (this.autonomousState.skippedCount ?? 0) + 1,
            remainingCount: Math.max(0, this.autonomousState.totalEligible - nextProcessed),
            lastMessage: `${job.company}: ${skipMsg}`,
            updatedAt: this.nowFn().toISOString(),
            recentResults: [resultEntry, ...this.autonomousState.recentResults].slice(0, 20),
          };
          continue;
        }

        // 2. Respect per-minute & daily rate limits cleanly via interruptible cooldown (never fail on rate limit)
        if (!isEmailJob) {
          const gate = await this.waitForApplyRateLimit(job.title, job.company);
          if (gate !== 'proceed') {
            return;
          }
        }

        // 3. Apply autonomously in 'auto' mode (one-by-one across all eligible jobs)
        this.autonomousState = {
          ...this.autonomousState,
          currentStep: 'applying',
          currentAtsScore: Math.round(doc.atsScore),
          cooldownSecondsRemaining: null,
          remainingCount: Math.max(
            0,
            this.autonomousState.totalEligible - this.autonomousState.processedCount
          ),
          lastMessage: `Applying to ${job.title} at ${job.company} (ATS ${Math.round(doc.atsScore)}/100)...`,
          updatedAt: this.nowFn().toISOString(),
        };

        const queued = this.enqueue({
          jobId: job.id,
          documentVersionId: doc.id,
          mode: 'auto',
          dryRun,
          priority: 80,
        });

        let processed = await this.processNext({
          queueItemId: queued.id,
          bypassWorkingHours: true,
          ignoreDelay: true,
        });

        // If a race hit the per-minute limit or per-domain pacer right inside processNext, cool down & retry once cleanly
        const lastErrorText = processed.item?.lastError ?? '';
        if (
          processed.item &&
          processed.item.status === 'queued' &&
          (/per-minute limit/i.test(lastErrorText) || /^rate_limit:/i.test(lastErrorText))
        ) {
          if (/per-minute limit/i.test(lastErrorText)) {
            const gate = await this.waitForApplyRateLimit(job.title, job.company);
            if (gate !== 'proceed') {
              return;
            }
          } else {
            const retryAtMs = processed.item.nextRunAt
              ? Date.parse(processed.item.nextRunAt)
              : NaN;
            const rawWaitMs = Number.isFinite(retryAtMs)
              ? retryAtMs - this.nowFn().getTime()
              : 0;
            if (rawWaitMs > 0 && rawWaitMs <= 95_000) {
              let remainingMs = Math.max(500, rawWaitMs);
              while (remainingMs > 0) {
                const latestSettings = this.settingsStore.getSettings();
                if (this.autonomousStopRequested || latestSettings.applyKillSwitch) {
                  this.autonomousState = {
                    ...this.autonomousState,
                    running: false,
                    currentStep: latestSettings.applyKillSwitch ? 'paused_safety' : 'stopped',
                    currentJobId: null,
                    currentJobTitle: null,
                    currentCompany: null,
                    cooldownSecondsRemaining: null,
                    lastMessage: latestSettings.applyKillSwitch
                      ? 'Emergency Stop (Kill Switch) activated.'
                      : 'Auto-Apply stopped by user.',
                    updatedAt: this.nowFn().toISOString(),
                  };
                  return;
                }
                const secs = Math.max(1, Math.ceil(remainingMs / 1000));
                this.autonomousState = {
                  ...this.autonomousState,
                  currentStep: 'cooling_down',
                  cooldownSecondsRemaining: secs,
                  lastMessage: `Waiting ${secs}s for domain pacing before ${job.title} at ${job.company}...`,
                  updatedAt: this.nowFn().toISOString(),
                };
                const stepMs = Math.min(500, remainingMs);
                await this.delayFn(stepMs);
                remainingMs -= stepMs;
              }
            }
          }

          this.autonomousState = {
            ...this.autonomousState,
            currentStep: 'applying',
            cooldownSecondsRemaining: null,
            lastMessage: `Retrying ${job.title} at ${job.company} after pacing cooldown...`,
            updatedAt: this.nowFn().toISOString(),
          };
          processed = await this.processNext({
            queueItemId: processed.item.id,
            bypassWorkingHours: true,
            ignoreDelay: true,
          });
        }

        const item = processed.item;
        let outcome: AutonomousApplyOutcome = 'applied';
        let msg = processed.blockedReason ?? 'Application processed.';

        if (!item) {
          outcome = 'skipped';
          this.autonomousState.skippedCount = (this.autonomousState.skippedCount ?? 0) + 1;
        } else if (item.status === 'succeeded') {
          outcome = 'applied';
          msg = `Applied to ${job.company} with ${Math.round(doc.atsScore)}/100 ATS resume.`;
          this.autonomousState.appliedCount += 1;
        } else if (item.status === 'dry_run') {
          outcome = 'dry_run';
          msg = `Prepared ${Math.round(doc.atsScore)}/100 ATS application for ${job.company} (preview mode).`;
          this.autonomousState.appliedCount += 1;
          this.db
            .update(jobsTable)
            .set({ status: 'applied' })
            .where(eq(jobsTable.id, job.id))
            .run();
        } else if (item.status === 'review_pending' || item.status === 'needs_human') {
          const isRealUnansweredQuestion =
            item.status === 'needs_human' &&
            Boolean(item.pendingQuestion) &&
            item.pendingQuestion?.fieldType !== 'confirm_submit';

          outcome = 'needs_human';
          this.autonomousState.needsAttentionCount += 1;
          if (isRealUnansweredQuestion) {
            msg = item.pendingQuestion?.question
              ? `Needs one-time answer: ${item.pendingQuestion.question}`
              : item.humanPrompt || 'One quick answer needed to continue.';
          } else {
            msg =
              item.lastError ||
              item.humanPrompt ||
              item.pendingQuestion?.question ||
              'Manual review needed to complete this application.';
          }
        } else if (
          item.status === 'cancelled' ||
          (item.status === 'queued' &&
            !processed.processed &&
            /^rate_limit:/i.test(item.lastError ?? ''))
        ) {
          outcome = 'skipped';
          this.autonomousState.skippedCount = (this.autonomousState.skippedCount ?? 0) + 1;
          msg =
            item.lastError ||
            processed.blockedReason ||
            (item.status === 'queued'
              ? 'Requeued cleanly for per-domain pacing.'
              : 'Skipped cleanly (closed or duplicate).');
        } else {
          outcome = 'failed';
          this.autonomousState.failedCount += 1;
          msg = item.lastError || processed.blockedReason || 'Application attempt failed.';
        }

        const resultEntry: AutonomousApplyResultItem = {
          jobId: job.id,
          title: job.title,
          company: job.company,
          outcome,
          message: msg,
          timestamp: this.nowFn().toISOString(),
          applyUrl: item?.applyUrl || job.applyUrl || job.canonicalUrl,
          atsScore: Math.round(doc.atsScore),
          documentVersionId: doc.id,
          queueItemId: item?.id ?? queued.id,
        };

        const nextProcessed = this.autonomousState.processedCount + 1;
        this.autonomousState = {
          ...this.autonomousState,
          processedCount: nextProcessed,
          remainingCount: Math.max(0, this.autonomousState.totalEligible - nextProcessed),
          lastMessage: `${job.company}: ${msg}`,
          updatedAt: this.nowFn().toISOString(),
          recentResults: [resultEntry, ...this.autonomousState.recentResults].slice(0, 20),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const resultEntry: AutonomousApplyResultItem = {
          jobId: job.id,
          title: job.title,
          company: job.company,
          outcome: 'failed',
          message,
          timestamp: this.nowFn().toISOString(),
          applyUrl: job.applyUrl || job.canonicalUrl,
        };
        const nextProcessed = this.autonomousState.processedCount + 1;
        this.autonomousState = {
          ...this.autonomousState,
          processedCount: nextProcessed,
          failedCount: this.autonomousState.failedCount + 1,
          remainingCount: Math.max(0, this.autonomousState.totalEligible - nextProcessed),
          lastMessage: `${job.company}: ${message}`,
          updatedAt: this.nowFn().toISOString(),
          recentResults: [resultEntry, ...this.autonomousState.recentResults].slice(0, 20),
        };
      } finally {
        activeJobRejectionHandler = null;
        activeJob = null;
      }

      // Smooth pacing between jobs while checking stop signal
      if (pacingMs > 0 && !this.autonomousStopRequested) {
        this.autonomousState.currentStep = 'pacing';
        await this.delayFn(pacingMs);
      }
    }

    const doneIso = this.nowFn().toISOString();
    const skippedCount = this.autonomousState.skippedCount ?? 0;
    this.autonomousState = {
      ...this.autonomousState,
      running: false,
      currentStep: this.autonomousStopRequested ? 'stopped' : 'completed',
      currentJobId: null,
      currentJobTitle: null,
      currentCompany: null,
      cooldownSecondsRemaining: null,
      remainingCount: 0,
      lastMessage: this.autonomousStopRequested
        ? 'Auto-Apply stopped by user.'
        : `Auto-Apply finished: ${this.autonomousState.appliedCount} applied, ${skippedCount} skipped, ${this.autonomousState.needsAttentionCount} need review, ${this.autonomousState.failedCount} failed.`,
      updatedAt: doneIso,
    };
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
      this.persistRunCursor({
        runId,
        lastAttemptedJobId: null,
        lastAttemptStartedAt: null,
      });
    }
  }

  async applySingleCustom(params: {
    jobId: number;
    templateId?: ResumeTemplateId;
    customAngle?: string;
    customCoverLetter?: string;
    dryRun?: boolean;
  }): Promise<{
    queueItem: ApplyQueueItemRecord;
    documentVersionId: number;
    atsScore: number;
    message: string;
  }> {
    const templateId: ResumeTemplateId = params.templateId ?? 'classic-ats';
    let doc = await this.documentGenerator.generateForJob({
      jobId: params.jobId,
      templateId,
      customInstructions: params.customAngle?.trim() ?? '',
      maxIterations: 3,
    });

    if (params.customCoverLetter && params.customCoverLetter.trim().length >= 40) {
      doc = await this.documentGenerator.saveManualEdit({
        jobId: params.jobId,
        templateId,
        resumeContent: doc.resumeContent,
        coverLetterText: params.customCoverLetter.trim(),
      });
    }

    if (!doc.approved) {
      doc = this.documentGenerator.approveVersion(doc.id);
    }

    const settings = this.settingsStore.getSettings();
    const queued = this.enqueue({
      jobId: params.jobId,
      documentVersionId: doc.id,
      mode: 'auto',
      dryRun: params.dryRun ?? settings.applyDryRun,
      priority: 95,
    });

    const processed = await this.processNext({
      queueItemId: queued.id,
      bypassWorkingHours: true,
      ignoreDelay: true,
    });

    const finalItem = processed.item ?? queued;
    if (finalItem.status === 'dry_run' || finalItem.status === 'succeeded') {
      this.db
        .update(jobsTable)
        .set({ status: 'applied' })
        .where(eq(jobsTable.id, params.jobId))
        .run();
    }

    const summaryMsg =
      finalItem.status === 'succeeded'
        ? `Custom application submitted (ATS ${Math.round(doc.atsScore)}/100).`
        : finalItem.status === 'dry_run'
          ? `Custom application verified in preview mode (ATS ${Math.round(doc.atsScore)}/100).`
          : finalItem.status === 'needs_human' || finalItem.status === 'review_pending'
            ? finalItem.humanPrompt || 'Tailored resume ready; external portal requires direct submission.'
            : finalItem.lastError || processed.blockedReason || 'Application queued.';

    return {
      queueItem: finalItem,
      documentVersionId: doc.id,
      atsScore: doc.atsScore,
      message: summaryMsg,
    };
  }

  async testSmtpConfiguration(): Promise<{ ok: boolean; message: string }> {
    const settings = this.settingsStore.getSettings();
    if (settings.emailTransport === 'gmail_api') {
      const token = this.settingsStore.getSecret('gmail_access_token');
      if (!token) {
        return { ok: false, message: 'Gmail API token not saved in Secrets Vault.' };
      }
      return { ok: true, message: 'Gmail OAuth Bearer token is stored in encrypted vault.' };
    }

    const pass = this.settingsStore.getSecret('smtp_password');
    if (!settings.smtpHost || !settings.smtpUser || !pass) {
      return {
        ok: false,
        message: 'Configure SMTP Host, SMTP Username, and SMTP Password first.',
      };
    }

    try {
      const nodemailer = await import('nodemailer');
      const transporter = nodemailer.createTransport({
        host: settings.smtpHost,
        port: settings.smtpPort,
        secure: settings.smtpSecure,
        auth: { user: settings.smtpUser, pass },
      });
      await transporter.verify();
      return {
        ok: true,
        message: `SMTP connection verified (${settings.smtpHost}:${settings.smtpPort}).`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export { defaultSendEmail };
