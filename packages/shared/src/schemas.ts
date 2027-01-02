import { z } from 'zod';

export const LlmProviderIdSchema = z.enum(['ollama', 'gemini', 'groq']);
export const LogLevelSchema = z.enum(['debug', 'info', 'warn', 'error']);
export const ThemeSchema = z.enum(['light', 'dark']);

export const ApplySourceKeySchema = z.enum([
  'linkedin',
  'naukri',
  'foundit',
  'instahyre',
  'wellfound',
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'email',
  'fallback',
]);

export const ApplyModeSchema = z.enum(['auto', 'review_first', 'manual']);

export const ApplyQueueStatusSchema = z.enum([
  'queued',
  'running',
  'review_pending',
  'needs_human',
  'succeeded',
  'failed',
  'dry_run',
  'cancelled',
]);

export const ApplyUiBucketSchema = z.enum(['applied', 'review', 'blocked', 'retryable']);

export const TerminalReasonSchema = z.enum([
  'captcha',
  'interactive_captcha',
  'security_verification',
  'legal_consent',
  'salary_required_but_blank',
  'account_required',
  'linkedin_auto_send_disabled',
  'duplicate_application',
  'job_closed',
  'mail_not_configured',
  'unsupported_portal',
]);

export const ApplyFailureReasonCodeSchema = z.enum([
  'captcha',
  'interactive_captcha',
  'security_verification',
  'legal_consent',
  'salary_required_but_blank',
  'account_required',
  'linkedin_auto_send_disabled',
  'duplicate_application',
  'job_closed',
  'mail_not_configured',
  'unsupported_portal',
  'awaiting_approval',
  'submit_button_not_found',
  'no_visible_form',
  'execution_context_destroyed',
  'navigation',
  'rate_limit',
  'http_429',
  'form_field_required_unfilled',
  'form_field_optional_unfilled',
]);

export const ApplyModeBySourceSchema = z.object({
  linkedin: ApplyModeSchema,
  naukri: ApplyModeSchema,
  foundit: ApplyModeSchema,
  instahyre: ApplyModeSchema,
  wellfound: ApplyModeSchema,
  greenhouse: ApplyModeSchema,
  lever: ApplyModeSchema,
  ashby: ApplyModeSchema,
  workable: ApplyModeSchema,
  email: ApplyModeSchema,
  fallback: ApplyModeSchema,
});

export const ApplyDailyCapsSchema = z.object({
  linkedin: z.number().int().min(1).max(200),
  naukri: z.number().int().min(1).max(200),
  foundit: z.number().int().min(1).max(200),
  instahyre: z.number().int().min(1).max(200),
  wellfound: z.number().int().min(1).max(200),
  greenhouse: z.number().int().min(1).max(200),
  lever: z.number().int().min(1).max(200),
  ashby: z.number().int().min(1).max(200),
  workable: z.number().int().min(1).max(200),
  email: z.number().int().min(1).max(200),
  fallback: z.number().int().min(1).max(200),
});

export const AppSettingsSchema = z.object({
  activeProvider: LlmProviderIdSchema,
  ollamaBaseUrl: z.string().url('Ollama Base URL must be a valid URL'),
  ollamaChatModel: z.string().min(1, 'Ollama chat model is required'),
  ollamaEmbedModel: z.string().min(1, 'Ollama embed model is required'),
  geminiModel: z.string().min(1, 'Gemini model is required'),
  geminiEmbedModel: z.string().min(1, 'Gemini embed model is required'),
  groqModel: z.string().min(1, 'Groq model is required'),
  runInBackgroundTray: z.boolean(),
  minimizeToTrayOnClose: z.boolean(),
  onboardingCompleted: z.boolean(),
  onboardingStep: z.number().int().min(0).max(5),
  maxExternalActionsPerMinute: z.number().int().min(1).max(60),
  maxExternalActionsPerDay: z.number().int().min(1).max(500),
  theme: ThemeSchema,
  matchEligibilityThreshold: z.number().int().min(0).max(100),
  matchBorderlineThreshold: z.number().int().min(0).max(100),
  fastPollMinutes: z.number().int().min(5).max(10),
  aggregatorPollMinutes: z.number().int().min(15).max(30),
  browserPollMinutes: z.number().int().min(30).max(60),
  schedulerEnabled: z.boolean(),
  discoveryKeywords: z.string().max(300),
  playwrightProfileDir: z.string().min(1),
  // Phase 5: Apply Engine & Safety Rails
  applyModeBySource: ApplyModeBySourceSchema,
  applyDailyCaps: ApplyDailyCapsSchema,
  applyMinDelaySec: z.number().int().min(0).max(600),
  applyMaxDelaySec: z.number().int().min(0).max(900),
  applyWorkHoursEnabled: z.boolean(),
  applyWorkHoursStart: z.number().int().min(0).max(23),
  applyWorkHoursEnd: z.number().int().min(1).max(24),
  applyKillSwitch: z.boolean(),
  applyDryRun: z.boolean(),
  allowSimilarRoles: z.boolean().default(true),
  emailTransport: z.enum(['smtp', 'gmail_api']),
  smtpHost: z.string().max(200),
  smtpPort: z.number().int().min(1).max(65535),
  smtpSecure: z.boolean(),
  smtpUser: z.string().max(200),
  smtpFromEmail: z.string().max(200),
  // Phase 6: Inbox Tracker & Calendar
  inboxPollEnabled: z.boolean(),
  inboxPollMinutes: z.number().int().min(1).max(60),
  autoGhostAfterDays: z.number().int().min(1).max(180),
  inboxAutoSendSchedulingReplies: z.boolean(),
  imapHost: z.string().max(200),
  imapPort: z.number().int().min(1).max(65535),
  imapSecure: z.boolean(),
  imapUser: z.string().max(200),
  imapMailbox: z.string().min(1).max(100),
  // Phase 7: Autopilot, Notifications & Startup
  autopilotEnabled: z.boolean(),
  autopilotConcurrency: z.number().int().min(1).max(5),
  autopilotMaxRetries: z.number().int().min(0).max(5),
  autopilotBackoffBaseSec: z.number().int().min(5).max(300),
  autopilotPollSeconds: z.number().int().min(15).max(3600),
  autopilotMinAtsScore: z.number().int().min(0).max(100),
  launchAtLogin: z.boolean(),
  notificationsEnabled: z.boolean(),
  notifyOnInterview: z.boolean(),
  notifyOnAttentionNeeded: z.boolean(),
  notifyOnApplyFailure: z.boolean(),
  dailyApplicationGoal: z.number().int().min(1).max(100).default(5),
  // Phase 13: Founder Outreach Sequence Settings
  outreachMode: z.enum(['assisted', 'autonomous']).default('assisted'),
  outreachWaasDailyCap: z.number().int().min(1).max(50).default(8),
  outreachLinkedinDailyCap: z.number().int().min(1).max(40).default(8),
  outreachLinkedinWeeklyCap: z.number().int().min(1).max(100).default(30),
  outreachEmailDailyCap: z.number().int().min(1).max(100).default(15),
  linkedinPremium: z.boolean().default(false),
  linkedinAutoSend: z.boolean().default(false),
  linkedinSendWithoutNote: z.boolean().default(false),
  followUpDelayDaysMin: z.number().int().min(1).max(14).default(4),
  followUpDelayDaysMax: z.number().int().min(1).max(21).default(5),
  outreachBrowserDelayMinSec: z.number().int().min(0).max(600).default(90),
  outreachBrowserDelayMaxSec: z.number().int().min(0).max(900).default(240),
  autopilotCreateOutreachSequence: z.boolean().default(false),
});

export const PartialAppSettingsSchema = AppSettingsSchema.partial();

