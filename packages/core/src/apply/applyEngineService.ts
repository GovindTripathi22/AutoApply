import fs from 'fs';
import path from 'path';
import { desc, eq } from 'drizzle-orm';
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
  documentVersionsTable,
  jobsTable,
} from '../db/schema';
import type { DiscoveryService } from '../discovery/discoveryService';
import type { DocumentGeneratorService } from '../documents';
import { createLlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import type { ProjectVaultService } from '../vault/projectService';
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
import type { ApplyStrategy, EmailSendFn } from './types';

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
  private readonly delayFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => Date;
  private readonly sendEmailFn?: EmailSendFn;

  // Autonomous one-by-one Auto-Apply state (runs continuously until stopped or all eligible jobs are processed)
  private autonomousStopRequested = false;
  private autonomousPromise: Promise<void> | null = null;
  private autonomousState: AutonomousApplyStatus = {
    running: false,
    currentStep: 'idle',
    totalEligible: 0,
    processedCount: 0,
    appliedCount: 0,
    needsAttentionCount: 0,
    failedCount: 0,
    currentJobId: null,
    currentJobTitle: null,
    currentCompany: null,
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

    this.strategies = options.strategies ?? [
      new EmailApplyStrategy(),
      new BoardEasyApplyStrategy(),
      new AtsFormStrategy(),
      new FallbackBrowserStrategy(),
    ];

    this.resumeInterruptedOnStartup();
  }

  /**
   * Recover any items left in 'running' state after a crash or app restart.
   */
  resumeInterruptedOnStartup(): number {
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
    }
    return stale.length;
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
    if (job.status === 'closed') {
      throw new Error(`Cannot queue closed job "${job.title}" at ${job.company}.`);
    }

    const docs = this.resolveDocumentVersion(input.jobId, input.documentVersionId);
    const sourceKey = classifyJobSourceKey(job);
    const mode = input.mode ?? settings.applyModeBySource[sourceKey] ?? 'review_first';
    const dryRun = input.dryRun ?? settings.applyDryRun;
    const companyRoleKey = normalizeCompanyRoleKey(job.company, job.title);

    if (!dryRun) {
      const dup = hasDuplicateCompanyRoleApplication(this.db, companyRoleKey);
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
      const dup = hasDuplicateCompanyRoleApplication(this.db, row.companyRoleKey, row.id);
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
    }

    // Mark running
    const attemptCount = row.attemptCount + 1;
    this.db
      .update(applyQueueTable)
      .set({
        status: 'running',
        attemptCount,
        updatedAt: nowIso,
      })
      .where(eq(applyQueueTable.id, row.id))
      .run();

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

    const strategy =
      this.strategies.find((s) => s.canHandle(job, sourceKey)) ??
      this.strategies[this.strategies.length - 1];

    const previousFilled = safeJsonParse<Record<string, string>>(row.filledFieldsJson, {});
    const humanAnswers: Record<string, string> = {};
    for (const [k, v] of Object.entries(previousFilled)) {
      if (k.startsWith('__human_answer__:')) {
        humanAnswers[k.slice('__human_answer__:'.length)] = v;
      }
    }
    const approvedFinalSubmit = previousFilled.__approved_final_submit__ === 'true';

    try {
      const runStrategy = async () =>
        strategy.apply({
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
              createLlmProvider(this.settingsStore.getSettings().activeProvider, this.settingsStore, {
                logger: this.logger,
              }),
            logger: this.logger,
            screenshotsDir: this.screenshotsDir,
            sendEmailFn: this.sendEmailFn,
          },
        });

      // Route through rate limiter & audit log unless it's pure email strategy (which audits send_email directly)
      const outcome =
        strategy.id === 'email_apply'
          ? await runStrategy()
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
              runStrategy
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
    const canRetry = attemptCount < maxAttempts && !/rate limit|duplicate/i.test(message);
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
    if (!resolved.startsWith(allowedRoot)) {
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
  // Phase 9: Autonomous One-by-One Auto-Apply & Custom Single-Job Apply
  // ---------------------------------------------------------------------------

  getAutonomousStatus(): AutonomousApplyStatus {
    return {
      ...this.autonomousState,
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
      lastMessage: 'Auto-Apply stopped by user.',
      updatedAt: nowIso,
    };
    this.rateLimiter.recordAudit({
      actionType: 'apply',
      target: 'autonomous_auto_apply',
      status: 'succeeded',
      details: { event: 'stopped_by_user', appliedCount: this.autonomousState.appliedCount },
    });
    this.logger?.info('apply', 'Autonomous Auto-Apply stopped by user.');
    return this.getAutonomousStatus();
  }

  startAutonomous(options?: {
    dryRun?: boolean;
    maxJobs?: number;
    pacingMs?: number;
  }): AutonomousApplyStatus {
    const settings = this.settingsStore.getSettings();
    if (settings.applyKillSwitch) {
      throw new Error('Emergency Stop (Kill Switch) is active. Turn it off in Settings before starting Auto-Apply.');
    }

    if (this.autonomousState.running) {
      return this.getAutonomousStatus();
    }

    const eligibleJobs = this.db
      .select()
      .from(jobsTable)
      .orderBy(desc(jobsTable.matchScore), desc(jobsTable.id))
      .all()
      .filter((j) => j.hardFilterPassed === 1 && j.status === 'eligible');

    const candidateJobs = eligibleJobs.filter((j) => {
      const dup = hasDuplicateCompanyRoleApplication(
        this.db,
        normalizeCompanyRoleKey(j.company, j.title)
      );
      return !dup.duplicate;
    });

    const maxJobs = options?.maxJobs ?? candidateJobs.length;
    const targetJobs = candidateJobs.slice(0, maxJobs);
    const nowIso = this.nowFn().toISOString();

    if (targetJobs.length === 0) {
      this.autonomousState = {
        running: false,
        currentStep: 'completed',
        totalEligible: 0,
        processedCount: 0,
        appliedCount: 0,
        needsAttentionCount: 0,
        failedCount: 0,
        currentJobId: null,
        currentJobTitle: null,
        currentCompany: null,
        lastMessage: 'All currently eligible jobs have already been applied to.',
        startedAt: nowIso,
        updatedAt: nowIso,
        recentResults: [],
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
      needsAttentionCount: 0,
      failedCount: 0,
      currentJobId: targetJobs[0].id,
      currentJobTitle: targetJobs[0].title,
      currentCompany: targetJobs[0].company,
      lastMessage: `Auto-Apply started across ${targetJobs.length} eligible job(s)...`,
      startedAt: nowIso,
      updatedAt: nowIso,
      recentResults: [],
    };

    this.rateLimiter.recordAudit({
      actionType: 'apply',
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

  private async runAutonomousLoop(
    jobsList: Array<typeof jobsTable.$inferSelect>,
    dryRun: boolean,
    pacingMs: number
  ): Promise<void> {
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
          lastMessage: reason,
          updatedAt: this.nowFn().toISOString(),
        };
        return;
      }

      const nowIso = this.nowFn().toISOString();
      this.autonomousState = {
        ...this.autonomousState,
        currentStep: 'tailoring',
        currentJobId: job.id,
        currentJobTitle: job.title,
        currentCompany: job.company,
        lastMessage: `Tailoring ATS resume & cover letter for ${job.title} at ${job.company}...`,
        updatedAt: nowIso,
      };

      try {
        // 1. Ensure tailored document exists & auto-approve
        let existingDocs = this.documentGenerator.listForJob(job.id);
        let doc = existingDocs[0];
        if (!doc) {
          doc = await this.documentGenerator.generateForJob({
            jobId: job.id,
            templateId: 'classic-ats',
            maxIterations: 1,
          });
        }
        if (!doc.approved) {
          doc = this.documentGenerator.approveVersion(doc.id);
        }

        if (this.autonomousStopRequested) {
          this.autonomousState.running = false;
          this.autonomousState.currentStep = 'stopped';
          return;
        }

        // 2. Apply autonomously in 'auto' mode (no per-job human review gate)
        this.autonomousState = {
          ...this.autonomousState,
          currentStep: 'applying',
          lastMessage: `Applying autonomously to ${job.title} at ${job.company}...`,
          updatedAt: this.nowFn().toISOString(),
        };

        const queued = this.enqueue({
          jobId: job.id,
          documentVersionId: doc.id,
          mode: 'auto',
          dryRun,
          priority: 80,
        });

        const processed = await this.processNext({
          queueItemId: queued.id,
          bypassWorkingHours: true,
          ignoreDelay: true,
        });

        const item = processed.item;
        let outcome: AutonomousApplyOutcome = 'applied';
        let msg = processed.blockedReason ?? 'Application processed.';

        if (!item) {
          outcome = 'skipped';
        } else if (item.status === 'succeeded') {
          outcome = 'applied';
          msg = `Submitted application to ${job.company}.`;
          this.autonomousState.appliedCount += 1;
        } else if (item.status === 'dry_run') {
          outcome = 'dry_run';
          msg = `Prepared & verified application for ${job.company} (preview mode).`;
          this.autonomousState.appliedCount += 1;
          // Mark job applied in preview/dry-run tracking so user sees progress cleanly
          this.db
            .update(jobsTable)
            .set({ status: 'applied' })
            .where(eq(jobsTable.id, job.id))
            .run();
        } else if (item.status === 'needs_human') {
          // If CAPTCHA / login challenge safety rail tripped, pause safely and alert user
          if (item.humanPrompt && /captcha|otp|login|unusual/i.test(item.humanPrompt)) {
            this.autonomousState.needsAttentionCount += 1;
            const entry: AutonomousApplyResultItem = {
              jobId: job.id,
              title: job.title,
              company: job.company,
              outcome: 'needs_human',
              message: item.humanPrompt,
              timestamp: this.nowFn().toISOString(),
            };
            this.autonomousState = {
              ...this.autonomousState,
              running: false,
              currentStep: 'paused_safety',
              processedCount: this.autonomousState.processedCount + 1,
              lastMessage: `Safety rail paused Auto-Apply: ${item.humanPrompt}`,
              updatedAt: this.nowFn().toISOString(),
              recentResults: [entry, ...this.autonomousState.recentResults].slice(0, 20),
            };
            return;
          }
          outcome = 'needs_human';
          this.autonomousState.needsAttentionCount += 1;
          msg = item.humanPrompt || 'Form pre-filled; awaiting quick check in Apply Queue.';
        } else if (item.status === 'cancelled') {
          outcome = 'skipped';
          msg = item.lastError || processed.blockedReason || 'Skipped by safety rail.';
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
        };

        this.autonomousState = {
          ...this.autonomousState,
          processedCount: this.autonomousState.processedCount + 1,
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
        };
        this.autonomousState = {
          ...this.autonomousState,
          processedCount: this.autonomousState.processedCount + 1,
          failedCount: this.autonomousState.failedCount + 1,
          lastMessage: `${job.company}: ${message}`,
          updatedAt: this.nowFn().toISOString(),
          recentResults: [resultEntry, ...this.autonomousState.recentResults].slice(0, 20),
        };
      }

      // Smooth pacing between jobs while checking stop signal
      if (pacingMs > 0 && !this.autonomousStopRequested) {
        this.autonomousState.currentStep = 'pacing';
        await this.delayFn(pacingMs);
      }
    }

    const doneIso = this.nowFn().toISOString();
    this.autonomousState = {
      ...this.autonomousState,
      running: false,
      currentStep: this.autonomousStopRequested ? 'stopped' : 'completed',
      currentJobId: null,
      currentJobTitle: null,
      currentCompany: null,
      lastMessage: this.autonomousStopRequested
        ? 'Auto-Apply stopped by user.'
        : `Auto-Apply finished: ${this.autonomousState.appliedCount} applied, ${this.autonomousState.needsAttentionCount} need review, ${this.autonomousState.failedCount} failed.`,
      updatedAt: doneIso,
    };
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
      maxIterations: 2,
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
          : finalItem.status === 'needs_human'
            ? finalItem.humanPrompt || 'Form prepared; needs quick confirmation in Apply Queue.'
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
