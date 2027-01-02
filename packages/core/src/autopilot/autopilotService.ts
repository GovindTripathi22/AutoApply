import { desc, eq } from 'drizzle-orm';
import type {
  AutopilotRunState,
  AutopilotStage,
  AutopilotStatusSummary,
  AutopilotTaskRecord,
  AutopilotTaskStatus,
  DashboardSnapshot,
  DocumentVersionRecord,
  InboxNotificationAlert,
  ResumeTemplateId,
  ReviewQueuePackageItem,
  TailoredResumeContent,
} from '@autoapply/shared';
import type { ApplyEngineService } from '../apply';
import type { AutoApplyDb } from '../db/client';
import {
  applicationsTable,
  applyQueueTable,
  autopilotStateTable,
  autopilotTasksTable,
  documentVersionsTable,
  jobsTable,
} from '../db/schema';
import { hasDuplicateCompanyRoleApplication, normalizeCompanyRoleKey } from '../apply/safetyRails';
import type { DiscoveryService } from '../discovery/discoveryService';
import type { DocumentGeneratorService } from '../documents';
import type { InboxTrackerService } from '../inbox';
import type { StructuredLogger } from '../logger';
import type { MatchingEngineService } from '../matching/matchingService';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import { buildDashboardSnapshot } from './dashboardMetrics';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class AutopilotService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly discoveryService: DiscoveryService;
  private readonly matchingEngine: MatchingEngineService;
  private readonly documentGenerator: DocumentGeneratorService;
  private readonly applyEngine: ApplyEngineService;
  private readonly inboxTracker: InboxTrackerService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly logger?: StructuredLogger;
  private readonly onNativeNotification?: (alert: InboxNotificationAlert) => void;
  private readonly nowFn: () => Date;

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activeWorkers = 0;
  private recoveredOnStartupCount = 0;
  private cycleInFlight = false;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    discoveryService: DiscoveryService;
    matchingEngine: MatchingEngineService;
    documentGenerator: DocumentGeneratorService;
    applyEngine: ApplyEngineService;
    inboxTracker: InboxTrackerService;
    rateLimiter: AuditAndRateLimiter;
    logger?: StructuredLogger;
    onNativeNotification?: (alert: InboxNotificationAlert) => void;
    nowFn?: () => Date;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.discoveryService = options.discoveryService;
    this.matchingEngine = options.matchingEngine;
    this.documentGenerator = options.documentGenerator;
    this.applyEngine = options.applyEngine;
    this.inboxTracker = options.inboxTracker;
    this.rateLimiter = options.rateLimiter;
    this.logger = options.logger;
    this.onNativeNotification = options.onNativeNotification;
    this.nowFn = options.nowFn ?? (() => new Date());

    this.ensureStateRow();
  }

  private ensureStateRow(): typeof autopilotStateTable.$inferSelect {
    const existing = this.db
      .select()
      .from(autopilotStateTable)
      .where(eq(autopilotStateTable.id, 1))
      .get();
    if (existing) return existing;

    const nowIso = this.nowFn().toISOString();
    return this.db
      .insert(autopilotStateTable)
      .values({
        id: 1,
        status: 'idle',
        lastHeartbeatAt: null,
        lastCycleAt: null,
        pausedReason: null,
        updatedAt: nowIso,
      })
      .returning()
      .get();
  }

  private updateStateRow(patch: Partial<typeof autopilotStateTable.$inferInsert>): void {
    this.ensureStateRow();
    this.db
      .update(autopilotStateTable)
      .set({
        ...patch,
        updatedAt: this.nowFn().toISOString(),
      })
      .where(eq(autopilotStateTable.id, 1))
      .run();
  }

  private emitAttentionNotification(title: string, body: string, kind: 'attention' | 'failure'): void {
    const settings = this.settingsStore.getSettings();
    if (!settings.notificationsEnabled) return;
    if (kind === 'attention' && !settings.notifyOnAttentionNeeded) return;
    if (kind === 'failure' && !settings.notifyOnApplyFailure) return;

    this.onNativeNotification?.({
      emailId: 0,
      applicationId: null,
      classification: 'other',
      title,
      body,
    });
  }

  /**
   * Recover interrupted running tasks after app restart or system wake from sleep.
   */
  recoverOnStartupOrWake(): { recoveredTasks: number; wakeGapDetected: boolean } {
    const state = this.ensureStateRow();
    const settings = this.settingsStore.getSettings();
    const now = this.nowFn();
    const nowIso = now.toISOString();

    const runningTasks = this.db
      .select()
      .from(autopilotTasksTable)
      .where(eq(autopilotTasksTable.status, 'running'))
      .all();

    for (const task of runningTasks) {
      this.db
        .update(autopilotTasksTable)
        .set({
          status: 'queued',
          nextRunAt: nowIso,
          lastError: 'Recovered interrupted task after restart or system wake.',
          updatedAt: nowIso,
        })
        .where(eq(autopilotTasksTable.id, task.id))
        .run();
    }

    const applyRecovered = this.applyEngine.resumeInterruptedOnStartup();
    const totalRecovered = runningTasks.length + applyRecovered;

    let wakeGapDetected = false;
    if (state.status === 'running' && state.lastHeartbeatAt) {
      const gapMs = now.getTime() - new Date(state.lastHeartbeatAt).getTime();
      const thresholdMs = Math.max(120_000, settings.autopilotPollSeconds * 2 * 1000);
      if (gapMs > thresholdMs) {
        wakeGapDetected = true;
      }
    }

    this.recoveredOnStartupCount += totalRecovered;

    if (totalRecovered > 0 || wakeGapDetected) {
      this.logger?.info('autopilot', 'Recovered durable queue state after restart/wake', {
        recoveredAutopilotTasks: runningTasks.length,
        recoveredApplyQueue: applyRecovered,
        wakeGapDetected,
      });
      this.updateStateRow({ lastHeartbeatAt: nowIso });
    }

    return { recoveredTasks: totalRecovered, wakeGapDetected };
  }

  recoverAndStartIfActive(): void {
    this.recoverOnStartupOrWake();
    const state = this.ensureStateRow();
    const settings = this.settingsStore.getSettings();
    if (state.status === 'running' || settings.autopilotEnabled) {
      this.updateStateRow({ status: 'running', pausedReason: null });
      this.ensurePollingTimer();
    }
  }

  handleSystemWake(): void {
    const res = this.recoverOnStartupOrWake();
    const state = this.ensureStateRow();
    if (state.status === 'running') {
      this.logger?.info('autopilot', 'System wake detected — resuming active Autopilot loop', res);
      this.ensurePollingTimer();
      void this.runCycleNow({ includeDiscovery: false, includeTracking: true, maxTasks: 10 });
    }
  }

  private ensurePollingTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    const settings = this.settingsStore.getSettings();
    const intervalMs = Math.max(15_000, settings.autopilotPollSeconds * 1000);
    this.pollTimer = setInterval(() => {
      const currentState = this.ensureStateRow();
      if (currentState.status !== 'running') return;
      void this.runCycleNow();
    }, intervalMs);
  }

  stopPollingTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  getStatus(): AutopilotStatusSummary {
    const state = this.ensureStateRow();
    const settings = this.settingsStore.getSettings();
    const allTasks = this.db.select().from(autopilotTasksTable).all();
    const todayPrefix = this.nowFn().toISOString().slice(0, 10);

    return {
      state: state.status as AutopilotRunState,
      activeWorkers: this.activeWorkers,
      concurrencyLimit: settings.autopilotConcurrency,
      queuedCount: allTasks.filter((t) => t.status === 'queued').length,
      runningCount: allTasks.filter((t) => t.status === 'running').length,
      pausedCount: allTasks.filter((t) => t.status === 'paused').length,
      completedTodayCount: allTasks.filter(
        (t) => t.status === 'completed' && t.completedAt?.slice(0, 10) === todayPrefix
      ).length,
      failedCount: allTasks.filter((t) => t.status === 'failed').length,
      lastCycleAt: state.lastCycleAt ?? null,
      lastHeartbeatAt: state.lastHeartbeatAt ?? null,
      pausedReason: state.pausedReason ?? null,
      recoveredAfterRestartOrSleep: this.recoveredOnStartupCount,
    };
  }

  listTasks(options?: {
    status?: string;
    stage?: string;
    limit?: number;
  }): AutopilotTaskRecord[] {
    const rows = this.db
      .select()
      .from(autopilotTasksTable)
      .orderBy(desc(autopilotTasksTable.id))
      .all();
    const jobsById = new Map(this.db.select().from(jobsTable).all().map((j) => [j.id, j]));

    return rows
      .filter((r) => (!options?.status || options.status === 'all' ? true : r.status === options.status))
      .filter((r) => (!options?.stage || options.stage === 'all' ? true : r.stage === options.stage))
      .slice(0, options?.limit ?? 100)
      .map((row) => {
        const job = row.jobId ? jobsById.get(row.jobId) : undefined;
        return {
          id: row.id,
          jobId: row.jobId ?? null,
          jobTitle: job?.title ?? null,
          jobCompany: job?.company ?? null,
          stage: row.stage as AutopilotStage,
          status: row.status as AutopilotTaskStatus,
          attemptCount: row.attemptCount,
          maxAttempts: row.maxAttempts,
          nextRunAt: row.nextRunAt,
          lastError: row.lastError ?? null,
          payload: safeJsonParse<Record<string, unknown>>(row.payloadJson, {}),
          result: safeJsonParse<Record<string, unknown>>(row.resultJson, {}),
          startedAt: row.startedAt ?? null,
          completedAt: row.completedAt ?? null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      });
  }

  enqueueStageTask(
    stage: AutopilotStage,
    jobId: number | null,
    payload: Record<string, unknown> = {}
  ): AutopilotTaskRecord | null {
    const existing = this.db
      .select()
      .from(autopilotTasksTable)
      .all()
      .find(
        (t) =>
          t.stage === stage &&
          (t.jobId ?? null) === jobId &&
          (t.status === 'queued' || t.status === 'running' || t.status === 'paused')
      );

    if (existing) return null;

    const settings = this.settingsStore.getSettings();
    const nowIso = this.nowFn().toISOString();
    const maxAttempts = Math.max(1, settings.autopilotMaxRetries + 1);

    const inserted = this.db
      .insert(autopilotTasksTable)
      .values({
        jobId,
        stage,
        status: 'queued',
        attemptCount: 0,
        maxAttempts,
        nextRunAt: nowIso,
        payloadJson: JSON.stringify(payload),
        resultJson: '{}',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning()
      .get();

    const job = jobId
      ? this.db.select().from(jobsTable).where(eq(jobsTable.id, jobId)).get()
      : undefined;

    return {
      id: inserted.id,
      jobId: inserted.jobId ?? null,
      jobTitle: job?.title ?? null,
      jobCompany: job?.company ?? null,
      stage: inserted.stage as AutopilotStage,
      status: inserted.status as AutopilotTaskStatus,
      attemptCount: inserted.attemptCount,
      maxAttempts: inserted.maxAttempts,
      nextRunAt: inserted.nextRunAt,
      lastError: inserted.lastError ?? null,
      payload,
      result: {},
      startedAt: null,
      completedAt: null,
      createdAt: inserted.createdAt,
      updatedAt: inserted.updatedAt,
    };
  }

  async start(options?: { runCycleImmediately?: boolean }): Promise<AutopilotStatusSummary> {
    const settings = this.settingsStore.getSettings();
    if (settings.applyKillSwitch) {
      this.settingsStore.updateSettings({ applyKillSwitch: false });
    }
    this.settingsStore.updateSettings({ autopilotEnabled: true });

    // Re-queue any paused tasks
    const nowIso = this.nowFn().toISOString();
    const paused = this.db
      .select()
      .from(autopilotTasksTable)
      .where(eq(autopilotTasksTable.status, 'paused'))
      .all();
    for (const row of paused) {
      this.db
        .update(autopilotTasksTable)
        .set({ status: 'queued', nextRunAt: nowIso, updatedAt: nowIso })
        .where(eq(autopilotTasksTable.id, row.id))
        .run();
    }

    this.updateStateRow({
      status: 'running',
      pausedReason: null,
      lastHeartbeatAt: nowIso,
    });
    this.ensurePollingTimer();
    this.logger?.info('autopilot', 'Autopilot started');
    this.rateLimiter.recordAudit({
      actionType: 'autopilot_cycle',
      target: 'autopilot:start',
      status: 'succeeded',
    });

    if (options?.runCycleImmediately !== false) {
      await this.runCycleNow({ includeDiscovery: true, includeTracking: true, maxTasks: 12 });
    }

    return this.getStatus();
  }

  pause(reason?: string): AutopilotStatusSummary {
    this.stopPollingTimer();
    const nowIso = this.nowFn().toISOString();
    const queued = this.db
      .select()
      .from(autopilotTasksTable)
      .where(eq(autopilotTasksTable.status, 'queued'))
      .all();

    for (const row of queued) {
      this.db
        .update(autopilotTasksTable)
        .set({ status: 'paused', updatedAt: nowIso })
        .where(eq(autopilotTasksTable.id, row.id))
        .run();
    }

    this.updateStateRow({
      status: 'paused',
      pausedReason: reason ?? 'Paused by user.',
      lastHeartbeatAt: nowIso,
    });
    this.logger?.info('autopilot', 'Autopilot paused', { reason: reason ?? 'user' });
    this.rateLimiter.recordAudit({
      actionType: 'autopilot_cycle',
      target: 'autopilot:pause',
      status: 'succeeded',
      details: { reason: reason ?? 'user', pausedTasks: queued.length },
    });
    return this.getStatus();
  }

  async resume(options?: { runCycleImmediately?: boolean }): Promise<AutopilotStatusSummary> {
    const nowIso = this.nowFn().toISOString();
    const paused = this.db
      .select()
      .from(autopilotTasksTable)
      .where(eq(autopilotTasksTable.status, 'paused'))
      .all();

    for (const row of paused) {
      this.db
        .update(autopilotTasksTable)
        .set({ status: 'queued', nextRunAt: nowIso, updatedAt: nowIso })
        .where(eq(autopilotTasksTable.id, row.id))
        .run();
    }

    this.settingsStore.updateSettings({ autopilotEnabled: true });
    this.updateStateRow({
      status: 'running',
      pausedReason: null,
      lastHeartbeatAt: nowIso,
    });
    this.ensurePollingTimer();
    this.logger?.info('autopilot', 'Autopilot resumed', { resumedTasks: paused.length });

    if (options?.runCycleImmediately !== false) {
      await this.runCycleNow({ includeDiscovery: false, includeTracking: true, maxTasks: 12 });
    }
    return this.getStatus();
  }

  stop(): AutopilotStatusSummary {
    this.stopPollingTimer();
    this.settingsStore.updateSettings({ autopilotEnabled: false });
    const nowIso = this.nowFn().toISOString();
    this.updateStateRow({
      status: 'stopped',
      pausedReason: null,
      lastHeartbeatAt: nowIso,
    });
    this.logger?.info('autopilot', 'Autopilot stopped');
    return this.getStatus();
  }

  retryTask(taskId: number): AutopilotTaskRecord {
    const row = this.db
      .select()
      .from(autopilotTasksTable)
      .where(eq(autopilotTasksTable.id, taskId))
      .get();
    if (!row) throw new Error(`Autopilot task #${taskId} not found.`);

    const nowIso = this.nowFn().toISOString();
    this.db
      .update(autopilotTasksTable)
      .set({
        status: 'queued',
        attemptCount: 0,
        nextRunAt: nowIso,
        lastError: null,
        completedAt: null,
        updatedAt: nowIso,
      })
      .where(eq(autopilotTasksTable.id, taskId))
      .run();

    const found = this.listTasks({ limit: 300 }).find((t) => t.id === taskId);
    if (!found) throw new Error(`Autopilot task #${taskId} not found after update.`);
    return found;
  }

  cancelTask(taskId: number): AutopilotTaskRecord {
    const row = this.db
      .select()
      .from(autopilotTasksTable)
      .where(eq(autopilotTasksTable.id, taskId))
      .get();
    if (!row) throw new Error(`Autopilot task #${taskId} not found.`);

    const nowIso = this.nowFn().toISOString();
    this.db
      .update(autopilotTasksTable)
      .set({
        status: 'cancelled',
        completedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(eq(autopilotTasksTable.id, taskId))
      .run();

    const found = this.listTasks({ limit: 300 }).find((t) => t.id === taskId);
    if (!found) throw new Error(`Autopilot task #${taskId} not found after cancel.`);
    return found;
  }

  seedPipelineTasks(options?: {
    includeDiscovery?: boolean;
    includeTracking?: boolean;
  }): number {
    let enqueued = 0;
    const jobs = this.db.select().from(jobsTable).all();
    const docs = this.db.select().from(documentVersionsTable).all();
    const queueRows = this.db.select().from(applyQueueTable).all();
    const apps = this.db.select().from(applicationsTable).all();

    if (options?.includeDiscovery) {
      if (this.enqueueStageTask('discover', null, { tier: 'all' })) enqueued++;
    }

    // Jobs needing matching
    for (const job of jobs) {
      if (job.status === 'discovered' && job.hardFilterPassed === 1) {
        if (this.enqueueStageTask('match', job.id)) enqueued++;
      }
    }

    // Eligible jobs needing tailoring or ATS check or apply
    const docsByJob = new Map<number, typeof docs>();
    for (const d of docs) {
      const list = docsByJob.get(d.jobId) ?? [];
      list.push(d);
      docsByJob.set(d.jobId, list);
    }

    const activeQueueJobIds = new Set(
      queueRows
        .filter((q) => !['cancelled', 'failed'].includes(q.status))
        .map((q) => q.jobId)
    );
    const appliedAppJobIds = new Set(
      apps
        .filter((a) =>
          ['applied', 'submitted', 'acknowledged', 'screening', 'interview', 'offer', 'rejected', 'ghosted'].includes(
            a.status
          )
        )
        .map((a) => a.jobId)
    );

    for (const job of jobs) {
      if (job.status !== 'eligible') continue;
      const jobDocs = (docsByJob.get(job.id) ?? []).sort((a, b) => b.versionNumber - a.versionNumber);
      const latestDoc = jobDocs[0];

      if (!latestDoc) {
        if (this.enqueueStageTask('tailor', job.id)) enqueued++;
        continue;
      }

      if (!latestDoc.approved) {
        if (this.enqueueStageTask('ats_check', job.id, { documentVersionId: latestDoc.id })) {
          enqueued++;
        }
        continue;
      }

      if (!activeQueueJobIds.has(job.id) && !appliedAppJobIds.has(job.id)) {
        const key = normalizeCompanyRoleKey(job.company, job.title, {
          location: job.location,
          externalId: job.externalId,
          applyUrl: job.applyUrl || job.url,
        });
        if (
          !hasDuplicateCompanyRoleApplication(this.db, key, undefined, {
            company: job.company,
            title: job.title,
            location: job.location,
            externalId: job.externalId,
            applyUrl: job.applyUrl || job.url,
            allowSimilarRoles: this.settingsStore.getSettings().allowSimilarRoles,
            now: this.nowFn(),
          }).duplicate
        ) {
          if (this.enqueueStageTask('apply', job.id, { documentVersionId: latestDoc.id })) {
            enqueued++;
          }
        }
      }
    }

    if (options?.includeTracking) {
      if (this.enqueueStageTask('track', null)) enqueued++;
    }

    return enqueued;
  }

  private async executeTask(taskRow: typeof autopilotTasksTable.$inferSelect): Promise<void> {
    const settings = this.settingsStore.getSettings();
    const now = this.nowFn();
    const nowIso = now.toISOString();
    const attemptCount = taskRow.attemptCount + 1;

    this.db
      .update(autopilotTasksTable)
      .set({
        status: 'running',
        attemptCount,
        startedAt: taskRow.startedAt ?? nowIso,
        updatedAt: nowIso,
      })
      .where(eq(autopilotTasksTable.id, taskRow.id))
      .run();

    this.activeWorkers++;
    try {
      let resultObj: Record<string, unknown> = {};

      switch (taskRow.stage as AutopilotStage) {
        case 'discover': {
          const summary = await this.discoveryService.syncNow({});
          const newMatchTasks = this.seedPipelineTasks({
            includeDiscovery: false,
            includeTracking: false,
          });
          resultObj = {
            fetchedCount: summary.fetchedCount,
            insertedCount: summary.insertedCount,
            scoredCount: summary.scoredCount,
            enqueuedNext: newMatchTasks,
          };
          break;
        }

        case 'match': {
          if (!taskRow.jobId) throw new Error('Match task missing jobId');
          const match = await this.matchingEngine.scoreJob(taskRow.jobId);
          if (match.eligibilityDecision === 'eligible') {
            this.enqueueStageTask('tailor', taskRow.jobId);
          }
          resultObj = {
            score: match.score,
            decision: match.eligibilityDecision,
          };
          break;
        }

        case 'tailor': {
          if (!taskRow.jobId) throw new Error('Tailor task missing jobId');
          const doc = await this.documentGenerator.generateForJob({ jobId: taskRow.jobId });
          this.enqueueStageTask('ats_check', taskRow.jobId, { documentVersionId: doc.id });
          resultObj = {
            documentVersionId: doc.id,
            atsScore: doc.atsScore,
            truthful: doc.truthfulness.passed,
          };
          break;
        }

        case 'ats_check': {
          if (!taskRow.jobId) throw new Error('ATS check task missing jobId');
          const versions = this.documentGenerator.listForJob(taskRow.jobId);
          const latest = versions[0];
          if (!latest) throw new Error(`No generated document version found for job #${taskRow.jobId}`);

          const jobRow = this.db.select().from(jobsTable).where(eq(jobsTable.id, taskRow.jobId)).get();
          const atsPassed = latest.atsScore >= settings.autopilotMinAtsScore;
          const truthPassed = latest.truthfulness.passed;

          if (atsPassed && truthPassed) {
            this.documentGenerator.approveVersion(latest.id);
            const queued = this.enqueueStageTask('apply', taskRow.jobId, {
              documentVersionId: latest.id,
            });
            resultObj = {
              approved: true,
              atsScore: latest.atsScore,
              enqueuedApply: Boolean(queued),
            };
          } else {
            this.emitAttentionNotification(
              'Document Needs Review',
              `${jobRow?.company ?? 'Job'} (${Math.round(latest.atsScore)} ATS) routed to Review Queue.`,
              'attention'
            );
            resultObj = {
              approved: false,
              atsScore: latest.atsScore,
              truthPassed,
              routedToReviewQueue: true,
            };
          }
          break;
        }

        case 'apply': {
          if (!taskRow.jobId) throw new Error('Apply task missing jobId');
          if (settings.applyKillSwitch) {
            throw new Error('Global Kill Switch is active; apply stage halted.');
          }
          const existingQueue = this.db
            .select()
            .from(applyQueueTable)
            .where(eq(applyQueueTable.jobId, taskRow.jobId))
            .all()
            .find((q) => !['cancelled', 'failed'].includes(q.status));

          const qItem =
            existingQueue ??
            this.applyEngine.enqueue({
              jobId: taskRow.jobId,
              priority: 60,
            });

          const processed = await this.applyEngine.processNext({
            queueItemId: qItem.id,
            ignoreDelay: true,
          });

          if (processed.item?.status === 'needs_human') {
            this.emitAttentionNotification(
              `Apply Needs Attention: ${processed.item.jobCompany}`,
              processed.item.humanPrompt ?? 'Manual input or CAPTCHA required.',
              'attention'
            );
          } else if (processed.item?.status === 'failed') {
            this.emitAttentionNotification(
              `Apply Failed: ${processed.item.jobCompany}`,
              processed.item.lastError ?? 'Apply execution failed.',
              'failure'
            );
          }

          resultObj = {
            queueItemId: qItem.id,
            processed: processed.processed,
            queueStatus: processed.item?.status ?? null,
            blockedReason: processed.blockedReason ?? null,
          };
          break;
        }

        case 'track': {
          const syncRes = await this.inboxTracker.syncNow({
            provider: 'auto',
            triggerAutoGhost: true,
          });
          resultObj = {
            syncedCount: syncRes.syncedCount,
            linkedCount: syncRes.linkedCount,
            ghostedCount: syncRes.ghostedCount,
          };
          break;
        }
      }

      const finishedIso = this.nowFn().toISOString();
      this.db
        .update(autopilotTasksTable)
        .set({
          status: 'completed',
          lastError: null,
          resultJson: JSON.stringify(resultObj),
          completedAt: finishedIso,
          updatedAt: finishedIso,
        })
        .where(eq(autopilotTasksTable.id, taskRow.id))
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failNow = this.nowFn();
      const failIso = failNow.toISOString();

      if (attemptCount < taskRow.maxAttempts) {
        const delaySec = settings.autopilotBackoffBaseSec * Math.pow(2, attemptCount - 1);
        const nextRunAt = new Date(failNow.getTime() + delaySec * 1000).toISOString();
        this.db
          .update(autopilotTasksTable)
          .set({
            status: 'queued',
            nextRunAt,
            lastError: msg,
            updatedAt: failIso,
          })
          .where(eq(autopilotTasksTable.id, taskRow.id))
          .run();
        this.logger?.warn('autopilot', `Task #${taskRow.id} (${taskRow.stage}) scheduled for retry`, {
          attemptCount,
          maxAttempts: taskRow.maxAttempts,
          nextRunAt,
          error: msg,
        });
      } else {
        this.db
          .update(autopilotTasksTable)
          .set({
            status: 'failed',
            lastError: msg,
            completedAt: failIso,
            updatedAt: failIso,
          })
          .where(eq(autopilotTasksTable.id, taskRow.id))
          .run();
        this.logger?.error('autopilot', `Task #${taskRow.id} (${taskRow.stage}) failed permanently`, {
          error: msg,
        });
        this.emitAttentionNotification(
          `Autopilot ${taskRow.stage} Failed`,
          msg,
          'failure'
        );
      }
    } finally {
      this.activeWorkers = Math.max(0, this.activeWorkers - 1);
    }
  }

  async runCycleNow(options?: {
    includeDiscovery?: boolean;
    includeTracking?: boolean;
    maxTasks?: number;
  }): Promise<{
    status: AutopilotStatusSummary;
    processedCount: number;
    enqueuedCount: number;
  }> {
    if (this.cycleInFlight) {
      return { status: this.getStatus(), processedCount: 0, enqueuedCount: 0 };
    }

    this.cycleInFlight = true;
    try {
      const state = this.ensureStateRow();
      const settings = this.settingsStore.getSettings();
      const nowIso = this.nowFn().toISOString();
      this.updateStateRow({ lastHeartbeatAt: nowIso });

      if (state.status === 'paused') {
        return { status: this.getStatus(), processedCount: 0, enqueuedCount: 0 };
      }

      if (settings.applyKillSwitch) {
        this.pause('Global Kill Switch is active.');
        return { status: this.getStatus(), processedCount: 0, enqueuedCount: 0 };
      }

      const enqueuedCount = this.seedPipelineTasks({
        includeDiscovery: options?.includeDiscovery ?? true,
        includeTracking: options?.includeTracking ?? true,
      });

      const maxTasks = options?.maxTasks ?? 15;
      let processedCount = 0;

      while (processedCount < maxTasks) {
        const currentState = this.ensureStateRow();
        if (currentState.status === 'paused' || currentState.status === 'stopped') break;

        const checkIso = this.nowFn().toISOString();
        const dueTasks = this.db
          .select()
          .from(autopilotTasksTable)
          .where(eq(autopilotTasksTable.status, 'queued'))
          .all()
          .filter((t) => t.nextRunAt <= checkIso)
          .sort((a, b) => a.id - b.id);

        if (dueTasks.length === 0) break;

        const batchLimit = Math.min(
          settings.autopilotConcurrency,
          maxTasks - processedCount,
          dueTasks.length
        );
        const batch = dueTasks.slice(0, batchLimit);
        await Promise.all(batch.map((task) => this.executeTask(task)));
        processedCount += batch.length;

        // Re-seed newly unlocked downstream stages during the same cycle
        this.seedPipelineTasks({ includeDiscovery: false, includeTracking: false });
      }

      const finishIso = this.nowFn().toISOString();
      this.updateStateRow({
        lastCycleAt: finishIso,
        lastHeartbeatAt: finishIso,
      });

      return {
        status: this.getStatus(),
        processedCount,
        enqueuedCount,
      };
    } finally {
      this.cycleInFlight = false;
    }
  }

  getDashboardSummary(): DashboardSnapshot {
    const settings = this.settingsStore.getSettings();
    const secrets = this.settingsStore.getSecretStatus();
    const autopilot = this.getStatus();
    const autopilotTasks = this.listTasks({ limit: 150 });
    const connectors = this.discoveryService.listConnectors();
    const logs = this.logger?.query({ level: 'all', search: '', limit: 30 }) ?? [];
    const auditLogs = this.rateLimiter.listAuditLogs(20);

    return buildDashboardSnapshot({
      db: this.db,
      settings,
      secrets,
      autopilot,
      autopilotTasks,
      connectors,
      logs,
      auditLogs,
      now: this.nowFn(),
    });
  }

  // Unified Side-by-Side Review Queue Methods

  listReviewPackages(): ReviewQueuePackageItem[] {
    const allJobs = this.discoveryService.listJobs({ includeClosed: false, limit: 300 });
    const queueData = this.applyEngine.listQueue({ limit: 200 });
    const docsByJob = new Map<number, DocumentVersionRecord[]>();
    for (const job of allJobs) {
      const versions = this.documentGenerator.listForJob(job.id);
      if (versions.length > 0) docsByJob.set(job.id, versions);
    }

    const queueByJobId = new Map(
      queueData.items
        .filter((q) => q.status === 'review_pending' || q.status === 'needs_human')
        .map((q) => [q.jobId, q])
    );

    const items: ReviewQueuePackageItem[] = [];
    const seenJobIds = new Set<number>();

    // 1. Apply approval items (review_pending)
    for (const q of queueData.items) {
      if (q.status !== 'review_pending') continue;
      const job = allJobs.find((j) => j.id === q.jobId);
      if (!job) continue;
      seenJobIds.add(job.id);
      const versions = docsByJob.get(job.id) ?? [];
      items.push({
        id: `apply-${q.id}`,
        jobId: job.id,
        reviewKind: 'apply_approval',
        job,
        matchResult: job.matchResult ?? this.matchingEngine.getCachedMatch(job.id),
        latestDocument: versions[0] ?? null,
        applyQueueItem: q,
        createdAt: q.createdAt,
      });
    }

    // 2. Borderline match jobs (`review_queue`)
    for (const job of allJobs) {
      if (job.status !== 'review_queue' || seenJobIds.has(job.id)) continue;
      seenJobIds.add(job.id);
      const versions = docsByJob.get(job.id) ?? [];
      items.push({
        id: `job-${job.id}`,
        jobId: job.id,
        reviewKind: 'borderline_match',
        job,
        matchResult: job.matchResult ?? this.matchingEngine.getCachedMatch(job.id),
        latestDocument: versions[0] ?? null,
        applyQueueItem: queueByJobId.get(job.id) ?? null,
        createdAt: job.discoveredAt,
      });
    }

    // 3. Unapproved tailored documents awaiting document_review (e.g., low ATS)
    for (const job of allJobs) {
      if (job.status !== 'eligible' || seenJobIds.has(job.id)) continue;
      const versions = docsByJob.get(job.id) ?? [];
      const latest = versions[0];
      if (!latest || latest.approved) continue;
      seenJobIds.add(job.id);
      items.push({
        id: `doc-${latest.id}`,
        jobId: job.id,
        reviewKind: 'document_review',
        job,
        matchResult: job.matchResult ?? this.matchingEngine.getCachedMatch(job.id),
        latestDocument: latest,
        applyQueueItem: queueByJobId.get(job.id) ?? null,
        createdAt: latest.createdAt,
      });
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async approveReviewPackage(input: {
    jobId: number;
    queueItemId?: number;
    enqueueApply?: boolean;
  }): Promise<{ ok: boolean }> {
    const jobRow = this.db.select().from(jobsTable).where(eq(jobsTable.id, input.jobId)).get();
    if (!jobRow) throw new Error(`Job #${input.jobId} not found.`);

    if (jobRow.status === 'review_queue') {
      this.discoveryService.setJobStatus(input.jobId, 'eligible');
    }

    const versions = this.documentGenerator.listForJob(input.jobId);
    const latestDoc = versions[0];
    if (latestDoc && !latestDoc.approved) {
      this.documentGenerator.approveVersion(latestDoc.id);
    }

    if (input.queueItemId !== undefined) {
      await this.applyEngine.submitHumanResponse({
        queueItemId: input.queueItemId,
        approveAutoSubmit: true,
        saveToAnswerBank: false,
      });
    } else if (input.enqueueApply !== false && latestDoc) {
      const existing = this.db
        .select()
        .from(applyQueueTable)
        .where(eq(applyQueueTable.jobId, input.jobId))
        .all()
        .find((q) => !['cancelled', 'failed'].includes(q.status));
      if (!existing && !this.settingsStore.getSettings().applyKillSwitch) {
        this.applyEngine.enqueue({
          jobId: input.jobId,
          documentVersionId: latestDoc.id,
          priority: 65,
        });
      }
    }

    return { ok: true };
  }

  async saveReviewEdit(input: {
    jobId: number;
    templateId: ResumeTemplateId;
    resumeContent: TailoredResumeContent;
    coverLetterText: string;
  }): Promise<DocumentVersionRecord> {
    return this.documentGenerator.saveManualEdit(input);
  }

  skipReviewPackage(input: { jobId: number; queueItemId?: number }): { ok: boolean } {
    if (input.queueItemId !== undefined) {
      this.applyEngine.cancel(input.queueItemId);
    }
    this.discoveryService.setJobStatus(input.jobId, 'skipped');
    return { ok: true };
  }
}
