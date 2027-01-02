import { z } from 'zod';
import {
  AdminBrowserFrameRecordSchema,
  AdminBrowserPreviewSnapshotSchema,
  AdminOverviewSnapshotSchema,
  AlertIngestInputSchema,
  AnswerBankInputSchema,
  AnswerBankRecordSchema,
  ApplicationBoardItemSchema,
  ApplicationStatusSchema,
  ApplicationTimelineEventSchema,
  ApplicationTrackingRecordSchema,
  ApplyQueueItemRecordSchema,
  AppNotificationRecordSchema,
  AppSettingsSchema,
  AtsProviderTypeSchema,
  AuditLogRecordSchema,
  AuthSessionResultSchema,
  AuthStatusSchema,
  AuthUserSchema,
  AutoApplyPreflightInputSchema,
  AutoApplyPreflightStatusSchema,
  AutonomousApplyStatusSchema,
  AutopilotStatusSummarySchema,
  AutopilotTaskRecordSchema,
  BackupExportResultSchema,
  CandidateProfileInputSchema,
  CandidateProfileSchema,
  CareerWatcherInputSchema,
  CareerWatcherTargetSchema,
  CompanyWatchTargetInputSchema,
  CompanyWatchTargetSchema,
  ConnectorFrequencyTierSchema,
  ConnectorStatusRecordSchema,
  CreateCalendarEventInputSchema,
  DailyCapUsageSchema,
  DashboardSnapshotSchema,
  DiscoveryProgressSnapshotSchema,
  DiscoverySyncSummarySchema,
  DocumentJobSummarySchema,
  DocumentVersionRecordSchema,
  EmailClassificationSchema,
  EnqueueApplyInputSchema,
  FounderOutreachRecordSchema,
  GenerateDocumentsInputSchema,
  GitHubRepoSummarySchema,
  InboxEmailRecordSchema,
  InboxNotificationAlertSchema,
  InboxWeeklyAnalyticsSchema,
  IngestManualEmailInputSchema,
  JobMatchResultSchema,
  JobsListQuerySchema,
  JobStatusSchema,
  LlmEmbedInputSchema,
  LlmEmbedResultSchema,
  LlmGenerateInputSchema,
  LlmGenerateResultSchema,
  LogEntrySchema,
  LogQuerySchema,
  ManualJobInputSchema,
  NormalizedJobRecordSchema,
  OutreachChannelSchema,
  OutreachLimitsSnapshotSchema,
  OutreachSequenceModeSchema,
  OutreachSequencePreviewSchema,
  OutreachSequenceRecordSchema,
  OutreachSequenceStatusSchema,
  OutreachSequenceStatusSummarySchema,
  OutreachStatusSchema,
  OutreachTouchRecordSchema,
  ParsedResumeDraftSchema,
  PartialAppSettingsSchema,
  PlatformConnectionKeySchema,
  PlatformConnectionRecordSchema,
  PlatformInfoSchema,
  ProjectInputSchema,
  ProjectListQuerySchema,
  ProjectRecordSchema,
  ResumeParseInputSchema,
  ResumeTemplateIdSchema,
  ReviewQueuePackageItemSchema,
  SaveManualDocumentsInputSchema,
  SecretStatusSchema,
  SemanticSearchInputSchema,
  SemanticSearchResultSchema,
  SetSecretInputSchema,
  SetupReadinessSchema,
  SkillInputSchema,
  SkillRecordSchema,
  PreRunGateResultSchema,
  SlmDraftResultSchema,
  SlmDraftTaskSchema,
  SlmDraftToneSchema,
  SlmStatusSchema,
  SubmitHumanResponseInputSchema,
  TailoredResumeContentSchema,
  TestConnectionInputSchema,
  TestConnectionResultSchema,
  WorkspaceStatsSchema,
} from './schemas';

export const EmptyInputSchema = z.object({}).optional();
export const OkResultSchema = z.object({ ok: z.boolean() });

