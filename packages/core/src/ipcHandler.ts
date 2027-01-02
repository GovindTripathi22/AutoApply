import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import {
  IPC_CONTRACT,
  SaveManualDocumentsInputSchema,
  type IpcChannel,
  type IpcInput,
  type IpcOutput,
  type WorkspaceStats,
} from '@autoapply/shared';
import { createLlmProvider } from './llm';
import type { CoreRuntime } from './runtime';
import { NotFoundError } from './security/httpSecurity';
import { draftProjectFromGitHub, fetchGitHubRepos } from './vault/githubImporter';
import { parseResumeWithLlm } from './vault/resumeParser';

function resolveAppliedSchemaVersion(sqlite: CoreRuntime['dbCtx']['sqlite']): string {
  try {
    const countRow = sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM "__drizzle_migrations"')
      .get() as { cnt?: number } | undefined;
    const appliedCount = Number(countRow?.cnt ?? 0);
    if (appliedCount > 0) {
      const journalCandidates = [
        path.resolve(import.meta.dirname, 'db', 'migrations', 'meta', '_journal.json'),
        path.resolve(process.cwd(), 'packages', 'core', 'src', 'db', 'migrations', 'meta', '_journal.json'),
      ];
      for (const candidate of journalCandidates) {
        if (fs.existsSync(candidate)) {
          const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
            entries?: Array<{ idx?: number; tag?: string }>;
          };
          const entries = parsed.entries ?? [];
          const matched = entries[appliedCount - 1] ?? entries[entries.length - 1];
          if (matched?.tag) {
            return matched.tag;
          }
        }
      }
      const latestRow = sqlite
        .prepare('SELECT hash FROM "__drizzle_migrations" ORDER BY id DESC LIMIT 1')
        .get() as { hash?: string } | undefined;
      if (latestRow?.hash) {
        return `migration_${appliedCount}_${latestRow.hash.slice(0, 8)}`;
      }
    }
  } catch {
    // Fall back when __drizzle_migrations table is unavailable
  }
  return 'unknown';
}

export class IpcValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IpcValidationError';
  }
}