export const DEFAULT_APP_SETTINGS: z.infer<typeof AppSettingsSchema> = {
  activeProvider: 'ollama',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaChatModel: 'llama3.2',
  ollamaEmbedModel: 'nomic-embed-text',
  geminiModel: 'gemini-4-hydrogen',
  geminiEmbedModel: 'gemini-embedding-2',
  groqModel: 'llama-3.3-70b-versatile',
  runInBackgroundTray: true,
  minimizeToTrayOnClose: true,
  onboardingCompleted: false,
  onboardingStep: 0,
  maxExternalActionsPerMinute: 4,
  maxExternalActionsPerDay: 25,
  theme: 'light',
  matchEligibilityThreshold: 70,
  matchBorderlineThreshold: 60,
  fastPollMinutes: 7,
  aggregatorPollMinutes: 20,
  browserPollMinutes: 45,
  schedulerEnabled: true,
  discoveryKeywords: '',
  playwrightProfileDir: './data/playwright-profile',
  applyModeBySource: {
    linkedin: 'review_first',
    naukri: 'review_first',
    foundit: 'review_first',
    instahyre: 'review_first',
    wellfound: 'review_first',
    greenhouse: 'review_first',
    lever: 'review_first',
    ashby: 'review_first',
    workable: 'review_first',
    email: 'review_first',
    fallback: 'manual',
  },
  applyDailyCaps: {
    linkedin: 20,
    naukri: 40,
    foundit: 30,
    instahyre: 30,
    wellfound: 25,
    greenhouse: 35,
    lever: 35,
    ashby: 35,
    workable: 35,
    email: 20,
    fallback: 20,
  },
  applyMinDelaySec: 20,
  applyMaxDelaySec: 90,
  applyWorkHoursEnabled: true,
  applyWorkHoursStart: 9,
  applyWorkHoursEnd: 19,
  applyKillSwitch: false,
  applyDryRun: false,
  allowSimilarRoles: true,
  emailTransport: 'smtp',
  smtpHost: '',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpFromEmail: '',
  inboxPollEnabled: true,
  inboxPollMinutes: 5,
  autoGhostAfterDays: 21,
  inboxAutoSendSchedulingReplies: false,
  imapHost: '',
  imapPort: 993,
  imapSecure: true,
  imapUser: '',
  imapMailbox: 'INBOX',
  autopilotEnabled: false,
  autopilotConcurrency: 2,
  autopilotMaxRetries: 3,
  autopilotBackoffBaseSec: 30,
  autopilotPollSeconds: 60,
  autopilotMinAtsScore: 65,
  launchAtLogin: false,
  notificationsEnabled: true,
  notifyOnInterview: true,
  notifyOnAttentionNeeded: true,
  notifyOnApplyFailure: false,
  dailyApplicationGoal: 5,
  outreachMode: 'assisted',
  outreachWaasDailyCap: 8,
  outreachLinkedinDailyCap: 8,
  outreachLinkedinWeeklyCap: 30,
  outreachEmailDailyCap: 15,
  linkedinPremium: false,
  linkedinAutoSend: false,
  linkedinSendWithoutNote: false,
  followUpDelayDaysMin: 4,
  followUpDelayDaysMax: 5,
  outreachBrowserDelayMinSec: 90,
  outreachBrowserDelayMaxSec: 240,
  autopilotCreateOutreachSequence: false,
};

export const SecretStatusSchema = z.object({
  geminiKeyConfigured: z.boolean(),
  groqKeyConfigured: z.boolean(),
  adzunaConfigured: z.boolean(),
  joobleConfigured: z.boolean(),
  smtpPasswordConfigured: z.boolean(),
  gmailTokenConfigured: z.boolean(),
  imapPasswordConfigured: z.boolean(),
  encryptionBackend: z.enum(['electron-safe-storage', 'aes-256-gcm-local']),
});

export const TestConnectionInputSchema = z.object({
  provider: LlmProviderIdSchema,
  ollamaBaseUrl: z.string().url().optional(),
  model: z.string().min(1).optional(),
});

export const TestConnectionResultSchema = z.object({
  provider: LlmProviderIdSchema,
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  model: z.string(),
  message: stringOrEmpty(),
  sampleOutput: z.string().optional(),
});

function stringOrEmpty() {
  return z.string();
}

export const LlmGenerateInputSchema = z.object({
  provider: LlmProviderIdSchema.optional(),
  prompt: z.string().min(1).max(20000),
  systemInstruction: z.string().max(4000).optional(),
  jsonSchemaDescription: z.string().max(2000).optional(),
});

export const LlmGenerateResultSchema = z.object({
  provider: LlmProviderIdSchema,
  model: z.string(),
  text: z.string(),
  parsed: z.unknown().optional(),
  attempts: z.number().int().positive(),
  latencyMs: z.number().nonnegative(),
});

export const LlmEmbedInputSchema = z.object({
  provider: LlmProviderIdSchema.optional(),
  text: z.string().min(1).max(8000),
});

export const LlmEmbedResultSchema = z.object({
  provider: LlmProviderIdSchema,
  model: z.string(),
  dimensions: z.number().int().nonnegative(),
  vector: z.array(z.number()),
  attempts: z.number().int().positive(),
  latencyMs: z.number().nonnegative(),
});

export const LogEntrySchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  level: LogLevelSchema,
  scope: z.string(),
  message: z.string(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export const LogQuerySchema = z.object({
  level: z.enum(['all', 'debug', 'info', 'warn', 'error']).default('all'),
  search: z.string().max(200).default(''),
  limit: z.number().int().min(1).max(500).default(200),
});

export const AuditLogRecordSchema = z.object({
  id: z.number().int(),
  actionType: z.string(),
  target: z.string(),
  status: z.enum(['allowed', 'rate_limited', 'succeeded', 'failed']),
  details: z.string().nullable(),
  createdAt: z.string(),
});

export const WorkspaceStatsSchema = z.object({
  jobsCount: z.number().int().nonnegative(),
  eligibleJobsCount: z.number().int().nonnegative(),
  newJobsCount: z.number().int().nonnegative(),
  applicationsCount: z.number().int().nonnegative(),
  reviewQueueCount: z.number().int().nonnegative(),
  projectsCount: z.number().int().nonnegative(),
  skillsCount: z.number().int().nonnegative(),
  answerBankCount: z.number().int().nonnegative(),
  embeddingsCount: z.number().int().nonnegative(),
  auditEventsCount: z.number().int().nonnegative(),
  logEntriesCount: z.number().int().nonnegative(),
  dbPath: z.string(),
  logFilePath: z.string(),
  schemaVersion: z.string(),
});

export const PlatformInfoSchema = z.object({
  runtime: z.enum(['electron', 'web']),
  platform: z.string(),
  traySupported: z.boolean(),
  safeStorageAvailable: z.boolean(),
});

export const SetSecretInputSchema = z.object({
  key: z.enum([
    'gemini_api_key',
    'groq_api_key',
    'adzuna_app_id',
    'adzuna_app_key',
    'jooble_api_key',
    'smtp_password',
    'gmail_access_token',
    'imap_password',
  ]),
  value: z.string().min(1),
});

// Phase 1 Schemas

export const ProfileLinkSchema = z.object({
  label: z.string().min(1),
  url: z.string().min(1),
});

export const EducationItemSchema = z.object({
  id: z.string(),
  school: z.string().default(''),
  degree: z.string().default(''),
  field: z.string().default(''),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  gpa: z.string().optional(),
  coursework: z.string().optional(),
});

export const ExperienceItemSchema = z.object({
  id: z.string(),
  company: z.string().default(''),
  title: z.string().default(''),
  location: z.string().default(''),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  current: z.boolean().default(false),
  bullets: z.array(z.string()).default([]),
});

export const CertificationItemSchema = z.object({
  id: z.string(),
  name: z.string().default(''),
  issuer: z.string().default(''),
  date: z.string().default(''),
  url: z.string().optional(),
});

export const AchievementItemSchema = z.object({
  id: z.string(),
  title: z.string().default(''),
  description: z.string().default(''),
  date: z.string().optional(),
});

export const LanguageItemSchema = z.object({
  id: z.string(),
  name: z.string().default(''),
  proficiency: z.string().default(''),
});

export const RemotePreferenceSchema = z.enum(['remote', 'hybrid', 'onsite', 'any']);

export const CandidatePreferencesSchema = z.object({
  workAuthorization: z.string().default(''),
  noticePeriod: z.string().default(''),
  currentCtc: z.string().default(''),
  expectedCtc: z.string().default(''),
  salaryFloor: z.number().nonnegative().nullable().default(null),
  currency: z.string().default('USD'),
  preferredLocations: z.array(z.string()).default([]),
  relocation: z.boolean().default(false),
  remotePreference: RemotePreferenceSchema.default('any'),
  targetRoles: z.array(z.string()).default([]),
  blacklistCompanies: z.array(z.string()).default([]),
  blacklistKeywords: z.array(z.string()).default([]),
});

export const CandidateProfileInputSchema = z.object({
  fullName: z.string().default(''),
  email: z.string().default(''),
  phone: z.string().default(''),
  location: z.string().default(''),
  headline: z.string().default(''),
  summary: z.string().default(''),
  linkedinUrl: z.string().default(''),
  githubUrl: z.string().default(''),
  portfolioUrl: z.string().default(''),
  otherLinks: z.array(ProfileLinkSchema).default([]),
  education: z.array(EducationItemSchema).default([]),
  experience: z.array(ExperienceItemSchema).default([]),
  certifications: z.array(CertificationItemSchema).default([]),
  achievements: z.array(AchievementItemSchema).default([]),
  languages: z.array(LanguageItemSchema).default([]),
  preferences: CandidatePreferencesSchema.default({
    workAuthorization: '',
    noticePeriod: '',
    currentCtc: '',
    expectedCtc: '',
    salaryFloor: null,
    currency: 'USD',
    preferredLocations: [],
    relocation: false,
    remotePreference: 'any',
    targetRoles: [],
    blacklistCompanies: [],
    blacklistKeywords: [],
  }),
});

export const CandidateProfileSchema = CandidateProfileInputSchema.extend({
  updatedAt: z.string(),
});

export const DEFAULT_CANDIDATE_PROFILE: z.infer<typeof CandidateProfileSchema> = {
  fullName: '',
  email: '',
  phone: '',
  location: '',
  headline: '',
  summary: '',
  linkedinUrl: '',
  githubUrl: '',
  portfolioUrl: '',
  otherLinks: [],
  education: [],
  experience: [],
  certifications: [],
  achievements: [],
  languages: [],
  preferences: {
    workAuthorization: '',
    noticePeriod: '',
    currentCtc: '',
    expectedCtc: '',
    salaryFloor: null,
    currency: 'USD',
    preferredLocations: [],
    relocation: false,
    remotePreference: 'any',
    targetRoles: [],
    blacklistCompanies: [],
    blacklistKeywords: [],
  },
  updatedAt: '',
};

export const SkillCategorySchema = z.enum([
  'Language',
  'Framework',
  'Database',
  'Cloud & DevOps',
  'AI / ML',
  'Tools',
  'Soft Skill',
  'Other',
]);

export const SkillInputSchema = z.object({
  id: z.number().int().optional(),
  name: z.string().min(1, 'Skill name is required').max(120),
  category: SkillCategorySchema.default('Other'),
  years: z.number().min(0).max(50).default(1),
});

export const SkillRecordSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  category: SkillCategorySchema,
  years: z.number(),
  hasEmbedding: z.boolean(),
  embeddingModel: z.string().optional(),
  updatedAt: z.string(),
});