export const IPC_CONTRACT = {
  'settings:get': {
    input: EmptyInputSchema,
    output: z.object({
      settings: AppSettingsSchema,
      secrets: SecretStatusSchema,
    }),
  },
  'settings:update': {
    input: PartialAppSettingsSchema,
    output: z.object({
      settings: AppSettingsSchema,
      secrets: SecretStatusSchema,
    }),
  },
  'settings:setSecret': {
    input: SetSecretInputSchema,
    output: SecretStatusSchema,
  },
  'llm:testConnection': {
    input: TestConnectionInputSchema,
    output: TestConnectionResultSchema,
  },
  'llm:generate': {
    input: LlmGenerateInputSchema,
    output: LlmGenerateResultSchema,
  },
  'llm:embed': {
    input: LlmEmbedInputSchema,
    output: LlmEmbedResultSchema,
  },
  'logs:list': {
    input: LogQuerySchema.optional(),
    output: z.object({
      entries: z.array(LogEntrySchema),
      logFilePath: z.string(),
    }),
  },
  'logs:clear': {
    input: EmptyInputSchema,
    output: OkResultSchema,
  },
  'audit:list': {
    input: z.object({ limit: z.number().int().min(1).max(200).default(50) }).optional(),
    output: z.object({
      entries: z.array(AuditLogRecordSchema),
    }),
  },
  'db:stats': {
    input: EmptyInputSchema,
    output: WorkspaceStatsSchema,
  },
  'app:setTrayBackground': {
    input: z.object({ enabled: z.boolean() }),
    output: z.object({ enabled: z.boolean() }),
  },
  'app:getPlatformInfo': {
    input: EmptyInputSchema,
    output: PlatformInfoSchema,
  },

  // Phase 1: Profile, Skills, Resume Import, Project Vault, GitHub Import, Embeddings, Answer Bank
  'profile:get': {
    input: EmptyInputSchema,
    output: CandidateProfileSchema,
  },
  'profile:save': {
    input: CandidateProfileInputSchema,
    output: CandidateProfileSchema,
  },
  'skills:list': {
    input: EmptyInputSchema,
    output: z.object({ skills: z.array(SkillRecordSchema) }),
  },
  'skills:upsert': {
    input: SkillInputSchema,
    output: SkillRecordSchema,
  },
  'skills:delete': {
    input: z.object({ id: z.number().int() }),
    output: OkResultSchema,
  },
  'resume:parse': {
    input: ResumeParseInputSchema,
    output: z.object({
      draft: ParsedResumeDraftSchema,
      extractedCharacters: z.number().int().nonnegative(),
      providerUsed: z.string(),
    }),
  },
  'projects:list': {
    input: ProjectListQuerySchema.optional(),
    output: z.object({ projects: z.array(ProjectRecordSchema) }),
  },
  'projects:create': {
    input: ProjectInputSchema,
    output: ProjectRecordSchema,
  },
  'projects:update': {
    input: z.object({
      id: z.number().int(),
      patch: ProjectInputSchema.partial(),
    }),
    output: ProjectRecordSchema,
  },
  'projects:delete': {
    input: z.object({ id: z.number().int() }),
    output: OkResultSchema,
  },
  'github:listRepos': {
    input: z.object({ username: z.string().min(1, 'GitHub username is required') }),
    output: z.object({ repos: z.array(GitHubRepoSummarySchema) }),
  },
  'github:draftProject': {
    input: z.object({
      username: z.string().min(1),
      repoName: z.string().min(1),
    }),
    output: z.object({
      draft: ProjectInputSchema,
      readmeFound: z.boolean(),
      providerUsed: z.string(),
    }),
  },
  'embeddings:search': {
    input: SemanticSearchInputSchema,
    output: z.object({ results: z.array(SemanticSearchResultSchema) }),
  },
  'embeddings:reindexAll': {
    input: EmptyInputSchema,
    output: z.object({
      indexedProjects: z.number().int().nonnegative(),
      indexedSkills: z.number().int().nonnegative(),
    }),
  },
  'answerBank:list': {
    input: z
      .object({
        category: z.string().optional(),
        search: z.string().optional(),
      })
      .optional(),
    output: z.object({ entries: z.array(AnswerBankRecordSchema) }),
  },
  'answerBank:create': {
    input: AnswerBankInputSchema,
    output: AnswerBankRecordSchema,
  },
  'answerBank:update': {
    input: z.object({
      id: z.number().int(),
      patch: AnswerBankInputSchema.partial(),
    }),
    output: AnswerBankRecordSchema,
  },
  'answerBank:delete': {
    input: z.object({ id: z.number().int() }),
    output: OkResultSchema,
  },

  // Phase 2: Job Discovery Engine
  'jobs:list': {
    input: JobsListQuerySchema.optional(),
    output: z.object({ jobs: z.array(NormalizedJobRecordSchema) }),
  },
  'jobs:createManual': {
    input: ManualJobInputSchema,
    output: NormalizedJobRecordSchema,
  },
  'jobs:markSeen': {
    input: z.object({
      ids: z.array(z.number().int()).optional(),
      markAll: z.boolean().optional(),
    }),
    output: OkResultSchema,
  },
  'jobs:checkFreshness': {
    input: z.object({ jobId: z.number().int() }),
    output: z.object({
      jobId: z.number().int(),
      status: JobStatusSchema,
      httpStatus: z.number().int().nullable(),
      closed: z.boolean(),
      message: z.string(),
    }),
  },
  'jobs:setStatus': {
    input: z.object({
      jobId: z.number().int(),
      status: JobStatusSchema,
    }),
    output: NormalizedJobRecordSchema,
  },
  'discovery:listConnectors': {
    input: EmptyInputSchema,
    output: z.object({ connectors: z.array(ConnectorStatusRecordSchema) }),
  },
  'discovery:toggleConnector': {
    input: z.object({ id: z.string().min(1), enabled: z.boolean() }),
    output: ConnectorStatusRecordSchema,
  },
  'discovery:syncNow': {
    input: z
      .object({
        connectorId: z.string().optional(),
        tier: ConnectorFrequencyTierSchema.optional(),
        keywords: z.string().max(240).optional(),
        location: z.string().max(120).optional(),
        remoteOnly: z.boolean().optional(),
        forceFresh: z.boolean().optional(),
      })
      .optional(),
    output: DiscoverySyncSummarySchema,
  },
  'discovery:getProgress': {
    input: EmptyInputSchema,
    output: DiscoveryProgressSnapshotSchema,
  },
  'discovery:ingestAlert': {
    input: AlertIngestInputSchema,
    output: DiscoverySyncSummarySchema,
  },
  'companies:list': {
    input: EmptyInputSchema,
    output: z.object({ companies: z.array(CompanyWatchTargetSchema) }),
  },
  'companies:upsert': {
    input: CompanyWatchTargetInputSchema,
    output: CompanyWatchTargetSchema,
  },
  'companies:toggle': {
    input: z.object({ id: z.number().int(), enabled: z.boolean() }),
    output: CompanyWatchTargetSchema,
  },
  'companies:delete': {
    input: z.object({ id: z.number().int() }),
    output: OkResultSchema,
  },
  'companies:autoDiscover': {
    input: z.object({ queryOrUrl: z.string().min(1) }),
    output: z.object({
      detected: z.array(
        z.object({
          companyName: z.string(),
          atsType: AtsProviderTypeSchema,
          slug: z.string(),
          careersUrl: z.string(),
          verified: z.boolean(),
          jobCount: z.number().int().nonnegative(),
        })
      ),
    }),
  },
  'companies:seedOpenBoards': {
    input: EmptyInputSchema,
    output: z.object({ companies: z.array(CompanyWatchTargetSchema) }),
  },
  'watchers:list': {
    input: EmptyInputSchema,
    output: z.object({ watchers: z.array(CareerWatcherTargetSchema) }),
  },
  'watchers:create': {
    input: CareerWatcherInputSchema,
    output: CareerWatcherTargetSchema,
  },
  'watchers:delete': {
    input: z.object({ id: z.number().int() }),
    output: OkResultSchema,
  },
  'watchers:runNow': {
    input: z.object({ id: z.number().int() }),
    output: DiscoverySyncSummarySchema,
  },

  // Phase 3: Matching Engine
  'matching:scoreJob': {
    input: z.object({
      jobId: z.number().int(),
      force: z.boolean().default(false),
    }),
    output: JobMatchResultSchema,
  },
  'matching:rescoreAll': {
    input: z
      .object({
        onlyStaleOrUnscored: z.boolean().default(false),
      })
      .optional(),
    output: z.object({
      scoredCount: z.number().int().nonnegative(),
      eligibleCount: z.number().int().nonnegative(),
      reviewQueueCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
    }),
  },
  'matching:getMatch': {
    input: z.object({ jobId: z.number().int() }),
    output: z.object({ match: JobMatchResultSchema.nullable() }),
  },

  // Phase 4: Tailored Document Generator
  'documents:listForJob': {
    input: z.object({ jobId: z.number().int() }),
    output: z.object({ versions: z.array(DocumentVersionRecordSchema) }),
  },
  'documents:listRecent': {
    input: z
      .object({
        limit: z.number().int().min(1).max(300).default(200),
        priorityJobId: z.number().int().optional(),
      })
      .optional(),
    output: z.object({ summaries: z.array(DocumentJobSummarySchema) }),
  },
  'documents:generate': {
    input: GenerateDocumentsInputSchema,
    output: DocumentVersionRecordSchema,
  },
  'documents:saveManualEdit': {
    input: SaveManualDocumentsInputSchema,
    output: DocumentVersionRecordSchema,
  },
  'documents:approveVersion': {
    input: z.object({ versionId: z.number().int() }),
    output: DocumentVersionRecordSchema,
  },
  'documents:getPdfBase64': {
    input: z.object({
      versionId: z.number().int(),
      docType: z.enum(['resume', 'cover_letter']),
    }),
    output: z.object({
      fileName: z.string(),
      mimeType: z.string(),
      base64: z.string(),
    }),
  },
  'documents:renderPreviewHtml': {
    input: z.object({
      versionId: z.number().int(),
      templateId: ResumeTemplateIdSchema.optional(),
    }),
    output: z.object({
      resumeHtml: z.string(),
      coverLetterHtml: z.string(),
    }),
  },

  // Phase 5: Apply Engine
  'apply:listQueue': {
    input: z
      .object({
        status: z.string().optional(),
        limit: z.number().int().min(1).max(300).default(150),
      })
      .optional(),
    output: z.object({
      items: z.array(ApplyQueueItemRecordSchema),
      dailyCaps: z.array(DailyCapUsageSchema),
      killSwitch: z.boolean(),
      dryRun: z.boolean(),
      withinWorkingHours: z.boolean(),
    }),
  },
  'apply:enqueue': {
    input: EnqueueApplyInputSchema,
    output: ApplyQueueItemRecordSchema,
  },
  'apply:processNext': {
    input: z
      .object({
        queueItemId: z.number().int().optional(),
        bypassWorkingHours: z.boolean().default(false),
        ignoreDelay: z.boolean().default(false),
      })
      .optional(),
    output: z.object({
      processed: z.boolean(),
      item: ApplyQueueItemRecordSchema.nullable(),
      blockedReason: z.string().optional(),
    }),
  },
  'apply:runQueue': {
    input: z
      .object({
        maxItems: z.number().int().min(1).max(50).default(10),
        bypassWorkingHours: z.boolean().default(false),
        ignoreDelay: z.boolean().default(false),
      })
      .optional(),
    output: z.object({
      processedCount: z.number().int().nonnegative(),
      results: z.array(ApplyQueueItemRecordSchema),
      stoppedReason: z.string().optional(),
    }),
  },
  'apply:submitHumanResponse': {
    input: SubmitHumanResponseInputSchema,
    output: ApplyQueueItemRecordSchema,
  },
  'apply:retry': {
    input: z.object({ queueItemId: z.number().int() }),
    output: ApplyQueueItemRecordSchema,
  },
  'apply:cancel': {
    input: z.object({ queueItemId: z.number().int() }),
    output: ApplyQueueItemRecordSchema,
  },
  'apply:setKillSwitch': {
    input: z.object({ active: z.boolean() }),
    output: z.object({
      killSwitch: z.boolean(),
      pausedCount: z.number().int().nonnegative(),
    }),
  },
  'apply:getScreenshotBase64': {
    input: z.object({ imagePath: z.string().min(1) }),
    output: z.object({
      fileName: z.string(),
      mimeType: z.string(),
      base64: z.string(),
    }),
  },
  'apply:listApplications': {
    input: z.object({ limit: z.number().int().min(1).max(300).default(150) }).optional(),
    output: z.object({
      applications: z.array(ApplicationTrackingRecordSchema),
    }),
  },
  'apply:testSmtp': {
    input: EmptyInputSchema,
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
    }),
  },

  // Phase 6: Inbox Tracker, Kanban Board, Timeline & Analytics
  'inbox:syncNow': {
    input: z
      .object({
        provider: z.enum(['auto', 'gmail_oauth', 'imap']).default('auto'),
        accessToken: z.string().optional(),
        triggerAutoGhost: z.boolean().default(true),
      })
      .optional(),
    output: z.object({
      syncedCount: z.number().int().nonnegative(),
      linkedCount: z.number().int().nonnegative(),
      notifications: z.array(InboxNotificationAlertSchema),
      ghostedCount: z.number().int().nonnegative(),
      providerUsed: z.string(),
      errors: z.array(z.string()),
    }),
  },
  'inbox:ingestEmail': {
    input: IngestManualEmailInputSchema,
    output: InboxEmailRecordSchema,
  },
  'inbox:listEmails': {
    input: z
      .object({
        classification: EmailClassificationSchema.or(z.literal('all')).optional(),
        applicationId: z.number().int().optional(),
        linkedOnly: z.boolean().optional(),
        search: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(300).default(150),
      })
      .optional(),
    output: z.object({
      emails: z.array(InboxEmailRecordSchema),
    }),
  },
  'inbox:linkEmail': {
    input: z.object({
      emailId: z.number().int(),
      applicationId: z.number().int().nullable(),
    }),
    output: InboxEmailRecordSchema,
  },
  'inbox:sendReply': {
    input: z.object({
      emailId: z.number().int(),
      toEmail: z.string().email().optional(),
      subject: z.string().min(1).max(400),
      body: z.string().min(1).max(20000),
      accessToken: z.string().optional(),
    }),
    output: z.object({
      email: InboxEmailRecordSchema,
      transportUsed: z.string(),
    }),
  },
  'inbox:createCalendarEvent': {
    input: CreateCalendarEventInputSchema,
    output: z.object({
      icsContent: z.string(),
      fileName: z.string(),
      googleEventId: z.string().nullable(),
      googleEventLink: z.string().nullable(),
      event: ApplicationTimelineEventSchema.nullable(),
    }),
  },
  'inbox:exportIcs': {
    input: z.object({
      emailId: z.number().int().optional(),
      applicationId: z.number().int().optional(),
    }),
    output: z.object({
      fileName: z.string(),
      icsContent: z.string(),
    }),
  },
  'inbox:testImap': {
    input: EmptyInputSchema,
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
    }),
  },
  'applications:listBoard': {
    input: z
      .object({
        status: z.string().optional(),
        source: z.string().optional(),
        search: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(300).default(200),
      })
      .optional(),
    output: z.object({
      applications: z.array(ApplicationBoardItemSchema),
    }),
  },
  'applications:updateStatus': {
    input: z.object({
      applicationId: z.number().int(),
      status: ApplicationStatusSchema,
      note: z.string().max(500).optional(),
    }),
    output: ApplicationBoardItemSchema,
  },
  'applications:getTimeline': {
    input: z.object({
      applicationId: z.number().int(),
    }),
    output: z.object({
      application: ApplicationBoardItemSchema,
      events: z.array(ApplicationTimelineEventSchema),
      documents: z.array(DocumentVersionRecordSchema),
      emails: z.array(InboxEmailRecordSchema),
    }),
  },
  'applications:addNote': {
    input: z.object({
      applicationId: z.number().int(),
      title: z.string().min(1).max(200),
      description: z.string().min(1).max(4000),
    }),
    output: ApplicationTimelineEventSchema,
  },
  'applications:markGhostedNow': {
    input: z
      .object({
        afterDays: z.number().int().min(1).max(180).optional(),
      })
      .optional(),
    output: z.object({
      ghostedCount: z.number().int().nonnegative(),
      updatedIds: z.array(z.number().int()),
    }),
  },
  'analytics:getWeekly': {
    input: z
      .object({
        weeks: z.number().int().min(1).max(26).default(8),
      })
      .optional(),
    output: InboxWeeklyAnalyticsSchema,
  },

  // Phase 7: Autopilot, Mission Control Dashboard, Review Queue & Backup
  'autopilot:getStatus': {
    input: EmptyInputSchema,
    output: AutopilotStatusSummarySchema,
  },
  'autopilot:start': {
    input: z
      .object({
        runCycleImmediately: z.boolean().default(true),
      })
      .optional(),
    output: AutopilotStatusSummarySchema,
  },
  'autopilot:pause': {
    input: z
      .object({
        reason: z.string().max(300).optional(),
      })
      .optional(),
    output: AutopilotStatusSummarySchema,
  },
  'autopilot:resume': {
    input: z
      .object({
        runCycleImmediately: z.boolean().default(true),
      })
      .optional(),
    output: AutopilotStatusSummarySchema,
  },
  'autopilot:stop': {
    input: EmptyInputSchema,
    output: AutopilotStatusSummarySchema,
  },
  'autopilot:runCycleNow': {
    input: z
      .object({
        includeDiscovery: z.boolean().default(true),
        includeTracking: z.boolean().default(true),
        maxTasks: z.number().int().min(1).max(50).default(15),
      })
      .optional(),
    output: z.object({
      status: AutopilotStatusSummarySchema,
      processedCount: z.number().int().nonnegative(),
      enqueuedCount: z.number().int().nonnegative(),
    }),
  },
  'autopilot:listTasks': {
    input: z
      .object({
        status: z.string().optional(),
        stage: z.string().optional(),
        limit: z.number().int().min(1).max(300).default(100),
      })
      .optional(),
    output: z.object({
      tasks: z.array(AutopilotTaskRecordSchema),
    }),
  },
  'autopilot:retryTask': {
    input: z.object({ taskId: z.number().int() }),
    output: AutopilotTaskRecordSchema,
  },
  'autopilot:cancelTask': {
    input: z.object({ taskId: z.number().int() }),
    output: AutopilotTaskRecordSchema,
  },
  'dashboard:getSummary': {
    input: EmptyInputSchema,
    output: DashboardSnapshotSchema,
  },
  'reviewQueue:listPackages': {
    input: EmptyInputSchema,
    output: z.object({
      items: z.array(ReviewQueuePackageItemSchema),
    }),
  },
  'reviewQueue:approvePackage': {
    input: z.object({
      jobId: z.number().int(),
      queueItemId: z.number().int().optional(),
      enqueueApply: z.boolean().default(true),
    }),
    output: OkResultSchema,
  },
  'reviewQueue:saveEdit': {
    input: z.object({
      jobId: z.number().int(),
      templateId: ResumeTemplateIdSchema.default('classic-ats'),
      resumeContent: TailoredResumeContentSchema,
      coverLetterText: z.string().min(40),
    }),
    output: DocumentVersionRecordSchema,
  },
  'reviewQueue:skipPackage': {
    input: z.object({
      jobId: z.number().int(),
      queueItemId: z.number().int().optional(),
    }),
    output: OkResultSchema,
  },
  'backup:exportZip': {
    input: EmptyInputSchema,
    output: BackupExportResultSchema,
  },

  // Phase 8: Setup Readiness, Platform Login Connections & Startup Founder Outreach
  'setup:getStatus': {
    input: EmptyInputSchema,
    output: SetupReadinessSchema,
  },
  'platforms:listConnections': {
    input: EmptyInputSchema,
    output: z.object({
      connections: z.array(PlatformConnectionRecordSchema),
    }),
  },
  'platforms:startLogin': {
    input: z.object({
      platform: PlatformConnectionKeySchema,
    }),
    output: z.object({
      connection: PlatformConnectionRecordSchema,
      launchedNativeBrowser: z.boolean(),
      message: z.string(),
    }),
  },
  'platforms:confirmConnected': {
    input: z.object({
      platform: PlatformConnectionKeySchema,
      accountHint: z.string().max(120).optional(),
    }),
    output: PlatformConnectionRecordSchema,
  },
  'platforms:disconnect': {
    input: z.object({
      platform: PlatformConnectionKeySchema,
    }),
    output: PlatformConnectionRecordSchema,
  },
  'outreach:list': {
    input: z
      .object({
        filter: z.enum(['all', 'yc', 'email_available', 'sent']).default('all'),
        search: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(200).default(100),
      })
      .optional(),
    output: z.object({
      items: z.array(FounderOutreachRecordSchema),
    }),
  },
  'outreach:discoverFounders': {
    input: z
      .object({
        fetchLive: z.boolean().default(false),
        limit: z.number().int().min(1).max(60).default(25),
      })
      .optional(),
    output: z.object({
      discoveredCount: z.number().int().nonnegative(),
      createdCount: z.number().int().nonnegative(),
      ycCount: z.number().int().nonnegative(),
      items: z.array(FounderOutreachRecordSchema),
      message: z.string(),
    }),
  },
  'outreach:regenerateMessage': {
    input: z.object({
      outreachId: z.number().int(),
      customNote: z.string().max(500).optional(),
    }),
    output: FounderOutreachRecordSchema,
  },
  'outreach:updateDraft': {
    input: z.object({
      outreachId: z.number().int(),
      founderName: z.string().max(140).optional(),
      founderTitle: z.string().max(140).optional(),
      founderEmail: z.string().max(200).optional(),
      founderLinkedinUrl: z.string().max(400).optional(),
      linkedinConnectionNote: z.string().max(400).optional(),
      linkedinMessage: z.string().max(4000).optional(),
      emailSubject: z.string().max(300).optional(),
      emailBody: z.string().max(10000).optional(),
    }),
    output: FounderOutreachRecordSchema,
  },
  'outreach:markAction': {
    input: z.object({
      outreachId: z.number().int(),
      action: OutreachStatusSchema,
      channel: OutreachChannelSchema.optional(),
    }),
    output: FounderOutreachRecordSchema,
  },
  'outreach:createCustom': {
    input: z.object({
      company: z.string().min(1).max(140),
      roleTitle: z.string().min(1).max(160),
      ycBatch: z.string().max(40).optional(),
      location: z.string().max(120).optional(),
      jobUrl: z.string().max(500).optional(),
      founderName: z.string().max(140).optional(),
      founderTitle: z.string().max(140).optional(),
      founderEmail: z.string().max(200).optional(),
      founderLinkedinUrl: z.string().max(400).optional(),
      companyContext: z.string().max(2000).optional(),
    }),
    output: FounderOutreachRecordSchema,
  },
  'outreach:createForJob': {
    input: z.object({
      jobId: z.number().int(),
    }),
    output: FounderOutreachRecordSchema,
  },
  'outreach:sendEmail': {
    input: z.object({
      outreachId: z.number().int(),
      toEmail: z.string().email().optional(),
      subject: z.string().min(1).max(300).optional(),
      body: z.string().min(10).max(10000).optional(),
      accessToken: z.string().optional(),
    }),
    output: z.object({
      item: FounderOutreachRecordSchema,
      transportUsed: z.string(),
    }),
  },

  // Phase 9: Autonomous One-by-One Auto-Apply, Custom Single Apply & Local SLM Hub
  'apply:getAutonomousStatus': {
    input: EmptyInputSchema,
    output: AutonomousApplyStatusSchema,
  },
  'apply:runPreRunGate': {
    input: z
      .object({
        forceRefresh: z.boolean().optional(),
        autonomousScreeningAnswering: z.boolean().optional(),
      })
      .optional(),
    output: PreRunGateResultSchema,
  },
  'apply:startAutonomous': {
    input: z
      .object({
        dryRun: z.boolean().optional(),
        maxJobs: z.number().int().min(1).max(100).optional(),
        pacingMs: z.number().int().min(0).max(15000).optional(),
        forceRefreshGate: z.boolean().optional(),
        autonomousScreeningAnswering: z.boolean().optional(),
      })
      .optional(),
    output: AutonomousApplyStatusSchema,
  },
  'apply:stopAutonomous': {
    input: EmptyInputSchema,
    output: AutonomousApplyStatusSchema,
  },
  'apply:getPreflightStatus': {
    input: EmptyInputSchema,
    output: AutoApplyPreflightStatusSchema,
  },
  'apply:savePreflightInfo': {
    input: AutoApplyPreflightInputSchema,
    output: AutoApplyPreflightStatusSchema,
  },
  'apply:applySingleCustom': {
    input: z.object({
      jobId: z.number().int(),
      templateId: ResumeTemplateIdSchema.default('classic-ats'),
      customAngle: z.string().max(600).optional(),
      customCoverLetter: z.string().max(8000).optional(),
      dryRun: z.boolean().optional(),
    }),
    output: z.object({
      queueItem: ApplyQueueItemRecordSchema,
      documentVersionId: z.number().int(),
      atsScore: z.number().min(0).max(100),
      message: z.string(),
    }),
  },
  'slm:getStatus': {
    input: EmptyInputSchema,
    output: SlmStatusSchema,
  },
  'slm:selectPreset': {
    input: z.object({
      modelId: z.string().min(2).max(120),
    }),
    output: SlmStatusSchema,
  },
  'slm:pullModel': {
    input: z.object({
      modelId: z.string().min(2).max(120),
    }),
    output: z.object({
      ok: z.boolean(),
      message: z.string(),
      status: SlmStatusSchema,
    }),
  },
  'slm:draftEmail': {
    input: z.object({
      task: SlmDraftTaskSchema,
      company: z.string().min(1).max(160),
      roleTitle: z.string().min(1).max(160),
      recipientName: z.string().max(120).optional(),
      tone: SlmDraftToneSchema.default('concise'),
      context: z.string().max(2500).optional(),
      customAngle: z.string().max(500).optional(),
    }),
    output: SlmDraftResultSchema,
  },

  // Phase 10: Local Authentication, Saved Jobs, Notifications & CSV Export
  'auth:getStatus': {
    input: EmptyInputSchema,
    output: AuthStatusSchema,
  },
  'auth:register': {
    input: z.object({
      fullName: z.string().trim().min(2, 'Please enter your full name').max(120),
      email: z.string().trim().email('Please enter a valid email address').max(160),
      password: z.string().min(8, 'Password must be at least 8 characters').max(128),
      setupCode: z.string().trim().max(128).optional(),
    }),
    output: AuthSessionResultSchema,
  },
  'auth:login': {
    input: z.object({
      email: z.string().trim().email('Please enter a valid email address').max(160),
      password: z.string().min(1, 'Password is required').max(128),
    }),
    output: AuthSessionResultSchema,
  },
  'auth:resetPassword': {
    input: z.object({
      email: z.string().trim().email('Please enter a valid email address').max(160),
      recoveryKey: z.string().trim().min(8, 'Recovery key is required').max(128),
      newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
    }),
    output: AuthSessionResultSchema,
  },
  'auth:me': {
    input: z.object({ token: z.string().optional() }).optional(),
    output: z.object({ user: AuthUserSchema.nullable() }),
  },
  'auth:logout': {
    input: z.object({ token: z.string().optional() }).optional(),
    output: z.object({ ok: z.boolean() }),
  },
  'auth:updateAccount': {
    input: z.object({
      token: z.string().optional(),
      fullName: z.string().trim().min(2).max(120),
    }),
    output: z.object({ user: AuthUserSchema }),
  },
  'auth:changePassword': {
    input: z.object({
      token: z.string().optional(),
      currentPassword: z.string().min(1).max(128),
      newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
    }),
    output: z.object({ ok: z.boolean(), recoveryKey: z.string() }),
  },
  'jobs:listSaved': {
    input: EmptyInputSchema,
    output: z.object({ jobIds: z.array(z.number().int()) }),
  },
  'jobs:toggleSaved': {
    input: z.object({
      jobId: z.number().int(),
      note: z.string().max(400).optional(),
    }),
    output: z.object({
      jobId: z.number().int(),
      saved: z.boolean(),
      savedJobIds: z.array(z.number().int()),
    }),
  },
  'notifications:list': {
    input: EmptyInputSchema,
    output: z.object({
      notifications: z.array(AppNotificationRecordSchema),
      unreadCount: z.number().int().nonnegative(),
    }),
  },
  'notifications:markRead': {
    input: z.object({
      id: z.number().int().optional(),
      all: z.boolean().optional(),
    }),
    output: z.object({ unreadCount: z.number().int().nonnegative() }),
  },
  'applications:exportCsv': {
    input: EmptyInputSchema,
    output: z.object({
      fileName: z.string(),
      csv: z.string(),
      rowCount: z.number().int().nonnegative(),
    }),
  },

  // Phase 12: Strictly-Authorized Admin Console & Live Agent Browser Preview
  'admin:getOverview': {
    input: z
      .object({
        token: z.string().optional(),
        search: z.string().max(160).optional(),
      })
      .optional(),
    output: AdminOverviewSnapshotSchema,
  },
  'admin:getBrowserPreview': {
    input: z
      .object({
        token: z.string().optional(),
        limit: z.number().int().min(1).max(20).optional(),
      })
      .optional(),
    output: AdminBrowserPreviewSnapshotSchema,
  },
  'admin:captureBrowserFrame': {
    input: z
      .object({
        token: z.string().optional(),
        targetUrl: z.string().max(1000).optional(),
      })
      .optional(),
    output: z.object({
      ok: z.boolean(),
      frame: AdminBrowserFrameRecordSchema.nullable(),
      message: z.string(),
    }),
  },
  'admin:revokeUserSessions': {
    input: z.object({
      token: z.string().optional(),
      userId: z.number().int().positive(),
    }),
    output: z.object({
      ok: z.boolean(),
      revokedCount: z.number().int().nonnegative(),
    }),
  },
  'admin:toggleUserActive': {
    input: z.object({
      token: z.string().optional(),
      userId: z.number().int().positive(),
      suspended: z.boolean(),
    }),
    output: z.object({
      ok: z.boolean(),
      userId: z.number().int().positive(),
      suspended: z.boolean(),
    }),
  },

  // Phase 13: Founder Outreach Sequences
  'sequences:preview': {
    input: z.object({
      jobId: z.number().int().positive(),
      waasCompanyUrl: z.string().max(500).optional(),
      companyWebsiteUrl: z.string().max(500).optional(),
      skipNetworkFetch: z.boolean().optional(),
    }),
    output: OutreachSequencePreviewSchema,
  },
  'sequences:start': {
    input: z.object({
      jobIds: z.array(z.number().int().positive()).min(1).max(30),
      mode: OutreachSequenceModeSchema.default('assisted'),
      consentAccepted: z.boolean().default(true),
      skipNetworkFetch: z.boolean().optional(),
    }),
    output: z.object({
      created: z.array(OutreachSequenceRecordSchema),
      skipped: z.array(
        z.object({
          jobId: z.number().int(),
          reason: z.string(),
        })
      ),
      status: OutreachSequenceStatusSummarySchema,
    }),
  },
  'sequences:getStatus': {
    input: EmptyInputSchema,
    output: OutreachSequenceStatusSummarySchema,
  },
  'sequences:pause': {
    input: z
      .object({
        sequenceId: z.number().int().positive().optional(),
        reason: z.string().max(300).optional(),
      })
      .optional(),
    output: OutreachSequenceStatusSummarySchema,
  },
  'sequences:resume': {
    input: z
      .object({
        sequenceId: z.number().int().positive().optional(),
        runTickImmediately: z.boolean().default(true),
      })
      .optional(),
    output: OutreachSequenceStatusSummarySchema,
  },
  'sequences:stop': {
    input: z
      .object({
        sequenceId: z.number().int().positive().optional(),
        reason: z.string().max(300).optional(),
      })
      .optional(),
    output: OutreachSequenceStatusSummarySchema,
  },
  'sequences:list': {
    input: z
      .object({
        status: OutreachSequenceStatusSchema.optional(),
        search: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(200).default(100),
      })
      .optional(),
    output: z.object({
      sequences: z.array(OutreachSequenceRecordSchema),
    }),
  },
  'sequences:get': {
    input: z.object({
      sequenceId: z.number().int().positive(),
    }),
    output: OutreachSequenceRecordSchema,
  },
  'sequences:approveTouch': {
    input: z.object({
      touchId: z.number().int().positive(),
      subject: z.string().max(300).optional(),
      body: z.string().max(10000).optional(),
      markAlreadySent: z.boolean().optional(),
      accessToken: z.string().optional(),
    }),
    output: z.object({
      touch: OutreachTouchRecordSchema,
      sequence: OutreachSequenceRecordSchema,
      message: z.string(),
    }),
  },
  'sequences:skipTouch': {
    input: z.object({
      touchId: z.number().int().positive(),
      reason: z.string().max(300).default('Skipped by user'),
    }),
    output: z.object({
      touch: OutreachTouchRecordSchema,
      sequence: OutreachSequenceRecordSchema,
    }),
  },
  'sequences:markReplied': {
    input: z.object({
      sequenceId: z.number().int().positive(),
      note: z.string().max(300).optional(),
    }),
    output: OutreachSequenceRecordSchema,
  },
  'sequences:getLimits': {
    input: EmptyInputSchema,
    output: OutreachLimitsSnapshotSchema,
  },
} as const;

export type IpcChannel = keyof typeof IPC_CONTRACT;

export type IpcInput<C extends IpcChannel> = z.input<(typeof IPC_CONTRACT)[C]['input']>;
export type IpcOutput<C extends IpcChannel> = z.infer<(typeof IPC_CONTRACT)[C]['output']>;

export interface AutoApplyBridge {
  invoke<C extends IpcChannel>(channel: C, input?: IpcInput<C>): Promise<IpcOutput<C>>;
}