export async function dispatchIpc<C extends IpcChannel>(
  runtime: CoreRuntime,
  channel: C,
  rawInput?: unknown
): Promise<IpcOutput<C>> {
  const contract = IPC_CONTRACT[channel];
  if (!contract) {
    throw new IpcValidationError(`Unknown IPC channel: ${String(channel)}`);
  }

  const parsedInput = contract.input.safeParse(rawInput);
  if (!parsedInput.success) {
    const details = parsedInput.error.issues
      .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
      .join('; ');
    runtime.logger.warn('ipc', `Validation failed on ${channel}`, { details });
    throw new IpcValidationError(`Invalid payload for ${channel}: ${details}`);
  }

  const input = parsedInput.data as IpcInput<C>;
  let result: unknown;

  switch (channel) {
    case 'settings:get': {
      result = {
        settings: runtime.settingsStore.getSettings(),
        secrets: runtime.settingsStore.getSecretStatus(),
      };
      break;
    }

    case 'settings:update': {
      const patch = input as IpcInput<'settings:update'>;
      const settings = runtime.settingsStore.updateSettings(patch);
      if (typeof patch.runInBackgroundTray === 'boolean') {
        runtime.onTrayBackgroundChange?.(patch.runInBackgroundTray);
      }
      if (typeof patch.launchAtLogin === 'boolean') {
        runtime.onLaunchAtLoginChange?.(patch.launchAtLogin);
      }
      if (
        patch.matchEligibilityThreshold !== undefined ||
        patch.matchBorderlineThreshold !== undefined
      ) {
        runtime.matchingEngine.markAllMatchesStale();
      }
      if (
        patch.schedulerEnabled !== undefined ||
        patch.fastPollMinutes !== undefined ||
        patch.aggregatorPollMinutes !== undefined ||
        patch.browserPollMinutes !== undefined
      ) {
        if (settings.schedulerEnabled) {
          runtime.scheduler.restart();
        } else {
          runtime.scheduler.stop();
        }
      }
      if (patch.inboxPollEnabled !== undefined || patch.inboxPollMinutes !== undefined) {
        if (settings.inboxPollEnabled) {
          runtime.inboxTracker.restartPolling();
        } else {
          runtime.inboxTracker.stopPolling();
        }
      }
      runtime.applyEngine.invalidatePreRunGateCache();
      runtime.rateLimiter.recordAudit({
        actionType: 'settings_update',
        target: 'app_settings',
        status: 'succeeded',
        details: { updatedKeys: Object.keys(patch) },
      });
      result = {
        settings,
        secrets: runtime.settingsStore.getSecretStatus(),
      };
      break;
    }

    case 'settings:setSecret': {
      const payload = input as IpcInput<'settings:setSecret'>;
      runtime.settingsStore.setSecret(payload.key, payload.value);
      runtime.applyEngine.invalidatePreRunGateCache();
      result = runtime.settingsStore.getSecretStatus();
      break;
    }

    case 'llm:testConnection': {
      const payload = input as IpcInput<'llm:testConnection'>;
      const settings = runtime.settingsStore.getSettings();
      const provider = createLlmProvider(payload.provider, runtime.settingsStore, {
        logger: runtime.logger,
        ollamaBaseUrlOverride: payload.ollamaBaseUrl,
        modelOverride: payload.model,
      });

      const testResult = await runtime.rateLimiter.guardExternalAction(
        {
          actionType: 'llm_test_connection',
          target: `${payload.provider}:${payload.model ?? 'default'}`,
          limits: {
            maxPerMinute: Math.max(10, settings.maxExternalActionsPerMinute * 3),
            maxPerDay: Math.max(100, settings.maxExternalActionsPerDay * 5),
          },
        },
        () => provider.testConnection()
      );

      runtime.logger.log(
        testResult.ok ? 'info' : 'warn',
        'llm',
        `Test connection for ${payload.provider}: ${testResult.message}`,
        {
          provider: payload.provider,
          model: testResult.model,
          ok: testResult.ok,
          latencyMs: testResult.latencyMs,
        }
      );

      result = testResult;
      break;
    }

    case 'llm:generate': {
      const payload = input as IpcInput<'llm:generate'>;
      const settings = runtime.settingsStore.getSettings();
      const providerId = payload.provider ?? settings.activeProvider;
      const provider = createLlmProvider(providerId, runtime.settingsStore, {
        logger: runtime.logger,
      });

      const schema = payload.jsonSchemaDescription
        ? z.record(z.string(), z.unknown())
        : undefined;

      result = await runtime.rateLimiter.guardExternalAction(
        {
          actionType: 'llm_generate',
          target: providerId,
          limits: {
            maxPerMinute: Math.max(15, settings.maxExternalActionsPerMinute * 4),
            maxPerDay: Math.max(200, settings.maxExternalActionsPerDay * 10),
          },
        },
        () =>
          provider.generate(payload.prompt, schema, {
            systemInstruction: payload.systemInstruction,
          })
      );
      break;
    }

    case 'llm:embed': {
      const payload = input as IpcInput<'llm:embed'>;
      const settings = runtime.settingsStore.getSettings();
      const providerId = payload.provider ?? settings.activeProvider;
      const provider = createLlmProvider(providerId, runtime.settingsStore, {
        logger: runtime.logger,
      });

      result = await runtime.rateLimiter.guardExternalAction(
        {
          actionType: 'llm_embed',
          target: providerId,
          limits: {
            maxPerMinute: Math.max(20, settings.maxExternalActionsPerMinute * 5),
            maxPerDay: Math.max(300, settings.maxExternalActionsPerDay * 10),
          },
        },
        () => provider.embed(payload.text)
      );
      break;
    }

    case 'logs:list': {
      const query = (input as IpcInput<'logs:list'>) ?? { level: 'all', search: '', limit: 200 };
      result = {
        entries: runtime.logger.query(query),
        logFilePath: runtime.logger.getFilePath(),
      };
      break;
    }

    case 'logs:clear': {
      runtime.logger.clear();
      result = { ok: true };
      break;
    }

    case 'audit:list': {
      const query = (input as IpcInput<'audit:list'>) ?? { limit: 50 };
      result = {
        entries: runtime.rateLimiter.listAuditLogs(query.limit),
      };
      break;
    }

    case 'db:stats': {
      const sqlite = runtime.dbCtx.sqlite;
      const jobCounts = sqlite
        .prepare(
          `SELECT
            SUM(CASE WHEN status != 'closed' THEN 1 ELSE 0 END) AS activeCount,
            SUM(CASE WHEN status = 'eligible' THEN 1 ELSE 0 END) AS eligibleCount,
            SUM(CASE WHEN is_new = 1 AND status != 'closed' THEN 1 ELSE 0 END) AS newCount,
            SUM(CASE WHEN status = 'review_queue' THEN 1 ELSE 0 END) AS reviewQueueCount
          FROM jobs`
        )
        .get() as {
          activeCount: number | null;
          eligibleCount: number | null;
          newCount: number | null;
          reviewQueueCount: number | null;
        };
      const countTable = (sqlQuery: string): number => {
        const row = sqlite.prepare(sqlQuery).get() as { cnt?: number } | undefined;
        return Number(row?.cnt ?? 0);
      };

      const stats: WorkspaceStats = {
        jobsCount: Number(jobCounts?.activeCount ?? 0),
        eligibleJobsCount: Number(jobCounts?.eligibleCount ?? 0),
        newJobsCount: Number(jobCounts?.newCount ?? 0),
        applicationsCount: countTable('SELECT COUNT(*) AS cnt FROM applications'),
        reviewQueueCount: Number(jobCounts?.reviewQueueCount ?? 0),
        projectsCount: countTable('SELECT COUNT(*) AS cnt FROM projects'),
        skillsCount: countTable('SELECT COUNT(*) AS cnt FROM skills'),
        answerBankCount: countTable('SELECT COUNT(*) AS cnt FROM answer_bank'),
        embeddingsCount: runtime.embeddings.countEmbeddings(),
        auditEventsCount: runtime.rateLimiter.countAuditLogs(),
        logEntriesCount: runtime.logger.count(),
        dbPath: runtime.dbCtx.dbPath,
        logFilePath: runtime.logger.getFilePath(),
        schemaVersion: resolveAppliedSchemaVersion(sqlite),
      };
      result = stats;
      break;
    }

    case 'app:setTrayBackground': {
      const payload = input as IpcInput<'app:setTrayBackground'>;
      runtime.settingsStore.updateSettings({ runInBackgroundTray: payload.enabled });
      runtime.onTrayBackgroundChange?.(payload.enabled);
      result = { enabled: payload.enabled };
      break;
    }

    case 'app:getPlatformInfo': {
      result = runtime.getPlatformInfo();
      break;
    }

    // Phase 1 handlers
    case 'profile:get': {
      result = runtime.profileVault.getProfile();
      break;
    }

    case 'profile:save': {
      result = runtime.profileVault.saveProfile(input);
      runtime.matchingEngine.markAllMatchesStale();
      runtime.applyEngine.invalidatePreRunGateCache();
      break;
    }

    case 'skills:list': {
      result = { skills: runtime.profileVault.listSkills() };
      break;
    }

    case 'skills:upsert': {
      result = await runtime.profileVault.upsertSkill(input);
      runtime.matchingEngine.markAllMatchesStale();
      break;
    }

    case 'skills:delete': {
      const payload = input as IpcInput<'skills:delete'>;
      runtime.profileVault.deleteSkill(payload.id);
      runtime.matchingEngine.markAllMatchesStale();
      result = { ok: true };
      break;
    }

    case 'resume:parse': {
      const payload = input as IpcInput<'resume:parse'>;
      const settings = runtime.settingsStore.getSettings();
      const provider = createLlmProvider(settings.activeProvider, runtime.settingsStore, {
        logger: runtime.logger,
      });

      result = await runtime.rateLimiter.guardExternalAction(
        {
          actionType: 'resume_parse',
          target: `${settings.activeProvider}:${payload.fileName}`,
          limits: {
            maxPerMinute: Math.max(10, settings.maxExternalActionsPerMinute * 2),
            maxPerDay: Math.max(100, settings.maxExternalActionsPerDay * 4),
          },
        },
        () =>
          parseResumeWithLlm({
            fileName: payload.fileName,
            mimeType: payload.mimeType,
            base64Content: payload.base64Content,
            provider,
            logger: runtime.logger,
          })
      );
      break;
    }

    case 'projects:list': {
      result = {
        projects: runtime.projectVault.listProjects(input as IpcInput<'projects:list'>),
      };
      break;
    }

    case 'projects:create': {
      result = await runtime.projectVault.createProject(input);
      runtime.matchingEngine.markAllMatchesStale();
      break;
    }

    case 'projects:update': {
      const payload = input as IpcInput<'projects:update'>;
      result = await runtime.projectVault.updateProject(payload.id, payload.patch);
      runtime.matchingEngine.markAllMatchesStale();
      break;
    }

    case 'projects:delete': {
      const payload = input as IpcInput<'projects:delete'>;
      runtime.projectVault.deleteProject(payload.id);
      runtime.matchingEngine.markAllMatchesStale();
      result = { ok: true };
      break;
    }

    case 'github:listRepos': {
      const payload = input as IpcInput<'github:listRepos'>;
      const settings = runtime.settingsStore.getSettings();
      const repos = await runtime.rateLimiter.guardExternalAction(
        {
          actionType: 'github_fetch',
          target: `github.com/users/${payload.username}`,
          limits: {
            maxPerMinute: Math.max(10, settings.maxExternalActionsPerMinute * 3),
            maxPerDay: Math.max(100, settings.maxExternalActionsPerDay * 5),
          },
        },
        () => fetchGitHubRepos(payload.username)
      );
      result = { repos };
      break;
    }

    case 'github:draftProject': {
      const payload = input as IpcInput<'github:draftProject'>;
      const settings = runtime.settingsStore.getSettings();
      const provider = createLlmProvider(settings.activeProvider, runtime.settingsStore, {
        logger: runtime.logger,
      });

      result = await runtime.rateLimiter.guardExternalAction(
        {
          actionType: 'github_fetch',
          target: `github.com/${payload.username}/${payload.repoName}`,
          limits: {
            maxPerMinute: Math.max(10, settings.maxExternalActionsPerMinute * 3),
            maxPerDay: Math.max(100, settings.maxExternalActionsPerDay * 5),
          },
        },
        () =>
          draftProjectFromGitHub({
            username: payload.username,
            repoName: payload.repoName,
            provider,
            logger: runtime.logger,
          })
      );
      break;
    }

    case 'embeddings:search': {
      const payload = input as IpcInput<'embeddings:search'>;
      const results = await runtime.embeddings.search({
        query: payload.query,
        entityType: payload.entityType,
        limit: payload.limit,
      });
      result = { results };
      break;
    }

    case 'embeddings:reindexAll': {
      const projects = runtime.projectVault.listProjects();
      const skills = runtime.profileVault.listSkills();
      for (const proj of projects) {
        await runtime.embeddings.upsertEntityEmbedding(
          'project',
          proj.id,
          [
            proj.title,
            proj.oneLineSummary,
            proj.role,
            proj.problem,
            proj.solution,
            proj.detailedDescription,
            proj.techStackTags.join(' '),
            proj.domainTags.join(' '),
            proj.metricsImpact.join(' '),
          ]
            .filter(Boolean)
            .join(' | ')
        );
      }
      for (const skill of skills) {
        await runtime.embeddings.upsertEntityEmbedding(
          'skill',
          skill.id,
          `${skill.name} (${skill.category}, ${skill.years} years experience)`
        );
      }
      runtime.matchingEngine.markAllMatchesStale();
      result = {
        indexedProjects: projects.length,
        indexedSkills: skills.length,
      };
      break;
    }

    case 'answerBank:list': {
      result = {
        entries: runtime.profileVault.listAnswerBank(
          input as IpcInput<'answerBank:list'>
        ),
      };
      break;
    }

    case 'answerBank:create': {
      result = runtime.profileVault.createAnswer(input);
      break;
    }

    case 'answerBank:update': {
      const payload = input as IpcInput<'answerBank:update'>;
      result = runtime.profileVault.updateAnswer(payload.id, payload.patch);
      break;
    }

    case 'answerBank:delete': {
      const payload = input as IpcInput<'answerBank:delete'>;
      runtime.profileVault.deleteAnswer(payload.id);
      result = { ok: true };
      break;
    }

    // Phase 2: Job Discovery Engine
    case 'jobs:list': {
      result = {
        jobs: runtime.discoveryService.listJobs(input as IpcInput<'jobs:list'>),
      };
      break;
    }

    case 'jobs:createManual': {
      result = await runtime.discoveryService.createManualJob(
        input as IpcInput<'jobs:createManual'>
      );
      break;
    }

    case 'jobs:markSeen': {
      const payload = (input as IpcInput<'jobs:markSeen'>) ?? {};
      runtime.discoveryService.markJobsSeen(payload);
      result = { ok: true };
      break;
    }

    case 'jobs:checkFreshness': {
      const payload = input as IpcInput<'jobs:checkFreshness'>;
      result = await runtime.discoveryService.checkJobFreshness(payload.jobId);
      break;
    }

    case 'jobs:setStatus': {
      const payload = input as IpcInput<'jobs:setStatus'>;
      result = runtime.discoveryService.setJobStatus(payload.jobId, payload.status);
      break;
    }

    case 'discovery:listConnectors': {
      result = { connectors: runtime.discoveryService.listConnectors() };
      break;
    }

    case 'discovery:toggleConnector': {
      const payload = input as IpcInput<'discovery:toggleConnector'>;
      result = runtime.discoveryService.toggleConnector(payload.id, payload.enabled);
      break;
    }

    case 'discovery:syncNow': {
      result = await runtime.discoveryService.syncNow(
        input as IpcInput<'discovery:syncNow'>
      );
      break;
    }

    case 'discovery:getProgress': {
      result = runtime.discoveryService.getDiscoveryProgress();
      break;
    }

    case 'discovery:ingestAlert': {
      result = await runtime.discoveryService.ingestAlert(
        input as IpcInput<'discovery:ingestAlert'>
      );
      break;
    }

    case 'companies:list': {
      result = { companies: runtime.discoveryService.listCompanies() };
      break;
    }

    case 'companies:upsert': {
      result = runtime.discoveryService.upsertCompany(
        input as IpcInput<'companies:upsert'>
      );
      break;
    }

    case 'companies:toggle': {
      const payload = input as IpcInput<'companies:toggle'>;
      result = runtime.discoveryService.toggleCompany(payload.id, payload.enabled);
      break;
    }

    case 'companies:delete': {
      const payload = input as IpcInput<'companies:delete'>;
      runtime.discoveryService.deleteCompany(payload.id);
      result = { ok: true };
      break;
    }

    case 'companies:autoDiscover': {
      const payload = input as IpcInput<'companies:autoDiscover'>;
      result = {
        detected: await runtime.discoveryService.autoDiscoverCompanies(payload.queryOrUrl),
      };
      break;
    }

    case 'companies:seedOpenBoards': {
      result = { companies: runtime.discoveryService.seedOpenBoards() };
      break;
    }

    case 'watchers:list': {
      result = { watchers: runtime.discoveryService.listWatchers() };
      break;
    }

    case 'watchers:create': {
      result = runtime.discoveryService.createWatcher(
        input as IpcInput<'watchers:create'>
      );
      break;
    }

    case 'watchers:delete': {
      const payload = input as IpcInput<'watchers:delete'>;
      runtime.discoveryService.deleteWatcher(payload.id);
      result = { ok: true };
      break;
    }

    case 'watchers:runNow': {
      const payload = input as IpcInput<'watchers:runNow'>;
      result = await runtime.discoveryService.runWatcherNow(payload.id);
      break;
    }

    // Phase 3: Matching Engine
    case 'matching:scoreJob': {
      const payload = input as IpcInput<'matching:scoreJob'>;
      result = await runtime.matchingEngine.scoreJob(payload.jobId, {
        force: payload.force,
      });
      break;
    }

    case 'matching:rescoreAll': {
      const payload = (input as IpcInput<'matching:rescoreAll'>) ?? {};
      result = await runtime.matchingEngine.rescoreAll({
        onlyStaleOrUnscored: payload.onlyStaleOrUnscored,
      });
      break;
    }

    case 'matching:getMatch': {
      const payload = input as IpcInput<'matching:getMatch'>;
      result = { match: runtime.matchingEngine.getCachedMatch(payload.jobId) };
      break;
    }

    // Phase 4: Tailored Document Generator
    case 'documents:listForJob': {
      const payload = input as IpcInput<'documents:listForJob'>;
      result = { versions: runtime.documentGenerator.listForJob(payload.jobId) };
      break;
    }

    case 'documents:listRecent': {
      const payload = (input as IpcInput<'documents:listRecent'>) ?? {};
      result = {
        summaries: runtime.documentGenerator.listRecent(payload.limit, payload.priorityJobId),
      };
      break;
    }

    case 'documents:generate': {
      const payload = input as IpcInput<'documents:generate'>;
      result = await runtime.documentGenerator.generateForJob(payload);
      break;
    }

    case 'documents:saveManualEdit': {
      const payload = SaveManualDocumentsInputSchema.parse(input);
      result = await runtime.documentGenerator.saveManualEdit(payload);
      break;
    }

    case 'documents:approveVersion': {
      const payload = input as IpcInput<'documents:approveVersion'>;
      result = runtime.documentGenerator.approveVersion(payload.versionId);
      break;
    }

    case 'documents:getPdfBase64': {
      const payload = input as IpcInput<'documents:getPdfBase64'>;
      result = runtime.documentGenerator.getPdfBase64(payload.versionId, payload.docType);
      break;
    }

    case 'documents:renderPreviewHtml': {
      const payload = input as IpcInput<'documents:renderPreviewHtml'>;
      result = runtime.documentGenerator.renderPreviewHtml(payload.versionId, payload.templateId);
      break;
    }

    // Phase 5: Apply Engine
    case 'apply:listQueue': {
      const payload = (input as IpcInput<'apply:listQueue'>) ?? {};
      result = runtime.applyEngine.listQueue(payload);
      break;
    }

    case 'apply:enqueue': {
      const payload = contract.input.parse(input) as {
        jobId: number;
        documentVersionId?: number;
        mode?: 'auto' | 'review_first' | 'manual';
        dryRun?: boolean;
        priority: number;
      };
      result = runtime.applyEngine.enqueue(payload);
      break;
    }

    case 'apply:processNext': {
      const payload = (contract.input.parse(input) ?? {}) as {
        queueItemId?: number;
        bypassWorkingHours?: boolean;
        ignoreDelay?: boolean;
      };
      result = await runtime.applyEngine.processNext(payload);
      break;
    }

    case 'apply:runQueue': {
      const payload = (contract.input.parse(input) ?? {}) as {
        maxItems?: number;
        bypassWorkingHours?: boolean;
        ignoreDelay?: boolean;
      };
      result = await runtime.applyEngine.runQueue(payload);
      break;
    }

    case 'apply:submitHumanResponse': {
      const payload = contract.input.parse(input) as {
        queueItemId: number;
        answer?: string;
        confirmSubmitted?: boolean;
        approveAutoSubmit?: boolean;
        saveToAnswerBank: boolean;
        category?: 'notice_period' | 'why_company' | 'strengths' | 'visa_status' | 'salary' | 'behavioral' | 'custom';
      };
      result = await runtime.applyEngine.submitHumanResponse(payload);
      break;
    }

    case 'apply:retry': {
      const payload = input as IpcInput<'apply:retry'>;
      result = runtime.applyEngine.retry(payload.queueItemId);
      break;
    }

    case 'apply:cancel': {
      const payload = input as IpcInput<'apply:cancel'>;
      result = runtime.applyEngine.cancel(payload.queueItemId);
      break;
    }

    case 'apply:setKillSwitch': {
      const payload = input as IpcInput<'apply:setKillSwitch'>;
      result = runtime.applyEngine.setKillSwitch(payload.active);
      break;
    }

    case 'apply:getScreenshotBase64': {
      const payload = input as IpcInput<'apply:getScreenshotBase64'>;
      result = runtime.applyEngine.getScreenshotBase64(payload.imagePath);
      break;
    }

    case 'apply:listApplications': {
      const payload = (input as IpcInput<'apply:listApplications'>) ?? {};
      result = { applications: runtime.applyEngine.listApplications(payload.limit) };
      break;
    }

    case 'apply:testSmtp': {
      result = await runtime.applyEngine.testSmtpConfiguration();
      break;
    }

    // Phase 6: Inbox Tracker, Kanban Board, Timeline & Analytics
    case 'inbox:syncNow': {
      const payload = (contract.input.parse(input) ?? {}) as {
        provider?: 'auto' | 'gmail_oauth' | 'imap';
        accessToken?: string;
        triggerAutoGhost?: boolean;
      };
      result = await runtime.inboxTracker.syncNow(payload);
      break;
    }

    case 'inbox:ingestEmail': {
      const payload = contract.input.parse(input) as {
        externalMessageId?: string;
        threadId?: string | null;
        provider?: 'gmail_oauth' | 'imap' | 'manual';
        fromName?: string;
        fromEmail: string;
        toEmail?: string;
        subject: string;
        snippet?: string;
        bodyText: string;
        receivedAt?: string;
      };
      const ingested = await runtime.inboxTracker.ingestMessage(payload);
      result = ingested.email;
      break;
    }

    case 'inbox:listEmails': {
      const payload = (contract.input.parse(input) ?? {}) as {
        classification?: 'acknowledgment' | 'interview_invite' | 'assessment' | 'recruiter_reply' | 'rejection' | 'offer' | 'other' | 'all';
        applicationId?: number;
        linkedOnly?: boolean;
        search?: string;
        limit?: number;
      };
      result = { emails: runtime.inboxTracker.listEmails(payload) };
      break;
    }

    case 'inbox:linkEmail': {
      const payload = input as IpcInput<'inbox:linkEmail'>;
      result = runtime.inboxTracker.linkEmailToApp(payload.emailId, payload.applicationId);
      break;
    }

    case 'inbox:sendReply': {
      const payload = input as IpcInput<'inbox:sendReply'>;
      result = await runtime.inboxTracker.sendReply(payload);
      break;
    }

    case 'inbox:createCalendarEvent': {
      const payload = input as IpcInput<'inbox:createCalendarEvent'>;
      result = await runtime.inboxTracker.createCalendarEvent(payload);
      break;
    }

    case 'inbox:exportIcs': {
      const payload = input as IpcInput<'inbox:exportIcs'>;
      result = runtime.inboxTracker.exportIcs(payload);
      break;
    }

    case 'inbox:testImap': {
      result = await runtime.inboxTracker.testImapConfiguration();
      break;
    }

    case 'applications:listBoard': {
      const payload = (contract.input.parse(input) ?? {}) as {
        status?: string;
        source?: string;
        search?: string;
        limit?: number;
      };
      result = { applications: runtime.inboxTracker.listBoard(payload) };
      break;
    }

    case 'applications:updateStatus': {
      const payload = input as IpcInput<'applications:updateStatus'>;
      result = runtime.inboxTracker.updateApplicationStatus(
        payload.applicationId,
        payload.status,
        payload.note
      );
      break;
    }

    case 'applications:getTimeline': {
      const payload = input as IpcInput<'applications:getTimeline'>;
      result = runtime.inboxTracker.getTimeline(payload.applicationId);
      break;
    }

    case 'applications:addNote': {
      const payload = input as IpcInput<'applications:addNote'>;
      result = runtime.inboxTracker.addNote(
        payload.applicationId,
        payload.title,
        payload.description
      );
      break;
    }

    case 'applications:markGhostedNow': {
      const payload = (input as IpcInput<'applications:markGhostedNow'>) ?? {};
      result = runtime.inboxTracker.markGhostedApplications(payload.afterDays);
      break;
    }

    case 'analytics:getWeekly': {
      const payload = (contract.input.parse(input) ?? {}) as { weeks?: number };
      result = runtime.inboxTracker.getWeeklyAnalytics(payload.weeks);
      break;
    }

    // Phase 7: Autopilot, Dashboard, Review Queue & Backup
    case 'autopilot:getStatus': {
      result = runtime.autopilot.getStatus();
      break;
    }

    case 'autopilot:start': {
      const payload = (contract.input.parse(input) ?? {}) as { runCycleImmediately?: boolean };
      result = await runtime.autopilot.start(payload);
      break;
    }

    case 'autopilot:pause': {
      const payload = (contract.input.parse(input) ?? {}) as { reason?: string };
      result = runtime.autopilot.pause(payload.reason);
      break;
    }

    case 'autopilot:resume': {
      const payload = (contract.input.parse(input) ?? {}) as { runCycleImmediately?: boolean };
      result = await runtime.autopilot.resume(payload);
      break;
    }

    case 'autopilot:stop': {
      result = runtime.autopilot.stop();
      break;
    }

    case 'autopilot:runCycleNow': {
      const payload = (contract.input.parse(input) ?? {}) as {
        includeDiscovery?: boolean;
        includeTracking?: boolean;
        maxTasks?: number;
      };
      result = await runtime.autopilot.runCycleNow(payload);
      break;
    }

    case 'autopilot:listTasks': {
      const payload = (contract.input.parse(input) ?? {}) as {
        status?: string;
        stage?: string;
        limit?: number;
      };
      result = { tasks: runtime.autopilot.listTasks(payload) };
      break;
    }

    case 'autopilot:retryTask': {
      const payload = input as IpcInput<'autopilot:retryTask'>;
      result = runtime.autopilot.retryTask(payload.taskId);
      break;
    }

    case 'autopilot:cancelTask': {
      const payload = input as IpcInput<'autopilot:cancelTask'>;
      result = runtime.autopilot.cancelTask(payload.taskId);
      break;
    }

    case 'dashboard:getSummary': {
      result = runtime.autopilot.getDashboardSummary();
      break;
    }

    case 'reviewQueue:listPackages': {
      result = { items: runtime.autopilot.listReviewPackages() };
      break;
    }

    case 'reviewQueue:approvePackage': {
      const payload = contract.input.parse(input) as {
        jobId: number;
        queueItemId?: number;
        enqueueApply?: boolean;
      };
      result = await runtime.autopilot.approveReviewPackage(payload);
      break;
    }

    case 'reviewQueue:saveEdit': {
      const payload = SaveManualDocumentsInputSchema.parse(input);
      result = await runtime.autopilot.saveReviewEdit(payload);
      break;
    }

    case 'reviewQueue:skipPackage': {
      const payload = contract.input.parse(input) as {
        jobId: number;
        queueItemId?: number;
      };
      result = runtime.autopilot.skipReviewPackage(payload);
      break;
    }

    case 'backup:exportZip': {
      result = await runtime.backup.exportBackupZip();
      break;
    }

    // Phase 8: Setup Readiness, Platform Connections & Founder Outreach
    case 'setup:getStatus': {
      const profile = runtime.profileVault.getProfile();
      const sqlite = runtime.dbCtx.sqlite;
      const countSql = (q: string): number => {
        const row = sqlite.prepare(q).get() as { cnt?: number } | undefined;
        return Number(row?.cnt ?? 0);
      };
      const skillsCount = countSql('SELECT COUNT(*) AS cnt FROM skills');
      const projectsCount = countSql('SELECT COUNT(*) AS cnt FROM projects');
      const eligibleJobsCount = countSql(
        "SELECT COUNT(*) AS cnt FROM jobs WHERE status = 'eligible'"
      );
      const connections = runtime.platformAuth.listConnections();

      const resumeUploaded =
        Boolean(profile.fullName.trim()) &&
        (skillsCount > 0 || profile.education.length > 0 || profile.experience.length > 0);
      const profileComplete = Boolean(profile.fullName.trim() && profile.email.trim());
      const preferencesComplete =
        profile.preferences.targetRoles.length > 0 || (resumeUploaded && skillsCount >= 3);
      const missingSteps: string[] = [];
      if (!resumeUploaded) missingSteps.push('Upload your Universal Resume');
      if (!profileComplete) missingSteps.push('Add your Full Name and Email');
      if (!preferencesComplete) missingSteps.push('Add at least one Target Role in Preferences');

      result = {
        resumeUploaded,
        profileComplete,
        preferencesComplete,
        skillsCount,
        projectsCount,
        platformsConnectedCount: connections.filter((c) => c.connected).length,
        eligibleJobsCount,
        readyForAutoApply: resumeUploaded && profileComplete && preferencesComplete,
        missingSteps,
      };
      break;
    }

    case 'platforms:listConnections': {
      result = { connections: runtime.platformAuth.listConnections() };
      break;
    }

    case 'platforms:startLogin': {
      const payload = input as IpcInput<'platforms:startLogin'>;
      result = await runtime.platformAuth.startLogin(payload.platform);
      break;
    }

    case 'platforms:confirmConnected': {
      const payload = input as IpcInput<'platforms:confirmConnected'>;
      result = runtime.platformAuth.confirmConnected(payload.platform, payload.accountHint);
      break;
    }

    case 'platforms:disconnect': {
      const payload = input as IpcInput<'platforms:disconnect'>;
      result = runtime.platformAuth.disconnect(payload.platform);
      break;
    }

    case 'outreach:list': {
      const payload = (contract.input.parse(input) ?? {}) as {
        filter?: 'all' | 'yc' | 'email_available' | 'sent';
        search?: string;
        limit?: number;
      };
      result = { items: runtime.founderOutreach.listOutreach(payload) };
      break;
    }

    case 'outreach:discoverFounders': {
      const payload = (contract.input.parse(input) ?? {}) as {
        fetchLive?: boolean;
        limit?: number;
      };
      result = await runtime.founderOutreach.discoverFounders(payload);
      break;
    }

    case 'outreach:regenerateMessage': {
      const payload = input as IpcInput<'outreach:regenerateMessage'>;
      result = await runtime.founderOutreach.regenerateMessage(
        payload.outreachId,
        payload.customNote
      );
      break;
    }

    case 'outreach:updateDraft': {
      const payload = input as IpcInput<'outreach:updateDraft'>;
      result = runtime.founderOutreach.updateDraft(payload);
      break;
    }

    case 'outreach:markAction': {
      const payload = input as IpcInput<'outreach:markAction'>;
      result = runtime.founderOutreach.markAction(
        payload.outreachId,
        payload.action,
        payload.channel
      );
      break;
    }

    case 'outreach:createCustom': {
      const payload = input as IpcInput<'outreach:createCustom'>;
      result = await runtime.founderOutreach.createCustomOutreach(payload);
      break;
    }

    case 'outreach:createForJob': {
      const payload = input as IpcInput<'outreach:createForJob'>;
      result = await runtime.founderOutreach.createOrGetForJob(payload.jobId);
      break;
    }

    case 'outreach:sendEmail': {
      const payload = input as IpcInput<'outreach:sendEmail'>;
      result = await runtime.founderOutreach.sendEmail(payload);
      break;
    }

    // Phase 9: Autonomous One-by-One Auto-Apply, Custom Single Apply & Local SLM Hub
    case 'apply:getAutonomousStatus': {
      result = runtime.applyEngine.getAutonomousStatus();
      break;
    }

    case 'apply:runPreRunGate': {
      const payload = (contract.input.parse(input) ?? {}) as {
        forceRefresh?: boolean;
        autonomousScreeningAnswering?: boolean;
      };
      result = await runtime.applyEngine.runPreRunGate(payload);
      break;
    }

    case 'apply:startAutonomous': {
      const payload = (contract.input.parse(input) ?? {}) as {
        dryRun?: boolean;
        maxJobs?: number;
        pacingMs?: number;
        forceRefreshGate?: boolean;
        autonomousScreeningAnswering?: boolean;
      };
      result = await runtime.applyEngine.startAutonomous(payload);
      break;
    }

    case 'apply:stopAutonomous': {
      result = runtime.applyEngine.stopAutonomous();
      break;
    }

    case 'apply:getPreflightStatus': {
      result = runtime.applyEngine.getPreflightStatus();
      break;
    }

    case 'apply:savePreflightInfo': {
      const payload = (input as IpcInput<'apply:savePreflightInfo'>) ?? {};
      result = runtime.applyEngine.savePreflightInfo(payload);
      runtime.applyEngine.invalidatePreRunGateCache();
      break;
    }

    case 'apply:applySingleCustom': {
      const payload = contract.input.parse(input) as {
        jobId: number;
        templateId: 'classic-ats' | 'modern-ats' | 'compact-ats';
        customAngle?: string;
        customCoverLetter?: string;
        dryRun?: boolean;
      };
      result = await runtime.applyEngine.applySingleCustom(payload);
      break;
    }

    case 'slm:getStatus': {
      result = await runtime.slm.getStatus();
      break;
    }

    case 'slm:selectPreset': {
      const payload = input as IpcInput<'slm:selectPreset'>;
      result = await runtime.slm.selectPreset(payload.modelId);
      break;
    }

    case 'slm:pullModel': {
      const payload = input as IpcInput<'slm:pullModel'>;
      result = await runtime.slm.pullModel(payload.modelId);
      break;
    }

    case 'slm:draftEmail': {
      const payload = contract.input.parse(input) as {
        task: 'founder_email' | 'founder_linkedin' | 'cover_letter' | 'follow_up_reply';
        company: string;
        roleTitle: string;
        recipientName?: string;
        tone: 'concise' | 'technical' | 'warm';
        context?: string;
        customAngle?: string;
      };
      result = await runtime.slm.draftEmail(payload);
      break;
    }

    // Phase 10: Local Authentication, Saved Jobs, Notifications & CSV Export
    case 'auth:getStatus': {
      result = runtime.auth.getStatus();
      break;
    }

    case 'auth:register': {
      const payload = input as IpcInput<'auth:register'>;
      const rawMeta = (rawInput ?? {}) as { _ipAddress?: string; _userAgent?: string };
      result = runtime.auth.register({
        ...payload,
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    case 'auth:login': {
      const payload = input as IpcInput<'auth:login'>;
      const rawMeta = (rawInput ?? {}) as { _ipAddress?: string; _userAgent?: string };
      result = runtime.auth.login({
        ...payload,
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    case 'auth:resetPassword': {
      const payload = input as IpcInput<'auth:resetPassword'>;
      result = runtime.auth.resetPassword(payload);
      break;
    }

    case 'auth:me': {
      const payload = (input ?? {}) as { token?: string };
      result = { user: runtime.auth.verifySession(payload.token) };
      break;
    }

    case 'auth:logout': {
      const payload = (input ?? {}) as { token?: string };
      const rawMeta = (rawInput ?? {}) as { _ipAddress?: string; _userAgent?: string };
      result = runtime.auth.logout(payload.token, {
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    case 'auth:updateAccount': {
      const payload = input as { token?: string; fullName: string };
      result = runtime.auth.updateAccount(payload);
      break;
    }

    case 'auth:changePassword': {
      const payload = input as {
        token?: string;
        currentPassword: string;
        newPassword: string;
      };
      result = runtime.auth.changePassword(payload);
      break;
    }

    case 'jobs:listSaved': {
      result = { jobIds: runtime.auth.listSavedJobIds() };
      break;
    }

    case 'jobs:toggleSaved': {
      const payload = input as IpcInput<'jobs:toggleSaved'>;
      result = runtime.auth.toggleSavedJob(payload.jobId, payload.note ?? '');
      break;
    }

    case 'notifications:list': {
      result = runtime.auth.listNotifications();
      break;
    }

    case 'notifications:markRead': {
      const payload = input as IpcInput<'notifications:markRead'>;
      result = runtime.auth.markNotificationsRead(payload);
      break;
    }

    case 'applications:exportCsv': {
      result = runtime.auth.exportApplicationsCsv();
      break;
    }

    // Phase 12: Strictly-Authorized Admin Console & Live Agent Browser Preview
    case 'admin:getOverview': {
      const payload = (input ?? {}) as { token?: string; search?: string };
      const rawMeta = (rawInput ?? {}) as { _ipAddress?: string; _userAgent?: string };
      result = runtime.admin.getOverview({
        token: payload.token,
        search: payload.search,
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    case 'admin:getBrowserPreview': {
      const payload = (input ?? {}) as { token?: string; limit?: number };
      const rawMeta = (rawInput ?? {}) as { _ipAddress?: string; _userAgent?: string };
      result = await runtime.admin.getBrowserPreview({
        token: payload.token,
        limit: payload.limit,
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    case 'admin:captureBrowserFrame': {
      const payload = (input ?? {}) as { token?: string; targetUrl?: string };
      const rawMeta = (rawInput ?? {}) as {
        _ipAddress?: string;
        _userAgent?: string;
        _localFallbackUrl?: string;
      };
      result = await runtime.admin.captureBrowserFrame({
        token: payload.token,
        targetUrl: payload.targetUrl,
        localFallbackUrl: rawMeta._localFallbackUrl,
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    case 'admin:revokeUserSessions': {
      const payload = input as { token?: string; userId: number };
      const rawMeta = (rawInput ?? {}) as { _ipAddress?: string; _userAgent?: string };
      result = runtime.admin.revokeUserSessions({
        token: payload.token,
        userId: payload.userId,
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    case 'admin:toggleUserActive': {
      const payload = input as { token?: string; userId: number; suspended: boolean };
      const rawMeta = (rawInput ?? {}) as { _ipAddress?: string; _userAgent?: string };
      result = runtime.admin.toggleUserActive({
        token: payload.token,
        userId: payload.userId,
        suspended: payload.suspended,
        ipAddress: rawMeta._ipAddress,
        userAgent: rawMeta._userAgent,
      });
      break;
    }

    // Phase 13: Founder Outreach Sequences
    case 'sequences:preview': {
      const payload = input as IpcInput<'sequences:preview'>;
      try {
        result = await runtime.outreachSequenceEngine.previewSequence(payload);
      } catch (err) {
        if (err instanceof Error && /not found/i.test(err.message)) {
          throw new NotFoundError(err.message);
        }
        throw err;
      }
      break;
    }

    case 'sequences:start': {
      const payload = contract.input.parse(input) as {
        jobIds: number[];
        mode: 'assisted' | 'autonomous';
        consentAccepted: boolean;
        skipNetworkFetch?: boolean;
      };
      result = await runtime.outreachSequenceEngine.startSequences(payload);
      break;
    }

    case 'sequences:getStatus': {
      result = await runtime.outreachSequenceEngine.getStatus();
      break;
    }

    case 'sequences:pause': {
      const payload = (input as IpcInput<'sequences:pause'>) ?? {};
      result = await runtime.outreachSequenceEngine.pause(payload);
      break;
    }

    case 'sequences:resume': {
      const payload = (contract.input.parse(input) ?? {}) as {
        sequenceId?: number;
        runTickImmediately?: boolean;
      };
      result = await runtime.outreachSequenceEngine.resume(payload);
      break;
    }

    case 'sequences:stop': {
      const payload = (input as IpcInput<'sequences:stop'>) ?? {};
      result = await runtime.outreachSequenceEngine.stop(payload);
      break;
    }

    case 'sequences:list': {
      const payload = (contract.input.parse(input) ?? {}) as {
        status?: 'active' | 'paused' | 'completed' | 'stopped' | 'replied' | 'needs_human';
        search?: string;
        limit?: number;
      };
      result = { sequences: runtime.outreachSequenceEngine.listSequences(payload) };
      break;
    }

    case 'sequences:get': {
      const payload = input as IpcInput<'sequences:get'>;
      const found = runtime.outreachSequenceEngine.getSequence(payload.sequenceId);
      if (!found) {
        throw new NotFoundError(`Outreach sequence #${payload.sequenceId} not found.`);
      }
      result = found;
      break;
    }

    case 'sequences:approveTouch': {
      const payload = input as IpcInput<'sequences:approveTouch'>;
      try {
        result = await runtime.outreachSequenceEngine.approveTouch(payload);
      } catch (err) {
        if (err instanceof Error && /not found/i.test(err.message)) {
          throw new NotFoundError(err.message);
        }
        throw err;
      }
      break;
    }

    case 'sequences:skipTouch': {
      const payload = contract.input.parse(input) as { touchId: number; reason: string };
      try {
        result = await runtime.outreachSequenceEngine.skipTouch(payload);
      } catch (err) {
        if (err instanceof Error && /not found/i.test(err.message)) {
          throw new NotFoundError(err.message);
        }
        throw err;
      }
      break;
    }

    case 'sequences:markReplied': {
      const payload = input as IpcInput<'sequences:markReplied'>;
      try {
        result = await runtime.outreachSequenceEngine.markReplied(payload);
      } catch (err) {
        if (err instanceof Error && /not found/i.test(err.message)) {
          throw new NotFoundError(err.message);
        }
        throw err;
      }
      break;
    }

    case 'sequences:getLimits': {
      result = runtime.outreachSequenceEngine.getLimits();
      break;
    }
  }

  return contract.output.parse(result) as IpcOutput<C>;
}