export const ProjectInputSchema = z.object({
  title: z.string().min(1, 'Project title is required').max(160),
  oneLineSummary: z.string().default(''),
  detailedDescription: z.string().default(''),
  problem: z.string().default(''),
  solution: z.string().default(''),
  techStackTags: z.array(z.string()).default([]),
  domainTags: z.array(z.string()).default([]),
  role: z.string().default(''),
  metricsImpact: z.array(z.string()).default([]),
  githubUrl: z.string().default(''),
  demoUrl: z.string().default(''),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  featured: z.boolean().default(false),
  sourceType: z.enum(['manual', 'github', 'resume']).default('manual'),
});

export const ProjectRecordSchema = ProjectInputSchema.extend({
  id: z.number().int(),
  hasEmbedding: z.boolean(),
  embeddingModel: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const ProjectListQuerySchema = z.object({
  search: z.string().max(200).optional(),
  domain: z.string().max(60).optional(),
  featuredOnly: z.boolean().optional(),
});

export const GitHubRepoSummarySchema = z.object({
  name: z.string(),
  fullName: z.string(),
  description: z.string(),
  htmlUrl: z.string(),
  homepage: z.string(),
  language: z.string(),
  topics: z.array(z.string()),
  stargazersCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
  defaultBranch: z.string(),
});

export const AnswerBankCategorySchema = z.enum([
  'notice_period',
  'why_company',
  'strengths',
  'visa_status',
  'salary',
  'behavioral',
  'custom',
]);

export const AnswerBankInputSchema = z.object({
  question: z.string().min(1, 'Question is required').max(300),
  category: AnswerBankCategorySchema.default('custom'),
  answer: z.string().min(1, 'Answer is required').max(5000),
  tags: z.array(z.string()).default([]),
});

export const AnswerBankRecordSchema = AnswerBankInputSchema.extend({
  id: z.number().int(),
  usageCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const SemanticSearchInputSchema = z.object({
  query: z.string().min(1, 'Search query is required').max(500),
  entityType: z.enum(['all', 'project', 'skill']).default('all'),
  limit: z.number().int().min(1).max(30).default(10),
});

export const SemanticSearchResultSchema = z.object({
  entityType: z.enum(['project', 'skill']),
  entityId: z.number().int(),
  title: z.string(),
  subtitle: z.string(),
  score: z.number(),
  model: z.string(),
});

export const ResumeParseInputSchema = z.object({
  fileName: z.string().min(1),
  mimeType: z.string().default(''),
  base64Content: z.string().min(1),
});

export const ParsedResumeDraftSchema = z.object({
  fullName: z.string().default(''),
  email: z.string().default(''),
  phone: z.string().default(''),
  location: z.string().default(''),
  headline: z.string().default(''),
  summary: z.string().default(''),
  linkedinUrl: z.string().default(''),
  githubUrl: z.string().default(''),
  portfolioUrl: z.string().default(''),
  skills: z
    .array(
      z.object({
        name: z.string(),
        category: SkillCategorySchema.catch('Other'),
        years: z.number().min(0).max(50).catch(1),
      })
    )
    .default([]),
  education: z.array(EducationItemSchema).default([]),
  experience: z.array(ExperienceItemSchema).default([]),
  certifications: z.array(CertificationItemSchema).default([]),
  achievements: z.array(AchievementItemSchema).default([]),
  languages: z.array(LanguageItemSchema).default([]),
  projects: z.array(ProjectInputSchema).default([]),
});

// Phase 2 & 3 Schemas

export const ApplyMethodSchema = z.enum(['easy_apply', 'external_form', 'email', 'unknown']);
export const RemoteWorkTypeSchema = z.enum(['remote', 'hybrid', 'onsite', 'unknown']);
export const JobStatusSchema = z.enum([
  'discovered',
  'eligible',
  'review_queue',
  'skipped',
  'closed',
  'applied',
]);
export const AtsProviderTypeSchema = z.enum([
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'recruitee',
]);
export const ConnectorKindSchema = z.enum([
  'ats',
  'aggregator',
  'browser',
  'watcher',
  'alert_ingest',
]);
export const ConnectorFrequencyTierSchema = z.enum(['fast', 'aggregator', 'browser']);

export const CompanyWatchTargetInputSchema = z.object({
  companyName: z.string().min(1, 'Company name is required').max(140),
  atsType: AtsProviderTypeSchema,
  slug: z.string().min(1, 'Board slug is required').max(140),
  careersUrl: z.string().default(''),
  enabled: z.boolean().default(true),
});

export const CompanyWatchTargetSchema = CompanyWatchTargetInputSchema.extend({
  id: z.number().int(),
  etag: z.string().nullable(),
  lastModified: z.string().nullable(),
  lastSyncedAt: z.string().nullable(),
  jobsFound: z.number().int().nonnegative(),
  createdAt: z.string(),
});

export const CareerWatcherInputSchema = z.object({
  label: z.string().min(1, 'Watcher label is required').max(140),
  url: z.string().url('Must be a valid http/https URL'),
  enabled: z.boolean().default(true),
});

export const CareerWatcherTargetSchema = CareerWatcherInputSchema.extend({
  id: z.number().int(),
  lastSnapshotHash: z.string(),
  lastSyncedAt: z.string().nullable(),
  jobsFound: z.number().int().nonnegative(),
  createdAt: z.string(),
});

export const ConnectorStatusRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: ConnectorKindSchema,
  tier: ConnectorFrequencyTierSchema,
  enabled: z.boolean(),
  requiresAuthOrKey: z.boolean(),
  intervalMinutes: z.number().int().positive(),
  lastRunAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  lastStatus: z.enum(['idle', 'ok', 'error', 'skipped']),
  lastMessage: z.string(),
  jobsFoundLastRun: z.number().int().nonnegative(),
});

export const ExtractedJobRequirementsSchema = z.object({
  mustHaveSkills: z.array(z.string()).default([]),
  niceToHaveSkills: z.array(z.string()).default([]),
  minYearsExperience: z.number().min(0).max(40).nullable().default(null),
  maxYearsExperience: z.number().min(0).max(50).nullable().default(null),
  seniority: z
    .enum(['intern', 'junior', 'mid', 'senior', 'staff', 'lead', 'unknown'])
    .catch('unknown'),
  domain: z.string().default('general'),
  keywords: z.array(z.string()).default([]),
  redFlags: z.array(z.string()).default([]),
  workAuthRequirement: z.string().default(''),
  extractedBy: z.string().default('deterministic'),
});

export const MatchScoreBreakdownSchema = z.object({
  embeddingSimilarity: z.number().min(0).max(100),
  mustHaveCoverage: z.number().min(0).max(100),
  experienceFit: z.number().min(0).max(100),
  locationRemoteFit: z.number().min(0).max(100),
  titleSimilarity: z.number().min(0).max(100),
});

export const SelectedProjectMatchSchema = z.object({
  projectId: z.number().int(),
  title: z.string(),
  oneLineSummary: z.string(),
  featured: z.boolean(),
  domainTags: z.array(z.string()),
  techStackTags: z.array(z.string()),
  embeddingScore: z.number(),
  finalRankScore: z.number(),
  reason: z.string(),
});

export const EligibilityDecisionSchema = z.enum(['eligible', 'review_queue', 'skipped']);

export const JobMatchResultSchema = z.object({
  jobId: z.number().int(),
  score: z.number().min(0).max(100),
  breakdown: MatchScoreBreakdownSchema,
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  redFlags: z.array(z.string()),
  hardFailReasons: z.array(z.string()),
  eligibilityDecision: EligibilityDecisionSchema,
  extractedRequirements: ExtractedJobRequirementsSchema,
  selectedProjects: z.array(SelectedProjectMatchSchema),
  profileUpdatedAt: z.string(),
  scoredAt: z.string(),
  stale: z.boolean(),
});

export const NormalizedJobRecordSchema = z.object({
  id: z.number().int(),
  jobHash: z.string(),
  canonicalUrl: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  remoteFlag: z.boolean(),
  remoteType: RemoteWorkTypeSchema,
  description: z.string(),
  requirements: z.array(z.string()),
  salary: z.string(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  salaryCurrency: z.string(),
  postedAt: z.string(),
  source: z.string(),
  applyUrl: z.string(),
  applyMethod: ApplyMethodSchema,
  applyEmail: z.string(),
  discoveredAt: z.string(),
  isNew: z.boolean(),
  status: JobStatusSchema,
  hardFilterPassed: z.boolean(),
  hardFilterReasons: z.array(z.string()),
  duplicateOfHash: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  matchScore: z.number().nullable(),
  matchResult: JobMatchResultSchema.nullable(),
});

export const JobsListQuerySchema = z.object({
  search: z.string().max(200).optional(),
  source: z.string().max(80).optional(),
  status: z.string().max(40).optional(),
  remoteType: z.string().max(30).optional(),
  newOnly: z.boolean().optional(),
  minScore: z.number().min(0).max(100).optional(),
  includeClosed: z.boolean().optional(),
  limit: z.number().int().min(1).max(1000).default(150),
});

export const DiscoverySyncSummarySchema = z.object({
  connectorsRun: z.array(z.string()),
  fetchedCount: z.number().int().nonnegative(),
  insertedCount: z.number().int().nonnegative(),
  dedupedCount: z.number().int().nonnegative(),
  hardFilteredCount: z.number().int().nonnegative(),
  closedMarkedCount: z.number().int().nonnegative(),
  scoredCount: z.number().int().nonnegative(),
  errors: z.array(z.object({ source: z.string(), message: z.string() })),
});

export const AlertIngestInputSchema = z.object({
  channel: z.enum(['email', 'telegram', 'reddit']),
  rawText: z.string().min(10, 'Paste job alert text, email body, or RSS/feed snippet').max(100000),
  sourceLabel: z.string().max(120).optional(),
});

export const ManualJobInputSchema = z.object({
  title: z.string().min(1).max(200),
  company: z.string().min(1).max(160),
  location: z.string().default('Remote'),
  remoteFlag: z.boolean().default(true),
  description: z.string().min(10),
  salary: z.string().default(''),
  applyUrl: z.string().url(),
  applyMethod: ApplyMethodSchema.default('external_form'),
  applyEmail: z.string().default(''),
  source: z.string().default('manual'),
});

// Phase 4: Tailored Document Generator Schemas

export const ResumeTemplateIdSchema = z.enum(['classic-ats', 'modern-ats', 'compact-ats']);

export const TailoredExperienceItemSchema = z.object({
  id: z.string(),
  company: z.string(),
  title: z.string(),
  location: z.string().default(''),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  current: z.boolean().default(false),
  bullets: z.array(z.string()).default([]),
});

export const TailoredProjectItemSchema = z.object({
  projectId: z.number().int(),
  title: z.string(),
  role: z.string().default(''),
  startDate: z.string().default(''),
  endDate: z.string().default(''),
  techStackTags: z.array(z.string()).default([]),
  githubUrl: z.string().default(''),
  demoUrl: z.string().default(''),
  bullets: z.array(z.string()).default([]),
});

export const TailoredResumeContentSchema = z.object({
  fullName: z.string(),
  email: z.string(),
  phone: z.string().default(''),
  location: z.string().default(''),
  headline: z.string().default(''),
  links: z.array(z.string()).default([]),
  summary: z.string(),
  skills: z.array(z.string()).default([]),
  experience: z.array(TailoredExperienceItemSchema).default([]),
  projects: z.array(TailoredProjectItemSchema).default([]),
  education: z.array(EducationItemSchema).default([]),
  certifications: z.array(CertificationItemSchema).default([]),
});

export const TruthfulnessViolationSchema = z.object({
  category: z.enum(['skill', 'metric', 'employer', 'title', 'date', 'degree', 'cliche']),
  claim: z.string(),
  reason: z.string(),
});

export const TruthfulnessCheckResultSchema = z.object({
  passed: z.boolean(),
  violations: z.array(TruthfulnessViolationSchema),
  checkedBy: z.string(),
});

export const AtsScoreBreakdownSchema = z.object({
  keywordCoverage: z.number().min(0).max(100),
  sectionPresence: z.number().min(0).max(100),
  dateConsistency: z.number().min(0).max(100),
  parseability: z.number().min(0).max(100),
  lengthFit: z.number().min(0).max(100),
  contactDetection: z.number().min(0).max(100),
  stuffingPenalty: z.number().min(0).max(30),
});

export const AtsScoreReportSchema = z.object({
  score: z.number().min(0).max(100),
  breakdown: AtsScoreBreakdownSchema,
  matchedKeywords: z.array(z.string()),
  missingKeywords: z.array(z.string()),
  parsedSections: z.array(z.string()),
  pageCount: z.number().int().min(1),
  allowedPages: z.number().int().min(1),
  extractedTextPreview: z.string(),
  fixes: z.array(z.string()),
});

export const DocumentVersionRecordSchema = z.object({
  id: z.number().int(),
  jobId: z.number().int(),
  versionNumber: z.number().int().positive(),
  templateId: ResumeTemplateIdSchema,
  resumeContent: TailoredResumeContentSchema,
  resumeHtml: z.string(),
  resumeText: z.string(),
  resumePdfPath: z.string(),
  coverLetterText: z.string(),
  coverLetterHtml: z.string(),
  coverLetterPdfPath: z.string(),
  companyAboutContext: z.string(),
  atsScore: z.number().min(0).max(100),
  atsReport: AtsScoreReportSchema,
  truthfulness: TruthfulnessCheckResultSchema,
  iterationsRun: z.number().int().min(1),
  approved: z.boolean(),
  editedManually: z.boolean(),
  createdAt: z.string(),
});

export const DocumentJobSummarySchema = z.object({
  job: NormalizedJobRecordSchema,
  versionCount: z.number().int().nonnegative(),
  latestVersion: DocumentVersionRecordSchema.nullable(),
});

export const GenerateDocumentsInputSchema = z.object({
  jobId: z.number().int(),
  templateId: ResumeTemplateIdSchema.default('classic-ats'),
  customInstructions: z.string().max(600).default(''),
  maxIterations: z.number().int().min(1).max(3).default(3),
});

export const SaveManualDocumentsInputSchema = z.object({
  jobId: z.number().int(),
  templateId: ResumeTemplateIdSchema.default('classic-ats'),
  resumeContent: TailoredResumeContentSchema,
  coverLetterText: z.string().min(40),
});

// Phase 5: Apply Engine Schemas

export const ApplyStepScreenshotSchema = z.object({
  step: z.number().int().positive(),
  label: z.string(),
  imagePath: z.string(),
  timestamp: z.string(),
  url: z.string(),
});

export const ApplyPendingQuestionSchema = z.object({
  id: z.string(),
  question: z.string(),
  fieldType: z.enum(['text', 'select', 'radio', 'checkbox', 'legal', 'confirm_submit']),
  options: z.array(z.string()).optional(),
  reason: z.string(),
  suggestedCategory: AnswerBankCategorySchema.optional(),
});

export const ApplyAnsweredItemSchema = z.object({
  question: z.string(),
  answer: z.string(),
  source: z.enum(['answer_bank', 'profile', 'llm', 'eeo_decline', 'human']),
  savedToAnswerBank: z.boolean(),
});

export const ApplyEmailPreviewSchema = z.object({
  to: z.string(),
  subject: z.string(),
  body: z.string(),
  attachments: z.array(z.string()),
  transport: z.string(),
});

export const ApplyQueueItemRecordSchema = z.object({
  id: z.number().int(),
  jobId: z.number().int(),
  documentVersionId: z.number().int().nullable(),
  sourceKey: ApplySourceKeySchema,
  mode: ApplyModeSchema,
  status: ApplyQueueStatusSchema,
  dryRun: z.boolean(),
  priority: z.number().int(),
  attemptCount: z.number().int().nonnegative(),
  maxAttempts: z.number().int().nonnegative(),
  nextRunAt: z.string(),
  lastError: z.string().nullable(),
  humanPrompt: z.string().nullable(),
  pendingQuestion: ApplyPendingQuestionSchema.nullable(),
  answeredQuestions: z.array(ApplyAnsweredItemSchema),
  filledFields: z.record(z.string(), z.string()),
  screenshots: z.array(ApplyStepScreenshotSchema),
  emailPreview: ApplyEmailPreviewSchema.nullable(),
  strategyUsed: z.string().nullable(),
  companyRoleKey: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  jobTitle: z.string(),
  jobCompany: z.string(),
  jobLocation: z.string(),
  applyUrl: z.string(),
  applyMethod: ApplyMethodSchema,
  applyEmail: z.string(),
  versionNumber: z.number().int().nullable(),
  atsScore: z.number().nullable(),
});

export const DailyCapUsageSchema = z.object({
  sourceKey: ApplySourceKeySchema,
  usedToday: z.number().int().nonnegative(),
  cap: z.number().int().positive(),
});

export const ApplicationStatusSchema = z.enum([
  'discovered',
  'tailoring',
  'ready_for_review',
  'applied',
  'submitted',
  'acknowledged',
  'screening',
  'interview',
  'offer',
  'rejected',
  'ghosted',
]);

export const ApplicationTrackingRecordSchema = z.object({
  id: z.number().int(),
  jobId: z.number().int(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  source: z.string(),
  applyUrl: z.string(),
  applyMethod: ApplyMethodSchema,
  status: ApplicationStatusSchema,
  matchScore: z.number().nullable(),
  tailoredResumePath: z.string().nullable(),
  tailoredCoverLetter: z.string().nullable(),
  submittedAt: z.string().nullable(),
  updatedAt: z.string(),
  latestQueueStatus: ApplyQueueStatusSchema.nullable(),
});

export const EnqueueApplyInputSchema = z.object({
  jobId: z.number().int(),
  documentVersionId: z.number().int().optional(),
  mode: ApplyModeSchema.optional(),
  dryRun: z.boolean().optional(),
  priority: z.number().int().min(0).max(100).default(50),
});

export const SubmitHumanResponseInputSchema = z.object({
  queueItemId: z.number().int(),
  answer: z.string().max(4000).optional(),
  confirmSubmitted: z.boolean().optional(),
  approveAutoSubmit: z.boolean().optional(),
  saveToAnswerBank: z.boolean().default(true),
  category: AnswerBankCategorySchema.optional(),
});

// Phase 6: Inbox Tracker, Timeline & Analytics Schemas

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/calendar.events',
] as const;

export const EmailClassificationSchema = z.enum([
  'acknowledgment',
  'interview_invite',
  'assessment',
  'recruiter_reply',
  'rejection',
  'offer',
  'other',
]);

export const InboxProviderTypeSchema = z.enum(['gmail_oauth', 'imap', 'manual']);
export const EmailReplyStatusSchema = z.enum(['none', 'drafted', 'sent', 'auto_sent']);
export const ApplicationEventTypeSchema = z.enum([
  'doc_generated',
  'applied',
  'email_received',
  'email_sent',
  'status_change',
  'calendar_created',
  'notification',
  'manual_note',
]);

export const ExtractedEmailDetailsSchema = z.object({
  dates: z.array(z.string()),
  startIso: z.string().nullable(),
  endIso: z.string().nullable(),
  links: z.array(z.string()),
  interviewer: z.string().nullable(),
  deadlines: z.array(z.string()),
  platformNotice: z.string().nullable(),
});

export const InboxEmailRecordSchema = z.object({
  id: z.number().int(),
  externalMessageId: z.string(),
  threadId: z.string().nullable(),
  provider: InboxProviderTypeSchema,
  applicationId: z.number().int().nullable(),
  jobId: z.number().int().nullable(),
  linkedCompany: z.string().nullable(),
  linkedRole: z.string().nullable(),
  linkConfidence: z.number(),
  linkReason: z.string().nullable(),
  fromName: z.string(),
  fromEmail: z.string(),
  fromDomain: z.string(),
  toEmail: z.string(),
  subject: z.string(),
  snippet: z.string(),
  bodyText: z.string(),
  classification: EmailClassificationSchema,
  classificationConfidence: z.number(),
  extractedDetails: ExtractedEmailDetailsSchema,
  suggestedReplySubject: z.string().nullable(),
  suggestedReplyBody: z.string().nullable(),
  isSchedulingConfirmation: z.boolean(),
  replyStatus: EmailReplyStatusSchema,
  icsContent: z.string().nullable(),
  calendarEventId: z.string().nullable(),
  calendarEventLink: z.string().nullable(),
  receivedAt: z.string(),
  createdAt: z.string(),
});

export const ApplicationTimelineEventSchema = z.object({
  id: z.number().int(),
  applicationId: z.number().int(),
  jobId: z.number().int(),
  type: ApplicationEventTypeSchema,
  title: z.string(),
  description: z.string(),
  fromStatus: z.string().nullable(),
  toStatus: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export const ApplicationBoardItemSchema = ApplicationTrackingRecordSchema.extend({
  emailsCount: z.number().int().nonnegative(),
  latestClassification: EmailClassificationSchema.nullable(),
  latestEmailSubject: z.string().nullable(),
  latestEmailAt: z.string().nullable(),
  documentVersionId: z.number().int().nullable(),
  templateId: ResumeTemplateIdSchema.nullable(),
  atsScore: z.number().nullable(),
  nextInterviewAt: z.string().nullable(),
});

export const InboxNotificationAlertSchema = z.object({
  emailId: z.number().int(),
  applicationId: z.number().int().nullable(),
  classification: EmailClassificationSchema,
  title: z.string(),
  body: z.string(),
});

export const InboxWeeklyAnalyticsSchema = z.object({
  totalApplications: z.number().int().nonnegative(),
  thisWeekApplications: z.number().int().nonnegative(),
  activePipelineCount: z.number().int().nonnegative(),
  responseCount: z.number().int().nonnegative(),
  responseRate: z.number().nonnegative(),
  interviewCount: z.number().int().nonnegative(),
  interviewRate: z.number().nonnegative(),
  offerCount: z.number().int().nonnegative(),
  rejectionCount: z.number().int().nonnegative(),
  ghostedCount: z.number().int().nonnegative(),
  bySource: z.array(
    z.object({
      source: z.string(),
      count: z.number().int().nonnegative(),
      responses: z.number().int().nonnegative(),
      interviews: z.number().int().nonnegative(),
      responseRate: z.number().nonnegative(),
    })
  ),
  byRole: z.array(
    z.object({
      role: z.string(),
      count: z.number().int().nonnegative(),
      responses: z.number().int().nonnegative(),
      interviews: z.number().int().nonnegative(),
    })
  ),
  byResumeVariant: z.array(
    z.object({
      variant: z.string(),
      avgAtsScore: z.number().nonnegative(),
      count: z.number().int().nonnegative(),
      responses: z.number().int().nonnegative(),
      interviews: z.number().int().nonnegative(),
      responseRate: z.number().nonnegative(),
    })
  ),
  weeklySeries: z.array(
    z.object({
      weekLabel: z.string(),
      applied: z.number().int().nonnegative(),
      responses: z.number().int().nonnegative(),
      interviews: z.number().int().nonnegative(),
      offers: z.number().int().nonnegative().default(0),
    })
  ),
});

export const IngestManualEmailInputSchema = z.object({
  fromName: z.string().default(''),
  fromEmail: z.string().email('Valid sender email is required'),
  toEmail: z.string().default(''),
  subject: z.string().min(1, 'Subject is required').max(400),
  bodyText: z.string().min(1, 'Email body is required').max(100000),
  threadId: z.string().optional(),
  messageId: z.string().optional(),
  receivedAt: z.string().optional(),
});

export const CreateCalendarEventInputSchema = z.object({
  emailId: z.number().int().optional(),
  applicationId: z.number().int().optional(),
  title: z.string().min(1).max(300),
  startIso: z.string().min(1),
  endIso: z.string().min(1),
  description: z.string().max(4000).default(''),
  location: z.string().max(500).default(''),
  accessToken: z.string().optional(),
});

// Phase 7: Autopilot, Dashboard, Review Queue & Backup Schemas

export const AutopilotRunStateSchema = z.enum(['idle', 'running', 'paused', 'stopped']);
export const AutopilotStageSchema = z.enum([
  'discover',
  'match',
  'tailor',
  'ats_check',
  'apply',
  'track',
]);
export const AutopilotTaskStatusSchema = z.enum([
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
]);

export const AutopilotTaskRecordSchema = z.object({
  id: z.number().int(),
  jobId: z.number().int().nullable(),
  jobTitle: z.string().nullable(),
  jobCompany: z.string().nullable(),
  stage: AutopilotStageSchema,
  status: AutopilotTaskStatusSchema,
  attemptCount: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  nextRunAt: z.string(),
  lastError: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  result: z.record(z.string(), z.unknown()),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const AutopilotStatusSummarySchema = z.object({
  state: AutopilotRunStateSchema,
  activeWorkers: z.number().int().nonnegative(),
  concurrencyLimit: z.number().int().positive(),
  queuedCount: z.number().int().nonnegative(),
  runningCount: z.number().int().nonnegative(),
  pausedCount: z.number().int().nonnegative(),
  completedTodayCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  lastCycleAt: z.string().nullable(),
  lastHeartbeatAt: z.string().nullable(),
  pausedReason: z.string().nullable(),
  recoveredAfterRestartOrSleep: z.number().int().nonnegative(),
});

export const DashboardActivityItemSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  level: LogLevelSchema,
  category: z.enum(['pipeline', 'apply', 'inbox', 'audit', 'system']),
  title: z.string(),
  detail: z.string(),
  targetSection: z
    .enum([
      'dashboard',
      'jobs',
      'outreach',
      'applications',
      'review-queue',
      'profile',
      'projects',
      'inbox',
      'settings',
      'logs',
    ])
    .optional(),
});

export const DashboardAttentionItemSchema = z.object({
  id: z.string(),
  kind: z.enum([
    'needs_human',
    'review_pending',
    'borderline_match',
    'apply_failed',
    'autopilot_failed',
    'low_ats',
  ]),
  severity: z.enum(['high', 'medium']),
  title: z.string(),
  subtitle: z.string(),
  actionLabel: z.string(),
  targetSection: z.enum([
    'dashboard',
    'jobs',
    'outreach',
    'applications',
    'review-queue',
    'profile',
    'projects',
    'inbox',
    'settings',
    'logs',
  ]),
  jobId: z.number().int().nullable(),
  queueItemId: z.number().int().nullable(),
  taskId: z.number().int().nullable(),
});

export const DashboardFunnelStageSchema = z.object({
  key: z.string(),
  label: z.string(),
  count: z.number().int().nonnegative(),
  conversionPct: z.number().nonnegative(),
});

export const DashboardPlatformHealthItemSchema = z.object({
  sourceKey: ApplySourceKeySchema,
  label: z.string(),
  mode: ApplyModeSchema,
  authStatus: z.enum(['connected', 'session_ready', 'needs_login', 'api_ready', 'unconfigured']),
  authDetail: z.string(),
  usedToday: z.number().int().nonnegative(),
  capToday: z.number().int().positive(),
  lastSyncStatus: z.string(),
  lastSyncMessage: z.string(),
  lastRunAt: z.string().nullable(),
  health: z.enum(['healthy', 'warning', 'degraded']),
});

export const DashboardSnapshotSchema = z.object({
  autopilot: AutopilotStatusSummarySchema,
  todayStats: z.object({
    jobsDiscoveredToday: z.number().int().nonnegative(),
    tailoredToday: z.number().int().nonnegative(),
    appliedToday: z.number().int().nonnegative(),
    responsesToday: z.number().int().nonnegative(),
    interviewsTotal: z.number().int().nonnegative(),
  }),
  activityFeed: z.array(DashboardActivityItemSchema),
  needsAttention: z.array(DashboardAttentionItemSchema),
  responseFunnel: z.array(DashboardFunnelStageSchema),
  platformHealth: z.array(DashboardPlatformHealthItemSchema),
});

export const ReviewPackageKindSchema = z.enum([
  'borderline_match',
  'document_review',
  'apply_approval',
]);

export const ReviewQueuePackageItemSchema = z.object({
  id: z.string(),
  jobId: z.number().int(),
  reviewKind: ReviewPackageKindSchema,
  job: NormalizedJobRecordSchema,
  matchResult: JobMatchResultSchema.nullable(),
  latestDocument: DocumentVersionRecordSchema.nullable(),
  applyQueueItem: ApplyQueueItemRecordSchema.nullable(),
  createdAt: z.string(),
});

export const BackupExportResultSchema = z.object({
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  includedFiles: z.array(z.string()),
  base64: z.string(),
  savedPath: z.string().nullable(),
});

// Phase 8: Guided Setup Gate, Direct Platform Connections & Startup Founder Outreach

export const PlatformConnectionKeySchema = z.enum([
  'linkedin',
  'workatastartup',
  'naukri',
  'foundit',
  'instahyre',
  'wellfound',
]);

export const PlatformConnectionStatusSchema = z.enum(['connected', 'needs_login', 'opening']);

export const PlatformConnectionRecordSchema = z.object({
  platform: PlatformConnectionKeySchema,
  label: z.string(),
  loginUrl: z.string(),
  connected: z.boolean(),
  status: PlatformConnectionStatusSchema,
  accountHint: z.string(),
  lastConnectedAt: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
});

export const SetupReadinessSchema = z.object({
  resumeUploaded: z.boolean(),
  profileComplete: z.boolean(),
  preferencesComplete: z.boolean(),
  skillsCount: z.number().int().nonnegative(),
  projectsCount: z.number().int().nonnegative(),
  platformsConnectedCount: z.number().int().nonnegative(),
  eligibleJobsCount: z.number().int().nonnegative(),
  readyForAutoApply: z.boolean(),
  missingSteps: z.array(z.string()),
});

export const OutreachChannelSchema = z.enum(['linkedin', 'email']);

export const OutreachStatusSchema = z.enum([
  'draft',
  'copied',
  'opened_linkedin',
  'sent_email',
  'skipped',
]);

export const FounderOutreachRecordSchema = z.object({
  id: z.number().int(),
  jobId: z.number().int().nullable(),
  company: z.string(),
  startupTag: z.string(),
  ycBatch: z.string(),
  roleTitle: z.string(),
  jobUrl: z.string(),
  location: z.string(),
  isActivelyHiring: z.boolean(),
  verifiedSource: z.string(),
  founderName: z.string(),
  founderTitle: z.string(),
  founderLinkedinUrl: z.string(),
  founderEmail: z.string(),
  linkedinConnectionNote: z.string(),
  linkedinMessage: z.string(),
  emailSubject: z.string(),
  emailBody: z.string(),
  status: OutreachStatusSchema,
  sentAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

// Phase 9: Autonomous Auto-Apply & Local SLM Schemas

export const AutonomousApplyStepSchema = z.enum([
  'idle',
  'tailoring',
  'applying',
  'cooling_down',
  'pacing',
  'completed',
  'stopped',
  'paused_safety',
]);

export const AutonomousApplyOutcomeSchema = z.enum([
  'applied',
  'dry_run',
  'needs_human',
  'failed',
  'skipped',
]);

export const AutonomousApplyResultItemSchema = z.object({
  jobId: z.number().int(),
  title: z.string(),
  company: z.string(),
  outcome: AutonomousApplyOutcomeSchema,
  message: z.string(),
  timestamp: z.string(),
  applyUrl: z.string().optional(),
  atsScore: z.number().nullable().optional(),
  documentVersionId: z.number().int().nullable().optional(),
  queueItemId: z.number().int().nullable().optional(),
});

export const GateCheckIdSchema = z.enum([
  'node_version',
  'sqlite_native',
  'migrations',
  'data_dir',
  'chromium',
  'preflight_profile',
  'ai_provider',
  'mail_transport',
]);

export const GateCheckFixActionSchema = z.object({
  kind: z.enum(['install_chromium', 'open_settings', 'open_profile']),
  target: z.string().optional(),
});

export const GateCheckSchema = z.object({
  id: GateCheckIdSchema,
  status: z.enum(['pass', 'warn', 'fail']),
  detail: z.string(),
  fixAction: GateCheckFixActionSchema.optional(),
  blocksRun: z.boolean(),
});

export const PreRunGateResultSchema = z.object({
  ready: z.boolean(),
  checks: z.array(GateCheckSchema),
  blockingIds: z.array(GateCheckIdSchema),
  missingProfileFields: z.array(z.string()),
  excludeEmailOnlyJobs: z.boolean(),
});

export const AutonomousApplyStatusSchema = z.object({
  running: z.boolean(),
  currentStep: AutonomousApplyStepSchema,
  totalEligible: z.number().int().nonnegative(),
  processedCount: z.number().int().nonnegative(),
  appliedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative().optional(),
  needsAttentionCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  currentJobId: z.number().int().nullable(),
  currentJobTitle: z.string().nullable(),
  currentCompany: z.string().nullable(),
  currentAtsScore: z.number().nullable().optional(),
  remainingCount: z.number().int().nonnegative().optional(),
  cooldownSecondsRemaining: z.number().int().nonnegative().nullable().optional(),
  lastMessage: z.string(),
  startedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  recentResults: z.array(AutonomousApplyResultItemSchema),
  preRunGate: PreRunGateResultSchema.optional(),
});

export const DiscoverySourceRunStatusSchema = z.enum([
  'pending',
  'running',
  'done',
  'skipped',
  'error',
]);

export const DiscoverySourceProgressSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: ConnectorKindSchema,
  status: DiscoverySourceRunStatusSchema,
  fetched: z.number().int().nonnegative(),
  inserted: z.number().int().nonnegative(),
  eligible: z.number().int().nonnegative(),
  message: z.string(),
  durationMs: z.number().nonnegative(),
});

export const DiscoveryProgressSnapshotSchema = z.object({
  running: z.boolean(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  completedSources: z.number().int().nonnegative(),
  totalSources: z.number().int().nonnegative(),
  currentSource: z.string().nullable(),
  currentSourceLabel: z.string().nullable(),
  keywordsUsed: z.string(),
  locationUsed: z.string().optional(),
  remoteOnlyUsed: z.boolean().optional(),
  totalFetched: z.number().int().nonnegative(),
  totalInserted: z.number().int().nonnegative(),
  totalEligible: z.number().int().nonnegative(),
  sources: z.array(DiscoverySourceProgressSchema),
});

export const AutoApplyPreflightFieldSchema = z.object({
  key: z.enum([
    'fullName',
    'email',
    'phone',
    'location',
    'linkedinUrl',
    'githubUrl',
    'workAuthorization',
    'noticePeriod',
    'expectedCtc',
    'graduationYear',
  ]),
  label: z.string(),
  required: z.boolean(),
  present: z.boolean(),
  value: z.string(),
  placeholder: z.string(),
  hint: z.string(),
});

export const AutoApplyPreflightValuesSchema = z.object({
  fullName: z.string().max(140),
  email: z.string().max(180),
  phone: z.string().max(60),
  location: z.string().max(160),
  linkedinUrl: z.string().max(400),
  githubUrl: z.string().max(400),
  portfolioUrl: z.string().max(400),
  workAuthorization: z.string().max(240),
  sponsorshipNeeded: z.enum(['no', 'yes', 'unsure']),
  noticePeriod: z.string().max(120),
  expectedCtc: z.string().max(120),
  graduationYear: z.string().max(20),
  relocation: z.boolean(),
  remotePreference: z.enum(['remote', 'hybrid', 'onsite', 'any']),
});

export const AutoApplyPreflightStatusSchema = z.object({
  ready: z.boolean(),
  resumeReady: z.boolean(),
  eligibleJobsCount: z.number().int().nonnegative(),
  missingRequired: z.array(z.string()),
  missingRecommended: z.array(z.string()),
  fields: z.array(AutoApplyPreflightFieldSchema),
  values: AutoApplyPreflightValuesSchema,
});

export const AutoApplyPreflightInputSchema = AutoApplyPreflightValuesSchema.partial();

export const SlmDraftToneSchema = z.enum(['concise', 'technical', 'warm']);

export const SlmDraftTaskSchema = z.enum([
  'founder_email',
  'founder_linkedin',
  'cover_letter',
  'follow_up_reply',
]);

export const SlmPresetSchema = z.object({
  id: z.string(),
  name: z.string(),
  parameterSize: z.string(),
  downloadSize: z.string(),
  ramNeeded: z.string(),
  bestFor: z.string(),
  installed: z.boolean(),
  active: z.boolean(),
});

export const SlmStatusSchema = z.object({
  ollamaRunning: z.boolean(),
  activeModel: z.string(),
  activeProvider: LlmProviderIdSchema,
  engineMode: z.enum(['local-slm', 'cloud-free-llm', 'offline-composer']),
  engineLabel: z.string(),
  installedModels: z.array(z.string()),
  presets: z.array(SlmPresetSchema),
});

export const SlmDraftResultSchema = z.object({
  subject: z.string(),
  body: z.string(),
  linkedinNote: z.string().optional(),
  engineUsed: z.string(),
  latencyMs: z.number().nonnegative(),
});

// Phase 10: Auth, Saved Jobs & Notifications Schemas

export const AuthUserSchema = z.object({
  id: z.number().int(),
  email: z.string().email(),
  fullName: z.string(),
  role: z.enum(['owner', 'member']),
  isAdmin: z.boolean().default(false),
  loginId: z.string().default(''),
  isSuspended: z.boolean().default(false),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
});

export const AuthStatusSchema = z.object({
  hasUsers: z.boolean(),
  suggestedEmail: z.string().optional(),
  suggestedName: z.string().optional(),
  setupCodeRequired: z.boolean().optional(),
});

export const AuthSessionResultSchema = z.object({
  token: z.string(),
  user: AuthUserSchema,
  recoveryKey: z.string().optional(),
  expiresAt: z.string(),
});

export const NavSectionSchema = z.enum([
  'dashboard',
  'action-center',
  'jobs',
  'outreach',
  'applications',
  'review-queue',
  'profile',
  'projects',
  'inbox',
  'settings',
  'logs',
  'admin',
]);

export const AppNotificationKindSchema = z.enum(['info', 'success', 'warning', 'interview']);

export const AppNotificationRecordSchema = z.object({
  id: z.number().int(),
  kind: AppNotificationKindSchema,
  title: z.string(),
  message: z.string(),
  targetSection: NavSectionSchema,
  read: z.boolean(),
  createdAt: z.string(),
});

// Phase 12: Admin Console & Browser Preview Schemas

export const AdminUserActivityStateSchema = z.enum(['active', 'idle', 'offline', 'suspended']);

export const AdminLoginEventTypeSchema = z.enum([
  'login',
  'register',
  'logout',
  'password_reset',
  'session_revoked',
  'failed_login',
  'access_denied',
]);

export const AdminUserApplicationSummarySchema = z.object({
  id: z.number().int(),
  jobId: z.number().int(),
  userId: z.number().int().nullable(),
  userEmail: z.string(),
  userName: z.string(),
  company: z.string(),
  roleTitle: z.string(),
  source: z.string(),
  status: z.string(),
  applyUrl: z.string(),
  atsScore: z.number().nullable(),
  submittedAt: z.string().nullable(),
  updatedAt: z.string(),
});

export const AdminLoginEventRecordSchema = z.object({
  id: z.number().int(),
  userId: z.number().int().nullable(),
  loginId: z.string(),
  email: z.string(),
  fullName: z.string(),
  eventType: AdminLoginEventTypeSchema,
  ipAddress: z.string(),
  userAgent: z.string(),
  createdAt: z.string(),
});

export const AdminUserRecordSchema = z.object({
  id: z.number().int(),
  loginId: z.string(),
  email: z.string(),
  fullName: z.string(),
  role: z.enum(['owner', 'member']),
  isAdmin: z.boolean(),
  isSuspended: z.boolean(),
  activityState: AdminUserActivityStateSchema,
  activeSessionsCount: z.number().int().nonnegative(),
  lastLoginAt: z.string().nullable(),
  lastActiveAt: z.string().nullable(),
  createdAt: z.string(),
  totalApplications: z.number().int().nonnegative(),
  interviewsCount: z.number().int().nonnegative(),
  offersCount: z.number().int().nonnegative(),
  activeTargetCompanies: z.array(z.string()),
  recentApplications: z.array(AdminUserApplicationSummarySchema),
  recentLogins: z.array(AdminLoginEventRecordSchema),
});

export const AdminOverviewSnapshotSchema = z.object({
  generatedAt: z.string(),
  authorizedAdminEmail: z.string(),
  totals: z.object({
    totalUsers: z.number().int().nonnegative(),
    activeUsersNow: z.number().int().nonnegative(),
    idleUsers: z.number().int().nonnegative(),
    offlineUsers: z.number().int().nonnegative(),
    suspendedUsers: z.number().int().nonnegative(),
    activeSessions: z.number().int().nonnegative(),
    totalApplications: z.number().int().nonnegative(),
    totalInterviews: z.number().int().nonnegative(),
    totalOffers: z.number().int().nonnegative(),
    activeApplyQueueCount: z.number().int().nonnegative(),
  }),
  users: z.array(AdminUserRecordSchema),
  recentLogins: z.array(AdminLoginEventRecordSchema),
  recentApplications: z.array(AdminUserApplicationSummarySchema),
});

export const AdminBrowserFrameRecordSchema = z.object({
  id: z.string(),
  queueItemId: z.number().int().nullable(),
  jobId: z.number().int().nullable(),
  jobTitle: z.string(),
  company: z.string(),
  step: z.number().int().nonnegative(),
  label: z.string(),
  url: z.string(),
  timestamp: z.string(),
  imageDataUrl: z.string(),
  source: z.enum(['live_agent', 'apply_step', 'manual_capture']),
});

export const AdminBrowserPreviewSnapshotSchema = z.object({
  agentRunning: z.boolean(),
  agentStep: z.string(),
  currentJobTitle: z.string().nullable(),
  currentCompany: z.string().nullable(),
  currentUrl: z.string().nullable(),
  currentUserEmail: z.string().nullable(),
  lastMessage: z.string(),
  updatedAt: z.string(),
  browserAvailable: z.boolean(),
  latestFrame: AdminBrowserFrameRecordSchema.nullable(),
  recentFrames: z.array(AdminBrowserFrameRecordSchema),
});

// Phase 13: Founder Outreach Sequence Schemas

export const OutreachSequenceModeSchema = z.enum(['assisted', 'autonomous']);

export const OutreachSequenceStatusSchema = z.enum([
  'active',
  'paused',
  'completed',
  'stopped',
  'replied',
  'needs_human',
]);

export const OutreachTouchChannelSchema = z.enum(['waas', 'linkedin', 'email']);

export const OutreachTouchStatusSchema = z.enum([
  'planned',
  'awaiting_approval',
  'sending',
  'sent',
  'skipped',
  'needs_human',
  'failed',
  'replied',
  'bounced',
  'cancelled',
]);

export const OutreachContactRecordSchema = z.object({
  id: z.number().int(),
  company: z.string(),
  companyUrl: z.string(),
  waasCompanyUrl: z.string(),
  founderName: z.string(),
  founderTitle: z.string(),
  linkedinUrl: z.string(),
  email: z.string(),
  emailSourceUrl: z.string(),
  emailConfidence: z.number().min(0).max(1),
  discoveredAt: z.string(),
  updatedAt: z.string(),
});

export const OutreachTouchRecordSchema = z.object({
  id: z.number().int(),
  sequenceId: z.number().int(),
  stepOrder: z.number().int().min(1).max(10),
  channel: OutreachTouchChannelSchema,
  isFollowup: z.boolean(),
  status: OutreachTouchStatusSchema,
  subject: z.string(),
  body: z.string(),
  maxChars: z.number().int().nullable(),
  scheduledAt: z.string(),
  sentAt: z.string().nullable(),
  idempotencyKey: z.string(),
  externalMessageId: z.string().nullable(),
  screenshotPath: z.string().nullable(),
  skipReason: z.string().nullable(),
  errorMessage: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const OutreachSequenceRecordSchema = z.object({
  id: z.number().int(),
  jobId: z.number().int().nullable(),
  contactId: z.number().int().nullable(),
  company: z.string(),
  companyNormalized: z.string(),
  roleTitle: z.string(),
  companyRoleKey: z.string(),
  jobUrl: z.string(),
  mode: OutreachSequenceModeSchema,
  status: OutreachSequenceStatusSchema,
  stopReason: z.string().nullable(),
  repliedAt: z.string().nullable(),
  followupChannel: z.enum(['email', 'linkedin']).nullable(),
  followupScheduledAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  contact: OutreachContactRecordSchema.nullable(),
  touches: z.array(OutreachTouchRecordSchema),
});

export const OutreachSequencePreviewSchema = z.object({
  jobId: z.number().int(),
  company: z.string(),
  roleTitle: z.string(),
  jobUrl: z.string(),
  duplicateWarning: z.string().nullable(),
  contact: z.object({
    companyUrl: z.string(),
    waasCompanyUrl: z.string(),
    founderName: z.string(),
    founderTitle: z.string(),
    linkedinUrl: z.string(),
    email: z.string(),
    emailSourceUrl: z.string(),
    emailConfidence: z.number().min(0).max(1),
  }),
  drafts: z.object({
    waasNote: z.string(),
    waasMaxChars: z.number().int().positive(),
    linkedinNote: z.string(),
    linkedinMaxChars: z.number().int().positive(),
    emailSubject: z.string(),
    emailBody: z.string(),
    followupSubject: z.string(),
    followupBody: z.string(),
    followupChannelHint: z.enum(['email', 'linkedin']).nullable(),
  }),
  warnings: z.array(z.string()),
});

export const OutreachLimitsSnapshotSchema = z.object({
  waasToday: z.number().int().nonnegative(),
  waasDailyCap: z.number().int().positive(),
  linkedinToday: z.number().int().nonnegative(),
  linkedinDailyCap: z.number().int().positive(),
  linkedinWeek: z.number().int().nonnegative(),
  linkedinWeeklyCap: z.number().int().positive(),
  emailToday: z.number().int().nonnegative(),
  emailDailyCap: z.number().int().positive(),
  linkedinPausedUntil: z.string().nullable(),
  killSwitchActive: z.boolean(),
});

export const OutreachSequenceStatusSummarySchema = z.object({
  engineState: z.enum(['idle', 'running', 'paused', 'stopped']),
  mode: OutreachSequenceModeSchema,
  linkedinAutoSend: z.boolean(),
  linkedinPremium: z.boolean(),
  activeCount: z.number().int().nonnegative(),
  pausedCount: z.number().int().nonnegative(),
  awaitingApprovalCount: z.number().int().nonnegative(),
  needsHumanCount: z.number().int().nonnegative(),
  repliedCount: z.number().int().nonnegative(),
  completedCount: z.number().int().nonnegative(),
  limits: OutreachLimitsSnapshotSchema,
  lastTickAt: z.string().nullable(),
  readiness: z.object({
    chromiumAvailable: z.boolean(),
    chromiumDetail: z.string(),
    waasConnected: z.boolean(),
    linkedinConnected: z.boolean(),
    emailConfigured: z.boolean(),
    emailDetail: z.string(),
  }),
});

